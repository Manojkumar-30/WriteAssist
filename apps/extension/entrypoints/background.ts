import { MAX_TEXT_UNITS, NATIVE_HOST_NAME, PROTOCOL_VERSION } from "@writeassist/contracts";
import type { BrowserName, RequestBody, StatusReply } from "@writeassist/contracts";
import { defineBackground } from "wxt/utils/define-background";
import { failure, NativeClient } from "../src/background/native";
import { domainMatches, hostOf, syncContentScripts } from "../src/background/sites";
import { contentMessageSchema, popupMessageSchema } from "../src/messages";
import type {
  AnalyseResult,
  ContentMessage,
  PopupMessage,
  PushMessage,
  Result,
  SiteState,
} from "../src/messages";

const STATUS_TTL_MS = 4000;
/** Long enough for the first check after the grammar server starts. */
const ANALYSE_TIMEOUT_MS = 65_000;

function browserName(): BrowserName {
  const agent = navigator.userAgent;
  if (agent.includes("Edg/")) return "edge";
  const brands = (navigator as { userAgentData?: { brands: { brand: string }[] } }).userAgentData;
  return brands?.brands.some((b) => b.brand === "Google Chrome") ? "chrome" : "chromium";
}

export default defineBackground(() => {
  const native = new NativeClient({
    connect: () => chrome.runtime.connectNative(NATIVE_HOST_NAME),
    lastError: () => chrome.runtime.lastError?.message,
    browser: browserName(),
    extensionVersion: chrome.runtime.getManifest().version,
  });
  /** Latest request per field, so a newer revision cancels the older one. */
  const analysing = new Map<string, string>();
  let cached: { at: number; value: Result<StatusReply> } | undefined;

  async function status(fresh = false): Promise<Result<StatusReply>> {
    if (!fresh && cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.value;
    const reply = await native.request({ method: "status", params: {} }).result;
    const value: Result<StatusReply> = !reply.ok
      ? reply
      : reply.value.type === "status"
        ? { ok: true, value: reply.value.data }
        : failure("internal", "Unexpected reply.");
    cached = { at: Date.now(), value };
    void chrome.action.setBadgeText({ text: value.ok ? (value.value.paused ? "II" : "") : "!" });
    return value;
  }

  async function command(body: RequestBody): Promise<Result<true>> {
    const reply = await native.request(body).result;
    cached = undefined;
    return reply.ok ? { ok: true, value: true } : reply;
  }

  async function broadcast(message: PushMessage) {
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  }

  async function changed(body: RequestBody) {
    const result = await command(body);
    await broadcast({ type: "wa.stateChanged" });
    return result;
  }

  /** Hosts of the frame and of the tab containing it: a block on either applies. */
  const hosts = (sender: chrome.runtime.MessageSender) =>
    [hostOf(sender.url), hostOf(sender.tab?.url)].filter((h): h is string => Boolean(h));

  async function fromContent(message: ContentMessage, sender: chrome.runtime.MessageSender) {
    const key = (fieldId: string) => `${sender.tab?.id}.${sender.frameId}.${fieldId}`;
    switch (message.type) {
      case "state": {
        const current = await status();
        const sites = hosts(sender);
        const state: SiteState = current.ok
          ? {
              connected: true,
              grammarReady: current.value.grammarReady,
              paused: current.value.paused,
              siteBlocked: current.value.blockedDomains.some((rule) =>
                sites.some((site) => domainMatches(site, rule)),
              ),
              debounceMs: current.value.preferences.debounceMs,
            }
          : {
              connected: false,
              grammarReady: false,
              paused: false,
              siteBlocked: false,
              debounceMs: 500,
            };
        return state;
      }
      case "analyse": {
        // Identity comes from the browser, never from the page's message.
        const domain = hostOf(sender.url) ?? hostOf(sender.tab?.url);
        if (!domain || sender.tab?.id === undefined) {
          return failure("blocked", "This page cannot be checked.");
        }
        if (sender.tab.incognito) return failure("blocked", "Private windows are not checked.");
        if (message.text.length > MAX_TEXT_UNITS) {
          return failure("tooLarge", "This text is too long to check at once.");
        }
        const current = await status();
        if (!current.ok) return current;
        if (current.value.paused) return failure("paused", "Checking is paused.");
        const blocked = current.value.blockedDomains.some((rule) =>
          hosts(sender).some((site) => domainMatches(site, rule)),
        );
        if (blocked) return failure("blocked", "This website is turned off.");
        const field = key(message.fieldId);
        const previous = analysing.get(field);
        if (previous) native.cancel(previous);
        const request = native.request(
          {
            method: "analyse",
            params: {
              field: message.field,
              snapshot: {
                protocolVersion: PROTOCOL_VERSION,
                field: {
                  source: "browser",
                  appId: browserName(),
                  domain,
                  fieldId: field,
                },
                revision: message.revision,
                text: message.text,
                language: current.value.preferences.language,
              },
            },
          },
          ANALYSE_TIMEOUT_MS,
        );
        analysing.set(field, request.id);
        const reply = await request.result;
        if (analysing.get(field) === request.id) analysing.delete(field);
        if (!reply.ok) {
          if (reply.code === "grammar" || reply.code === "desktopUnavailable") cached = undefined;
          return reply;
        }
        const result: AnalyseResult =
          reply.value.type === "analysis"
            ? { ok: true, value: reply.value.data }
            : failure("internal", "Unexpected reply.");
        return result;
      }
      case "cancel": {
        const field = key(message.fieldId);
        const previous = analysing.get(field);
        if (previous) native.cancel(previous);
        analysing.delete(field);
        return true;
      }
      case "addWord":
        return changed({ method: "addWord", params: { word: message.word } });
      case "ignoreRule":
        return changed({ method: "ignoreRule", params: { ruleId: message.ruleId } });
      case "setPaused":
        return changed({ method: "setPaused", params: { paused: message.paused } });
      case "showApp":
        return command({ method: "showApp", params: { page: "settings" } });
    }
  }

  async function fromPopup(message: PopupMessage) {
    switch (message.type) {
      case "popup.status":
        return { status: await status(true) };
      case "popup.setPaused":
        return changed({ method: "setPaused", params: { paused: message.paused } });
      case "popup.setSite":
        return changed({
          method: "setSiteBlocked",
          params: { domain: message.domain, blocked: !message.enabled },
        });
      case "popup.setPreferences":
        return changed({
          method: "setPreferences",
          params: { language: message.language, debounceMs: message.debounceMs },
        });
      case "popup.showApp":
        return command({ method: "showApp", params: { page: message.page } });
      case "popup.launch":
        return command({ method: "launchApp", params: {} });
      case "popup.sync":
        await syncContentScripts();
        return true;
    }
  }

  chrome.runtime.onMessage.addListener((raw, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    const popupPage = sender.url?.startsWith(chrome.runtime.getURL("")) ?? false;
    const popup = popupPage ? popupMessageSchema.safeParse(raw) : undefined;
    const content = popup?.success ? undefined : contentMessageSchema.safeParse(raw);
    const work = popup?.success
      ? fromPopup(popup.data)
      : content?.success
        ? fromContent(content.data, sender)
        : undefined;
    if (!work) return false;
    work.then(respond, () => respond(failure("internal", "Something went wrong.")));
    return true;
  });

  chrome.permissions.onAdded.addListener(() => void syncContentScripts());
  chrome.permissions.onRemoved.addListener(() => void syncContentScripts());
  chrome.runtime.onInstalled.addListener(() => void syncContentScripts());
  chrome.runtime.onStartup.addListener(() => void syncContentScripts());

  chrome.commands.onCommand.addListener(async (name) => {
    if (name !== "open-panel") return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) {
      const message: PushMessage = { type: "wa.togglePanel" };
      chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  });
});

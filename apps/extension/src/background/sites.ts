/** Which origins the content script runs on, driven only by permissions the user granted. */

export const CONTENT_SCRIPT = "content-scripts/content.js";
const SCRIPT_ID = "writeassist";

export function originPattern(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return undefined;
  }
}

export function hostOf(url: string | undefined): string | undefined {
  return url && originPattern(url) ? new URL(url).hostname : undefined;
}

export function domainMatches(domain: string, rule: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, "");
  const r = rule.trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
  return r !== "" && (d === r || d.endsWith(`.${r}`));
}

let queue = Promise.resolve();

/** Re-registers the content script to match the current permissions. Serialised. */
export function syncContentScripts(): Promise<void> {
  queue = queue.then(sync, sync);
  return queue;
}

async function sync() {
  const { origins = [] } = await chrome.permissions.getAll();
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  if (!origins.length) return;
  await chrome.scripting.registerContentScripts([
    {
      id: SCRIPT_ID,
      matches: origins,
      js: [CONTENT_SCRIPT],
      allFrames: true,
      runAt: "document_idle",
      persistAcrossSessions: true,
    },
  ]);
  // Tabs that were already open would otherwise need a reload.
  for (const tab of await chrome.tabs.query({ url: origins })) {
    if (tab.id === undefined) continue;
    await chrome.scripting
      .executeScript({ target: { tabId: tab.id, allFrames: true }, files: [CONTENT_SCRIPT] })
      .catch(() => {});
  }
}

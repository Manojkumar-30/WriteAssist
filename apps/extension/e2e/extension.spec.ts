import { expect, test } from "@playwright/test";
import type { Frame, Locator, Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Environment, nativeHost, screenshots, sleep, until } from "./harness";

const env = new Environment();
const TEXT = "I recieved teh report.";
const FIXED = "I received the report.";

test.beforeAll(async () => {
  test.setTimeout(240_000);
  mkdirSync(screenshots, { recursive: true });
  await env.start();
});
test.afterAll(async () => {
  test.setTimeout(60_000);
  await env.stop();
});
test.afterEach(async () => {
  for (const page of env.context.pages()) await page.close().catch(() => {});
});

type Scope = Page | Frame;
const badge = (page: Scope) => page.locator("writeassist-overlay .badge");
const marks = (page: Scope) => page.locator("writeassist-overlay .mark");
const panel = (page: Scope) => page.locator("writeassist-overlay .popover");
const panelButton = (page: Scope, name: string) =>
  panel(page).getByRole("button", { name, exact: true });

async function type(field: Locator, text = TEXT) {
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.press("Delete");
  await field.pressSequentially(text, { delay: 5 });
}

async function suggestions(page: Scope) {
  await expect(badge(page)).toHaveAttribute("data-state", "suggestions", { timeout: 60_000 });
  await expect(marks(page).first()).toBeVisible();
}

/** Accepts the fix offered for `original`. */
async function accept(page: Scope, original: string) {
  if (!(await panel(page).isVisible())) await badge(page).click();
  await panel(page)
    .locator(".item", { has: page.locator("del", { hasText: original }) })
    .getByRole("button", { name: "Accept", exact: true })
    .click();
}

async function fixBoth(page: Scope, value: () => Promise<string>) {
  await suggestions(page);
  await accept(page, "recieved");
  await expect.poll(value).toBe("I received teh report.");
  await suggestions(page);
  await accept(page, "teh");
  await expect.poll(value).toBe(FIXED);
}

test("the native host answers through the registration", () => {
  const output = nativeHost("verify", env.installDir);
  expect(output).toContain('"welcome"');
  expect(output).toContain('"grammarReady":true');
  expect(output).not.toContain("NOT registered");
});

test("textarea: automatic analysis, underlines, accept, undo, no submission", async () => {
  const page = await env.fixture();
  const area = page.locator("#area");
  await type(area);
  await suggestions(page);
  await expect(badge(page)).toHaveText("2");
  await page.screenshot({ path: join(screenshots, "browser-underlines.png") });
  await badge(page).click();
  await page.screenshot({ path: join(screenshots, "browser-panel.png") });
  await accept(page, "recieved");
  await expect(area).toHaveValue("I received teh report.");
  await expect(area).toBeFocused();
  await panelButton(page, "Undo last change").click();
  await expect(area).toHaveValue(TEXT);
  await suggestions(page);
  await accept(page, "recieved");
  await expect(area).toHaveValue("I received teh report.");
  // The browser's own undo stack must hold the change too.
  await area.press("ControlOrMeta+z");
  await expect(area).toHaveValue(TEXT);
  await expect(page.locator("#submits")).toHaveText("0");
});

test("clicking an underline opens its card; typing clears stale marks at once", async () => {
  const page = await env.fixture();
  const area = page.locator("#area");
  await type(area);
  await suggestions(page);
  const mark = (await marks(page).first().boundingBox())!;
  await page.mouse.click(mark.x + mark.width / 2, mark.y - 6);
  await expect(panel(page)).toContainText("recieved");
  await expect(panelButton(page, "Dismiss")).toBeVisible();
  await page.screenshot({ path: join(screenshots, "browser-card.png") });
  await area.press("End");
  await area.press("x");
  await expect(marks(page)).toHaveCount(0, { timeout: 400 });
});

test("a scripted change cannot be overwritten by an old suggestion", async () => {
  const page = await env.fixture();
  const area = page.locator("#area");
  await type(area);
  await suggestions(page);
  await badge(page).click();
  const button = panel(page).getByRole("button", { name: "Accept", exact: true }).first();
  await area.evaluate((e: HTMLTextAreaElement) => (e.value = "Completely different words."));
  await button.click({ timeout: 2000 }).catch(() => {});
  await sleep(300);
  await expect(area).toHaveValue("Completely different words.");
});

test("text input keeps the caret while a fix is applied", async () => {
  const page = await env.fixture();
  const input = page.locator("#text");
  await type(input);
  await suggestions(page);
  await accept(page, "recieved");
  await expect(input).toHaveValue("I received teh report.");
  // The caret is put back just after the text changes.
  await expect
    .poll(() => input.evaluate((e: HTMLInputElement) => e.selectionStart))
    .toBe(TEXT.length);
});

test("contenteditable with emoji and multiple lines", async () => {
  const page = await env.fixture();
  const rich = page.locator("#rich");
  await rich.click();
  await page.keyboard.insertText("😀 Héllo.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText(TEXT);
  await suggestions(page);
  await accept(page, "recieved");
  await expect.poll(() => rich.innerText()).toContain("I received teh report.");
  expect(await rich.innerText()).toContain("😀 Héllo.");
});

test("React controlled input stays in step with its state", async () => {
  const page = await env.fixture();
  const input = page.locator("#controlled");
  await type(input);
  await fixBoth(page, () => input.inputValue());
  await expect(page.locator("#model")).toHaveText(FIXED);
});

test("ProseMirror keeps its model, bold text and links", async () => {
  const page = await env.fixture();
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.evaluate(() => window.fixture.setProse());
  await suggestions(page);
  await accept(page, "recieved");
  await expect
    .poll(() => page.evaluate(() => window.fixture.prose()))
    .toBe("I received the important document.");
  const html = await page.evaluate(() => window.fixture.proseHtml());
  expect(html).toContain("<strong>important</strong>");
  expect(html).toContain('href="https://example.com/"');
  await panelButton(page, "Undo last change").click();
  await expect
    .poll(() => page.evaluate(() => window.fixture.prose()))
    .toBe("I recieved the important document.");
});

test("shadow DOM, same-origin iframe, added fields and SPA navigation", async () => {
  const page = await env.fixture();
  const shadowed = page.locator("#shadowed");
  await type(shadowed);
  await fixBoth(page, () => shadowed.inputValue());

  const frame = page.frame({ url: /frame\.html/ })!;
  const framed = frame.locator("#framed");
  await type(framed);
  await fixBoth(frame, () => framed.inputValue());

  await page.locator("#add").click();
  const added = page.locator("#added");
  await type(added);
  await suggestions(page);

  await page.locator("#navigate").click();
  await expect(marks(page)).toHaveCount(0);
  const routed = page.locator("#routed");
  await type(routed);
  await suggestions(page);
});

test("sensitive and unsupported fields never send text anywhere", async () => {
  const page = await env.fixture();
  const worker = await env.worker();
  await worker.evaluate(() => {
    const store = globalThis as unknown as { seen: string[] };
    store.seen = [];
    chrome.runtime.onMessage.addListener((m) => void store.seen.push(JSON.stringify(m)));
  });
  for (const id of ["password", "card", "otp", "note", "code"]) {
    await page.locator(`#${id}`).click();
    await page.keyboard.insertText(`secret-${id} recieved teh`);
    await sleep(1200);
    await expect(marks(page)).toHaveCount(0);
    if (id === "password") await expect(badge(page)).toBeHidden();
    else await expect(badge(page)).toHaveAttribute("data-state", "excluded");
  }
  await page.locator("#readonly").click();
  await sleep(1200);
  await expect(marks(page)).toHaveCount(0);
  const seen = await worker.evaluate(() => (globalThis as unknown as { seen: string[] }).seen);
  expect(seen.join("\n")).not.toContain("secret-");
  expect(seen.join("\n")).not.toContain('"type":"analyse"');
});

test("dismiss, pause and resume", async () => {
  const page = await env.fixture();
  const area = page.locator("#area");
  await type(area);
  await suggestions(page);
  await badge(page).click();
  await panel(page).getByRole("button", { name: "Dismiss", exact: true }).first().click();
  await expect(badge(page)).toHaveText("1");
  await expect(area).toHaveValue(TEXT);
  await panelButton(page, "Pause").click();
  await expect(badge(page)).toHaveAttribute("data-state", "paused");
  await expect(marks(page)).toHaveCount(0);
  await panelButton(page, "Resume").click();
  await suggestions(page);
});

test("accept all, add to dictionary and ignore rule", async () => {
  const page = await env.fixture();
  const area = page.locator("#area");
  await type(area);
  await suggestions(page);
  await badge(page).click();
  await panelButton(page, "Accept all").click();
  await expect(area).toHaveValue(FIXED);

  await type(area, "The zorblat arrived.");
  await suggestions(page);
  await badge(page).click();
  await panelButton(page, "Add to dictionary").click();
  await expect(badge(page)).toHaveAttribute("data-state", "clean");

  await type(area, "This is is fine.");
  await suggestions(page);
  await badge(page).click();
  await panel(page).getByRole("button", { name: "Ignore rule", exact: true }).first().click();
  await expect(badge(page)).toHaveAttribute("data-state", "clean");
});

test("underlines follow scrolling and resizing", async () => {
  const page = await env.fixture();
  const area = page.locator("#scrolled");
  await type(area);
  await suggestions(page);
  const before = (await marks(page).first().boundingBox())!;
  await page.locator("#scroller").evaluate((e) => (e.scrollTop += 15));
  await expect
    .poll(async () => (await marks(page).first().boundingBox())!.y)
    .toBeLessThan(before.y - 8);
  await page.setViewportSize({ width: 700, height: 700 });
  const field = (await area.boundingBox())!;
  const mark = (await marks(page).first().boundingBox())!;
  expect(mark.y).toBeGreaterThan(field.y);
  expect(mark.y).toBeLessThan(field.y + field.height);
});

test("two tabs work at once and focus changes move the assistant", async () => {
  const first = await env.fixture();
  await type(first.locator("#area"));
  await suggestions(first);
  await first.locator("#text").click();
  await expect(marks(first)).toHaveCount(0);
  const second = await env.fixture();
  await type(second.locator("#area"), "She have a apple.");
  await suggestions(second);
  await first.bringToFront();
  await type(first.locator("#text"));
  await suggestions(first);
});

test("popup reports the connection and can turn a site off", async () => {
  const popup = await env.popup();
  await expect(popup.getByText("Connected")).toBeVisible();
  await expect(popup.getByText("Ready")).toBeVisible();
  await popup.setViewportSize({ width: 340, height: 560 });
  await popup.screenshot({ path: join(screenshots, "browser-popup.png") });
  const block = (enabled: boolean) =>
    popup.evaluate(
      (enabled) =>
        chrome.runtime.sendMessage({ type: "popup.setSite", domain: "127.0.0.1", enabled }),
      enabled,
    );
  await block(false);
  const page = await env.fixture();
  await page.locator("#area").click();
  await page.keyboard.insertText(TEXT);
  await expect(badge(page)).toHaveAttribute("data-state", "excluded");
  await expect(marks(page)).toHaveCount(0);
  await block(true);
  await suggestions(page);
});

test("recovers after the service worker is stopped", async () => {
  const page = await env.fixture();
  await type(page.locator("#area"));
  await suggestions(page);
  const session = await env.context.newCDPSession(page);
  await session.send("ServiceWorker.enable");
  await session.send("ServiceWorker.stopAllWorkers");
  await sleep(500);
  await type(page.locator("#area"), "She have a apple.");
  await suggestions(page);
});

test("recovers after the native host is killed", async () => {
  const page = await env.fixture();
  await type(page.locator("#area"));
  await suggestions(page);
  const path = join(env.installDir, "writeassist-native-host.exe");
  // Only hosts started from this run's temporary folder.
  execFileSync("powershell", [
    "-NoProfile",
    "-Command",
    `Get-Process writeassist-native-host -ErrorAction SilentlyContinue | Where-Object Path -eq '${path}' | Stop-Process -Force`,
  ]);
  await sleep(500);
  await type(page.locator("#area"), "She have a apple.");
  await suggestions(page);
});

test("reports a closed desktop app and recovers when it returns", async () => {
  test.setTimeout(200_000);
  const page = await env.fixture();
  const area = page.locator("#area");
  await type(area);
  await suggestions(page);
  await env.stopDesktop();
  await type(area, "She have a apple.");
  await expect(badge(page)).toHaveAttribute("data-state", "disconnected");
  await expect(marks(page)).toHaveCount(0);
  await expect(area).toHaveValue("She have a apple.");
  await env.startDesktop();
  await until(
    "suggestions after restart",
    async () => {
      await type(area);
      await sleep(5000);
      return (await badge(page).getAttribute("data-state")) === "suggestions";
    },
    120_000,
  );
});

test("works again after a browser restart", async () => {
  await env.context.close();
  await env.startBrowser();
  const page = await env.fixture();
  await type(page.locator("#area"));
  await suggestions(page);
});

test("desktop still works beside the browser", async () => {
  await env.withDesktop(async (page) => {
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page.getByText("Grammar engine: Ready")).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: join(screenshots, "overview.png") });
  });
});

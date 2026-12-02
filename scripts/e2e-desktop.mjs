// End-to-end check of the running desktop app through the WebView2 debugging port.
//
// 1. Start LanguageTool on 127.0.0.1:8081 (or set LT_DIR and leave the port free).
// 2. $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"; start the app.
// 3. node scripts/e2e-desktop.mjs
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";

const port = process.env.CDP_PORT ?? 9333;
const shots = "docs/screenshots";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, probe, timeout = 90_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

const target = await until("the app window", async () =>
  (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"),
);
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});

let nextId = 0;
const pending = new Map();
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  pending.get(message.id)?.(message);
  pending.delete(message.id);
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });

async function run(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.text);
  return result.value;
}

const click = (label) =>
  run(`(() => {
    const b = [...document.querySelectorAll("button")]
      .find((e) => e.textContent.trim() === ${JSON.stringify(label)} && !e.disabled);
    if (!b) return false;
    b.click();
    return true;
  })()`);
const press = (label) => until(`button "${label}"`, () => click(label));
const text = () => run(`document.querySelector("textarea").value`);
const body = () => run("document.body.innerText");

async function screenshot(name) {
  await sleep(400);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${shots}/${name}.png`, Buffer.from(data, "base64"));
}

mkdirSync(shots, { recursive: true });

const fill = (label, value) =>
  run(`(() => {
    const input = [...document.querySelectorAll("label")]
      .find((l) => l.innerText.startsWith(${JSON.stringify(label)})).querySelector("input");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);

async function configureRuntime(directory) {
  await press("Settings");
  await until("settings form", async () => (await body()).includes("LanguageTool folder"));
  await fill("LanguageTool folder", directory);
  await press("Save");
  await until("saved", async () => (await body()).includes("Settings saved."));
}

// With LT_DIR set, the app itself starts LanguageTool (port 8081 must be free).
if (process.env.LT_DIR) await configureRuntime(process.env.LT_DIR);

await press("Overview");
await until("a ready engine", async () => (await body()).includes("Grammar engine: Ready"));
await screenshot("overview");
console.log("ok  overview reports a ready engine");

await press("Editor");
await until("the editor", () => run(`Boolean(document.querySelector("textarea"))`));
const original = "😀 I recieved teh report.";
await run(`(() => { const t = document.querySelector("textarea"); t.focus(); t.select(); })()`);
await send("Input.insertText", { text: original });
await until("suggestions", async () => (await body()).includes("recieved →"));
assert.ok((await run(`document.querySelectorAll(".mark").length`)) >= 2, "expected highlights");
await screenshot("editor-suggestions");
console.log("ok  suggestions and highlights appear for typed text");

await press("Accept");
await until("the replacement", async () => (await text()) !== original);
const corrected = await text();
assert.ok(corrected.startsWith("😀 I received "), corrected);
console.log(`ok  accept replaced the right range after an emoji: ${corrected}`);

await press("Undo");
await until("undo", async () => (await text()) === original);
console.log("ok  Undo restores the original text");

await press("Accept");
await until("the second replacement", async () => (await text()) !== original);
await run(`document.querySelector("textarea").focus()`);
await send("Input.dispatchKeyEvent", {
  type: "rawKeyDown",
  key: "z",
  code: "KeyZ",
  windowsVirtualKeyCode: 90,
  modifiers: 2,
  commands: ["undo"],
});
await until("native undo", async () => (await text()) === original);
console.log("ok  the editor's native undo command also restores it");

await press("Pause checking");
await until("paused state", async () => (await body()).includes("Checking is paused."));
assert.equal(await run(`document.querySelectorAll(".mark").length`), 0);
await press("Resume checking");
console.log("ok  pause removes highlights");

await press("Settings");
await until("settings form", async () => (await body()).includes("LanguageTool address"));
await run(`(() => {
  const input = [...document.querySelectorAll("label")]
    .find((l) => l.innerText.startsWith("LanguageTool address")).querySelector("input");
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  set.call(input, "http://example.com:8081");
  input.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
await press("Save");
await until("refusal", async () => (await body()).includes("loopback"));
console.log("ok  a non-loopback grammar server is refused");
await screenshot("settings");

await press("Privacy");
await screenshot("privacy");

if (process.env.LT_DIR) {
  // Reload the form so the refused address is discarded.
  await press("Settings");
  await press("Stop");
  await until("the server to stop", () =>
    fetch("http://127.0.0.1:8081/v2/languages").then(
      () => false,
      () => true,
    ),
  );
  await configureRuntime("");
  console.log("ok  the app started and stopped LanguageTool itself");
}

socket.close();
console.log("all desktop checks passed");

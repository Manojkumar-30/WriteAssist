/**
 * Real end-to-end environment: the built extension in Chromium, the registered native
 * host, a debug build of the desktop app with a throwaway data folder, and real
 * LanguageTool. Nothing is mocked.
 *
 * Environment: WRITEASSIST_BIN (folder holding the two executables), LT_DIR
 * (LanguageTool folder), E2E_CHANNEL ("chromium" by default).
 */
import { chromium } from "@playwright/test";
import type { BrowserContext, Page, Worker } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const root = resolve(here, "../../..");
export const screenshots = join(root, "docs/screenshots");
const extensionDir = resolve(here, "../.output/chrome-mv3-e2e");
const fixtureDir = resolve(here, "../.output/fixture");
const binaries = process.env.WRITEASSIST_BIN ?? join(root, "target/e2e/debug");
export const desktopExe = join(binaries, "writeassist-desktop.exe");
export const hostExe = join(binaries, "writeassist-native-host.exe");
const languageTool = process.env.LT_DIR ?? join(root, "runtime/LanguageTool-6.6");
const CDP_PORT = 9444;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, probe: () => Promise<T>, timeout = 90_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
};

function serve(directory: string): Promise<Server> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    const file = join(directory, path === "/" ? "index.html" : path);
    if (!file.startsWith(directory) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

export function nativeHost(action: "register" | "unregister" | "verify", installDir: string) {
  const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];
  args.push(join(root, "scripts/native-host.ps1"), action, "-InstallDir", installDir);
  if (action === "register") args.push("-HostExe", hostExe, "-DesktopExe", desktopExe);
  return execFileSync("powershell", args, { encoding: "utf8" });
}

export class Environment {
  readonly work = mkdtempSync(join(tmpdir(), "writeassist-e2e-"));
  readonly data = join(this.work, "data");
  readonly installDir = join(this.work, "native-host");
  private readonly profile = join(this.work, "profile");
  private server!: Server;
  private desktop?: ChildProcess;
  context!: BrowserContext;
  url = "";

  async start() {
    mkdirSync(this.data);
    this.server = await serve(fixtureDir);
    const address = this.server.address() as { port: number };
    this.url = `http://127.0.0.1:${address.port}/`;
    nativeHost("register", this.installDir);
    await this.startDesktop();
    await this.configureEngine();
    await this.startBrowser();
  }

  private env() {
    return {
      ...(process.env as Record<string, string>),
      // Honoured by debug builds only: never touches the real settings.
      WRITEASSIST_DATA_DIR: this.data,
      WEBVIEW2_USER_DATA_FOLDER: join(this.work, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
    };
  }

  async startDesktop() {
    this.desktop = spawn(desktopExe, [], { env: this.env(), stdio: "ignore" });
    await until("the desktop bridge", async () => existsSync(join(this.data, "ipc-session.json")));
  }

  async stopDesktop() {
    const child = this.desktop;
    if (!child || child.exitCode !== null) return;
    const gone = new Promise((r) => child.once("exit", r));
    child.kill();
    await gone;
    // A killed app cannot tidy up; the stale file must not look like a running one.
    rmSync(join(this.data, "ipc-session.json"), { force: true });
  }

  /** Runs `use` against the desktop window over the WebView2 debugging port. */
  async withDesktop<T>(use: (page: Page) => Promise<T>): Promise<T> {
    const browser = await until("the desktop window", () =>
      chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`),
    );
    try {
      const page = await until("the desktop page", async () => browser.contexts()[0]?.pages()[0]);
      return await use(page);
    } finally {
      await browser.close();
    }
  }

  private async configureEngine() {
    await this.withDesktop(async (page) => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByLabel("LanguageTool folder").fill(languageTool);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByText("Settings saved.").waitFor();
      await page.getByRole("button", { name: "Overview", exact: true }).click();
      await page.getByText("Grammar engine: Ready").waitFor({ timeout: 90_000 });
    });
  }

  async startBrowser() {
    this.context = await chromium.launchPersistentContext(this.profile, {
      channel: process.env.E2E_CHANNEL ?? "chromium",
      headless: process.env.E2E_HEADED !== "1",
      env: this.env(),
      viewport: { width: 1000, height: 800 },
      args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
    });
    await this.worker();
  }

  async worker(): Promise<Worker> {
    return (
      this.context.serviceWorkers()[0] ??
      (await this.context.waitForEvent("serviceworker", { timeout: 30_000 }))
    );
  }

  async extensionId() {
    return new URL((await this.worker()).url()).host;
  }

  async popup() {
    const page = await this.context.newPage();
    await page.goto(`chrome-extension://${await this.extensionId()}/popup.html`);
    return page;
  }

  async fixture() {
    const page = await this.context.newPage();
    // The content script is registered asynchronously after installation.
    await until("the content script registration", async () =>
      (await this.worker()).evaluate(
        async () => (await chrome.scripting.getRegisteredContentScripts()).length > 0,
      ),
    );
    await page.goto(this.url);
    return page;
  }

  async stop() {
    await this.context?.close().catch(() => {});
    await this.stopDesktop();
    this.server?.close();
    try {
      nativeHost("unregister", this.installDir);
    } finally {
      await sleep(1000);
      rmSync(this.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  }
}

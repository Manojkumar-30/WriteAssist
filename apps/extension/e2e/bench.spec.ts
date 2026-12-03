/** Measurements on the real stack. Results are written to docs/benchmarks.json. */
import { expect, test } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { join } from "node:path";
import { desktopExe, Environment, root, sleep } from "./harness";

const env = new Environment();
const results: Record<string, unknown> = {};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await env.start();
});
test.afterAll(async () => {
  test.setTimeout(60_000);
  const machine = {
    cpu: cpus()[0]?.model.trim(),
    threads: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    windows: release(),
    note: "Debug builds of the desktop app and native host; e2e build of the extension.",
  };
  writeFileSync(
    join(root, "docs/benchmarks.json"),
    JSON.stringify({ date: new Date().toISOString().slice(0, 10), machine, results }, null, 2) +
      "\n",
  );
  await env.stop();
});

function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) =>
    Number(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!.toFixed(1));
  return { samples: sorted.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1) };
}

/** Talks to the registered native host exactly as a browser does. */
function hostClient() {
  const manifest = join(env.installDir, "writeassist-native-host.exe");
  const identity = JSON.parse(
    execFileSync("powershell", [
      "-NoProfile",
      "-Command",
      `(Get-Content -Raw '${join(env.installDir, "com.writeassist.host.json")}' | ConvertFrom-Json).allowed_origins | ConvertTo-Json`,
    ]).toString(),
  ) as string | string[];
  const child = spawn(manifest, [[identity].flat()[0]!], {
    env: { ...process.env, WRITEASSIST_DATA_DIR: env.data },
  });
  let buffer = Buffer.alloc(0);
  const waiting: ((value: { outcome: { ok?: unknown; error?: unknown } }) => void)[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const length = buffer.readUInt32LE(0);
      waiting.shift()?.(JSON.parse(buffer.subarray(4, 4 + length).toString()));
      buffer = buffer.subarray(4 + length);
    }
  });
  let id = 0;
  return {
    async call(method: string, params: unknown) {
      const body = Buffer.from(
        JSON.stringify({ v: 1, id: `bench-${++id}`, body: { method, params } }),
      );
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      const started = performance.now();
      const reply = new Promise<{ outcome: { ok?: unknown } }>((r) => waiting.push(r));
      child.stdin.write(Buffer.concat([header, body]));
      const value = await reply;
      expect(value.outcome.ok, JSON.stringify(value)).toBeTruthy();
      return performance.now() - started;
    },
    close: () => child.stdin.end(),
  };
}

const sentence = (n: number) =>
  `Sample ${n}: I recieved teh report yesterday and she have a look at it tomorrow.`;

test("native messaging and grammar latency", async () => {
  const host = hostClient();
  await host.call("hello", { versions: [1], browser: "chromium", extensionVersion: "bench" });
  const status: number[] = [];
  for (let i = 0; i < 30; i++) status.push(await host.call("status", {}));
  const analyse: number[] = [];
  const direct: number[] = [];
  for (let i = 0; i < 30; i++) {
    analyse.push(
      await host.call("analyse", {
        field: { kind: "textarea", isPassword: false },
        snapshot: {
          protocolVersion: 1,
          field: { source: "browser", appId: "chromium", domain: "bench.test", fieldId: "f" },
          revision: i,
          text: sentence(i),
          language: "en-US",
        },
      }),
    );
    const started = performance.now();
    await (
      await fetch("http://127.0.0.1:8081/v2/check", {
        method: "POST",
        body: new URLSearchParams({ language: "en-US", text: sentence(i + 1000) }),
      })
    ).json();
    direct.push(performance.now() - started);
  }
  host.close();
  results.statusRoundTripHostToDesktop = summary(status);
  results.analysisThroughHostDesktopAndLanguageTool = summary(analyse);
  results.analysisLanguageToolAlone = summary(direct);
});

test("typing to underline, and replacement", async () => {
  const page = await env.fixture();
  const area = page.locator("#area");
  const shown: number[] = [];
  const replaced: number[] = [];
  const badge = page.locator("writeassist-overlay .badge");
  for (let i = 0; i < 15; i++) {
    await area.click();
    await area.fill("");
    await expect(badge).toHaveAttribute("data-state", "clean");
    const started = performance.now();
    await area.fill(sentence(i + 2000));
    await page.locator("writeassist-overlay .mark").first().waitFor({ timeout: 30_000 });
    shown.push(performance.now() - started);
    await badge.click();
    await area.evaluate((element) => {
      const times = window as unknown as { from: number; took: number };
      document.addEventListener("click", () => (times.from = performance.now()), {
        capture: true,
        once: true,
      });
      element.addEventListener("input", () => (times.took = performance.now() - times.from), {
        once: true,
      });
    });
    await page
      .locator("writeassist-overlay .popover")
      .getByRole("button", { name: "Accept", exact: true })
      .first()
      .click();
    replaced.push(
      await page
        .waitForFunction(() => (window as unknown as { took?: number }).took)
        .then((h) => h.jsonValue() as Promise<number>),
    );
    await page.evaluate(() => delete (window as unknown as { took?: number }).took);
  }
  results.textSetToUnderlineVisibleIncluding500msDebounce = summary(shown);
  results.acceptClickToTextReplaced = summary(replaced);
});

test("idle cost", async () => {
  const page = await env.fixture();
  const session = await env.context.newCDPSession(page);
  await session.send("Performance.enable");
  const busy = async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    return metrics.find((m) => m.name === "TaskDuration")!.value;
  };
  const measure = async () => {
    await sleep(1500);
    const before = await busy();
    await sleep(10_000);
    return Number((((await busy()) - before) * 100).toFixed(1));
  };
  const unfocused = await measure();
  await page.locator("#area").click();
  await page.keyboard.insertText(sentence(3000));
  await page.locator("writeassist-overlay .mark").first().waitFor({ timeout: 30_000 });
  const focused = await measure();
  results.pageMainThreadMsPer10s = { noFieldFocused: unfocused, fieldFocusedIdle: focused };

  const script = `
    $names = 'writeassist-desktop','writeassist-native-host','java'
    $before = Get-Process $names -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,Path,CPU
    Start-Sleep 10
    $before | ForEach-Object {
      $now = Get-Process -Id $_.Id -ErrorAction SilentlyContinue
      if ($now) { [pscustomobject]@{ name=$_.ProcessName; path=$_.Path; workingSetMb=[math]::Round($now.WorkingSet64/1MB,1); privateMb=[math]::Round($now.PrivateMemorySize64/1MB,1); cpuSecondsPer10s=[math]::Round($now.CPU-$_.CPU,3) } }
    } | ConvertTo-Json`;
  const processes = [
    JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", script]).toString()),
  ].flat() as { name: string; path: string | null }[];
  // Paths are only used to keep processes belonging to this run, then dropped.
  results.idleProcesses = processes
    .filter(
      (p) =>
        p.name === "java" || p.path?.startsWith(env.installDir) || p.path?.includes("target\\e2e"),
    )
    .map((p) => ({ ...p, path: undefined }));
});

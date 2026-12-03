import { requestSchema } from "@writeassist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_PENDING, NativeClient } from "./native";
import type { NativePort } from "./native";

function setup(lastError?: string) {
  const ports: Array<{
    sent: Array<{ id: string; body: { method: string; params: Record<string, unknown> } }>;
    reply: (m: unknown) => void;
    drop: () => void;
  }> = [];
  const client = new NativeClient({
    browser: "chrome",
    extensionVersion: "0.1.0",
    lastError: () => lastError,
    connect: (): NativePort => {
      let message: (m: unknown) => void = () => {};
      let disconnect: () => void = () => {};
      const record = {
        sent: [] as (typeof ports)[number]["sent"],
        reply: (m: unknown) => message(m),
        drop: () => disconnect(),
      };
      ports.push(record);
      return {
        postMessage: (m) => record.sent.push(requestSchema.parse(m) as never),
        disconnect: () => {},
        onMessage: { addListener: (l) => (message = l) },
        onDisconnect: { addListener: (l) => (disconnect = l) },
      };
    },
  });
  return { client, ports };
}

const done = (id: string) => ({ v: 1, id, outcome: { ok: { type: "done", data: {} } } });
const status = { method: "status", params: {} } as const;

afterEach(() => vi.useRealTimers());

describe("native client", () => {
  it("says hello first and correlates out-of-order replies", async () => {
    const { client, ports } = setup();
    const first = client.request(status);
    const second = client.request(status);
    expect(ports[0]!.sent.map((m) => m.body.method)).toEqual(["hello", "status", "status"]);
    ports[0]!.reply(done(second.id));
    ports[0]!.reply({ nonsense: true });
    ports[0]!.reply(done(first.id));
    await expect(first.result).resolves.toMatchObject({ ok: true });
    await expect(second.result).resolves.toMatchObject({ ok: true });
  });

  it("fails pending requests on disconnect and reconnects afterwards", async () => {
    const { client, ports } = setup();
    const lost = client.request(status);
    ports[0]!.drop();
    await expect(lost.result).resolves.toMatchObject({ code: "desktopUnavailable" });
    client.request(status);
    expect(ports).toHaveLength(2);
    expect(ports[1]!.sent[0]!.body.method).toBe("hello");
  });

  it("reports a missing native host", async () => {
    const { client, ports } = setup("Specified native messaging host not found.");
    const lost = client.request(status);
    ports[0]!.drop();
    await expect(lost.result).resolves.toMatchObject({ code: "hostMissing" });
  });

  it("times out, cancels on the desktop and ignores the late reply", async () => {
    vi.useFakeTimers();
    const { client, ports } = setup();
    const slow = client.request(status, 100);
    await vi.advanceTimersByTimeAsync(101);
    // The cancellation settles first; either way the caller is released.
    await expect(slow.result).resolves.toMatchObject({ ok: false });
    expect(ports[0]!.sent.at(-1)!.body).toEqual({ method: "cancel", params: { target: slow.id } });
    ports[0]!.reply(done(slow.id));
  });

  it("bounds the number of waiting requests", async () => {
    const { client } = setup();
    for (let i = 0; i < MAX_PENDING; i++) client.request(status);
    await expect(client.request(status).result).resolves.toMatchObject({ code: "busy" });
    client.close();
  });
});

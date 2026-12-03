/** Correlates requests with responses over one native messaging port. */
import { BRIDGE_VERSION, responseSchema } from "@writeassist/contracts";
import type { BrowserName, Reply, RequestBody } from "@writeassist/contracts";
import type { FailureCode, Result } from "../messages";

export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

interface Pending {
  resolve: (result: Result<Reply>) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface NativeOptions {
  connect: () => NativePort;
  /** Why the last disconnect happened, if the browser says. */
  lastError: () => string | undefined;
  browser: BrowserName;
  extensionVersion: string;
}

export const MAX_PENDING = 32;

export function failure(code: FailureCode, message: string): Result<never> {
  return { ok: false, code, message };
}

export class NativeClient {
  private port?: NativePort;
  private pending = new Map<string, Pending>();
  private counter = 0;
  private readonly prefix = Math.random().toString(36).slice(2, 8);

  constructor(private readonly options: NativeOptions) {}

  private nextId() {
    return `${this.prefix}-${++this.counter}`;
  }

  private open(): NativePort {
    if (this.port) return this.port;
    const port = this.options.connect();
    this.port = port;
    port.onMessage.addListener((message) => this.receive(message));
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = undefined;
      const reason = this.options.lastError() ?? "";
      const missing = /not found|forbidden/i.test(reason);
      this.failAll(
        missing ? "hostMissing" : "desktopUnavailable",
        missing
          ? "The WriteAssist browser connector is not installed."
          : "The connection to WriteAssist closed.",
      );
    });
    port.postMessage({
      v: BRIDGE_VERSION,
      id: this.nextId(),
      body: {
        method: "hello",
        params: {
          versions: [BRIDGE_VERSION],
          browser: this.options.browser,
          extensionVersion: this.options.extensionVersion,
        },
      },
    });
    return port;
  }

  private receive(message: unknown) {
    const parsed = responseSchema.safeParse(message);
    if (!parsed.success) return;
    const waiting = this.pending.get(parsed.data.id);
    if (!waiting) return;
    this.settle(
      parsed.data.id,
      "ok" in parsed.data.outcome
        ? { ok: true, value: parsed.data.outcome.ok }
        : failure(parsed.data.outcome.error.code, parsed.data.outcome.error.message),
    );
  }

  private settle(id: string, result: Result<Reply>) {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(id);
    waiting.resolve(result);
  }

  private failAll(code: FailureCode, message: string) {
    for (const id of [...this.pending.keys()]) this.settle(id, failure(code, message));
  }

  request(body: RequestBody, timeoutMs = 10_000): { id: string; result: Promise<Result<Reply>> } {
    const id = this.nextId();
    if (this.pending.size >= MAX_PENDING) {
      return { id, result: Promise.resolve(failure("busy", "Too many requests are waiting.")) };
    }
    const result = new Promise<Result<Reply>>((resolve) => {
      const timer = setTimeout(() => {
        this.cancel(id);
        this.settle(id, failure("timeout", "WriteAssist did not answer in time."));
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        this.open().postMessage({ v: BRIDGE_VERSION, id, body });
      } catch {
        this.port = undefined;
        this.settle(id, failure("desktopUnavailable", "The connection to WriteAssist failed."));
      }
    });
    return { id, result };
  }

  /** Abandons a request locally and asks the desktop to stop working on it. */
  cancel(target: string) {
    if (!this.pending.has(target)) return;
    this.settle(target, failure("cancelled", "Cancelled."));
    this.port?.postMessage({
      v: BRIDGE_VERSION,
      id: this.nextId(),
      body: { method: "cancel", params: { target } },
    });
  }

  close() {
    const port = this.port;
    this.port = undefined;
    port?.disconnect();
    this.failAll("cancelled", "Closed.");
  }
}

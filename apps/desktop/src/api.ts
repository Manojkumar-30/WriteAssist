import { invoke } from "@tauri-apps/api/core";
import { analysisResultSchema } from "@writeassist/contracts";

export interface Settings {
  language: string;
  languageToolUrl: string;
  languageToolDir: string;
  javaPath: string;
  debounceMs: number;
  theme: "system" | "light" | "dark";
}

export interface Status {
  paused: boolean;
  grammarReady: boolean;
  detail: string;
  runtimeRunning: boolean;
  version: string;
  dataDirectory: string;
}

export interface CommandError {
  kind: string;
  message: string;
}

export type BlockKind = "app" | "domain";
export type StatEvent = "accepted" | "dismissed";

export const api = {
  analyse: async (text: string, revision: number) =>
    analysisResultSchema.parse(await invoke("analyse", { text, revision })),
  status: () => invoke<Status>("status"),
  settings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  setPaused: (paused: boolean) => invoke<void>("set_paused", { paused }),
  startRuntime: () => invoke<void>("start_runtime"),
  stopRuntime: () => invoke<void>("stop_runtime"),
  dictionary: () => invoke<string[]>("dictionary_list"),
  addWord: (word: string) => invoke<void>("dictionary_add", { word }),
  removeWord: (word: string) => invoke<void>("dictionary_remove", { word }),
  ignoredRules: () => invoke<string[]>("ignored_list"),
  ignoreRule: (rule: string) => invoke<void>("ignored_add", { rule }),
  restoreRule: (rule: string) => invoke<void>("ignored_remove", { rule }),
  policy: () => invoke<{ blockedApps: string[]; blockedDomains: string[] }>("policy"),
  addBlock: (kind: BlockKind, value: string) => invoke<void>("block_add", { kind, value }),
  removeBlock: (kind: BlockKind, value: string) => invoke<void>("block_remove", { kind, value }),
  counters: () => invoke<Record<string, number>>("counters"),
  record: (event: StatEvent) => invoke<void>("record", { event }),
};

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return "Something went wrong.";
}

export const errorKind = (error: unknown) =>
  error && typeof error === "object" && "kind" in error ? String(error.kind) : "unknown";

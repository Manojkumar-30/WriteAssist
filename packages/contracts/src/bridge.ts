/** TypeScript mirror of `crates/wa-bridge/src/protocol.rs`. */
import { z } from "zod";
import { analysisResultSchema } from "./schema";

export const BRIDGE_VERSION = 1;
export const NATIVE_HOST_NAME = "com.writeassist.host";
export const MAX_TEXT_UNITS = 20_000;

const id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.:-]+$/);

const fieldDescriptorSchema = z.strictObject({
  kind: z.string(),
  inputType: z.string().optional(),
  autocomplete: z.string().optional(),
  name: z.string().optional(),
  id: z.string().optional(),
  label: z.string().optional(),
  placeholder: z.string().optional(),
  inputMode: z.string().optional(),
  maxLength: z.number().int().nonnegative().optional(),
  readOnly: z.boolean().optional(),
  isPassword: z.boolean().optional(),
  isPrivateContext: z.boolean().optional(),
});

const snapshotSchema = z.strictObject({
  protocolVersion: z.literal(1),
  field: z.strictObject({
    source: z.enum(["editor", "browser", "windows"]),
    appId: z.string(),
    domain: z.string().optional(),
    fieldId: z.string(),
  }),
  revision: z.number().int().nonnegative(),
  text: z.string(),
  selection: z.strictObject({ start: z.number(), end: z.number() }).optional(),
  language: z.string(),
});

const method = <M extends string, S extends z.ZodRawShape>(name: M, params: S) =>
  z.strictObject({ method: z.literal(name), params: z.strictObject(params) });

export const requestBodySchema = z.discriminatedUnion("method", [
  method("hello", {
    versions: z.array(z.number().int()),
    browser: z.enum(["chrome", "edge", "chromium"]),
    extensionVersion: z.string(),
  }),
  method("status", {}),
  method("analyse", { field: fieldDescriptorSchema, snapshot: snapshotSchema }),
  method("cancel", { target: id }),
  method("setPaused", { paused: z.boolean() }),
  method("setSiteBlocked", { domain: z.string(), blocked: z.boolean() }),
  method("addWord", { word: z.string() }),
  method("ignoreRule", { ruleId: z.string() }),
  method("setPreferences", {
    language: z.string().optional(),
    debounceMs: z.number().int().optional(),
  }),
  method("showApp", { page: z.enum(["overview", "settings", "help"]) }),
  method("launchApp", {}),
]);

export const requestSchema = z.strictObject({
  v: z.literal(BRIDGE_VERSION),
  id,
  body: requestBodySchema,
});

export const errorCodeSchema = z.enum([
  "unsupportedVersion",
  "invalidRequest",
  "desktopUnavailable",
  "paused",
  "blocked",
  "superseded",
  "cancelled",
  "busy",
  "tooLarge",
  "grammar",
  "internal",
]);

export const statusReplySchema = z.object({
  appVersion: z.string(),
  grammarReady: z.boolean(),
  paused: z.boolean(),
  detail: z.string(),
  preferences: z.object({ language: z.string(), debounceMs: z.number().int() }),
  blockedDomains: z.array(z.string()),
});

export const replySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    data: z.object({ protocol: z.number(), appVersion: z.string() }),
  }),
  z.object({ type: z.literal("status"), data: statusReplySchema }),
  z.object({ type: z.literal("analysis"), data: analysisResultSchema }),
  z.object({ type: z.literal("done"), data: z.object({}) }),
]);

export const responseSchema = z.object({
  v: z.literal(BRIDGE_VERSION),
  id: z.string(),
  outcome: z.union([
    z.strictObject({ ok: replySchema }),
    z.strictObject({ error: z.object({ code: errorCodeSchema, message: z.string() }) }),
  ]),
});

export type RequestBody = z.infer<typeof requestBodySchema>;
export type Reply = z.infer<typeof replySchema>;
export type StatusReply = z.infer<typeof statusReplySchema>;
export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type BrowserName = "chrome" | "edge" | "chromium";

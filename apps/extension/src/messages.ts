/** Messages between content scripts, the popup and the service worker. */
import type {
  AnalysisResult,
  ErrorCode,
  FieldDescriptor,
  StatusReply,
} from "@writeassist/contracts";
import { z } from "zod";

const descriptor = z.custom<FieldDescriptor>((v) => typeof v === "object" && v !== null);
const fieldId = z.string().regex(/^[A-Za-z0-9_.-]{1,48}$/);

export const contentMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("state") }),
  z.strictObject({
    type: z.literal("analyse"),
    field: descriptor,
    fieldId,
    revision: z.number().int().nonnegative(),
    text: z.string(),
  }),
  z.strictObject({ type: z.literal("cancel"), fieldId }),
  z.strictObject({ type: z.literal("addWord"), word: z.string().max(64) }),
  z.strictObject({ type: z.literal("ignoreRule"), ruleId: z.string().max(128) }),
  z.strictObject({ type: z.literal("setPaused"), paused: z.boolean() }),
  z.strictObject({ type: z.literal("showApp") }),
]);

export const popupMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("popup.status") }),
  z.strictObject({ type: z.literal("popup.setPaused"), paused: z.boolean() }),
  z.strictObject({ type: z.literal("popup.setSite"), domain: z.string(), enabled: z.boolean() }),
  z.strictObject({
    type: z.literal("popup.setPreferences"),
    language: z.string().optional(),
    debounceMs: z.number().int().optional(),
  }),
  z.strictObject({
    type: z.literal("popup.showApp"),
    page: z.enum(["overview", "settings", "help"]),
  }),
  z.strictObject({ type: z.literal("popup.launch") }),
  z.strictObject({ type: z.literal("popup.sync") }),
]);

export type ContentMessage = z.infer<typeof contentMessageSchema>;
export type PopupMessage = z.infer<typeof popupMessageSchema>;

/** `hostMissing` means the native messaging host is not registered. */
export type FailureCode = ErrorCode | "hostMissing" | "timeout";

export type Result<T> = { ok: true; value: T } | { ok: false; code: FailureCode; message: string };

export interface SiteState {
  connected: boolean;
  grammarReady: boolean;
  paused: boolean;
  siteBlocked: boolean;
  debounceMs: number;
}

export interface PopupStatus {
  status: Result<StatusReply>;
}

export type AnalyseResult = Result<AnalysisResult>;

/** Sent from the service worker to content scripts. */
export type PushMessage = { type: "wa.stateChanged" } | { type: "wa.togglePanel" };

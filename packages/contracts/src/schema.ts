/** TypeScript mirror of `crates/wa-contracts`. Offsets are UTF-16 code units. */
import { z } from "zod";

export const PROTOCOL_VERSION = 1;

const offset = z.number().int().nonnegative();

export const textRangeSchema = z
  .strictObject({ start: offset, end: offset })
  .refine((r) => r.start <= r.end, "range is reversed");

export const fieldIdentitySchema = z.strictObject({
  source: z.enum(["editor", "browser", "windows"]),
  appId: z.string(),
  domain: z.string().optional(),
  fieldId: z.string(),
});

export const categorySchema = z.enum([
  "grammar",
  "spelling",
  "punctuation",
  "capitalization",
  "repetition",
  "clarity",
  "conciseness",
  "vocabulary",
  "tone",
]);

export const suggestionSchema = z.strictObject({
  id: z.string(),
  range: textRangeSchema,
  original: z.string(),
  replacement: z.string().nullable(),
  alternatives: z.array(z.string()),
  category: categorySchema,
  explanation: z.string(),
  engine: z.strictObject({
    provider: z.string(),
    ruleId: z.string().optional(),
    model: z.string().optional(),
  }),
});

export const analysisResultSchema = z.strictObject({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  field: fieldIdentitySchema,
  revision: offset,
  suggestions: z.array(suggestionSchema),
});

export type TextRange = z.infer<typeof textRangeSchema>;
export type FieldIdentity = z.infer<typeof fieldIdentitySchema>;
export type Category = z.infer<typeof categorySchema>;
export type Suggestion = z.infer<typeof suggestionSchema>;
export type AnalysisResult = z.infer<typeof analysisResultSchema>;

export interface TextSnapshot {
  protocolVersion: typeof PROTOCOL_VERSION;
  field: FieldIdentity;
  revision: number;
  text: string;
  selection?: TextRange;
  language: string;
}

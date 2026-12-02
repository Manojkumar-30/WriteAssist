import { describe, expect, it } from "vitest";
import analysis from "../../../fixtures/analysis-result.json";
import offsets from "../../../fixtures/offsets.json";
import fields from "../../../fixtures/privacy-fields.json";
import { analysisResultSchema, applySuggestion, evaluateField, isBoundary } from "./index";
import type { Suggestion } from "./index";

const suggestion = (start: number, end: number, original: string, replacement: string) =>
  ({
    id: "t",
    range: { start, end },
    original,
    replacement,
    alternatives: [],
    category: "grammar",
    explanation: "",
    engine: { provider: "test" },
  }) satisfies Suggestion;

describe("wire schema", () => {
  it("accepts the fixture shared with Rust", () => {
    expect(analysisResultSchema.parse(analysis)).toEqual(analysis);
  });

  it("rejects unknown keys, reversed ranges and other protocol versions", () => {
    expect(analysisResultSchema.safeParse({ ...analysis, run: "rm" }).success).toBe(false);
    expect(analysisResultSchema.safeParse({ ...analysis, protocolVersion: 2 }).success).toBe(false);
    const reversed = structuredClone(analysis);
    reversed.suggestions[0]!.range = { start: 5, end: 1 };
    expect(analysisResultSchema.safeParse(reversed).success).toBe(false);
  });
});

describe("offsets and replacement", () => {
  it.each(offsets)("$name", (c) => {
    expect(c.text.slice(c.start, c.end)).toBe(c.slice);
    const result = applySuggestion(
      c.text,
      1,
      1,
      suggestion(c.start, c.end, c.slice, c.replacement),
    );
    expect(result).toMatchObject({ ok: true, text: c.result });
  });

  it("refuses to split a surrogate pair", () => {
    expect(isBoundary("😀", 1)).toBe(false);
    expect(isBoundary("😀", 2)).toBe(true);
  });

  it("rejects stale revisions and changed text", () => {
    const s = suggestion(0, 3, "teh", "the");
    expect(applySuggestion("teh", 2, 1, s)).toEqual({ ok: false, reason: "stale" });
    expect(applySuggestion("tea", 1, 1, s)).toEqual({ ok: false, reason: "stale" });
  });
});

describe("sensitive field exclusion", () => {
  it.each(fields)("$name", (c) => {
    expect(evaluateField(c.field).allow).toBe(c.allow);
  });
});

import { describe, expect, it } from "vitest";
import type { Suggestion } from "@writeassist/contracts";
import { diffRange, segments, suggestionAt, undoable } from "./editorModel";

const make = (start: number, end: number, original: string): Suggestion => ({
  id: `${start}`,
  range: { start, end },
  original,
  replacement: "x",
  alternatives: [],
  category: "grammar",
  explanation: "",
  engine: { provider: "test" },
});

describe("editor model", () => {
  it("segments text around valid ranges and ignores stale ones", () => {
    const parts = segments("😀 teh end", [make(7, 10, "zzz"), make(3, 6, "teh")]);
    expect(parts.map((p) => [p.text, Boolean(p.suggestion)])).toEqual([
      ["😀 ", false],
      ["teh", true],
      [" end", false],
    ]);
  });

  it("finds the suggestion under the caret", () => {
    expect(suggestionAt([make(0, 3, "teh")], 2)?.id).toBe("0");
    expect(suggestionAt([make(0, 3, "teh")], 5)).toBeUndefined();
  });

  it("only offers undo while the accepted result is intact", () => {
    const history = [{ before: "teh", after: "the" }];
    expect(undoable(history, "the")).toBe(history[0]);
    expect(undoable(history, "the cat")).toBeUndefined();
  });

  it.each([
    ["I has a cat", "I have a cat"],
    ["teh", "the"],
    ["a 😀 b", "a 😃 b"],
    ["aaaa", "aa"],
    ["", "new"],
  ])("computes a minimal replacement for %j → %j", (from, to) => {
    const { start, end, insert } = diffRange(from, to);
    expect(from.slice(0, start) + insert + from.slice(end)).toBe(to);
  });

  it("keeps surrogate pairs whole", () => {
    expect(diffRange("a 😀 b", "a 😃 b")).toEqual({ start: 2, end: 4, insert: "😃" });
  });
});

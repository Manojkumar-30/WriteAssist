/** Pure decisions about suggestions, kept free of the DOM so they can be tested. */
import { applySuggestion, isValidRange } from "@writeassist/contracts";
import type { Category, Suggestion } from "@writeassist/contracts";

export type Group = "correctness" | "clarity" | "tone" | "vocabulary";

export const GROUP_LABEL: Record<Group, string> = {
  correctness: "Grammar and spelling",
  clarity: "Clarity and conciseness",
  tone: "Tone",
  vocabulary: "Vocabulary",
};

export function groupOf(category: Category): Group {
  if (category === "clarity" || category === "conciseness") return "clarity";
  if (category === "tone") return "tone";
  if (category === "vocabulary") return "vocabulary";
  return "correctness";
}

export const dismissKey = (s: Suggestion) => `${s.engine.ruleId ?? s.category}\u001f${s.original}`;

/** Keeps only suggestions that still match `text` exactly, without overlaps or repeats. */
export function usable(text: string, suggestions: Suggestion[], dismissed: Set<string>) {
  let covered = 0;
  return [...suggestions]
    .sort((a, b) => a.range.start - b.range.start)
    .filter((s) => {
      const { start, end } = s.range;
      const ok =
        start >= covered &&
        isValidRange(text, s.range) &&
        text.slice(start, end) === s.original &&
        !dismissed.has(dismissKey(s));
      if (ok) covered = end;
      return ok;
    });
}

/**
 * Plans applying every fix, last first so earlier offsets stay valid. Returns
 * undefined unless all of them apply cleanly to this snapshot without overlapping.
 */
export function planAcceptAll(text: string, suggestions: Suggestion[]) {
  const ordered = suggestions
    .filter((s) => s.replacement !== null)
    .sort((a, b) => b.range.start - a.range.start);
  let current = text;
  let limit = text.length;
  for (const s of ordered) {
    if (s.range.end > limit) return undefined;
    const result = applySuggestion(current, 0, 0, s);
    if (!result.ok) return undefined;
    current = result.text;
    limit = s.range.start;
  }
  return { ordered, result: current };
}

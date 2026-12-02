import { isValidRange } from "@writeassist/contracts";
import type { Category, Suggestion } from "@writeassist/contracts";

export type Group = "correctness" | "clarity" | "tone" | "vocabulary";

export function groupOf(category: Category): Group {
  switch (category) {
    case "clarity":
    case "conciseness":
      return "clarity";
    case "tone":
      return "tone";
    case "vocabulary":
      return "vocabulary";
    default:
      return "correctness";
  }
}

export interface Segment {
  text: string;
  suggestion?: Suggestion;
}

/** Splits `text` for highlighting; invalid or overlapping ranges are ignored. */
export function segments(text: string, suggestions: Suggestion[]): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const s of [...suggestions].sort((a, b) => a.range.start - b.range.start)) {
    const { start, end } = s.range;
    if (start < at || !isValidRange(text, s.range) || text.slice(start, end) !== s.original) {
      continue;
    }
    if (start > at) out.push({ text: text.slice(at, start) });
    out.push({ text: text.slice(start, end), suggestion: s });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export function suggestionAt(suggestions: Suggestion[], caret: number): Suggestion | undefined {
  return suggestions.find((s) => caret >= s.range.start && caret <= s.range.end);
}

export interface Edit {
  before: string;
  after: string;
}

/** Undo is offered only while the text is exactly what the accepted edit produced. */
export function undoable(history: Edit[], text: string): Edit | undefined {
  const last = history.at(-1);
  return last && last.after === text ? last : undefined;
}

/** The smallest single replacement that turns `from` into `to`. */
export function diffRange(from: string, to: string) {
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) start++;
  let end = 0;
  while (
    end < from.length - start &&
    end < to.length - start &&
    from[from.length - 1 - end] === to[to.length - 1 - end]
  ) {
    end++;
  }
  // Never cut a surrogate pair in half.
  if (start > 0 && /[\uD800-\uDBFF]/.test(from[start - 1]!)) start--;
  if (end > 0 && /[\uDC00-\uDFFF]/.test(from[from.length - end]!)) end--;
  return { start, end: from.length - end, insert: to.slice(start, to.length - end) };
}

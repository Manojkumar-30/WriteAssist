import type { Suggestion, TextRange } from "./schema";

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** False if `offset` is outside `text` or between the halves of a surrogate pair. */
export function isBoundary(text: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return false;
  return !(isHighSurrogate(text.charCodeAt(offset - 1)) && isLowSurrogate(text.charCodeAt(offset)));
}

export function isValidRange(text: string, { start, end }: TextRange): boolean {
  return start <= end && isBoundary(text, start) && isBoundary(text, end);
}

export type ApplyResult =
  | { ok: true; text: string; inserted: TextRange }
  | { ok: false; reason: "stale" | "noReplacement" };

/** The only sanctioned way to apply a suggestion: refuses anything outdated. */
export function applySuggestion(
  text: string,
  currentRevision: number,
  analysedRevision: number,
  suggestion: Suggestion,
  replacement: string | null = suggestion.replacement,
): ApplyResult {
  const { range, original } = suggestion;
  if (
    currentRevision !== analysedRevision ||
    !isValidRange(text, range) ||
    text.slice(range.start, range.end) !== original
  ) {
    return { ok: false, reason: "stale" };
  }
  if (replacement === null) return { ok: false, reason: "noReplacement" };
  return {
    ok: true,
    text: text.slice(0, range.start) + replacement + text.slice(range.end),
    inserted: { start: range.start, end: range.start + replacement.length },
  };
}

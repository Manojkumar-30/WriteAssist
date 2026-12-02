import type { FieldDescriptor } from "./privacy";
import type { Suggestion, TextRange, TextSnapshot } from "./schema";

/**
 * Contract every editor integration implements (browser adapters arrive in Phase 3).
 * `describe` must not read the field value; `snapshot` is only called after the
 * privacy decision allows it.
 */
export interface EditorAdapter {
  readonly id: string;
  describe(): FieldDescriptor;
  snapshot(): TextSnapshot;
  /** Calls back on user edits only, never for the adapter's own replacements. */
  observe(onChange: () => void): () => void;
  rects(range: TextRange): DOMRect[];
  /** Returns false when the field changed since `revision`; never writes stale text. */
  replace(revision: number, suggestion: Suggestion, replacement: string): boolean;
}

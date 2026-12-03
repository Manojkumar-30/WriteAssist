import type { FieldDescriptor } from "./privacy";
import type { TextRange } from "./schema";

export interface AdapterCapabilities {
  /** False means suggestions are shown with a copy button instead of Accept. */
  replace: boolean;
  /** Native editor undo reverses a replacement. */
  undo: boolean;
}

export type ReplaceOutcome =
  | "applied"
  /** The text or field changed since it was analysed; nothing was written. */
  | "stale"
  /** This range cannot be edited safely; nothing was changed. */
  | "unsupported";

/**
 * Contract every editor integration implements. `describe` must not read the field
 * value; `read` is only called after the privacy decision allows it.
 */
export interface EditorAdapter {
  readonly id: string;
  readonly element: Element;
  readonly capabilities: AdapterCapabilities;
  describe(): FieldDescriptor;
  read(): string;
  selection(): TextRange | undefined;
  rects(range: TextRange): DOMRect[];
  canReplace(range: TextRange): boolean;
  replace(range: TextRange, original: string, replacement: string): Promise<ReplaceOutcome>;
  /** Reverses the last replacement only if the text is still exactly its result. */
  undo(): Promise<boolean>;
  /** Calls back whenever the editor may have changed. Returns the cleanup. */
  observe(onChange: () => void): () => void;
}

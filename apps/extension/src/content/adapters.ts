/**
 * Editor adapters. Replacements go through the browser's own editing command on a
 * selection of exactly the flagged range, so frameworks see ordinary input and the
 * native undo stack keeps working. `value` and `innerHTML` are never assigned.
 */
import { isValidRange } from "@writeassist/contracts";
import type {
  AdapterCapabilities,
  EditorAdapter,
  ReplaceOutcome,
  TextRange,
} from "@writeassist/contracts";
import { describeField } from "./describe";
import type { Editable } from "./describe";
import { mapText, toDom, toOffset, toPosition } from "./textmap";

/** Lets editors that sync from `selectionchange` or mutations catch up. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

function edit(doc: Document, replacement: string): boolean {
  return replacement
    ? doc.execCommand("insertText", false, replacement)
    : doc.execCommand("delete");
}

/** Where a caret should end up after `range` became `length` units long. */
export function shiftCaret(caret: number, range: TextRange, length: number): number {
  if (caret <= range.start) return caret;
  if (caret >= range.end) return caret + length - (range.end - range.start);
  return range.start + length;
}

abstract class BaseAdapter implements EditorAdapter {
  abstract readonly id: string;
  abstract readonly capabilities: AdapterCapabilities;
  private last?: { before: string; after: string };
  constructor(readonly element: Editable) {}

  describe() {
    return describeField(this.element);
  }

  abstract read(): string;
  abstract selection(): TextRange | undefined;
  abstract rects(range: TextRange): DOMRect[];
  abstract canReplace(range: TextRange): boolean;
  protected abstract select(range: TextRange): boolean;
  protected abstract setCaret(offset: number): void;

  private matches(range: TextRange, original: string) {
    const text = this.read();
    return isValidRange(text, range) && text.slice(range.start, range.end) === original;
  }

  async replace(range: TextRange, original: string, replacement: string): Promise<ReplaceOutcome> {
    if (!this.element.isConnected || !this.matches(range, original)) return "stale";
    if (!this.capabilities.replace || !this.canReplace(range)) return "unsupported";
    const before = this.read();
    const expected = before.slice(0, range.start) + replacement + before.slice(range.end);
    const caret = this.selection()?.end;
    const doc = this.element.ownerDocument;
    this.element.focus({ preventScroll: true });
    if (!this.select(range)) return "unsupported";
    await settle();
    // The page may have changed the text or moved focus while we waited.
    if (this.read() !== before || deepActive(doc) !== this.element) return "stale";
    if (!this.select(range)) return "unsupported";
    edit(doc, replacement);
    await settle();
    const after = this.read();
    if (after !== expected) {
      if (after !== before) doc.execCommand("undo");
      return "unsupported";
    }
    this.last = { before, after };
    if (caret !== undefined) this.setCaret(shiftCaret(caret, range, replacement.length));
    return "applied";
  }

  async undo(): Promise<boolean> {
    const last = this.last;
    if (!last || !this.element.isConnected || this.read() !== last.after) return false;
    this.element.focus({ preventScroll: true });
    this.element.ownerDocument.execCommand("undo");
    await settle();
    this.last = undefined;
    return this.read() === last.before;
  }

  observe(onChange: () => void) {
    const element = this.element;
    element.addEventListener("input", onChange);
    return () => element.removeEventListener("input", onChange);
  }
}

export function deepActive(doc: Document): Element | null {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  // An editing host is focused as a whole even when the caret is in a child.
  return active;
}

const MIRRORED = [
  "boxSizing",
  "width",
  "height",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariant",
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textTransform",
  "textIndent",
  "textAlign",
  "direction",
  "tabSize",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
] as const;

/** `<input>` and `<textarea>`. */
export class TextControlAdapter extends BaseAdapter {
  readonly id: string;
  readonly capabilities = { replace: true, undo: true };

  constructor(
    private readonly control: HTMLInputElement | HTMLTextAreaElement,
    /** Where the measuring mirror is placed; our own shadow root, never the page. */
    private readonly scratch: ParentNode,
  ) {
    super(control);
    this.id = control.localName;
  }

  read() {
    return this.control.value;
  }

  selection() {
    const { selectionStart: start, selectionEnd: end } = this.control;
    return start === null || end === null ? undefined : { start, end };
  }

  canReplace() {
    return !this.control.readOnly && !this.control.disabled;
  }

  protected select(range: TextRange) {
    this.control.setSelectionRange(range.start, range.end);
    return this.control.selectionStart === range.start && this.control.selectionEnd === range.end;
  }

  protected setCaret(offset: number) {
    this.control.setSelectionRange(offset, offset);
  }

  /** Browsers expose no text geometry for form controls, so lay out a hidden copy. */
  rects(range: TextRange): DOMRect[] {
    const control = this.control;
    const view = control.ownerDocument.defaultView!;
    const style = view.getComputedStyle(control);
    const box = control.getBoundingClientRect();
    const mirror = control.ownerDocument.createElement("div");
    for (const property of MIRRORED) mirror.style[property] = style[property];
    const scale = control.offsetWidth ? box.width / control.offsetWidth : 1;
    const single = control.localName === "input";
    Object.assign(mirror.style, {
      position: "fixed",
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${control.offsetWidth}px`,
      height: `${control.offsetHeight}px`,
      transform: scale === 1 ? "" : `scale(${scale})`,
      transformOrigin: "0 0",
      overflow: "hidden",
      visibility: "hidden",
      borderStyle: "solid",
      margin: "0",
      boxSizing: "border-box",
      whiteSpace: single ? "pre" : "pre-wrap",
      overflowWrap: single ? "normal" : "break-word",
    });
    if (single) {
      // Inputs centre their single line vertically.
      const inner =
        control.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      mirror.style.lineHeight = `${inner}px`;
    } else {
      const scrollbar =
        control.offsetWidth -
        control.clientWidth -
        parseFloat(style.borderLeftWidth) -
        parseFloat(style.borderRightWidth);
      mirror.style.paddingRight = `${parseFloat(style.paddingRight) + Math.max(0, scrollbar)}px`;
    }
    const node = control.ownerDocument.createTextNode(`${control.value}\u200b`);
    mirror.append(node);
    this.scratch.append(mirror);
    mirror.scrollTop = control.scrollTop;
    mirror.scrollLeft = control.scrollLeft;
    const measure = control.ownerDocument.createRange();
    measure.setStart(node, Math.min(range.start, node.length));
    measure.setEnd(node, Math.min(range.end, node.length));
    const found = clip([...measure.getClientRects()], box);
    mirror.remove();
    return found;
  }
}

export function clip(rects: DOMRect[], bounds: DOMRect): DOMRect[] {
  return rects.flatMap((r) => {
    const left = Math.max(r.left, bounds.left);
    const right = Math.min(r.right, bounds.right);
    const inside = r.bottom > bounds.top + 2 && r.bottom <= bounds.bottom + 4;
    return inside && right - left > 1 ? [new DOMRect(left, r.top, right - left, r.height)] : [];
  });
}

interface RichKind {
  id: string;
  selector: string;
  replace: boolean;
}

/**
 * Rich editors keep their own document model. Replacement is enabled only where it
 * has been verified; the others get highlights and a copy button.
 */
const RICH_EDITORS: RichKind[] = [
  { id: "prosemirror", selector: ".ProseMirror", replace: true },
  { id: "lexical", selector: "[data-lexical-editor]", replace: false },
  { id: "slate", selector: "[data-slate-editor]", replace: false },
  { id: "draft", selector: ".public-DraftEditor-content", replace: false },
  { id: "quill", selector: ".ql-editor", replace: false },
  { id: "ckeditor", selector: ".ck-editor__editable, .cke_editable", replace: false },
];

export class ContentEditableAdapter extends BaseAdapter {
  readonly id: string;
  readonly capabilities: AdapterCapabilities;

  constructor(element: HTMLElement) {
    super(element);
    const kind = RICH_EDITORS.find((k) => element.matches(k.selector));
    this.id = kind?.id ?? "contenteditable";
    const replace = kind?.replace ?? true;
    this.capabilities = { replace, undo: replace };
  }

  private map() {
    return mapText(this.element);
  }

  read() {
    return this.map().text;
  }

  private domSelection(): Selection | null {
    const root = this.element.getRootNode() as Document & { getSelection?: () => Selection | null };
    return root.getSelection?.() ?? this.element.ownerDocument.getSelection();
  }

  selection() {
    const selection = this.domSelection();
    if (!selection?.anchorNode || !selection.focusNode) return undefined;
    const map = this.map();
    const a = toOffset(map, selection.anchorNode, selection.anchorOffset);
    const b = toOffset(map, selection.focusNode, selection.focusOffset);
    return a === undefined || b === undefined
      ? undefined
      : { start: Math.min(a, b), end: Math.max(a, b) };
  }

  canReplace(range: TextRange) {
    return this.capabilities.replace && (toDom(this.map(), range)?.editable ?? false);
  }

  rects(range: TextRange) {
    const found = toDom(this.map(), range);
    if (!found) return [];
    const measure = this.element.ownerDocument.createRange();
    measure.setStart(found.startNode, found.startOffset);
    measure.setEnd(found.endNode, found.endOffset);
    return clip([...measure.getClientRects()], this.element.getBoundingClientRect());
  }

  protected select(range: TextRange) {
    const found = toDom(this.map(), range);
    const selection = this.domSelection();
    if (!found?.editable || !selection) return false;
    selection.setBaseAndExtent(found.startNode, found.startOffset, found.endNode, found.endOffset);
    return true;
  }

  protected setCaret(offset: number) {
    const position = toPosition(this.map(), offset);
    if (position) this.domSelection()?.collapse(...position);
  }

  override observe(onChange: () => void) {
    const stop = super.observe(onChange);
    // Editors also change their DOM without input events (send buttons, collaboration).
    const observer = new MutationObserver(onChange);
    observer.observe(this.element, { childList: true, characterData: true, subtree: true });
    return () => {
      stop();
      observer.disconnect();
    };
  }
}

export function adapterFor(element: Editable, scratch: ParentNode): EditorAdapter {
  return element.localName === "input" || element.localName === "textarea"
    ? new TextControlAdapter(element as HTMLInputElement, scratch)
    : new ContentEditableAdapter(element);
}

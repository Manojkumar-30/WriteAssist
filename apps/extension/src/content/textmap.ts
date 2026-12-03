/**
 * Maps a contenteditable DOM to plain text and back, in UTF-16 offsets. The DOM is
 * only read here.
 */
import type { TextRange } from "@writeassist/contracts";

export interface Segment {
  node: Text;
  start: number;
  end: number;
  /** Inside a non-editable island (a mention, an embed): readable, never edited. */
  locked: boolean;
}

export interface TextMap {
  text: string;
  segments: Segment[];
}

const BLOCKS = new Set(
  "address article aside blockquote div dl dt dd figure footer h1 h2 h3 h4 h5 h6 header li main nav ol p pre section table tr ul".split(
    " ",
  ),
);
const SKIPPED = new Set(["script", "style", "template", "noscript", "select", "textarea"]);

export function mapText(root: HTMLElement): TextMap {
  let text = "";
  let pendingBreak = false;
  const segments: Segment[] = [];

  const flush = () => {
    if (pendingBreak && text !== "") text += text.endsWith("\n") ? "\n" : "\n\n";
    pendingBreak = false;
  };

  const walk = (node: Node, locked: boolean) => {
    if (node.nodeType === 3) {
      const value = (node as Text).data;
      if (!value) return;
      flush();
      // A non-breaking space is what typing two spaces produces; length is unchanged.
      const clean = value.replace(/\u00a0/g, " ");
      segments.push({
        node: node as Text,
        start: text.length,
        end: text.length + clean.length,
        locked,
      });
      text += clean;
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    const tag = element.localName;
    if (SKIPPED.has(tag)) return;
    if (tag === "br") {
      // A trailing <br> only keeps an empty line open.
      if (element.nextSibling) {
        flush();
        text += "\n";
      } else if (element.parentElement && element.parentElement !== root) {
        if (element.parentElement.childNodes.length === 1) {
          flush();
          pendingBreak = true;
        }
      }
      return;
    }
    const block = BLOCKS.has(tag);
    if (block && text !== "") pendingBreak = true;
    const island = locked || element.getAttribute("contenteditable") === "false";
    for (const child of element.childNodes) walk(child, island);
    if (block && text !== "") pendingBreak = true;
  };

  for (const child of root.childNodes) walk(child, false);
  return { text, segments };
}

export interface DomRange {
  startNode: Text;
  startOffset: number;
  endNode: Text;
  endOffset: number;
  /** True when one editable text node holds the whole range, so formatting survives. */
  editable: boolean;
}

export function toDom(map: TextMap, range: TextRange): DomRange | undefined {
  const first = map.segments.find((s) => range.start >= s.start && range.start < s.end);
  const last = map.segments.find((s) => range.end > s.start && range.end <= s.end);
  if (!first || !last || range.end <= range.start) return undefined;
  return {
    startNode: first.node,
    startOffset: range.start - first.start,
    endNode: last.node,
    endOffset: range.end - last.start,
    editable: first === last && !first.locked,
  };
}

/** The plain-text offset of a DOM position, if it falls inside a mapped text node. */
export function toOffset(map: TextMap, node: Node, offset: number): number | undefined {
  const segment = map.segments.find((s) => s.node === node);
  return segment ? Math.min(segment.start + offset, segment.end) : undefined;
}

export function toPosition(map: TextMap, offset: number): [Text, number] | undefined {
  const segment = map.segments.find((s) => offset >= s.start && offset <= s.end);
  return segment ? [segment.node, offset - segment.start] : undefined;
}

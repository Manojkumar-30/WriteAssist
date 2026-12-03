/** Positions our floating controls without covering the page's own. */

const SIZE = 24;
const INTERACTIVE = "button, a[href], input, textarea, select, summary, [role=button]";

export interface Point {
  left: number;
  top: number;
}

/**
 * Candidate spots, best first: straddling the field's top-right edge, then beside
 * it, then inside its corners. Send buttons usually sit below or to the right.
 */
export function badgeCandidates(field: DOMRect): Point[] {
  return [
    { left: field.right - SIZE - 6, top: field.top - SIZE / 2 - 2 },
    { left: field.right + 4, top: field.top },
    { left: field.right - SIZE - 6, top: field.top + 4 },
    { left: field.left - SIZE - 4, top: field.top },
    { left: field.right - SIZE - 6, top: field.bottom - SIZE - 4 },
  ];
}

export function clampToViewport(p: Point, width: number, height: number): Point {
  return {
    left: Math.max(4, Math.min(p.left, innerWidth - width - 4)),
    top: Math.max(4, Math.min(p.top, innerHeight - height - 4)),
  };
}

export function placeBadge(badge: HTMLElement, field: DOMRect, anchor: Element, host: Element) {
  const free = (p: Point) =>
    [
      [p.left + 2, p.top + 2],
      [p.left + SIZE - 2, p.top + SIZE - 2],
      [p.left + SIZE / 2, p.top + SIZE / 2],
    ].every(([x, y]) => {
      const hit = document.elementsFromPoint(x!, y!).find((e) => e !== host && !host.contains(e));
      const control = hit?.closest(INTERACTIVE);
      return !control || control === anchor || control.contains(anchor);
    });
  const spots = badgeCandidates(field).map((p) => clampToViewport(p, SIZE, SIZE));
  const spot = spots.find(free) ?? spots[0]!;
  badge.style.left = `${spot.left}px`;
  badge.style.top = `${spot.top}px`;
}

/** Puts a popover below `near`, or above when there is no room. */
export function place(popover: HTMLElement, near: DOMRect) {
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const below = near.bottom + 6;
  const top = below + height <= innerHeight ? below : near.top - height - 6;
  const spot = clampToViewport({ left: near.right - width, top }, width, height);
  popover.style.left = `${spot.left}px`;
  popover.style.top = `${spot.top}px`;
}

/**
 * Everything WriteAssist draws on a page, inside one shadow root. Page text only
 * ever enters the DOM through `textContent`. Synthetic (untrusted) events are
 * ignored, so page scripts cannot press our buttons.
 */
import type { Suggestion } from "@writeassist/contracts";
import { GROUP_LABEL, groupOf } from "./logic";
import type { Group } from "./logic";
import css from "./overlay.css?inline";
import { place, placeBadge } from "./placement";

export type BadgeState =
  "connected" | "checking" | "clean" | "suggestions" | "paused" | "disconnected" | "excluded";

export interface Item {
  suggestion: Suggestion;
  canReplace: boolean;
}

export interface View {
  state: BadgeState;
  message: string;
  items: Item[];
  canUndo: boolean;
  canAcceptAll: boolean;
}

export interface Actions {
  accept(s: Suggestion, replacement: string): void;
  copy(text: string): void;
  dismiss(s: Suggestion): void;
  ignoreRule(s: Suggestion): void;
  addWord(s: Suggestion): void;
  acceptAll(): void;
  undo(): void;
  setPaused(paused: boolean): void;
  openApp(): void;
  returnFocus(): void;
}

type Open = { kind: "panel" } | { kind: "card"; id: string; at: DOMRect } | undefined;

const SYMBOL: Record<BadgeState, string> = {
  connected: "W",
  checking: "…",
  clean: "✓",
  suggestions: "",
  paused: "II",
  disconnected: "!",
  excluded: "–",
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export class Overlay {
  private readonly host = document.createElement("writeassist-overlay");
  readonly root: ShadowRoot;
  private readonly layer = el("div", "layer");
  private readonly marks = el("div");
  private readonly badge = el("button", "badge");
  private popover?: HTMLElement;
  private open: Open;
  private view?: View;
  private anchor?: Element;

  constructor(
    private readonly actions: Actions,
    testing: boolean,
  ) {
    // Closed in real builds; the test build is open so tests can look inside.
    this.root = this.host.attachShadow({ mode: testing ? "open" : "closed" });
    this.host.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;overflow:visible";
    const style = el("style");
    style.textContent = css;
    this.badge.type = "button";
    this.layer.append(this.marks, this.badge);
    this.root.append(style, this.layer);
    this.press(this.badge, () => this.togglePanel());
    // Keep focus (and the caret) in the field while the mouse uses our controls.
    this.layer.addEventListener("mousedown", (e) => e.preventDefault());
    this.layer.addEventListener("keydown", (e) => {
      // Nothing typed into our controls may reach the page's shortcuts or forms.
      e.stopPropagation();
      if (e.key === "Escape") {
        this.close();
        this.actions.returnFocus();
      }
    });
    this.hide();
  }

  owns(node: unknown) {
    return node === this.host;
  }

  private mount() {
    if (!this.host.isConnected) document.documentElement.append(this.host);
  }

  private press(button: HTMLElement, action: () => void) {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted) action();
    });
  }

  private button(label: string, action: () => void, className = "action") {
    const button = el("button", className, label);
    button.type = "button";
    this.press(button, action);
    return button;
  }

  show(anchor: Element, view: View) {
    this.mount();
    this.anchor = anchor;
    this.view = view;
    this.layer.hidden = false;
    const count = view.items.length;
    this.badge.dataset.state = view.state;
    this.badge.textContent = view.state === "suggestions" ? String(count) : SYMBOL[view.state];
    const label = `WriteAssist: ${view.message}`;
    this.badge.setAttribute("aria-label", label);
    this.badge.title = label;
    this.badge.setAttribute("aria-expanded", String(this.open?.kind === "panel"));
    if (this.open?.kind === "card" && !view.items.some((i) => i.suggestion.id === this.cardId())) {
      this.open = undefined;
    }
    this.render();
  }

  /** Redraws underlines and keeps the badge and popover beside the field. */
  position(rectsFor: (s: Suggestion) => DOMRect[]) {
    if (!this.view || !this.anchor) return;
    const nodes: HTMLElement[] = [];
    for (const { suggestion } of this.view.items) {
      for (const rect of rectsFor(suggestion)) {
        const mark = el("div", `mark ${groupOf(suggestion.category)}`);
        mark.dataset.id = suggestion.id;
        Object.assign(mark.style, {
          left: `${rect.left}px`,
          top: `${rect.bottom - 3}px`,
          width: `${rect.width}px`,
        });
        nodes.push(mark);
      }
    }
    this.marks.replaceChildren(...nodes);
    const field = this.anchor.getBoundingClientRect();
    const visible =
      field.width > 0 && field.bottom > 0 && field.top < innerHeight && field.right > 0;
    this.badge.hidden = !visible;
    if (visible) placeBadge(this.badge, field, this.anchor, this.host);
    this.placePopover();
  }

  private placePopover() {
    if (!this.popover) return;
    const near = this.open?.kind === "card" ? this.open.at : this.badge.getBoundingClientRect();
    place(this.popover, near);
  }

  private cardId() {
    return this.open?.kind === "card" ? this.open.id : undefined;
  }

  openCard(id: string, at: DOMRect) {
    this.open = { kind: "card", id, at };
    this.render();
  }

  togglePanel(focus = false) {
    this.open = this.open?.kind === "panel" ? undefined : { kind: "panel" };
    this.badge.setAttribute("aria-expanded", String(this.open?.kind === "panel"));
    this.render();
    if (focus) this.popover?.querySelector("button")?.focus();
  }

  close() {
    this.open = undefined;
    this.badge.setAttribute("aria-expanded", "false");
    this.render();
  }

  private card({ suggestion: s, canReplace }: Item) {
    const box = el("div", "item");
    const change = el("p");
    change.append(el("del", "", s.original));
    if (s.replacement !== null) {
      change.append(" → ", el("strong", "", s.replacement || "(remove)"));
    }
    box.append(
      el("h3", "", `${s.category} · ${GROUP_LABEL[groupOf(s.category)]}`),
      change,
      el("p", "muted", s.explanation),
    );
    const row = el("div", "row");
    if (s.replacement !== null) {
      const fix = s.replacement;
      row.append(
        canReplace
          ? this.button("Accept", () => this.actions.accept(s, fix), "action primary")
          : this.button("Copy fix", () => this.actions.copy(fix), "action primary"),
      );
      for (const other of s.alternatives.slice(1, 5)) {
        row.append(
          this.button(other || "(remove)", () =>
            canReplace ? this.actions.accept(s, other) : this.actions.copy(other),
          ),
        );
      }
    }
    row.append(this.button("Dismiss", () => this.actions.dismiss(s)));
    if (s.engine.ruleId) row.append(this.button("Ignore rule", () => this.actions.ignoreRule(s)));
    if (s.category === "spelling" && !/\s/.test(s.original)) {
      row.append(this.button("Add to dictionary", () => this.actions.addWord(s)));
    }
    box.append(row);
    if (!canReplace && s.replacement !== null) {
      box.append(el("p", "muted", "This editor cannot be changed safely. Copy and paste instead."));
    }
    return box;
  }

  private render() {
    const view = this.view;
    const focused = this.root.activeElement?.textContent;
    this.popover?.remove();
    this.popover = undefined;
    if (!this.open || !view) return;
    const popover = el("div", "popover");
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "WriteAssist suggestions");
    const status = el("p", "muted", view.message);
    status.setAttribute("role", "status");
    if (this.open.kind === "card") {
      const id = this.open.id;
      const item = view.items.find((i) => i.suggestion.id === id);
      if (!item) return;
      popover.append(this.card(item));
      const row = el("div", "row");
      row.append(this.button("Close", () => this.close()));
      popover.append(row);
    } else {
      popover.append(el("h2", "", "WriteAssist"), status);
      const groups = new Map<Group, Item[]>();
      for (const item of view.items) {
        const group = groupOf(item.suggestion.category);
        groups.set(group, [...(groups.get(group) ?? []), item]);
      }
      for (const [group, items] of groups) {
        popover.append(el("h3", "", `${GROUP_LABEL[group]} (${items.length})`));
        popover.append(...items.map((item) => this.card(item)));
      }
      const row = el("div", "row");
      if (view.canAcceptAll) row.append(this.button("Accept all", () => this.actions.acceptAll()));
      if (view.canUndo) row.append(this.button("Undo last change", () => this.actions.undo()));
      const paused = view.state === "paused";
      row.append(
        this.button(paused ? "Resume" : "Pause", () => this.actions.setPaused(!paused)),
        this.button("Settings", () => this.actions.openApp()),
        this.button("Close", () => this.close()),
      );
      popover.append(row);
    }
    this.popover = popover;
    this.layer.append(popover);
    this.placePopover();
    if (focused) {
      [...popover.querySelectorAll("button")].find((b) => b.textContent === focused)?.focus();
    }
  }

  hide() {
    this.open = undefined;
    this.view = undefined;
    this.anchor = undefined;
    this.popover?.remove();
    this.popover = undefined;
    this.marks.replaceChildren();
    this.layer.hidden = true;
  }

  destroy() {
    this.hide();
    this.host.remove();
  }
}

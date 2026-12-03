/** Follows the focused field: privacy check, debounce, analysis, display, replacement. */
import { MAX_TEXT_UNITS } from "@writeassist/contracts";
import type { EditorAdapter, Suggestion } from "@writeassist/contracts";
import type { AnalyseResult, ContentMessage, PushMessage, SiteState } from "../messages";
import { adapterFor, deepActive } from "./adapters";
import { describeField, editableFrom, EXCLUSION_TEXT, judge } from "./describe";
import type { Editable } from "./describe";
import { dismissKey, planAcceptAll, usable } from "./logic";
import { Overlay } from "./overlay";
import type { BadgeState, View } from "./overlay";

/** How often the focused field alone is compared, to catch scripted changes. */
const WATCH_MS = 600;

type Send = <T>(message: ContentMessage) => Promise<T>;

interface Field {
  readonly id: string;
  readonly element: Editable;
  /** Absent for excluded fields: nothing about their content is ever read. */
  adapter?: EditorAdapter;
  revision: number;
  text: string;
  analysed: number;
  suggestions: Suggestion[];
  dismissed: Set<string>;
  state: BadgeState;
  message: string;
  debounceMs: number;
  composing: boolean;
  canUndo: boolean;
  applying: boolean;
  timer?: ReturnType<typeof setTimeout>;
  cleanup: (() => void)[];
}

export function startController(send: Send, testing: boolean) {
  let field: Field | undefined;
  let counter = 0;
  const documentId = crypto.randomUUID().slice(0, 12);
  const listeners = new AbortController();
  let frame = 0;

  const overlay = new Overlay(
    {
      accept: (s, replacement) => void accept(s, replacement),
      acceptAll: () => void acceptAll(),
      copy: (text) =>
        void navigator.clipboard.writeText(text).then(
          () => note("Copied. Paste it where you want it."),
          () => note("The page did not allow copying."),
        ),
      dismiss: (s) => {
        if (!field) return;
        field.dismissed.add(dismissKey(s));
        field.suggestions = field.suggestions.filter((o) => dismissKey(o) !== dismissKey(s));
        summarise(field);
      },
      ignoreRule: (s) => {
        if (s.engine.ruleId) void change({ type: "ignoreRule", ruleId: s.engine.ruleId });
      },
      addWord: (s) => void change({ type: "addWord", word: s.original }),
      undo: () => void undo(),
      setPaused: (paused) => void change({ type: "setPaused", paused }),
      openApp: () => void send({ type: "showApp" }),
      returnFocus: () => field?.element.focus({ preventScroll: true }),
    },
    testing,
  );

  function view(f: Field): View {
    const items = f.suggestions.map((suggestion) => ({
      suggestion,
      canReplace: f.adapter?.canReplace(suggestion.range) ?? false,
    }));
    const fixes = items.filter((i) => i.suggestion.replacement !== null);
    return {
      state: f.state,
      message: f.message,
      items,
      canUndo: f.canUndo,
      canAcceptAll: fixes.length > 1 && fixes.every((i) => i.canReplace),
    };
  }

  function draw() {
    if (!field) return;
    overlay.show(field.element, view(field));
    reposition();
  }

  function reposition() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      overlay.position((s) => field?.adapter?.rects(s.range) ?? []);
    });
  }

  function set(f: Field, state: BadgeState, message: string) {
    f.state = state;
    f.message = message;
    if (f === field) draw();
  }

  function note(message: string) {
    if (field) set(field, field.state, message);
  }

  function summarise(f: Field) {
    const n = f.suggestions.length;
    if (n === 0) set(f, "clean", "No suggestions.");
    else set(f, "suggestions", `${n} suggestion${n === 1 ? "" : "s"}`);
  }

  function clear(f: Field) {
    clearTimeout(f.timer);
    f.suggestions = [];
    f.analysed = -1;
  }

  function end() {
    const f = field;
    if (!f) return;
    clear(f);
    f.cleanup.forEach((stop) => stop());
    if (f.adapter) void send({ type: "cancel", fieldId: f.id }).catch(() => {});
    field = undefined;
    overlay.hide();
  }

  async function begin(element: Editable) {
    end();
    const f: Field = {
      id: `${documentId}.${++counter}`,
      element,
      revision: 0,
      text: "",
      analysed: -1,
      suggestions: [],
      dismissed: new Set(),
      state: "connected",
      message: "Ready.",
      debounceMs: 500,
      composing: false,
      canUndo: false,
      applying: false,
      cleanup: [],
    };
    field = f;
    await refresh(f);
  }

  /** Re-evaluates whether this field may be checked; reads text only if it may. */
  async function refresh(f: Field) {
    const verdict = judge(f.element);
    if (!verdict.allow) {
      release(f);
      // Nothing is drawn on a password field: it often has its own reveal button.
      if (verdict.reason === "password") overlay.hide();
      else set(f, "excluded", EXCLUSION_TEXT[verdict.reason]);
      return;
    }
    const state = await send<SiteState>({ type: "state" });
    if (field !== f) return;
    f.debounceMs = state.debounceMs;
    if (state.siteBlocked) {
      release(f);
      return set(f, "excluded", "WriteAssist is turned off for this website.");
    }
    if (state.paused) {
      release(f);
      return set(f, "paused", "Checking is paused.");
    }
    if (!f.adapter) attach(f);
    f.text = f.adapter!.read();
    if (!state.connected) {
      return set(f, "disconnected", "WriteAssist is not running. Open it from the toolbar button.");
    }
    schedule(f, 0);
  }

  function release(f: Field) {
    clear(f);
    f.cleanup.forEach((stop) => stop());
    f.cleanup = [];
    f.adapter = undefined;
    f.text = "";
  }

  function attach(f: Field) {
    const adapter = adapterFor(f.element, overlay.root);
    f.adapter = adapter;
    const onChange = () => changed(f);
    f.cleanup.push(adapter.observe(onChange));
    const composition = (active: boolean) => () => {
      f.composing = active;
      if (!active) changed(f, true);
    };
    const started = composition(true);
    const ended = composition(false);
    f.element.addEventListener("compositionstart", started);
    f.element.addEventListener("compositionend", ended);
    const resized = new ResizeObserver(reposition);
    resized.observe(f.element);
    const watch = setInterval(() => {
      if (!f.element.isConnected) end();
      else changed(f);
    }, WATCH_MS);
    f.cleanup.push(() => {
      f.element.removeEventListener("compositionstart", started);
      f.element.removeEventListener("compositionend", ended);
      resized.disconnect();
      clearInterval(watch);
    });
  }

  function changed(f: Field, force = false) {
    if (field !== f || !f.adapter) return;
    const text = f.adapter.read();
    if (text === f.text && !force) return;
    f.text = text;
    f.revision++;
    // Anything shown refers to the old text: remove it immediately.
    clear(f);
    // Our own replacement keeps the panel open, so the next fix and undo stay at hand.
    if (!f.applying) {
      f.canUndo = false;
      overlay.close();
    }
    set(f, "checking", "Checking…");
    schedule(f, f.debounceMs);
  }

  function schedule(f: Field, delay: number) {
    clearTimeout(f.timer);
    f.timer = setTimeout(() => void analyse(f), delay);
  }

  async function analyse(f: Field) {
    if (field !== f || !f.adapter || f.composing) return;
    // Attributes can change after focus (a text box turned into a password box).
    const descriptor = describeField(f.element);
    if (!judge(f.element, descriptor).allow) return refresh(f);
    const text = f.adapter.read();
    const revision = f.revision;
    if (!text.trim()) return set(f, "clean", "Start typing to check your writing.");
    if (text.length > MAX_TEXT_UNITS) {
      return set(f, "excluded", "This text is too long to check at once.");
    }
    set(f, "checking", "Checking…");
    const result = await send<AnalyseResult>({
      type: "analyse",
      field: descriptor,
      fieldId: f.id,
      revision,
      text,
    });
    if (field !== f || f.revision !== revision || f.adapter?.read() !== text) return;
    if (!result.ok) {
      switch (result.code) {
        case "cancelled":
        case "superseded":
          return;
        case "paused":
          return set(f, "paused", result.message);
        case "blocked":
        case "tooLarge":
          return set(f, "excluded", result.message);
        case "busy":
          return schedule(f, 1500);
        default:
          return set(f, "disconnected", result.message);
      }
    }
    if (result.value.revision !== revision) return;
    f.analysed = revision;
    f.suggestions = usable(text, result.value.suggestions, f.dismissed);
    summarise(f);
  }

  /** True while `f` is still the focused, unchanged field that was analysed. */
  const current = (f: Field) =>
    field === f && f.element.isConnected && f.analysed === f.revision && f.adapter !== undefined;

  async function apply(f: Field, s: Suggestion, replacement: string) {
    const outcome = await f.adapter!.replace(s.range, s.original, replacement);
    if (outcome === "stale") note("The text changed, so nothing was applied.");
    if (outcome === "unsupported") note("This text cannot be changed safely. Use Copy instead.");
    return outcome === "applied";
  }

  async function accept(s: Suggestion, replacement: string) {
    const f = field;
    if (!f || !current(f) || !f.suggestions.some((o) => o.id === s.id)) return;
    f.applying = true;
    const done = await apply(f, s, replacement);
    if (done) {
      f.canUndo = true;
      changed(f);
    }
    f.applying = false;
    draw();
  }

  async function acceptAll() {
    const f = field;
    if (!f || !current(f)) return;
    const plan = planAcceptAll(f.adapter!.read(), f.suggestions);
    if (!plan) return note("These changes overlap. Accept them one at a time.");
    f.applying = true;
    for (const s of plan.ordered) {
      if (field !== f || !(await apply(f, s, s.replacement!))) break;
    }
    // Each fix is its own undo step, so a single "undo" is not offered here.
    f.canUndo = false;
    changed(f);
    f.applying = false;
  }

  async function undo() {
    const f = field;
    if (!f?.adapter || !f.canUndo) return;
    f.applying = true;
    if (!(await f.adapter.undo())) note("There is nothing safe to undo.");
    f.canUndo = false;
    changed(f);
    f.applying = false;
  }

  async function change(message: ContentMessage) {
    await send(message);
    if (field) await refresh(field);
  }

  const options = { capture: true, signal: listeners.signal } as const;

  const focusOn = (target: EventTarget | undefined) => {
    if (overlay.owns(target)) return;
    const element = editableFrom(target);
    if (element && element !== field?.element) void begin(element);
  };

  document.addEventListener("focusin", (e) => focusOn(e.composedPath()[0]), options);
  // A field typed into without a fresh focus event (focused before we loaded).
  document.addEventListener("input", (e) => focusOn(e.composedPath()[0]), options);
  document.addEventListener(
    "focusout",
    () => {
      setTimeout(() => {
        if (!field || !document.hasFocus()) return;
        const active = deepActive(document);
        // A closed shadow root reports its host, which is our own overlay.
        if (overlay.owns(active) || overlay.owns(document.activeElement)) return;
        if (active !== field.element) end();
      });
    },
    options,
  );
  document.addEventListener(
    "click",
    (e) => {
      const f = field;
      const path = e.composedPath();
      // Clicks on our own controls are handled by those controls.
      if (!f?.adapter || !e.isTrusted || path.some((node) => overlay.owns(node))) return;
      if (!path.includes(f.element)) return overlay.close();
      for (const s of f.suggestions) {
        const hit = f.adapter
          .rects(s.range)
          .find(
            (r) =>
              e.clientX >= r.left &&
              e.clientX <= r.right &&
              e.clientY >= r.top &&
              e.clientY <= r.bottom + 4,
          );
        if (hit) return overlay.openCard(s.id, hit);
      }
      overlay.close();
    },
    options,
  );
  document.addEventListener("scroll", reposition, { ...options, passive: true });
  window.addEventListener("resize", reposition, { signal: listeners.signal });
  window.visualViewport?.addEventListener("resize", reposition, { signal: listeners.signal });
  window.visualViewport?.addEventListener("scroll", reposition, { signal: listeners.signal });

  focusOn(deepActive(document) ?? undefined);

  return {
    push(message: PushMessage) {
      if (!field) return;
      if (message.type === "wa.stateChanged") void refresh(field);
      else overlay.togglePanel(true);
    },
    stop() {
      end();
      listeners.abort();
      cancelAnimationFrame(frame);
      overlay.destroy();
    },
  };
}

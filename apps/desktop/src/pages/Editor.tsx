import { applySuggestion } from "@writeassist/contracts";
import type { Suggestion } from "@writeassist/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorKind, errorMessage } from "../api";
import { diffRange, groupOf, segments, suggestionAt, undoable } from "../editorModel";
import type { Edit } from "../editorModel";

export interface Draft {
  text: string;
  revision: number;
  history: Edit[];
  dismissed: string[];
}

export const emptyDraft: Draft = { text: "", revision: 0, history: [], dismissed: [] };

const dismissKey = (s: Suggestion) => `${s.engine.ruleId ?? s.category}\u001f${s.original}`;

interface Props {
  draft: Draft;
  setDraft: (update: (d: Draft) => Draft) => void;
  paused: boolean;
  debounceMs: number;
}

export function Editor({ draft, setDraft, paused, debounceMs }: Props) {
  const { text, revision, history, dismissed } = draft;
  const [analysis, setAnalysis] = useState<{ revision: number; items: Suggestion[] }>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [activeId, setActiveId] = useState<string>();
  const [retry, setRetry] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const marks = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const latest = useRef(revision);
  latest.current = revision;

  useEffect(() => {
    if (paused || !text.trim()) {
      setBusy(false);
      setMessage("");
      return;
    }
    const timer = setTimeout(async () => {
      if (composing.current) return;
      setBusy(true);
      try {
        const result = await api.analyse(text, revision);
        if (result.revision !== latest.current) return;
        setAnalysis({ revision: result.revision, items: result.suggestions });
        setMessage("");
      } catch (error) {
        if (errorKind(error) === "superseded" || revision !== latest.current) return;
        setAnalysis(undefined);
        setMessage(errorMessage(error));
      }
      setBusy(false);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [text, revision, paused, debounceMs, retry]);

  const items = useMemo(
    () =>
      !paused && analysis?.revision === revision
        ? analysis.items.filter((s) => !dismissed.includes(dismissKey(s)))
        : [],
    [analysis, revision, dismissed, paused],
  );

  const change = (next: string) =>
    setDraft((d) => (next === d.text ? d : { ...d, text: next, revision: d.revision + 1 }));

  /** Edits through the browser's editing command so Ctrl+Z keeps working. */
  const write = (next: string) => {
    const element = area.current;
    if (!element) return;
    const { start, end, insert } = diffRange(element.value, next);
    element.focus();
    element.setSelectionRange(start, end);
    const done = document.execCommand(insert ? "insertText" : "delete", false, insert);
    if (!done || element.value !== next) change(next);
  };

  const accept = (s: Suggestion, replacement: string) => {
    const current = area.current?.value ?? text;
    const result = applySuggestion(current, revision, analysis?.revision ?? -1, s, replacement);
    if (!result.ok) {
      setMessage("The text changed, so that suggestion was not applied.");
      return;
    }
    write(result.text);
    area.current?.setSelectionRange(result.inserted.end, result.inserted.end);
    setDraft((d) => ({ ...d, history: [...d.history, { before: current, after: result.text }] }));
    void api.record("accepted");
  };

  const undo = () => {
    const edit = undoable(history, text);
    if (!edit) return;
    write(edit.before);
    setDraft((d) => ({ ...d, history: d.history.slice(0, -1) }));
  };

  const dismiss = (s: Suggestion) => {
    setDraft((d) => ({ ...d, dismissed: [...d.dismissed, dismissKey(s)] }));
    void api.record("dismissed");
  };

  const learn = async (s: Suggestion) => {
    try {
      await api.addWord(s.original);
      setRetry((n) => n + 1);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  const state = paused
    ? "Checking is paused."
    : message
      ? message
      : !text.trim()
        ? "Start typing to check your writing."
        : busy || analysis?.revision !== revision
          ? "Checking…"
          : items.length === 0
            ? "No suggestions."
            : `${items.length} suggestion${items.length === 1 ? "" : "s"}`;

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_320px]">
      <div className="editor">
        <div className="editor-marks" ref={marks} aria-hidden="true">
          {segments(text, items).map((part, i) =>
            part.suggestion ? (
              <span
                key={i}
                className={`mark mark-${groupOf(part.suggestion.category)} ${
                  part.suggestion.id === activeId ? "mark-active" : ""
                }`}
              >
                {part.text}
              </span>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )}
          {"\n "}
        </div>
        <textarea
          ref={area}
          aria-label="Your writing"
          placeholder="Write or paste your text here."
          value={text}
          spellCheck={false}
          onChange={(e) => change(e.target.value)}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => {
            composing.current = false;
            setRetry((n) => n + 1);
          }}
          onScroll={(e) => {
            if (marks.current) marks.current.scrollTop = e.currentTarget.scrollTop;
          }}
          onSelect={(e) => setActiveId(suggestionAt(items, e.currentTarget.selectionStart)?.id)}
        />
      </div>

      <section aria-label="Suggestions" className="flex max-h-[calc(100vh-220px)] flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <p role="status" className="muted m-0">
            {state}
          </p>
          <div className="flex gap-2">
            {message && (
              <button className="btn" onClick={() => setRetry((n) => n + 1)}>
                Retry
              </button>
            )}
            <button className="btn" onClick={undo} disabled={!undoable(history, text)}>
              Undo
            </button>
          </div>
        </div>
        <ul className="m-0 flex list-none flex-col gap-3 overflow-y-auto p-0">
          {items.map((s) => (
            <li
              key={s.id}
              className="card"
              style={s.id === activeId ? { borderColor: "var(--brand)" } : undefined}
              onFocus={() => setActiveId(s.id)}
              onMouseEnter={() => setActiveId(s.id)}
            >
              <p className="muted m-0 text-xs font-semibold uppercase">
                {s.category} · {groupOf(s.category)}
              </p>
              <p className="my-2">
                <del>{s.original}</del>
                {s.replacement !== null && (
                  <>
                    {" → "}
                    <strong>{s.replacement || "(remove)"}</strong>
                  </>
                )}
              </p>
              <p className="muted my-2">{s.explanation}</p>
              {s.alternatives.length > 1 && (
                <div className="my-2 flex flex-wrap gap-1" aria-label="Alternatives">
                  {s.alternatives.slice(1).map((a) => (
                    <button key={a} className="btn text-xs" onClick={() => accept(s, a)}>
                      {a || "(remove)"}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {s.replacement !== null && (
                  <button className="btn btn-primary" onClick={() => accept(s, s.replacement!)}>
                    Accept
                  </button>
                )}
                <button className="btn" onClick={() => dismiss(s)}>
                  Dismiss
                </button>
                {s.category === "spelling" && !/\s/.test(s.original) && (
                  <button className="btn" onClick={() => void learn(s)}>
                    Add to dictionary
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

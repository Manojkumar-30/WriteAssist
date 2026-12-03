import { useEffect, useState } from "react";
import { api } from "../api";
import type { Status } from "../api";

export function Overview({
  status,
  open,
}: {
  status?: Status;
  open: (page: "Editor" | "Settings") => void;
}) {
  const [counters, setCounters] = useState<Record<string, number>>({});
  useEffect(() => {
    api.counters().then(setCounters, () => setCounters({}));
  }, []);

  const engine = !status
    ? "Checking…"
    : status.paused
      ? "Paused"
      : status.grammarReady
        ? "Ready"
        : "Not available";

  return (
    <div className="flex flex-col gap-4">
      <div className="card">
        <h2 className="mt-0 text-lg font-semibold">Grammar engine: {engine}</h2>
        <p className="muted my-3">{status?.detail}</p>
        <div className="flex gap-2">
          <button className="btn btn-primary" onClick={() => open("Editor")}>
            Open editor
          </button>
          {status && !status.grammarReady && (
            <button className="btn" onClick={() => open("Settings")}>
              Set up LanguageTool
            </button>
          )}
        </div>
      </div>
      <dl className="m-0 grid grid-cols-3 gap-4">
        {(
          [
            ["Checks run", "checks"],
            ["Suggestions accepted", "accepted"],
            ["Suggestions dismissed", "dismissed"],
          ] as const
        ).map(([label, key]) => (
          <div key={key} className="card">
            <dt className="muted">{label}</dt>
            <dd className="m-0 text-2xl font-semibold">{counters[key] ?? 0}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">
        This development build checks the built-in editor and, with the WriteAssist browser
        extension, fields on websites you allow. It does not yet work in other desktop applications.
      </p>
    </div>
  );
}

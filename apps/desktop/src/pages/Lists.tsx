import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../api";

interface ListProps {
  title: string;
  hint: string;
  load: () => Promise<string[]>;
  add: (value: string) => Promise<void>;
  remove: (value: string) => Promise<void>;
}

function EditableList({ title, hint, load, add, remove }: ListProps) {
  const [items, setItems] = useState<string[]>([]);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  const run = useCallback(
    async (action?: () => Promise<void>) => {
      try {
        await action?.();
        setItems(await load());
        setError("");
        return true;
      } catch (e) {
        setError(errorMessage(e));
        return false;
      }
    },
    [load],
  );
  useEffect(() => {
    void run();
  }, [run]);

  return (
    <div className="card">
      <h2 className="mt-0 text-lg font-semibold">{title}</h2>
      <p className="muted">{hint}</p>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => add(value))) setValue("");
        }}
      >
        <input
          className="field"
          aria-label={`New entry for ${title}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button className="btn btn-primary" disabled={!value.trim()}>
          Add
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <ul className="m-0 list-none p-0">
        {items.map((item) => (
          <li key={item} className="mt-2 flex items-center justify-between">
            <span>{item}</span>
            <button className="btn" onClick={() => void run(() => remove(item))}>
              Remove<span className="sr-only"> {item}</span>
            </button>
          </li>
        ))}
        {items.length === 0 && <li className="muted mt-3">Nothing added yet.</li>}
      </ul>
    </div>
  );
}

const blockedApps = async () => (await api.policy()).blockedApps;
const blockedDomains = async () => (await api.policy()).blockedDomains;

export const Dictionary = () => (
  <div className="flex flex-col gap-4">
    <EditableList
      title="Personal dictionary"
      hint="Words that should never be flagged as spelling mistakes."
      load={api.dictionary}
      add={api.addWord}
      remove={api.removeWord}
    />
    <EditableList
      title="Ignored rules"
      hint="Grammar rules you chose to ignore. Remove one to see its suggestions again."
      load={api.ignoredRules}
      add={api.ignoreRule}
      remove={api.restoreRule}
    />
  </div>
);

export const Privacy = () => (
  <div className="flex flex-col gap-4">
    <div className="card">
      <h2 className="mt-0 text-lg font-semibold">What happens to your writing</h2>
      <ul>
        <li>Grammar checks go only to a LanguageTool server on this computer.</li>
        <li>Your documents are not saved or logged. Closing the app discards the editor text.</li>
        <li>There is no telemetry, no account and no cloud processing in this build.</li>
      </ul>
    </div>
    <EditableList
      title="Blocked applications"
      hint="Stored now and enforced once application integration exists. Example: keepass.exe"
      load={blockedApps}
      add={(v) => api.addBlock("app", v)}
      remove={(v) => api.removeBlock("app", v)}
    />
    <EditableList
      title="Blocked websites"
      hint="Includes subdomains. The browser extension never checks these. Example: mybank.com"
      load={blockedDomains}
      add={(v) => api.addBlock("domain", v)}
      remove={(v) => api.removeBlock("domain", v)}
    />
  </div>
);

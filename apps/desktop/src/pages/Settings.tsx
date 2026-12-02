import { useState } from "react";
import { api, errorMessage } from "../api";
import type { Settings, Status } from "../api";

interface Props {
  settings: Settings;
  status?: Status;
  onSaved: () => Promise<void>;
}

export function SettingsPage({ settings, status, onSaved }: Props) {
  const [form, setForm] = useState(settings);
  const [message, setMessage] = useState("");
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const run = async (done: string, action: () => Promise<void>) => {
    try {
      await action();
      await onSaved();
      setMessage(done);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  const text = (
    key: "languageToolUrl" | "languageToolDir" | "javaPath",
    label: string,
    hint: string,
  ) => (
    <label className="flex flex-col gap-1">
      <span className="font-semibold">{label}</span>
      <input className="field" value={form[key]} onChange={(e) => set(key, e.target.value)} />
      <span className="muted text-xs">{hint}</span>
    </label>
  );

  return (
    <form
      className="card flex max-w-2xl flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run("Settings saved.", () => api.saveSettings(form));
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Language</span>
        <select
          className="field"
          value={form.language}
          onChange={(e) => set("language", e.target.value)}
        >
          <option value="auto">Detect automatically</option>
          <option value="en-US">English (US)</option>
          <option value="en-GB">English (UK)</option>
          <option value="de-DE">German</option>
          <option value="fr">French</option>
          <option value="es">Spanish</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Theme</span>
        <select
          className="field"
          value={form.theme}
          onChange={(e) => set("theme", e.target.value as Settings["theme"])}
        >
          <option value="system">Match Windows</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Delay after typing (milliseconds)</span>
        <input
          className="field"
          type="number"
          min={200}
          max={3000}
          value={form.debounceMs}
          onChange={(e) => set("debounceMs", Number(e.target.value))}
        />
      </label>
      {text(
        "languageToolUrl",
        "LanguageTool address",
        "Only addresses on this computer are accepted.",
      )}
      {text(
        "languageToolDir",
        "LanguageTool folder (optional)",
        "Folder containing languagetool-server.jar. WriteAssist then starts it for you.",
      )}
      {text("javaPath", "Java program", "Java 17 or newer, for example java")}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary">Save</button>
        <button
          type="button"
          className="btn"
          onClick={() => void run("Starting. This can take a minute.", api.startRuntime)}
          disabled={!settings.languageToolDir || status?.runtimeRunning}
        >
          Start LanguageTool
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => void run("Stopped.", api.stopRuntime)}
          disabled={!status?.runtimeRunning}
        >
          Stop
        </button>
      </div>
      <p role="status" className="muted m-0">
        {message}
      </p>
    </form>
  );
}

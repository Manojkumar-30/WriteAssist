import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "./api";
import type { Settings, Status } from "./api";
import { About } from "./pages/About";
import { Editor, emptyDraft } from "./pages/Editor";
import { Dictionary, Privacy } from "./pages/Lists";
import { Overview } from "./pages/Overview";
import { SettingsPage } from "./pages/Settings";

const PAGES = ["Overview", "Editor", "Dictionary", "Privacy", "Settings", "Help"] as const;
type Page = (typeof PAGES)[number];

export function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [settings, setSettings] = useState<Settings>();
  const [status, setStatus] = useState<Status>();
  const [draft, setDraft] = useState(emptyDraft);
  const [failure, setFailure] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [nextSettings, nextStatus] = await Promise.all([api.settings(), api.status()]);
      setSettings(nextSettings);
      setStatus(nextStatus);
      setFailure("");
    } catch (error) {
      setFailure(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unlisten = [
      listen("paused-changed", () => void refresh()),
      listen("open-settings", () => setPage("Settings")),
      listen<string>("navigate", (event) => {
        const next = PAGES.find((p) => p === event.payload);
        if (next) setPage(next);
        void refresh();
      }),
    ];
    return () => unlisten.forEach((u) => void u.then((stop) => stop()));
  }, [refresh]);

  // Poll health only while the engine is not ready, so an idle app does no work.
  useEffect(() => {
    if (!status || status.grammarReady || !status.runtimeRunning) return;
    const timer = setTimeout(() => void refresh(), 3000);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = settings?.theme ?? "system";
      const dark = theme === "dark" || (theme === "system" && query.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [settings?.theme]);

  return (
    <div className="flex min-h-screen">
      <nav
        aria-label="Main"
        className="flex w-44 shrink-0 flex-col gap-1 border-r border-(--line) p-3"
      >
        <p className="mt-1 mb-4 px-2 text-base font-bold text-(--brand)">WriteAssist</p>
        {PAGES.map((p) => (
          <button
            key={p}
            className={`cursor-pointer rounded-lg px-3 py-2 text-left ${
              p === page ? "bg-(--brand-soft) font-semibold" : ""
            }`}
            aria-current={p === page ? "page" : undefined}
            onClick={() => setPage(p)}
          >
            {p}
          </button>
        ))}
        <button
          className="btn mt-auto"
          disabled={!status}
          onClick={() => void api.setPaused(!status?.paused).then(refresh)}
        >
          {status?.paused ? "Resume checking" : "Pause checking"}
        </button>
      </nav>
      <main className="min-w-0 flex-1 p-6">
        <h1 className="mt-0 mb-4 text-2xl font-semibold">{page}</h1>
        {failure && <p role="alert">{failure}</p>}
        {page === "Overview" && <Overview status={status} open={setPage} />}
        {page === "Editor" && (
          <Editor
            draft={draft}
            setDraft={setDraft}
            paused={status?.paused ?? false}
            debounceMs={settings?.debounceMs ?? 500}
          />
        )}
        {page === "Dictionary" && <Dictionary />}
        {page === "Privacy" && <Privacy />}
        {page === "Settings" && settings && (
          <SettingsPage settings={settings} status={status} onSaved={refresh} />
        )}
        {page === "Help" && <About status={status} refresh={refresh} />}
      </main>
    </div>
  );
}

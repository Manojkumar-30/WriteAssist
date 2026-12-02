import type { Status } from "../api";

export function About({ status, refresh }: { status?: Status; refresh: () => Promise<void> }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="card">
        <h2 className="mt-0 text-lg font-semibold">Troubleshooting</h2>
        <p>
          Engine: <strong>{status?.grammarReady ? "ready" : "not available"}</strong>
        </p>
        <p className="muted">{status?.detail}</p>
        <ul>
          <li>Install Java 17 or newer and download LanguageTool from languagetool.org.</li>
          <li>In Settings, choose the folder containing languagetool-server.jar and save.</li>
          <li>The first start can take up to a minute.</li>
        </ul>
        <button className="btn" onClick={() => void refresh()}>
          Check again
        </button>
      </div>
      <div className="card">
        <h2 className="mt-0 text-lg font-semibold">About</h2>
        <p>WriteAssist {status?.version}: unsigned development build. Apache-2.0.</p>
        <p className="muted">Data folder: {status?.dataDirectory}</p>
        <p className="muted">Automatic updates are not available yet.</p>
      </div>
    </div>
  );
}

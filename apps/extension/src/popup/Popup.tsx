import { useCallback, useEffect, useState } from "react";
import { domainMatches, originPattern } from "../background/sites";
import type { PopupMessage, PopupStatus } from "../messages";
import { summarise } from "./model";

const EVERY_SITE = ["http://*/*", "https://*/*"];
const LANGUAGES = [
  ["auto", "Detect automatically"],
  ["en-US", "English (US)"],
  ["en-GB", "English (UK)"],
  ["de-DE", "German"],
  ["fr", "French"],
  ["es", "Spanish"],
] as const;

const send = <T,>(message: PopupMessage) => chrome.runtime.sendMessage(message) as Promise<T>;

interface Site {
  domain: string;
  pattern: string;
  granted: boolean;
}

export function Popup() {
  const [state, setState] = useState<PopupStatus>();
  const [site, setSite] = useState<Site | null>();
  const [everySite, setEverySite] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const pattern = originPattern(tab?.url ?? "");
    setSite(
      pattern
        ? {
            domain: new URL(tab!.url!).hostname,
            pattern,
            granted: await chrome.permissions.contains({ origins: [pattern] }),
          }
        : null,
    );
    setEverySite(await chrome.permissions.contains({ origins: EVERY_SITE }));
    setState(await send<PopupStatus>({ type: "popup.status" }));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (message: PopupMessage) => {
    const result = await send<{ ok?: boolean; message?: string } | true>(message);
    setError(result !== true && result?.ok === false ? (result.message ?? "That failed.") : "");
    await refresh();
  };

  /** `permissions.request` only works directly inside the click. */
  const allow = (origins: string[], unblock?: string) => {
    if (unblock) void send({ type: "popup.setSite", domain: unblock, enabled: true });
    void chrome.permissions.request({ origins }).then(async (granted) => {
      if (granted) await send({ type: "popup.sync" });
      await refresh();
    });
  };

  const disable = async (target: Site) => {
    await act({ type: "popup.setSite", domain: target.domain, enabled: false });
    await chrome.permissions.remove({ origins: [target.pattern] }).catch(() => false);
    await refresh();
  };

  if (!state) {
    return (
      <main>
        <p role="status">Connecting…</p>
      </main>
    );
  }

  const summary = summarise(state.status);
  const status = state.status.ok ? state.status.value : undefined;
  const blocked = site && status?.blockedDomains.some((rule) => domainMatches(site.domain, rule));

  return (
    <main>
      <h1>WriteAssist</h1>

      <section aria-label="Status">
        <dl>
          <dt>Assistant</dt>
          <dd>{summary.assistant}</dd>
          <dt>Desktop app</dt>
          <dd>{summary.desktop}</dd>
          <dt>Grammar engine</dt>
          <dd>{summary.engine}</dd>
        </dl>
        {summary.help && <p className="warn">{summary.help}</p>}
        <div className="row">
          {status && (
            <button onClick={() => act({ type: "popup.setPaused", paused: !status.paused })}>
              {status.paused ? "Resume checking" : "Pause everywhere"}
            </button>
          )}
          {summary.canLaunch && (
            <button className="primary" onClick={() => act({ type: "popup.launch" })}>
              Start WriteAssist
            </button>
          )}
          <button onClick={() => void refresh()}>Check again</button>
        </div>
      </section>

      <section aria-label="This website">
        <h2>This website</h2>
        {!site ? (
          <p className="muted">This page cannot be checked.</p>
        ) : (
          <>
            <p>
              <strong>{site.domain}</strong>:{" "}
              {blocked ? "turned off" : site.granted ? "checking enabled" : "not enabled"}
            </p>
            <div className="row">
              {site.granted && !blocked ? (
                <button onClick={() => void disable(site)}>Turn off on this site</button>
              ) : (
                <button
                  className="primary"
                  onClick={() => allow([site.pattern], blocked ? site.domain : undefined)}
                >
                  Enable on this site
                </button>
              )}
            </div>
          </>
        )}
        <div className="row">
          {everySite ? (
            <button
              onClick={() => void chrome.permissions.remove({ origins: EVERY_SITE }).then(refresh)}
            >
              Remove access to all sites
            </button>
          ) : (
            <button onClick={() => allow(EVERY_SITE)}>Enable on all sites</button>
          )}
        </div>
      </section>

      {status && (
        <section aria-label="Writing preferences">
          <h2>Writing preferences</h2>
          <label>
            Language
            <select
              value={status.preferences.language}
              onChange={(e) => act({ type: "popup.setPreferences", language: e.target.value })}
            >
              {LANGUAGES.map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Wait after typing (ms)
            <input
              type="number"
              min={200}
              max={3000}
              step={50}
              defaultValue={status.preferences.debounceMs}
              onBlur={(e) =>
                act({ type: "popup.setPreferences", debounceMs: Number(e.target.value) })
              }
            />
          </label>
        </section>
      )}

      <div className="row">
        <button onClick={() => act({ type: "popup.showApp", page: "settings" })} disabled={!status}>
          Open desktop settings
        </button>
        <button onClick={() => act({ type: "popup.showApp", page: "help" })} disabled={!status}>
          Troubleshooting
        </button>
      </div>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <p className="muted">Text is checked on this computer. Nothing is sent to the internet.</p>
    </main>
  );
}

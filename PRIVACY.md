# Privacy

- Grammar checking sends text only to a LanguageTool server on this computer.
- There are no accounts, telemetry, analytics or crash reporting.
- Documents you type are not saved. Stored locally: settings, personal dictionary words,
  blocklist entries, ignored rule identifiers and integer counters.
- No keyboard hook or keylogger is used. In browsers, only the focused editable field on a
  site you enabled is read, after a privacy check that looks at metadata only.
- The extension stores no writing and its own pages cannot make network requests. Text goes
  to the desktop app on this computer and nowhere else.
- Password, one-time-code, payment and similar fields, code editors, blocked sites and private
  windows are not checked. See [the browser rules](docs/BROWSER_EXTENSION.md#privacy-rules-in-pages).
- **Pause** (badge panel, popup or tray) stops checking at once.
- Cloud AI does not exist yet. When it does, it will be off until you explicitly enable it.
- Sensitive-field rules are heuristic; see the known limits in
  [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

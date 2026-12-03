# Changelog

## 0.1.0 preview 1 (2026-12-03)
First published build: an unsigned Windows ZIP on GitHub Releases.

### Browser integration (Phase 3)
- Chrome and Edge Manifest V3 extension: automatic checks in focused fields, underlines,
  suggestion cards and panel, accept, accept all, undo, dismiss, ignore rule, dictionary.
- Editor adapters for inputs, textareas, contenteditable and ProseMirror; copy fallback.
- Native messaging host, authenticated named pipe and versioned protocol.
- Ignored rules, browser site blocking and registration scripts.
- Browser end-to-end tests and measurements.

### Fixed
- A grammar server started by WriteAssist no longer survives a crash of the app.
- Restarts of a dead grammar server are automatic but limited.
- The analysis queue is bounded; the field limit no longer cancels every request.

### Added
- Monorepo, versioned contracts and shared cross-language fixtures.
- UTF-16 safe, stale-rejecting replacement engine.
- Fail-closed privacy engine for field exclusion and blocklists.
- Analysis orchestrator with cancellation, caching and ranking.
- Loopback-only LanguageTool client and runtime supervisor.
- SQLite storage for settings, dictionary, blocklists and counters.
- Desktop app: overview, editor, dictionary, privacy, settings and help pages; tray menu.
- Synthetic writing evaluation set, desktop end-to-end script and SBOM script.

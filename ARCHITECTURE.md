# Architecture

Status legend: **built** (code and tests exist), **planned** (design only).

## Components

| Component | Location | Status |
|---|---|---|
| Versioned contracts (Rust and TypeScript) | `crates/wa-contracts`, `packages/contracts` | built |
| Text snapshot offsets and replacement engine | `crates/wa-text`, `packages/contracts/src/text.ts` | built |
| Privacy filtering engine | `crates/wa-privacy`, `packages/contracts/src/privacy.ts` | built |
| Suggestion orchestrator and ranking | `crates/wa-core` | built |
| Grammar engine (LanguageTool) and runtime supervisor | `crates/wa-grammar` | built |
| Local persistence and settings | `crates/wa-storage` | built |
| Desktop application and tray | `apps/desktop` | built (tray not yet hand-verified) |
| Browser extension and editor adapters | `apps/extension` | built ([details](docs/BROWSER_EXTENSION.md)) |
| Native messaging host and authenticated pipe | `crates/wa-bridge` | built |
| AI writing engine (Ollama, cloud adapters) | `crates/wa-ai` | planned, Phase 4 (interface in `wa-core`) |
| Windows UI Automation integration | `crates/wa-windows` | planned, Phase 5 |
| Installer and update manager | Tauri bundler, GitHub Actions | planned, Phase 8 |

Crates and packages are created only when they have working content.

## Data flow

```
field focus -> FieldDescriptor (no text) -> privacy decision -- deny --> nothing is read
                                                  | allow
                                      TextSnapshot (field, revision, text)
                                                  |
                                   debounce -> Orchestrator (latest revision wins)
                                                  |
                              GrammarProvider (LanguageTool on loopback)
                                                  |
                       ranking: validate ranges, dictionary filter, de-overlap
                                                  |
                          AnalysisResult (same revision) -> UI highlights
                                                  |
              accept -> applySuggestion: revision and original text must still match
```

## Decisions

1. **UTF-16 code units are the wire offset unit.** JavaScript, LanguageTool and
   Windows use UTF-16. Only Rust converts, in `wa-text`. `fixtures/offsets.json` is run
   by both languages. UI Automation text units differ and will be converted inside the
   Windows adapter.
2. **The privacy decision takes metadata only** and fails closed: unknown password state or
   unknown field kind is denied. It is implemented twice (Rust, TypeScript) because content
   scripts must decide before reading a value; `fixtures/privacy-fields.json` keeps parity.
3. **Native messaging for browser to desktop.** No local HTTP API is exposed, so there is
   no port for other programs or web pages to call. The host reaches the app over a
   per-session named pipe with mutual authentication.
4. **LanguageTool is a separate process**, installed by the user, never linked or bundled.
   This keeps LGPL obligations separate from the Apache-2.0 code. The client refuses any
   address that is not loopback and disables proxies and redirects.
5. **Cloud AI is a different trust zone.** `AiProvider::is_local` marks it; Phase 4 must
   require explicit opt-in before any non-local provider can be constructed.
6. **Stale results are discarded twice:** the orchestrator cancels superseded revisions, and
   the replacement function re-checks revision and original text at apply time.
7. **No user text is persisted or logged.** The SQLite schema has no column for documents;
   the grammar process's stdout and stderr are discarded.
8. **One engine path.** Editor and browser requests both go through `Service::check`, which
   enforces pause, blocklists, field rules, the dictionary and ignored rules.
9. **The grammar server we start lives in a Windows job object**, so it ends with the app
   even after a crash. A server that was already listening is used and never terminated.
10. **Site access is optional and per origin**; the content script is registered only for
    granted origins.
11. **TypeScript 6.0, not 7.** `typescript-eslint` 8 requires `<6.1`.

Versions were read from the npm and crates.io registries on 2026-12-02 and are pinned by
`Cargo.lock` and `pnpm-lock.yaml`.

## Assumptions

- Windows 11 x64 is the first supported platform.
- Java 17+ is available for the grammar server until Phase 8 settles how a runtime is provisioned.
- English (`en-US`) is the default language.

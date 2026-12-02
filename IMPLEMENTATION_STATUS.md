# Implementation status

Checkpoint: 2026-12-02. Test machine: Intel i5-11320H, 8 GB RAM, Windows 11 (build 26300),
Rust 1.100.1, Node 25.6.1, Java 23, LanguageTool 6.6.

| Phase | State |
|---|---|
| 0 Architecture, contracts, threat model, CI | Done locally. CI workflow has never run (no remote). |
| 1 Desktop app, settings, tray, health | Mostly done. Tray menu and close-to-tray not yet verified by hand. |
| 2 Grammar engine and editor | Done and verified against a real LanguageTool server. |
| 3 Browser extension | Not started (contracts, privacy rules and adapter interface ready). |
| 4 AI (Ollama, cloud) | Not started (provider interface only). |
| 5 Windows UI Automation | Not started. |
| 6 Wider compatibility | Not started. |
| 7 Audits, accessibility, performance | Not started. |
| 8 Installers and release | Not started. |
| 9 Cross-platform plan | Not started. |

## Verification run at this checkpoint
| Check | Result |
|---|---|
| `pnpm test` (Vitest) | 41 passed |
| `cargo test --workspace` | 22 passed, 1 ignored (needs a server) |
| Live evaluation set (`--test live -- --ignored`) | passed, 9 synthetic cases |
| `scripts/e2e-desktop.mjs` against the debug build, app-managed LanguageTool | all checks passed |
| `pnpm lint`, `pnpm typecheck`, `cargo clippy -D warnings`, `cargo fmt` | clean |
| `pnpm audit` | no known vulnerabilities |
| `cargo audit` | **not run** |

Single warm requests in the live run took roughly 70-240 ms. That is one run, not a
benchmark. The first check after a server start took longer than 15 s.

## Defects found by verification and fixed
- A 15 s client timeout failed the first check after server start. Raised to 60 s.
- Stopping the grammar server ended only Oracle's `java` launcher shim and left the JVM
  running. The whole process tree is now ended, with a regression test.

## Known limitations
- If WriteAssist is force-killed or crashes, a LanguageTool server it started keeps running.
  Fix planned with a Windows job object.
- Blocklists are stored but only meaningful once browser or Windows integration exists.
- `auto` language detection is degraded without fastText configured in LanguageTool.
- Suggestions clear while the text is being rechecked.
- UI uses Tailwind with a few hand-written components; shadcn/ui has not been added.
- Vitest 5 declares no support for Node 25; use Node 22 or 24 LTS.
- No AI model manager, browser setup, application management, performance statistics or
  update pages yet.

## Development machine changes
Installed for this project: rustup (`D:\dev\rustup`, `D:\dev\cargo`, with user environment
variables `RUSTUP_HOME` and `CARGO_HOME`), Visual Studio Build Tools 2026 with the C++
workload (`D:\dev\VSBuildTools`), and pnpm 12.25.1 (global npm package). LanguageTool 6.6 is
in `runtime/`, which Git ignores.

## Next: Phase 3
WXT Manifest V3 extension, content-script adapters for input, textarea and contenteditable
using the shared privacy rules, Shadow DOM overlay, `wa-bridge` native messaging host with
an extension ID allow-list, a compatibility test page and Playwright tests.

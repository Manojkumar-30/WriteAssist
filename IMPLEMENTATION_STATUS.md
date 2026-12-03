# Implementation status

Checkpoint: 2026-12-03. Test machine: Intel i5-11320H, 8 GB RAM, Windows 11 (build 26300),
Rust 1.100.1, Node 24 LTS and 25.6.1, Java 23, LanguageTool 6.6.

| Phase | State |
|---|---|
| 0 Architecture, contracts, threat model, CI | Done. |
| 1 Desktop app, settings, tray, health | Mostly done. Tray menu and close-to-tray not yet verified. |
| 2 Grammar engine and editor | Done and verified against a real LanguageTool server. |
| 3 Browser extension | **Written, not yet verified in a browser.** |
| 4 AI (Ollama, cloud) | Not started (provider interface only). |
| 5 Windows UI Automation | Not started. |
| 6 Wider compatibility | Not started. |
| 7 Audits, accessibility, performance | Not started. |
| 8 Installers and release | Not started (a packaging script for an unsigned ZIP exists). |
| 9 Cross-platform plan | Not started. |

## Verification run at this checkpoint
| Check | Result |
|---|---|
| `pnpm test` (Vitest), Node 24 and 25 | 86 passed |
| `pnpm lint`, `pnpm typecheck`, `pnpm format:check` | clean |
| Extension production build and desktop frontend build | succeeded |
| Grammar runtime, orchestrator and desktop service tests, clippy (hardening commit) | passed |
| `cargo test --workspace` with the bridge | passed on 2026-12-03, before the last formatting pass |
| `cargo clippy` on the bridge crate | **not yet confirmed** |
| Browser end-to-end tests (`apps/extension/e2e`) | **written, never run** |
| Benchmarks | **not run** |
| Release ZIP (`scripts/package.ps1`) | **not yet built** |
| `pnpm audit` | no known vulnerabilities |
| `cargo audit` | no vulnerabilities; 4 "unmaintained" warnings: chrono (RUSTSEC-2026-0543), zbus_names, zvariant, zvariant_derive (RUSTSEC-2026-0370 to 0372) |

## Known limitations
- No website or browser is verified yet. See [COMPATIBILITY.md](COMPATIBILITY.md).
- The tray menu, close-to-tray and crash recovery of the whole app need a manual check.
- `auto` language detection is degraded without fastText configured in LanguageTool.
- No installer, code signing, AI features or Windows application integration.

# Third-party notices

Review date: 2026-12-02. This is an engineering review, not legal advice. Repeat it before
any binary distribution.

## Not bundled, installed by the user
| Component | License | Note |
|---|---|---|
| LanguageTool 6.6 | LGPL-2.1+; its libraries and language data carry their own licenses (see its `third-party-licenses/`) | Separate process over loopback. Bundling it would require a fresh review of every language module and dictionary. |
| Java runtime | Depends on distribution | Not redistributed. |
| Ollama and models (Phase 4) | Ollama MIT; model weights vary and some restrict use | Never downloaded without consent. |
| WebView2 | Microsoft terms | Part of Windows 11. |

## Linked into builds
- npm production packages (`@tauri-apps/api`, `react`, `react-dom`, `scheduler`, `zod`):
  MIT, or Apache-2.0 OR MIT.
- Browser extension packages (`react`, `react-dom`, `zod`) and the WXT runtime: MIT.
  ProseMirror is used only by the test page.
- Cargo dependencies: mostly MIT and/or Apache-2.0; also BSD-3-Clause, ISC, Zlib,
  Unicode-3.0 and MPL-2.0 crates. MPL-2.0 is file-level copyleft and compatible with
  distributing this Apache-2.0 project, provided those files' source stays available.
- SQLite (through `rusqlite`): public domain.

Generate the full component list with `node scripts/sbom.mjs`. Collecting every license
text into the installer is a Phase 8 task.

## Assets
The icon in `apps/desktop/icon.svg` is original. The UI uses system fonts and bundles none.

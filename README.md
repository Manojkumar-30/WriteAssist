# WriteAssist

A privacy-first, open-source writing assistant for Windows, with a desktop editor and a
Chrome/Edge extension. Grammar and spelling are checked on your own computer. Apache-2.0.

> **Pre-release.** Builds are unsigned development previews. There are no AI rewrites yet,
> and other desktop applications (Word, Notepad, Slack) are not supported.
> What has actually been tested is listed in [COMPATIBILITY.md](COMPATIBILITY.md) and
> [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

![Editor with inline highlights and suggestion cards](docs/screenshots/editor-suggestions.png)

## What it does
- **Desktop app:** writing editor with highlights, suggestion cards, accept, dismiss, undo;
  personal dictionary; blocked sites; pause; system tray.
- **Browser extension** (new; verified on our test page in Edge and Chrome for Testing,
  not yet on real websites): checks the field you are typing in, underlines problems, and
  applies fixes you accept. Works with the desktop app on the same computer.
- **Private:** text goes only to a LanguageTool server on your machine. No account, no
  telemetry, no cloud. Password, one-time-code and payment fields are skipped.

## Download and install (Windows)

### What you need
| Software | Why | Get it |
|---|---|---|
| Windows 10 or 11, 64-bit | The app (WebView2 ships with Windows 11) | |
| Java 17 or newer | Runs the grammar engine | <https://adoptium.net/> |
| LanguageTool server (about 250 MB) | The grammar engine, not included | <https://languagetool.org/download/LanguageTool-stable.zip> |
| Chrome or Edge | Only for checking text on websites | |

**[Download WriteAssist 0.1.0 preview 1 (ZIP, about 5 MB)](https://github.com/Manojkumar-30/WriteAssist/releases/download/v0.1.0-preview.1/WriteAssist-0.1.0-windows-x64.zip)**
· [SHA-256 and notes](https://github.com/Manojkumar-30/WriteAssist/releases/tag/v0.1.0-preview.1)

### Steps
1. Download `WriteAssist-<version>-windows-x64.zip` from the
   [Releases page](https://github.com/Manojkumar-30/WriteAssist/releases) and unzip it to a
   permanent folder.
2. Unzip LanguageTool.
3. Run `writeassist-desktop.exe`. The build is unsigned, so Windows SmartScreen may warn
   you ("More info" → "Run anyway" if you trust it). The release includes a SHA-256 file.
4. In **Settings → LanguageTool folder**, choose the folder containing
   `languagetool-server.jar` and press **Save**. The first start can take a minute.
5. For websites, run `Setup-browser.cmd` (current user only, no administrator rights).
6. Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, press
   **Load unpacked**, and pick `extension-chrome` or `extension-edge`.
7. On a web page, click the WriteAssist toolbar button → **Enable on this site**.

To uninstall, run `Remove-browser.cmd`, remove the extension, exit from the tray menu and
delete the folder. Settings live in `%APPDATA%\io.github.writeassist.desktop`.

## Build from source

### Tools to install
- [Node.js](https://nodejs.org/) 22 or 24 LTS
- [pnpm](https://pnpm.io/installation) 12
- [Rust](https://rustup.rs/) stable, MSVC toolchain
- [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/) with
  "Desktop development with C++"
- Java 17+ and LanguageTool, as above

### Commands
```powershell
git clone https://github.com/Manojkumar-30/WriteAssist.git
```
```powershell
cd WriteAssist
```
```powershell
pnpm install
```
Run the desktop app:
```powershell
pnpm dev
```
Build the same ZIP as the release (`dist\`):
```powershell
powershell -ExecutionPolicy Bypass -File scripts\package.ps1
```
Developing the extension: [docs/BROWSER_EXTENSION.md](docs/BROWSER_EXTENSION.md).
Tests and checks: [DEVELOPMENT.md](DEVELOPMENT.md).

## What is in this repository
| Folder | Contents |
|---|---|
| `apps/desktop` | Desktop application (Tauri 2, React) |
| `apps/extension` | Chrome/Edge extension (WXT, Manifest V3) and its browser tests |
| `crates/` | Rust core: contracts, text offsets, privacy, orchestration, grammar, storage, native bridge |
| `packages/contracts` | Shared TypeScript contracts |
| `fixtures/` | Test data shared by Rust and TypeScript |
| `scripts/` | Packaging, browser registration, SBOM, license collection |
| `docs/` | Browser extension guide, threat model, screenshots |

Not stored in Git: downloaded dependencies, build output, LanguageTool and Java. The
commands above fetch or build them.

## Documentation
[Browser extension](docs/BROWSER_EXTENSION.md) · [Architecture](ARCHITECTURE.md) ·
[Threat model](docs/THREAT_MODEL.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) ·
[Compatibility](COMPATIBILITY.md) · [Roadmap](ROADMAP.md) ·
[Contributing](CONTRIBUTING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

WriteAssist is an independent project with original branding. It is not affiliated with
Grammarly or LanguageTool.

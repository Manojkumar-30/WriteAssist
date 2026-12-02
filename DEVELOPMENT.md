# Development

## Requirements (Windows 11)
- Node.js 22 or 24 LTS, pnpm 12
- Rust stable (MSVC toolchain)
- Visual Studio Build Tools with the "Desktop development with C++" workload
- WebView2 runtime (included with Windows 11)
- Java 17+ and LanguageTool, to see real grammar results

## Commands
```powershell
pnpm install
```
```powershell
pnpm dev
```
Checks:
```powershell
pnpm lint; pnpm format:check; pnpm typecheck; pnpm test; pnpm build
```
```powershell
cargo fmt --all -- --check; cargo clippy --workspace --all-targets -- -D warnings; cargo test --workspace
```

On machines with 8 GB of RAM, `cargo build -j 3` avoids paging.

## LanguageTool
Download the server from <https://languagetool.org/download/> (about 250 MB, LGPL-2.1+),
unzip it, and in WriteAssist's Settings choose the folder containing
`languagetool-server.jar`. Alternatively run any LanguageTool server on loopback and set
its address. WriteAssist never downloads it without being asked.

## Tests against the real engine
With LanguageTool running on port 8081:
```powershell
cargo test -p wa-grammar --test live -- --ignored --nocapture
```
For the desktop end-to-end check, follow the steps at the top of `scripts/e2e-desktop.mjs`.

## Layout
See [ARCHITECTURE.md](ARCHITECTURE.md). Shared cross-language test data is in `fixtures/`.

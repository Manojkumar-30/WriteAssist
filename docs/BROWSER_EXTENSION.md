# Browser extension

Chrome and Edge (Manifest V3). Development builds only; nothing is published to a store.

## Path of a check
```
page field -> content script -> service worker -> native messaging host
           -> named pipe (authenticated) -> desktop app core -> LanguageTool on 127.0.0.1
```
Both browsers and all tabs share the one desktop app and its one LanguageTool process.
There is no localhost HTTP server of our own and the extension pages have
`connect-src 'none'`.

| Part | Location |
|---|---|
| Field detection and privacy | `apps/extension/src/content/describe.ts`, `packages/contracts/src/privacy.ts` |
| Editor adapters | `apps/extension/src/content/adapters.ts`, `textmap.ts` |
| Controller and overlay | `apps/extension/src/content/controller.ts`, `overlay.ts` |
| Service worker | `apps/extension/entrypoints/background.ts`, `src/background/` |
| Protocol | `crates/wa-bridge/src/protocol.rs`, `packages/contracts/src/bridge.ts` |
| Host, pipe, authentication | `crates/wa-bridge/src/` |
| Desktop side | `apps/desktop/src-tauri/src/bridge.rs`, `service.rs` |

## Install for development
Requirements: [DEVELOPMENT.md](../DEVELOPMENT.md).

1. Install dependencies.
```powershell
pnpm install
```
2. Build the desktop app and the native host.
```powershell
cargo build -p writeassist-desktop -p wa-bridge
```
3. Build the extension. Output: `apps/extension/.output/chrome-mv3-dev` or
   `edge-mv3-dev`.
```powershell
pnpm --filter @writeassist/extension build:dev
```
4. Register the native host for your user account.
```powershell
powershell -ExecutionPolicy Bypass -File scripts\native-host.ps1 register
```
5. Start the desktop app and, in Settings, choose your LanguageTool folder.
```powershell
pnpm dev
```
6. Open `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose
   **Load unpacked** and select the build folder from step 3.
7. Click the WriteAssist toolbar button on a page and choose **Enable on this site** (or
   **Enable on all sites**).

Check the connection without a browser:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\native-host.ps1 verify
```
Remove the registration:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\native-host.ps1 unregister
```

Release packages (ZIP, unsigned, not for a store): `pnpm --filter @writeassist/extension zip`
and `zip:edge`.

## Identity and registration
- `apps/extension/identity.json` holds a public key that gives unpacked non-production
  builds the same ID on every machine. Its private key was discarded.
- Production builds carry no key; a store assigns the ID. Register those with
  `-ExtensionId <id>` or `WRITEASSIST_EXTENSION_IDS`.
- The script writes `com.writeassist.host` under `HKCU\Software\...\NativeMessagingHosts`
  for Chrome, Chrome for Testing, Edge and Chromium, and refuses to replace a value that
  points elsewhere.
- A future installer must do the same: copy the host executable, write the manifest with
  the released extension IDs and `host-config.json`, create the keys, and remove them on
  uninstall. No installer exists yet.

## Protocol
Version 1. JSON envelopes `{v, id, body: {method, params}}`, each preceded by a 4-byte
little-endian length on both the native messaging and pipe legs.

- Methods: `hello`, `status`, `analyse`, `cancel`, `setPaused`, `setSiteBlocked`,
  `addWord`, `ignoreRule`, `setPreferences`, `showApp`, `launchApp`. There is no method
  that runs a command, reads or writes a file, or reaches other desktop functions.
  `launchApp` starts only the desktop executable recorded at registration.
- `hello` comes first and negotiates the version.
- Limits: requests 256 KiB, replies 1 MiB, text 20,000 UTF-16 units, 8 requests in
  flight per connection, 16 connections, 5 s handshake.
- Unknown fields are rejected. Errors carry a code and never echo input.
- Offsets are UTF-16 code units. Both languages test `fixtures/bridge-messages.json`.

## Authentication
On every start the desktop app creates a random pipe name and 256-bit token and writes
them to `ipc-session.json` in its data folder. The pipe refuses network clients and its
access list admits only the owner. Host and app then prove to each other that they hold
the token (HMAC-SHA256 challenge and response); the token is not sent.

This does not protect against malware already running as the same user, which can read
that file. See [THREAT_MODEL.md](THREAT_MODEL.md).

## Editor adapters
`EditorAdapter` (`packages/contracts/src/adapter.ts`) covers description without reading,
snapshot, selection, rectangles, replacement, undo, observation and capabilities.

| Adapter | Replacement |
|---|---|
| `input`, `textarea` | yes, through the browser's edit command, so undo works |
| `contenteditable` | yes, within one text node; otherwise copy |
| ProseMirror | yes, same rule (verified on the test page) |
| Lexical, Slate, Draft, Quill, CKEditor | highlights and copy only (unverified) |
| Google Docs, code editors | not checked |

A replacement requires the same focused element, an unchanged revision and text, and the
original words at the stated offsets. The result is read back; anything unexpected is
undone. `innerHTML` and `value` are never assigned.

## Permissions
| Permission | Why |
|---|---|
| `nativeMessaging` | Talk to the desktop app. |
| `scripting` | Register the content script only on granted sites. |
| `storage` | Reserved for extension preferences; no writing is stored. |
| `activeTab` | Let the popup show the current site. |
| optional `http://*/*`, `https://*/*` | Requested per site, or for all sites, by you. |

Private windows are disabled (`incognito: not_allowed`).

## Privacy rules in pages
Checked before any value is read: password fields (including ones later revealed),
one-time codes, payment fields, sensitive names and labels, forms that contain password,
one-time-code or card inputs, code editors, read-only and disabled fields, private
windows, blocked websites and the pause switch. The rules use page metadata. They cannot
recognise every secret typed into an ordinary text box; pause or block such sites.

## Troubleshooting
| Symptom | Action |
|---|---|
| Popup says "Not set up" | Run `native-host.ps1 register`, then reload the extension. |
| "Not connected" | Start WriteAssist, or use **Start WriteAssist** in the popup. |
| "Grammar engine: Not ready" | Check the LanguageTool folder in desktop Settings. The first start can take a minute. |
| No badge in a field | Enable the site in the popup. The field may be excluded. |
| Badge shows "–" | The field or site is excluded; hover the badge for the reason. |
| Underlines but only "Copy fix" | That editor or range cannot be changed safely. |
| Register script refuses | Another installation owns the key; unregister it first. |
| Shortcut | Alt+Shift+W opens the panel (change it at `chrome://extensions/shortcuts`). |

## Tests
Unit tests run with `pnpm test`. The end-to-end suite uses the real extension, host,
desktop app and LanguageTool in Playwright's Chromium. It registers the host temporarily
and refuses to run over an existing registration.
```powershell
cargo build -p writeassist-desktop -p wa-bridge
```
For the suite the desktop app needs its frontend embedded:
```powershell
$env:CARGO_TARGET_DIR="target\e2e"; pnpm --filter @writeassist/desktop tauri build --debug --no-bundle
```
```powershell
$env:CARGO_TARGET_DIR="target\e2e"; cargo build -p wa-bridge
```
```powershell
pnpm --filter @writeassist/extension e2e
```
Measurements: `pnpm --filter @writeassist/extension bench` writes `docs/benchmarks.json`.

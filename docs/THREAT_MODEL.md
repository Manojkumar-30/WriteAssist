# Threat model

## Assets
User writing, credentials typed into fields, cloud API keys, settings and dictionary.

## Trust boundaries
Web page ↔ content script ↔ extension worker ↔ native host ↔ desktop core ↔
(LanguageTool on loopback | local AI | opted-in cloud AI).

## Threats and controls

| Threat | Control | Status |
|---|---|---|
| Reading passwords, OTPs or card data | Metadata-only, fail-closed privacy engine | built (engine and browser adapters) |
| Text sent off the machine by the grammar path | Loopback-only URL, no proxy, no redirects | built, tested |
| Stale suggestion corrupts newer text | Revision and original-text check | built, tested |
| Malicious or buggy engine response | Typed parsing, size cap, range validation | built, tested |
| Writing leaked through storage or logs | No document columns; child process output discarded | built |
| Web page or local program drives the desktop app | Native messaging with allow-listed extension IDs; named pipe closed to network clients and other users; mutual HMAC authentication; fixed method list; no HTTP listener | built |
| Page spoofs the suggestion overlay | Closed Shadow DOM; untrusted synthetic events ignored. A page can still hide or cover the overlay | built |
| Prompt injection in user text | Text passed as data; schema-validated replies; no tools | planned, Phase 4 |
| Cloud key theft | Windows Credential Manager only | planned, Phase 4 |
| Typing into the wrong application | Verify UI Automation element identity; no blind keystrokes | planned, Phase 5 |
| Tampered installer or update | Checksums; signed updates when a certificate exists | planned, Phase 8 |
| Renderer compromise reaches the system | Strict CSP, minimal Tauri capabilities, no shell or fs plugins | built |

| Process squats on a stale pipe name | The app must prove knowledge of the session token before any text is sent | built, tested |
| Another extension drives the host | Host checks the caller origin against its manifest | built, tested |
| Orphaned grammar server after a crash | Windows job object | built, tested |

## Out of scope
Malware running as the same Windows user, and a compromised operating system.

## Known limits
- A page script can read anything typed into its own fields, with or without WriteAssist.
- The privacy engine relies on field metadata. A secret typed into an unlabelled ordinary
  text area cannot be recognised.
- Any program running as the same user can query a LanguageTool server on loopback, or
  occupy its port before WriteAssist starts it.

# Compatibility matrix

An entry becomes "verified" only after a dated manual or automated run on a real target.
**No browser or third-party application is verified yet.**

| Target | Detect | Suggest | Replace | Status |
|---|---|---|---|---|
| WriteAssist built-in editor | yes | yes | yes, with undo | Verified 2026-12-02, debug build, `scripts/e2e-desktop.mjs` |
| Chrome / Edge: input, textarea, contenteditable, ProseMirror | built | built | built | Not yet verified in a browser |
| Gmail | ? | ? | ? | Untested |
| ChatGPT, Claude, Gemini | ? | ? | ? | Untested |
| Outlook Web, Jira, LinkedIn, WhatsApp Web, Teams Web | ? | ? | ? | Untested |
| Google Docs, Sheets | no | no | no | Not supported (canvas editor) |
| Notepad | - | - | - | Not implemented (Phase 5) |
| Word | - | - | - | Not implemented (Phase 5) |
| Slack / Teams desktop | - | - | - | Not implemented (Phase 5) |

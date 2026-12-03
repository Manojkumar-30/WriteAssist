# Compatibility matrix

An entry becomes "verified" only after a dated manual or automated run on a real target.
**No third-party website or application is verified yet.**

| Target | Detect | Suggest | Replace | Status |
|---|---|---|---|---|
| WriteAssist built-in editor | yes | yes | yes, with undo | Verified 2026-12-02, debug build, `scripts/e2e-desktop.mjs` |
| Test page in Chrome for Testing 159: input, textarea, contenteditable, React input, ProseMirror, shadow DOM, same-origin iframe | yes | yes | yes, with undo | Verified 2026-12-03, automated |
| Same test page in Microsoft Edge 158 | yes | yes | yes, with undo | Verified 2026-12-03, automated |
| Google Chrome (branded) | ? | ? | ? | Untested; load it by hand |
| Gmail | ? | ? | ? | Untested |
| ChatGPT, Claude, Gemini | ? | ? | ? | Untested |
| Outlook Web, Jira, LinkedIn, WhatsApp Web, Teams Web | ? | ? | ? | Untested |
| Google Docs, Sheets | no | no | no | Not supported (canvas editor) |
| Notepad | - | - | - | Not implemented (Phase 5) |
| Word | - | - | - | Not implemented (Phase 5) |
| Slack / Teams desktop | - | - | - | Not implemented (Phase 5) |

# WriteAssist

A privacy-first, open-source writing assistant for Windows. Apache-2.0.

> **Pre-release.** Today WriteAssist is a desktop editor with local grammar checking. It does
> **not yet** work inside browsers or other applications, has no AI rewrites, and has no
> installer. See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

![Editor with inline highlights and suggestion cards](docs/screenshots/editor-suggestions.png)

## What works now
- Writing editor with inline highlights, suggestion cards, alternatives, accept, dismiss, undo.
- Grammar, spelling and style checks from a LanguageTool server on your own computer.
- Personal dictionary, pause and resume, local settings, system-tray menu.
- Refusal to send text to any grammar server that is not on your computer.

![Overview page](docs/screenshots/overview.png)

## Try it (from source)
There are no downloadable builds yet, so you need the tools in [DEVELOPMENT.md](DEVELOPMENT.md).

```powershell
pnpm install
```
```powershell
pnpm dev
```

Then download LanguageTool from <https://languagetool.org/download/>, unzip it, and choose
that folder under **Settings → LanguageTool folder**.

## Documentation
[Architecture](ARCHITECTURE.md) · [Threat model](docs/THREAT_MODEL.md) ·
[Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Compatibility](COMPATIBILITY.md) ·
[Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) ·
[Third-party notices](THIRD_PARTY_NOTICES.md)

WriteAssist is an independent project with original branding. It is not affiliated with
Grammarly or LanguageTool.

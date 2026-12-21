<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="110" alt="Cobalt logo">
</p>

<h1 align="center">Cobalt</h1>

<p align="center">
  <a href="https://github.com/Seveck/Cobalt/stargazers"><img src="https://img.shields.io/github/stars/Seveck/Cobalt?style=flat&label=%E2%98%85&color=2f6fdb" alt="Stars"></a>
  <a href="https://github.com/Seveck/Cobalt/releases"><img src="https://img.shields.io/github/downloads/Seveck/Cobalt/total?label=downloads&color=2ea44f" alt="Downloads"></a>
  <a href="https://github.com/Seveck/Cobalt/releases/latest"><img src="https://img.shields.io/github/v/release/Seveck/Cobalt?label=version&color=2f6fdb" alt="Latest version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0%20%2B%20Commons%20Clause-555" alt="License: Apache 2.0 with Commons Clause"></a>
  <img src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-2f6fdb" alt="Windows, macOS and Linux">
</p>

<p align="center">
  <strong>Shared, persistent memory for your AI coding assistants.</strong><br>
  What one AI learns about your project, the next one already knows: decisions, fixes and rules,
  kept privately on your computer.
</p>

<p align="center">
  Works with <b>Claude Code</b> · <b>Claude Desktop</b> · <b>Codex CLI</b> · <b>Gemini CLI</b> ·
  <b>Cursor</b> · <b>Windsurf</b> · <b>Cline</b> · any MCP tool · local models
</p>

<h3 align="center">
  <a href="https://cobalt-ai.pages.dev/#download">Download Cobalt</a>
  &nbsp;·&nbsp;
  <a href="https://cobalt-ai.pages.dev/">Visit the website</a>
  &nbsp;·&nbsp;
  <a href="https://cobalt-ai.pages.dev/docs.html">Read the docs →</a>
</h3>

---

## Start in 3 steps

1. **[Download Cobalt](https://cobalt-ai.pages.dev/#download)**: the page picks the installer for
   your system (Windows, macOS or Linux). Open it when it finishes. All files are also in
   [Releases](https://github.com/Seveck/Cobalt/releases/latest). The installers are not signed
   yet, so Windows or macOS may ask you to confirm once: see [Install](#install).
2. **Connect your AIs.** In *Connectors*, switch on Claude Desktop, Claude Code, Cursor, Windsurf,
   Cline, Gemini CLI or Codex CLI. Any other MCP tool can connect too.
3. **Ask any of them** about something you decided last week. It looks in Cobalt first, and what it
   learns today is there for the next AI tomorrow.

No account, no cloud and no telemetry: everything stays in `~/.cobalt` on your computer.

## What is Cobalt?

Every AI assistant you use starts each conversation from zero.

| Without Cobalt | With Cobalt |
|---|---|
| You explain your project again in every new conversation. | The AI looks it up in Cobalt before it starts. |
| A bug one AI fixed is unknown to the next one. | What one AI saves, every other AI can find. |
| Decisions stay buried in old chats you never reopen. | Decisions, fixes and rules are kept as short, searchable memories. |

**Cobalt is one shared, persistent memory for all of them.** It runs on your computer as a
desktop app plus a small background service. Your AI tools connect to it, look up what is already
known before they work, and save what they learn: decisions, bug fixes (root cause and fix),
preferences and project rules. The next session, or a different AI, picks up exactly where the
last one stopped.

Everything stays on your device. There is no account, no cloud sync and no telemetry.

## Measured, not promised

We had AIs answer 56 questions about a real project (Cobalt's own code) on a modest laptop:
4 threads, 8 GB RAM and no graphics card.

- **11 of 12 decisions** saved by one AI were found by another AI, in a new conversation, without
  anyone repeating them.
- **32% fewer tokens** in total, counting the files the AI still had to open.
- **0% CPU** while Cobalt is idle.

These are approximate figures from one computer. Questions about details nobody wrote down save
almost nothing: the AI opens the file as it would without Cobalt.
[Full results and the script to repeat them →](https://cobalt-ai.pages.dev/#bench)

## How it works

```
  Claude · Codex · Gemini · Cursor · Windsurf · Cline · local models · your scripts
                                    │
                     MCP (stdio / HTTP) · REST API · hooks
                                    │
                 ┌──────────────────▼──────────────────┐
                 │            Cobalt daemon             │
                 │  safety filters · hybrid search ·   │
                 │  file watcher · versioning          │
                 └──────────────────┬──────────────────┘
                                    │
                   SQLite + full-text index + vectors
                          (~/.cobalt, on your disk)
                                    │
                 ┌──────────────────▼──────────────────┐
                 │   Desktop app: 3D brain, library,   │
                 │   assistant, connectors, settings   │
                 └─────────────────────────────────────┘
```

1. **Memories.** A memory is a short, atomic fact (1–4 lines), for example *"Auth uses JWT with
   refresh rotation. Reason: stateless API."* Each memory belongs to a project (a folder) or is
   global. Rules you mark as absolute are given to every AI at the start of a session.
2. **Connecting your AIs.** In *Connectors*, one switch sets up Claude Desktop, Claude Code,
   Cursor, Windsurf, Cline, Gemini CLI or Codex CLI, after backing up their configuration. Any other
   tool can use MCP over HTTP, the local REST API, or function calling for local models.
3. **Search.** Cobalt combines meaning-based search (local embedding models, Spanish and English)
   with exact full-text search, then ranks the results together. A project's own memories come
   before global ones. Memories whose source file has changed since they were saved are flagged.
4. **Automatic capture.** Cobalt can index your project folders and keep them current as files
   change. Optional session hooks give an AI the project rules and the last handoff when it starts.
   Things an AI said it decided can show up as proposals for you to accept or reject.
5. **Nothing is lost.** Changes are versioned. An AI cannot delete memories: archiving needs your
   explicit consent, and restore points let you go back.
6. **The app.** A 3D map of your memories that you can filter and explore, a library of reusable
   material, a chat assistant that answers from your memory with sources (using your own model
   provider key or a local model), token-savings statistics, themes, backups and an importer for
   files, PDFs (with optional OCR) and exported chats.

## Privacy

- All data lives in `~/.cobalt` on your computer. The local API only listens on `127.0.0.1`.
- Secrets such as API keys, tokens, private keys and passwords are detected and redacted before
  anything is saved.
- Read-only mode blocks every change, and individual memories can be encrypted.
- The only network requests are the ones you trigger: model downloads, the optional update check,
  the community theme catalog, and the chat provider you configure. The app shows exactly what the
  chat provider receives.

## Install

Download the installer for your system from
[Releases](https://github.com/Seveck/Cobalt/releases):

| System | File |
|---|---|
| Windows 10/11 (x64) | `-setup.exe` |
| macOS (Apple Silicon) | `.dmg` |
| Linux (x64): Ubuntu 24.04+, Debian 13+, Fedora 40+ or similar | `.AppImage`, `.deb` or `.rpm` |

The installers are not yet signed with an Apple or Microsoft certificate. On first launch, macOS
may say the developer cannot be verified (right-click the app → *Open*), and Windows SmartScreen
may ask you to confirm (*More info* → *Run anyway*).

## Build from source

Requirements: [Rust](https://rustup.rs) (stable), Node.js 22, pnpm 10, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```bash
pnpm install
pnpm tauri dev           # run the desktop app in development mode
cargo test --workspace   # Rust tests
pnpm typecheck           # TypeScript checks
```

| Path | What it contains |
|---|---|
| `src/` | Desktop interface (React, TypeScript, React Three Fiber) |
| `src-tauri/` | Desktop shell, commands and packaging (Tauri 2) |
| `crates/cobalt-core` | Shared types, contracts, safety filters |
| `crates/cobalt-store` | SQLite storage, hybrid search, versioning |
| `crates/cobalt-embeddings` | Local embedding models and token counting |
| `crates/cobalt-ingest` | File indexing, watcher, PDF/OCR, importers, backups |
| `crates/cobalt-mcp` | Daemon, MCP server, REST API, connectors, hooks |
| `crates/cobalt-assistant` | The built-in chat assistant |

## Documentation

- [User guide](docs/USER_GUIDE.en.md) ([español](docs/USER_GUIDE.md))
- [Guide for AI assistants and integrations](docs/AI_GUIDE.md)
- [MCP server](docs/MCP_SPEC.md) · [Contracts](docs/CONTRACTS.md) ·
  [Automatic capture](docs/CLI_CAPTURE.md) · [Themes](docs/THEME_SPEC.md)

## Contributing

Cobalt is a new project that is just getting started, so some things may not work perfectly yet. Bug reports are welcome as [issues](https://github.com/Seveck/Cobalt/issues), and ideas
in [Discussions → Ideas](https://github.com/Seveck/Cobalt/discussions/categories/ideas), where
others can comment and vote on them. Code and documentation contributions are welcome as pull
requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Report
security problems privately through **Security → Report a vulnerability**.

## License

Cobalt is **free for everyone, and must stay free**. It is licensed under the
[Apache License 2.0 with the Commons Clause](LICENSE) condition: source-available, not open source.

- **Free for any use:** personal or commercial, at home, at school or inside a company, including
  in paid work you do for others.
- **Change it and share your version:** you may modify Cobalt and publish your own version, as long
  as it stays free, keeps this license and says what you changed. Improvements are also welcome as
  pull requests to this repository.
- **No selling:** nobody may sell Cobalt or a version of it, or charge for hosting, installing or
  supporting it, or for anything whose value comes mainly from Cobalt.
- The license gives no right to use the name "Cobalt" or its logo: a changed version needs its own
  name.
- Versions 0.1.0 to 0.1.3, published under the PolyForm Noncommercial License, may also be used
  under these terms.

Copyright © 2026 Seveck. All rights not expressly granted are reserved.

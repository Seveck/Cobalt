# Security policy

Cobalt keeps people's private notes, decisions and code on their own computer, and every AI they
use talks to it. Security problems are taken seriously, and reports are welcome.

*¿Hablas español? Puedes escribir el informe en español.*

## Supported versions

Only the latest published release gets security fixes. The in-app updater installs it (signed
updates), or download it from the [releases page](https://github.com/Seveck/Cobalt/releases/latest).

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for a security problem.**

Report it privately through **[Security → Report a vulnerability](https://github.com/Seveck/Cobalt/security/advisories/new)**
on this repository. Only the maintainer can see the report.

Please include:

- what an attacker can do, and what they need first (for example: another program running on the
  same computer, a crafted file in an indexed folder, a malicious web page, a malicious AI reply);
- the Cobalt version (Settings → About) and your operating system;
- the steps to reproduce it, ideally with a small proof of concept;
- any idea you have for a fix.

Never include real memories, notes, paths, keys or other personal data: use made-up data.

## What happens next

1. You get an acknowledgement within **7 days**.
2. The report is confirmed or declined, with the reasons, within **30 days**.
3. A fix is prepared privately and published in a new release. You are credited in the advisory,
   unless you prefer not to be.
4. The advisory is published after the fixed release is available, so people can update first.

Please give us that time before disclosing the problem publicly.

## Scope

In scope, for example:

- the local background service and its interfaces: the MCP server (`cobalt --mcp-stdio` and
  `http://127.0.0.1:7437/mcp`), the HTTP API and the local socket, and their tokens
  (`~/.cobalt/daemon.token`, `~/.cobalt/mcp-http.token`);
- anything that lets another program, a web page or an indexed file read, change or delete
  memories, or run code, without the user's permission;
- ways around Cobalt's own protections: secret redaction, the Token Firewall, read-only mode,
  the permissions set in Connectors, the encrypted vault, backups and restore;
- prompt injection through memories, documents or the agent board that makes an AI act against
  the user through Cobalt's tools;
- the updater and the installers (signature checks, download sources);
- the hooks and global instructions Cobalt installs for AI tools;
- this repository's workflows and release process.

Out of scope:

- attacks that already need full control of the user's account or computer;
- what an AI model itself decides to do, when Cobalt's tools and protections behave as documented;
- problems in third-party software that Cobalt does not ship, unless Cobalt makes them worse;
- missing best-practice headers or settings with no demonstrated impact.

## How Cobalt is protected

- Installers and updates are built only by this repository's release workflow and signed; the
  in-app updater refuses an update whose signature does not match.
- The signing key is only available to release builds, after the maintainer approves each run.
- Every change reaches `main` through checks on Linux, macOS and Windows, automated code scanning
  (CodeQL), dependency review and license checks; GitHub Actions are pinned by commit hash.
- Dependabot watches the Rust, npm and GitHub Actions dependencies for known vulnerabilities.
- Secret scanning with push protection blocks credentials from being pushed to the repository.

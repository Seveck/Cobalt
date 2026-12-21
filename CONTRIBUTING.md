# Contributing to Cobalt

Thank you for your interest in Cobalt. Bug reports, ideas and code are all welcome.

## How Cobalt is licensed

Cobalt is free for everyone under the [Apache License 2.0 with the Commons Clause](LICENSE)
condition: anyone may use it, change it and share their version, but nobody may sell it.

## Ways to contribute

- **Report a bug:** open an issue with your operating system, the Cobalt version (Settings →
  About), the steps to reproduce it, what you expected, and what happened instead.
- **Suggest a feature:** open an issue that describes the problem you want solved before you
  propose a solution.
- **Report a security problem privately.** Do not open a public issue. Use **Security → Report
  a vulnerability** on this repository.
- **Contribute code or documentation:** open an issue first for anything larger than a small fix,
  so we can agree on the approach before you spend time on it. Then open a pull request.

The author may decline any contribution, for example one that does not fit the project's
direction. This is not a judgement of your work.

## How pull requests are reviewed

Every pull request goes through the same steps, so it helps to know them before you start:

1. **Automatic checks** must pass: tests and a real smoke test on Linux, macOS and Windows, code
   scanning (CodeQL), and the security checks of every dependency it adds (known
   vulnerabilities, licenses and sources).
2. **CodeRabbit** leaves a first automatic review within minutes. Answer or fix its comments; it
   is advice, not a decision.
3. **A code owner** (see `.github/CODEOWNERS`) reviews and approves it. Changes to security
   sensitive parts (the MCP server, the database, file reading, workflows) always need the
   maintainer.

The checks of a pull request from outside the project wait until the maintainer approves the
run: that is a safety rule for every outside pull request, not a judgement of your work.

New here? Look for issues labelled
[`good first issue`](https://github.com/Seveck/Cobalt/labels/good%20first%20issue).

Never put real personal data, keys or tokens in a pull request, issue or test. Report security
problems privately, as [SECURITY.md](SECURITY.md) explains.

## Your contribution

A pull request is a contribution under the same license as Cobalt (section 5 of the Apache
License 2.0), so there is no separate agreement to sign. By opening one you confirm that it is
your own work, or that you have the right to submit it under that license, and you say in the pull
request if any part comes from someone else, and under which license. You keep your copyright, and
the author does not have to accept a contribution.

## Development

Requirements: [Rust](https://rustup.rs) (stable), Node.js 22, pnpm 10 and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```bash
pnpm install
pnpm tauri dev                                         # run the app
cargo test --workspace                                 # Rust tests
cargo clippy --workspace --all-targets -- -D warnings  # Rust lints
cargo fmt --all --check                                # Rust formatting
pnpm typecheck && pnpm lint && pnpm build              # frontend checks
```

Before you open a pull request:

- All the checks above pass.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), for example
  `fix(search): keep exact matches first`.
- Any change users can see is also described in **both** user guides: `docs/USER_GUIDE.md`
  (Spanish) and `docs/USER_GUIDE.en.md` (English). The in-app Help and the chat assistant answer
  from these files.
- Any change to shared types updates `docs/CONTRACTS.md`, `crates/cobalt-core` and
  `src/types/contracts.ts` together, and raises `CONTRACT_VERSION`.
- Tests and fixtures use made-up data only. Never use real names, messages, paths or memories.
- The interface keeps every motion eased: nothing should start, stop or change abruptly.

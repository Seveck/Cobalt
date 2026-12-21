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

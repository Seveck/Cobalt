# Contributing to Cobalt

Thank you for your interest in Cobalt. Bug reports, ideas and code are all welcome. Please read
this page first, especially the [Contributor License Agreement](#contributor-license-agreement):
it is required for any code or documentation contribution.

## How Cobalt is licensed

Cobalt is **source-available**, not open source. It is published under the
[PolyForm Noncommercial License 1.0.0](LICENSE), and its author also sells commercial licenses.
For that dual licensing to remain possible, the author must hold the rights to every part of the
code, including contributions. That is why contributions need the agreement below.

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

## Contributor License Agreement

By submitting a contribution (code, documentation, translations, images or any other material) to
this repository, for example through a pull request, you ("You") agree to the following terms
with Cobalt's author, Seveck ("the Author"):

1. **Your right to contribute.** The contribution is your original work, or you have the right
   to submit it under these terms. If your employer or anyone else has rights to it, you have
   their permission to make this agreement. You will say so in the pull request if any part of
   the contribution comes from a third party, and name its license.
2. **Copyright license.** You grant the Author and anyone who receives Cobalt from the Author a
   perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, copy, modify,
   publish, distribute, sublicense and sell your contribution and works based on it, under any
   license terms the Author chooses. This includes noncommercial and commercial licenses, and
   changing Cobalt's license in the future.
3. **Patent license.** You grant the Author and anyone who receives Cobalt from the Author a
   perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to any of your patent
   claims that your contribution, alone or combined with Cobalt, would infringe. The license
   covers making, using, selling, offering for sale, importing and otherwise transferring Cobalt.
4. **No obligation.** The Author is not required to use your contribution. You provide it
   "as is", without warranties of any kind, and you are not expected to provide support for it.
5. **No compensation.** You will not receive payment or royalties for your contribution,
   including when Cobalt is sold or licensed commercially.
6. **You keep your copyright.** This is a license, not a transfer of ownership. You may still use
   your own contribution in any other way.

To accept, tick the agreement box in the pull request template. **Pull requests without that
confirmation will not be merged.**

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

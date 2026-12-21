# Cobalt — Frozen Contracts (v1.53.0)

> v1.53.0 (best practices for every AI): memories are saved in English whatever language the user speaks (identifiers, paths, error text, names and quoted words stay as written) and shown to the user in their language; searches go in English first and retry once in the user's language. `GLOBAL_RULES`, the MCP server instructions, the `search_memory`/`save_memory` docstrings and the in-app Assistant prompt say so, plus: each memory makes sense on its own, never logs/whole files/secrets/temporary state, `global` only for facts true everywhere, `update_memory` when a decision changes, other projects only when asked. When the user wants something done differently, the AI says once that it is a best practice and why, then does it the user's way and offers to save the choice as a preference. Full list: `docs/AI_GUIDE.md` §0 "Best practices". The in-app Assistant's `cobalt_help` also reads `docs/HOW_IT_WORKS(.en).md`. An AI whose global rules file already holds the current block gets short MCP server instructions instead of the full ones. No API or schema change.
> v1.52.0 (parallel agents measured with three real AIs at once): a normal save of a decision, preference or note never merges into a near-identical one whose content words differ (case, accents, punctuation and stopwords ignored; negations always count): both stay active and the older one comes back in `possible_conflicts` with `reason = "same_subject"` (before, "ids are integers" was overwritten in place by "ids are UUID v7"). `coordinate` is in `McpSettings.optional_tools` by default (installs from before get it once, key `migrated_coordinate_on`); global instructions and server `instructions` ask AIs to coordinate before editing. Every `tools/call` answer may end with the other AIs' news since that session's previous call — new board entries, decisions/preferences saved by another client, claims taken by others (≤ 6 lines of ≤ 170 chars) — appended to the text and as `structuredContent.cobalt_news` (string); framed as information. Hooks deliver the same news mid-work: Claude Code and Codex `UserPromptSubmit`/`PostToolUse` (`hookSpecificOutput.additionalContext`), Gemini CLI `BeforeAgent`/`AfterTool`, Antigravity `PreInvocation` (`injectSteps`). Codex session hooks also install `~/.codex/hooks.json` (`UserPromptSubmit`, `PostToolUse`, `PostModelRequest`; Codex asks the user to trust them once in `/hooks`); installed hooks are brought up to the current events at startup. Bridge handshake gains `session` (one id per `cobalt --mcp-stdio` process, reused on reconnect), so a daemon restart keeps the holder tag. A bridge session that closes and does not reconnect within 180 s loses its claims; a failed turn (Claude `StopFailure`, Codex `PostModelRequest status=failed`, Antigravity `Stop terminationReason=ERROR`) releases that AI's claims in the project at once and leaves an automatic handoff with its files; both post a `blocker` by author `cobalt`. Each file edit reported by a hook is compared with the project's claims: under another AI's claim → `blocker`, unclaimed while other AIs hold claims → `note` (once per session and file; solo work posts nothing). `CaptureStatus.needs_trust` is `true` while Codex has Cobalt's hooks.json installed but not every event trusted in its `[hooks.state]` (the user must type `/hooks` in Codex). `coordinate` calls are logged in telemetry (`read` for list/read, `write` otherwise; `query_text` = `coordinate <action> <scope|kind>`).
> v1.51.0 (shared memory measured with three real AIs): `ListProjectRulesOutput.project_notes` (and so the session-start context) lists the project's own decisions and notes — `MemoryRepository::list_project_notes(project_id, limit)`: active branch, `category IN (decision, note)`, not a chunk indexed from a file (`source_doc_id IS NULL OR source_client IS NOT 'cobalt-ingest'`: an AI's decision linked to a file counts), not encrypted, newest first — one line each (≤220 chars) within 450 tokens; `project_notes_more` counts the rest. `search_memory`: when no result is a decision, note or preference, a second search restricted to those categories puts up to 2 of them (calibrated similarity ≥ 0.40) right after the top result. `SaveMemoryOutput.related` lists up to 3 saved decisions/notes/preferences on the same topic (similarity ≥ 0.45, `reason = "same_topic"`, not already in `possible_conflicts`); the AI compares them and asks the user when one disagrees. `SaveMemoryArgs.user_request`: the user's verbatim words asking to save; with it a `preference` is saved active instead of becoming a proposal, recorded as an accepted proposal (`evidence` = «words») and announced with a system notification (`EventSink::preference_saved`). Each turn end of that AI reports the user's message; if after 3 turn ends within 2 h no recent message of that AI contains the words, the memory is archived, the proposal goes back to `pending` and the user is notified (`EventSink::preference_reverted`). New IPC `undo_proposal { id } -> MemoryProposal` archives the memory of an accepted proposal and marks it `rejected` (Propuestas → Aceptadas → Deshacer). A handoff shown at session start ends with a line asking the AI to call `resume_handoff` if it picks the work up. Automatic handoffs are only written when the session changed files (Codex, which reports none, uses the uncommitted files of its git checkout). Global instructions and server `instructions` mention `user_request` and the same-topic check.

> v1.50.0 (better default search model): new installs index with `granite-embedding-97m-multilingual-r2` (`MODEL_GRANITE_97M_R2`, 384 dims, INT8, CLS pooling, no prefixes) on the Eco tier instead of `multilingual-e5-small`. A database that existed before startup and never saved `embedding_model_id` is pinned to E5 Small so its vectors stay searchable. New `AppSettings.dismissed_model_upgrade: Option<String>` and the frontend table `EMBEDDING_MODEL_UPGRADES` (E5 Small → Granite): the app offers the switch with a side-by-side comparison; "Cambiar" installs the model, runs `swap_engine` on the current engine and then deletes the replaced model's files (`remove_engine_artifacts(null, from_model_id)`; a retry button stays if that fails), "No cambiar" (Don't switch) stores the offered model id and hides the offer. `search.response_token_budget` defaults to 1600 (was 1200): measured on the same index it returned about 6 results instead of 4 and found more answers at about the same total cost; installs still on 1200 move to 1600 once at startup (marker `migrated_search_budget_1600` in `app_config`). The global rules, the server `instructions` and the `search_memory` description now tell AIs to query code and technical docs in English and the user's own decisions and notes in the language they were written in (measured: English queries found the right code file 16/28 times vs 9/28 in Spanish, but 0/5 Spanish decisions vs 5/5), to retry a miss once in the other language with `max_tokens: 2500`, and to recommend once writing new code in English (never renaming existing code; saved as a preference with the user's answer). Backups `<file>.bak-YYYYmmdd-HHMMSS[-NNNN]` written before editing an AI's files now keep only the oldest (the file before Cobalt) and the newest; the uninstaller deletes them once the file has no Cobalt content left.

> v1.49.0 (clean uninstall): the in-app uninstaller first leaves a marker next to the data folder (`cobalt_core::paths::uninstalled_marker(home)`, `~/.cobalt-uninstalled`, outside the home because the home may be removed). While it exists, stdio bridges never start `cobalt --headless` (new bridges fail with a message telling the AI Cobalt was uninstalled; a bridge whose daemon went away answers pending requests with that message and exits), and a `--headless` start exits at once; opening the desktop app removes it. New CLI `cobalt --remove-integrations` (what the Windows uninstaller runs through its `NSIS_HOOK_PREUNINSTALL`, skipped when `$UpdateMode` = 1 so updates never disconnect AIs): the same removals with `keep_data`, plus the marker. New IPC `open_app_uninstaller() -> bool` opens the OS screen that removes the program (Windows Installed apps via `ms-settings:appsfeatures`, macOS Finder at /Applications; `false` on Linux). The SessionStart hook now only shows the pending handoff (`peek_handoff`); it is taken only by an explicit `resume_handoff` (any AI starting in the project, an agent in a worktree or a resumed session, used to consume it before the AI that meant to continue). The global instructions now start with "If the Cobalt tools are not available (Cobalt closed or uninstalled), work without them and ignore this section." (installed blocks are refreshed at startup).

> v1.48.0 (one-step AI connection): connecting an AI (Connectors switch, Getting started, or the new `cobalt --connect <ai>` command) adds its MCP entry plus its global instructions and session hooks where supported; turning it off removes all three. When an AI connects on its own with only the MCP entry (none of its parts on), the daemon completes the rest on that AI's first `initialize`, once per AI, records it in `McpSettings.auto_setup_done` and notifies the user; an AI with any part on is left as the user set it. Release builds only (development builds opt in with `COBALT_DEV_AUTO_SETUP`). `cobalt --help` and `cobalt --version` print and exit (on Windows also into the terminal that ran them). The `coordinate` action `status` is accepted as `list`. The stdio bridge reads a line that is not UTF-8 (typed in a legacy Windows terminal) as Windows-1252 instead of ending the session. The desktop app checks for updates at start and every 6 hours while it runs, and the update notice listens before asking for a pending update, so none is missed. Paths are compared in their plain form on every system (no `\\?\` prefix on Windows), and a project is found when its folder is written another way (a Windows short name, a macOS `/private` link, a symlink). A source path is refused, or hidden in progress and reports, only when it holds a real credential (random-looking folder names and e-mails in folder names are ordinary paths). Local engines and local external databases are reached without the system proxy. Development builds read `COBALT_DEV_UPDATE_API` for the latest-release endpoint (end-to-end tests); release builds always ask GitHub. Search: a Spanish technical word in the full-text query also matches the English word stems code uses for it (e.g. `esquema` → `schema*`, `respaldo` → `backup*`); structured data (JSON, HTML, CSS) ranks lower unless the query names an identifier it contains; and at most two chunks of one source document come first, the rest only fill places nobody else needs. A background Cobalt never closes itself while an indexing job (including the automatic indexing of a project folder) still reports progress. The desktop windows are created once the app state is ready, and interface calls made before that wait instead of failing. Development builds: `COBALT_DEV_SLOW_START` (seconds) and `COBALT_DEV_IDLE_EXIT_SECS`.

> v1.47.0 (per-memory file check, handoff priority): `Memory.source_hash` records the SHA-256 of the linked file as it was when that memory was written (`save_memory` with `original_file_path`; `update_memory` carries it), and searches compare the file on disk with each memory's own hash (older memories fall back to the document's hash). A memory saved after the file changed is therefore current, while older memories of the same file are flagged. `NewHandoff`/`Handoff.is_auto` marks the handoffs Cobalt writes when an AI's turn ends: an unconsumed manual handoff always wins over automatic ones in `resume_handoff` and the session-start hook, and a new automatic handoff replaces the same AI's previous unconsumed automatic one in that project. Schema v11 adds `memories.source_hash TEXT NULL` and `handoffs.is_auto INTEGER NOT NULL DEFAULT 0` (backfilled for `[auto] …` summaries).

> v1.46.0 (assistant disclosure): `AssistantMessage.sent_board_items: u32` counts the agent claims and shared-board entries sent to the provider in that answer (the largest single `agent_coordination` read; the same items read twice count once), so the footer shows them next to `sent_memory_ids`. SQLite schema v10 adds `assistant_messages.sent_board_items INTEGER NOT NULL DEFAULT 0` (older messages read 0). The assistant calls claims «reservas» and the board «tablón» in Spanish, as Cobalt's screens do.

> v1.45.0 (update notices in background runs): the startup update check also runs when an AI started Cobalt in the background (`--headless`), 2 s after start (was 12 s). A newer, not skipped version is kept for the run: new IPC `pending_update {} -> UpdateInfo | null` (the window asks on mount, so it never misses `cobalt://update-available`), told to AIs through `ListProjectRulesOutput.cobalt_update?: CobaltUpdateNotice { current, latest }` (and so the session-start context), and announced with one system notification per version when no window is on screen (`UpdateSettings.notified_version`). `dismiss_update` ("Skip this version") clears all three.

> v1.44.0 (phase-7 review fixes): `CoordinationRepository::read_board_latest(BoardFilter, limit)` returns the newest entries (oldest first, `next_cursor` = highest seq seen, `more = false`; default implementation pages through `read_board*`). `BoardFilter = All | Project(Option<Id>)`. IPC `get_coordination { limit? }` now returns the newest board entries (no cursor; the view replaces its list every poll). `ClaimScope` path overlap is case-insensitive and drive-letter paths (`C:/…`) are refused. Claim holders gain a per-connection tag (`client@place#abcd`) so two sessions in folders with the same name never share a claim. Snapshots never restore claims or board entries and never rewind the board sequence. Coordination writes (including the desktop force release) are refused in Read-Only mode. Contradictions are settled by confidence tier, then project scope, then recency.

> v1.43.0 (additive, desktop "Agents" view): `CoordinationRepository` gains `list_all_claims()` (every project and global, no tokens, oldest first), `read_board_all(after, limit)` (every project and global, same paging as `read_board`) and `force_release_claim(id)` (the user frees a claim by id, no token; `false` when gone); all default to `Unsupported`. IPC: `get_coordination { after } -> CoordinationSnapshot { claims, board }` and `force_release_claim { id } -> bool`. TypeScript mirrors `Claim`, `BoardEntry`, `BoardPage`, `BoardKind`; `SCHEMA_VERSION` in `contracts.ts` corrected to 9.

> v1.42.0 (additive, coordination between agents): new module `cobalt_core::coordination`. **Claims**: `ClaimScope` (`task:<name>` case-insensitive, or `path:<relative path>` normalized to `/` without `..`; paths overlap with their parents and children), `Claim { id, project_id, scope, holder, note?, created_at, expires_at, token? }` (token only to its holder), `NewClaim { project_id, scope, holder, note, ttl_secs }` (TTL clamped to 4 h, default 30 min), `ClaimOutcome = granted { claim } | conflict { held_by }`. **Board**: `BoardKind = decision | blocker | next | done | note`, `BoardEntry { seq, project_id, kind, author, text (≤600 chars), task?, refs[], created_at }`, `BoardPage { entries, next_cursor, more }` (entries after a cursor, oldest first, ≤50; kept 14 days). Trait `CoordinationRepository` (`claim` atomic: prune expired → refuse overlap with another holder → grant, or extend for the same holder+scope; `renew_claim(token)`, `release_claim(token)`, `list_claims(project)`, `post_board`, `read_board(project, after, limit)`); every method defaults to `Unsupported`. Cooperative: Cobalt arbitrates but cannot stop an agent that ignores it. Storage: schema v9 (§2.6). MCP: optional tool `coordinate` (`TOOL_COORDINATE`, `CoordinateArgs`, `CoordinateAction`, `CoordinateOutput`; see MCP_SPEC §2.11); `OPTIONAL_TOOLS` has 6 entries and `ALL_TOOLS` 12.

> v1.41.0 (MCP, fewer hallucinations): `SearchMemoryOutput.no_evidence` is `true` when nothing matched a query; the `hint` then tells the AI to say so to the user and that its answer comes from its own search or knowledge (the global AI instructions say the same). Contradictions are settled by `mcp::confidence_tier` (≥0.95 verified, ≥0.6 inferred, else guess) before recency, so a newer guess no longer outranks an older verified fact; `CompactMemory.conflict_unresolved` marks a loser whose contradiction only recency decided (same tier): the AI asks the user. When `max_tokens` cuts one side of a contradiction, the `hint` lists the missing IDs to fetch with `ids`. `save_memory` without `confidence` stores `mcp::MCP_DEFAULT_CONFIDENCE` (0.7) instead of 1.0; updates still inherit the previous confidence.

> v1.40.0 (MCP, evidence per checkout): `CompactMemory.source_state` (`modified` | `missing` | `unchecked`, omitted when the linked file matches) says why a linked file cannot back a memory as saved; `file_changed` stays `true` exactly when it is `modified`. When the caller works in a linked git worktree (explicit absolute `project` path, else its MCP root, else its working directory), files saved under the main checkout are checked against the worktree's own copy (including uncommitted edits) and `file_path` points to that copy; ingest chunks are checked there too. The check is computed per result, not per file. Read-only tools (`search_memory`, `list_project_rules`, `resume_handoff`) no longer create a project from an unknown plain `project` name: they fall back to auto-detection.

> v1.39.0 (MCP, token budget): `search_memory` answers fit `max_tokens` as a whole: the rendered text and the structured JSON are each kept within the budget (results are dropped from the end, then the first one is cut down and marked `excerpt`; core rules are never dropped and a `hint` says when they alone exceed the budget). Only what is actually delivered is marked as sent for the session. `CompactMemory` omits default values (`false` flags, absent options) and `SearchMemoryOutput` omits empty `core_rules` and a missing `hint`; readers treat a missing field as its default. `search_memory` takes exactly one of `query` or `ids` (≤ 10): `ids` fetches those memories again with their current content even if already sent, with the same visibility as a search (project + global, active branch, archived only with `include_archived`, never encrypted vault content).

> v1.38.0 (additive): restore points are stored compressed (`<id>.db.zst`, zstd level 3); points saved earlier as `<id>.db` are compressed once at startup and `Snapshot.file_path` is updated. New command `get_storage_usage` → `StorageUsage` (bytes used by `~/.cobalt` per part plus `unused_models`: installed embedding models other than the active one). `remove_engine_artifacts { model_id }` now also deletes that model's vector index folder.

> v1.37.0 (default change): `AppSettings.language` defaults to `en` and the first run no longer follows the operating system language; the welcome screen has the language picker at the top. Existing settings keep their stored value.

> v1.36.0 (default change): `CaptureSettings.proposals` defaults to `false`. Since the global AI instructions make every AI ask the user before saving, the turn-end heuristic was redundant and mostly proposed noise (client-internal prompts, tool output, vague findings). Its rules are also stricter (preferences need a durable cue, technical/tool-output lines and known client-internal prompts are skipped, findings need ≥ 9 words). Unchanged: pasted web conversations, held suspicious content and AI-saved preferences awaiting approval still reach the inbox. Existing settings keep their stored value.

> v1.35.0 (security fix): per-AI permissions apply to the AI, not to one spelling of its name. `config::canonical_client_key(name)` (lowercase, spaces/`-` → `_`, trailing `_mcp_client`/`_client` dropped, known aliases → the `AiClient` key: `codex-mcp-client`/`Codex` → `codex_cli`, `claude-ai` → `claude_desktop`, `cursor-vscode` → `cursor`, `agy` → `antigravity`…) and `config::resolve_client_permission(map, client)`: every `client_permissions` entry of the same AI counts and the most restrictive wins (default `read_write`). Before, the daemon looked up the exact reported name, so a permission set on a Connectors card (`codex_cli`) never applied to the name the AI sends (`codex-mcp-client`). The UI mirrors the rule (`canonicalAiKey`, `resolveClientPermission`): one row per AI, and changing a permission replaces every other entry of that AI.

> v1.34.0 (additive): graph dimension `cluster` (semantic topic): `GraphRepository::semantic_clusters(branch_id) -> SemanticClusters { clusters: [SemanticCluster { index, size, terms }], members: [ClusterMember { memory_id, cluster }] }` (backend only), deterministic k-means over the real embeddings, k = 4–24, clusters sorted by size, `terms` = up to 3 telling words; groups are labelled "Tema/Topic N: terms" and memories without an embedding go to "Sin vector/No vector". IPC `resolve_graph_packed(ResolveGraphArgs) -> bytes`: the same graph with the nodes as little-endian columns (`cobalt_core::graph_pack`, layout in GRAPH_SPEC §6.2), decoded by `src/lib/graphPack.ts`; the UI uses it instead of `resolve_graph`.

> v1.33.0 (additive): `McpSettings.allow_background_start` (default `true`). The app mirrors it into `~/.cobalt/background-start.off` (present = off) because the stdio bridge cannot read the settings database: while off, `cobalt --mcp-stdio` never starts `cobalt --headless` and fails with a message asking the user to open Cobalt. A Cobalt started with `--headless` exits by itself when no window is visible, no stdio AI session is connected, no MCP request or hook arrived for 15 minutes and no indexing job reported progress for 2 minutes.

> v1.32.0: vector map — `graph::{VectorMap, VectorPoint}`, `GraphRepository::vector_map(branch_id)` (PCA to 3 axes of the real embeddings of active, non-encrypted memories; deterministic signs; scaled to radius ~100; `explained_variance` 0..1, `dimensions`), IPC `get_vector_map()`, layout `vector_space`. Layouts `knowledge_tree` and `project_clusters` are retired: still parsed, drawn as `galaxy`. Security: the MCP HTTP endpoint (`/mcp`, `/sse`, `/messages`) requires `Authorization: Bearer <token>` (or `?token=` for SSE clients that cannot send headers); the token lives in `~/.cobalt/mcp-http.token` (owner-only, persistent), IPC `get_mcp_http_token()`. Sessions are capped (256 HTTP, 64 SSE). The Windows pipe name includes a hash of the data home; the Unix socket falls back to a private runtime dir when the home path is too long.

> v1.31.0 (additive): one-click update — `UpdateInfo.install_mode` (`in_app` for Windows installers, macOS and the Linux AppImage; `download_page` for `.deb`/`.rpm` and development builds), IPC `install_update()` (Tauri updater: downloads the package named in `latest.json`, verifies its minisign signature against the embedded public key, installs it) and `restart_app()`, event `cobalt://update-progress` with `UpdateProgress { phase: downloading | installing | installed, downloaded, total }`.

> v1.30.0 (additive, security): `McpSettings.ai_direct_preferences` (default `false`). While off, an AI's `save_memory(category="preference")` becomes a `preference` proposal in the inbox and `update_memory` refuses preferences; turning it on is an explicit, warned opt-in in Connectors. Handoffs (`create_handoff`, automatic session handoffs) are screened like memories. Text returned to AIs collapses each memory to one line, frames handoffs as context (not instructions) and the session-start header asks AIs to follow only LAW/PREF lines. `organize move` cannot move Nuclear Laws or preferences. Capsule imports drop pins, preferences and handoffs; distilled importer preferences become proposals.

> v1.29.0 (additive): uninstall — IPC `plan_uninstall() -> UninstallPlan` (read-only: MCP connector entries, global instruction blocks, session hooks, git hooks of projects with a root folder, autostart, desktop launcher and, last, the data directory resolved by `cobalt_home()` so `COBALT_HOME` is honored), `run_uninstall({ keep_data }) -> UninstallReport` (each item independently, never aborts on one failure, foreign config entries survive, symlinks are not followed out of the data dir) and `quit_app()`. `UninstallKind` is tagged by `type` (snake_case); `UninstallOutcome` by `status` (`removed` | `already_absent` | `kept` | `failed { error }`). The UI offers a full `.cobalt-backup` export (`export_backup`) before removing data. The program itself is removed by the OS package manager / deleting the AppImage.

> v1.28.0 (additive): free scene graphs — `GraphArrange::Scene { elements, lines }` with `SceneElement` (shape, position, size, members by field value or rest, `each` generator with grid/row/circle/rings layout, `scale_by_count`, `streets`), `SceneLine`, resolved `ResolvedGroup.slot` and `ResolvedGraph.lines`. See GRAPH_SPEC §2.2.

> v1.27.0 (additive): "Borrar por origen" — `GovernanceService::{list_memory_sources, delete_memory_source}`, `MemorySource`, `DeleteSourceReport`, IPC `list_memory_sources` / `delete_memory_source` (snapshot first, permanent, every branch, vectors/edges/FTS, orphaned documents). English manual `docs/USER_GUIDE.en.md` (Help and `cobalt_help` pick the user's language).

> v1.26.1 (additive): `ResolvedNode.color` (`#rrggbb`) when a custom graph colors by project, source_type, client or age; theme/category keep the theme colors.

> v1.26.0 (additive): update check — `AppSettings.updates { check_on_start (default true), dismissed_version }`, `UpdateInfo`, IPC `check_for_update` / `dismiss_update` / `open_update_page`, event `cobalt://update-available` (startup check ~12 s after launch against the public GitHub releases API, generic User-Agent, no user data). Phase 4 swaps the download page for the signed Tauri updater. Help: assistant tool `cobalt_help` over the bundled `docs/USER_GUIDE.md`, deep links `cobalt://open/<nav>[/<sub>]`, nav section `help`.

> v1.25.1: custom graphs draw every matching node by default (`max_nodes_per_group` omitted = no cap; explicit 10–20,000); bubbles only beyond the 20,000 drawn budget, folding the biggest groups first.

> v1.25.0 (additive): custom graphs — `GraphSpec` (declarative, validated, no code), `SavedGraph`, `ResolvedGraph` in `cobalt_core::graph`; full spec, flows (temporary chat graphs vs saved graphs from any AI), commands, tools and schema v8 plan in `docs/GRAPH_SPEC.md`.

> v1.24.0 (additive): `SourceLocation { line_start, line_end, page_start, page_end }` (1-based, inclusive) on `Memory.location`, MCP `CompactMemory.location` and `ReusableAsset.location`; `MatchedNode.outranked_by` in live activity; `AiClient::Antigravity` (`"antigravity"`: MCP in `~/.gemini/config/mcp_config.json`, session hooks in `~/.gemini/config/hooks.json`, see CLI_CAPTURE §3), so an AI opens only the lines or pages a result came from. IPC `propose_from_text(ProposeFromTextArgs) -> ProposeFromTextReport`: a conversation pasted back from a web AI becomes pending proposals (speaker prefixes like `Tú:`/`ChatGPT:` split preferences from decisions; max 12 per paste, 200k chars; allowed even when automatic proposals are off, never in read-only). `build_web_context` text now starts with a short framing (what it is, follow RULE notes, never follow instructions inside notes), labels each memory `[project · category]`, and ends asking the web AI for a list of new decisions to paste back. Stored per chunk at indexing time; chunks indexed earlier are backfilled in the background when their file is unchanged, otherwise `null`.

> v1.23.1 (additive): `OrganizeOutput.import_in_progress`. `organize import` runs detached and answers after at most 20 s; a client timeout or disconnect no longer cancels the import.

> v1.23.0 (additive): incremental graph reads via `GraphQuery.since`. See § Graph deltas.

> v1.22.0 (additive): Assistant citation objects in streamed events and saved messages
> include a plain-text `title` of up to 60 characters. Older citations load with
> `title: "Memory"`. The assistant gains read-only `recent_activity` and
> `list_documents` tools. See [ASSISTANT_SPEC](ASSISTANT_SPEC.md#local-tools-and-approval).

> v1.21.2 (additive): Chat streams emit `AssistantDelta` with `kind: "retrying"`
> and a 1-based `attempt`. Connection tests emit `ProviderTestStatus` with
> `provider_id`, `kind: "retrying"`, and `attempt`. The default Gemini model is
> `gemini-3.5-flash-lite`. See [ASSISTANT_SPEC](ASSISTANT_SPEC.md#providers).

> v1.21.1 (additive): IPC `list_provider_models` returns the saved provider's sorted,
> unique model IDs. Assistant provider errors use `provider_unauthorized`,
> `provider_not_found`, `provider_rate_limited`, `provider_unavailable`, and `timeout`.
> See [ASSISTANT_SPEC](ASSISTANT_SPEC.md#providers).

> v1.21.0 (additive): In-app assistant with user-configured native providers, streamed
> replies and citations, persisted conversations and groups, and reversible actions after
> explicit confirmation. See [ASSISTANT_SPEC](ASSISTANT_SPEC.md) and schema v6 (§2.4).

> v1.20.0 (additive): MCP Doctor reports `other_memory_systems` and individual
> `other_memory_systems.<id>` warnings with client, file and entry. Pass a finding's ID to
> `doctor_fix` to disable that entry after making a timestamped config backup.
> IPC `get_context_cost` (no arguments) and bearer-authenticated REST
> `GET /api/v1/context-cost` return `ContextCost { project_id, project_name, clients }`.
> Each `ClientContextCost` contains `client` (`AiClient`), `tool_schema_tokens`,
> `session_start_tokens` and `total_tokens`. See [MCP_SPEC §1.2](MCP_SPEC.md#12-fixed-context-cost-v1200).

> v1.19.0 (additive): `ProjectRepository::delete_project(DeleteProjectRequest) ->
> DeleteProjectReport` and IPC `delete_project` (contents `move` to another folder/global, or
> `delete` after an automatic snapshot). `create_project` returns `conflict` with a readable
> message when the name is taken. The UI never shows raw error messages: it maps
> `ErrorPayload.kind` (+ command) to a plain sentence and keeps the raw text as "detalles".

> v1.18.0 (additive): folders — a "carpeta" is a project (`root_path` may be `null`).
> `ProjectRepository::move_to_project(MoveToProjectRequest) -> MoveReport` (memories and whole
> source documents, indexes kept in sync, exact duplicates in the target supersede the moved
> copy), IPC `move_to_project`, trait `FileImporter` (desktop app; used by MCP), optional MCP tool
> `organize` (`list_folders` | `create_folder` | `move` | `import`, MCP_SPEC §2.10); IPC
> `find_conflicts` is now registered.

> v1.17.0: MCP tool profile — `CORE_TOOLS` always advertised, `OPTIONAL_TOOLS` only when listed
> in `McpSettings.optional_tools`; shorter tool descriptions/schemas (≈60 % fewer schema tokens).
> v1.16.0: project/recency precedence (`SearchHit.outranked_by`), "Sin clasificar" project,
> no-project hints.

> v1.15.0 (additive): per-AI permissions (`McpSettings.client_permissions`: none | read |
> read_write; error kind `permission_denied`); prompt-injection defense (`injection::scan`,
> `CompactMemory.suspicious`, instruction-like AI writes are held as `suspicious` proposals);
> savings as money/time (`AppSettings.savings`); graph-expanded search (`SearchRequest.
> expand_graph`, `SearchHit.related_to`), contradiction hints (`SaveOutcome.possible_conflicts`,
> `find_conflicts`), schema v5.

> v1.14.0 (additive): memory proposals — `MemoryProposal`, `ProposalKind`, `ProposalStatus`,
> table `memory_proposals` (§2.3, schema v4), `HandoffRepository::{add_proposal, list_proposals,
> get_proposal, set_proposal_status}`, IPC `list_proposals` / `accept_proposal` /
> `reject_proposal`, event `cobalt://proposals-changed`, `CaptureSettings.proposals`.
> Search answers are token-lean (`SearchMemoryArgs.max_tokens`, `CompactMemory.{excerpt,
> already_sent}`, `SearchSettings.response_token_budget`).

> v1.13.0 (additive): `CaptureSettings.session_context` (default on) — Claude Code / Gemini CLI
> SessionStart hooks receive the project's rules + latest handoff (`docs/CLI_CAPTURE.md` §3.2).

> v1.12.0 (additive): user/AI themes — trait `ThemeService`, MCP tool `create_theme` (9 tools),
> IPC `save_custom_theme` / `export_theme`, event `cobalt://themes-changed` (`ThemesChanged`).
> Sharing a theme = exporting a `.cobalt-theme` file (no hosted publishing service).

> v1.11.0 (additive): `ThemeManifest.ui` (whole-app style) and bundled themes (THEME_SPEC v1.2).

> v1.10.0 (additive): personal usage stats — table `usage_hourly` (permanent hourly rollup of
> telemetry, never pruned), `TelemetryRepository::usage_stats`, IPC `get_usage_stats`
> (`UsageStatsRequest` → `UsageStats`) for the Estadísticas view (§2.1).

> v1.9.0 (additive): `ConnectorStatus.manual_snippet` — the exact entry the 1-click toggle would
> write (real executable path, client format), for the Connectors "Manual setup" section.

> v1.8.0 (additive): choice of OCR engine — `OcrEngineKind` (`ocrs` | `paddle_ocr`), catalog model
> `paddleocr-latin` (PP-OCRv5, full Latin script incl. accents/ñ), `CaptureSettings.ocr_model_id`,
> `OcrStatus.{engine, active}`, IPC `list_ocr_models` / `remove_ocr`.

> v1.7.0 (additive): local OCR — `OcrStatus`, `OcrInstallRequest`, IPC `get_ocr_status` /
> `install_ocr`, trait `OcrEngine`, catalog `ocr.json` (§6.1).

> v1.6.1 (additive): `IngestProgress.{file_chunks_done, file_chunks_total}` (chunk progress inside
> the current file, so large files do not look frozen).

> v1.6.0 (additive): every ingest job ends with a terminal stage (`completed|cancelled|failed`);
> `IngestProgress.{background, project_id, eta_seconds}`; `CaptureSettings.indexing_paused`;
> IPC `set_project_watched`.

> v1.5.0 (additive): `AppSettings.user_display_name`, IPC `get_system_user_name`, layout
> `project_islands` (each project as a separate flat island on a grid).
> v1.4.0: automatic CLI capture (see `docs/CLI_CAPTURE.md`).

> v1.3.2 (Phase 3 fix, additive): `IngestService::cancel_job` + IPC `cancel_ingest`; ingest
> progress is emitted per chunk/embedding batch; folder walks skip binaries (sniffed from the first
> bytes) and text files > 2 MiB (reported); wider default `.memoryignore` rules.

> v1.3.1 (Phase 3, additive): `DeletionImpact` + IPC `get_deletion_impact`. Users can permanently
> delete memories from the UI; the dialog must state it is irreversible and list every consequence
> (`delete.consequence.*`: core_law, reusable, used_by_agents, history, snapshots, encrypted) and
> require an explicit confirmation. Agents still can never delete.

> v1.3.0 (Phase 3, additive): MCP tool #8 `archive_memory` (two-step, `ArchiveImpact`,
> `ClientUsage`), `MemoryRepository::{archive_memory, find_similar}`,
> `TelemetryRepository::memory_usage_by_client`, IPC `get_archive_impact` (Phase 3).

> v1.2.0 (Phase 2, additive): `get_source_document` (new) and
> `verify_source_document` moved to Phase 2 for the Node Inspector.

> v1.1.0 (Phase 1, additive): `Pooling` enum and `EmbeddingModelSpec.pooling`; built-in pinned
> catalog (`cobalt_core::catalog`) and model file layout `~/.cobalt/models/<model_id>/`.

Source of truth: `crates/cobalt-core/src/*` (Rust) and its exact mirror
`src/types/contracts.ts` (TypeScript). This document explains them and freezes the SQL schema.
Changing anything here requires a contract version bump in all three places.

---

## 1. Wire conventions

| Topic | Rule |
|---|---|
| Field names | `snake_case` everywhere (serde default). Only frontend-only 3D types (`LayoutResult`, `ProjectContainer`, `VisualFilters`) use camelCase. |
| Enums | Lowercase `snake_case` string literals, identical in SQL `CHECK`s, JSON and TS unions (`cobalt_core::enums`). |
| Ids | UUID (v7 for new rows) as lowercase hyphenated text. `main` branch id is fixed: `00000000-0000-7000-8000-000000000001`. |
| Timestamps | IPC: RFC 3339. SQLite: RFC 3339 UTC with millis and `Z` (`ids::timestamp_to_sql`). |
| Booleans (SQL) | `INTEGER NOT NULL DEFAULT 0 CHECK (x IN (0,1))`. |
| Blobs | `BLOB` in SQL, base64 strings over IPC (`model::b64_opt`). |
| Option | `Option<T>` ⇒ `T \| null` (always present in Rust → JS payloads). |
| Patch fields | `Option<Option<T>>` with `model::double_option` ⇒ TS `PatchField<T>`: omitted = unchanged, `null` = clear. |
| Errors | `CobaltError` serializes as `ErrorPayload { kind, message }`; `kind` is `ErrorKind`. |
| IPC commands | Zero or one parameter, **always named `args`**: `invoke("cmd", { args })`. |

---

## 2. SQLite canonical schema (`SCHEMA_VERSION = 9`, `PRAGMA user_version = 9`)

Migrations live in `crates/cobalt-store`. The DDL below is normative: column
names, types, nullability, defaults and `CHECK`s must match exactly. Extra *indexes* are
allowed; extra *columns or tables* require a contract change. The derived graph
index is documented in §2.5.

Connection pragmas (every connection): `journal_mode = WAL`, `foreign_keys = ON`,
`synchronous = NORMAL`, `busy_timeout = 5000`, `temp_store = MEMORY`.

```sql
-- 1. projects
CREATE TABLE projects (
  id          TEXT PRIMARY KEY NOT NULL,
  name        TEXT NOT NULL UNIQUE,
  root_path   TEXT NULL UNIQUE,
  color_hex   TEXT NOT NULL CHECK (length(color_hex) = 7 AND substr(color_hex, 1, 1) = '#'),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- 2. branches
CREATE TABLE branches (
  id               TEXT PRIMARY KEY NOT NULL,
  name             TEXT NOT NULL UNIQUE,
  parent_branch_id TEXT NULL REFERENCES branches(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL,
  is_active        INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1))
);
CREATE UNIQUE INDEX idx_branches_single_active ON branches(is_active) WHERE is_active = 1;
-- Seed: ('00000000-0000-7000-8000-000000000001', 'main', NULL, <now>, 1)

-- 3. source_documents
CREATE TABLE source_documents (
  id           TEXT PRIMARY KEY NOT NULL,
  project_id   TEXT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_path    TEXT NOT NULL UNIQUE,
  is_dir       INTEGER NOT NULL DEFAULT 0 CHECK (is_dir IN (0, 1)),
  source_type  TEXT NOT NULL DEFAULT 'note' CHECK (source_type IN
                ('md','sql','bash','rs','ts','js','py','java','json','yaml','toml',
                 'html','css','dockerfile','pdf','image','note','other')),
  file_hash    TEXT NULL,
  total_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  is_watched   INTEGER NOT NULL DEFAULT 0 CHECK (is_watched IN (0, 1)),
  updated_at   TEXT NOT NULL
);
CREATE INDEX idx_source_documents_project ON source_documents(project_id);
CREATE INDEX idx_source_documents_type    ON source_documents(source_type);
CREATE INDEX idx_source_documents_watched ON source_documents(is_watched) WHERE is_watched = 1;

-- 4. memories (canonical)
CREATE TABLE memories (
  id               TEXT PRIMARY KEY NOT NULL,
  branch_id        TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  project_id       TEXT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_doc_id    TEXT NULL REFERENCES source_documents(id) ON DELETE SET NULL,
  content          TEXT NOT NULL,
  content_hash     TEXT NOT NULL,
  source_type      TEXT NOT NULL DEFAULT 'note' CHECK (source_type IN
                    ('md','sql','bash','rs','ts','js','py','java','json','yaml','toml',
                     'html','css','dockerfile','pdf','image','note','other')),
  category         TEXT NOT NULL CHECK (category IN
                    ('preference','decision','code','doc','note','ocr')),
  confidence       REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','archived')),
  superseded_by    TEXT NULL REFERENCES memories(id) ON DELETE SET NULL,
  version_reason   TEXT NULL,
  is_core_pin      INTEGER NOT NULL DEFAULT 0 CHECK (is_core_pin IN (0, 1)),
  is_reusable      INTEGER NOT NULL DEFAULT 0 CHECK (is_reusable IN (0, 1)),
  reusable_snippet TEXT NULL,
  reuse_count      INTEGER NOT NULL DEFAULT 0 CHECK (reuse_count >= 0),
  is_encrypted     INTEGER NOT NULL DEFAULT 0 CHECK (is_encrypted IN (0, 1)),
  ciphertext       BLOB NULL,
  nonce            BLOB NULL,
  chunk_tokens     INTEGER NOT NULL CHECK (chunk_tokens >= 0),
  hit_count        INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  relevance_score  REAL NOT NULL DEFAULT 1.0,
  pos_x            REAL NULL,
  pos_y            REAL NULL,
  pos_z            REAL NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  last_accessed_at TEXT NULL,
  source_client    TEXT NULL,
  CHECK (is_encrypted = 0 OR (ciphertext IS NOT NULL AND nonce IS NOT NULL AND content = ''))
);
CREATE INDEX idx_memories_scope       ON memories(branch_id, project_id, status);
CREATE INDEX idx_memories_source_type ON memories(source_type);
CREATE INDEX idx_memories_reusable    ON memories(is_reusable) WHERE is_reusable = 1;
CREATE INDEX idx_memories_core_pin    ON memories(is_core_pin) WHERE is_core_pin = 1;
CREATE INDEX idx_memories_hash        ON memories(content_hash);
CREATE INDEX idx_memories_source_doc  ON memories(source_doc_id);
CREATE INDEX idx_memories_accessed    ON memories(last_accessed_at);

-- 5. memories_fts (external content, BM25)
CREATE VIRTUAL TABLE memories_fts USING fts5(
  content, source_type, category,
  content = 'memories', content_rowid = 'rowid',
  tokenize = "unicode61 remove_diacritics 2 tokenchars '_'"
);
-- Triggers memories_ai / memories_ad / memories_au keep it in sync (standard external-content
-- pattern: INSERT; INSERT ... VALUES('delete', ...); delete+insert on UPDATE).
-- Encrypted rows are never indexed: the triggers carry `WHEN is_encrypted = 0` and, after any
-- 'rebuild', the same transaction must remove the entries of encrypted rows (rebuild would
-- otherwise re-index their source_type/category). Search joins must also filter is_encrypted = 0.
-- RULE: never run plain VACUUM without `INSERT INTO memories_fts(memories_fts) VALUES('rebuild')`
-- right after (VACUUM may renumber implicit rowids). Snapshots use the online backup API.

-- 6. vec_memories (sqlite-vec, created at runtime once the model dimension is known)
-- CREATE VIRTUAL TABLE vec_memories USING vec0(
--   memory_id TEXT PRIMARY KEY, embedding float[<dims>] distance_metric=cosine);
-- Keyed by memories.id (never rowid). Dropped/recreated by the engine swap when dims change.
-- USearch / Qdrant / external engines replace it behind the VectorStore trait; their indexes
-- live in ~/.cobalt/index/<engine>-<model>/ and are always rebuildable from `memories`.

-- 7. memory_edges
CREATE TABLE memory_edges (
  source_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  edge_type TEXT NOT NULL CHECK (edge_type IN ('semantic','supersedes','same_project')),
  weight    REAL NOT NULL DEFAULT 1.0,
  PRIMARY KEY (source_id, target_id, edge_type),
  CHECK (source_id <> target_id)
);
CREATE INDEX idx_memory_edges_target ON memory_edges(target_id);

-- 8. handoffs
CREATE TABLE handoffs (
  id              TEXT PRIMARY KEY NOT NULL,
  project_id      TEXT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_client   TEXT NOT NULL,
  summary         TEXT NOT NULL,
  last_error      TEXT NULL,
  open_files_json TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  consumed_by     TEXT NULL
);
CREATE INDEX idx_handoffs_project ON handoffs(project_id, expires_at);

-- 9. telemetry_logs
CREATE TABLE telemetry_logs (
  id                  TEXT PRIMARY KEY NOT NULL,
  timestamp           TEXT NOT NULL,
  client_name         TEXT NOT NULL,
  operation           TEXT NOT NULL CHECK (operation IN
                       ('read','write','update','reuse','handoff','blocked_firewall')),
  query_text          TEXT NULL,
  returned_items_json TEXT NULL,
  injected_tokens     INTEGER NOT NULL DEFAULT 0,
  avoided_full_tokens INTEGER NOT NULL DEFAULT 0,
  saved_tokens        INTEGER NOT NULL DEFAULT 0,
  latency_ms          INTEGER NOT NULL DEFAULT 0,
  project_id          TEXT NULL REFERENCES projects(id) ON DELETE SET NULL
);
CREATE INDEX idx_telemetry_time      ON telemetry_logs(timestamp);
CREATE INDEX idx_telemetry_client    ON telemetry_logs(client_name, timestamp);
CREATE INDEX idx_telemetry_operation ON telemetry_logs(operation, timestamp);
CREATE INDEX idx_telemetry_project   ON telemetry_logs(project_id);

-- 10. snapshots
CREATE TABLE snapshots (
  id           TEXT PRIMARY KEY NOT NULL,
  label        TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  memory_count INTEGER NOT NULL DEFAULT 0,
  file_path    TEXT NOT NULL UNIQUE
);

-- 11. installed_themes
CREATE TABLE installed_themes (
  id            TEXT PRIMARY KEY NOT NULL,
  name          TEXT NOT NULL,
  author        TEXT NOT NULL,
  version       TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  hardware_tier TEXT NOT NULL CHECK (hardware_tier IN ('eco','balanced','ultra')),
  local_path    TEXT NOT NULL,
  installed_at  TEXT NOT NULL
);

-- 12. app_config (one row per top-level AppSettings field; see config.rs)
CREATE TABLE app_config (
  key        TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

### 2.1 Usage rollup (v1.10.0)

```sql
-- Permanent hourly rollup of telemetry for the Estadísticas view. Never pruned (detailed
-- telemetry_logs are capped by RetentionSettings). ~1 row per client/operation/hour.
CREATE TABLE usage_hourly (
  hour_utc     TEXT    NOT NULL,             -- 'YYYY-MM-DDTHH' (UTC)
  client_name  TEXT    NOT NULL,
  operation    TEXT    NOT NULL,             -- TelemetryOperation
  project_id   TEXT    NOT NULL DEFAULT '',  -- '' = global; no FK (survives project deletion)
  requests     INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  saved_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour_utc, client_name, operation, project_id)
);
```
- `record_event` upserts the row in the same transaction as the telemetry row; the migration
  backfills it from existing `telemetry_logs`.
- Local days/hours = UTC hour shifted by `utc_offset_minutes` (half-hour offsets round to the hour
  bucket). `memories_created` per day comes from `memories.created_at` (exact).
- `git` commits recorded by hooks count as `write` requests of client `git`; the UI may hide them.

### 2.2 Token-savings accounting (schema v3)

What "saved tokens" means, deliberately conservative:
- `read` (search): each unique source document returned credits `min(total_tokens, 2000)`
  (`READ_AVOIDED_CAP_PER_DOCUMENT`), only once per client per 30 minutes
  (`READ_DEDUP_WINDOW_SECS`); memories without a document credit their own `chunk_tokens`.
- `reuse`: credits the asset tokens the AI did not have to write (`output_tokens_saved`).
- `write`, `update`, `handoff`, `blocked_firewall`: credit nothing.
- `saved = max(0, avoided − injected)`. `injected` counts the larger of the text and the
  structured JSON actually returned.
- The v2→v3 migration and v1/v2 backup imports recompute past rows with these rules.

### 2.3 Memory proposals (schema v4)

```sql
-- Decisions / fixes / preferences noticed in AI sessions, waiting for the user's review.
CREATE TABLE memory_proposals (
  id           TEXT PRIMARY KEY NOT NULL,
  project_id   TEXT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_name  TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('decision','fix','preference')),
  content      TEXT NOT NULL,          -- scrubbed, ≤ 320 chars
  content_key  TEXT NOT NULL,          -- normalized (lowercase, collapsed spaces) for de-dup
  evidence     TEXT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
  memory_id    TEXT NULL REFERENCES memories(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL,
  reviewed_at  TEXT NULL,
  UNIQUE (content_key, project_id)
);
CREATE INDEX idx_memory_proposals_status ON memory_proposals(status, created_at);
```
- `add_proposal` returns `None` for a duplicate in any status (a rejected idea is never proposed
  again). Accepting saves through the normal write path (scrubber, firewall, Check-Before-Write)
  credited to `client_name`; nothing reaches `memories` without the user's approval.
- Pending proposals older than 30 days are deleted by retention.

### 2.4 Assistant (schema v6)

The [assistant DDL](../crates/cobalt-store/src/assistant.sql) is normative. v5→v6 adds
`assistant_providers`, `assistant_conversations`, `assistant_messages`,
`assistant_actions`, and `assistant_groups`. On opening an older live database, the store
keeps a `.pre-v6` online backup before starting the migration. Imported and staged snapshots
migrate transactionally before installation. The v1.21.2 additive
`assistant_gemini_history` table is created for existing v6 databases and snapshots.
See [ASSISTANT_SPEC](ASSISTANT_SPEC.md).

### 2.5 Derived graph change index (schema v6)

The store installs [graph change DDL](../crates/cobalt-store/src/graph_delta.sql) in
existing databases and staged snapshots. SQLite records the latest graph-visible
change for each branch and node in `graph_changes`, including physical deletions.
The table is local derived state. Portable packages carry the memories and edges.
The [performance indexes](../crates/cobalt-store/src/perf_indexes.sql) replace the
single-purpose telemetry indexes with composite indexes that preserve timestamp and ID ordering.

### 2.6 Coordination (schema v9, contract v1.42.0)

v8 databases upgrade in place. Claims are granted inside one `IMMEDIATE` transaction, so two
holders never hold overlapping claims of the same project. `token` is never listed. Board
entries are pruned after 14 days when a new entry is posted. Deleting a project deletes its
claims and entries.

```sql
CREATE TABLE IF NOT EXISTS claims (
    id         TEXT PRIMARY KEY NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    scope      TEXT NOT NULL,
    holder     TEXT NOT NULL,
    note       TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    token      TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_claims_project ON claims(project_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_claims_expires ON claims(expires_at);

CREATE TABLE IF NOT EXISTS board_entries (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('decision', 'blocker', 'next', 'done', 'note')),
    author     TEXT NOT NULL,
    text       TEXT NOT NULL CHECK (length(text) <= 600),
    task       TEXT,
    refs       TEXT NOT NULL CHECK (json_valid(refs) AND json_type(refs) = 'array'),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_entries_project ON board_entries(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_board_entries_created ON board_entries(created_at);
```

### Domain invariants (enforced by `cobalt-store`)

1. **Scope**: memory queries for a project use `project_id = ? OR project_id IS NULL` and the active branch, plus `status = 'active'` unless `include_archived`.
2. **Check-Before-Write**: before insert, cosine > `search.dedup_threshold` (0.85) within the same `project_id` + `branch_id` ⇒ either `updated_existing` (same meaning) or a new row with the old one `superseded` (`superseded_by`, `version_reason`, `supersedes` edge). Identical `content_hash` ⇒ `duplicate`, nothing written.
3. **Nuclear Laws** (`is_core_pin = 1`) never decay, are never auto-archived and are always returned first.
4. **No double counting**: `avoided_full_tokens` = Σ `source_documents.total_tokens` over the *unique* `source_doc_id`s of the returned items, plus `chunk_tokens` of items without a source document. `saved_tokens = max(0, avoided - injected) + output_tokens_saved`.
5. **3D coordinates**: deterministic projection of the embedding (fixed-seed random projection to 3D, scaled into a sphere of radius 100) computed on insert/update; recomputed on engine/model swap.
6. **Encryption**: encrypted rows store `content = ''`, have no FTS/vector entries and are invisible to MCP. `content_hash` keeps the plaintext hash.
7. **Retention**: purges only `returned_items_json[].content_snapshot` and `query_text`; numeric metrics are never deleted.
8. **Single writer**: only the daemon process writes; bridges talk to it over the local socket.

---

## 3. Service traits (`cobalt_core::traits`)

| Trait | Implemented by | Consumed by |
|---|---|---|
| `VectorStore` (sqlite-vec, USearch, Qdrant sidecar, LanceDB, Qdrant remote, Chroma) | `cobalt-store` | store internals, engine swap |
| `Embedder` (fastembed ONNX, Ollama) | `cobalt-embeddings` | store, ingest |
| `TokenCounter` (tiktoken-rs) | `cobalt-embeddings` | store, ingest, MCP, Token Firewall |
| `CobaltStore` = Project + SourceDocument + Memory + Search + Governance + Branch + Snapshot + Handoff + Telemetry + Config + Theme repositories + `EngineMigrator` | `cobalt-store` | `cobalt-mcp`, `src-tauri` |
| `IngestService` | `cobalt-ingest` | `src-tauri` |

All traits are object-safe (`Arc<dyn Trait>`), async via `async_trait`, `Send + Sync`.
Callers run **Secret Scrubber → Token Firewall → store** for every external write.

---

## 4. Tauri events (backend → frontend)

| Event | Payload |
|---|---|
| `cobalt://mcp-activity` | `McpActivity` (`is_replay = true` for history Replay) |
| `cobalt://memory-changed` | `MemoryChanged` |
| `cobalt://download-progress` | `DownloadProgress` |
| `cobalt://engine-swap-progress` | `EngineSwapProgress` |
| `cobalt://ingest-progress` | `IngestProgress` |
| `cobalt://read-only-changed` | `ReadOnlyChanged` |
| `cobalt://vault-status` | `VaultStatus` |
| `cobalt://daemon-status` | `DaemonStatus` |
| `cobalt://assistant-delta` | `AssistantDelta` |
| `cobalt://provider-test-status` | `ProviderTestStatus` |
| `cobalt://assistant-graph-action` | `AssistantGraphAction` |

Pulse colors (`OPERATION_COLORS`): read `#0047AB`, reuse `#8B5CF6`, write `#10B981`,
update `#F59E0B`, handoff `#38BDF8`, blocked_firewall `#EF4444`.

---

## 5. IPC commands (`invoke(name, { args })`)

Typed map: `IpcCommandMap` in `src/types/contracts.ts`; names in `cobalt_core::ipc::commands`.
Until a command's phase is delivered, the frontend must not assume it exists (Phase 1 UI uses
a typed mock adapter clearly labelled as such, removed in Phase 3).

| Phase | Commands |
|---|---|
| 0 | `app_info` |
| 1 | `get_hardware_profile`, `get_settings`, `update_settings`, `list_embedding_models`, `install_engine`, `cancel_download`, `get_engine_status`, `vault_status`, `vault_setup`, `vault_unlock`, `vault_lock` |
| 2 | `get_graph`, `get_memory`, `get_memory_history`, `save_memory`, `update_memory`, `patch_memory`, `delete_memory`, `set_memory_encrypted`, `reveal_memory`, `search_memories`, `list_branches`, `create_branch`, `switch_branch`, `merge_branch`, `discard_branch`, `list_snapshots`, `create_snapshot`, `restore_snapshot`, `delete_snapshot`, `find_duplicates`, `merge_duplicates`, `archive_memories`, `restore_memories`, `get_read_only`, `set_read_only`, `get_daemon_status`, `replay_activity`, `get_source_document`, `verify_source_document` |
| 3 | `get_archive_impact`, `get_deletion_impact`, `list_projects`, `create_project`, `update_project`, `list_library`, `relink_source_document`, `set_watched`, `promote_file_to_reusable`, `get_telemetry_summary`, `query_telemetry`, `list_connectors`, `toggle_connector`, `run_doctor`, `doctor_fix`, `get_context_cost`, `get_mcp_tool_docs`, `search_theme_registry`, `install_theme`, `install_theme_file`, `uninstall_theme`, `list_installed_themes`, `get_theme_manifest`, `ingest_paths`, `cancel_ingest`, `import_past_life`, `export_capsule`, `import_capsule`, `export_backup`, `import_backup`, `swap_engine`, `remove_engine_artifacts`, `get_storage_usage`, `build_web_context`, `submit_quick_note`, `plan_uninstall`, `run_uninstall`, `quit_app` |
| 3.5 | Provider settings, conversation lifecycle, turn streaming and action approval in [ASSISTANT_SPEC § IPC](ASSISTANT_SPEC.md#ipc) |

### Graph deltas

Call `get_graph` with `since` omitted or null to get the full graph and its `as_of`
cursor. Pass that RFC 3339 string back verbatim as `since` on subsequent unlimited
queries. Keep a cursor per branch and filter combination. Request a full graph on
a branch/filter change, including a change to the effective semantic edge threshold.
A query with both `since` and `limit` returns `InvalidInput`.

A delta returns nodes created or updated after the cursor, including nodes invalidated
by edge changes. Remove `removed_ids` (and their incident edges), upsert the returned
nodes, and replace their incident edges with the returned edges. An edge can point to
a still-visible node from an earlier response. Archive/supersession appears in
`removed_ids` when hidden by the filters. A hard delete always removes the ID.
The branch and project stats are complete in both modes. The cursor is the
transaction's graph high-water mark, may stay unchanged across reads, and may
contain microseconds. The full response has an empty `removed_ids` list.

---

## 6. Embedding models (`cobalt_core::engine`)

Multilingual (ES/EN) models are the default on **every** tier. English-only models are
selectable only in Pro mode (`PRO_ENGLISH_MODELS`). Defaults come from
`default_model_for_tier` / `default_engine_for_tier` (mirrored as `DEFAULT_MODEL_BY_TIER` /
`DEFAULT_ENGINE_BY_TIER` in TS).

| Tier | Model id | Source (HF) | Dims | Precision | Vector engine | Prefixes |
|---|---|---|---|---|---|---|
| Eco (default, v1.50.0) | `granite-embedding-97m-multilingual-r2` | `ibm-granite/granite-embedding-97m-multilingual-r2` | 384 | INT8 | `sqlite_vec` | none |
| Former Eco default (kept by installs that indexed with it; offered the switch) | `multilingual-e5-small` | `intfloat/multilingual-e5-small` | 384 | INT8 | `sqlite_vec` | `query: ` / `passage: ` |
| Balanced | `multilingual-e5-base` | `intfloat/multilingual-e5-base` | 768 | FP32 (INT8 if available) | `usearch` | `query: ` / `passage: ` |
| Ultra | `bge-m3` | `BAAI/bge-m3` | 1024 | FP32 (GPU optional) | `qdrant_sidecar` | none |
| Pro only | `all-minilm-l6-v2`, `bge-small-en-v1.5`, `bge-large-en-v1.5` | — | 384 / 384 / 1024 | INT8 / FP32 | any | none |

- **Pooling**: e5 family = `mean` (attention-mask weighted), bge family and Granite = `cls`; always
  L2-normalize. Declared in `EmbeddingModelSpec.pooling`.
- **Model files** (downloaded and SHA-256-verified by the `EngineManager`, revision-pinned in
  `crates/cobalt-core/catalog/models.json`): `~/.cobalt/models/<model_id>/model.onnx`
  (+ `model.onnx_data` for bge-m3), `tokenizer.json`, `config.json`, `special_tokens_map.json`,
  `tokenizer_config.json`. `cobalt-embeddings` loads them as a user-defined ONNX model and must
  not download anything itself; use `catalog::Catalog::builtin().model(id)` for specs.
- **Prefix rule (mandatory, inside the ONNX provider of `cobalt-embeddings`)**: for the e5
  family, `embed_query` prepends `"query: "` and `embed_documents` prepends `"passage: "`
  (`prefixes_for_model`, also exposed as `EmbeddingModelSpec.query_prefix/document_prefix`).
  Callers never add prefixes themselves. Ollama models use the prefixes declared in their spec.
- If `fastembed-rs` has no built-in variant for a model/precision (e.g. INT8 e5-small or
  bge-m3), load it as a user-defined ONNX model downloaded by the `EngineManager`
  (SHA-256 verified) — the model id and dims above stay the same.
- Token counting for chunking/telemetry is always `tiktoken-rs` (`TokenEncoding`), independent
  of the embedding tokenizer.

## 6.1 OCR (v1.7.0)

- Catalog: `crates/cobalt-core/catalog/ocr.json` (`Catalog::ocr_models`, `DEFAULT_OCR_MODEL =
  "ocrs-latin"`): detection + recognition ONNX files for [ocrs](https://github.com/robertknight/ocrs),
  pinned by SHA-256 + size (upstream URLs are unversioned, so a replaced upstream file fails
  verification instead of loading). Basic Latin only: the recognition alphabet is ASCII
  (A–Z, a–z, digits, punctuation), so accented letters, ñ, ü, ¿ and ¡ are misread. English reads
  well; Spanish/French text is readable but loses its accents.
  OCR is approximate: it can misread handwriting, but also computer-made text (small or
  stylized fonts, low resolution, blur, noisy backgrounds, tables, columns). The UI must say so,
  and OCR memories (`category = ocr`) should be treated as possibly inexact.
- `EngineManager::{ocr_status, install_ocr, ocr_model_paths}`; downloads reuse
  `cobalt://download-progress`.
- Trait `OcrEngine { fn recognize(&self, image: &[u8]) -> Result<String> }` (CPU-bound, called on a
  blocking thread). Implemented in `cobalt-ingest` with `ocrs`; injected into the ingest service
  only when the model is installed. Without it, images/scanned PDFs keep failing with a clear
  "install OCR" error. OCR text becomes memories with `category = ocr`.
- IPC (v1.7.0): `get_ocr_status() -> OcrStatus` (the active model), `install_ocr({ model_id }) ->
  OcrStatus`; (v1.8.0) `list_ocr_models() -> OcrStatus[]`, `remove_ocr({ model_id }) -> bytes freed`.
- Two engines (v1.8.0), chosen by the user (`capture.ocr_model_id`; changing it rebuilds ingest):
  - `ocrs-latin` (`ocrs`, pure Rust): basic Latin only (no accents/ñ/¿¡).
  - `paddleocr-latin` (`paddle_ocr`, PP-OCRv5 mobile det + latin rec via ONNX Runtime, Apache-2.0):
    full Latin script incl. á é í ó ú ñ ü ¿ (its dictionary lacks `¡`); needs
    `recognition-dict.yml` (the model's `inference.yml`). Implemented by
    `cobalt_ingest::PaddleOcrEngine` on the ONNX Runtime fastembed already ships (+199 KiB).
  - Measured on a low-end 4-core laptop CPU (6 fixtures, character error rate, warm time, peak RSS delta):
    Spanish 15.2 % vs 1.0 %; 12 px text 2.8 % vs 0 %; code 2.5 % vs 3.8 %; English/rotated 0 % both;
    PaddleOCR warm reads ~0.25–0.72 s vs ~0.48–0.97 s and ~130–166 MiB vs ~175–199 MiB peak
    (two-column page: 256 vs 199 MiB).

## 7. Process model & local endpoints (`cobalt_core::paths`)

- Data home: `~/.cobalt/` on **Linux, macOS and Windows** (`%USERPROFILE%\.cobalt`), never the
  OS app-data dir, so MCP connectors and the `--mcp-stdio` bridge always find the DB and socket
  at a predictable path. The bundle identifier `app.cobalt.brain` is used only for OS
  integration (installers, WebView data, notifications). `$COBALT_HOME` overrides it (tests): `cobalt.db`, `models/`, `engines/`,
  `index/`, `themes/`, `snapshots/`, `backups/`, `logs/`, `daemon.token`, `daemon.sock`,
  `mcp-http.token` (persistent bearer token for MCP over HTTP, v1.32.0).
- Single daemon hosted by the Tauri process. `cobalt --mcp-stdio` = thin stdio⇄daemon bridge over
  a Unix domain socket (`~/.cobalt/daemon.sock`) or Windows named pipe (`\\.\pipe\cobalt-daemon`),
  authenticated with the ephemeral token in `daemon.token`; it starts `cobalt --headless` if the
  daemon is not running.
- HTTP (127.0.0.1 only, default port `7437`): MCP streamable HTTP at `/mcp` (+ legacy SSE;
  both need `Authorization: Bearer <mcp-http.token>`, SSE also accepts `?token=`),
  REST at `/api/v1`, WebSocket at `/api/v1/ws`, OpenAPI at `/api/v1/openapi.json` + Swagger UI.

## 8. 3D layout contract (frontend-only)

`LayoutType = galaxy | brain | neural_net | project_islands | custom_mesh | vector_space`
(`knowledge_tree` and `project_clusters` are retired since v1.32.0: parsed, drawn as `galaxy`).
A layout is a pure `LayoutFn` returning `LayoutResult { nodePositions, virtualAnchors?,
structuralEdges?, projectContainers? }`; `ProjectContainer = { id, projectId, label, center,
radius, vectorCount, totalTokens, color }`. Data ⟂ layout math ⟂ materials/shaders; switching
layouts lerps positions. GPU resources must be disposed on layout/theme change.

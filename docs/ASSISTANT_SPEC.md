# Cobalt Assistant v1 (contracts v1.21.2, schema v6)

The desktop assistant streams model replies and calls local Cobalt tools. Conversations,
messages, exposure records, action status, and saved groups live in SQLite. Provider
configuration is independent of the embedding model. Text search uses SQLite FTS when
there is no embedding model installed.

## Providers

| Kind | Default base URL | Streaming POST path | Model listing GET path |
|---|---|---|---|
| `ollama` | `http://127.0.0.1:11434` | `/api/chat` | `/api/tags` |
| `anthropic` | `https://api.anthropic.com/v1` | `/messages` | `/models` |
| `open_ai` | `https://api.openai.com/v1` | `/chat/completions` | `/models` |
| `open_ai_compatible` | Required | `/chat/completions` | `/models` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `/models/{model}:streamGenerateContent?alt=sse` | `/models` |

A custom provider uses any of these protocols with an explicit base URL and model. For
example, OpenRouter uses `https://openrouter.ai/api/v1` and LM Studio commonly uses
`http://127.0.0.1:1234/v1`. A base URL contains the prefix up to the endpoint. All
adapters use native tool request/response formats and stream text as it arrives. The selected
model must support tool calling for the assistant to use memory. The connection test makes
a minimal streaming inference with no Cobalt data. When a custom URL has no path,
Gemini uses `/v1beta` and Anthropic's model listing uses `/v1`. Gemini accepts bare
model IDs, `models/…` resource names, and aliases. A blank Gemini model selects
`gemini-3.5-flash-lite`. Saved model IDs are used as configured.

Protocol references include [Ollama tool calling](https://docs.ollama.com/capabilities/tool-calling),
[OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat),
[Claude messages](https://platform.claude.com/docs/en/build-with-claude/streaming),
[Gemini content generation](https://ai.google.dev/api/generate-content) and
[Gemini model listing](https://ai.google.dev/api/models).

The first saved provider is active. Save another with `activate: true` to switch. Deleting
the active provider clears the selection. The active provider handles new turns in all
conversations. Set a key separately with
`set_provider_key`; send `null` to clear it. The OS keyring takes precedence. If it cannot
store the key, the Cobalt vault encrypts it using the provider ID as authenticated data.
In that case the vault must be unlocked to set or use the key. IPC exposes `has_key`
only. Changing the kind or base URL detaches the previous key. API keys for non-loopback
endpoints require HTTPS. Provider requests follow no redirects.

HTTP errors include the status and any readable provider message, with the configured
key redacted and the result limited to 300 characters. Statuses 401 and 403 use
`provider_unauthorized`, 404 uses `provider_not_found` and includes the configured
model, 429 uses `provider_rate_limited`, and 5xx uses `provider_unavailable`.

Gemini streams complete on a successful `finishReason` or a clean HTTP body EOF.
OpenAI and compatible servers can end with `[DONE]` or a successful `finish_reason`,
Anthropic ends with `message_stop`, and Ollama ends with `done: true`. Gemini thought
parts and empty text chunks produce no visible text. Gemini model parts, including their
[thought signatures](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures),
and the associated tool responses are stored as private SQLite history. Each signature
stays on its original part, and subsequent requests to the same saved provider and model
endpoint replay the parts in order. Earlier conversations without this history use their
stored text. A successful stream can pass the connection test with zero visible text.

Chat and connection tests retry HTTP 429, HTTP 503, and connections lost before response
headers up to three times, with delays of 1, 2, and 4 seconds plus jitter. A longer
`Retry-After` takes precedence. A connection test skips a retry if the delay cannot fit
within its overall deadline.

Connections have a 10-second deadline. The connection test has a 30-second overall deadline.
Each chat request has 60 seconds for its first event and 60 seconds between events, including
events that contain no visible text. A chat turn has a five-minute deadline across tool rounds.
Deadline errors use `timeout` and identify the provider and phase. If response headers
never arrive, the error suggests picking another model from `list_provider_models`.

## IPC

Invoke commands via Cobalt's typed IPC layer with zero arguments or one `args` object.
Payloads in `cobalt_core::assistant` and IPC arguments are mirrored in `src/types/contracts.ts`.

| Command | Args | Result |
|---|---|---|
| `list_providers` | — | Provider list and `active_provider_id` |
| `save_provider` | `{ id?, name, kind, base_url?, model, activate? }` | Provider metadata |
| `delete_provider` | `{ id }` | — |
| `set_provider_key` | `{ id, key }` | — |
| `test_provider` | `{ id }` | — on successful stream |
| `list_provider_models` | `{ id }` | Sorted, unique model IDs from the saved provider |
| `assistant_send` | `{ conversation_id?, project_id?, content }` | `{ conversation_id, message_id }` |
| `assistant_cancel` | `{ id }` (conversation ID) | Whether a running turn was found |
| `assistant_list_conversations` | — | Conversation summaries, newest activity first |
| `assistant_get_conversation` | `{ id }` | `{ conversation, messages, actions }` |
| `assistant_rename_conversation` | `{ id, title }` | Conversation summary |
| `assistant_delete_conversation` | `{ id }` | — |
| `assistant_confirm_action` | `{ id }` (action ID) | Updated action |
| `assistant_reject_action` | `{ id }` (action ID) | Updated action |
| `assistant_undo_action` | `{ id }` (action ID) | Updated action |
| `assistant_list_groups` | — | Saved groups |

Gemini's list includes only models that advertise `generateContent`. Gemini IDs
are returned without the `models/` prefix and can be saved directly as the model.

Pass `conversation_id: null` or omit it to create a conversation. `project_id` scopes a
new conversation and is read from the stored conversation on subsequent turns. Omit
`project_id` for general chat. Only one turn runs per conversation. Subscribe to
`cobalt://assistant-delta` before sending because events can arrive before the invoke
resolves. Every delta carries both IDs. Use `text` to append incremental content,
`retrying` with a 1-based `attempt` for provider retries, `tool_call` for activity,
`citations` for newly retrieved references, and
`pending_action` for review. Both terminal events (`done` and `error`) carry the
authoritative persisted message, including `sent_memory_ids`, full citations and status.
An accepted cancellation aborts the in-flight HTTP request and terminates with
`kind: "error"` and message status `cancelled`.
Subscribe to `cobalt://provider-test-status` for connection test retries. Each event
contains the `provider_id`, `kind: "retrying"`, and 1-based `attempt`.
History reloads partial output where available. An interrupted process marks any remaining
streaming message cancelled on startup.

## Local tools and approval

| Tool | Behavior |
|---|---|
| `search_memory` | Hybrid search in the active branch. With a project selected, searches that project and global memories by default. Provides excerpts and memory IDs. |
| `get_memory` | Reads an active, unencrypted memory from the active branch by UUID. |
| `list_folders` | Lists active project names and UUIDs plus Global. |
| `recent_activity` | Lists recent Cobalt memory and document records, newest first. Optional `project`, `since` and `limit`. Returns record IDs, UTC dates with relative descriptions, and file paths and source clients when recorded. |
| `list_documents` | Lists indexed paths and directories with UTC dates, current file modification time when available, total tokens, availability, and active readable memory counts. Optional `project`, `query` (file path substring), `sort` (`updated`, `created`, `name`), and `limit`. |
| `agent_coordination` | Read-only (contract v1.43.0). Active claims of the user's AI agents (scope, holder, folder, note, relative start and expiry; never the token) and the newest shared-board entries, newest first. Optional `project` (UUID, `global`, `all`; defaults like the catalog tools) and `limit` (default 10, max 50) for board entries. Claim notes and board text are marked as AI-written data. An empty answer carries a hint that the optional tool "Coordinar agentes" must be on. The answer's `sent_board_items` counts the claims and entries sent (largest single read, v1.46.0); in Spanish the assistant says «reservas» and «tablón». Claims and entries name each AI by `ai` (Codex, Claude Code…) and `folder`, never the internal holder tag. |
| `stats` | Counts active, unencrypted memories grouped by project, UTC month and category. Optional `from` is inclusive, `to` exclusive. |
| `show_in_graph` | Emits `cobalt://assistant-graph-action` with a selection and `focus`, `highlight` or `filter` mode. Optional `since`/`until` (inclusive/exclusive dates) are resolved in the backend to the memory IDs created or updated in that range (max 5,000) and sent in `memory_ids`; the tool result reports `nodes`. |
| `create_group` | Proposes saving a named group with memory IDs or a query. |
| `move_to_folder` | Proposes reassigning memory UUIDs to a project, or to Global using explicit `project_id: null`. |
| `archive_memory` | Proposes archiving one memory with a reason. Nuclear Laws cannot be moved or archived by the assistant. |

Both catalog tools default to the conversation project when selected, or all projects
and Global otherwise. Pass a project UUID, `global` or `all` explicitly to change scope.
The default limit is 10, capped at 50. Activity `since` is an inclusive RFC 3339
timestamp or UTC calendar date. Memory records and counts use the active branch and
active, unencrypted memories. Documents with only unreadable linked memories are
excluded.

Document `updated_at` is Cobalt's catalog timestamp. Document `created_at` uses the
earliest readable linked memory's creation date where available, because the catalog
stores no document creation timestamp. `file_modified_at` is the current filesystem
timestamp of a cataloged file. `availability` uses the source verification states
`available`, `modified`, `snippet_only`, and `missing`, or `null` when verification
fails. The assistant receives today's UTC date and available folders in its system
context and uses local tools to answer questions about Cobalt data.

Write proposals are persisted as `pending` and returned to the model as action ID and status.
Only a confirmation IPC changes memory or creates a group. Confirm and reject are
idempotent for their own terminal status. Successful edits and status updates commit
together, advance the action's version, and record undo data. Memory writes also produce a
recovery snapshot. **Deshacer** applies the recorded inverse to the affected memories or
removes the created group. It rejects conflicting newer memory changes. A saved query is
stored alongside the group's optional explicit members and can be resolved when opening
the group. Groups survive conversation deletion. Deleting a conversation removes its messages
and action ledger. Memory recovery snapshots remain in the snapshot list.

## Privacy and storage

Before requests to a remote provider, Cobalt scrubs user input, conversation context,
Nuclear Laws, preferences, retrieved memory excerpts, and returned paths and source clients with the core Secret Scrubber.
Endpoint locality is restricted to loopback IP addresses and `localhost`; an Ollama
service on a remote host follows the remote rules. Assistant tools never decrypt or
return vault-protected memory content. The system prompt uses local Nuclear Laws and applicable preferences. For each turn
`sent_memory_ids` records IDs included in outgoing context, including rules/preferences and
memory tool results. It also conservatively carries provenance for prior assistant replies
resent as history. The record is written before dispatch so a request that fails after
delivery still leaves an audit trail. Citations pair retrieved IDs with excerpts and a title of up to 60 characters.
A document chunk uses the source filename and, space permitting, its parent folder.
Other memories use the first meaningful text line or the fallback `Memory`.
Older saved citations without a title use the same fallback.
Read-Only mode blocks assistant proposals, confirmations, and undo. Chat and rejection remain
available, and chat history is still recorded locally.

Schema v6 adds five tables in [assistant.sql](../crates/cobalt-store/src/assistant.sql).
Opened live databases at versions 1–5 get an online SQLite backup at
`<database>.pre-v6` before the transactional upgrade. Snapshot restoration stages and
migrates old copies before installing them. Credential references may depend on the OS
account or unlocked vault used to create them.

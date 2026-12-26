# Cobalt — Automatic capture from AI CLIs (v1.5.0)

Goal: Cobalt stays current **even when an AI never calls its MCP tools**, so no agent keeps
receiving outdated knowledge.
Every piece is optional, reversible and toggled in Connectors.

## 1. Live project indexing (`capture.auto_watch_projects`, default on)
- When a project is detected (MCP root/cwd, folder import, or a session hook from inside it), its
  root is ingested in the background with `watch = true`, honoring `.memoryignore`, default
  exclusions and the 2 MiB text limit. Progress uses the global ingest bar.
- Watcher semantics for a watched file:
  - **modified** → its ingest chunks (`source_client = cobalt-ingest`) are replaced by fresh ones
    (old chunks deleted: they mirror the file, history lives in git); `file_hash`/`total_tokens`
    updated; `memory-changed` emitted.
  - **deleted** → its chunks are archived with `version_reason = "file deleted"`.
  - Memories written by AIs/users that link the file (`source_doc_id`) are **never** rewritten;
    instead MCP results flag them `file_changed = true` (their source document was refreshed after
    the memory was saved, or its hash differs from disk) and the text
    rendering prints "⚠ file changed since saved", so agents re-check before trusting them.

## 2. Global instructions (`global_instructions`)
A marked block (`<!-- cobalt:begin -->` … `<!-- cobalt:end -->`) is added to the client's global
instructions file (backup `.bak-<stamp>` first, keeping only the oldest and the newest of Cobalt's own backups; removal deletes only the block, and the uninstaller then deletes Cobalt's backups of that file):
- Claude Code: `~/.claude/CLAUDE.md` · Codex CLI: `~/.codex/AGENTS.md` · Gemini CLI: `~/.gemini/GEMINI.md`
- Text: call `list_project_rules` at session start; `search_memory` before reading big files or
  asking for context; never save on its own: ask the user first, then `save_memory` /
  `update_memory` / `create_handoff` only if they say yes.
- Cobalt refreshes an installed block in place at startup when its text changed (backup first).
- Antigravity (v1.24.0) has no global `GEMINI.md`: Cobalt installs its own plugin
  `~/.gemini/config/plugins/cobalt/` (`plugin.json` + `rules/AGENTS.md` with the same block).
  Disabling removes that plugin folder; nothing else is touched.

## 3. Session hooks (`session_hooks`) → `cobalt --hook <source>`
- Claude Code (`~/.claude/settings.json` `hooks`): `SessionStart`, `PostToolUse` (matcher
  `Edit|Write|MultiEdit|NotebookEdit|Bash`), `Stop`, `SessionEnd`. Event JSON arrives on stdin.
- Codex CLI (`~/.codex/config.toml`): `notify = ["<cobalt>", "--hook", "codex"]` (JSON as last arg).
- Gemini CLI (`~/.gemini/settings.json` `hooks`, timeouts in ms): `SessionStart`, `AfterTool` (matcher
  `write_file|replace|run_shell_command`), `AfterAgent` (`prompt_response` → handoff), `SessionEnd`.
- Antigravity (`agy`, v1.24.0; `~/.gemini/config/hooks.json`, shared by the CLI and the IDE): Cobalt
  owns the named hook `"cobalt"` (other named hooks are never touched) with `SessionStart`
  (context answered as `{"injectSteps":[{"systemMessage":{"systemMessage":…}}]}`),
  `PostToolUse` (matcher `*`; `run_command` → command, `TargetFile`/`AbsolutePath` → file) and
  `Stop` (only `terminationReason == "NO_TOOL_CALL"`: last `MODEL`/`PLANNER_RESPONSE` step of
  `transcriptPath` + `lastUserInput` → handoff and proposals). Payload keys are camelCase; the
  agent's folder is the payload `cwd` (hooks run from the hooks.json folder). Every hook prints a
  JSON object (`{}` when there is nothing to inject). MCP config: `~/.gemini/config/mcp_config.json`.
- The hook process never blocks the client: it forwards the event over the authenticated local
  socket (`{"cobalt_hook": {...}}` after the handshake) and exits; if the daemon is down the event
  is appended to `~/.cobalt/hook-queue.jsonl` and replayed at the next daemon start. Always exits 0.
- The daemon acknowledges an event as soon as it is parsed and hands it to one hook worker that
  handles every event (socket and REST) in arrival order, so a session's file edits are tracked
  before its turn end reads them. A context request (session start, mid-work news) is answered
  within the hook's wait (2 s mid-work, 4 s at session start, minus a margin) and recorded by the
  same worker. A worker more than 512 events behind writes new ones to `hook-queue.jsonl` for the
  next start rather than making a hook wait, and it waits at most 60 s for one event. The replayed queue reaches the worker as one job, so however long it is, live
  events still get in and are handled right after it. At replay, news-only events
  (`UserPromptSubmit`, `BeforeAgent`, `PreInvocation`) are skipped (they are no longer queued
  either). A Claude Code or Antigravity turn end reads the transcript as it is now, so only the
  last one of each session reads it: earlier Claude Code turn ends are skipped, earlier
  Antigravity ones keep only their `lastUserInput`. Turn ends that bring their own messages and
  files (Gemini CLI, Codex, generic tools) are all handled.
- Daemon handling: emits `cobalt://cli-activity`; edited files under a project are re-indexed
  immediately; on `Stop`/`SessionEnd`/Codex `agent-turn-complete` (if `capture.session_handoffs`)
  it creates/refreshes an automatic **handoff** for the project from the last assistant message
  (scrubbed, ≤ 250 tokens) plus touched files — ephemeral, never permanent memory. Since v1.51.0
  only a session that changed files leaves one: a turn that only answered questions does not.
  The last messages of a Claude Code or Antigravity transcript are read from its end, in one
  backward pass over at most its last 32 MiB (a message older than that counts as missing), off
  the async runtime: a turn end never re-reads a whole transcript.

### 3.1 Generic hook format (any tool, v1.5.0)
Any source name other than `claude`, `codex`, `gemini`, `git` uses this format; the source becomes
the client name (lowercase `[a-z0-9._-]`, spaces → `-`, ≤ 32 chars). Delivery: `cobalt --hook <source>`
with the JSON on stdin or as the last argument, or `POST /api/v1/hooks/<source>` (bearer token,
optional `X-Cobalt-Cwd` header). Unknown events are ignored.

```json
{ "event": "session_start | file_edit | command | turn_end | session_end",
  "session_id": "optional, groups events (default \"default\")",
  "cwd": "optional absolute dir (project detection)",
  "files": ["/abs/path/edited.rs"],
  "command": "for event=command",
  "message": "last assistant message, for turn_end / session_end" }
```
- `file_edit` → files re-indexed now; `turn_end`/`session_end` → automatic handoff (same rules
  as above) with `message` + the session's touched files.

### 3.2 Context at session start (v1.13.0, `capture.session_context`, default on)
On `SessionStart` (startup, resume, clear and compact), the Claude Code, Gemini CLI and
Antigravity hooks ask the daemon for context. The hook (`cobalt --hook claude|gemini`) sends `{"cobalt_context": …}`,
and the daemon returns what `list_project_rules` + `resume_handoff` would return for that cwd's
project: rules, preferences, the project's recent decisions and notes, and the latest unconsumed
handoff. The handoff is only shown, not taken: the AI calls `resume_handoff` when it picks up that
work, which marks it taken so other AIs stop seeing it. The result is capped at 6,000 characters. The hook prints
`{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}`, the documented
shape for both clients. It prints nothing when Cobalt is closed, when there is nothing to say,
or when the option is off, and it never blocks the session (waits ≤ 4 s). Codex has no
SessionStart hook; it relies on the global instructions.

### 3.3 Memory proposals (v1.14.0, `capture.proposals`, off by default since v1.36.0)
At each turn/session end (Claude `Stop`/`SessionEnd`, Gemini `AfterAgent`/`SessionEnd`, Codex
`agent-turn-complete`, generic `turn_end`/`session_end` with optional `user_message`), Cobalt
looks at the AI's last message for **decisions** and **fixes** (root cause + solution) and at the
user's last message for **preferences** ("siempre…", "nunca…", "prefiero…", "always…").
Local keyword heuristics, ≤ 3 per turn, scrubbed, skipped when a similar memory already exists.
They go to an inbox (`list_proposals`); the user accepts (optionally edited) or rejects each one.
Nothing is saved automatically.

## 4. Git (`git_hooks`, per project, `capture.git_commits`)
`.git/hooks/post-commit` (existing hook preserved and chained) runs `cobalt --hook git`, which
records `"Commit <short-sha> on <branch>: <subject>\n<body>"` (+ changed files) as a `doc` memory of
the project (`source_client = git`), and re-indexes the changed files.

## 5. Privacy
Everything stays local, passes the Secret Scrubber and `.memoryignore`, and Read-Only mode pauses
all captured writes (events are still shown live).

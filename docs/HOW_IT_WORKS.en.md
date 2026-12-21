# How Cobalt works inside

This page explains what Cobalt does when your AIs use it: where it keeps things, how it searches,
what it checks before saving and how several AIs coordinate. To use the app step by step, see the
[User guide](USER_GUIDE.en.md). For the exact technical details, see
[For developers](#for-developers).

## The pieces

Cobalt is four pieces running on your computer:

- **The desktop app.** What you see: the memory map, the Library, Activity, Connectors and Settings.
- **The background service.** The heart of Cobalt. It saves and searches memories, watches your
  project files and serves your AIs. It keeps running when you close the window, and an AI can start
  it on its own if you allow it.
- **The MCP bridge.** Each AI (Claude Code, Codex, Gemini, Cursor, etc.) talks to Cobalt through MCP,
  the standard protocol for giving tools to an AI. Cobalt starts a small bridge for each AI session
  that connects to the service over a local channel. If the service restarts, the bridge reconnects
  on its own and the AI does not notice.
- **The hooks.** Some AIs can run a program at set moments: when a session starts, when your message
  arrives, after a tool is used or when a turn ends. Cobalt uses those moments to give the AI context
  and to learn which files it changed.

There is also a local API (only on `127.0.0.1`, port 7437 by default) for AIs or programs that prefer
HTTP. None of this is opened to the internet.

## Where everything is kept

Everything lives in the `.cobalt` folder of your user:

| What | Where |
|---|---|
| Memories, projects, versions, activity, claims and the board | `cobalt.db`, a SQLite database |
| Index to search by meaning | `index` folder |
| Search and OCR models | `models` folder |
| Checkpoints and backups | `snapshots` and `backups` folders |
| Error logs | `logs` folder |

There is no account and no cloud sync. To take your memory to another computer, use a backup.

## What a memory is

A memory is a short piece of knowledge: a decision, a fixed bug (cause and fix), one of your
preferences, a project rule, a note, or a piece of code or a document. Each memory also keeps:

- **Which project it belongs to**, or whether it is global.
- **Who saved it**: which AI, you, or the file indexer.
- **How sure it is** (confidence from 0 to 1): 1 when it was verified, less for a guess.
- **Which file it came from**, if any, with a fingerprint of the content to tell whether it changed.
- **Its history**: when it is updated, the previous version is kept and you can go back to it.

Memories can live in **branches**, as in git, to try changes without touching the main memory. You
can encrypt specific memories in the **vault**: they are encrypted with AES-GCM and a key derived
from your password with Argon2. Without the password they cannot be read.

## How it searches

When an AI asks something, Cobalt combines two searches:

1. **By meaning.** A small language model running on your computer (Granite by default) turns the
   question and each memory into vectors, and Cobalt looks for the closest ones. That is how it finds
   "how sessions are saved" even when the code says `persist_session`.
2. **By words.** A full-text index finds exact names of functions, errors or files. A glossary links
   Spanish words to their English equivalents, so a question in Spanish finds code written in English.

Then it:

- **Merges the results** of both searches with a rank-fusion formula and **calibrates the scores** per
  model, so "similar" means the same with any model.
- **Puts the project's decisions first.** If the answer touches something the project already decided,
  that decision shows up even when it is not the closest result.
- **Abstains when it does not know.** If nothing is close enough, it answers that there is no evidence
  instead of padding with weak results. The AI tells you Cobalt had nothing and searches on its own.
- **Fits a token limit** (1,600 by default) and **does not repeat** in a session what it already sent.
- **Flags outdated memories.** If the file a memory came from changed since, the AI knows and looks
  again.
- **Flags contradictions.** If two memories say opposite things and nobody decided which holds, the AI
  asks you.

## What it checks before saving

Before saving a memory, Cobalt:

1. **Removes secrets.** API keys, passwords and tokens are replaced before saving.
2. **Looks for hidden instructions.** Text that tries to give orders to an AI ("ignore your rules…")
   is flagged, so it is never treated as an instruction.
3. **Avoids duplicates without losing information.** If it is almost identical to another memory, it
   updates that one. But if two decisions look alike and say different things ("ids are numbers" vs
   "ids are UUIDs"), it keeps both and flags the contradiction.
4. **Looks for notes on the same topic** and shows them to the AI, so it asks you if one says
   something different.
5. **Respects your permissions.** You can give each AI read-only, read and write, or no access, and
   turn on read-only mode for all of them.

**Preferences.** If you ask an AI to save a preference, the AI saves it and Cobalt tells you with a
notification; if it then cannot find your words in your messages, it undoes it. What an AI suggests
on its own stays a **proposal** until you accept it.

## Projects and files

- **Each working folder is a project.** Cobalt detects it from the folder the AI works in or from the
  git repository. Copies of the same repository (worktrees) share the project.
- **Each AI sees only its project and the global memories.** A memory belongs to one project or is
  global. The AI gets the memories of the project it works in plus the global ones; your other
  projects' memories do not appear unless you ask for them by name. Preferences saved without a
  project are global and apply everywhere. Code marked as reusable is searched across all projects.
- **Subfolders count as the same project.** An unknown folder creates a new, empty project. Your
  home folder and the root of the disk are never a project: there only global memories are used.
- **Languages.** Meaning-based search relates text across languages, but a short note is found best
  when searched in the language it was written in. That is why AIs save memories in English, the
  language of code, whatever language the person speaks, and always talk to them in theirs. They
  search in English first and, when that finds no answer, repeat the search in the person's
  language, where their notes and documents may be. If the person prefers another language, the AI
  explains once why English is recommended and then respects their choice.
- **It indexes your files** in pieces that respect paragraphs and lines, and watches for changes to
  keep them current. A `.memoryignore` file decides what is not indexed, and files holding
  credentials are never indexed.
- **With optional OCR** it also reads images and scanned PDFs.

## When a session starts and ends

- **When it starts**, the AI receives your rules, your preferences, the project's decisions and the
  latest handoff (what another session left unfinished). With session hooks the AI gets it on its
  own; without them it asks with the `list_project_rules` tool.
- **At the end of each turn**, if the AI changed files, Cobalt saves an automatic **handoff** with what
  it did and the files it touched, so the next session (or another AI) can continue. If the AI said
  something that looks like a decision or a preference, Cobalt creates a **proposal** for you to
  review.

## Several AIs at once

When several AIs work on the same project:

- **Claims.** Before editing, each AI claims the task or the files it will touch. If another one
  already holds them, it picks other work or asks you. Claims expire on their own (30 minutes by
  default).
- **Board.** The AIs post decisions, blockers, next steps and finished work.
- **Notices.** Every Cobalt answer brings, in a few lines, what is new from the other AIs since the
  last call. AIs with hooks also get it while they work, without asking.
- **AIs that leave.** If an AI closes or crashes and does not come back within 3 minutes, its claims
  are released. If a turn fails (for example, out of quota), they are released at once and a handoff
  is left.
- **Edits without a claim.** If an AI edits something another one claimed, the board says so.

Each AI shows up with a name like `codex@my-project#3f2a`: its program, its folder and a tag that
tells apart two sessions open at once. Claims are an agreement between AIs: Cobalt decides who holds
each one, but cannot stop an AI that ignores it.

## Privacy and internet connections

Your memory never leaves your computer unless you ask for it. Cobalt only connects to the internet to:

| What for | Where | When |
|---|---|---|
| Download the search or OCR model | Hugging Face | The first time, or when you change models |
| Check for a new version | GitHub | When it opens and every 6 hours; can be turned off |
| Show the community theme catalog | GitHub | Only when you open the catalog |
| Use the Assistant with a cloud provider | The provider you choose | Only when you write to it; you see which memories are sent |

There is no telemetry: Cobalt sends usage statistics to nobody. The Activity you see in the app
(what each AI looked up, how many tokens were saved) stays on your computer.

## For developers

Technical documentation:

- [AI_GUIDE.md](AI_GUIDE.md): how to connect an AI and use the tools, written for AIs.
- [MCP_SPEC.md](MCP_SPEC.md): the MCP tools, their arguments, answers and errors.
- [CLI_CAPTURE.md](CLI_CAPTURE.md): global instructions, session hooks and git.
- [CONTRACTS.md](CONTRACTS.md): database schema, types and the history of every contract version.
- [GRAPH_SPEC.md](GRAPH_SPEC.md), [THEME_SPEC.md](THEME_SPEC.md) and
  [ASSISTANT_SPEC.md](ASSISTANT_SPEC.md): graphs, themes and the Assistant.

The code is on GitHub: the service and database in Rust (`crates/`), the app with Tauri
(`src-tauri/`) and the interface with React (`src/`).

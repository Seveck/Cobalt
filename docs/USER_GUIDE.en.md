# Cobalt User Guide

Cobalt saves notes, decisions, and parts of files on your device. Each saved item is a memory and appears as a dot in the Map.

When you first open Cobalt it is in English: change the language with the picker at the top right. Then check the download size and choose Accept & Install or Customize. You can leave your display name blank. When setup finishes, the Get started with Cobalt guide opens: connect your AIs, check it with a test message, and save your first note or folder.

## Map

### Explore memories and move the camera

The map shows your memories as dots. Zoom in to find the ones you want to read.

Where: Map.

1. Drag to rotate the map. Use the scroll wheel to zoom in.
2. Hover over a dot, or click it to open Memory details.
3. Use Pause rotation, Resume rotation, or Reset camera. In Islands, use Center view.
4. Click Show connections to see how memories are related.

The legend at the bottom right explains the colors on screen: each category has its own (Code, Documentation, Note…), and reusable memories and Nuclear Laws have their own color. When you open a memory, the layouts panel folds to give the map room and comes back when you close it.

Limits: Reduced motion stops rotation. The map requires 3D graphics. After 3 minutes without using Cobalt, rotation and orbits ease to a stop to save memory, CPU and battery; they resume when you move the mouse or press a key.

Keywords: rotate, zoom, move camera.

[Take me there](cobalt://open/brain)

### Change the shape of the map

A layout changes how the dots are arranged on the map.

Where: Map → 3D Layouts.

1. Click Expand layouts panel if needed.
2. Choose Galaxy, Brain, Neural Net, Islands, or Vector space.
3. In Islands, set Cluster size metric to Vectors or Tokens.

Vector space shows your notes as they would look in a real vector database: each dot is a note's vector, reduced to 3 dimensions. Notes with similar meaning sit close together. The card at the top left says how much information those 3 dimensions keep. While it is computed the first time, the previous layout stays on screen. Galaxy and Vector space grow when you have many notes, so the dots do not pile up. When you switch layouts, the camera adjusts so the new shape fills the view.

Limits: Custom requires a shape supplied by the active theme. Vector space needs an installed search model and only shows notes with a vector: it hides encrypted and archived notes and old versions. Themes that used Tree or Projects now show as Galaxy.

Keywords: map layout, galaxy, vector space, vector database.

[Take me there](cobalt://open/brain)

### Filter and isolate dots

Filters let you focus on part of the map.

Where: Map → Filters.

1. Type in Filter preview… or open Filters.
2. Choose Folders, Categories, Status, Types, or Reusable only.
3. Use Shift+click or Solo isolate. Click Reset to clear the filters. If a result is hidden, use Clear filter and show.

The map shows current memories only. When a memory is edited or its file is indexed again, the previous version is kept in its Version history and is no longer drawn; archived memories are not drawn either. To see them, turn on Show old and archived versions in Filters, or choose the Superseded or Archived status.

Limits: Filters only affect what you see. Shift+clicking a dot adds it to or removes it from your selection. Reset does not turn off Show old and archived versions.

Keywords: find dots, show one folder, hide memories, old versions, superseded, archived.

[Take me there](cobalt://open/brain)

### Read, edit, and review versions

Memory details shows its content and source file first. The rest (ID, tokens, hits, which AIs used it, Governance and Version history) is folded under More details; Cobalt remembers if you leave it open.

Where: Map → click a memory → Memory details.

1. Read the Content. To see which AIs used it, open More details.
2. Click Edit and update the text. Fill in Version reason if you want.
3. Click Save version. Check More details → Version history to see earlier versions.
4. Under More details → Governance, adjust Category, Certainty, or Nuclear Law.

Certainty shows how sure the AI was about what it saved: 100% if it checked it (it saw it in the code or docs, or you told it), less if it inferred it or has not tested it yet. Your AIs set it when they save and tell you when they ask whether to save something. When you hover over a memory, certainty only shows, in a warning color, if it is below 100%. Less certain memories rank a little lower in searches, and your AIs see them marked as unverified.

Limits: Read-only blocks edits. Unpin a Nuclear Law before archiving it.

Keywords: edit note, correct text, history, certainty, confidence, unverified.

### Check a memory's original file

The inspector shows which file a passage came from. It also shows the page or line numbers when known.

Where: Map → Memory details → Source file.

1. Check the path and any page or line numbers shown.
2. Use Copy path, or choose Relink file if the file has moved.
3. Turn on Watch changes if you want. If you see File changed since saved, check the original.

Limits: Watching a file updates the passages imported from it. Notes saved by you or an AI are kept. When an AI searches your memory, Cobalt warns it if a note's file changed, was deleted, or could not be checked. If the AI works in another copy of the project (a git worktree), Cobalt compares against that copy and gives the AI its path. Each note is compared with the file as it was when that note was saved: a new note about a changed file is not reported as outdated, only the notes from before the change.

Keywords: source, original document, page.

### Archive, restore, or delete a memory

You can hide a memory from searches or delete it permanently.

Where: Map → click a memory → Memory details.

1. Check which AI tools use the memory, then click Archive.
2. To bring it back, find it with Status and click Restore memory.
3. To delete it, click Delete and review the Permanent deletion prompt.
4. Type DELETE and click Delete permanently.

Limits: Deletion is permanent in your current memory. Earlier restore points may still contain copies.

Keywords: hide note, unarchive, recover memory.

### Review duplicates and contradictions

Clean up memory (Map → More tools) finds similar memories and statements that might disagree.

Where: Map → More tools → Clean up duplicates.

1. Under Duplicates, click Set keep on the memory you want to keep. Then click Merge … into keeper.
2. Under Contradictions, click Keep A or Keep B to archive the other memory. If both are useful, click Both are correct.
3. To check again, click Rescan duplicates and contradictions.

Limits: The results can be wrong. Read-only blocks changes.

Keywords: clean up memory, clean up duplicates, duplicates, merge notes.

### Delete everything one AI saved (by origin)

Shows what each AI or tool saved and lets you delete all of it at once, for example test data or an AI you no longer use.

Where: Map → More tools → Clean up duplicates → By origin.

1. Check the list: each origin shows how many memories and documents it saved, and its latest date.
2. Press Delete all on the origin you want to remove.
3. Read the warning and press Yes, delete.

Limits: Deletion is permanent, but a restore point is saved first so you can undo it. It deletes across all branches. Documents other AIs also use are kept.

Keywords: delete by origin, test data, remove an AI's memories, clean everything.

[Take me there](cobalt://open/brain)

### Test a memory search

The RAG Debugger shows which memories Cobalt finds and how it ranks them.

Where: Map → More tools → See how search works.

1. Type a question and choose the Scope.
2. Turn on Include archived or Expand graph (1-hop) if needed.
3. Click Run and review the order and scores.

Limits: Ranking settings and the number of results apply only to this test.

Keywords: search all notes, test a search, why a result appears.

### Save and restore a checkpoint

A checkpoint saves the current state of your memory so you can return to it later.

Where: Map → More tools → Restore points.

1. Enter a label and click Snapshot.
2. Move the slider to the checkpoint and check its date.
3. Click Restore and then Confirm restore. To remove the checkpoint, click Delete snapshot.

Moving the slider only picks the checkpoint: the map does not change until you click Restore. Restoring replaces your whole memory with that checkpoint; first, Cobalt saves another checkpoint with the current state so you can undo it.

Limits: Memories saved after that checkpoint disappear when you restore (they stay in the safety checkpoint). Checkpoints stay on your device and are stored compressed (about 70% smaller). Cobalt keeps the 10 most recent and those from the last 30 days.

Keywords: time travel, undo folder deletion, snapshot.

### Work in a memory branch

A branch lets you try changes in a separate version of your memories.

Where: Map → More tools → Test branches. The branch selector appears at the top left and stays visible while you have more than one branch.

1. Type a name in the selector and click Create.
2. Choose a branch. The Active badge shows which one is in use.
3. Click Merge into parent branch to keep the changes in the parent branch. To remove the branch, click Discard branch and confirm with Discard?.

Limits: The active branch determines which memories appear on the map and in searches.

Keywords: test branch, separate changes, working version.

### See what your AI assistants look up live

The map lights up memories your AI assistants use and shows recent activity.

Where: Map → Toggle recent activity feed when there is activity.

1. Watch for dots to light up when an AI searches Cobalt.
2. Click an item under Matched memories or click the notice about memories out of view.
3. Use Replay to see an activity again.

The activity card hides itself 5 seconds after the latest request. It stays open while your pointer is over it or the history is open.

Limits: The flashes come from AI searches. Check any notices about memories that may be out of date.

Keywords: live activity, pulses, lights.

[Take me there](cobalt://open/brain)

## Library

### Add reusable material

The Reusable Library holds notes, templates, and files you can use in more than one project.

Where: Library → Add a file to your Reusable Library.

1. Choose an Origin project if you want and click Add file. You can also drop a file here.
2. For a memory you already saved, turn on Mark Reusable in Memory details → More details → Governance.
3. If you want to add a Reusable snippet, enter it and click Save snippet.

Limits: For AI assistants to search the Library directly, turn on Search reusable code in Connectors.

Keywords: save a template, reuse, add to library.

[Take me there](cobalt://open/library)

### Find and use an item in the Library

Search for reusable material, then copy it or find it on the map.

Where: Library → Reusable Library.

1. Type what you are looking for and click Search.
2. Filter by Folders, Disk status, or Types. Click Reset to clear your filters.
3. Click Copy snippet, Copy path, or Locate in 3D.

Limits: Copy path requires a linked file. Snippet only items contain the saved text.

Keywords: find a template, find a reusable document, copy text.

[Take me there](cobalt://open/library)

### Verify, relink, or retire an item

Check whether a file is still in the same place, or remove an item from the Library.

Where: Library → item card.

1. Click Verify file on disk and read the status.
2. If the file moved, click Relink file and choose its new location.
3. Click Retire to remove the reusable mark.

Limits: Retire keeps the memory and the file.

Keywords: missing file, update path, fix link.

[Take me there](cobalt://open/library)

## Activity: call log

### Check savings and activity by AI

This view measures how much text you avoided sending again by looking up memories. Tokens are the small units of text that AI models count.

Where: Activity → Call log → Savings & Activity.

1. Choose All time, Session, 7 days, or 30 days.
2. Check Compression ratio, Ranking by AI client, Reads vs Reusable Assets, or Most valuable memories.
3. For estimated time and money saved, go to Settings → Advanced options → Savings.

Limits: Cobalt counts up to 2,000 tokens per file and counts each file once every 30 minutes per AI. Saving a memory counts as zero. Each answer to your AI fits within its token limit (1,600 by default). Cobalt does not repeat what it already sent in a session; if the AI lost it when summarizing its conversation, it asks for it again by ID.

Keywords: token savings, usage, spending.

[Take me there](cobalt://open/telemetry)

### Review a request and replay it on the map

The history shows what an AI asked for and which memories it received in a recorded request.

Where: Activity → Call log → Request History.

1. Search by request or AI. Use All AI clients and All projects to filter the list.
2. Open a record and read any available passages.
3. Click Replay in 3D to see the request on the map.

Limits: Older records may keep the numbers after their passages expire.

Keywords: AI history, review requests, replay a search.

[Take me there](cobalt://open/telemetry)

## Activity: summary

### See the activity calendar

The calendar shows when your assistants used Cobalt and how much activity was recorded.

Where: Activity → Summary → Yearly activity.

1. Check Today, This week, and This year.
2. Use Change year to see another available year.
3. Hover over a day or select it with the keyboard.

Limits: The calendar needs recorded activity to show results.

Keywords: calendar, heat map, daily requests.

[Take me there](cobalt://open/stats)

### Check streaks, times, and projects

See a summary of when and how you use Cobalt.

Where: Activity → Summary → Your usage highlights.

1. Check Current streak, Best streak, and Most active day.
2. Review Most active AI app, Most used project, Busiest hour of day, and Favorite day of the week.
3. To compare actions, see Breakdown by type.

Limits: This view identifies the AI app. Project stats require activity tied to a project.

Keywords: usage streak, favorite day, most used app.

[Take me there](cobalt://open/stats)

## Activity: agents

### See what your AIs do in parallel

When several AIs work on the same project at once, this shows what each one has reserved and what they tell each other on their shared board.

Where: Activity → Agents.

1. Coordinate agents is on by default. If you turned it off, turn it on in Connectors → Optional tools and reconnect your AIs.
2. Under Active claims, see which task or files each AI holds, in which project, and how long until the reservation expires.
3. Under Shared board, see their decisions, blockers, next steps and finished work, newest first.
4. If an AI closed and left something reserved, click Release so the others can take it. Usually you don't need to: Cobalt does it on its own (see below).

What Cobalt does on its own, with any AI (Claude, Codex, Gemini, Antigravity or another connected one):
- **Tells each AI what the others did.** Every Cobalt answer brings, in a few lines, what is new since that AI's last call: board notes, saved decisions and the other AIs' reservations. AIs with session hooks also get it while they work, without asking.
- **Releases the reservations of an AI that left.** If an AI closes or crashes and does not come back within 3 minutes, Cobalt releases its reservations and says so on the board. If Cobalt restarts, the AIs reconnect and keep their reservations.
- **Reacts when an AI runs out of quota or fails.** Claude Code, Codex and Antigravity report a turn that ended on an error (for example, a usage limit): Cobalt releases its reservations, notes it on the board and leaves a handoff with the files it touched so another AI can continue. Gemini CLI does not report those errors: its reservations expire on their own.
- **Spots edits without a reservation.** If an AI edits a file another one reserved, or edits without reserving while other AIs work on the project, Cobalt notes it on the board and the other AIs find out.

Codex asks you once to trust Cobalt's hooks: type /hooks in Codex and mark them as trusted. Until you do, Connectors → Automatic capture reminds you next to Codex.

The view refreshes itself every few seconds while it is open. You can also ask the Assistant, for example "what are my AIs doing?" or "is anything blocked on the board?". It can only read reservations and the board; it does not reserve or write.

Limits: Each AI is identified by its program and its copy of the project (for example, claude-code@my-copy#3f2a; the final tag tells apart two sessions open at once). Reservations are an agreement between AIs: Cobalt cannot stop an AI that ignores them. Board notes are kept for 14 days and the view shows the newest 50. With Read-only on you cannot release reservations.

Keywords: agents, AIs in parallel, reservations, board, release reservation.

[Take me there](cobalt://open/agents)

## Connectors

### Connect or disconnect an AI assistant

Connect a supported assistant so it can look up your memories from its own app.

Where: Connectors → Supported AI assistants (1-click).

1. Find Claude Desktop, Claude Code, Cursor, Windsurf, Cline, Gemini CLI, Codex CLI, or Antigravity.
2. Turn on its switch and restart the assistant. Ask it to find a saved note.
3. Turn off the switch to disconnect it.

The switch sets everything up in one step: the connection and, when that AI supports them, Cobalt's usage instructions and live activity with session handoffs. Turning it off removes all of it.

You can also ask the AI itself: tell it "connect to Cobalt". The AI runs `cobalt --connect <AI name>`, which does the same as the switch. If an AI connects on its own and only adds the connection, Cobalt completes the rest the first time it connects and tells you with a notification.

Limits: Cobalt backs up the settings and protects invalid settings files. Use MCP Doctor if the connection fails. Cobalt completes an AI only once and only if nothing of it is on; whatever you turn off in Connectors stays off. Changes apply the next time you open the AI.

Keywords: connect Claude, Codex, Gemini, connect to Cobalt, --connect.

[Take me there](cobalt://open/connectors)

### Set up a connection manually

Cobalt shows the settings to copy and where to paste them.

Where: Connectors → Manual setup.

1. Choose an assistant.
2. Use Copy path and Copy snippet.
3. Follow the instructions for the file format. Save the file and restart the assistant.

Limits: The path and settings depend on the assistant and how it was installed.

Keywords: manual setup, copy settings, settings file path.

[Take me there](cobalt://open/connectors)

### Choose what each AI can do

Set which apps can read or change your memories.

Where: Connectors → Supported AI assistants (1-click) or Other detected AIs.

1. Find the app and open Access.
2. Choose Read and write, Read only, or No access.
3. Check the confirmation message.

An AI can connect under several names (Codex, for example, also appears as codex-mcp-client). The permission you choose on its card applies to all of them, and Cobalt lists it once.

Limits: When Read-Only Mode is on, it takes priority over each app's write permission. Cobalt recognizes each AI by the name it sends itself, so these permissions organize trusted AIs; they do not protect against a malicious program already running on your computer.

Keywords: permissions, block AI, remove access.

[Take me there](cobalt://open/connectors)

### Turn on optional tools

Choose which extra tasks your connected AI assistants can do.

Where: Connectors → Tools for your AIs.

1. Review Core tools.
2. Under Optional tools, choose Search reusable code, Archive memories, Create themes, Organize into folders, Create graphs, or Coordinate agents.
3. Reconnect the assistant.

Limits: An AI needs your permission to archive a memory. If you ask it to move something, name the files and where they should go.

Coordinate agents helps when two or more AIs work on the same project at once, for example each in its own copy (a git worktree). Before touching something, each AI reserves the task or files; if another one already holds them, it picks other work or tells you. Reservations expire on their own (30 minutes by default, at most 4 hours). They also share a board of decisions, blockers, next steps and finished work, and each AI reads only what is new since its last look. It is an agreement between AIs: Cobalt decides who holds each reservation but cannot stop an AI that ignores it.

Keywords: enable tool, create graph with AI, generate theme, coordinate agents, AIs in parallel, reserve files.

### Decide whether AIs can save preferences

A preference ("always use pnpm", "answer me in Spanish") reaches all your AIs in all your projects, so Cobalt tells two cases apart:

- **You ask for it** ("save that I want code in English", or "yes" when the AI asks whether to save it): the AI saves it at once, with your words, and you get a system notification. It is listed under Proposals → Accepted, where you can click Undo. When that AI's turn ends, Cobalt checks that your messages contain those words; if they do not, the preference stops applying, goes back to Pending and you are told.
- **The AI suggests it on its own**: it goes to your Proposals inbox and only applies if you accept it.

AIs cannot change your preferences or move them to another folder either.

Where: Connectors → Tools for your AIs → Preferences saved by AIs.

1. It starts in protected mode (recommended).
2. To let AIs save preferences without your review, press Let AIs save preferences…
3. Read the warning: preferences reach all your AIs in all your projects, and malicious text an AI reads (a cloned repository, a downloaded file, a web page) could become "your preference" and make your AIs run harmful commands or leak data.
4. Tick that you accept responsibility, type I ACCEPT and press Turn on at my own risk.
5. To go back to protection, press Back to protected mode.

Limits: If you turn it on, you do so at your own risk: Cobalt and its author are not liable for any resulting damage. Even when it is on, Cobalt still holds back text shaped like orders and marks everything that is not a rule as information.

Keywords: AI preferences, prompt injection, security, proposals inbox.

[Take me there](cobalt://open/connectors/ai_tools)

### Measure how much text a session starts with

The report estimates how much room Cobalt's instructions and tools take at the start of a session.

Where: Connectors → Fixed session context.

1. Choose the Measured project.
2. Compare Tool tokens, Initial context tokens, and Total.
3. In Tools for your AIs, turn off anything you do not use.

Limits: The report measures what Cobalt makes available. Automatic startup and read permission determine what an assistant receives at the start.

Keywords: startup context, fixed cost, instruction tokens.

[Take me there](cobalt://open/connectors)

### Turn on instructions, activity, and session handoffs

Automatic capture can keep Cobalt up to date while you work with a supported assistant.

Where: Connectors → Automatic capture.

1. Turn on the assistant under Global instructions for your AIs.
2. Turn it on under Live session activity & handoffs if needed.
3. Under Saved project changes (Git), turn on the project you want to track.
4. Click the status indicator in the header (next to the screen name) and use Show recent activity to see what Cobalt received.
5. Turn off each switch to disconnect that feature.

With global instructions on, the AI asks you before saving anything in Cobalt and shows what it would save. If you say yes, it saves it (and starts Cobalt in the background if it is closed). If you say no, nothing is saved. The instructions update themselves when Cobalt updates.

The instructions also teach the AI Cobalt's best practices. It saves memories in English whatever language you speak, because code is written in English and a note is found best when it is searched in its own language; function names, paths, error messages and your quoted words are never translated. It always talks to you in your language, also when it shows what it would save. It searches in English first with specific words and, if that does not answer, repeats once in your language (your notes and documents may be in it) before reading files. Each memory must make sense on its own; it never saves logs, whole files, keys or temporary state, and when a decision changes it updates the old one instead of saving another. If you prefer something done differently, for example saving in Spanish, the AI explains once why the other way is recommended, then does it your way and offers to save your choice as a preference. The first time, the AI recommends writing code in English so Cobalt finds it better; if you agree, it writes new code in English even when you talk to it in another language (it does not translate or rename existing code unless you ask), and it offers to save your answer so it does not ask again.

Limits: Codex CLI sends handoffs at the end of its turn. Claude Code, Gemini CLI, and Antigravity also send activity when they start. Read-only pauses saving captured information.

Keywords: save automatically, ask before saving, hooks, connect command-line assistant.

[Take me there](cobalt://open/connectors)

### Diagnose a connection

MCP Doctor checks whether Cobalt's local service, database, search model, vault, and connectors are responding.

Where: Connectors → MCP Doctor.

1. Click Run checkup.
2. Read the results and click Fix if it appears.
3. Under Other memory systems, click Disable next to the entry you want to turn off, if available.
4. Run the checkup again.

Limits: Some fixes require manual steps. Cobalt backs up the settings when you disable another system.

Keywords: AI won't connect, fix MCP, checkup.

[Take me there](cobalt://open/connectors)

### Adjust advanced connection and search settings

Pro Mode lets you change the search engine, fine-tune results, and set up your own connections.

Where: Connectors → Pro Mode.

1. Turn on Pro Mode.
2. Under Local REST API & Swagger docs, adjust MCP HTTP, REST API, or Port. Use Open Swagger UI to see the documentation.
3. Under Live Engine & Model Swap, choose an engine and model. Click Swap engine & re-embed.
4. To adjust search results, use Save thresholds. To change tool descriptions, use Save overrides or Reset default.

Limits: The service accepts connections from this device. MCP over HTTP needs a key: click Copy key next to the HTTP address and set it in your AI as `Authorization: Bearer <key>`. If an engine change fails, Cobalt switches back. Sign-in details for remote Qdrant and Chroma are planned.

Keywords: local API, Swagger, port.

[Take me there](cobalt://open/connectors)

## Settings: data & tools

### Folders & projects — create, edit, or archive

This tab lists your Cobalt folders and projects linked to files on your device.

Where: Settings → Data & tools → Folders & projects.

1. Under Create a folder or project, enter a Name and choose a Color.
2. Use Choose project folder if you want to link a folder on your device. Click Create.
3. Use the controls on the row to edit or archive it. Use Show archived to restore it.

Limits: You can create folders without linking a path. You can reuse existing names.

Keywords: create project, notes folder, change color.

[Take me there](cobalt://open/tools/projects)

### Folders & projects — watch files

Watching a project keeps its imported passages up to date when linked files change.

Where: Settings → Data & tools → Folders & projects → Your folders & projects.

1. Link a folder on your device to the project.
2. On the project row, turn on Watch this project.
3. Check Import activity for updates.

Limits: When you delete a file, Cobalt archives its imported passages. Notes saved by you or an AI are kept. Cobalt processes changes at low priority and goes slower while your computer is busy; searches and saves keep normal priority. On Windows and macOS your own programs (a compile, for example) get the CPU first. Most Linux desktops share the CPU between apps first, so there a program started from another app or terminal still shares it with Cobalt.

Keywords: follow changes, sync folders, background updates, CPU usage, slow computer.

[Take me there](cobalt://open/tools/projects)


### Folders & projects — which memories each AI sees

Every memory belongs to one project or is global, so what you decide in one project does not mix with another.

Where: Settings → Data & tools → Folders & projects.

1. Work with your AI inside the project's folder. Cobalt recognizes it by the folder or by its git repository; subfolders count as the same project.
2. The AI gets that project's memories plus the global ones. Memories from your other projects do not appear.
3. If you want it to look at another project, ask for it by name.

Limits: A folder Cobalt does not know creates a new, empty project. Your home folder and the root of the disk are never a project: there the AI only uses global memories. Preferences saved without a project are global and apply to every project. Code marked as reusable is searched across all your projects. To keep a project independent, do not create it inside another project's folder.

Keywords: memories from another project, global, separate projects, mixed decisions, new project, subfolder.

[Take me there](cobalt://open/tools/projects)

### Web AI Bridge — take context to your browser

Cobalt puts relevant rules and memories into text you can paste into a web chat.

Where: Settings → Data & tools → Web AI Bridge → Take context to your web AI.

1. Describe what you want to ask and choose a project or All projects.
2. Set Max tokens and click Build context.
3. Review the text. Click Copy for Web AI and paste it into the web chat.

Limits: You can set a limit between 200 and 16,000 tokens. Pasting shares the text with the other AI.

Keywords: ChatGPT in a browser, Claude web, Gemini web.

[Take me there](cobalt://open/tools/web_bridge)

### Web AI Bridge — bring back a conversation

Cobalt looks for decisions, fixes, and preferences in text you paste. You decide what to save.

Where: Settings → Data & tools → Web AI Bridge → Bring back.

1. Paste the conversation or summary.
2. Choose a Destination folder. You can also fill in Which AI it came from (optional).
3. Click Find proposals and then Open proposals inbox.

Limits: Proposals need your approval. Read-only blocks making proposals this way.

Keywords: paste a ChatGPT reply, save chat decisions, bring back a conversation.

[Take me there](cobalt://open/tools/web_bridge)

### Importer — add files and folders

Cobalt reads supported files and saves passages you can find later.

Where: Settings → Data & tools → Importer → Import files & folders.

1. Use Add files or Add folder and choose a destination.
2. You can turn on Watch for changes, Mark as reusable, or Extract text (OCR).
3. Click Import selected. If you dropped the files, choose a destination and click Save here.

To save them in a new folder when you drop them, click + New folder, type the name and click Save here: the folder is created and used without clicking Create. Names allow letters, numbers, spaces and - _ . ( ) & + # , ' (up to 60 characters). If you leave it empty, Cobalt suggests the name of what you dropped: choose Keep it or Change name.
4. Read the Ingestion report.

When you add a folder, to keep noise out of your memory Cobalt skips: excluded and binary files; data, logs and code in languages Cobalt has no type for (CSV, JSON, SQL, logs, C, Go, Kotlin…) over 2 MB; text and all other code over 4 MB; generated text (minified, or the same lines repeated); and PDFs holding more than 4 MB of text. PDFs are read even when their images make them heavy. In the report, Import anyway adds a file skipped for size or for looking generated; it then stays up to date when the folder is checked again. If a file in a watched folder grows past those limits, Cobalt archives its passages; import it on its own if you want it kept up to date.

Limits: A file added on its own can be up to 124 MB. Scans and images need OCR.

Keywords: import notes, add a PDF, drop files, skipped file, too large, import anyway.

[Take me there](cobalt://open/tools/importer)

### Importer — bring in exported chats and old notes

You can bring in supported exports from other AIs and folders of Markdown notes.

Where: Settings → Data & tools → Importer → Import from other AIs & note folders.

1. In Source format, choose ChatGPT export (conversations.json), Claude export (JSON), Markdown notes folder (.md), Cursor rules (.cursorrules), or CLAUDE.md instructions.
2. Choose the Target project. Click Browse to select the source.
3. Click Import.

Limits: Use files you already have. For Obsidian or Notion, use a folder exported in Markdown.

Keywords: import conversations, ChatGPT history, Claude history.

[Take me there](cobalt://open/tools/importer)

### Importer — pause, cancel, and review results

The import bar shows running, paused, and finished jobs from different screens.

Where: header status indicator → Import activity bar.

The status indicator sums up what is happening in one line: Up to date, Updating your memory, Importing files, Indexing paused, or which AI is working. Click it to show or hide the details (indexing and your AIs' live activity). Imports you start yourself are always shown.

1. Click Expand import details.
2. Use Pause, Resume, or Cancel as needed.
3. For automatic updates, use Pause indexing or Resume.
4. Use View report to see what was skipped and what went wrong.

Limits: Pausing or canceling keeps what has already been saved. Resuming skips unchanged files.

Keywords: stuck import, cancel import, pause.

### Capsules — share or bring in memories

A capsule is a file you can use to share a project's memories or take them to another copy of Cobalt.

Where: Settings → Data & tools → Capsules.

1. Under What to include, choose the project to share.
2. Click Export capsule and choose where to save it.
3. To bring a capsule in, click Choose .cbrain file and check the Import summary.

Limits: Capsules skip vault memories. In this version, All projects exports only General. For a password-protected copy, use Backup.

Keywords: share project, export study topic, .cbrain, capsule.

[Take me there](cobalt://open/tools/capsules)

### Backup — save a copy or move to another device

A backup puts memories, projects, and branches in one file you can move.

Where: Settings → Data & tools → Backup.

1. To protect the file, enter an Encryption password (optional).
2. Decide whether to select Include telemetry & activity history, then click Create backup.
3. To open the backup, enter its password if it has one and click Restore .cobalt-backup.
4. If a Review branch appears, open it to check for conflicts.

Limits: Backups skip checkpoints, encrypted memories, and original files. Restoring may rebuild the search index.

Keywords: backup copy, move data, switch computers.

[Take me there](cobalt://open/tools/backup)

## Settings: themes

### Apply an included theme

Themes change how the app, the 3D map, or both look.

Where: Settings → Themes → Included with Cobalt.

1. Choose Cobalt Minimal, Grafito, Porcelana, Abisal, or Niebla.
2. Check Whole app or Map only, then click Apply.

Limits: Included themes are ready to apply without a download.

Keywords: dark mode, light theme, change colors.

[Take me there](cobalt://open/store)

### Customize your own theme

The Theme editor shows your changes as you choose colors and sizes.

Where: Settings → Themes → Customize or Settings → Appearance → Customize theme.

1. Adjust Mode, Accent, Base hue, Base tint, and Contrast.
2. Change Density, Corners, Interface size, and Map colors.
3. Click Save as theme, enter a name, and click Save theme.
4. To undo the preview, use Reset or Discard.

Limits: The size setting applies on this device. Use a new name to save your own version of a built-in theme.

Keywords: create a theme, make text bigger, custom color.

[Take me there](cobalt://open/store)

### Install, export, or remove a theme

You can save a theme to a file and take it to another copy of Cobalt.

Where: Settings → Themes → Install from file or My themes.

1. Click Install from file or drop a .cobalt-theme file in Settings → Themes.
2. Under My themes, use Apply, Edit, Export, or Delete.

Limits: Cobalt checks the theme file. If the theme fails to apply, Cobalt switches back to Cobalt Minimal.

Keywords: install a downloaded theme, share colors, export theme.

[Take me there](cobalt://open/store)

### Ask an AI for a theme

A connected AI can make a theme based on your description.

Where: Connectors → Tools for your AIs → Create themes and Settings → Themes → My themes.

1. Turn on Create themes and reconnect the AI.
2. Describe the look you want.
3. Under My themes, use Apply, Edit, or Export.

Limits: The theme is applied right away only if you ask.

Keywords: design a theme with AI, colors, create a look.

[Take me there](cobalt://open/connectors/ai_tools)

### Browse the community catalog

The store shows the themes from the catalog and how much space they take up.

Where: Settings → Themes → Community registry.

1. Use Search themes… if the catalog has results.
2. Check Download, Unpacked, and compatibility.
3. Click Install and apply the theme.

Limits: You can browse before installing. Theme publishing and signing are planned.

Keywords: community, empty catalog, online themes.

[Take me there](cobalt://open/store)

## Settings

The settings you change most are at the top: General, Appearance, Automatic capture and Assistant. At the bottom, Advanced options groups Savings, Hardware profile & engine, Text in images (OCR), Detected hardware, Disk space and Uninstall Cobalt; click to unfold them. Cobalt remembers whether you left them open.

### Decide whether AIs can open Cobalt in the background

When an AI (Claude Code, Codex…) needs your memory and Cobalt is closed, it can open it without a window; you only see the tray icon. That is why Cobalt can come back after you close it.

Where: Settings → General → Allow AIs to open Cobalt in the background.

1. Keep it on so your AIs always have memory. Cobalt closes itself after 15 minutes without use when an AI opened it and the window is not open.
2. Turn it off if you prefer it to work only while you have it open.

Limits: With the option off, an AI that tries to use the memory while Cobalt is closed gets a notice asking you to open it. The automatic close never happens while an AI is connected or something is being indexed.

Keywords: opens by itself, background, tray, close Cobalt, auto start.

[Take me there](cobalt://open/settings)

### Change your name and language

Your name appears in the greeting. The language setting changes the app's labels.

Where: Settings → General.

1. Fill in Your name and click Save. You can also leave it blank.
2. Choose the Interface language.

Limits: The app offers Spanish and English; it starts in English until you choose another language. Your notes stay in their original language.

Keywords: Spanish, English, name.

[Take me there](cobalt://open/settings)

### Adjust size and motion

You can make controls larger and reduce motion and visual effects.

Where: Settings → Appearance.

1. Under Interface size, choose Small, Normal, or Large.
2. Use Reduced motion or Disable theme shaders to reduce effects.
3. Click Customize to change colors and contrast.

Limits: Size and effects are set on this device.

Keywords: larger text, motion sickness, animations.

[Take me there](cobalt://open/settings)

### Control automatic capture and updates

These switches control what Cobalt can record and update in the background.

Where: Settings → Automatic capture.

1. Use Watch projects automatically or Pause indexing.
2. Choose Context at session start, Automatic session handoffs, or Propose memories.
3. Turn on Record saved project changes (Git) if you use that feature.

Limits: Session features need automatic capture turned on in Connectors.

Keywords: stop watching, pause everything, startup context.

[Take me there](cobalt://open/settings)

### Install OCR for images and scanned PDFs

OCR reads text in images and scanned documents on your device.

Where: Settings → Advanced options → Text in images (OCR).

1. Click Install next to PaddleOCR or ocrs.
2. Click Use this to select it and check for the In use label.
3. In Importer, turn on Extract text (OCR).
4. Click Remove on the option you no longer need, if available.

Limits: PaddleOCR reads accented letters and ñ. ocrs reads basic letters. Check names and numbers against the original.

Keywords: read a photo, screenshot text, scanned PDF.

[Take me there](cobalt://open/settings/ocr)

### Estimate money and time saved

Cobalt uses the tokens you saved to estimate time and money savings. You can adjust the estimates for the AIs you use.

Where: Settings → Advanced options → Savings.

1. Set Global price (USD / 1M tokens) and Reference speed (tokens / second).
2. If you want, set Price per AI (optional).
3. Click Save savings.

Limits: The price can be zero. The speed must be greater than zero. The results are estimates.

Keywords: money saved, dollars, cost by model.

[Take me there](cobalt://open/settings/savings)

### Change the profile or search model

The profile adjusts Cobalt to suit your device. The search model helps find text with a similar meaning.

Where: Settings → Advanced options → Hardware profile & engine.

1. Choose Eco, Balanced, or Ultra. Check the engine, model, and download size.
2. Click Save preferences or Install & Apply Engine.
3. To run setup and detection again, use Open onboarding. To see the version, open Help (? button) → About.

Limits: Changing models when you have saved memories rebuilds the search index. English-only models require Pro Mode.

Keywords: low memory, Eco profile, reinstall engine.

[Take me there](cobalt://open/settings)

### Switch to the new search model (Granite)

New installs use Granite, a search model that finds the right memory a little more often and lets Cobalt use much less memory. If you already used Cobalt with the previous model (E5 Small), Cobalt offers the switch with a notice and a table comparing both.

Where: the notice appears at the bottom right. You can also switch in Settings → Advanced options → Hardware profile & engine.

1. Check the comparison: answers found, questions in Spanish, memory, download and indexing speed.
2. Click Switch to Granite. Cobalt downloads the model and re-indexes your memories; the notice shows the progress.
3. When it finishes, Cobalt deletes the previous model so no unused files stay behind. If it cannot, the notice shows a Delete the previous engine button.
4. If you don't want to switch, click Later (it comes back the next time you open Cobalt) or Don't switch (it doesn't come back).

Limits: Re-indexing can take several minutes if you have many memories. Meanwhile, what your AIs save waits in a queue. If anything fails, Cobalt keeps the previous model.

Keywords: new model, Granite, E5, better search, search in Spanish, engine notice.

[Take me there](cobalt://open/settings)

### Set up the assistant's model

The provider you select answers in Cobalt's chat.

Where: Settings → Assistant.

1. Click Add provider and choose Ollama (local), Claude (Anthropic), OpenAI, Gemini (Google), OpenAI-compatible, or Custom.
2. Fill in Name, Server address (base URL), and API Key as needed.
3. Choose a Model from the dropdown: before you save the key it shows suggested models. The list only includes models that can use your memory (tools); for Ollama it hides installed models that can't. Use Save key & load models to see every model on your account, or Type another model… if yours is not listed.
4. Click Save provider, Test connection, and Use this as needed.
5. On the provider card, you can use Edit, API Key, or Delete.

Limits: The model needs to support tools to search. Changing the address or protocol unlinks the key. A remote API key requires HTTPS.

Keywords: set up chat, connect Ollama, OpenRouter.

[Take me there](cobalt://open/settings/assistant)

### See and free disk space

Shows how much space Cobalt uses on your computer and lets you remove models you no longer use.

Where: Settings → Advanced options → Disk space.

1. Check the total and what each part uses: memories, restore points, models, search indexes and other.
2. Under Unused models, click Remove next to a model you don't need. Its old search index is deleted too.

Limits: The active model is not listed. If you pick a removed model again, it downloads again. Restore points are stored compressed and Cobalt deletes only old ones.

Keywords: space, storage, takes too much space, free space, delete model, size.

[Take me there](cobalt://open/settings)

### Uninstall Cobalt

Removes everything Cobalt installed on your computer: connections to your AIs, global instructions, session and git hooks, autostart, launcher and, if you want, your data. It also deletes the backups Cobalt made of your AIs' files, because they hold old Cobalt instructions; your own backups are never touched.

Where: Settings → Advanced options → Uninstall Cobalt.

1. Click Uninstall Cobalt… and review the list of what will be removed.
2. Choose what to do with your memories: save a copy and then delete everything (recommended), delete everything, or keep your data on this computer.
3. Type UNINSTALL to confirm and press the red button. If you chose to save a copy, you first pick where to save the .cobalt-backup file.
4. When it finishes you see what was removed and the step left: removing the program from your system. On Windows and macOS a button opens that screen. Click Close Cobalt.
5. Close and reopen your AIs: sessions that were still open keep Cobalt's instructions until they restart.

Limits: It cannot be undone. If the backup fails, nothing is deleted. The program itself is removed with your system's software manager (or by deleting the AppImage). On Windows, removing it from Installed apps also disconnects your AIs (your memories are kept); on Linux and macOS, if you delete the program without going through here, run cobalt --remove-integrations first. An AI left open can no longer start Cobalt again in the background; if you open the app again, everything works as before. The copy can be imported in Tools on another computer.

Keywords: uninstall, delete everything, remove Cobalt, remove connections, start over, still running in the background, comes back.

[Take me there](cobalt://open/settings)

## Assistant/chat

### Ask a question and open its sources

The Assistant searches saved memories, files, and activity. It can cite what it finds.

Where: top bar → Assistant → Chat.

1. Open Assistant and click New conversation if you want.
2. Before sending, choose the Scope if it appears.
3. Type your question and click Send. You can use Stop.
4. Click one of the Cited memories to find it on the map.
5. You can also click Ask chat about this memory in the inspector.

Limits: Chat requires an active provider. It uses the active branch and skips encrypted memories. Cobalt remembers your scope.

Keywords: ask my notes, summarize a PDF, what did I save.

### Reopen and manage conversations

Open a saved conversation to pick up where you left off.

Where: top bar → Assistant → Conversations.

1. Open Conversations and choose a chat.
2. Use Rename or Delete as needed.
3. Use Full-screen mode to make the chat larger. Use Return to side panel to shrink it again.

Limits: Deleting a chat removes its messages and actions. Saved groups are kept.

Keywords: chat history, reopen a conversation, chat name.

### Confirm changes and open saved groups

Chat can prepare a folder move, an archive action, or a group of related memories for you.

Where: Assistant → Chat → Waiting for your confirmation or Assistant → Groups.

1. Ask for a group, ask to move a memory to another folder, or ask to archive a note.
2. Read the card and click Confirm or Reject. After applying a change, you can use Undo.
3. To open a group, go to Groups and click View in 3D.

Limits: Chat cannot move or archive Nuclear Laws. Later changes may prevent Undo. You can still reject changes in Read-only mode.

Keywords: save a collection, group memories, move through chat.

## Folders

### Create a folder from the sidebar

A folder groups notes, documents, and memories on the same topic.

Where: sidebar → Folders → New.

1. Click New.
2. Enter a Folder name. You can use Link a code folder on disk (optional).
3. Click Create folder.

If you link a code folder that sits inside another linked one (for example my-app/api inside my-app), each file belongs to the innermost folder: what is in my-app/api goes to its folder and my-app keeps the rest, even when Cobalt checks my-app again.

Limits: If the name is already in use, use the existing folder. General stays available.

Keywords: add a folder, organize notes, project without code, folder inside another, subfolder.

### Move a memory or several documents

Use the folder picker to choose where Cobalt keeps your memories.

Where: Map → Memory details or Library → Move to folder….

1. Click Move to folder…. For multiple items, use Shift+click and Move selection to folder….
2. Choose a destination or use New folder.
3. Check what will move and click Move here.

Limits: All saved passages from each document move together. Original files stay where they are.

Keywords: reclassify, reassign, change folder.

### Review memories without a project

The Sin clasificar list holds memories an AI saved without a known project.

Where: Settings → Data & tools → Folders & projects → Sin clasificar.

1. Click Review & move.
2. Select memories or use Select all.
3. Click Choose folder…, then click Move (the button shows how many memories you selected).

Limits: This list is separate from your projects. Move items to General if you want to share them across folders.

Keywords: missing notes, no project, unclassified memories.

[Take me there](cobalt://open/tools/projects)

### Delete a folder

When you delete a folder, you can move its contents elsewhere or remove them from your memory.

Where: sidebar → Folders → Options for folder (followed by its name) → Delete folder….

1. Click Delete folder….
2. Choose Move its contents to… or Delete its contents too.
3. If asked, type the exact folder name and confirm.
4. To recover the folder, find its restore point in Map → More tools → Restore points.

Limits: Original files stay in place. A linked folder may reappear if an AI works in that location again. A large folder (thousands of memories) can take a while: after 5 seconds the dialog says it is still working; keep Cobalt open.

Keywords: delete a folder, keep notes, remove a project, takes long, large folder.

## Proposals

### Review, edit, and respond to proposals

The inbox holds what waits for your approval before it is saved: preferences an AI wanted to save on its own, content held because it looks like hidden instructions, and what is found in web conversations you paste into the Web AI Bridge. Propose memories (Settings → Automatic capture) can also add what it detects in your sessions, but it is off by default: your AIs already ask before saving, and that automatic detection picked up a lot of noise.

Where: top bar → Open proposals inbox, or Settings → Data & tools → Web AI Bridge → Open proposals inbox after finding proposals.

1. Open Pending. Click Show more to see the Context.
2. Use Edit to change the text and Done when you finish.
3. Click Accept or Discard. You can also confirm Accept all or Discard all.
4. Check Accepted and Discarded. Accepted also lists the preferences an AI saved because you asked, with your words; click Undo if you did not want one.

Limits: Pending proposals expire after 30 days. Read-only blocks accepting and discarding. Check any notices about instructions.

Keywords: approve a memory, pending proposal, find decisions.

## Custom graphs

### See a temporary graph from an answer

Cobalt chat can show a temporary view to explain an answer about your memories.

Where: Assistant → Chat and Map → Answer graph.

1. Ask for a view, such as “Show this week's notes by folder and day in 2D.”
2. Look through the groups and click a dot to inspect it.
3. Click Back to the map.

Limits: This view is temporary and has no export option. It closes when you switch sections. The 2D view stays still.

Keywords: visualize an answer, temporary table, sort by date.

### Create, open, export, or remove a saved graph

A saved graph remembers how you want to see your memories. It gathers them again each time you open it.

Where: Map → 3D Layouts → My graphs.

1. Ask the chat for a graph and say “save it in My graphs.” Without that request, the chat just shows the graph. For an external AI, turn on Create graphs and reconnect it.
2. Give the topic, dates, and how to group the memories. You can ask for tables, timelines, focus views, rings, trees, comparisons, pairs, shapes, a solar system with each project as a planet, constellations, or any other picture you imagine (a city with one building per folder, a tree, a map…): the AI builds it from shapes filled with your memories.
3. Open the graph in My graphs. Click Export to share it.
4. Click Delete graph and confirm with Delete?.

Limits: The export contains only the graph settings. Dates like “this week” update each time. Encrypted memories are skipped. A graph draws up to 20,000 dots and makes them smaller in crowded groups. To import a `.cobalt-graph` file, use Import in 3D Layouts.

Keywords: my graphs, save a view, graph by day.

### Create or edit a graph without the chat

The graph editor lets you build a view by hand and see each change at once: the dots travel smoothly to their new place.

Where: Map → 3D Layouts → Create graph. To change an existing one, click the pencil next to a graph in My graphs, or Edit graph on the bar of the open graph (it also works with graphs the chat showed you).

1. Pick the Shape: Constellations, Table, Timeline, Rings, Solar system, or Folder tree.
2. Choose how to group (by project, topic, note type, folder, source AI, or date). In Table you pick Rows and Columns; click Swap axes to turn it.
3. Filter by Dates and Projects, and choose Color, Size, 2D or 3D, Show counts, and Link similar notes.
4. If you make a mistake, click Undo or Redo (or Ctrl+Z / Ctrl+Y).
5. Type a Name and click Save in My graphs. When editing a saved graph, click Save changes.
6. To bring in a graph someone shared, click Import and choose the `.cobalt-graph` file.

Limits: Focus views, comparisons, pairs, free shapes, and scenes (like “a city”) are requested from the chat; the editor changes the rest of their settings. Closing the graph (Back to the map) closes the editor; unsaved changes are lost.

Keywords: create graph, edit graph, swap axes, undo, import graph.

### Group your notes by topic

Cobalt can gather your notes by topic even when they live in different folders: it groups the ones with similar meaning and names each group with its most telling words (“Topic 1: invoice · payment · customer”).

Where: Assistant → Chat, or any connected AI that can create graphs.

1. Ask for a graph grouped by topic, for example “Show my notes grouped by topic” or “a table of topics by project.”
2. Click a dot to see the note, or save the graph in My graphs.

Limits: Needs an installed search model. Notes without a vector appear under “No vector.” Cobalt picks between 4 and 24 topics depending on how many notes you have.

Keywords: topics, clusters, group by meaning, similar notes.

### Return to the original graph view

If you move the camera while viewing an AI graph, you can restore the original view.

Where: Map → Reset camera button (top right).

1. Click Reset camera.
2. The camera returns to the original view for that graph.
3. Click Back to the map to return to the usual map view.

Keywords: camera moved, recenter, reset view, lost the graph.

[Take me there](cobalt://open/brain)

## Help

### Start with the getting-started guide

The getting-started guide takes you in three steps from installing to your AIs using your memory.

Where: it opens on its own the first time. Later: Help (? button) → Getting started.

1. Connect your AIs: turn on the switch of each installed AI. Cobalt connects it and gives it instructions to search your memory and ask you before saving. Close and reopen that AI.
2. Check it works: copy the test message and paste it into your AI. When the AI uses your memory, the guide shows It works!.
3. Fill your memory: write your first note or click Add a folder.

Limits: You can skip any step or the whole guide; it doesn't open on its own again. If your AI isn't listed, use Another AI? Set it up by hand.

Keywords: get started, first steps, how to use, don't know what to do, set up, connect my AI, tutorial.

### See what's new in each version

After each update, Cobalt shows you once what is new and what was fixed.

Where: it opens on its own when you open Cobalt after updating. Later: Help (? button) → What's new, or Help → About → What's new.

1. Read the New and Fixed groups for your version.
2. Below, under Earlier versions, you see the notes of past versions.
3. Click Got it or press Escape to close it.

Limits: It doesn't open on a new install (the getting-started guide shows instead). The notes ship inside the app and work offline. They are the same as on the Cobalt website and on each GitHub release.

Keywords: what's new, changes, update, release notes, what was fixed.

### Read the guide

You can read this guide in Cobalt. Search for a topic or use a Take me there button to open its screen.

Where: the ? button in the header.

The sidebar has five entries: Map, Library, Activity (Summary and Call log), Connectors and Settings (General, Data & tools, and Themes). Entries that group several screens show tabs at the top.

1. Click ? in the header.
2. Type in Search help… or choose a topic in Contents.
3. Click Take me there to go straight to the screen.

At the end, after the questions, About explains what Cobalt is and its principles, and shows the installed version, the View on GitHub button (opens Cobalt's repository in your browser), the contract version, the system and the Check now button for updates.

Keywords: manual, guide, instructions, how it works, tutorial, about, version.

[Take me there](cobalt://open/help)

### Report a bug or suggest an idea

Cobalt is still in development, so some things may not work perfectly: your reports and ideas help decide what to improve. Bugs reach the author as GitHub issues; ideas are posted in GitHub Discussions, where other people can comment and vote on them. Cobalt sends nothing on its own: it opens the page in your browser for you to review and submit.

Where: Help (? button) → About → Report a bug or Suggest an idea. On an error message: Copy error or Report.

1. Click Report a bug (the form opens with the version and system already filled in) or Suggest an idea (a new idea opens in GitHub Discussions).
2. If an error appeared, click Report on the message itself: the error text is added to the form. Copy error copies it so you can paste it anywhere.
3. Describe what happened and, if you like, drag or paste screenshots into the form.
4. Click Submit new issue (bug) or Start discussion (idea) on GitHub.

If the whole window fails, Cobalt shows Something went wrong in Cobalt with Reload, Copy error and Report. Your memories are not affected.

Limits: You need a GitHub account to submit. Reports are public; before copying or reporting, Cobalt replaces your home folder with ~, but check nothing private is left.

Keywords: bug, error, crash, report, suggestion, idea, improvement, screenshot, support.

### Ask the chat how to use Cobalt

Cobalt chat can use this guide. Ask “How do I…?” or “Can I…?” for a direct answer, steps, and a Take me there button.

Where: the ? button in the header → Ask the chat, or the Assistant button.

1. Open the chat.
2. Ask in your own words, for example, “Can I change the app colors?”
3. Click Take me there in the answer to open the screen.

Keywords: ask a question, help, support, assistant, how do I.

### Updates

Cobalt checks for new versions a few seconds after it opens, also when one of your AIs started it in the background, and again every 6 hours while it stays open. If one is available, a notice shows Update now and Later.

Where: notice in the bottom right. The switch is in Help (? button) → About → Check for updates on startup.

1. Click Update now in the notice: Cobalt downloads the new version, checks its digital signature and installs it, with a progress bar.
2. When it says Update installed, click Restart now. On Windows the installer restarts Cobalt by itself.
3. Later hides the notice until you next open Cobalt. Skip this version stops telling you about that version.
4. If Cobalt runs in the background and its window is not open, you get a system notification (once per version), and your AIs tell you when a session starts.
5. Under Help (? button) → About, you can click Check now or turn off automatic checks.

Limits: One-click updates work on Windows, macOS and the Linux AppImage. If you installed Cobalt from a .deb or .rpm package, the button says Download the new version: get the new package and install it like the first one. If you turn off automatic checks, there is no notification and your AIs say nothing either. Cobalt only installs updates signed by its author; if the signature does not match, nothing is installed. Your memories and settings are kept. Cobalt only checks the latest published version; it sends no information about you.

Keywords: update, new version, download, restart, install update, update notice, notification, skip version.

[Take me there](cobalt://open/settings)

## Shortcuts

### Save a quick note

Use the small quick note window to save a short idea in Cobalt.

Where: quick note window, opened with Alt+Space.

1. While Cobalt is running, press Alt+Space.
2. Write your note and choose a folder or General.
3. Press Enter to save or Esc to close.

Limits: Your system must allow the shortcut. Read-only blocks saving.

Keywords: jot down an idea, reminder, save without opening the main window.

### Use the keyboard to get around

Shortcuts let you open panels and switch modes from the keyboard.

Where: main Cobalt window and the global Read-Only Mode shortcut.

1. Press Ctrl+B or ⌘B to toggle the sidebar.
2. Press Ctrl+J or ⌘J to toggle Assistant. Enter sends the message, and Shift+Enter adds a line.
3. Press Esc to exit full-screen mode or close Conversations or the chat.
4. Press Ctrl+Shift+M or ⌘+Shift+M to toggle Read-only.

Limits: The sidebar and assistant shortcuts are disabled while you type in a field.

Keywords: keyboard, shortcut, open chat.

## Privacy and data

### Prevent changes with read-only mode

This setting protects your memories while you and your AI assistants look them up.

Where: Settings → General → Read-Only Mode.

1. Turn on Read-Only Mode. While it is on, the Read-only notice shows in the top bar.
2. To change permissions for one AI, use its Access setting under Connectors.
3. Turn off Read-Only Mode when you want to edit or import again.

Limits: Chat and its history stay available. Automatic capture can still show activity.

Keywords: incognito, freeze changes, protect memories.

[Take me there](cobalt://open/settings)

### Encrypt a memory in the vault

Encrypting a memory in the vault protects its text from your AI assistants.

Where: Map → Memory details → Content.

1. Click Encrypt. Use Initialize Vault Passphrase or Unlock Vault if prompted.
2. Use Reveal plaintext or Hide plaintext to show or hide the text.
3. Click Decrypt to remove the protection.

Limits: Encryption covers the saved memory. The original file stays as it was. Portable backups skip vault memories.

Keywords: password, private note, protect text.

### Check what the chat provider receives

Chat shows which memories were included in the information sent to the model.

Where: Assistant → Chat → Sent to provider and Settings → Assistant.

1. Check whether your provider is marked Local or Remote.
2. In chat, open Sent to provider to see which memories were included. If the Assistant read what your AIs are doing, the footer also counts the board notes and claims sent (for example, "0 memories and 6 board notes").
3. Use Ollama on your device to keep processing there.

Limits: A remote provider can receive messages, history, rules, preferences, and selected passages. Vault content is excluded.

Keywords: what leaves my device, cloud, chat privacy.

### Exclude files and save a local copy

Choose which files Cobalt can read and keep a portable copy of supported memories.

Where: Settings → Data & tools → Importer → Ingestion report and Settings → Data & tools → Backup.

1. Check Skipped files.
2. Add your own exclusions to a .memoryignore file in the project or installation.
3. Click Create backup and choose an encryption password if you want.

Without any setup, Cobalt already skips what the project's .gitignore ignores, the dependency, build and cache folders of common languages (for example node_modules, target, build, .gradle or .cxx), compiled and binary files, keys and .env files. It also skips the copies of the project (git worktrees) that some AIs create inside the same folder. To read any of it, add the rule with a leading ! to your .memoryignore, for example !Pods/.

Limits: Local data is in the .cobalt folder in your home folder. Original files are managed separately.

Keywords: where my data is stored, exclude files, skip secrets, skipped folders, node_modules, build.

[Take me there](cobalt://open/tools/backup)

## Can I…?

**Can I use Cobalt at my company or sell it?**
You can use it at your company for free, yes: Cobalt is free for anyone and any use, including at companies and in paid work. Selling it, no: nobody may sell it or charge for installing, hosting or supporting it. You may change it and share your version, as long as it stays free, keeps the license (Apache 2.0 with the Commons Clause), says what you changed and uses another name. Improvements can also be proposed as contributions (pull requests) to the official repository.

**Can I delete everything one AI saved?**
Yes. In Clean up memory → By origin, press Delete all on that AI. A restore point is saved first.

**Can I see if there's a new version of Cobalt?**
Yes. Cobalt checks when it opens and every 6 hours while it stays open, and tells you if there's one. You can also click Check now in Help (? button) → About.

**Can I ask the chat how to do something in Cobalt?**
Yes. It gives you steps and a Take me there button. You can also open Help.

- **Can I save an idea without opening the main window?** Yes. Press **Alt+Space**, type your note, and press **Enter**.
- **Can I make a folder for class notes?** Yes. Use **Folders → New** and leave the code folder unlinked.
- **Can I make a memory available in all my folders?** Yes. Save or move it directly to **General**.
- **Can I find something my AI saved without a project?** Yes. Look for **Sin clasificar** in **Settings → Data & tools → Folders & projects**.
- **Can I move several notes at once?** Yes. Use **Shift+click** and **Move selection to folder…**.
- **Can I move just one page of a PDF to another folder?** **Move to folder…** moves the whole document.
- **Can I delete a folder and keep its contents?** Yes. Choose **Move its contents to…** when deleting it.
- **Can I recover a folder I deleted?** Yes. Look for its restore point in **Map → More tools → Restore points**.
- **Can I import a PDF or text notes?** Yes. Use **Settings → Data & tools → Importer** or drag them into the **Map**.
- **Can I read text from a photo or scanned PDF?** Yes. Install OCR and turn on **Extract text (OCR)** when importing.
- **Can I import notes from Obsidian?** Yes. Choose **Markdown notes folder (.md)**.
- **Can I import directly from Notion?** Not yet. Direct import is planned. You can use a Markdown export.
- **Can I import from Evernote, Apple Notes, Google Keep, or OneNote?** Not yet. Imports for those apps are planned.
- **Can I import highlights from Kindle, Zotero, or email?** Not yet. Imports for those sources are planned.
- **Can I bring in exported chats from ChatGPT or Claude?** Yes. Choose the matching format in **Importer**.
- **Can I paste a web chat to save its decisions?** Yes. Use **Web AI Bridge → Bring back**.
- **Can I save pages with a browser extension?** Not yet. A browser extension is planned.
- **Can I extract text from a screenshot with a shortcut?** Not yet. It's planned. You can import a screenshot you already have.
- **Can I pause an import?** Yes, when the job shows **Pause** in **Import activity**.
- **Can I cancel an import and keep what's already saved?** Yes. Click **Cancel**. Cobalt keeps what it already saved.
- **Can I keep a folder up to date?** Yes. Link it to a project and turn on **Watch this project**.
- **Can I stop Cobalt from reading certain files?** Yes. Add exclusions to **.memoryignore**.
- **Can I see what page or line a passage came from?** Yes, when Memory details or Library shows the location.
- **Can I relink a file I moved?** Yes. Use **Relink file**.
- **Can I save a template for other projects?** Yes. Use **Library → Add file** or **Mark Reusable** in Memory details.
- **Can I take a template out of the Library and keep the note?** Yes. Click **Retire**.
- **Can I pin a rule for my AI assistants?** Yes. Turn on **Nuclear Law** in **Memory details → More details → Governance**.
- **Can I hide a memory and get it back later?** Yes. Use **Archive**, then **Restore memory**.
- **Can I delete all memories from one source with one button?** Yes, from Map → More tools → Clean up duplicates → By origin. Cobalt creates a restore point first.
- **Can I see which AI read a memory?** Yes. Check **More details → AI tools using this memory** in Memory details.
- **Can I replay an AI search on the map?** Yes. Use **Replay in 3D** in **Request History**.
- **Can I see how much money I saved?** Yes, as an estimate. Set your prices in **Settings → Advanced options → Savings**.
- **Can I see which model my external AI used in Activity?** Activity only shows the name of the AI app.
- **How do I know whether my AI is making something up?** When Cobalt has nothing on what you ask, your AI tells you: it was not in your memory and it searched or answered on its own. If two notes contradict each other and neither is better supported, your AI asks you which one is right. Notes an AI saves without rating how sure it is count as inferred (0.7), not verified, and a guess never displaces a better-supported fact.
- **Can I connect several AI assistants to the same memory?** Yes. Turn on the supported assistants in **Connectors**. If each one works in its own copy of the project (a git worktree), they all share the project's memories and each one checks the files in its own copy. To keep them from getting in each other's way, **Coordinate agents** is on by default under Optional tools: the AIs reserve before editing and Cobalt tells each one what the others do.
- **Can I let an AI read my memories without changing them?** Yes. Choose **Read only** under its **Access** setting.
- **Can I use an AI I only have in my browser?** Yes. Copy information to and from it with **Web AI Bridge**.
- **Can I pick up where I left off with another AI?** Yes. Ask a connected AI to save a handoff. Ask the next AI to resume it in the same project. A handoff is temporary. Cobalt also notes where each AI stopped on its own when that session changed files (a session of only questions leaves no note), but a handoff you asked for always comes first. Every AI sees the pending handoff when it starts, but it only counts as picked up when an AI actually resumes it: another AI starting in the same project no longer takes it away.
- **Do my other AIs see what I decided with one?** Yes. When it starts in a project, every connected AI gets that project's saved decisions and notes, one line each, newest first; it finds older ones by searching. If something new it saves has a note on the same topic that says otherwise, the AI asks you which one holds.
- **Can I review suggestions before they are saved?** Yes. In **Proposals**, you approve what gets saved.
- **Can I recover a pending proposal after a month?** Pending proposals expire after 30 days.
- **Can I chat with my notes without sending them over the internet?** Yes. Set up Ollama on your device.
- **Can I use OpenRouter or an OpenAI-compatible server?** Yes. Set its address and model in **Settings → Assistant**.
- **Can I switch providers and keep my conversations?** Yes. Select the new provider with **Use this**. It will answer your next messages.
- **Can I ask chat to move a note to another folder?** Yes. Review the card and click **Confirm**.
- **Can I ask chat to edit or tag a memory?** Not yet. Those actions are planned. You can edit the text and category in Memory details.
- **Can I speak to the assistant or hear its replies aloud?** Not yet. Voice mode is planned.
- **Can I group notes on a topic and open them again later?** Yes. Ask for a group and confirm it. Then use **Groups → View in 3D**.
- **Can I create memory profiles for people in my family?** Not yet. Profiles for different people are planned.
- **Can I make flashcards or quizzes, or review at spaced intervals?** Not yet. Those features are planned for study mode.
- **Can I export flashcards to Anki?** Not yet. It's planned for advanced study features.
- **Can I turn on study, meeting, or journal tools?** Not yet. Those tools and profiles are planned.
- **Can I stop the map from spinning?** Yes. Use **Pause rotation** or turn on **Reduced motion**. It also stops on its own after 3 minutes without use and resumes when you move the mouse.
- **Can I save a graph of my projects by day?** Yes. Ask chat to save the graph and open it in **My graphs**.
- **Can I import a graph file someone shared with me?** Yes. In the graph builder press Import and choose the `.cobalt-graph` file. **My graphs** lets you open, export and delete saved graphs.
- **Can I share a theme with someone else?** Yes. Click **Export** in **My themes** and share the file.
- **Can I publish my theme in the community catalog?** Not yet. Publishing is planned.
- **Can I protect a note so my AI assistants can't read it?** Yes. Click **Encrypt** in **Memory details → Content**.
- **Can I keep one project's decisions out of another?** Yes, always. Each AI gets the memories of the project it works in plus the global ones; your other projects only if you ask.
- **Can my AI save memories in my own language?** Yes. Ask it: it explains once why English is recommended and, if you still prefer yours, saves them in your language and offers to save that choice as a preference.
- **Can I move encrypted notes and checkpoints to another device?** Not yet. Portable backups skip both. Support for moving them is planned.
- **Can I protect a portable backup with a password?** Yes. Use **Settings → Data & tools → Backup** and enter a password for the file.
- **Can I put a password on a capsule?** Not yet. Use **Backup** if you need a password-protected copy.
- **Can I add sign-in details for a remote Qdrant or a Chroma server that requires them?** Not yet. It's planned.
- **Can I install any search engine or model as an add-on?** Not yet. Add-ons and custom models are planned.
- **Can I use Cobalt on a phone or sync it across my devices?** Not yet. A mobile app and encrypted sync are long-term plans.
- **Can I share my memory live with my team?** Not yet. Shared memories are a long-term plan.
- **Can I get signed automatic updates?** Yes. Cobalt tells you when a new version is out, downloads it, checks its digital signature and installs it when you press Update now.
- **Can I uninstall Cobalt, its connections, and all its data from Settings?** Yes. Use **Settings → Advanced options → Uninstall Cobalt**; you can save a copy of your memories first.

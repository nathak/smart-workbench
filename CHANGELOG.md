# Changelog

All notable changes to SmartWorkbench, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow `.claude-plugin/plugin.json`. Dates are those of the release commit.

## [Unreleased]

## [0.28.2] - 2026-12-07

### Fixed
- The live-page smoke test (`tools/live-check.mjs`) clears the person's own `SWB_*` variables first, so a shared-address setting in the shell no longer fails 15 hub checks. No change to the plugin itself.

## [0.28.1] - 2026-12-04

### Added
- The MIT license: a `LICENSE` file and the `license` field of `plugin.json`.

## [0.28.0] - 2026-12-04

### Added
- The import graph reads more than JS/TS: Python, Java, Kotlin, Go, Rust, C#, Dart, C and C++, in the live page's Files view and in the `import_graph` tool (whose answer now also says which languages were read, which edges are only a guess, how many imports were too wide to draw and which source files no parser reads). Each language is a module of its own (`tools/graph-*.mjs`) on a shared lexer, so a comment, a string or a raw string never makes an edge; edges join files of one language family only (Java and Kotlin are one family, as are C and C++). The limit of 5000 files is shared fairly between the languages, the file walk keeps its time budget while it looks at each file, and a file with more than 2000 imports is cut and marked in the answer and in the cache (the declarations and the names it uses are kept, so its same-package and wildcard edges stay). A file that uses more than 300 distinct names (4000 characters) keeps the first ones, so in a very large Java, Kotlin or C# file a same-package or wildcard edge to a name used late may be missed. The cache is now version 2: the first build after the update reads every file again. A Python virtual environment, `__pycache__`, `.gradle`, `.dart_tool`, `Pods` and a .NET `bin`/`obj` are never walked.
- `/swb` commands that read and change the task contract with no panel and no question, so a session in a host without one (`claude -p`, the Agent SDK) can use them: `goal <text>` / `goal clear`, `constraint add [s:]<text>|remove|on|off|list`, `nongoal add|remove|list`, `done add <text> [--link ...]|remove|list` (the same checks as `set_done_conditions`), `pin <path[:a-b]>` / `pin note <text>` / `pin list` / `unpin`, `proposals`, `approve <n> [--locked]`, `reject <n>`, `pause` and `resume`. An item is named by its number or its id; each command prints one line and, where nobody can be asked, ends with exit code 0 or 1; every change is in the audit log with who ran it. The person and their host may run all of them, a Remote Control client may edit, pause and reject and is asked before `approve` or `resume`, and any other origin may only list. A change to a locked contract is asked, or needs `--locked` where nobody can be asked.
- A Bash command that starts another Claude session with a `/swb` command (`claude -p "/swb approve 1"`, `echo "/swb unlock" | claude -p`) is blocked in every profile, `off` included, and a project `allow` rule cannot loosen it: a tool call is not the person typing. Here-documents and `bash -c` are read; a prompt built by variables, or written to a file and piped in, is not. `/swb unlock` and a lower guard level (`/swb guard low|medium|off` below the current one) now follow the same rule as `/swb resume`: the person or their host, or a Remote Control client after a question; any other origin is refused. The host that runs the session (`sdk`) is trusted like the person, so for a child `claude -p` started by a tool call this block is the only barrier.
- On Claude Code 2.1.333 and later the plugin's tools say what they are (`import_graph` only reads and may run beside other tools; each tool has a title, a search phrase and a hint for when to use it), and the audit log is written only if nobody else wrote it since it was read (a miss reads and appends again). Older versions get exactly what they got before; nothing here raises the minimum version.

### Changed
- A second `session.start` for the same session (Claude Code 2.1.334 may send one when a plugin finishes loading late) only registers the commands and tools again; it no longer resets a running loop or the guard state. `session.end` with the reason `unload` stops the live view and the inbox poll.
- The built-in guard asks about more. Edits of files that run commands later (`.git/hooks/*`, `.claude/settings*.json`, `.mcp.json`, shell startup files such as `~/.bashrc`) and shell commands that write them are asked, also under Permissive, and a project `allow` rule cannot loosen that Ask; they are answered in the terminal only, and with `claude -p` (nobody to ask) they are declined unless the guard is `off`. Edits and shell writes of `.github/workflows/*` are asked. More sends, publishes and deploys are asked: `curl` with a combined option (`-sd`), `wget --post-file`, `gh api -f`, `gh pr comment|review`, `gh workflow run`, `gh secret set`, `twine upload`, `gem push`, `mvn deploy`, `wrangler deploy`, `prisma migrate deploy`. A local `rsync --delete` is blocked. Reading a secrets file with `awk`, `sed`, `base64`, `cp` and the like is asked like `cat`, and `*.key`, `*.tfstate`, `~/.config/gh/hosts.yml` and `~/.docker/config.json` count as secrets files (one list for the guard and for pins). Copying onto a secrets file (`cp .env.example .env`) is asked, as the same name is asked about when Write creates it.
- The guard also asks about any `git config` write except a short list of ordinary keys (`user.*`, `color.*`, `pull.*` ...) and aliases that are not shell commands (a read or `--unset` passes when its flag comes before the key), about edits of `.git/config`, and about downloads (`curl -o`, `wget -O`), copies, moves and `rsync` into a git hook folder, a workflow folder or onto a shell startup file; a kube config, `.p12`/`.pfx` files and a private key under another name are secrets reads. A dry run of `rsync --delete` is no longer blocked when its flag comes first (`rsync -n …`, `--dry-run`); later in the command the word could be an option's value, so it stays blocked.
- The Bash rules for the desktop channel, the guard file and the upload approval ignore case, as the file rules did.

### Fixed
- The live view's feed file and its process note are created readable by the user only (mode 0600), and a feed folder an earlier version left open is closed to others. The feed holds prompts, tool summaries and subagent answers, and its mode used to follow the umask. The live page itself still answers any local process (no login), which the README now says. The secrets-file rule the live graph keeps a copy of follows the guard's shared list.
- A check no longer proves more than it ran. A test run in another folder (`cd /elsewhere && npm test`, `npm --prefix ../other test`, `pnpm -C`, `yarn --cwd`) is not this project's evidence, and a test run that says it ran no test (zero counts, mocha `0 passing`, go `no tests to run`, from a filter that matched nothing) is `Observed`, not a pass. A file counts as checked after its last edit only by a passing test, type check, build or CI run: a passing lint run no longer marks every file edited before it as proven.
- A file changed by a Bash command (`sed -i`, `prettier --write`, `git apply`, `git checkout`, a generator) now counts as an edit, so a check that passed before it no longer leaves the condition Verified and the turn COMPLETE, and the Evidence tab no longer shows the file as untracked. After each Bash call that is not a plain look, the plugin compares the work tree (git's changed files with each one's size and time, and HEAD) with its last look and gives what changed the time of that call; a file written outside any call is picked up at the end of the turn. What a check itself writes (a snapshot file), a commit that leaves a file as it was and the plugin's own files do not make a pass stale. The look is left off for the session where it takes longer than 1.5 s twice in a row, where more than 5000 files are changed, or in a folder that is not a git repository.
- A file edited again moves to the end of the record of changes, so when the record is full (500 files) the oldest are dropped, not the newest.

## [0.27.2] - 2026-11-12

### Changed
- The Team tab and `/swb team` show a model by its alias or id alone (`fable`, `opus`), no longer with a version such as `claude-fable-5-1` beside it. That version was a hint written into the plugin, and an alias moves to the newest model in Claude Code, so it could name an older model than the one in use.

## [0.27.1] - 2026-10-30

### Fixed
- `/swb vhdb status` no longer says "decision ledger included" while no server is set (vhdb 0.2.1 prints `ledger: null` there).

## [0.27.0] - 2026-10-30

### Added
- `/swb vhdb [status|on|off]` turns the separate vhdb plugin's upload to a team server on and off, and shows its state. `on` asks first: the question shows the server, the project, that the decision ledger (prompts, replies, tool summaries, edits, commits) is included, that history gathered so far is uploaded too, and that turning it off leaves uploaded data on the server until its admin deletes it; the choices are *Turn on from now only*, *Turn on with past history* and *Cancel*. After the answer the settings are read again, and only if they are unchanged is vhdb's approval file written, `remote on --from-ui` run and the file removed again. A vhdb that is not installed or not ready is reported and `on` is refused.
- The guard blocks, in every profile including `off`, a tool call that runs vhdb's `remote on` or `--from-ui` or writes `vhdb/state/ui-approval` (only the dialog approves), and asks before `remote set` in every profile (no "Allow for session"; chained with a command that is blocked it stays blocked, `off` included); a `remote set` command, judged by its text and not by the category the rules gave it, is kept out of the live feed in every form (input, output, summary, the evidence record) and has no Retry or Add evidence button, since the token may be piped in on stdin. Any command that names `vhdb/state` is blocked too, reads included: look in a terminal.
- The audit log records `vhdb.on`, `vhdb.on.refused` and `vhdb.off`.

### Changed
- README and PERMISSIONS: the "no network requests of its own" lines now name the one switch that lets prompts and replies leave the machine, and say the vhdb plugin sends them, not SmartWorkbench. The strengths section no longer overstates the audit log, Opus use and phone access.

## [0.26.1] - 2026-10-29

### Changed
- README: a "Why use it" section (English and Korean) on what using SmartWorkbench gives, including how tokens are saved, and links to the latest release.

### Fixed
- The Files tab and the import graph kept a file as `failing` after a failed test run even when later runs passed but could not be read (a pipe hid their exit code and their summary was not readable): only runs with a verdict counted, so an undecided run never replaced the failure. A failure that a later run of the same kind left undecided now shows as `unproven` (never `proven`); a run that was interrupted or sent to the background still clears nothing.
- A test run followed by `git add`, `git status` or `git commit` in the same command (`npm test | tail; git add -A && git commit -qm x`) is read from its own summary again: add and status keep the verdict, a commit (whose hooks may print summaries of their own) can only fail the run. Anything that prints a diff (`-p`, `-v`, `--dry-run`, `git diff`, `git show`), `git -C`, and any other command after the run stay unread.

## [0.26.0] - 2026-10-28

### Added
- Done conditions are offered, not left to be typed. The checks at the project root (package.json scripts, pytest/mypy/ruff config, Cargo.toml, go.mod, gradlew, pom.xml, Makefile targets, a Claude Code plugin's own test and validate commands) are read at session start and by `/swb new`; the Intent tab lists them under **SUGGESTED** as conditions already linked to that kind of check (`Tests pass: npm test`), with `Add`, `Hide` and `Add all`. The goal's wording adds a review condition and a count condition (`100 times`, `100번`) with no link, to be marked with Verify. `/swb suggest` prints the list and `/swb suggest add` adds it; nothing is offered once the contract is locked or for what it already says, and `/swb new` only says how many are on offer.
- Claude sets the done conditions for the task itself. While the contract is open and empty, the first three prompts you type carry a short reminder; for a request that changes files Claude calls the new `set_done_conditions` tool with a goal (used only if there is none) and 1 to 4 conditions. The call is checked against the project at that moment: a link to a check kind the project lacks refuses the whole call and names the checks found, so no condition says "tests pass" with nothing to prove it; conditions no command proves carry no link and are marked with Verify. Only on an unlocked contract with no condition, never from a subagent, and the contract is not locked. `Undo` in the Intent tab or `/swb suggest undo` takes back the conditions (and the goal) it wrote.
- `Add`, `Add all` and `/swb suggest add` read the project root again when pressed and add only what still applies; a check that went away is reported and skipped.
- A done condition with no linked check shows `by hand` in the Intent tab, with a line saying to mark it with Verify, and `/swb status` counts them: such a condition used to stay pending without a word.

### Changed
- Team mode with a background advisor (the desktop app and VS Code run every subagent in the background): the advisor's report starts a turn of its own, and that turn now carries the design the advisor gave, so the lead's first big edit is not refused as having no design. Only a report the engine stamped as a task notice, for an advisor this session started, that completed, counts, and each report counts once; a failed or stopped advisor, a typed copy of a report and another agent's report do not. Such a report also no longer ends a `/swb loop` or gets dropped by `requireContract`, and one delivered into a running turn no longer restarts the turn's design and edit count.
- The Team tab lists the session's newest agents (type, what it was asked, state) with a **View** button that puts that agent's transcript in the main view (Claude Code 2.1.300 and later, terminal).

### Fixed
- A background advisor's end was timed by the real clock instead of the session clock, and an advisor the person interrupted was counted as a review; it now opens no gate.

## [0.25.0] - 2026-10-28

### Changed
- A file pin that cannot be added now says why (an absolute path outside the project, a path with `..`, a secrets file, or already pinned) in a toast instead of the input just emptying, and a typed one that was refused keeps its text so it can be fixed. An absolute path inside the project folder (`C:\project\src\a.ts`) is pinned as its relative form. Pins loaded from a template, a saved set or a shared task that are dropped for the same reasons are still dropped without a word.

## [0.24.0] - 2026-10-23

### Changed
- Team mode: when the advisor ran only in an earlier turn, the design-gate refusal says so (that run does not count for this turn; ask for a new design, or send the same edit again if it carries out the earlier design unchanged) instead of saying no design exists.
- The live page's Files tab shows what the session touched and how it moved between files. The side list opens on **Recent**: the files the session read, edited or named in a shell command, newest first, each with when, the counts, who (the lead or a subagent) and how many calls failed; paths that are not part of the graph (a README, a file in another checkout) are listed but cannot be opened. For the open file the page shows how the AI used it (each visit with the file it came from and went on to, and how the two relate: an import, a caller, a test, a re-export, a shared neighbour, or no link), what an edit left unchecked (its tests and importers not read or run since, and whether a whole test suite ran; the unchecked ones are marked in the lists and the drawing, the links the session walked are drawn heavier) and the route between files as a list, newest first, each agent's steps related to its own previous step. It is read from the calls themselves (Read, Edit, Write and MultiEdit paths, shell commands that name a file; Grep and Glob name no file), and the same file again by the same agent is one step with a count.
- The live feed carries the whole path of a Read, Edit, Write, MultiEdit or NotebookEdit call as `path` (masked, at most 400 characters, left out with `--no-prompts`), because the call's summary is cut at 120 characters and a deep project path lost its file name there; an older feed, or a path that was itself cut, is matched through the summary as before. Publishing a session leaves `path` out.

### Fixed
- The Files tab did not redraw when the session read or edited a file it had already touched (its key counted the touched files, not the touches).

## [0.23.0] - 2026-10-22

### Fixed
- The import graph's reading of an extended tsconfig followed a folder that is a link out of the project (`lstat` and `O_NOFOLLOW` guard only the last name); every folder on the way must now be a real folder of the project. Found by the Codex cross-review run against the turn's commits.
- Live page, found by running it in a browser: the tab bar no longer makes the whole page scroll sideways on a phone (it scrolls inside itself), the condition matrix keeps the check, got and time columns whole instead of breaking a word at the end of a letter, and a state line without pin or file counts shows zeros instead of `undefined`.
- The import graph follows what a project's `tsconfig.json` extends (one relative config inside the project, its `baseUrl` and `paths` read relative to that config) and reads `jsconfig.json` when there is no tsconfig, so aliases defined there are local files and not counted as package imports. A test that imports a barrel which re-exports a file is listed as a test of that file, with the barrel it came through, in `import_graph` and in the Files view.
- The Codex cross-review could not run on the commits after a plain review had already run in the turn (once per turn), and a plain review of a committed turn sees an empty diff. A review of the commit the turn started from (`--base <commit>`) is now one more run, once; after it no other runs, and the final check asks for it when the turn committed work and only a plain review ran.
- Done-condition expectations and test summaries: an output with several summaries (a run over packages, `npm test --workspaces`) keeps no counts instead of the last package's, and a failure far above the last summary (the numbers come from the last 40 lines, summaries and failures are counted over the last 2000) is still a failure; Maven's passed count and Gradle's failure counts are read (Maven's totals still do not make a pass, its closing `BUILD` line does); jest's `Test Suites: … 1 of 3 total` form is understood; `grep -v` after a test run, and a `git commit`/`checkout`/`switch` before it (hooks), leave the result unknown; Claude cannot set a test count when the last test run showed none that the workbench can read (it could never be met and would hold the finish until the person cleared it); linking a condition to what it already has keeps Claude's expectation; the terminal marks an expectation that is not applied (no link, or a hand mark); clearing an expectation or changing a link in the panel updates the live page at once; a stop held for an expectation keeps a reason the inner handlers already gave; the turn summary says what was expected and what the run showed.
- Background work on the live page: a report that quotes whole notices with results of their own no longer lets a quoted one close another task (the block's end is found by counting the blocks it quotes, with the old rule as the fallback), and a duration quoted in a report is no longer read as the notice's; `error`/`timeout` read as failed and `cancelled`/`stopped` as stopped, and `done`/`finished`/`ended` as completed; a notice with an unknown status (a progress report) keeps the work running instead of ending it, and an agent still making calls is judged quiet from its last call, not from its start (it no longer turns to `no end seen` after 30 minutes of work); the end of a background agent's own turn closes it even if its notice never comes; a finished task id that starts again is a new run; an end seen before its start gets the start time; after a rebuild the oldest finished entry goes first and the last state line (goal, limits) is kept; two calls without a tool-use id ending in the same millisecond keep separate entries. The limit bars take their colour from the rounded percent shown, and the reset time follows the replayed clock.
- The import graph resolved `../types` to nothing: declaration files (`.d.ts`, `.d.mts`, `.d.cts`) are now what a specifier names, so a types file shows what imports it (this repo's `types/index.d.ts` had 26 importers shown as 0 and 26 imports counted as not resolved). A tsconfig `paths` pattern without a `*` matches that specifier exactly (`utils` no longer catches `utils-merge`), `paths` without a `baseUrl` no longer turn a bare package name into a project file, `import x from '.'` at the root is its index, and a stylesheet, image or data import is not counted as not resolved. A big file's answer says it was not read (imports unknown) instead of "none"; a test file is shown as in the last run only when its name is a whole word of the command; the Files view redraws when a file is re-pointed at another with the same sizes; a file copied with its size and modification time kept is read again (the cache also compares ctime and inode); a project's slot in the server's graph cache is not dropped while its build runs; calls waiting on one build share the next one; and if the caller's output limit cuts the cache the build is asked again without it.
- A test run whose exit code a pipe or `;` hides (`claude plugin test . 2>&1 | grep -E "^ [0-9]+ (pass|fail)"`) is recorded from its own summary instead of staying `observed`: a failure count above zero fails it, and it passes only when a pass count above zero and a fail count of zero are both seen, from one summary (jest, vitest, pytest, cargo, node:test, bun; node and bun need the two lines within four lines of each other). A summary that reads all passed while the run still fails (vitest `Errors`, a jest coverage threshold) is not a pass. The command may have an edit step before the run (a here-document script, `cp`, `sed -i`, `git add`), set-up (`cd`, `export`), and typecheck, lint or non-test build checks after it; two test runs in one command give no counts and only a failure counts. jest and vitest also need their suite totals (`Test Suites`, `Test Files`) right before the test totals and with no failed suite, so a suite that failed to load is never a pass; output with more than one summary (a recursive run over packages) and a run after a `git` step (its hooks may run tests) can only fail, never pass; a coverage threshold that was not met or a cancelled node test is not a pass. Here-document bodies are no longer read as commands, so a script line starting with `npm test` is not a test run and an odd quote in a script no longer hides the real run after it. A barrier against accidents: a command can print a summary line.
- The Codex cross-review saw an empty diff when the turn's work was already committed: a plain `review` reads the uncommitted changes, and on a clean tree it compares with the default branch, which on `main` is nothing. The final check now names the commit the turn started from and asks for `review --wait --base <commit>`, which a team set to allow Codex runs unasked (only a hex commit id, only for a review). The Codex brief says so too.

### Added
- Background work shows in the live page: a call that returned with work still running (a Bash run sent to the background, a background agent, a workflow, a monitor) opens an entry (`bg.start` feed line), and the task notice that arrives when it ends closes it (`bg.end`, read from the `<task-notification>` prompt: task id, tool-use id, status, summary, duration). A chip in the top bar counts what is running (a click opens the list), the team view's count includes it, and the Agents (team) tab lists each task with its state (running, done, failed, stopped), what it is, when it started and how long it ran. Work whose end notice never arrives shows `no end seen` after 30 minutes and is never shown as finished; an end whose start fell out of the buffer is kept and marked. Feed-only lines (not in the ledger); older pages ignore them.

## [0.22.0] - 2026-10-20

### Changed
- A done condition can carry an expectation of its check (`expect`): at least N tests passed, at most M failed, and/or text the test command must contain. Claude sets it with the `set_condition_expectation` tool (on an unlocked contract, or as a first one on a locked contract's linked condition; never over one the person set, never to replace or remove one on a locked contract). The numbers are read from the run's own summary line (jest, vitest, pytest, cargo, node:test, bun, Maven; the last 40 lines, one plain test run) and kept as counts with one masked line, never the output. An expectation only ever lowers a verdict: a condition is never verified by it, a person's mark and a condition without a check link are left alone. A condition it brings down shows `expected … got …` in the Evidence view of the live page and in the terminal tab, and holds the finish once (not again for the same run, and not on the stop that follows a hold); the person clears it in the Evidence tab. A barrier against accidents: a command can print a summary line.
- A Gradle or Maven test/build run piped into `tail` (or otherwise hiding its exit code) is recorded as passed or failed from its closing `BUILD SUCCESSFUL`/`BUILD FAILED` (Maven `BUILD SUCCESS`/`BUILD FAILURE`, failing test totals) line, instead of staying `observed`; only for a single build run, never for an interrupted or background run, a failure line wins and a success line is ignored when the call ended in error. A barrier against accidents: a command can print such a line.

### Added
- An `import_graph` tool for Claude (read-only): what a JS/TS file imports, what imports it and its tests, one or two steps out, each marked with what the session knows (changed and whether a check followed, pinned, read, the last test run when its command names the test file). Paths only, no contents; the graph is built by `tools/graph-build.mjs` with the Files view's engine and limits (secret, generated, linked and large files are never read), kept 5 seconds and until the next edit; a path outside the project, secret, generated or not JS/TS is refused without echoing it. Not a call the guard classifies, like `propose_contract_change`. The team's explorer and advisor agents may call it too (their tool lists and prompts name it).
- The live page shows the subscription limits (the 5 hour and weekly windows, or a gateway's spend limit) under the context figure: the share used with a bar and the time to the reset, coloured like the context (amber from 75 %, red from 90 %). They come from the engine's own `session.usage()` and `session.measure`, travel as numbers on the `wb` state line (never the turn line or the ledger), and are absent off a subscription.
## [0.21.0] - 2026-10-20

### Added
- A Files view in the live page (key `7`): the import graph of the project's JS/TS sources (`tools/live-graph.mjs`, served at `/graph` by the hub and the single server). Search a file or follow the one the session touched last, see what it imports, what imports it and its tests (one or two steps), with a small drawing on wide screens. Secret and generated files, links and big files are never read, the build is capped and incremental, and nothing is written. Behind a reverse proxy it needs `SWB_LIVE_GRAPH=1`.

## [0.20.0] - 2026-10-19

### Added
- The status window can ask the session to re-read the guard file now (`policy_reload`: the poll that already runs, brought forward; it changes nothing and never drops the rules in force) and edit the templates of the guard file (`policy_set_template`). A template edit writes only the `templates` key; the rules, profile, audit and contract settings are checked to read the same afterwards, and text that looks like a secret is refused. The audit trail and the ledger stay read-only.
- The top-bar model chips of the live page are drawn from the roles of the state line (role and model as set), not fixed to Sonnet, Opus and Haiku.
- The live view follows the Stitch "Cybernetic Console" design: an app shell (sidebar of views with counts, top bar with model chips and the branch, one status strip, a bottom status bar), the flow as a four column pipeline above the timeline in one Live view, an inline icon sprite, KPI tiles with icons, flow boxes as cards with large numerals, call rows with a tool icon, an argument chip and an outcome pill, and an audit trail with a buffer export.
- Live view: Intent and Evidence views (goal card, done conditions, condition matrix with the last check, changed files, verification history), header chips for the goal, done conditions, context pins and guard profile, the guard profile ribbon, the team safety gates, the git branch and short commit (`/info.git`), dropped events, buffer and server round trip in the bottom bar, and the rate against the previous turn. These read two new feed lines, `wb` (contract and guard state) and `evidence` (each check a Bash call ran), both masked and kept out of the ledger.
- A guard question can be answered once (Allow once or Block) from the desktop app and from the live page the app opens itself, besides the question in the session; the first answer counts and a later one in the session is not applied. The answer is a signed `ask_answer` command (the live page's goes through the app's hub, started with `--approve`, which signs it after the app pairs its own window with a one-time code and only when the page is reached by loopback). An answer from outside is refused after a Bash, MCP or file-write call ran since the question, when one was running when it was asked, for an hour after any command other than a plain inspection, after two minutes, while paused and for the always-asked kinds; the screens say why. Calls to the new endpoints and to the pairing file are blocked by the guard. A barrier against accidents, not against a model or program that means to get round it (an earlier process, another session, a reader of the key).
- The desktop app approves or rejects a proposal from Claude (`proposal_decide`, by id); an approval of a change to a locked contract waits for the person's confirmation in the session.
- The desktop app's session window is a ribbon (state, goal, done conditions met, guard profile) over four tabs (Intent, Evidence, Team, Guard) in the same design.
- `desktop/`: an Electron tray app (Korean and English) that keeps the live-view hub running with no session (`live.mjs --hub --keep`), shows it in its own window and sends desktop notifications for a waiting guard question, a quiet session and an ended one; a session joins its hub on its own when the app asks (heartbeat file `~/.claude/smartworkbench-desktop/desktop.json`, read through `tools/desktop-state.mjs` only while fresh) and sends no ask notice of its own while the app shows them.
- The desktop app's session state window (read-only): while the app runs, each session writes a masked snapshot of its contract, team mode, guard and evidence results (`hooks/desktop.ts`, `tools/desktop-snapshot.mjs`), a couple of seconds after a change, only for a session on the app's own hub; files older than a day are removed by the app. Free text goes through the same heuristic secret masking as the live feed, which is not a guarantee.
- `desktop/electron-builder.yml` and `npm run dist` package the app with the hub tools beside it (not built or run on the three platforms yet).
- The desktop app edits a session's contract (goal, constraints, done conditions, non-goals, lock/unlock) through signed command files in `~/.claude/smartworkbench-desktop/inbox/` (HMAC, expiry, target and replay checks in `tools/desktop-channel.mjs`); the session applies them with the panel's own rules and answers in `ack/`. Tool calls touching `smartworkbench-desktop` are blocked by the guard in every profile. The app also sets team mode, role models and efforts, Codex, the guard profile and the pause switch; a change that lowers the guard waits for the person's answer in the session.
- The desktop app edits the shared guard file `.claude/smartworkbench.json`: add an ask or block rule, remove a rule, set or clear the profile (`hooks/policy-edit.ts`). The session reads, edits and writes the file; each edit quotes the file's hash and is refused as stale when it changed, a broken file is never rewritten, unknown keys, indent and line endings are kept, and removing a non-allow rule or lowering the profile is asked in the session. The snapshot carries the hash and each rule (masked) with its place in the file. The write is `tools/desktop-policy-write.mjs` (path fixed to `<root>/.claude/smartworkbench.json`, no links, checked again right before the rename, mode kept); every session looks at the guard file at its next prompt and about every ten seconds, and keeps the rules in force when the file is not valid JSON (half saved).
- `/swb notify on|off`: when the guard asks for your answer, a notification goes through your terminal's notification channel (tool and reason only, never the command); on by default.
- The live view tells a session that stopped beating but whose process still runs (asleep, stopped or busy) from one that ended: its tab says so and has no close button.

### Changed
- The live page's Run & guard and Team mode views follow the Stitch screens: a header card, four tiles, a question card with the tool, summary, category, risk and reason, the audit trail beside the decisions, and role cards (model, effort, runs, calls) with the safety gates and their limits. The state line of the feed also carries the role models, efforts, Codex switches and gate limits.
- The live page shows a Status & settings button in the desktop app's own window; it opens the status window through a preload that offers that one call.
- The live view reads the git branch in the background, so a slow repository no longer holds the server; the first answer after a start has no branch and the next poll has it.
- The desktop app's window loads again with a new pairing code when the hub comes back after a restart, so answering a guard question from the page keeps working.

## [0.19.0] - 2026-10-16

### Added
- `/swb scope session|project`: sessions of a project can keep their own workbench (contract, pins, guard profile, team settings, evidence, changed files, call history) and their own live view (a feed, a process note and a tab per session in `.claude/smartworkbench-live/`), each new session starting from a one-time copy of the project's workbench. On by default (a project can choose `/swb scope project` to keep sharing); a new session starts from the copy most recently saved by another session of the project; the live hub is version 2 and still serves sessions that share the project feed.
- `/swb ledger export-wiki <path>`: the recorded sessions as pages of the llm-wiki (`content/qa-log/<project>/`, its front matter and `[[links]]`, a regenerated Korean block and a `## Notes` that survives), after a preview and a question, files only and no git in the wiki. `"ledger": { "wiki": "off" }` in the guard file forbids it.
- Ledger sharing: `/swb ledger publish` writes a masked summary of a session (never tool input or output) to the repository's `swb-ledger` branch with git plumbing and a temporary index, after a preview and a question; `fetch`, `search` and `forget` complete it, `/swb why` reads teammates' sessions too, and each published session gets a generated note whose human-written `## Notes` survive regeneration. A guard file can forbid it with `"ledger": { "share": "off" }`.

### Security
- Text from shared ledger sessions is cleaned (terminal escapes, invisible and direction characters), its markup made inert, order-like lines marked, and shown in a data frame by `/swb why` and `/swb ledger search`; shared events are checked field by field when read.

## [0.18.0] - 2026-10-14

### Added
- Decision ledger (off until `/swb ledger on`): prompts, answers, tool calls, guard decisions, edits and observed commits are kept as JSON lines inside the git directory, and `/swb why <file[:line]|commit>` shows the turn behind a change through `git blame`. Local only; sharing between people, search and notes come later.

### Fixed
- The side panel's prompt rows no longer squeeze the prompt text to one letter per line.

### Changed
- The README opens with a short overview naming team mode and live monitoring.

## [0.17.1] - 2026-10-14

### Fixed
- The timeline's input and output tabs were empty for ordinary tool calls: the feed now carries each call's input and result text (secrets masked, cut at 2000 characters, none for a call that touches a secrets file, none with `--no-prompts`).

## [0.17.0] - 2026-10-13

### Fixed
- Project files read or written through the engine (guard file, audit log, pins, share and handoff files) and the `git`/`gh` calls are given from the project root too, since relative paths and commands follow the shell's directory.
- Everything the mod keeps or reads by project (the live feed and its process note, the task state, the guard file, the handoff and share files, the live server's folder) used the session's current directory, which follows a shell `cd`. After a command like `cd assets/x && ...` the live feed, prompts, turns and calls were silently not written until the shell came back, and the task contract looked empty. They now use the project root.

### Added
- Guard sensitivity: `/swb guard high|medium|low|off` (and the panel selector; turning it off asks once). `off` lets every call through except what a project rule asked for, changes to the guard file (still asked) and the pause switch; a guard file, a template or a shared task can never set `off`, and a guard file can only raise the level.
- A Codex call that keeps the script path in a variable (`C=.../codex-companion.mjs; node "$C" task ...`) is shown as a Codex run in the live view and counted like the plain form (the guard's decision for it is unchanged).
- One live view for many sessions: sessions on the same port are tabs of one page (project name, badges for new events and for calls waiting on you, ended sessions greyed with a close button, `#s=<session>` in the address). A hub process of its own, started detached by the first session, serves them and ends about 30 s after the last one leaves; sessions register in `~/.claude/smartworkbench-live/<port>/`. Without a port, a port held by another program is skipped (up to 20 further). The hub reads only each project's own feed, never through a link, and ignores registrations that break its rules.
- The live page keeps what it shows when the event stream reconnects until the server's replay arrives (no blank flash), and its "server read N lines, page has M" warning now says what to do.
- The live page keeps what it shows when the event stream reconnects until the server's replay arrives (no blank flash), and its "server read N lines, page has M" warning now says what to do.
- The live server's feed reading is shared code that opens a feed without following links, caps the replay buffer by bytes as well as by lines, and empties it through the opened handle.

### Security
- A project guard file can only tighten the guard: the stricter of its profile and yours applies, protected checks (secret reads, Codex, remote scripts, MCP deploys) cannot be allowed by a rule, and a rule that asks is still asked under the permissive profile.
- Quoted or escaped flags and words (`rm "-rf"`, `'git' push`, `git -C "a b" push -f`) are read as the shell reads them; scripts piped into a path, `sudo -u` or a bare interpreter are asked; Codex rules hold when `node` has options; `Grep` and `Glob` that reach secrets files are asked; more key and credential files count as secrets; Windows paths and upper-case guard file names are matched.
- "Allow for session" is keyed by category, has no key for a command with a hidden second command (`&`, `$(...)`, backticks), and covers a secrets read only by its whole command.
- Pins must be project paths that are not secrets files, whether typed, from a template or from a shared file; a shared task arrives unlocked and is rebuilt from its known fields.
- A feed that is a link, or a second live view for one project, is refused; the feed is written only while the server's process note is beside it.
- Tokens given as the next word of a flag are masked in the feed and in the audit log; `/swb export` and `/swb share` mask secrets, stay inside the project and never overwrite a named file.

### Fixed
- The mod's own files (the live feed, the audit log) no longer count as work in an infinite loop; no unasked Codex review runs inside a loop; `requireContract` lets the `/swb` commands through; a failed store write cannot let an asked call run; a failure in the records after a call cannot run it twice; subagent calls get no repeat-error nudge; a background advisor opens the design and final-check gates only when its run ends.
- A failing check is no longer hidden by a later passing one of another kind; format-only and no-test runs are not checks; a diff line that is a deleted `-- x` or an added `++ x` is not read as a file header; quoted (non-ASCII) paths in `git diff` are read; snapshots keep only the pinned range; `/swb new`, `load` and `pickup` ask whenever any part of a task exists; open proposals are cleared with the task; `/swb clear` keeps team settings.
- Live feed: a half-written Korean character is no longer damaged (the feed is read as bytes), lines that are not JSON are dropped and counted, a replaced file is read from its start, one look is capped, and a failed write stretch is reported every time.
- Live page: keyboard focus survives redraws, calls cut short by an abort or a new prompt stop waiting, the newest calls of a long turn are drawn first, the page rebuilds without announcing everything as new, and labels follow the language.

## [0.16.1] - 2026-10-13

### Added
- Live view: the server answers `/info` (project, feed path, start time, lines read) and the page shows the project beside the session and warns when the server read many more lines than the page received.

### Fixed
- Live view: calls that follow a finished turn with no new prompt (a background agent finished, a hook resumed the session) start a resumed turn instead of piling into the old one, and a turn with too many calls draws the newest ones with the earlier ones behind a button, so recent advisor and subagent calls are no longer hidden at the far end of a long turn.
- Live view: a failure while reading an event or drawing a view is shown in the status bar and logged to the console instead of being swallowed.

## [0.16.0] - 2026-10-13

### Changed
- Live view rewritten as a monitoring tool: a status bar and six tiles (calls per minute, latency p50 · p95, blocks + errors, asks waiting, context, tokens), a Timeline of turns with nested calls, duration bars, search, an overview strip, a critical path and folded repeats, a Guard tab, an Agents tab, light and dark themes, keyboard shortcuts with a help dialog, addresses that select a call, and screen reader announcements. The Flow picture is kept as a tab; the Log tab is replaced by the Timeline and the Guard tab.

## [0.15.0] - 2026-10-13

### Added
- Live feed: what a subagent answered is recorded on the end of the Agent call that ran it and listed with the prompts per box and link. `--no-prompts` drops these results.
- Live view: `Workflow` calls are shown with the name and description their script states and the script as input; the end of a call is marked as started in the background.

### Changed
- Team tab: the model lists show the version each alias usually stands for (`opus (claude-opus-5-5)`); the hint is a fixed table, since Claude Code decides what an alias resolves to.
- README: command entries for `/swb live`, `/swb loop` and `/swb team codex`, a reference section (environment variables, files written, troubleshooting) and a detailed `SWB_LIVE_HOSTS` section.

## [0.14.0] - 2026-10-12

### Added
- Live view: context gauge with history, tokens per model, and the prompts that crossed each box or link, readable whole.
- Live feed: prompt text up to 2000 characters with secrets masked, Agent briefs and Codex task text, context and tokens on the turn line; `/swb live --no-prompts`.
- Live feed: a write failure is reported once (toast and `/swb live`), `feed.recovered` is written when writes work again, and the page shows when the last event came.
- Infinite loops count a change of the git working tree as work (git's changed paths plus each one's size and modification time), so shell-only edits no longer end the loop.
- Codex image runs: `git status` is compared before and after, and a change outside the picture paths is warned about (never reverted).
- `/swb live` names the server process beside the feed, so a running view can be told from a leftover feed; a second view over a running one is refused.
- Live page: links are keyboard focusable; a stop or prompt that ends a loop travels over drawn links.

### Changed
- Codex detection reads the plugin list from `CLAUDE_CONFIG_DIR` when it is set.
- The advisor gets 35 turns and the explorer 25; both are told to answer before they run out.

### Fixed
- Masking covers every text the feed carries, JSON-quoted names, PGP blocks and more token formats; only the first 8000 characters of a prompt are scanned.

### Security
- The host in the live view's process note is restricted to a plain name, and values handed to `node -e` follow `--`, so a project file cannot pass Node an option.

## [0.13.0] - 2026-10-12

### Added
- Live server: keep-alive comments every 15 s and no-buffering headers, so a reverse proxy neither holds nor closes the stream.
- Live feed: appends through Node when `tee` is missing or fails (Windows).

### Changed
- Dot segments (`a/../b`) are folded out of paths before the guard, project rules and team gates see them.
- Repeated-failure keys use the script and the wrapped command; interrupted runs are ignored in failure counts.
- `sudo`, `env`, `exec` and `time` flags are parsed like `timeout` and `nice` when naming a command.
- The live feed is emptied in place past 8 MB.

### Fixed
- A stopped loop stays stopped; a loop set before pass 1 is cancelled by Esc.
- Real loop and design limits are stated in the prompts.

## [0.12.0] - 2026-10-11

### Added
- Live page: links drawn as an SVG overlay with packets moving along them, per-link counts, an `ask` that waits at the guard.
- Detail drawer, tooltips, pause and resume, replay of the last 20/50/200 events, speed and motion controls, outcome filters.
- Team mode and Codex: `/swb team codex on|off|check|review|rescue`, a Team tab section, consent before any data goes to OpenAI, cross-review before the final check, image generation without a switch in a narrow form.
- Guard: asks before Codex reviews and tasks, always asks for `--write` and `transfer`, and offers no "Allow for session" for them.

### Fixed
- Session-allowed calls are shown as `allow`; an answered ask is counted even without animation; bad feed lines are skipped.

## [0.11.1] - 2026-10-11

### Changed
- Guard: quote masking only for fixed message and search command shapes; fail closed when quoting cannot be trusted; `mkfs` blocked for any target; wrapped and split forms of destructive commands are read.
- Evidence: a check counts only as the command word of a segment; negated, background, `||` and blamed-on-earlier results are unknown.
- Live view: extra `Host` names come only from `SWB_LIVE_HOSTS`, with no built-in domain.

## [0.11.0] - 2026-10-10

### Added
- `/swb live`: a live web view of the request flow (prompts, tool calls, guard decisions, subagents, holds, loop passes, turns) over SSE, with an English/Korean toggle.

### Security
- The page is served with a content security policy, listens on `127.0.0.1` only, and builds every row with `textContent`.

## [0.10.2] - 2026-10-10

### Fixed
- Guard asks only for real `.env` reads and deploy commands.

## [0.10.1] - 2026-10-10

### Fixed
- Loop: Esc ends a loop, the final check runs per pass, and the idle count includes every edit.

## [0.10.0] - 2026-10-10

### Added
- `/swb loop <count|inf> <item>[; <item>...]`: repeat a task, with or without team mode; `inf` ends after 3 passes with no file change.
- Design-first team mode: the advisor produces a `DESIGN` before a big edit, and plans are reviewed before `ExitPlanMode`.

## 0.2.0 to 0.9 (2026-10-07 to 2026-10-09)

Not itemised per version.

### Added
- Team mode: Sonnet builds, Haiku explores, Opus designs and reviews; a Team tab to set each role's model and effort.
- Contract proposals, failed-row actions, the turn result band, goal drafts and `requireContract`.
- Project guard file with team templates, audit log, CI and issue links, MCP tool groups, cross-session sharing.
- "Allow for session" on guard questions.
- Observed file classification and diff-to-evidence links.
- Templates, context sets, line-range and snapshot pins, tool row badges and handoff export.
- Marketplace manifest, install instructions, sample project and permissions document.

## Initial release - 2026-10-07

- The panel with Intent, Context, Run and Evidence tabs, the guard profiles, and the locked contract added to every prompt (P0).

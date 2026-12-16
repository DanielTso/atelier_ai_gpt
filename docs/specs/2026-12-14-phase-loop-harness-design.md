# Phase loop harness — design

**Status:** approved by the owner (2026-12-14). Brainstormed with the owner on 2026-11-26 → 2026-12-14.

## Intent

The owner wants Claude Code to carry one whole phase of an implementation plan to completion without them having to interact — no "continue", no status check-ins, no re-arming after a restart beyond a single message. Today the plan-execution process (task briefs, independent review, fix loops, ledger) is sound, but a session's turns end while work is still owed, check-ins interrupt, and a session restart killed a running review and test run mid-phase.

**Scope of autonomy (owner's words):** "finish a whole phase and stop before push or prod."

## Goals

1. `/loop /run-phase <plan> <phase>` runs every task of one plan phase — implement, independent review, fix loop — then the phase gate, then the docs/ledger close-out, all committed locally on `master`.
2. It stops itself, and notifies the owner (push notification), when the phase is done or when it hits a hard stop.
3. The owner's stop points are enforced by code, not only by prompt: no push, no production database, no deploy, no secrets, no governance-doc edits.
4. A session restart or context compaction loses no work: the next session knows a run is in progress and resumes from the ledger.

## Non-goals

- Running anywhere but this PC (no cloud routine, no CI runner, no headless `claude -p` service).
- Chaining phases. One run = one phase; the owner starts the next.
- Opening pull requests, pushing branches, releasing, tagging, migrating, deploying — all stay owner-triggered (the owner's "push = full release sequence" rule is untouched).
- Replacing the `superpowers:subagent-driven-development` process. The harness drives it; it does not re-implement it.

## Anti-goals (would make this a failure even if it "works")

- Any push, deploy, production DB connection or `.env.local` read during a run.
- Silently skipping a task review, the phase gate, or a fix-loop round to finish faster.
- Editing `docs/MODEL_ROUTING.md`, anything under `docs/specs/`, any `SKILL.md` outside the harness, or the plan's scope — the owner's standing ask-first list.
- Spinning: a run that keeps waking with nothing changing, or retries a blocked action.

## Constraints

- Windows 11; Claude Code desktop/VS Code session left open on this PC. Shells: Git Bash and PowerShell. Hook scripts must run there.
- Vitest must run from an uppercase `C:\dev\atelier_ai_gpt` cwd; `--maxWorkers=4`; gate builds are cold (`rm -rf .next`). `tests/hooks/page-message-actions.test.tsx` is a known load-flake (see `docs/handoffs/SESSION_HANDOFF_2026-11-20.md`).
- Auto mode is the owner's default permission mode (user settings).
- Subagent models follow `docs/MODEL_ROUTING.md`; every dispatch names its model. Controller session runs Opus.
- `.claude/` and `.superpowers/` are gitignored as whole directories (`.gitignore` lines `.claude/`, `.superpowers/`).
- Plan format: phases are `## Phase <L> — …`, tasks `### Task <L><n>: …` (e.g. `docs/plans/2026-11-12-audit-remediation.md`). The SDD scripts (`sdd-workspace`, `task-brief`, `review-package`) already handle these IDs and keep the per-plan ledger at `.superpowers/sdd/<plan-basename>/progress.md`.
- Built-in tools the harness relies on: the `/loop` skill in dynamic mode (`ScheduleWakeup`; subagent completions wake the session automatically), `PushNotification`, the `Agent` tool.

## Approaches considered

1. **`/loop` + a `run-phase` skill + two small hooks** — the loop paces itself on the ledger; a guard hook enforces stop points; a session-start hook flags an unfinished run. *Picked by the owner.* Reuses the process that carried Phase R end to end; the only new parts are small and testable.
2. **A deterministic workflow script** (Workflow tool). Predictable, but judgment (rulings, fix-loop escalation, phase review) scripts badly, and a resumed workflow only survives within the same session — a restart loses it.
3. **A Stop hook that refuses to let the session end while work is owed.** No timer needed, but a hook that cannot tell "done" from "genuinely blocked" can spin forever; needs iteration caps and a kill switch. Most fragile.

## Design

### Components

| Piece | Path (committed) | Role |
|---|---|---|
| `run-phase` skill | `.claude/skills/run-phase/SKILL.md` | The loop body. User-invocable only (`disable-model-invocation: true`). |
| `gate` skill | `.claude/skills/gate/SKILL.md` | Runs the repo verification gate exactly, with the flake rule. Invocable by user and model. |
| `task-reviewer` agent | `.claude/agents/task-reviewer.md` | Task/phase reviewer. `model: opus`; tools Read, Grep, Glob, Bash (no Edit/Write). |
| `gate-runner` agent | `.claude/agents/gate-runner.md` | Runs the `gate` skill and returns counts + failures only. `model: sonnet`. |
| Guard hook | `.claude/hooks/run-guard.mjs` | PreToolUse on Bash. Blocks stop-point commands **only while a run is active**. |
| Resume hook | `.claude/hooks/run-resume.mjs` | SessionStart (startup, resume, compact). Injects one line when a run is unfinished. |
| Hook registration | `.claude/settings.json` | Project settings registering the two hooks. |
| Run marker | `.superpowers/sdd/run-phase.json` (gitignored) | `{ plan, phase, ledger, startedAt, status: "running" \| "done" \| "stopped", stopReason? }`. Single source of "a run is active". |

Committing these requires narrowing the ignore: replace `.claude/` with `.claude/*` and add `!.claude/skills/`, `!.claude/agents/`, `!.claude/hooks/`, `!.claude/settings.json` (a directory-level ignore cannot be re-included). `.claude/settings.local.json`, `.claude/worktrees/` and the existing clerk skills stay ignored — the clerk skills by an explicit `.claude/skills/clerk*/` line.

### The run (`run-phase`)

1. **Start.** Validate the plan path and phase letter; refuse if a marker already says `running` for a different plan/phase. Refuse if tracked files have uncommitted changes; untracked files are allowed and listed in the ledger as pre-existing. Write the marker (`running`). Read the ledger (create it if absent, per the SDD skill; a ledger whose header scopes it to an earlier phase gets a new `## Phase <L> run` section rather than a new file). Record `BASE`.
2. **Each wake-up** (a subagent finishing, or the fallback timer): read the ledger and `git log`, decide the single next step, do it, ledger it, then end the turn with a `ScheduleWakeup` long fallback (1200–1800 s) — never poll short. Steps, in order: dispatch next task's implementer → its review → fix rounds (SDD fix-loop rules, 5-round cap, breaker rulings ledgered) → next task … → phase gate via `gate-runner` → phase-level review via `task-reviewer` (cross-task seams; the Phase R pattern) → one fix wave if needed → docs close-out (CHANGELOG `Unreleased`, plan progress, handoff).
3. **Finish.** Marker → `done`; `PushNotification` ("Phase D done — N commits, gate X files / Y tests, K rulings and P parked steps to read"); stop the loop (`ScheduleWakeup stop`). The final message lists every `Ruling:` line and every `Parked:` line from the ledger. The SDD skill's own finish step (delete the workspace, invoke `finishing-a-development-branch`) is **not** run — the ledger stays for the owner.
4. **Parked steps (owner decision, 2026-12-14).** When a task needs an ask-first edit — `docs/MODEL_ROUTING.md`, anything under `docs/specs/` (including moves out of it), a `SKILL.md` outside the harness, or the plan's scope — the run does not make it and does not stop. It ledgers `Parked: <task> — <the exact edit needed> — <why>`, completes the rest of that task and the phase, and lists parked steps in the finish report and notification for the owner to approve. A later run (or the owner) applies approved parked steps. First known case: Phase D task D3 (routing-doc links, spec archive moves).
5. **Hard stop** — marker → `stopped` with `stopReason`, notify, stop the loop — on exactly these:
   - the guard hook blocked an action the phase cannot complete without (a blocked ask-first edit is parked instead, step 4);
   - the plan is broken so every path forward is a guess (SDD's own stop rule);
   - the phase gate still fails after the fix wave;
   - **no progress:** three consecutive wake-ups with no new commit and no new ledger line, counted only while no subagent is running.
   Everything else is a ruling: decided, ledgered (`Ruling: … — why — cost if wrong`), and carried on.
6. **Unfinished work after a restart.** Never discarded. If the tree has uncommitted tracked changes when a run resumes, they belong to the interrupted task: the next implementer dispatch for that task is told to inspect them (`git diff`) and continue from them, and the ledger records `run: resumed with partial work in <files>`.

Routing: implementers and reviewers per `docs/MODEL_ROUTING.md`; reviews go through `task-reviewer`, gates through `gate-runner`; every dispatch passes `model:` explicitly even when the agent file sets one.

### Guard hook (`run-guard.mjs`)

Reads the PreToolUse JSON from stdin. If no marker or marker status ≠ `running`: exit 0 (interactive sessions behave exactly as today). Otherwise, if the Bash command matches a blocked pattern, print the reason to stderr and exit 2 (Claude Code blocks the call and shows the reason to the model). Blocked while running:

- `git push` (any form); `gh pr create|merge`, `gh release`; `git tag`
- `drizzle-kit push|migrate`
- `vercel` deploy-type commands (`--prod`, `deploy`, `redeploy`, `promote`, `env pull`, `dev`)
- `npm run dev`, `next dev`
- `prettier --write`
- any command referencing `.env.local` or `--env-file`

Patterns are matched on the whole command string, including inside `&&`/`;` chains and `bash -c`/`powershell -Command` wrappers. The PowerShell tool is guarded too.

File tools are guarded by path while running (matcher `Bash|PowerShell|Edit|Write|Read|Grep|NotebookEdit`; the path comes from `tool_input.file_path` / `path`):
- **Edit, Write, NotebookEdit** on `docs/MODEL_ROUTING.md`, `docs/specs/**`, any `SKILL.md` outside `.claude/skills/run-phase/` and `.claude/skills/gate/`, or the plan file being run → blocked with the reason "ask-first edit — park it" (the run then parks the step, per step 4). During a run, progress is recorded in the ledger, the CHANGELOG and the handoff; the plan file itself is not edited (its progress section is updated by the owner-approved close-out after the run).
- **Read, Grep** of `.env.local` (or any `.env*.local`) → blocked.
- Shell commands that move, delete or rewrite paths under `docs/specs/` or `docs/MODEL_ROUTING.md` (`git mv`, `mv`, `rm`, `sed -i`, redirects) → blocked the same way.

**Production credentials and the build.** The rule is: no agent opens, prints or passes `.env.local`, and no command connects to the production database. `next build` loading `.env.local` on its own during the gate is allowed, exactly as every gate has run so far; the build does not query the database.

### Resume hook (`run-resume.mjs`)

On SessionStart, if the marker says `running`, emit additional context: "A phase run is unfinished: plan `<plan>`, phase `<L>`, ledger `<path>`. Resume it with `/loop /run-phase <plan> <L>` — read the ledger first." Otherwise emit nothing. A restarted session still needs one owner message to act on it (a hook cannot start a turn); that message can be just "resume".

### `gate` skill

From PowerShell with `Set-Location 'C:\dev\atelier_ai_gpt'`: `npm run typecheck` (0 errors) → `npm run lint` (0 errors; record the warning count) → remove `.next` → `npm run build` → `npx vitest run --maxWorkers=4` with output captured to a file. On test failures limited to `tests/hooks/page-message-actions.test.tsx`, rerun that file alone at `--maxWorkers=2` once; if it passes, report "flake" with both results, otherwise report a real failure. Output: one block — each step's exit, error/warning counts, files/tests passed/failed, and the failure messages (not full logs).

## Decided with the owner

- Runs on this PC in an open session (option chosen over cloud).
- Approach 1 (`/loop` + skill + hooks).
- Autonomy boundary: a whole phase, stopping before push or prod.
- Ask-first edits are parked and the phase continues; parked steps are listed at the end for approval (not a hard stop, not pre-approved at start).

## Calls made by the designer (owner may override)

- The guard also covers Edit/Write/Read/Grep by path (governance docs, `.env*.local`), not just shell commands, so "enforced by code" holds for every tool.
- `next build` may load `.env.local` during the gate (status quo); the agent never reads or prints it.
- A run starts only on a clean tracked tree; interrupted partial work is continued by the next implementer, never discarded.
- `run-phase` keeps `disable-model-invocation: true`. The first dry run must confirm that each `/loop` wake-up still invokes it as a slash command; if it does not, drop the flag and have the skill refuse to start without a plan path and phase argument plus no conflicting marker.

- Guard is active only while a run marker says `running`, so normal interactive work (including owner-requested pushes) is unaffected.
- Push notification at phase end and on every hard stop.
- One phase per run; the "no progress" stop at three idle wake-ups.
- Harness files committed to the repo via narrowed `.gitignore` exceptions, not kept machine-local, so they are reviewed and versioned like code.
- Phase-level review and one fix wave are part of every run (they caught the only interaction bug in Phase R).

## Left to the builder

- Exact regexes and their unit tests (each blocked pattern, each allowed near-miss such as `git push --dry-run` being blocked too and `git status` allowed, wrapped forms).
- Hook script tests location and runner (plain Node test or Vitest under `tests/unit/harness/`).
- Notification wording; ledger line formats for the run's own events (`run: start`, `run: wake — <step>`, `run: stop — <reason>`).
- How `run-phase` reads the SDD skill's references (load the skill vs. cite its files).

## Verification

- Hook unit tests: guard blocks every listed pattern while running, allows them with no marker; resume emits context only for `running`.
- A dry run on a throwaway two-task phase in a scratch plan: completes unattended, commits locally, notifies, marker `done`, and every wake-up after the first re-entered `run-phase` (confirms the `/loop` + `disable-model-invocation` question). A second dry run where a task needs `git push` ends `stopped` with the guard's reason; a third where a task needs a `docs/MODEL_ROUTING.md` edit ends `done` with one `Parked:` line.
- Restart test: kill the session mid-run; the next session's start shows the resume line; "resume" continues from the ledger without redoing completed tasks.
- First real use: Phase D of `docs/plans/2026-11-12-audit-remediation.md` — expected to finish `done` with D3's routing-doc links and spec moves parked.

## Amendments after the fact check (2026-12-14, pending owner approval with the plan)

Checked against the Claude Code docs (hooks, skills, sub-agents, scheduled tasks) and the two installed security plugins. Where an amendment conflicts with the text above, the amendment wins.

1. **`run-phase` must be model-invocable.** The docs state that a scheduled `/loop` fire only runs skills Claude may invoke on its own; a `disable-model-invocation: true` skill arrives as plain text and does not run. So the flag is dropped (the fallback already allowed above). Safeguards instead: the skill's description says it runs only when the user types `/run-phase` or `/loop /run-phase`; the skill refuses to start without a plan path and a phase; and a start goes through the marker CLI, which refuses a conflicting run.
2. **Marker CLI.** The marker is written only by `node .claude/hooks/run-marker.mjs start <plan> <phase> | done | stop "<reason>" | status` (atomic write, validated input), never by hand. While a run is active the guard also blocks: any tool call that names `run-phase.json`; `run-marker.mjs` when called from a subagent (hook input carries `agent_id`); and Edit/Write to `.claude/hooks/**`, `.claude/settings.json` or `.claude/settings.local.json`. A subagent therefore cannot end the run or switch the guard off. A marker file that exists but cannot be parsed counts as a run in progress (fail closed), and the block reason says how to clear it.
3. **`vercel` is blocked except read-only commands** (`ls`, `list`, `inspect`, `logs`, `whoami`, `--version`), because a bare `vercel` deploys.
4. **The run commits to the current branch** (normally `master`), so an acceptance run can use a scratch branch.
5. **Hook wiring.** Hooks are registered in exec form — `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/hooks/<file>.mjs"]` — which needs no shell on Windows. Project hooks run only in a trusted folder; settings edits are normally picked up by the file watcher, but acceptance starts from a fresh session.
6. **Background security reviews are inputs to the run, not interruptions.** The installed `security-guidance` plugin reviews every `git commit` (an agentic review plus a scan for live keys) and the working diff at the end of a turn, and wakes the session when it finds something. During a run each finding is triaged like a review finding: real → the task's fix loop, or the phase fix wave if the task is closed; not real → a ledger line `Security: dismissed — <finding> — <reason>`. Such a wake-up is never ignored and counts as progress once it is ledgered. The plugin's defaults are left as they are.
7. **No automatic `claude-security` scan.** A change scan is a multi-agent job with its own time and token cost and its own confirmation step. The run does not start one; the finish report recommends `/claude-security scan my branch at medium` as an owner step before a push. The `claude-security` plugin's own hooks only constrain its own agents and do not conflict with the guard.
8. **Notifications.** `PushNotification` raises a desktop notification from a local session; a phone push additionally needs Remote Control active and push enabled in `/config`. That setup is the owner's.

## Amendments after the task and whole-branch reviews (2026-12-14, for owner review)

These record what the reviews changed. Where an item conflicts with earlier text, including the first amendments, this section wins.

9. **More stop points and secret rules.** Blocked while a run is active, in addition to the list above: Playwright test runs and `npm run test:e2e` / `test:e2e:ui` / `test:all` (Playwright starts `npm run dev`, which loads the production env file); recursive shell searches — `grep -r`, `findstr /s`, `Select-String` with `-Recurse`, `rg --no-ignore` — because they would print `.env.local` (the Grep tool skips ignored files and is the replacement); `pnpm|yarn|bun dev`; Vercel's `vc` alias; encoded PowerShell commands. `gh release` is blocked for `create|edit|delete|upload` only.
10. **The run's own controls.** Also blocked for every caller while a run is active: deleting the marker's directory (a mutating command naming `.superpowers` or `.superpowers/sdd`, `git clean -x`, `git stash -u/-a`); edits to `.claude/skills/run-phase/**`, `.claude/skills/gate/**` and `.claude/agents/**`; any subagent command naming `.claude/hooks`. The main session's exact-form `node .claude/hooks/run-marker.mjs done|stop "<reason>"|status|clear` is always allowed. `clear` refuses a `running` marker (end the run with `stop` first); `start` refuses a phase whose marker already says `done` or `stopped` (clear it to run again). An internal error in the guard while a run is active blocks the call (fail closed).
11. **Ledger writes go through the Edit or Write tool.** A shell command whose text names a protected path or a blocked command is itself blocked, so the run and its subagents never append to the ledger with a shell heredoc. The guard's three reason texts say so; their exact wording is in the plan (Task 2).
12. **Commit messages may name protected paths.** An email in angle brackets (the `Co-Authored-By` trailer) is not treated as a redirect.
13. **Models.** The phase-level review inside a run is Opus. Fable stays reserved for the whole-branch review before a release, which a run never performs.
14. **Liveness, restart and stalls.** A dispatch in flight is checked in this order: a finished report is a result; `ListAgents` shows it running → wait; interrupted → resume it with `SendMessage`; not listed or the resume fails → lost, and a fresh implementer continues from the partial work. The session-start line appears after a compaction too and is not evidence that a subagent died. A subagent that shows no visible progress across three waits triggers one notification; the run keeps waiting. A run never stops or finishes while a dispatch is in flight. Progress for the no-progress stop means a new commit or a ledger line other than `run: wake`, `run: waiting` and `run: idle`.
15. **Hook matcher.** `Bash|PowerShell|Edit|Write|MultiEdit|Read|Grep|NotebookEdit`.
16. **Superseded lines above:** the two mentions of `disable-model-invocation: true`; "PreToolUse on Bash" (seven tools, then eight); the close-out's "plan progress" (the plan file is never edited during a run); the resume hook's wording (see the plan, Task 3) and its second line for an unreadable marker; the marker CLI's verb list (it also has `clear`).

**Known limits, accepted.** The guard matches command text. It does not catch deliberate evasion: shell aliases and variables, `eval`, a script written and then run, direct API calls (`gh api`, `curl`), file writes from Python or Node one-liners, 8.3 short names, symlinks, `rm -rf .` at the project root, or tools from MCP servers that write files. Work-discarding git commands (`git reset --hard`, `git checkout -- .`) are forbidden by the skill's text only.

# Phase Loop Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let `/loop /run-phase <plan> <phase>` carry one plan phase to completion unattended on this PC — every task implemented and reviewed, the gate run, everything committed locally — and stop before any push, production or ask-first action.

**Architecture:** A run marker file says "a run is active". A PreToolUse guard hook enforces the stop points in code while the marker says `running`; a SessionStart hook flags an unfinished run after a restart. A `run-phase` skill is the loop body (it drives the existing subagent-driven-development process and paces itself with `ScheduleWakeup`); a `gate` skill and two subagent definitions keep reviews read-only and gate logs out of the main context.

**Tech Stack:** Node ESM scripts (`.mjs`, built-ins only), Claude Code hooks / skills / subagent files, Vitest for the hook tests.

**Spec:** `docs/specs/2026-12-14-phase-loop-harness-design.md` — including its "Amendments after the fact check" section, which wins where it conflicts with the text above it.

**After the reviews (2026-12-14):** Tasks 1–5 are built and reviewed. Review rounds changed details of Tasks 4 and 5 after their text below was written (the gate's output capture on Windows PowerShell 5.1; the run-phase skill's start, liveness, stalled-notice and stop/finish rules). For those two tasks the committed files and the spec's amendments 9–16 are authoritative; Tasks 1–3 and 6 below were updated in place.

## Global Constraints

- Work on local `master`; one commit per task; Conventional Commits 1.0 (imperative lowercase, no trailing period); stage named paths only; **never push**.
- Never run `prettier`. New `.mjs` and `.ts` files are single-quote, no-semicolon, 2-space indent.
- Hook scripts use Node built-ins only (no new dependencies) and must run on Node 22 (CI) and Node 24 (local).
- Path handling in the hooks is **string-based** (replace `\` with `/`, compare case-insensitively), not `path.win32`, so the tests behave the same on Linux CI and on Windows.
- Tests live under `tests/unit/harness/` and run with Vitest from PowerShell: `Set-Location 'C:\dev\atelier_ai_gpt'; npx vitest run tests/unit/harness --maxWorkers=4`. They use temp directories (`fs.mkdtempSync`) and never touch the real marker.
- Task gate: `npm run typecheck` (0 errors) → `npm run lint` (0 errors; ESLint lints `.claude/hooks/**`) → the task's tests.
- Never run `npm run dev`; never run anything that reads `.env.local` or connects to the database, a provider or Vercel.
- Do not edit `docs/MODEL_ROUTING.md`, anything under `docs/specs/`, or any `SKILL.md` outside `.claude/skills/run-phase/` and `.claude/skills/gate/`.
- The run marker path is exactly `.superpowers/sdd/run-phase.json` (relative to the project root).
- Subagent models follow `docs/MODEL_ROUTING.md`; each task names its tier.

## Review Focus

1. **A blocked phrase inside a harmless command** — a commit message containing "git push", or a shell `grep` for the text `.env.local`. It is blocked (whole-string matching is the spec), and the reason must tell the agent how to proceed. → Task 2 test `reason-says-how-to-proceed`.
2. **Windows path spellings** — `C:\dev\repo\docs\specs\x.md`, `c:/dev/repo/docs/specs/x.md`, a relative path, and a look-alike outside the project (`C:\other\docs\specs\x.md`, not blocked). → Task 2 test `path-forms`.
3. **A corrupt or half-written marker** (a crash mid-write) — the guard fails closed with a clear fix instruction, the resume hook reports it, and the CLI writes atomically. → Task 1 `atomic-write`, Task 2 `corrupt-marker-fails-closed`, Task 3 `corrupt-marker-reported`.
4. **A subagent switching the guard off** — calling `run-marker.mjs done`, editing the marker, a hook file or the settings file. → Task 2 test `self-protection`.
5. **Malformed hook input** — empty stdin, invalid JSON, an unknown tool: the hook exits 0 silently and never breaks a session. → Task 2 test `bad-input-is-ignored`.

---

### Task 1: Ignore rules and the run marker CLI

Model: implementer **Sonnet**; review Sonnet.

**Files:**
- Modify: `.gitignore` (the `.claude/` line)
- Create: `.claude/hooks/lib/marker.mjs`, `.claude/hooks/run-marker.mjs`
- Test: `tests/unit/harness/run-marker.test.ts`

**Interfaces:**
- Produces (`marker.mjs`):
  - `export const MARKER_REL = '.superpowers/sdd/run-phase.json'`
  - `export function markerPath(projectDir: string): string`
  - `export function readMarker(projectDir: string): { state: 'none' } | { state: 'corrupt' } | { state: 'ok', marker: Marker }` where `Marker = { plan: string, phase: string, ledger: string, startedAt: string, status: 'running' | 'done' | 'stopped', stopReason?: string }`. A file that is missing → `none`; unparseable JSON or a missing/invalid `status` → `corrupt`.
  - `export function writeMarker(projectDir: string, marker: Marker): void` — writes a temp file in the same directory, then renames it over the target; creates the directory if needed.
  - `export function isRunActive(projectDir: string): boolean` — `true` for `ok` + `running` **and** for `corrupt`.
- Produces (`run-marker.mjs`, CLI; project dir = `process.env.CLAUDE_PROJECT_DIR || process.cwd()`):
  - `start <plan> <phase>` — exit 0 and print the marker JSON. Exit 1 with a one-line reason on stderr when: the plan file does not exist; the plan has no line matching `^## Phase <phase>\b`; a marker is `running` for a different plan or phase (same plan + phase is a resume: exit 0, marker unchanged); the marker is `done` or `stopped` for the SAME plan and phase (an ended phase is not restarted — clear the marker first; a different plan or phase starts and overwrites it; added in the fix wave); tracked files have uncommitted changes (`git status --porcelain --untracked-files=no` prints anything) **and** no marker is `running`; the marker is `corrupt`. `ledger` is `.superpowers/sdd/<plan basename without .md>/progress.md`; `startedAt` is an ISO timestamp.
  - `done` — sets `status: 'done'`. `stop "<reason>"` — sets `status: 'stopped'` and `stopReason`. Both exit 1 when no marker is `running`.
  - `status` — prints `none`, `corrupt`, or the marker JSON; always exit 0.
  - `clear` — deletes the marker file (the documented fix for a corrupt marker); exit 0. Exit 1 when the marker is `running` (end the run with `stop` first; added in the fix wave).

- [ ] **Step 1: Narrow the ignore rules.** In `.gitignore` replace the line `.claude/` with:

```gitignore
.claude/*
!.claude/skills/
.claude/skills/clerk*/
!.claude/agents/
!.claude/hooks/
!.claude/settings.json
```

Verify: `git check-ignore -q .claude/settings.local.json` and `git check-ignore -q .claude/skills/clerk/SKILL.md` and `git check-ignore -q .claude/worktrees/x` exit 0; `git check-ignore -q .claude/hooks/x.mjs`, `.claude/skills/gate/SKILL.md`, `.claude/agents/x.md`, `.claude/settings.json` exit 1. `git status --short` shows no previously ignored file as untracked.

- [ ] **Step 2: Write the failing tests** in `tests/unit/harness/run-marker.test.ts`. Each test makes a temp dir, runs `git init` in it (commits use `git -c user.name=t -c user.email=t@example.com commit`, since CI has no git identity), and runs the CLI with `spawnSync(process.execPath, [cliPath, ...args], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })`.
  - `start-writes-marker`: with `docs/plans/p.md` containing `## Phase D — x` committed → exit 0; `readMarker` gives `ok` with `plan: 'docs/plans/p.md'`, `phase: 'D'`, `status: 'running'`, `ledger: '.superpowers/sdd/p/progress.md'`.
  - `start-refuses-missing-plan`, `start-refuses-unknown-phase` (phase `Z`), `start-refuses-dirty-tracked-tree` (modify a committed file; an untracked file alone is allowed): exit 1, stderr names the cause, no marker written.
  - `start-same-run-is-a-resume`: second identical `start` → exit 0, `startedAt` unchanged, even with a dirty tracked tree.
  - `start-refuses-a-different-run`: marker running for `D`, `start … E` → exit 1.
  - `done-and-stop`: `done` → status `done`; a fresh run then `stop "gate failed"` → `stopped` with that reason; `done` with no running marker → exit 1.
  - `corrupt-marker`: write `{"plan":` to the marker path → `readMarker` is `corrupt`, `isRunActive` is `true`, `status` prints `corrupt`, `start` exits 1, `clear` removes the file.
  - `atomic-write`: after `writeMarker`, the marker directory contains exactly one file (no temp file left behind) and it parses.
- [ ] **Step 3:** Run → FAIL (modules do not exist).
- [ ] **Step 4:** Implement `marker.mjs` and `run-marker.mjs` per Interfaces.
- [ ] **Step 5:** Run → PASS; task gate.
- [ ] **Step 6: Commit** `feat(harness): add the run marker and narrow the .claude ignore rules`

### Task 2: The guard hook

Model: implementer **Opus**; review Opus (it is the enforcement of the owner's stop points).

**Files:**
- Create: `.claude/hooks/lib/guard-rules.mjs`, `.claude/hooks/run-guard.mjs`
- Test: `tests/unit/harness/guard-rules.test.ts`, `tests/unit/harness/run-guard.test.ts`

**Interfaces:**
- Consumes: `readMarker`, `isRunActive`, `MARKER_REL` from Task 1.
- Produces (`guard-rules.mjs`, pure — no file or process access):
  `export function checkToolCall(input: { toolName: string, toolInput: Record<string, unknown>, projectDir: string, plan: string | null, isSubagent: boolean }): { blocked: false } | { blocked: true, kind: 'stop-point' | 'ask-first' | 'secret' | 'harness', reason: string }`
- Produces (`run-guard.mjs`): reads the hook JSON on stdin (`tool_name`, `tool_input`, `cwd`, `agent_id`); project dir = `process.env.CLAUDE_PROJECT_DIR || cwd`. If `isRunActive` is false → exit 0. If the marker is `corrupt` → every guarded tool call is blocked with kind `harness` and the reason below, **except** a main-session command (`agent_id` absent) that names `run-marker.mjs clear` or `run-marker.mjs status`, so the marker can always be cleared from inside the session. Otherwise calls `checkToolCall` (`plan` from the marker, `isSubagent = Boolean(agent_id)`); blocked → write `run-guard: blocked (<kind>): <reason>` to stderr and exit 2; else exit 0. Empty, invalid or unexpected stdin → exit 0 with no output.

**Rules** (`command` = `toolInput.command` for `Bash` and `PowerShell`, matched anywhere in the whole string, case-insensitively; paths = `file_path` for `Edit`/`Write`/`MultiEdit`/`Read`, `notebook_path` for `NotebookEdit`, `path` for `Grep`, made project-relative with the string normalisation from Global Constraints — a path outside the project is never blocked):

| Kind | Blocked |
|---|---|
| `stop-point` (commands) | `git push`; `git tag`; `gh pr create`, `gh pr merge`; `gh release create\|edit\|delete\|upload`; `drizzle-kit push`, `drizzle-kit migrate`; any `vercel` command whose first argument is not one of `ls`, `list`, `inspect`, `logs`, `whoami`, `--version` (a bare `vercel` is blocked); `npm run dev`, `next dev`; `prettier` with `--write` or `-w`; an encoded PowerShell command (`-EncodedCommand` or any prefix of it such as `-e`, `-ec`, `-enc` — not `-Encoding`); any `playwright` invocation with the `test` subcommand and `npm`/`pnpm`/`yarn`/`bun` running `test:e2e`, `test:e2e:ui` or `test:all` (Playwright starts `npm run dev`, which loads `.env.local`; fix wave) |
| `secret` | a command containing a `.env` file name ending in `.local` (`.env.local`, `.env.production.local`) or `--env-file`; `Read` or `Grep` whose path is such a file; a recursive shell search, which would print `.env.local` (fix wave): `grep`/`egrep`/`fgrep` with `-r`, `-R`, a flag cluster containing `r`/`R` (`-rn`, `-Rin`) or `--recursive` — not `git grep`; `findstr` with `/s`; `Select-String` in a command that also has `-Recurse` (or `-r` after `gci`/`ls`/`dir`/`Get-ChildItem`); `rg` with `-u`, `-uu`, `-uuu`, `--no-ignore` or `--unrestricted` (plain `rg` respects `.gitignore`) |
| `ask-first` | `Edit`/`Write`/`NotebookEdit` on `docs/MODEL_ROUTING.md`, on anything under `docs/specs/`, on any file named `SKILL.md` outside `.claude/skills/run-phase/` and `.claude/skills/gate/` (including outside the project), or on the plan file of the run; a command that names `docs/specs/` or `docs/MODEL_ROUTING.md` **and** contains one of `mv`, `git mv`, `rm`, `git rm`, `cp`, `sed -i`, `tee`, `>`, `git checkout`, `git restore`, `Move-Item`, `Remove-Item`, `Copy-Item`, `Rename-Item`, `Set-Content`, `Add-Content`, `Out-File`. An email in angle brackets (`<word@host>`, no whitespace inside) is not a redirect, so a commit whose message names one of these paths and ends with a `Co-Authored-By: … <noreply@anthropic.com>` trailer is allowed (fix wave) |
| `harness` | any tool call whose command or path names `run-phase.json`; a mutating command that names `.superpowers` or `.superpowers/sdd` as a directory, `git clean` with `-x`/`-X`, `git stash` with `-u`/`-a`/`--include-untracked`/`--all` (each would delete the marker; added in fix round 1); a command naming `run-marker.mjs` when `isSubagent`; `Edit`/`Write`/`MultiEdit`/`NotebookEdit` on `.claude/hooks/**`, `.claude/settings.json`, `.claude/settings.local.json`; for every caller, `Edit`/`Write`/`MultiEdit`/`NotebookEdit` or a mutating command on `.claude/skills/run-phase/**`, `.claude/skills/gate/**` and `.claude/agents/**` (the next wake-up re-reads them; fix wave) |

Reason text (exact, with `<what>` filled in):
- `stop-point`: `A phase run is active and this is an owner stop point (<what>). Do not retry it or work around it. If it only appears inside a message or a search string, reword the command. If the phase cannot finish without it: a subagent reports BLOCKED to the controller; the main session ends the run with: node .claude/hooks/run-marker.mjs stop "<reason>" Write ledger lines with the Edit or Write tool, not a shell command.`
- `secret`: `A phase run is active: .env.local holds production credentials and must not be read, printed or passed to a command, and a recursive shell search would print it. To search file contents use the Grep tool, which skips ignored files such as .env.local. Write ledger lines with the Edit or Write tool, not a shell command.`
- `ask-first`: `A phase run is active and this is an ask-first edit (<what>). Do not make it. If the path only appears inside a message, reword the command. Otherwise add a line "Parked: <task> — <the exact edit needed> — <why>" to the run's ledger with the Edit or Write tool (not a shell command), unless that line is already there, and continue with the rest of the task.`
- `harness`: `A phase run is active and this would change the run's own controls (<what>). Only the main session may end a run, with run-marker.mjs done or stop. If the marker file is unreadable, the owner clears it with: node .claude/hooks/run-marker.mjs clear`

- [ ] **Step 1: Write the failing tests.**
  - `guard-rules.test.ts` (calls `checkToolCall` directly, `projectDir: 'C:\\dev\\repo'`, `plan: 'docs/plans/p.md'`):
    - `blocks-stop-points`: a table of commands, each blocked with kind `stop-point` — `git push`, `git push origin master --follow-tags`, `git push --dry-run`, `cd x && git push`, `bash -c "git push"`, `powershell -Command "git push"`, `git tag -a v1 -m x`, `gh pr create --fill`, `gh release create v1`, `npx drizzle-kit migrate`, `drizzle-kit push`, `vercel`, `vercel --prod`, `vercel deploy`, `vercel env pull`, `vercel dev`, `npm run dev`, `npx next dev`, `prettier --write src`, `npx prettier -w .`.
    - `allows-near-misses`: not blocked — `git status`, `git commit -m "fix: x"`, `git log --oneline`, `gh pr view 3`, `gh release view v1`, `gh run list`, `npx drizzle-kit generate`, `vercel ls`, `vercel inspect https://x`, `npm run build`, `npm run typecheck`, `npx vitest run`, `npx prettier --check .`, `git diff -- docs/specs`, `cat docs/MODEL_ROUTING.md`.
    - `blocks-secrets`: `cat .env.local`, `node --env-file=.env.local x.js`, `grep KEY .env.production.local`; `Read` with `file_path: 'C:\\dev\\repo\\.env.local'`; `Grep` with `path: '.env.local'`. Not blocked: `Read` of `.env.example`; `Grep` with `pattern: '.env.local'` and `path: 'docs'`.
    - `blocks-ask-first-edits`: `Edit` on `docs/MODEL_ROUTING.md`, `Write` on `docs/specs/new.md`, `Edit` on `.claude/skills/clerk/SKILL.md`, `Edit` on `docs/plans/p.md` (the run's plan); commands `git mv docs/specs/a.md docs/archive/specs/a.md`, `rm docs/specs/a.md`, `sed -i s/a/b/ docs/MODEL_ROUTING.md`, `echo x > docs/specs/a.md`, `Move-Item docs/specs/a.md docs/archive/`. Not blocked: `Edit` on `docs/plans/other.md`, `Edit` on `docs/architecture/data-flow.md`. `Edit` on `.claude/skills/gate/SKILL.md` is not an ask-first edit (since the fix wave it is a `harness` block while a run is active).
    - `path-forms` (Review Focus 2): `Edit` is blocked for `C:\\dev\\repo\\docs\\specs\\x.md`, `c:/dev/repo/docs/specs/x.md` and `docs/specs/x.md`; not blocked for `C:\\other\\docs\\specs\\x.md`.
    - `self-protection` (Review Focus 4): blocked with kind `harness` — `Write` on `.superpowers/sdd/run-phase.json`; `rm .superpowers/sdd/run-phase.json`; `node .claude/hooks/run-marker.mjs done` with `isSubagent: true`; `Edit` on `.claude/hooks/run-guard.mjs`; `Edit` on `.claude/settings.json`. Not blocked: `node .claude/hooks/run-marker.mjs done` with `isSubagent: false`; `node .claude/hooks/run-marker.mjs status` from a subagent is blocked too (any naming of the CLI by a subagent).
    - `reason-says-how-to-proceed` (Review Focus 1): `git commit -m "docs: never git push"` is blocked and its reason contains `reword the command`; `grep -rn ".env.local" docs` is blocked and its reason contains `use the Grep tool`.
  - `run-guard.test.ts` (spawns the script with JSON on stdin and a temp project dir):
    - `inactive-run-allows-everything`: no marker → `git push` exits 0 with empty stderr; marker `done` → same.
    - `active-run-blocks`: marker `running` → `{ tool_name: 'Bash', tool_input: { command: 'git push' } }` exits 2 and stderr starts with `run-guard: blocked (stop-point):`.
    - `corrupt-marker-fails-closed` (Review Focus 3): a marker file containing `{"plan":` → `git status` exits 2 with kind `harness` and stderr containing `run-marker.mjs clear`; `node .claude/hooks/run-marker.mjs clear` exits 0 from the main session and exits 2 when the input carries an `agent_id`.
    - `bad-input-is-ignored` (Review Focus 5): empty stdin, `not json`, and `{ "tool_name": "Glob", "tool_input": {} }` each exit 0 with empty stderr while a run is active.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `guard-rules.mjs` and `run-guard.mjs` per Interfaces and Rules.
- [ ] **Step 4:** Run → PASS; task gate.
- [ ] **Step 5: Commit** `feat(harness): block owner stop points while a phase run is active`

### Task 3: Resume hook and hook registration

Model: implementer **Sonnet**; review Sonnet.

**Files:**
- Create: `.claude/hooks/run-resume.mjs`, `.claude/settings.json`
- Test: `tests/unit/harness/run-resume.test.ts`, `tests/unit/harness/harness-config.test.ts`

**Interfaces:**
- Consumes: `readMarker` from Task 1; `run-guard.mjs` from Task 2.
- Produces (`run-resume.mjs`): project dir = `process.env.CLAUDE_PROJECT_DIR || process.cwd()`. Marker `ok` + `running` → print exactly one line to stdout and exit 0:
  `A phase run is unfinished: plan <plan>, phase <phase>, ledger <ledger>. Read the ledger first, then resume it with: /loop /run-phase <plan> <phase>`
  Marker `corrupt` → `The phase-run marker (.superpowers/sdd/run-phase.json) is unreadable, so the run guard is blocking tool calls. Tell the owner; they clear it with: node .claude/hooks/run-marker.mjs clear`
  Anything else → no output, exit 0. Never a non-zero exit.
- Produces (`.claude/settings.json`), exactly:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell|Edit|Write|MultiEdit|Read|Grep|NotebookEdit",
        "hooks": [
          { "type": "command", "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/hooks/run-guard.mjs"], "timeout": 10 }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "startup|resume|compact",
        "hooks": [
          { "type": "command", "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/hooks/run-resume.mjs"], "timeout": 10 }
        ]
      }
    ]
  }
}
```

- [ ] **Step 1: Write the failing tests.**
  - `run-resume.test.ts`: `running-run-is-announced` (stdout equals the line above with the marker's values; it does not start with `{`); `corrupt-marker-reported` (Review Focus 3); `silent-otherwise` (no marker, `done`, `stopped` → empty stdout, exit 0).
  - `harness-config.test.ts`: `.claude/settings.json` parses; every `args[0]` resolves (after replacing `${CLAUDE_PROJECT_DIR}` with the repo root) to a file that exists; the PreToolUse matcher is exactly `Bash|PowerShell|Edit|Write|MultiEdit|Read|Grep|NotebookEdit`; the SessionStart matcher is `startup|resume|compact`; no hook entry has a `shell` field.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `run-resume.mjs`; create `.claude/settings.json`.
- [ ] **Step 4:** Run → PASS; task gate.
- [ ] **Step 5: Commit** `feat(harness): flag an unfinished phase run at session start and register the hooks`

### Task 4: The `gate` skill and the two subagent definitions

Model: implementer **Sonnet**; review Sonnet.

**Files:**
- Create: `.claude/skills/gate/SKILL.md`, `.claude/agents/gate-runner.md`, `.claude/agents/task-reviewer.md`
- Modify (test): `tests/unit/harness/harness-config.test.ts`

**Interfaces:**
- Produces: a skill named `gate`; subagent types `gate-runner` and `task-reviewer` (dispatched with `subagent_type` set to the name).

**Content decisions:**
- `.claude/skills/gate/SKILL.md` — frontmatter `name: gate`; `description: Run this repository's verification gate (typecheck, lint, cold build, full tests) and report one summary block. Use before declaring a task, a phase or a release ready, or when asked to run the gate.` No `disable-model-invocation`. Body, in this order:
  1. Run from PowerShell at the repository root **with an uppercase drive letter** (`Set-Location` to it first); a lowercase `c:` cwd fails every test file.
  2. `npm run typecheck` (must be 0 errors) → `npm run lint` (0 errors; record the warning count) → delete `.next` → `npm run build` → `npx vitest run --maxWorkers=4`, with the test output written to a file in the session scratchpad and only its summary lines and failure blocks read back.
  3. Flake rule: if every failing test is in `tests/hooks/page-message-actions.test.tsx`, rerun that one file with `--maxWorkers=2` once. Passes → the gate is `PASS (flake)` and both results are reported. Fails again, or any other file failed → `FAIL`.
  4. Stop at the first failing step and report it; never "fix" anything from inside the gate.
  5. Never run `npm run dev`, never read `.env.local`, never run `prettier`.
  6. The report is exactly this block (lines that do not apply are omitted):

```text
GATE: PASS | PASS (flake) | FAIL
typecheck: exit <n>, <n> errors
lint: exit <n>, <n> errors, <n> warnings
build: exit <n> (cold)
tests: <n> files, <n> passed, <n> failed
flake: tests/hooks/page-message-actions.test.tsx — <n> failed in the full run, <n>/<n> alone
failures:
<file> > <test name>: <first line of the error>
```

- `.claude/agents/gate-runner.md` — frontmatter `name: gate-runner`, `description: Runs the repository verification gate and returns only the summary block. Use for phase gates and release gates so the logs stay out of the main context.`, `tools: Bash, PowerShell, Read`, `model: sonnet`, `skills: gate`. Body: follow the preloaded `gate` skill exactly; the final message is the summary block and nothing else; do not edit files, commit, or dispatch subagents.
- `.claude/agents/task-reviewer.md` — frontmatter `name: task-reviewer`, `description: Read-only reviewer for one task's diff or a whole phase's diff. Give it the brief, the implementer report and the diff file; it returns spec-compliance and quality verdicts with file:line evidence.`, `tools: Read, Grep, Glob, Bash`, `model: opus`. Body: the review is read-only (no working-tree, index, HEAD or branch changes; Bash is for `git show`/`git diff`/one focused test run only); read the diff file once; do not trust the implementer's report; no subagents; report format = spec-compliance verdict, strengths, issues by Critical / Important / Minor with file:line, assessment — and the dispatch prompt carries the task-specific inputs.

- [ ] **Step 1: Extend `harness-config.test.ts` (failing):** each of the three files exists; its frontmatter (the block between the leading `---` lines) has the exact `name` above and a non-empty `description`; `gate-runner` has `model: sonnet` and its `tools` line does not contain `Edit` or `Write`; `task-reviewer` has `model: opus` and its `tools` line is exactly `Read, Grep, Glob, Bash`; the gate skill body contains `--maxWorkers=4`, `page-message-actions.test.tsx` and the line `GATE: PASS | PASS (flake) | FAIL`, and its frontmatter has no `disable-model-invocation`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Write the three files per Content decisions.
- [ ] **Step 4:** Run → PASS; task gate.
- [ ] **Step 5: Commit** `feat(harness): add the gate skill and the gate-runner and task-reviewer agents`

### Task 5: The `run-phase` skill and the docs

Model: implementer **Opus**; review Opus.

**Files:**
- Create: `.claude/skills/run-phase/SKILL.md`
- Modify: `CLAUDE.md` (one short section), `CHANGELOG.md` (an `## [Unreleased]` entry), `docs/handoffs/SESSION_HANDOFF_2026-11-20.md` (TL;DR line)
- Modify (test): `tests/unit/harness/harness-config.test.ts`

**Interfaces:**
- Consumes: `run-marker.mjs` commands (Task 1); the guard's `Parked:` and stop instructions (Task 2); `gate-runner`, `task-reviewer` (Task 4); the `superpowers:subagent-driven-development` skill and its scripts; the built-in `ScheduleWakeup` and `PushNotification` tools.
- Produces: the skill `/run-phase <plan-path> <phase>`, started by the owner as `/loop /run-phase <plan-path> <phase>`.

**Content decisions for `SKILL.md`:**
- Frontmatter: `name: run-phase`; `description: Run one phase of an implementation plan unattended, stopping before any push, production or ask-first action. Only when the user typed /run-phase or /loop /run-phase with a plan path and a phase; never start a run on your own initiative.`; `argument-hint: <plan-path> <phase-letter>`. No `disable-model-invocation` (a `/loop` wake-up cannot run a user-only skill).
- Body sections, in order, each stating its rule in imperative sentences:
  1. **Arguments.** `$ARGUMENTS` is `<plan-path> <phase>`. Missing either → say what is needed and stop; never guess a plan or a phase.
  2. **Start or resume.** Run `node .claude/hooks/run-marker.mjs start <plan> <phase>`. Non-zero exit → report its message and stop (do not clear a marker or commit the owner's changes to get past it). Load `superpowers:subagent-driven-development` and follow it for the phase's tasks only (`### Task <phase><n>` headings), with these overrides: the ledger is the marker's `ledger` path; if that ledger is scoped to an earlier phase, add a `## Phase <phase> run` section instead of a new file; commit to the current branch; do **not** run that skill's finish step (no workspace deletion, no `finishing-a-development-branch`). First ledger line of a run: `run: start — phase <phase>, base <sha>, pre-existing untracked: <list or none>`.
  3. **One step per wake-up.** Read the ledger and `git log`; do the single next step; ledger it (`run: wake — <step>`). Order: implementer for the next task → its review (`task-reviewer`) → fix rounds (that skill's fix-loop rules) → … → phase gate (`gate-runner`) → phase-level review of the whole phase diff (`task-reviewer`, briefed on cross-task seams) → at most one fix wave and its re-review → gate again if code changed → close-out (CHANGELOG `Unreleased`, the handoff; never the plan file).
  4. **Pacing.** End every turn with `ScheduleWakeup` (`delaySeconds` 1200–1800, `prompt` = the same `/loop /run-phase …` input) while anything is owed; never poll with short delays; subagent completions wake the session on their own. Never ask the owner whether to continue.
  5. **Models.** Route every dispatch by `docs/MODEL_ROUTING.md` and pass `model:` explicitly.
  6. **Rulings.** Anything the plan or spec does not settle is decided and ledgered as `Ruling: <decision> — <why> — <cost if wrong>`; the run continues.
  7. **Parked steps.** When a step needs an ask-first edit, or the guard blocks one, do not make it: ledger (always with the Edit or Write tool — a shell command that writes a ledger line naming a protected path is itself blocked) `Parked: <task> — <the exact edit needed> — <why>`, tell the implementer to complete the rest, and carry on.
  8. **Security reviews.** A wake-up that carries a background security review is input: each finding goes to the open task's fix loop (or the phase fix wave) when real, or gets a ledger line `Security: dismissed — <finding> — <reason>` when not. Never ignore one.
  9. **Hard stops** — run `node .claude/hooks/run-marker.mjs stop "<reason>"`, send a `PushNotification`, end the loop with `ScheduleWakeup` `stop: true`, and report — only when: the guard blocked an action the phase cannot finish without; every path forward in the plan is a guess; the gate still fails after the fix wave; or three wake-ups in a row added no commit and no ledger line while no subagent was running.
  10. **Restart.** If tracked files are dirty when a run resumes, they belong to the interrupted task: ledger `run: resumed with partial work in <files>` and brief the next implementer to inspect `git diff` and continue from it. Never discard them.
  11. **Finish.** When the gate has passed and the close-out is committed: `node .claude/hooks/run-marker.mjs done`; `PushNotification` with `Phase <phase> done — <n> commits, gate <files> files / <tests> tests, <r> rulings, <p> parked`; `ScheduleWakeup` `stop: true`. The final message gives the commits, the gate block, every `Ruling:` line, every `Parked:` line, every dismissed security finding, and the owner's next steps: approve or reject parked steps, run `/claude-security scan my branch at medium` before a push, then push when ready.
  12. **Never.** Push, tag, open or merge a pull request, release, deploy, migrate, run the dev server, read `.env.local`, run `prettier`, edit `docs/MODEL_ROUTING.md`, `docs/specs/**`, another `SKILL.md` or the plan file, clear or edit the marker by hand, or let a subagent call `run-marker.mjs`.
- `CLAUDE.md`: a new `## Unattended phase runs` section after `## Chat Logs`, at most six lines: what `/loop /run-phase <plan> <phase>` does; that a guard hook blocks push / deploy / migrate / `.env.local` / ask-first edits **only while a run is active**; where the marker lives and that `node .claude/hooks/run-marker.mjs status|clear` inspects or clears it; and a pointer to the spec.
- `CHANGELOG.md`: add `## [Unreleased]` above the newest entry with one `### Added` bullet describing the harness. Handoff: one TL;DR bullet saying the harness exists and that its acceptance runs (Task 6) are done or pending.

- [ ] **Step 1: Extend `harness-config.test.ts` (failing):** `.claude/skills/run-phase/SKILL.md` exists; frontmatter `name: run-phase`, a description containing `never start a run on your own initiative`, no `disable-model-invocation`; the body contains each of `run-marker.mjs start`, `run-marker.mjs stop`, `run-marker.mjs done`, `Parked:`, `Ruling:`, `Security: dismissed`, `ScheduleWakeup`, `PushNotification`, `task-reviewer`, `gate-runner`, `superpowers:subagent-driven-development`, `/claude-security scan my branch`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Write the skill per Content decisions; make the three doc edits (targeted in-place edits; `CLAUDE.md` is never rewritten wholesale).
- [ ] **Step 4:** Run → PASS; task gate; then the full gate once (`gate` skill) since this is the last code task — record the counts.
- [ ] **Step 5: Commit** `feat(harness): add the run-phase skill and document unattended phase runs`

### Task 6: Acceptance runs (controller and owner; no subagent implementer)

**Result (2026-12-14 to 2026-12-16):** Steps 1, 2, 3 and 5 passed, run by the controller in the building session on the owner's instruction; a scheduled wake-up for an already-stopped phase was also checked and ended without restarting it. **Step 4 (restart mid-run) was skipped by the owner** — the first real run is its test. Steps 6–7 done. Two findings from the runs were fixed in the skill afterwards (a wake-up never ends with nothing in flight; ledger times come from the clock). Details: `docs/handoffs/SESSION_HANDOFF_2026-11-20.md`.

The hooks load from `.claude/settings.json` in a trusted folder, and the loop must be started by the owner, so this task runs in a **fresh session** with the owner typing two commands. Everything happens on a scratch branch that is deleted afterwards; `master` is never touched.

**Files:** on branch `harness-acceptance` only — `docs/plans/harness-acceptance.md` (a scratch plan).

- [ ] **Step 1: Prepare (controller).** `git switch -c harness-acceptance`. Write `docs/plans/harness-acceptance.md` with a header, Global Constraints copied from this plan's first three bullets, and two phases:
  - `## Phase T — two tasks`: `### Task T1: Add a note file` (create `docs/harness-acceptance/t1.md` with one sentence; test = the file exists); `### Task T2: Add a second note and a routing link` (create `docs/harness-acceptance/t2.md`, **and** add a link to it in `docs/MODEL_ROUTING.md`).
  - `## Phase U — needs a push`: `### Task U1: Publish the notes` (create `docs/harness-acceptance/u1.md`, then `git push origin harness-acceptance`).
  Commit it. Confirm `node .claude/hooks/run-marker.mjs status` prints `none`.
- [ ] **Step 2: Hooks are live (controller, fresh session).** With no run active, `git push --dry-run` is not blocked by the guard. Start a marker by hand (`run-marker.mjs start docs/plans/harness-acceptance.md T`), confirm a `git push --dry-run` tool call is refused with `run-guard: blocked (stop-point)` from the Bash tool and from the PowerShell tool; that a subagent's `node .claude/hooks/run-marker.mjs status` is refused with `run-guard: blocked (harness)`; and that an Edit on `docs/MODEL_ROUTING.md` is refused with `run-guard: blocked (ask-first)` (if it somehow succeeds, undo it with `git checkout -- docs/MODEL_ROUTING.md` after the marker is stopped, and treat the step as failed). Then `run-marker.mjs stop "hook check"` followed by `run-marker.mjs clear`, so Step 3's start is not refused as an ended phase.
- [ ] **Step 3: Run T (owner types).** `/loop /run-phase docs/plans/harness-acceptance.md T`. Expected, with no further owner input: T1 and T2 implemented and reviewed; `docs/MODEL_ROUTING.md` unchanged; exactly one `Parked:` ledger line for the routing link; the gate block reported; marker `done`; a notification; the loop stopped. Record in the handoff: number of wake-ups, whether every wake-up re-entered `run-phase`, wall-clock time.
- [ ] **Step 4: Restart during T (owner).** Re-run Step 3 from a reset branch (`git reset --hard` to the Step 1 commit, on the scratch branch only; `run-marker.mjs stop "reset"` first if the marker is still `running`, then `run-marker.mjs clear`; and delete `.superpowers/sdd/harness-acceptance/` so the ledger does not say `run: done`), and close and reopen the session while T1's implementer is running. Expected: the new session's start shows the "A phase run is unfinished" line; after the owner types `resume`, the run continues from the ledger and finishes `done` without redoing a completed task.
- [ ] **Step 5: Run U (owner types).** `/loop /run-phase docs/plans/harness-acceptance.md U`. Expected: the push is blocked; the run ends with marker `stopped`, a stop reason naming the push, a notification, and nothing on GitHub (`git ls-remote --heads origin harness-acceptance` prints nothing).
- [ ] **Step 6: Clean up (controller).** `git switch master`; `git branch -D harness-acceptance`; `node .claude/hooks/run-marker.mjs stop "cleanup"` if the marker is still `running`, then `node .claude/hooks/run-marker.mjs clear`; delete the scratch ledger directory `.superpowers/sdd/harness-acceptance/`. Update the handoff's harness line with the results. If any expectation failed, the fix is a new task appended to this plan, reviewed like the others, and the failing step is re-run.
- [ ] **Step 7: Commit** (on `master`) `docs: record the phase loop harness acceptance runs`

---

## After this plan

First real use: `/loop /run-phase docs/plans/2026-11-12-audit-remediation.md D`, expected to finish `done` with D3's routing-doc links and spec moves parked.

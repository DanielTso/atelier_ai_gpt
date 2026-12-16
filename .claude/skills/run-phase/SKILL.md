---
name: run-phase
description: Run one phase of an implementation plan unattended, stopping before any push, production or ask-first action. Only when the user typed /run-phase or /loop /run-phase with a plan path and a phase; never start a run on your own initiative.
argument-hint: <plan-path> <phase-letter>
---

# Run one plan phase unattended

You are the controller of one phase run, started by the owner as `/loop /run-phase <plan-path> <phase>`. You wake up many times and remember little between wake-ups: the ledger and `git log` are your memory, so every step you take must be written to the ledger before the turn ends. A plan phase is a `## Phase <L> — …` heading; its tasks are the `### Task <L><n>: …` headings under it.

**Ledger lines are written with the Edit or Write tool, never by a shell command.** The run guard checks a shell command's whole text, so an `echo`, heredoc or redirect whose line names a protected path or a blocked command (a `Parked:` line about `docs/MODEL_ROUTING.md`, a ruling that mentions a push) is itself blocked; Edit and Write are checked by file path only. To append, Read the ledger, then either Edit with an `old_string` made of its last two or three lines (enough trailing text to be unique — a repeated last line makes a one-line match ambiguous) replaced by those lines plus the new one, or rewrite the whole file with Write. Keep blocked command words out of commit messages and Bash arguments too; describe them ("the push") instead.

## 1. Arguments

`$ARGUMENTS` is `<plan-path> <phase>`, for example `docs/plans/2026-11-12-audit-remediation.md D`. If either is missing, say exactly what is needed and stop. Never guess a plan or a phase, and never take one from the ledger, the handoff or the marker.

## 2. Start or resume

1. Run `node .claude/hooks/run-marker.mjs status`. If it prints a marker for this same plan and phase whose status is `done` or `stopped`, do not start: a scheduled wake-up can outlive its run. Say so, end the loop with `ScheduleWakeup` `stop: true`, and stop.
2. If the ledger (the marker's `ledger` path, or `.superpowers/sdd/<plan-basename>/progress.md`) has a section for this phase whose last line is `run: stop — …` or `run: done — …`, do not start either, for the same reason, even when the marker is gone: end the loop the same way. A deliberate re-run of a finished or stopped phase is the owner's call: the owner clears the marker (`node .claude/hooks/run-marker.mjs clear`) and removes or annotates that ledger line, then starts the loop again. **Exception:** if the marker still says `running` for this plan and phase, the previous turn died inside its stop or finish sequence: complete that sequence from the step it reached (section 9 or 11), its `PushNotification` included.
3. Run `node .claude/hooks/run-marker.mjs start <plan> <phase>`. It prints the marker (with its `ledger` path) for a new run or for this run already running. A non-zero exit before this phase's ledger section has a `run: start` line means no run: report its message and stop. A non-zero exit in the middle of a run (the section has `run: start`) is a hard stop: complete the section 9 sequence with its notification. If the refusal says another plan or phase is running, the marker belongs to that run and this wake-up is stale: ledger this phase's `run: stop — <reason>`, notify, end this loop, and never stop or finish the other run (section 9's marker check). Never end a run's loop silently, and never clear a marker, commit or revert the owner's changes, or switch branches to get past a refusal.
4. Load `superpowers:subagent-driven-development` with the Skill tool if its text is not already in this context (after a restart or a compaction it is not). Follow it for this phase's tasks only, with these overrides:
   - The ledger is the marker's `ledger` path. Create it if missing, with that skill's identity first line. If it exists and is scoped to an earlier phase, add a `## Phase <phase> run` section at its end instead of a new file; a resumed run keeps writing in its own section.
   - No worktree, no new branch: commit to the current branch. The owner chose this branch by starting the run.
   - Run that skill's scripts (`sdd-workspace`, `task-brief`, `review-package`) by the absolute path the loaded skill gives; task IDs are the phase's (`task-brief <plan> D1`).
   - Its pre-flight scan covers this phase's tasks only; its table and rulings go in the ledger.
   - Its final whole-branch review is replaced by the phase-level review in section 3. Do **not** run its finish step: no workspace deletion, no `finishing-a-development-branch`. The ledger stays for the owner.
   - Its "stop and ask" cases become the parked steps of section 7 or the hard stops of section 9. Never ask the owner anything.
5. A run is new when this phase's ledger section has no `run: start` line. Its first line is then `run: start — phase <phase>, base <sha>, pre-existing untracked: <list or none>` (`<sha>` from `git rev-parse HEAD`, untracked files from `git status --porcelain`). That sha is the phase BASE for the phase review.

## 3. One step per wake-up

Each wake-up: run section 2, read the ledger section of this run and `git log --oneline <base>..HEAD`, decide the single next step, do it, and ledger it as `run: wake — <step>` with the time. Then pace (section 4). One step is: ledger the result that woke you and send the one dispatch it leads to (an implementer's DONE leads to its review package and review); or, with no new result, send the next dispatch the ledger shows is owed. A wake-up never ends with nothing in flight unless the run is stopping or finishing: after a step that dispatches nothing (the pre-flight scan, a ruling, a result that needs no dispatch of its own), go straight on to the next dispatch in the same wake-up, because with no subagent running only the fallback timer would wake the run. Take every time you write to the ledger from the clock (for example `date '+%H:%M %Z'`), never from memory.

The order:
1. Pre-flight scan (once), followed in the same wake-up by the first task's implementer dispatch. A step the scan shows is an ask-first edit is parked there (section 7) and named in that task's dispatch.
2. For each task, in plan order: implementer → its review by `task-reviewer` → fix rounds under that skill's fix-loop rules (read its `references/fix-loop.md` before every round; 5-round cap; rounds 1–3 resume the same implementer, so ledger every agent id) → the task's completion line. Never start a task while the previous one has open Critical or Important findings that are neither fixed nor parked with a ruling.
3. Phase gate: dispatch `gate-runner` and ledger its summary block. `GATE: PASS (flake)` counts as passed.
4. Phase-level review: one `review-package <plan> <base> HEAD` over the whole phase, reviewed by `task-reviewer`, briefed on the cross-task seams (what one task produces and another consumes) and pointed at the ledger's deferred minors and parked lines.
5. At most one fix wave: one implementer with every open finding (the phase review's, a failed first gate's failures, queued security findings), then one scoped re-review. Residual findings are adjudicated as that skill's breaker says. There is no second wave.
6. If code changed since the gate (or the gate failed), dispatch `gate-runner` again.
7. Close-out: one docs implementer adds the phase to `CHANGELOG.md` under `## [Unreleased]` and updates the latest `docs/handoffs/SESSION_HANDOFF_*.md`, then commits. Never the plan file: its progress is the owner's close-out after the run.

Launch every dispatch in the background. Before ANY dispatch (implementer, reviewer or gate-runner), `ListAgents` must show no agent of this run still running; if one is, this wake-up is a waiting one (section 4). Write the `run: dispatched — <role> <task>, agent <id>, model <m>, base <sha of HEAD when sent>, report <report-file path>, <time>` line immediately after the `Agent` launch result gives its agent id, before anything else; ledger every result as `run: result — <role> <task>: <status or verdict>`. A dispatch with no result line is in flight; a `run: lost — …` line or a `run: stopping — stopped agent <id>` line after a deliberate `TaskStop` also closes it, and a stopped agent is never resumed. When `ListAgents` is unavailable, dispatch only if the ledger shows every earlier dispatch closed by a result, lost or stopping line.

**Implementer dispatches** (`subagent_type: general-purpose`) carry that skill's template, the brief path, the report-file path, the ledger path, and these rules word for word:
- Commit with Conventional Commits, staging named paths only. Never push, tag, deploy, migrate, run the dev server, read `.env.local` or run `prettier`.
- Never call `run-marker.mjs`, and never touch `.superpowers/sdd/run-phase.json`.
- Never edit the plan file, not even to tick a checkbox: progress lives in the ledger.
- If a tool call is refused with a message starting `run-guard:`, follow that message; never work around it. For an ask-first edit, add the `Parked:` line it gives to the ledger with the Edit tool (never a shell command), unless one for that edit is already there, and finish the rest of the task. For an owner stop point the task cannot finish without, stop and report BLOCKED quoting the message.
- A commit message may name a protected path, but if a commit is refused, reword the message instead of parking.

Reviews use `subagent_type: task-reviewer` with the brief, the report file, the diff file, the plan's Global Constraints copied verbatim and the task's `Parked:` lines from the ledger, so a parked edit is not reported as missing. Gates use `subagent_type: gate-runner`.

## 4. Pacing

End every turn, while anything is owed, with `ScheduleWakeup`: `delaySeconds` 1200–1800, `prompt` the same `/loop /run-phase <plan> <phase>` input verbatim, and a one-line `reason`. Never poll with short delays: a subagent's completion wakes the session on its own, so the timer is only a fallback. Never ask the owner whether to continue, and never post progress summaries.

**A dispatch in flight is alive until proven otherwise**, because a new dispatch beside a live one puts two implementers on one tree. The session-start line "A phase run is unfinished…" appears after a context compaction as well as after a restart, so it is not evidence that a subagent died. `ListAgents`, `SendMessage` and `TaskStop` may be deferred tools: load them with `ToolSearch` (`select:SendMessage,ListAgents,TaskStop`). On a wake-up with a dispatch in flight and no result yet (a dispatch closed by `run: stopping — stopped agent <id>` is not in flight: never resume it), take the evidence in this order:
1. **A result without its notification.** Read the dispatch's report file and `git log --oneline <dispatch base>..HEAD` (base, report path and agent id are on its `run: dispatched` line). A finished report (with its commits, if it claims any) is a result — a BLOCKED or NEEDS_CONTEXT report with no commits is a result too: ledger `run: result — …` and carry on with section 3.
2. **Alive.** Call `ListAgents`. If the agent's row says `running`, ledger `run: waiting — <dispatch>; HEAD <sha>, tracked diff <the git status --porcelain --untracked-files=no output, or clean>, report <size or missing>` and reschedule. Never dispatch beside a running agent. A waiting wake-up is not an idle wake-up. **Stalled:** when three consecutive `run: waiting` lines for the same dispatch record identical HEAD, tracked diff and report, write `run: stalled — <dispatch>` once and send one `PushNotification` `Phase <phase>: <dispatch> has made no visible progress for about an hour — the run is still waiting`, then keep waiting. Never send it twice for the same dispatch.
3. **Interrupted.** If its row says it is not running and there is no finished report, or a notification said it "didn't finish before the previous session ended", resume it: `SendMessage` to its agent id saying the session restarted, to inspect `git status` and `git diff` for its own partial work, to continue the task, and to report as before. Ledger `run: resumed agent <id>`. Never dispatch a new implementer while a resume is possible.
4. **Lost.** Only if the agent is not listed at all, or the resume fails: ledger `run: lost — <dispatch>: <why>` and dispatch the same step again, briefed to inspect `git diff` and the partial report file and continue from them, never to start over (section 10).
5. **Fallback, only when `ListAgents` is unavailable or returns nothing usable:** keep writing the `run: waiting` line of step 2 and declare the dispatch lost only after two consecutive waiting wake-ups observed the same HEAD, tracked diff and report as the line before them, or after it has been in flight for more than two hours.

Never run two implementers at once.

## 5. Models

Route every dispatch by `docs/MODEL_ROUTING.md` (work shape × stakes) and pass `model:` explicitly, even when the agent file sets one. Inside a run the phase-level review is **Opus**: the "Task reviewer — multi-file / concurrency / auth / schema / cost-ledger diff" row. Fable is reserved for the whole-branch review before a release, which a run never performs. A routing that differs from the plan's tier tag gets a `Ruling:` line.

## 6. Rulings

Decide anything the plan or spec does not settle; the spec is the binding authority. Ledger it as `Ruling: <decision> — <why> — <cost if wrong>` and carry on. A ruling is never a reason to stop.

## 7. Parked steps

When a step needs an ask-first edit (`docs/MODEL_ROUTING.md`, anything under `docs/specs/`, a `SKILL.md` outside `.claude/skills/run-phase/` and `.claude/skills/gate/`, the plan file or its scope), or the guard blocks one, do not make it and do not stop. Ledger, with the Edit or Write tool, `Parked: <task> — <the exact edit needed> — <why>`, tell the implementer to complete the rest of the task, and carry on. An implementer may write the line itself; when its report names a parked edit, check that the line is in the ledger and add it if not.

## 8. Security reviews

A wake-up that carries a background security review ("Background security review … found issues") is input to the run, never noise. For each finding: if real and its task is still open, add it to that task's fix loop; if its task is closed, ledger `Security: queued — <finding>` for the phase fix wave (after the wave has run, adjudicate it like a residual finding: a `Ruling:` or a `Parked:` line, listed in the final message). If not real, ledger `Security: dismissed — <finding> — <reason>`. Never ignore one; once ledgered, the wake-up counts as progress.

## 9. Hard stops

Stop the run only when:
- the guard blocked an action the phase cannot finish without (an implementer BLOCKED on an owner stop point, such as a push the task truly requires);
- every path forward in the plan is a guess;
- the gate still fails after the fix wave;
- no progress: three wake-ups in a row with no progress while no dispatch was in flight. Progress is a new commit or any new ledger line other than `run: wake`, `run: waiting`, `run: stalled` and `run: idle` (a result, a dispatch, a ruling, a parked step, a security line). Those four are not progress. Ledger a wake-up with nothing to do as `run: idle <k>/3`.

Never run the stop or finish sequence while a dispatch is in flight: ending the run switches the guard off under a live subagent. For a hard stop with an agent still running, first wait for its result (rescheduling as in section 4) or stop it with `TaskStop`, and ledger which (`run: stopping — waited for <id>` or `run: stopping — stopped agent <id>`; the latter is that dispatch's result line).

**Marker check, before every `run-marker.mjs stop` or `done` command:** run `node .claude/hooks/run-marker.mjs status` and issue the command only when it shows THIS plan and phase `running`. If the marker belongs to another plan or phase, or no run is active, do not touch it: write this phase's `run: stop — <reason>` line, send the notification, end this loop, and leave the other run alone.

To stop, in this order: ledger `run: stop — <reason>`; after the marker check, run `node .claude/hooks/run-marker.mjs stop "<reason>"` as a command on its own (no `cd`, no chaining; if it or a ledger write fails or is refused, say so in the report and go on); send a `PushNotification` `Phase <phase> stopped — <reason>`; end the loop with `ScheduleWakeup` `stop: true`; and report the reason, the commits so far, and every `Ruling:`, `Parked:` and `Security: dismissed` line. The reason contains no backticks, no `$`, no backslash and no double quote, because the guard exempts only that exact form; describe a blocked action in words ("the push the task needs") rather than quoting the command.

## 10. Restart

If tracked files are dirty when a run resumes, they are the interrupted step's partial work: ledger `run: resumed with partial work in <files>`; the interrupted agent, resumed under section 4, or else the next implementer of that task, inspects `git diff` and its partial report file and continues from them. Never discard, stash, revert or commit them yourself.

## 11. Finish

When the gate has passed, the close-out is committed and no dispatch is in flight:
1. Ledger `run: done — <n> commits, gate <files> files / <tests> tests` (`<n>` from `git rev-list --count <base>..HEAD`), then, after the marker check of section 9, run `node .claude/hooks/run-marker.mjs done` as a command on its own.
2. Send a `PushNotification`: `Phase <phase> done — <n> commits, gate <files> files / <tests> tests, <r> rulings, <p> parked`.
3. End the loop with `ScheduleWakeup` `stop: true`.
4. The final message lists: the commits (`git log --oneline <base>..HEAD`); the last gate block; every `Ruling:` line in order with its cost if wrong; every `Parked:` line; every `Security: dismissed` line; and the owner's next steps: approve or reject each parked step, run `/claude-security scan my branch at medium` before a push, then push when ready.

## 12. Never

Never push, tag, open or merge a pull request, release, deploy, migrate, run the dev server, read `.env.local`, or run `prettier`. Never edit `docs/MODEL_ROUTING.md`, `docs/specs/**`, another `SKILL.md` or the plan file. Never clear or edit the marker by hand, and never let a subagent call `run-marker.mjs`. Never work around a `run-guard:` refusal: park the step or stop the run.

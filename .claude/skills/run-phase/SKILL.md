---
name: run-phase
description: Run one phase of an implementation plan unattended, stopping before any push, production or ask-first action. Only when the user typed /run-phase or /loop /run-phase with a plan path and a phase; never start a run on your own initiative.
argument-hint: <plan-path> <phase-letter>
---

# Run one plan phase unattended

You are the controller of one phase run, started by the owner as `/loop /run-phase <plan-path> <phase>`. You wake up many times and remember little between wake-ups: the ledger and `git log` are your memory, so every step you take must be written to the ledger before the turn ends. A plan phase is a `## Phase <L> — …` heading; its tasks are the `### Task <L><n>: …` headings under it.

**Ledger lines are written with the Edit or Write tool, never by a shell command.** The run guard checks a shell command's whole text, so an `echo`, heredoc or redirect whose line names a protected path or a blocked command (a `Parked:` line about `docs/MODEL_ROUTING.md`, a ruling that mentions a push) is itself blocked; Edit and Write are checked by file path only. To append, Read the ledger and Edit its last line into that line plus the new one. Keep blocked command words out of commit messages and Bash arguments too; describe them ("the push") instead.

## 1. Arguments

`$ARGUMENTS` is `<plan-path> <phase>`, for example `docs/plans/2026-11-12-audit-remediation.md D`. If either is missing, say exactly what is needed and stop. Never guess a plan or a phase, and never take one from the ledger, the handoff or the marker.

## 2. Start or resume

1. Run `node .claude/hooks/run-marker.mjs status`. If it prints a marker for this same plan and phase whose status is `done` or `stopped`, do not start: a scheduled wake-up can outlive its run. Say so, end the loop with `ScheduleWakeup` `stop: true`, and stop. (The owner reruns a stopped phase by clearing the marker with `node .claude/hooks/run-marker.mjs clear` and starting the loop again.)
2. Run `node .claude/hooks/run-marker.mjs start <plan> <phase>`. It prints the marker (with its `ledger` path) for a new run or for this run already running. A non-zero exit means no run: report its message and stop. Never clear a marker, commit or revert the owner's changes, or switch branches to get past it.
3. Load `superpowers:subagent-driven-development` with the Skill tool if its text is not already in this context (after a restart or a compaction it is not). Follow it for this phase's tasks only, with these overrides:
   - The ledger is the marker's `ledger` path. Create it if missing, with that skill's identity first line. If it exists and is scoped to an earlier phase, add a `## Phase <phase> run` section at its end instead of a new file; a resumed run keeps writing in its own section.
   - No worktree, no new branch: commit to the current branch. The owner chose this branch by starting the run.
   - Run that skill's scripts (`sdd-workspace`, `task-brief`, `review-package`) by the absolute path the loaded skill gives; task IDs are the phase's (`task-brief <plan> D1`).
   - Its pre-flight scan covers this phase's tasks only; its table and rulings go in the ledger.
   - Its final whole-branch review is replaced by the phase-level review in section 3. Do **not** run its finish step: no workspace deletion, no `finishing-a-development-branch`. The ledger stays for the owner.
   - Its "stop and ask" cases become the parked steps of section 7 or the hard stops of section 9. Never ask the owner anything.
4. On a new run, the first ledger line of the run is `run: start — phase <phase>, base <sha>, pre-existing untracked: <list or none>` (`<sha>` from `git rev-parse HEAD`, untracked files from `git status --porcelain`). That sha is the phase BASE for the phase review.

## 3. One step per wake-up

Each wake-up: run section 2, read the ledger section of this run and `git log --oneline <base>..HEAD`, decide the single next step, do it, and ledger it as `run: wake — <step>` with the time. Then pace (section 4). One step is: ledger the result that woke you and send the one dispatch it leads to (an implementer's DONE leads to its review package and review); or, with no new result, send the next dispatch the ledger shows is owed.

The order:
1. Pre-flight scan (once).
2. For each task, in plan order: implementer → its review by `task-reviewer` → fix rounds under that skill's fix-loop rules (read its `references/fix-loop.md` before every round; 5-round cap; rounds 1–3 resume the same implementer, so ledger every agent id) → the task's completion line. Never start a task while the previous one has open Critical or Important findings that are neither fixed nor parked with a ruling.
3. Phase gate: dispatch `gate-runner` and ledger its summary block. `GATE: PASS (flake)` counts as passed.
4. Phase-level review: one `review-package <plan> <base> HEAD` over the whole phase, reviewed by `task-reviewer`, briefed on the cross-task seams (what one task produces and another consumes) and pointed at the ledger's deferred minors and parked lines.
5. At most one fix wave: one implementer with every open finding (the phase review's, a failed first gate's failures, queued security findings), then one scoped re-review. Residual findings are adjudicated as that skill's breaker says. There is no second wave.
6. If code changed since the gate (or the gate failed), dispatch `gate-runner` again.
7. Close-out: one docs implementer adds the phase to `CHANGELOG.md` under `## [Unreleased]` and updates the latest `docs/SESSION_HANDOFF_*.md`, then commits. Never the plan file: its progress is the owner's close-out after the run.

Ledger every dispatch as `run: dispatched — <role> <task>, agent <id>, model <m>, <time>` and every result as `run: result — <role> <task>: <status or verdict>`. A dispatch with no result line is in flight.

**Implementer dispatches** (`subagent_type: general-purpose`) carry, besides that skill's template: the brief path and report-file path; the ledger path; "Commit with Conventional Commits, staging named paths only; never push, tag, deploy, migrate, run the dev server, read `.env.local` or run `prettier`"; "Never call `run-marker.mjs` and never touch `.superpowers/sdd/run-phase.json`"; and "If a tool call is refused with a message starting `run-guard:`, follow that message instead of working around it: for an ask-first edit, add the `Parked:` line it gives to the ledger with the Edit tool and finish the rest of the task; for an owner stop point the task cannot finish without, stop and report BLOCKED quoting the message." Reviews use `subagent_type: task-reviewer` with the brief, the report file, the diff file and the plan's Global Constraints copied verbatim. Gates use `subagent_type: gate-runner`.

## 4. Pacing

End every turn, while anything is owed, with `ScheduleWakeup`: `delaySeconds` 1200–1800, `prompt` the same `/loop /run-phase <plan> <phase>` input verbatim, and a one-line `reason`. Never poll with short delays: a subagent's completion wakes the session on its own, so the timer is only a fallback. Never ask the owner whether to continue, and never post progress summaries.

A fallback wake-up that finds a dispatch still in flight does nothing but write `run: waiting — <dispatch>` and reschedule; it is not an idle wake-up. A dispatch is lost when the session restarted after it was sent (a restart kills every subagent; a compaction does not) or when it has been in flight for more than two hours: ledger `run: lost — <dispatch>` and dispatch the same step again, under section 10 if tracked files are dirty. Never run two implementers at once.

## 5. Models

Route every dispatch by `docs/MODEL_ROUTING.md` (work shape × stakes) and pass `model:` explicitly, even when the agent file sets one. The phase-level review is the "final whole-branch review" row. A routing that differs from the plan's tier tag gets a `Ruling:` line.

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
- three wake-ups in a row added no commit and no ledger line other than `run: idle` while no dispatch was in flight. Ledger such a wake-up as `run: idle <k>/3`; `run: waiting` lines do not count.

To stop: ledger `run: stop — <reason>`; run `node .claude/hooks/run-marker.mjs stop "<reason>"` as a command on its own (no `cd`, no chaining, no backticks or `$` in the reason, because the guard exempts only that exact form); send a `PushNotification` `Phase <phase> stopped — <reason>`; end the loop with `ScheduleWakeup` `stop: true`; and report the reason, the commits so far, and every `Ruling:`, `Parked:` and `Security: dismissed` line.

## 10. Restart

If tracked files are dirty when a run resumes, they are the interrupted step's partial work: ledger `run: resumed with partial work in <files>` and brief the next implementer of that task to inspect `git diff` and continue from it. Never discard, stash, revert or commit them yourself.

## 11. Finish

When the gate has passed and the close-out is committed:
1. Ledger `run: done`, then run `node .claude/hooks/run-marker.mjs done` as a command on its own.
2. Send a `PushNotification`: `Phase <phase> done — <n> commits, gate <files> files / <tests> tests, <r> rulings, <p> parked` (`<n>` from `git rev-list --count <base>..HEAD`).
3. End the loop with `ScheduleWakeup` `stop: true`.
4. The final message lists: the commits (`git log --oneline <base>..HEAD`); the last gate block; every `Ruling:` line in order with its cost if wrong; every `Parked:` line; every `Security: dismissed` line; and the owner's next steps: approve or reject each parked step, run `/claude-security scan my branch at medium` before a push, then push when ready.

## 12. Never

Never push, tag, open or merge a pull request, release, deploy, migrate, run the dev server, read `.env.local`, or run `prettier`. Never edit `docs/MODEL_ROUTING.md`, `docs/specs/**`, another `SKILL.md` or the plan file. Never clear or edit the marker by hand, and never let a subagent call `run-marker.mjs`. Never work around a `run-guard:` refusal: park the step or stop the run.

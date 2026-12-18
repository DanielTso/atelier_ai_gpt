# Session Handoff — 2026-11-20

_Authoritative current-state bootstrap. Read this first, then the project `CLAUDE.md` for how the code works. Supersedes `docs/handoffs/SESSION_HANDOFF_2026-11-18.md` for project state; that file's "After the laptop reset" checklist, "Gotchas", Phase A–C table and "Owner to-dos" still apply unchanged._

## TL;DR — where the project is

- **Audit remediation (`docs/plans/2026-11-12-audit-remediation.md`): Phases A, B, C, R and D are done (D released as v4.58.0 on 2026-12-16); E, the Final gate and the Fable whole-branch review remain.**
- **Phase R (this session)** fixed the seven findings of a `/code-review` of Phases A–C. Four were gaps in B1's server-side turn persistence. Five tasks (R1–R5) plus one fix wave, each independently reviewed.
- **Phase R gate on `c975623`:** typecheck 0, lint 0 errors / 23 warnings, cold build OK, **174 files / 1567 tests** (two consecutive clean runs; see "Flaky test" below).
- **Released as v4.56.0 (2026-11-20, owner request)** — Phases A–C and R, pushed to `master` (auto-deploys). Migrations `0022`–`0024` were applied to production first (`drizzle.__drizzle_migrations` = 25 rows; `0022` found 0 duplicate chunks; `0024` dropped an empty `chat_topics` with no dependents). The Fable whole-branch review did **not** run before this release.
- **v4.56.1 (2026-11-26):** docs-only follow-up — `CLAUDE.md` trimmed and the env template moved to `.env.example` (from a `/doctor` pass). No code change.
- **v4.56.2 (2026-12-14):** docs-only — the phase loop harness design and plan.
- **Phase loop harness (`docs/plans/2026-12-14-phase-loop-harness.md`): built, reviewed, accepted and released as v4.57.0 (2026-12-16).** Start a run with `/loop /run-phase <plan> <phase>`. Acceptance (2026-12-14, on a scratch branch since deleted):
  - The guard refused a push from Bash and from PowerShell, an edit of `docs/MODEL_ROUTING.md`, and a subagent's call to the marker tool; the main session could still stop and clear a run.
  - Run T (two tasks) finished unattended in about 12 minutes: both tasks implemented and reviewed, gate `PASS (flake)` through `gate-runner` with the guard on, phase review clean, one step parked, marker `done`.
  - Run U (a task that needs a push) stopped cleanly with its reason recorded; nothing reached GitHub.
  - A scheduled wake-up for the already-stopped phase re-entered the skill and ended without restarting it.
  - **Not tested:** a session restart in the middle of a run (the owner skipped it). The first real run is its test: if the session restarts, the start line should say "A phase run is unfinished…"; type `resume`.
  - **Not confirmed:** whether desktop notifications appear (the tool only reported that no phone push was sent, Remote Control being off). No implementer was refused by the guard inside a run — the written rules stopped them first.
  - Known limits are in the spec ("Known limits, accepted"): the guard matches command text and does not stop deliberate evasion.
  - First real use: `/loop /run-phase docs/plans/2026-11-12-audit-remediation.md D` ran on 2026-12-16; see the Phase D bullet below.
  - For D1: the flaky `tests/hooks/page-message-actions.test.tsx` fails with `Unable to find role="button" and name "Project options for Tower"` and `Timed out in waitFor` under full-suite load (a 1 s lookup timing out); it passes 20/20 alone.
- **Phase D (2026-12-16, unattended run; released as v4.58.0 the same day):** docs and dead-code cleanup after v4.57.0 (`7d8da90`), no application behaviour change and no migration. Its CHANGELOG entry is `[4.58.0]`. The pre-release gate on `5d03637` repeated the figures below. Not run before this release: the `claude-security` branch scan (owner-triggered) and the Fable whole-branch review (it follows Phase E).
  - `b82b07d` D1: dead files, exports, CSS variables and stale comments removed; `@vitest/coverage-v8` added; two packages moved to devDependencies; `packageManager` and `.nvmrc` set; `tests/audit-tmp/` excluded from git, vitest, tsconfig and eslint; `sqlite.db` untracked; two end-to-end locators made role-based.
  - `b309896` D2: `README.md` rewritten; `CLAUDE.md` and `docs/architecture/*.md` corrected against the code (K1–K31); new `docs/architecture/overview.md` with a Mermaid diagram; `.env.example` lists every variable the code reads.
  - `84b53d9` D3: 69 files moved with `git mv` (four live handoffs to `docs/handoffs/`, the rest to `docs/archive/`, mapped in `docs/archive/README.md`); `docs/SESSION_HANDOFF.md` is now a pointer.
  - `9f9681b`, `e8144ad`, `32d887e` fix wave: fifteen small corrections from the reviews (one Important: `CLAUDE.md` still offered the removed `text-ink` utility), an eslint ignore for `coverage/` and `.claude/skills/`, a dead prop removed, and a file-wide 5 s async lookup timeout for the flaky `tests/hooks/page-message-actions.test.tsx`.
  - **Final gate on `32d887e`: PASS** — typecheck 0 errors, lint 0 errors / 15 warnings (23 at the start of the phase), cold build OK, **179 files / 1819 tests**, 0 failed. The first phase gate on `84b53d9` passed under the flake rule (2 failures in that one file, 20/20 alone).
  - Four steps were parked because they touch owner-approval files; the owner approved all four at 12:56 MST during the run, and they were applied after the run ended (the guard keeps those files locked while a run is active): (1) the link at `docs/MODEL_ROUTING.md:42` now points at `docs/archive/plans/`; (2) 26 shipped specs moved to `docs/archive/specs/` — four stay in `docs/specs/`: the model-registry and grounded-cited-answers designs (cited by live docs), the phase-loop-harness design (cited by `CLAUDE.md` and its plan) and the living-canvas design seed (not built yet); (3) handoff paths corrected in the harness design spec and in the plan file, whose Phase D checkboxes and Progress section are also updated — archived specs keep their text as written, like every other archived file; (4) the run-phase skill's close-out step now names `docs/handoffs/`.
  - Release record (v4.58.0): pushed 2026-12-16 (`4a4c224`); production deployment Ready and aliased to `atelier-ai-app.vercel.app` (`/` redirects to `/login`, an unauthenticated `POST /api/chat` returns 401). CI failed six times at "Initialize containers" during a Docker Hub outage (no step of ours ran) and passed on the seventh attempt on 2026-12-17, every step green including the end-to-end job — the first run of D1's two new locators. GitHub release published 2026-12-17.
  - Still not verified: the Mermaid diagram (read as valid by two reviewers, not rendered; look at it on GitHub); the flaky-test fix has four clean full runs behind it (three local gates and CI), which is consistent with the fix but not proof.
  - Harness first-run observations: the session's context was compacted once mid-run and the run resumed from the ledger; a true session restart mid-run still has not happened. The guard refused several commands whose text named protected paths (an implementer's commit messages, one of the controller's chained commands); each was reworded, none was worked around.
- **v4.58.1 (2026-12-17): one turn-persistence fix, found by a formal check.** A trial of the `pstack` plugin (installed at local scope with its session hook off; the plugin itself is not tracked) ran its `create-formal-verification-skill` on turn persistence. The TLA+ model found, and a replay on the real recorder confirmed, that a turn whose text had not changed since its last checkpoint skipped the compare-and-set in `persist()`, so it never noticed a second tab's regenerate or Delete taking its row and reported that row's id at finish. Fix `dd3ad68`: `persist()` always runs the compare-and-set (one extra small UPDATE per reply, awaited before the finish chunk). Reviewed by Opus (code correct; docs corrected in `56a8066`; two more route tests in `83d70bd`), gate on `3d936bb`: 179 files / 1828 tests. The model is kept as the project skill `chat-turn-persistence` (`947521d`, `3d936bb`): `bash .claude/skills/chat-turn-persistence/run.sh`, about 30 s, needs Java (Temurin 21 JRE was installed on this PC for it). Use it before and after touching `src/lib/chatTurn.ts` or `src/lib/chatTurnDb.ts`. Trial reports: `.superpowers/sdd/pstack-trial/` (local, not tracked).
- **Next action:** look at the diagram in `docs/architecture/overview.md` on GitHub; then Phase E, the Final gate and the Fable whole-branch review. The second pstack experiment (`interrogate`) is planned alongside that review. (The release's live checks below still apply to v4.56.0.)

## What Phase R changed

| Task | Finding | Change | Commits |
|---|---|---|---|
| R1 | 1 | A send waits for the chat's history load; refused, draft kept, if the load fails | `709f4a5` |
| R2 | 2, 4 (client half) | The reply row is written at first savable content and checkpointed while it streams (tool-input start, tool call, step end, every 3 s) | `18f8155`, `48dad0a` |
| R3 | 4 (server half) | `vercel.json` enables request cancellation for `/api/chat` | `7e41b7c` |
| R4 | 3, 5 | Regenerate/Delete keep a generated image an artifact still embeds; stale `pending/` uploads are swept (next upload in that scope after 1 h; chat delete) | `ddf301e` |
| R5 | 6, 7 | Client caps the `/api/embed` body at 500,000 chars; two regenerate comments corrected | `5f38f6a` |
| Fix wave | phase review | Checkpoint updates are compare-and-set, so a turn whose row was taken over stops writing; title backfill skipped while a turn streams; usage and send-path docs corrected | `0bd2cf2`, `82c47da`, `c975623` |

## v4.56.0 release record (2026-11-20)

Done:

- **Release steps 1–2:** read-only pre-checks (0 duplicate chunks of 1,730; `chat_topics` empty, no dependents; every `usage_events` purpose passes the new CHECK), then migrations `0022`–`0024` applied with `drizzle-kit migrate` and verified (25 rows, unique index present, table dropped, CHECK widened, chunk count unchanged).
- **Push and deploy:** `master` = `589e82b`, tag `v4.56.0`, GitHub release published. Production deployment `atelier-8f9yesng7` is Ready and aliased to `atelier-ai-app.vercel.app`. CI passed.
- **`vercel.json` accepted:** the deploy build reported no unmatched `functions` pattern (Vercel fails the build on one).
- **Stop cancels on production (finding 4, verified live):** a chat-less Haiku request for a 2,000-word essay, with the connection dropped after 4 s, wrote no `usage_events` row after 90 s. A short control request that ran to completion wrote its row (2,848 in / 10 out). The function is terminated on disconnect, as R3 intended. The control left one tiny `usage_events` row with no chat.
- **Headers and gate:** `connect-src 'self'` plus the Supabase origin, `frame-ancestors 'self'`, no `X-Powered-By`, HSTS, nosniff, Referrer-Policy, Permissions-Policy. `/` redirects to `/login`; an unauthenticated `POST /api/chat` returns 401.
- **Release step 4:** the embeddings backfill embedded the 5 missing messages; 0 remain.

Still open (owner):

1. **In-app smoke** (needs a logged-in browser): switch chats mid-reply, press Stop, close the tab mid-reply, Review Focus 1–4. Each partial reply should be saved to the chat it was sent from, and a follow-up should land after it.
2. **Closing the tab now cuts the reply** (the partial is saved). This is the behaviour the route always documented; switching chats inside the app still never cuts a reply. If the owner wants a closed tab to let the reply finish, replace cancellation with an explicit stop endpoint.
3. **Pending-upload sweep against real Storage:** the sweep lists `attachments/<id|compose>/pending` without a trailing slash. Unit-tested with mocked Storage only.
4. **Release step 5:** add the Vercel WAF rate-limit rule on `POST /api/auth`.
5. **Owner decisions** carried from the 2026-11-18 handoff: repricing historical `usage_events` rows, and legacy hybrid PDFs' page stamps.
6. **Build warning:** `"engines": { "node": ">=22" }` makes Vercel build on Node 26.x instead of the project's 24.x setting. This predates the release; pin `"node": "24.x"` if 26.x causes trouble.

## Known gaps left open (recorded in the plan under Phase R, "Recorded, not fixed")

- A reply stopped during its **first step writes no `usage_events` row** (token counts are only known at step end). With cancellation on this becomes the common Stop case. The provider invoice is right; the in-app ledger under-counts.
- A killed function leaves no usage row for that turn, and loses the text after its last checkpoint.
- Four rare turn-persistence residuals: a `save` or `update` that fails after its commit; a same-text take-over; a superseded turn stopped in a second tab linking its images to the other turn's row. Closing the last two properly needs a row-ownership column (a migration). After v4.58.1 a take-over or Delete that happens before the turn finishes is noticed even when the text is unchanged; still missed: a take-over that writes identical text (most likely two image-only replies, which both store empty text), one followed by a DB error on the final confirming write (the id is still reported, so an ordinary DB error never drops image links), and one that lands after the confirm.
- An abandoned extraction upload in a chat that is never uploaded to again and never deleted stays in Storage.

## Flaky test (take into Phase D1's test-hygiene sweep)

Phase D's fix wave addressed this (a file-wide 5 s async lookup timeout, commit `32d887e`); the paragraph below is kept as history.

`tests/hooks/page-message-actions.test.tsx` fails 1–3 tests in some full-suite runs (3 of 5 runs today) and passes alone and in `tests/hooks` alone. The failures are in "Project settings (D1)" (opening the dialog from a menu) and once in "Delete on a message sent this session"; they fail after 2–4 s, well under the 15 s test timeout, and only in slow runs (219–296 s; the two clean runs took 142 s and 154 s). An implementer reproduced the same failures on the pre-Phase-R baseline. The error message was not captured. Likely cause, unconfirmed: Testing Library's 1 s `findBy`/`waitFor` default under CPU contention from the PGlite files.

## Quick links

- Plan: `docs/plans/2026-11-12-audit-remediation.md` (Phase R section, Release steps) · Audit: `docs/audits/2026-11-12-full-audit/`
- Routing: `docs/MODEL_ROUTING.md` · Prior handoff: `docs/handoffs/SESSION_HANDOFF_2026-11-18.md`

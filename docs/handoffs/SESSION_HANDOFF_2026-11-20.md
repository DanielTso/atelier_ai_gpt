# Session Handoff — 2026-11-20

_Authoritative current-state bootstrap. Read this first, then the project `CLAUDE.md` for how the code works. Supersedes `docs/handoffs/SESSION_HANDOFF_2026-11-18.md` for project state; that file's "After the laptop reset" checklist, "Gotchas", Phase A–C table and "Owner to-dos" still apply unchanged._

## TL;DR — where the project is

- **Audit remediation (`docs/plans/2026-11-12-audit-remediation.md`): Phases A, B, C, R and D are done (D released as v4.58.0 on 2026-12-16). Phase E is released as v4.59.0 on 2026-12-18 (43 commits after v4.58.1, `1f8db87..8b17b62`). Migration `0025` is applied; production is at `0000`–`0025`.** What it changed: "What Phase E changed" below. What was done to release it: "Phase E release record (v4.59.0, 2026-12-18)" below.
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
- **Phase E (2026-12-17 evening to 2026-12-18 early morning MST, unattended run `/loop /run-phase docs/plans/2026-11-12-audit-remediation.md E`):** seven dispatches (E1a, E1b, E1c, E2a, E2b, E3, E4), each independently reviewed and fixed until clean, then a phase gate, an Opus phase review, one fix wave with a correction round, a scoped re-review and a second gate. Gate on `98c0afc`: typecheck 0 errors, lint 0 errors / 13 warnings, cold build passes, **201 test files / 2230 tests**, 0 failed. Final gate on `8b17b62` (independent gate runner, clean tree): typecheck 0 errors, lint 0 errors / 13 warnings, cold build passes, **201 files / 2314 tests**, 0 failed. The `claude-security` scan of `1f8db87..3f49ce7` at medium effort found 0 findings (10 of 10 researchers). The pstack `interrogate` adversary panel (three seats, each finding proven by a run) found four defects, all fixed. The Fable whole-branch review's verdict was "Fix first" (0 Critical, 2 Important, 6 Minor). The final fix round (`0ac0c5c..8b17b62`, six commits, "Deferred to the fix round after the whole-branch review — done" below) answered all of them. The chat-turn-persistence formal check (`run.sh` and the replay) gives the same results as at v4.58.1. The run's ledger is `.superpowers/sdd/2026-11-12-audit-remediation/progress.md` ("## Phase E run"); the task reports sit beside it (local, not tracked).
- **Follow-up round after v4.59.0, released as v4.59.1 (2026-12-18):** `git log --oneline 8040238..HEAD` — `d10c399` (one linear scanner for attachment blocks), `6cd2f0b` and `7d2b967` (`useLocalStorage` persists a value only after a real `set`, audit F4), `0f2e448` (eleven route-only reads moved out of `src/app/actions.ts`, `getChats` and `getSettings` deleted, the allow-list now empty), `91a2f9c` (a flaky preview test fixed), `a5f9593` (the owner-approved `chat-turn-persistence` `SKILL.md` update: drift only, no code bug, all 10 TLC configs and the replay as expected), then a docs commit (`2eb1096`). Each unit was reviewed by the round's Opus driver before it was committed; the range was not scanned by `claude-security`. Independent gate on `2eb1096` (clean tree): typecheck 0 errors, lint 0 errors / 13 warnings, cold build passes, **201 files / 2345 tests**, 0 failed. Released on the owner's instruction ("release it when the gate passes"); no migration. The CI run on the docs-only commit `8040238` failed once in the flaky preview test and passed on a re-run of the same commit. Release record: commit `586d2eb`, tag `v4.59.1`, pushed at 10:26 MST; production deployment `atelier-a28xbm2yn` Ready after a 40 s build and served by `atelier-ai-app.vercel.app` (without a login: `/` redirects to `/login`, `POST /api/chat` and `GET /api/documents` return 401); CI run `50349410747` passed on the first attempt, every step green, end-to-end included; GitHub release `v4.59.1` published. Not checked on production: anything behind the login.
- **Second follow-up round after v4.59.1, released as v4.59.2 (2026-12-18).** `git log --oneline a7c6e0f..HEAD` — `b1c74ab` (rerank candidates go to the model as a JSON array), `e86ed5e` (the composer's message-index badge reworded: "<n> messages indexed" / "Message search off"; an owner-approved extra, not one of the five), `25a0eec` (every server action checks its arguments at the door; a malformed `chatId` on `/api/chat`, `/api/summarize` and `/api/embed` is now a 400), `9fdc668` (the reply recorder keeps the row through writes whose outcome is unknown), `681d0c9` (the recent-message window's step back is bounded), `1a58291` (`eslint-plugin-react-hooks` 7.0.1 to 7.1.1, lint 0 errors / 10 warnings), `b27a22e` (the `chat-turn-persistence` formal check follows the recorder), then the docs commit (`0bd5283`). Each unit was reviewed by the round's Opus driver before it was committed; the range was not scanned by `claude-security`. No migration. The CHANGELOG section is `[4.59.2]`. Verified: the driver's per-unit test runs; the formal check, run again by the controller on `0bd5283`, 14 of 14 configs as expected, and the replay on the real recorder exit 0 (the lost-acknowledgement case keeps the row and the whole reply); the independent gate on `0bd5283` (clean tree): typecheck 0 errors, lint 0 errors / 10 warnings, cold build passes, **202 files / 2497 tests**, 0 failed. Released on the owner's instruction ("release it when the gate passes"). What each fix leaves open is in "Phase E: known gaps left open" below.
- **Next action:** nothing is waiting to be released. The owner's list that is still open: the chunk backfill (`--dry-run` first), the browser checklist, and a look at the diagram in `docs/architecture/overview.md` on GitHub. (The release's live checks below still apply to v4.56.0.)

## What Phase E changed

Full list: `CHANGELOG.md`, `[4.59.0]`. Commits by dispatch (each group was reviewed until clean):

| Task | Scope | Commits |
|---|---|---|
| E1a | Back-end lows from the plan (memory-suggestion accept, settings cache and write allow-list, memory-suggest prompt fill, PDF and image byte checks on `/process`, http(s)-only web URLs, project and document Storage sweeps) and migration `0025` | `015c3c0`, `9c5cd0f`, `3150212` |
| E1b | `/api/chat` links `generate_image` images to the reply row itself; the client action that took a Storage path is gone; image clean-up on a failed row write | `2cc848c`, `f4035d9`, `c9fa137`, `1792c5f`, `95b5ef0`, `30536e0` |
| E1c | Project ids taken from the chat row at write time; expired attachment and document links re-signed; 8000 px image bound; provider errors and the recent-message window; replace commits, the reaper and status writes made safe to retry; the owner-run chunk backfill | `c090c37`, `f3faa96`, `62b7c70`, `db0a62c`, `fabc6a4` |
| E2a | Keyboard, focus, dialog descriptions, palette and lightbox as dialogs, mobile sidebar | `3f37aea`, `9826f3c`, `ed922eb` |
| E2b | Shared document list, re-sign on open, Stop while pending, follow-up chips, drag throttling, tokens and other front-end edge cases | `0aa8f8a`, `615cfa2`, `e568615`, `99f8fb3`, `e536568` |
| E3 | Forged source headers, citation markers and section openers neutralized in prompt text | `b30a416`, `a30c9f2` |
| E4 | Phase C and D review follow-ups: document writes moved out of the server-action file, dead embedding helpers removed, the ignored project id dropped from two requests | `7d3051b`, `dace697`, `afb64a2`, `b28859a`, `fc192c7` |
| Fix wave | Phase review: seven more route-only writes moved, attachment ownership and unique object paths, attachment text and file names in prompts, review minors | `5bcbce2`, `abbfc72`, `bc0b38d`, `193321f`, `b9542ec`, `8750bf5`, `98c0afc` |

What changed, by area:

- **Chat turns.** `/api/chat` links the images the `generate_image` tool makes to the reply row itself (`src/lib/image/turnImages.ts`; `linkGeneratedImages` in `src/lib/chatTurnDb.ts`). Each link is compare-and-set on the text the turn last wrote, while the reply streams and again at turn end. A turn the recorder marks superseded takes its links back. The client writes no row for these images.
- **What a browser can call.** The writes only route handlers and server modules make moved out of `src/app/actions.ts` into server-only modules: `src/lib/chatTurnDb.ts` (chat-turn message rows, image links, the chat summary), `src/lib/embeddingRows.ts`, `src/lib/memorySuggestionRows.ts`, `src/lib/image/imageRows.ts`, `src/lib/artifacts/artifactRows.ts` (which, since the fix round, also holds `deleteArtifact` and `getArtifactVersionPaths`) and `src/lib/documentIngestDb.ts`. `saveMessageAttachments` now checks that the message belongs to the chat. Attachment objects are stored at `attachments/<chatId>/<messageId>/<i>-<8 hex>-<name>`, with no overwrite. The document preview's "Open original" link shows only for a ready document.
- **Untrusted text in prompts.** Forged source headers, citation markers and section openers are neutralized in retrieved chunks, `read_document` windows, semantic context and attachment blocks (`src/lib/promptSafe.ts`). Attachment text is neutralized in full; other past messages keep their real citation markers. File names are escaped in the attachment files metadata line.
- **Spend by project.** Title-generation usage rows on a project chat now carry the chat's project; before, they carried none. Usage, artifact and message-embedding rows take the project from the chat row when they are written; a usage row with no chat keeps the project it was given.
- **PDF gallery thumbnails** load through the same-origin proxy. Each visible one is an authenticated function invocation that downloads the file (lazy, cached five minutes).
- **Owner-run script.** `scripts/backfill-chunk-embeddings.ts` embeds chunks left keyword-only by an ingest that stopped early and clears the "Embedding stopped early" note. The app and CI never run it. How to run it: `.superpowers/sdd/2026-11-12-audit-remediation/task-E1c-report.md`, "Item 7".
- **Front end.** Rows and cards open from the keyboard; hover-only controls show on keyboard focus; the palette and lightbox are dialogs that hold and return focus; every dialog has a description; the mobile sidebar hides the hamburger while open and still slides; the Files rail and documents dialog share one list; Stop appears while a request is pending; follow-up chips keep their reply and their order; Escape asks before discarding a draft and is ignored during an IME composition; a saved default model survives an empty model list; a deleted document no longer comes back from an in-flight load. The full list is in the CHANGELOG.
- **AI SDK dependency (a watch item).** Turn persistence relies on `streamText`'s `experimental_transform` (`createAssistantTurnRecorder`), verified against `ai@6.0.230`. `package.json` says `^6.0.86`, so `npm update` can move it. Any AI SDK upgrade must re-verify: the transform itself, the order of `tool-result` parts through it (`src/lib/chatTurn.ts:276-277`), `stop()` while a request is still `submitted`, and whether an in-flight tool call is awaited after an abort. The same warning sits in `docs/architecture/data-flow.md` ("Chat turns").
- **Not done.** The document preview's PDF iframe gets no sandbox attribute, because Chromium does not render a PDF in a sandboxed iframe. (`eslint-plugin-react-hooks` was pinned at 7.0.1 here, an open item; fixed after v4.59.1 (`1a58291`): the override is now 7.1.1, each site the React Compiler rules flag keeps its code with a line-level disable and its reason, lint 0 errors / 10 warnings. Stays open: the flagged effects were not rewritten; each is kept as it was, with its reason beside it.)

### Not proven in this environment

- Row-lock ordering under real concurrency: `linkGeneratedImages` against `replaceAssistantReply`, and the `FOR SHARE` project-id subquery against `moveChatToProject`. PGlite has one connection; reviewers found no inversion by reading.
- Whether the AI SDK waits for an in-flight tool call after an abort. That decides whether an image still uploading at Stop is removed at once or left for `deleteChat`'s sweep.
- That real Supabase Storage refuses a no-overwrite write to an existing path. The tests use a strict fake. With the random path segment a collision is not reachable in practice.
- Nothing from E1b, E2a or E2b has been seen in a browser. See the owner's browser checklist below.
- The end-to-end specs first run in CI at the push of this release. The palette's markup changed; every locator was read against it and still matches.

### Phase E: known gaps left open

- Image wrong links after an identical-text take-over (most likely two image-only replies, which both store empty text): the turn ends owning the row, the take-back write fails, or the function dies before it settles. The loss (a checkpoint write that committed and then threw marked the turn superseded and took its own images back) is **fixed after v4.59.1 (`9fdc668`)**: the recorder keeps every text the row may hold and compares on all of them. Stays open: the identical-text take-over (it needs an ownership token column, a migration), slightly wider while a write is uncertain; pending images of an unconfirmed turn are linked only on the written text and the last attempted text.
- Fixed after v4.59.1 (`b1c74ab`): the rerank prompt took raw chunk bodies and past-message content joined by blank lines, so a chunk could forge another candidate's entry. Candidates now go in as a JSON array of `{index, text}`, the query as a JSON string, after a note that they are data. Stays open: a chunk can still argue for its own score in plain words.
- A forged page anchor in a document's own text can misplace pages within that document.
- Brace and angle-bracket opener forgeries of a source header are not caught, nor homoglyphs, full-width letters and digits, HTML entities, or a forgery split across a chunk boundary.
- Nothing ties a citation to the chunks the turn retrieved: the chip resolves any document id in the project.
- Attachments on a send stopped before the first byte are lost on reload, even when the server saved the user row.
- Recorded, not fixed: a user row with no reply when context assembly throws after the save (predates the phase); the request-start project id passed to the tools is now a dead parameter; the project Storage sweep is awaited after the delete (moving it into `after()` is the follow-up); `idx_artifact_versions_artifact_id` is now redundant with the new unique index; dialogs other than the palette and lightbox still drop focus to the page on close; only the opened document is re-signed.
- Fixed after v4.59.0 (`6cd2f0b`, `7d2b967`): audit F4 — `useLocalStorage` wrote the initial value and then the stored value on first mount over a stored value (two writes, two broadcasts). A value is now persisted only after a real `set`; the echo-loop guard stays.
- Known and not fixed in this release: the composer is disabled while a reply streams (`ChatInputArea.tsx:587`). Kept on purpose; `CLAUDE.md` describes it.
- Known and not fixed in this release: the project and chat lists have no loading state.
- Fixed after v4.59.1 (`25a0eec`): server-action arguments (prior S6). Every action that takes parameters parses them first against a Zod shape guard in `src/lib/actionArgs.ts` and throws a fixed `Invalid arguments` before any database or Storage access; the project context and defaults objects are strict (`updateProjectDefaults` used to spread its argument into the row update); `tests/unit/actions/action-args.test.ts` fails on any action without a schema. The chat, summarize and embed request schemas take a positive integer `chatId`. Stays open: shape guards only, not ownership or business rules (a single-user app); `getMonthlyUsageByModel` accepts any number at the door and clamps inside; `refreshSignedUrls` still answers an empty list for a well-shaped but meaningless request.
- Fixed after v4.59.1 (`681d0c9`): the recent-message window stepped back past its cap when replies run consecutively. The step back is bounded by `RECENT_SLACK` (4, a window of at most 64), then goes forward to the first user message after the cut, and an untrimmed history that opens on a reply starts at its first user message. Stays open: a request with no user message near its end still opens on a reply (the app's own sends cannot produce one); when the keep size follows the summary boundary and the forward step fires, the replies it drops are in neither the summary nor the window (it takes more than four consecutive replies right after the boundary).
- Open after the recorder fix (`9fdc668`), by design (`.superpowers/sdd/2026-11-12-audit-remediation/followups2-design.md`, 1.8): a first `save` whose INSERT committed and then threw is saved again, leaving an orphan partial assistant row before the real reply — `getRegenerateTarget` refuses to regenerate the real reply (409) until the orphan is deleted, and a stopped turn's `getAssistantReplyId` can find the orphan (closing it takes the same token column as the identical-text take-over); a final write never acknowledged in two attempts (or one that fails every time) reports no id, so that reply gets no embedding, no client-saved Gemini `file` parts and no Delete or Regenerate until a reload, and text after the last acknowledged write is missing if neither attempt committed (new with this fix; before it the id was reported and the same text was missing); a regenerate whose first `replaceAssistantReply` committed and then threw is run again and leaves the old reply's Storage objects until the chat is deleted; after a thrown checkpoint the next one resends the older snapshot, so a function killed right then loses one more checkpoint interval; and the old ones: a take-over or Delete after the final acknowledged compare, the stopped-turn client lookup, a function killed mid-stream.
- Fixed after v4.59.0 (`0f2e448`): the 13 allow-listed route-only reads are no longer server actions. Eleven moved to server-only modules (`getDocumentById`, `getProjectDocuments` and `getDocumentRevisions` to the new `src/lib/documentRows.ts`; the rest to `artifactRows.ts`, `chatTurnDb.ts`, `embeddingRows.ts` and `memorySuggestionRows.ts`), and `getChats` and `getSettings`, which nothing called, were deleted. `ALLOWED_READS` in `tests/unit/actions/route-only-writes.test.ts` is empty.
- Fixed after v4.59.0 (`d10c399`): the display strip was quadratic on many headers with no closing marker; `scanFileBlocks` in `src/lib/fileAttachments.ts` now serves both the strip and the neutralizer in linear time.
- Known and not fixed in this release: the shared document list follows the documents dialog, not the open chat (`src/app/page.tsx:226-230`). With project B's dialog open over a chat in project A, A's citation chips do not resolve until the dialog closes.

### Deferred to the fix round after the whole-branch review — done

The fix round landed as six commits, `0ac0c5c..8b17b62`, oldest first (the sixth, `8b17b62`, is the docs for the first five):

- `0ac0c5c` — the forged-marker neutralizer ignores every invisible character: one class (category Cf, `Default_Ignorable_Code_Point`, combining marks) backs every gap in the patterns; `promptSafeLabel` strips Cf and default-ignorable characters and keeps combining marks (`src/lib/promptSafe.ts`).
- `0276707` — `deleteArtifact` and `getArtifactVersionPaths` moved from `src/app/actions.ts` to `src/lib/artifacts/artifactRows.ts`; `tests/unit/actions/route-only-writes.test.ts` now derives its guard from the source (any action no browser code imports fails unless it is one of 13 allow-listed reads, each with a reason); the `getMonthlyUsageByModel` docstring is fixed.
- `7cb16d8` — an attachment block stays recognizable whatever its file name holds: control characters, U+2028 and U+2029 are replaced in the header name and escaped in the FILES JSON, and the readers cross CR/U+2028/U+2029 and accept any header-name character up to 1024 (`src/lib/fileAttachments.ts`).
- `655363b` — the `isComposing` guard added to the artifact revise input, the chat-title rename input and the image prompt's Ctrl/Cmd+Enter.
- `0e38d62` — a failed replace of a ready document keeps its `error_message` note (`POST /api/documents/process`). Also the two items this section used to list: the `recentTail` and `generate_image` tool docstrings reworded, and two assertions that could no longer fail replaced.

Each commit was reviewed by the round's driver (one Opus agent at high effort) before it was made; one unit was sent back once because an unbounded header pattern was quadratic. The six commits were not rescanned by `claude-security`: by the owner's decision the driver's review of each unit stands in. The independent gate on `8b17b62` passed (figures in the TL;DR).

### Parked, waiting for the owner

- Done (owner-approved 2026-12-18, `a5f9593`): `.claude/skills/chat-turn-persistence/SKILL.md` is in line with E1b. Its code references and sync commit are updated, it says the server links generated images, and it says plainly that image linking is not covered by the model (the parked suggestion to extend the model was not taken). The check found drift only, no code bug; all 10 TLC configurations and the replay give their expected results. Updated again after v4.59.1 (`b27a22e`, on the owner's instruction to fix the remaining follow-ups): the model now includes the lost acknowledgement, the `IN` compare, the retry and `unconfirmed`; 14 configs, all as expected (`claim-dberror` flipped FAIL to PASS, `duprow` fails on purpose and records the duplicate-row gap), and the replay's 4 cases pass on the code and fail on each recorder patch. Nothing is parked now.

## Phase E release record (v4.59.0, 2026-12-18)

Done, in this order:

1. **Security scan.** The `claude-security` plugin scanned `1f8db87..3f49ce7` (37 commits, 201 files, about 12,868 lines) at medium effort: 10 of 10 researchers returned, 0 findings, verification status `verified`, 410 s. It reviewed the change, not the whole codebase.
2. **Whole-branch review and adversary panel.** The Fable review (the plan's Final gate, read-only, nothing run) read `1f8db87..3f49ce7` in depth and swept the audit's roughly 205 finding IDs against the tree. Verdict "Fix first": 0 Critical, 2 Important (the `deleteArtifact` gap made five doc sentences false; this handoff lacked the AI SDK upgrade warning), 6 Minor. Its five Review Focus items held, and it found no defect in migration `0025`. The pstack `interrogate` panel ran beside it with three seats (Opus, Sonnet, Haiku); the controller reran every finding. Four defects: a file name with a line break skipped the forged-marker defence, invisible characters outside category Cf got a forged marker past the neutralizer, `deleteArtifact` was still browser-callable, and Enter during IME composition sent the artifact revise box.
3. **Final fix round** (`0ac0c5c..8b17b62`, "Deferred to the fix round after the whole-branch review — done" above). Not rescanned, by the owner's decision.
4. **Migration `0025`, before the push**, applied by the controller on the owner's instruction at 09:10 MST. Read-only pre-checks were clean: 0 duplicate `(artifact_id, version)` pairs, 0 documents outside the status set, 0 messages outside the role set, 25 rows in `drizzle.__drizzle_migrations`, `idx_chunks_document_id` present, `uq_artifact_versions_artifact_version` absent, neither CHECK present, no document uploading or processing, no other active session. It was applied with `drizzle-kit migrate` over the session pooler. Afterwards the same checks showed 26 rows, `idx_chunks_document_id` gone, the unique index present, `documents_status_chk` and `messages_role_chk` present and validated, and row counts unchanged (43 artifact versions, 43 artifacts, 34 documents, 277 messages, 1730 document chunks). No version was renumbered, because there were no duplicates. `CLAUDE.md`'s "Applied to Supabase" line now reads `0000`–`0025`.
5. **Release as v4.59.0**: the CHANGELOG section stamped, the version bumped to 4.59.0.

6. **Pushed, deployed, published.** Release commit `d0d090b`, tag `v4.59.0`, pushed 2026-12-18 at 09:42 MST (`1f8db87..d0d090b`, 44 commits). The production deployment `atelier-74yw2gwo6` was Ready after a 34 s build and is served by `atelier-ai-app.vercel.app`. Checked without a login: `/` redirects to `/login`, `/login` returns 200, `POST /api/chat` and `DELETE /api/artifacts` return 401, and the CSP, HSTS and `X-Frame-Options: SAMEORIGIN` headers are present. CI run `50340936470` passed on the first attempt in about 7 minutes, every step green, including the end-to-end job (the first CI run of the changed end-to-end specs). The GitHub release `v4.59.0` is published with the CHANGELOG section as its notes.

Not checked on production: anything behind the login. The browser checklist below is the owner's.

After the release:

- Run the chunk backfill: first with `--dry-run`, then for real (`task-E1c-report.md`, "Item 7").
- Walk the browser checklist below on production.

### Owner's browser checklist (Phase E)

Collected from the ledger and the task reports. Nothing here has been seen in a browser.

Chat, images and attachments:
- Generate an image in a Claude chat and reload: it appears exactly once.
- Stop right after an image appears and reload: the image is kept.
- Regenerate a reply that has an image: the old image goes and the new one shows.
- Delete that message, then the chat, then a project. In the Supabase dashboard, the `attachments`, `documents`, `images` and `artifacts` folders for them are empty.
- Attach an image to a message in a project chat: it saves and shows after a reload.
- Attach a text file whose name contains `] -->` and a bracketed source line: the chip shows the full name, also after a reload.
- Stop while a request is pending (a project chat with documents delays the first byte): after about 0.6 s the spinner becomes Stop; the composer is usable at once; a reload shows the user message if the server saved it. Also on a regenerate (the old reply must come back and survive a reload) and on the first send of a new chat. A double click on Send must not stop the turn.
- Escape with a draft: the confirm appears and Cancel keeps the draft. During a Chinese or Japanese IME composition, no prompt. With the palette, a chat menu or the lightbox open, Escape closes only that overlay.

Documents:
- Leave a project open for more than 50 minutes (or over 1 h), then open a PDF card or a citation chip: the preview loads after one `refreshSignedUrls` call.
- Open a document's preview while it is still uploading or indexing: no "Open original" link until it is ready.
- An HTML file renamed `.pdf` is refused; a PDF with a leading byte-order mark is accepted.
- A ready document with the "Embedding stopped early" note shows it; after the backfill the note is gone. A document with both the note and failed pages shows both in the Partial tooltip and the preview banner.
- Delete a document from the Files rail right after opening the rail: it does not reappear.
- Pick or drop several files in the documents dialog: all upload.

Artifacts, images and layout:
- The Artifacts gallery shows a PDF artifact's first page through the proxy. A sheet artifact with empty cells shows them empty.
- A new blank artifact's host chat appears in Recents.
- Images: the no-key and storage 503 messages; the empty-filter state.
- Drag the artifact panel edge (in a chat and in the gallery) and the project rail edge: smooth, the sidebar still auto-collapses while the panel widens, the width survives a reload, and on touch a cancelled drag ends.
- Home: no hydration warning in the console; the greeting appears just after load.

Keyboard and accessibility:
- Tab through the sidebar (Recents, then Archived), a project landing page, the Projects grid, the Artifacts gallery, the Images studio and a document grid: the title buttons show a focus ring that is not clipped, and hidden controls appear when the keyboard reaches them. A mouse click looks as before, and a hover-revealed control does not stay stuck after a click.
- Open any "…" menu with Enter and use the arrow keys: the highlighted item takes the hover background, Delete items included.
- At phone width: the sidebar slides in and out over about 300 ms; the hamburger is never seen on top of it; opening it puts focus on Home, with no ring after a tap.
- Lightbox: page scroll is locked behind it and the layout does not shift; it still fades; Escape and an outside click close it; focus returns to the image; the fade-out does not swallow the next click.
- Command palette: Ctrl+K opens it with the cursor in the search field; Escape closes it and returns focus; Tab stays inside; a backdrop click closes it. Ctrl+K does nothing while a chat menu is open (intended); with the lightbox open it opens the palette underneath. Check focus return on production and in development (StrictMode).
- Gallery dropdowns: open Filter by with Enter, Tab to an option, press Escape: it closes and focus returns to the trigger.
- With NVDA or VoiceOver: rows read as buttons named by title; the palette reads as "Command palette, dialog"; close buttons read "Close"; each dialog reads its description.
- Tab order and native Enter/Space activation (the tests fire the click a key would send).

Settings and look:
- Save Display name, API keys and Model defaults once each on production (the settings write allow-list).
- Settings → Defaults → Save while the model list is loading or failed, or with no Anthropic key: the saved default model is unchanged afterwards. "Use first available" still clears it.
- Colours in light and dark: the chat menu's Delete items (hover and arrow-key highlight identical), the delete-confirm dialog, toasts, document status chips, the preview's warning banner, the user avatar.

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
- Four rare turn-persistence residuals: a `save` or `update` that fails after its commit; a same-text take-over; a superseded turn stopped in a second tab linking its images to the other turn's row. Closing the last two properly needs a row-ownership column (a migration). After v4.58.1 a take-over or Delete that happens before the turn finishes is noticed even when the text is unchanged; still missed: a take-over that writes identical text (most likely two image-only replies, which both store empty text) and one that lands after the confirm. Fixed after v4.59.1 (`9fdc668`): an `update` that fails after its commit (the recorder now compares on every text the row may hold) and a take-over followed by a DB error on the final confirming write (the final update is retried once; if it is never acknowledged the turn reports no id, so the take-over is no longer claimed). Still open of the first: a `save` that fails after its commit leaves a duplicate row (see "Open after the recorder fix" above). Since Phase E the server, not the client, links `generate_image` images, compare-and-set on the reply's text, so the image cases in this bullet are replaced by the ones listed under "Phase E: known gaps left open".
- An abandoned extraction upload in a chat that is never uploaded to again and never deleted stays in Storage.

## Flaky test (take into Phase D1's test-hygiene sweep)

Phase D's fix wave addressed this (a file-wide 5 s async lookup timeout, commit `32d887e`); the paragraph below is kept as history.

`tests/hooks/page-message-actions.test.tsx` fails 1–3 tests in some full-suite runs (3 of 5 runs today) and passes alone and in `tests/hooks` alone. The failures are in "Project settings (D1)" (opening the dialog from a menu) and once in "Delete on a message sent this session"; they fail after 2–4 s, well under the 15 s test timeout, and only in slow runs (219–296 s; the two clean runs took 142 s and 154 s). An implementer reproduced the same failures on the pre-Phase-R baseline. The error message was not captured. Likely cause, unconfirmed: Testing Library's 1 s `findBy`/`waitFor` default under CPU contention from the PGlite files.

## Quick links

- Plan: `docs/plans/2026-11-12-audit-remediation.md` (Phase R section, Release steps) · Audit: `docs/audits/2026-11-12-full-audit/`
- Routing: `docs/MODEL_ROUTING.md` · Prior handoff: `docs/handoffs/SESSION_HANDOFF_2026-11-18.md`

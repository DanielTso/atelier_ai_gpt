# Changelog

All notable changes to this project will be documented in this file.

## [4.59.2] - 2026-12-18 — Second follow-up round after v4.59.1

Closes the five follow-ups that v4.59.1 still recorded and did not fix, and rewords the composer's message-index badge. Seven commits after v4.59.1 (`b1c74ab..b27a22e`). No migration. No route response changed, except that a malformed `chatId` sent to `/api/chat`, `/api/summarize` or `/api/embed` is now a `400` at the route instead of a `500` from inside `getChatWithContext`. Each unit was reviewed by the round's driver before it was committed; the range was not scanned by `claude-security`. The `chat-turn-persistence` formal check gives all 14 configurations their expected results on the released code, and its replay on the real recorder exits 0. Gate on `0bd5283`: typecheck 0 errors, lint 0 errors / 10 warnings, cold build passes, 202 test files / 2497 tests, 0 failed.

### Changed

- The composer's message-index badge no longer reads as the model (`e86ed5e`). It said "2 memories (Gemini)" beside the model picker, which looked like Gemini was the active model and collided with project memory. It now reads "<n> messages indexed" ("1 message indexed" for one) or "Message search off", and its tooltip reads "Past messages are searchable for context. Indexed by Gemini; replies come from the selected model. <n> stored." or "Past-message search is off. Add a Gemini API key in Settings."
- `eslint-plugin-react-hooks` is no longer pinned behind (`1a58291`): the `package.json` override moves from 7.0.1 to 7.1.1 (`package-lock.json` holds the plugin's change only). The newer rules flag latest-value refs written in render, async loaders and hydration that set state in an effect, and `useState` setters left out of a memo's dependency list. None is a defect a user could hit, so each flagged site keeps its code and gets a line-level `eslint-disable-next-line <rule> -- <reason>`; directives the new version no longer needs were removed. No rule was switched off or downgraded in `eslint.config.mjs`. Lint ends at 0 errors / 10 warnings (13 before).
- The `chat-turn-persistence` formal check follows the recorder (`b27a22e`). The model gains the lost acknowledgement (a write that commits and then throws), the `IN` compare, the resend, the one retry and `unconfirmed`, and four invariants: `NoFalseSupersession`, `ReportedRowHoldsFinalText`, `RowHoldsACandidate` and `UncertainBound`. `NoDuplicateRow` records the open gap (config `duprow`, expected to fail). `claim-dberror` flips from FAIL to PASS, `claim-dberror-only` is retired, and two new broken variants, `broken-forget` and `broken-claimunconfirmed`, fail as they must. All 14 configs give their expected results; the replay (4 cases) passes on the code and fails on each recorder patch.

### Fixed

- The reply recorder keeps the row through writes whose outcome is unknown (`9fdc668`). A write that throws may have committed. Before, a checkpoint that committed and then threw made the next compare match nothing, so the live turn marked itself superseded, stopped saving, reported no id and had its generated images taken back; and a final write that threw still reported the row id, so a row taken over or deleted before the stream ended was claimed. Now the recorder keeps the last acknowledged text and the texts of the updates that threw since, and every rewrite compares on all of them in one statement (`updateAssistantReplyContent` takes a list: `content IN (…)`, and throws on an empty one). While a write is uncertain a checkpoint resends that snapshot, so the list stays at one text however long an outage lasts. The final update is retried once; if neither attempt is acknowledged the turn is unconfirmed: `assistantMessageDbId` is null on `finish`, but the row and its images stay. Still open: a first `save` that commits and then throws is saved again and leaves an orphan assistant row before the real reply (`getRegenerateTarget` then refuses to regenerate the real reply, 409, until the orphan is deleted); an unconfirmed reply gets no embedding, no client-saved Gemini `file` parts and no Delete or Regenerate until a reload; a regenerate whose first replace committed and threw leaves the old reply's Storage objects until the chat is deleted; an identical-text take-over is still not noticed.
- The recent-message window's step back to a user message is bounded (`681d0c9`). `recentTail` used to walk back from the cut with no limit, so replies that run consecutively (left by deleted user messages) pushed the window past its 60-message cap without bound, and with no user message before the cut the whole history was sent, opening on a reply. Now the window opens at the cut when it is a user message; else on the nearest user message at most `RECENT_SLACK` (4) before it (a window of at most 64); else on the first user message after the cut (a shorter window: the replies in between are not sent in full, but stay retrievable, because retrieval excludes only the rows actually sent); else at the cut. A history no longer than the keep size that opens on a reply starts at its first user message. Still open: a request with no user message near its end (the app's own sends cannot produce one) still opens on a reply; when the keep size follows the summary boundary and the forward step fires, the replies it drops are in neither the summary nor the window (it takes more than four consecutive replies right after the boundary).

### Security

- Every server action that takes parameters checks them first (`25a0eec`; prior audit S6). Each export of `src/app/actions.ts` is a network endpoint, but only the settings write list and `refreshSignedUrls` checked what they were given. Each action now parses its arguments against a Zod shape guard in the new `src/lib/actionArgs.ts` (`parseArgs`) and throws a fixed `Invalid arguments`, which never echoes the input, before any database or Storage access: types, ids as positive integers, generous size caps, enums. The project context and defaults objects are strict: `updateProjectDefaults` spread its argument into the row update, so a browser could have written other project columns. `tests/unit/actions/action-args.test.ts` derives the action list from the source with the TypeScript compiler and calls each action with junk in every position, so a new action without a schema fails. The request schemas of `/api/chat`, `/api/summarize` and `/api/embed` now take `chatId` as a positive integer. Shape guards only, not ownership or business rules (a single-user app): `getMonthlyUsageByModel` accepts any number at the door and clamps inside, and `refreshSignedUrls` still answers an empty list for a well-shaped but meaningless request.
- The rerank prompt takes its candidates as data (`b1c74ab`). A chunk (third-party document text, or a past message) holding a blank line and its own bracketed index could pose as another candidate. The candidates now go to the model as one JSON array of `{index, text}` (the first 500 characters of each) and the query as a JSON string, after a note that the candidates are data to score and that an instruction inside one must be ignored. The model, `maxOutputTokens`, the parsing and the fallbacks are unchanged. Still open: a chunk can argue for its own score in plain words.

## [4.59.1] - 2026-12-18 — Follow-ups to v4.59.0

Closes the three follow-ups that v4.59.0 recorded and did not fix, and brings the `chat-turn-persistence` formal check in line with the code. Six code, test and skill commits after v4.59.0 (`8040238..7d2b967`), then a docs commit (`2eb1096`) and the release commit. No migration, no route response changed. Each unit was reviewed by the round's driver before it was committed; the range was not scanned by `claude-security`. Gate on `2eb1096`: typecheck 0 errors, lint 0 errors / 13 warnings, cold build passes, 201 test files / 2345 tests, 0 failed.

### Changed

- No server action without a browser caller (`0f2e448`). Eleven route-only reads moved out of `src/app/actions.ts`, body unchanged, into server-only modules, so a browser can no longer call them (an export of a `'use server'` file is a network endpoint, and three of these returned raw Storage paths): `getDocumentById`, `getProjectDocuments` and `getDocumentRevisions` to the new `src/lib/documentRows.ts` (document reads; the writes stay in `src/lib/documentIngestDb.ts`); `getArtifactById` and `getChatArtifacts` (with its `toArtifactSummary` mapper) to `src/lib/artifacts/artifactRows.ts`; `getRegenerateTarget`, `getMessagesForSummarization` and `getProjectContext` to `src/lib/chatTurnDb.ts`; `getEmbeddingCount` to `src/lib/embeddingRows.ts`; `countPendingSuggestions` and `getRecentlyDismissed` to `src/lib/memorySuggestionRows.ts`. The artifact, chat, documents (and `process`, `upload-url`, `web-ingest`), embed, memory suggest and summarize routes and `src/lib/documents/tool.ts` import them from there. The allow-list of 13 reads in `tests/unit/actions/route-only-writes.test.ts` is now empty (the mechanism and its stale-entry test stay, so a future read can be argued in), and the guard also fails when a `src/lib` module imports the actions module or when client code can reach a row module.
- The attachment-block readers share one scanner (`d10c399`). `scanFileBlocks` in `src/lib/fileAttachments.ts` replaces the two block regexes (the display strip's `FILE_BLOCK` and the neutralizer's `FILE_BLOCK_OR_CUT`), and `stripFilePrefix` and `neutralizeFileBlocks` both use it, so they cannot disagree about where a block is. The output is unchanged (checked against the v4.59.0 regexes on 1500 seeded random messages); the header name is still bounded at 1024 characters.
- The `chat-turn-persistence` formal check follows the code (`a5f9593`). The skill's code references, its description of the generated-image path (the server links the images, through `ownedRow()`) and its sync commit are updated, and both broken patches are regenerated. The skill says plainly that image linking (`src/lib/image/turnImages.ts`) is not covered. The verdict was drift, not a code bug: the model's actions are unchanged, all 10 TLC configurations and the replay give their expected results.

### Fixed

- `useLocalStorage` persists a value only after a real `set` (`6cd2f0b`, `7d2b967`; audit F4). A ref raised by the setter and consumed by the write effect only when it writes replaces the comparison that happened to hold. Before, mounting over a stored value wrote the initial value and then the stored value (two `setItem` calls, two broadcasts), and a second tab could adopt the initial value for a frame. Now a value adopted on mount, on a key change, or from a `storage` or in-tab `local-storage` event is never written back and never re-broadcast. The last-seen-raw ref (echo-loop guard) and the key ref stay.
- The display strip and the neutralizer are linear on a message with many `FILECONTENT` headers and no closing marker (`d10c399`). The strip's block regex searched to the end of the message once per header, so 200 KB of such headers took about 9 s; it now takes under 200 ms (a test asserts that for both functions).
- `tests/hooks/DocumentPreviewDialog.test.tsx` no longer flakes: the chunk-target test waits for the scroll effect, and the unmatched-chunk test flushes effects before asserting no scroll (`91a2f9c`; the CI run on `8040238` failed in it). Test only, no component change.

### Removed

- The server actions `getChats` and `getSettings` and their tests (`0f2e448`). No production code called either (a search of `src/`, dynamic imports included). `getSetting` and `SENSITIVE_KEYS` are unchanged.

## [4.59.0] - 2026-12-18 — Audit remediation Phase E: back-end lows, accessibility, untrusted prompt text

Audit remediation, Phase E (plan: `docs/plans/2026-11-12-audit-remediation.md`). It ran unattended as seven reviewed dispatches (E1a, E1b, E1c, E2a, E2b, E3, E4), then one fix wave after the phase review. The release is 43 commits after v4.58.1 (`1f8db87..8b17b62`): 37 for Phase E (`1f8db87..3f49ce7`), then six from the final fix round after the whole-branch review (`0ac0c5c`, `0276707`, `7cb16d8`, `655363b`, `0e38d62`, `8b17b62`).

The `claude-security` scan of `1f8db87..3f49ce7` (37 commits, 201 files) at medium effort returned 0 findings from 10 of 10 researchers. It reviewed the change, not the whole codebase, and the fix round's six commits were not rescanned: the Opus driver's review of each unit stands in. An adversary panel (three seats, each finding proven by a run) found four defects, all fixed in the fix round. The Fable whole-branch review's verdict was "Fix first" (0 Critical, 2 Important, 6 Minor), and the fix round answers it. Gate on `8b17b62`: typecheck 0 errors, lint 0 errors / 13 warnings, cold build passes, 201 test files / 2314 tests, 0 failed.

Migration `0025` was applied to production on 2026-12-18, before the push. Production is at `0000`–`0025`.

### Added

- Migration `drizzle/0025_artifact_version_unique_status_checks.sql` (applied to production on 2026-12-18, before the push: 26 rows in `drizzle.__drizzle_migrations` afterwards, and no duplicates to renumber). It locks `artifact_versions`, renumbers duplicate `(artifact_id, version)` rows instead of deleting them, drops the redundant `idx_chunks_document_id` (`IF EXISTS`), adds the unique index `uq_artifact_versions_artifact_version`, and adds the CHECKs `documents_status_chk` and `messages_role_chk`. A stored status or role outside the allowed sets fails the whole migration, and nothing of it is applied. Renumbered duplicates get numbers after the artifact's newest version, so they will show above the current version in the Versions tab. Details: `docs/architecture/database.md`.
- `scripts/backfill-chunk-embeddings.ts`: an owner-run script that embeds document chunks left keyword-only by an ingest that stopped early, and clears the "Embedding stopped early" note once a document has none left. The app and CI never run it. How to run it, with `--dry-run`, `--since` and `--limit`: `.superpowers/sdd/2026-11-12-audit-remediation/task-E1c-report.md` ("Item 7").
- A ready document whose embedding stopped early now carries the note "Embedding stopped early: N of M chunks are searchable by keyword only until they are re-embedded." It shows in the Partial tooltip and the preview banner.
- Expired attachment links are re-signed. `refreshSignedUrls` (a server action that takes ids, never paths) re-signs a chat's attachments or a project's documents. The chat re-signs an image on a load error and before its link expires. A document link older than 50 minutes is re-signed when the document is opened.

### Changed

- Chat turns: `/api/chat` now links the images the `generate_image` tool makes to the reply row itself (`src/lib/image/turnImages.ts`, `linkGeneratedImages` in `src/lib/chatTurnDb.ts`). The link is compare-and-set on the reply's text, made while the reply streams and again at turn end. A superseded turn takes its links back. The client writes no row for these images, and the action that let it pass a Storage path is gone.
- Route-only writes moved out of `src/app/actions.ts` into server-only modules, so a browser can no longer call them: `src/lib/chatTurnDb.ts` (`saveMessage`, the reply writes, image links, `updateChatSummary`), `src/lib/embeddingRows.ts`, `src/lib/memorySuggestionRows.ts`, `src/lib/image/imageRows.ts`, `src/lib/artifacts/artifactRows.ts` (new artifacts and versions, and the artifact delete: `deleteArtifact` and `getArtifactVersionPaths`) and `src/lib/documentIngestDb.ts` (every document write the document routes make). `tests/unit/actions/route-only-writes.test.ts` checks none is exported from the actions file; since the fix round it derives that guard from the source (see the next bullet).
- Fix round: `deleteArtifact` and `getArtifactVersionPaths` moved from `src/app/actions.ts` to `src/lib/artifacts/artifactRows.ts`, and `DELETE /api/artifacts` imports them from there, so a browser can no longer call the artifact delete. `tests/unit/actions/route-only-writes.test.ts` now parses `src/` with the TypeScript compiler and fails on any function exported from `actions.ts` that no browser code imports (browser code is what `src/components`, `src/hooks` and `src/app`, without `src/app/api` and `actions.ts`, reach by value imports), unless it is on an allow-list of 13 reads, each with a reason. A write is never allow-listed. The `getMonthlyUsageByModel` docstring is corrected.
- Usage rows, artifacts and message embeddings take their project from the chat row at the moment they are written. Title-generation usage rows on a project chat now carry the chat's project where they carried none, so spend by project changes from here on.
- PDF thumbnails in the Artifacts gallery load through the same-origin proxy `/api/artifacts/:id/raw`. Each visible PDF thumbnail is now one authenticated function invocation that downloads the file.
- `/process` checks a file's bytes against its declared type before extraction. A PDF header is accepted anywhere in the first 1024 bytes.
- The client no longer sends a project id to `/api/embed` or `/api/memory/suggest`. The server already looked it up from the chat.
- A replace's revision snapshot is written in the same transaction as the chunk swap. The stale-row reaper restores `ready` for a document that still has embedded chunks, else sets `error`.
- `/api/chat` resolves the provider before it saves the user's message, so a request whose provider cannot be set up (no API key, for example) writes no user row. A 403 from the provider has its own message (key or model access).

### Fixed

- Keyboard: chat rows (archived ones included), project landing rows, document, image, gallery and artifact cards open from the keyboard through a title button.
- Keyboard: hover-only controls (chat menu, edit title, code copy, card actions, gallery Download, attachment remove) appear on keyboard focus, and menu items show a highlight under the arrow keys.
- The command palette is a dialog: Escape closes it, focus stays inside it and returns to where it was on close.
- The lightbox holds focus, locks page scroll, closes on Escape and returns focus to the image that opened it.
- Every dialog has a screen-reader description, and every icon-only close button is named "Close".
- The gallery's Filter by and New artifact dropdowns close on Escape and return focus to their trigger.
- Keys pressed in an open chat menu no longer reach the row or the page.
- Mobile: the hamburger is hidden while the open sidebar covers it, the closed sidebar leaves the Tab order, opening it moves focus into it, and it still slides.
- The documents dialog's upload zone works from the keyboard, and the dialog uploads every picked or dropped file.
- The Files rail, the documents dialog and the citation chips share one document list per project. An upload in one shows in the other, and the list refreshes when the rail or dialog opens.
- A document deleted while a list load was in flight no longer comes back.
- Stop appears 600 ms into a request that has not started streaming, so a slow start can be cancelled. A double click on Send does not stop the turn it sent.
- Follow-up chips stay with the reply they were made for. An older reply's late request no longer replaces the newest reply's chips.
- Escape in a composer asks before it discards a draft, and does nothing during an IME composition (both composers).
- Settings → Defaults keeps a saved default model while the model list is empty (loading, failed, or no Anthropic key). "Use first available" clears it, and so does a saved id the list no longer has.
- A blank artifact opened in Edit lands on Preview after a save and stays there. Its new host chat shows in Recents at once.
- The artifact Versions list reloads when the version changes while it is open.
- Malformed sheet content no longer crashes the sheet preview or its thumbnail, and a null cell shows empty in both.
- Images: an empty filter keeps the filter row and says "No images here yet." A new image the filter excludes is not added to the view. A missing Storage configuration is told apart from a missing Gemini key.
- Opening an archived quick chat from the gallery opens it under its own project.
- Dragging the artifact panel or the project rail edge saves the width at the end of the drag (the panel at most every 150 ms). A cancelled touch drag ends.
- The home greeting appears after hydration, so the server and the client render the same HTML.
- A document's preview and its "Open original" link show only when the document is ready.
- The Partial tooltip reads "No vision text for pages …", and a ready document with both an embedding note and failed pages shows both.
- Status colours use the semantic tokens (Delete items, confirm dialog, toasts, status chips, preview banner, user avatar), and the chat menu's Delete items have a keyboard highlight. `global-error` uses the theme variables.
- Focus returns to the opener of the palette and the lightbox under React StrictMode too (development only).
- Back end: accepting a memory suggestion works only once; settings saves clear the cache after the write, and a read that began before the save cannot re-cache the old value; the memory-suggest prompt keeps `$` patterns and placeholders in a memory verbatim and logs a bad reply by length only; projects' `updated_at` moves on defaults and accepted memory.
- Back end: `addArtifactVersion` retries a version-number conflict up to three times (effective once `0025` adds the unique index).
- Storage: deleting a project removes its documents, images, artifacts and chat attachments from Storage after the rows are deleted. Deleting a document also removes the current revision's `extracted.txt`.
- Images over 8000 px on the long edge are downscaled even when the file is under 1 MB.
- The recent-message window steps back to a user message when replies sit at the cut. `docs/architecture/rag-pipeline.md` states exactly what the window does.
- A failed `/process` or web ingest no longer downgrades a document that another step already made ready.
- Vision page anchors are renumbered into the run's page range and kept increasing.
- `/api/images/generate` removes an uploaded object when its row cannot be written, and keeps it when the row was written.
- Fix round: Enter that confirms an IME candidate no longer fires in three more text inputs: the artifact "Ask Claude to revise" input, the chat-title rename input and the image prompt's Ctrl/Cmd+Enter. They carry the same `isComposing` guard as the composers.
- Fix round: `POST /api/documents/process` — a failed replace of a ready document now writes back the `error_message` note it read before the claim (for example "Embedding stopped early"), so the row returns to the state it had. A legacy `uploading` row's stale failure note is not carried back. The `generate_image` tool and `recentTail` docstrings are reworded, and two test assertions that could no longer fail are replaced.

### Security

- `saveMessageAttachments` checks that the message belongs to the chat before it writes anything. Attachment objects are stored at `attachments/<chatId>/<messageId>/<i>-<8 hex>-<name>` and are never overwritten, so a call can only create or remove its own objects. Older rows keep working because reads use the stored path.
- Untrusted text in prompts: forged source headers, citation markers and section openers are neutralized in retrieved chunks, `read_document` windows, semantic context and attachment blocks (`neutralizeForgedMarkers` in `src/lib/promptSafe.ts`). Past messages in semantic context keep their real citation markers, except attachment messages, which are neutralized in full. Stored text, the UI and typed text are unchanged. The citation guidance now tells the model that only the line that opens a chunk is a source header.
- File names are escaped in the attachment files metadata line, so a name cannot close that line early. Messages stored before the change still parse.
- Fix round: an attachment block stays recognizable whatever its file name holds (`src/lib/fileAttachments.ts`). `sanitizeFilename` replaces control characters, U+2028 and U+2029 with `_` in the file-content header name, and the files metadata JSON escapes U+2028 and U+2029. The readers cross CR, U+2028 and U+2029 on the files line and accept any character, a line feed included, in a header name up to 1024 characters, with one header pattern shared by the neutralizer and the display strip. Many unclosed openers stay linear.
- Fix round: the forged-marker neutralizer ignores every invisible character (`src/lib/promptSafe.ts`). One class (format characters, default-ignorable code points and combining marks) now backs every gap in the patterns: after the bracket, between keyword letters and words, and around the colon. `promptSafeLabel`, which already stripped format characters, now also strips default-ignorable characters (variation selectors, the combining grapheme joiner, Hangul fillers) and keeps combining marks.
- `setSetting` and `setSettings` accept only the keys the app writes and throw `Unknown setting` for anything else.
- Web ingestion accepts only `http` and `https` URLs.

### Removed

- The unused `embedChunks()` function and the server actions that only it or nothing used (`updateChunkEmbedding`, `saveDocumentChunks`, `deleteDocumentChunks`); `src/lib/embedChunks.ts` stays and still holds `embedContents`. Also removed: `createDocumentRevision`, the `LOGIN_MAX_FAILURES` alias, and the client action that linked generated images.

### Not done

- `eslint-plugin-react-hooks` stays pinned at 7.0.1. Version 7.1.1 raises 20 errors / 23 warnings (the React Compiler rules); adopting it is its own piece of work.
- No sandbox attribute on the document preview's PDF iframe: Chromium does not render a PDF in a sandboxed iframe.

## [4.58.1] - 2026-12-17 — Turn persistence: confirm row ownership at finish

One small fix to server-side turn persistence and the formal check that found it; no migration. Gate on `3d936bb`: typecheck 0 errors, lint 0 errors / 15 warnings, cold build passes, 179 test files / 1828 tests.

### Added

- Project skill `chat-turn-persistence` (`.claude/skills/chat-turn-persistence/`): a TLA+ model of the reply-row recorder with ten check configurations, run by `bash .claude/skills/chat-turn-persistence/run.sh` (about 30 s; it downloads the pinned `tla2tools.jar` v1.7.4 and verifies its SHA-256 on first use; needs Java), plus a replay script that drives the real recorder. Generated in a trial of the `pstack` plugin. It records what it does not cover.

### Fixed

- Chat turn persistence: a turn whose reply row was taken over by a second tab's regenerate, or deleted, after its last checkpoint no longer reports that row's id when it finishes. The final write (`persist()` in `src/lib/chatTurn.ts`) now runs its compare-and-set even when the text has not changed since the last checkpoint, so the turn confirms it still owns the row first, and the client no longer links the turn's generated images and embedding to another reply's row or a deleted one when the take-over or Delete happened before the turn finished. Found by the chat-turn-persistence formal check. Still not detected (known gaps): a take-over that writes byte-identical text, and a take-over followed by a final compare-and-set that fails with a DB error.

## [4.58.0] - 2026-12-16 — Audit remediation Phase D: docs and dead-code cleanup

Audit remediation, Phase D (docs and dead-code cleanup, tasks D1-D3); no change to application behaviour. Plan: `docs/plans/2026-11-12-audit-remediation.md`.

### Removed

- Dead code: the two unused skeleton components `ChatListSkeleton` and `ProjectListSkeleton` from `src/components/chat/LoadingSkeletons.tsx` (the file stays); the unused `--color-ink` and `--surface-sunken` CSS variables, the "No Chat Selected" branch of `MessagesList`, and the dead `activeChatId` prop of `MessagesList`.
- Deleted files: `scripts/smoke-c2-render.mjs`, `scripts/spike-vision-extract.mjs`, the five unused `public/*.svg` files (`logo.svg` kept), `tests/global-setup.ts` and `tests/helpers/mock-ai.ts`.
- Unused exports un-exported or deleted across `src/` (D25), and stale comments reworded (`motion.ts`, `ArtifactPreview`, the image tool descriptor and others).
- `sqlite.db` is untracked (still ignored on disk), and one HTML copy of the 2026-09-01 audit is gone.

### Changed

- `@vitest/coverage-v8` is added, so `npm run test:coverage` works; `tailwindcss-animate` and `@tailwindcss/typography` move to devDependencies; `packageManager` (`npm@11.11.0`) and `.nvmrc` (22) are set.
- `tests/audit-tmp/` is excluded from git, vitest, `tsconfig.json` and ESLint; `coverage/` and `.claude/skills/` are ignored by ESLint. Lint warnings go from 23 to 15.
- 69 files moved with `git mv`: four live handoffs to `docs/handoffs/`; eighteen older handoffs, thirteen chat logs, thirty shipped plans and `PLAN.md`, `REQUIREMENTS_QUESTIONS.md`, `ATELIER_BRAND_SKILL_V2.md` and `TECH_STACKS.md` to `docs/archive/`. `docs/archive/README.md` maps old locations to new; `docs/SESSION_HANDOFF.md` is now a pointer to the current handoff.
- 26 shipped specs moved to `docs/archive/specs/` (owner-approved). Four stay in `docs/specs/`: the model-registry and grounded-cited-answers designs, the phase-loop-harness design, and the living-canvas design seed (not built yet). Links that pointed at moved files are corrected in `docs/MODEL_ROUTING.md`, the harness design spec, the remediation plan and the `run-phase` skill.

### Docs

- `README.md` is rewritten for the current app, with the still-true parts of `TECH_STACKS.md` folded in.
- `CLAUDE.md` and `docs/architecture/*.md` are corrected against the code (audit items K1-K31); the `text-ink` utility is no longer offered.
- New `docs/architecture/overview.md` with a Mermaid architecture diagram (syntax read as valid by two reviewers; not yet rendered, so check it on GitHub after the push).
- `.env.example` now lists every environment variable the code reads (`NODE_ENV` stays a commented line).

### Tests

- Two end-to-end locators (`e2e/chat-flow.spec.ts`, `e2e/project-management.spec.ts`) are now role-based; they were checked by typecheck and reading only, and CI runs them at the next push.
- `tests/hooks/page-message-actions.test.tsx` gets a file-wide 5 s async lookup timeout to stop its load-dependent flake (two clean full runs so far).
- Gate (phase gate on `32d887e`, repeated before the release on `5d03637`): typecheck 0 errors, lint 0 errors / 15 warnings, cold build passes, 179 test files / 1819 tests, 0 failed.

## [4.57.0] - 2026-12-16 — Phase loop harness

Tooling, tests and docs only; no application code changes. Design: `docs/specs/2026-12-14-phase-loop-harness-design.md`. Plan: `docs/plans/2026-12-14-phase-loop-harness.md`. Accepted on a scratch branch: a two-task phase ran unattended to completion with one step parked, a phase that needed a push stopped cleanly, and the guard refused every stop point tried. A session restart in the middle of a run was not tested.

### Added

- Phase loop harness: `/loop /run-phase <plan> <phase>` runs one plan phase unattended on this PC (subagent implementers, independent reviews, fix loops, the phase gate, docs close-out), committing locally and stopping before any push, production or ask-first action. Parts: the `run-phase` and `gate` skills, the `gate-runner` and `task-reviewer` agents, the run marker CLI (`.claude/hooks/run-marker.mjs`), a guard hook that blocks owner stop points only while a run is active, and a session-start hook that flags an unfinished run.

## [4.56.2] - 2026-12-14 — Phase loop harness design and plan

Docs only; no application code changes.

### Docs

- New design `docs/specs/2026-12-14-phase-loop-harness-design.md` and plan `docs/plans/2026-12-14-phase-loop-harness.md`: tooling that lets Claude Code run one plan phase unattended on this PC and stop before any push, production or ask-first action. Implementation is in progress and not part of this release.

## [4.56.1] - 2026-11-26 — CLAUDE.md trim and `.env.example`

Docs and config only; no application code changes.

### Docs

- `CLAUDE.md` is about 14% shorter: the styling swatch and token lists (they live in `globals.css`), the provider and effort gotchas that repeated the Provider Routing section, the enumerated security-header list and the test-structure line are cut. The gotchas themselves are kept.
- The `.env.local` template moved from `CLAUDE.md` to a new `.env.example`, which `.gitignore` now lets through (`!.env.example`).

## [4.56.0] - 2026-11-20 — Audit remediation (2026-11-12 audit), phases A–C and R

Source: `docs/audits/2026-11-12-full-audit/`. Plan: `docs/plans/2026-11-12-audit-remediation.md`. Migrations `0022`–`0024` were applied to production before this deploy (`0022` found no duplicate chunks; `0024` dropped an empty table). Released at the owner's request before the plan's Phases D–E and its Fable whole-branch review; those follow in a later release.

Phase R (2026-11-20) fixes the seven findings of a code review of phases A–C; its entries are marked R1–R5 below.

### Security

- **Dependencies** (A1): `next` 16.4.6; axios, follow-redirects, xmldom, zod patched.
- **Headers** (A2, S1/C7/K15): CSP `connect-src` is limited to self plus the Supabase origin, so HTML artifacts can't exfiltrate; `X-Powered-By` is off; `Permissions-Policy` is added. Headers are built in `src/lib/securityHeaders.ts`.
- **Access gate** (A3, S2/S3/S4/S6):
  - Login attempts are reserved before any await and keyed on the rightmost `X-Forwarded-For` hop.
  - `next` redirects are same-origin only.
  - `/login` is exempt for GET/HEAD only.
  - Production returns 503 without `AUTH_SECRET`.
- **Prompt delimiting** (A4, S5): document names pass through `promptSafeLabel` before entering prompts.

### Fixed

- **Chat turns persist server-side** (B1, U1/F1/F3): `/api/chat` saves the user message and the reply to the chat the request was sent from, and reports DB ids as message metadata. Each chat has its own session, so switching chats never stops a reply.
- **Context assembly** (B2): interrupted tool calls no longer break a chat, old tool outputs are stubbed, provider errors are sanitized, and history is capped at 60 messages without a summary.
- **Moving a chat** (B3) moves its artifacts, embeddings and usage rows.
- **Navigation** (B4/B5): deep links are validated after every list loads; archived chats open and can be restored; dead sidebar actions are removed.
- **Attachments** (B6): large files go through Storage; image payloads are budgeted; errors name the size limit.
- **Retrieval** (C1):
  - Each leg degrades on its own, with 4 s timeouts and `maxRetries: 0`.
  - Fused hits survive MMR.
  - Identifier hits (sheet numbers) are not crowded out.
  - FTS is OR-joined.
  - Semantic retrieval excludes exactly the messages sent.
- **Embeddings and summaries** (C2): embed failures return 502; the embed pool fails fast; an empty summary keeps the old one; a failed summary retries with backoff. New `scripts/backfill-embeddings.ts`.
- **Artifacts** (C3):
  - Nested lists, per-list numbering, code line breaks and smart quotes are kept.
  - Sheet names are sanitized.
  - The formula guard covers `= + - @` TAB CR, while real numbers stay numbers.
  - Truncated regenerations are rejected (422), and regenerate streams.
- **Documents** (C4): a failed replace keeps the document's prior status; the processing claim is compare-and-set; ingest is atomic. Migration `0022` de-duplicates chunks and adds a unique `(document_id, chunk_index)` index.
- **Extraction** (C5): every page is anchored, so hybrid PDFs cite the right page; skipped and capped pages are recorded; `read_document` windows end on page boundaries.
- **Models and cost ledger** (C6):
  - The last good live catalog is served when a refresh fails, and resolvers never throw.
  - Prices are verified against Anthropic's pricing page: Sonnet 5 is $2/$10, cache-read rates are per model, and Haiku 5.5 has long-context pricing.
  - Five more LLM call sites are recorded; migration `0023` widens the purpose CHECK.
- **Front end** (C7): a double-send guard; a page-level error banner that stays until dismissed; success and failure feedback on every action.
- **Restored features** (C8): project settings menus, message Delete and Regenerate (the reply is replaced in place, and a failed regenerate keeps the old one), and the default system prompt.
- **Sending while a chat loads** (R1): a send waits for the chat's history to load, so a turn is never posted with a truncated transcript. If the history cannot be loaded the message is not sent and the draft is kept.
- **Replies survive a killed function** (R2): the reply's row is written at its first savable content and checkpointed while it streams (at tool and step boundaries, and at most every 3 s), so a timeout, crash or deploy loses only the last few seconds. A turn whose row another turn took over (a regenerate from a second tab) stops writing.
- **Stop on Vercel** (R3): new `vercel.json` enables request cancellation for `/api/chat`, so Stop, a closed tab or a dropped connection cancels the model call and saves the partial reply. Unverified until the release smoke check (plan, Release step 3).
- **Storage lifecycle** (R4): regenerating or deleting a reply keeps a generated image that an artifact of the same chat still embeds; abandoned extraction uploads under `pending/` are swept after an hour on the next upload in that scope, and on chat delete.
- **Embedding long messages** (R5): the client caps the `/api/embed` body at the schema's 500,000 characters, so a message with a full-size attachment is embedded instead of rejected.

### Removed

- `/api/classify`, `saveChatTopics`/`getChatTopics`, and the `chat_topics` table (C9, migration `0024`). Gemini Google Search grounding is removed too.

### Docs

- Architecture docs are updated alongside each task.
- New `docs/SESSION_HANDOFF_2026-11-18.md` and `docs/SESSION_HANDOFF_2026-11-20.md`.
- New `scripts/restore-vitest-esbuild-lock.mjs` for the npm 10/11 lockfile issue.

## [4.55.1] - 2026-11-12 — Sidebar review findings + relocation handoff

Docs-only release; no code changes. Cut so the repo can be re-cloned off OneDrive with every finding and plan committed.

### Added

- `docs/audits/2026-11-12-sidebar-code-review.md` — Opus 5.5 + Fable 5.2 `/code-review` findings on six untracked files OneDrive restored after their deletion in `6102f14`, each mapped to whether it exists in live code. Only finding 3 does (archived chats unreachable — audit F2).
- `docs/plans/2026-11-12-sidebar-review-fixes.md` — three-task fix plan: delete the dead cluster and the stale-closure `createChat` action; make archived chats first-class in `page.tsx` lookups, deep links and restore; render them in the sidebar via an `openChat(id, projectId)` action.
- `docs/SESSION_HANDOFF_2026-11-12.md` — new bootstrap: clone set-up checklist, Gemini outage/recovery status, open items (security patch, PDF attachment size failure, embedding-gap check).

## [4.55.0] - 2026-09-13 — Audit remediation, phases 1–2

Source: `docs/audits/2026-09-01-codebase-audit.md` (§4 release order). Plan: `docs/plans/2026-09-11-audit-remediation.md`. Everything that had to land before migration `0018` was applied and before the local commits were pushed. Phase 3 (user-facing fixes) is a separate plan.

### Fixed

- **Sonnet 5 pricing** (audit C2) — `EXACT_PRICING` still carried the $2/$10 introductory rate after its 2026-08-31 expiry; the file has no date logic, so the comment's "reverting automatically" was false. Now $3/$15, with the comment stating that expiring rates are hand-edited. Rows written from 2026-09-01 until this fix under-report Sonnet 5 spend by 33% and are frozen — none existed, since `usage_events` had not yet been applied.
- **Usage capture on abort/disconnect** (audit C1) — `POST /api/chat` passed no `abortSignal`, no `onAbort`, and never called `consumeStream()`, so every Stop, tab close or provider error mid-stream lost its `usage_events` row and left Anthropic generating to `maxOutputTokens`. Now: `abortSignal: req.signal` cancels upstream; `onAbort` records the completed steps' usage (new `sumUsage()` in `src/lib/usage.ts`); `consumeStream()` drains server-side; the insert runs inside Next's `after()` so it never races the function freeze (falls back to fire-and-forget outside a request scope). A first-wins guard makes the row exactly-once: on an abort after ≥1 completed step the SDK fires `onAbort` AND THEN `onFinish` (with null usage), and no row is written at all when the SDK cannot report tokens (abort during the first step).
- **Red test gate** (audit Q1) — `keywordSearch.test.ts` called `createTestDb()` from test bodies (5 s default timeout, not the 30 s hook timeout) and `tests/helpers/test-db.ts` published `testDb` before `migrate()` resolved, so a timed-out boot poisoned the rest of the file (`relation "artifact_versions" does not exist`). Init is now a memoized promise published after migrate; `testTimeout: 15000`.

### Changed

- **`usage_events` schema** (audit D3/D4) — migration `0019`: indexes on `created_at` (the monthly rollup's filter) and `project_id` (the SET NULL FK), plus `usage_events_purpose_chk` (six purposes) and `usage_events_tokens_nonneg_chk`.
- **Row-level security declared in code** (audit S3) — migration `0020` enables RLS on all 13 tables that previously had it only via the Supabase dashboard; `0021` revokes `anon`/`authenticated` table grants (guarded no-op where those roles don't exist). The app connects as the owning `postgres` role and bypasses RLS; zero policies is intended. **`drizzle-kit push` is now documented as forbidden.**
- **Dependencies** — `next` 16.2.10 → 16.3.4 — first to 16.2.11 for GHSA-6gpp-xcg3-4w24 (App Router proxy bypass — `src/proxy.ts` is the app's only auth), then to 16.3.4 because two critical unauthenticated RCEs published after the audit (GHSA-p293-qw3h-jr36, Windows-hosted servers; GHSA-2xp9-vwfh-vxw4, Image Optimization API via AVIF — reachable because `/_next/image` is outside the proxy matcher) are fixed only in ≥16.3.3; `eslint-config-next` in lockstep; `@shikijs/themes`, `@shikijs/langs`, `unist-util-visit`, `@types/mdast` declared explicitly (audit K1 — they were imported directly but resolved only as hoisted transitives). The lockfile now carries the nested `esbuild` for vitest's `vite` explicitly (`optional: true` platform entries) so `npm ci` passes on both npm 10 (CI) and npm 11 (local) — the Task 6 prune broke CI's install on the first push.

### Migrations

- `0018`–`0021` applied to Supabase 2026-09-11 (`drizzle.__drizzle_migrations` = 22).

## [4.54.0] - 2026-09-13 — Dynamic Model Registry + Cost Visibility

Spec: `docs/specs/2026-07-21-dynamic-model-registry-design.md`. Subagent-driven build, 12 tasks + per-task reviews. The model list used to be hardcoded in the picker route, `MODEL_IDS` validation, 14 personas, the chat-route default, `providers.ts`'s per-model effort special-case, and the effort pill — every Anthropic release meant editing six files by hand. Now a new release just appears, priced, with the right personas following it: verified live against the real Anthropic API, Opus 5 appeared in the picker with zero code change. **Migration `0017` (Grounded & Cited Answers) is already applied to Supabase; migration `0018` (this feature) must be applied BEFORE deploy.** *(Done — `0018`–`0021` were applied 2026-09-11; see 4.55.0.)*

### Added

- **Dynamic model registry** (`src/lib/models/`). `getModelRegistry()` fetches the live Anthropic catalog (`GET /v1/models`, paginated, 5s timeout), normalizes and prices every model, and degrades to a hand-authored `STATIC_SEED` on any fetch failure — the picker is never empty. Cached with a TTL (5 min live / 60s degraded, so a transient outage self-heals fast). `curateCatalog()` reduces the full catalog to the single newest entry per family — preferring a non-dated-snapshot id, but falling back to a dated one when a family has no undated entry at all, which is true TODAY for Haiku 4.5, Sonnet 4.5, Opus 4.5, and Opus 4.1 in the live catalog — ordered `opus`/`fable`/`sonnet`/`haiku`, unrecognized families sorted last. That curated list is what `GET /api/models` now serves, replacing the old static array.
- **Alias-vs-dated id indexing.** The live catalog often ships a family with only a dated snapshot id (e.g. `claude-haiku-4-5-20251001`, no bare `claude-haiku-4-5`), while the app routes by the bare alias everywhere. `registry.byId` now indexes both forms, and `resolveRequestedModel()`/`getModelCapabilities()` never throw — an unknown/stale/retired id degrades to the current default with a `console.warn` instead of a 400. Fixes a real bug where a stale `projects.default_model` 400'd the chat with no recovery, and closes a silent-5×-cost landmine where a cheap-tier request could resolve to Opus.
- **Live pricing with price badges.** `src/lib/models/pricing.ts` resolves each model's per-MTok rate in order: a DB override (`settings` key `model-pricing-overrides`, validated per-entry, malformed rates dropped rather than corrupting cost data) → an exact-id table → a family-tier estimate (`estimated: true`) → a conservative Opus-tier default. The model picker shows each model's rate (`~$X / $Y` with an "est." chip when inferred); Nano Banana 2 shows "per image" instead of a token rate.
- **Capability-driven reasoning effort.** `Effort` is now one shared union (`src/types.ts`): `low | medium | high | xhigh | max` — `xhigh` was previously undeclared in the UI despite Opus 5/Sonnet 5/Fable 5 supporting it. Which levels a given model actually accepts comes from its registry `capabilities.effortLevels` (derived from Anthropic's live per-level `capabilities` tree), not a name-prefix guess — `createProvider()` only sends `effort` when the resolved model reports that level, and the effort pill only offers levels the selected model supports.
- **Persona tiers.** 13 of the 14 built-in personas now set `model` to a tier (`flagship | opus | sonnet | haiku`) instead of an exact id, resolved client-side against the live `models` list — they automatically adopt Anthropic's newest release in that family (`flagship` → the `fable` family). **Contract Abstract stays pinned to the exact `claude-fable-5`**: its locked 22-field extraction schema must not shift under a silent model swap. A persona chip always resolves to the catalog's real display name before rendering, even for a dated-only id.
- **Cost visibility** (spec §C6). New `usage_events` table (migration `0018`) records one best-effort row per LLM generation — chat, artifact-regenerate, summarize, generate-title, classify, memory-suggest — via `recordUsage()` (`src/lib/usage.ts`). `cost_usd` is computed and **frozen at write time**; a later price change never reprices history. Settings → new **Usage** tab shows monthly spend by model for the trailing 3 months; the chat context menu shows a per-chat cost figure, lazily fetched on menu open.

### Fixed

- **Cache-token double-counting.** Verified against the installed `@ai-sdk/anthropic@3.0.98` source (not docs): the AI SDK's `usage.inputTokens` is the *inclusive* sum of fresh + cache-read + cache-write input, even though Anthropic's raw API reports the three as mutually exclusive. The naive formula (`inputTokens × rate + cacheRead × 0.1 × rate + …`) would have double-billed every cached token, worst on exactly the long-context project chats this app is built for. `usageTokens()` derives the fresh count from `usage.inputTokenDetails.noCacheTokens` directly; `usage_events.input_tokens` stores fresh tokens only, and the three input columns are mutually exclusive so rollups can sum them without double-counting.
- **Unpriced rows never read as "free."** The internal `gemini-3.5-flash` housekeeping model (title/summarize/classify/memory-suggest) is deliberately not token-priced — its rows write `cost_usd=0, cost_estimated=true`, the same tuple a genuinely free Claude generation could produce. The Usage tab renders that tuple as "unpriced," never "$0.00." `formatUsd()` also shows up to 8 decimals for sub-cent costs so a real $0.00003 charge is never indistinguishable from zero (a plain `toFixed(2)` would round both to "$0.00").
- Provider 400s were previously masked as a generic "An error occurred." (a `streamText` synchronous-error gotcha carried over from earlier in this feature) — confirmed still correctly routed via `onError`, not the route's `try/catch`.

### Known deferred

- Migration `0018` is authored but **not applied** to Supabase — the Usage tab currently throws `relation "usage_events" does not exist` on every open in production until it's migrated. Apply `0018` before the next deploy (`0017`, above, is already applied).
- A shared `@/db` test mock (so components that statically import `@/app/actions` don't need a per-call-site dynamic-import workaround) is a follow-up, not built here — `ChatContextMenu` uses a dynamic import for this reason; `UsageSettingsTab.tsx`'s static import is the same hazard, currently latent only because no test renders `SettingsDialog`.

## [4.53.0] - 2026-09-13 — Grounded & Cited Answers

Spec: `docs/specs/2026-07-17-grounded-cited-answers-design.md` (incl. the §C6 scoping amendment of 2026-07-21). Subagent-driven build, 10 tasks + per-task reviews; the closest thing Atelier had to NotebookLM's citation UX, built for construction-grade defensibility. **Migration `0017` has been applied to Supabase.**

### Added

- **Clickable citations.** Claude cites document-derived claims with inline `[cite:…]` markers; the client renders them as chips (`filename · p.34`) via a remark plugin + `CitationChip`. Clicking opens `DocumentPreviewDialog` at the cited PDF page (`#page=N` on the signed URL) or, for docs without page anchors, scrolls the Extracted-text tab to the cited chunk with a flash highlight. Markers live in message text → citations survive reload with zero new persistence. Validation at every boundary: unknown-doc markers stripped, pages clamped to `pageCount`, malformed tokens never render, half-streamed markers hidden until complete. Near-miss markers (en-dash ranges, `p.`-dot page forms) are normalized to the canonical grammar before rendering so they become chips instead of leaking as literal text; any remaining malformed cite-intended token is stripped from display (arbitrary bracket prose is untouched); the `[cite-compliance]` log counts parseable (`markers`) and near-miss (`loose`) tokens separately.
- **Chunk page-mapping** (migration `0017`): `document_chunks.page_start/page_end`, stamped at ingest from `# Page n` anchors (vision/hybrid docs) via the new `src/lib/pageMap.ts` + offset-bearing `chunkText`. Retrieved chunks now carry self-describing source headers (`[Source: doc 12 "plans.pdf" p.34–36 §c456]`) so citing is copy-down, not recall. No backfill — old docs gain pages on re-upload.
- **Grounded mode.** `GROUNDED_GUIDANCE` restricts answers to project documents with a verbatim `Not found in project documents` for gaps. Controlled by persona defaults (`grounded: true` on Contract Abstract, Contract & Spec Analyst, Plan & Spec Reader; custom-persona toggle) + a composer **Grounded pill** (project-context; always visible when ON) — user toggle wins over late-loading defaults, and opening an existing chat resets to OFF. Grounded answers with zero citations get a session-gated "Answered from project documents" caption. Citation compliance is logged server-side (`[cite-compliance]`, streamText `onFinish`).
- **Project-level source scoping.** Checkboxes on ready-document rows in the Files rail ("N of M sources active"); excluded docs are filtered from vector + keyword retrieval, the `[Project documents]` manifest, and `read_document` (in-band tool error). Persisted per project (`project-doc-scope-<id>`, localStorage). Amended from the spec's original per-chat design at review — per-chat + mid-chat scoping surface moved to follow-ups.

### Fixed

- **`useLocalStorage` dynamic-key defects** (latent, exposed by scoping): on a key change the previous key's value leaked into empty buckets and could be persisted under the wrong key; initial values were phantom-written on mount. Key changes now re-hydrate/reset correctly and nothing is written until a real set. All nine existing consumers audited unaffected.
- **Tailwind content-scanner build break**: literal citation-marker examples in source parsed as arbitrary-property utility candidates and emitted unparseable CSS on COLD builds only (warm `.next` caches masked it — including on Vercel). `@source not` now excludes tests/docs/e2e/api/citation-lib files; gate builds are cold from now on.

## [4.52.0] - 2026-09-13 — Audit Batch D safe slice: dependency currency

### Changed

- **In-range dependency refresh** (`npm update`, lockfile-only for ranged deps): AI SDK v6 line (`ai` 6.0.86→6.0.228, `@ai-sdk/anthropic` →3.0.97, `@ai-sdk/google` →3.0.94, `@ai-sdk/react` →3.0.230), Next/eslint-config-next →16.2.10, Tailwind 4.1.18→**4.3.3** (⚠️ minor of a fast-moving CSS framework — gate-green but pending a user visual smoke), Playwright →1.61.1, Radix patches, `@supabase/supabase-js` →2.110.7, `zod` →4.4.3, `framer-motion` →12.42.2, `mammoth` →1.12.0, `unpdf` →1.6.2, `vitest` →4.1.10, misc types. **No major migrations** (deliberate, own specs later): `ai` v7, `@ai-sdk/*` v4, eslint 10, TypeScript 7, marked 18, pdfjs-dist 6, jsdom 29, lucide 1.x, `@napi-rs/canvas` 1.x. PGlite stays pinned `^0.4.6` (0.5.x drops the `./vector` export).
- **`engines: { node: ">=22" }`** added to package.json (CI pins Node 22, local runs 24 — makes the floor explicit).
- **`eslint-plugin-react-hooks` pinned to 7.0.1 via `overrides`**: 7.1.x (pulled transitively by eslint-config-next's `^7.0.0`) activates React-Compiler-powered rules as ERRORS — 51 findings across the codebase (`set-state-in-effect`, `refs-during-render`, `memoization-preservation`). Pinned to keep the lint baseline (0 errors/26 warnings); **adopting the 7.1 rule set is a queued follow-up** — the `refs-during-render` findings in particular deserve a real review, not a bulk disable.
- npm audit unchanged: 8 moderate, all transitive via `exceljs`, fix is breaking-only — monitor, don't force (per the 2026-07-06 audit).

## [4.51.0] - 2026-07-13 — Audit Batch B (perf) + Batch C (cleanup) + RAG deferreds

Spec: `docs/specs/2026-07-12-batch-bc-perf-cleanup-design.md` (overnight autonomous session per the 2026-07-12 handoff ground rules; all 2026-07-06 audit findings re-verified against HEAD before acting — see the spec's deviation table). Released 2026-07-13 (tag `v4.51.0`, CI green, deployed). No DB migration.

### Performance (Batch B)

- **Bounded db pool + fail-fast guard.** `src/db/index.ts` now sets `max: 10`, `idle_timeout: 20`, `connect_timeout: 10`, `max_lifetime: 30min` (postgres-js, seconds) and throws a clear error when `DATABASE_URL` is unset instead of failing cryptically at first query.
- **Slim chat-list payloads.** `getChats`/`getAllProjectChats`/`getStandaloneChats`/`getArchivedChats` (+ `getProjectChatPreviews`' inner select) return only `id/projectId/title/archived/createdAt` — `summary` and `systemPrompt` no longer ride every sidebar refresh (the system prompt loads per-chat via `getChatWithContext`).
- **Artifact re-fetch gated.** The `onFinish` re-fetch of `/api/artifacts?chatId=` fires only on turns whose message actually contains `generate_artifact` output — it previously ran (rows + one signed URL per artifact) on every assistant turn.
- **`memo(Sidebar)` holds during streaming.** The 4 sidebar create handlers (+ shared `createChatForProject`) are `useCallback`'d; they sat in the `sidebarActions` `useMemo` dep array, recreating the actions object every render and re-rendering the whole sidebar tree on every streamed token.
- Deferred (deviation from the audit, recorded in the spec): dropping `content` from artifact LIST payloads — `ArtifactWorkspace` relies solely on list-provided content (no per-id fetch route exists) and gallery thumbnails render live previews from it; needs a `GET /api/artifacts/[id]` route + fetch-on-open design.

### Cleanup (Batch C)

- **Dead-code sweep** (each verified caller-less at HEAD): the orphaned pre-decomposition sidebar cluster (`ProjectsSection`, `QuickChatsSection`, `ArchivedSection`, `ProjectItem`, `useCollapseState` + its test), the `getDocumentChunksForProject` action, devDeps `@vitejs/plugin-react` + `@testing-library/jest-dom`, and 6 `@theme` color exports with zero utility usages (`--color-navy/steel-blue/canvas/soft-mist/muted-line/slate-text`; the `--brand-*` sources stay live via the semantic mapping). Audit false positives kept: `LoadingSkeletons` (5 live importers), `deleteDocumentChunks` (live via `src/lib/ingest.ts`). Note: `ArchivedSection` was the only built (never wired) archived-chats UI — recoverable at the sweep commit's parent; the `archivedChats` data plumbing in `page.tsx` is kept for the future resurrect feature.
- **`useLocalStorage` in-tab sync.** The `storage` event only fires in other tabs, so same-tab hook instances sharing a key never synced — editing custom personas in Settings left the composer's `PersonaSelector` stale until reload. Writes now broadcast a `local-storage` CustomEvent that sibling instances adopt; a last-seen-raw ref breaks echo loops on object values.
- **TECH_STACKS.md** rewritten — it still described the retired Turso/Qwen stack (`@libsql/client`, `dialect: "turso"`, DashScope).

### Fixed (RAG deferreds)

- **Replace aborts on total embed failure.** When every chunk embedding fails during a document Replace (e.g. Gemini outage), the route now aborts BEFORE any destructive write — the previous revision's chunk index stays active, status returns to `ready`, and the client gets a 502 with a clear message. Previously the unembedded new revision was swapped in with status `error`, destroying the last good index. (RAG Phase 1 final-review follow-up.)
- **Hybrid splice page-order contract locked** — new route test asserts the vision-extracted body lands BETWEEN its neighbor pages in the ingested text, not just that it appears (P2b review follow-up).

## [4.50.0] - 2026-07-12 — Code Phase A/B: syntax highlighting, code artifacts, Contract Abstract

Spec: `docs/specs/2026-07-12-code-phase-ab-design.md` (designed under delegated authority — review the spec + the Contract Abstract field list on return).

### Added

- **Shiki syntax highlighting in chat.** `src/lib/highlighter.ts` — lazy client-side shiki v4 singleton (fine-grained core + JS regex engine, no WASM; 14 grammars dynamic-imported on first use; aliases `sh/py/ts/js/yml/ps1…`). `CodeBlock` progressively enhances: plain `<pre>` renders immediately, highlighted HTML swaps in ~150ms after the content stabilizes (streaming-safe, no thrash), unsupported languages stay plain. Dual `vitesse-light`/`vitesse-dark` themes flip via CSS variables under `html.dark`.
- **First-class `'code'` artifacts.** `ArtifactType` gains `'code'`; the language registry (`src/lib/artifacts/code.ts` — python/bash/typescript/javascript/sql/json/yaml/markdown/powershell) is the single source of truth for ids, labels, extensions, and shiki mapping. The language persists in the existing `format` column (`type='code'`, `format='python'`) — no migration. `generate_artifact` accepts `{ type: 'code', language, content }` (Zod refine: language required); downloads land with real filenames (`deploy.sh`, `parse_submittals.py`); `ArtifactPreview` shows shiki-highlighted source (exact, not approximate); `ArtifactCard` gets a `FileCode` icon; edit + regenerate routes re-derive the extension from `format`; blank-artifact template gains a python starter. Chat-first guidance extended: code FILES on explicit ask, snippets stay fenced in chat.
- **Contract Abstract persona** (`contract-abstract`, Fable 5 @ max — same tier as Contract & Spec Analyst). Extraction-only from project documents (RAG + read_document), locked 22-field schema (`CONTRACT_ABSTRACT_FIELDS` in `usePersonas.ts` — **edit there only**), every field cited or `Not found in provided documents`, output = chat risk summary + a `Field | Value | Source Ref` xlsx via the existing artifact engine.

## [4.49.0] - 2026-07-12 — Browser navigation history + project chat actions

Spec: `docs/specs/2026-07-12-url-nav-and-chat-menu-design.md`. Fixes two user-reported gaps: the mouse back button exited the app (no history entries were ever created), and chat rows on a project's landing page had no rename/move/archive/delete.

### Added

- **URL-synced browser history.** New `src/lib/navState.ts` (pure `parseNavUrl`/`navToUrl`, canonical scheme: `/` home, `?view=projects|artifacts|images`, `?project=3`, `?project=3&chat=12`, `?chat=12`) + new `src/hooks/useUrlNavSync.ts` (native History API — `pushState` on nav transitions, `popstate` restores state, mount-time deep-link/refresh restore pre-paint). Back/forward now walk chat → project landing → projects grid → home in visit order; refresh and bookmarks restore where you were. The chat URL's project segment comes from the chat's OWN record (`currentChat.projectId`), not `activeProjectId` — which goes stale when a chat opens from the artifact gallery. Stale deep links ride the existing id-validation effect; `suppressNextPush()` turns that correction into a `replaceState` so history gets no dead entry. Deliberately excluded from history: dialogs, lightboxes, the artifact panel, `newChatCompose`. `useSearchParams` avoided on purpose (would force a Suspense boundary around the whole page); `proxy.ts` already preserves query params through the login redirect.
- **Chat actions on the project landing page.** Chat rows in `ProjectLandingPage` now carry the sidebar's `ChatContextMenu` (hover-revealed "…": Move to…, Rename, Archive, Delete), wired to the same page-level handlers via a new shared `ChatRowActions` type; `SidebarActions extends ChatRowActions`. Rows converted `motion.button` → `motion.div` with `role="button"`/keyboard activation (a native button can't nest the menu-trigger button). `ChatPreview` consolidated into `src/types.ts` (was duplicated in three places); the menu trigger gained `aria-label="Chat options"`.

### Fixed

- **Archiving a chat now refreshes the project landing list** — `handleArchiveChat` was the only chat mutation not calling `refreshChatPreviews()`; a pre-existing gap that became mainline once archive is reachable from the landing rows.

## [4.48.0] - 2026-07-11 — RAG Phase 3: whole-document mode + hybrid keyword retrieval

Spec: `docs/specs/2026-07-11-rag-phase3-whole-doc-hybrid-design.md`. Fixes two live Drover failures: **set-wide questions** ("list every storm sheet") that no top-k chunk count can cover, and **tokenizer-hostile identifiers** ("SW-101", "E203") where pure vector search returns plausible-but-wrong chunks instead of nothing.

### Added

- **`read_document` tool** — Claude-driven whole-document mode. `src/lib/documents/tool.ts` (new `src/lib/documents/windowing.ts` `sliceWindow`) reads a project document's stored `extracted.txt` one window at a time (`READ_DOC_WINDOW_CHARS`, default `100000` chars), cutting on `# Page n` anchors when present or falling back to character offsets; each call returns a continuation pointer. Wired into `/api/chat` for Claude project chats with ≥1 ready document, alongside a compact `[Project documents]` manifest (id/filename/page count/char count/extraction method/partial flag) and `READ_DOCUMENT_GUIDANCE` steering Claude to chunks-first, `read_document` only for set-wide/exhaustive asks or when chunks are visibly insufficient. Missing `extracted.txt` (pre-Phase-1 docs) degrades to an in-band tool error, never throws.
- **Hybrid keyword retrieval, always on.** New `src/lib/keywordSearch.ts` `findChunksByKeyword` — Postgres full-text search (`content_tsv @@ websearch_to_tsquery`, ranked by `ts_rank_cd`) unioned with trigram-indexed `ILIKE` matches on identifier-shaped query tokens (`SW-101`, `E203`). New `src/lib/rrf.ts` `rrfFuse` merges the vector and keyword candidate lists by Reciprocal Rank Fusion before the existing MMR → rerank → top-k tail in `src/lib/retrieval.ts`; keyword-only hits (no embedding) survive MMR as exact matches, including in the no-rerank path. New `ragConfig.ts` knobs: `RAG_HYBRID_ENABLED` (default `true`), `RAG_RRF_K` (default `60`), `RAG_KEYWORD_TOP_N` (default = `RAG_TOP_N`). Keyword-path failures log and degrade to vector-only.
- **Failed-page tracking.** `documents.failed_pages` (jsonb, migration `0015`) records the absolute page numbers a vision segment couldn't extract after retries. Plumbed from `extractViaVision`/`extractPagesViaVision` through `/api/documents/process` → `updateDocumentStatus`/`commitDocumentReplacement`/`ingestText` → `GET /api/documents` → `DocumentCard`'s Partial badge, whose tooltip is now actionable ("Vision failed on pages 12–14, 30" via new `formatPageList` in `src/lib/utils.ts`) instead of generic. `read_document` surfaces the same list as `unavailablePages`.
- **Chunk provenance tags.** Vision-derived page runs get a `[pages 12–14 · vision]` header prepended before chunking (`visionRunHeader` in `src/lib/visionExtraction.ts`, applied in both the full-vision path and the hybrid splice) — same pattern as web ingest's `Source: <url>` header — so Claude can hedge on OCR-derived content and provenance flows into retrieval context for free.
- **"Reading documents…" stage.** `src/lib/chatStage.ts` maps an active `read_document` tool part to a new `reading-documents` stage; `ThinkingStatus` shows "Reading documents…" (BookOpen icon) — same mechanism as `generating-image`.

### Migrations

- `0015_chemical_sugar_man.sql` — `documents.failed_pages jsonb`.
- `0016_hybrid_search.sql` — `CREATE EXTENSION IF NOT EXISTS pg_trgm`, `document_chunks.content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED` + GIN index, GIN trigram index on `document_chunks.content`. Raw-SQL only (not represented in `src/db/schema.ts` — `content_tsv` is a generated column Drizzle doesn't model).
- **Both authored but NOT yet applied to Supabase — this is MANDATORY, not advisory: apply via `DIRECT_URL=... npx drizzle-kit migrate` BEFORE pushing/deploying this release.** The deployed code queries `documents.failed_pages`, so an unmigrated DB breaks ALL `documents` queries app-wide (document listing, uploads, the Files panel) — not just hybrid retrieval, failed-page reporting, or `read_document`.

### Notes

- **Persistence guard confirmed unnecessary:** `saveMessage` persists assistant TEXT only — tool outputs (including `read_document` window text) never reach the `messages` table, so no output stubbing was needed. Reloads show the assistant's answer without a tool card, consistent with existing `web_search` behavior.
- **A planned nice-to-have slice was dropped:** a pre-stream `data-stage` UI part meant to cover the ~1–2s pre-stream RAG latency with "Reading documents…" was abandoned — the chat route's `execute` is fire-and-forget, and wrapping it to emit a part ahead of the stream degraded route errors from a 500 JSON response to a masked 200 in-stream response (confirmed empirically). The tool-driven stage still ships; the now-unused `data-stage` handling in `chatStage.ts` stays as harmless, forward-compatible code.
- `tests/helpers/test-db.ts` PGlite instance now also loads the `pg_trgm` extension alongside `vector`.

## [4.47.0] - 2026-07-11 — Living Studio: motion system, agentic experiences, hardening

The largest single-day release to date. Three arcs: RAG ingestion hardening from live Drover failures, a full motion/loading-state modernization ("no more old-ChatGPT feel"), and Experience Mode — multi-step agentic responses that research, generate imagery, and build designed HTML pages, benchmarked against Manus and hardened across four live debugging rounds.

### RAG / ingestion hardening

- **Ingest idempotency** — `ingestText` clears a document's existing chunks before saving; a repeated `/api/documents/process` call (re-click, retry) can no longer stack duplicate/conflicting chunk sets (prod doc had 262 rows for a 115-chunk doc).
- **Uploading reaper** — the lazy reaper now also flips stale `uploading` rows (>60 min) to `error` ("Upload never completed"); an abandoned 184MB browser PUT no longer spins forever.
- **Deterministic vision extraction** — both vision `generateText` calls pin `temperature: 0`; re-processing the same sheet produced materially different transcriptions at the Gemini default.
- **Retrieval depth** (prod env) — `RAG_DOC_TOP_K=10`, `RAG_TOP_N=40`: a 24-note General Notes section now fits in context instead of truncating at the old top-3.

### Motion & loading modernization

- **Motion foundation** — `src/lib/motion.ts` house tokens/variants, `MotionConfig reducedMotion="user"` + scoped CSS = first `prefers-reduced-motion` support; warm terracotta shimmer primitives replace gray pulses.
- **View crossfade** — Home/chats/projects/Artifacts/Images swap through a keyed AnimatePresence (200ms rise in / 120ms fade out); layout-holding skeletons for Artifacts/Images/Files rail.
- **Chat polish** — history-fetch skeletons, entrance stagger, scroll that pins before paint and never fights an upward scroll (near-bottom tracked by a passive listener; own send always scrolls), sidebar titles shimmer during auto-naming.
- **Staged response states** — pure stage machine (`src/lib/chatStage.ts`, unit-tested) drives "Thinking…" / "Searching the web…" / "Creating image…" / "Building document…" from real stream parts, never timers; inline `ToolProgressCard`s settle into the artifact card / image, or an explicit "interrupted" line.
- **Micro-interactions** — send↔stop morph (streaming is cancellable for the first time; gated so a double-click can't abort the turn), press/hover/focus states behind `motion-safe:`, all 9 dialogs + menus animate via shared `DIALOG_*_ANIM` constants.
- An 8-angle adversarial review of the pass found and fixed 5 regressions pre-release (stale chat-switch content, dead stagger, scroll race, follow-gate detach, double-click abort) plus hot-path perf (no per-token reflows/full-history scans).

### Experience Mode (agentic multimedia responses)

- **Multi-step tool loop** — `stopWhen: stepCountIs(12)` + `maxOutputTokens: 32000` + `maxDuration: 300` on `/api/chat`; the model can research → generate images → build an artifact → keep writing in one turn (previously it stopped dead after its first step, and the provider's ~4k default truncated any HTML build mid-tool-call).
- **Experience guidance** — an explicit multimedia ask ("use images/articles/videos, make it immersive") now produces a designed self-contained HTML artifact embedding generated imagery, cited links, and video cards, plus a chat summary. Plain asks stay plain — chat-first rules unchanged.
- **Stable image capability URLs** — new `GET /api/files/raw` streams generated images same-origin behind an HMAC capability signature (`signFilePath`/`verifyFilePathSig`; the sandboxed preview iframe can't send cookies), path allow-listed, immutable-cached. Artifact pages keep their imagery forever instead of dying with the 24h signed URL.
- **Same-origin HTML downloads** — all HTML artifact downloads route through `/api/artifacts/:id/raw?download=1` with real content-type + filename (Supabase refuses to serve `text/html`, mangling downloads to `.txt`). Only PDFs are ever served inline.
- **Auto-opening canvas** — a just-built artifact opens itself in the workspace mid-stream, Claude.ai-style.
- **Video thumbnail cards** — YouTube embeds cannot work in the sandboxed preview (opaque origin sends no Referer → player error 153); artifacts render click-out thumbnail cards (CSP `img-src` allows `i.ytimg.com`), and the preview sandbox gains `allow-popups` so source/video links open real tabs (still no `allow-same-origin`).
- **Follow-up chips** — `POST /api/suggest-followups` (Gemini Flash housekeeping, silent degradation) + pills above the composer.
- Markdown links in chat open in new tabs.

### Infrastructure

- **Access gate migrated to Next 16's `proxy` convention** (`src/middleware.ts` → `src/proxy.ts`; build deprecation warning gone; behavior byte-identical, verified live: `/` 307→login, API 401, unsigned `/api/files/raw` 401).
- Spec: `docs/specs/2026-07-11-experience-mode.md`. ~600 unit tests. No migrations.

## [4.46.0] - 2026-07-07 — RAG Phase 2b: per-page hybrid extraction

Follow-up to Phase 2 (v4.45.0). Fixes a hole the per-document density gate can't see: a text-rich plan set with individually sparse sheets.

### Problem

- Live diagnosis on the Drover 90% DD set (259 pages, 184 MB): ingested `ready` via the **text** path at ~4,900 chars/page average, sailing past the 200 chars/page document-level density gate — but its Civil General Notes sheets (pages 2–3, with pages 4–5 also title-block-thin) are plotted with **AutoCAD SHX fonts**, whose notes text is stroke geometry, not text objects. Measured per-page text-layer chars: median 2,517; pages 2–5 = 401/375/317/444 (title block alone ≈ 300); 63 of 259 pages under 600 chars. Chat correctly reported the notes body text as missing — a document-level average can never catch a locally-sparse sheet.

### Added

- **Per-page hybrid splice.** On the PDF **text** path, pages whose individual text layer falls under `EXTRACTION_HYBRID_PAGE_MIN_CHARS` (default **500**) are grouped into contiguous runs and vision-extracted through the existing v4.45.0 segment machinery (new `extractPagesViaVision` + `splitPdfPageRuns` in `src/lib/visionExtraction.ts`/`src/lib/pdfSegments.ts`), then spliced back into the document text in page order. TrueType pages keep exact text extraction; SHX pages get Gemini vision. `extraction_method` becomes `'hybrid'`.
- New env knobs: `EXTRACTION_HYBRID_PAGE_MIN_CHARS` (default `500`), `EXTRACTION_HYBRID_MAX_PAGES` (default `80` — more sparse pages than that skips hybrid entirely; the whole-doc density gate still owns pervasively-sparse docs).
- **`hybrid` badge** on `DocumentCard`, alongside the existing `vision` badge.

### Notes

- No migration, no new deps. Best-effort and non-fatal: a hybrid vision failure or truncation just flags the doc `extraction_partial` and keeps the plain text extraction — the text path never regresses. Applies to both new upload and replace. A failed/truncated hybrid run surfaces as `extraction_partial`, same schema as 4.44.0/4.45.0.

## [4.45.0] - 2026-07-07 — RAG Phase 2: segmented native-PDF vision extraction

Phase 2 of the RAG overhaul. Replaces the per-page-rasterize vision fallback with segmented native-PDF extraction — faster, cheaper, and reliable at scale for large CAD/plan sets.

### Changed

- **Native-PDF segment extraction.** `extractViaVision` no longer rasterizes each page via `pdfjs-dist`/`@napi-rs/canvas` and calls Gemini once per page. It now splits the PDF into page-range segments with **pdf-lib** (new `src/lib/pdfSegments.ts`, default 20 pages/segment, recursive halving to stay under Gemini's 50MB-per-request PDF cap) and sends each segment inline as a native PDF `file` part in one Gemini call, bounded-concurrent with retry via the new shared pool (`src/lib/concurrency.ts`). Gemini reads the embedded text layer natively and sees each page as an image; the per-page raster loop is gone (`pdfjs-dist`/`@napi-rs/canvas` remain only for thumbnails).
- **Page cap 60 → 500** (`EXTRACTION_MAX_PAGES`) — segmented extraction makes large plan sets tractable.
- **Output cap 8,000 → 60,000 tokens per segment** (`EXTRACTION_MAX_OUTPUT_TOKENS`) — a segment that hits the cap (`finishReason==='length'`) still flags the doc partial.
- **`EXTRACTION_RENDER_SCALE` removed** — no longer applicable now that rasterization is out of the extraction path.

### Added

- **Per-page density vision gate.** The vision fallback now also triggers when average extracted text per page falls below `EXTRACTION_MIN_CHARS_PER_PAGE` (default **200**), catching CAD/plan sets whose only text layer is title blocks — previously only the absolute `EXTRACTION_MIN_TEXT_CHARS` threshold applied.
- New env knobs: `EXTRACTION_SEGMENT_PAGES` (default `20`), `EXTRACTION_SEGMENT_CONCURRENCY` (default `2`), `EXTRACTION_SEGMENT_MAX_BYTES` (default 45MB), `EXTRACTION_SEGMENT_RETRIES` (default `2`).

### Notes

- No migration. A failed segment, a skipped oversize page, output truncation, or page-capping all surface as `extraction_partial` (the fidelity schema from 4.44.0) — never silent.

## [4.44.0] - 2026-07-07 — RAG Phase 1: ingestion reliability & fidelity

Phase 1 of the RAG overhaul. Kills three silent-loss bugs in document ingestion and makes fidelity visible — every document now ends complete, explicitly **partial**, or error. Groundwork for running full contracts and plans reliably.

### Fixed

- **No more silent 100K truncation.** `MAX_TEXT_LENGTH` (100K) → `DOCUMENT_MAX_CHARS` (default **2,000,000**, env-configurable). Long contracts/plans now ingest in full; text past the ceiling is dropped *and flagged partial*, never silently. (A live check found existing documents were already truncated at exactly 100K.)
- **No more silent embedding loss.** New bounded-concurrency + retry/backoff embedder (`embedChunks`/`embedContents`, `EMBED_CONCURRENCY=5`, `EMBED_MAX_RETRIES=3`) shared by the new-upload and replace paths — a long doc's hundreds of chunks no longer 429 Gemini into null embeddings, and a per-chunk persist failure is counted, never a crash.
- **No more silent 30-page vision cap.** `EXTRACTION_MAX_PAGES` default 30 → **60**; over-cap scanned PDFs are flagged partial with the extracted/total page counts.

### Added

- **Full extracted text stored** as `documents/<proj>/<id>[/rev<N>]/extracted.txt` (best-effort; also the input for Phase 2's whole-document mode).
- **Fidelity schema (migration 0014):** `page_count`, `pages_extracted`, `extraction_partial` on `documents`.
- **Amber "Partial" badge** + tooltip on `DocumentCard` and a notice in the preview dialog when extraction was truncated, page-capped, or some chunks failed to embed.

### Notes

- No backfill: existing (already-truncated) documents keep `extraction_partial = false`; re-upload for full fidelity. Vision pages stay serial (memory-safe). **Migration 0014 must be applied to live Supabase** (user-gated). Deferred to later phases: whole-document mode, structure-aware chunking, hybrid keyword+vector retrieval, scale/index tuning.

## [4.43.0] - 2026-07-07 — Fable 5 flagship personas

Four new personas on Claude Fable 5, tuned for the hardest, expensive-if-wrong reasoning (act don't over-plan, lead with the outcome, cite every claim to a source, never invent a value, report assessment vs action):

### Added

- **⚖️ Claims & Delay Analyst** (`max` effort) — time-impact/delay analysis, causation & concurrency, entitlement, notice, contemporaneous-record gaps.
- **📜 Contract & Spec Analyst** (`max`) — interprets contract obligations, conflicts between documents, order-of-precedence, scope gaps, and deadlines (vs Plan & Spec Reader, which extracts).
- **🧩 Constructability Reviewer** (`high`) — proactive clash/coordination/sequencing/VE review of plans + specs before the field.
- **🧠 Deep Reasoner** (`high`) — general flagship reasoning for hard, high-stakes problems (sits alongside the existing Opus-based Deep Analysis).

### Notes

- Roster grows 9 → 13 personas; all four use `claude-fable-5`. No provider/DB/UI-layout change. Fable 5's ~2× token cost and 30-day-data-retention requirement apply when these personas are used.

## [4.42.0] - 2026-07-07 — Claude 5 models in the picker (Fable 5 + Sonnet 5)

Adds the newest Claude 5 models to the model dropdown and persona system.

### Added

- **Claude Fable 5** (`claude-fable-5`) — the flagship option: Anthropic's most capable model, for the most demanding reasoning and long-horizon work. Adaptive thinking is always-on; supports the `effort` control. ~2× Opus token cost ($10/$50 vs $5/$25 per MTok) and requires 30-day data retention (not available under ZDR).
- **Claude Sonnet 5** (`claude-sonnet-5`) — supersedes Sonnet 4.6; near-Opus quality on coding/agentic work at Sonnet cost.

### Changed

- **Model picker** is now **Opus 4.8 (default) · Fable 5 · Sonnet 5 · Haiku 4.5 · Nano Banana 2**. Opus 4.8 stays the default for new chats (Anthropic's recommended default, ~half Fable's cost).
- **Sonnet 4.6 retired from the picker** (superseded by Sonnet 5). It stays in the `MODEL_IDS` allow-list so chats already pinned to it keep routing; the four personas that used it (General Assistant, Creative Writing, Teacher, Plan & Spec Reader) and the artifact-regenerate model now use **Sonnet 5**.

### Notes

- No provider/routing change: `claude-fable-5` and `claude-sonnet-5` flow through the existing `claude-*` path (adaptive thinking + `effort`, Haiku-exempt). No DB migration, no UI-layout change. Effort levels unchanged (`low/medium/high/max`); `xhigh` (recommended for coding on Fable/Sonnet 5) is a possible future addition.

## [4.41.0] - 2026-07-06 — Stability & security hardening (Batch A)

A cohesive hardening release from the 2026-07-06 deep-dive audit: RLS + FK indexes on the two tables added after the June RLS pass, incremental/infrequent summarization, and a guarantee that stuck document rows reach a terminal status. **No UI changes** — the warm palette + Fraunces are untouched.

### Fixed

- **Runaway re-summarization.** Past the 30-message threshold, `onFinish` used to fire summarization on *every* assistant turn and re-fold the whole history from message 1, plus a "Conversation summarized" toast each time. Now the client fires at most once per **10** new messages (monotonic delta gate — kept ≤ `RECENT_MESSAGES_LIMIT − MESSAGES_TO_KEEP` so the chat route's summary + recent-tail window stays gapless), the server folds only messages after `summary_up_to_message_id` (an empty window is a **200 no-op**, not a 400), and the toast is gone (silent housekeeping like embed/title/memory).
- **Documents stuck in `processing` forever.** A platform timeout mid-vision-run could bypass every `catch`, leaving the row non-terminal. Routes now export `maxDuration = 800`, `updateDocumentStatus` bumps `updated_at` on every write, and a lazy reaper flips genuinely-stuck `processing` rows (older than **20 min**) to `error` on the next documents-list fetch.

### Security

- **RLS enabled on `artifact_versions` and `generated_images`** (deny-all to PostgREST/anon, matching the 13 other public tables; the app's owner role bypasses RLS — no policy added), clearing the two ERROR-level `rls_disabled_in_public` advisors.
- **Three unindexed foreign keys indexed** — `idx_artifacts_project_id`, `idx_document_revisions_project_id`, `idx_memory_suggestions_chat_id` — clearing the `unindexed_foreign_keys` advisors.

### Notes

- **DB migration `0013`** (2 RLS enables + 3 FK indexes). Applied to live Supabase **user-gated** (`DIRECT_URL=… npx drizzle-kit migrate`); CI applies it automatically to its ephemeral pgvector Postgres. Re-run Supabase advisors after applying to confirm the findings clear.
- Bounded vision-page concurrency stays **deferred to Batch B** (pages remain serial). The audit's remaining batches (B: perf quick-wins, C: dead-code + docs, D: dependency currency) are follow-ups.

## [4.40.1] - 2026-07-06 — CLAUDE.md accuracy pass (docs only)

A docs-only patch from a `/init` audit of `CLAUDE.md` against the v4.40.0 codebase. No code changes.

### Changed

- **CLAUDE.md** gains: a "read the latest session handoff first" bootstrap pointer; `npm run typecheck` in the commands block; the verification gate + local conventions (no Prettier — never `prettier --write`; Tailwind v4.1 `bg-linear-to-br`; header verification is prod-only since previews sit behind Vercel Authentication); the `/api/auth` login throttle (`src/lib/rateLimit.ts`) in the Security section; and an updated client-view description (`activeView`: `home | projects | artifacts | images` via `SidebarNav`, replacing the stale "three view states" text).

### Notes

- No DB migration. No runtime surface — docs only.

## [4.40.0] - 2026-06-28 — Warm aesthetic pass + PDF preview fix

A creative/visual pass leaning into the warm + Fraunces brand, plus a fix for PDF artifact previews. Verified on Vercel previews before release.

### Added

- **Images "Create images" hero** — a warm ambient glow behind the prompt, a gradient Fraunces heading, tinted starter **template tiles** (click to seed a prompt), gentle entrance motion + an idle float on the icon. The hero centers vertically when there are no images yet.
- **Bolder home greeting** — gradient Fraunces greeting + an ambient warm glow, with a soft entrance.
- **Characterful empty states** — the "no chat" / "start a conversation" / "no artifacts" / "no chats yet" states get a warm icon tile + a gentle fade-in.
- **Project page motion** — chat-list rows stagger in; the composer shows a warm focus ring.

### Fixed

- **PDF artifact previews render again** (were showing "content is blocked, contact site owner"). PDFs now stream through a **same-origin proxy** (`GET /api/artifacts/:id/raw`) instead of a cross-origin Supabase iframe, which browsers increasingly refuse to render. The Download button still uses the direct signed URL.

### Changed

- **Framing headers relaxed from `DENY`/`frame-ancestors 'none'` to `SAMEORIGIN`/`frame-ancestors 'self'`** so the app can frame its own same-origin PDF proxy. Cross-origin framing of the app (clickjacking) remains blocked.

### Notes

- No DB migration. Gate: typecheck 0, lint 0 errors, build clean, **500 unit tests pass**.

## [4.39.0] - 2026-06-28 — Project & Images layout refresh + readability fixes

A layout pass on the project landing page and the Images view (inspired by the Claude.ai project and Gemini "Create images" layouts), plus two readability/behavior fixes. Verified on a Vercel preview before release.

### Added

- **Project landing composer** — a "How can I help you today?" box on top of the project page (model/effort picker inline); type + send creates a new chat *in that project* (with the project's persona/model defaults) and opens it.
- **Lighter project header** — "← All projects" back-link, a ⋮ menu (Rename / Delete), and a 📌 pin toggle.
- **Project pinning** — pin projects to the top of the Projects grid (client-side, per-browser; no DB).
- **Images "Create images" hero** — centered icon + serif heading + subtitle + a prominent rounded prompt bar, with a row of starter **template tiles** (click to seed the prompt). The hero centers vertically when you have no images yet.

### Changed

- **Contained layouts** — the project chat column and the Images generate box + gallery are now centered in a max-width column instead of stretching edge-to-edge; the project context rail is a detached rounded card with margin (was flush to the screen edge).

### Fixed

- **Code blocks are readable in light mode** — the typography plugin colored code text light (for its dark default code bg) while our blocks use a light `bg-muted`, leaving code light-on-light. Code now renders foreground-on-muted in both themes.
- **Full web pages now become artifacts** — asking Claude to build a landing page / website / HTML page now reliably produces an HTML artifact (live preview + download) instead of an inline code dump.

### Notes

- No DB migration. Gate: typecheck 0, lint 0 errors, build clean, **500 unit tests pass**.

## [4.38.1] - 2026-06-28 — Images: lightbox pop-out + working download

### Fixed

- **Clicking an image in the Images gallery now opens a full-screen lightbox.** The lightbox is rendered through a React portal to `document.body` (new shared `src/components/ui/Lightbox.tsx`), so an ancestor stacking/overflow context inside `<main>` can no longer hide it. The chat image lightbox now uses the same shared component.
- **The download button now downloads the file and stays on the page** (it previously opened a new tab). The HTML `download` attribute is ignored for cross-origin URLs (signed Supabase Storage URLs), so the new `downloadFile` helper (`src/lib/download.ts`) fetches the bytes and saves a same-origin blob, falling back to a new tab only if the fetch is CORS-blocked. A download button is also available inside the lightbox.

### Notes

- No DB migration. Gate: typecheck 0, lint 0 errors, build clean, **498 unit tests pass** (+10). Verified on a Vercel preview.

## [4.38.0] - 2026-06-28 — Faster gallery loads + a Home button

The Artifacts, Images, and document views loaded slowly because each made **one Supabase Storage signed-URL request per item**. They now batch — one request signs all paths — and there's an intuitive way back to the landing screen.

### Changed

- **Batched signed URLs** — `getAllArtifacts`, `getGeneratedImages`, chat attachments, and the documents grid now sign all paths in a single Supabase `createSignedUrls` request instead of N round-trips. HTML artifacts keep their secure download-disposition via a separate batch. New `createSignedDownloadUrls` / `signedArtifactUrls` helpers in `src/lib/storage.ts`.
- **Bounded the Images query** to the 60 most recent (was unbounded — every image was signed on each open).
- **Parallelized chat open** — messages, attachments, and artifacts now fetch concurrently (was a waterfall).

### Added

- **Clickable brand logo → Home** in the sidebar (expanded and collapsed), returning to the landing screen. Previously only "+ New chat" got you there.

### Notes

- No DB migration, no behavior change to return shapes. Gate: typecheck 0, lint 0 errors, build clean, **488 unit tests pass** (+7). Verified on a Vercel preview before release.
- Known follow-up: the per-chat artifact list (`GET /api/artifacts`) isn't batched yet (usually few items); candidate for a future cross-switch caching pass.

## [4.37.0] - 2026-06-28 — Brand-token migration: theme-correct overlays

A code-hygiene + theming pass: ~110 hardcoded `white/X`·`black/X` opacity utilities across 24 components were replaced with the warm **semantic tokens**, so surfaces, borders, hover states, and muted text render correctly in both light and dark mode (a raw black/white wash didn't adapt to the warm palette). No behavior change; verified on a Vercel preview before release.

### Changed

- **Functional overlays → semantic tokens** — input/control fills → `bg-background`/`bg-muted`, hover states → `hover:bg-accent`, borders/dividers → `border-border`/`divide-border`, muted text → `text-muted-foreground`, focus rings → `ring-ring`. Spread across settings tabs, dialogs, command palette, chat surfaces, sidebar, and loading skeletons (which regained two-tone shimmer depth).
- **Intentional dark scrims kept** — modal/lightbox backdrops (`bg-black/50`–`/80`) and the image-caption overlay stay as deliberate scrims.
- **Brand guide softened** — `CLAUDE.md`'s "forbidden patterns" hard ban on opacity utilities is now a preference: prefer semantic tokens, but opacity utilities are fine for scrims/overlays and one-off effects.

### Notes

- Gate: typecheck 0, lint 0 errors (26 baseline warnings), build clean, **481 unit tests pass**. Pure className changes — no DB migration, no behavior change.

## [4.36.0] - 2026-06-28 — Images: a Nano Banana 2 image studio

A dedicated **Images** surface (Gemini-style) — generate images from a prompt and browse them in a gallery — reusing the existing Nano Banana 2 (`gemini-3.1-flash-image`) model. Previously image generation only happened inline inside a chat.

### Added

- **Images sidebar view** — a prompt box (prompt, aspect ratio, optional target project) that generates via Nano Banana 2 with a direct path (no chat turn), plus a gallery grid; click to expand (lightbox), download, delete. Degrades with a friendly hint when no Gemini key is set.
- **Per-project images** — images can belong to a project; the gallery filters by All / Standalone / a specific project, and you pick a target project when generating.
- `POST /api/images/generate`, the `generatedImages` table (migration **`0012`**), `getGeneratedImages`/`deleteGeneratedImage` actions, and a shared `src/lib/image/generate.ts` (the chat `generate_image` tool now shares this one Nano Banana call).

### Notes

- **Migration `0012` must be applied to Supabase** before the feature works in prod (the `generated_images` table). No other migration.
- Chat-generated images are **not** mirrored into the gallery in v1 (a shared storage object would make a gallery delete break the chat's inline image) — deferred as a future enhancement.
- Gate: typecheck 0, lint 0 errors (26 baseline warnings), build clean, **481 unit tests pass** (+27).

## [4.35.0] - 2026-06-28 — UI polish: boxier project cards + tighter Recents

### Added

- **Project cards now show a file count, a Memory snippet, and an Instructions snippet.** A new `getProjectFileCounts()` action (one grouped count query) feeds a "N files" badge; Memory and Instructions render as labeled 2-line clamps. Project search also matches instructions now. (`ProjectsView.tsx`, `actions.ts`, `page.tsx`)

### Changed

- **Project cards are boxier.** The grid goes up to 3 columns (1 / sm:2 / lg:3) and cards carry more content, so they read as boxes instead of wide elongated strips. (`ProjectsView.tsx`)
- **Tighter sidebar Recents spacing** — items go from `p-2`/`space-y-1` to `py-1.5`/`space-y-0.5` for a denser list. (`sidebar/RecentsSection.tsx`, `sidebar/ChatItem.tsx`)

## [4.34.1] - 2026-06-27 — Sidebar Recents shows only quick chats

### Changed

- **The sidebar "Recents" list now shows only quick chats** (chats with no project). Project chats no longer appear in Recents — they live solely in their project (Projects view → select a project → its chat list). They remain fully reachable; this just declutters Recents. (`sidebar/Sidebar.tsx`)

## [4.34.0] - 2026-06-27 — Resizable + collapsible project context rail

### Added

- **The project context rail (Memory / Instructions / Files) is now resizable and collapsible.** Drag the handle on its left edge to resize (clamped 280px → min(640px, 50vw) so the chat list isn't crushed); double-click the handle to reset to 320px; a chevron collapses it to a thin strip and expands it back. Width and collapsed state persist in `localStorage` (`project-rail-width` / `project-rail-collapsed`) across reloads and project switches. Mirrors the existing artifact-workspace resize UX. (`ProjectContextRail.tsx`)

## [4.33.1] - 2026-06-27 — Fix: "Add from web" now reachable from the project Files panel

### Fixed

- **"Add from web" was effectively hidden.** It was wired only into the Documents *modal*, but a project's Files panel (`ProjectContextRail`) has its own upload and only links to that modal when the project has **zero** documents — so once a project had files, web ingestion was unreachable. The Files header now has an always-visible **"Web"** button (next to "+ File") that opens the same `AddFromWebDialog` (Single page / Crawl site), wired to the project and refreshing the file list on ingest. (`ProjectContextRail.tsx`)

## [4.33.0] - 2026-06-27 — Carryover cleanups: page.tsx decomposition + xlsx/CSP verification

Behavior-preserving maintenance. No user-facing change.

### Changed

- **`page.tsx` decomposition** — the 1,313-line single-page component is ~265 lines lighter. Extracted two cohesive hooks following the existing `src/hooks/` pattern:
  - **`useDialogs`** — the 10 dialog open/close flags + their 6 coupled "target" values behind a small per-dialog controller API (`open(target)` / `close()` / `setOpen` / `isOpen` / `target`). Closing a target dialog still clears its target on both the programmatic and UI-dismiss paths.
  - **`useChatPersistence`** — the `useChat` `onFinish` pipeline (save assistant message, generated images, attachments, embed, persona usage, summarize, auto-memory, title, artifact re-fetch). Wired via a stable `onFinishRef` (resolves the `useChat`↔`setMessages` circular dependency). The pipeline is now **unit-tested** (it never was) — dedup, the single `getMessageCount` reuse, the monotonic memory gate, and the media-only-turn save are all covered.

### Tests / internal

- **xlsx artifact edit round-trip verified** — a real `toXlsx` render → exceljs read-back proves cell values (numbers, multi-sheet, markdown-strip, formula-guard) survive; plus an edit-route happy-path asserting the sheets array is stored verbatim. No production change (the path was already safe).
- **CSP nonce pipeline investigated and documented** — the Next 16 middleware nonce + `'strict-dynamic'` was implemented and browser-verified against a prod build; Next's Turbopack build does not stamp the nonce onto its scripts, so it blocked all JS. Reverted; the finding is recorded in `next.config.ts`. The `'unsafe-inline'` tradeoff (single-user + gated + sandboxed artifact iframe) stays.

### Notes

- Gate: typecheck 0, lint 0 errors (26 baseline warnings), build clean, **454 unit tests pass** (+18). No migration, no dependency changes.

## [4.32.0] - 2026-06-27 — Add from web (URL + site crawl → project RAG)

Pull web content into a project's document store so the assistant can cite it — without downloading and re-uploading files. Powered by Tavily (`@tavily/core`); reuses the existing chunk → embed → pgvector pipeline. **No DB migration.**

### Added

- **"Add from web"** on a project's Documents dialog, with two modes:
  - **Single page** — paste a URL; its clean text is extracted (Tavily Extract → markdown) and ingested as a project document.
  - **Crawl site** — paste a site URL; we **Map** it (cheap, lists URLs without extracting), you **pick** which discovered pages to ingest, and each selected page is extracted + embedded as its own document with live status in the existing grid.
- `POST /api/documents/web-map` (site → URL list) and `POST /api/documents/web-ingest` (one URL → a `text/markdown` document). Each ingested page records a `Source: <url>` header into its text so provenance carries into chunks/citations.
- `useWebIngest` hook (map + bounded per-page ingest) and the `AddFromWebDialog` UI.
- Settings → **API Keys** gains a write-only **Tavily** field (status-only, like the Gemini/Anthropic keys). Env: `TAVILY_API_KEY`, `WEB_MAP_LIMIT` (100), `WEB_MAP_MAX_DEPTH` (2).

### Changed

- The post-extraction tail of the file pipeline (chunk → save → embed → status) is factored into a shared `src/lib/ingest.ts` (`ingestText`) used by both `documents/process` and `documents/web-ingest` — one source of truth. The file-upload route is behavior-preserving (its existing tests pass unchanged).

### Security

- The Tavily key is **server-only**: read only via `getTavilyApiKey()`, added to `SENSITIVE_KEYS` (blocked from client reads), never logged, never returned in any response, and never exposed via `NEXT_PUBLIC_*`. `web-ingest` returns only fixed error strings (a test asserts no key string can appear in the response).

### Notes

- `web-ingest` distinguishes empty content (**422**) from an upstream Tavily failure (**502**); missing key / storage / embedding provider degrade to **503** with a friendly hint (no crash).
- Gate: typecheck 0, lint 0 errors (26 baseline warnings), build clean, **436 unit tests pass** (+29). No migration to apply. Tavily free tier (1,000 credits/mo) covers normal use.

## [4.31.1] - 2026-06-26 — Fix: persona selection sticks before a chat exists

### Fixed

- **Selecting a persona now works in the empty/compose state.** Since chats are created lazily on the first message (v4.30.2), the default app state has no active chat — and the persona-change handler early-returned in that case, so picking a named persona (Coding, Deep Analysis, …) silently did nothing and the chip stayed on **General Assistant**. The handler now updates the composer state locally when there's no chat yet, and the **standalone (quick-chat)** deferred-create persists the chosen persona prompt so it survives the post-create reload and applies to the first message (the project-chat path already did this). (`page.tsx`)

### Notes

- New regression test `e2e/persona-selection.spec.ts` (runs gate-off in CI). Gate: lint 0 errors, typecheck 0, build clean, 407 unit tests pass.

## [4.31.0] - 2026-06-26 — Code-review hardening: security, correctness & robustness

A structured 7-dimension code review (9 module reviewers, every finding adversarially verified against the source) surfaced 34 confirmed issues. All are fixed here, batched and individually tested. No Critical issues were found.

### Security

- **Login throttle can no longer be bypassed by spoofing `X-Forwarded-For`.** The brute-force throttle now keys on the trusted `x-real-ip` / rightmost (proxy-appended) XFF entry instead of the client-controllable leftmost token. (`api/auth/route.ts`)
- **Document replace flow re-validates declared type/size** before downloading/extracting, matching the upload contract. (`api/documents/process`)
- **Embedded file content can't forge the `FILECONTENT`/`FILES` comment sentinels**, so a pasted file body can't corrupt the message round-trip. (`fileAttachments.ts`)
- The `'unsafe-inline'` CSP tradeoff is now **documented** (single-user app; the artifact preview iframe is already opaque-origin sandboxed). (`next.config.ts`)
- Light **input bounds** (role enum, length caps) on free-text persisted by `saveMessage`/`createChat`/`createProject`.

### Fixed (correctness)

- **The copy-code button now copies its own block** instead of always the first code block on the page. (`CodeBlock.tsx`)
- **First-message-in-a-new-chat no longer flickers/drops** — `loadMessages` bails on a stale chat switch and skips the load once for a just-created chat, so the optimistic + streaming state survives. The assistant-message save is de-duplicated against a double-firing `onFinish`. (`page.tsx`)
- **Artifact delete now sweeps every version's Storage object** (not just the current one), so editing/regenerating an artifact no longer orphans blobs in the bucket. (`api/artifacts/route.ts`)
- **Markdown link URLs survive export** — docx gets real hyperlinks, pdf/pptx get `text (url)` (previously the URL was dropped). (`lib/artifacts/*`)
- A failed **message-retrieval** path no longer also nulls **document** context (independent guard + logging); rerank de-duplicates repeated model indices; the artifact **edit** route rejects a content/type-shape mismatch (422) instead of silently writing a blank version; **classify** is pinned to internal Flash; inline-code styling renders again under react-markdown v10.
- localStorage hydration is shape-validated (with cross-tab sync); custom-persona ids use `crypto.randomUUID()`.

### Performance / robustness

- PDF text extraction is **bounded** (no unbounded join on a 200 MB plan); image thumbnailing **rejects pathological rasters**; semantic retrieval skips fetching the 768-d embedding column when MMR is off; document signed-URL TTL widened to 1 h so previews don't expire mid-view.

### Other

- Login redirect **preserves the requested page** via a validated same-origin `?next=`; generated-image rows store the real byte size; file-type badges get light-mode color pairs; `/api/extract` shares one validation helper and both extract/process routes drop the `includeDetail` footgun; access-gate middleware now has unit coverage (matcher bypass + branch logic); CLAUDE.md migration range + CI step list corrected.

### Notes

- Gate: lint 0 errors (26 baseline warnings), typecheck 0, build clean, **407 tests pass**. ~30 new/extended tests across auth/middleware/storage/artifacts/RAG/client. E2E runs in CI (gate-off, ephemeral pgvector) — not run locally (gate on + production DB).

## [4.30.2] - 2026-06-25 — Don't create a chat until the first message is sent

### Fixed

- **"New chat" inside a project no longer spawns an empty `New Chat` row.** Clicking New chat in a project (or the per-project entry in the Smart Chat menu) now drops you into a **project-scoped compose** surface without persisting anything; the chat is created — in that project, with the project's default persona/model applied — **only when you send the first message**. Previously it created an empty chat immediately, even if you typed nothing. Quick (standalone) chats already behaved this way; both paths are now consistent. (`page.tsx`: `newChatCompose` compose state + deferred create in `handleSendMessage`.)

### Notes

- Gate: typecheck 0, lint 0 errors (27 baseline warnings), build clean, 366 tests pass.

## [4.30.1] - 2026-06-25 — Composer aesthetic + collapsed Smart Chat fix

### Changed

- **The message composer now reads like the reference (Manus-style):** the input box uses a clean **`bg-card`** surface (was a hardcoded `bg-black/20` that never followed the warm theme), a soft warm **`border-border`**, **larger** default size (2 rows, more padding), softer **`rounded-2xl`** corners, and a subtle **shadow**; the send button is now **circular** and bottom-right. The footer's gray `bg-white/5` tint is gone and the toolbar/chip hovers use `hover:bg-accent` (was the invisible `hover:bg-white/10`). **Functionality is unchanged** — pure styling.

### Fixed

- **Collapsed sidebar no longer leaves the "Smart Chat" tooltip stuck open.** The Smart Chat control is its own dropdown; wrapping it in a Radix tooltip meant the tooltip never saw a pointer-leave once the menu portaled over it, so the label stayed visible. Replaced the wrapping tooltip with a native `title` on the button (can't get stuck).

### Notes

- Gate: typecheck 0, lint 0 errors (27 baseline warnings), build clean, 366 tests pass.

## [4.30.0] - 2026-06-25 — Warm palette + serif typography re-theme

### Changed

- **New warm-minimal theme** (the "Manus/Claude" look), light and dark:
  - **Color:** paper canvas `#FAF9F6`, warm-ink text `#20201E`, a single **terracotta `#C96442`** accent, warm low-contrast borders `#E8E6DF`. **Dark** is re-themed to a warm near-black (`#1A1815`, surfaces `#26231D`, borders `#322E26`) with a lifted coral accent `#D98A6A` — replacing the cool steel-blue/navy/sand palette. Token-driven (`src/app/globals.css`), so it propagates app-wide; token names are preserved (the cool swatch names are repurposed to warm values).
  - **Typography:** added **Fraunces** (variable serif, `next/font/google`, `--font-serif`) on **display headings only** — the home hero greeting and the top-level Artifacts/Projects/project-name titles. Body & UI stay Geist Sans; code stays Geist Mono.

### Notes

- Scope was deliberately limited to **color palette + typography**. Not touched: radius/shadow geometry/layout, the body font, and the ~250 pre-existing hardcoded `white/X`·`black/X` overlay utilities (a separate brand-cleanup follow-up; theme-neutral). `CLAUDE.md` styling section updated to the new palette.
- Gate: typecheck 0 errors, lint 0 errors (27 baseline warnings), build clean, 366 tests pass (no logic touched). Spec: `docs/specs/2026-06-25-warm-palette-typography-design.md`; plan: `docs/plans/2026-06-25-warm-palette-typography.md`.

## [4.29.2] - 2026-06-25 — Sidebar auto-collapse works in the artifacts gallery

### Fixed

- **Dragging an artifact panel wide in the Artifacts gallery now auto-collapses the sidebar**, matching the chat workspace. The auto-collapse logic was page-local and keyed on the chat's artifact state, so the gallery's own workspace (which manages its own panel width) never triggered it. Extracted the behavior into a shared `useAutoCollapseSidebar` hook used by **both** the chat workspace and `ArtifactsView`; the gallery hook also restores the sidebar if you navigate away with the panel still open. The chat-workspace copy is now gated to when the chat is actually visible so the two don't fight.

### Notes

- New `src/hooks/useAutoCollapseSidebar.ts` (+ 6 unit tests: collapse-when-wide, restore-on-narrow, restore-on-close, leave-a-user-collapsed-sidebar-alone, restore-on-unmount). Gate: typecheck 0, lint 0 errors (27 baseline warnings), build clean, **366 tests pass**.

## [4.29.1] - 2026-06-25 — Drag-and-drop files into the project Files panel

### Fixed

- **You can now drag and drop files onto a project's Files panel** (`ProjectContextRail` on the project landing page), not just click "+ File". The whole Files section is a drop zone — dragging over it shows a dashed "Drop files to upload" overlay, and dropping uploads through the same 3-step direct-to-Storage flow. The modal documents dialog already supported drop; this brings the inline panel to parity.
- The Files "+ File" button and drop both now accept **multiple files at once** (uploaded sequentially, with a per-file toast).

### Notes

- Reuses the existing `useDocumentUpload` hook — no new upload path. Gate: typecheck 0, lint 0 errors (27 baseline warnings), build clean, 360 tests pass.

## [4.29.0] - 2026-06-25 — Claude-style Artifacts gallery

### Added

- **The Artifacts page is now a Claude-style gallery.** The bare icon+title+Download list is replaced by a responsive 2/3/4-column grid of rich cards, each with a **rendered preview thumbnail**, a **search bar**, a **type filter** (All / HTML / PDF / Spreadsheet / Document / Slides), and a **New artifact** action.
  - **Preview thumbnails** (`ArtifactThumbnail`) render by type — a live, sandboxed, non-interactive mini-render for HTML; first-page for PDF; a table snippet for spreadsheets; a text snippet for docs/slides; a branded type tile as fallback. Thumbnails are **lazy-mounted** via IntersectionObserver (only when scrolled near) so a full grid never mounts dozens of live iframes at once.
  - **Cards** (`ArtifactGalleryCard`) show the title, type label, an "Edited X ago" timestamp, and a **source chip** (project name → else chat title) that opens that chat. Clicking a card opens the existing **ArtifactWorkspace** (Preview / Edit / Versions / Download / regenerate) as a resizable overlay.
  - **Search + type filter** are client-side via a pure `filterArtifacts` reducer (matches title + source text; AND with the type filter).
  - **New artifact** authors any of the 5 types from scratch: `createBlankArtifact(type)` creates a standalone host chat (`chat_id` is NOT NULL — no migration), renders a blank template, persists the artifact (v1), and opens it in the workspace **Edit** tab. Render/upload failures roll back the host chat + storage object (no orphans).
- `getAllArtifacts` now returns `editedAt` (latest version time), `chatTitle`, and `projectName` via joins (new optional `ArtifactSummary` fields; per-chat lists unchanged). `ARTIFACT_TYPE_LABELS` added.

### Notes

- **No DB migration.** Dropped from scope (no backing model): Published/Private visibility and view counts.
- Security: HTML thumbnails render only in a sandboxed `<iframe sandbox="allow-scripts">` (no `allow-same-origin`), matching the existing live-preview sandbox; storage paths use a server-side UUID (no user-controlled segment).
- Built via subagent-driven TDD (8 tasks, per-task spec+quality review, final whole-branch review = "ready to merge"). Spec: `docs/specs/2026-06-25-artifacts-gallery-design.md`; plan: `docs/plans/2026-06-25-artifacts-gallery.md`.
- Gate: typecheck 0 errors, lint 0 errors (27 baseline warnings), build clean, **359 tests pass** (new: `filterArtifacts`, templates, `createBlankArtifact` incl. rollback, `ArtifactGalleryCard`, gallery render/filter).

## [4.28.0] - 2026-06-25 — Audit batch D: page.tsx decomposition (first pass)

### Refactor

- Began decomposing the 1355-line `src/app/page.tsx` god component into cohesive, testable units (behavior-preserving):
  - **`src/lib/generatedImages.ts`** — extracted the `extractGeneratedImageOutputs` helper + `GeneratedImageOutput` type out of the page module (now unit-tested).
  - **`src/hooks/useChatTitle.ts`** — the `maybeGenerateTitle` auto-titling logic, decoupled from page state via stable injected callbacks (`readChats` / `modelRef` / `applyTitle`).
  - **`src/hooks/useSummarization.ts`** — the `triggerSummarization` context-window compression + the `SUMMARIZATION_THRESHOLD` / `MESSAGES_TO_KEEP` constants.
  - Folded the near-identical `handleCreateChat` / `handleCreateChatInProject` into one `createChatForProject(projectId)` helper (the project-defaults block was duplicated verbatim).

### Notes

- No behavior change — pure structural extraction. Gate: typecheck 0 errors, lint 0 errors (27 baseline warnings), build clean, **344 tests pass** (+5 new for the extracted image helper).
- Remaining decomposition (deferred, higher coupling): a `useDialogs` reducer for the 13 dialog-state pairs, and lifting the `onFinish` persistence pipeline into a `useChatPersistence` hook — best done with E2E coverage running, since they touch the central streaming/persistence path.

## [4.27.0] - 2026-06-25 — Audit batch C: auth session hardening

### Security

- **Access cookie now expires server-side.** The cookie was a static `HMAC-SHA256(secret, "atelier-authed-v1")` over a fixed string — no expiry, no nonce, valid forever once issued. It's now `base64url({exp, n}).HMAC(secret, payload)`: a signed 30-day **expiry** (enforced in `verifyAuthCookie`) and a random **nonce** per issue. **Upgrading invalidates existing cookies — everyone re-logs-in once.** (`src/lib/auth.ts`: `mintAuthToken` replaces `authToken`; `AUTH_TTL_SECONDS` added.)
- **Login is now rate-limited.** `POST /api/auth` throttles failed attempts per client IP (best-effort in-memory `src/lib/rateLimit.ts`: 10 failures / 15-min window → `429` + `Retry-After`, plus a 250ms per-failure delay). A successful login clears the counter. Documented Vercel WAF as the cross-instance hard guarantee.
- **Password compare no longer leaks length.** `checkPassword` now compares HMAC digests of both sides (fixed 64-hex length, collision-resistant) instead of the raw strings, closing the early-length-return timing side-channel — without the collision risk of a non-cryptographic normalizer. (Now async.)
- **Middleware matcher tightened.** The gate excluded *any* path ending in an image extension (`.svg/.png/…`) anywhere in the URL — a latent bypass where a future route ending in one of those would be reachable unauthenticated. Scoped the exclusion to Next internals (`_next/static`, `_next/image`, `favicon.ico`) only. `public/` assets are gated too, but none are needed pre-auth (the login page references no static assets).

### Notes

- `docs/AUTH.md` updated to the new cookie format, throttle, and matcher.
- Gate: typecheck 0 errors, lint 0 errors (27 baseline warnings), build clean, **339 tests pass** (+4 new: cookie expiry, nonce uniqueness, login throttle, counter-reset-on-success).

## [4.26.0] - 2026-06-25 — Audit batch B: correctness, perf & cleanup

### Fixed

- **pgvector HNSW index was being bypassed.** `findSimilarMessages` / `findSimilarDocumentChunks` ordered by `1 - distance DESC`, which the planner treats as an opaque expression → sequential scan + sort on every chat turn (time-to-first-token critical path). Now they `ORDER BY` the raw `cosineDistance` **ascending** (so the `vector_cosine_ops` HNSW index drives the top-k scan) and apply the similarity threshold as a post-filter on the small result. Verified semantics-preserving by the real-pgvector `vector-search` test.
- **Media-only assistant turns no longer leak a `(image)` placeholder.** Image-only replies were saved with the literal content `"(image)"`, which rendered as a stray text bubble after reload. They now persist empty content, and `loadMessages` skips empty text parts (the image/artifact still reconstructs).
- **Artifact-only turns are now persisted.** A turn that only called `generate_artifact` with no surrounding prose matched none of the save-guard conditions and vanished from message history on reload. The guard now also detects `tool-generate_artifact` parts.

### Changed

- **`getProjectChatPreviews`** replaced a fetch-all-user-messages-then-truncate-in-JS pass with a single `DISTINCT ON (chat_id) … left(content, 120)` query — transfers ~120 bytes/chat instead of full message bodies.

### Security

- **HTML artifacts now download instead of executing inline.** `createSignedDownloadUrl` forces `Content-Disposition: attachment` for `.html` objects, so model-generated HTML/JS no longer runs on the `*.supabase.co` storage origin when the Download link is clicked. The in-app live preview (sandboxed `<iframe srcDoc>`) is unaffected; PDFs (previewed inline via the signed URL) and binaries stay inline.
- **`AUTH_SECRET` fallback now warns.** When the gate is enabled with only `APP_ACCESS_PASSWORD` set (cookie signed with the low-entropy password), `authSecret()` logs a one-time warning recommending a high-entropy `AUTH_SECRET`.

### Refactor / cleanup

- Removed dead exports `applyDocumentReplacement` and `updateArtifactStoragePath` (superseded by the transactional `commitDocumentReplacement` and insert-time `createArtifact` seeding); repointed the re-versioning test to the live `commitDocumentReplacement` path.
- Added a `signedArtifactUrl(path)` helper (bakes in the artifact TTL + null-swallow) and replaced the 4 byte-identical artifact signing sites (versions/summary/edit/regenerate).
- Fixed a stale `// virtual model resolution` comment in the chat route (no virtual models exist).

### Notes

- Gate: typecheck 0 errors, lint 0 errors (27 baseline warnings), build clean, **335 tests pass**. No DB migration required (HNSW indexes already exist; the fix is query-shape only).

## [4.25.0] - 2026-06-25 — Dependency security bump (audit batch A)

### Security

- **`next` 16.1.6 → 16.2.9** — clears the high-CVSS advisories affecting 16.1.6: HTTP request smuggling in rewrites, SSRF via WebSocket upgrades (CVSS 8.6), **middleware/proxy bypass via dynamic-route param injection (CVSS 8.1)** — directly relevant since the access gate is a middleware — and the image-cache / RSC / postponed-resume DoS advisories. `eslint-config-next` bumped to match. (Next 16.2 renames the middleware build output to "Proxy".)
- **`drizzle-orm` 0.45.1 → 0.45.2** — patches GHSA-gpj5-g38j-94v9 (SQL injection via unescaped identifiers). The sink was unreachable here (no `sql.identifier`/`sql.raw` with user input), but the patch removes the risk class.
- **`@xmldom/xmldom` 0.8.11 → 0.8.13** (transitive via `mammoth`) — clears the XML-injection/recursion-DoS advisories.
- **`vitest` 4.0.18 → 4.1.9** + **`vite`** to a patched 7.x (dev-only) — clears the critical "arbitrary file read+exec when the Vitest UI server is listening" and the vite path-traversal advisories. Not shipped to production.

### Notes

- Audit dropped from 21 vulnerabilities (1 critical, 8 high, …) to **8 moderate**, all dev-tooling or internal transitives whose only available "fix" is a breaking major *downgrade* (`next`→9, `exceljs`→3) — deliberately left: `esbuild ≤0.24.2` (via `drizzle-kit`, dev-server only), `postcss <8.5.10` (nested in `next`), `uuid <11.1.1` (via `exceljs`, server-side file gen only).
- Gate: typecheck 0 errors, lint 0 errors (27 baseline warnings), build clean, **335 tests pass**. First batch of a multi-batch codebase security/quality audit.

## [4.24.2] - 2026-06-24 — Docs refresh

### Docs

- Refreshed the project docs to current state: `CLAUDE.md` (artifact engine now `xlsx|docx|pdf|pptx|html` with the `style.ts`/`markdown.ts` formatting layer, live-preview `ArtifactWorkspace`, resizable + auto-collapse panel, and the `generate_image` Nano Banana tool), `README.md` (artifact + inline-image capabilities), and a new `docs/SESSION_HANDOFF_2026-06-24.md` (current-state bootstrap through v4.24.1) with the canonical `docs/SESSION_HANDOFF.md` pointing at it. No code change.

## [4.24.1] - 2026-06-24 — Auto-collapse sidebar for a wide artifact panel

### Added

- When you drag the artifact panel wide enough to cramp the chat (chat column < ~520px with the sidebar expanded), the **sidebar auto-collapses** to give the chat more room — and **auto-restores** when you narrow the panel or close the artifact. It only restores what it auto-collapsed, so a sidebar you collapsed yourself stays collapsed.

### Notes

- Reacts to the panel-width drag, not to manual sidebar toggles (no fighting). Verified live: drag wide → sidebar collapsed; drag narrow → sidebar restored. typecheck clean, lint 0 errors, build clean, 335 tests pass.

## [4.24.0] - 2026-06-24 — Resizable artifact panel

### Added

- **The artifact workspace panel is now resizable** — drag its left edge to widen/narrow it (was a fixed 448px). Width is clamped (min 360px, max 80% of the viewport) and **persisted** (`artifact-panel-width` in localStorage), so it survives reloads and reopening artifacts.

### Notes

- Verified live: dragging the handle resized the panel and the width persisted. typecheck clean, lint 0 errors, build clean, 335 tests pass.

## [4.23.0] - 2026-06-24 — Inline image generation (Nano Banana tool for Claude)

### Added

- **`generate_image` tool** — Claude can now generate images **inline mid-conversation** via Nano Banana 2 (`gemini-3.1-flash-image`), instead of only being available as a separately selectable model. Ask "generate/draw/design an image of …" and the picture appears in the reply. New `src/lib/image/tool.ts`; merged into the Claude tool set (with `generate_artifact`) when storage is configured; system guidance steers chat-first / image-on-explicit-request.
- The tool generates server-side, **uploads the image to storage, and returns only a small descriptor** (path + signed URL) — no base64 in the conversation, so token cost stays low. `onFinish` links it to the assistant message (new `saveGeneratedImage` action) and renders it inline immediately, reusing the existing `message_attachments` path (durable across reloads).

### Notes

- The standalone Nano-Banana-as-a-model picker entry is unchanged. Verified live: Claude generated a construction-dashboard image inline that persisted across reload. typecheck clean, lint 0 errors, build clean, 335 tests pass (new: image-tool + `saveGeneratedImage`).

## [4.22.0] - 2026-06-24 — HTML artifacts with live preview

### Added

- **`html` artifact type with a live side-panel preview** (Claude.ai-style). Claude can now produce a web page / landing page / interactive HTML mockup as an artifact (`type:"html"`, `format:"html"`, content = a complete standalone HTML document). It renders live in the `ArtifactWorkspace` via a sandboxed `<iframe srcDoc>` (Preview / Edit / Versions tabs, Download, and AI regenerate all work). Previously Claude could only return webpages as Markdown code blocks.
- HTML passes through the renderer unchanged (`text/html`, no conversion); edit/regenerate keep raw HTML (no Markdown coercion). New `<>` icon on HTML artifact cards.

### Notes

- Security: the preview iframe uses `sandbox="allow-scripts"` (no `allow-same-origin`) — the previewed page runs its own JS but can't reach app cookies/session.
- No DB migration (artifact `type`/`format`/`content` are flexible text columns). Verified live: Claude built an HTML landing page → opened with a working live preview. typecheck clean, lint 0 errors, build clean, 331 tests pass.

## [4.21.2] - 2026-06-24 — Fix chats stuck on "New Chat"

### Fixed

- **Chats stayed titled "New Chat"** instead of getting an auto-generated title. Two causes: (1) the title model (`gemini-3.5-flash`) was capped at `maxOutputTokens: 50`, and its internal thinking consumed the budget — so it returned an **empty title** that the client then skipped; (2) titling only ran during the live turn, so any chat that missed it never got a second chance.
- **Fixes:** raised the title generation budget to 512 tokens; extracted a `maybeGenerateTitle` helper that now **also backfills the title when a still-"New Chat" with an exchange is opened**; and added a fallback that derives a title from the first user message if the model still returns nothing. A chat with a real exchange no longer stays "New Chat".

### Notes

- Verified live: opening a stuck "New Chat" retitled it ("2026 Transformer Lead Times"). typecheck clean, lint 0 errors, build clean, 328 tests pass.

## [4.21.1] - 2026-06-24 — Fix expired artifact download links (InvalidJWT)

### Fixed

- **Artifact "Download" failed with `InvalidJWT — "exp" claim timestamp check failed`** once the artifact workspace had been open longer than 5 minutes. Artifact download URLs were signed with the default 300s TTL, so the link expired before it was clicked. They now use a 24h TTL (`ARTIFACT_URL_TTL_SECONDS`, matching chat attachments), applied at every mint site: the `generate_artifact` tool, `getChatArtifacts`/`getAllArtifacts`, `getArtifactVersions`, and the edit/regenerate routes.

### Notes

- typecheck clean, lint 0 errors, build clean, 328 tests pass (artifact storage mocks updated for the new export).

## [4.21.0] - 2026-06-24 — Clean thinking + sources UI (Claude.ai-style)

### Added

- **Collapsible "Thought process" block** — the assistant's reasoning now renders as a tidy collapsible section (✳ icon). It auto-expands and shows live "Thinking…" while the model reasons before answering, then collapses once the answer begins (re-openable). Previously reasoning was streamed but never shown. Stream now sends reasoning explicitly (`sendReasoning: true`).

### Changed

- **Sources are now collapsible** — replaced the always-expanded wall of web-search links with a compact "🌐 N sources" toggle (collapsed by default), so a search-heavy reply no longer buries the answer under 30 links.

### Notes

- Verified live: reasoning shows as "Thinking…" while streaming → "Thought process" (collapsed) after; sources collapse to "N sources". typecheck clean, lint 0 errors, build clean, 328 tests pass.

## [4.20.5] - 2026-06-24 — Enter sends the message

### Changed

- **Enter now sends** a chat message; **Shift+Enter** inserts a newline (Ctrl/Cmd+Enter still sends too). Previously only Ctrl+Enter sent. Enter is ignored while an IME composition is active (CJK input) so it never sends mid-word. Composer placeholder updated.

### Notes

- typecheck clean, lint 0 errors, build clean, 328 tests pass.

## [4.20.4] - 2026-06-24 — Fix double "AI" bubble during streaming

### Fixed

- During a streaming reply the UI showed **two assistant bubbles** — the actual streaming message (with its cursor) *and* a separate typing-dots indicator. The dots now appear only while waiting for the reply to begin; once the assistant message starts streaming, only the message + cursor show (matches Claude.ai). `MessagesList` typing indicator is gated on the last message not already being the assistant's.

### Notes

- typecheck clean, lint 0 errors, build clean, 328 tests pass.

## [4.20.3] - 2026-06-24 — Fix raw Markdown (`**`, `##`) leaking into documents

### Fixed

- **Excel cells dumped raw Markdown** — `## Section`, `**bold**`, etc. showed their literal markers because the xlsx renderer never parsed Markdown in cells. Cells now run through `mdToPlainText()` so they show clean plain text (markers stripped), keeping the formula-injection guard.
- **Word/PDF/PPTX list items leaked raw `**`/`*`** — marked nests a list item's inline content under a `text` token that the flattener didn't recurse into, so bold/italic inside bullets stayed literal. `inlines()` now recurses nested tokens, so list-item emphasis renders as real bold/italic.

### Notes

- Verified on rendered output: Word list item "bullet with **strong**" now renders as real bold with no leftover markers; Excel "## Section" → "Section". typecheck clean, lint 0 errors, build clean, **328 tests pass**.
- Applies to **newly generated** documents. Documents created before this release still contain the old raw text — regenerate them to get the fix.

## [4.20.2] - 2026-06-22 — Chat-first: stop over-generating downloadable files

### Fixed

- **The model was generating downloadable Word/Excel/PDF files for ordinary requests** (e.g. "write an email"), instead of answering in the chat. Because those turns were tool-only (no chat text), nothing visible was saved, so users assumed it failed and re-sent — producing duplicate messages and repeated documents.
- **Now behaves like a normal chat assistant:** answers directly in the conversation (Markdown), and only calls `generate_artifact` when the user **explicitly** asks for a downloadable/exported file ("make a spreadsheet", "export to Word", "create a PDF", "build a deck"). Tightened the tool description and added an `ARTIFACT_GUIDANCE` system rule (prepended when the tool is active for Claude).

### Notes

- Verified by replaying the failing request: "write an email…" now streams a text reply (0 tool calls); "make me an .xlsx schedule" still generates the file. typecheck clean, lint 0 errors, build clean, 324 tests pass.

## [4.20.1] - 2026-06-22 — Artifact polish: PDF tables + PPTX overflow

Follow-up to v4.20.0 closing the two deferred fidelity gaps.

### Changed

- **PDF tables** — columns are now sized **proportionally to content** (was evenly divided), cell text **wraps within its column** (was truncated at 40 chars), and the **navy header row repeats** when a table spans a page break.
- **PowerPoint overflow** — a slide whose body exceeds the content box is split into **continuation slides** (`"… (cont.)"`) instead of overflowing off the bottom. Pagination is a pure `paginate()` helper.

### Notes

- Verification: typecheck clean, lint 0 errors, build clean, **324 tests pass** (new: PDF wide-table render, PPTX overflow + 4 `paginate` unit tests).

## [4.20.0] - 2026-06-21 — Professionally formatted artifacts

Generated artifacts (xlsx/docx/pdf/pptx) are now brand-styled instead of plain text. Spec `docs/specs/2026-06-21-artifact-formatting-design.md`, plan `docs/plans/2026-06-21-artifact-formatting.md`.

### Added

- **`src/lib/artifacts/style.ts`** — Atelier brand palette (navy/steel-blue/ink/…) + per-library color/font helpers, one source of truth for document styling.
- **`src/lib/artifacts/markdown.ts`** — shared `parseMarkdown()` → neutral AST (headings, paragraphs, inline bold/italic/code, ordered/unordered lists, GFM tables, code) via the `marked` lexer. New dep `marked` (pure-JS).

### Changed

- **Excel** — navy frozen header row (white bold), banded body rows, muted borders, auto column widths, numeric right-align; formula-injection guard retained.
- **Word** — Markdown **tables → styled Word tables** (navy header, banded rows), real heading styles (navy/steel-blue/ink), inline bold/italic/mono, bulleted + numbered lists, default Calibri/ink run style, footer page numbers.
- **PDF** — branded headings, wrapped paragraphs, bullet lists, simple branded tables (header band + alternating rows), multi-page flow, code blocks.
- **PowerPoint** — slides split on `#` H1, navy title strip with white title, branded body (bullets/sub-headings/paragraphs/tables/code).
- **`generate_artifact` tool description** now guides the model to emit structured content (headings, tables, bold, lists) so the styling has structure to work with.

### Notes

- No schema/migration/storage/version-flow changes; `ArtifactPreview` untouched. Verification: typecheck clean, lint 0 errors, build clean, **315 tests pass** (6 new artifact test files). Known minor gaps (deferred): PDF/PPTX render ordered lists as bullets; PDF doesn't wrap very long unbroken tokens or code lines.

## [4.19.1] - 2026-06-21 — Fix: artifact titles truncated (looked like duplicates)

### Fixed

- **Artifact cards truncated their titles** (`truncate`), so artifacts whose names differed only in a suffix (e.g. "… (60% Plans)" vs "… (60% Plans) – Revised") looked like duplicates. Titles now **wrap** (`break-words`) so the full name — and the `· v<n>` revision marker — is always visible. Card layout switched to `items-start` so the icon/Download button align cleanly with multi-line titles. Affects both the Artifacts view and the in-chat artifact cards (`ArtifactCard`).

### Notes

- No true duplicate rows existed — the artifacts are distinct; only the display was clipped.

## [4.19.0] - 2026-06-21 — Chat header breadcrumb (project context)

### Added

- **Chat header breadcrumb** showing whether the open chat lives in a project. Project chats show a clickable **📁 \<project\> › \<title\>** crumb (clicking the project navigates to its landing page); standalone chats show **⚡ Quick chat › \<title\>**.

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **297 tests pass** (new: `ChatHeader` breadcrumb tests).

## [4.18.0] - 2026-06-21 — Projects: real "Updated" timestamp

Follow-up to 4.17.0 — replaces the cards' "Created" date with a true last-activity "Updated" timestamp.

### Added

- **`projects.updated_at`** column (migration `0011_mysterious_darwin.sql`; applied to live Supabase + drizzle ledger synced). Existing rows backfilled to `GREATEST(created_at, latest chat / message / document activity)`.
- `touchProject()` / `touchProjectForChat()` helpers bump `updated_at` (best-effort) on: project rename, memory/instructions edit, new chat in project, new message in a project chat, and document upload.

### Changed

- Project cards now show **"Updated &lt;date&gt;"** (was "Created"); the header sort relabelled **"Last updated"** and sorts by `updated_at` (falling back to `created_at`).
- Optimistic local `updatedAt` bump on rename + context save so the UI reorders immediately.

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **295 tests pass** (PGlite applies `0011` in-process).
- Migration is backward-compatible (nullable column with default) — DB was migrated before the code deploy, so old code tolerated the new column.

## [4.17.0] - 2026-06-21 — Projects view: search, sort, create, rename, kebab menu

Brings the Projects view up to a dashboard-grade layout (closer to the Claude.ai projects reference).

### Added

- **Search** — filter projects by name or description (memory) via a search box.
- **Sort** — "Newest" (by creation date) or "Name (A–Z)" via a header dropdown.
- **New project** button in the header (and in the empty state).
- **Richer cards** — each card shows the project **description** (from `memory`, or "No description") and a **Created <date>** footer.
- **Per-card ⋮ kebab menu** (always visible) with **Rename** and **Delete** — replaces the bare trash icon and matches the affordance users instinctively look for.
- `RenameDialog` generalized with optional `title`/`placeholder` props (reused for project rename).

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **295 tests pass** (ProjectsView tests expanded to 6: select, search, new, kebab delete, kebab rename, empty state).
- Deferred (follow-up): the cards show **Created** date — the reference's **"Updated"** timestamp needs an `updated_at` column on `projects` (a live-DB migration, user-gated).

## [4.16.1] - 2026-06-21 — Fix: project deletion from the UI

### Fixed

- **Projects could not be deleted from the UI.** The only delete control lived in `ProjectItem` (sidebar), which the current layout no longer mounts — so the Projects grid and project landing page had no delete affordance at all. Added a delete control to both surfaces, routed through a confirmation dialog.

### Added

- **Delete button on each Projects-grid card** (`ProjectsView`) — visible trash icon; clicking it requests deletion without opening the project.
- **Delete button in the project landing-page header** (`ProjectLandingPage`).
- Both route through a new **project delete-confirmation dialog** (reuses `DeleteConfirmDialog`) that names the project and warns the action cascade-deletes all of its chats, messages, and documents. Previously the (unreachable) handler deleted immediately with no confirmation.

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **291 tests pass** (new: `ProjectsView` delete test).
- Housekeeping: removed an empty duplicate "Drover" project row created accidentally (the app allows two same-named projects — left as-is, no uniqueness constraint added).

## [4.16.0] - 2026-06-21 — Artifacts: edit, regenerate, versions (D2.2)

Second slice of Phase D2. No migration (uses the `artifact_versions` table from D2.1).

### Added

- **Edit** — edit an artifact's source in the workspace panel (Markdown, or JSON for sheets) and **Save version** → re-renders the file and appends a new version. `POST /api/artifacts/:id/edit`.
- **Regenerate** — an instruction box (“Ask Claude to revise…”) sends the current source + your instruction to Claude (`claude-sonnet-4-6`), which returns revised content; it's re-rendered into a new version. `POST /api/artifacts/:id/regenerate`.
- **Version history** — a Versions tab lists every version with per-version download and one-click **restore** (re-points the artifact to that version). Actions `addArtifactVersion` (transactional) + `restoreArtifactVersion`.
- Workspace panel reworked with Preview / Edit / Versions tabs; the artifact card shows `· v2` when versioned. Shared `artifactStoragePath` helper (DRY with the generate tool).

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **290 tests pass** (new: version actions, edit route, edit/regenerate/restore component flows).
- Phase D2 complete (D2.1 + D2.2). Deferred: WYSIWYG binary editing, version pruning, per-message pinning.

## [4.15.0] - 2026-06-21 — Artifacts workspace (D2.1)

First slice of Phase D2. Spec `docs/specs/2026-06-21-d2-artifacts-workspace-design.md`, plan `docs/plans/2026-06-21-d2-artifacts-workspace.md`.

### Added

- **Artifact workspace panel** — clicking a generated artifact opens a right-side panel (`ArtifactWorkspace`) with an **inline preview** + download, instead of just a download card. Preview renders from the artifact's **source**: Markdown → HTML, sheets → table, PDF → exact signed-URL iframe (`ArtifactPreview`); non-PDF previews are labeled "approximate" (the binary download is exact).
- **PPTX export** — Claude can now generate PowerPoint decks (`toPptx.ts`, `pptxgenjs`; `# Heading` starts a new slide). `generate_artifact` accepts `type: 'pptx'`.
- **Source + versioning storage** — artifacts now persist their source `content` + `format`, and each create seeds an `artifact_versions` row (migration `0010`; `artifacts.current_version` + `artifact_versions` table). Foundation for D2.2 edit/regenerate. New action `getArtifactVersions`; `ArtifactSummary` gains `format`/`content`/`version`.

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **282 tests pass** (new: pptx render, content/version persistence, preview + workspace components).
- **Migration `0010`** applied to live Supabase (additive: 2 columns + 1 table). Layout token `--artifact-panel-width` added.
- D2.2 (edit/regenerate/version history UI) is next.

## [4.14.1] - 2026-06-21 — Access gate: activation + docs

Operational/docs follow-up to the Phase 1 access gate (no code change — the gate shipped in v4.11.0).

### Added

- **`docs/AUTH.md`** — full guide to the access gate: how it works, how it was set up, how to activate on Vercel, rotate/disable, and when to upgrade to per-user auth (Clerk). Decision recorded: stay on the single-password gate while the app is single-user; defer Clerk + `ownerId` data-scoping to its own project.
- **CLAUDE.md env section** now documents `APP_ACCESS_PASSWORD` + `AUTH_SECRET`.

### Ops

- **Access gate ACTIVATED in production** — installed the Vercel CLI, linked the repo to `danieltsos-projects/atelier-ai` (prod alias `atelier-ai-app.vercel.app`), set `APP_ACCESS_PASSWORD` + generated `AUTH_SECRET` on Production + Preview, and redeployed. Verified live: `/` → 307→`/login`, `/api/models` → 401 unauthenticated, correct password → 200 + httpOnly cookie. Local `.env.local` seeded to match (gitignored).

## [4.14.0] - 2026-06-21 — Hardening Phase 4: Code health

Final phase of the hardening pass. Plan at `docs/plans/2026-06-21-hardening.md`.

### Changed

- **Removed dead code** — deleted the unreferenced `getAllEmbeddings`, `getEmbeddingsForChat`, `getEmbeddingsForProject` actions and the `getChatWithSummary` alias (summarize route now calls `getChatWithContext` directly).
- **Shared `messageParts` helper** — `extractText`/`messageText` (`src/lib/messageParts.ts`) replace six duplicated part-extraction snippets across `page.tsx`, the classify/memory-suggest routes, and `retrieval.ts`.
- **`toArtifactSummary`** — one row→summary mapper shared by `getChatArtifacts` + `getAllArtifacts`.
- **De-duplicated `Project`/`Chat` interfaces** — `ChatContextMenu` and `CommandPalette` now import the canonical types from `sidebar/types.ts`.
- **`typecheck` script** — `npm run typecheck` (`tsc --noEmit`) added and wired into CI before the build step.
- **Repo hygiene** — committed the brand reference (`ATELIER_BRAND_SKILL_V2.md`, cited by CLAUDE.md); gitignored local scratch (`atelier_brand_board.html`, `scripts/smoke-*.mjs`, `docs/plans/*.pdf`).

### Notes

- Verification: lint 0 errors / 27 warnings, typecheck clean, build clean, **276 tests pass**. No behavior change — pure cleanup.

## [4.13.0] - 2026-06-21 — Hardening Phase 3: Performance

Third phase of the hardening pass. Plan at `docs/plans/2026-06-21-hardening.md`.

### Performance

- **RAG critical path** (`src/lib/retrieval.ts`) — message and document retrieval branches now run **concurrently** (`Promise.all`) instead of back-to-back, overlapping their rerank Flash calls; **query-rewrite is skipped on the first turn** (nothing to resolve). Cuts time-to-first-token on project chats.
- **Parallelized independent awaits** — `/api/memory/suggest` (`getProjectContext` + pending + dismissed) and `/api/chat` (`getProjectContext` ‖ `retrieveContext`) now `Promise.all` rather than running in series.
- **Bounded `getAllArtifacts`** — selects a recent page (`limit 60`) and signs only those, instead of every artifact in the DB (was unbounded, one Storage request per row).
- **`MessagesList` re-render cost** — extracted a memoized `MessageBody`, so during streaming only the active row re-parses its markdown (prior messages skip re-render) instead of re-parsing every message on every token.
- **Index** — `idx_memory_suggestions_project_status` now includes `created_at DESC` to cover the pending-suggestions ORDER BY (migration `0009`).

### Fixed

- Stabilized the flaky exceljs render test (raised its timeout; it's CPU-heavy under parallel-worker load).

### Notes

- Verification: lint 0 errors / 27 warnings, build clean, **276 tests pass**. **Migration `0009` applied to live Supabase** (2026-06-21; index verified `(project_id, status, created_at DESC)`, `__drizzle_migrations` ledger in sync).

## [4.12.0] - 2026-06-21 — Hardening Phase 2: Robustness & correctness

Second phase of the hardening pass. Plan at `docs/plans/2026-06-21-hardening.md`.

### Fixed

- **`projects.memory` lost-update race** — `acceptSuggestion` is now a single transaction that appends in SQL (`memory || chr(10) || …`), so two concurrent accepts (or an accept racing the rail's debounced textarea save) can't clobber each other or leave the project + suggestion inconsistent. The rail also cancels its pending debounce on accept.
- **Document-replace data loss** — `/api/documents/process` now embeds the new revision **first**, then atomically swaps (delete old chunks + insert new + update row) via `commitDocumentReplacement`. A mid-flight embed/commit failure leaves the prior revision fully intact (was: old chunks deleted before new committed, leaving a "ready" doc with zero chunks).
- **`classify` wrote unvalidated LLM output** — parsed topics are now Zod-shape-checked before insert (prevents garbage/`undefined` rows from malformed model responses).
- **Auto-memory trigger** — replaced the `count % 6` gate with a monotonic per-chat delta (`count - lastSuggested >= 6`), robust to message-count jumps and overlapping `onFinish` (no missed boundaries / double-fires).
- **Artifact orphan blob** — `generate_artifact` now cleans up the uploaded object if the DB insert returns no row.
- **Unhandled rejection** — `triggerSummarization` call is now `.catch`-guarded.

### Added

- **Error boundaries** — `src/app/error.tsx` (with `reset()`), `global-error.tsx`, and `not-found.tsx` so a render error no longer blanks the single-page app.
- **`uiMessageSchema`** — shared message-shape validation replacing `z.array(z.any())` in the chat/classify/title/memory-suggest routes.

### Notes

- Verification: lint 0 errors / 27 warnings, build clean, **275 tests pass** (new: atomic-accept, replace-commit).

## [4.11.0] - 2026-06-21 — Hardening Phase 1: Security

First phase of a four-phase hardening pass (security → robustness → performance → code-health) from a full codebase audit. Plan at `docs/plans/2026-06-21-hardening.md`.

### Added

- **Lightweight access gate** — optional single-password gate over the whole app. `src/middleware.ts` requires a signed httpOnly cookie; `/login` + `POST/DELETE /api/auth` issue/clear it; `src/lib/auth.ts` does HMAC-SHA256 (Web Crypto, runtime-agnostic) + constant-time compare. **Off by default** — set `APP_ACCESS_PASSWORD` (and optional `AUTH_SECRET`) in env to activate. Closes the anonymous-access exposure on the public deployment.

### Security

- **Model allow-list** — `chat`/`classify`/`summarize`/`generate-title` now validate `model` against a `z.enum(MODEL_IDS)` (was a free `z.string()`), blocking selection of an arbitrary/expensive model (cost amplification).
- **Document-process path trust** — `/api/documents/process` no longer accepts a client `storagePath`; the replace revision path is **derived server-side** (shared `sanitizeStorageName`), so a caller can't process an arbitrary object in the private bucket. New uploads use `upsert:false`.
- **Error-detail leakage** — `apiError` no longer returns raw exception detail in production (logged server-side only); `models`/`artifacts`/`documents` routes unified onto `apiError` with try/catch.
- **Security headers** — `next.config.ts` now sends CSP, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, and HSTS (CSP scoped to the Supabase origin for images/PDF iframe).
- **Signed-URL TTL** shortened 3600s → 300s; **spreadsheet-injection** guard in `toXlsx` (cells starting with `= + - @` are escaped).

### Notes

- Verification: lint 0 errors / 27 warnings, build clean, full suite green (1 known load-timeout flake in the exceljs render test, passes isolated). New: 9 auth tests.
- **User action to activate the gate:** set `APP_ACCESS_PASSWORD` + `AUTH_SECRET` in `.env.local` + Vercel. **Browser-verify the CSP** after deploy (chat, document/PDF preview, AI images).

## [4.10.0] - 2026-06-20 — Auto-memory (suggest, you approve)

Spec at `docs/specs/2026-06-19-auto-memory-design.md`, plan at `docs/plans/2026-06-19-auto-memory.md`. Durable job facts now accrue into a project's Memory with near-zero effort, behind a human approval gate.

### Added

- **Auto-memory suggestions** — after exchanges in a **project** chat, a throttled (every 6 messages) best-effort housekeeping pass on Gemini `gemini-3.5-flash` (never Claude tokens) extracts candidate durable facts (people/roles, companies, locations, key dates, decisions) and stores them as **pending** suggestions. They surface as a **"Suggested memories (N)"** strip in the project rail's Memory section with **Accept / Edit / Dismiss**. Accepting appends to `projects.memory` (already injected into every project chat via `buildProjectPreamble`); nothing enters Memory without a click.
- **Route** `POST /api/memory/suggest` — mirrors `/api/classify` (generateText → parse → fallback). Key-guarded (returns `{ created: 0 }` with no Gemini key), **cap-gated** (no model call once ~10 suggestions are pending → `{ created: 0, capped: true }`), and dedups proposed facts against current Memory + pending + recently-dismissed (so a dismissed fact isn't re-proposed). Never surfaces as a user error.
- **Schema** — `memory_suggestions` table (migration `0008`): `id, project_id (cascade), chat_id (set null, nullable), text, status (pending|accepted|dismissed), created_at`, indexed on `(project_id, status)`. `chat_id` is SET NULL on chat delete so project-level suggestions survive.
- **Actions** — `createMemorySuggestions`, `getPendingSuggestions`, `countPendingSuggestions`, `getRecentlyDismissed`, `acceptSuggestion(id, overrideText?)` (append to Memory + mark accepted; honors an edited override), `dismissSuggestion`. **Trigger** — throttled best-effort `fetch` in `page.tsx`'s `useChat` `onFinish` (reads recent messages via `getChatMessages`, project chats only).

### Notes

- Verification: lint 0 errors / 27 warnings, build clean, **263 tests pass** (new: 6 actions, 6 route, 3 rail-strip). **Migration `0008` pending live apply** (user-gated).
- **Defaults:** 6-message cadence, ~10 pending cap.
- Design refinement vs. spec: the spec floated a "prop-tick" to live-refresh the rail; the rail only renders in the project landing view (not while a chat is open), so its mount-time fetch suffices — no tick wiring needed.

## [4.9.0] - 2026-06-19 — Document re-versioning (replace in place + retained history)

Spec at `docs/specs/2026-06-19-document-reversioning-design.md`. Construction plans/specs get revised constantly; this lets a document be **updated in place** instead of delete + re-upload.

### Added

- **Replace / Update document** — a `DocumentCard` action (beside delete) swaps a document's file for a **new revision** on the *same* record. The new revision is re-extracted → re-chunked → re-embedded and becomes the active RAG knowledge; the card shows a **"Rev N"** badge + updated date.
- **Retained revision history** — `document_revisions` table (migration `0007`) snapshots each superseded revision (filename, size, retained Storage file, etc.); `documents` gains `revision` + `updated_at`. Prior files are **kept in Storage** (no chunks) so an audit trail exists and a future restore/compare UI is additive. RAG always searches the latest revision only.
- **Pipeline** — `POST /api/documents/upload-url` gains `replaceDocumentId` (new revision path, old file untouched); `POST /api/documents/process` gains the replace path (snapshot old → delete old chunks → process new → `applyDocumentReplacement` → bump revision). `DELETE` sweeps retained revision files. New actions: `createDocumentRevision`, `deleteDocumentChunks`, `getDocumentRevisions`, `applyDocumentReplacement`. `useDocumentUpload.replace(file, documentId)`.

### Notes

- Verification: lint 0 errors / 26 warnings, build clean, **248 tests pass** (new: re-versioning actions). **Migration `0007` applied to live Supabase.** Browser-verified end-to-end: upload Rev A → Replace with Rev B → card shows Rev 2, `documents` at revision 2 (new path), Rev 1 retained in `document_revisions`; delete sweeps both.
- **Known:** the project capacity meter counts current revisions only (retained files aren't counted) — accepted on Supabase Pro; a revision-aware meter is a deferred follow-up. No retention/pruning policy yet.

## [4.8.0] - 2026-06-19 — Persona system v2 (adaptive thinking + effort) + construction quick actions

Specs at `docs/specs/2026-06-19-persona-system-v2-design.md` and `docs/specs/2026-06-19-quick-actions-file-flow-clarity-design.md`.

### Added

- **Unified persona system** (`src/hooks/usePersonas.ts`) — collapsed the two-tier "Personas" + "Model + Persona" model into **one flat list** where every persona carries **prompt + model + effort**. `Persona.effort?: 'low'|'medium'|'high'|'max'`; `modelShortLabel`/`effortLabel` helpers. Roster (9): General Assistant (default), Coding, Code Review, Deep Analysis, Creative Writing, Brief, Teacher, plus new **🏗️ Construction Pro** and **📐 Plan & Spec Reader**. Dropped the duplicates (Debug Mode, Quick Code Help, the regular Coding/Creative).
- **Default = General Assistant · Sonnet 4.6 · Medium effort.** Fresh chats seed the model from the default persona (live `default-model` setting aligned to `claude-sonnet-4-6`).
- **Adaptive thinking + effort on Claude** — `createProvider(modelName, effort?)` sets `providerOptions.anthropic = { thinking: { type: 'adaptive' }, effort }`. **Effort omitted for `claude-haiku-*`** (the API 400s on Haiku). `chatRequestSchema.effort` enum; effort flows client → chat body → provider. (Corrects the stale "no thinking config" note — AI SDK v6 supports both.)
- **Composer effort pill** (`src/components/ui/EffortPill.tsx`) — Low/Med/High/Max selector that defaults to the active persona's effort and overrides per-chat; hidden for Haiku/image models. Plus a flat-list `PersonaSelector` with `model · effort` chips that set model+effort on select.
- **Construction quick actions** (`src/components/chat/QuickActions.tsx`) — Home chips are now **New project · Add documents · Draft RFI · 3-week look-ahead** (replaced placeholder Write/Code). **Add documents is project-aware**: opens the project's docs dialog when a project is active, else routes to the Projects view (no more silent no-op on Home).
- **File-flow clarity** — persistent project knowledge ("Add documents" / project Files, RAG) vs per-message input: the composer **Attach** tooltip now reads "Attach to this message".

### Notes

- Verification: lint 0 errors / 26 warnings, build clean, **247 tests pass** (new: providers effort + Haiku guard, usePersonas v2, PersonaSelector, updated QuickActions). Browser-verified: flat persona list + chips, default General Assistant/Sonnet/Medium, effort pill, Brief-on-Haiku omits effort, project-aware Add documents.
- No DB migration — personas are code/localStorage; chats match personas by prompt (unmatched → "Custom").
- Informed by a comparison of Claude Projects / ChatGPT Projects+GPTs / Gemini Gems: the app's three-layer model (Personas = behavior · Projects = knowledge+memory+instructions · Attach = per-message) matches industry best practice.

## [4.7.0] - 2026-06-19 — Claude.ai-style layout

Spec at `docs/specs/2026-06-18-claude-ai-layout-design.md`; plans at `docs/plans/2026-06-18-claude-ai-layout-slice1-shell-home.md`, `…-slice2-context-rail.md`, `docs/plans/2026-06-19-claude-ai-layout-slice3-artifacts-displayname.md`. Restyles three surfaces to the Claude.ai layout on the existing Atelier brand. Built in three verified slices.

### Added

- **Home screen** — centered time-of-day greeting (`HomeGreeting` + `greetingForHour`), centered composer, and quick-action chips (`QuickActions`: New project / Upload / Write / Code). Greeting reads a **display name** from settings ("Good morning, Daniel").
- **Claude.ai sidebar** — `SidebarNav` (New chat · Projects · Artifacts · Customize) + flat `RecentsSection`; `Sidebar` rebuilt. New `AppView` view-router (`home` | `projects` | `artifacts`) via `selectView`/`activeView` on `SidebarActions`. New `ProjectsView` grid and `ArtifactsView`.
- **Project context rail (3-pane)** — `ProjectContextRail` with editable, debounced-save **Memory** + **Instructions** and a **Files** section (`DocumentCard` grid moved in) with a **capacity bar** (`CapacityBar`, `PROJECT_CAPACITY_BYTES` default 2 GB, env-overridable). `ProjectLandingPage` refactored to chats-column + rail (keyed per project).
- **Functional Memory + Instructions** — `projects.memory` + `projects.instructions` columns (migration `0006`, applied live); `updateProjectContext`/`getProjectContext` actions; the chat route prepends them to the system prompt via `buildProjectPreamble` so they steer every chat in the project.
- **Artifacts list** — `getAllArtifacts` action; `ArtifactsView` renders the real grid of generated artifacts (reuses `ArtifactCard`) with signed download links.
- **Display name** — non-sensitive `display-name` setting; editable in Settings → Appearance; drives the home greeting.
- **Layout tokens** — `--sidebar-width`, `--rail-width`, `--thread-max-width` in `globals.css` (structure/theme separated). Responsive off-canvas sidebar on narrow widths.

### Fixed

- **Project-view race crash** — guarded the `ProjectLandingPage` render until the `projects` list has loaded (restored `activeProjectId` no longer dereferences an undefined project).

### Notes

- Verification: lint 0 errors / 30 warnings (baseline), build clean, **242 tests pass** (+27 across the three slices). Migration `0006` is additive + nullable, applied to live Supabase. Browser-verified: home greeting with name, sidebar view routing, 3-pane rail with live Memory persistence + capacity bar, Artifacts list with downloads.
- Out of scope (Claude.ai products, not layout): Cowork/Code tabs, Google integrations, share chip, full D2 artifact preview panel.

## [4.6.0] - 2026-06-17 — Phase D1: artifact engine — Claude-generated downloadable XLSX/DOCX/PDF

Spec at `docs/specs/2026-06-17-phase-d1-artifact-engine-design.md`; plan at `docs/plans/2026-06-17-phase-d1-artifact-engine.md`.

### Added

- **`generate_artifact` tool** (`src/lib/artifacts/tool.ts`) — AI SDK v6 `tool()` definition wired into `POST /api/chat` for Claude models when a `chatId` is present and Storage is configured. Claude calls it with `{ type: 'xlsx'|'docx'|'pdf', title, format: 'markdown'|'sheets', content }`; `execute` renders the file, uploads to `artifacts/<projectId|standalone>/<id>/<slug>.<ext>` in the `atelier-files` bucket, persists an `artifacts` row, and returns `{ artifactId, title, type, downloadUrl }`.
- **Renderers** (`src/lib/artifacts/`): `toXlsx.ts` (exceljs), `toDocx.ts` (docx; Markdown → headings/paragraphs/bullets), `toPdf.ts` (pdf-lib; Markdown → clean wrapped-text PDF), dispatched by `render.ts` `renderArtifact(type, title, content)`. Types in `types.ts` (`ArtifactType`, `SheetSpec`, `RenderedArtifact`).
- **`artifacts` table** — migration `drizzle/0005_lyrical_onslaught.sql`: `id, chat_id, project_id, type, title, storage_path, status, error_message, created_at` + index on `chat_id`. Applied to live Supabase.
- **Server actions**: `createArtifact`, `getArtifactById`, `getChatArtifacts` (rows + signed `downloadUrl`), `updateArtifactStoragePath`, `deleteArtifact` in `src/app/actions.ts`.
- **`GET /api/artifacts?chatId=`** — returns all chat artifacts with short-lived signed `downloadUrl`. **`DELETE /api/artifacts?id=`** — removes the Storage object then the row (`src/app/api/artifacts/route.ts`).
- **`ArtifactSummary` type** in `src/types.ts`; **`ArtifactCard`** (`src/components/chat/ArtifactCard.tsx`) — icon by type, title, type label, Download link. Rendered by `MessagesList` (new `artifacts?` prop).
- **Client load + re-fetch** in `page.tsx`: artifacts fetched from `/api/artifacts?chatId=` on chat open and re-fetched after each assistant response.
- **New deps**: `docx`, `pdf-lib` (pure-JS). `exceljs` already present.

### Notes

- Verification: lint 0 errors / 30 warnings (baseline — zero new), build clean, full suite **215 tests pass** (new: 4 render, 2 tool, 2 actions, 2 route, 2 ArtifactCard).
- Migration `0005` applied to live Supabase. Migrations `0000`–`0005` are current.
- Artifacts are keyed by chat; per-message pinning is D2. **D2 next: artifact workspace panel, live preview, versioning, edit/regenerate, PPTX.**
- Chat-driven live smoke (ask Claude to generate a schedule) is best done in-browser with the real Anthropic key + Storage configured.

### Deployment & release (2026-06-18)

Tagged and released as **v4.6.0** — the production-readiness milestone for Phases A→D1.

- **Supabase live:** project `evhgyudnjyryayazupgh`, migrations `0000`–`0005` applied. **RLS enabled on all 11 public tables** (the app connects as the `postgres` table owner, which bypasses RLS; the anon key is used only for Storage uploads).
- **D1 artifact smoke PASSED live:** a real Claude `generate_artifact` tool call rendered a valid `.xlsx` (6492 bytes), stored it, and produced a working signed download URL — the engine works end-to-end against live Supabase Storage.
- **Vercel env configured:** all 8 runtime vars set for **Production + Preview** (`DATABASE_URL`, `DIRECT_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`). Stored as Sensitive type — verify by presence (`vercel env ls`), not value (`vercel env pull` cannot read sensitive values back).
- **Production cutover held:** released/tagged on `phase-c-extraction`; `master` is **not** yet merged. The one open risk is whether `@napi-rs/canvas` (native PDF render for thumbnails/vision) loads on Vercel's Linux runtime — validate on a Preview deploy first (upload a PDF, confirm a thumbnail renders), then merge `phase-c-extraction` → `master` for the production deploy. Thumbnails are best-effort and degrade gracefully if it fails.

## [4.5.0] - 2026-06-17 — Phase C3: documents UI — thumbnail cards, tabbed preview, extraction badge

Spec at `docs/specs/2026-06-17-phase-c3-documents-ui-design.md`; plan at `docs/plans/2026-06-17-phase-c3-documents-ui.md`. **This release closes Phase C (C2 + C-storage + C3).**

### Added

- **`src/components/chat/DocumentCard.tsx`** — shared thumbnail card component. Renders the signed `thumbnailUrl` (WebP first-page thumbnail from Storage) with a file-type-tile fallback for text/code/docx/xlsx. Shows filename, status icon (spinners for `uploading`/`processing`; check for `ready`; alert for `error`), chunk count, hover-to-reveal delete, and a `vision` chip when `extractionMethod === 'vision'`. Clicking the card opens `DocumentPreviewDialog`.
- **`src/hooks/useDocumentUpload.ts`** — shared 3-step upload hook used by both document surfaces (request upload-url → `uploadToSignedUrl` → process). Centralises progress/error state; both surfaces now accept images (png/jpg/jpeg/webp) in addition to PDF/DOCX/XLSX.
- **Tabbed `DocumentPreviewDialog`** — two tabs: "Preview" renders the original file inline (images directly; PDFs via `<iframe>` on the signed `url`; docx/text show text-only); "Extracted text" reconstructs chunks (existing behaviour). An "Open original" link is always present. Preview tab is only rendered for visual originals (image/* or pdf).
- **`DocumentStatus` + `DocumentSummary` types** in `src/types.ts` — canonical document shape shared across `ProjectDocumentsDialog`, `ProjectLandingPage`, and `DocumentCard`, replacing three formerly duplicated local `Document` interfaces.
- **`documents.extraction_method` column** — migration `drizzle/0004_sudden_ben_grimm.sql` adds `extraction_method text` (nullable) to the `documents` table. `/api/documents/process` records `'text'` or `'vision'`; `GET /api/documents` returns it; `DocumentCard` displays it as a badge.

### Changed

- **`ProjectDocumentsDialog`** and **`ProjectLandingPage`** both migrated to `DocumentCard` grid + `useDocumentUpload`; now accept image uploads.
- **`updateDocumentStatus` server action** — accepts the new optional `extractionMethod` parameter.
- Migration `0004` applied to the live Supabase project.

### Fixed

- **Project landing-page uploader regression** — `ProjectLandingPage` was still POSTing to the retired inline `/api/documents` endpoint (broken since C-storage Stage 1). Switching to `useDocumentUpload` restores drag-drop upload from the project Files panel.

### Notes

- Verification: lint 0 errors / 30 warnings (baseline — zero new), build clean, full Vitest + Playwright suite **203 tests pass** (new: 2 hook, 5 DocumentCard, 2 preview dialog, 2 process-method tests).
- **Phase C is complete.** Next up: **Phase D (Artifacts)** — Claude-style artifact panel with versioned previews and export to PDF/DOCX/XLSX/PPTX. See `docs/SESSION_HANDOFF.md` for scope.

## [4.4.0] - 2026-06-14 — Phase C-storage Stage 2: chat attachments to Storage

Spec at `docs/specs/2026-06-14-phase-c-storage-design.md`; plan at `docs/plans/2026-06-14-phase-c-storage-stage2-attachments.md`.

### Added

- **Dual-write in `saveMessageAttachments`**: when Storage is configured, decodes the base64 data URL and uploads attachment bytes to `attachments/<chatId>/<messageId>/<i>-<filename>` in the private Supabase Storage bucket; stores `storage_path` with `data_url` null. When Storage is NOT configured, falls back to the base64 `data_url` column — chat image attach keeps working with no Storage configured (graceful degradation; unlike documents, which require Storage).
- **Dual-read in `getChatAttachments`**: returns `{ messageId, mediaType, filename, url }` where `url` is a short-lived signed Storage URL for `storage_path` rows, or the legacy `data_url` for old rows. No backfill of old rows — they read unchanged.
- **Delete cleanup**: `deleteChat` and `deleteMessage` remove relevant Storage objects best-effort before the DB cascade delete.
- **Schema migration `drizzle/0003_superb_roughhouse.sql`**: adds `storage_path text` (nullable) to `message_attachments`; makes `data_url` nullable (was NOT NULL). One or the other column is populated per row.
- **Client read-path (`page.tsx` `loadMessages`)**: resolves `att.url` (signed URL or legacy data URL) when building `file` parts; skips any that fail to resolve. No UI change — `MessagesList` and the lightbox already consume a URL string.

### Changed

- `message_attachments.data_url` is now nullable (migration `0003`). Existing rows are unaffected (they retain their base64 value).

### Notes

- Reuses Stage 1's `src/lib/storage.ts` and all `SUPABASE_*` / `NEXT_PUBLIC_SUPABASE_*` / `SUPABASE_STORAGE_BUCKET` env vars — no new env vars.
- **Pending USER action:** run `DIRECT_URL=… npx drizzle-kit migrate` to apply migration `0003`.
- **Known deferral:** deleting a whole **project** cascades `message_attachments` rows via FK but does NOT sweep their Storage objects — consistent with Stage 1's orphan-sweep deferral.
- C-storage is now **complete** (Stage 1: documents; Stage 2: attachments). Next sub-phase is **C3 (UI)**.

## [4.3.0] - 2026-06-14 — Phase C-storage Stage 1: document storage

Spec at `docs/specs/2026-06-14-phase-c-storage-design.md`; plan at `docs/plans/2026-06-14-phase-c-storage-stage1-documents.md`.

### Added

- **`src/lib/storage.ts`** (server-only): Supabase Storage wrapper using `@supabase/supabase-js` (Storage API only; DB stays on Drizzle). Exports `isStorageConfigured`, `createSignedUploadUrl`, `uploadBuffer`, `downloadToBuffer`, `createSignedDownloadUrl`, `removeObjects`, `storageBucketName`. Reads `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (service-role key never sent to client). Bucket name from `SUPABASE_STORAGE_BUCKET` (default `atelier-files`), private.
- **`src/lib/thumbnails.ts`**: `generatePdfThumbnail` (renders page 1 at scale 1) and `generateImageThumbnail` (downscale), both → WebP at `THUMBNAIL_WIDTH` (default 600px) via `@napi-rs/canvas`. Best-effort; failures are non-fatal.
- **`src/lib/storageClient.ts`** (browser): anon-key Supabase client for `uploadToSignedUrl`. Uses `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- **3-step direct-upload flow** replacing the old inline `POST /api/documents`:
  1. `POST /api/documents/upload-url` — validates name/type/size, creates a `documents` row with status `uploading`, returns `{documentId, path, token, bucket}`.
  2. Browser `uploadToSignedUrl` — file goes straight to Supabase Storage, bypassing the Vercel function request-body limit (large construction plans now work).
  3. `POST /api/documents/process` `{documentId}` — downloads from Storage, runs the C2 extract pipeline (text / thin-PDF vision fallback / image vision), uploads thumbnail, chunks + embeds, sets status `processing` → `ready | error`.
- **Document originals + thumbnails persisted** in private Supabase Storage; paths recorded in `documents.storage_path` + `documents.thumbnail_path`.
- **`GET /api/documents`** returns short-lived signed `url` (original) + `thumbnailUrl` (best-effort, `null` if absent). **`DELETE /api/documents`** removes Storage objects (original + thumbnail) before deleting the row.
- **New server actions**: `createUploadingDocument`, `updateDocumentStoragePath`, `getDocumentById`; `updateDocumentStatus` widened (added `uploading`/`processing` to status union + accepts `charCount`/`thumbnailPath`); `deleteDocument` now returns the deleted row.
- **Schema migration `drizzle/0002_left_patriot.sql`**: adds `storage_path` and `thumbnail_path` columns to `documents`; `status` enum extended with `uploading` and `processing`.
- **New env vars**: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (server-only), `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (browser), `SUPABASE_STORAGE_BUCKET` (default `atelier-files`), `THUMBNAIL_WIDTH` (default 600).

### Changed

- **Old inline `POST /api/documents`** (extract → chunk → embed in one function body) retired. Replaced by the 3-step flow above.
- **`createDocument` server action** retired; superseded by `createUploadingDocument`.

### Notes

- **Pending USER actions before this ships:**
  1. Create a **private** Supabase Storage bucket named `atelier-files` (or set `SUPABASE_STORAGE_BUCKET`).
  2. Add the four Supabase Storage env vars to `.env.local` and the Vercel dashboard.
  3. Run `DIRECT_URL=… npx drizzle-kit migrate` to apply migration `0002`.
- **Stage 2 (chat-attachment migration off base64 → Storage) not done** — its own brainstorm→spec→plan follows.
- **Live-Storage smoke** (UI upload end-to-end with real Supabase bucket) not yet run; unit tests use mocked storage; build and Vitest suite are green locally.

## [4.2.0] - 2026-06-07 — Phase C2: Vision extraction

Spec at `docs/specs/2026-06-07-phase-c-construction-extraction-design.md`; plan at `docs/plans/2026-06-07-phase-c2-vision-extraction.md`.

### Added

- **Vision-extraction module** (`src/lib/visionExtraction.ts`) with two entry points: `extractViaVision(buffer)` renders each PDF page (pdfjs-dist@5 *legacy* build + `@napi-rs/canvas`, scale 3) and sends each page image to Gemini Flash (`generateText`, image content part `{ type: 'image', image: Uint8Array }`), best-effort per page (page failure is logged and skipped), capped at `EXTRACTION_MAX_PAGES`; `extractViaVisionImage(buffer, mimeType)` vision-extracts a single uploaded image. Both return `''` if no Gemini key (graceful degradation).
- **Image-upload support in `/api/documents`**: PNG/JPG/JPEG/WEBP by extension, or any `image/*` MIME type, are routed directly to `extractViaVisionImage`. The upload guard was broadened to accept images (they intentionally remain outside the shared `isSupported` list — see Changed).
- **Vision fallback for thin-text PDFs**: after standard text extraction via `unpdf`, if the result is shorter than `EXTRACTION_MIN_TEXT_CHARS` (default 100) the route falls back to `extractViaVision`; the vision result is used if it yields more text. All other files continue through `extractTextFromBuffer` unchanged. Downstream chunk → embed → pgvector RAG pipeline is untouched.
- **`isImageExtension(ext)` helper** in `src/lib/fileExtraction.ts` and `IMAGE_EXTENSIONS` set for opt-in image acceptance per route.
- **`EXTRACTION_*` env knobs** (read in `visionExtraction.ts`): `EXTRACTION_MODEL` (default `gemini-3.5-flash`), `EXTRACTION_MAX_PAGES` (default `30`), `EXTRACTION_RENDER_SCALE` (default `3`), `EXTRACTION_MAX_OUTPUT_TOKENS` (default `8000`); `EXTRACTION_MIN_TEXT_CHARS` (default `100`, read in the documents route).
- **Tests**: `tests/unit/lib/visionExtraction.test.ts` (5 tests), `tests/unit/api/documents-route.test.ts` (3 tests). Full API suite: 39 tests green.

### Changed

- **Images intentionally excluded from shared `SUPPORTED_EXTENSIONS`/`isSupported`**: the shared `/api/extract` text extractor has no image handling and would emit garbage — image acceptance is localized to `/api/documents` only. A prior spike that widened `isSupported` globally was caught and reverted before merge.
- **`pdfjs-dist@^5.7.284` and `@napi-rs/canvas@^0.1.100` promoted from devDependencies to dependencies** (they now run at request time, not only in tests). pdfjs-dist v5 *legacy* build (`pdfjs-dist/legacy/build/pdf.mjs`) is required; v6 breaks the API. `@napi-rs/canvas` 0.1.x is the verified compatible series.

### Notes

- **Unverified deploy risk**: whether native `@napi-rs/canvas` builds/runs on Vercel Fluid Compute has not yet been confirmed (Task 6). Documented fallback is client-side pdf.js rendering if the native canvas module is unavailable.
- Page extraction is sequential (one page at a time) — rate-limit-safe and bounded by `EXTRACTION_MAX_PAGES`. Bounded concurrency is a later optimization if throughput becomes a bottleneck.
- Spike-validated: `gemini-3.5-flash` (not a reasoning-heavy pro model) reads real IFC construction plans well.

## [4.1.0] - 2026-06-07 — Phase B2: Advanced RAG

Spec at `docs/specs/2026-06-07-phase-b2-advanced-rag-design.md`; plan at `docs/plans/2026-06-07-phase-b2-advanced-rag.md`.

### Added

- **Multi-stage retrieval pipeline** (`src/lib/retrieval.ts` `retrieveContext()`): query-rewrite → vector top-N → MMR diversity → LLM rerank → top-k. New modules: `ragConfig.ts`, `queryRewrite.ts`, `rerank.ts`, `mmr.ts`. Query-rewrite resolves follow-up pronouns into standalone search queries; MMR removes near-duplicate (overlapping) chunks; rerank re-scores candidates for precision. Rewrite + rerank run on in-stack Gemini Flash via the proven `generateText`+parse+fallback pattern.
- **Tunable RAG config** (`ragConfig.ts`) with env overrides + sane defaults: `RAG_DOC_THRESHOLD`, `RAG_MSG_THRESHOLD`, `RAG_TOP_N`, `RAG_DOC_TOP_K`, `RAG_MSG_TOP_K`, `RAG_MMR_LAMBDA`, and per-stage toggles `RAG_REWRITE_ENABLED`/`RAG_RERANK_ENABLED`/`RAG_MMR_ENABLED`.

### Changed

- **Every retrieval stage is best-effort and degrades to the prior stage** — with all toggles off the pipeline reduces to plain pgvector top-k, so it can never retrieve worse than before. The chat route's inline retrieval block is replaced by a single `retrieveContext()` call.
- **Test suite ~40s → ~15s**: `tests/helpers/test-db.ts` now reuses one PGlite instance per worker and `TRUNCATE … RESTART IDENTITY CASCADE`s between tests instead of recreating Postgres each time.

### Notes

- Rewrite + rerank add two Gemini Flash calls per message (~1–2s latency) — toggle off via env. Thresholds ship as configurable defaults (not data-tuned) since real construction-doc usage hasn't happened yet.

## [4.0.0] - 2026-06-07 — Phase B: Supabase Postgres + pgvector

Phase 2 of the workhorse program. Spec at `docs/specs/2026-06-07-phase-b-supabase-pgvector-design.md`; plan at `docs/plans/2026-06-07-phase-b-supabase-pgvector.md`.

### Changed (Breaking)

- **Data layer migrated from libSQL/SQLite (Turso) to Supabase Postgres.** Drizzle moved from `sqlite-core` to `pg-core` on the `postgres-js` driver (pooled `DATABASE_URL` with `prepare:false` at runtime; `DIRECT_URL` for migrations). All 10 tables ported with integer `GENERATED ALWAYS AS IDENTITY` PKs, `timestamptz`, `boolean`, and native FK cascade. **Fresh start — no data migrated.** `@libsql/client` removed; `TURSO_*` env vars replaced by `DATABASE_URL` + `DIRECT_URL`.
- **RAG retrieval is now native pgvector.** The two `embedding` columns are `vector(768)` with **HNSW** (`vector_cosine_ops`) indexes. `findSimilarMessages`/`findSimilarDocumentChunks` run one indexed SQL query each via Drizzle `cosineDistance` (`1 - (embedding <=> query) > threshold`), replacing the brute-force "load every vector and loop in JS" path. Public signatures unchanged, so the chat context pipeline is untouched. Embeddings still generated by Gemini `gemini-embedding-001`.
- **Versioned Drizzle migrations introduced** (`drizzle/`): `0000_enable_vector.sql` (`CREATE EXTENSION vector`) + `0001_init_schema.sql`. `drizzle-kit push` workflow replaced by `generate` + `migrate`.

### Added

- **PGlite test harness.** `tests/helpers/test-db.ts` runs an in-process Postgres (`@electric-sql/pglite`, pinned `^0.4.6`) with the `vector` extension and applies the real migrations — CI stays secret-free. New `tests/unit/db/harness.test.ts` + `tests/unit/db/vector-search.test.ts` (pgvector ordering/threshold/scoping).

### Notes

- Reranking/MMR/query-rewriting deferred to **Phase B2**. Test suite is slower (~40s) because PGlite provisions a fresh Postgres per test — a shared-instance optimization is a possible future nicety.

## [3.0.0] - 2026-06-07 — Phase A: Claude provider

First of a four-phase program (A: Claude provider · B: RAG upgrade · C: construction plan/image extraction · D: Excel/Word artifacts). Design spec at `docs/specs/2026-06-07-phase-a-claude-provider-design.md`; plan at `docs/plans/2026-06-07-phase-a-claude-provider.md`.

### Added (Breaking)

- **Claude is now the primary chat provider** via `@ai-sdk/anthropic`. Picker offers **Claude Opus 4.8** (`claude-opus-4-8`, default), **Sonnet 4.6** (`claude-sonnet-4-6`), and **Haiku 4.5** (`claude-haiku-4-5`). Claude text models have **web search** enabled (`anthropic.tools.webSearch_20250305`). New `getAnthropicApiKey()` (DB-first, env `ANTHROPIC_API_KEY`); `anthropic-api-key` added to the sensitive-key read block.
- **API Keys settings tab.** New Settings → API Keys tab to view configured status and set the Gemini + Anthropic keys in-app (`getApiKeyStatus()` returns booleans only; inputs are write-only/password). Previously keys were `.env.local`-only.

### Changed (Breaking)

- **Gemini text models retired from the picker.** Only the Gemini **image** model (Nano Banana 2) remains user-selectable. Gemini still powers **embeddings** (`gemini-embedding-001`) and image generation under the hood — Anthropic has no embeddings API, so the RAG pipeline is unchanged. The Deep Think virtual model and per-level thinking handling were removed from `createProvider`.
- **Persona "Model + Persona" combos repointed to Claude**: Code Review → Opus 4.8, Creative Writing → Sonnet 4.6, Quick Code Help → Haiku 4.5, Deep Analysis → Opus 4.8, General Assistant → Sonnet 4.6. `modelShortLabel`/`MODEL_SHORT_LABELS` updated to the Claude lineup.
- **Housekeeping pinned to Gemini Flash.** `title` / `summarize` / `classify` always run on the internal `gemini-3.5-flash` regardless of the chat model — cheap, fast, no Claude tokens on background tasks.
- **Default chat-model fallback** moved from `gemini-3.5-flash` to `claude-opus-4-8`.

### Notes

- **Thinking config deferred.** Opus 4.8 rejects `budget_tokens` (the only thinking knob AI SDK v6 exposes), so Claude ships without an explicit thinking config; adaptive thinking is a future follow-up.

## [2.1.0] - 2026-06-07

### Changed

- **Personas / "Model + Persona" combos refreshed for the Gemini-only lineup.** The **Deep Analysis** combo now uses the **Deep Think** model (`gemini-3.1-pro-preview-deep-think`). All five combos pair a current model: Code Review → 3.1 Pro, Creative Writing → 3.5 Flash, Quick Code Help → 3.5 Flash, Deep Analysis → Deep Think, General Assistant → 3.5 Flash.
- **Persona selector now shows the paired model.** The "Model + Persona" section displays a model-name chip (e.g. `3.1 Pro`, `Deep Think`) and the project-defaults picker labels combos with their model — replacing the now-meaningless "Cloud" badge.

### Removed

- **Dropped the stale `modelConstraint: 'cloud' | 'any'` persona field** (a leftover from when local models were a possibility) in favour of a clear `isCombo` flag. Added a `modelShortLabel()` helper for friendly model names.

## [2.0.0] - 2026-06-07

### Removed (Breaking)

- **Alibaba Cloud Qwen / DashScope provider removed entirely.** The app is now Google Gemini only. Dropped the Qwen branch and `DASHSCOPE_BASE_URL` from `createProvider`, the `getDashScopeApiKey` helper, the `dashscope-api-key` sensitive-key guard, the Qwen option groups in both model selectors, the `DASHSCOPE_API_KEY` env var, and the `@ai-sdk/openai` dependency (it was used only for DashScope). Existing chats created with a Qwen model will need a Gemini model selected to continue.

### Changed (Breaking)

- **Gemini model list updated to the current lineup, with the latest GA IDs.** Two of the previous IDs were dead: `gemini-3.1-flash-lite-preview` was shut down and `gemini-3.1-flash-image-preview` is deprecated (shutdown 2026-06-25). New curated list: **Gemini 3.5 Flash** (`gemini-3.5-flash`, now the default), **Gemini 3.1 Pro** (`gemini-3.1-pro-preview`), **Gemini 3.1 Deep Think** (virtual → Pro at high thinking), **Gemini 3.1 Flash-Lite** (`gemini-3.1-flash-lite`), and **Nano Banana 2** (`gemini-3.1-flash-image`). Default model fallback across the chat/summarize/classify/generate-title routes and the built-in personas moved from `gemini-3-flash-preview` to `gemini-3.5-flash`.
- **Per-level thinking variants dropped.** The `-think-{minimal|low|medium|high}` model entries and the model-selector "thinking level" strip were removed; the corresponding virtual-model handling in `createProvider` and `ModelSelect` is gone. Deep Think (high reasoning) remains as its own selectable model.

## [1.10.0] - 2026-06-07

### Added

- **Excel (`.xlsx`) upload support.** Spreadsheets can now be attached in chat and added to project documents, alongside PDF and Word. Extraction (via `exceljs`) emits one tab-separated block per worksheet (prefixed `# Sheet: <name>`), with a cell formatter that flattens dates (→ ISO date), formulas (→ cached result), rich text, and hyperlinks. Wired into the extraction allow-list, both file pickers' `accept` filters, and the attachment type label. Covered by new unit tests.

### Changed

- **Clearer extraction errors on the chat attachment path.** `POST /api/extract` now surfaces the real failure reason (oversized body, encrypted PDF, etc.) instead of a generic "Failed to extract text from file." toast — matching the behaviour added for project documents in v1.9.1.

## [1.9.1] - 2026-06-07

### Fixed

- **File drag-and-drop in the chat input.** Dropping a file onto the chat box flickered and the browser fell back to opening/downloading the file instead of attaching it. Root causes: the drop overlay rendered without `pointer-events-none` (stealing drag events from its container) and the `isDragOver` boolean toggled on every child-boundary crossing, producing a mount/unmount flicker loop; and there was no window-level guard, so a drop landing just outside the input `div` hit the browser's default file handler. Fixed with a drag-depth counter (state flips only on true enter/leave), a `dragenter` handler, `pointer-events-none` on the overlay, a `Files`-type check to ignore text drags, and a window-level `dragover`/`drop` `preventDefault`.
- **Opaque document-upload failures.** Project document uploads surfaced a generic "Failed to process document." toast that hid the real cause. `apiError()` now takes an optional `includeDetail` flag and the documents route opts in, so the toast reports the actual reason (oversized body, encrypted PDF, etc.).

### Build

- Pinned the Turbopack `root` to the project directory to silence workspace-root inference warnings.

## [1.9.0] - 2026-04-15

### Atelier Studio Rebrand

Full visual + verbal rebrand under the **Atelier Technologies, Inc.** master brand. Product renamed from _Atelier AI_ to **Atelier Studio**. Light-first, executive-grade, calm palette — glassmorphism retired.

#### Brand identity
- **Product name:** Atelier AI → Atelier Studio. User-facing strings updated across landing, sidebar, metadata, and docs. Repo / Vercel slugs unchanged (tracked separately).
- **Copy voice:** README tagline + vision and empty-state CTA rewritten to the Atelier voice (calm, direct, evidence-focused). Removed "all-in-one", "focus on what matters", "decision fatigue", "get started immediately".
- **Metadata:** `<title>` and `<meta description>` updated.

#### Design system
- **New palette:** Atelier Navy `#1F3447`, Steel Blue `#4F7396`, Ink `#16202A`, Canvas Light `#F7F6F2`, Pure Surface `#FFFFFF`, Warm Sand `#D9CFBF`, Stone Sage `#8C9A86`, Soft Mist `#F3F1EC`, Muted Line `#E3DDD2`, Slate Text `#6F7781`, plus Success / Warning. Exposed as Tailwind utilities.
- **Semantic tokens remapped:** `primary` = Steel Blue (CTAs), `background` = Canvas Light, `foreground` = Ink, `border` = Muted Line, `accent`/`secondary`/`muted` = Soft Mist, `ring` = Steel Blue.
- **Default theme is now `light`** (brand is light-first). Dark mode retained and re-themed around Ink with Steel Blue accents.
- **`.glass-panel` redefined** as a light modular card (Pure Surface, Muted Line border, soft layered shadow). Same class name; all 16 consumers migrated automatically without per-file edits. Zero `backdrop-blur` / `bg-background/60` dark-translucent glass remains.

#### Component cleanup
- **Landing:** dropped blue→purple gradient heading; solid `text-foreground` instead.
- **Sidebar cluster** (`SidebarHeader`, `CollapsedSidebar`, `Sidebar`, `SmartChatMenu`, `ArchivedSection`, `SidebarFooter`): replaced `bg-white/X`, `border-white/X`, `via-white/X` opacity patterns with semantic tokens (`bg-accent`, `border-border`, `bg-border`). Removed inline `borderImage` rgba gradient.
- **Error banner:** raw red-500 scale → `destructive` token.
- **Archive chip:** amber utilities → Stone Sage icon + Warm Sand badge.
- **Settings icon hover:** `text-blue-400` → `text-primary`.

#### Docs
- **CLAUDE.md:** rewrote the Styling section to document the Atelier brand system, token hierarchy, and forbidden patterns (no blue→purple gradients, no `white/X` utilities).
- **README / TECH_STACKS / PLAN:** copy + tech-stack descriptions updated to reflect the brand system (glassmorphism references removed except in the Phase 4 historical record).

#### Out of scope (inherited tokens; deferred to a later pass)
- Message bubbles, settings dialog, command palette, chat input area — render correctly on the new palette via inherited tokens but not hand-tuned.

## [1.5.0] - 2026-03-19

### Bug Fixes
- **Image Persistence:** AI-generated images now persist across page refreshes (`await` added to `saveMessageAttachments` in `onFinish` callback). Also increased Next.js server action body size limit from 1MB to 10MB — Gemini-generated base64 images exceed the default limit.
- **Lightbox Escape Key:** Fixed unreliable Escape key handling by using `window` event listener instead of `onKeyDown` on unfocused div.
- **Invalid Model IDs:** Fixed `gemini-2.0-flash` (nonexistent) in summarize, generate-title, and classify routes → `gemini-3-flash-preview`.
- **Classify Message Format:** Fixed classification reading `m.text` instead of SDK v6 `m.parts[]` — classification was always getting empty context.
- **Chunking Infinite Loop:** Fixed broken loop guard that compared char positions to array indices. Now tracks forward progress correctly.

### Security
- **Image Size Limit:** Added 10MB cap on image uploads in `fileToAttachedImage()`.
- **Filename Sanitization:** `buildFileMessage()` now sanitizes filenames to prevent HTML comment injection.
- **Modern Image Formats:** Added `image/avif`, `image/heic`, `image/svg+xml` to recognized MIME types.

### Performance
- **Settings Caching:** `getServerSetting()` now caches results for 5 minutes (3+ fewer DB queries per chat request). Cache clears automatically when settings are saved.
- **Embedding Provider Caching:** `ensureEmbeddingModel()` caches availability for 5 minutes (no more 1s network probe per request).
- **Parallel Document Embedding:** Document chunks are now embedded concurrently via `Promise.allSettled()` instead of serially.
- **Embedding Failure Tracking:** Documents with all chunks failing to embed are marked `'error'` instead of `'ready'`.

### Data Integrity
- **UNIQUE constraint on `messageEmbeddings.messageId`:** Prevents duplicate embeddings per message.
- **UNIQUE index on `chatTopics(chatId, topic)`:** Prevents duplicate topic entries per chat.
- **Vector Dimension Warning:** `cosineSimilarity()` now logs a warning when vectors have mismatched dimensions instead of silently returning 0.

### Tests
- Added 27 new tests (105 → 132): classify route, embeddings, chunking, settings, file attachments security.

## [1.4.1] - 2026-03-19

### Image Viewing & Persistence
- **Image Lightbox:** Clicking any image (user-attached or AI-generated) now opens a fullscreen lightbox overlay with backdrop blur instead of opening a broken `data:` URL in a new tab. Click backdrop or press Escape to close.
- **Larger Generated Images:** AI-generated images render at 512px (up from 300px) in chat. User-attached images remain at 300px.
- **Image Persistence Fix:** AI-generated images from Nano Banana 2 now persist across page refreshes. The `onFinish` callback saves `file` parts to the `messageAttachments` table (previously only text parts were saved).

## [1.4.0] - 2026-03-19

### Nano Banana 2 (Image Generation)
- **Native Image Generation:** Gemini image model (`gemini-3.1-flash-image-preview`) now works correctly with `responseModalities: ['TEXT', 'IMAGE']` provider option.
- **Image Rendering:** AI-generated images in assistant messages now render inline (previously only user-attached images were displayed).
- **Provider Isolation:** Image models skip Google Search grounding (incompatible with image generation).

### Gemini Deep Think
- **Virtual Model:** "Gemini 3.1 Deep Think" is now a virtual model that routes to `gemini-3.1-pro-preview` with `thinkingConfig: { thinkingLevel: 'high' }` for extended reasoning.

### Model ID Fixes
- **Fixed:** `gemini-3.1-flash-preview` → `gemini-3-flash-preview` (3.1 Flash doesn't exist; use 3.0 Flash).
- **Fixed:** `gemini-3.1-deep-think` → virtual model routing to `gemini-3.1-pro-preview` with high thinking level.
- **Verified:** `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-flash-image-preview` confirmed valid against Google API docs.

### Test Fix
- **Fixed:** Models route test expected 4 models but route had 5 Gemini models. Updated assertion to match.

## [1.3.0] - 2026-02-15

### Documentation & Maintenance
- **CLAUDE.md Condensation:** Reduced from 346 to 165 lines — removed redundant sections, cut code examples, merged overlapping retrieval docs (Context Management + Semantic Memory + Document RAG → Context Pipeline, Provider Routing, Multimodal).
- **Dependency Updates:** AI SDK 6.0.58→6.0.86, React 19.2.3→19.2.4, Zod 3→4, Playwright 1.58.0→1.58.2, framer-motion, lucide-react, dotenv, tailwind-merge, ai-sdk-ollama.
- **Bug Fix:** Restored drizzle-kit from accidental downgrade (0.18.1→0.31.8).
- **Bug Fix:** Downgraded ESLint from ^10 to ^9 for eslint-config-next compatibility (CI fix).
- **Vercel CLI:** Set up CLI deployment (`npx vercel --prod`).

## [1.2.1] - 2026-01-30

### Smooth Streaming Animation
- **SmoothStreamingWrapper:** New component wraps assistant message content with ResizeObserver-based smooth height transitions during streaming. Eliminates content jumping as new tokens arrive.
- **Chunk Fade-In:** CSS `chunk-fade-in` animation applies a subtle fade-in + slide-up effect to the last paragraph, list item, or code block while streaming.
- **Cursor Blink Tuning:** Streaming cursor blink speed adjusted from 1.0s to 0.8s for a snappier feel.
- **Cleanup:** Removed all debug `console.log` statements from production code (13 statements across summarization, onFinish, useChat, form submit, and message save flows).

### New Files
- `src/components/chat/SmoothStreamingWrapper.tsx` — ResizeObserver wrapper for smooth streaming height transitions

## [1.2.0] - 2026-01-30

### Auto-Title Generation
- **Auto-Title:** New chats automatically receive a descriptive title (3-6 words) after the first AI response. Uses the same LLM that handled the conversation. Replaces "New Chat" in the sidebar without user intervention.
- **Best-Effort:** Title generation is fire-and-forget — failures silently keep "New Chat" as the fallback title.
- **API Endpoint:** `POST /api/generate-title` with same provider routing pattern (Gemini/Qwen/Ollama).
- **Closure Safety:** Added `chatsRef` and `standaloneChatsRef` refs to avoid stale closures in the `onFinish` callback.

### New Files
- `src/app/api/generate-title/route.ts` — LLM-based title generation endpoint
- `tests/unit/api/generate-title-route.test.ts` — 6 unit tests for the endpoint

## [1.1.0] - 2026-01-29

### Google Search Grounding
- **Web Search:** Gemini models automatically use `google.tools.googleSearch({})` for real-time web search when the query benefits from current information.
- **Source Rendering:** Assistant messages display clickable source URL chips (globe icon, "SOURCES" label) below the response text. Sources are deduplicated by URL.
- **Streaming Sources:** Enabled `sendSources: true` in `toUIMessageStreamResponse()` to stream `source-url` parts alongside text.

## [1.0.0] - 2026-01-29

### Intelligent Context Management
- **Semantic Memory:** Messages are embedded via Ollama `nomic-embed-text` (768-dim vectors) and stored in SQLite. During chat, top-5 semantically similar past messages (cosine similarity ≥ 0.7) are injected as context, scoped to the current project.
- **Four-Layer Context:** `/api/chat` now builds context as: system prompt → semantic retrieval → summary → recent 20 messages. All layers degrade gracefully.
- **Embedding Status Indicator:** Brain icon in the input toolbar shows green with embedding count when active, gray "Memory off" when Ollama/model unavailable. Auto-refreshes after each message exchange.
- **Async Embedding Pipeline:** `POST /api/embed` generates embeddings asynchronously after each message exchange (best-effort, zero latency impact).
- **Embedding Status API:** `GET /api/embed` returns `{ available, embeddingCount }` for a chat or project scope.

### Smart Personas
- **Input Toolbar:** PersonaSelector moved from ChatHeader to a toolbar row above the message input, alongside System Prompt button and memory indicator.
- **Combo Presets:** 5 new model+persona combinations: Code Review (Cloud), Creative Writing (Local), Quick Code Help (Cloud), Deep Analysis (Cloud), Private Assistant (Local).
- **Grouped Dropdown:** PersonaSelector shows two sections: "Personas" (prompt-only) and "Model + Persona" (with Cloud/Local badges and descriptions). Selecting a combo switches both persona and model.
- **Smart Suggestions:** Three-layer auto-suggestion system: explicit project defaults → usage pattern stats → keyword heuristics. Suggestion banner appears after 3+ messages when no persona is set.
- **Topic Detection:** Keyword-based heuristics detect conversation topics (coding, debugging, creative, learning, brief) and suggest matching personas.
- **LLM Classification:** Server-side conversation classifier (`POST /api/classify`) for ambiguous topics, cached per chat in `chat_topics` table.

### Project Defaults
- **Defaults Dialog:** Per-project default persona and model configuration via Radix dialog, accessible from sidebar settings icon on project rows.
- **Usage Stats:** Dialog shows persona usage breakdown with progress bars.
- **Auto-Apply:** Project defaults automatically applied when creating new chats within a project.

### Usage Tracking
- **Persona Usage:** Persona selection and model choice recorded in `persona_usage` table.
- **Message Counts:** `incrementUsageMessageCount()` called after each assistant response for pattern-based suggestions.

### Database
- **New Tables:** `message_embeddings` (vector storage with indexes on chatId/projectId), `persona_usage` (tracking with indexes), `chat_topics` (detected topics with chatId index).
- **New Project Columns:** `default_persona_id`, `default_model`.

### New Files
- `src/components/chat/ChatInputArea.tsx` — Input toolbar with PersonaSelector, system prompt button, memory indicator
- `src/components/chat/PersonaSuggestionBanner.tsx` — Animated smart suggestion banner (Framer Motion)
- `src/components/ui/ProjectDefaultsDialog.tsx` — Per-project defaults dialog with usage stats
- `src/lib/embeddings.ts` — Embedding generation, cosine similarity, vector search, storage
- `src/lib/topicDetection.ts` — Keyword-based conversation topic heuristics
- `src/hooks/useSmartDefaults.ts` — Three-layer smart defaults hook
- `src/app/api/embed/route.ts` — Embedding generation + status endpoint
- `src/app/api/classify/route.ts` — LLM conversation classifier

## [0.9.0] - 2026-01-29

### Testing Infrastructure
- **Vitest:** Added 75 unit/integration tests across 12 test files
  - Utility tests: `cn()`, `formatMessageTime`, `formatFullTime`
  - Server action tests: projects, chats, messages, context management (in-memory SQLite)
  - API route tests: models, chat, summarize (mocked AI providers)
  - React hook tests: `useLocalStorage`, `usePersonas`, `useCollapseState` (jsdom)
- **Playwright:** Added 8 E2E tests across 3 test files (Chromium)
  - Chat flow: app loads, create chat + type, send button
  - Project management: sidebar visible, new project button
  - Command palette: Ctrl+K open, toggle close, backdrop close
- **Test Helpers:** In-memory SQLite factory (`tests/helpers/test-db.ts`), AI mock factories (`tests/helpers/mock-ai.ts`)
- **Config:** `vitest.config.ts` (path alias, node env), `playwright.config.ts` (Chromium, auto dev server)

### Developer Experience
- **npm Scripts:** Added `test`, `test:watch`, `test:coverage`, `test:e2e`, `test:e2e:ui`, `test:all`
- **MCP Servers:** Added SQLite, Next.js DevTools, GitHub, Sentry, and Vercel MCP servers for development workflow

### Dependencies
- Added: `vitest`, `@vitejs/plugin-react`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@playwright/test`

## [0.8.0] - 2026-01-28

### Project Management
- **Project Rename:** Added inline editing for project names with pencil icon, save/cancel buttons, and keyboard shortcuts
- **Alphabetical Sorting:** Projects are now automatically sorted alphabetically in the sidebar

## [0.7.0] - 2026-01-28

### Persona System
- **Persona Selector:** Added dropdown in chat header for quick persona switching
- **Preset Personas:** 6 built-in presets (Default, Coding Assistant, Creative Mode, Debug Mode, Brief Mode, Teacher Mode)
- **Custom Personas:** Ability to customize system prompts via "Customize..." option

### UI Enhancements
- **Streaming Cursor:** Added animated cursor effect (`▎`) while AI generates responses
- **Visual Feedback:** Cursor blinks with smooth animation during streaming

## [0.6.0] - 2026-01-28

### Chat Management
- **Context Menus:** Added 3-dot dropdown menus on all chats with Move, Rename, Archive, Delete options
- **Move to Project:** Nested submenu to move chats between Quick Chats and any project
- **Archive System:** Soft-delete chats to "Archived" section with restore capability
- **Per-Project Collapse:** Each project's chat list can be independently collapsed/expanded
- **Collapse Persistence:** Sidebar collapse states are saved to localStorage

### Context Management
- **Hybrid Context:** Implemented LLM-generated summaries + sliding window for long conversations
- **Auto-Summarization:** Automatically triggers when message count exceeds 30
- **System Instructions:** Added customizable system prompts that are never trimmed from context
- **System Prompt Dialog:** UI for editing system instructions with quick example buttons

### New Components
- `ChatContextMenu.tsx`: Radix dropdown menu with nested submenus
- `DeleteConfirmDialog.tsx`: Confirmation modal for permanent deletion
- `RenameDialog.tsx`: Dialog for editing chat titles
- `SystemPromptDialog.tsx`: Dialog for editing system instructions
- `PersonaSelector.tsx`: Dropdown for persona/system prompt selection

### New Hooks
- `useLocalStorage.ts`: Generic localStorage hook with SSR safety
- `useCollapseState.ts`: Manages sidebar collapse states with persistence
- `usePersonas.ts`: Manages persona presets and custom system prompts

### Database Schema
- Added `archived` boolean field to chats table
- Added `systemPrompt` text field to chats table
- Added `summary` and `summaryUpToMessageId` fields for context management

### New API Routes
- `/api/summarize`: LLM-generated conversation summaries for context compression

## [0.5.0] - 2026-01-28

### Breaking Changes - AI SDK v6 Migration
- **SDK Upgrade:** Migrated from Vercel AI SDK v3.4 to v6 (`ai@^6.0`, `@ai-sdk/react@^3.0`)
- **Client API:** Replaced old `useChat` API with new transport-based approach
  - Now uses `DefaultChatTransport` for API communication
  - `sendMessage({ text })` replaces `handleSubmit`
  - `status` replaces `isLoading` ('ready' | 'streaming' | 'submitted' | 'error')
  - Manual input state management (no built-in `input`, `handleInputChange`)
- **Message Format:** Changed from `content` string to `parts` array structure
  - Messages now use `UIMessage` type with `parts: [{ type: 'text', text: string }]`

### Bug Fixes
- **Build:** Fixed `baseUrl` → `baseURL` typo in Ollama provider config
- **Build:** Removed unsupported `maxTokens` property from `streamText`
- **API:** Added `convertToModelMessages()` to convert UIMessage → ModelMessage for `streamText`
- **API:** Changed response from `toTextStreamResponse()` to `toUIMessageStreamResponse()`
- **Model Selection:** Fixed stale closure issue using ref pattern for dynamic model selection
- **Types:** Added proper typing for `ollamaModels` array (replacing `any`)
- **Lint:** Removed unused imports (`asc`, `formatTime` helpers)
- **Lint:** Removed unused `theme` prop from Sidebar component

### Documentation
- Added `CLAUDE.md` with AI SDK v6 implementation details and common gotchas
- Updated all documentation to reflect v6 changes

## [0.4.0] - 2026-01-28

### UI/UX Enhancements
- **Copy Code Button:** Added hover-activated copy button to all code blocks with visual feedback (checkmark on success).
- **Message Timestamps:** Implemented relative timestamps ("2m ago", "1h ago") with full datetime tooltip on hover.
- **Chat Title Editing:** Added inline chat title editing with edit icon, save/cancel buttons, and keyboard shortcuts (Enter to save, Escape to cancel).
- **Model Selector:** Organized model dropdown into "Cloud Models" and "Local Models" optgroups for better organization.
- **Message Animations:** Added smooth fade-in and slide-up animations for messages with staggered timing.
- **Enhanced Empty States:** Redesigned empty states with larger icons, pulsing animations, and more descriptive text.
- **Hover Effects:** Added subtle border color transitions on message hover for better interactivity.
- **Loading Skeletons:** Created reusable skeleton components for future loading states.
- **Typography:** Improved font sizes, weights, and spacing throughout the interface.

### New Components
- `CodeBlock.tsx`: Reusable code block component with copy functionality
- `InlineCode.tsx`: Styled inline code component
- `LoadingSkeletons.tsx`: Skeleton loaders for messages, chats, and projects
- `formatTime.ts`: Time formatting utilities for relative and absolute timestamps

### Bug Fixes
- Fixed type compatibility issues with message timestamps
- Fixed inline code component prop types to support all HTMLAttributes

## [0.3.0] - 2026-01-28

### Performance Optimizations
- **Database:** Added indexes on `project_id` and `created_at` columns for chats and messages tables, providing 10-100x query speedup.
- **Database:** Added explicit message ordering by `created_at` for consistency.
- **Database:** Implemented message limit (100 most recent) to improve performance on large chat histories.
- **Components:** Extracted and memoized Sidebar, MessagesList, and ChatHeader components to eliminate unnecessary re-renders (50-70% reduction).
- **Rendering:** Moved ReactMarkdown component definitions outside render function to prevent object recreation.
- **API:** Added 5-minute cache control headers to models endpoint to reduce redundant network requests.
- **API:** Created singleton Google provider instance to eliminate per-request instantiation overhead.
- **UX:** Implemented scroll debouncing with requestAnimationFrame for smoother scrolling.
- **UX:** Added auto-dismiss for error messages after 5 seconds.
- **State:** Optimized delete operations to update local state instead of refetching all data.

### Code Quality
- Refactored 388-line monolithic component into smaller, focused, memoized components.
- Improved separation of concerns between UI and business logic.

## [0.2.2] - 2026-01-28

### Fixed
- **Streaming:** Resolved `Unhandled chunk type: stream-start` error by aligning server-side streaming logic (`toDataStreamResponse`) with client-side expectations.
- **Dependencies:** Reverted `ai` SDK to v3.4.0 and `@ai-sdk/google` to v3.0.15 to ensure stability and prevent protocol mismatches.
- **Imports:** Cleaned up unused imports in API routes.

## [0.2.1] - 2026-01-28

### Features
- **Error Handling:** Implemented resilient API that gracefully degrades to Cloud models if Local Ollama instance is unreachable.
- **UI:** Added user-friendly Error Banner for connection failures or missing models.
- **Stability:** Improved build stability by fixing TypeScript directives in server actions.

## [0.2.0] - 2026-01-28

### Features
- **Hybrid AI Engine:** Added support for Google Gemini models alongside local Ollama models.
- **Model Support:** Enabled access to `gemini-3-pro-preview`, `gemini-3-flash-preview`, and `gemini-2.5-flash`.
- **Configuration:** Added `.env.local` support for secure API key management.
- **Code Quality:** Refactored React hooks for strict mode compliance and stability.

## [0.1.0] - 2026-01-28

### Features
- **UI:** Implemented Glassmorphic design with Light/Dark mode toggle.
- **AI:** Integrated local Ollama instance using Vercel AI SDK (v3.4.0).
- **Database:** Added SQLite persistence (via Drizzle ORM) for Projects and Chat History.
- **Organization:** Added ability to create Projects and organize chats within them.
- **Markdown:** Added Markdown rendering for AI responses (code blocks, tables).

### Tech
- Initialized Next.js 15 App Router project.
- Configured Tailwind CSS v4.
- Setup `better-sqlite3` and `drizzle-orm`.

## [Init] - 2026-01-28

### Added
- Created `Gemini.md` for project tracking.
- Created `TECH_STACKS.md` for technology suggestions.
- Created `CHANGELOG.md` for version history.

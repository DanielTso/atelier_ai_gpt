---
name: chat-turn-persistence
description: Formal check (TLA+ / TLC) of server-side chat turn persistence — the assistant reply row that POST /api/chat inserts, checkpoints, finalises, and that a regenerate replaces in place, including writes that throw after they committed. Use before and after changing src/lib/chatTurn.ts (createAssistantTurnRecorder), src/lib/chatTurnDb.ts (saveMessage, replaceAssistantReply, updateAssistantReplyContent, getRegenerateTarget), the recorder wiring in src/app/api/chat/route.ts, or deleteMessage in src/app/actions.ts; or when asked whether two turns (a send and a second-tab regenerate or Delete) can write over or claim each other's reply row, or whether a database error can make a turn give up or claim a row wrongly. It does not cover generated-image linking (src/lib/image/turnImages.ts).
---

# Chat turn persistence: formal check

## What is verified

**Property:** a reply row belongs to the turn that last inserted or regenerated it. No other turn writes over it (`NoClobber`) or claims it on its `finish` chunk when it was taken over or deleted before that turn's stream ended (`NoStaleClaim`). A turn never gives up a row that is still its own because a write threw (`NoFalseSupersession`), and a row it reports and still owns holds its whole reply (`ReportedRowHoldsFinalText`).

Two supporting invariants hold the recorder to its own doc comment: while the turn owns its row, the row holds one of the texts the turn compares on (`RowHoldsACandidate`), and that list stays at one text while the reply streams and two after `persist()`'s first attempt (`UncertainBound`).

**Harm if it breaks:**

- `NoClobber`: another turn's text replaces a reply the user sees.
- `NoStaleClaim`: a turn's post-finish writes land on a row that now holds a different reply or no longer exists. Those writes are:
  - on the client, the embedding and any Gemini `file` parts, keyed to the reported `assistantMessageDbId` (`useChatPersistence.ts`, the post-turn step after `finish`: `saveMessageAttachments`, `postEmbed`);
  - on the server, the turn-end image link, which uses `recorder.ownedRow()` (`route.ts:486-487`). `NoStaleClaim` covers which row that link targets, but not the image linking itself (see "Not covered").
- `NoFalseSupersession`: a live turn stops saving its own reply (the rest of the text is lost), reports no id, and the route takes back the images it generated.
- `ReportedRowHoldsFinalText`: the reported row is missing the end of the reply.

The promise is written in `docs/architecture/data-flow.md`, "Chat turns", the "Assistant message" bullet, and in the doc comment above `createAssistantTurnRecorder` (`chatTurn.ts:150-216`), with its known gaps listed in both.

## Run it

From the repo root, in Git Bash (Java 11+ on PATH, Temurin 21 works; `curl` and `sha256sum` for the first run, which fetches the jar):

```sh
bash .claude/skills/chat-turn-persistence/run.sh            # all 14 configs, ~50 s
bash .claude/skills/chat-turn-persistence/run.sh claim      # one config
node --disable-warning=ExperimentalWarning .claude/skills/chat-turn-persistence/replay/stale-claim.mts
```

`run.sh` fetches the jar when it is missing (below), checks its SHA-256, runs TLC on each config in `model/`, and prints one line per config. Each config's first line says what it must do: `Expected: PASS`, or `Expected: FAIL <Invariant>`, naming the invariant that must be the one violated. A violation of any other invariant (a `TypeOK` violation is a model bug) is reported as `UNEXPECTED`, and so is a first line in neither form. `run.sh` exits 0 only when every config does what its first line says. Full TLC output, with the counterexample trace, is in `model/out/<config>.out`. TLC's state files go to `model/states/<config>` and are removed after each config. Both folders are git-ignored.

The replay runs the real `createAssistantTurnRecorder` against an in-memory DB that copies the SQL of `chatTurnDb.ts` (the update is `content IN previous`). It plays four cases: the two stale claims (a regenerate take-over and a Delete before the turn finishes), a checkpoint that commits and then throws, and a take-over followed by a final write that throws on both attempts. It exits 0 when each behaves as the code promises, and 1 otherwise. Give it the path of a patched copy of `chatTurn.ts` as its argument to replay a broken variant (below).

Expected output at the sync commit (14 configs):

| config | expected | distinct states | what it is |
|---|---|---|---|
| `clobber` | PASS | 576,315 | `NoClobber`, with DB errors, lost acknowledgements and Delete on |
| `claim` | PASS | 1,568 | `NoStaleClaim`, regenerate take-over, no DB errors — finding 1, fixed in `dd3ad68` |
| `claim-delete` | PASS | 6,552 | `NoStaleClaim`, regenerate and Delete, no DB errors — finding 2, fixed in `dd3ad68` |
| `claim-dberror` | PASS | 576,315 | `NoStaleClaim` with DB errors, lost acknowledgements and Delete all on. **Was FAIL until `9fdc668`**: a final compare-and-set that threw still reported the row |
| `uncertain` | PASS | 576,315 | all six invariants at once, everything on |
| `reach` | FAIL `TakeoverNeverHappens` | 37 | sanity probe: B can take row 1 over while A streams. If this ever PASSES the model lost the race it exists for |
| `broken-nocas` | FAIL `NoClobber` | 1,252 | mirror of `broken/no-cas.patch` (the `content IN previous` clause removed) |
| `broken-skipconfirm` | FAIL `NoStaleClaim` | 208 | mirror of `broken/skip-confirm.patch` (`persist()` skips its write when the text is unchanged: the code before `dd3ad68`) |
| `broken-forget` | FAIL `NoFalseSupersession` | 2,821 | mirror of `broken/forget.patch` (an update compares on `[writtenText]` only: the compare before `9fdc668`) |
| `broken-claimunconfirmed` | FAIL `NoStaleClaim` | 19,999 | mirror of `broken/claim-unconfirmed.patch` (the id is reported although the final update was never acknowledged) |
| `sametext` | FAIL `NoClobber` | 1,252 | known gap: a take-over that writes byte-identical text |
| `duprow` | FAIL `NoDuplicateRow` | 120 | known gap: a first `save` that commits and throws is saved again, a second row |
| `nodup-noacks` | PASS | 49,984 | `NoDuplicateRow` without lost acknowledgements: `duprow`'s failure is that gap and nothing else |
| `chart` | PASS | 190 | small-bound config for `/statechart` (1 delta, no DB errors, no Delete), `NoClobber` and `NoStaleClaim` |

`claim-dberror-only` (`NoStaleClaimUnlessFinalRejected`) was retired at `1a58291`: `claim-dberror` now passes with the stronger `NoStaleClaim` on the same constants plus lost acknowledgements.

**Read TLC results with the pstack `/statechart` skill.** Give it `model/ChatTurn.tla`, a config, and the view `model/view.mjs`. It prints each violated invariant's shortest path in plain words, and when a config passes it draws how the turns move between states. Use `chart.cfg` for a readable chart; the other configs exceed its 500-state chart budget and get only the bug paths. Point it at this skill's jar rather than letting it install one with mise. Work in a scratch folder outside the repo:

```sh
TLA2TOOLS="$PWD/.claude/skills/chat-turn-persistence/tools/tla2tools.jar" JAVA="$(which java)" \
  node --disable-warning=ExperimentalWarning <pstack>/skills/statechart/scripts/statechart.ts \
  ChatTurn.tla --config chart.cfg --view view.mjs --out <scratch>/out
```

Last chart at `56a8066`: 190 states, 14 chart states and 13 arrows in three parallel regions (Send, Regenerate, Row). `chart.cfg` still gives 190 states at `1a58291` (lost acknowledgements and DB errors are off there, so the new variables stay at their initial values); the chart was not redrawn. Its spec reader fails with TLC v1.8.0 (`Cannot read properties of undefined (reading 'tag')`, seen 2026-12-17). If `/statechart` is not available, `model/out/<config>.out` holds TLC's own trace.

Tool: TLC from `tools/tla2tools.jar`, **tla2tools v1.7.4** (reports "TLC2 Version 2.19 of 08 August 2024"), SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. **Keep it pinned to v1.7.4**, because the `/statechart` reader crashes on v1.8.0. The jar is not committed; it is git-ignored along with `model/out/` and `model/states/`. When `tools/tla2tools.jar` is missing, `run.sh` downloads it with `curl` from the official release (https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar) and checks the SHA-256 above. On a mismatch it refuses: exit 2, nothing kept. It also refuses an existing jar with any other hash.

## The model, and where each part lives in the code

`model/ChatTurn.tla`. Two turns and one second-tab actor:

- **A** — an ordinary send; its recorder inserts the reply (`saveMessage`, `route.ts:385`; the insert is `chatTurnDb.ts:27-36`).
- **B** — a regenerate of A's row from a second tab. It can be posted once that row exists (`getRegenerateTarget`, `chatTurnDb.ts:259-267`, checked at `route.ts:172-182`, also requires the row to be the chat's newest message; the model drops that condition, which only adds behaviours). Its first write is `replaceAssistantReply` (`route.ts:382-384`).
- **Delete** — a second tab's message Delete (`deleteMessage`, `actions.ts:297-310`), at most once.

Line numbers are for `1a58291`.

| model action | code |
|---|---|
| `TextDelta(t)` — append text, then the checkpoint rule; the throttle (`now() - lastWriteStartedAt >= checkpointMs`) is a free choice, but before the first write every part checkpoints | `chatTurn.ts:324-325`, `:340-345` |
| `StepBoundary(t)` — `tool-input-start` / `tool-call` / `finish-step` always checkpoint | `chatTurn.ts:338-339` |
| `CanCheckpoint` — not superseded, not persisting, nothing in flight, savable, and the text changed **or a write is uncertain** | `chatTurn.ts:293-294` (`:240` savable) |
| `CheckpointSnap` — a checkpoint sends the uncertain snapshot again while there is one, else the current text | `chatTurn.ts:296` |
| `IssueWrite` — `save` when no row id yet, else `update(id, snap, [writtenText, ...uncertain])` (`Candidates`) | `chatTurn.ts:257-270` |
| `StreamEnds(t)` — `finish`/`abort` part, `flush`, or the route's post-drain call: `persist()` starts (first call wins) | `chatTurn.ts:307-308`, `:330-334`, `:349-351`; `route.ts:486` |
| `PersistDecides(t)` — after `await inFlight`: skip if superseded / nothing savable, else one more write of the final text — **also when the text is unchanged** (`update(id, text, [text])`, the confirming compare-and-set; `FinalConfirm`). The one retry of a final update that threw passes through this step again | `chatTurn.ts:309-312` |
| `DbCommit(t)` — the statement commits and is acknowledged: insert; `replaceAssistantReply` (unconditional rewrite, or insert when the row is gone); `updateAssistantReplyContent` (`UPDATE … WHERE content IN (previous)`) | `route.ts:385`; `chatTurnDb.ts:95-123`; `chatTurnDb.ts:158-172` (CAS clause `:166`) |
| `DbCommitsThenRejects(t)` — the statement commits, and the call throws anyway (a lost acknowledgement); bounded by `MaxLostAcks` | as `DbCommit` |
| `DbRejects(t)` — the call throws without committing | `chatTurn.ts:278-283` |
| `WriteReturns(t)` — set row id / `writtenText` and empty `uncertain` on an acknowledged write; `superseded` when an acknowledged update matched nothing; on a throw, an update's snapshot joins `uncertain` unless it is `writtenText` (a `save` leaves nothing). For the final write: a thrown update is retried once, a second throw sets `unconfirmed` | `chatTurn.ts:262-285`, `:311-316` |
| `FinishIsSent(t)` — `finish` metadata: `superseded || unconfirmed ? null : assistantMessageDbId` | `route.ts:396-399`, `:509-510`; `chatTurn.ts:368` |

Not in the table because they change nothing the model describes: `writeRow` records `attempted` and calls the `onWrite` hook after an acknowledged write (`chatTurn.ts:243-249`, `:260`, `:284`), and `ownedRow()` / `attemptedText()` (`:377-386`) only read recorder state. The route's `onWrite` (`route.ts:392`) and turn-end `settle` (`route.ts:486-487`) link generated images; no step of that writes `messages.content`. `parseArgs` at the top of `deleteMessage` (`actions.ts:298`) only refuses a malformed id.

Indivisible steps match the code: handling one stream part and dispatching its checkpoint is one step, because the transform does not await a checkpoint. Each SQL statement or transaction takes effect atomically in a later step, and the `await` continuation in `writeRow` is a third step. Text is a number (the deltas so far); two turns' texts differ unless `AllowSameText`. `uncertain` is a set in the model and a list in the code; the code keeps it duplicate-free and never holds `writtenText`, and the checkpoint takes `uncertain[0]` only while the list has at most one entry (`UncertainBound`), so the order does not matter.

Switches (constants):

- `CasUpdate`: FALSE removes the CAS clause (`broken/no-cas.patch`).
- `FinalConfirm`: TRUE is the code since `dd3ad68`; FALSE makes `persist()` skip the write when the text is unchanged (`broken/skip-confirm.patch`).
- `CompareOnUncertain`: TRUE is the code since `9fdc668`; FALSE compares an update on `[writtenText]` only (`broken/forget.patch`).
- `ConfirmToReport`: TRUE is the code since `9fdc668`; FALSE reports the id although the final update was never acknowledged (`broken/claim-unconfirmed.patch`).
- `AllowSameText`, `WithDelete`, `WithDbErrors`, `WithLostAcks`, `MaxLostAcks` (2 in every config that turns lost acknowledgements on).

Ghost variables `owner`, `lastWriter`, `staleAtEnd` and `lostAcks` exist only for the invariants and the bound.

## Findings at the sync commit

No open finding. History:

1. **Fixed in `dd3ad68` — `claim`: a finished turn claimed a row a regenerate took over.** A's reply wrote row 1 and then streamed no more text (waiting on a `generate_image` call, or its `finish-step` checkpoint had already written the final text). A second tab regenerated row 1. Before `dd3ad68`, `persist()` skipped the final write because the text was unchanged, so A never ran the compare-and-set that would have marked it superseded, and its `finish` chunk reported row 1, which held B's reply. Now `persist()` always confirms the row. Tests: `tests/unit/lib/chatTurn.test.ts` ("persist() confirms the row…"), `tests/unit/api/chat-route.test.ts` (`stale-claim-after-takeover`, `confirmed-claim`, `media-only-turn-keeps-its-row`); the replay's take-over case.
2. **Fixed in `dd3ad68` — `claim-delete`:** the same with a second-tab Delete of row 1. Test: `stale-claim-after-delete`; the replay's delete case.
3. **Fixed in `9fdc668` — `claim-dberror`: a final write that threw still reported the row.** A's row was taken over or deleted; A's final compare-and-set threw (a DB error), so A could not tell and reported its row. Now a thrown final update is retried once, and if neither attempt is acknowledged the turn is `unconfirmed` and reports no id. `broken-claimunconfirmed` is that change undone. Tests: `final-unacknowledged-after-take-over` (`chatTurn.test.ts`), `stale-claim-after-take-over-with-db-error` (`chat-route.test.ts`); the replay's "final throws" case.
4. **Fixed in `9fdc668` — a lost acknowledgement on a checkpoint made the turn give up its own row (`broken-forget`).** Model trace: A's first checkpoint saves row 1 (`TextDelta`, `DbCommit`, `WriteReturns`); the next checkpoint's `update` commits A's newer text and throws (`DbCommitsThenRejects`), so before `9fdc668` the recorder still compared on the older text; the next checkpoint's compare matched nothing (`StepBoundary`, `DbCommit`) and A marked itself superseded (`chatTurn.ts:274-276` then) — it stopped saving, reported no id, and the route took back its images. Now every update compares on `[writtenText, ...uncertain]`. Tests: `lost-ack-on-checkpoint-keeps-writing` (`chatTurn.test.ts`), `lost-ack-on-checkpoint-keeps-reply-and-images` (`chat-route.test.ts`); the replay's "lost ack" case.

Known gaps. The model reproduces the first two on purpose, as `Expected: FAIL` configs:

- `sametext`: a take-over that writes byte-identical text, which the compare-and-set cannot tell apart. Two media-only replies both store empty text, so a media-only regenerate of a media-only reply is the likely form of this gap. Since `9fdc668` it is slightly wider: while a write is uncertain, a take-over equal to either compared text goes unnoticed. Closing it needs an ownership token column (a migration).
- `duprow`: a first `save` whose INSERT committed but threw is saved again by the next checkpoint or by `persist()`, leaving a second assistant row. The orphan partial row sits before the real reply; `getRegenerateTarget` then refuses to regenerate the real reply (409) until the orphan is deleted, and a stopped turn's `getAssistantReplyId` can find the orphan. `nodup-noacks` shows this is the only way to a duplicate. The token column would close it with `sametext`.
- A final write never acknowledged in two attempts: the turn reports no id although the row exists, so that reply gets no embedding, no client-saved Gemini `file` parts, and no Delete or Regenerate until a reload. By design; the model checks only that it never leads to a stale claim.
- A regenerate whose first `replaceAssistantReply` committed and threw is saved again as a second replace of the same row (`DbCommitsThenRejects` on B's save); the old reply's Storage objects are then never removed until the chat is deleted. Storage is not modelled.
- Not in the invariant: a take-over or Delete that lands after the turn's final acknowledged compare-and-set. `NoStaleClaim` only judges rows that were already lost when the stream ended (`staleAtEnd` is set at `StreamEnds`).

## Is it a real bug or a modelling error?

When a config does something other than expected:

1. Read the trace with `/statechart` (or `model/out/<config>.out`). Write it as steps in the code's words, a file:line for each.
2. Replay it on the real code: extend `replay/stale-claim.mts` (it imports `src/lib/chatTurn.ts` directly; no DB or network). If the real recorder does not do what the trace says, the model is wrong. Fix the model and note why in its comments.
3. If it does reproduce, it is a finding. Report it. Do not weaken an invariant or remove an action to make it pass, and do not change product code unless the user asks.

## Proving the check can fail (do this after any edit to the model)

Four broken variants, each a patch plus a config switch. Do not apply any of them in `src/`; `git apply --check <patch>` confirms that it still matches the code.

- `broken/no-cas.patch` removes the `inArray(messages.content, …)` clause from `updateAssistantReplyContent`. Model mirror: `broken-nocas.cfg` (`CasUpdate = FALSE`); it must FAIL `NoClobber`.
- `broken/skip-confirm.patch` puts back the early return that made `persist()` skip its write when the text is unchanged (the code before `dd3ad68`). Model mirror: `broken-skipconfirm.cfg` (`FinalConfirm = FALSE`, DB errors off); it must FAIL `NoStaleClaim`.
- `broken/forget.patch` makes an update compare on `[writtenText]` only. Model mirror: `broken-forget.cfg` (`CompareOnUncertain = FALSE`); it must FAIL `NoFalseSupersession`.
- `broken/claim-unconfirmed.patch` makes `assistantMessageDbId()` ignore `unconfirmed`. Model mirror: `broken-claimunconfirmed.cfg` (`ConfirmToReport = FALSE`); it must FAIL `NoStaleClaim`.

The replay fails on the three recorder patches too. Copy `chatTurn.ts` out of the repo, apply a patch to the copy, and pass its path:

```sh
d=/c/tmp/ctp-replay && mkdir -p $d && git show HEAD:src/lib/chatTurn.ts > $d/chatTurn.ts
(cd $d && patch -p3 chatTurn.ts < "$OLDPWD/.claude/skills/chat-turn-persistence/broken/forget.patch")
node --disable-warning=ExperimentalWarning .claude/skills/chat-turn-persistence/replay/stale-claim.mts C:/tmp/ctp-replay/chatTurn.ts
```

At `1a58291`: `forget.patch` fails the "lost ack" case (A reports null, row 1 holds `"Step one. Step two."`); `claim-unconfirmed.patch` fails "final throws" (A reports 1, row 1 holds B's reply); `skip-confirm.patch` fails "take-over", "delete" and "final throws". Each exits 1. Regenerate the patches from `git show HEAD:<file>` (LF), not from the CRLF working copy.

For a new property, add a broken variant the same way.

## When a change touches the covered code

Coverage. The check describes these, at the sync commit:

- `src/lib/chatTurn.ts` — `createAssistantTurnRecorder` (lines 217-388: `writeRow`, `checkpoint`, `persist`, `transform`, `assistantMessageDbId`; `onWrite`, `ownedRow` and `attemptedText` are read-only hooks, above)
- `src/lib/chatTurnDb.ts` — `saveMessage` (27-36), `replaceAssistantReply` (93-139), `updateAssistantReplyContent` (158-172), `getRegenerateTarget` (259-267)
- `src/app/api/chat/route.ts` — regenerate validation (172-182), recorder wiring (378-399), drain + `persist` catch-all (486-487), `messageMetadata` (509-510)
- `src/app/actions.ts` — `deleteMessage` (297-310)

**Sync commit: `1a58291`** (`build(deps): move eslint-plugin-react-hooks from 7.0.1 to 7.1.1`). Since the previous sync (`91a2f9c`) the covered code changed:

- `9fdc668` (the reply recorder's uncertain writes) changed the recorder's shape, and the model with it: the `uncertain` list and the `IN` compare, the checkpoint that resends an uncertain snapshot, the one retry of a thrown final update, `unconfirmed`, and the accessor that reports no id for it. The promise changed on purpose: the recorder's doc comment, `followups2-design.md` section 1 and the tests in that commit say so. New: the lost-acknowledgement action, four invariants (`NoFalseSupersession`, `ReportedRowHoldsFinalText`, `RowHoldsACandidate`, `UncertainBound`), the known-gap invariant `NoDuplicateRow`, and the `uncertain`, `broken-forget`, `broken-claimunconfirmed`, `duprow` and `nodup-noacks` configs. `claim-dberror` flipped from FAIL to PASS. The replay's fake update had compared `row.content !== previous`, which is always true for the new array argument: it printed OK for the wrong reason until it was changed to the list compare.
- `25a0eec` added `parseArgs` to the top of `deleteMessage`: no effect on the model.
- `9fdc668` also reworded a comment in `route.ts`; `1a58291` touched no covered file.

The model was first built at `4a4c224` (v4.58.0).

To see whether the covered code moved:

```sh
git diff --stat 1a58291 HEAD -- src/lib/chatTurn.ts src/lib/chatTurnDb.ts src/app/api/chat/route.ts src/app/actions.ts
```

If it moved, reread the changed functions against the table above. When behaviour or lines changed, update the model and the line numbers, then run `run.sh` and the replay. Move the sync commit forward only after you have confirmed that the model describes the code at the new commit. Keep every broken variant failing. If a change moves the code a patch touches, regenerate that patch against the new code.

## Scope and bounds — what a PASS does and does not mean

- Bounds: 2 turns (one send, one regenerate of its row), at most 2 text deltas each (`MaxLen = 2`), at most 1 Delete, at most 3 rows, at most 2 lost acknowledgements per behaviour, any number of DB rejections and of tool or step boundaries.
  - Exception: `claim`, `claim-delete` and `chart` run with DB errors and lost acknowledgements **off**; `claim-dberror` and `uncertain` turn everything on.
  - One-off deeper runs: `NoClobber` at `MaxLen = 4` at `216f7d4` (203,864 distinct states, pass); `claim-delete` at `MaxLen = 4` at `dd3ad68` (110,816 distinct states, pass); `uncertain` at `MaxLen = 3` at `1a58291` (4,183,381 distinct states, pass, 49 s with 2 workers).
- Modelled abstractly:
  - the 3 s throttle, as a free choice;
  - text, as a counter;
  - media, which is left out: savable means non-empty text, so media-only turns are not covered by the model. `media-only-turn-keeps-its-row` covers the empty-text confirm on the real route.
- Not covered:
  - two regenerates of the same row (two second tabs);
  - a take-over after the final acknowledged write (above);
  - the 200,000-character truncation in the CAS compare;
  - the user-message half of the turn;
  - usage rows (`persistUsage`);
  - the client pipeline after `finish`, including the stopped-turn lookup `getAssistantReplyId`;
  - attachment and Storage cleanup, including the Storage objects a twice-run `replaceAssistantReply` leaves;
  - generated-image linking (`src/lib/image/turnImages.ts`; `linkGeneratedImages` / `unlinkGeneratedImages`, `chatTurnDb.ts:196-240`): the eager link after each acknowledged write (`onWrite`), its compare-and-set on the text, the `FOR SHARE` / `FOR UPDATE` lock order against a regenerate, the retry on `attemptedText()`, the take-back when a turn is superseded, and the images of an `unconfirmed` turn (linked on `writtenText` and the last attempted text only). `NoStaleClaim` only says which row `ownedRow()` names at turn end. Widening the model to cover linking would add per-row image sets, a lock and an unlink step to every interleaving, so it is left out on purpose; its tests are `tests/unit/lib/image/turnImages.test.ts` and the image cases of `chat-route.test.ts`;
  - function kills (the loss of text after the last checkpoint; since `9fdc668` a kill right after a thrown checkpoint loses one checkpoint interval more, because the next checkpoint resends the older snapshot);
  - the AI SDK's own ordering, which is taken from the comments at `chatTurn.ts:149-160`;
  - the cost of the extra confirming `UPDATE` per turn, and of the retry, which holds `finish` for one more database call.

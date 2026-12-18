---
name: chat-turn-persistence
description: Formal check (TLA+ / TLC) of server-side chat turn persistence — the assistant reply row that POST /api/chat inserts, checkpoints, finalises, and that a regenerate replaces in place. Use before and after changing src/lib/chatTurn.ts (createAssistantTurnRecorder), src/lib/chatTurnDb.ts (replaceAssistantReply, updateAssistantReplyContent), the recorder wiring in src/app/api/chat/route.ts, or getRegenerateTarget/deleteMessage in src/app/actions.ts; or when asked whether two turns (a send and a second-tab regenerate or Delete) can write over or claim each other's reply row.
---

# Chat turn persistence: formal check

## What is verified

**Property (one sentence):** a reply row belongs to the turn that last inserted or regenerated it, and no other turn writes over it (`NoClobber`) or claims it on its `finish` chunk when it was taken over or deleted before that turn's stream ended (`NoStaleClaim`).

**Harm if it breaks:** another turn's text replaces a reply the user sees (`NoClobber`), or the client links a turn's generated images and its embedding to a row that now holds a different reply or no longer exists (`NoStaleClaim` — `useChatPersistence.ts:251-289` uses the reported `assistantMessageDbId` for `saveGeneratedImage` and `postEmbed`).

The promise is written in `docs/architecture/data-flow.md`, "Chat turns", the "Assistant message" bullet: a turn whose row was taken over or deleted "stops writing … and reports `assistantMessageDbId: null`, so the client links no images or embedding to a row it no longer owns", with its known gaps listed there and in the doc comment above `createAssistantTurnRecorder`.

## Run it

From the repo root, in Git Bash (Java 11+ on PATH, Temurin 21 works; `curl` and `sha256sum` for the first run, which fetches the jar):

```sh
bash .claude/skills/chat-turn-persistence/run.sh            # all 10 configs, ~20 s
bash .claude/skills/chat-turn-persistence/run.sh claim      # one config
node --disable-warning=ExperimentalWarning .claude/skills/chat-turn-persistence/replay/stale-claim.mts
```

`run.sh` fetches the jar when it is missing (below), checks its SHA-256, runs TLC on each config in `model/`, and prints one line per config. Each config's first line says what it must do: `Expected: PASS`, or `Expected: FAIL <Invariant>`, naming the invariant that must be the one violated. A violation of any other invariant (a `TypeOK` violation is a model bug) is reported as `UNEXPECTED`, and so is a first line in neither form. `run.sh` exits 0 only when every config does what its first line says. Full TLC output, with the counterexample trace, is in `model/out/<config>.out`. TLC's state files go to `model/states/<config>` and are removed after each config. Both folders are git-ignored. The replay runs the real `createAssistantTurnRecorder` against an in-memory DB that copies the SQL of `chatTurnDb.ts`; it exits 0 when neither stale claim (findings 1–2, fixed) occurs, and 1 when either does.

Expected output at the sync commit (10 configs):

| config | expected | what it is |
|---|---|---|
| `clobber` | PASS | `NoClobber` on the code (16,387 distinct states) |
| `claim` | PASS | `NoStaleClaim`, regenerate take-over, DB errors off — finding 1, **fixed** in `dd3ad68` (1,568 states) |
| `claim-delete` | PASS | `NoStaleClaim`, regenerate and second-tab Delete, DB errors off — finding 2, **fixed** in `dd3ad68` (6,552 states) |
| `claim-dberror-only` | PASS | `NoStaleClaimUnlessFinalRejected`, Delete and DB errors **on**: a rejected final write is the only way left to a stale claim; a rejected checkpoint or save never leads to one (16,387 states) |
| `claim-dberror` | FAIL `NoStaleClaim` | known gap: the final compare-and-set *rejects* (DB error), so the turn cannot tell and reports its row. Accepted by design: a failed write is not supersession |
| `reach` | FAIL `TakeoverNeverHappens` | sanity probe: B can take row 1 over while A streams. If this ever PASSES the model lost the race it exists for |
| `broken-nocas` | FAIL `NoClobber` | mirror of `broken/no-cas.patch` (the CAS clause removed) |
| `broken-skipconfirm` | FAIL `NoStaleClaim` | mirror of `broken/skip-confirm.patch` (`persist()` skips the write when the text is unchanged: the code before `dd3ad68`) |
| `sametext` | FAIL `NoClobber` | known gap "same-text take-over" (handoff 2026-11-20) |
| `chart` | PASS | small-bound config for `/statechart` (1 delta, no DB errors, no Delete), both halves of the property (190 states) |

**Read TLC results with the pstack `/statechart` skill.** Give it `model/ChatTurn.tla`, a config, and the view `model/view.mjs`. It prints each violated invariant's shortest path in plain words, and when a config passes it draws how the turns move between states. Use `chart.cfg` for a readable chart; the other configs exceed its 500-state chart budget and get only the bug paths. Point it at this skill's jar rather than letting it install one with mise. Work in a scratch folder outside the repo:

```sh
TLA2TOOLS="$PWD/.claude/skills/chat-turn-persistence/tools/tla2tools.jar" JAVA="$(which java)" \
  node --disable-warning=ExperimentalWarning <pstack>/skills/statechart/scripts/statechart.ts \
  ChatTurn.tla --config chart.cfg --view view.mjs --out <scratch>/out
```

At the sync commit it reports 190 states and 373 steps, and draws 14 chart states and 13 arrows in three parallel regions (Send, Regenerate, Row). It hides 6 steps through the view and 174 steps that stay in one chart state. All rules hold: TypeOK, NoClobber, NoStaleClaim and NoDeadlock. Its spec reader fails with TLC v1.8.0 (`Cannot read properties of undefined (reading 'tag')`, seen 2026-12-17). If `/statechart` is not available, `model/out/<config>.out` holds TLC's own trace.

Tool: TLC from `tools/tla2tools.jar`, **tla2tools v1.7.4** (reports "TLC2 Version 2.19 of 08 August 2024"), SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. **Keep it pinned to v1.7.4**, because the `/statechart` reader crashes on v1.8.0. The jar is not committed; it is git-ignored along with `model/out/` and `model/states/`. When `tools/tla2tools.jar` is missing, `run.sh` downloads it with `curl` from the official release (https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar) and checks the SHA-256 above. On a mismatch it refuses: exit 2, nothing kept. It also refuses an existing jar with any other hash.

## The model, and where each part lives in the code

`model/ChatTurn.tla`. Two turns and one second-tab actor:

- **A** — an ordinary send; its recorder inserts the reply (`saveMessage`, `route.ts:368`).
- **B** — a regenerate of A's row from a second tab. It can be posted only once that row exists and is the chat's newest message (`getRegenerateTarget`, `actions.ts:283-291`, checked at `route.ts:170-174`). Its first write is `replaceAssistantReply` (`route.ts:365-366`).
- **Delete** — a second tab's message Delete (`deleteMessage`, `actions.ts:229-241`), at most once.

| model action | code |
|---|---|
| `TextDelta(t)` — append text, then the checkpoint rule; the throttle (`now() - lastWriteStartedAt >= checkpointMs`) is a free choice, but before the first write every part checkpoints | `chatTurn.ts:243-244`, `:259-264` |
| `StepBoundary(t)` — `tool-input-start` / `tool-call` / `finish-step` always checkpoint | `chatTurn.ts:257-258` |
| `CanCheckpoint` — not superseded, not persisting, nothing in flight, savable, text changed | `chatTurn.ts:219-224` (`:199` savable) |
| `IssueWrite` — `save` when no row id yet, else `update(id, text, writtenText)` | `chatTurn.ts:203-208` |
| `StreamEnds(t)` — `finish`/`abort` part, `flush`, or the route's post-drain call: `persist()` starts (first call wins) | `chatTurn.ts:231-232`, `:249-253`, `:268-270`; `route.ts:449-456` |
| `PersistDecides(t)` — after `await inFlight`: skip if superseded / nothing savable, else one more write — **also when the text is unchanged** (`update(id, text, text)`, the confirming compare-and-set; `FinalConfirm`) | `chatTurn.ts:233-235` |
| `DbCommit(t)` — insert; `replaceAssistantReply` (unconditional rewrite, or insert when the row is gone); `updateAssistantReplyContent` (`UPDATE … WHERE content = previous`) | `route.ts:368`; `chatTurnDb.ts:63-87`; `chatTurnDb.ts:117-129` (CAS clause `:124`) |
| `DbRejects(t)` — the call rejects without committing (sets the ghost `finalRej` when it is the final write) | `chatTurn.ts:213-215` |
| `WriteReturns(t)` — set row id / `writtenText`, or `superseded` when the update matched nothing | `chatTurn.ts:206-211` |
| `FinishIsSent(t)` — `finish` metadata: `superseded ? null : assistantMessageDbId` | `route.ts:375-378`, `:477-478`; `chatTurn.ts:285` |

Indivisible steps match the code: handling one stream part and dispatching its checkpoint is one step, because the transform does not await a checkpoint. Each SQL statement or transaction commits atomically in a later step, and the `await` continuation in `writeRow` is a third step. Text is a number (the deltas so far); two turns' texts differ unless `AllowSameText`.

Switches (constants):

- `CasUpdate`: FALSE removes the CAS clause (`broken/no-cas.patch`).
- `FinalConfirm`: TRUE is the code since `dd3ad68`; FALSE makes `persist()` skip the write when the text is unchanged (`broken/skip-confirm.patch`).
- `AllowSameText`, `WithDelete`, `WithDbErrors`.

Ghost variables `owner`, `lastWriter`, `staleAtEnd` and `finalRej` exist only for the invariants.

## Findings at the sync commit

No open finding. Findings 1–2 below were found by this check at `216f7d4` and fixed in `dd3ad68`; they are kept as the history of `broken-skipconfirm`.

1. **Fixed — `claim`: a finished turn claimed a row a regenerate took over.**
   1. A's reply streams text; the first checkpoint inserts row 1 (`chatTurn.ts:259-261` → `:206`, `route.ts:368`).
   2. A streams no more text. For example, it is waiting on a `generate_image` call, whose `tool-call` checkpoint is skipped because the text is unchanged (`chatTurn.ts:221`), or its `finish-step` checkpoint already wrote the final text.
   3. In a second tab the user presses Regenerate on row 1 (`getRegenerateTarget` accepts it, `actions.ts:289`). On B's first token, `replaceAssistantReply` rewrites row 1 with B's text and drops its attachments and embedding (`chatTurnDb.ts:72-78`).
   4. A finishes. Before `dd3ad68`, `persist()` skipped the final write because A's text equalled what it last wrote, so A never ran the compare-and-set that would have marked it superseded. The `finish` chunk reported `assistantMessageDbId = 1` (`chatTurn.ts:285`, `route.ts:377`), and A's client linked A's images and embedding to row 1, which holds B's reply (`useChatPersistence.ts:251-289`).

   Now `persist()` always runs `update(1, text, text)` (`chatTurn.ts:233-235`). It matches no row, so A is superseded and reports `null`. Tests: `tests/unit/lib/chatTurn.test.ts` ("persist() confirms the row…") and `tests/unit/api/chat-route.test.ts` (`stale-claim-after-takeover`, plus the positive controls `confirmed-claim` and `media-only-turn-keeps-its-row`); and `replay/stale-claim.mts` on the real recorder.
2. **Fixed — `claim-delete`:** the same, with step 3 replaced by a second-tab Delete of row 1 (`actions.ts:239`): A reported a row that no longer existed. Test: `stale-claim-after-delete`.

Known gaps. The model reproduces the first two on purpose, as `Expected: FAIL` configs:

- `sametext`: a take-over that writes byte-identical text, which the compare-and-set cannot tell apart. Two media-only replies both store empty text, so a media-only regenerate of a media-only reply is the likely form of this gap. Not closed by `dd3ad68`.
- `claim-dberror`: the final compare-and-set *rejects* (a DB error) after the row was taken over or deleted. The turn cannot tell, and a failed write is deliberately not supersession, so it reports its row. `claim-dberror-only` (PASS) shows this is the only error path to a stale claim. With `FinalConfirm = FALSE` it fails (274 states, checked once at `56a8066`).
- Not in the invariant: a take-over or Delete that lands after the turn's final compare-and-set. `NoStaleClaim` only judges rows that were already lost when the stream ended (`staleAtEnd` is set at `StreamEnds`).

Not modelled: failed-after-commit writes.

## Is it a real bug or a modelling error?

When a config does something other than expected:

1. Read the trace with `/statechart` (or `model/out/<config>.out`). Write it as steps in the code's words, a file:line for each.
2. Replay it on the real code: extend `replay/stale-claim.mts` (it imports `src/lib/chatTurn.ts` directly; no DB or network). If the real recorder does not do what the trace says, the model is wrong. Fix the model and note why in its comments.
3. If it does reproduce, it is a finding. Report it. Do not weaken an invariant or remove an action to make it pass, and do not change product code unless the user asks.

## Proving the check can fail (do this after any edit to the model)

Two broken variants, each a patch plus a config switch. Do not apply either in `src/`; `git apply --check <patch>` confirms that it still matches the code.

- `broken/no-cas.patch` removes the `eq(messages.content, previous…)` clause from `updateAssistantReplyContent`. Model mirror: `broken-nocas.cfg` (`CasUpdate = FALSE`); it must FAIL `NoClobber`.
- `broken/skip-confirm.patch` puts back the early return that made `persist()` skip its write when the text is unchanged (the code before `dd3ad68`). Model mirror: `broken-skipconfirm.cfg` (`FinalConfirm = FALSE`, DB errors off); it must FAIL `NoStaleClaim`. The replay fails on it too: a copy of `stale-claim.mts` pointed at a patched copy of `chatTurn.ts` reports `assistantMessageDbId=1` in both cases and exits 1.

For a new property, add a broken variant the same way.

## When a change touches the covered code

Coverage. The check describes these, at the sync commit:

- `src/lib/chatTurn.ts` — `createAssistantTurnRecorder` (lines 185-287: `writeRow`, `checkpoint`, `persist`, `transform`, `assistantMessageDbId`)
- `src/lib/chatTurnDb.ts` — `replaceAssistantReply` (61-102), `updateAssistantReplyContent` (117-129)
- `src/app/api/chat/route.ts` — regenerate validation (164-175), recorder wiring (362-378), drain + `persist` catch-all (449-467), `messageMetadata` (476-479)
- `src/app/actions.ts` — `getRegenerateTarget` (283-291), `deleteMessage` (229-241)

**Sync commit: `56a8066efa556f23943961c207f7cc5abe0238f6`** (`docs(chat): state the remaining gaps of the row ownership check`). That commit changed only comments in the covered files, which moved their line numbers. The behaviour is that of `dd3ad68`, which made `persist()` confirm the row. The model was first built at `4a4c224` (v4.58.0).

To see whether the covered code moved:

```sh
git diff --stat 56a8066efa556f23943961c207f7cc5abe0238f6 HEAD -- src/lib/chatTurn.ts src/lib/chatTurnDb.ts src/app/api/chat/route.ts src/app/actions.ts
```

If it moved, reread the changed functions against the table above. When behaviour or lines changed, update the model and the line numbers, then run `run.sh` and the replay. Move the sync commit forward only after you have confirmed that the model describes the code at the new commit. Keep both broken variants failing. If a change moves `persist()`, regenerate `broken/skip-confirm.patch` against the new code.

## Scope and bounds — what a PASS does and does not mean

- Bounds: 2 turns (one send, one regenerate of its row), at most 2 text deltas each (`MaxLen = 2`), at most 1 Delete, at most 3 rows, any number of tool or step boundaries, and DB calls that may reject.
  - Exception: `claim`, `claim-delete` and `chart` run with DB errors **off**. A rejected final write is the `claim-dberror` gap, and `claim-dberror-only` checks every other error path with errors on.
  - One-off deeper runs: `NoClobber` at `MaxLen = 4` at `216f7d4` (203,864 distinct states, pass); `claim-delete` (`NoStaleClaim`) at `MaxLen = 4` at `dd3ad68` (110,816 distinct states, pass, ~3 s).
- Modelled abstractly:
  - the 3 s throttle, as a free choice;
  - text, as a counter;
  - media, which is left out: savable means non-empty text, so media-only turns are not covered by the model. `media-only-turn-keeps-its-row` covers the empty-text confirm on the real route.
- Not covered:
  - two regenerates of the same row (two second tabs);
  - writes that fail **after** committing (known gap);
  - a take-over after the final write (above);
  - the 200,000-character truncation in the CAS compare;
  - the user-message half of the turn;
  - usage rows (`persistUsage`);
  - the client pipeline after `finish`, including the stopped-turn lookup `getAssistantReplyId`;
  - attachment and Storage cleanup;
  - function kills (the loss of text after the last checkpoint);
  - the AI SDK's own ordering, which is taken from the comments at `chatTurn.ts:141-152`;
  - the cost of the extra confirming `UPDATE` per turn.

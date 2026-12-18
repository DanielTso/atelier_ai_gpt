---
name: chat-turn-persistence
description: Formal check (TLA+ / TLC) of server-side chat turn persistence — the assistant reply row that POST /api/chat inserts, checkpoints, finalises, and that a regenerate replaces in place. Use before and after changing src/lib/chatTurn.ts (createAssistantTurnRecorder), src/lib/chatTurnDb.ts (saveMessage, replaceAssistantReply, updateAssistantReplyContent, getRegenerateTarget), the recorder wiring in src/app/api/chat/route.ts, or deleteMessage in src/app/actions.ts; or when asked whether two turns (a send and a second-tab regenerate or Delete) can write over or claim each other's reply row. It does not cover generated-image linking (src/lib/image/turnImages.ts).
---

# Chat turn persistence: formal check

## What is verified

**Property (one sentence):** a reply row belongs to the turn that last inserted or regenerated it, and no other turn writes over it (`NoClobber`) or claims it on its `finish` chunk when it was taken over or deleted before that turn's stream ended (`NoStaleClaim`).

**Harm if it breaks:** another turn's text replaces a reply the user sees (`NoClobber`), or a turn's post-finish writes land on a row that now holds a different reply or no longer exists (`NoStaleClaim`). Those writes are:

- on the client, the embedding and any Gemini `file` parts, keyed to the reported `assistantMessageDbId` (`useChatPersistence.ts:256-283`: `saveMessageAttachments`, `postEmbed`);
- on the server, the turn-end image link, which uses `recorder.ownedRow()` (`route.ts:485-486`). `ownedRow()` is null exactly when the reported id is null (same `superseded` flag, `chatTurn.ts:314`, `:322-323`), and it is read after `persist()` settles, as the `finish` id is. So `NoStaleClaim` covers which row that link targets, but not the image linking itself (see "Not covered").

The promise is written in `docs/architecture/data-flow.md`, "Chat turns", the "Assistant message" bullet: a turn whose row was taken over or deleted "stops writing … and reports `assistantMessageDbId: null`, so the client links no embedding to a row it no longer owns (and the server takes back any of the turn's generated images it had already linked)", with its known gaps listed there and in the doc comment above `createAssistantTurnRecorder`.

## Run it

From the repo root, in Git Bash (Java 11+ on PATH, Temurin 21 works; `curl` and `sha256sum` for the first run, which fetches the jar):

```sh
bash .claude/skills/chat-turn-persistence/run.sh            # all 10 configs, ~30 s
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

Last run at `56a8066` (the model's actions have not changed since): it reports 190 states and 373 steps, and draws 14 chart states and 13 arrows in three parallel regions (Send, Regenerate, Row). It hides 6 steps through the view and 174 steps that stay in one chart state. All rules hold: TypeOK, NoClobber, NoStaleClaim and NoDeadlock. Its spec reader fails with TLC v1.8.0 (`Cannot read properties of undefined (reading 'tag')`, seen 2026-12-17). If `/statechart` is not available, `model/out/<config>.out` holds TLC's own trace.

Tool: TLC from `tools/tla2tools.jar`, **tla2tools v1.7.4** (reports "TLC2 Version 2.19 of 08 August 2024"), SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. **Keep it pinned to v1.7.4**, because the `/statechart` reader crashes on v1.8.0. The jar is not committed; it is git-ignored along with `model/out/` and `model/states/`. When `tools/tla2tools.jar` is missing, `run.sh` downloads it with `curl` from the official release (https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar) and checks the SHA-256 above. On a mismatch it refuses: exit 2, nothing kept. It also refuses an existing jar with any other hash.

## The model, and where each part lives in the code

`model/ChatTurn.tla`. Two turns and one second-tab actor:

- **A** — an ordinary send; its recorder inserts the reply (`saveMessage`, `route.ts:384`; the insert is `chatTurnDb.ts:27-36`).
- **B** — a regenerate of A's row from a second tab. It can be posted only once that row exists and is the chat's newest message (`getRegenerateTarget`, `chatTurnDb.ts:254-262`, checked at `route.ts:173-182`). Its first write is `replaceAssistantReply` (`route.ts:381-383`).
- **Delete** — a second tab's message Delete (`deleteMessage`, `actions.ts:281-293`), at most once.

| model action | code |
|---|---|
| `TextDelta(t)` — append text, then the checkpoint rule; the throttle (`now() - lastWriteStartedAt >= checkpointMs`) is a free choice, but before the first write every part checkpoints | `chatTurn.ts:272-273`, `:288-293` |
| `StepBoundary(t)` — `tool-input-start` / `tool-call` / `finish-step` always checkpoint | `chatTurn.ts:286-287` |
| `CanCheckpoint` — not superseded, not persisting, nothing in flight, savable, text changed | `chatTurn.ts:248-253` (`:211` savable) |
| `IssueWrite` — `save` when no row id yet, else `update(id, text, writtenText)` | `chatTurn.ts:229-235` |
| `StreamEnds(t)` — `finish`/`abort` part, `flush`, or the route's post-drain call: `persist()` starts (first call wins) | `chatTurn.ts:260-261`, `:278-282`, `:297-299`; `route.ts:485-486` |
| `PersistDecides(t)` — after `await inFlight`: skip if superseded / nothing savable, else one more write — **also when the text is unchanged** (`update(id, text, text)`, the confirming compare-and-set; `FinalConfirm`) | `chatTurn.ts:262-264` |
| `DbCommit(t)` — insert; `replaceAssistantReply` (unconditional rewrite, or insert when the row is gone); `updateAssistantReplyContent` (`UPDATE … WHERE content = previous`) | `route.ts:384`; `chatTurnDb.ts:95-124`; `chatTurnDb.ts:154-166` (CAS clause `:161`) |
| `DbRejects(t)` — the call rejects without committing (sets the ghost `finalRej` when it is the final write) | `chatTurn.ts:241-243` |
| `WriteReturns(t)` — set row id / `writtenText`, or `superseded` when the update matched nothing | `chatTurn.ts:230-240` |
| `FinishIsSent(t)` — `finish` metadata: `superseded ? null : assistantMessageDbId` | `route.ts:395-398`, `:507-509`; `chatTurn.ts:314` |

Not in the table because they change nothing the model describes: `writeRow` records `attempted` and calls the `onWrite` hook after a write lands (`chatTurn.ts:213-220`, `:227`, `:244`), and `ownedRow()` / `attemptedText()` (`:322-331`) only read recorder state. The route's `onWrite` (`route.ts:391`) and turn-end `settle` (`route.ts:485-486`) link generated images; no step of that writes `messages.content`.

Indivisible steps match the code: handling one stream part and dispatching its checkpoint is one step, because the transform does not await a checkpoint. Each SQL statement or transaction commits atomically in a later step, and the `await` continuation in `writeRow` is a third step. Text is a number (the deltas so far); two turns' texts differ unless `AllowSameText`.

Switches (constants):

- `CasUpdate`: FALSE removes the CAS clause (`broken/no-cas.patch`).
- `FinalConfirm`: TRUE is the code since `dd3ad68`; FALSE makes `persist()` skip the write when the text is unchanged (`broken/skip-confirm.patch`).
- `AllowSameText`, `WithDelete`, `WithDbErrors`.

Ghost variables `owner`, `lastWriter`, `staleAtEnd` and `finalRej` exist only for the invariants.

## Findings at the sync commit

No open finding. Findings 1–2 below were found by this check at `216f7d4` and fixed in `dd3ad68`; they are kept as the history of `broken-skipconfirm`. Their line references point at the same steps in the code at the sync commit.

1. **Fixed — `claim`: a finished turn claimed a row a regenerate took over.**
   1. A's reply streams text; the first checkpoint inserts row 1 (`chatTurn.ts:288-290` → `:230`, `route.ts:384`).
   2. A streams no more text. For example, it is waiting on a `generate_image` call, whose `tool-call` checkpoint is skipped because the text is unchanged (`chatTurn.ts:250`), or its `finish-step` checkpoint already wrote the final text.
   3. In a second tab the user presses Regenerate on row 1 (`getRegenerateTarget` accepts it, `chatTurnDb.ts:260-261`). On B's first token, `replaceAssistantReply` rewrites row 1 with B's text and drops its attachments and embedding (`chatTurnDb.ts:108-115`).
   4. A finishes. Before `dd3ad68`, `persist()` skipped the final write because A's text equalled what it last wrote, so A never ran the compare-and-set that would have marked it superseded. The `finish` chunk reported `assistantMessageDbId = 1` (`chatTurn.ts:314`, `route.ts:397`), and A's client linked A's images and embedding to row 1, which holds B's reply (the client linked `generate_image` images then; since Phase E the server does, through `ownedRow()`, which the same flag gates).

   Now `persist()` always runs `update(1, text, text)` (`chatTurn.ts:262-264`). It matches no row, so A is superseded and reports `null`. Tests: `tests/unit/lib/chatTurn.test.ts` ("persist() confirms the row…") and `tests/unit/api/chat-route.test.ts` (`stale-claim-after-takeover`, plus the positive controls `confirmed-claim` and `media-only-turn-keeps-its-row`); and `replay/stale-claim.mts` on the real recorder.
2. **Fixed — `claim-delete`:** the same, with step 3 replaced by a second-tab Delete of row 1 (`actions.ts:291`): A reported a row that no longer existed. Test: `stale-claim-after-delete`.

Known gaps. The model reproduces the first two on purpose, as `Expected: FAIL` configs:

- `sametext`: a take-over that writes byte-identical text, which the compare-and-set cannot tell apart. Two media-only replies both store empty text, so a media-only regenerate of a media-only reply is the likely form of this gap. Not closed by `dd3ad68`. In this case the turn is never superseded, so its server-side image link (`ownedRow()`, turn end) also targets the taken-over row; that consequence is outside the model.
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

- `src/lib/chatTurn.ts` — `createAssistantTurnRecorder` (lines 195-333: `writeRow`, `checkpoint`, `persist`, `transform`, `assistantMessageDbId`; `onWrite`, `ownedRow` and `attemptedText` are read-only hooks, above)
- `src/lib/chatTurnDb.ts` — `saveMessage` (27-36), `replaceAssistantReply` (93-139), `updateAssistantReplyContent` (154-166), `getRegenerateTarget` (254-262)
- `src/app/api/chat/route.ts` — regenerate validation (171-182), recorder wiring (376-398), drain + `persist` catch-all (469-498), `messageMetadata` (507-510)
- `src/app/actions.ts` — `deleteMessage` (281-293)

**Sync commit: `91a2f9cc56b9a3c0db95b71f7a7cce0679212e60`** (`test: wait for the scroll effect in the document preview test`). Since the previous sync (`56a8066`) the covered code changed in ways that leave every model action as it was, checked on 2026-12-18:

- Phase E (`2cc848c`, `f4035d9`, `1792c5f`, `30536e0`) moved generated-image linking to the server: the recorder gained `onWrite`, `ownedRow()` and `attemptedText()`, which only read its state, and `replaceAssistantReply` now locks the row `FOR UPDATE` before reading its attachments, still inside the one transaction the model treats as atomic.
- `5bcbce2` moved `saveMessage` to `chatTurnDb.ts`, and `0f2e448` moved `getRegenerateTarget` there, bodies unchanged.
- The route now resolves the provider before it saves the user row (the user half of the turn, not modelled).

So the model is unchanged apart from its code references. The behaviour is that of `dd3ad68`, which made `persist()` confirm the row. The model was first built at `4a4c224` (v4.58.0).

To see whether the covered code moved:

```sh
git diff --stat 91a2f9cc56b9a3c0db95b71f7a7cce0679212e60 HEAD -- src/lib/chatTurn.ts src/lib/chatTurnDb.ts src/app/api/chat/route.ts src/app/actions.ts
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
  - generated-image linking (`src/lib/image/turnImages.ts`; `linkGeneratedImages` / `unlinkGeneratedImages`, `chatTurnDb.ts:191-236`): the eager link after each landed write (`onWrite`), its compare-and-set on the text, the `FOR SHARE` / `FOR UPDATE` lock order against a regenerate, the retry on `attemptedText()`, and the take-back when a turn is superseded. `NoStaleClaim` only says which row `ownedRow()` names at turn end. Widening the model to cover linking would add per-row image sets, a lock and an unlink step to every interleaving, so it is left out on purpose; its tests are `tests/unit/lib/image/turnImages.test.ts` and the image cases of `chat-route.test.ts`;
  - function kills (the loss of text after the last checkpoint);
  - the AI SDK's own ordering, which is taken from the comments at `chatTurn.ts:141-152`;
  - the cost of the extra confirming `UPDATE` per turn.

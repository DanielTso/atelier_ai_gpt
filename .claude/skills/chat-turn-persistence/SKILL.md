---
name: chat-turn-persistence
description: Formal check (TLA+ / TLC) of server-side chat turn persistence — the assistant reply row that POST /api/chat inserts, checkpoints, finalises, and that a regenerate replaces in place. Use before and after changing src/lib/chatTurn.ts (createAssistantTurnRecorder), src/lib/chatTurnDb.ts (replaceAssistantReply, updateAssistantReplyContent), the recorder wiring in src/app/api/chat/route.ts, or getRegenerateTarget/deleteMessage in src/app/actions.ts; or when asked whether two turns (a send and a second-tab regenerate or Delete) can write over or claim each other's reply row.
---

# Chat turn persistence: formal check

## What is verified

**Property (one sentence):** a reply row belongs to the turn that last inserted or regenerated it, and no other turn writes over it (`NoClobber`) or claims it on its `finish` chunk after it was taken over or deleted (`NoStaleClaim`).

**Harm if it breaks:** another turn's text replaces a reply the user sees (`NoClobber`), or the client links a turn's generated images and its embedding to a row that now holds a different reply or no longer exists (`NoStaleClaim` — `useChatPersistence.ts:251-289` uses the reported `assistantMessageDbId` for `saveGeneratedImage` and `postEmbed`).

The promise is written in `docs/architecture/data-flow.md`, "Chat turns", the "Assistant message" bullet: a turn whose row was taken over or deleted "stops writing … and reports `assistantMessageDbId: null`, so the client links no images or embedding to a row it no longer owns".

## Run it

From the repo root, in Git Bash (Java 11+ on PATH, Temurin 21 works; `curl` and `sha256sum` for the first run, which fetches the jar):

```sh
bash .claude/skills/chat-turn-persistence/run.sh            # every config, ~15 s
bash .claude/skills/chat-turn-persistence/run.sh claim      # one config
node --disable-warning=ExperimentalWarning .claude/skills/chat-turn-persistence/replay/stale-claim.mts
```

`run.sh` fetches the jar when it is missing (below), checks its SHA-256, runs TLC on each config in `model/`, and prints one line per config. It exits 0 only when every config does what its first line says (`Expected: PASS` or `Expected: FAIL`). Full TLC output, with the counterexample trace, is in `model/out/<config>.out` (git-ignored). The replay runs the real `createAssistantTurnRecorder` against an in-memory DB that copies the SQL of `chatTurnDb.ts`; it exits 0 when neither stale claim (findings 1–2, fixed) occurs, and 1 when either does.

Expected output at the sync commit:

| config | expected | what it is |
|---|---|---|
| `clobber` | PASS | `NoClobber` on the code (14,595 distinct states) |
| `claim` | PASS | `NoStaleClaim`, regenerate take-over, DB errors off — finding 1, **fixed** in `dd3ad68` (1,568 states) |
| `claim-delete` | PASS | `NoStaleClaim`, regenerate and second-tab Delete, DB errors off — finding 2, **fixed** in `dd3ad68` (6,552 states) |
| `claim-dberror` | FAIL | known gap: the final compare-and-set *rejects* (DB error), so the turn cannot tell and reports its row. Accepted by design: a failed write is not supersession |
| `reach` | FAIL | sanity probe: B can take row 1 over while A streams. If this ever PASSES the model lost the race it exists for |
| `broken-nocas` | FAIL | mirror of `broken/no-cas.patch` (the CAS clause removed) |
| `broken-skipconfirm` | FAIL | mirror of `broken/skip-confirm.patch` (`persist()` skips the write when the text is unchanged: the code before `dd3ad68`) |
| `sametext` | FAIL | known gap "same-text take-over" (handoff 2026-11-20) |
| `chart` | PASS | small-bound config for `/statechart` (1 delta, no DB errors, no Delete), both halves of the property |

**Read every TLC result with the pstack `/statechart` skill**, giving it `model/ChatTurn.tla`, a config, and the view `model/view.mjs`. It prints each violated invariant's shortest path in plain words and, when a config passes, draws how the turns move between states. Use `chart.cfg` for a readable chart (the other configs exceed its 500-state chart budget and get only the bug paths). Give `/statechart` this skill's jar (`tools/tla2tools.jar`, v1.7.4) rather than letting it install one: it pins v1.7.4 itself, and **its spec reader fails with TLC v1.8.0** (`Cannot read properties of undefined (reading 'tag')`, seen 2026-12-17).

Tool: TLC from `tools/tla2tools.jar`, **tla2tools v1.7.4** (reports "TLC2 Version 2.19 of 08 August 2024"), SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. **Keep it pinned to v1.7.4**: the `/statechart` reader crashes on v1.8.0. The jar is not committed (git-ignored, with `model/out/`). When `tools/tla2tools.jar` is missing, `run.sh` downloads it with `curl` from the official release, https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar, checks the SHA-256 above, and refuses (exit 2, nothing kept) on a mismatch; it also refuses an existing jar with any other hash.

## The model, and where each part lives in the code

`model/ChatTurn.tla`. Two turns and one second-tab actor:

- **A** — an ordinary send; its recorder inserts the reply (`saveMessage`, `route.ts:368`).
- **B** — a regenerate of A's row from a second tab. It can be posted only once that row exists and is the chat's newest message (`getRegenerateTarget`, `actions.ts:283-291`, checked at `route.ts:170-174`). Its first write is `replaceAssistantReply` (`route.ts:365-366`).
- **Delete** — a second tab's message Delete (`deleteMessage`, `actions.ts:229-241`), at most once.

| model action | code |
|---|---|
| `TextDelta(t)` — append text, then the checkpoint rule; the throttle (`now() - lastWriteStartedAt >= checkpointMs`) is a free choice, but before the first write every part checkpoints | `chatTurn.ts:237-238`, `:253-258` |
| `StepBoundary(t)` — `tool-input-start` / `tool-call` / `finish-step` always checkpoint | `chatTurn.ts:251-252` |
| `CanCheckpoint` — not superseded, not persisting, nothing in flight, savable, text changed | `chatTurn.ts:213-218` (`:193` savable) |
| `IssueWrite` — `save` when no row id yet, else `update(id, text, writtenText)` | `chatTurn.ts:197-202` |
| `StreamEnds(t)` — `finish`/`abort` part, `flush`, or the route's post-drain call: `persist()` starts (first call wins) | `chatTurn.ts:225-226`, `:243-247`, `:262-264`; `route.ts:449-455` |
| `PersistDecides(t)` — after `await inFlight`: skip if superseded / nothing savable, else one more write — **also when the text is unchanged** (`update(id, text, text)`, the confirming compare-and-set; `FinalConfirm`) | `chatTurn.ts:227-229` |
| `DbCommit(t)` — insert; `replaceAssistantReply` (unconditional rewrite, or insert when the row is gone); `updateAssistantReplyContent` (`UPDATE … WHERE content = previous`) | `route.ts:368`; `chatTurnDb.ts:63-87`; `chatTurnDb.ts:117-129` (CAS clause `:124`) |
| `DbRejects(t)` — the call rejects without committing | `chatTurn.ts:207-209` |
| `WriteReturns(t)` — set row id / `writtenText`, or `superseded` when the update matched nothing | `chatTurn.ts:200-205` |
| `FinishIsSent(t)` — `finish` metadata: `superseded ? null : assistantMessageDbId` | `route.ts:375-378`, `:476-477`; `chatTurn.ts:279` |

Indivisible steps match the code: handling one stream part and dispatching its checkpoint is one step (the transform does not await a checkpoint); each SQL statement or transaction commits atomically in a later step; the `await` continuation in `writeRow` is a third step. Text is a number (deltas so far); two turns' texts differ unless `AllowSameText`.

Switches (constants): `CasUpdate` (FALSE = the CAS clause removed, `broken/no-cas.patch`), `FinalConfirm` (TRUE = the code since `dd3ad68`; FALSE = `persist()` skips the write when the text is unchanged, `broken/skip-confirm.patch`), `AllowSameText`, `WithDelete`, `WithDbErrors`. Ghost variables `owner`, `lastWriter`, `staleAtEnd` exist only for the invariants.

## Findings at the sync commit

No open finding. Findings 1–2 below were found by this check at `216f7d4` and fixed in `dd3ad68`; they are kept as the history of `broken-skipconfirm`.

1. **Fixed — `claim`: a finished turn claimed a row a regenerate took over.**
   1. A's reply streams text; the first checkpoint inserts row 1 (`chatTurn.ts:253-255` → `:200`, `route.ts:368`).
   2. A streams no more text — e.g. it is waiting on a `generate_image` call, whose `tool-call` checkpoint is skipped because the text is unchanged (`chatTurn.ts:215`), or its `finish-step` checkpoint already wrote the final text.
   3. In a second tab the user presses Regenerate on row 1 (`getRegenerateTarget` accepts it, `actions.ts:289`). B's first token: `replaceAssistantReply` rewrites row 1 with B's text and drops its attachments and embedding (`chatTurnDb.ts:72-78`).
   4. A finishes. Before `dd3ad68`, `persist()` skipped the final write because A's text equalled what it last wrote, so A never ran the compare-and-set that would have marked it superseded; the `finish` chunk reported `assistantMessageDbId = 1` (`chatTurn.ts:279`, `route.ts:377`), and A's client linked A's images and embedding to row 1, which holds B's reply (`useChatPersistence.ts:251-289`).
   Now `persist()` always runs `update(1, text, text)` (`chatTurn.ts:227-229`); it matches no row, A is superseded and reports `null`. Tests: `tests/unit/lib/chatTurn.test.ts` ("persist() confirms the row…") and `tests/unit/api/chat-route.test.ts` (`stale-claim-after-takeover`); `replay/stale-claim.mts` on the real recorder.
2. **Fixed — `claim-delete`:** the same, with step 3 replaced by a second-tab Delete of row 1 (`actions.ts:239`): A reported a row that no longer existed. Test: `stale-claim-after-delete`.

Known gaps the model reproduces on purpose (each config is `Expected: FAIL`):

- `sametext` — a take-over that writes byte-identical text; the compare-and-set cannot tell the texts apart. Not closed by `dd3ad68`.
- `claim-dberror` — the final compare-and-set *rejects* (a DB error) after the row was taken over or deleted: the turn cannot tell, and a failed write is deliberately not supersession, so it reports its row. A one-off probe (a ghost `finalRej` set when the `persistWrite` call rejects, invariant "`NoStaleClaim` unless the final write rejected", `MaxLen = 2`, Delete and DB errors on) passed at 16,387 distinct states on the code and failed with `FinalConfirm = FALSE`: on the code a rejected final write is the only way left to a stale claim.

Not modelled: failed-after-commit writes.

## Is it a real bug or a modelling error?

When a config does something other than expected:

1. Read the trace with `/statechart` (or `model/out/<config>.out`). Write it as steps in the code's words, a file:line for each.
2. Replay it on the real code: extend `replay/stale-claim.mts` (it imports `src/lib/chatTurn.ts` directly; no DB or network). If the real recorder does not do what the trace says, the model is wrong. Fix the model and note why in its comments.
3. If it does reproduce, it is a finding. Report it. Do not weaken an invariant or remove an action to make it pass, and do not change product code unless the user asks.

## Proving the check can fail (do this after any edit to the model)

Two broken variants, each a patch plus a config switch. Do not apply either in `src/`; `git apply --check <patch>` confirms that it still matches the code.

- `broken/no-cas.patch` removes the `eq(messages.content, previous…)` clause from `updateAssistantReplyContent`. Model mirror: `broken-nocas.cfg` (`CasUpdate = FALSE`); it must FAIL `NoClobber`.
- `broken/skip-confirm.patch` puts back the early return that made `persist()` skip its write when the text is unchanged (the code before `dd3ad68`). Model mirror: `broken-skipconfirm.cfg` (`FinalConfirm = FALSE`, DB errors off); it must FAIL `NoStaleClaim`. The replay fails on it too (a copy of `stale-claim.mts` pointed at a patched copy of `chatTurn.ts` reports `assistantMessageDbId=1` in both cases and exits 1).

For a new property, add a broken variant the same way.

## When a change touches the covered code

Coverage. The check describes these, at the sync commit:

- `src/lib/chatTurn.ts` — `createAssistantTurnRecorder` (lines 179-281: `writeRow`, `checkpoint`, `persist`, `transform`, `assistantMessageDbId`)
- `src/lib/chatTurnDb.ts` — `replaceAssistantReply` (61-102), `updateAssistantReplyContent` (117-129)
- `src/app/api/chat/route.ts` — regenerate validation (164-175), recorder wiring (362-378), drain + `persist` catch-all (449-466), `messageMetadata` (475-478)
- `src/app/actions.ts` — `getRegenerateTarget` (283-291), `deleteMessage` (229-241)

**Sync commit: `dd3ad6852f59a5b7397b096aadfb4bcff1d3b481`** (`fix(chat): confirm row ownership at finish when the reply text is unchanged`; first built at `4a4c224`, v4.58.0, and brought in line with `dd3ad68`'s `persist()`).

To see whether the covered code moved:

```sh
git diff --stat dd3ad6852f59a5b7397b096aadfb4bcff1d3b481 HEAD -- src/lib/chatTurn.ts src/lib/chatTurnDb.ts src/app/api/chat/route.ts src/app/actions.ts
```

If it moved, reread the changed functions against the table above. Update the model and the line numbers when behaviour or lines changed, then run `run.sh` and the replay. Move the sync commit forward only after you have confirmed that the model describes the code at the new commit. Keep both broken variants failing; if a change moves `persist()`, regenerate `broken/skip-confirm.patch` against the new code.

## Scope and bounds — what a PASS does and does not mean

- Bounds: 2 turns (one send, one regenerate of its row), at most 2 text deltas each (`MaxLen = 2`), at most 1 Delete, at most 3 rows, any number of tool or step boundaries, and DB calls that may reject. Exception: `claim`, `claim-delete` and `chart` run with DB errors **off** (a rejected final write is the `claim-dberror` gap, and the probe in Findings shows it is the only error path to a stale claim). `NoClobber` was checked once at `MaxLen = 4` at `216f7d4` (203,864 distinct states, pass); `claim-delete` (`NoStaleClaim`) was checked once at `MaxLen = 4` at `dd3ad68` (110,816 distinct states, pass, ~3 s).
- Modelled abstractly: the 3 s throttle (a free choice), text (a counter), media (left out: savable means non-empty text, so media-only turns are not covered).
- Not covered: two regenerates of the same row (two second tabs); writes that fail **after** committing (known gap); the 200,000-character truncation in the CAS compare; the user-message half of the turn; usage rows (`persistUsage`); the client pipeline after `finish`, including the stopped-turn lookup `getAssistantReplyId`; attachment and Storage cleanup; function kills (the loss of text after the last checkpoint); the AI SDK's own ordering, which is taken from the comments at `chatTurn.ts:141-152`; the cost of the extra confirming `UPDATE` per turn.

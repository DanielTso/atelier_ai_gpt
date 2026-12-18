---------------------------- MODULE ChatTurn ----------------------------
(***************************************************************************)
(* Server-side chat turn persistence: two turns that write one reply row.  *)
(*                                                                         *)
(*   "A"  an ordinary send. Its recorder inserts the reply row (row 1).    *)
(*   "B"  a regenerate of row 1 posted from a second tab. It may start     *)
(*        only once row 1 exists (getRegenerateTarget,                     *)
(*        src/lib/chatTurnDb.ts:259-267, also requires it to be the chat's *)
(*        newest message; the model does not, which only adds behaviours). *)
(*        Its first write replaces row 1 in place (replaceAssistantReply). *)
(*   Delete  a second tab's message Delete (deleteMessage, actions.ts:297) *)
(*                                                                         *)
(* Each turn runs createAssistantTurnRecorder (src/lib/chatTurn.ts:217).   *)
(* Line numbers are for commit 1a58291; see ../SKILL.md "Coverage".        *)
(*                                                                         *)
(* Atomicity, matched to the code:                                         *)
(*  - The transform handles one stream part and calls checkpoint()         *)
(*    synchronously (chatTurn.ts:323-347): text accumulates and the DB     *)
(*    call is dispatched in the SAME step. checkpoint() never awaits.      *)
(*  - The DB statement takes effect atomically, later (DbCommit,           *)
(*    DbCommitsThenRejects) or not at all (DbRejects).                     *)
(*    updateAssistantReplyContent is ONE UPDATE ... WHERE content IN       *)
(*    (previous) (chatTurnDb.ts:158-172); replaceAssistantReply is one     *)
(*    transaction (chatTurnDb.ts:95-123).                                  *)
(*  - writeRow's continuation after the await (chatTurn.ts:262-285) is a   *)
(*    third step (WriteReturns).                                           *)
(*  - The text-delta throttle (chatTurn.ts:343, now()-lastWrite >= 3000)   *)
(*    is a free choice: any delta after the first write may or may not     *)
(*    checkpoint. Before the first write every part checkpoints            *)
(*    (chatTurn.ts:340-342).                                               *)
(*                                                                         *)
(* A DB call that throws has an unknown outcome. The model has both:       *)
(* DbRejects (nothing committed) and DbCommitsThenRejects (it committed,   *)
(* the acknowledgement was lost). The recorder sees the same error in both *)
(* (chatTurn.ts:278-283).                                                  *)
(*                                                                         *)
(* Not modelled: generated-image linking (src/lib/image/turnImages.ts,     *)
(* linkGeneratedImages / unlinkGeneratedImages in chatTurnDb.ts). The      *)
(* recorder's onWrite hook, ownedRow() and attemptedText() only read its   *)
(* state; they change no write and no reported id. The image links'        *)
(* FOR SHARE lock can delay a content write, never reorder or split one.   *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    MaxLen,         \* text deltas per turn (bound)
    CasUpdate,      \* TRUE = chatTurnDb.ts:166, the compare-and-set clause.
                    \*   FALSE = broken/no-cas.patch (the clause removed)
    AllowSameText,  \* TRUE = B's reply text can equal A's (known gap)
    WithDelete,     \* TRUE = a second tab may Delete a reply row once
    WithDbErrors,   \* TRUE = a DB call may reject without committing
    WithLostAcks,   \* TRUE = a DB call may commit and then reject
    MaxLostAcks,    \* bound on lost acknowledgements per behaviour
    FinalConfirm,   \* TRUE = the code (chatTurn.ts:310-311, since dd3ad68):
                    \*   persist() always issues the CAS update, even when
                    \*   the text is unchanged since the last write.
                    \*   FALSE = broken/skip-confirm.patch (it skips it)
    CompareOnUncertain, \* TRUE = the code (chatTurn.ts:270): an update
                    \*   compares on [writtenText, ...uncertain].
                    \*   FALSE = broken/forget.patch: on [writtenText] only
    ConfirmToReport \* TRUE = the code (chatTurn.ts:368): no id is reported
                    \*   when the final update was never acknowledged.
                    \*   FALSE = broken/claim-unconfirmed.patch

Turns   == {"A", "B"}
MaxRows == 3
RowIds  == 1..MaxRows
NoRow   == 0          \* assistantMessageDbId = null
Nobody  == "none"

\* A turn's text after n deltas, as a number. 0 is the empty string. Texts of
\* different turns are different strings unless AllowSameText.
Text(t, n) == IF n = 0 THEN 0
              ELSE IF t = "A" \/ AllowSameText THEN n ELSE MaxLen + n
Texts == 0..(2 * MaxLen)

NoOp == [k |-> "none", snap |-> 0, prev |-> {}, id |-> 0, st |-> "none", res |-> 0]

VARIABLES
    \* --- recorder state, one per turn (chatTurn.ts:218-237) ---
    phase,       \* "idle" (B not posted yet) | "stream" | "persistWait"
                 \* | "persistWrite" | "report" | "done"
    len,         \* deltas received; text = Text(t, len[t])      (:218, :325)
    rowId,       \* assistantMessageDbId                          (:220)
    written,     \* writtenText: the last write acknowledged      (:223)
    uncertain,   \* the texts of updates that threw since (:228); a set
                 \* here, a list in the code (oldest first, no duplicates)
    superseded,  \* (:230)
    unconf,      \* unconfirmed: the final update threw twice     (:232)
    retried,     \* persist() already retried its final update    (:312)
    op,          \* inFlight / persist's writeRow: the pending DB call (:235)
    started,     \* lastWriteStartedAt !== undefined               (:236)
    reported,    \* assistantMessageDbId on the `finish` chunk, -1 = not yet
                 \* (route.ts:396-399, :509-510)
    \* --- database ---
    rows,        \* existing assistant rows
    content,     \* messages.content per row
    nextId,      \* next serial id
    deletes,     \* Delete actions used (at most 1)
    \* --- ghosts: not in the code, used only by the invariants and bounds ---
    owner,       \* the turn whose save/replace last claimed the row
    lastWriter,  \* the turn whose write last changed the row's content
    staleAtEnd,  \* at the turn's finish/abort, its row was already taken
                 \* over or deleted
    lostAcks     \* lost acknowledgements used so far

recorder == <<phase, len, rowId, written, uncertain, superseded, unconf, retried, op, started, reported>>
db       == <<rows, content, nextId, deletes>>
ghost    == <<owner, lastWriter, staleAtEnd, lostAcks>>
vars     == <<recorder, db, ghost>>

TypeOK ==
    /\ phase \in [Turns -> {"idle", "stream", "persistWait", "persistWrite", "report", "done"}]
    /\ len \in [Turns -> 0..MaxLen]
    /\ rowId \in [Turns -> {NoRow} \cup RowIds]
    /\ written \in [Turns -> Texts]
    /\ uncertain \in [Turns -> SUBSET Texts]
    /\ superseded \in [Turns -> BOOLEAN]
    /\ unconf \in [Turns -> BOOLEAN]
    /\ retried \in [Turns -> BOOLEAN]
    /\ started \in [Turns -> BOOLEAN]
    /\ reported \in [Turns -> {-1, NoRow} \cup RowIds]
    /\ rows \subseteq RowIds
    /\ content \in [RowIds -> Texts]
    /\ owner \in [RowIds -> Turns \cup {Nobody}]
    /\ lastWriter \in [RowIds -> Turns \cup {Nobody}]
    /\ lostAcks \in 0..MaxLostAcks

Init ==
    /\ phase = [t \in Turns |-> IF t = "A" THEN "stream" ELSE "idle"]
    /\ len = [t \in Turns |-> 0]
    /\ rowId = [t \in Turns |-> NoRow]
    /\ written = [t \in Turns |-> 0]
    /\ uncertain = [t \in Turns |-> {}]
    /\ superseded = [t \in Turns |-> FALSE]
    /\ unconf = [t \in Turns |-> FALSE]
    /\ retried = [t \in Turns |-> FALSE]
    /\ op = [t \in Turns |-> NoOp]
    /\ started = [t \in Turns |-> FALSE]
    /\ reported = [t \in Turns |-> -1]
    /\ rows = {}
    /\ content = [r \in RowIds |-> 0]
    /\ nextId = 1
    /\ deletes = 0
    /\ owner = [r \in RowIds |-> Nobody]
    /\ lastWriter = [r \in RowIds |-> Nobody]
    /\ staleAtEnd = [t \in Turns |-> FALSE]
    /\ lostAcks = 0

\* The texts an update compares on (chatTurn.ts:270): the last write
\* acknowledged and every update that threw since.
Candidates(t) == IF CompareOnUncertain THEN {written[t]} \cup uncertain[t]
                 ELSE {written[t]}

\* writeRow(snapshot) dispatch, chatTurn.ts:257-270: save when no row yet,
\* else update(id, snapshot, [writtenText, ...uncertain]).
IssueWrite(t, snap) ==
    IF rowId[t] = NoRow
    THEN [k |-> "save", snap |-> snap, prev |-> {}, id |-> 0, st |-> "sent", res |-> 0]
    ELSE [k |-> "update", snap |-> snap, prev |-> Candidates(t), id |-> rowId[t],
          st |-> "sent", res |-> 0]

\* What a checkpoint writes (chatTurn.ts:296): the uncertain snapshot again
\* while there is one (uncertain[0]; while the reply streams there is at most
\* one, UncertainBound), else the current text.
CheckpointSnap(t, L) ==
    IF uncertain[t] # {} THEN CHOOSE x \in uncertain[t] : TRUE ELSE Text(t, L)

\* checkpoint(), chatTurn.ts:292-297, for text length L.
CanCheckpoint(t, L) ==
    /\ ~superseded[t]                                   \* :293
    /\ phase[t] = "stream"                              \* :293 !persisting
    /\ op[t] = NoOp                                     \* :293 !inFlight
    /\ L > 0                                            \* :293 hasSavableContent (:240, text only)
    /\ ~(rowId[t] # NoRow /\ Text(t, L) = written[t] /\ uncertain[t] = {})  \* :294

\* ------------------------------------------------------------------ steps

\* B is posted from a second tab (getRegenerateTarget, chatTurnDb.ts:259-267;
\* route.ts:172-182).
RegenerateIsPosted ==
    /\ phase["B"] = "idle"
    /\ 1 \in rows
    /\ phase' = [phase EXCEPT !["B"] = "stream"]
    /\ UNCHANGED <<len, rowId, written, uncertain, superseded, unconf, retried, op, started, reported, db, ghost>>

\* A text-delta part (chatTurn.ts:324-325), then the checkpoint rule
\* (:338-345). Before any write, the checkpoint always runs; after, the
\* 3 s throttle decides, modeled as a free choice `fire`.
TextDelta(t) ==
    /\ phase[t] = "stream"
    /\ len[t] < MaxLen
    /\ \E fire \in BOOLEAN :
         /\ (~started[t]) => fire
         /\ len' = [len EXCEPT ![t] = @ + 1]
         /\ IF fire /\ CanCheckpoint(t, len[t] + 1)
            THEN /\ op' = [op EXCEPT ![t] = IssueWrite(t, CheckpointSnap(t, len[t] + 1))]
                 /\ started' = [started EXCEPT ![t] = TRUE]
            ELSE UNCHANGED <<op, started>>
    /\ UNCHANGED <<phase, rowId, written, uncertain, superseded, unconf, retried, reported, db, ghost>>

\* A tool-input-start, tool-call or finish-step part: always checkpoints
\* (chatTurn.ts:338-339). The text does not change.
StepBoundary(t) ==
    /\ phase[t] = "stream"
    /\ CanCheckpoint(t, len[t])
    /\ op' = [op EXCEPT ![t] = IssueWrite(t, CheckpointSnap(t, len[t]))]
    /\ started' = [started EXCEPT ![t] = TRUE]
    /\ UNCHANGED <<phase, len, rowId, written, uncertain, superseded, unconf, retried, reported, db, ghost>>

\* The `finish` or `abort` part (chatTurn.ts:330-334), the flush (:349-351)
\* or the route's post-drain catch-all (route.ts:486): persist() starts.
\* First call wins (:308), so all of them are this one step.
StreamEnds(t) ==
    /\ phase[t] = "stream"
    /\ phase' = [phase EXCEPT ![t] = "persistWait"]
    /\ staleAtEnd' = [staleAtEnd EXCEPT ![t] =
          rowId[t] # NoRow /\ (rowId[t] \notin rows \/ owner[rowId[t]] # t)]
    /\ UNCHANGED <<len, rowId, written, uncertain, superseded, unconf, retried, op, started, reported, db, owner, lastWriter, lostAcks>>

\* persist() after `await inFlight` (chatTurn.ts:309-311), and again for its
\* one retry of a final update that threw (:312). With FinalConfirm (the
\* code) an unchanged text still gets the write: update(id, text, [text]),
\* the compare-and-set that confirms the row is still this turn's. The final
\* write sends the final text, never an uncertain snapshot. The retry, in the
\* code, follows the first attempt at once; here it passes through this step
\* again, whose guards cannot stop it (a failed write leaves the turn not
\* superseded, with text to save, and FinalConfirm holds wherever errors are on).
PersistDecides(t) ==
    /\ phase[t] = "persistWait"
    /\ op[t] = NoOp                                              \* :309
    /\ LET unchanged == rowId[t] # NoRow /\ Text(t, len[t]) = written[t]
       IN IF superseded[t] \/ len[t] = 0 \/ (unchanged /\ ~FinalConfirm)  \* :310
          THEN /\ phase' = [phase EXCEPT ![t] = "report"]
               /\ UNCHANGED op
          ELSE /\ phase' = [phase EXCEPT ![t] = "persistWrite"]  \* :311-312
               /\ op' = [op EXCEPT ![t] = IssueWrite(t, Text(t, len[t]))]
    /\ UNCHANGED <<len, rowId, written, uncertain, superseded, unconf, retried, started, reported, db, ghost>>

\* The statement of a pending call takes effect; `st` is what the caller sees.
Effect(t, st) ==
    LET o == op[t] IN
       IF o.k = "save" /\ t = "B" /\ 1 \in rows
       THEN \* replaceAssistantReply finds the row: content rewritten in place,
            \* unconditionally (chatTurnDb.ts:112-118)
            /\ content' = [content EXCEPT ![1] = o.snap]
            /\ owner' = [owner EXCEPT ![1] = t]
            /\ lastWriter' = [lastWriter EXCEPT ![1] = t]
            /\ op' = [op EXCEPT ![t].st = st, ![t].res = 1]
            /\ UNCHANGED <<rows, nextId>>
       ELSE IF o.k = "save"
       THEN \* saveMessage inserts (route.ts:385), or replaceAssistantReply
            \* inserts a fresh row when row 1 is gone (chatTurnDb.ts:119-122)
            /\ nextId <= MaxRows
            /\ rows' = rows \cup {nextId}
            /\ content' = [content EXCEPT ![nextId] = o.snap]
            /\ owner' = [owner EXCEPT ![nextId] = t]
            /\ lastWriter' = [lastWriter EXCEPT ![nextId] = t]
            /\ nextId' = nextId + 1
            /\ op' = [op EXCEPT ![t].st = st, ![t].res = nextId]
       ELSE \* updateAssistantReplyContent: UPDATE ... WHERE id, chat, role,
            \* content IN previous (chatTurnDb.ts:160-168)
            IF o.id \in rows /\ (~CasUpdate \/ content[o.id] \in o.prev)
            THEN /\ content' = [content EXCEPT ![o.id] = o.snap]
                 /\ lastWriter' = [lastWriter EXCEPT ![o.id] = t]
                 /\ op' = [op EXCEPT ![t].st = st, ![t].res = 1]
                 /\ UNCHANGED <<rows, nextId, owner>>
            ELSE /\ op' = [op EXCEPT ![t].st = st, ![t].res = 0]
                 /\ UNCHANGED <<rows, content, nextId, owner, lastWriter>>

\* The DB statement of a pending call commits and is acknowledged.
DbCommit(t) ==
    /\ op[t] # NoOp /\ op[t].st = "sent"
    /\ Effect(t, "ok")
    /\ UNCHANGED <<phase, len, rowId, written, uncertain, superseded, unconf, retried, started, reported, deletes, staleAtEnd, lostAcks>>

\* The statement commits, and the call rejects anyway (the acknowledgement is
\* lost: a connection reset after COMMIT, or a step after the transaction
\* that throws).
DbCommitsThenRejects(t) ==
    /\ WithLostAcks
    /\ lostAcks < MaxLostAcks
    /\ op[t] # NoOp /\ op[t].st = "sent"
    /\ Effect(t, "err")
    /\ lostAcks' = lostAcks + 1
    /\ UNCHANGED <<phase, len, rowId, written, uncertain, superseded, unconf, retried, started, reported, deletes, staleAtEnd>>

\* The DB call rejects without committing (a network or DB error).
DbRejects(t) ==
    /\ WithDbErrors
    /\ op[t] # NoOp /\ op[t].st = "sent"
    /\ op' = [op EXCEPT ![t].st = "err"]
    /\ UNCHANGED <<phase, len, rowId, written, uncertain, superseded, unconf, retried, started, reported, db, owner, lastWriter, staleAtEnd, lostAcks>>

\* writeRow's continuation (chatTurn.ts:262-285), then inFlight is cleared
\* (:296) or persist() goes on (:311-316).
WriteReturns(t) ==
    /\ op[t] # NoOp /\ op[t].st \in {"ok", "err"}
    /\ LET o == op[t]
           isFinal == phase[t] = "persistWrite"
           failedUpdate == o.st = "err" /\ o.k = "update"
           retry == isFinal /\ failedUpdate /\ ~retried[t]           \* :312
       IN
       /\ IF o.st = "err"                                            \* :278-283
          THEN /\ UNCHANGED <<rowId, written, superseded>>
               \* an update's snapshot joins uncertain unless it is writtenText
               \* (:281); a save that threw leaves nothing
               /\ uncertain' = IF o.k = "update"
                               THEN [uncertain EXCEPT ![t] = @ \cup ({o.snap} \ {written[t]})]
                               ELSE uncertain
          ELSE IF o.k = "save"                                       \* :262-269
          THEN /\ rowId' = [rowId EXCEPT ![t] = o.res]
               /\ written' = [written EXCEPT ![t] = o.snap]
               /\ UNCHANGED <<superseded, uncertain>>
          ELSE IF o.res = 1                                          \* :270-273
          THEN /\ written' = [written EXCEPT ![t] = o.snap]
               /\ uncertain' = [uncertain EXCEPT ![t] = {}]
               /\ UNCHANGED <<rowId, superseded>>
          ELSE /\ superseded' = [superseded EXCEPT ![t] = TRUE]      \* :274-276
               /\ UNCHANGED <<rowId, written, uncertain>>
       /\ op' = [op EXCEPT ![t] = NoOp]
       /\ phase' = IF ~isFinal THEN phase
                   ELSE IF retry THEN [phase EXCEPT ![t] = "persistWait"]
                   ELSE [phase EXCEPT ![t] = "report"]
       /\ retried' = IF retry THEN [retried EXCEPT ![t] = TRUE] ELSE retried
       /\ unconf' = IF isFinal /\ failedUpdate /\ ~retry             \* :313-316
                    THEN [unconf EXCEPT ![t] = TRUE] ELSE unconf
    /\ UNCHANGED <<len, started, reported, db, ghost>>

\* The `finish` chunk's metadata is evaluated once persist() resolved
\* (route.ts:396-399, :509-510; chatTurn.ts:368).
FinishIsSent(t) ==
    /\ phase[t] = "report"
    /\ reported' = [reported EXCEPT ![t] =
          IF superseded[t] \/ (ConfirmToReport /\ unconf[t]) THEN NoRow ELSE rowId[t]]
    /\ phase' = [phase EXCEPT ![t] = "done"]
    /\ UNCHANGED <<len, rowId, written, uncertain, superseded, unconf, retried, op, started, db, ghost>>

\* Message Delete in a second tab (deleteMessage, actions.ts:308).
AnotherTabDeletes ==
    /\ WithDelete
    /\ deletes = 0
    /\ \E r \in rows :
         /\ rows' = rows \ {r}
         /\ deletes' = 1
    /\ UNCHANGED <<recorder, content, nextId, ghost>>

AllDone ==
    /\ \A t \in Turns : phase[t] \in {"done", "idle"}
    /\ UNCHANGED vars

Next ==
    \/ RegenerateIsPosted
    \/ AnotherTabDeletes
    \/ \E t \in Turns :
         \/ TextDelta(t)
         \/ StepBoundary(t)
         \/ StreamEnds(t)
         \/ PersistDecides(t)
         \/ DbCommit(t)
         \/ DbCommitsThenRejects(t)
         \/ DbRejects(t)
         \/ WriteReturns(t)
         \/ FinishIsSent(t)
    \/ AllDone

Spec == Init /\ [][Next]_vars

\* ------------------------------------------------------------ the property
\* A reply row belongs to the turn that last claimed it (insert or
\* regenerate); no other turn writes to it or claims it; and a turn neither
\* gives up a row that is still its own nor reports one it never confirmed.

\* (1) No other turn ever overwrites a row's content: every row holds the
\*     text of the turn that owns it.
NoClobber == \A r \in rows : lastWriter[r] = owner[r]

\* (2) A turn whose row was taken over or deleted before its stream ended
\*     reports no row id on its `finish` chunk (data-flow.md "Chat turns").
NoStaleClaim ==
    \A t \in Turns : (phase[t] = "done" /\ staleAtEnd[t]) => reported[t] = NoRow

\* (3) A turn never treats itself as superseded while its row is still its
\*     own (a write that committed but threw is not a take-over).
NoFalseSupersession ==
    \A t \in Turns : superseded[t] => (rowId[t] \notin rows \/ owner[rowId[t]] # t)

\* (4) A reported row that is still the turn's holds the turn's whole reply.
ReportedRowHoldsFinalText ==
    \A t \in Turns :
        (phase[t] = "done" /\ reported[t] \in rows /\ owner[reported[t]] = t)
            => content[reported[t]] = Text(t, len[t])

\* (5) While the turn owns its row and no call is pending, the row holds one
\*     of the texts the turn compares on (the doc comment's invariant,
\*     chatTurn.ts:185-186).
RowHoldsACandidate ==
    \A t \in Turns :
        (rowId[t] \in rows /\ owner[rowId[t]] = t /\ ~superseded[t] /\ op[t] = NoOp)
            => content[rowId[t]] \in Candidates(t)

\* (6) The compare list stays small: at most one uncertain text while the
\*     reply streams, at most two after persist()'s first attempt.
UncertainBound ==
    \A t \in Turns : Cardinality(uncertain[t]) <= (IF phase[t] = "stream" THEN 1 ELSE 2)

\* Known gap (expected to FAIL in duprow): a first save whose INSERT committed
\* but threw is saved again, a second row.
NoDuplicateRow ==
    \A t \in Turns : Cardinality({r \in rows : owner[r] = t}) <= 1

\* Reachability probe (expected to FAIL): B takes row 1 over while A is
\* still streaming. If this ever passes, the model lost the race it is for.
TakeoverNeverHappens ==
    ~(owner[1] = "B" /\ phase["A"] = "stream")
=============================================================================

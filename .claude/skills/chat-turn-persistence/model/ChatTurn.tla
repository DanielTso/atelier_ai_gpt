---------------------------- MODULE ChatTurn ----------------------------
(***************************************************************************)
(* Server-side chat turn persistence: two turns that write one reply row.  *)
(*                                                                         *)
(*   "A"  an ordinary send. Its recorder inserts the reply row (row 1).    *)
(*   "B"  a regenerate of row 1 posted from a second tab. It may start     *)
(*        only once row 1 exists and is the chat's newest message          *)
(*        (getRegenerateTarget, src/app/actions.ts:283-291). Its first     *)
(*        write replaces row 1 in place (replaceAssistantReply).           *)
(*   Delete  a second tab's message Delete (deleteMessage, actions.ts:229) *)
(*                                                                         *)
(* Each turn runs createAssistantTurnRecorder (src/lib/chatTurn.ts:185).   *)
(* Line numbers are for commit 56a8066; see ../SKILL.md "Coverage".        *)
(*                                                                         *)
(* Atomicity, matched to the code:                                         *)
(*  - The transform handles one stream part and calls checkpoint()         *)
(*    synchronously (chatTurn.ts:242-265): text accumulates and the DB     *)
(*    call is dispatched in the SAME step. checkpoint() never awaits.      *)
(*  - The DB statement commits atomically, later (DbCommit / DbReject).    *)
(*    updateAssistantReplyContent is ONE UPDATE ... WHERE content=previous *)
(*    (chatTurnDb.ts:117-129); replaceAssistantReply is one transaction    *)
(*    (chatTurnDb.ts:63-87).                                               *)
(*  - writeRow's continuation after the await (chatTurn.ts:206-215) is a   *)
(*    third step (Return).                                                 *)
(*  - The text-delta throttle (chatTurn.ts:262, now()-lastWrite >= 3000)   *)
(*    is a free choice: any delta after the first write may or may not     *)
(*    checkpoint. Before the first write every part checkpoints            *)
(*    (chatTurn.ts:259-261).                                               *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    MaxLen,         \* text deltas per turn (bound)
    CasUpdate,      \* TRUE = chatTurnDb.ts:124, the compare-and-set clause
    AllowSameText,  \* TRUE = B's reply text can equal A's (known gap)
    WithDelete,     \* TRUE = a second tab may Delete a reply row once
    WithDbErrors,   \* TRUE = a DB call may reject without committing
    FinalConfirm    \* TRUE = the code (chatTurn.ts:233-235, since dd3ad68):
                    \*        persist() always issues the CAS update, even
                    \*        when the text is unchanged since the last
                    \*        write. FALSE = broken/skip-confirm.patch, the
                    \*        code before dd3ad68 (it skipped that write)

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

NoOp == [k |-> "none", snap |-> 0, prev |-> 0, id |-> 0, st |-> "none", res |-> 0]

VARIABLES
    \* --- recorder state, one per turn (chatTurn.ts:186-196) ---
    phase,       \* "idle" (B not posted yet) | "stream" | "persistWait"
                 \* | "persistWrite" | "report" | "done"
    len,         \* deltas received; text = Text(t, len[t])      (:186, :244)
    rowId,       \* assistantMessageDbId                          (:188)
    written,     \* writtenText: the last text that landed        (:191)
    superseded,  \* (:193)
    op,          \* inFlight / persist's writeRow: the pending DB call (:194)
    started,     \* lastWriteStartedAt !== undefined               (:195)
    reported,    \* assistantMessageDbId on the `finish` chunk, -1 = not yet
                 \* (route.ts:375-378, :477-478)
    \* --- database ---
    rows,        \* existing assistant rows
    content,     \* messages.content per row
    nextId,      \* next serial id
    deletes,     \* Delete actions used (at most 1)
    \* --- ghosts: not in the code, used only by the invariants ---
    owner,       \* the turn whose save/replace last claimed the row
    lastWriter,  \* the turn whose write last changed the row's content
    staleAtEnd,  \* at the turn's finish/abort, its row was already taken
                 \* over or deleted
    finalRej     \* the turn's final write (persist()'s writeRow) rejected

recorder == <<phase, len, rowId, written, superseded, op, started, reported>>
db       == <<rows, content, nextId, deletes>>
ghost    == <<owner, lastWriter, staleAtEnd, finalRej>>
vars     == <<recorder, db, ghost>>

TypeOK ==
    /\ phase \in [Turns -> {"idle", "stream", "persistWait", "persistWrite", "report", "done"}]
    /\ len \in [Turns -> 0..MaxLen]
    /\ rowId \in [Turns -> {NoRow} \cup RowIds]
    /\ written \in [Turns -> Texts]
    /\ superseded \in [Turns -> BOOLEAN]
    /\ started \in [Turns -> BOOLEAN]
    /\ reported \in [Turns -> {-1, NoRow} \cup RowIds]
    /\ rows \subseteq RowIds
    /\ content \in [RowIds -> Texts]
    /\ owner \in [RowIds -> Turns \cup {Nobody}]
    /\ lastWriter \in [RowIds -> Turns \cup {Nobody}]
    /\ finalRej \in [Turns -> BOOLEAN]

Init ==
    /\ phase = [t \in Turns |-> IF t = "A" THEN "stream" ELSE "idle"]
    /\ len = [t \in Turns |-> 0]
    /\ rowId = [t \in Turns |-> NoRow]
    /\ written = [t \in Turns |-> 0]
    /\ superseded = [t \in Turns |-> FALSE]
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
    /\ finalRej = [t \in Turns |-> FALSE]

\* writeRow(snapshot) dispatch, chatTurn.ts:203-208: save when no row yet,
\* else update(id, snapshot, writtenText).
IssueWrite(t, snap) ==
    IF rowId[t] = NoRow
    THEN [k |-> "save", snap |-> snap, prev |-> 0, id |-> 0, st |-> "sent", res |-> 0]
    ELSE [k |-> "update", snap |-> snap, prev |-> written[t], id |-> rowId[t],
          st |-> "sent", res |-> 0]

\* checkpoint(), chatTurn.ts:219-224, for text length L.
CanCheckpoint(t, L) ==
    /\ ~superseded[t]                                   \* :220
    /\ phase[t] = "stream"                              \* :220 !persisting
    /\ op[t] = NoOp                                     \* :220 !inFlight
    /\ L > 0                                            \* :220 hasSavableContent (:199, text only)
    /\ ~(rowId[t] # NoRow /\ Text(t, L) = written[t])   \* :221 unchanged

\* ------------------------------------------------------------------ steps

\* B is posted from a second tab: row 1 must be the chat's newest message
\* (getRegenerateTarget, actions.ts:283-291; route.ts:170-174).
RegenerateIsPosted ==
    /\ phase["B"] = "idle"
    /\ 1 \in rows
    /\ phase' = [phase EXCEPT !["B"] = "stream"]
    /\ UNCHANGED <<len, rowId, written, superseded, op, started, reported, db, ghost>>

\* A text-delta part (chatTurn.ts:243-244), then the checkpoint rule
\* (:259-264). Before any write, the checkpoint always runs; after, the
\* 3 s throttle decides, modeled as a free choice `fire`.
TextDelta(t) ==
    /\ phase[t] = "stream"
    /\ len[t] < MaxLen
    /\ \E fire \in BOOLEAN :
         /\ (~started[t]) => fire
         /\ len' = [len EXCEPT ![t] = @ + 1]
         /\ IF fire /\ CanCheckpoint(t, len[t] + 1)
            THEN /\ op' = [op EXCEPT ![t] = IssueWrite(t, Text(t, len[t] + 1))]
                 /\ started' = [started EXCEPT ![t] = TRUE]
            ELSE UNCHANGED <<op, started>>
    /\ UNCHANGED <<phase, rowId, written, superseded, reported, db, ghost>>

\* A tool-input-start, tool-call or finish-step part: always checkpoints
\* (chatTurn.ts:257-258). The text does not change.
StepBoundary(t) ==
    /\ phase[t] = "stream"
    /\ CanCheckpoint(t, len[t])
    /\ op' = [op EXCEPT ![t] = IssueWrite(t, Text(t, len[t]))]
    /\ started' = [started EXCEPT ![t] = TRUE]
    /\ UNCHANGED <<phase, len, rowId, written, superseded, reported, db, ghost>>

\* The `finish` or `abort` part (chatTurn.ts:249-253), the flush (:268-270)
\* or the route's post-drain catch-all (route.ts:456): persist() starts.
\* First call wins (:232), so all of them are this one step.
StreamEnds(t) ==
    /\ phase[t] = "stream"
    /\ phase' = [phase EXCEPT ![t] = "persistWait"]
    /\ staleAtEnd' = [staleAtEnd EXCEPT ![t] =
          rowId[t] # NoRow /\ (rowId[t] \notin rows \/ owner[rowId[t]] # t)]
    /\ UNCHANGED <<len, rowId, written, superseded, op, started, reported, db, owner, lastWriter, finalRej>>

\* persist() after `await inFlight` (chatTurn.ts:233-235). With FinalConfirm
\* (the code) an unchanged text still gets the write: update(id, text, text),
\* the compare-and-set that confirms the row is still this turn's.
PersistDecides(t) ==
    /\ phase[t] = "persistWait"
    /\ op[t] = NoOp                                              \* :233
    /\ LET unchanged == rowId[t] # NoRow /\ Text(t, len[t]) = written[t]
       IN IF superseded[t] \/ len[t] = 0 \/ (unchanged /\ ~FinalConfirm)  \* :234
          THEN /\ phase' = [phase EXCEPT ![t] = "report"]
               /\ UNCHANGED op
          ELSE /\ phase' = [phase EXCEPT ![t] = "persistWrite"]  \* :235
               /\ op' = [op EXCEPT ![t] = IssueWrite(t, Text(t, len[t]))]
    /\ UNCHANGED <<len, rowId, written, superseded, started, reported, db, ghost>>

\* The DB statement of a pending call commits.
DbCommit(t) ==
    /\ op[t] # NoOp /\ op[t].st = "sent"
    /\ LET o == op[t] IN
       IF o.k = "save" /\ t = "B" /\ 1 \in rows
       THEN \* replaceAssistantReply finds the row: content rewritten in place,
            \* unconditionally (chatTurnDb.ts:75-82)
            /\ content' = [content EXCEPT ![1] = o.snap]
            /\ owner' = [owner EXCEPT ![1] = t]
            /\ lastWriter' = [lastWriter EXCEPT ![1] = t]
            /\ op' = [op EXCEPT ![t].st = "ok", ![t].res = 1]
            /\ UNCHANGED <<rows, nextId>>
       ELSE IF o.k = "save"
       THEN \* saveMessage inserts (route.ts:368), or replaceAssistantReply
            \* inserts a fresh row when row 1 is gone (chatTurnDb.ts:83-86)
            /\ nextId <= MaxRows
            /\ rows' = rows \cup {nextId}
            /\ content' = [content EXCEPT ![nextId] = o.snap]
            /\ owner' = [owner EXCEPT ![nextId] = t]
            /\ lastWriter' = [lastWriter EXCEPT ![nextId] = t]
            /\ nextId' = nextId + 1
            /\ op' = [op EXCEPT ![t].st = "ok", ![t].res = nextId]
       ELSE \* updateAssistantReplyContent: UPDATE ... WHERE id, chat, role,
            \* content = previous (chatTurnDb.ts:118-126)
            IF o.id \in rows /\ (~CasUpdate \/ content[o.id] = o.prev)
            THEN /\ content' = [content EXCEPT ![o.id] = o.snap]
                 /\ lastWriter' = [lastWriter EXCEPT ![o.id] = t]
                 /\ op' = [op EXCEPT ![t].st = "ok", ![t].res = 1]
                 /\ UNCHANGED <<rows, nextId, owner>>
            ELSE /\ op' = [op EXCEPT ![t].st = "ok", ![t].res = 0]
                 /\ UNCHANGED <<rows, content, nextId, owner, lastWriter>>
    /\ UNCHANGED <<phase, len, rowId, written, superseded, started, reported, deletes, staleAtEnd, finalRej>>

\* The DB call rejects without committing (a network or DB error).
DbRejects(t) ==
    /\ WithDbErrors
    /\ op[t] # NoOp /\ op[t].st = "sent"
    /\ op' = [op EXCEPT ![t].st = "err"]
    /\ finalRej' = [finalRej EXCEPT ![t] = (phase[t] = "persistWrite")]
    /\ UNCHANGED <<phase, len, rowId, written, superseded, started, reported, db, owner, lastWriter, staleAtEnd>>

\* writeRow's continuation (chatTurn.ts:206-215), then inFlight is cleared
\* (:223) or persist() resolves (:235-237).
WriteReturns(t) ==
    /\ op[t] # NoOp /\ op[t].st \in {"ok", "err"}
    /\ LET o == op[t] IN
       /\ IF o.st = "err"                                       \* :213-215
          THEN UNCHANGED <<rowId, written, superseded>>
          ELSE IF o.k = "save"                                  \* :206-207
          THEN /\ rowId' = [rowId EXCEPT ![t] = o.res]
               /\ written' = [written EXCEPT ![t] = o.snap]
               /\ UNCHANGED superseded
          ELSE IF o.res = 1                                     \* :208-209
          THEN /\ written' = [written EXCEPT ![t] = o.snap]
               /\ UNCHANGED <<rowId, superseded>>
          ELSE /\ superseded' = [superseded EXCEPT ![t] = TRUE] \* :210-211
               /\ UNCHANGED <<rowId, written>>
    /\ op' = [op EXCEPT ![t] = NoOp]
    /\ phase' = IF phase[t] = "persistWrite"
                THEN [phase EXCEPT ![t] = "report"] ELSE phase
    /\ UNCHANGED <<len, started, reported, db, ghost>>

\* The `finish` chunk's metadata is evaluated once persist() resolved
\* (route.ts:375-378, :477-478; chatTurn.ts:285).
FinishIsSent(t) ==
    /\ phase[t] = "report"
    /\ reported' = [reported EXCEPT ![t] = IF superseded[t] THEN NoRow ELSE rowId[t]]
    /\ phase' = [phase EXCEPT ![t] = "done"]
    /\ UNCHANGED <<len, rowId, written, superseded, op, started, db, ghost>>

\* Message Delete in a second tab (deleteMessage, actions.ts:239).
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
         \/ DbRejects(t)
         \/ WriteReturns(t)
         \/ FinishIsSent(t)
    \/ AllDone

Spec == Init /\ [][Next]_vars

\* ------------------------------------------------------------ the property
\* One property, two halves: a reply row belongs to the turn that last
\* claimed it (insert or regenerate), and no other turn writes to it or
\* claims it.

\* (1) No other turn ever overwrites a row's content: every row holds the
\*     text of the turn that owns it.
NoClobber == \A r \in rows : lastWriter[r] = owner[r]

\* (2) A turn whose row was taken over or deleted before its stream ended
\*     reports no row id on its `finish` chunk (data-flow.md "Chat turns":
\*     "reports assistantMessageDbId: null, so the client links no images
\*     or embedding to a row it no longer owns").
NoStaleClaim ==
    \A t \in Turns : (phase[t] = "done" /\ staleAtEnd[t]) => reported[t] = NoRow

\* (2') The same, except when the turn's final write rejected (a DB error is
\*     a failed write, not supersession: the accepted gap, claim-dberror).
\*     Checked with DB errors ON, so a stale claim through any OTHER error
\*     path (a rejected checkpoint, a rejected save) still fails it.
NoStaleClaimUnlessFinalRejected ==
    \A t \in Turns :
        (phase[t] = "done" /\ staleAtEnd[t] /\ ~finalRej[t]) => reported[t] = NoRow

\* Reachability probe (expected to FAIL): B takes row 1 over while A is
\* still streaming. If this ever passes, the model lost the race it is for.
TakeoverNeverHappens ==
    ~(owner[1] = "B" /\ phase["A"] = "stream")
=============================================================================

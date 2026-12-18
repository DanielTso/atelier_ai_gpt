// Replays the NoStaleClaim counterexamples of broken-skipconfirm.cfg (the code
// before dd3ad68; model/claim.cfg and model/claim-delete.cfg found them there)
// against the REAL recorder, src/lib/chatTurn.ts, one model step at a time.
// The DB is an in-memory fake whose two writes copy the SQL of
// src/lib/chatTurnDb.ts: replaceAssistantReply (unconditional rewrite, or a
// fresh insert when the row is gone) and updateAssistantReplyContent
// (compare-and-set on content). No database, no provider, no network.
//
//   node .claude/skills/chat-turn-persistence/replay/stale-claim.mts
//
// Since dd3ad68 persist() confirms the row with a compare-and-set even when the
// text is unchanged, so neither stale claim may occur: A must report no row id.
// Exit 0 when neither occurs, 1 when either does (the fix regressed; run
// run.sh and compare with broken-skipconfirm).
import { createAssistantTurnRecorder } from '../../../../src/lib/chatTurn.ts'

type Row = { content: string }
const rows = new Map<number, Row>()
let nextId = 1

// saveMessage(chat, 'assistant', text): an insert (route.ts:384; saveMessage is chatTurnDb.ts:27-36).
const insert = async (text: string) => { const id = nextId++; rows.set(id, { content: text }); return id }
// replaceAssistantReply (chatTurnDb.ts:93-139), the regenerate's first write.
const replace = (target: number) => async (text: string) => {
  const row = rows.get(target)
  if (row) { row.content = text; return target }
  return insert(text)
}
// updateAssistantReplyContent (chatTurnDb.ts:154-166).
const update = async (id: number, text: string, previous: string) => {
  const row = rows.get(id)
  if (!row || row.content !== previous) return false
  row.content = text
  return true
}

const tick = () => new Promise(r => setTimeout(r, 0))

function open(save: (text: string) => Promise<number | null>) {
  const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
  const ts = recorder.transform()
  const writer = ts.writable.getWriter()
  const sink = ts.readable.pipeTo(new WritableStream({ write() {} }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const write = (part: any) => writer.write(part)
  return { recorder, write, close: async () => { await writer.close(); await sink } }
}

// True when A makes a stale claim on a row a regenerate took over.
async function takeOver(): Promise<boolean> {
  rows.clear(); nextId = 1
  const A = open(insert)
  await A.write({ type: 'text-delta', id: 't', text: 'Here is the chart:' }) // TextDelta(A): first checkpoint, save
  await tick()                                                                 // DbCommit(A), WriteReturns(A)
  const rowOfA = A.recorder.assistantMessageDbId()
  // RegenerateIsPosted: row 1 is the chat's newest message.
  const B = open(replace(rowOfA!))
  await B.write({ type: 'text-delta', id: 't', text: 'A different answer' })  // TextDelta(B): replaceAssistantReply
  await tick()                                                                 // DbCommit(B), WriteReturns(B)
  await A.write({ type: 'finish', finishReason: 'stop', totalUsage: {} })     // StreamEnds(A), PersistDecides(A): confirm
  const reportedByA = A.recorder.assistantMessageDbId()                        // FinishIsSent(A): route.ts:397
  const row = rows.get(rowOfA!)!
  console.log(`take-over: A reports assistantMessageDbId=${reportedByA}; row ${rowOfA} holds ${JSON.stringify(row.content)} (B's reply)`)
  await A.close()
  return reportedByA !== null
}

// True when A makes a stale claim on a row a second tab deleted.
async function deleted(): Promise<boolean> {
  rows.clear(); nextId = 1
  const A = open(insert)
  await A.write({ type: 'text-delta', id: 't', text: 'Here is the chart:' })
  await tick()
  const rowOfA = A.recorder.assistantMessageDbId()
  rows.delete(rowOfA!)                                                         // AnotherTabDeletes
  await A.write({ type: 'finish', finishReason: 'stop', totalUsage: {} })
  const reportedByA = A.recorder.assistantMessageDbId()
  console.log(`delete:    A reports assistantMessageDbId=${reportedByA}; row ${rowOfA} exists: ${rows.has(rowOfA!)}`)
  await A.close()
  return reportedByA !== null
}

// Run both, so the output shows each case even when the first one claims.
const staleTakeOver = await takeOver()
const staleDelete = await deleted()
const ok = !staleTakeOver && !staleDelete
console.log(ok ? 'OK: neither stale claim occurs in the real recorder' : 'STALE CLAIM: the real recorder reports a row it no longer owns')
process.exit(ok ? 0 : 1)

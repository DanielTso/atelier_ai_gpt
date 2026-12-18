// Replays counterexamples the model found against the REAL recorder,
// src/lib/chatTurn.ts, one model step at a time:
//   - the two stale claims of broken-skipconfirm.cfg (the code before dd3ad68;
//     model/claim.cfg and model/claim-delete.cfg found them there);
//   - a checkpoint that commits and then throws (a lost acknowledgement), which
//     made the turn mark itself superseded before 9fdc668 (broken-forget.cfg);
//   - a take-over followed by a final write that throws twice, which reported
//     the taken-over row before 9fdc668 (claim-dberror.cfg, broken-claimunconfirmed.cfg).
// The DB is an in-memory fake whose writes copy the SQL of src/lib/chatTurnDb.ts:
// replaceAssistantReply (unconditional rewrite, or a fresh insert when the row is
// gone) and updateAssistantReplyContent (compare-and-set: content IN previous).
// No database, no provider, no network.
//
//   node --disable-warning=ExperimentalWarning .claude/skills/chat-turn-persistence/replay/stale-claim.mts
//   node ... stale-claim.mts <path to a patched copy of chatTurn.ts>   # a broken variant
//
// Exit 0 when every case behaves as the code promises, 1 when any does not.
const recorderPath = process.argv[2]
  ? new URL(`file:///${process.argv[2].replace(/\\/g, '/').replace(/^\/+/, '')}`).href
  : '../../../../src/lib/chatTurn.ts'
const { createAssistantTurnRecorder } = await import(recorderPath) as typeof import('../../../../src/lib/chatTurn.ts')

type Row = { content: string }
const rows = new Map<number, Row>()
let nextId = 1

// saveMessage(chat, 'assistant', text): an insert (route.ts:385; saveMessage is chatTurnDb.ts:27-36).
const insert = async (text: string) => { const id = nextId++; rows.set(id, { content: text }); return id }
// replaceAssistantReply (chatTurnDb.ts:93-139), the regenerate's first write.
const replace = (target: number) => async (text: string) => {
  const row = rows.get(target)
  if (row) { row.content = text; return target }
  return insert(text)
}
// updateAssistantReplyContent (chatTurnDb.ts:158-172): one UPDATE ... WHERE content IN (previous).
const casUpdate = async (id: number, text: string, previous: readonly string[]) => {
  if (previous.length === 0) throw new Error('updateAssistantReplyContent needs at least one previous text')
  const row = rows.get(id)
  if (!row || !previous.includes(row.content)) return false
  row.content = text
  return true
}

const tick = () => new Promise(r => setTimeout(r, 0))

type Update = (id: number, text: string, previous: readonly string[]) => Promise<boolean>
function open(save: (text: string) => Promise<number | null>, update: Update = casUpdate) {
  const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
  const ts = recorder.transform()
  const writer = ts.writable.getWriter()
  const sink = ts.readable.pipeTo(new WritableStream({ write() {} }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const write = (part: any) => writer.write(part)
  return { recorder, write, close: async () => { await writer.close(); await sink } }
}

const delta = (text: string) => ({ type: 'text-delta', id: 't', text })
const finish = { type: 'finish', finishReason: 'stop', totalUsage: {} }
const stepEnd = { type: 'finish-step' }

// The recorder logs each failed write; the replay's own lines are enough.
const quiet = async <T,>(fn: () => Promise<T>): Promise<T> => {
  const error = console.error
  console.error = () => {}
  try { return await fn() } finally { console.error = error }
}

// OK when A reports no row after a regenerate took its row over.
async function takeOver(): Promise<boolean> {
  rows.clear(); nextId = 1
  const A = open(insert)
  await A.write(delta('Here is the chart:'))            // TextDelta(A): first checkpoint, save
  await tick()                                          // DbCommit(A), WriteReturns(A)
  const rowOfA = A.recorder.assistantMessageDbId()
  // RegenerateIsPosted: row 1 is the chat's newest message.
  const B = open(replace(rowOfA!))
  await B.write(delta('A different answer'))            // TextDelta(B): replaceAssistantReply
  await tick()                                          // DbCommit(B), WriteReturns(B)
  await A.write(finish)                                 // StreamEnds(A), PersistDecides(A): confirm
  const reportedByA = A.recorder.assistantMessageDbId() // FinishIsSent(A): route.ts:398
  console.log(`take-over:      A reports assistantMessageDbId=${reportedByA}; row ${rowOfA} holds ${JSON.stringify(rows.get(rowOfA!)!.content)} (B's reply)`)
  await A.close()
  return reportedByA === null
}

// OK when A reports no row after a second tab deleted it.
async function deleted(): Promise<boolean> {
  rows.clear(); nextId = 1
  const A = open(insert)
  await A.write(delta('Here is the chart:'))
  await tick()
  const rowOfA = A.recorder.assistantMessageDbId()
  rows.delete(rowOfA!)                                  // AnotherTabDeletes
  await A.write(finish)
  const reportedByA = A.recorder.assistantMessageDbId()
  console.log(`delete:         A reports assistantMessageDbId=${reportedByA}; row ${rowOfA} exists: ${rows.has(rowOfA!)}`)
  await A.close()
  return reportedByA === null
}

// OK when a checkpoint that commits and then throws leaves A writing its row:
// no supersession, the whole reply lands, the row id is reported.
async function lostAckOnCheckpoint(): Promise<boolean> {
  rows.clear(); nextId = 1
  let loseNext = false
  const update: Update = async (id, text, previous) => {
    const matched = await casUpdate(id, text, previous)  // DbCommitsThenRejects(A): it commits ...
    if (loseNext) { loseNext = false; throw new Error('connection reset after COMMIT') } // ... and throws
    return matched
  }
  const A = open(insert, update)
  return quiet(async () => {
    await A.write(delta('Step one. '))                  // first checkpoint: save
    await tick()
    const rowOfA = A.recorder.assistantMessageDbId()
    await A.write(delta('Step two.'))
    loseNext = true
    await A.write(stepEnd)                              // StepBoundary(A): update commits, then throws
    await tick()
    await A.write(delta(' Step three.'))
    await A.write(finish)                               // persist(): compares on both texts
    const reportedByA = A.recorder.assistantMessageDbId()
    const content = rows.get(rowOfA!)?.content
    console.log(`lost ack:       A reports assistantMessageDbId=${reportedByA}; row ${rowOfA} holds ${JSON.stringify(content)}`)
    await A.close()
    return reportedByA === rowOfA && content === 'Step one. Step two. Step three.'
  })
}

// OK when A reports no row after a take-over followed by a final write that
// throws on both attempts (no acknowledged compare ever tells A it lost the row).
async function takeOverThenFinalThrows(): Promise<boolean> {
  rows.clear(); nextId = 1
  let failing = false
  let finalCalls = 0
  const update: Update = async (id, text, previous) => {
    if (failing) { finalCalls++; throw new Error('db unreachable') } // DbRejects(A), twice
    return casUpdate(id, text, previous)
  }
  const A = open(insert, update)
  return quiet(async () => {
    await A.write(delta('Here is the chart:'))
    await tick()
    const rowOfA = A.recorder.assistantMessageDbId()
    const B = open(replace(rowOfA!))
    await B.write(delta('A different answer'))          // B takes row 1 over
    await tick()
    failing = true
    await A.write(finish)                               // persist(): update throws, retried once, throws
    const reportedByA = A.recorder.assistantMessageDbId()
    console.log(`final throws:   A reports assistantMessageDbId=${reportedByA} after ${finalCalls} final attempts; row ${rowOfA} holds ${JSON.stringify(rows.get(rowOfA!)!.content)} (B's reply)`)
    await A.close()
    return reportedByA === null && finalCalls === 2
  })
}

// Run all, so the output shows each case even when an earlier one fails.
const results = {
  takeOver: await takeOver(),
  deleted: await deleted(),
  lostAckOnCheckpoint: await lostAckOnCheckpoint(),
  takeOverThenFinalThrows: await takeOverThenFinalThrows(),
}
const failed = Object.entries(results).filter(([, ok]) => !ok).map(([name]) => name)
console.log(failed.length === 0
  ? 'OK: no stale claim and no false supersession in the real recorder'
  : `FAILED: ${failed.join(', ')}`)
process.exit(failed.length === 0 ? 0 : 1)

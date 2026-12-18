// /statechart view for ChatTurn.tla: the reader's words for each state and step.
const turn = (v, t) => {
  const p = v.phase[t]
  if (p === 'idle') return 'Not posted'
  if (p === 'stream') return v.rowId[t] === 0 ? 'Streaming, nothing saved' : 'Streaming, reply saved'
  if (p === 'done') return v.reported[t] === 0 ? 'Finished, claims no row' : 'Finished, claims the row'
  return 'Saving the final text'
}

const row = (v) => {
  const has = Array.isArray(v.rows) ? v.rows.includes(1) : Object.values(v.rows ?? {}).includes(1)
  if (!has) return v.owner[1] === 'none' ? 'No reply row yet' : 'Reply row deleted'
  return v.owner[1] === 'A' ? "Row holds the send's reply" : "Row holds the regenerate's reply"
}

export const title = 'Chat turn persistence: a send and a second-tab regenerate share one reply row'

export const state = (v) => ({
  Send: turn(v, 'A'),
  Regenerate: turn(v, 'B'),
  Row: row(v),
})

const who = (from, to) => {
  for (const t of ['A', 'B']) {
    if (JSON.stringify(from.op[t]) !== JSON.stringify(to.op[t]) || from.phase[t] !== to.phase[t] ||
        from.len[t] !== to.len[t] || from.reported[t] !== to.reported[t]) return t === 'A' ? 'the send' : 'the regenerate'
  }
  return 'a turn'
}

export const step = (action, from, to) => {
  const a = String(action)
  if (a.startsWith('AllDone')) return null
  if (a.startsWith('RegenerateIsPosted')) return 'you press Regenerate in a second tab'
  if (a.startsWith('AnotherTabDeletes')) return 'you Delete the reply in a second tab'
  const w = who(from, to)
  if (a.startsWith('TextDelta')) return `${w} streams text`
  if (a.startsWith('StepBoundary')) return `${w} reaches a tool call or step end`
  if (a.startsWith('StreamEnds')) return `${w} finishes or is stopped`
  if (a.startsWith('PersistDecides')) return `${w} makes its final save`
  if (a.startsWith('DbCommit')) return `${w}'s write commits`
  if (a.startsWith('DbRejects')) return `${w}'s write fails`
  if (a.startsWith('WriteReturns')) return `${w}'s write returns`
  if (a.startsWith('FinishIsSent')) return `${w} sends its finish chunk`
  return a
}

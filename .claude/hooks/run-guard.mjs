// PreToolUse hook: while a phase run is active, block owner stop points,
// secret reads, ask-first edits and changes to the run's own controls.
//
// Exit codes: 0 allows the call (nothing printed); 2 blocks it (the reason on
// stderr is shown to the model). No other exit code is ever used.
//
// Malformed INPUT (empty, not JSON, not a tool call) is ignored: exit 0.
// An internal ERROR while a run is active fails closed: the call is blocked
// (kind harness), except a main-session run-marker.mjs done/stop/status/clear,
// so a bug in the rules can never strand a run that cannot be ended.
import fs from 'node:fs'
import { isRunActive, readMarker } from './lib/marker.mjs'

const GUARDED = ['bash', 'powershell', 'edit', 'write', 'read', 'grep', 'notebookedit', 'multiedit']

/** @param {string} kind @param {string} reason */
function deny(kind, reason) {
  // writeSync: process.exit must not drop an asynchronous pipe write
  try {
    fs.writeSync(2, `run-guard: blocked (${kind}): ${reason}\n`)
  } catch {}
  process.exit(2)
}

function allow() {
  process.exit(0)
}

let input
try {
  const raw = fs.readFileSync(0, 'utf8')
  input = JSON.parse(raw)
} catch {
  allow()
}
if (!input || typeof input !== 'object' || Array.isArray(input)) allow()
const toolName = typeof input.tool_name === 'string' ? input.tool_name : null
const toolInput =
  input.tool_input && typeof input.tool_input === 'object' && !Array.isArray(input.tool_input)
    ? input.tool_input
    : null
if (!toolName || !toolInput || !GUARDED.includes(toolName.toLowerCase())) allow()

const projectDir =
  process.env.CLAUDE_PROJECT_DIR || (typeof input.cwd === 'string' ? input.cwd : '')
if (!projectDir) allow()

let active = false
try {
  active = isRunActive(projectDir)
} catch {
  active = true
}
if (!active) allow()

const isSubagent = Boolean(input.agent_id)
const command = typeof toolInput.command === 'string' ? toolInput.command : null
const isCommandTool = ['bash', 'powershell'].includes(toolName.toLowerCase())

let rules
try {
  rules = await import('./lib/guard-rules.mjs')
} catch (err) {
  internalError(err)
}

/** @param {unknown} err */
function internalError(err) {
  // Fail closed, but never strand the main session's own controls. The exact
  // CLI forms are re-checked here without the rules module.
  const markerCall =
    !isSubagent &&
    isCommandTool &&
    command !== null &&
    /^\s*node(?:\.exe)?\s+["']?[^\s"'`$;&|<>()]*run-marker\.mjs["']?\s+(?:done|stop|status|clear)(?:\s+(?:"[^"`$\\]*"|'[^']*'))?(?:\s+2>&1)?\s*$/i.test(
      command,
    )
  if (markerCall) allow()
  const msg = err instanceof Error ? err.message : String(err)
  deny(
    'harness',
    `A phase run is active and the guard hook failed (${msg.slice(0, 200)}), so this call is blocked to be safe. Only the main session may end a run, with run-marker.mjs done or stop. If the marker file is unreadable, the owner clears it with: node .claude/hooks/run-marker.mjs clear`,
  )
}

try {
  const state = readMarker(projectDir)
  if (state.state === 'corrupt') {
    const verb = !isSubagent && isCommandTool && command !== null ? rules.markerCliVerb(command) : null
    if (verb === 'clear' || verb === 'status') allow()
    const v = rules.block('harness', 'the run marker is unreadable')
    deny(v.kind, v.reason)
  }
  const plan =
    state.state === 'ok' && typeof state.marker.plan === 'string' ? state.marker.plan : null
  const verdict = rules.checkToolCall({ toolName, toolInput, projectDir, plan, isSubagent })
  if (verdict.blocked) deny(verdict.kind, verdict.reason)
  allow()
} catch (err) {
  internalError(err)
}

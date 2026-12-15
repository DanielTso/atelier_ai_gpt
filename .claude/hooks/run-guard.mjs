// PreToolUse hook: while a phase run is active, block owner stop points,
// secret reads, ask-first edits and changes to the run's own controls.
//
// Exit codes: 0 allows the call (nothing printed); 2 blocks it (the reason on
// stderr is shown to the model). No other exit code is ever used.
//
// Malformed INPUT (empty, not JSON, not a tool call) is ignored: exit 0.
// An internal ERROR while a run may be active fails closed: the call is
// blocked (kind harness), except the main session's exact-form
// run-marker.mjs done/stop/status/clear, so a bug can never strand a run.
// Every project module is loaded with a dynamic import inside a try, because
// a static import that fails exits 1, which Claude Code treats as an allow.
import fs from 'node:fs'
import path from 'node:path'

const GUARDED = ['bash', 'powershell', 'edit', 'write', 'read', 'grep', 'notebookedit', 'multiedit']
// Kept in step with MARKER_REL in lib/marker.mjs; used only when that module
// cannot be loaded, to tell "no run" apart from "cannot tell".
const MARKER_REL_FALLBACK = '.superpowers/sdd/run-phase.json'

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

const isSubagent = Boolean(input.agent_id)
const command = typeof toolInput.command === 'string' ? toolInput.command : null
const isCommandTool = ['bash', 'powershell'].includes(toolName.toLowerCase())

// TEST-ONLY fault injection: RUN_GUARD_TEST_FAIL=marker or =rules makes that
// module's load throw, so the tests can drive the fail-closed path. It can
// only make the guard stricter, never looser.
const testFail = process.env.RUN_GUARD_TEST_FAIL || ''

/** @type {(command: string) => string | null} */
let markerCliVerb = () => null
try {
  ;({ markerCliVerb } = await import('./lib/marker-cli-form.mjs'))
} catch {
  // without it there is no escape hatch; the calls below still fail closed
}

const mainSessionVerb = !isSubagent && isCommandTool && command !== null ? markerCliVerb(command) : null

/** @param {unknown} err */
function internalError(err) {
  if (mainSessionVerb) allow()
  const msg = err instanceof Error ? err.message : String(err)
  deny(
    'harness',
    `A phase run is active and the guard hook failed (${msg.slice(0, 200)}), so this call is blocked to be safe. Only the main session may end a run, with run-marker.mjs done or stop. If the marker file is unreadable, the owner clears it with: node .claude/hooks/run-marker.mjs clear`,
  )
}

let marker
try {
  if (testFail === 'marker') throw new Error('test: marker module failed to load')
  marker = await import('./lib/marker.mjs')
} catch (err) {
  // Cannot read the marker properly: no marker file means no run; anything
  // else is treated as an active run.
  if (!fs.existsSync(path.join(projectDir, ...MARKER_REL_FALLBACK.split('/')))) allow()
  internalError(err)
}

let active = false
try {
  active = marker.isRunActive(projectDir)
} catch {
  active = true
}
if (!active) allow()

let rules
try {
  if (testFail === 'rules') throw new Error('test: rules module failed to load')
  rules = await import('./lib/guard-rules.mjs')
} catch (err) {
  internalError(err)
}

try {
  const state = marker.readMarker(projectDir)
  if (state.state === 'corrupt') {
    if (mainSessionVerb === 'clear' || mainSessionVerb === 'status') allow()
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

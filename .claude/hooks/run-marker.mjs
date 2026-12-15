import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { markerPath, readMarker, writeMarker } from './lib/marker.mjs'

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd()

/** @param {string} reason */
function fail(reason) {
  process.stderr.write(`run-marker: ${reason}\n`)
  process.exit(1)
}

/** @param {unknown} marker */
function print(marker) {
  process.stdout.write(JSON.stringify(marker) + '\n')
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function start(planArg, phase) {
  if (!planArg || !phase) fail('usage: start <plan> <phase>')
  const plan = planArg.replace(/\\/g, '/')

  const existing = readMarker(projectDir)
  if (existing.state === 'corrupt') {
    fail('the run marker is corrupt; run "clear" to remove it')
  }
  const running = existing.state === 'ok' && existing.marker.status === 'running'
  if (running) {
    const m = existing.marker
    if (m.plan === plan && m.phase === phase) {
      print(m)
      return
    }
    fail(`a run is already running for plan ${m.plan} phase ${m.phase}`)
  }
  // A scheduled wake-up can outlive its run: never restart an ended phase
  // by accident. A different plan or phase starts and overwrites the marker.
  if (existing.state === 'ok' && existing.marker.plan === plan && existing.marker.phase === phase) {
    fail(
      `phase ${phase} of ${plan} already ended (${existing.marker.status}) — clear the marker to run it again: node .claude/hooks/run-marker.mjs clear`,
    )
  }

  const planFile = path.resolve(projectDir, plan)
  let text
  try {
    text = fs.readFileSync(planFile, 'utf8')
  } catch {
    fail(`plan file not found: ${plan}`)
  }
  const heading = new RegExp(`^## Phase ${escapeRegExp(phase)}\\b`, 'm')
  if (!heading.test(text)) fail(`plan ${plan} has no "## Phase ${phase}" heading`)

  const g = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], {
    cwd: projectDir,
    encoding: 'utf8',
  })
  if (g.error || g.status !== 0) fail('git status failed; a run needs a git repository')
  if (g.stdout.trim() !== '') fail('tracked files have uncommitted changes; commit or revert them first')

  const base = path.posix.basename(plan).replace(/\.md$/i, '')
  const marker = {
    plan,
    phase,
    ledger: `.superpowers/sdd/${base}/progress.md`,
    startedAt: new Date().toISOString(),
    status: 'running',
  }
  writeMarker(projectDir, marker)
  print(marker)
}

function finish(status, reason) {
  const r = readMarker(projectDir)
  if (r.state !== 'ok' || r.marker.status !== 'running') fail('no run is running')
  const marker = { ...r.marker, status }
  if (reason !== undefined) marker.stopReason = reason
  writeMarker(projectDir, marker)
  print(marker)
}

const [cmd, ...args] = process.argv.slice(2)
try {
  switch (cmd) {
    case 'start':
      start(args[0], args[1])
      break
    case 'done':
      finish('done')
      break
    case 'stop':
      finish('stopped', args[0] ?? '')
      break
    case 'status': {
      const r = readMarker(projectDir)
      process.stdout.write((r.state === 'ok' ? JSON.stringify(r.marker) : r.state) + '\n')
      break
    }
    case 'clear': {
      // Clearing a running marker would switch the guard off under a live
      // run; a corrupt, done or stopped marker (or none) is cleared.
      const r = readMarker(projectDir)
      if (r.state === 'ok' && r.marker.status === 'running') {
        fail('a run is active — end it first with: node .claude/hooks/run-marker.mjs stop "<reason>"')
      }
      fs.rmSync(markerPath(projectDir), { force: true })
      break
    }
    default:
      fail('usage: start <plan> <phase> | done | stop "<reason>" | status | clear')
  }
} catch (err) {
  fail(err instanceof Error ? err.message : String(err))
}

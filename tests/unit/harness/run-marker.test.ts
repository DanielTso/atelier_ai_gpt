import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isRunActive,
  markerPath,
  readMarker,
  writeMarker,
} from '../../../.claude/hooks/lib/marker.mjs'

const cliPath = path.resolve(__dirname, '../../../.claude/hooks/run-marker.mjs')
const PLAN = 'docs/plans/p.md'

let dir: string

function git(...args: string[]) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: dir, encoding: 'utf8' },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
}

function cli(...args: string[]) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  })
}

function commitFile(rel: string, content: string) {
  const full = path.join(dir, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
  git('add', rel)
  git('commit', '-m', `add ${rel}`)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-marker-'))
  git('init')
  commitFile(PLAN, '# Plan\n\n## Phase D — x\n\nstuff\n\n## Phase E — y\n')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('run marker CLI', () => {
  it('start-writes-marker', () => {
    const r = cli('start', PLAN, 'D')
    expect(r.status).toBe(0)
    const m = readMarker(dir)
    expect(m.state).toBe('ok')
    if (m.state !== 'ok') return
    expect(m.marker.plan).toBe('docs/plans/p.md')
    expect(m.marker.phase).toBe('D')
    expect(m.marker.status).toBe('running')
    expect(m.marker.ledger).toBe('.superpowers/sdd/p/progress.md')
    expect(JSON.parse(r.stdout).phase).toBe('D')
    expect(Number.isNaN(Date.parse(m.marker.startedAt))).toBe(false)
  })

  it('start-refuses-missing-plan', () => {
    const r = cli('start', 'docs/plans/nope.md', 'D')
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/plan/i)
    expect(readMarker(dir).state).toBe('none')
  })

  it('start-refuses-unknown-phase', () => {
    const r = cli('start', PLAN, 'Z')
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/phase/i)
    expect(readMarker(dir).state).toBe('none')
  })

  it('start-refuses-dirty-tracked-tree', () => {
    fs.writeFileSync(path.join(dir, 'untracked.txt'), 'x')
    expect(cli('start', PLAN, 'D').status).toBe(0)
    cli('clear')
    fs.appendFileSync(path.join(dir, PLAN), 'more\n')
    const r = cli('start', PLAN, 'D')
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/uncommitted/i)
    expect(readMarker(dir).state).toBe('none')
  })

  it('start-same-run-is-a-resume', () => {
    expect(cli('start', PLAN, 'D').status).toBe(0)
    const first = readMarker(dir)
    fs.appendFileSync(path.join(dir, PLAN), 'dirty\n')
    const r = cli('start', PLAN, 'D')
    expect(r.status).toBe(0)
    const second = readMarker(dir)
    expect(first.state === 'ok' && second.state === 'ok').toBe(true)
    if (first.state === 'ok' && second.state === 'ok') {
      expect(second.marker.startedAt).toBe(first.marker.startedAt)
    }
  })

  it('start-refuses-a-different-run', () => {
    expect(cli('start', PLAN, 'D').status).toBe(0)
    const r = cli('start', PLAN, 'E')
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/running/i)
    const m = readMarker(dir)
    expect(m.state === 'ok' && m.marker.phase).toBe('D')
  })

  it('done-and-stop', () => {
    expect(cli('done').status).toBe(1)
    expect(cli('start', PLAN, 'D').status).toBe(0)
    expect(cli('done').status).toBe(0)
    let m = readMarker(dir)
    expect(m.state === 'ok' && m.marker.status).toBe('done')
    expect(cli('stop', 'late').status).toBe(1)

    expect(cli('start', PLAN, 'D').status).toBe(0)
    expect(cli('stop', 'gate failed').status).toBe(0)
    m = readMarker(dir)
    expect(m.state).toBe('ok')
    if (m.state === 'ok') {
      expect(m.marker.status).toBe('stopped')
      expect(m.marker.stopReason).toBe('gate failed')
    }
  })

  it('corrupt-marker', () => {
    const p = markerPath(dir)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, '{"plan":')
    expect(readMarker(dir).state).toBe('corrupt')
    expect(isRunActive(dir)).toBe(true)
    expect(cli('status').stdout.trim()).toBe('corrupt')
    expect(cli('start', PLAN, 'D').status).toBe(1)
    expect(cli('clear').status).toBe(0)
    expect(fs.existsSync(p)).toBe(false)
    expect(cli('status').stdout.trim()).toBe('none')
  })

  it('atomic-write', () => {
    writeMarker(dir, {
      plan: PLAN,
      phase: 'D',
      ledger: '.superpowers/sdd/p/progress.md',
      startedAt: new Date().toISOString(),
      status: 'running',
    })
    const files = fs.readdirSync(path.dirname(markerPath(dir)))
    expect(files).toEqual(['run-phase.json'])
    expect(() => JSON.parse(fs.readFileSync(markerPath(dir), 'utf8'))).not.toThrow()
    expect(isRunActive(dir)).toBe(true)
  })
})

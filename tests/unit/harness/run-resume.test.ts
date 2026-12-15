import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markerPath, writeMarker } from '../../../.claude/hooks/lib/marker.mjs'

const hookPath = path.resolve(__dirname, '../../../.claude/hooks/run-resume.mjs')

let dir: string

function run() {
  return spawnSync(process.execPath, [hookPath], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  })
}

function setMarker(status: 'running' | 'done' | 'stopped') {
  writeMarker(dir, {
    plan: 'docs/plans/p.md',
    phase: 'D',
    ledger: '.superpowers/sdd/p/progress.md',
    startedAt: new Date().toISOString(),
    status,
  })
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-resume-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('run-resume hook', () => {
  it('running-run-is-announced', () => {
    setMarker('running')
    const r = run()
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(
      'A phase run is unfinished: plan docs/plans/p.md, phase D, ledger .superpowers/sdd/p/progress.md. Read the ledger first, then resume it with: /loop /run-phase docs/plans/p.md D\n',
    )
    expect(r.stdout.startsWith('{')).toBe(false)
  })

  it('corrupt-marker-reported', () => {
    fs.mkdirSync(path.dirname(markerPath(dir)), { recursive: true })
    fs.writeFileSync(markerPath(dir), '{not json')
    const r = run()
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(
      'The phase-run marker (.superpowers/sdd/run-phase.json) is unreadable, so the run guard is blocking tool calls. Tell the owner; they clear it with: node .claude/hooks/run-marker.mjs clear\n',
    )
  })

  it('silent-otherwise', () => {
    let r = run()
    expect([r.status, r.stdout]).toEqual([0, ''])
    for (const status of ['done', 'stopped'] as const) {
      setMarker(status)
      r = run()
      expect([r.status, r.stdout]).toEqual([0, ''])
    }
  })
})

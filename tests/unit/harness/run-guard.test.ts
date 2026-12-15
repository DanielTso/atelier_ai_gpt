import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markerPath, writeMarker } from '../../../.claude/hooks/lib/marker.mjs'

const hookPath = path.resolve(__dirname, '../../../.claude/hooks/run-guard.mjs')

let dir: string

function hook(stdin: string | object) {
  const input = typeof stdin === 'string' ? stdin : JSON.stringify(stdin)
  return spawnSync(process.execPath, [hookPath], {
    cwd: dir,
    input,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  })
}

function bash(command: string, extra: Record<string, unknown> = {}) {
  return hook({
    session_id: 's',
    cwd: dir,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    ...extra,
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-guard-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('run guard hook', () => {
  it('inactive-run-allows-everything', () => {
    let r = bash('git push')
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    expect(r.stdout).toBe('')
    setMarker('done')
    r = bash('git push')
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
  })

  it('active-run-blocks', () => {
    setMarker('running')
    const r = bash('git push')
    expect(r.status).toBe(2)
    expect(r.stderr.startsWith('run-guard: blocked (stop-point):')).toBe(true)
    expect(r.stdout).toBe('')
    const ok = bash('git status')
    expect(ok.status).toBe(0)
    expect(ok.stderr).toBe('')
    expect(ok.stdout).toBe('')
  })

  it('uses the plan from the marker and the agent_id for subagents', () => {
    setMarker('running')
    const plan = hook({
      tool_name: 'Edit',
      tool_input: { file_path: path.join(dir, 'docs', 'plans', 'p.md') },
      cwd: dir,
    })
    expect(plan.status).toBe(2)
    expect(plan.stderr).toContain('run-guard: blocked (ask-first):')
    expect(bash('node .claude/hooks/run-marker.mjs done').status).toBe(0)
    const sub = bash('node .claude/hooks/run-marker.mjs done', { agent_id: 'a1', agent_type: 'x' })
    expect(sub.status).toBe(2)
    expect(sub.stderr).toContain('run-guard: blocked (harness):')
  })

  it('corrupt-marker-fails-closed', () => {
    const p = markerPath(dir)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, '{"plan":')
    const r = bash('git status')
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('run-guard: blocked (harness):')
    expect(r.stderr).toContain('the run marker is unreadable')
    expect(r.stderr).toContain('run-marker.mjs clear')
    const clear = bash('node .claude/hooks/run-marker.mjs clear')
    expect(clear.status).toBe(0)
    expect(clear.stderr).toBe('')
    expect(bash('node .claude/hooks/run-marker.mjs status').status).toBe(0)
    expect(bash('node .claude/hooks/run-marker.mjs clear', { agent_id: 'a1' }).status).toBe(2)
    expect(bash('node .claude/hooks/run-marker.mjs clear && git push').status).toBe(2)
  })

  it('bad-input-is-ignored', () => {
    setMarker('running')
    for (const input of ['', 'not json', { tool_name: 'Glob', tool_input: {} }, '[]', 'null']) {
      const r = hook(input)
      expect(r.status).toBe(0)
      expect(r.stderr).toBe('')
      expect(r.stdout).toBe('')
    }
  })

  it('falls back to cwd from the input when CLAUDE_PROJECT_DIR is unset', () => {
    setMarker('running')
    const env = { ...process.env }
    delete env.CLAUDE_PROJECT_DIR
    const r = spawnSync(process.execPath, [hookPath], {
      cwd: os.tmpdir(),
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: dir }),
      encoding: 'utf8',
      env,
    })
    expect(r.status).toBe(2)
  })
})

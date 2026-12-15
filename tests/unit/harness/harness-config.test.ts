import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const settings = JSON.parse(
  fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'),
)

type Entry = { matcher: string; hooks: Array<Record<string, unknown>> }
const pre: Entry[] = settings.hooks.PreToolUse
const start: Entry[] = settings.hooks.SessionStart
const all = [...pre, ...start].flatMap((e) => e.hooks)

describe('.claude/settings.json hook registration', () => {
  it('registers existing hook files', () => {
    expect(all.length).toBe(2)
    for (const h of all) {
      const args = h.args as string[]
      const file = args[0].replace('${CLAUDE_PROJECT_DIR}', root)
      expect(fs.existsSync(file), file).toBe(true)
    }
  })

  it('uses the exact matchers', () => {
    expect(pre).toHaveLength(1)
    expect(pre[0].matcher).toBe('Bash|PowerShell|Edit|Write|Read|Grep|NotebookEdit')
    expect(start).toHaveLength(1)
    expect(start[0].matcher).toBe('startup|resume|compact')
  })

  it('has no shell field', () => {
    for (const h of all) expect(h).not.toHaveProperty('shell')
  })
})

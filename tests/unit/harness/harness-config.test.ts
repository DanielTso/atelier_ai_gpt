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

function readClaudeFile(rel: string): { frontmatter: Record<string, string>; body: string } {
  const text = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (!m) throw new Error(`no frontmatter in ${rel}`)
  const frontmatter: Record<string, string> = {}
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) frontmatter[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return { frontmatter, body: m[2] }
}

describe('gate skill and subagent definitions', () => {
  const skillPath = '.claude/skills/gate/SKILL.md'
  const runnerPath = '.claude/agents/gate-runner.md'
  const reviewerPath = '.claude/agents/task-reviewer.md'

  it('has the three files', () => {
    for (const rel of [skillPath, runnerPath, reviewerPath]) {
      expect(fs.existsSync(path.join(root, rel)), rel).toBe(true)
    }
  })

  it('names each file and gives it a description', () => {
    const cases: Array<[string, string]> = [
      [skillPath, 'gate'],
      [runnerPath, 'gate-runner'],
      [reviewerPath, 'task-reviewer'],
    ]
    for (const [rel, name] of cases) {
      const { frontmatter } = readClaudeFile(rel)
      expect(frontmatter.name, rel).toBe(name)
      expect(frontmatter.description.length, rel).toBeGreaterThan(0)
    }
  })

  it('gate-runner is sonnet, cannot edit, and preloads the gate skill', () => {
    const { frontmatter } = readClaudeFile(runnerPath)
    expect(frontmatter.model).toBe('sonnet')
    expect(frontmatter.tools).not.toMatch(/Edit|Write/)
    expect(frontmatter.skills).toBe('gate')
  })

  it('task-reviewer is opus with exactly the read-only tools', () => {
    const { frontmatter } = readClaudeFile(reviewerPath)
    expect(frontmatter.model).toBe('opus')
    expect(frontmatter.tools).toBe('Read, Grep, Glob, Bash')
  })

  it('the gate skill carries the gate rules and stays model-invocable', () => {
    const { frontmatter, body } = readClaudeFile(skillPath)
    expect(frontmatter).not.toHaveProperty('disable-model-invocation')
    expect(body).toContain('--maxWorkers=4')
    expect(body).toContain('page-message-actions.test.tsx')
    expect(body).toContain('GATE: PASS | PASS (flake) | FAIL')
  })
})

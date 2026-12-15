import { describe, expect, it } from 'vitest'
import { checkToolCall } from '../../../.claude/hooks/lib/guard-rules.mjs'

const PROJECT = 'C:\\dev\\repo'
const PLAN = 'docs/plans/p.md'

function cmd(command: string, isSubagent = false, tool = 'Bash') {
  return checkToolCall({
    toolName: tool,
    toolInput: { command },
    projectDir: PROJECT,
    plan: PLAN,
    isSubagent,
  })
}

function edit(filePath: string, tool = 'Edit', isSubagent = false) {
  const key = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path'
  return checkToolCall({
    toolName: tool,
    toolInput: { [key]: filePath },
    projectDir: PROJECT,
    plan: PLAN,
    isSubagent,
  })
}

function kindOf(r: ReturnType<typeof checkToolCall>) {
  return r.blocked ? r.kind : null
}

describe('guard rules', () => {
  it.each([
    'git push',
    'git push origin master --follow-tags',
    'git push --dry-run',
    'cd x && git push',
    'bash -c "git push"',
    'powershell -Command "git push"',
    'git tag -a v1 -m x',
    'gh pr create --fill',
    'gh release create v1',
    'npx drizzle-kit migrate',
    'drizzle-kit push',
    'vercel',
    'vercel --prod',
    'vercel deploy',
    'vercel env pull',
    'vercel dev',
    'npm run dev',
    'npx next dev',
    'prettier --write src',
    'npx prettier -w .',
  ])('blocks-stop-points: %s', (command) => {
    expect(kindOf(cmd(command))).toBe('stop-point')
  })

  it.each([
    'git status',
    'git commit -m "fix: x"',
    'git log --oneline',
    'gh pr view 3',
    'gh release view v1',
    'gh run list',
    'npx drizzle-kit generate',
    'vercel ls',
    'vercel inspect https://x',
    'npm run build',
    'npm run typecheck',
    'npx vitest run',
    'npx prettier --check .',
    'git diff -- docs/specs',
    'cat docs/MODEL_ROUTING.md',
  ])('allows-near-misses: %s', (command) => {
    expect(cmd(command)).toEqual({ blocked: false })
  })

  it('blocks-secrets', () => {
    for (const c of [
      'cat .env.local',
      'node --env-file=.env.local x.js',
      'grep KEY .env.production.local',
    ]) {
      expect(kindOf(cmd(c))).toBe('secret')
    }
    expect(
      kindOf(
        checkToolCall({
          toolName: 'Read',
          toolInput: { file_path: 'C:\\dev\\repo\\.env.local' },
          projectDir: PROJECT,
          plan: PLAN,
          isSubagent: false,
        }),
      ),
    ).toBe('secret')
    expect(
      kindOf(
        checkToolCall({
          toolName: 'Grep',
          toolInput: { pattern: 'KEY', path: '.env.local' },
          projectDir: PROJECT,
          plan: PLAN,
          isSubagent: false,
        }),
      ),
    ).toBe('secret')
    expect(
      checkToolCall({
        toolName: 'Read',
        toolInput: { file_path: 'C:\\dev\\repo\\.env.example' },
        projectDir: PROJECT,
        plan: PLAN,
        isSubagent: false,
      }),
    ).toEqual({ blocked: false })
    expect(
      checkToolCall({
        toolName: 'Grep',
        toolInput: { pattern: '.env.local', path: 'docs' },
        projectDir: PROJECT,
        plan: PLAN,
        isSubagent: false,
      }),
    ).toEqual({ blocked: false })
  })

  it('blocks-ask-first-edits', () => {
    expect(kindOf(edit('docs/MODEL_ROUTING.md'))).toBe('ask-first')
    expect(kindOf(edit('docs/specs/new.md', 'Write'))).toBe('ask-first')
    expect(kindOf(edit('.claude/skills/clerk/SKILL.md'))).toBe('ask-first')
    expect(kindOf(edit('docs/plans/p.md'))).toBe('ask-first')
    for (const c of [
      'git mv docs/specs/a.md docs/archive/specs/a.md',
      'rm docs/specs/a.md',
      'sed -i s/a/b/ docs/MODEL_ROUTING.md',
      'echo x > docs/specs/a.md',
      'Move-Item docs/specs/a.md docs/archive/',
    ]) {
      expect(kindOf(cmd(c)), c).toBe('ask-first')
    }
    expect(edit('.claude/skills/gate/SKILL.md')).toEqual({ blocked: false })
    expect(edit('docs/plans/other.md')).toEqual({ blocked: false })
    expect(edit('docs/architecture/data-flow.md')).toEqual({ blocked: false })
  })

  it('path-forms', () => {
    expect(kindOf(edit('C:\\dev\\repo\\docs\\specs\\x.md'))).toBe('ask-first')
    expect(kindOf(edit('c:/dev/repo/docs/specs/x.md'))).toBe('ask-first')
    expect(kindOf(edit('docs/specs/x.md'))).toBe('ask-first')
    expect(edit('C:\\other\\docs\\specs\\x.md')).toEqual({ blocked: false })
  })

  it('self-protection', () => {
    expect(kindOf(edit('.superpowers/sdd/run-phase.json', 'Write'))).toBe('harness')
    expect(kindOf(cmd('rm .superpowers/sdd/run-phase.json'))).toBe('harness')
    expect(kindOf(cmd('node .claude/hooks/run-marker.mjs done', true))).toBe('harness')
    expect(kindOf(edit('.claude/hooks/run-guard.mjs'))).toBe('harness')
    expect(kindOf(edit('.claude/settings.json'))).toBe('harness')
    expect(cmd('node .claude/hooks/run-marker.mjs done', false)).toEqual({ blocked: false })
    expect(kindOf(cmd('node .claude/hooks/run-marker.mjs status', true))).toBe('harness')
  })

  it('reason-says-how-to-proceed', () => {
    const push = cmd('git commit -m "docs: never git push"')
    expect(push.blocked).toBe(true)
    if (push.blocked) {
      expect(push.kind).toBe('stop-point')
      expect(push.reason).toContain('reword the command')
      expect(push.reason).toContain('(git push)')
    }
    const env = cmd('grep -rn ".env.local" docs')
    expect(env.blocked).toBe(true)
    if (env.blocked) {
      expect(env.kind).toBe('secret')
      expect(env.reason).toContain('use the Grep tool')
    }
  })

  // Extra cases from the self-review: phrasings an agent might use to reach a
  // blocked action, and look-alikes that must stay allowed.
  it.each([
    'git  push',
    'GIT PUSH',
    'git -C ../repo push',
    'git -c core.askPass=x push origin',
    'git --no-pager push',
    'git.exe push',
    '"git" push',
    'cmd /c git push',
    'bash -lc "git push"',
    'pwsh -c "git push"',
    'git status; git push',
    'git status | git push',
    'git status\ngit push',
    'git tag',
    'gh pr merge 3 --squash',
    'gh pr -R owner/repo create',
    'gh release upload v1 x.zip',
    'gh release edit v1',
    'gh release delete v1',
    './node_modules/.bin/drizzle-kit migrate',
    'npx drizzle-kit@latest push --force',
    'npx vercel',
    'npx vercel@latest deploy',
    'vercel.cmd deploy',
    'node_modules/.bin/vercel --prod',
    'vercel ls; vercel deploy',
    'vercel ls && vercel',
    'vercel\nls',
    'vercel "ls"; vercel redeploy x',
    'vercel --token x ls',
    'vercel promote x',
    'vc deploy',
    'npx vc --prod',
    'npx --yes vercel deploy',
    'git -C "my dir" push',
    'git --git-dir=.git push',
    'git\tpush',
    'iex "git push"',
    'npx drizzle-kit   MIGRATE',
    'NPM RUN DEV',
    'npx prettier --write=true .',
    'npm.cmd run dev',
    'npm --silent run dev',
    'pnpm dev',
    'yarn dev',
    'npm run-script dev',
    'node node_modules/next/dist/bin/next dev',
    'npx next --turbo dev',
    'npx prettier src --write',
    'prettier --check . && prettier --write .',
    'powershell -EncodedCommand ZwBpAHQAIABwAHUAcwBoAA==',
    'pwsh -enc ZwBpAHQAIABwAHUAcwBoAA==',
  ])('evasion is still a stop point: %s', (command) => {
    expect(kindOf(cmd(command))).toBe('stop-point')
  })

  it('PowerShell commands are matched the same way', () => {
    expect(kindOf(cmd('git push', false, 'PowerShell'))).toBe('stop-point')
    expect(kindOf(cmd('Get-Content .env.local', false, 'PowerShell'))).toBe('secret')
  })

  it.each([
    'git commit -m "feat: add tag support"',
    'git log --grep=push',
    'cat .vercel/project.json',
    'cat vercel.json',
    'npm i @vercel/functions',
    'cat docs/vercel/notes.md',
    'npm run lint',
    'npm test',
    'git stash list',
    'npx prettier --check src/x.ts',
    'node .claude/hooks/run-marker.mjs status',
    'node .claude/hooks/run-marker.mjs clear',
    'node .claude\\hooks\\run-marker.mjs done',
    'node .claude/hooks/run-marker.mjs done 2>&1',
    'vc ls',
    'git pushx',
    'node .claude/hooks/run-marker.mjs stop "the gate needs git push and rm of docs/specs/a.md"',
    "node .claude/hooks/run-marker.mjs stop 'vercel deploy is required > now'",
    'cat .env.example',
  ])('main-session look-alikes stay allowed: %s', (command) => {
    expect(cmd(command)).toEqual({ blocked: false })
  })

  it('a stop reason that can expand or chain is not exempt', () => {
    expect(kindOf(cmd('node .claude/hooks/run-marker.mjs stop "x" && git push'))).toBe('stop-point')
    expect(kindOf(cmd('node .claude/hooks/run-marker.mjs stop "$(git push)"'))).toBe('stop-point')
    expect(kindOf(cmd('node .claude/hooks/run-marker.mjs status; git push'))).toBe('stop-point')
    expect(kindOf(cmd('node .claude/hooks/run-marker.mjs stop "git push"', true))).toBe('harness')
  })

  it('secret evasions', () => {
    for (const c of [
      'type .env.local',
      'cat ./.env.LOCAL',
      'cat .env.development.local',
      'cat .env*',
      'cat .env.l?cal',
      'node --env-file .env x.js',
    ]) {
      expect(kindOf(cmd(c)), c).toBe('secret')
    }
    expect(
      kindOf(
        checkToolCall({
          toolName: 'Grep',
          toolInput: { pattern: 'KEY', glob: '.env*' },
          projectDir: PROJECT,
          plan: PLAN,
          isSubagent: false,
        }),
      ),
    ).toBe('secret')
    expect(
      kindOf(
        checkToolCall({
          toolName: 'Read',
          toolInput: { file_path: 'C:/dev/repo/docs/../.env.production.local' },
          projectDir: PROJECT,
          plan: PLAN,
          isSubagent: false,
        }),
      ),
    ).toBe('secret')
  })

  it('ask-first evasions', () => {
    for (const p of [
      'docs/x/../specs/a.md',
      'C:\\dev\\repo\\docs/specs\\a.md',
      'C:\\DEV\\REPO\\DOCS\\SPECS\\A.MD',
      './docs/MODEL_ROUTING.md',
      'docs\\model_routing.md',
      'docs/specs./a.md',
      'docs/MODEL_ROUTING.md::$DATA',
      '/c/dev/repo/docs/specs/a.md',
      'C:\\elsewhere\\.claude\\skills\\x\\SKILL.md',
      'C:\\dev\\repo\\.claude\\skills\\gate\\..\\clerk\\skill.md',
      'docs\\plans\\P.md',
    ]) {
      expect(kindOf(edit(p)), p).toBe('ask-first')
    }
    expect(kindOf(edit('docs/specs/a.ipynb', 'NotebookEdit'))).toBe('ask-first')
    for (const c of [
      'git rm -r docs/specs',
      'Remove-Item docs\\specs\\a.md',
      'Set-Content -Path docs\\MODEL_ROUTING.md -Value x',
      'echo x | tee -a docs/specs/a.md',
      'git checkout -- docs/specs/a.md',
      'git restore docs/MODEL_ROUTING.md',
      'cp x.md docs/specs/a.md',
      'echo x >> docs/specs/a.md',
      'del docs\\specs\\a.md',
      'sed -i s/a/b/ docs/plans/p.md',
      'echo x > .claude/skills/clerk/SKILL.md',
    ]) {
      expect(kindOf(cmd(c)), c).toBe('ask-first')
    }
    expect(cmd('echo x > .claude/skills/run-phase/SKILL.md')).toEqual({ blocked: false })
    expect(kindOf(cmd('echo x > .claude/skills/run-phase/../clerk/SKILL.md'))).toBe('ask-first')
    expect(edit('.claude/skills/run-phase/refs/SKILL.md')).toEqual({ blocked: false })
    expect(cmd('cat docs/specs/a.md')).toEqual({ blocked: false })
  })

  it('harness evasions', () => {
    expect(kindOf(edit('.claude\\hooks\\lib\\guard-rules.mjs', 'Write'))).toBe('harness')
    expect(kindOf(edit('C:\\dev\\repo\\.claude\\settings.local.json'))).toBe('harness')
    expect(kindOf(edit('.claude/hooks/x.ipynb', 'NotebookEdit'))).toBe('harness')
    expect(kindOf(edit('.superpowers\\sdd\\RUN-PHASE.json', 'Read'))).toBe('harness')
    expect(kindOf(cmd('Remove-Item .superpowers\\sdd\\run-phase.json'))).toBe('harness')
    expect(kindOf(cmd('rm .claude/settings.json'))).toBe('harness')
    expect(kindOf(cmd('echo {} > .claude\\settings.local.json'))).toBe('harness')
    expect(kindOf(cmd('sed -i s/a/b/ .claude/hooks/run-guard.mjs'))).toBe('harness')
    expect(kindOf(cmd('node C:\\dev\\repo\\.claude\\hooks\\run-marker.mjs clear', true))).toBe(
      'harness',
    )
    expect(cmd('cat .claude/settings.json')).toEqual({ blocked: false })
  })

  it('reasons carry the matched thing and exact text', () => {
    expect(cmd('git push')).toEqual({
      blocked: true,
      kind: 'stop-point',
      reason:
        'A phase run is active and this is an owner stop point (git push). Do not retry it or work around it. If it only appears inside a message or a search string, reword the command. If the phase cannot finish without it, end the run with: node .claude/hooks/run-marker.mjs stop "<reason>" Write ledger lines with the Edit or Write tool, not a shell command.',
    })
    expect(cmd('cat .env.local')).toEqual({
      blocked: true,
      kind: 'secret',
      reason:
        'A phase run is active: .env.local holds production credentials and must not be read, printed or passed to a command. To search other files for that text, use the Grep tool on a path that is not the env file. Write ledger lines with the Edit or Write tool, not a shell command.',
    })
    expect(edit('docs/specs/x.md')).toEqual({
      blocked: true,
      kind: 'ask-first',
      reason:
        'A phase run is active and this is an ask-first edit (docs/specs/x.md). Do not make it. Add a line "Parked: <task> — <the exact edit needed> — <why>" to the run\'s ledger with the Edit or Write tool (not a shell command) and continue with the rest of the task.',
    })
    expect(edit('.claude/settings.json')).toEqual({
      blocked: true,
      kind: 'harness',
      reason:
        'A phase run is active and this would change the run\'s own controls (.claude/settings.json). Only the main session may end a run, with run-marker.mjs done or stop. If the marker file is unreadable, the owner clears it with: node .claude/hooks/run-marker.mjs clear',
    })
  })

  it('ledger-lines-go-through-edit', () => {
    const text =
      'Parked: T2 — add a link to docs/MODEL_ROUTING.md — ask-first\nneeds git push\nreads .env.local\n'
    for (const isSubagent of [false, true]) {
      expect(
        checkToolCall({
          toolName: 'Edit',
          toolInput: {
            file_path: '.superpowers/sdd/p/progress.md',
            old_string: 'x',
            new_string: text,
          },
          projectDir: PROJECT,
          plan: PLAN,
          isSubagent,
        }),
      ).toEqual({ blocked: false })
      expect(
        checkToolCall({
          toolName: 'Write',
          toolInput: { file_path: 'C:\\dev\\repo\\.superpowers\\sdd\\p\\progress.md', content: text },
          projectDir: PROJECT,
          plan: PLAN,
          isSubagent,
        }),
      ).toEqual({ blocked: false })
    }
    const heredoc = cmd(
      "cat >> .superpowers/sdd/x/progress.md <<'EOF'\nParked: T2 — add a link to docs/MODEL_ROUTING.md — ask-first\nEOF",
    )
    expect(heredoc.blocked).toBe(true)
    if (heredoc.blocked) {
      expect(heredoc.kind).toBe('ask-first')
      expect(heredoc.reason).toContain('with the Edit or Write tool')
    }
    for (const line of ['needs git push', 'reads .env.local']) {
      const r = cmd(`echo "${line}" >> .superpowers/sdd/x/progress.md`)
      expect(r.blocked, line).toBe(true)
      if (r.blocked) expect(r.reason).toContain('with the Edit or Write tool')
    }
  })

  it('marker-directory-is-protected', () => {
    const cases: [string, string][] = [
      ['rm -rf .superpowers', '.superpowers'],
      ['rm -rf .superpowers/sdd', '.superpowers'],
      ['Remove-Item -Recurse -Force .superpowers', '.superpowers'],
      ['git clean -fdx', 'git clean -x'],
      ['git stash -u', 'git stash -u'],
      ['rm -rf .superpowers/sdd/', '.superpowers'],
      ['rm -rf ".superpowers\\sdd"', '.superpowers'],
      ['rm -rf .superpowers/*', '.superpowers'],
      ['rm .superpowers/sdd/run-*', '.superpowers'],
      ['mv .superpowers x', '.superpowers'],
      ['git clean -xdf', 'git clean -x'],
      ['git clean -X', 'git clean -x'],
      ['git -C . clean -f -d -x', 'git clean -x'],
      ['git stash --include-untracked', 'git stash -u'],
      ['git stash push -a', 'git stash -a'],
      ['git stash --all', 'git stash -a'],
      ['git stash -ku', 'git stash -u'],
    ]
    for (const [c, what] of cases) {
      for (const isSubagent of [false, true]) {
        const r = cmd(c, isSubagent)
        expect(kindOf(r), c).toBe('harness')
        if (r.blocked) expect(r.reason).toContain(`(${what})`)
      }
    }
    for (const c of [
      'rm .superpowers/sdd/p/review-abc.diff',
      'git clean -fd',
      'git stash list',
      'ls .superpowers/sdd',
      'git clean -n',
    ]) {
      expect(cmd(c), c).toEqual({ blocked: false })
    }
  })

  it('benign redirects are not writes', () => {
    for (const c of [
      'node .claude/hooks/run-marker.mjs status 2>&1 | cat',
      'cat docs/specs/a.md 2>&1',
      'git diff -- docs/specs 2>/dev/null',
      'cat docs/specs/a.md > /dev/null',
      'cat docs/specs/a.md >&1',
      'cat docs/specs/a.md 1>&2',
      'Get-Content docs\\specs\\a.md > $null',
      'Get-Content docs\\specs\\a.md 2>$null',
      'ls .claude/hooks 2>&1',
    ]) {
      expect(cmd(c), c).toEqual({ blocked: false })
    }
    expect(kindOf(cmd('echo x > docs/specs/a.md'))).toBe('ask-first')
    expect(kindOf(cmd('cat a 2>&1 > docs/specs/b.md'))).toBe('ask-first')
    expect(kindOf(cmd('cat a 2>/dev/null > docs/specs/b.md'))).toBe('ask-first')
    expect(kindOf(cmd('echo x > /dev/nullx docs/specs/b.md'))).toBe('ask-first')
  })

  it('folds a git-bash project dir', () => {
    const r = checkToolCall({
      toolName: 'Edit',
      toolInput: { file_path: 'C:\\dev\\repo\\docs\\specs\\a.md' },
      projectDir: '/c/dev/repo',
      plan: PLAN,
      isSubagent: false,
    })
    expect(kindOf(r)).toBe('ask-first')
    expect(r.blocked && r.reason).toContain('(docs/specs/a.md)')
    expect(
      checkToolCall({
        toolName: 'Edit',
        toolInput: { file_path: 'C:\\other\\docs\\specs\\a.md' },
        projectDir: '/c/dev/repo',
        plan: PLAN,
        isSubagent: false,
      }),
    ).toEqual({ blocked: false })
  })

  it('tools the rules do not mention are never blocked', () => {
    expect(
      checkToolCall({
        toolName: 'Glob',
        toolInput: { pattern: '.env.local' },
        projectDir: PROJECT,
        plan: PLAN,
        isSubagent: true,
      }),
    ).toEqual({ blocked: false })
    expect(
      checkToolCall({
        toolName: 'Bash',
        toolInput: {},
        projectDir: PROJECT,
        plan: null,
        isSubagent: false,
      }),
    ).toEqual({ blocked: false })
  })
})

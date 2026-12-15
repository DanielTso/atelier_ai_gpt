// Pure rules for the phase-run guard (run-guard.mjs). No file, process or
// environment access: the caller passes everything in.
import { markerCliVerb } from './marker-cli-form.mjs'

export { markerCliVerb }
//
// Commands are matched on the raw string, case-insensitively, without parsing
// shell syntax. When a phrasing is ambiguous the rules lean towards blocking:
// a false block costs a reworded command, a false allow can reach production.

/**
 * @typedef {'stop-point' | 'ask-first' | 'secret' | 'harness'} Kind
 * @typedef {{ blocked: false } | { blocked: true, kind: Kind, reason: string }} Verdict
 * @typedef {{
 *   toolName: string, toolInput: Record<string, unknown>, projectDir: string,
 *   plan: string | null, isSubagent: boolean
 * }} ToolCall
 */

const REASONS = {
  'stop-point': (what) =>
    `A phase run is active and this is an owner stop point (${what}). Do not retry it or work around it. If it only appears inside a message or a search string, reword the command. If the phase cannot finish without it: a subagent reports BLOCKED to the controller; the main session ends the run with: node .claude/hooks/run-marker.mjs stop "<reason>" Write ledger lines with the Edit or Write tool, not a shell command.`,
  secret: () =>
    'A phase run is active: .env.local holds production credentials and must not be read, printed or passed to a command, and a recursive shell search would print it. To search file contents use the Grep tool, which skips ignored files such as .env.local. Write ledger lines with the Edit or Write tool, not a shell command.',
  'ask-first': (what) =>
    `A phase run is active and this is an ask-first edit (${what}). Do not make it. If the path only appears inside a message, reword the command. Otherwise add a line "Parked: <task> — <the exact edit needed> — <why>" to the run's ledger with the Edit or Write tool (not a shell command), unless that line is already there, and continue with the rest of the task.`,
  harness: (what) =>
    `A phase run is active and this would change the run's own controls (${what}). Only the main session may end a run, with run-marker.mjs done or stop. If the marker file is unreadable, the owner clears it with: node .claude/hooks/run-marker.mjs clear`,
}

/**
 * @param {Kind} kind
 * @param {string} what
 * @returns {Verdict}
 */
export function block(kind, what) {
  return { blocked: true, kind, reason: REASONS[kind](what) }
}

const ALLOW = /** @type {Verdict} */ ({ blocked: false })
const COMMAND_TOOLS = ['bash', 'powershell']
const EDIT_TOOLS = ['edit', 'write', 'notebookedit', 'multiedit']

// ---------------------------------------------------------------------------
// Paths

/** @param {string} p */
function slashes(p) {
  let s = p.replace(/\\/g, '/')
  s = s.replace(/^\/\/[?.]\//, '')
  return s
}

/**
 * Resolve a path to an absolute, '/'-separated, segment-normalised string.
 * Windows quirks that name the same file are folded: trailing dots and
 * spaces on a segment, and an NTFS stream suffix (`a.md::$DATA`).
 * @param {string} p
 * @param {string} projectDir
 */
function absolute(p, projectDir) {
  // git-bash form /c/dev/x of a drive path, for the project dir itself too
  const gitBash = /^\/([a-z])(\/|$)/i
  const proj = slashes(projectDir).replace(gitBash, '$1:/')
  let s = slashes(p.trim())
  const driveProject = /^[a-z]:/i.test(proj)
  if (driveProject) s = s.replace(gitBash, '$1:/')
  if (/^[a-z]:(?!\/)/i.test(s)) s = s.slice(2)
  const isAbs = /^[a-z]:\//i.test(s) || s.startsWith('/')
  const joined = isAbs ? s : `${proj}/${s}`
  const parts = joined.split('/')
  const out = []
  parts.forEach((raw, i) => {
    if (i === 0 && /^[a-z]:$/i.test(raw)) {
      out.push(raw)
      return
    }
    if (i === 0 && raw === '') {
      out.push('')
      return
    }
    let seg = raw
    const colon = seg.indexOf(':')
    if (colon !== -1) seg = seg.slice(0, colon)
    if (seg !== '.' && seg !== '..') seg = seg.replace(/[. ]+$/, '')
    if (seg === '' || seg === '.') return
    if (seg === '..') {
      if (out.length > 1) out.pop()
      return
    }
    out.push(seg)
  })
  if (out.length === 1) return out[0] + '/'
  return out.join('/')
}

/**
 * @param {string} p
 * @param {string} projectDir
 * @returns {{ abs: string, rel: string | null, shown: string }} abs and rel are
 *   lower-cased for comparison (rel is null outside the project); shown keeps
 *   the caller's case for the block reason
 */
function locate(p, projectDir) {
  const absCased = absolute(p, projectDir)
  const abs = absCased.toLowerCase()
  const proj = absolute(projectDir, projectDir).toLowerCase().replace(/\/$/, '')
  if (abs === proj) return { abs, rel: '', shown: absCased }
  if (abs.startsWith(proj + '/')) {
    return { abs, rel: abs.slice(proj.length + 1), shown: absCased.slice(proj.length + 1) }
  }
  return { abs, rel: null, shown: absCased }
}

// The loop body, the gate and the subagent definitions: the next wake-up
// re-reads them, so nobody may change them while a run is active.
const OWN_CONTROL_DIRS = ['.claude/skills/run-phase', '.claude/skills/gate', '.claude/agents']

/** @param {string} rel lower-case project-relative path */
function isOwnControl(rel) {
  return OWN_CONTROL_DIRS.some((d) => rel === d || rel.startsWith(d + '/'))
}

/** @param {string} rel */
function isEnvLocalPath(rel) {
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  return /^\.env(\..*)?\.local$/.test(base)
}

/**
 * @param {string} abs
 * @param {string | null} rel
 */
function isForeignSkill(abs, rel) {
  const base = abs.slice(abs.lastIndexOf('/') + 1)
  if (base !== 'skill.md') return false
  return !(
    rel !== null &&
    (rel.startsWith('.claude/skills/run-phase/') || rel.startsWith('.claude/skills/gate/'))
  )
}

// ---------------------------------------------------------------------------
// Commands

// Characters that can precede a program name that is its own word.
const PRE = String.raw`(?:^|[^\w.@-])`
const SEG = String.raw`[^;&|\n\r]`

/** @type {{ re: RegExp, what: (m: RegExpExecArray) => string }[]} */
const STOP_POINTS = [
  {
    re: new RegExp(
      PRE +
        String.raw`git(?:\.exe)?["']?(?:\s+(?:-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env)\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=(?:"[^"]*"|'[^']*'|\S+))?)*\s+["']?(push|tag)\b`,
      'i',
    ),
    what: (m) => `git ${m[1].toLowerCase()}`,
  },
  {
    re: new RegExp(PRE + String.raw`gh(?:\.exe)?\s${SEG}*?\bpr\b${SEG}*?\b(create|merge)\b`, 'i'),
    what: (m) => `gh pr ${m[1].toLowerCase()}`,
  },
  {
    re: new RegExp(
      PRE + String.raw`gh(?:\.exe)?\s${SEG}*?\brelease\b${SEG}*?\b(create|edit|delete|upload)\b`,
      'i',
    ),
    what: (m) => `gh release ${m[1].toLowerCase()}`,
  },
  {
    re: new RegExp(PRE + String.raw`drizzle-kit\b${SEG}*?\b(push|migrate)\b`, 'i'),
    what: (m) => `drizzle-kit ${m[1].toLowerCase()}`,
  },
  {
    re: new RegExp(
      PRE + String.raw`(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s${SEG}*?\b(?:run|run-script)\s+["']?dev\b`,
      'i',
    ),
    what: () => 'npm run dev',
  },
  {
    re: new RegExp(PRE + String.raw`(?:pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+["']?dev\b`, 'i'),
    what: () => 'npm run dev',
  },
  {
    re: /(?:^|[\s;&|()"'`/\\])next(?:\.cmd|\.exe)?(?:@\S*)?[ \t]+(?:-\S+[ \t]+)*["']?dev\b/i,
    what: () => 'next dev',
  },
  {
    re: new RegExp(PRE + String.raw`prettier\b${SEG}*?\s(?:--write|-w)(?=$|[\s=;&|"'])`, 'i'),
    what: () => 'prettier --write',
  },
  {
    // An encoded PowerShell command hides its text from every rule here.
    // PowerShell accepts any prefix of -EncodedCommand (-e, -ec, -en, -enc,
    // -encodedcommand); -Encoding (Out-File, Set-Content) is not one.
    re: new RegExp(
      PRE +
        String.raw`(?:powershell|pwsh)(?:\.exe)?\b${SEG}*?\s[-/]e(?:c|n(?:c(?:o(?:d(?:e(?:d\w*)?)?)?)?)?)?(?=$|[\s:])`,
      'i',
    ),
    what: () => 'an encoded PowerShell command',
  },
  {
    // Playwright starts `npm run dev` (playwright.config.ts), which loads
    // .env.local and so the production database.
    re: new RegExp(
      PRE + String.raw`playwright(?:\.cmd|\.exe)?(?:@[^\s;&|]*)?\s${SEG}*?["']?\btest(?=$|[\s;&|"'\`)])`,
      'i',
    ),
    what: () => 'playwright test',
  },
  {
    // the package scripts that run Playwright: test:e2e, test:e2e:ui, test:all
    re: new RegExp(
      PRE +
        String.raw`(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s${SEG}*?["']?\btest:(?:e2e[\w:-]*|all)(?=$|[\s;&|"'\`)])`,
      'i',
    ),
    what: () => 'npm run test:e2e',
  },
]

// `vc` is the Vercel CLI's own short alias
const VERCEL_RE = /(?:^|[\s;&|()"'`/\\])(?:vercel|vc)(?:\.cmd|\.exe|\.ps1)?(?:@[^\s;&|()]*)?(?=$|[\s;&|()"'`])/gi
const VERCEL_SAFE = ['ls', 'list', 'inspect', 'logs', 'whoami', '--version']

/** @param {string} command */
function vercelStopPoint(command) {
  VERCEL_RE.lastIndex = 0
  let m
  while ((m = VERCEL_RE.exec(command))) {
    const rest = command.slice(m.index + m[0].length)
    const arg = /^[ \t]+([^\s;&|()]+)/.exec(rest)
    const first = arg ? arg[1].replace(/^["'`]+|["'`]+$/g, '').toLowerCase() : ''
    if (!VERCEL_SAFE.includes(first)) return first ? `vercel ${first}` : 'vercel'
  }
  return null
}

const SECRET_RES = [
  /\.env(?:\.[\w.-]*)?\.local\b/i,
  /--env-file/i,
  // a glob that can expand to an env file: .env*, .env.l?cal, .env.{a,b}
  /(?:^|[\s/\\"'=])\.env[^\s"'|;&<>]*[*?[{]/i,
  // A recursive shell search reads .env.local and prints its matching lines.
  // grep/egrep/fgrep -r, -R, a cluster such as -rn or -Rin, --recursive,
  // -d recurse; not git grep, which searches tracked files only.
  new RegExp(
    PRE +
      String.raw`(?<!\bgit(?:\.exe)?(?:\s+-[^\s;&|]+)*\s+)[ef]?grep(?:\.exe)?(?=\s)${SEG}*?\s(?:-[a-z\d]*r[a-z\d]*|--[\w-]*recursive|-d\s*recurse|--directories[=\s]+recurse)(?=$|[\s=;&|"'])`,
    'i',
  ),
  // findstr /s searches subdirectories
  new RegExp(PRE + String.raw`findstr(?:\.exe)?(?=\s)${SEG}*?\s[/-][a-z]*s[a-z]*(?=$|[\s:])`, 'i'),
  // ripgrep respects .gitignore unless told not to (-u is case-sensitive: -U
  // is multiline mode)
  new RegExp(
    PRE +
      String.raw`[rR][gG](?:\.exe)?(?=\s)${SEG}*?\s(?:-[a-zA-Z]*u[a-zA-Z]*|--no-ignore[\w-]*|--unrestricted)(?=$|[\s=;&|"'])`,
  ),
]

// Select-String (sls) in a command that also lists files recursively:
// -Recurse anywhere, or -r (or a longer prefix) after gci/ls/dir/Get-ChildItem
const SELECT_STRING_RE = new RegExp(PRE + String.raw`(?:select-string|sls)(?=$|[^\w-])`, 'i')
const PS_RECURSE_RE = new RegExp(
  String.raw`-recurse\b|` +
    PRE +
    String.raw`(?:gci|ls|dir|get-childitem)(?=\s)${SEG}*?\s-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?=$|[\s;&|)])`,
  'i',
)

/** @param {string} command */
function readsSecret(command) {
  if (SECRET_RES.some((re) => re.test(command))) return true
  return SELECT_STRING_RE.test(command) && PS_RECURSE_RE.test(command)
}

// Words that can change a file when they appear in the same command as a
// protected path. Broader than the brief's list (PowerShell aliases, cmd
// built-ins, interpreter file APIs) so the obvious synonyms are covered too.
// Used by both the harness rules and the ask-first rule.
const MUTATING_RES = [
  />/,
  new RegExp(
    PRE +
      String.raw`(?:mv|rm|cp|tee|del|erase|rmdir|rd|ren|rename|move|copy|unlink|truncate|patch|ni|sc|ac|ri|mi|cpi|rni|move-item|remove-item|copy-item|rename-item|set-content|add-content|out-file|new-item|clear-content)(?:\.exe)?(?=$|[^\w.-])`,
    'i',
  ),
  new RegExp(String.raw`\b(?:sed|perl)\b${SEG}*\s(?:-[a-z]*i|--in-place)`, 'i'),
  new RegExp(
    PRE +
      String.raw`git(?:\.exe)?\b${SEG}*?\b(?:checkout|restore|apply|reset|clean|stash|switch|am|cherry-pick|revert|merge|rebase|pull)\b`,
    'i',
  ),
  /\b(?:writefile\w*|appendfile\w*|copyfile\w*|renamesync|rmsync|unlinksync|write_text|write_bytes|writealltext)\b/i,
]

// Redirects that only merge streams or discard output: 2>&1, >&1, 1>&2,
// > /dev/null, 2>/dev/null, > $null, 2>$null. They change no file. An email
// in angle brackets (a commit trailer's <noreply@anthropic.com>) is no
// redirect either.
const BENIGN_REDIRECT_RES = [
  /<[^<>\s]+@[^<>\s]+>/g,
  /\d?>&\d/g,
  /\d?>>?\s*(?:\/dev\/null|\$null)(?![\w/.-])/gi,
]

/** @param {string} command */
function mutates(command) {
  const s = BENIGN_REDIRECT_RES.reduce((acc, re) => acc.replace(re, ' '), command)
  return MUTATING_RES.some((re) => re.test(s))
}

/** @param {string} s */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * @param {string} command
 * @param {string | null} planRel lower-case project-relative plan path
 */
function askFirstTarget(command, planRel) {
  if (/docs[\\/]+specs(?=$|[\\/\s"'`;&|)])/i.test(command)) return 'docs/specs/'
  if (/docs[\\/]+model_routing\.md/i.test(command)) return 'docs/MODEL_ROUTING.md'
  if (planRel) {
    const re = new RegExp(planRel.split('/').map(escapeRe).join('[\\\\/]+'), 'i')
    if (re.test(command)) return planRel
  }
  const skill = /([^\s"'`<>|;&]*)skill\.md\b/gi
  let m
  while ((m = skill.exec(command))) {
    const prefix = m[1].replace(/\\/g, '/').toLowerCase()
    const own = /(?:^|\/)\.claude\/skills\/(?:run-phase|gate)\//.test(prefix) && !prefix.includes('..')
    if (!own) return 'a SKILL.md file'
  }
  return null
}

/** @param {string} command */
function harnessCommandTarget(command) {
  if (/\.claude[\\/]+hooks(?=$|[\\/\s"'`;&|)])/i.test(command)) return '.claude/hooks/'
  const own = /\.claude[\\/]+(skills[\\/]+(?:run-phase|gate)|agents)(?=$|[\\/\s"'`;&|)])/i.exec(command)
  if (own) return `.claude/${own[1].replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()}/`
  const s = /\.claude[\\/]+(settings(?:\.local)?\.json)/i.exec(command)
  if (s) return `.claude/${s[1].toLowerCase()}`
  return null
}

// A mutating command that names the marker's parent directories themselves
// (or a glob directly inside them) can delete the marker and switch the guard
// off. A deeper named path such as .superpowers/sdd/p/progress.md is not this.
const MARKER_DIR_RE =
  /\.superpowers(?:[\\/]+sdd)?(?:[\\/]+(?:[^\s"'`;&|()\\/]*[*?[][^\s"'`;&|()\\/]*)?)?[\\/]*(?=$|[\s"'`;&|)])/i
const GIT_CLEAN_X_RE = new RegExp(
  PRE + String.raw`git(?:\.exe)?\b${SEG}*?\bclean\b${SEG}*?\s-[a-z]*x[a-z]*(?=$|[\s;&|])`,
  'i',
)
const GIT_STASH_UNTRACKED_RE = new RegExp(
  PRE +
    String.raw`git(?:\.exe)?\b${SEG}*?\bstash\b${SEG}*?\s(-[a-z]*[ua][a-z]*|--include-untracked|--all)(?=$|[\s;&|=])`,
  'i',
)

/** @param {string} command */
function markerDirTarget(command) {
  if (GIT_CLEAN_X_RE.test(command)) return 'git clean -x'
  const stash = GIT_STASH_UNTRACKED_RE.exec(command)
  if (stash) return /^(?:--all|-[a-z]*a)/i.test(stash[1]) ? 'git stash -a' : 'git stash -u'
  if (MARKER_DIR_RE.test(command) && mutates(command)) return '.superpowers'
  return null
}

/**
 * @param {string} command
 * @param {ToolCall} call
 * @param {string | null} planRel
 * @returns {Verdict}
 */
function checkCommand(command, call, planRel) {
  // The main session must always be able to end or inspect a run, whatever
  // words its stop reason happens to contain.
  if (!call.isSubagent && markerCliVerb(command)) return ALLOW

  // harness
  if (/run-phase\.json/i.test(command)) return block('harness', 'run-phase.json')
  const markerDir = markerDirTarget(command)
  if (markerDir) return block('harness', markerDir)
  if (call.isSubagent && /run-marker/i.test(command)) {
    return block('harness', 'run-marker.mjs from a subagent')
  }
  if (call.isSubagent && /\.claude[\\/]+hooks/i.test(command)) {
    return block('harness', '.claude/hooks/ from a subagent')
  }
  const harnessTarget = harnessCommandTarget(command)
  if (harnessTarget && mutates(command)) {
    return block('harness', `a command that changes ${harnessTarget}`)
  }

  // secret
  if (readsSecret(command)) return block('secret', '.env.local')

  // stop-point
  for (const rule of STOP_POINTS) {
    const m = rule.re.exec(command)
    if (m) return block('stop-point', rule.what(m))
  }
  const vercel = vercelStopPoint(command)
  if (vercel) return block('stop-point', vercel)

  // ask-first
  const target = askFirstTarget(command, planRel)
  if (target && mutates(command)) return block('ask-first', `a command that changes ${target}`)

  return ALLOW
}

/**
 * @param {ToolCall} call
 * @returns {Verdict}
 */
export function checkToolCall(call) {
  const tool = String(call.toolName || '').toLowerCase()
  const input = call.toolInput && typeof call.toolInput === 'object' ? call.toolInput : {}
  const planRel = call.plan ? locate(call.plan, call.projectDir).rel : null

  if (COMMAND_TOOLS.includes(tool)) {
    return typeof input.command === 'string' ? checkCommand(input.command, call, planRel) : ALLOW
  }

  const isEdit = EDIT_TOOLS.includes(tool)
  const isRead = tool === 'read' || tool === 'grep'
  if (!isEdit && !isRead) return ALLOW

  const key = tool === 'notebookedit' ? 'notebook_path' : tool === 'grep' ? 'path' : 'file_path'
  const raw = input[key]

  if (tool === 'grep' && typeof input.glob === 'string' && /\.env/i.test(input.glob)) {
    if (/local|[*?[{]/i.test(input.glob)) return block('secret', '.env.local')
  }
  if (typeof raw !== 'string' || raw.trim() === '') return ALLOW

  const { abs, rel, shown } = locate(raw, call.projectDir)

  // harness
  if (rel !== null && rel.includes('run-phase.json')) return block('harness', shown)
  if (isEdit && rel !== null) {
    if (rel === '.claude/hooks' || rel.startsWith('.claude/hooks/')) return block('harness', shown)
    if (rel === '.claude/settings.json' || rel === '.claude/settings.local.json') {
      return block('harness', shown)
    }
    if (isOwnControl(rel)) return block('harness', shown)
  }

  // secret
  if (isRead && rel !== null && isEnvLocalPath(rel)) return block('secret', shown)

  // ask-first
  if (isEdit) {
    if (isForeignSkill(abs, rel)) return block('ask-first', shown)
    if (rel !== null) {
      if (rel === 'docs/model_routing.md') return block('ask-first', shown)
      if (rel.startsWith('docs/specs/')) return block('ask-first', shown)
      if (planRel && rel === planRel) return block('ask-first', shown)
    }
  }

  return ALLOW
}

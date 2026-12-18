import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as ts from 'typescript'

// Importing the modules must not open a database connection.
vi.mock('@/db', () => ({ db: {} }))

import * as actions from '@/app/actions'
import * as chatTurnDb from '@/lib/chatTurnDb'
import * as embeddingRows from '@/lib/embeddingRows'
import * as memorySuggestionRows from '@/lib/memorySuggestionRows'
import * as imageRows from '@/lib/image/imageRows'
import * as artifactRows from '@/lib/artifacts/artifactRows'
import * as documentRows from '@/lib/documentRows'

// Every export of the 'use server' actions module is a network endpoint any
// browser can call. These writes are made only by route handlers and server
// modules, so they live in server-only modules instead (the document-ingest
// writes have the same guard in document-ingest-commit.test.ts). The reads that
// only route handlers make moved out the same way: three of them returned raw
// Storage paths to any browser that called them.
describe('the route-only writes and reads are not server actions', () => {
  it.each([
    ['saveMessage', chatTurnDb],
    ['updateChatSummary', chatTurnDb],
    ['saveMessageEmbedding', embeddingRows],
    ['createMemorySuggestions', memorySuggestionRows],
    ['createGeneratedImage', imageRows],
    ['createArtifact', artifactRows],
    ['addArtifactVersion', artifactRows],
    ['deleteArtifact', artifactRows],
    ['getArtifactVersionPaths', artifactRows],
    ['getDocumentById', documentRows],
    ['getProjectDocuments', documentRows],
    ['getDocumentRevisions', documentRows],
    ['getArtifactById', artifactRows],
    ['getChatArtifacts', artifactRows],
    ['getRegenerateTarget', chatTurnDb],
    ['getMessagesForSummarization', chatTurnDb],
    ['getProjectContext', chatTurnDb],
    ['getEmbeddingCount', embeddingRows],
    ['countPendingSuggestions', memorySuggestionRows],
    ['getRecentlyDismissed', memorySuggestionRows],
  ] as const)('%s is not exported from @/app/actions', (name, home) => {
    expect(Object.keys(actions)).not.toContain(name)
    expect(typeof (home as Record<string, unknown>)[name]).toBe('function')
  })

  // No caller anywhere in src/ (dynamic imports included), so they were deleted.
  it.each(['getChats', 'getSettings'])('%s was deleted, not moved', (name) => {
    expect(Object.keys(actions)).not.toContain(name)
  })
})

// The list above is hand-written, and a hand-written list missed deleteArtifact.
// This guard derives the rule from the code instead: an exported action must
// have a browser caller. It parses src/ with the TypeScript compiler, so a new
// route-only export fails here without anyone remembering to add it to a list.

const SRC = path.resolve(__dirname, '../../../src').replace(/\\/g, '/')
const ACTIONS_FILE = `${SRC}/app/actions.ts`
const ACTIONS_MODULE = `${SRC}/app/actions`

// Exports with no browser caller that are reads, not writes, and are argued in
// one by one. Empty on purpose: every read an action module exposed to nobody in
// the browser has moved to a server-only module, because an export of a 'use
// server' file is a network endpoint (three of them returned raw Storage paths).
// A WRITE never goes here: a write with no browser caller moves to a server-only
// module. An entry that is no longer flagged fails the stale-entry test below, so
// this list cannot rot.
const ALLOWED_READS: Record<string, string> = {}

function norm(p: string): string {
  return p.replace(/\\/g, '/')
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...walk(full))
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(norm(full))
  }
  return out
}

const FILES = walk(SRC)
const FILE_SET = new Set(FILES)
const rel = (f: string) => f.slice(SRC.length + 1)

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

function resolveModule(spec: string, from: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = `${SRC}/${spec.slice(2)}`
  else if (spec.startsWith('.')) base = norm(path.resolve(path.dirname(from), spec))
  else return null
  for (const c of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base]) {
    if (FILE_SET.has(c)) return c
  }
  return null
}

function resolvesToActions(spec: string, from: string): boolean {
  const target = spec.startsWith('@/') ? `${SRC}/${spec.slice(2)}`
    : spec.startsWith('.') ? norm(path.resolve(path.dirname(from), spec)) : null
  return target === ACTIONS_MODULE
}

function parentSkippingParens(n: ts.Node): ts.Node | undefined {
  let p = n.parent
  while (p && ts.isParenthesizedExpression(p)) p = p.parent
  return p
}

// The names read off a namespace-like binding (`m` in `m.foo`). null when the
// binding is used any other way, because then the names cannot be known.
function accessedNames(ident: string, scope: ts.Node): string[] | null {
  const names = new Set<string>()
  let ok = true
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && n.text === ident) {
      const p = n.parent
      if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isNamespaceImport(p)) && p.name === n) return
      if (ts.isPropertyAccessExpression(p) && p.expression === n) names.add(p.name.text)
      else if (!(ts.isPropertyAccessExpression(p) && p.name === n)) ok = false
    }
    ts.forEachChild(n, visit)
  }
  visit(scope)
  return ok ? [...names] : null
}

function bindingNames(pattern: ts.BindingName): string[] | null {
  if (!ts.isObjectBindingPattern(pattern)) return null
  const names: string[] = []
  for (const el of pattern.elements) {
    if (el.dotDotDotToken || !ts.isIdentifier(el.name) && !el.propertyName) return null
    const n = el.propertyName ?? el.name
    if (!ts.isIdentifier(n)) return null
    names.push(n.text)
  }
  return names
}

// What a dynamic import('@/app/actions') call uses. Handled forms:
//   const { a } = await import(...)      (await import(...)).a
//   const m = await import(...); m.a     import(...).then(({ a }) => ...)
//   import(...).then(m => m.a)
// Anything else returns null and the guard fails loudly.
function dynamicImportNames(call: ts.CallExpression, sf: ts.SourceFile): string[] | null {
  const p = parentSkippingParens(call)
  if (!p) return null
  if (ts.isAwaitExpression(p)) {
    const q = parentSkippingParens(p)
    if (q && ts.isPropertyAccessExpression(q)) return [q.name.text]
    if (q && ts.isVariableDeclaration(q)) {
      if (ts.isIdentifier(q.name)) return accessedNames(q.name.text, sf)
      return bindingNames(q.name)
    }
    return null
  }
  if (ts.isPropertyAccessExpression(p) && p.name.text === 'then') {
    const c = p.parent
    if (!ts.isCallExpression(c) || c.expression !== p) return null
    const cb = c.arguments[0]
    if (!cb || !(ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) return null
    const param = cb.parameters[0]
    if (!param) return []
    if (ts.isIdentifier(param.name)) return accessedNames(param.name.text, cb.body)
    return bindingNames(param.name)
  }
  return null
}

interface FileInfo {
  actionNames: string[] // names this file uses from the actions module
  unparsed: string[] // uses of the actions module the parser could not read
  imports: string[] // resolved src files this file imports (value imports)
}

function scanFile(file: string): FileInfo {
  const sf = parse(file)
  const info: FileInfo = { actionNames: [], unparsed: [], imports: [] }
  const addEdge = (spec: string) => {
    const target = resolveModule(spec, file)
    if (target) info.imports.push(target)
  }
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text
      const clause = n.importClause
      if (resolvesToActions(spec, file)) {
        if (!clause) info.unparsed.push(`${rel(file)}: side-effect import of actions`)
        else if (!clause.isTypeOnly) {
          if (clause.name) info.unparsed.push(`${rel(file)}: default import of actions`)
          const nb = clause.namedBindings
          if (nb && ts.isNamespaceImport(nb)) {
            const names = accessedNames(nb.name.text, sf)
            if (names) info.actionNames.push(...names)
            else info.unparsed.push(`${rel(file)}: namespace import '${nb.name.text}' of actions is used as a whole`)
          } else if (nb) {
            for (const s of nb.elements) if (!s.isTypeOnly) info.actionNames.push((s.propertyName ?? s.name).text)
          }
        }
      } else if (!clause?.isTypeOnly) addEdge(spec)
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text
      if (resolvesToActions(spec, file)) info.unparsed.push(`${rel(file)}: re-export from actions`)
      else if (!n.isTypeOnly) addEdge(spec)
    } else if (ts.isCallExpression(n)) {
      const arg = n.arguments[0]
      const isDynamic = n.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === 'require'
      if ((isDynamic || isRequire) && arg) {
        if (ts.isStringLiteralLike(arg)) {
          if (resolvesToActions(arg.text, file)) {
            const names = isDynamic ? dynamicImportNames(n, sf) : null
            if (names) info.actionNames.push(...names)
            else info.unparsed.push(`${rel(file)}: ${isDynamic ? 'dynamic import' : 'require'} of actions in a form the guard cannot read`)
          } else if (isDynamic) addEdge(arg.text)
        } else if (isDynamic) {
          // import(expr): cannot tell what it loads. Only a problem if it could be actions.
          info.unparsed.push(`${rel(file)}: dynamic import with a non-literal specifier`)
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return info
}

const INFO = new Map<string, FileInfo>(FILES.map(f => [f, scanFile(f)]))

// Client code = what a browser can run. Roots are every file under
// src/components, src/hooks and src/app (except src/app/api and the actions
// module itself); a src/lib module counts as client code only when a root
// reaches it through value imports (never through actions.ts, which is the
// 'use server' boundary). A src/lib module no browser entry reaches (the chat
// route's read_document tool, for one) is server-only. Nothing under
// src/app/api is client code. There is no `import 'server-only'` in this repo,
// so reachability is the rule, not a marker.
function isRoot(file: string): boolean {
  const r = rel(file)
  if (r === 'app/actions.ts' || r.startsWith('app/api/')) return false
  return r.startsWith('components/') || r.startsWith('hooks/') || r.startsWith('app/')
}

const CLIENT = (() => {
  const seen = new Set<string>(FILES.filter(isRoot))
  const queue = [...seen]
  while (queue.length) {
    const f = queue.pop()!
    for (const t of INFO.get(f)!.imports) {
      if (t === ACTIONS_FILE || rel(t).startsWith('app/api/') || seen.has(t)) continue
      seen.add(t)
      queue.push(t)
    }
  }
  return seen
})()

// ── The actions module: exported functions and the intra-file call graph ──

const ACTIONS_SF = parse(ACTIONS_FILE)

function hasExport(n: ts.Node): boolean {
  return ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some(m => m.kind === ts.SyntaxKind.ExportKeyword)
}

const EXPORTED_FUNCTIONS: string[] = []
const UNPARSED_EXPORTS: string[] = []
const TOP_LEVEL = new Map<string, ts.Node>() // every top-level function, exported or not
for (const st of ACTIONS_SF.statements) {
  if (ts.isFunctionDeclaration(st) && st.name) {
    TOP_LEVEL.set(st.name.text, st)
    if (hasExport(st)) EXPORTED_FUNCTIONS.push(st.name.text)
  } else if (ts.isVariableStatement(st)) {
    for (const d of st.declarationList.declarations) {
      const isFn = d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
      if (ts.isIdentifier(d.name) && isFn) {
        TOP_LEVEL.set(d.name.text, d.initializer!)
        if (hasExport(st)) EXPORTED_FUNCTIONS.push(d.name.text)
      } else if (hasExport(st)) UNPARSED_EXPORTS.push(`exported variable that is not a function: ${d.name.getText()}`)
    }
  } else if (ts.isExportDeclaration(st) || ts.isExportAssignment(st)) {
    UNPARSED_EXPORTS.push(st.getText().slice(0, 60))
  } else if (hasExport(st) && !ts.isInterfaceDeclaration(st) && !ts.isTypeAliasDeclaration(st)) {
    UNPARSED_EXPORTS.push(st.getText().slice(0, 60))
  }
}

// name -> top-level functions its body mentions
const CALLS = new Map<string, Set<string>>()
for (const [name, node] of TOP_LEVEL) {
  const refs = new Set<string>()
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && TOP_LEVEL.has(n.text) && n.text !== name &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) refs.add(n.text)
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(node, visit)
  CALLS.set(name, refs)
}

function importersOf(name: string): { file: string; client: boolean }[] {
  const out: { file: string; client: boolean }[] = []
  for (const [file, info] of INFO) {
    if (file !== ACTIONS_FILE && info.actionNames.includes(name)) out.push({ file: rel(file), client: CLIENT.has(file) })
  }
  return out.sort((a, b) => a.file.localeCompare(b.file))
}

// Exports a browser reaches: those with a client importer, plus anything such
// an export calls inside actions.ts (directly or through a private helper).
const REACHED = (() => {
  const seen = new Set<string>()
  const queue = EXPORTED_FUNCTIONS.filter(n => importersOf(n).some(i => i.client))
  while (queue.length) {
    const n = queue.pop()!
    if (seen.has(n)) continue
    seen.add(n)
    for (const c of CALLS.get(n) ?? []) queue.push(c)
  }
  return seen
})()

const FLAGGED = EXPORTED_FUNCTIONS.filter(n => !REACHED.has(n))

describe('every server action has a browser caller (derived from the source)', () => {
  it('reads every export and every importer of the actions module', () => {
    expect(UNPARSED_EXPORTS, 'export forms the guard cannot read').toEqual([])
    const unparsed = [...INFO.values()].flatMap(i => i.unparsed)
    expect(unparsed, 'uses of @/app/actions the guard cannot read').toEqual([])
    // The parsed export list must match what the module really exports.
    const runtime = Object.keys(actions).filter(k => typeof (actions as Record<string, unknown>)[k] === 'function')
    expect([...EXPORTED_FUNCTIONS].sort()).toEqual(runtime.sort())
  })

  it('finds the import forms this repo uses (the parser is not silently blind)', () => {
    // dynamic `import('@/app/actions').then(({ getChatCost }) => ...)`
    expect(importersOf('getChatCost')).toEqual([{ file: 'components/chat/ChatContextMenu.tsx', client: true }])
    // a relative `from "./actions"` import and a multi-line import
    expect(importersOf('getProjects').map(i => i.file)).toContain('app/page.tsx')
    expect(importersOf('getChatMessages').map(i => i.file)).toContain('hooks/useChatPersistence.ts')
    // a route importer is seen, and is not client code
    expect(importersOf('getChatWithContext')).toContainEqual({ file: 'app/api/chat/route.ts', client: false })
  })

  it('classifies client code by reachability from the browser entry points', () => {
    expect(CLIENT.has(`${SRC}/hooks/useChatTitle.ts`)).toBe(true)
    expect(CLIENT.has(`${SRC}/app/api/chat/route.ts`)).toBe(false)
    expect(CLIENT.has(`${SRC}/lib/documents/tool.ts`)).toBe(false)
    expect(CLIENT.has(ACTIONS_FILE)).toBe(false)
    // The server-only row modules import @/db: none may reach the browser bundle.
    for (const m of ['chatTurnDb', 'embeddingRows', 'memorySuggestionRows', 'documentRows', 'documentIngestDb', 'artifacts/artifactRows', 'image/imageRows']) {
      expect(CLIENT.has(`${SRC}/lib/${m}.ts`), `${m} is reachable from client code`).toBe(false)
    }
  })

  it('has no export without a browser caller (the allow-list is empty)', () => {
    const unexplained = FLAGGED.filter(n => !(n in ALLOWED_READS))
    const detail = unexplained.map(n => `${n}: importers = ${JSON.stringify(importersOf(n).map(i => i.file))}`)
    expect(detail, 'a server action nothing in the browser calls: move it to a server-only module').toEqual([])
  })

  it('has no server-only module under src/lib that imports the actions module', () => {
    const offenders = [...INFO].filter(([f, i]) => rel(f).startsWith('lib/') && i.actionNames.length > 0).map(([f]) => rel(f))
    expect(offenders, 'a src/lib module reaching for a server action: move the function to a server-only module').toEqual([])
  })

  it('keeps the allow-list honest', () => {
    for (const [name, reason] of Object.entries(ALLOWED_READS)) {
      expect(reason.length, `${name} needs a reason`).toBeGreaterThan(10)
      expect(FLAGGED, `${name} is allow-listed but no longer flagged: delete the entry`).toContain(name)
    }
  })

  it('prints the importers of every export (audit aid)', () => {
    const table = Object.fromEntries(EXPORTED_FUNCTIONS.map(n => [n, {
      verdict: REACHED.has(n) ? 'browser' : n in ALLOWED_READS ? 'allow-listed read' : 'FLAGGED',
      importers: importersOf(n).map(i => `${i.client ? 'client' : 'server'}:${i.file}`),
    }]))
    console.log(JSON.stringify(table, null, 1))
    expect(Object.keys(table).length).toBeGreaterThan(40)
  })
})

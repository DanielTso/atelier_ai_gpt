import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as ts from 'typescript'

// Any database or Storage access fails loudly. A call that reaches either did
// not stop at the door. Importing the modules must not touch them.
vi.mock('@/db', () => ({
  db: new Proxy({}, { get() { throw new Error('db touched') } }),
}))
vi.mock('@/lib/storage', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>()
  return Object.fromEntries(Object.entries(real).map(([k, v]) => [
    k,
    typeof v === 'function' ? () => { throw new Error('db touched') } : v,
  ]))
})

import * as actions from '@/app/actions'

// Every export of the 'use server' actions module is a network endpoint: a
// browser can call it with any JSON value in any position, whatever the
// TypeScript parameter types say. Each action that takes parameters parses them
// first and throws a fixed 'Invalid arguments' before touching the database or
// Storage. This guard derives the list of actions and their parameter counts
// from the source with the TypeScript compiler, so an action added later without
// a schema fails here without anyone remembering to add it to a list.

const ACTIONS_FILE = path.resolve(__dirname, '../../../src/app/actions.ts')
const sf = ts.createSourceFile(ACTIONS_FILE, fs.readFileSync(ACTIONS_FILE, 'utf8'), ts.ScriptTarget.Latest, true)

function hasExport(n: ts.Node): boolean {
  return ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some(m => m.kind === ts.SyntaxKind.ExportKeyword)
}

// name -> declared parameter count, for every exported function
const EXPORTED = new Map<string, number>()
for (const st of sf.statements) {
  if (ts.isFunctionDeclaration(st) && st.name && hasExport(st)) EXPORTED.set(st.name.text, st.parameters.length)
  else if (ts.isVariableStatement(st) && hasExport(st)) {
    for (const d of st.declarationList.declarations) {
      const init = d.initializer
      if (ts.isIdentifier(d.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) EXPORTED.set(d.name.text, init.parameters.length)
    }
  }
}
const WITH_PARAMS = [...EXPORTED].filter(([, n]) => n > 0)

const JUNK = { junk: true }
const fn = (name: string) => (actions as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]

// A call the app's own client code makes, for every action that takes parameters.
// Used to put junk in ONE position at a time. A new action must be added here: the
// "has a valid call" test below fails until it is.
const VALID: Record<string, unknown[]> = {
  createProject: ['Name'],
  deleteProject: [1],
  updateProjectName: [1, 'Name'],
  updateProjectContext: [1, { memory: 'm', instructions: 'i' }],
  getProjectChatPreviews: [1],
  createChat: [1, 'New Chat'],
  createStandaloneChat: ['New Chat'],
  deleteChat: [1],
  updateChatTitle: [1, 'Title'],
  deleteMessage: [1],
  getChatMessages: [1, 12],
  getAssistantReplyId: [1, 2],
  moveChatToProject: [1, null],
  archiveChat: [1],
  restoreChat: [1],
  getChatWithContext: [1],
  updateChatSystemPrompt: [1, null],
  getMessageCount: [1],
  getSetting: ['display-name'],
  setSetting: ['display-name', 'x'],
  setSettings: [[{ key: 'display-name', value: 'x' }]],
  updateProjectDefaults: [1, { defaultPersonaId: null, defaultModel: null }],
  getProjectDefaults: [1],
  recordPersonaUsage: [{ chatId: 1, personaId: 'default', modelUsed: null }],
  incrementUsageMessageCount: [1],
  getProjectPersonaStats: [1],
  getMonthlyUsageByModel: [3],
  getChatCost: [1],
  getDocumentChunks: [1],
  saveMessageAttachments: [1, 1, [{ filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 }]],
  getChatAttachments: [1],
  refreshSignedUrls: [{ kind: 'attachment', chatId: 1, ids: [1] }],
  getArtifactVersions: [1],
  restoreArtifactVersion: [1, 1],
  getAllArtifacts: [60],
  createBlankArtifact: ['html'],
  getPendingSuggestions: [1],
  acceptSuggestion: [1, 'text'],
  dismissSuggestion: [1],
  getGeneratedImages: [null],
  deleteGeneratedImage: [1],
}

describe('every server action that takes parameters checks them at the door', () => {
  it('reads the exports of the actions module (the parser is not silently blind)', () => {
    const runtime = Object.keys(actions).filter(k => typeof fn(k) === 'function').sort()
    expect([...EXPORTED.keys()].sort()).toEqual(runtime)
    expect(WITH_PARAMS.length).toBeGreaterThan(30)
    expect(EXPORTED.get('getChatMessages')).toBe(2)
    expect(EXPORTED.get('getProjects')).toBe(0)
  })

  it.each(WITH_PARAMS)('%s (%i parameters) rejects junk in every position before any db or Storage access', async (name, count) => {
    const error = await fn(name)(...Array.from({ length: count }, () => JUNK)).then(() => null, (e: unknown) => e)
    expect(error, `${name} did not reject`).toBeInstanceOf(Error)
    // A fixed message: never an echo of the input, never a database error.
    expect((error as Error).message).toBe('Invalid arguments')
  })

  it('has a valid call for every such action, with the declared parameter count or fewer (trailing optionals)', () => {
    expect(WITH_PARAMS.map(([n]) => n).filter(n => !(n in VALID)), 'an action with no entry in VALID').toEqual([])
    expect(Object.keys(VALID).filter(n => !EXPORTED.has(n)), 'a stale VALID entry').toEqual([])
    for (const [name, count] of WITH_PARAMS) expect(VALID[name].length, name).toBeLessThanOrEqual(count)
  })

  // The valid call passes the schema (it then reaches the db and fails there),
  // and junk in any one position, the others valid, does not.
  it.each(WITH_PARAMS)('%s accepts its valid call and rejects junk in each position alone', async (name, count) => {
    const valid = VALID[name]
    const passed = await fn(name)(...valid).then(() => null, (e: unknown) => e)
    // A valid call is stopped only by the mocked db/Storage (or an argument-independent check), never by the door.
    expect((passed as Error | null)?.message).not.toBe('Invalid arguments')
    for (let i = 0; i < count; i++) {
      const args = Array.from({ length: count }, (_, j) => (j < valid.length ? valid[j] : undefined))
      args[i] = JUNK
      const error = await fn(name)(...args).then(() => null, (e: unknown) => e)
      expect((error as Error | null)?.message, `${name} position ${i}`).toBe('Invalid arguments')
    }
  })
})

const touched = 'db touched'
const invalid = 'Invalid arguments'
const rejects = (p: Promise<unknown>) => expect(p).rejects

describe('the edges of the shape guards', () => {
  it.each([
    ['a negative id', -1],
    ['zero', 0],
    ['a float id', 1.5],
    ['a string id', '1'],
    ['a null id', null],
    ['an id past the safe integers', 2 ** 60],
    ['NaN', Number.NaN],
  ])('an id argument rejects %s', async (_label, bad) => {
    for (const name of ['deleteChat', 'deleteProject', 'archiveChat', 'restoreChat', 'getChatWithContext', 'getMessageCount', 'getChatCost', 'deleteMessage', 'getDocumentChunks', 'dismissSuggestion', 'deleteGeneratedImage']) {
      await rejects(fn(name)(bad)).toThrow(invalid)
    }
    await rejects(actions.createChat(bad as never, 'T')).toThrow(invalid)
    await rejects(actions.getAssistantReplyId(1, bad as never)).toThrow(invalid)
    await rejects(actions.restoreArtifactVersion(1, bad as never)).toThrow(invalid)
    await rejects(actions.recordPersonaUsage({ chatId: bad as never, personaId: 'p', modelUsed: null })).toThrow(invalid)
  })

  it('a positive integer id passes the door (and is then stopped by the mocked db)', async () => {
    await rejects(actions.deleteChat(1)).toThrow(touched)
    await rejects(actions.getChatWithContext(2_000_000_000)).toThrow(touched)
  })

  it('moveChatToProject takes null as the project and nowhere else', async () => {
    await rejects(actions.moveChatToProject(1, null)).toThrow(touched)
    await rejects(actions.moveChatToProject(1, 2)).toThrow(touched)
    await rejects(actions.moveChatToProject(null as never, 2)).toThrow(invalid)
    await rejects(actions.moveChatToProject(1, undefined as never)).toThrow(invalid)
    await rejects(actions.moveChatToProject(1, -2)).toThrow(invalid)
  })

  it('getGeneratedImages takes a project id, null (standalone) or nothing (all)', async () => {
    await rejects(actions.getGeneratedImages()).toThrow(touched)
    await rejects(actions.getGeneratedImages(null)).toThrow(touched)
    await rejects(actions.getGeneratedImages(3)).toThrow(touched)
    await rejects(actions.getGeneratedImages('3' as never)).toThrow(invalid)
    await rejects(actions.getGeneratedImages(0)).toThrow(invalid)
  })

  it('updateChatSystemPrompt takes a string or null, never another type, and caps the length', async () => {
    await rejects(actions.updateChatSystemPrompt(1, null)).toThrow(touched)
    await rejects(actions.updateChatSystemPrompt(1, 'prompt')).toThrow(touched)
    await rejects(actions.updateChatSystemPrompt(1, 5 as never)).toThrow(invalid)
    await rejects(actions.updateChatSystemPrompt(1, undefined as never)).toThrow(invalid)
    await rejects(actions.updateChatSystemPrompt(1, 'x'.repeat(1_000_001))).toThrow(invalid)
  })

  it('names and titles: a string is accepted past the truncation point, an absurd or non-string one is not', async () => {
    // createProject / createChat truncate to 200 characters. A longer name still works.
    await rejects(actions.createProject('x'.repeat(5000))).toThrow(touched)
    await rejects(actions.createChat(1, 'x'.repeat(5000))).toThrow(touched)
    await rejects(actions.createStandaloneChat('x'.repeat(5000))).toThrow(touched)
    await rejects(actions.createProject('')).toThrow(touched)
    await rejects(actions.createProject('x'.repeat(10_001))).toThrow(invalid)
    await rejects(actions.createChat(1, 'x'.repeat(10_001))).toThrow(invalid)
    await rejects(actions.updateProjectName(1, 'x'.repeat(10_001))).toThrow(invalid)
    await rejects(actions.updateChatTitle(1, 'x'.repeat(10_001))).toThrow(invalid)
    await rejects(actions.createProject(null as never)).toThrow(invalid)
    await rejects(actions.createProject(undefined as never)).toThrow(invalid)
    await rejects(actions.createProject(5 as never)).toThrow(invalid)
    await rejects(actions.updateChatTitle(1, null as never)).toThrow(invalid)
  })

  it('getChatMessages: the limit is an integer in range, and absent is allowed', async () => {
    await rejects(actions.getChatMessages(1)).toThrow(touched)
    await rejects(actions.getChatMessages(1, 2)).toThrow(touched)
    await rejects(actions.getChatMessages(1, undefined)).toThrow(touched)
    await rejects(actions.getChatMessages(1, 0)).toThrow(invalid)
    await rejects(actions.getChatMessages(1, -1)).toThrow(invalid)
    await rejects(actions.getChatMessages(1, 1.5)).toThrow(invalid)
    await rejects(actions.getChatMessages(1, 5001)).toThrow(invalid)
    await rejects(actions.getChatMessages(1, '12' as never)).toThrow(invalid)
    await rejects(actions.getChatMessages(1, null as never)).toThrow(invalid)
  })

  it('getAllArtifacts: the limit is an integer in range, and absent is allowed', async () => {
    await rejects(actions.getAllArtifacts()).toThrow(touched)
    await rejects(actions.getAllArtifacts(60)).toThrow(touched)
    await rejects(actions.getAllArtifacts(0)).toThrow(invalid)
    await rejects(actions.getAllArtifacts(-5)).toThrow(invalid)
    await rejects(actions.getAllArtifacts(1.5)).toThrow(invalid)
    await rejects(actions.getAllArtifacts(10_000)).toThrow(invalid)
    await rejects(actions.getAllArtifacts('60' as never)).toThrow(invalid)
  })

  it('getMonthlyUsageByModel: any number reaches its own clamp, anything else is stopped at the door', async () => {
    await rejects(actions.getMonthlyUsageByModel()).toThrow(touched)
    for (const n of [3, 0, -5, 999_999, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await rejects(actions.getMonthlyUsageByModel(n)).toThrow(touched)
    }
    await rejects(actions.getMonthlyUsageByModel('3' as never)).toThrow(invalid)
    await rejects(actions.getMonthlyUsageByModel(null as never)).toThrow(invalid)
  })

  it('updateProjectContext: each field is a string, null or absent', async () => {
    await rejects(actions.updateProjectContext(1, {})).toThrow(touched)
    await rejects(actions.updateProjectContext(1, { memory: 'm' })).toThrow(touched)
    await rejects(actions.updateProjectContext(1, { memory: null, instructions: null })).toThrow(touched)
    await rejects(actions.updateProjectContext(1, { memory: undefined })).toThrow(touched)
    await rejects(actions.updateProjectContext(1, { memory: 5 as never })).toThrow(invalid)
    await rejects(actions.updateProjectContext(1, { instructions: ['x'] as never })).toThrow(invalid)
    await rejects(actions.updateProjectContext(1, 'memory' as never)).toThrow(invalid)
    await rejects(actions.updateProjectContext(1, null as never)).toThrow(invalid)
    await rejects(actions.updateProjectContext(1, { memory: 'm', name: 'renamed' } as never)).toThrow(invalid)
    await rejects(actions.updateProjectContext(1, { memory: 'x'.repeat(1_000_001) })).toThrow(invalid)
  })

  it('updateProjectDefaults: each field is a string, null or absent, and no other key is let through', async () => {
    await rejects(actions.updateProjectDefaults(1, {})).toThrow(touched)
    await rejects(actions.updateProjectDefaults(1, { defaultPersonaId: 'general', defaultModel: null })).toThrow(touched)
    await rejects(actions.updateProjectDefaults(1, { defaultPersonaId: 5 as never })).toThrow(invalid)
    await rejects(actions.updateProjectDefaults(1, { defaultModel: {} as never })).toThrow(invalid)
    await rejects(actions.updateProjectDefaults(1, { defaultModel: 'x'.repeat(201) })).toThrow(invalid)
    await rejects(actions.updateProjectDefaults(1, null as never)).toThrow(invalid)
    // The action spreads this object into the project row: a column that is not a default must not ride along.
    await rejects(actions.updateProjectDefaults(1, { defaultModel: null, memory: 'overwritten' } as never)).toThrow(invalid)
  })

  it('recordPersonaUsage: the chat id, a persona id string and a model string or null', async () => {
    await rejects(actions.recordPersonaUsage({ chatId: 1, personaId: 'custom', modelUsed: 'claude-opus-5-5' })).toThrow(touched)
    await rejects(actions.recordPersonaUsage({ chatId: 1, personaId: 5 as never, modelUsed: null })).toThrow(invalid)
    await rejects(actions.recordPersonaUsage({ chatId: 1, personaId: 'p', modelUsed: 5 as never })).toThrow(invalid)
    await rejects(actions.recordPersonaUsage({ chatId: 1, personaId: 'x'.repeat(201), modelUsed: null })).toThrow(invalid)
    await rejects(actions.recordPersonaUsage(null as never)).toThrow(invalid)
  })

  it('settings: the key allow-list and the sensitive-read block still answer for strings, other types stop at the door', async () => {
    await rejects(actions.getSetting('anthropic-api-key')).toThrow('Access denied')
    await rejects(actions.setSetting('not-a-setting', 'x')).toThrow('Unknown setting')
    await rejects(actions.setSettings([{ key: 'display-name', value: 'a' }, { key: 'not-a-setting', value: 'x' }])).toThrow('Unknown setting')
    await rejects(actions.getSetting('x'.repeat(201))).toThrow(invalid)
    await rejects(actions.getSetting(5 as never)).toThrow(invalid)
    await rejects(actions.setSetting('display-name', 5 as never)).toThrow(invalid)
    await rejects(actions.setSetting('display-name', 'x'.repeat(1_000_001))).toThrow(invalid)
    await rejects(actions.setSettings('display-name' as never)).toThrow(invalid)
    await rejects(actions.setSettings([null] as never)).toThrow(invalid)
    await rejects(actions.setSettings([{ key: 'display-name' }] as never)).toThrow(invalid)
    await rejects(actions.setSettings(Array.from({ length: 51 }, () => ({ key: 'display-name', value: 'x' })))).toThrow(invalid)
    await rejects(actions.setSettings([])).toThrow(touched)
  })

  it('saveMessageAttachments type-checks the payload and caps it', async () => {
    const a = { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 }
    // An empty list still returns before any db access, as before.
    await expect(actions.saveMessageAttachments(1, 1, [])).resolves.toEqual([])
    await rejects(actions.saveMessageAttachments(1, 1, [a])).toThrow(touched)
    await rejects(actions.saveMessageAttachments(-1, 1, [a])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1.5, [a])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, 'a' as never)).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [null] as never)).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, filename: 5 as never }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, mediaType: null as never }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, dataUrl: undefined as never }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, fileSize: '3' as never }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, fileSize: -1 }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, fileSize: 1.5 }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, filename: 'x'.repeat(1001) }])).toThrow(invalid)
    await rejects(actions.saveMessageAttachments(1, 1, Array.from({ length: 201 }, () => a))).toThrow(invalid)
    // The decoder's own 20 MB limit still answers 'Attachment too large' for a 25 MB payload: the door's cap is above it.
    // (See attachments-storage.test.ts for that case; here only that the door cap is not below it.)
    await rejects(actions.saveMessageAttachments(1, 1, [{ ...a, dataUrl: 'a'.repeat(30_000_000) }])).toThrow(touched)
  })

  it('refreshSignedUrls: a wrong shape throws, a well-shaped but meaningless request keeps its own answer', async () => {
    // These pass the door and are answered by the function's own checks: an empty list, a float id or
    // more than 100 ids return [] before Storage; a negative chat id or a bogus kind get as far as the
    // (mocked) Storage check.
    await expect(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: [] })).resolves.toEqual([])
    await expect(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: [1.5] })).resolves.toEqual([])
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: -1, ids: [1] })).toThrow(touched)
    await rejects(actions.refreshSignedUrls({ kind: 'bogus', ids: [1] } as never)).toThrow(touched)
    await expect(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: Array.from({ length: 101 }, (_, i) => i + 1) })).resolves.toEqual([])
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: [1] })).toThrow(touched)
    await rejects(actions.refreshSignedUrls({ kind: 'document', projectId: 1, ids: [1] })).toThrow(touched)
    await rejects(actions.refreshSignedUrls(null as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls('attachment' as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1 } as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: 'abc' } as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: '1', ids: [1] } as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: ['1'] } as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls({ kind: 5, ids: [1] } as never)).toThrow(invalid)
    await rejects(actions.refreshSignedUrls({ kind: 'attachment', chatId: 1, ids: Array.from({ length: 10_001 }, (_, i) => i + 1) })).toThrow(invalid)
  })

  it('createBlankArtifact takes only an artifact type', async () => {
    for (const t of ['xlsx', 'docx', 'pdf', 'pptx', 'html', 'code']) await rejects(actions.createBlankArtifact(t as never)).toThrow(touched)
    await rejects(actions.createBlankArtifact('exe' as never)).toThrow(invalid)
    await rejects(actions.createBlankArtifact('' as never)).toThrow(invalid)
    await rejects(actions.createBlankArtifact(null as never)).toThrow(invalid)
  })

  it('acceptSuggestion: the override text is a string or absent', async () => {
    await rejects(actions.acceptSuggestion(1)).toThrow(touched)
    await rejects(actions.acceptSuggestion(1, undefined)).toThrow(touched)
    await rejects(actions.acceptSuggestion(1, 'edited')).toThrow(touched)
    await rejects(actions.acceptSuggestion(1, null as never)).toThrow(invalid)
    await rejects(actions.acceptSuggestion(1, 5 as never)).toThrow(invalid)
    await rejects(actions.acceptSuggestion(1, 'x'.repeat(1_000_001))).toThrow(invalid)
    await rejects(actions.acceptSuggestion('1' as never, 'edited')).toThrow(invalid)
  })

  it('the error never echoes the input', async () => {
    const secret = 'sk-secret-value-123'
    const e = await actions.updateChatTitle(-1, secret).then(() => null, (err: unknown) => err as Error)
    expect(e?.message).toBe(invalid)
    expect(String(e?.stack ?? '')).not.toContain(secret)
  })

  it('zero-parameter actions are left alone', () => {
    for (const [name, count] of EXPORTED) if (count === 0) expect(typeof fn(name)).toBe('function')
    expect([...EXPORTED].filter(([, n]) => n === 0).map(([k]) => k).sort()).toEqual([
      'getAllProjectChats', 'getApiKeyStatus', 'getArchivedChats', 'getProjectFileCounts', 'getProjects', 'getStandaloneChats',
    ])
  })
})

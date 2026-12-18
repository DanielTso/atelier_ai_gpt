import { z } from 'zod'
import { SIGNED_URL_REFRESH_MAX_IDS } from '@/lib/signedUrls'
import type { ArtifactType } from '@/lib/artifacts/types'

// Argument schemas for the exported functions of src/app/actions.ts. Every export
// of a 'use server' file is a network endpoint: a browser can call it with any
// JSON value in any position, whatever the TypeScript parameter types say. Each
// action that takes parameters parses them first (parseArgs) and throws a fixed
// 'Invalid arguments' before any database or Storage access, so nothing inside
// has to re-check a type.
//
// SHAPE guards, not business rules: each schema accepts every call the app's own
// client code makes and rejects a wrong type or an absurd size. Rules that need
// the database (ownership, existence, the settings allow-list, the sensitive-key
// read block, the registry check on a default model) stay in the actions.
// Server-only: nothing client-side imports this module.

/** Parses an action's arguments, in declaration order. Throws a fixed message that never echoes the input. */
export function parseArgs<S extends z.ZodType>(schema: S, args: unknown[]): z.output<S> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) throw new Error('Invalid arguments')
  return parsed.data
}

// ── Caps ──
// Generous hard caps against absurd sizes. The server-action body limit
// (next.config.ts, 10 MB) bounds every request anyway; these keep one field from
// using all of it.

/** A name or title. createProject/createChat truncate to MAX_NAME_LEN (200) in actions.ts: the cap is 50x that, so no call that works today fails. */
const NAME_CAP = 10_000
/** Free text a person writes: a system prompt, project memory or instructions, a setting value, an edited suggestion. */
const TEXT_CAP = 1_000_000
/** A settings key: the longest key the app writes is 'default-system-prompt' (21). */
const KEY_CAP = 200
/** A persona id or a model id. The route shape guard caps a model id at 64; this is the stored value, so wider. */
const ID_STRING_CAP = 200
/** A file name or media type of an attachment. */
const FILENAME_CAP = 1_000
const MEDIA_TYPE_CAP = 200
/** Attachments in one save: a turn's pasted images or generated images. */
const ATTACHMENTS_CAP = 200
/** Characters of one data URL. The decoder in actions.ts refuses more than ~27.9M (20 MB of bytes as base64) with its own message; this is twice that. */
export const DATA_URL_CAP = 56_000_000
/** Settings written in one call: the Settings dialog writes at most 3. */
const SETTINGS_ENTRIES_CAP = 50
/** Ids in one refreshSignedUrls request: 100x the 100 the function itself accepts, so its own [] answer still applies in between. */
const REFRESH_IDS_CAP = SIGNED_URL_REFRESH_MAX_IDS * 100
/** Rows a list action may be asked for. */
const CHAT_MESSAGES_LIMIT_MAX = 5_000
const ARTIFACT_LIST_LIMIT_MAX = 1_000

// ── Building blocks ──

/** A row id: a positive safe integer. */
const id = z.number().int().positive()
const name = z.string().max(NAME_CAP)
const text = z.string().max(TEXT_CAP)
const idString = z.string().max(ID_STRING_CAP)

/** Any JS number, NaN and the infinities included: React's action serialization carries them, and getMonthlyUsageByModel clamps them itself. */
const anyNumber = z.custom<number>(v => typeof v === 'number', 'number')

// ArtifactType, as a runtime list. The check below fails the typecheck when the
// type gains a member this list lacks.
const ARTIFACT_TYPES = ['xlsx', 'docx', 'pdf', 'pptx', 'html', 'code'] as const
const artifactType = z.enum(ARTIFACT_TYPES)
const _artifactTypesCoverTheType: ArtifactType extends (typeof ARTIFACT_TYPES)[number] ? true : never = true
void _artifactTypesCoverTheType

// ── Schemas, one per action that takes parameters (tuples, in declaration order) ──

export const createProjectArgs = z.tuple([name])
export const idArgs = z.tuple([id])
export const updateProjectNameArgs = z.tuple([id, name])
// fields: each key is a string, null or absent (a key present as undefined stays present); any other key is refused.
export const updateProjectContextArgs = z.tuple([id, z.strictObject({
  memory: text.nullable().optional(),
  instructions: text.nullable().optional(),
})])
export const createChatArgs = z.tuple([id, name])
export const createStandaloneChatArgs = z.tuple([name])
export const updateChatTitleArgs = z.tuple([id, name])
export const getChatMessagesArgs = z.tuple([id, z.number().int().min(1).max(CHAT_MESSAGES_LIMIT_MAX).optional()])
export const twoIdsArgs = z.tuple([id, id])
export const moveChatToProjectArgs = z.tuple([id, id.nullable()])
export const updateChatSystemPromptArgs = z.tuple([id, text.nullable()])
export const getSettingArgs = z.tuple([z.string().max(KEY_CAP)])
export const setSettingArgs = z.tuple([z.string().max(KEY_CAP), text])
export const setSettingsArgs = z.tuple([z.array(z.object({ key: z.string().max(KEY_CAP), value: text })).max(SETTINGS_ENTRIES_CAP)])
// defaults: the action spreads this object into the row, so a key that is not a project default is refused, not passed on.
export const updateProjectDefaultsArgs = z.tuple([id, z.strictObject({
  defaultPersonaId: idString.nullable().optional(),
  defaultModel: idString.nullable().optional(),
})])
export const recordPersonaUsageArgs = z.tuple([z.object({
  chatId: id,
  personaId: idString,
  modelUsed: idString.nullable(),
})])
// monthsBack: any number; the function clamps it to 1..24 itself (usage-rollups.test.ts).
export const getMonthlyUsageByModelArgs = z.tuple([anyNumber.optional()])
export const saveMessageAttachmentsArgs = z.tuple([id, id, z.array(z.object({
  filename: z.string().max(FILENAME_CAP),
  mediaType: z.string().max(MEDIA_TYPE_CAP),
  dataUrl: z.string().max(DATA_URL_CAP),
  fileSize: z.number().int().min(0).max(2_147_483_647),
})).max(ATTACHMENTS_CAP)])
// The function keeps its own checks (ids positive, at most SIGNED_URL_REFRESH_MAX_IDS of them,
// a known kind) and answers [] for a request that fails them: this guards only the types and the size.
export const refreshSignedUrlsArgs = z.tuple([z.object({
  kind: z.string().max(32),
  ids: z.array(z.number()).max(REFRESH_IDS_CAP),
  chatId: z.number().optional(),
  projectId: z.number().optional(),
})])
export const restoreArtifactVersionArgs = z.tuple([id, id])
export const getAllArtifactsArgs = z.tuple([z.number().int().min(1).max(ARTIFACT_LIST_LIMIT_MAX).optional()])
export const createBlankArtifactArgs = z.tuple([artifactType])
export const acceptSuggestionArgs = z.tuple([id, text.optional()])
// projectId: a project id, null for standalone images, absent for all.
export const getGeneratedImagesArgs = z.tuple([id.nullable().optional()])

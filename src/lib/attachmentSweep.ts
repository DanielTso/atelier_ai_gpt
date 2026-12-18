// Best-effort sweeps of Storage prefixes that no DB row anchors:
// `attachments/<chatId|compose>/pending/` (uploads awaiting /api/extract, which
// deletes them — unless the extract call never arrives) and, on chat delete,
// `attachments/<chatId>/generated/` (images kept because an artifact embeds them).
// sweepTree removes a whole folder tree, for a project delete (audit X4).
import { isStorageConfigured, listFolder, listObjects, removeObjects } from '@/lib/storage'

// A pending upload is extracted seconds after it lands; one still there after an
// hour was abandoned (tab closed, network drop).
export const PENDING_ATTACHMENT_MAX_AGE_MS = 60 * 60 * 1000

/**
 * Remove the objects directly under `prefix` created more than `olderThanMs` ago
 * (every listed object when `olderThanMs` is 0; otherwise one with no creation
 * time is kept). Resolves to the number removed — 0 on any failure, logged — and
 * never throws. No-op when Storage is not configured.
 */
export async function sweepPrefix(prefix: string, olderThanMs: number, now = Date.now()): Promise<number> {
  if (!isStorageConfigured()) return 0
  const folder = prefix.replace(/\/+$/, '')
  // Never sweep the bucket root.
  if (!folder) return 0
  try {
    const listed = await listObjects(folder)
    const stale = listed.filter(o => {
      // Only objects directly inside the prefix.
      if (!o.name || o.name.includes('/')) return false
      if (olderThanMs === 0) return true
      if (!o.createdAt) return false
      const created = Date.parse(o.createdAt)
      return Number.isFinite(created) && now - created > olderThanMs
    })
    if (stale.length === 0) return 0
    await removeObjects(stale.map(o => `${folder}/${o.name}`))
    return stale.length
  } catch (e) {
    console.warn('[attachments] sweep failed for prefix:', folder, e instanceof Error ? e.message : e)
    return 0
  }
}

// The deepest layout swept is documents/<projectId>/<documentId>/rev<N>/<file>,
// two folders below the root; one more level is allowed as margin.
const MAX_TREE_DEPTH = 3
const REMOVE_BATCH = 1000

// One plain path segment: no separator, not empty, not `.` or `..`.
const isSegment = (name: string) => Boolean(name) && !name.includes('/') && name !== '.' && name !== '..'

/**
 * Remove every object under the folder `prefix`, sub-folders included (up to
 * three levels down), except the paths in `keep`. Each folder is listed with its
 * trailing separator, so `documents/1` can never reach `documents/12/`. A folder
 * that fails to list is skipped and logged; a failed remove is logged. Resolves
 * to the number of objects removed and never throws. No-op when Storage is not
 * configured.
 */
export async function sweepTree(prefix: string, keep: ReadonlySet<string> = new Set()): Promise<number> {
  if (!isStorageConfigured()) return 0
  const root = prefix.replace(/\/+$/, '')
  // Never sweep the bucket root.
  if (!root) return 0
  const paths: string[] = []
  const walk = async (folder: string, depth: number): Promise<void> => {
    let listed: Awaited<ReturnType<typeof listFolder>>
    try {
      listed = await listFolder(`${folder}/`)
    } catch (e) {
      console.warn('[storage] sweep could not list folder:', folder, e instanceof Error ? e.message : e)
      return
    }
    for (const f of listed.files) if (isSegment(f.name)) paths.push(`${folder}/${f.name}`)
    if (depth >= MAX_TREE_DEPTH) return
    for (const sub of listed.folders) if (isSegment(sub)) await walk(`${folder}/${sub}`, depth + 1)
  }
  await walk(root, 0)
  const doomed = paths.filter(p => !keep.has(p))
  let removed = 0
  for (let i = 0; i < doomed.length; i += REMOVE_BATCH) {
    const batch = doomed.slice(i, i + REMOVE_BATCH)
    try {
      await removeObjects(batch)
      removed += batch.length
    } catch (e) {
      console.warn('[storage] sweep failed to remove paths:', batch, e instanceof Error ? e.message : e)
    }
  }
  return removed
}

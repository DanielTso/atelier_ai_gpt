// Server-only DB writes of artifacts and their versions that must NOT be callable
// from the browser (each accepts a Storage path from its caller). Deliberately
// not in the 'use server' actions module (every export there is a network
// endpoint); import it from route handlers and other server modules only (the
// actions module may import it; it must not re-export it).
import { asc, desc, eq } from 'drizzle-orm'
import { db } from '@/db'
import { artifacts, artifactVersions } from '@/db/schema'
import { chatProjectIdAtWrite } from '@/lib/chatProject'
import { signedArtifactUrl } from '@/lib/storage'

export async function createArtifact(data: {
  chatId: number; type: string; title: string; storagePath: string
  status?: string; errorMessage?: string; format?: string | null; content?: string | null
}) {
  // Insert the artifact + seed version 1 atomically (source content kept for
  // preview/edit/regenerate). Returns [row] so existing `[row] = await …` holds.
  // The project is the chat's when the row is written: the chat can be moved
  // while the turn that builds the artifact is still running.
  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(artifacts).values({
      chatId: data.chatId, projectId: chatProjectIdAtWrite(data.chatId), type: data.type, title: data.title,
      storagePath: data.storagePath, status: data.status ?? 'ready', errorMessage: data.errorMessage ?? null,
      format: data.format ?? null, content: data.content ?? null, currentVersion: 1,
    }).returning()
    if (row) {
      await tx.insert(artifactVersions).values({
        artifactId: row.id, version: 1, type: data.type, title: data.title,
        format: data.format ?? null, content: data.content ?? null, storagePath: data.storagePath,
      })
    }
    return row ? [row] : []
  })
}

/**
 * Raw Storage object paths for every version of an artifact (cleanup on delete).
 * Unlike getArtifactVersions (which signs URLs for the UI), this returns the bare
 * paths so the DELETE route can sweep superseded blobs before the version rows
 * cascade away — mirroring the documents revision sweep. Route-only: a browser
 * must not be able to list raw Storage paths.
 */
export async function getArtifactVersionPaths(artifactId: number): Promise<string[]> {
  const rows = await db.select({ storagePath: artifactVersions.storagePath }).from(artifactVersions)
    .where(eq(artifactVersions.artifactId, artifactId))
  return rows.map(r => r.storagePath).filter((p): p is string => Boolean(p))
}

// Route-only: DELETE /api/artifacts sweeps the Storage objects first and then
// calls this. As a server action a browser could delete the row and its
// versions without the sweep, orphaning the files.
export async function deleteArtifact(id: number) {
  return await db.delete(artifacts).where(eq(artifacts.id, id)).returning()
}

// A Postgres unique violation, whether thrown by the driver or wrapped (with
// the driver's error as `cause`) by Drizzle.
function isUniqueViolation(e: unknown): boolean {
  for (let err = e; err && typeof err === 'object'; err = (err as { cause?: unknown }).cause) {
    if ((err as { code?: unknown }).code === '23505') return true
  }
  return false
}

const ARTIFACT_VERSION_ATTEMPTS = 3

/**
 * Append a new artifact version (edit/regenerate) atomically: insert the version
 * row and point the artifact at it (denormalized current fields + bumped version).
 * The new binary is rendered/uploaded by the caller; `storagePath` is its path.
 *
 * Two saves racing can both read version N (audit X10). The unique
 * (artifact_id, version) index (migration 0025) refuses the second N+1, and the
 * losing save is retried as a whole, reading the newest version again, up to
 * three attempts in all; any other error, or a third conflict, is thrown.
 */
export async function addArtifactVersion(artifactId: number, data: {
  type: string; title: string; format: string | null; content: string | null; storagePath: string
}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const [latest] = await tx.select({ v: artifactVersions.version }).from(artifactVersions)
          .where(eq(artifactVersions.artifactId, artifactId))
          .orderBy(desc(artifactVersions.version))
          .limit(1)
        const nextVersion = (latest?.v ?? 0) + 1
        await tx.insert(artifactVersions).values({
          artifactId, version: nextVersion, type: data.type, title: data.title,
          format: data.format, content: data.content, storagePath: data.storagePath,
        })
        await tx.update(artifacts).set({
          type: data.type, title: data.title, format: data.format, content: data.content,
          storagePath: data.storagePath, currentVersion: nextVersion,
        }).where(eq(artifacts.id, artifactId))
        return { version: nextVersion }
      })
    } catch (e) {
      if (attempt >= ARTIFACT_VERSION_ATTEMPTS || !isUniqueViolation(e)) throw e
    }
  }
}

export async function getArtifactById(id: number) {
  const [a] = await db.select().from(artifacts).where(eq(artifacts.id, id))
  return a ?? null
}

// Row → API shape with a signed download URL (best-effort). Uses the generous
// artifact TTL so the link doesn't expire before the user clicks Download.
// HTML downloads go through the same-origin raw route instead: Supabase's storage
// endpoint refuses to serve text/html as HTML, so its signed URLs arrive named .txt.
async function toArtifactSummary(r: typeof artifacts.$inferSelect) {
  return {
    id: r.id, chatId: r.chatId, type: r.type, title: r.title, status: r.status, createdAt: r.createdAt,
    format: r.format, content: r.content, version: r.currentVersion,
    downloadUrl: r.type === 'html' ? `/api/artifacts/${r.id}/raw?download=1` : await signedArtifactUrl(r.storagePath),
  }
}

export async function getChatArtifacts(chatId: number) {
  const rows = await db.select().from(artifacts).where(eq(artifacts.chatId, chatId)).orderBy(asc(artifacts.createdAt))
  return await Promise.all(rows.map(toArtifactSummary))
}

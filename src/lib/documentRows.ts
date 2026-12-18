// Server-only DB reads of documents and their revisions that must NOT be callable
// from the browser (the rows carry the raw Storage path). Deliberately not in the
// 'use server' actions module (every export there is a network endpoint); import
// it from route handlers and other server modules only (the actions module must
// not re-export it). The document writes live in documentIngestDb.ts.
import { desc, eq } from 'drizzle-orm'
import { db } from '@/db'
import { documents, documentRevisions } from '@/db/schema'

export async function getDocumentById(id: number) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id))
  return doc ?? null
}

export async function getProjectDocuments(projectId: number) {
  return await db.select().from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(desc(documents.createdAt))
}

// --- Re-versioning ---

/** Superseded revisions for a document, newest first (for a future history UI). */
export async function getDocumentRevisions(documentId: number) {
  return await db.select().from(documentRevisions)
    .where(eq(documentRevisions.documentId, documentId))
    .orderBy(desc(documentRevisions.revision))
}

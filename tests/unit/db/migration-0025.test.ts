import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite/vector'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { sql } from 'drizzle-orm'

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? (res as T[]))
}

type Journal = { entries: { idx: number; tag: string }[] }

// A fresh database migrated to 0024, i.e. production as it is today.
async function databaseAt0024() {
  const journal = JSON.parse(readFileSync('./drizzle/meta/_journal.json', 'utf-8')) as Journal
  expect(journal.entries.some(e => e.idx === 25)).toBe(true)
  const before = journal.entries.filter(e => e.idx < 25)
  const dir = mkdtempSync(join(tmpdir(), 'mig0025-'))
  mkdirSync(join(dir, 'meta'))
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: before }))
  for (const e of before) copyFileSync(join('./drizzle', `${e.tag}.sql`), join(dir, `${e.tag}.sql`))
  const client = new PGlite({ extensions: { vector, pg_trgm } })
  const db = drizzle({ client })
  await migrate(db, { migrationsFolder: dir })
  return { client, db, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

async function seedBase(db: Awaited<ReturnType<typeof databaseAt0024>>['db']) {
  await db.execute(sql`INSERT INTO projects (id, name) OVERRIDING SYSTEM VALUE VALUES (1, 'P')`)
  await db.execute(sql`INSERT INTO chats (id, project_id, title) OVERRIDING SYSTEM VALUE VALUES (1, 1, 'C')`)
}

// Migration 0025: unique (artifact_id, version) (audit X10), CHECKs on
// documents.status and messages.role (prior audit D4), and the redundant
// idx_chunks_document_id dropped. Production may hold duplicate versions from the
// read-then-write race, so the migration renumbers them before the unique index.
describe('migration 0025 — artifact version uniqueness and status checks', () => {
  it('renumbers duplicate versions, keeping every row, then enforces uniqueness and the CHECKs', async () => {
    const { client, db, cleanup } = await databaseAt0024()
    try {
      await seedBase(db)
      // Artifact 1: the race left two version-2 rows. The artifact points at the
      // later writer's file (a/2b), so that row keeps number 2; the other becomes
      // 4 (after the newest, 3). Artifact 2: healthy, untouched.
      await db.execute(sql`INSERT INTO artifacts (id, chat_id, project_id, type, title, storage_path, current_version) OVERRIDING SYSTEM VALUE VALUES
        (1, 1, 1, 'docx', 'Doc', 'a/2b.docx', 2),
        (2, 1, 1, 'pdf', 'Pdf', 'b/1.pdf', 1)`)
      await db.execute(sql`INSERT INTO artifact_versions (id, artifact_id, version, type, title, storage_path) OVERRIDING SYSTEM VALUE VALUES
        (10, 1, 1, 'docx', 'Doc', 'a/1.docx'),
        (11, 1, 2, 'docx', 'Doc', 'a/2a.docx'),
        (12, 1, 2, 'docx', 'Doc', 'a/2b.docx'),
        (13, 1, 3, 'docx', 'Doc', 'a/3.docx'),
        (20, 2, 1, 'pdf', 'Pdf', 'b/1.pdf')`)
      // Every status and role the app writes.
      await db.execute(sql`INSERT INTO documents (project_id, filename, mime_type, file_size, char_count, status) VALUES
        (1, 'u.pdf', 'application/pdf', 1, 0, 'uploading'), (1, 'p.pdf', 'application/pdf', 1, 0, 'processing'),
        (1, 'r.pdf', 'application/pdf', 1, 0, 'ready'), (1, 'e.pdf', 'application/pdf', 1, 0, 'error')`)
      await db.execute(sql`INSERT INTO messages (chat_id, role, content) VALUES (1, 'user', 'q'), (1, 'assistant', 'a'), (1, 'system', 's')`)

      await migrate(db, { migrationsFolder: './drizzle' })

      const versions = rowsOf<{ id: number; artifact_id: number; version: number }>(await db.execute(
        sql`SELECT id, artifact_id, version FROM artifact_versions ORDER BY id`))
      expect(versions).toEqual([
        { id: 10, artifact_id: 1, version: 1 },
        { id: 11, artifact_id: 1, version: 4 },
        { id: 12, artifact_id: 1, version: 2 },
        { id: 13, artifact_id: 1, version: 3 },
        { id: 20, artifact_id: 2, version: 1 },
      ])
      // The artifact still points at the version whose file it serves.
      const current = rowsOf<{ current_version: number }>(await db.execute(sql`SELECT current_version FROM artifacts WHERE id = 1`))
      expect(current[0].current_version).toBe(2)

      await expect(db.execute(sql`INSERT INTO artifact_versions (artifact_id, version, type, title, storage_path) VALUES (1, 3, 'docx', 'Doc', 'a/dup.docx')`))
        .rejects.toThrow()
      await expect(db.execute(sql`INSERT INTO documents (project_id, filename, mime_type, file_size, char_count, status) VALUES (1, 'x.pdf', 'application/pdf', 1, 0, 'Ready')`))
        .rejects.toThrow()
      await expect(db.execute(sql`INSERT INTO messages (chat_id, role, content) VALUES (1, 'tool', 'x')`))
        .rejects.toThrow()
      // The column default ('processing') still satisfies the CHECK.
      await db.execute(sql`INSERT INTO documents (project_id, filename, mime_type, file_size, char_count) VALUES (1, 'd.pdf', 'application/pdf', 1, 0)`)

      // idx_chunks_document_id is gone; the unique (document_id, chunk_index) index
      // serves document_id lookups, and raw migration 0016's objects are untouched.
      const idx = rowsOf<{ indexname: string }>(await db.execute(
        sql`SELECT indexname FROM pg_indexes WHERE tablename = 'document_chunks' ORDER BY indexname`)).map(r => r.indexname)
      expect(idx).not.toContain('idx_chunks_document_id')
      expect(idx).toEqual(expect.arrayContaining(['uq_chunks_document_chunk', 'idx_chunks_tsv', 'idx_chunks_trgm']))
      const tsv = rowsOf<{ n: number }>(await db.execute(
        sql`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'document_chunks' AND column_name = 'content_tsv'`))
      expect(tsv[0].n).toBe(1)
      await client.close()
    } finally {
      cleanup()
    }
  }, 60_000)

  // Phase E review C2: several duplicated numbers on one artifact. Duplicates are
  // renumbered after the newest version, ordered by version, then id.
  it('renumbers two duplicated versions of one artifact to distinct numbers past its newest', async () => {
    const { client, db, cleanup } = await databaseAt0024()
    try {
      await seedBase(db)
      // Three rows numbered 2 (the artifact serves the third, a/2c) and two numbered
      // 3, below an existing version 5.
      await db.execute(sql`INSERT INTO artifacts (id, chat_id, project_id, type, title, storage_path, current_version) OVERRIDING SYSTEM VALUE VALUES
        (1, 1, 1, 'docx', 'Doc', 'a/2c.docx', 2)`)
      await db.execute(sql`INSERT INTO artifact_versions (id, artifact_id, version, type, title, storage_path) OVERRIDING SYSTEM VALUE VALUES
        (10, 1, 1, 'docx', 'Doc', 'a/1.docx'),
        (11, 1, 2, 'docx', 'Doc', 'a/2a.docx'),
        (12, 1, 2, 'docx', 'Doc', 'a/2b.docx'),
        (13, 1, 2, 'docx', 'Doc', 'a/2c.docx'),
        (14, 1, 3, 'docx', 'Doc', 'a/3a.docx'),
        (15, 1, 3, 'docx', 'Doc', 'a/3b.docx'),
        (16, 1, 5, 'docx', 'Doc', 'a/5.docx')`)

      await migrate(db, { migrationsFolder: './drizzle' })

      const versions = rowsOf<{ id: number; version: number }>(await db.execute(
        sql`SELECT id, version FROM artifact_versions ORDER BY id`))
      expect(versions).toEqual([
        { id: 10, version: 1 },
        { id: 11, version: 6 },
        { id: 12, version: 7 },
        { id: 13, version: 2 },
        { id: 14, version: 3 },
        { id: 15, version: 8 },
        { id: 16, version: 5 },
      ])
      // Every row has its own number, and none took the existing higher version.
      expect(new Set(versions.map(v => v.version)).size).toBe(versions.length)
      expect(versions.filter(v => v.version === 5).map(v => v.id)).toEqual([16])
      // The served row kept its number, so current_version still points at it.
      const current = rowsOf<{ current_version: number; storage_path: string }>(await db.execute(
        sql`SELECT a.current_version, v.storage_path FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id AND v.version = a.current_version WHERE a.id = 1`))
      expect(current).toEqual([{ current_version: 2, storage_path: 'a/2c.docx' }])
      await client.close()
    } finally {
      cleanup()
    }
  }, 60_000)

  it('fails as a whole, changing nothing, when a stored row violates a CHECK', async () => {
    const { client, db, cleanup } = await databaseAt0024()
    try {
      await seedBase(db)
      await db.execute(sql`INSERT INTO artifacts (id, chat_id, project_id, type, title, storage_path) OVERRIDING SYSTEM VALUE VALUES (1, 1, 1, 'docx', 'Doc', 'a/2b.docx')`)
      await db.execute(sql`INSERT INTO artifact_versions (id, artifact_id, version, type, title, storage_path) OVERRIDING SYSTEM VALUE VALUES
        (11, 1, 2, 'docx', 'Doc', 'a/2a.docx'), (12, 1, 2, 'docx', 'Doc', 'a/2b.docx')`)
      await db.execute(sql`INSERT INTO documents (project_id, filename, mime_type, file_size, char_count, status) VALUES (1, 'x.pdf', 'application/pdf', 1, 0, 'Ready')`)

      await expect(migrate(db, { migrationsFolder: './drizzle' })).rejects.toThrow()

      // Rolled back: the duplicates were not renumbered and no 0025 object exists.
      const versions = rowsOf<{ version: number }>(await db.execute(sql`SELECT version FROM artifact_versions ORDER BY id`))
      expect(versions.map(v => v.version)).toEqual([2, 2])
      const idx = rowsOf<{ indexname: string }>(await db.execute(
        sql`SELECT indexname FROM pg_indexes WHERE tablename IN ('artifact_versions', 'document_chunks') ORDER BY indexname`)).map(r => r.indexname)
      expect(idx).toContain('idx_chunks_document_id')
      const applied = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`))
      expect(applied[0].n).toBe(25)
      await client.close()
    } finally {
      cleanup()
    }
  }, 60_000)
})

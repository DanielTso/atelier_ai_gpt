-- Audit X10: addArtifactVersion read the newest version and inserted newest+1, so
-- two saves racing could both write the same version number. The unique index
-- below stops that, but production may already hold such duplicates, and CREATE
-- UNIQUE INDEX would fail on them. Each duplicate is a distinct save (its own
-- content and file), so none is deleted: in this order (one transaction, like
-- every migration run):
--   0. lock artifact_versions against writes,
--   1. per duplicated (artifact_id, version), keep the number on one row (the row
--      whose file the artifact currently serves, else the lowest id) and renumber
--      the others after the artifact's newest version, ordered by version, then id,
--   2. create the unique index.
-- Artifacts without duplicates are not touched, and artifacts.current_version
-- keeps pointing at the row whose file it serves. Prior audit D4: the CHECKs on
-- documents.status and messages.role are validated against every stored row; a
-- row outside the allowed set fails the whole migration (nothing is applied).
-- idx_chunks_document_id is redundant with uq_chunks_document_chunk (0022),
-- whose leading column is document_id.
LOCK TABLE "artifact_versions" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
UPDATE "artifact_versions" v
SET "version" = renumbered."new_version"
FROM (
  SELECT d."id",
    d."max_version" + row_number() OVER (PARTITION BY d."artifact_id" ORDER BY d."version", d."id") AS "new_version"
  FROM (
    SELECT av."id", av."artifact_id", av."version",
      max(av."version") OVER (PARTITION BY av."artifact_id") AS "max_version",
      row_number() OVER (
        PARTITION BY av."artifact_id", av."version"
        ORDER BY (av."storage_path" IS DISTINCT FROM a."storage_path"), av."id"
      ) AS "rn"
    FROM "artifact_versions" av
    JOIN "artifacts" a ON a."id" = av."artifact_id"
  ) d
  WHERE d."rn" > 1
) renumbered
WHERE v."id" = renumbered."id";--> statement-breakpoint
DROP INDEX IF EXISTS "idx_chunks_document_id";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_artifact_versions_artifact_version" ON "artifact_versions" USING btree ("artifact_id","version");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_status_chk" CHECK ("documents"."status" in ('uploading', 'processing', 'ready', 'error'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_role_chk" CHECK ("messages"."role" in ('user', 'assistant', 'system'));

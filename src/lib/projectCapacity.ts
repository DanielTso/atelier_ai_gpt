/** Soft per-project storage cap for the Files capacity bar. Env-overridable.
 *  Server-side only: the browser gets it from GET /api/documents (`capacityBytes`),
 *  because a non-NEXT_PUBLIC variable is never in the client bundle. */
export const PROJECT_CAPACITY_BYTES =
  Number(process.env.PROJECT_CAPACITY_BYTES) || 2 * 1024 * 1024 * 1024 // 2 GB

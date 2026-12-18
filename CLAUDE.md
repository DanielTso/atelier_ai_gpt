# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Model routing for agent work:** subagent dispatches (implementers, reviewers, audit lanes) are routed by stakes × work shape per [docs/MODEL_ROUTING.md](docs/MODEL_ROUTING.md) — Sonnet for mechanical execution, Opus for planning and judgment, Fable only for architecture-from-prose and the final whole-branch review. Always pass `model:` explicitly on a dispatch.

**Start a new session by reading the latest `docs/handoffs/SESSION_HANDOFF_<date>.md`** (currently `docs/handoffs/SESSION_HANDOFF_2026-11-20.md`) — it is the authoritative current-state bootstrap (where the build is, what shipped, live infra, open items). This CLAUDE.md, together with the `docs/architecture/*.md` deep-dives it links to, is the source of truth for *how the code works*; the handoff tracks *where the project is*.

## Build & Development Commands

**Verification gate** (run before tagging/shipping): `npm run typecheck` (0 errors) → `npm run lint` (0 errors; fewer than 20 baseline warnings are fine) → `npm run build` → `npm test`. E2E (`npm run test:e2e`) runs in **CI only** — locally `.env.local` has the access gate ON and `DATABASE_URL` pointed at production Supabase, so live/manual smoke is done against prod, not a local dev server.

**Local code-style conventions (important):**
- **No Prettier config exists — never run `prettier --write`.** The codebase is hand-written **single-quote, no-semicolon**; a Prettier pass reformats whole files to double-quote+semicolon and creates massive spurious diffs. Make minimal, targeted edits that match the surrounding file (note: some older files still use semicolons — match the file you're in).
- **Tailwind v4.1**: the gradient utility is `bg-linear-to-br` (renamed from `bg-gradient-to-*`).
- **Header/CSP verification only works against prod** (`atelier-ai-app.vercel.app`). Vercel **preview** deployments sit behind Vercel Authentication, so `curl -I` of a preview returns Vercel's auth-page headers, not the app's.

## Environment Setup

Copy `.env.example` to `.env.local` and fill it in — it lists every variable with its purpose (providers, Supabase DB + Storage, Tavily web ingestion, embedding knobs, access gate).

**Access gate:** single shared password over the whole app via `src/proxy.ts` (Next 16's renamed middleware convention, runs on Node) (+ `/login`, `/api/auth`, `src/lib/auth.ts`). OFF unless `APP_ACCESS_PASSWORD` is set; signed httpOnly cookie = `HMAC-SHA256(AUTH_SECRET, …)`. Single-user app (no per-user data separation) — full per-user auth (Clerk + `ownerId` scoping) is a deferred, separate project. Full operating guide in [docs/AUTH.md](docs/AUTH.md).

**Storage access model:** bucket is **private**. `SUPABASE_SERVICE_ROLE_KEY` (server-only, never sent to client) creates signed upload tokens and mints signed download URLs. The browser uses `NEXT_PUBLIC_SUPABASE_ANON_KEY` only to `uploadToSignedUrl` — it never has broad storage access.

The three keys (Anthropic, Gemini, Tavily) can also be configured at runtime via the **Settings dialog → API Keys tab** (stored in the `settings` table). DB values take priority over `.env.local`.

**Note:** `.env*.local` files are gitignored. Never commit secrets.

The app uses two AI providers with a clear split — **Claude is the brain, Gemini is the senses**:
- **Anthropic Claude** (cloud, `@ai-sdk/anthropic`): the chat brain. Without an Anthropic key, no Claude chat models appear.
- **Google Gemini** (cloud, `@ai-sdk/google`): image generation (Nano Banana 2), embeddings (RAG), and the internal `gemini-3.5-flash` housekeeping calls (summaries, titles, memory and follow-up suggestions, query rewrite, rerank, vision/PDF extraction). Anthropic has **no embeddings API**, so embeddings always run on Gemini regardless of the chat model. Gemini text models are not user-selectable.

### Database

**Supabase Postgres** via Drizzle on `postgres-js` (`drizzle-orm/postgres-js`). Connection at `src/db/index.ts`: `postgres(DATABASE_URL, { prepare: false, max: 10, idle_timeout: 20, connect_timeout: 10, max_lifetime: 60 * 30 })` — `prepare: false` is **required** for Supabase's transaction pooler (no prepared statements); the pool bounds/timeouts (seconds) were added in v4.51.0, and a missing `DATABASE_URL` now throws at startup. Use the **pooled** URL (`DATABASE_URL`, port 6543) at runtime and the **direct** URL (`DIRECT_URL`, port 5432) for migrations.

- **Schema reference:** per-table and per-column notes (the table list, `memorySuggestions`, pgvector/HNSW, `documents.extraction_method` / `failed_pages`, `artifacts`, `document_chunks.content_tsv` and `page_start`/`page_end`, `usage_events`) live in [docs/architecture/database.md](docs/architecture/database.md). Read it before changing `src/db/schema.ts` or authoring a migration.
- **Not in `schema.ts`:** `document_chunks.content_tsv` (generated `tsvector`) and the GIN indexes `idx_chunks_tsv` / `idx_chunks_trgm` exist only in raw-SQL migration `drizzle/0016_hybrid_search.sql` — Drizzle cannot see them (this is why `push` is forbidden, below).
- **`usage_events` is a billing ledger:** `input_tokens` stores FRESH (non-cached) input only, `cost_usd` is frozen at write time, and `chat_id`/`project_id` are `ON DELETE SET NULL` so spend history survives chat/project deletion.
- **Migrations** (versioned, in `drizzle/`): `npx drizzle-kit generate` to author, `DIRECT_URL=... npx drizzle-kit migrate` to apply. `drizzle.config.ts` uses `dialect: "postgresql"`. **`npx drizzle-kit push` is FORBIDDEN in this repo** — it introspects the live DB and would emit DROPs for `document_chunks.content_tsv` + `idx_chunks_tsv`/`idx_chunks_trgm` (raw migration `0016`, invisible to `schema.ts`) and, before `0020`, `DISABLE ROW LEVEL SECURITY` for the tables whose RLS lived only in the dashboard. Always `generate` → `migrate`. Applied to Supabase: `0000`–`0025` (verified 2026-12-18: `drizzle.__drizzle_migrations` = 26 rows; `0018` created `usage_events`, `0019` its `created_at`/`project_id` indexes and CHECKs, `0020` enabled RLS on every table, `0021` revoked `anon`/`authenticated` table grants, `0022` added the unique `(document_id, chunk_index)` index (it found 0 duplicates to delete), `0023` widened the `usage_events` purpose CHECK, `0024` dropped the empty `chat_topics` table, `0025` added the unique `(artifact_id, version)` index (it found 0 duplicates to renumber) and the `documents.status` and `messages.role` CHECKs, and dropped the redundant `idx_chunks_document_id`). **Standing rule for schema-adding releases: migrate BEFORE pushing/deploying.** Deployed Drizzle code emits explicit column lists, so an unmigrated DB breaks whole tables' queries app-wide (e.g. a missing `failed_pages` would break all of `GET/POST /api/documents*` — listing, uploads, the Files panel), not just the new feature. **Keep this line current when a migration is actually APPLIED, not when it's merely authored** — an authored-but-unapplied migration described here as applied (or vice versa) is exactly the kind of stale claim that has already caused one reviewer to raise a false production-degradation alarm; verify against the live DB (`drizzle.__drizzle_migrations` row count) or `drizzle/meta/_journal.json`, not against memory of what should have shipped.

### Security

The `getSetting()` server action blocks the sensitive `gemini-api-key`, `anthropic-api-key`, and `tavily-api-key` from being read by client code (`SENSITIVE_KEYS`). Keys are only accessed server-side via `src/lib/settings.ts` (`getGeminiApiKey()`, `getAnthropicApiKey()`, `getTavilyApiKey()`). On the write side, `setSetting()`/`setSettings()` accept only the keys the app writes (`WRITABLE_SETTING_KEYS`: display name, model defaults, the three API keys, `model-pricing-overrides`) and throw `Unknown setting` for anything else. The `getApiKeyStatus()` server action returns booleans only (`{ gemini, anthropic, tavily }`, configured / not) so the API Keys UI can show status without exposing values. All POST API routes validate request bodies with Zod schemas (the one exception is the multipart branch of `POST /api/extract`, which parses `formData` and checks the file with `validateUploadedFile`; its JSON branch uses `extractRequestSchema`), and every server action that takes parameters parses them first against a Zod shape guard (`parseArgs` and the schemas in `src/lib/actionArgs.ts`; wrong types, non-positive-integer ids, absurd sizes and unknown keys in the project context and defaults objects throw a fixed `Invalid arguments` before any database or Storage access; shape guards only, not ownership or business rules — `tests/unit/actions/action-args.test.ts` fails on an action without a schema), and a malformed `chatId` on `/api/chat`, `/api/summarize` or `/api/embed` is a `400` at the route; error responses are sanitized via `apiError()` helper (no raw error messages to clients). `POST /api/auth` (the access-gate login) is throttled by a best-effort in-memory login limiter (`src/lib/rateLimit.ts` — 10 attempts / 15-min window per IP, reserved synchronously before any await so a parallel burst cannot slip past, keyed on the rightmost `X-Forwarded-For` hop); it slows online password guessing but is per-instance, not distributed (add a Vercel WAF rule on `POST /api/auth` for a hard guarantee). The proxy exempts `/login` for GET/HEAD only, and in production refuses to run the gate without `AUTH_SECRET` (503 on every path).

**Database exposure model:** every `public` table has row-level security enabled with zero policies (migration `0020` — declared in `schema.ts` via `.enableRLS()`, no longer a dashboard-only setting) and `anon`/`authenticated` hold no table grants (`0021`), so the browser-shipped `NEXT_PUBLIC_SUPABASE_ANON_KEY` cannot read or write app tables through PostgREST. The app itself is unaffected: it connects as the table-owning `postgres` role, which bypasses RLS.

**Security headers (`next.config.ts`, built in `src/lib/securityHeaders.ts`):** the CSP keeps `'unsafe-inline'` (the Next 16 Turbopack nonce pipeline was attempted and found broken — see the inline comment). `connect-src` is `'self'` plus the Supabase origin with no blanket `https:`, so HTML artifacts cannot exfiltrate (`https:` only as the fallback when the Supabase URL is unset). `X-Frame-Options: SAMEORIGIN` + `frame-ancestors 'self'` are relaxed from `DENY` so the app can frame its own same-origin PDF proxy at `/api/artifacts/:id/raw`; cross-origin framing is still blocked. `object-src 'self'` (not `'none'`) because Chromium's PDF viewer treats an iframed PDF as plugin content governed by the embedder's `object-src`; `img-src` allows `data:`/`blob:`, the Supabase origin and `https://i.ytimg.com` (click-out video thumbnail cards in HTML artifacts); `frame-src` is `'self'` plus the Supabase origin. The other headers are `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, HSTS (2 years, preload), `X-DNS-Prefetch-Control: off` and a `Permissions-Policy` that turns camera, microphone and geolocation off. Note: Next's header `source` cannot negative-lookahead-exclude a path (that's the middleware matcher) — vary a header by relaxing the global value or setting it in the route handler.

## Architecture Overview

Atelier Studio is a Next.js 16 App Router chat application. **Claude (Anthropic) is the chat brain; Google Gemini handles image generation and embeddings.**

### Data Flow

1. **Client** (`src/app/page.tsx`) — single-page chat UI on the AI SDK's `useChat` (`@ai-sdk/react`), one chat session per DB chat (`useChatSessions`); all application state lives here. Sending a message with no active chat auto-creates a standalone quick chat.
2. **Server Actions** (`src/app/actions.ts`) — "use server" functions for the DB reads/writes the client calls. Every export there is a network endpoint, so each action with parameters checks them first (`src/lib/actionArgs.ts`, see Security) and the reads and writes only route handlers and server modules make live in plain server-only modules instead (`tests/unit/actions/route-only-writes.test.ts` fails on any export no browser code calls, and its allow-list is empty): `src/lib/chatTurnDb.ts` (chat-turn message rows — `saveMessage` and the reply's in-place writes — generated-image links, the chat summary `updateChatSummary`, and the reads `getRegenerateTarget`, `getMessagesForSummarization` and `getProjectContext`), `src/lib/embeddingRows.ts` (message embeddings and `getEmbeddingCount`), `src/lib/memorySuggestionRows.ts` (auto-memory suggestions, `countPendingSuggestions`, `getRecentlyDismissed`), `src/lib/image/imageRows.ts` (Images-gallery rows), `src/lib/artifacts/artifactRows.ts` (new artifacts and their versions, the artifact delete — `deleteArtifact` and `getArtifactVersionPaths`, used by `DELETE /api/artifacts` — and the reads `getArtifactById` and `getChatArtifacts`), `src/lib/documentIngestDb.ts` (every document write the document routes make — create, storage path, claim, status, ingest and replacement commits, the stale-row reaper, delete) and `src/lib/documentRows.ts` (the document reads `getDocumentById`, `getProjectDocuments`, `getDocumentRevisions`, which carry raw Storage paths).
3. **API routes** (`src/app/api/`) — streaming chat, model list, documents (3-step direct-to-Storage upload), web ingestion, artifacts, images, and the Gemini Flash housekeeping routes (summarize, title, memory-suggest, suggest-followups).

**Chat turns are persisted by the server.** `POST /api/chat` saves the user's message and the assistant's reply to the request's `chatId` (the reply as one row — first written as soon as it has savable content, checkpointed while it streams, and finalised at finish, or at abort with the text streamed so far; a write that throws may have committed, so every rewrite compares on every text the row may hold, `content IN (…)`, and the final write is retried once) and reports `{ chatId, projectId, userMessageDbId, assistantMessageDbId }` as message metadata (`assistantMessageDbId` is null when the final write was never acknowledged in two attempts, though the row and its images stay). It also links the images the `generate_image` tool made to that reply row itself (compare-and-set on the reply's text, as it streams and at turn end; `src/lib/image/turnImages.ts`). The client writes no message text and no row for those images; its turn steps (`useChatPersistence` — the user's image attachments, Gemini `file` parts, embeds, memory, title…) take every id from that metadata, never from `activeChatId`/`activeProjectId`. Switching chats never calls `stop()` — each chat has its own session, and a reply left streaming is still saved to the chat it was sent from. Read "Chat turns" in [docs/architecture/data-flow.md](docs/architecture/data-flow.md) before touching `/api/chat` persistence, `useChatSessions`, `useChatPersistence` or the send paths in `page.tsx`.

Route-by-route reference (request shapes, status codes, guards): [docs/architecture/data-flow.md](docs/architecture/data-flow.md).

### Deep-dive references (read before touching the area)

These sections were moved out of this file word for word so they load only when needed. **Read the matching doc before changing code in that area** — they carry gotchas, not just description — and keep them current the same way this file is kept current.

| Working on… | Read first |
|---|---|
| How the pieces connect — browser, gate, routes, Supabase, Anthropic, Gemini, Tavily (Mermaid diagram) | [docs/architecture/overview.md](docs/architecture/overview.md) |
| API routes, upload/ingest flows, client ↔ server data flow | [docs/architecture/data-flow.md](docs/architecture/data-flow.md) |
| Finding where something lives (`src/` tour: components, hooks, `src/lib/*`) | [docs/architecture/source-map.md](docs/architecture/source-map.md) |
| RAG: retrieval, hybrid search, `read_document`, citations/grounding, vision extraction | [docs/architecture/rag-pipeline.md](docs/architecture/rag-pipeline.md) |
| Model registry, pricing, effort capabilities, persona tiers, cost capture | [docs/architecture/model-registry.md](docs/architecture/model-registry.md) |
| Attachments, image generation, artifacts and `ArtifactWorkspace` | [docs/architecture/multimodal-artifacts.md](docs/architecture/multimodal-artifacts.md) |
| Tables/columns, pgvector, raw-SQL migration `0016`, `usage_events` shape | [docs/architecture/database.md](docs/architecture/database.md) |

### Context Pipeline (`/api/chat`)

Five layers, in order (all degrade gracefully if providers are unavailable): system prompt → document retrieval → semantic (past-message) retrieval → summary → recent messages. Embeddings are 768-dim Gemini `gemini-embedding-001`; retrieval is native pgvector; every advanced stage (query rewrite, hybrid keyword + RRF, MMR, LLM rerank) is best-effort and tunable in `src/lib/ragConfig.ts`.

Full reference — retrieval stages and env knobs, whole-document `read_document` mode, grounded & cited answers, vision/hybrid extraction: [docs/architecture/rag-pipeline.md](docs/architecture/rag-pipeline.md).

⚠️ **Tailwind scanner gotcha (can BREAK cold builds):** a literal citation marker (the bracketed `cite:` form followed by digits) in a scanned source file becomes an arbitrary-property CSS candidate. `globals.css` has `@source not` exclusions (tests/, docs/, e2e/, `src/app/api`, `citations.ts`, `documents/tool.ts`, this file, and `CHANGELOG.md`) — so `README.md` and every other root file are scanned; never write literal markers in other scanned files (describe, don't exemplify) and keep gate builds cold (`rm -rf .next`).

### State Management

- **Server state**: Supabase Postgres (Drizzle) via server actions
- **Settings**: `src/lib/settings.ts` — DB-first, env-fallback pattern. All API routes create providers **per-request** (not module-level singletons) for runtime config changes without restart.
- **UI persistence**: `useLocalStorage` hook with deferred hydration (reads in `useEffect` to avoid SSR mismatch). Instances sharing a key sync **cross-tab** (`storage` event) and, since v4.51.0, **within the same tab** via a `local-storage` CustomEvent broadcast on write — a last-seen-raw ref breaks echo loops on object values (don't remove it; objects never bail on `Object.is`). Since Grounded & Cited Answers: **dynamic keys are safe** — a key change re-hydrates (or resets to the initial on an empty bucket, without carry-over or phantom writes), and a value is persisted only after a real `set` — a value adopted from storage (mount, key change, `storage` event, in-tab sync) is never written back or re-broadcast, and the initial value is never persisted until the first `set` (audit F4, fixed after v4.59.0).
- **Theme**: `next-themes` with class-based dark/light/system switching
- **Refs for closures**: Dynamic values (selectedModel, effort, grounded, chats) use `useRef` to avoid stale closures in the chat request body and the turn-finish callback. The request's `chatId` is **not** one of them — it is bound to the chat session a message is sent through (`useChatSessions`), so it cannot go stale

### Styling

Tailwind CSS v4, **warm-minimal palette** (re-theme of 2026-06-25, v4.30.0 — "Manus/Claude" warm look). Light-first; default theme is `light`; dark mode is re-themed to a **warm near-black** with a lifted terracotta accent, not dropped. (Supersedes the prior cool steel-blue/navy "Atelier Technologies" palette in `docs/archive/root/ATELIER_BRAND_SKILL_V2.md`, which is now historical for color.)

Brand tokens live in [src/app/globals.css](src/app/globals.css). **Token names are preserved from the old system; values are warm** (the cool names `--brand-navy` / `--brand-steel-blue` are intentionally repurposed to warm values — no component uses `bg-navy`/`bg-steel-blue` directly):

- **Tokens:** swatch values and semantic token definitions live in `globals.css`. Prefer the semantic tokens in components (terracotta `bg-primary` is the CTA colour; dark mode overrides surfaces directly); the direct brand utilities (`bg-warm-sand`, `text-stone-sage`, `text-success`, `text-warning`) are few (in use today: `text-success` ×10, `bg-warm-sand` ×1, `text-stone-sage` ×1, `text-warning` ×6; `--color-ink` was removed as unused, so there is no `text-ink`). Status colours use them and the destructive tokens, never raw Tailwind palette classes (`text-red-400`, `text-amber-500`… — audit F5: they fail contrast on the light theme); the one raw-palette exception is the file-type badges in `src/lib/fileUtils.ts` (light 100/700 pairs with `dark:` variants).
- **Typography:** **Fraunces** (variable serif via `next/font/google`, exposed as `--font-serif`) on **display headings only** — the home hero greeting and the top-level view titles (Artifacts/Projects/project name). Body & UI stay **Geist Sans**; code stays **Geist Mono**. Apply with the `font-serif` utility; do not put serif on body text.

**Surfaces.** The legacy `.glass-panel` class is retained (26 lines across 22 `.tsx` files — dialogs, menus, sidebar, pages) but **redefined** as a light modular card: Pure Surface bg, Muted Line border, soft layered shadow. Dark mode uses an elevated Ink variant. `.glass-panel` itself has **no backdrop-blur and no dark translucent glass**; the only `backdrop-blur-sm` uses are 11 overlay/scrim sites (the dialog overlays, `CommandPalette`, `Lightbox`, and the `ChatInputArea` drop-zone overlay).

**Styling guidance** (brand guide — preferences, not hard rules): **prefer the semantic tokens** for surfaces, borders, hover, and text (`bg-card`/`bg-muted`/`bg-accent`, `border-border`, `hover:bg-accent`, `text-muted-foreground`) — they adapt to the warm palette and dark mode, whereas a raw `bg-white/X`·`bg-black/X` wash doesn't. **Opacity utilities are allowed where they're genuinely the right tool** — intentional scrims/overlays (modal & lightbox backdrops use `bg-black/60`–`/80`), gradients, and one-off effects. Avoid blue→purple gradient text/CTAs and oversaturated multi-accent gradients (off-brand for the warm palette).

**Other styling infra**: Animations via Framer Motion, CSS keyframes, and `SmoothStreamingWrapper` (ResizeObserver). Radix UI primitives for accessibility. Fonts via `next/font/google`: **Fraunces** (serif, display headings) + **Geist Sans** (body/UI) + **Geist Mono** (code).

### Provider Routing

Centralized in `src/lib/providers.ts` via `createProvider(modelName, effort?)`, which routes by model-name prefix:

- **`claude-*` → Anthropic** (`@ai-sdk/anthropic`, `createAnthropic({ apiKey })`). Web search is enabled via `tools: { web_search: anthropic.tools.webSearch_20250305({ maxUses: 5 }) }`. **Adaptive thinking + effort:** `providerOptions.anthropic = { thinking: { type: 'adaptive' }, effort }` for Claude models. `thinking` is only attached when the resolved model's registry capabilities report `supportsThinking`, and `effort` is only attached when the resolved model's registry **capabilities** report that exact level as supported (`getModelCapabilities(modelName).effortLevels.includes(effort)`, `src/lib/models/registry.ts`) — a per-level check, not just per-model: legacy pins like `claude-sonnet-4-6` predate `xhigh` and only report `['low','medium','high','max']`, and would 400 if sent it. **Effort is never attached for Haiku 4.5** (empty `effortLevels` and no adaptive thinking — the API 400s on effort there; Haiku 5.5 reports both and gets them). `budget_tokens` is gone — adaptive thinking is the supported on-mode. Throws if no Anthropic key.
- **`gemini-*image*` → Gemini image** — `providerOptions: { google: { responseModalities: ['TEXT', 'IMAGE'] } }`.
- **other `gemini-*` → internal Gemini text** (utility tasks + the embedding plumbing) — a plain model, no tools (no Google Search grounding; this branch returns `{ model }` only).
- **anything else → throws** `Unknown model provider`.

Embeddings always run on Gemini (`gemini-embedding-001`) regardless of chat model — Anthropic has no embeddings API. Sources stream as `source-url` parts and render as link chips (Claude web search emits them). POST routes validate request bodies with Zod schemas (`src/lib/validation.ts`; exception: the multipart branch of `POST /api/extract`) — the `model` field is a **shape guard only** (`z.string().min(1).max(64).regex(...)`), not an allow-list; the real allow-list is the live registry (see below), which degrades an unknown/stale id instead of 400ing.

### Model Registry & Cost Visibility

Model ids, pricing, effort capabilities and persona tiers come from the live registry in `src/lib/models/`; `recordUsage()` (`src/lib/usage.ts`) writes one best-effort `usage_events` row per LLM generation. Full reference: [docs/architecture/model-registry.md](docs/architecture/model-registry.md) (spec: `docs/specs/2026-07-21-dynamic-model-registry-design.md`). Landmines that apply even to small edits:

- **Look models up through `registry.byId` / `resolveRequestedModel()` only.** The live catalog often ships a family with only a dated snapshot id; a lookup that assumed a bare alias once made every Haiku request silently resolve to Opus (5× cost).
- **Resolvers never throw** — an unknown/retired id falls back to the default. The default is the first **Anthropic** entry in `curated`, never `curated[0]` literally.
- **`usage.inputTokens` from the AI SDK is inclusive of cache tokens.** Use `usageTokens()` (`usage.ts`); never bill from the raw field, or cached tokens are double-counted.
- **Usage writes never fail a request:** every call site is `void recordUsage({...}).catch(() => {})`, and `/api/chat` writes at most one row per request (first-wins guard across `onAbort`/`onFinish`), none when a turn is stopped or dies before its first step completes.
- **`resolveTier()` is server-only** (it reads API keys) — never import it into the `'use client'` persona hook; client-side resolution uses the `GET /api/models` list.
- **Contract Abstract stays pinned to the exact `claude-fable-5`** — its locked 22-field extraction schema must not follow a tier.
- **`ChatContextMenu` imports `@/app/actions` dynamically** — a static import pulls `@/db` into jsdom test renders and throws on a missing `DATABASE_URL`.

### Multimodal

Image input (`FileUIPart`), document surfaces, chat-attachment persistence, Nano Banana 2 image output, and Claude-generated artifacts (`generate_artifact`, `ArtifactWorkspace`) are documented in [docs/architecture/multimodal-artifacts.md](docs/architecture/multimodal-artifacts.md). Rules that apply even to small edits:

- **Chat attachments are dual-write / dual-read:** a `message_attachments` row carries `storage_path` (Storage configured) or a base64 `data_url` (fallback) — one or the other; keep both paths working.
- **PDF previews iframe the same-origin proxy** `/api/artifacts/:id/raw` (`ArtifactPreview`, and the gallery card's `ArtifactThumbnail`), not the cross-origin Supabase signed URL (browsers increasingly block it). The known exception that still iframes a signed URL: `DocumentPreviewDialog` (for ready documents).
- **HTML artifact previews stay sandboxed** (`<iframe srcDoc>` with `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` — popups so a page's links open in a new tab on click; never `allow-same-origin`).

## AI SDK v6 Gotchas

1. **Stale closure in transport body**: Use a `ref` for dynamic values like selected model
2. **Message format**: Use `convertToModelMessages()` on server; messages use `parts` array, not `content` string
3. **Response format**: Use `toUIMessageStreamResponse({ sendSources: true })` for Claude web-search sources
4. **SDK v6 API changes**: No `input`/`handleInputChange`/`handleSubmit` — manage input state yourself. No `isLoading` — use `status === 'streaming' || status === 'submitted'`. Send with `sendMessage({ text })`.
5. **Postgres driver**: Uses `postgres-js` (`drizzle-orm/postgres-js`) with `prepare: false` for the Supabase transaction pooler; runs on Node (Fluid Compute), not Edge
6. **AI SDK v6 naming**: Use `maxOutputTokens` (not `maxTokens`) in `generateText()`/`streamText()`
7. **Source deduplication**: Claude web search sends `source-url` parts in `message.parts[]` — deduplicate by URL before rendering
8. **Multimodal images**: `sendMessage({ text, files: FileUIPart[] })` on client, `convertToModelMessages()` on server handles data URL → inline base64 automatically
9. **Gemini image generation**: Image models (name contains `image`) require `providerOptions: { google: { responseModalities: ['TEXT', 'IMAGE'] } }` — without this, no images are returned. No tools are attached (grounding tools are incompatible with image output).
10. **Claude provider**: adaptive thinking and per-level effort are described under Provider Routing above (effort is never attached for Haiku 4.5). Effort flows from the active persona (and the composer effort pill, clamped to the selected model's supported levels) → chat request body → `createProvider`. `budget_tokens` is removed (400 on Opus 4.8). Embeddings stay on Gemini.
11. **Model IDs are dynamic, not a hardcoded enum**: `GET /api/models` serves the live registry (`src/lib/models/registry.ts`) and request validation (`src/lib/validation.ts`) is a shape guard only — there is no `MODEL_IDS` enum to update for a new id. A retired id like `claude-sonnet-4-6` stays routable via `LEGACY_PINS` (`src/lib/models/seed.ts`). Gemini text models are not user-selectable; `gemini-3.5-flash` is internal-only. Curation, pricing and persona tiers: Model Registry & Cost Visibility above.
12. **AI-generated image persistence**: The turn pipeline (`useChatPersistence`, at turn end) must save `file` parts from assistant messages to `messageAttachments` via `saveMessageAttachments()`, keyed to the assistant row `/api/chat` saved (`assistantMessageDbId` in the turn metadata) — the server persists the message TEXT, not these parts. Without this, Gemini-generated images are lost on page refresh. Claude's `generate_image` images are the opposite: `/api/chat` links them to the reply row itself (`src/lib/image/turnImages.ts`, `linkGeneratedImages`), and the client must not write rows for them. The load flow (`loadMessages`) already reconstructs `file` parts from attachments.
13. **Image data URLs in new tabs**: Browsers block `data:` URLs opened via `<a target="_blank">` for security. Use a lightbox overlay instead of linking to `data:` URLs directly.
14. **Server action body size limit**: `next.config.ts` sets `experimental.serverActions.bodySizeLimit` to `'10mb'`. Without this, `saveMessageAttachments()` fails silently for Gemini-generated images (base64 data URLs are 1-2MB+, exceeding the default 1MB limit).

## Testing

### Vitest (Unit + Integration)

Config: `vitest.config.ts`. Tests in `tests/`. Node environment by default; hook tests use `// @vitest-environment jsdom` per-file.

**In-process Postgres (PGlite)**: Import `createTestDb`/`testDb` from `tests/helpers/test-db.ts`, mock `@/db` with a getter, call `createTestDb()` in `beforeEach`. The `PGlite` instance (with the `vector` and, since RAG Phase 3, `pg_trgm` extensions — `@electric-sql/pglite/vector` + `@electric-sql/pglite/contrib/pg_trgm`) + real Drizzle migrations from `drizzle/` are created **once per test file** (Vitest's forks pool isolates module state per file — ~9 s per DB file, ~65 s for the whole suite); each later `createTestDb()` in that file `TRUNCATE … RESTART IDENTITY CASCADE`s all tables for isolation. Always call it from `beforeEach` (covered by `hookTimeout: 30000`); `testTimeout` is 15 s. Tests exercise the actual schema incl. pgvector + HNSW + `content_tsv`/trigram GIN indexes; no DB secrets needed in CI. (PGlite is pinned to `^0.4.6` — v0.5.x dropped the `./vector` export.)

**API route tests**: Require `vi.resetModules()` + `vi.doMock()` + dynamic `import()` to re-register mocks after module reset. Must mock `@/lib/settings`, `@/lib/embeddings`, and AI SDK providers alongside `@/db`. The `@ai-sdk/anthropic` mock (`createAnthropic`) must include `tools.webSearch_20250305` on the provider function. The `@/lib/settings` mock should expose both `getGeminiApiKey` and `getAnthropicApiKey`.

### Playwright (E2E)

Config: `playwright.config.ts`. Tests in `e2e/`. Chromium only. Auto-starts dev server.

**Key behaviors:**
- The textarea is enabled while idle (`disabled={isLoading}` in `ChatInputArea`, so it is disabled while a reply streams) — sending a message with no active chat auto-creates a standalone quick chat
- Command palette opens with `Control+k` (not `Meta+k` on Linux)
- `CommandPalette` is a Radix `Dialog` (`role="dialog"`, named "Command palette"; Escape and a backdrop click close it) — the specs locate it by its input placeholder

## Deployment

Production: **Vercel** at [atelier-ai-app.vercel.app](https://atelier-ai-app.vercel.app) (also [atelier-ai-studio.vercel.app](https://atelier-ai-studio.vercel.app)). The Vercel **project is named `atelier-ai`** (under `danieltsos-projects`; prod alias `atelier-ai-app.vercel.app`) — the repo is linked to it (`.vercel/`, gitignored). Note: the bare `atelier-ai.vercel.app` **URL** is a different, unrelated project — don't use that URL. GitHub: [DanielTso/atelier_ai_gpt](https://github.com/DanielTso/atelier_ai_gpt). Production deploys automatically on push to `master`; `vercel --prod` / `vercel redeploy atelier-ai-app.vercel.app` also work. **Vercel CLI is installed and authenticated** (as `danieltso`). Env-var changes don't auto-deploy — redeploy to pick them up. Do NOT run `vercel env pull` / `vercel dev` (they clobber `.env.local`). Set `DATABASE_URL` (Supabase pooled, :6543) and `DIRECT_URL` (Supabase direct, :5432) in the Vercel dashboard. Apply schema changes separately: `DIRECT_URL=... npx drizzle-kit migrate`. `vercel.json` exists only to enable request cancellation for `/api/chat` (Stop, tab close and a dropped connection abort `req.signal`; work that must survive is in `after()`), and its `functions` key must be updated if the route file moves.

## CI (GitHub Actions)

Workflow: `.github/workflows/ci.yml` (push to `master` and PRs; lint → typecheck → build → vitest → `drizzle-kit migrate` → playwright). The job runs a `pgvector/pgvector` Postgres service because the E2E dev server needs a real Postgres and migration `0000` does `CREATE EXTENSION vector`; unit tests use in-process PGlite and provider calls stay mocked. To run E2E locally, set `DATABASE_URL`/`DIRECT_URL` and `npx drizzle-kit migrate` first.

## Chat Logs

Per-session state now lives in the dated `docs/handoffs/SESSION_HANDOFF_<date>.md` files (see the top of this file); write or update the newest one before compacting context or ending a long session. The older chat logs in `docs/archive/chatlogs/` are historical (the newest is 2026-11-18) and are no longer the convention.

## Unattended phase runs

`/loop /run-phase <plan> <phase>` (skill `.claude/skills/run-phase/`) carries one plan phase to completion unattended — implement, review, fix, gate, docs — committing locally and stopping before any push, production or ask-first action.
A guard hook (`.claude/hooks/run-guard.mjs`) blocks push / tag / PR / deploy / migrate / dev server / `.env.local` and ask-first edits (`docs/MODEL_ROUTING.md`, `docs/specs/**`, other `SKILL.md` files, the plan) **only while a run is active**; normal sessions are unaffected.
The run marker is `.superpowers/sdd/run-phase.json`; `node .claude/hooks/run-marker.mjs status|clear` inspects or clears it, but `clear` refuses a `running` marker (end the run with `node .claude/hooks/run-marker.mjs stop "<reason>"` first). A run that died leaves the marker `running`, so the guard stays on in every session of this project until the owner ends it. Design: `docs/specs/2026-12-14-phase-loop-harness-design.md`.

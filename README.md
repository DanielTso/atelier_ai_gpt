# Atelier Studio

A unified workspace for chat, construction-document intelligence, projects, and AI-generated artifacts — built for people who treat their work seriously.

## Vision

Atelier Studio is built for individuals, small teams, and companies who want a single, structured AI workspace they can shape to their own workflow. Chat with Claude, upload construction plans and documents into a RAG-powered knowledge base, extract information from drawings via vision, get answers that cite the exact page they came from, generate brand-styled artifacts (Excel/Word/PDF/PowerPoint, HTML pages with a live preview, and source-code files), and have Claude generate images inline — all from one calm, warm-minimal interface.

**The provider split — Claude is the brain, Gemini is the senses:**
- **Anthropic Claude** is the chat brain, with web search. The model picker is the live Anthropic catalog, curated to the newest model of each family (Opus, Fable, Sonnet, Haiku); the default is the first Anthropic entry. Older ids that a chat or project still holds keep working.
- **Google Gemini** handles image generation (Nano Banana 2) and embeddings (RAG) — Anthropic has no embeddings API. Gemini Flash also runs internal housekeeping (titles, summaries, follow-up chips, memory suggestions, query rewrite and rerank) and vision extraction. Gemini text models are not user-selectable.

How the pieces connect: see the [architecture overview diagram](./docs/architecture/overview.md).

## Features

### AI Chat
- **Claude via the Vercel AI SDK v6:** streaming replies, adaptive thinking and a per-model effort setting
- **Web search:** Claude can search the web and cite sources inline as link chips
- **Personas:** 14 built-in presets (each a system prompt, a model tier and an effort level) plus custom personas — see [docs/PERSONAS.md](./docs/PERSONAS.md)
- **Image generation (Nano Banana 2):** Gemini `gemini-3.1-flash-image`, inline in chat or in the standalone **Images** studio, with persistent Storage and a fullscreen lightbox
- **Follow-up chips, message actions, cost visibility:** next-step suggestions under a finished reply, copy / delete / regenerate on messages, and a **Usage** tab in Settings with monthly spend by model
- **Server-saved turns:** the server saves each reply to the chat it was sent from, even if you switch chats while it streams

### Document Intelligence (RAG)
- **Project knowledge bases:** upload PDF, DOCX, XLSX, text/code, and images (png/jpg/webp) to a project; replace a document with a new revision
- **Add from web:** map a site and ingest pages via Tavily into the project's knowledge base (needs `TAVILY_API_KEY`)
- **Vision and hybrid extraction:** scanned plans and image-only drawings are read by Gemini vision; PDFs are split into native page-range segments, and pages with a thin text layer are re-read by vision and spliced in page order (the `hybrid` chip). Failed pages are listed, never silent
- **Direct-to-Storage uploads:** large plans upload straight to Supabase Storage via signed URLs, bypassing serverless request-body limits
- **Hybrid retrieval:** query rewrite → vector top-N alongside a keyword leg (Postgres full-text plus trigram identifier matching) → Reciprocal Rank Fusion → MMR diversity → LLM rerank → top-k. Every stage is tunable and degrades gracefully
- **Whole-document reading:** a `read_document` tool lets Claude read a full document window by window for set-wide questions ("list every storm sheet")
- **Grounded and cited answers:** an optional Grounded mode restricts answers to the project's documents, and document-derived claims carry clickable citation chips that open the source at the cited page
- **Thumbnails and preview:** first-page WebP thumbnails on document cards and a tabbed preview (original inline plus the extracted text)

### Artifacts
- **Claude-generated files:** brand-styled **XLSX, DOCX, PDF and PPTX** files, **HTML** pages with a sandboxed live preview, and **code** files (Python, Bash, TypeScript, JavaScript, SQL, JSON, YAML, Markdown, PowerShell with syntax highlighting), via the `generate_artifact` tool
- **Pure-JS rendering:** `exceljs`, `docx`, `pdf-lib` and `pptxgenjs` — no headless browser, serverless-safe
- **Artifacts gallery:** a searchable, type-filterable grid with rendered thumbnails; open any artifact into a Preview / Edit / Versions workspace, regenerate it with Claude, or start a blank one with "New artifact"
- **Persisted and signed:** artifacts live in the private Storage bucket and are served through short-lived signed URLs or the app's same-origin proxy

### Projects and memory
- **Projects:** group chats and documents; set a per-project default persona and model under "Project settings"; keep project memory and instructions that feed the system prompt
- **Auto-memory:** Claude suggests durable project facts for you to accept or dismiss
- **Chat management:** rename, move, archive and restore conversations
- **Long-term recall:** messages are embedded (Gemini `gemini-embedding-001`, 768-dim) and searched with pgvector; long conversations are summarized automatically
- **Five-layer context:** system prompt → document retrieval → semantic retrieval → summary → recent messages

### Customization and access
- **Theming:** light, dark and system modes on a warm-minimal palette — paper canvas, terracotta accent, Fraunces serif on display headings
- **Appearance:** configurable font size and message density
- **Settings:** API keys and model defaults editable at runtime — database-first with the environment as fallback, no restart needed
- **Access gate:** optional single shared password over the whole app (off unless `APP_ACCESS_PASSWORD` is set) — see [docs/AUTH.md](./docs/AUTH.md)

## Prerequisites

1. **Node.js 22** or newer (`engines.node` is `>=22`; `.nvmrc` pins 22, and CI runs 22) and **npm 11** (`packageManager` is `npm@11.11.0`)
2. **Anthropic API key** — required for Claude chat models
3. **Google Gemini API key** — required for image generation and embeddings (RAG)
4. **Supabase project** — Postgres with the pgvector extension, plus a private Storage bucket for documents, attachments and artifacts
5. **Optional:** a Tavily API key for "Add from web"

## Setup

1. Install dependencies:
    ```bash
    npm install
    ```
2. Create your environment file:
    ```bash
    cp .env.example .env.local
    ```
   Fill in `.env.local`. [`.env.example`](./.env.example) lists every variable the code reads, with a comment and its default. The essentials are the two AI keys, `DATABASE_URL` (pooled) and `DIRECT_URL` (direct, for migrations), and the Supabase URL and keys for Storage. To turn the access gate on, also set `APP_ACCESS_PASSWORD` and `AUTH_SECRET`; set `TAVILY_API_KEY` for web ingestion. The AI keys (and the Tavily key) can also be set at runtime in **Settings → API Keys** (stored in the `settings` table; database values take priority over `.env.local`). `.env*.local` is gitignored — never commit secrets.
3. Apply database migrations over the direct connection (never use `drizzle-kit push` in this repo — see [CLAUDE.md](./CLAUDE.md)):
    ```bash
    DIRECT_URL=... npx drizzle-kit migrate
    ```
4. Run the development server:
    ```bash
    npm run dev
    ```
5. Open [http://localhost:3000](http://localhost:3000).

## Verification and testing

The verification gate, in order, before tagging or shipping:

```bash
npm run typecheck    # tsc --noEmit — 0 errors
npm run lint         # eslint — 0 errors (a few baseline warnings are expected)
npm run build        # cold build: delete .next first
npm test             # Vitest unit and integration tests
```

Other scripts: `npm run test:watch`, `npm run test:coverage` (V8 coverage), `npm run test:e2e` (Playwright, Chromium) and `npm run test:all`.

- **Vitest:** unit and integration tests under `tests/` covering utilities, server actions, API routes, embeddings, chunking, retrieval, settings, the artifact engine and React hooks. Database tests run on **in-process PGlite** (with pgvector and pg_trgm and the real Drizzle migrations), so no database secrets are needed. Run Vitest from a shell whose working directory has an uppercase drive letter on Windows.
- **Playwright:** end-to-end smoke tests under `e2e/`. They need a real Postgres (`DATABASE_URL` / `DIRECT_URL`) and run in CI.

## Tech Stack

- **Framework:** Next.js 16 (App Router, Fluid Compute on Node — no Edge), TypeScript throughout
- **Styling:** Tailwind CSS v4, a light-first warm-minimal palette (re-theme in v4.30.0), Radix UI primitives, Framer Motion, Lucide icons, `next-themes` (light / dark / system), `react-markdown` for replies, Fraunces + Geist via `next/font/google`
- **Database:** Supabase Postgres + pgvector (HNSW) via Drizzle ORM on `postgres-js`, with row-level security on every table
- **AI:** Vercel AI SDK v6 — Anthropic Claude (chat) + Google Gemini (image generation, embeddings, housekeeping, vision)
- **Embeddings:** Gemini `gemini-embedding-001` (768-dim)
- **Storage:** Supabase Storage (private bucket; signed upload and download URLs)
- **Web ingestion:** Tavily (site map and page extract)
- **Artifacts:** `exceljs` (XLSX), `docx` (DOCX), `pdf-lib` (PDF), `pptxgenjs` (PPTX); `shiki` for code highlighting
- **Testing:** Vitest + Testing Library (PGlite), Playwright (E2E)
- **Settings:** server-side settings (API keys, default model) live in the Postgres `settings` table, database first with an environment-variable fallback; client-only preferences (theme, font size, message density, sidebar state) live in `localStorage`. API routes build the AI providers per request, so a key change needs no restart
- **Deployment:** Vercel (production deploys on push to `master`) + Supabase; CI on GitHub Actions

## Documentation

- [Architecture overview (diagram)](./docs/architecture/overview.md)
- [Version history (Changelog)](./CHANGELOG.md)
- [Latest session handoff](./docs/handoffs/SESSION_HANDOFF_2026-11-20.md) — where the project stands now
- [Project guide for Claude Code](./CLAUDE.md) — how the code works, with deep dives in [`docs/architecture/`](./docs/architecture/)
- [Access gate guide](./docs/AUTH.md) and [Personas](./docs/PERSONAS.md)

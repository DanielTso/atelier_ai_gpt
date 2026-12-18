# Architecture overview

One picture of how a request moves through Atelier Studio. It is deliberately coarse: routes are grouped, and the per-route request shapes, status codes and guards live in [data-flow.md](data-flow.md). **Keep this diagram current whenever a route group, an external system or the gate changes** — it is plain Mermaid text so it can be edited like code.

```mermaid
flowchart LR
  subgraph Client["Browser"]
    UI["Single-page chat UI<br/>src/app/page.tsx (useChat)"]
  end

  subgraph Vercel["Next.js 16 on Vercel (Node, Fluid Compute)"]
    Proxy{{"Access gate<br/>src/proxy.ts"}}
    Pages["App Router pages<br/>/ and /login"]
    Actions["Server actions<br/>src/app/actions.ts"]
    subgraph API["API routes (src/app/api)"]
      Chat["/api/chat · /api/models"]
      Doc["Documents and attachments<br/>/api/documents/* · /api/attachments/upload-url · /api/extract"]
      Art["Artifacts and images<br/>/api/artifacts/* · /api/images/generate"]
      Hk["Housekeeping<br/>/api/embed · /api/summarize · /api/generate-title<br/>/api/suggest-followups · /api/memory/suggest"]
      Auth["/api/auth"]
      Raw["/api/files/raw"]
    end
  end

  subgraph Ext["External systems"]
    PG[("Supabase Postgres<br/>pgvector")]
    ST[("Supabase Storage<br/>private bucket")]
    AN["Anthropic Claude<br/>chat brain, web search"]
    GM["Google Gemini<br/>embeddings, images, vision, housekeeping"]
    TV["Tavily<br/>web map and extract"]
  end

  UI -->|"pages, /api/*, server actions"| Proxy
  Proxy -->|"valid cookie, or gate off"| Pages
  Proxy --> Actions
  Proxy --> Chat
  Proxy --> Doc
  Proxy --> Art
  Proxy --> Hk
  UI -.->|"login, logout: exempt"| Auth
  UI -.->|"HMAC-signed image URL: exempt"| Raw
  UI ==>|"direct upload and download, signed URLs + anon key"| ST

  Actions --> PG
  Chat --> PG
  Doc --> PG
  Art --> PG
  Hk --> PG

  Chat -->|"claude-*: replies, web search, model catalog"| AN
  Chat -->|"embeddings, query rewrite, rerank, image tool"| GM
  Hk -->|"gemini-*"| GM
  Doc -->|"vision extraction, embeddings"| GM
  Art -->|"image generate"| GM
  Art -->|"regenerate"| AN

  Chat --> ST
  Doc --> ST
  Art --> ST
  Raw --> ST
  Actions --> ST

  Doc -->|"Add from web"| TV
```

## Legend

| Box | What it is | Where it lives |
|---|---|---|
| Browser | One client page holds all UI state; one AI SDK `Chat` per DB chat. Uploads and downloads go straight to Storage over signed upload and download URLs. | `src/app/page.tsx`, `src/hooks/useChatSessions.ts`, `src/lib/storageClient.ts` |
| Access gate | Single shared-password cookie check over every route except Next's static assets. Off unless `APP_ACCESS_PASSWORD` is set; in production it answers 503 without `AUTH_SECRET`. Exempt: `GET`/`HEAD` `/login`, `/api/auth`, and `/api/files/raw` (which checks its own HMAC signature). | `src/proxy.ts`, `src/lib/auth.ts`, [AUTH.md](../AUTH.md) |
| Server actions | Most database reads and writes the UI makes (`"use server"`); they also remove Storage objects on deletes and sign download URLs. Each action that takes parameters checks them first against a Zod shape guard (`src/lib/actionArgs.ts`) and throws a fixed `Invalid arguments` before any database or Storage access. Reads and writes only the server makes are not actions: chat-turn message text (`/api/chat`), the chat summary and the chat-turn reads go through `src/lib/chatTurnDb.ts`; message embeddings, memory suggestions, Images-gallery rows and new artifacts, their versions, the artifact delete and the artifact reads through `src/lib/embeddingRows.ts`, `src/lib/memorySuggestionRows.ts`, `src/lib/image/imageRows.ts` and `src/lib/artifacts/artifactRows.ts`; the document writes through `src/lib/documentIngestDb.ts` and the document reads through `src/lib/documentRows.ts`. | `src/app/actions.ts` |
| `/api/chat`, `/api/models` | Streaming chat with five-layer context, tools (`read_document`, `generate_artifact`, `generate_image`, web search) and server-side turn persistence; `/api/models` serves the live model registry (fetched from Anthropic, degrading to a seed list). | `src/app/api/chat/route.ts`, `src/app/api/models/route.ts`, `src/lib/models/registry.ts` |
| Documents and attachments | The 3-step direct-to-Storage upload (`upload-url`, browser PUT, `process`), vision/hybrid extraction, chunk + embed, web ingestion, document listing/delete, chat-attachment upload URLs and text extraction. | `src/app/api/documents/**`, `src/app/api/attachments/upload-url/route.ts`, `src/app/api/extract/route.ts`, `src/lib/ingest.ts` |
| Artifacts and images | Artifact list/delete, same-origin file proxy (`raw`), edit and Claude regenerate, and the standalone Images studio. | `src/app/api/artifacts/**`, `src/app/api/images/generate/route.ts` |
| Housekeeping | Best-effort Gemini Flash helpers: message embeddings, conversation summaries, chat titles, follow-up chips, auto-memory suggestions. | `src/app/api/embed`, `summarize`, `generate-title`, `suggest-followups`, `memory/suggest` |
| `/api/auth`, `/api/files/raw` | Gate login/logout (rate-limited per IP) and the generated-image proxy for sandboxed HTML artifacts. | `src/app/api/auth/route.ts`, `src/app/api/files/raw/route.ts` |
| Provider routing | `createProvider(model, effort)` routes a model name by prefix — `claude-*` to Anthropic (web search, adaptive thinking, effort gated by registry capabilities), `gemini-*` to Gemini (the image model gets `responseModalities`; other Gemini ids are plain text models). It serves `/api/chat`, `generate-title`, `summarize` and `suggest-followups`; the other model callers (embeddings, query rewrite, rerank, vision extraction, image generation, `memory/suggest`, artifact regenerate) build their own client. Embeddings always use Gemini. | `src/lib/providers.ts`, `src/lib/embeddings.ts` |
| Supabase Postgres | Drizzle on `postgres-js` (pooled URL at runtime, `prepare: false`); pgvector HNSW and full-text/trigram indexes; row-level security on every table. | `src/db/`, `drizzle/`, [database.md](database.md) |
| Supabase Storage | One private bucket for document originals, thumbnails, extracted text, chat attachments, artifacts and generated images; the server uses the service-role key, the browser only the anon key to upload to a signed URL. | `src/lib/storage.ts`, `src/lib/storageClient.ts` |
| Anthropic | Claude chat models and the live `/v1/models` catalog; also Claude artifact regenerate. | `src/lib/providers.ts`, `src/lib/models/fetch.ts`, `src/app/api/artifacts/[id]/regenerate/route.ts` |
| Gemini | `gemini-embedding-001` embeddings, Nano Banana 2 image generation, vision/PDF extraction, and the internal `gemini-3.5-flash` housekeeping and retrieval stages (query rewrite, rerank). | `src/lib/embeddings.ts`, `src/lib/image/generate.ts`, `src/lib/visionExtraction.ts` |
| Tavily | Site map and page extract for "Add from web"; the key is server-only. | `src/lib/tavily.ts`, `src/app/api/documents/web-map/route.ts`, `src/app/api/documents/web-ingest/route.ts` |

Notes on what the picture leaves out: every Gemini call degrades gracefully when no key is set; the retrieval stages (`src/lib/retrieval.ts`) run inside `/api/chat` and call Gemini and Postgres; `/api/models` talks to Anthropic only through the registry cache; the file-proxy and gate exemptions are the only paths that skip the cookie. See [rag-pipeline.md](rag-pipeline.md) for retrieval and [multimodal-artifacts.md](multimodal-artifacts.md) for artifacts and images.

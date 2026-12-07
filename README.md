# FlavorJet

A full-stack food ordering system with a conversational AI assistant that handles menu discovery, dietary filtering, cart management, and order placement through natural language (text, voice, or image input). The engineering emphasis is on production-grade AI infrastructure: a multi-provider model abstraction, RAG-powered semantic menu retrieval via Pinecone, intent-based tool routing that minimizes per-request token spend, response caching, and a cost-protection gate for the live demo, not a thin wrapper around a single LLM call.

<!-- > **Live demo:** [flavorjet.vercel.app](https://flavorjet.vercel.app) — request an access code at gokulan90800@gmail.com to unlock the AI features. -->

---

## Contents

- [Features](#features)
- [Highlights](#highlights)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Quick Start](#quick-start)
- [Local Setup](#local-setup)
- [Deploying to Vercel](#deploying-to-vercel)
- [Access Gate](#access-gate)
- [Trade-offs](#trade-offs)
- [Testing](#testing)
- [Project Structure](#project-structure)

---

## Features

- Order food by chatting naturally ("something spicy under $15") — no menu-clicking required
- Voice ordering — speak your order, hear spoken responses back
- Snap a photo of a dish and ask "do you have this?" — image-based menu matching
- Cart stays in sync mid-conversation; edits, swaps, and removals all work through chat
- Dietary filtering (vegan, gluten-free, etc.) understood from natural phrasing
- Weather-aware recommendations — suggests soup on a cold day, cold drinks when it's hot
- Browse the full menu, customize items with modifiers, and check out — all without the AI if you prefer

---

## Quick Start

```bash
git clone <repo-url> && cd flavorjet-v2
npm install
cp .env.example .env.local   # fill in at minimum one AI provider key + Supabase + Pinecone
npm run dev                  # http://localhost:3000
```

See [Local Setup](#local-setup) for full environment variable reference and database initialization.

---

## Highlights

- **Multi-provider AI with intent routing** — A model registry abstracts across Anthropic Claude Haiku 4.5, Google Gemini 2.5 Flash Lite, and OpenAI GPT-4o Mini behind a single `getModel()` call, switchable via environment variable. A regex-based intent router classifies each message into one of 10 intent types and dispatches only the relevant tool subset to the model, reducing schema tokens per turn. Pure chitchat is handled locally with zero API calls.

- **RAG pipeline (Pinecone + Supabase enrichment)** — User queries are embedded with `gemini-embedding-001` (768-dimensional), matched against a Pinecone vector index of menu items, then enriched with live price/availability data from Supabase. Both the embedding layer and the Pinecone query layer maintain independent in-memory caches with TTL eviction to avoid redundant external calls on repeated queries. A second pass fetches a wider candidate set and reranks it with Pinecone's hosted `pinecone-rerank-v0` model; if the call fails or the monthly quota is used up, search keeps the similarity order (`RERANK_MODEL=off` turns it off). Vegan, vegetarian and gluten-free filters run inside the Pinecone query, using the dietary flags stored with each vector.

- **AI guardrails:** Every chat request passes a strict schema (roles, sizes, image type from the file bytes), per-client rate limits, an input guard for prompt injection, bounded tool arguments and a reply check that adds a note when the assistant claims a cart change it did not make. Each request gets an `X-Request-Id` and one audit log line without the message text. The layers, threat model, measured results and known gaps are in [AI_GUARDRAILS.md](AI_GUARDRAILS.md).

- **Response caching:** The first message of a text chat is cached by intent, language and weather band, and replayed as the full stream, so a repeat question costs zero model calls. Only menu-only intents (browse, search, info) are cached. Voice, image and mid-conversation messages, failed streams and replies that touched the cart are never cached, and a replay never re-reports token usage.

- **Voice pipeline (ElevenLabs, server-proxied):** STT (Scribe v1) and TTS (Turbo v2.5) proxied through Next.js API routes so the ElevenLabs API key never reaches the client. Both routes are rate limited per client and check upload size, file type and language before calling ElevenLabs. The system prompt adapts for voice mode (capped response length, no markdown formatting).

- **Interview access gate**: A signed, time-boxed cookie system (HMAC-SHA256, timing-safe comparison) keeps a rotating access code in one Supabase row and issues expiring tokens. The Next.js middleware verifies this token before proxying requests to the token-costing routes (`/api/chat`, `/api/stt`, `/api/tts`). This protects the live deployed demo from unbounded API spend while remaining transparent to interviewers given a code.

- **MCP packages** — A standalone MCP server (`@flavorjet/mcp-server`) exposes the ordering domain (auth, menu browse, cart, orders) over stdio with tools, resources, and elicitation support. A separate MCP host (`@flavorjet/mcp-host`) implements a multi-server agent loop with streaming, elicitation handling, and sampling delegation to Claude. The host caps the loop at 10 steps, asks the user before placing an order, removing cart items or writing files, and lets the user decline or cancel a form. Both are built on `@modelcontextprotocol/sdk`.

---

## Architecture

```mermaid
flowchart TD
    Client[Browser] --> MW[Next.js Middleware]
    MW -->|session check| Auth[Auth Routes]
    MW -->|gate token check| Gated[Token-Costing Routes]

    Gated --> Chat[POST /api/chat]
    Gated --> STT[POST /api/stt]
    Gated --> TTS[POST /api/tts]

    Chat --> RL[Rate Limiter]
    RL --> Guard[Input Guard + Image Check]
    Guard --> IR[Intent Router]
    IR --> RC{Response Cache}
    RC -->|HIT| Replay[Stream Replay]
    RC -->|MISS| LLM[AI Provider]

    LLM --> Tools[Intent-Scoped RAG Tools]
    LLM --> Review[Reply Check]
    Tools --> Embed[Gemini Embeddings]
    Embed --> Pine[(Pinecone)]
    Pine --> Supa[(Supabase)]
    Tools --> PG[(Supabase Postgres / Drizzle)]

    STT --> EL[ElevenLabs]
    TTS --> EL

    subgraph MCP
        Host[mcp-host: agent loop] --> Server[mcp-server: domain tools]
    end
```

| Layer         | Responsibility                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| Middleware    | Session cookie check, access-gate HMAC verification, route protection                                                 |
| API routes    | Strict Zod request schema (user/assistant roles only, size caps, magic-byte image check, sanitized prompt fields), per-IP sliding-window rate limits (chat, STT, TTS, access gate), prompt-injection input guard (English + 5 languages), reply check after streaming (false cart claims get a correction note; prompt leaks and unverified prices are logged), request ids and one JSON audit log line per chat request |
| Intent router | Classifies user message into 10 types, selects minimal tool subset for the model call                                 |
| Cache         | Exact-match response replay for first messages (FIFO-50, 5-min TTL), keyed by intent, language and weather band       |
| AI provider   | Vercel AI SDK `streamText` with multi-step tool execution, message history compression                                |
| RAG           | Embed → Pinecone vector search → Supabase enrichment, with category detection and price filtering                     |
| Data          | Supabase Postgres through Drizzle ORM: users, sessions, cart and orders in the `flavorjet` schema, the menu catalog and restaurant metadata in `public` (read only from the app) |
| Voice         | Server-proxied ElevenLabs STT/TTS with rate limits, size/type/language checks, timeout and error mapping              |

---

## Tech Stack

| Category           | Technologies                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **Frontend**       | Next.js 16.1.6 (App Router, Turbopack), React 19.2.3, TypeScript 5, Tailwind CSS 4, Framer Motion                      |
| **AI and RAG**     | Vercel AI SDK 6, `@ai-sdk/google` + `@ai-sdk/anthropic` + `@ai-sdk/openai`, `@google/genai` (embeddings), Pinecone 7.1 |
| **Voice**          | ElevenLabs Scribe v1 (STT), Turbo v2.5 (TTS), server-side proxied                                                      |
| **Auth and Data**  | Own session auth (scrypt passwords, `auth_session` cookie), Supabase Postgres via node-postgres (`pg`) + Drizzle ORM 0.45 (menu, users, carts, orders) |
| **Infrastructure** | Cloudinary (image hosting), Zod (request validation)                                                                  |
| **MCP**            | `@modelcontextprotocol/sdk` 1.x, stdio transport, elicitation + sampling support                                      |
| **Testing**        | Vitest 4.1 + Testing Library + happy-dom (unit/component), Playwright 1.60 (e2e)                                       |

---

## Local Setup

```bash
git clone <repo-url> && cd flavorjet-v2
npm install
```

### Required Environment Variables

Create `.env.local` at the project root. The app degrades gracefully — omitted optional vars disable the corresponding feature, they do not crash the server.

| Variable                        | Gates                                                                    |
| ------------------------------- | ------------------------------------------------------------------------ |
| `AI_PROVIDER`                   | Model selection (`google` / `openai` / `anthropic`, default: `google`)   |
| `GOOGLE_GENERATIVE_AI_API_KEY`  | Chat completions + embeddings (required if provider is `google`)         |
| `OPENAI_API_KEY`                | Chat (required if provider is `openai`)                                  |
| `ANTHROPIC_API_KEY`             | Chat (required if provider is `anthropic`)                               |
| `ANTHROPIC_BASE_URL`            | Gateway base URL for Claude, without `/v1` (optional)                    |
| `PINECONE_API_KEY`              | RAG vector search                                                        |
| `PINECONE_INDEX_NAME`           | RAG index name                                                           |
| `RERANK_MODEL`                  | Pinecone rerank model (optional, default `pinecone-rerank-v0`; `bge-reranker-v2-m3` or `off` also work) |
| `NEXT_PUBLIC_SUPABASE_URL`      | Menu data (client) — bare project URL, e.g. `https://xxx.supabase.co`, **no** `/rest/v1/` suffix (the client library appends that itself) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Menu data (client)                                                       |
| `SUPABASE_URL`                  | Menu data (server) — same bare-URL rule as above                        |
| `SUPABASE_SERVICE_ROLE_KEY`     | Menu data (server, service role)                                         |
| `DATABASE_URL`                  | Postgres connection for users, sessions, cart, orders and menu reads. Use the Supabase **transaction pooler** string (port `6543`), the same one locally and on Vercel |
| `ELEVENLABS_API_KEY`            | Voice STT + TTS (optional)                                               |
| `ELEVENLABS_VOICE_ID`           | TTS voice selection (optional, defaults to Sarah)                        |
| `ACCESS_GATE_SECRET`            | HMAC signing for access-gate cookies (optional)                          |
| `ACCESS_GATE_ADMIN_SECRET`      | Lets you rotate the access code through `/api/access-gate/admin` (optional) |
| `NEXT_PUBLIC_APP_URL`           | Origin allowed to call the API routes (optional, defaults to `http://localhost:3000`) |
| `CLOUDINARY_CLOUD_NAME`         | Image uploads (optional)                                                 |
| `CLOUDINARY_API_KEY`            | Image uploads (optional)                                                 |
| `CLOUDINARY_API_SECRET`         | Image uploads (optional)                                                 |
| `CRON_SECRET`                   | Protects `/api/cron/keep-alive`. Only needed on Vercel, where it is sent to the cron job automatically (random string, 16 or more letters and digits) |
| `OPENWEATHERMAP_API_KEY`        | Weather-aware recommendations (optional) — also requires the browser to grant location permission on `/order-ai`; denied/blocked permission fails silently by design, no error shown |

### Database Initialization

Local and production use the same Supabase project, so there is no local database file to create or keep in sync.

```bash
npm run db:migrate                   # Create or update the flavorjet schema (users, sessions, cart, orders); safe to re-run
npx tsx src/lib/rag/seed-vectors.ts  # Embed menu items into Pinecone (run once)
```

The menu tables in the `public` schema are managed in Supabase and are only read by the app. The old local SQLite data was imported once, with a script that is no longer in the repo (see the git history if you need it). `src/db/sql/lock-down-legacy-public-tables.sql` records the row level security change applied to the older `public` tables.

### Run

```bash
npm run dev       # http://localhost:3000 (Turbopack)
npm run build     # Production build
npm start         # Serve production build
```

---

## Deploying to Vercel

The app needs no local files, so it deploys as it is. `vercel.json` sets the function region to `hnd1` (Tokyo, next to the Supabase database, because every request makes several queries) and one daily cron job. `package.json` pins Node 24.

1. Import the GitHub repository in Vercel (framework Next.js, no build settings to change).
2. Add the same variables as in `.env.local` under Settings, Environment Variables. Differences for production:
   - `DATABASE_URL`: the Supabase transaction pooler string (port `6543`).
   - `NEXT_PUBLIC_APP_URL`: the production origin, for example `https://flavorjet.vercel.app`.
   - `CRON_SECRET`: a new random string. Vercel sends it as `Authorization: Bearer <value>` to the cron job.
3. Deploy. Rotate the access code with `POST /api/access-gate/admin` once it is live.

**Keep-alive cron.** Free Supabase projects are paused after a week with little activity. Once a day (`0 3 * * *`, UTC; Vercel's Hobby plan may start it any time within that hour) Vercel calls `GET /api/cron/keep-alive`. The route checks the secret, reads one row from the menu in Supabase and runs one tiny query on the Pinecone index, then answers `{"supabase":"ok","pinecone":"ok"}` (status 502 if either fails, so the failed run shows in the Vercel logs). One call covers both the site and the AI, which use the same Supabase project.

The hero videos in `public/videos` are 1080p, silent and about 12 MB in total, so the project stays far below Vercel's upload limits.

---

## Access Gate

This is an intentional cost-protection mechanism, not an incomplete auth system.

The AI chat, STT, and TTS routes consume real API credits per request. The gate prevents unbounded spend from anonymous visitors while keeping the demo fully functional for interviewers.

> **Trying the live demo?** Email gokulan90800@gmail.com for a temporary access code.

How it works:

1. A rotating access code is stored in one row of the Supabase table `flavorjet.access_gate_code` with a configurable TTL. Setting a new code replaces the old one.
2. On successful code entry at `/gate`, the server issues an HMAC-SHA256-signed cookie with a time-boxed expiry, and the page reloads so the cookie is used straight away.
3. The Next.js middleware (`src/proxy.ts`) verifies this cookie with timing-safe comparison before forwarding requests to `/api/chat`, `/api/stt`, `/api/tts`.
4. All non-AI routes (menu, cart, checkout, orders, auth) remain fully open, no gate required.
5. Local development and production use the same Supabase database, so they share one code. There is nothing else to set up: rotate the code with `POST /api/access-gate/admin` (header `x-admin-secret`, body `{"code": "...", "ttlMinutes": 120}`).

---

## Trade-offs

**One Postgres for everything** - Users, sessions, carts and orders live in their own `flavorjet` schema in the same Supabase project as the menu, so local development and production run the same code against the same kind of database, and there is no copy of the menu to keep in sync. The app reads the menu tables but never writes them. Cart and order rows keep plain menu ids without foreign keys, so re-seeding the menu in Supabase is never blocked, and orders keep name and price snapshots. The flavorjet tables have row level security on and are not exposed through the Supabase Data API; the app reaches them over a direct pooled connection. The trade-off is a network round trip on every query instead of a local file read, which is why list pages batch their lookups into a few queries.

**In-memory caches and rate limits instead of Redis:** The response cache and the rate limiter keep their state in memory (FIFO eviction, TTL expiry, idle keys swept) rather than in an external store. For a single-instance deployment this is simpler and faster; the trade-off is that state is lost on redeploy and isn't shared across instances, so limits apply per instance. Acceptable here because cache entries are short-lived (5-minute TTL) and a cache miss costs one extra model call, not data loss.

---

## Testing

```bash
npm test                 # Vitest, single run
npm run test:watch       # Vitest, watch mode
npm run test:coverage    # Vitest + V8 coverage report

npm run test:e2e         # Playwright, headless Chromium
npm run test:e2e:ui      # Playwright, interactive mode

npm run eval:guard       # Red-team cases against the input guard (offline), prints a pass rate
npm run eval:live        # Same cases against the real model (needs the API key, uses a few tokens)
npm run eval:rerank      # Menu search with and without reranking on labelled queries (uses Pinecone rerank requests)
```

Unit and component tests run against an in-memory Postgres (PGlite, `src/test/db.ts`) built from the real migration files, with mocked Next.js modules. The MCP server test is opt-in because it logs in and places orders on the shared database: `MCP_LIVE_TEST=1 npx vitest run packages/mcp-server`. The chat route has its own test (`src/app/api/chat/route.test.ts`) that runs the real handler with a fake model and fake menu tools, so validation, the input guard, the cache, the reply check, rate limits and logging are covered without any API calls. E2E tests run against a live dev server (9 spec files covering auth, menu, cart, checkout, orders, AI page, profile, layout).

The red-team set (`src/lib/ai/redteam.cases.ts`) holds attack and normal messages. The guard currently blocks 40 of 56 attacks and none of 32 normal messages; the 16 gaps (other scripts, paraphrases, off-topic questions) are listed on purpose and are left to the system prompt and the model, which `eval:live` measures.

The rerank eval (`src/lib/rag/rerank.eval.test.ts`) runs 26 labelled menu queries through the real search. Reranking matches plain search on direct queries (100%) and moves top-1 on vague or negated ones from 70% to 80%; the sample is small, so treat it as a modest gain.

---

## Project Structure

```
src/
├── app/                        Next.js App Router: pages + API routes
│   ├── api/chat/               Streaming LLM endpoint (intent routing, caching, guards)
│   ├── api/stt/                ElevenLabs STT proxy
│   ├── api/tts/                ElevenLabs TTS proxy
│   ├── api/access-gate/        Gate code verification and admin
│   ├── gate/                   Access gate UI (code entry)
│   ├── order-ai/               AI assistant page
│   ├── menu/                   Category browse, item detail, search
│   ├── cart/                   Cart management
│   ├── checkout/               Order placement
│   └── orders/                 Order history
├── lib/
│   ├── ai/                     Provider registry, intent router, system prompt builder, request schema, input guard, reply check, audit log
│   ├── rag/                    Embeddings, Pinecone client, semantic search, reranking, category detection, tool definitions
│   ├── cache/                  Response cache (FIFO, TTL)
│   ├── access-gate/            HMAC session tokens, code store (one Supabase row)
│   ├── security/               Sliding-window rate limiter, client IP helper, XSS sanitization
│   ├── supabase/               Client + typed query modules (menu, restaurant)
│   └── i18n/                   Voice-mode localization strings
├── components/chat/            AI chat UI (30+ components)
├── db/                         Drizzle schema (7 app tables, flavorjet schema), read-only menu schema, Postgres client, SQL migrations, one-time data import
├── actions/                    Server Actions (auth, cart CRUD)
└── proxy.ts                    Middleware: auth + gate enforcement

packages/
├── mcp-server/                 MCP server: ordering domain over stdio (tools, resources, elicitation)
└── mcp-host/                   MCP host: agent loop, step limit, confirmations, sampling delegation

scripts/
└── redteam-live.ts             Runs the red-team cases against the real model (npm run eval:live)
```

---

## License

Personal portfolio project. Not licensed for reuse.

---

Gokulan Periasamy · [github.com/Gokulan001](https://github.com/Gokulan001) · gokulan90800@gmail.com

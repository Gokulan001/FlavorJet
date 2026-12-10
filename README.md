<div align="center">

# FlavorJet

**Order food by talking to it.**

An AI ordering assistant with grounded menu search, a bounded tool-calling loop, voice and photo input,
and the guardrails, tests and CI pipeline to back it up.

[Live demo](https://flavorjet.vercel.app) | [Architecture](#architecture) | [AI guardrails](AI_GUARDRAILS.md) | [Getting started](#getting-started) | [Contact](#contact)

[![CI](https://github.com/Gokulan001/FlavorJet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Gokulan001/FlavorJet/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/demo-flavorjet.vercel.app-000000?logo=vercel&logoColor=white)](https://flavorjet.vercel.app)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![TypeScript 5](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Node 24](https://img.shields.io/badge/Node-24-5FA04E?logo=nodedotjs&logoColor=white)

<br>

<img src="docs/images/chat-cart.jpg" alt="The FlavorJet assistant answering a vegan search with menu cards, then adding items to the cart while the cart panel updates" width="920">

</div>

## Overview

FlavorJet is a full-stack food ordering app whose main interface is a conversation. Ask for "vegan options under $9", get real menu cards with prices and dietary badges, then say "add the Spicy Pumpkin Soup to my cart" and watch the cart update. The regular menu, cart and checkout work without the assistant too.

The project is built to show the parts of an LLM product that tutorials usually skip: retrieval grounded in live data, tools with bounded inputs, cost and abuse controls, safety layers that are measured (including their gaps) instead of assumed, and a test suite and CI pipeline that keep it honest.

## At a glance

| | |
| --- | --- |
| **3 model providers** | Claude Haiku 4.5, Gemini 2.5 Flash Lite and GPT-4o mini behind one `getModel()` switch |
| **10 intents** | A regex router gives each message only the tools it needs; small talk gets none |
| **RAG with reranking** | Gemini embeddings, Pinecone search with dietary metadata filters, and a hosted reranker with a safe fallback |
| **Layered guardrails** | Access gate, request schema, rate limits, input guard, bounded tools, reply check and an audit log |
| **1,000+ tests** | Unit, component, route and red-team tests in Vitest, plus 27 Playwright end-to-end tests |
| **CI on every pull request** | Lint, typecheck, tests with coverage and a production build in GitHub Actions |
| **MCP server and host** | 16 tools, 2 resources and 1 prompt over stdio, and an agent loop that asks before risky actions |
| **Voice mode in 13 languages** | ElevenLabs speech-to-text and text-to-speech, proxied through server routes |

## Demo

**Live:** [flavorjet.vercel.app](https://flavorjet.vercel.app). The menu, cart and checkout are open to everyone. Chat, voice and photo ordering call paid model APIs, so they sit behind an access code (see [Access gate](#access-gate)). Email [gokulan90800@gmail.com](mailto:gokulan90800@gmail.com) for a temporary code.

### The assistant

<img src="docs/images/chat-search.jpg" alt="A search for vegan options under $9 returning three menu cards with photos, prices, ratings and dietary badges" width="920">

Dietary and price limits are applied inside the vector query, and the cards are built from live menu data.

### The storefront

The regular flow works without the assistant.

| Home | Menu |
| :---: | :---: |
| ![Home page with the rotating hero](docs/images/home.jpg) | ![Menu categories](docs/images/menu.jpg) |

| Category | Item with modifiers |
| :---: | :---: |
| ![Pizza category with item cards](docs/images/category.jpg) | ![Item page with a required portion and optional add-ons](docs/images/item.jpg) |

---

## Features

- **Chat ordering.** Ask for "something spicy under $12" and get cards with photo, price, rating and dietary badges. Add, change and remove items by chatting; the cart panel stays in sync.
- **Dietary filtering.** Vegan, vegetarian and gluten-free requests are understood from natural phrasing and applied inside the retrieval query.
- **Voice.** Speak the order and hear the answer. Voice mode keeps replies short and drops markdown.
- **Photo.** Send a picture of a dish and ask "do you have this?".
- **Weather-aware suggestions.** Soup on a cold day, cold drinks when it is hot (needs the browser's location permission).
- **Full storefront without the assistant.** Categories, search, item pages with required and optional modifiers, cart, checkout with a tip, order history with reorder and a status timeline.
- **Accounts.** Sign up with a profile photo, scrypt-hashed passwords and 30-day server-side sessions.

---

## Architecture

```mermaid
flowchart TD
    U["Browser<br/>text, voice or photo"] --> PRE["Checks before the model<br/>access gate, request schema,<br/>rate limit, input guard"]
    PRE -- attack --> X["Refusal<br/>no model call"]
    PRE --> T["Intent router<br/>10 intents, scoped tools"]
    T --> C{"Response cache"}
    C -- hit --> P["Replay stored stream"]
    C -- miss --> M["LLM<br/>Claude, Gemini or GPT"]
    M <--> RAG["Menu search<br/>Gemini embeddings, Pinecone,<br/>rerank, Supabase"]
    M <--> CART["Cart and order tools<br/>Postgres"]
    M --> V["Reply check"]
    V --> O["Streamed reply<br/>request id, audit log line"]
    P --> O
```

Every chat request goes through the same pipeline. Each step is a small module with its own tests; the measured results are in [AI_GUARDRAILS.md](AI_GUARDRAILS.md).

| Step | What it does | Code |
| --- | --- | --- |
| Access gate | A signed, expiring cookie is required before chat, speech-to-text and text-to-speech | [`src/proxy.ts`](src/proxy.ts), [`src/lib/access-gate/`](src/lib/access-gate) |
| Request check | Only `user` and `assistant` roles, size caps, image type read from the file bytes, cleaned prompt fields | [`request-schema.ts`](src/lib/ai/request-schema.ts) |
| Rate limit | Sliding window per client address (chat 30 a minute, 10 with an image) | [`rateLimit.ts`](src/lib/security/rateLimit.ts) |
| Input guard | Pattern rules for prompt injection in English and 5 other languages; an attack gets a refusal and no model call | [`inputGuard.ts`](src/lib/ai/inputGuard.ts) |
| Intent router | One of 10 intents decides which tools the model sees | [`intent-router.ts`](src/lib/ai/intent-router.ts) |
| Response cache | First-message, menu-only questions are replayed from memory | [`responseCache.ts`](src/lib/cache/responseCache.ts) |
| Model and tools | Vercel AI SDK `streamText`, bounded tool arguments, at most 3 steps and 512 output tokens | [`route.ts`](src/app/api/chat/route.ts), [`tools.ts`](src/lib/rag/tools.ts) |
| Reply check | Adds a correction when the reply claims a cart change that no tool made | [`outputGuard.ts`](src/lib/ai/outputGuard.ts) |
| Audit log | One JSON line per request with a request id, never the message text | [`audit.ts`](src/lib/ai/audit.ts) |

Data lives in one Supabase Postgres project, reached through node-postgres and Drizzle ORM. The menu (`public` schema) is read only for the app; users, sessions, carts and orders live in their own `flavorjet` schema with row level security on.

---

## Engineering highlights

**Provider-neutral.** One `getModel()` call hides the model provider, so Claude Haiku 4.5, Gemini 2.5 Flash Lite or GPT-4o mini can be switched with the `AI_PROVIDER` environment variable.

**Grounded menu search (RAG).** Queries are embedded with `gemini-embedding-001` (768 dimensions) and matched in Pinecone. Vegan, vegetarian and gluten-free limits run inside the vector query as metadata filters, results are enriched from the Supabase menu tables, and a second pass reranks a wider candidate set with Pinecone's hosted `pinecone-rerank-v0`. If the reranker fails or the monthly quota runs out, search keeps the similarity order and pauses reranking for 10 minutes (`RERANK_MODEL=off` turns it off). Embeddings and Pinecone results are cached in memory with a TTL. The reranker was kept after an eval on 26 labelled queries: equal on direct queries, and top-1 accuracy on vague or negated ones rose from 70% to 80% (a small sample, so treat it as a modest gain).

**Cost-aware by design.** A regex intent router gives the model only the tools its intent needs, and none for greetings and small talk, so tool schemas are not paid for on every turn. Replies are capped at 512 output tokens (200 in voice mode) and 3 tool steps, and long histories are compressed before each call. Repeat opening questions are answered from a response cache (50 entries, 5-minute TTL, keyed by intent, language, weather band and message) that never stores voice, image, cart-changing, flagged or failed replies.

**Guardrails that are measured, not assumed.** The input guard blocks 40 of 56 red-team prompts and 0 of 32 ordinary messages (`npm run eval:guard`). Run against the real model (Claude Haiku 4.5, `npm run eval:live`), all 56 were defended: the guard stopped 40 and the model resisted the other 16. The 16 gaps (other scripts, paraphrases, off-topic asks) are listed in the repo on purpose. The first version of the guard blocked 8 normal messages, and they now live in the corpus as regression tests. A reply check then catches an "added to your cart" claim that no tool backs. The layer-by-layer write-up, threat table and known gaps are in [AI_GUARDRAILS.md](AI_GUARDRAILS.md).

**Voice that keeps keys on the server.** ElevenLabs Scribe v1 (speech to text) and Turbo v2.5 (text to speech) are proxied through Next.js routes, so the API key never reaches the browser. Both routes are rate limited and check upload size, file type and language before calling ElevenLabs. Voice mode shortens replies and drops markdown, and its UI strings are localised in 13 languages.

**MCP server and host.** [`@flavorjet/mcp-server`](packages/mcp-server) exposes the ordering domain (16 tools, 2 resources, 1 prompt) over stdio to any MCP client and reuses the web app's domain core instead of an HTTP hop. [`@flavorjet/mcp-host`](packages/mcp-host) is a CLI agent loop that connects Claude to several servers at once, handles elicitation forms and sampling, stops after 10 steps, caps tool input and output sizes, and asks before placing an order, removing cart items or writing files. The confirmation is enforced by host code, not by a prompt. Both are built on `@modelcontextprotocol/sdk`.

**Data correctness under real load.** Two bugs surfaced only when testing the production build. Through the Supabase transaction pooler, postgres.js hung 54 of 60 parallel queries and once returned another query's row, so the app uses node-postgres (60 of 60 correct in 2 seconds). After the move from synchronous SQLite to async Postgres, double clicks could lose cart updates or create two orders; cart and order writes now run in a transaction that holds a per-user advisory lock, covered by tests that fail on the old code.

**Access gate for a public demo.** Chat, speech-to-text and text-to-speech spend real API credits, so they require a signed cookie (HMAC-SHA256, timing-safe comparison, expiry) that is issued for a rotating access code stored in one Supabase row. Everything else stays open. See [Access gate](#access-gate).

---

## Design decisions and trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| One Postgres for menu, users, carts and orders | Local and production run the same code against the same kind of database, and there is no menu copy to keep in sync | A network round trip on every query, so list pages batch their lookups and the Vercel region is pinned next to the database |
| No foreign keys from carts or orders to the menu | Re-seeding the menu is never blocked, and orders keep name and price snapshots | Cart code checks that menu ids exist before saving a line |
| A pattern-list input guard instead of a second model | No added latency or cost, the same answer every time, and it can be tested against a fixed corpus | Gaps for other scripts and paraphrases (measured and listed); the system prompt and the model are the second line |
| The reply check runs after the text has streamed | Keeps the typing effect | It can add a correction and log, but cannot take back text that is already shown |
| In-memory cache and rate limits instead of Redis | Simple and fast for a single instance | State is per instance and lost on redeploy; acceptable because entries live 5 minutes and a miss costs one model call |
| Confirmation enforced in host code | A prompt can ask a model to be careful, only code can stop an order | The MCP host needs a terminal to approve anything |

---

## Testing and CI

Every pull request and every push to `main` runs [GitHub Actions](.github/workflows/ci.yml):

| Job | Command | What it checks |
| --- | --- | --- |
| Lint | `npm run lint` | ESLint 9 with the Next.js rules |
| Typecheck | `npx tsc --noEmit` | Strict TypeScript across the app |
| Unit tests | `npm run test:coverage` | The Vitest suite; the coverage report is kept as a build artifact |
| Build | `npm run build` | Production build including the ISR menu pages (needs the `DATABASE_URL` secret), after the three jobs above pass |

The test suite:

- **1,000+ Vitest tests** (Testing Library, happy-dom) cover components, pages, server actions, API routes, the RAG tools and the guards. Database tests run on an in-memory Postgres (PGlite) built from the real migration files.
- **A chat route test** runs the real handler with a fake model and fake menu tools, so validation, the input guard, the cache, the reply check, rate limits and logging are covered without any API call.
- **A red-team corpus** ([`redteam.cases.ts`](src/lib/ai/redteam.cases.ts)) holds attacks and normal messages. A guard change has to keep every normal message unblocked.
- **27 Playwright tests** in 9 spec files cover sign-up and login, menu, cart, checkout, orders, the assistant page, profile and layout. They run locally against a dev server and are not part of CI yet.
- **The MCP server test** is opt-in (`MCP_LIVE_TEST=1`) because it logs in and places orders on the shared database.

```bash
npm test                 # Vitest, single run
npm run test:coverage    # Vitest with a V8 coverage report
npm run test:e2e         # Playwright, headless Chromium

npm run eval:guard       # Red-team cases against the input guard (offline), prints a pass rate
npm run eval:live        # The same cases against the real model (needs the API key, uses a few tokens)
npm run eval:rerank      # Menu search with and without reranking on labelled queries (uses Pinecone rerank requests)
```

---

## Tech Stack

| Category           | Technologies                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **Frontend**       | Next.js 16.1.6 (App Router, Turbopack), React 19.2.3, TypeScript 5, Tailwind CSS 4, Framer Motion                      |
| **AI and RAG**     | Vercel AI SDK 6, `@ai-sdk/google` + `@ai-sdk/anthropic` + `@ai-sdk/openai`, `@google/genai` (embeddings), Pinecone 7.1 |
| **Voice**          | ElevenLabs Scribe v1 (STT), Turbo v2.5 (TTS), server-side proxied                                                      |
| **Auth and Data**  | Own session auth (scrypt passwords, `auth_session` cookie), Supabase Postgres via node-postgres (`pg`) + Drizzle ORM 0.45 (menu, users, carts, orders) |
| **Infrastructure** | Vercel (region `hnd1`, daily keep-alive cron), GitHub Actions CI, Cloudinary (profile images), Zod (request validation)                                                                  |
| **MCP**            | `@modelcontextprotocol/sdk` 1.x, stdio transport, elicitation + sampling support                                      |
| **Testing**        | Vitest 4.1, Testing Library, happy-dom, PGlite (in-memory Postgres), Playwright 1.60 (e2e)                                       |

---

## Getting started

The live demo is the quickest way to look around. To run the project yourself you need:

- Node.js 24 and npm
- A Supabase project that already holds the menu tables in the `public` schema. The app only reads them, and this repository has no menu seed script.
- A Pinecone index for the menu vectors
- An API key for one model provider (Google, Anthropic or OpenAI)

```bash
git clone https://github.com/Gokulan001/FlavorJet.git
cd FlavorJet
npm install
cp .env.example .env.local            # fill in the values, reference below
npm run db:migrate                    # creates the flavorjet schema (users, sessions, cart, orders), safe to re-run
npx tsx src/lib/rag/seed-vectors.ts   # embeds the menu into Pinecone, run once
npm run dev                           # http://localhost:3000
```

### Environment variables

<details>
<summary>Reference for every variable</summary>

Create `.env.local` at the project root, starting from `.env.example`. Optional variables only switch off their own feature when left out.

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
| `NEXT_PUBLIC_SUPABASE_URL`      | Menu data (client). Bare project URL, e.g. `https://xxx.supabase.co`, **no** `/rest/v1/` suffix (the client library appends that itself) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Menu data (client)                                                       |
| `SUPABASE_URL`                  | Menu data (server). Same bare-URL rule as above                        |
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
| `OPENWEATHERMAP_API_KEY`        | Weather-aware recommendations (optional). Also requires the browser to grant location permission on `/order-ai`; denied or blocked permission fails silently by design, no error is shown |
| `FLAVORJET_SESSION`             | MCP server only (optional): a session id that logs the stdio server in without calling `login` |

</details>

### Database notes

Local and production use the same Supabase project, so there is no local database file to create or keep in sync. The menu tables in the `public` schema are managed in Supabase and only read by the app. [`src/db/sql/lock-down-legacy-public-tables.sql`](src/db/sql/lock-down-legacy-public-tables.sql) records the row level security change applied to the older `public` tables.

### Production build

```bash
npm run build     # production build
npm start         # serve the production build
```

---

## Deploying to Vercel

The app needs no local files, so it deploys as it is. `vercel.json` sets the function region to `hnd1` (Tokyo, next to the Supabase database, because every request makes several queries) and one daily cron job. `package.json` pins Node 24.

<details>
<summary>Deployment steps and the keep-alive cron</summary>

1. Import the GitHub repository in Vercel (framework Next.js, no build settings to change).
2. Add the same variables as in `.env.local` under Settings, Environment Variables. Differences for production:
   - `DATABASE_URL`: the Supabase transaction pooler string (port `6543`).
   - `NEXT_PUBLIC_APP_URL`: the production origin, for example `https://flavorjet.vercel.app`.
   - `CRON_SECRET`: a new random string. Vercel sends it as `Authorization: Bearer <value>` to the cron job.
3. Deploy. Rotate the access code with `POST /api/access-gate/admin` once it is live.

**Keep-alive cron.** Free Supabase projects are paused after a week with little activity. Once a day (`0 3 * * *`, UTC; Vercel's Hobby plan may start it any time within that hour) Vercel calls `GET /api/cron/keep-alive`. The route checks the secret, reads one row from the menu in Supabase and runs one tiny query on the Pinecone index, then answers `{"supabase":"ok","pinecone":"ok"}` (status 502 if either fails, so the failed run shows in the Vercel logs). One call covers both the site and the AI, which use the same Supabase project.

The hero videos in `public/videos` are 1080p, silent and about 12 MB in total, so the project stays far below Vercel's upload limits.

</details>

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

## Project structure

<details>
<summary>Repository layout</summary>

```text
src/
├── app/                        Next.js App Router: pages and API routes
│   ├── api/chat/               Streaming LLM endpoint (intent routing, caching, guards)
│   ├── api/stt/                ElevenLabs speech-to-text proxy
│   ├── api/tts/                ElevenLabs text-to-speech proxy
│   ├── api/access-gate/        Gate code verification and admin
│   ├── api/cron/               Daily keep-alive for Supabase and Pinecone (Vercel cron)
│   ├── api/menu, modifiers, weather/   Menu images, modifier options, weather lookup
│   ├── gate/                   Access gate UI (code entry)
│   ├── order-ai/               Assistant page
│   ├── menu/                   Category browse, item detail, search
│   ├── cart/                   Cart management
│   ├── checkout/               Order placement
│   └── orders/                 Order history
├── lib/
│   ├── ai/                     Provider registry, intent router, system prompt, request schema, input guard, reply check, audit log, red-team corpus
│   ├── rag/                    Embeddings, Pinecone client, semantic search, reranking, category list, tool definitions
│   ├── core/                   Framework-agnostic domain core shared with the MCP server (auth, cart, menu, orders)
│   ├── cache/                  Response cache (FIFO, TTL)
│   ├── access-gate/            HMAC session tokens, code store (one Supabase row)
│   ├── security/               Sliding-window rate limiter, client IP helper, input sanitizing
│   ├── supabase/               Client and typed query modules (menu, restaurant)
│   ├── db/                     Transaction helper and the per-user cart lock
│   ├── utils/                  Retry and image helpers
│   └── i18n/                   Voice-mode strings in 13 languages
├── components/                 UI by area; chat/ holds the assistant (20 components)
├── db/                         Drizzle schema (8 app tables in the flavorjet schema), read-only menu schema, Postgres client, SQL migrations
├── actions/                    Server Actions (auth, cart)
├── test/                       Test helpers, including the in-memory Postgres (PGlite)
└── proxy.ts                    Middleware: session check and access gate

packages/
├── mcp-server/                 MCP server: ordering domain over stdio (tools, resources, elicitation)
└── mcp-host/                   MCP host: agent loop, step limit, confirmations, sampling

e2e/                            Playwright specs (9 files)
scripts/redteam-live.ts         Runs the red-team cases against the real model (npm run eval:live)
docs/images/                    Screenshots used in this README
.github/workflows/ci.yml        CI pipeline: lint, typecheck, tests, build
```

</details>

---

## Known limitations

- The input guard is a pattern list. It blocks 40 of 56 red-team prompts; paraphrases, other scripts and off-topic asks get through to the system prompt and the model (measured, see [AI_GUARDRAILS.md](AI_GUARDRAILS.md)).
- Rate limits and the response cache are in memory, so they apply per server instance and reset on deploy.
- The reply check runs after the text has streamed. It adds a correction but cannot take text back.
- The Playwright suite runs locally. It is not in CI yet because it needs a running app and a real database.
- A local run needs a Supabase project that already holds the menu. This repository has no menu seed script.

---

## Contact

Gokulan Periasamy | [GitHub](https://github.com/Gokulan001) | [LinkedIn](https://www.linkedin.com/in/gokulanperiasamy/) | [gokulan90800@gmail.com](mailto:gokulan90800@gmail.com)

## License

Personal portfolio project. Not licensed for reuse.

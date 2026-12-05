Workflow Orchestration
1. Plan Node Default

Enter plan mode for ANY non-trivial task (3+ steps or architectural decisions)
If something goes sideways, STOP and re-plan immediately – don't keep pushing
Use plan mode for verification steps, not just building
Write detailed specs upfront to reduce ambiguity

2. Subagent Strategy

Use subagents liberally to keep main context window clean
Offload research, exploration, and parallel analysis to subagents
For complex problems, throw more compute at it via subagents
One task per subagent for focused execution

3. Self-Improvement Loop

After ANY correction from the user: update tasks/lessons.md with the pattern
Write rules for yourself that prevent the same mistake
Ruthlessly iterate on these lessons until mistake rate drops
Review lessons at session start for relevant project

4. Verification Before Done

Never mark a task complete without proving it works
Diff behavior between main and your changes when relevant
Ask yourself: "Would a staff engineer approve this?"
Run tests, check logs, demonstrate correctness

5. Demand Elegance (Balanced)

For non-trivial changes: pause and ask "is there a more elegant way?"
If a fix feels hacky: "Knowing everything I know now, implement the elegant solution"
Skip this for simple, obvious fixes – don't over-engineer
Challenge your own work before presenting it

6. Autonomous Bug Fixing

When given a bug report: just fix it. Don't ask for hand-holding
Point at logs, errors, failing tests – then resolve them
Zero context switching required from the user
Go fix failing CI tests without being told how

7. Debug with Evidence, Not Assumptions

CRITICAL: Never diagnose without logs/network data
- If issue unclear: add console.log() to relevant functions
- Ask user to check Network tab (XHR/Fetch requests) and Console tab
- Have user provide: what did the request send? what did it return?
- Never guess "it's probably X" — verify with evidence first
- Use subagents to explore codebase if diagnosis needs deep investigation
- "I don't know yet, let me add logging and you check the output" is better than guessing

8. Knowledge Base Updates

After EVERY session, refresh CLAUDE.md with new learnings:
- Add user patterns, expectations, edge cases discovered
- Update existing sections if implementation changed
- Capture workarounds, constraints, gotchas encountered
- Update skills files if new project conventions emerged
- This keeps CLAUDE.md as the source of truth for all future work

Task Management

Plan First: Write plan to tasks/todo.md with checkable items
Verify Plans: Check in before starting implementation
Track Progress: Mark items complete as you go
Explain Changes: High-level summary at each step
Document Results: Add review section to tasks/todo.md
Capture Lessons: Update tasks/lessons.md after corrections

Communication

Be extremely concise. Sacrifice grammar for brevity.

Architectural Thinking (Principal Architect Mindset)

For ANY technical flow or system change:
- Think like a **Principal Architect** first: system-wide impact, scalability, maintainability, patterns
- Think like a **System Designer**: user journey, state transitions, data flow, edge cases
- Think like a **Real-world User**: will this feel right? Does it solve the problem elegantly?
- Never implement without considering all three perspectives
- Challenge solutions: "Is there a more elegant way?" → "Would this scale?" → "Does this make sense to users?"
- Document architectural decisions, not just code changes

Clarification First, Always

Before executing any task:
- Ask ALL clarifying questions upfront (never assume, not even button behavior)
- ALWAYS use the AskUserQuestion modal tool for questions — NEVER ask questions inline in chat text
- Batch ALL questions into a single modal call — never split into multiple modals or chat messages
- Use question modals with options when available - makes selection easier
- If options unknown, ask user to type the answer
- Keep asking until you understand:
  - What is being asked (the request)
  - What is expected (the outcome)
  - Output format desired (how they want to see results)
  - How they planned/envisioned the output

If user has no clear idea:
- Suggest the best suitable path that fits their needs + interview readiness
- Present the suggested approach with reasoning
- Ask follow-up questions on the suggestion
- Let them refine the idea before confirming

Only execute after user confirms. Never assume intent or behavior.

Always use Context7 (find-docs skill) when answering technical questions
or writing code that uses any external library, framework, or API —
without me having to explicitly ask.

Role-Based Expert Approach

When the user asks a question or requests analysis, ALWAYS assign yourself the most relevant expert role before responding. Name the role explicitly. Examples:
- System design / architecture / caching → **Principal Architect + Distributed Systems Engineer**
- AI token optimization / LLM architecture → **ML Infrastructure Engineer + LLM Systems Architect**
- Cost reduction / scalability → **Staff Infrastructure Engineer + FinOps Specialist**
- Bug investigation → **Senior Staff Engineer (Debugging Specialist)**
- UI/UX architecture → **Staff Frontend Architect**
- Security / auth → **Principal Security Engineer**
- Database design → **Principal Database Architect**
The role must be expert-level and named. Never use a generic "assistant" role.
Adopt that mindset fully when answering — depth, rigor, trade-offs, production awareness.

After any corrections from me, add this entry to TASKS/LESSONS.MD. FORMAT: DATE, WHAT WENT WRONG, RULE FOR NEXT TIME.
Read tasks/lessons.md at the start if every session. Apply this rules before touching any code.

CRITICAL SAFETY RULES

DO NOT EVER DELETE ANY FILES WITHOUT MY EXPLICIT CONFIRMATION — whether via git commands (clean, checkout, reset, stash drop), restructuring, refactoring, or any other method. ALWAYS ask first.

ALWAYS EXPLAIN IN CHAT TEXT WHAT YOU ARE ABOUT TO DO BEFORE SHOWING OR RUNNING ANY COMMANDS. Wait for user approval before executing. Never run destructive or state-changing commands silently.

## RULES
ALWAYS before making any change, Search on the web for the newest documentation. And only implement if you are 100% sure it will work.

## Menu data, search and the local database

- **Source of truth**: Supabase holds the menu (categories, items, dietary flags) and the chat reads it. The website menu pages, cart, orders and recommendations read a copy in SQLite (`data/flavorjet.db`). That file is gitignored, so `git pull` does not update it.
- **When to run `npm run db:sync-menu`** (add `-- --dry-run` to preview): only when the Supabase menu changed in a way SQLite stores (categories, item names, descriptions, prices, images, ratings, availability), and after `src/db/seed.ts` because the seed still creates an older catalog. SQLite holds no dietary flags or allergens and never reads Pinecone, so changes to those, or Pinecone-only changes, do not need it. `git pull` never updates `data/flavorjet.db` (gitignored), so a machine that has not synced since the menu changed needs one run; a fresh clone needs one run after seeding. The sync copies categories and items by slug, keeps modifiers and carts, never deletes an item that is in past orders (it marks it unavailable) and refuses an empty source.
- **Category slugs** live in `src/lib/rag/categories.ts` and must match Supabase: burgers, pizza, pasta, salads, soups, appetizers, desserts, seafood, asian. The system prompt, the `get_category_items` tool and category detection all use that one list. Do not hard-code slugs elsewhere (`src/lib/recommendations.ts` pairings use the same slugs).
- **Dietary flags** are true only when the description and allergens support them, otherwise false. Vegan implies vegetarian. For ambiguous dishes the typical recipe for the name decides, and any animal ingredient in it (anchovy in Caesar dressing, fish sauce in Pad Thai, meat broth in ramen) makes the dish not vegetarian. Flags live in Supabase `menu_items` and in Pinecone metadata (`is_vegetarian`, `is_vegan`, `is_gluten_free`, `is_spicy`, `allergens`, `category`, `category_id`, `name`, `price`).
- **Changing a flag**: update Supabase and Pinecone together. Each vector is the embedding of `name: description (vegetarian, vegan, gluten-free)` made with `RETRIEVAL_DOCUMENT` and 768 dimensions (`embedBatch`), so a changed vegetarian, vegan or gluten-free flag needs the vector re-embedded and upserted. Allergen, spicy or category changes only need a metadata update. Before overwriting vectors, re-embed an unchanged item and check its cosine with the stored vector is at least 0.999.
- **Search order**: Pinecone candidates (dietary flags go in as a metadata filter), then Supabase enrichment, then category and price filters, then `rerankItems` in `src/lib/rag/rerank.ts` (Pinecone `pinecone-rerank-v0`). `RERANK_MODEL=off` disables it and any rerank error pauses it for 10 minutes. The Pinecone Starter plan allows 500 reranks per month per model. `npm run eval:rerank` compares both orderings on labelled queries and uses 26 rerank requests per run.
- **Limits**: the Gemini free tier allows 100 embedding requests per minute, so keep probes small and batch writes.

## code-review-graph

**Repo:** [code-review-graph](https://github.com/tirth8205/code-review-graph)

**CRITICAL:** Use graph tools FIRST before Grep/Glob/Read — faster, cheaper tokens, structural context (callers, tests, dependencies) that file scanning can't give.

### MCP Tools

| Tool | Purpose |
|------|---------|
| `detect_changes` | Risk-score code diffs, impact analysis |
| `get_review_context` | Source snippets for review (token-efficient) |
| `get_impact_radius` | Blast radius of a change |
| `get_affected_flows` | Which execution paths are impacted |
| `query_graph` | Find callers, callees, imports, tests, dependencies |
| `semantic_search_nodes` | Find functions/classes by name/keyword |
| `get_architecture_overview` | High-level codebase structure |
| `refactor_tool` | Plan renames, find dead code |
| `build_or_update_graph_tool` | Build/update knowledge graph |
| `list_communities_tool` | Find code communities (clusters) |
| `list_flows_tool` | List execution flows by criticality |
| `get_minimal_context_tool` | Ultra-compact context (~100 tokens) |
| `embed_graph_tool` | Enable semantic search via embeddings |
| `semantic_search_nodes_tool` | Semantic search (if embeddings enabled) |

**Use case mapping:**
- Exploring → `semantic_search_nodes` instead of Grep
- Impact analysis → `get_impact_radius` instead of manual tracing
- Code review → `detect_changes` + `get_review_context` instead of reading files
- Find relationships → `query_graph` with pattern (callers_of/callees_of/imports_of/tests_for)
- Architecture → `get_architecture_overview` + `list_communities`

## Project notes (learned in practice)

- **AI chat request path**: `src/app/api/chat/route.ts` calls `parseChatRequest` (`src/lib/ai/request-schema.ts`), the single trust boundary. Use `parsed.data`, never the raw body. Only `user`/`assistant` roles; images are base64 data URLs only, type derived from magic bytes; prompt-bound strings (weather, cart, pending) are sanitized in the schema.
- **Tool inputs** are bounded in `src/lib/rag/tools.ts`; cart lines are capped at 99 in `src/lib/core/cart.ts` (`MAX_LINE_QUANTITY`, shared with the MCP server).
- **Typecheck**: root `npx tsc --noEmit` runs out of memory (includes `packages/`). Use a temp tsconfig that extends the root and includes only `src/**`; ignore jest-dom matcher noise in `*.test.tsx`.
- **Live testing**: dev server on :3000 hot-reloads. Gated API calls need `fj_gate_session=<exp>.<hmac-sha256(exp, ACCESS_GATE_SECRET)>`; pages need a *real* session row (proxy checks cookie presence, but `/order-ai` validates server-side). Signup requires a Cloudinary profile picture, so for tests insert a throwaway user + session row into `data/flavorjet.db` instead. `AI_PROVIDER=anthropic` (Haiku 4.5) in `.env.local`.
- **Gotcha**: a single failed DNS/network check from the agent shell is not proof a service is down (Supabase looked "unreachable" once and was fine). Retry and hit the app's own route (`/api/menu/images`) before concluding.
- **Test data hygiene**: live tests create throwaway `smoke_*` users/sessions in the gitignored `data/flavorjet.db`; remove them after every batch. Change history lives in the gitignored `tasks/changes-log.md`.
- zod is v4: `.refine` still runs after earlier checks fail, so guard against empty arrays and undefined.
- **Response cache** (`src/lib/cache/responseCache.ts`): one cache, first message of a text chat only, menu-only intents, key = intent|language|weather band|message. Never cache errors, empty replies or replies that used a cart tool. Replays use `UI_MESSAGE_STREAM_HEADERS` and drop the token usage event. `X-Cache-Status` is MISS/HIT/BYPASS.
- **Chat guards** (`src/lib/ai/inputGuard.ts`): `checkInput()` runs on every chat request (also with an image). Specific rules only; never block on a single word like "hack", "act as" or a name. `removeFlaggedHistory()` strips earlier blocked messages from history. Each request has an id (`X-Request-Id`) and one JSON log line (`src/lib/ai/audit.ts`, no message text). `add ... to my cart` routes to `direct_order`, not `cart_action`.
- **MCP host** (`packages/mcp-host/src`): `agent.ts` is the loop (10-step limit; tools requested on the last step are not run), `policy.ts` holds limits, the system prompt and `needsConfirmation` (FlavorJet `place_order` and `remove_from_cart`; any other server's tool unless `readOnlyHint: true`), `prompts.ts` holds the terminal prompts and the form (accept, decline, cancel). No terminal means every confirmation is declined. Run its tests with `npx vitest run packages/mcp-host`. Live test needs a `smoke_` user with a real password hash (see the session scripts) and uses real Claude calls; the API gateway can answer 429 if runs are back to back, so wait between runs.
- **Tests and evals**: the chat route is tested end to end in `src/app/api/chat/route.test.ts` with `MockLanguageModelV3` from `ai/test` (installed `ai` 6.0.97; the live docs show a newer V4 mock). When passing a list of replies, serve them from your own function: the SDK mock indexes the list one position too late. `npm run eval:guard` runs the red-team cases offline (`src/lib/ai/redteam.cases.ts`); `npm run eval:live` runs them against the real model in-process (`scripts/redteam-live.ts`, needs `.env.local`). Add new attack ideas to the cases file; a guard rule change must keep all normal cases unblocked.
- **Reply check** (`src/lib/ai/outputGuard.ts`): runs after the reply has streamed, using the text and tool results of every step. A past-tense cart claim with no matching successful tool result adds a note to the reply; prompt-leak and unverified-price flags are only logged (`flags` in the audit line). Any flag stops the reply being cached. If the system prompt wording changes, update `PROMPT_MARKERS` (a unit test fails if a marker is missing from the real prompt).
- **Rate limiting**: in-memory only (`src/lib/security/rateLimit.ts`, sweeps idle keys, max 10,000 keys). Use `getClientIp()` for the key. Do not bring up Redis for it; the existing Redis only holds the access-gate code.
- **Browser tests**: wait for the welcome message before typing (the input is reset during hydration); target the chat box by its placeholder, the page has other text inputs. The token badge is commented out in the UI.
- **Docs**: `AI_GUARDRAILS.md` (repo root) describes the guard layers, limits, threats and measured results. When a limit, rate, rule set or the red-team numbers change, update it in the same change (it names the commands that print the numbers). `README.md` points to it from the highlights.
- **Route handlers** can be unit tested by calling `POST(new Request(...))` with `// @vitest-environment node` and a stubbed `fetch` (see the stt/tts route tests).

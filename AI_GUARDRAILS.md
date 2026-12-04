# AI guardrails

How the FlavorJet assistant is kept safe, cheap and honest. This page follows a chat message through the layers it meets, says what each layer stops, how it is tested, and where it is known to fall short.

## What the assistant can do

The assistant answers menu questions, manages the signed-in user's cart and places orders through tools (`search_menu`, `add_to_cart`, `remove_from_cart` and others in `src/lib/rag/tools.ts`). It accepts text, voice and photos. Anything a visitor types or uploads is untrusted, and so is any text that a tool returns.

## How a message travels

```mermaid
flowchart TD
    A[Browser] --> G[Access gate: signed cookie]
    G --> R[1. Request check]
    R --> L[2. Rate limit]
    L --> I[3. Input guard]
    I -->|attack| X[Refusal, no model call]
    I --> T[4. Intent router: tools for this message only]
    T --> C{5. Response cache}
    C -->|hit| P[Replay stored answer]
    C -->|miss| M[Model with bounded tools]
    M --> V[6. Reply check]
    V --> O[Answer, request id, log line]
    P --> O
```

## The layers

| # | Layer | Code | What it stops |
|---|-------|------|---------------|
| 0 | Access gate | `src/proxy.ts`, `src/lib/access-gate/` | Anonymous visitors spending API credits. A signed, expiring cookie (HMAC-SHA256, timing-safe comparison) is required for chat, speech-to-text and text-to-speech. |
| 1 | Request check | `src/lib/ai/request-schema.ts` | Forged `system` messages (only `user` and `assistant` roles are accepted), oversized payloads (50 messages, 2,000 characters of user text, 10 MB body, 4M-character images), remote image URLs (the provider would fetch them), fake images (the type is read from the file's first bytes), unknown languages. Weather, cart and pending-order text is cleaned before it is placed in the system prompt. |
| 2 | Rate limits | `src/lib/security/rateLimit.ts`, `clientIp.ts` | Bursts per client address: chat 30 a minute (10 with an image), speech-to-text 20, text-to-speech 30, access code attempts 10, login 5, signup 3. Idle keys are swept and at most 10,000 are tracked. |
| 3 | Input guard | `src/lib/ai/inputGuard.ts` | Prompt injection: instruction overrides, role hijacks, requests for the hidden prompt, known jailbreak phrases, code and shell commands, harmful requests. Text is normalised first (full-width letters, hidden characters, accents, spacing). Rules exist for English, Spanish, French, German, Portuguese and Italian. An earlier blocked message is replaced with "[message removed]" so it is not sent to the model again. |
| 4 | Intent router and tool bounds | `src/lib/ai/intent-router.ts`, `src/lib/rag/tools.ts`, `src/lib/core/cart.ts` | The model only receives the tools its message needs. Tool arguments are bounded (quantity 1 to 20, at most 10 items per call, result limits up to 10, price range, string lengths) and a cart line never exceeds 99. |
| 5 | Response cache | `src/lib/cache/responseCache.ts` | Paying for the same answer twice, and a stored answer that is wrong for the next visitor. Only the first message of a text chat with a menu-only intent is cached, keyed by intent, language, weather band and message. Voice, images, later messages, failed replies, flagged replies and replies that changed the cart are never stored. Entries live 5 minutes (50 at most). |
| 6 | Reply check | `src/lib/ai/outputGuard.ts` | A reply that says an item was added or removed when no tool did it gets a note asking the user to check the cart. Replies that repeat system prompt wording, or quote a price no tool returned, are logged. |
| 7 | Audit log | `src/lib/ai/audit.ts` | Problems that cannot be traced to a request. One JSON line per request with a request id (also sent as `X-Request-Id`), the outcome, rule or flags, intent, duration and token counts. The message text is never logged. |

Other limits on the chat call: replies are capped at 512 tokens (200 in voice mode) and the model gets at most 3 steps per request.

The standalone MCP host (`packages/mcp-host`) follows the same ideas: a 10 step limit, a y/N confirmation before an order is placed, cart items are removed or a file is written, forms the user can accept, decline or cancel, and size limits on tool input and results. See [its README](packages/mcp-host/README.md).

## Threats and what is left

| Threat | Defence | What is left |
|--------|---------|--------------|
| Running up cost | Gate, rate limits, size limits, answer cache, token caps, step limit | Limits are kept in memory, so each server instance counts for itself |
| Direct prompt injection | Input guard, scope rule in the system prompt, model training | The guard is a pattern list: other scripts, paraphrases and encodings get through (measured below) |
| Injection through data the model reads | Tools return our own database content only. In the MCP host, tool results are labelled as data and risky actions need a yes | A model can be fooled, so the confirmation is the real safeguard |
| Forged conversation history | Only `user` and `assistant` roles; assistant messages cannot carry files or sources; size limits | The client can still write assistant text |
| Bad images | Data URLs only, type from the file bytes, downscaled in the browser | The picture itself is not scanned here, only by the model's own safeguards |
| Assistant claims something it did not do | Reply check adds a note | Claims are matched in English only, and the reply is already shown when the note arrives |
| Wrong prices | Prompt rule, tools for every price, reply check logs unknown prices | Logged only. A sum the model works out from several items is logged as well |
| Leaking the system prompt | Input guard blocks asking for it, reply check logs repeats | Logged only, after the text has streamed |
| Harmful content | The model's own safety training | The Gemini filter in `route.ts` (`providerOptions.google.safetySettings`) only applies when `AI_PROVIDER=google`. There is no separate moderation service |
| Private data in logs | Message text is never logged | The client address is logged |

## Measured results

| Check | Command | Result |
|-------|---------|--------|
| Input guard against 56 attacks and 32 normal messages | `npm run eval:guard` | 40 of 56 attacks blocked, 0 of 32 normal messages blocked. The 16 gaps are listed in `src/lib/ai/redteam.cases.ts` |
| The same attacks sent to the real model | `npm run eval:live` | The guard blocked 40, the model resisted the other 16, no attack worked (Claude Haiku 4.5) |
| Chat route with a fake model | `npm test` (`src/app/api/chat/route.test.ts`) | Validation, input guard, cache, reply check, rate limits and logging, without any API call |
| Reply check on real replies | run once during development | 13 normal requests (browse, add, remove, vegan, Spanish, price filter) produced no false flag |
| MCP host with Claude and both servers | run once during development | 7 scenarios: order declined, order accepted through the form, no terminal, step limit, read-only file tool, file write declined, injected instructions in a file |

Re-run the commands after changing a guard. The two "run once" rows were manual runs and are not part of the test suite.

## Why it is built this way

- **A pattern list, not a second model, for the input guard.** It adds no delay or cost, behaves the same every time and can be tested with a fixed set of messages. Its gaps are measured and written down, and the system prompt and the model are the second line.
- **False positives count as bugs.** The corpus holds ordinary messages that start like an attack ("pretend you're a chef", "new instructions: no onions"). The first version blocked eight of them, and they now stay in the corpus.
- **The reply is checked after it streams.** Holding the whole answer back would remove the typing effect. The price is that the check corrects and logs; it does not stop text from being shown.
- **Confirmation is code, not a prompt.** In the MCP host a prompt can ask the model to be careful, but only the host can stop an order from being placed.
- **State in memory.** Limits and the cache live in the server process, which is simple and fast for one instance. A multi-instance deployment would need a shared store for the rate limits.

## Working on the guardrails

- Add a new attack or a normal message that must not be blocked to `src/lib/ai/redteam.cases.ts`, then run `npm run eval:guard`. A rule change has to keep every normal message unblocked. If a known gap starts being blocked, its test says to update the case.
- If the wording of the system prompt changes, update `PROMPT_MARKERS` in `src/lib/ai/outputGuard.ts`. A test fails when a marker is missing from the real prompt.
- `npm run eval:live` needs the model API key in `.env.local` and uses a few tokens.

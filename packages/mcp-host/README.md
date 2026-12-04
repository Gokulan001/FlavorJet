# @flavorjet/mcp-host

A minimal **MCP host** (client): a CLI agent loop that connects Claude to multiple MCP
servers at once, merges their tools into a single registry, and handles the two
request types a real host has to implement — **elicitation** (interactive forms) and
**sampling** (LLM-on-behalf-of-server). It's the consuming end of the protocol, as
opposed to [`@flavorjet/mcp-server`](../mcp-server), which is the exposing end.

## Capabilities

- **Multi-server orchestration** — connects to two independent stdio MCP servers concurrently:
  - `flavorjet` — spawns `@flavorjet/mcp-server` (`packages/mcp-server/src/stdio.ts`) via `npx tsx`, exposing FlavorJet's ordering domain (login, menu, cart, orders).
  - `fs` — spawns the official `@modelcontextprotocol/server-filesystem`, sandboxed to `packages/mcp-host/sandbox/`.
- **Namespaced tool registry** — every tool from every connected server is merged into a single registry, named `serverId:toolName` (e.g. `flavorjet:login`) so two servers can never collide on a tool name. Claude doesn't allow colons in tool names, so each name is translated to `serverId__toolName` when offered to the model, and translated back when the host dispatches the real call.
- **Agent loop:** streams Claude's reply to the terminal as it's generated; whenever Claude asks to use a tool, the host calls it on the right server, feeds the result back, and keeps going until Claude has a final answer. The loop stops after 10 model calls so it cannot run up cost, and it does not run the tools requested in the last allowed step.
- **Confirmation before risky actions:** the host asks `Allow this action? [y/N]` before `place_order` and `remove_from_cart` on the FlavorJet server, and before any tool on another server that is not marked read-only (for the filesystem server that means every write). Answering anything other than yes, or running without a terminal, declines the action, and the model is told so.
- **Elicitation handler:** lets a server pause mid-call and ask the user for structured input, e.g. `place_order` requesting a delivery address. The host turns the requested fields into terminal prompts, checks each answer (type, length, minimum and maximum), lets the user decline the form or type `/cancel`, and shows the answers for review before sending them. A required field is never sent empty.
- **Sampling handler:** lets a server ask the host's LLM to generate text on its behalf (the MCP "sampling" capability). The host forwards the request to Claude, limits the answer to 1,000 tokens and returns the completion.
- **Limits on tool traffic:** tool input over 10,000 characters is refused, and a tool result over 8,000 characters is cut before it goes back to the model. The system prompt tells the model that tool results are data, not instructions.
- **Shared secrets** — loads `ANTHROPIC_API_KEY` (and optional `ANTHROPIC_BASE_URL`) from the monorepo's root `.env.local`, not a package-local env file.

## Architecture

```mermaid
flowchart LR
    User["Your query"] --> Host["mcp-host<br/>(agent loop)"]
    Host <-->|tool calls & results| Claude["Claude"]
    Host <-->|MCP over stdio| FJ["FlavorJet server"]
    Host <-->|MCP over stdio| FS["Filesystem server"]
    FJ -.->|interactive prompts & LLM requests| Host
    FS -.->|interactive prompts & LLM requests| Host
```

## Setup

```bash
# from repo root — npm workspaces
npm install
```

Add to the repo-root `.env.local`:

```
ANTHROPIC_API_KEY=sk-ant-...
# optional, for a proxy or alternate endpoint
ANTHROPIC_BASE_URL=
```

## Run

```bash
cd packages/mcp-host
npm start -- "Ping the flavorjet server."
```

The query is passed as a command-line argument; if you leave it out, it defaults to `"Ping the flavorjet server."`.

Example queries that exercise both servers and elicitation:

```bash
npm start -- "Log in as demo (password demo1234), add a margherita pizza to my cart, then place the order."
npm start -- "List the files in the sandbox directory."
```

Placing an order shows a confirmation first (`[confirm] flavorjet__place_order {...}`, answer `y` to continue). The tool call then triggers an elicitation form on the terminal for the delivery address and tip. The questions use stderr and stdin, and stdout only carries Claude's text. When there is no terminal (input piped from a file or closed), every confirmation is declined.

## How the agent loop works

1. Connect to every server in `SERVERS`, call `listTools()` on each, and merge the results into the registry (including each tool's `readOnlyHint`).
2. Build the Anthropic `tools` array from the merged registry (namespaced names).
3. Start with the CLI query as the first `user` message, plus a short system prompt.
4. Loop, at most 10 times (`runAgent` in `src/agent.ts`):
   - Stream `anthropic.messages.stream(...)`, printing text deltas live.
   - If `stop_reason !== "tool_use"`, the answer is final: stop.
   - Otherwise, for every `tool_use` block: reject unknown tools and oversized input, ask the user first if the tool needs confirmation, call the tool on the owning client, cut an oversized result, and collect a `tool_result` (an `is_error` result for rejections, declines and thrown errors).
   - Push all results back as one `user` turn and loop again. In the last allowed step the requested tools are not run.
5. Print a one-line summary (steps, tool calls, declined actions, tokens) and close every client connection, also after an error.

The loop takes the model call, the tool call and the confirmation as inputs, so the rules above are tested without Claude, a terminal or an MCP server.

## Project structure

```
packages/mcp-host/
├── src/
│   ├── index.ts     Wiring: server connections, tool registry, elicitation and sampling handlers, Claude streaming
│   ├── agent.ts     The agent loop (step limit, confirmations, size limits)
│   ├── policy.ts    Limits, system prompt, which tools need confirmation
│   ├── prompts.ts   Terminal prompts: reading answers, y/N confirmation, elicitation form
│   └── *.test.ts    Unit tests for the three modules above
├── sandbox/          Scratch directory exposed to the `fs` server (gitignored, not source)
├── package.json
└── tsconfig.json
```

Run the tests from the repo root with `npx vitest run packages/mcp-host`.

## Adding another server

Add an entry to the `SERVERS` array in `src/index.ts`:

```ts
const SERVERS: ServerConfig[] = [
  { id: "flavorjet", command: "npx", args: ["tsx", flavorjetEntry] },
  {
    id: "fs",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", sandboxDir],
  },
  // { id: "my-server", command: "npx", args: ["tsx", "path/to/my-server.ts"] },
];
```

Every tool the new server exposes is picked up automatically. Tools of a new server ask for confirmation unless the server marks them with `readOnlyHint: true`.

## Notes & limitations

- Model is hardcoded to `claude-haiku-4-5` for both the agent loop and sampling responses — no model-selection flag.
- One-shot CLI: each run is a single query / single conversation. There's no REPL or persisted multi-turn session across invocations.
- Tool results are passed to the model as they are (after the size cut). The system prompt tells it not to follow instructions found in them, and risky actions still need a yes from the user, but a model can be fooled, so the confirmation is the real safeguard.
- The confirmation is a plain y/N on the terminal. It shows the tool's arguments, but a tool call with empty arguments (such as `place_order` before the form) shows `{}`.

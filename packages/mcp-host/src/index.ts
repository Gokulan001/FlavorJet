import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CreateMessageRequestSchema, ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import Anthropic from "@anthropic-ai/sdk";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { config } from "dotenv";
import { runAgent, type AssistantBlock } from "./agent";
import { SYSTEM_PROMPT, clampSamplingTokens, contentToText, needsConfirmation } from "./policy";
import { collectForm, confirmToolCall, createPrompter } from "./prompts";

const MODEL = "claude-haiku-4-5";

// Load .env.local from repo root
const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, "../../../.env.local"), quiet: true });

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Add it to the repo-root .env.local.");
  process.exit(1);
}

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL });

// Questions and answers use stderr and stdin; stdout only carries the model's text
const prompter = createPrompter(process.stdin, process.stderr);

const flavorjetEntry = resolve(here, "../../mcp-server/src/stdio.ts");
const sandboxDir = resolve(here, "../sandbox");

type ServerConfig = {
  id: string;
  command: string;
  args: string[];
};

const SERVERS: ServerConfig[] = [
  { id: "flavorjet", command: "npx", args: ["tsx", flavorjetEntry] },
  {
    id: "fs",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", sandboxDir],
  },
];

type ToolEntry = {
  serverId: string;
  client: Client;
  toolName: string;
  description: string;
  inputSchema: object;
  annotations?: { readOnlyHint?: boolean };
};

const registry = new Map<string, ToolEntry>();
const clients: Client[] = [];

// Connect to every server and build the merged, namespaced registry.
for (const cfg of SERVERS) {

  const transport = new StdioClientTransport({
    command: cfg.command,
    args: cfg.args,
    stderr: "inherit",
  });

  const client = new Client(
    { name: "mcp-host", version: "0.1.0" },
    {
      capabilities: {
        elicitation: { form: {} },
        sampling: {},
      }
    },
  );

  await client.connect(transport);

  // A server can pause a tool call and ask the user for details. The user can answer, decline or cancel.
  client.setRequestHandler(ElicitRequestSchema, async (request) => {
    const params = request.params;
    // This host only advertises form requests
    if (params.mode === "url") return { action: "decline" };
    return collectForm(prompter.ask, params.message, params.requestedSchema as Parameters<typeof collectForm>[2]);
  });

  // A server can ask this host to call the model for it. The size of the answer is limited.
  client.setRequestHandler(CreateMessageRequestSchema, async (request) => {
    const { messages, maxTokens, systemPrompt } = request.params;
    const limit = clampSamplingTokens(maxTokens);
    console.error(`\n[sampling] ${cfg.id} asked for up to ${maxTokens ?? "default"} tokens, using ${limit}`);

    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: limit,
      system: systemPrompt,
      messages: messages.map((m) => ({ role: m.role, content: contentToText(m.content) })),
    });

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");

    console.error(`[sampling result] ${text}`);

    return {
      role: "assistant",
      content: { type: "text", text },
      model: MODEL,
      stopReason: response.stop_reason ?? "end_turn",
    };
  });

  clients.push(client);

  const { tools } = await client.listTools();
  for (const t of tools) {
    registry.set(`${cfg.id}:${t.name}`, {
      serverId: cfg.id,
      client,
      toolName: t.name,
      description: t.description ?? "",
      inputSchema: (t.inputSchema ?? { type: "object", properties: {} }) as object,
      annotations: t.annotations,
    });
  }
  console.error(`Connected to ${cfg.id} (${tools.length} tools).`);
}

// Build the tools array the Claude API needs.
// Claude tool names must match ^[a-zA-Z0-9_-]{1,128}$, so colons are invalid.
// We replace "serverId:toolName" with "serverId__toolName" for Claude,
// then reverse the substitution when looking up in the registry.
const anthropicTools: Anthropic.Tool[] = Array.from(registry.entries()).map(
  ([namespacedName, entry]) => ({
    name: namespacedName.replace(":", "__"),
    description: entry.description,
    input_schema: entry.inputSchema as Anthropic.Tool["input_schema"],
  }),
);

// Claude sends "flavorjet__ping"; the registry key is "flavorjet:ping"
const registryKey = (modelName: string) => modelName.replace("__", ":");

// Read the user's query from the command line, e.g.: npm start "Log in as demo / demo1234 and show my cart"
const userQuery = process.argv[2] ?? "Ping the flavorjet server.";
console.error(`\nQuery: ${userQuery}\n`);

try {
  const result = await runAgent(userQuery, {
    // Streams the reply so text prints as it is written
    llm: async (messages) => {
      const stream = anthropic.messages.stream({
        model: MODEL,
        max_tokens: 4096,
        system: SYSTEM_PROMPT,
        tools: anthropicTools,
        messages: messages as Anthropic.MessageParam[],
      });
      stream.on("text", (delta) => process.stdout.write(delta));

      const response = await stream.finalMessage();
      process.stdout.write("\n");
      return {
        content: response.content as unknown as AssistantBlock[],
        stopReason: response.stop_reason,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      };
    },
    hasTool: (name) => registry.has(registryKey(name)),
    needsConfirmation: (name) => {
      const entry = registry.get(registryKey(name));
      return !entry || needsConfirmation(entry.serverId, entry.toolName, entry.annotations);
    },
    confirm: (name, input) => confirmToolCall(prompter.ask, name, input),
    callTool: async (name, input) => {
      const entry = registry.get(registryKey(name));
      if (!entry) throw new Error(`Unknown tool: ${name}`);
      return JSON.stringify(await entry.client.callTool({ name: entry.toolName, arguments: input }));
    },
    log: (line) => console.error(line),
  });

  console.error(
    `\n[done] ${result.steps} step(s), ${result.toolCalls} tool call(s), ${result.declined} declined, ` +
      `${result.inputTokens} input and ${result.outputTokens} output tokens.`,
  );
  if (!result.finished) process.exitCode = 1;
} catch (err) {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  prompter.close();
  for (const c of clients) await c.close();
}

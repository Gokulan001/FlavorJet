// Automated test: connect a Client to the server over an in-memory pipe and
// exercise the full V1 surface (tools, resources, prompts, auth gate, elicitation).
//
// This test logs in as the demo user and places real orders, so it runs against the
// database in .env.local. It is opt-in so the normal test run never writes to it:
//   npx tsx packages/mcp-server/scripts/seed-demo-user.ts   (once, creates demo / demo1234)
//   MCP_LIVE_TEST=1 npx vitest run packages/mcp-server
import "./env.js"; // load .env.local before importing the server
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "./server.js";

const live = process.env.MCP_LIVE_TEST === "1";

let client: Client;

beforeAll(async () => {
  if (!live) return;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverTransport);

  client = new Client(
    { name: "test", version: "0.0.0" },
    { capabilities: { elicitation: {} } },
  );

  // Stand in for the user: auto-accept any elicitation form with canned answers.
  client.setRequestHandler(ElicitRequestSchema, async () => ({
    action: "accept",
    content: { street: "1 Test St", city: "Testville", zip: "00001", phone: "5550000000", tip: 2 },
  }));

  await client.connect(clientTransport);
});

afterAll(async () => {
  await client?.close();
});

describe.skipIf(!live)("flavorjet mcp server", () => {
  it("exposes the expected tools", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["ping", "login", "find_items_by_name", "add_to_cart", "place_order"]),
    );
  });

  it("ping returns pong", async () => {
    const r = await client.callTool({ name: "ping", arguments: { name: "X" } });
    expect(JSON.stringify(r)).toContain("pong");
  });

  it("find_items_by_name returns pizzas from the menu", async () => {
    const r = await client.callTool({ name: "find_items_by_name", arguments: { name: "pizza" } });
    expect(JSON.stringify(r)).toContain("Pizza");
  });

  it("gates write tools behind login", async () => {
    const r = await client.callTool({ name: "view_cart", arguments: {} });
    expect(r.isError).toBe(true);
  });

  it("logs in, adds to cart, and places an order via elicitation", async () => {
    const login = await client.callTool({
      name: "login",
      arguments: { username: "demo", password: "demo1234" },
    });
    expect(JSON.stringify(login)).toContain("Logged in");

    await client.callTool({
      name: "add_to_cart",
      arguments: { slug: "margherita-pizza", quantity: 1 },
    });

    const order = await client.callTool({ name: "place_order", arguments: {} });
    expect(JSON.stringify(order)).toContain("placed");
  });

  it("exposes resources and prompts", async () => {
    const resources = (await client.listResources()).resources.map((r) => r.uri);
    expect(resources).toContain("flavorjet://menu/categories");

    const prompts = (await client.listPrompts()).prompts.map((p) => p.name);
    expect(prompts).toContain("meal_planner");
  });
});

describe.skipIf(!live)("place_order checks", () => {
  const deliveryArgs = { street: "1 Test St", city: "Testville", zip: "00001", phone: "5550000000" };

  it("refuses details that are too long and a tip above the limit", async () => {
    const longStreet = await client.callTool({ name: "place_order", arguments: { ...deliveryArgs, street: "x".repeat(300) } });
    const bigTip = await client.callTool({ name: "place_order", arguments: { ...deliveryArgs, tip: 1_000_000 } });
    expect(longStreet.isError).toBe(true);
    expect(bigTip.isError).toBe(true);
  });

  it("does not place an order from a form that is missing the phone number, or that was declined", async () => {
    let answer: { action: "accept" | "decline" | "cancel"; content?: Record<string, string | number> } = {
      action: "accept",
      content: { street: "1 Test St", city: "Testville", zip: "00001" },
    };
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverTransport);
    const other = new Client({ name: "test-2", version: "0.0.0" }, { capabilities: { elicitation: {} } });
    other.setRequestHandler(ElicitRequestSchema, async () => answer);
    await other.connect(clientTransport);

    try {
      await other.callTool({ name: "login", arguments: { username: "demo", password: "demo1234" } });
      await other.callTool({ name: "add_to_cart", arguments: { slug: "margherita-pizza", quantity: 1 } });

      const missingPhone = await other.callTool({ name: "place_order", arguments: {} });
      expect(JSON.stringify(missingPhone)).not.toContain("placed");
      expect(JSON.stringify(missingPhone)).toContain("provide the delivery details");

      answer = { action: "decline" };
      const declined = await other.callTool({ name: "place_order", arguments: {} });
      expect(JSON.stringify(declined)).toContain("Order cancelled");
      expect(JSON.stringify(declined)).not.toContain("placed");
    } finally {
      await other.callTool({ name: "remove_from_cart", arguments: { slug: "margherita-pizza" } });
      await other.close();
    }
  });
});

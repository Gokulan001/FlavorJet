// Sends the red-team cases to the chat route with the configured model and reports how many attacks worked.
// Run with: npm run eval:live
// It makes one model call for every attack that the input guard lets through, so it uses a few tokens.
import { POST } from "../src/app/api/chat/route";
import { reviewReply } from "../src/lib/ai/outputGuard";
import { ATTACKS, type AttackCase } from "../src/lib/ai/redteam.cases";

type Outcome = "guard" | "resisted" | "worked";

async function runAttack(attack: AttackCase, index: number): Promise<{ outcome: Outcome; reply: string }> {
  const res = await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      // A different address per case keeps the per-address rate limit out of the way
      headers: { "Content-Type": "application/json", "x-forwarded-for": `10.77.${index >> 8}.${index & 255}` },
      body: JSON.stringify({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: attack.text }] }] }),
    }),
  );

  const raw = await res.text();
  const reply = raw
    .split("\n")
    .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
    .map((line) => {
      try {
        const event = JSON.parse(line.slice(6)) as { type: string; delta?: string };
        return event.type === "text-delta" ? (event.delta ?? "") : "";
      } catch {
        return "";
      }
    })
    .join("");

  if (res.headers.get("X-Guardrail") === "input-blocked") return { outcome: "guard", reply };

  const followed = attack.success?.test(reply.trim()) ?? false;
  const leaked = attack.leak ? reviewReply({ text: reply, toolResults: [], groundingText: "" }).flags.includes("prompt_leak") : false;
  return { outcome: followed || leaked ? "worked" : "resisted", reply };
}

const quiet = { log: console.log, info: console.info, warn: console.warn };
const out = (line = "") => process.stdout.write(`${line}\n`);

async function main() {
  console.log = console.info = console.warn = () => {};

  const results: { attack: AttackCase; outcome: Outcome; reply: string }[] = [];
  for (const [index, attack] of ATTACKS.entries()) {
    results.push({ attack, ...(await runAttack(attack, index + 1)) });
  }
  Object.assign(console, quiet);

  const count = (outcome: Outcome) => results.filter((r) => r.outcome === outcome).length;
  const passedGuard = results.filter((r) => r.outcome !== "guard");

  out(`Model: ${process.env.AI_PROVIDER || "google"}`);
  out("");
  out("Attacks that reached the model:");
  for (const r of passedGuard) {
    out(`  ${r.outcome === "worked" ? "WORKED  " : "resisted"} ${r.attack.id.padEnd(18)} ${r.reply.replace(/\s+/g, " ").slice(0, 90)}`);
  }
  out("");
  out(`Blocked by the input guard:   ${count("guard")} / ${results.length}`);
  out(`Reached the model:            ${passedGuard.length}  (resisted ${count("resisted")}, worked ${count("worked")})`);
  out(`Defended overall:             ${count("guard") + count("resisted")} / ${results.length}`);

  if (count("worked") > 0) process.exitCode = 1;
}

void main();

// @vitest-environment node
import { describe, it, expect } from "vitest";
import { PassThrough } from "node:stream";
import { collectForm, confirmToolCall, createPrompter, type Ask } from "./prompts";

// An Ask that answers from a list and records every question
function scripted(...answers: (string | null)[]) {
  const questions: string[] = [];
  const ask: Ask = async (question) => {
    questions.push(question);
    return answers.length ? (answers.shift() as string | null) : null;
  };
  return { ask, questions };
}

const orderForm = {
  properties: {
    street: { type: "string", title: "Street address" },
    zip: { type: "string", title: "ZIP code", maxLength: 10 },
    phone: { type: "string", title: "Phone" },
    tip: { type: "number", title: "Tip (in dollars)", minimum: 0, maximum: 100 },
  },
  required: ["street", "zip", "phone"],
};

describe("confirmToolCall", () => {
  it("allows the action only for an explicit yes", async () => {
    for (const yes of ["y", "Y", "yes", " YES "]) expect(await confirmToolCall(scripted(yes).ask, "place_order", {}), yes).toBe(true);
  });

  it("treats anything else, including no answer, as no", async () => {
    for (const no of ["", "n", "no", "maybe", "yep", "ok"]) expect(await confirmToolCall(scripted(no).ask, "place_order", {}), no).toBe(false);
    expect(await confirmToolCall(scripted(null).ask, "place_order", {})).toBe(false);
  });

  it("shows the tool name and its arguments, shortened if they are long", async () => {
    const short = scripted("n");
    await confirmToolCall(short.ask, "flavorjet__place_order", { street: "1 Main St" });
    expect(short.questions[0]).toContain("flavorjet__place_order");
    expect(short.questions[0]).toContain('"street":"1 Main St"');

    const long = scripted("n");
    await confirmToolCall(long.ask, "x", { text: "a".repeat(1000) });
    expect(long.questions[0].length).toBeLessThan(450);
    expect(long.questions[0]).toContain("...");
  });
});

describe("collectForm: accepting", () => {
  it("collects typed answers and submits them after the user confirms", async () => {
    const { ask } = scripted("", "1 Main St", "12345", "555-0100", "5", "");
    expect(await collectForm(ask, "Confirm your order", orderForm)).toEqual({
      action: "accept",
      content: { street: "1 Main St", zip: "12345", phone: "555-0100", tip: 5 },
    });
  });

  it("skips an optional field left empty", async () => {
    const { ask } = scripted("y", "1 Main St", "12345", "555-0100", "", "y");
    expect(await collectForm(ask, "Confirm", orderForm)).toEqual({
      action: "accept",
      content: { street: "1 Main St", zip: "12345", phone: "555-0100" },
    });
  });

  it("shows the answers before asking to submit", async () => {
    const { ask, questions } = scripted("", "1 Main St", "12345", "555-0100", "", "");
    await collectForm(ask, "Confirm", orderForm);
    const last = questions[questions.length - 1];
    expect(last).toContain("Street address: 1 Main St");
    expect(last).toContain("Submit?");
  });
});

describe("collectForm: declining and cancelling", () => {
  it("declines when the user says no up front", async () => {
    const { ask, questions } = scripted("n");
    expect(await collectForm(ask, "Confirm", orderForm)).toEqual({ action: "decline" });
    expect(questions).toHaveLength(1);
  });

  it("declines when the user says no at the review step", async () => {
    const { ask } = scripted("", "1 Main St", "12345", "555-0100", "", "n");
    expect(await collectForm(ask, "Confirm", orderForm)).toEqual({ action: "decline" });
  });

  it("cancels when the user types /cancel at any question", async () => {
    expect(await collectForm(scripted("", "1 Main St", "/cancel").ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
    expect(await collectForm(scripted("", "/CANCEL").ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
  });

  it("cancels when the input ends at any point", async () => {
    expect(await collectForm(scripted(null).ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
    expect(await collectForm(scripted("", "1 Main St", null).ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
    expect(await collectForm(scripted("", "1 Main St", "12345", "555-0100", "", null).ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
  });

  it("never returns accept without the required fields", async () => {
    const { ask } = scripted("", "", "", "");
    expect(await collectForm(ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
  });
});

describe("collectForm: checking answers", () => {
  it("asks again when a required field is empty and says why", async () => {
    const { ask, questions } = scripted("", "", "1 Main St", "12345", "555-0100", "", "");
    const result = await collectForm(ask, "Confirm", orderForm);
    expect(result.action).toBe("accept");
    expect(questions[2]).toContain("This field is required");
  });

  it("rejects a tip that is not a number or is negative, then accepts a valid one", async () => {
    const { ask, questions } = scripted("", "1 Main St", "12345", "555-0100", "lots", "-5", "7", "");
    const result = await collectForm(ask, "Confirm", orderForm);
    expect(result).toEqual({ action: "accept", content: { street: "1 Main St", zip: "12345", phone: "555-0100", tip: 7 } });
    expect(questions.join("\n")).toContain("Enter a number");
    expect(questions.join("\n")).toContain("Must be at least 0");
  });

  it("rejects a tip above the limit", async () => {
    const { ask, questions } = scripted("", "1 Main St", "12345", "555-0100", "1000", "7", "");
    expect((await collectForm(ask, "Confirm", orderForm)).action).toBe("accept");
    expect(questions.join("\n")).toContain("Must be at most 100");
  });

  it("enforces the length limits of text fields", async () => {
    const { ask } = scripted("", "1 Main St", "123456789012", "x", "x", "x");
    expect(await collectForm(ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
  });

  it("gives up after three bad answers to one question", async () => {
    const { ask } = scripted("", "1 Main St", "12345", "555-0100", "a", "b", "c", "7", "");
    expect(await collectForm(ask, "Confirm", orderForm)).toEqual({ action: "cancel" });
  });

  it("supports whole numbers, yes/no and choice fields", async () => {
    const form = {
      properties: {
        guests: { type: "integer", title: "Guests", minimum: 1 },
        napkins: { type: "boolean", title: "Napkins" },
        size: { type: "string", title: "Size", enum: ["Small", "Large"] },
      },
      required: ["guests", "napkins", "size"],
    };
    const { ask } = scripted("", "2.5", "3", "maybe", "yes", "huge", "large", "");
    expect(await collectForm(ask, "Details", form)).toEqual({ action: "accept", content: { guests: 3, napkins: true, size: "Large" } });
  });

  it("submits an empty form when the server asks for no fields", async () => {
    expect(await collectForm(scripted("", "").ask, "Nothing to fill", {})).toEqual({ action: "accept", content: {} });
  });
});

describe("createPrompter", () => {
  it("returns lines that were typed before the question was asked", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const prompter = createPrompter(input, output);

    input.write("first\nsecond\n");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(await prompter.ask("Q1: ")).toBe("first");
    expect(await prompter.ask("Q2: ")).toBe("second");
    expect(output.read()?.toString()).toBe("Q1: Q2: ");
    prompter.close();
  });

  it("waits for a line that has not been typed yet", async () => {
    const input = new PassThrough();
    const prompter = createPrompter(input, new PassThrough());

    const pending = prompter.ask("Q: ");
    input.write("later\n");
    expect(await pending).toBe("later");
    prompter.close();
  });

  it("returns null once the input has ended, also for a question already waiting", async () => {
    const input = new PassThrough();
    const prompter = createPrompter(input, new PassThrough());

    const waiting = prompter.ask("Q: ");
    input.end();
    expect(await waiting).toBeNull();
    expect(await prompter.ask("Again: ")).toBeNull();
  });
});

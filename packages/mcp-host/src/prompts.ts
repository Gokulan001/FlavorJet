import * as readline from "node:readline";

// Asks one question and returns the typed line, or null when the input has ended
export type Ask = (question: string) => Promise<string | null>;

export interface Prompter {
  ask: Ask;
  close: () => void;
}

// Lines are queued as they arrive, so answers that are piped in before a question is asked are not lost
export function createPrompter(input: NodeJS.ReadableStream & { isTTY?: boolean }, output: NodeJS.WritableStream): Prompter {
  const interactive = Boolean(input.isTTY);
  const rl = readline.createInterface({ input, output: interactive ? output : undefined, terminal: interactive });

  const queue: string[] = [];
  let waiting: ((line: string | null) => void) | null = null;
  let ended = false;

  rl.on("line", (line) => {
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(line);
    } else {
      queue.push(line);
    }
  });
  rl.on("close", () => {
    ended = true;
    waiting?.(null);
    waiting = null;
  });

  return {
    ask(question) {
      output.write(question);
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => {
        waiting = resolve;
      });
    },
    close: () => rl.close(),
  };
}

// No answer counts as no, so a run without a terminal never approves anything
export async function confirmToolCall(ask: Ask, toolName: string, input: Record<string, unknown>): Promise<boolean> {
  const args = JSON.stringify(input);
  const shown = args.length > 300 ? `${args.slice(0, 300)}...` : args;
  const answer = await ask(`\n[confirm] ${toolName} ${shown}\n  Allow this action? [y/N]: `);
  return answer !== null && /^y(es)?$/i.test(answer.trim());
}

interface FormField {
  type?: string;
  title?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  enum?: string[];
}

export type FormValue = string | number | boolean;

export type FormResult =
  | { action: "accept"; content: Record<string, FormValue> }
  | { action: "decline" }
  | { action: "cancel" };

const MAX_ATTEMPTS = 3;
const DEFAULT_MAX_LENGTH = 500;
const YES = /^(y|yes|true)$/i;
const NO = /^(n|no|false)$/i;

function parseField(raw: string, field: FormField): { value: FormValue } | { error: string } {
  const text = raw.trim();

  if (field.enum?.length) {
    const match = field.enum.find((option) => option.toLowerCase() === text.toLowerCase());
    return match ? { value: match } : { error: `Choose one of: ${field.enum.join(", ")}` };
  }

  if (field.type === "boolean") {
    if (YES.test(text)) return { value: true };
    if (NO.test(text)) return { value: false };
    return { error: "Answer yes or no" };
  }

  if (field.type === "number" || field.type === "integer") {
    const number = Number(text);
    if (!Number.isFinite(number)) return { error: "Enter a number" };
    if (field.type === "integer" && !Number.isInteger(number)) return { error: "Enter a whole number" };
    if (field.minimum !== undefined && number < field.minimum) return { error: `Must be at least ${field.minimum}` };
    if (field.maximum !== undefined && number > field.maximum) return { error: `Must be at most ${field.maximum}` };
    return { value: number };
  }

  if (field.minLength !== undefined && text.length < field.minLength) return { error: `Must be at least ${field.minLength} characters` };
  if (text.length > (field.maxLength ?? DEFAULT_MAX_LENGTH)) return { error: `Must be at most ${field.maxLength ?? DEFAULT_MAX_LENGTH} characters` };
  return { value: text };
}

// Turns a server's form request into terminal questions. The user can decline the whole form,
// cancel at any question with /cancel, and review the answers before they are sent.
export async function collectForm(
  ask: Ask,
  message: string,
  schema: { properties?: Record<string, FormField>; required?: string[] },
): Promise<FormResult> {
  const start = await ask(`\n[form] ${message}\n  Fill in this form? [Y/n]: `);
  if (start === null) return { action: "cancel" };
  if (NO.test(start.trim())) return { action: "decline" };

  const required = schema.required ?? [];
  const content: Record<string, FormValue> = {};

  for (const [name, field] of Object.entries(schema.properties ?? {})) {
    const label = field.title ?? name;
    const isRequired = required.includes(name);
    let problem = "";
    let done = false;

    for (let attempt = 0; attempt < MAX_ATTEMPTS && !done; attempt++) {
      const answer = await ask(`${problem ? `  ! ${problem}\n` : ""}  ${label}${isRequired ? "" : " (optional)"}: `);
      if (answer === null || answer.trim().toLowerCase() === "/cancel") return { action: "cancel" };

      if (answer.trim() === "") {
        if (!isRequired) {
          done = true;
        } else {
          problem = "This field is required";
        }
        continue;
      }

      const parsed = parseField(answer, field);
      if ("error" in parsed) {
        problem = parsed.error;
        continue;
      }
      content[name] = parsed.value;
      done = true;
    }

    if (!done) return { action: "cancel" };
  }

  const summary = Object.entries(content)
    .map(([name, value]) => `    ${schema.properties?.[name]?.title ?? name}: ${value}`)
    .join("\n");
  const submit = await ask(`\n  Your answers:\n${summary || "    (none)"}\n  Submit? [Y/n]: `);
  if (submit === null) return { action: "cancel" };
  if (NO.test(submit.trim())) return { action: "decline" };

  return { action: "accept", content };
}

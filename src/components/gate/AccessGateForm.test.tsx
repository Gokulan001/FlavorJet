import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

let query = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query),
}));

import AccessGateForm from "./AccessGateForm";

const assign = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  query = "";
  assign.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { assign } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

async function submitCode(response: Response | Error) {
  vi.stubGlobal("fetch", response instanceof Error ? vi.fn().mockRejectedValue(response) : vi.fn().mockResolvedValue(response));
  render(<AccessGateForm />);
  await userEvent.type(screen.getByPlaceholderText("Access code"), "abcd1234");
  await userEvent.click(screen.getByRole("button", { name: /unlock/i }));
}

describe("AccessGateForm", () => {
  it("does a full page load to the requested page after a correct code", async () => {
    query = "redirect=%2Forder-ai%3Ftab%3D1";
    await submitCode(Response.json({ ok: true }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/order-ai?tab=1"));
  });

  it.each(["https://evil.example/steal", "//evil.example", "/\\evil.example", "javascript:alert(1)"])(
    "ignores the off-site redirect %s",
    async (target) => {
      query = `redirect=${encodeURIComponent(target)}`;
      await submitCode(Response.json({ ok: true }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith("/order-ai"));
    },
  );

  it("shows the server error and stays on the page for a wrong code", async () => {
    await submitCode(Response.json({ error: "Invalid access code." }, { status: 401 }));
    expect(await screen.findByText("Invalid access code.")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /unlock/i })).toBeEnabled();
  });

  it("shows a network error and lets the visitor retry", async () => {
    await submitCode(new Error("offline"));
    expect(await screen.findByText("Network error. Please try again.")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });
});

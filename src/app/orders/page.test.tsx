import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/link", () => import("@/test/mocks/next-link"));
vi.mock("next/headers", () => import("@/test/mocks/next-headers"));
vi.mock("next/navigation", () => import("@/test/mocks/next-navigation"));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const { default: OrdersPage } = await import("./page");
const { resetTestDb, queryOne } = await import("@/test/db");
const { clearMockHeadersAndCookies } = await import("@/test/mocks/next-headers");
const { createAuthSession } = await import("@/lib/auth");

async function createUser(username: string): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO users (username, email, password) VALUES (?, ?, ?) RETURNING id",
    [username, `${username}@test.com`, "hash:salt"],
  );
  return row!.id;
}

async function insertOrder(
  userId: number,
  total: number,
  status: string = "confirmed",
): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO orders (user_id, status, total, tip) VALUES (?, ?, ?, 0) RETURNING id",
    [userId, status, total],
  );
  return row!.id;
}

async function renderPage() {
  const elem = await OrdersPage();
  return render(elem as React.ReactElement);
}

beforeEach(async () => {
  await resetTestDb();
  clearMockHeadersAndCookies();
});

describe("OrdersPage", () => {
  it("renders the empty-state view when unauthenticated", async () => {
    await renderPage();
    expect(screen.getByText(/No orders yet/i)).toBeInTheDocument();
    const browseLink = screen.getByRole("link", { name: /Browse Menu/i });
    expect(browseLink.getAttribute("href")).toBe("/menu");
  });

  it("renders the empty-state view when authenticated but no orders exist", async () => {
    const userId = await createUser("alice");
    await createAuthSession(userId);
    await renderPage();
    expect(screen.getByText(/No orders yet/i)).toBeInTheDocument();
  });

  it("renders one order card per row, each linking to /orders/{id}", async () => {
    const userId = await createUser("alice");
    await createAuthSession(userId);
    const oneId = await insertOrder(userId, 1000);
    const twoId = await insertOrder(userId, 2500);
    await renderPage();

    const oneLink = document.querySelector(`a[href="/orders/${oneId}"]`);
    const twoLink = document.querySelector(`a[href="/orders/${twoId}"]`);
    expect(oneLink).not.toBeNull();
    expect(twoLink).not.toBeNull();
    expect(screen.getByText(`Order #${oneId}`)).toBeInTheDocument();
    expect(screen.getByText(`Order #${twoId}`)).toBeInTheDocument();
    expect(screen.getByText("$10.00")).toBeInTheDocument();
    expect(screen.getByText("$25.00")).toBeInTheDocument();
  });

  it("applies distinct status badge classes per status", async () => {
    const userId = await createUser("alice");
    await createAuthSession(userId);
    await insertOrder(userId, 1000, "confirmed");
    await insertOrder(userId, 2000, "cancelled");
    await renderPage();

    const confirmedBadge = screen.getByText("confirmed");
    const cancelledBadge = screen.getByText("cancelled");
    expect(confirmedBadge.className).toMatch(/green/);
    expect(cancelledBadge.className).toMatch(/red/);
  });

  it("shows the total order count in the header (singular vs plural)", async () => {
    const userId = await createUser("alice");
    await createAuthSession(userId);
    await insertOrder(userId, 1000);
    await renderPage();
    expect(screen.getByText("1 order")).toBeInTheDocument();
  });
});

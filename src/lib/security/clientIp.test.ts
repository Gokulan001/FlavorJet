import { describe, it, expect } from "vitest";
import { getClientIp } from "./clientIp";

const headers = (h: Record<string, string>) => new Headers(h);

describe("getClientIp", () => {
  it("uses the first x-forwarded-for entry", () => {
    expect(getClientIp(headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1, 10.0.0.2" }))).toBe("203.0.113.5");
  });

  it("falls back to x-real-ip", () => {
    expect(getClientIp(headers({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
  });

  it("returns 'unknown' when no address header is present or the value is empty", () => {
    expect(getClientIp(headers({}))).toBe("unknown");
    expect(getClientIp(headers({ "x-forwarded-for": " " }))).toBe("unknown");
  });

  it("truncates very long values so they cannot bloat rate limit keys", () => {
    expect(getClientIp(headers({ "x-forwarded-for": "a".repeat(500) }))).toHaveLength(64);
  });
});

// Best-effort client address used as a rate limit key.
// Behind Vercel the first x-forwarded-for entry is the real client address.
export function getClientIp(headers: { get(name: string): string | null }): string {
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim();
  return ip ? ip.slice(0, 64) : "unknown";
}

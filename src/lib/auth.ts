// src/lib/auth.ts
//
// Authentication primitives for LeadForge. Uses only Web Crypto so the same
// module runs in Edge middleware and Node route handlers. No Node built-ins.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const SESSION_COOKIE = "lf_session";
export const SESSION_TTL_HOURS = Number(process.env.LEADFORGE_SESSION_TTL_HOURS ?? 168);

/* ── base64url (byte-safe, edge-compatible) ──────────────────────────────── */

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ── hashing / HMAC / constant-time comparison ───────────────────────────── */

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const d = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return new Uint8Array(d);
}

async function hmacSha256(keyBytes: Uint8Array, msg: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg) as BufferSource);
  return new Uint8Array(sig);
}

/** Constant-time byte equality. Both inputs are fixed-length digests in every call site. */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/**
 * Verify a presented token against the configured token without leaking
 * byte-by-byte timing: compare SHA-256 digests (fixed 32 bytes) in constant time.
 */
export async function verifyBearerToken(candidate: string, expected: string): Promise<boolean> {
  if (!candidate || !expected) return false;
  const [h1, h2] = await Promise.all([sha256(enc.encode(candidate)), sha256(enc.encode(expected))]);
  return timingSafeEqualBytes(h1, h2);
}

/* ── session envelope: v1.<b64url payload>.<b64url HMAC> ─────────────────── */

async function sessionKey(token: string): Promise<Uint8Array> {
  return sha256(enc.encode(`lf-session-v1:${token}`));
}

export async function mintSessionToken(
  token: string,
  now = Date.now(),
): Promise<{ value: string; expiresAt: number }> {
  const expiresAt = now + SESSION_TTL_HOURS * 3_600_000;
  const payload = b64urlEncode(enc.encode(JSON.stringify({ v: 1, iat: now, exp: expiresAt })));
  const sig = b64urlEncode(await hmacSha256(await sessionKey(token), payload));
  return { value: `v1.${payload}.${sig}`, expiresAt };
}

export async function verifySessionToken(
  value: string | undefined,
  token: string,
): Promise<boolean> {
  if (!value || !token) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const [, payload, sig] = parts as [string, string, string];
  let expected: Uint8Array;
  try {
    expected = await hmacSha256(await sessionKey(token), payload);
  } catch {
    return false;
  }
  let presented: Uint8Array;
  try {
    presented = b64urlDecode(sig);
  } catch {
    return false;
  }
  if (!timingSafeEqualBytes(presented, expected)) return false;
  try {
    const data = JSON.parse(dec.decode(b64urlDecode(payload))) as { v?: number; exp?: number };
    return data.v === 1 && typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

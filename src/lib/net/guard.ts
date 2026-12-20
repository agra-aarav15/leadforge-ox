// src/lib/net/guard.ts
//
// Outbound-URL safety for LeadForge: assertPublicHttpUrl (validation) and
// safeFetchText (pinned, size-capped, redirect-controlled HTTP GET).
// Node runtime only (dns/http/https). NOT importable from middleware.

import { promises as dnsPromises } from "node:dns";
import * as dns from "node:dns";
import { type LookupAddress } from "node:dns";
import http, { type IncomingHttpHeaders } from "node:http";
import https from "node:https";
import net from "node:net";

/* ── errors ──────────────────────────────────────────────────────────────── */

export type GuardCode =
  | "BAD_URL"
  | "SCHEME"
  | "CREDENTIALS"
  | "PORT"
  | "HOSTNAME"
  | "PRIVATE_ADDRESS"
  | "DNS_FAILURE"
  | "TOO_LARGE"
  | "REDIRECT"
  | "TIMEOUT"
  | "CONNECTION";

export class GuardError extends Error {
  readonly name = "GuardError";
  readonly code: GuardCode;
  constructor(code: GuardCode, message: string) {
    super(message);
    this.code = code;
  }
}

/* ── options ─────────────────────────────────────────────────────────────── */

export type Resolver = (host: string) => Promise<{ address: string; family: 4 | 6 }[]>;
const defaultResolve: Resolver = (host) =>
  dnsPromises.lookup(host, { all: true, verbatim: true }) as Promise<
    { address: string; family: 4 | 6 }[]
  >;

export interface GuardOptions {
  /** Resolve hostnames and reject private/loopback/link-local answers. Default true. */
  dnsCheck?: boolean;
  /** Allow only ports 80 and 443. Default true. */
  standardPortsOnly?: boolean;
  /** TEST-ONLY: skip private-range checks (used by the local-server integration tests). Never set in production. */
  allowPrivate?: boolean;
  /** Injectable resolver for unit tests. */
  resolve?: Resolver;
}

/* ── IPv4 ranges ─────────────────────────────────────────────────────────── */

const V4_RANGES: Array<[number, number]> = [
  [0x00000000, 0x00ffffff], // 0.0.0.0/8      "this network"
  [0x0a000000, 0x0affffff], // 10.0.0.0/8     private
  [0x64400000, 0x647fffff], // 100.64.0.0/10  CGNAT (RFC 6598)
  [0x7f000000, 0x7fffffff], // 127.0.0.0/8    loopback (incl. 127.0.0.1)
  [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16 link-local (incl. metadata 169.254.169.254)
  [0xac100000, 0xac1fffff], // 172.16.0.0/12  private
  [0xc0000000, 0xc00000ff], // 192.0.0.0/24   IETF protocol assignments
  [0xc0000200, 0xc00002ff], // 192.0.2.0/24   TEST-NET-1
  [0xc0586300, 0xc05863ff], // 192.88.99.0/24 deprecated 6to4 relay
  [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16 private
  [0xc6120000, 0xc613ffff], // 198.18.0.0/15  benchmarking
  [0xc6336400, 0xc63364ff], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 0xcb0071ff], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 0xffffffff], // 224/4 multicast, 240/4 reserved, broadcast
];

function isPrivateIPv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return true; // unparsable → treat as hostile
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return true;
  const n = ((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0;
  return V4_RANGES.some(([lo, hi]) => n >= lo && n <= hi);
}

/* ── IPv6 ────────────────────────────────────────────────────────────────── */

/** Parse an IPv6 literal (incl. "::" compression and a trailing dotted-quad) into 8 groups. */
function parseIPv6(input: string): Uint16Array | null {
  let s = input;
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;

  const compressed = s.includes("::");
  if (compressed && (s.match(/::/g) ?? []).length !== 1) return null;

  let head: string, tail: string;
  if (compressed) {
    const [h, t] = s.split("::");
    head = h ?? "";
    tail = t ?? "";
  } else {
    head = s;
    tail = "";
  }
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = tail === "" ? [] : tail.split(":");
  const groups = [...headGroups, ...tailGroups];

  // Trailing dotted-quad (e.g. ::ffff:192.168.0.1) → convert to two hex groups.
  const last = groups[groups.length - 1];
  if (last !== undefined && last.includes(".")) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(last);
    if (!m) return null;
    const o = m.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    groups.pop();
    groups.push(((o[0]! << 8) | o[1]!).toString(16), ((o[2]! << 8) | o[3]!).toString(16));
  }

  const missing = 8 - groups.length;
  if (missing < 0) return null;
  if (!compressed && missing !== 0) return null;

  const out = new Uint16Array(8);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    const idx = compressed && i >= headGroups.length ? i + missing : i;
    out[idx] = parseInt(g, 16);
  }
  return out;
}

function isPrivateIPv6(ip: string): boolean {
  const g = parseIPv6(ip);
  if (!g) return true; // unparsable → hostile

  // IPv4-mapped ::ffff:a.b.c.d — evaluate the embedded IPv4.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const v4 = `${g[6]! >> 8}.${g[6]! & 0xff}.${g[7]! >> 8}.${g[7]! & 0xff}`;
    return isPrivateIPv4(v4);
  }
  // NAT64 64:ff9b::/96 — embedded IPv4 in the last 32 bits.
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    if (g.slice(2, 6).every((x) => x === 0)) {
      const v4 = `${g[6]! >> 8}.${g[6]! & 0xff}.${g[7]! >> 8}.${g[7]! & 0xff}`;
      return isPrivateIPv4(v4);
    }
  }
  if (g[0] < 0x0100) return true; // ::/8: unspecified, loopback, IPv4-compatible
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // 100::/64 discard
  return false;
}

/* ── hostname blocklist (exported for write-time validation) ─────────────── */

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];
const BLOCKED_NAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);

export function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase();
  return BLOCKED_NAMES.has(h) || BLOCKED_SUFFIXES.some((s) => h.endsWith(s));
}

/** True when `host` is an IP literal in a private/reserved range. Exported for
 *  validation.ts's write-time websiteSchema (no DNS there; literals are checkable). */
export function isPrivateIpLiteral(host: string): boolean {
  const family = net.isIP(host);
  if (family === 4) return isPrivateIPv4(host);
  if (family === 6) return isPrivateIPv6(host);
  return false;
}

/* ── validation ──────────────────────────────────────────────────────────── */

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export async function assertPublicHttpUrl(input: string, opts: GuardOptions = {}): Promise<string> {
  const {
    dnsCheck = true,
    standardPortsOnly = true,
    allowPrivate = false,
    resolve = defaultResolve,
  } = opts;

  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new GuardError("BAD_URL", "Not a valid URL.");
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol))
    throw new GuardError("SCHEME", "Only http(s) URLs are allowed.");
  if (url.username || url.password)
    throw new GuardError("CREDENTIALS", "URLs with embedded credentials are not allowed.");

  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new GuardError("BAD_URL", "Invalid port.");
  if (standardPortsOnly && port !== 80 && port !== 443)
    throw new GuardError("PORT", "Only ports 80 and 443 are allowed.");

  const host = url.hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  if (!host) throw new GuardError("BAD_URL", "Missing host.");
  if (isBlockedHostname(host))
    throw new GuardError("HOSTNAME", "This host is blocked by outbound policy.");

  const literalFamily = net.isIP(host);
  if (literalFamily === 4 && !allowPrivate && isPrivateIPv4(host))
    throw new GuardError("PRIVATE_ADDRESS", "Private or reserved addresses are not fetchable.");
  if (literalFamily === 6 && !allowPrivate && isPrivateIPv6(host))
    throw new GuardError("PRIVATE_ADDRESS", "Private or reserved addresses are not fetchable.");
  if (literalFamily !== 0 || !dnsCheck) return url.toString();

  let addrs: { address: string; family: 4 | 6 }[];
  try {
    addrs = await resolve(host);
  } catch {
    throw new GuardError("DNS_FAILURE", "Could not resolve the host.");
  }
  if (!addrs.length) throw new GuardError("DNS_FAILURE", "Host has no usable addresses.");

  if (!allowPrivate) {
    // All-records policy: one private A/AAAA record is enough to reject.
    for (const a of addrs) {
      const bad = a.family === 4 ? isPrivateIPv4(a.address) : isPrivateIPv6(a.address);
      if (bad)
        throw new GuardError("PRIVATE_ADDRESS", "Host resolves to a private or reserved address.");
    }
  }
  return url.toString();
}

/* ── pinned, size-capped HTTP GET ────────────────────────────────────────── */

// Single source of truth for the UA. Phase 3 replaces this literal with
// `import { LEADFORGE_UA } from "../http"` — a one-line change.
const LEADFORGE_UA = "LeadForge/1.1 (self-hosted lead research dashboard)";

export interface SafeFetchOptions extends GuardOptions {
  timeoutMs?: number; // default 15000
  maxBytes?: number; // default 2_000_000
  maxRedirects?: number; // default 3
  /** Injectable transport for unit tests. */
  transport?: (url: string, o: { timeoutMs: number; maxBytes: number }) => Promise<RawResult>;
}

export interface SafeFetchResult {
  status: number;
  ok: boolean;
  finalUrl: string;
  text: string;
  bytes: number;
  ms: number;
}

export async function safeFetchText(
  url: string,
  opts: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const {
    timeoutMs = 15000,
    maxBytes = 2_000_000,
    maxRedirects = 3,
    transport = rawRequest,
    ...guard
  } = opts;

  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    current = await assertPublicHttpUrl(current, guard);
    const res = await transport(current, { timeoutMs, maxBytes });

    if (
      res.status === 301 ||
      res.status === 302 ||
      res.status === 303 ||
      res.status === 307 ||
      res.status === 308
    ) {
      const loc = res.headers.location;
      if (!loc) throw new GuardError("REDIRECT", "Redirect without a Location header.");
      const next = new URL(Array.isArray(loc) ? loc[0]! : loc, current);
      if (next.origin !== new URL(current).origin) {
        throw new GuardError("REDIRECT", "Cross-host redirect blocked by outbound policy.");
      }
      current = next.toString();
      continue;
    }

    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      finalUrl: current,
      text: res.body,
      bytes: res.bytes,
      ms: res.ms,
    };
  }
  throw new GuardError("REDIRECT", "Too many redirects.");
}

/* ── raw transport ───────────────────────────────────────────────────────── */

export interface RawResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  bytes: number;
  ms: number;
}

/**
 * GET with a lookup hook that re-validates DNS answers at CONNECT time.
 * Because Node connects to exactly the addresses this hook returns (after they were
 * checked against the private-range blocklist), a DNS-rebinding flip between
 * assertPublicHttpUrl and connection cannot route us into a private network.
 */
function rawRequest(
  urlStr: string,
  opts: { timeoutMs: number; maxBytes: number },
): Promise<RawResult> {
  const url = new URL(urlStr);
  const isHttps = url.protocol === "https:";
  const mod = isHttps ? https : http;
  const hostname = url.hostname.replace(/^\[/, "").replace(/\]$/, "");
  const port = url.port === "" ? (isHttps ? 443 : 80) : Number(url.port);
  const t0 = Date.now();

  return new Promise<RawResult>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (!settled) {
        settled = true;
        req.destroy();
        reject(err instanceof GuardError ? err : new GuardError("CONNECTION", err.message));
      }
    };

    const req = mod.request(
      {
        hostname,
        port,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        timeout: opts.timeoutMs,
        headers: {
          "user-agent": LEADFORGE_UA,
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "accept-encoding": "identity", // no gzip bombs; bytes counted are wire bytes
        },
        lookup: ((
          h: string,
          o: { family?: number },
          cb: (
            err: NodeJS.ErrnoException | null,
            address: string | LookupAddress[],
            family?: number,
          ) => void,
        ) => {
          dns.lookup(h, { all: true, verbatim: true }, (err, addresses) => {
            if (err) return cb(err, [], 0);
            const usable = (addresses as LookupAddress[]).filter((a) =>
              o.family === 6 ? a.family === 6 : o.family === 4 ? a.family === 4 : true,
            );
            if (!usable.length) return cb(new Error("no usable addresses"), [], 0);
            for (const a of usable) {
              const bad = a.family === 4 ? isPrivateIPv4(a.address) : isPrivateIPv6(a.address);
              if (bad)
                return cb(
                  new GuardError(
                    "PRIVATE_ADDRESS",
                    "Host resolves to a private or reserved address.",
                  ),
                  [],
                  0,
                );
            }
            // Node >= 20 calls lookup with { all: true } when autoSelectFamily is on
            // (the default since Node 20); it then expects the whole list back.
            // Returning a single string there makes net throw "Invalid IP address: undefined".
            if ((o as { all?: boolean }).all) {
              cb(
                null,
                usable.map((a) => ({
                  address: a.address,
                  family: a.family,
                })) as unknown as LookupAddress[],
                0,
              );
              return;
            }
            cb(null, usable[0]!.address, usable[0]!.family);
          });
        }) as unknown as (
          hostname: string,
          options: unknown,
          callback: (
            err: NodeJS.ErrnoException | null,
            address: string | LookupAddress[],
            family?: number,
          ) => void,
        ) => void,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          if (settled) return;
          total += chunk.length;
          if (total > opts.maxBytes) {
            res.destroy();
            fail(new GuardError("TOO_LARGE", `Response exceeded ${opts.maxBytes} bytes.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          resolve({
            status,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf-8"),
            bytes: total,
            ms: Date.now() - t0,
          });
        });
        res.on("error", fail);
      },
    );

    req.on("timeout", () =>
      fail(new GuardError("TIMEOUT", `Request timed out after ${opts.timeoutMs} ms.`)),
    );
    req.on("error", fail);
    req.end();
  });
}

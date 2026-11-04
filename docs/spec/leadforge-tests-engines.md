# LeadForge — Engine Test Suite (Part 1 of 2)

**Project:** `C:\Users\AUSU\leadforge`
**Scope of this part:** the six engine modules in `src/lib/engines/` — `score.ts`, `negotiator.ts`, `hunt.ts`, `audit.ts`, `outreach.ts`, `enrich.ts` — plus the test infrastructure needed to run them. Route handlers, store, and components are covered by the companion document (Part 2).
**Basis:** `credit-burn-audit/leadforge-audit.md` (sections §4, §5.3, §6, §7, §8, §10). Bug references below use the audit's numbering (`§7.3`, `§6.4`, …).
**Rule honored throughout:** no secret values are ever quoted. The only "key" strings in this suite are obviously fake placeholders (`test-key-placeholder`), and the only `LEADFORGE_*` values asserted are the non-secret product defaults documented in `.env.example` (`14,999`, `29,999`, `₹`, `https://demo.example.com`).

---

## 1) Testability assessment of the six engine modules

All six modules import only `../types` (type-only) and, in two cases, each other (`audit.ts` imports `normalizeUrl` from `./hunt`; `enrich.ts` imports `extractContacts`/`normalizeUrl` from `./hunt`). None of them touches the filesystem, the database, Next.js APIs, or React. That makes this the cheapest high-value test surface in the repo (audit §10). The single external effect any of them can produce is the **global `fetch`** call — which is trivially intercepted with `vi.stubGlobal("fetch", …)` because none of the modules injects a transport.

| Module          | Exports                                                                                                             | Purity                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | External effects                                                        | Mocking needed                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `score.ts`      | `computeScore(lead: Partial<Lead>): { score: number; reason: string[] }`                                            | **Fully pure.** Deterministic arithmetic + regexes; no clock, no fetch, no env.                                                                                                                                                                                                                                                                                                                                                                                           | None                                                                    | None — table-driven tests only                                                                                                                                                                             |
| `outreach.ts`   | `buildSequence(lead, channel, tone)`, `outreachLinks(lead)`, types `Channel`/`Tone`/`SequenceMsg`                   | **Pure modulo env.** Reads `process.env.LEADFORGE_CURRENCY / _PRICE_STARTER / _DEMO_URL` **at call time** via `cur()/starter()/demo()` thunks — so `vi.stubEnv` works with no module resetting.                                                                                                                                                                                                                                                                           | None                                                                    | `vi.stubEnv` for pricing tests; nothing else                                                                                                                                                               |
| `enrich.ts`     | `enrich(lead): Promise<Partial<Lead>>`                                                                              | **Effectful, single seam.** Global `fetch` (homepage, then `/contact`, `/contact-us`, `/about` sequentially, 8–12 s `AbortSignal.timeout`). No `res.ok` short-circuit on the homepage — a non-ok homepage still falls through to the contact-page loop (worth pinning).                                                                                                                                                                                                   | Network (SSRF surface per audit §6.3 — the tests never hit a real host) | fetch mock; no fs, no timers                                                                                                                                                                               |
| `audit.ts`      | `auditSite(lead): Promise<AuditResult>`                                                                             | **Effectful + clock-coupled.** Global `fetch` + wall-clock latency via two `Date.now()` calls (`t0`, post-fetch). Note it never checks `res.ok` — a 500 body is audited as if healthy (worth pinning).                                                                                                                                                                                                                                                                    | Network + latency measurement                                           | fetch mock (controls `res.text()`, `res.url`); **fake `Date` only** (`vi.useFakeTimers({ toFake: ["Date"] })`) with `vi.advanceTimersByTime` inside the mock responder to synthesize deterministic latency |
| `hunt.ts`       | `extractContacts`, `normalizeUrl`, `hostOf`, `huntMaps`, `huntSearch`, `huntCrawl`                                  | Mixed: the three helpers are **pure**; the three hunt functions are **effectful** with a 4-endpoint fan-out (Nominatim geocode → Overpass POST; DDG html → DDG lite; arbitrary site + one contact-page follow). Important for test design: `EMAIL_RE`, `PHONE_RE`, `cleanPhone`, `TAG_MAP`, `escapeRe`, `decodeDdg`, and `parseDdg` are **module-private** — every bug pin against them (§7.5, §7.18, §6.4, TAG_MAP fallback) must travel through the exported functions. | Network                                                                 | fetch mock with route matching (host-per-route); fixtures for DDG HTML and Overpass JSON                                                                                                                   |
| `negotiator.ts` | `ruleReply(lead, msg, history)` (sync, pure), `negotiate(lead, msg, history)` (async), interface `NegotiatorResult` | `ruleReply` is **pure** but reads env at call time (`LEADFORGE_OFFER/_PRICE_STARTER/_PRICE_PRO/_CURRENCY/_DEMO_URL`). `negotiate` = Gemini-first (`GEMINI_API_KEY`), rules-fallback; `geminiReply` is private, so it is tested **only through `negotiate`**. The Gemini call puts the API key in the URL query string (§6.5) — tests assert against a placeholder, never a real key.                                                                                      | Network (Gemini only), env                                              | `vi.stubEnv` + fetch mock; `ruleReply` tests need nothing                                                                                                                                                  |

**Sequencing / determinism notes**

- Nothing here needs real sleep: every timeout lives in `AbortSignal.timeout`, which Node keeps as an _unref'd_ timer, so mocked fetches that resolve immediately never stall the runner.
- **Fake-timer policy (important):** never call bare `vi.useFakeTimers()` in this suite — faking all timers can freeze `AbortSignal.timeout` semantics and queue-happy timers. The suite fakes **only `Date`** (`toFake: ["Date"]`) and advances the clock _inside_ mocked fetch responders (`vi.advanceTimersByTime(ms)`) so that `audit.ts`'s `Date.now()` delta and `hunt.ts`'s `Date.now().toString(36)` ids become exactly deterministic. `tests/setup.ts` restores real timers after every test.
- Env hygiene: `tests/setup.ts` runs `vi.unstubAllEnvs()` after every test, so `LEADFORGE_*` / `GEMINI_API_KEY` stubs can never leak between files. Vitest does **not** load `.env` into `process.env` by default, so the suite is hermetic even on a developer machine that has real keys configured.
- Modules hold no mutable module-level state (only constants/maps), so files can run in parallel and in any order.

---

## 2) Infrastructure

### 2.1 Final file tree to create

```
leadforge/
├─ vitest.config.ts                     (new)
├─ tests/
│  ├─ setup.ts                          (new — global restore hooks)
│  ├─ helpers/
│  │  ├─ fetch-mock.ts                  (new — installFetchMock + response builders)
│  │  ├─ fixtures.ts                    (new — DDG HTML, Nominatim, Overpass payloads)
│  │  └─ factories.ts                   (new — makeLead / makeAudit / makeChat)
│  └─ unit/
│     ├─ score.test.ts
│     ├─ negotiator.test.ts
│     ├─ hunt.test.ts
│     ├─ audit.test.ts
│     ├─ outreach.test.ts
│     └─ enrich.test.ts
```

### 2.2 `vitest.config.ts` (complete)

```ts
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      // Part 1 scope: the six engine modules. Part 2 (routes/components) can widen this.
      include: ["src/lib/engines/**"],
      reporter: ["text", "html"],
      thresholds: { lines: 85, functions: 85, branches: 80 },
    },
  },
  resolve: {
    alias: {
      // Mirrors tsconfig.json paths: { "@/*": ["./src/*"] }
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
```

Notes:

- `fileURLToPath(new URL(...))` is the Windows-safe, CJS/ESM-safe alias form (the project runs on win32; `__dirname`-only variants break the moment the config is loaded as ESM).
- The engines are imported via `@/lib/engines/...` in the tests, exercising the same alias Next uses.
- The project's `tsconfig.json` `include: ["**/*.ts", "**/*.tsx"]` already picks up `tests/` and `vitest.config.ts`, so `npm run typecheck` covers the suite with zero config changes. If `next build`'s type pass ever gets noisy about test files, add `"tests"` to `tsconfig.json` → `exclude` (Next doesn't need them).

### 2.3 `package.json` — script + devDependency changes (complete diff)

```json
{
  "scripts": {
    "dev": "next dev -p 3001",
    "build": "next build",
    "start": "next start -p 3001",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@types/node": "^22.10.5",
    "@types/nodemailer": "^6.4.17",
    "@types/react": "^19.0.4",
    "@types/react-dom": "^19.0.2",
    "@vitest/coverage-v8": "^3.0.0",
    "autoprefixer": "^10.4.20",
    "postcss": "^8.4.49",
    "tailwindcss": "^3.4.17",
    "typescript": "^5.7.3",
    "vitest": "^3.0.0"
  }
}
```

Install once: `npm i -D vitest @vitest/coverage-v8`.

### 2.4 `tests/setup.ts` (complete — global restore hooks)

```ts
import { afterEach, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals(); // puts the real fetch back
  vi.unstubAllEnvs(); // drops LEADFORGE_* / GEMINI_API_KEY stubs
  vi.useRealTimers(); // ends any toFake:["Date"] window
});
```

### 2.5 `tests/helpers/fetch-mock.ts` (complete — the fetch mock helper)

Design goals: (1) engines call the **global** fetch, so one `vi.stubGlobal` intercepts Nominatim, Overpass, DuckDuckGo, Gemini, and arbitrary lead sites; (2) routes are matched by substring or regex with **first-match-wins** (register specific paths before host catch-alls — the contact-page tests rely on this); (3) every call is recorded (url/method/headers/body) because most of the interesting assertions here are about _what the engines send_, not what they get back; (4) a miss **throws** instead of falling through to the network — a mis-mocked test fails loudly, never live. Real `Response` objects are materialized so `res.ok`, `res.status`, `res.text()`, and `res.json()` behave exactly like undici's, and `res.url` can be overridden for `audit.ts`'s HTTPS-downgrade check.

```ts
/**
 * tests/helpers/fetch-mock.ts
 * Route + queue based global fetch mock for the LeadForge engine tests.
 * The engines call the *global* fetch (hunt.ts fetchT, audit.ts, enrich.ts,
 * negotiator.ts geminiReply), so stubbing globalThis.fetch intercepts
 * every outbound call without any dependency injection.
 */
import { vi } from "vitest";

export interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>; // lowercase keys (Headers.forEach)
  bodyText?: string; // string body (URLSearchParams- or JSON-encoded)
  /** Parsed application/x-www-form-urlencoded body (Overpass posts `data=...`). */
  form: URLSearchParams;
}

export interface MockResponseSpec {
  status?: number; // default 200; ok = status < 400 (real Response)
  headers?: Record<string, string>;
  /** Raw body text. Ignored when `json` is set. */
  body?: string;
  /** JSON body — serialized for you. */
  json?: unknown;
  /** Response.url override — audit.ts reads it for its HTTPS downgrade check. */
  finalUrl?: string;
}

export type Responder =
  MockResponseSpec | ((call: MockCall) => MockResponseSpec | Promise<MockResponseSpec>);

type Matcher = string | RegExp; // substring or regex — use NON-global regexes (lastIndex safety)

export function htmlResponse(html: string, status = 200, finalUrl?: string): MockResponseSpec {
  return {
    status,
    body: html,
    headers: { "content-type": "text/html; charset=utf-8" },
    finalUrl,
  };
}

export function jsonResponse(json: unknown, status = 200, finalUrl?: string): MockResponseSpec {
  return { status, json, headers: { "content-type": "application/json" }, finalUrl };
}

export function installFetchMock() {
  const routes: { match: Matcher; respond: Responder }[] = [];
  const queue: MockResponseSpec[] = [];
  const calls: MockCall[] = [];

  const materialize = (spec: MockResponseSpec): Response => {
    const body = spec.json !== undefined ? JSON.stringify(spec.json) : (spec.body ?? "");
    const res = new Response(body, { status: spec.status ?? 200, headers: spec.headers });
    if (spec.finalUrl !== undefined) {
      Object.defineProperty(res, "url", { value: spec.finalUrl, configurable: true });
    }
    return res;
  };

  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? undefined).forEach((v, k) => {
        headers[k] = v;
      });
      const bodyText = typeof init?.body === "string" ? init.body : undefined;
      const call: MockCall = {
        url,
        method: init?.method ?? "GET",
        headers,
        bodyText,
        form: new URLSearchParams(bodyText ?? ""),
      };
      calls.push(call);

      for (const r of routes) {
        const hit = typeof r.match === "string" ? url.includes(r.match) : r.match.test(url);
        if (hit) {
          const spec = typeof r.respond === "function" ? await r.respond(call) : r.respond;
          return materialize(spec);
        }
      }
      const next = queue.shift();
      if (next) return materialize(next);
      // Fail loudly instead of touching the network — a mis-mocked test must never
      // produce a live request (these engines are the app's SSRF surface, §6.3).
      throw new Error(
        `fetch-mock: no responder for ${url} — register mock.on(...) or mock.enqueue(...)`,
      );
    },
  );

  vi.stubGlobal("fetch", fetchMock);

  return {
    /** Register a route — FIRST match wins, so specific paths before host catch-alls. */
    on(match: Matcher, respond: Responder) {
      routes.push({ match, respond });
      return this;
    },
    /** Sequential fallback responses (consumed FIFO when no route matches). */
    enqueue(spec: MockResponseSpec) {
      queue.push(spec);
      return this;
    },
    calls,
    fetchMock,
    calledUrls: () => calls.map((c) => c.url),
    lastCall: () => calls[calls.length - 1],
    callTo: (match: Matcher) =>
      calls.find((c) => (typeof match === "string" ? c.url.includes(match) : match.test(c.url))),
  };
}

export type FetchMock = ReturnType<typeof installFetchMock>;
```

### 2.6 `tests/helpers/fixtures.ts` (complete — realistic third-party payloads)

The DuckDuckGo fixture mirrors the real `html.duckduckgo.com/html/` result markup closely enough to exercise every branch of the private `parseDdg`/`decodeDdg` pair: a `uddg` redirect with entities, a direct (non-redirect) link, a `/y.js` ad, a redirect with a query-string payload (`%3Fref%3Dddg`), and an empty-anchor result whose name must fall back to `hostOf`. It is deliberately > 500 chars because `huntSearch` ignores shorter HTML and tries the `lite` endpoint.

```ts
/**
 * tests/helpers/fixtures.ts
 * Static third-party payloads. No live network is ever touched by the engine tests.
 */

/** Nominatim /search response for "Pune". boundingbox order: south, north, west, east. */
export const NOMINATIM_PUNE = [
  {
    place_id: 123456,
    display_name: "Pune, Pune District, Maharashtra, 411001, India",
    boundingbox: ["18.4", "18.65", "73.7", "73.98"],
  },
];

/**
 * Overpass /interpreter response for the dentist hunt.
 * Deliberately contains:
 *  - node 501 + way 501  → same numeric id in the two id spaces (audit §7.6 dedupe collision)
 *  - node 502            → tags carry only `operator`, exercising the name fallback
 *  - node 503            → no name/operator/brand at all, must be skipped
 */
export const OVERPASS_DENTIST_PUNE = {
  version: 0.6,
  generator: "Overpass API 0.7.62 (fixture)",
  elements: [
    {
      type: "node",
      id: 501,
      lat: 18.5204,
      lon: 73.8567,
      tags: {
        name: "Sharma Dental Care",
        amenity: "dentist",
        phone: "+91 98765 43210",
        website: "sharmadental.in",
        email: "care@sharmadental.in",
        "contact:whatsapp": "+919876543210",
        "contact:instagram": "https://instagram.com/sharmadental",
        "addr:street": "FC Road",
        "addr:city": "Pune",
      },
    },
    {
      type: "way",
      id: 501,
      center: { lat: 18.53, lon: 73.86 },
      tags: { name: "Kolab Gym", leisure: "fitness_centre" },
    },
    {
      type: "node",
      id: 502,
      lat: 18.5312,
      lon: 73.8581,
      tags: { operator: "NoName Ops", amenity: "clinic" },
    },
    {
      type: "node",
      id: 503,
      lat: 18.5321,
      lon: 73.859,
      tags: { amenity: "cafe" },
    },
  ],
};

/** DuckDuckGo html.duckduckgo.com results page (> 500 chars so huntSearch accepts it). */
export const DDG_HTML = `<!doctype html><html><head><title>sharma dental pune at DuckDuckGo</title></head><body>
<div class="results">
  <div class="result results_links results_links_inner">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.sharmadental.in%2F&amp;rut=a1b2">Sharma Dental Clinic <b>Dentist</b> in Kothrud, Pune &amp; PCMC</a>
    </h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.sharmadental.in%2F&amp;rut=a1b2">Book an appointment online. Call now &#x27;+91 98765 43210&#x27;. Trusted dentist &amp; root canal studio since 2009.</a>
  </div>
  <div class="result">
    <h2><a class="result__a" href="https://www.toastcafe.in/menu">Toast Cafe Pune — Menu, Prices &amp; Photos</a></h2>
    <a class="result__snippet" href="https://www.toastcafe.in/menu">coffee &amp; bakery · open till 11pm · Koramangala</a>
  </div>
  <div class="result result--ad">
    <h2><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=sponsored-ads.example.com&amp;ad_provider=bing_v5">Sponsored: Cheapest Dentist Deals</a></h2>
  </div>
  <div class="result">
    <h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnamastehostel.in%2Frooms%3Fref%3Dddg&amp;rut=c3d4">Namaste Hostel</a></h2>
  </div>
  <div class="result">
    <h2><a class="result__a" href="https://onlyhost.in/">   </a></h2>
  </div>
</div>
</body></html>`;
```

Expected parse (this is what the hunt tests assert): 4 results — (1) `https://www.sharmadental.in/` with tag/entity-stripped title `Sharma Dental Clinic Dentist in Kothrud, Pune & PCMC` and snippet containing `Call now '+91 98765 43210'.`; (2) direct link `https://www.toastcafe.in/menu` kept as-is, snippet entity-decoded; (3) the `/y.js` **ad is skipped**; (4) `https://namastehostel.in/rooms?ref=ddg` (double-decoded `uddg`); (5) whitespace-only anchor → name falls back to `onlyhost.in`.

### 2.7 `tests/helpers/factories.ts` (complete — domain factories)

```ts
import type { AuditResult, ChatMessage, Lead } from "@/lib/types";

export const FIXED_AT = "2026-08-29T06:00:00.000Z";

export function makeAudit(over: Partial<AuditResult> = {}): AuditResult {
  return {
    ok: true,
    https: true,
    ms: 600,
    hasViewport: true,
    hasCta: true,
    score: 62,
    estLeakPerMonth: 25000,
    notes: [],
    at: FIXED_AT,
    ...over,
  };
}

export function makeLead(over: Partial<Lead> = {}): Lead {
  return {
    id: "lf-test-0001",
    name: "Sharma Dental Care",
    category: "dentist",
    city: "Pune",
    source: "maps",
    score: 0,
    stage: "new",
    chat: [],
    createdAt: FIXED_AT,
    ...over,
  };
}

/** Alternating user/assistant chat history of exactly `n` messages. */
export function makeChat(n: number): ChatMessage[] {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `turn ${i}`,
    at: FIXED_AT,
  }));
}
```

### 2.8 Fake timers usage — the pattern used in this suite

```ts
// Freeze ONLY the clock (never all timers — AbortSignal.timeout must stay real):
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });

// Synthesize deterministic "network latency" by advancing the faked clock INSIDE
// the mocked fetch responder — audit.ts measures Date.now() deltas around the await:
mock.on(/acmedental\.in/, () => {
  vi.advanceTimersByTime(3500);
  return htmlResponse(SITE_OK);
});

// Deterministic ids (hunt.ts: web-<Date.now().toString(36)>-i) fall out of the same freeze.
// tests/setup.ts calls vi.useRealTimers() after every test.
```

---

## 3) Complete drop-in test files

### 3.a `tests/unit/score.test.ts` (complete)

Table-driven over every weight, both clamp bounds, the boundary values (4.3 rating, 50 reviews, 2500 ms audit latency), the exclusive-OR weight interactions (phone vs whatsapp, no-website vs audit branches), and the service-category regex. Also pins the two structural facts the audit called out: the raw score can never reach 99 with current weights (max = 91), and no reason string may contain `", "` because the UI splits `scoreReason` on exactly that separator (§7.24).

```ts
import { describe, expect, it } from "vitest";
import { computeScore } from "@/lib/engines/score";
import type { Lead } from "@/lib/types";
import { makeAudit } from "../helpers/factories";

interface Row {
  name: string;
  lead: Partial<Lead>;
  score: number;
  reason?: string;
}

// IMPORTANT semantics of score.ts: `!lead.website` earns +14 on its own, so a lead
// with NO website field scores 14 even when completely empty. To ISOLATE each weight,
// the single-signal rows below carry `website: "https://x.in"` (worth 0) as a control.
const SITE = "https://x.in";

const rows: Row[] = [
  // ── individual weights (each isolated against a zero-value website) ──
  {
    name: "email alone adds +25",
    lead: { email: "care@sharmadental.in", website: SITE },
    score: 25,
    reason: "email found (+25)",
  },
  {
    name: "phone alone adds +18",
    lead: { phone: "+919876543210", website: SITE },
    score: 18,
    reason: "phone (+18)",
  },
  {
    name: "whatsapp WITHOUT phone adds +12",
    lead: { whatsapp: "919876543210", website: SITE },
    score: 12,
    reason: "WhatsApp (+12)",
  },
  {
    name: "whatsapp WITH phone suppresses the +12 (phone branch wins)",
    lead: { phone: "+919876543210", whatsapp: "919876543210", website: SITE },
    score: 18,
    reason: "phone (+18)",
  },
  {
    name: "instagram alone adds +8",
    lead: { instagram: "sharmadental", website: SITE },
    score: 8,
    reason: "socials (+8)",
  },
  {
    name: "facebook alone adds +8",
    lead: { facebook: "SharmaDentalPune", website: SITE },
    score: 8,
    reason: "socials (+8)",
  },
  {
    name: "rating exactly 4.3 adds +10",
    lead: { rating: 4.3, website: SITE },
    score: 10,
    reason: "rating 4.3★ (+10)",
  },
  {
    name: "rating 4.29 does not qualify → clamps to the 4 floor",
    lead: { rating: 4.29, website: SITE },
    score: 4,
  },
  {
    name: "non-numeric rating adds nothing (typeof guard)",
    lead: { rating: "4.8" as unknown as number, website: SITE },
    score: 4,
  },
  {
    name: "exactly 50 reviews adds +8",
    lead: { reviews: 50, website: SITE },
    score: 8,
    reason: "50 reviews — real demand (+8)",
  },
  { name: "49 reviews does not qualify", lead: { reviews: 49, website: SITE }, score: 4 },
  {
    name: "an EMPTY lead still earns the no-website bonus (+14) — a surprising but real default",
    lead: {},
    score: 14,
    reason: "no website — big opportunity (+14)",
  },
  {
    name: "website + failed audit adds +12 (unreachable beats slow — else-if chain)",
    lead: { website: SITE, audit: makeAudit({ ok: false, ms: 9999 }) },
    score: 12,
    reason: "site unreachable (+12)",
  },
  {
    name: "website + ok audit slower than 2500ms adds +8",
    lead: { website: SITE, audit: makeAudit({ ok: true, ms: 2501 }) },
    score: 8,
    reason: "slow site (+8)",
  },
  {
    name: "website + ok audit at exactly 2500ms adds nothing (boundary, not >)",
    lead: { website: SITE, audit: makeAudit({ ok: true, ms: 2500 }) },
    score: 4,
  },
  {
    name: "website + healthy audit adds nothing",
    lead: { website: SITE, audit: makeAudit({ ok: true, ms: 600 }) },
    score: 4,
  },
  // ── service-category regex (score.ts:46) ────────────────────────────
  {
    name: "service category 'Dentist' adds +8 (case-insensitive)",
    lead: { category: "Dentist", website: SITE },
    score: 8,
    reason: "service business (+8)",
  },
  {
    name: "service keyword in the NAME adds +8",
    lead: { name: "Radiance Salon", website: SITE },
    score: 8,
    reason: "service business (+8)",
  },
  {
    name: "'Real Estate' (spaced) matches real ?estate",
    lead: { name: "Real Estate Brokers", website: SITE },
    score: 8,
    reason: "service business (+8)",
  },
  {
    name: "'RealEstate' (unspaced) matches too",
    lead: { name: "RealEstate Hub", website: SITE },
    score: 8,
    reason: "service business (+8)",
  },
  {
    name: "uppercase 'ACME CAFE' matches (i flag)",
    lead: { name: "ACME CAFE", website: SITE },
    score: 8,
    reason: "service business (+8)",
  },
  {
    name: "non-service trade 'plumbing services' gets no bonus",
    lead: { name: "Suresh Plumbing Services", website: SITE },
    score: 4,
  },
  // ── clamps ───────────────────────────────────────────────────────────
  {
    name: "a website-only lead (raw score 0) clamps UP to 4 with the fallback reason",
    lead: { website: SITE },
    score: 4,
    reason: "limited data — enrich for accuracy",
  },
];

describe("computeScore — weight table", () => {
  it.each(rows)("$name", ({ lead, score, reason }) => {
    const r = computeScore(lead);
    expect(r.score).toBe(score);
    if (reason) expect(r.reason).toContain(reason);
  });

  it("combines additively in the documented order", () => {
    const r = computeScore({
      email: "a@b.in",
      phone: "+919876543210",
      instagram: "x",
      rating: 4.5,
      reviews: 80,
      category: "salon",
    }); // no website
    expect(r.score).toBe(91); // 25+18+8+10+8+14+8 = 91 (see max test)
    expect(r.reason).toEqual([
      "email found (+25)",
      "phone (+18)",
      "socials (+8)",
      "rating 4.5★ (+10)",
      "80 reviews — real demand (+8)",
      "no website — big opportunity (+14)",
      "service business (+8)",
    ]);
  });

  it("the theoretical max is 91 — the 99 ceiling is unreachable with current weights", () => {
    // whatsapp+12 is phone-exclusive; the audit bonuses (+12/+8) are no-website-exclusive,
    // so 25+18+8+10+8+14+8 = 91 is the most any lead can score today.
    const max = computeScore({
      email: "a@b.in",
      phone: "+919876543210",
      instagram: "x",
      facebook: "y",
      rating: 4.9,
      reviews: 500,
      category: "hotel",
    });
    expect(max.score).toBe(91);
    expect(max.score).toBeLessThanOrEqual(99);
  });

  it("AUDIT §7.24 invariant: no reason may contain ', ' (the UI splits scoreReason on it)", () => {
    for (const row of rows) {
      for (const why of computeScore(row.lead).reason) {
        expect(why.includes(", "), `reason "${why}" would corrupt the UI breakdown`).toBe(false);
      }
    }
  });
});
```

### 3.b `tests/unit/negotiator.test.ts` (complete)

Covers: the agreement regex (full token table + word-boundary negatives), the §7.3 "ok at turn ≥ 4 locks a ₹14,999 deal" bug pinned with `it.fails` (plus a _shadow_ test that pins today's behavior so the fix flip is visible in one commit), every objection handler, the opening/discovery branch and `ctx()` rendering, the even/odd generic advance, the dead both-branches-equal ternary at `negotiator.ts:99` (§8.3), env-driven pricing, and the Gemini path through `negotiate()` — fallback-to-rules on no key / HTTP error / thrown fetch / empty text, the last-8-turns window with `assistant→model` role mapping, and the `DEAL_LOCKED` sentinel (§7.4).

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { negotiate, ruleReply } from "@/lib/engines/negotiator";
import { installFetchMock, jsonResponse } from "../helpers/fetch-mock";
import { makeAudit, makeChat, makeLead } from "../helpers/factories";

const negotiatingLead = () =>
  makeLead({
    stage: "negotiating",
    website: "https://sharmadental.in",
    audit: makeAudit({ estLeakPerMonth: 28800 }),
  });

describe("ruleReply — agreement detection & deal lock", () => {
  it.each([
    "yes",
    "haan",
    "ha",
    "ok",
    "okay",
    "done",
    "deal",
    "final",
    "finalised", // the regex lists finalised/finalize but NOT "finalized" (with the d)
    "let's do it",
    "lets do",
    "go ahead",
    "send the contract",
    "send contract",
    "send agreement",
    "send invoice",
    "karna hai",
    "karni hai",
    "karwana",
    "book it",
    "accept",
  ])("'%s' counts as agreement while negotiating (locks — intended close path)", (msg) => {
    const r = ruleReply(negotiatingLead(), msg, makeChat(0));
    expect(r.locked).toBe(true);
    expect(r.stage).toBe("won");
  });

  it.each(["no", "not yet", "maybe later", "the site is broken", "how much for maintenance"])(
    "'%s' does not lock",
    (msg) => {
      expect(ruleReply(negotiatingLead(), msg, makeChat(0)).locked).toBe(false);
    },
  );

  it("locks an unambiguous close with the full contract reply and the starter price", () => {
    const r = ruleReply(negotiatingLead(), "yes, please send the contract", makeChat(1));
    expect(r.locked).toBe(true);
    expect(r.stage).toBe("won");
    expect(r.dealValue).toBe(14999); // default LEADFORGE_PRICE_STARTER "14,999" de-comma'd
    expect(r.reply).toContain("Locking it in");
    expect(r.reply).toContain("₹14,999");
    expect(r.reply).toContain("7 working days");
    expect(r.reply).toContain("conversion-ready website + local SEO"); // default offer
  });

  it("the close gate is stage==='negotiating' OR turns>=4", () => {
    // 4 turns + new-stage lead + explicit agreement → locks
    expect(ruleReply(makeLead({ stage: "new" }), "yes", makeChat(4)).locked).toBe(true);
    // 3 turns + new-stage lead → does not lock
    expect(ruleReply(makeLead({ stage: "new" }), "yes", makeChat(3)).locked).toBe(false);
  });

  it.fails("AUDIT §7.3 (currently broken): a bare 'ok' at turn >= 4 locks a ₹14,999 deal", () => {
    const r = ruleReply(makeLead({ stage: "new" }), "ok", makeChat(4));
    // Desired behavior: a generic agreement token must NOT auto-close a deal.
    expect(r.locked).toBe(false);
    expect(r.dealValue).toBeUndefined();
  });

  it("AUDIT §7.3 shadow (pins today's behavior — delete when the regex is tightened)", () => {
    const r = ruleReply(makeLead({ stage: "new" }), "ok", makeChat(4));
    expect(r.locked).toBe(true);
    expect(r.dealValue).toBe(14999);
  });
});

describe("ruleReply — objection handlers", () => {
  it("price objection: cites the lead's leak figure and both tiers", () => {
    const r = ruleReply(negotiatingLead(), "this is too expensive for me", makeChat(2));
    expect(r.locked).toBe(false);
    expect(r.stage).toBe("negotiating");
    expect(r.reply).toContain("28,800"); // en-IN formatted estLeakPerMonth
    expect(r.reply).toContain("14,999");
    expect(r.reply).toContain("29,999");
  });

  it("price objection without an audit falls back to the ₹20,000 default", () => {
    const r = ruleReply(makeLead({ stage: "negotiating" }), "your rate is too high", makeChat(2));
    expect(r.reply).toContain("20,000");
  });

  it("trust objection: pitches the demo, risk-reversal, stage negotiating", () => {
    const r = ruleReply(negotiatingLead(), "how do i know this isn't a scam?", makeChat(2));
    expect(r.locked).toBe(false);
    expect(r.stage).toBe("negotiating");
    expect(r.reply).toContain("https://demo.example.com"); // default LEADFORGE_DEMO_URL
    expect(r.reply).toContain("7-day delivery");
  });

  it("time objection: defers, keeps the current stage", () => {
    expect(
      ruleReply(makeLead({ stage: "new" }), "i'm busy, call back later", makeChat(2)).stage,
    ).toBe("contacted");
    expect(
      ruleReply(makeLead({ stage: "contacted" }), "i'm busy, call back later", makeChat(2)).stage,
    ).toBe("contacted");
    expect(ruleReply(makeLead({ stage: "negotiating" }), "very busy now", makeChat(2)).stage).toBe(
      "negotiating",
    );
    expect(ruleReply(makeLead({ stage: "negotiating" }), "very busy now", makeChat(2)).locked).toBe(
      false,
    );
  });

  it("competitor objection: differentiators, stage negotiating", () => {
    const r = ruleReply(negotiatingLead(), "we already have an agency handling this", makeChat(2));
    expect(r.locked).toBe(false);
    expect(r.stage).toBe("negotiating");
    expect(r.reply).toContain("side-by-side teardown");
  });
});

describe("ruleReply — opening / discovery and generic advance", () => {
  it("first two turns always get the opening pitch with rendered lead context", () => {
    const r = ruleReply(
      makeLead({ audit: makeAudit({ estLeakPerMonth: 25000 }) }), // no website
      "who is this?",
      [],
    );
    expect(r.stage).toBe("contacted");
    expect(r.locked).toBe(false);
    expect(r.reply).toContain("Sharma Dental Care");
    expect(r.reply).toContain("has NO website"); // ctx() branch for website-less leads
    expect(r.reply).toContain("losing ~₹25,000/month to the gap");
  });

  it("ctx() mentions the audit score for leads that have a website", () => {
    const r = ruleReply(
      makeLead({ website: "https://sharmadental.in", audit: makeAudit({ score: 62 }) }),
      "hello?",
      [],
    );
    expect(r.reply).toContain("website scores 62/100");
  });

  it("a greeting after turn 2 routes back to discovery, not the generic script", () => {
    const r = ruleReply(makeLead({ stage: "contacted" }), "namaste ji", makeChat(3));
    expect(r.stage).toBe("contacted");
  });

  it("generic advance, even turns → demo-walk script", () => {
    const r = ruleReply(makeLead({ stage: "contacted" }), "sure, tell me more", makeChat(2));
    expect(r.stage).toBe("negotiating");
    expect(r.locked).toBe(false);
    expect(r.reply).toContain("When can I ping you");
  });

  it("generic advance, odd turns → plainly-pitch script with the starter price", () => {
    const r = ruleReply(negotiatingLead(), "hmm interesting", makeChat(3));
    expect(r.reply).toContain("Shall we lock this week's slot?");
    expect(r.reply).toContain("14,999");
    expect(r.reply).toContain("28,800"); // the audit leak line
  });

  it("AUDIT §8.3: the stage ternary at negotiator.ts:99 is dead — both branches yield 'negotiating'", () => {
    const fresh = ruleReply(makeLead({ stage: "new" }), "carry on", makeChat(2));
    const mid = ruleReply(makeLead({ stage: "contacted" }), "carry on", makeChat(2));
    expect(fresh.stage).toBe("negotiating");
    expect(mid.stage).toBe("negotiating");
    // Simplification target: `stage: "negotiating"` — this test stays green after that fix.
    expect(fresh.stage).toBe(mid.stage);
  });
});

describe("ruleReply — env-driven pricing", () => {
  it("honours LEADFORGE_PRICE_STARTER / _CURRENCY overrides in the lock reply", () => {
    vi.stubEnv("LEADFORGE_PRICE_STARTER", "25,000");
    vi.stubEnv("LEADFORGE_CURRENCY", "$");
    const r = ruleReply(negotiatingLead(), "ok deal", makeChat(1));
    expect(r.dealValue).toBe(25000);
    expect(r.reply).toContain("$25,000");
    expect(r.reply).not.toContain("₹");
  });
});

describe("negotiate() — Gemini upgrade path (tested through the public async API)", () => {
  beforeEach(() => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-placeholder"); // never a real secret
  });

  it("falls back to ruleReply when no API key is configured", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const lead = makeLead();
    await expect(negotiate(lead, "hello?", [])).resolves.toEqual(ruleReply(lead, "hello?", []));
  });

  it("sends only the last 8 history turns, maps assistant→model, appends the new user message", async () => {
    const mock = installFetchMock();
    mock.on(
      /generativelanguage\.googleapis\.com/,
      jsonResponse({
        candidates: [{ content: { parts: [{ text: "Which area gets you most enquiries?" }] } }],
      }),
    );
    const lead = negotiatingLead();
    const history = makeChat(12);
    const r = await negotiate(lead, "yes", history);

    expect(r.locked).toBe(false);
    expect(r.stage).toBe("negotiating");

    const call = mock.lastCall();
    expect(call.url).toContain("models/gemini-2.0-flash:generateContent");
    // AUDIT §6.5: the API key travels in the URL query string (placeholder here).
    expect(call.url).toContain("key=test-key-placeholder");

    const body = JSON.parse(call.bodyText!) as {
      system_instruction: { parts: { text: string }[] };
      contents: { role: string; parts: { text: string }[] }[];
      generationConfig: { temperature: number; maxOutputTokens: number };
    };
    expect(body.system_instruction.parts[0].text).toContain("DealLock");
    expect(body.system_instruction.parts[0].text).toContain("Sharma Dental Care");
    expect(body.contents).toHaveLength(9); // history.slice(-8) + current message
    expect(body.contents[0].role).toBe("user"); // turn 4 of 12 (even → user)
    expect(body.contents[7].role).toBe("model"); // turn 11 (odd → assistant → "model")
    expect(body.contents[8]).toMatchObject({ role: "user" });
    expect(body.contents[8].parts[0].text).toBe("yes");
    expect(body.generationConfig).toEqual({ temperature: 0.7, maxOutputTokens: 300 });
  });

  it("treats DEAL_LOCKED in the model output as a lock (AUDIT §7.4 sentinel)", async () => {
    const mock = installFetchMock();
    mock.on(
      /generativelanguage/,
      jsonResponse({ candidates: [{ content: { parts: [{ text: "DEAL_LOCKED" }] } }] }),
    );
    const lead = negotiatingLead();
    const history = makeChat(2);
    const r = await negotiate(lead, "ok done", history);
    expect(r.locked).toBe(true);
    expect(r.stage).toBe("won");
    expect(r.dealValue).toBe(14999);
    // The lock reply is reused from the rule engine's own close script:
    expect(r.reply).toBe(ruleReply(lead, "deal", history).reply);
    expect(r.reply).toContain("Locking it in");
  });

  it.each([
    [
      "HTTP error",
      (mock: ReturnType<typeof installFetchMock>) =>
        mock.on(/generativelanguage/, jsonResponse({ error: { message: "quota" } }, 500)),
    ],
    [
      "fetch throw",
      (mock: ReturnType<typeof installFetchMock>) =>
        mock.on(/generativelanguage/, () => {
          throw new Error("ECONNREFUSED");
        }),
    ],
    [
      "empty candidates",
      (mock: ReturnType<typeof installFetchMock>) =>
        mock.on(/generativelanguage/, jsonResponse({ candidates: [] })),
    ],
  ])("falls back to rules on %s", async (_label, setup) => {
    const mock = installFetchMock();
    setup(mock);
    const lead = makeLead();
    await expect(negotiate(lead, "hi", [])).resolves.toEqual(ruleReply(lead, "hi", []));
  });
});
```

### 3.c `tests/unit/hunt.test.ts` (complete)

Covers: `normalizeUrl`/`hostOf` tables; `extractContacts` (email dedupe/lowercasing/asset-filter, the phone formats, the §7.18 date-as-phone false positive and the ≥10-digit `cleanPhone` rule, the §7.5 `instagram.com/reel/` and `facebook.com/profile.php` capture bugs, `wa.me` extraction); `huntMaps` (Nominatim→bbox reordering, query construction, exact + substring TAG_MAP matching + unknown-niche fallback, `out center` cap, element→Candidate mapping, §7.6 node/way id dedupe collision, the §6.4 unescaped-quote injection payload pinned as _current_ output, all error paths); `huntSearch` against the fixture HTML (redirect decoding, tag/entity stripping, `/y.js` ad skip, `hostOf` name fallback, the html→lite fallback chain, total-failure error, limit slicing, frozen-clock ids); and `huntCrawl` (direct contacts, contact-page follow, dead-end and error tolerance, failure status, title fallback). Private helpers (`cleanPhone`, `TAG_MAP`, `escapeRe`, `parseDdg`, `decodeDdg`) are exercised through these exported surfaces — exporting them would allow tighter pins (one-line change each).

```ts
import { describe, expect, it, vi } from "vitest";
import {
  extractContacts,
  hostOf,
  huntCrawl,
  huntMaps,
  huntSearch,
  normalizeUrl,
} from "@/lib/engines/hunt";
import { htmlResponse, installFetchMock, jsonResponse } from "../helpers/fetch-mock";
import { DDG_HTML, NOMINATIM_PUNE, OVERPASS_DENTIST_PUNE } from "../helpers/fixtures";

/* ───────────────────────── pure helpers ───────────────────────── */

describe("normalizeUrl", () => {
  it.each([
    ["acme.in", "https://acme.in"],
    ["  acme.in  ", "https://acme.in"],
    ["http://acme.in", "http://acme.in"],
    ["HTTPS://ACME.IN/PATH", "HTTPS://ACME.IN/PATH"],
    ["https://", "https://"], // AUDIT §7.8-adjacent: scheme-prepending is the ONLY validation
  ])("normalizeUrl(%j) → %j", (input, want) => {
    expect(normalizeUrl(input)).toBe(want);
  });
});

describe("hostOf", () => {
  it.each([
    ["https://www.acme.in/about?x=1", "acme.in"],
    ["acme.in", "acme.in"],
    ["http://www.shop.co.in:8080/x", "shop.co.in"],
  ])("hostOf(%j) → %j", (input, want) => {
    expect(hostOf(input)).toBe(want);
  });
  it("returns the input when parsing fails", () => {
    expect(hostOf("not a url")).toBe("not a url");
  });
});

/* ───────────────────────── extractContacts ───────────────────────── */

describe("extractContacts", () => {
  it("collects, dedupes and lowercases emails", () => {
    const r = extractContacts("<p>Mail Info@ACME.in, INFO@acme.in or sales@acme.in</p>");
    expect(r.emails).toEqual(["info@acme.in", "sales@acme.in"]);
  });

  it("drops image/asset lookalike addresses (hunt.ts:24 extension filter)", () => {
    const r = extractContacts("sales@acme.in.png is an asset, but real@acme.in is a person");
    expect(r.emails).toEqual(["real@acme.in"]);
  });

  it("keeps genuine phone numbers across common formats (cleanPhone ≥ 10 digits)", () => {
    const r = extractContacts("Call +91 98765 43210, office line 020-4004-5005");
    expect(r.phones).toEqual(["+919876543210", "02040045005"]);
  });

  it("AUDIT §7.18 (known bug): a date next to a price is harvested as a phone", () => {
    // "2024-2025 14999" spans ≥10 digits across the [\d\s\-().] class → survives cleanPhone.
    const r = extractContacts("<p>Launch offer 2024-2025 14999 rupees</p>");
    expect(r.phones).toEqual(["2024202514999"]);
  });

  it("bare date ranges are dropped by the ≥10-digit rule", () => {
    const r = extractContacts("<p>Session years 2024-2025</p>");
    expect(r.phones).toEqual([]);
  });

  it("captures a plain Instagram handle", () => {
    expect(
      extractContacts('<a href="https://www.instagram.com/brushandblush.in/">us</a>').instagram,
    ).toBe("brushandblush.in");
  });

  it("AUDIT §7.5 (known bug): instagram.com/reel/… captures 'reel' as the handle", () => {
    expect(extractContacts("watch https://www.instagram.com/reel/DXyz1234/ now").instagram).toBe(
      "reel",
    );
  });

  it("AUDIT §7.5 (known bug): instagram.com/tv/… captures 'tv'; /p/ luckily produces nothing (handle needs 2+ chars)", () => {
    expect(extractContacts("see https://www.instagram.com/tv/CxYz1234/").instagram).toBe("tv");
    expect(extractContacts("see https://www.instagram.com/p/CxYz1234/").instagram).toBeUndefined();
  });

  it("AUDIT §7.5 (known bug): facebook profile.php captures 'profile.php'", () => {
    expect(
      extractContacts("page: https://www.facebook.com/profile.php?id=100064321").facebook,
    ).toBe("profile.php");
  });

  it("captures a plain Facebook page slug", () => {
    expect(extractContacts("https://facebook.com/BrushBlushGoa").facebook).toBe("BrushBlushGoa");
  });

  it("captures wa.me numbers with or without +", () => {
    expect(extractContacts("chat: wa.me/+919876543210").whatsapp).toBe("+919876543210");
    expect(extractContacts("chat: https://wa.me/919876543210").whatsapp).toBe("919876543210");
  });
});

/* ───────────────────────── huntMaps ───────────────────────── */

describe("huntMaps", () => {
  it("geocodes the city, composes the Overpass QL, and maps elements to candidates", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim\.openstreetmap\.org/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api\.de/, jsonResponse(OVERPASS_DENTIST_PUNE));

    const out = await huntMaps("dentist", "Pune", 15);

    expect(mock.calls).toHaveLength(2);
    expect(mock.callTo("nominatim")!.url).toContain("q=Pune");
    expect(mock.callTo("overpass-api")!.method).toBe("POST");

    const q = mock.callTo("overpass-api")!.form.get("data")!;
    expect(q).toContain("[out:json][timeout:40];(");
    // Nominatim's (s, n, w, e) boundingbox must be re-ordered to Overpass's (s, w, n, e):
    expect(q).toContain('node["amenity"="dentist"](18.4,73.7,18.65,73.98);');
    expect(q).toContain('way["healthcare"="dentist"](18.4,73.7,18.65,73.98);');
    expect(q).toContain('node["name"~"dentist",i](18.4,73.7,18.65,73.98);');
    expect(q).toContain("out center 60;"); // min(15*4, 160)

    expect(out).toHaveLength(2); // way 501 deduped (§7.6), node 503 nameless
    expect(out[0]).toEqual({
      id: "osm-node-501",
      name: "Sharma Dental Care",
      category: "dentist",
      city: "Pune",
      address: "FC Road Pune",
      phone: "+91 98765 43210", // t.phone passes through unmodified
      website: "https://sharmadental.in", // normalizeUrl applied
      email: "care@sharmadental.in",
      whatsapp: "+919876543210",
      instagram: "sharmadental", // contact:instagram split to the last path segment
      facebook: undefined,
      source: "maps",
      meta: "18.5204, 73.8567",
    });
    expect(out[1].name).toBe("NoName Ops"); // operator fallback (name → operator → brand)
    expect(out[1].website).toBeUndefined();
    // AUDIT §7.6 (known bug): node/way numeric id spaces collide — the gym is dropped.
    expect(out.map((c) => c.name)).not.toContain("Kolab Gym");
  });

  it("TAG_MAP exact key: 'dhaba' maps to restaurant + fast_food filters", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api/, jsonResponse({ elements: [] }));
    await huntMaps("dhaba", "Pune", 5);
    const q = mock.lastCall().form.get("data")!;
    expect(q).toContain('node["amenity"="restaurant"](');
    expect(q).toContain('node["amenity"="fast_food"](');
  });

  it("TAG_MAP substring fallback: 'multicuisine restaurant' inherits the restaurant filters", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api/, jsonResponse({ elements: [] }));
    await huntMaps("multicuisine restaurant", "Pune", 5);
    const q = mock.lastCall().form.get("data")!;
    expect(q).toContain('node["amenity"="restaurant"](');
    expect(q).not.toContain('["amenity"="dentist"]');
  });

  it("unknown niche → no tag filters, only the name/cuisine regex fallbacks", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api/, jsonResponse({ elements: [] }));
    await huntMaps("blacksmith", "Pune", 5);
    const q = mock.lastCall().form.get("data")!;
    expect(q).not.toContain('["amenity"=');
    expect(q).not.toContain('["shop"=');
    expect(q).toContain('node["name"~"blacksmith",i](');
    expect(q).toContain('way["cuisine"~"blacksmith",i](');
  });

  it("caps the `out center` at 160 and respects small limits", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api/, jsonResponse(OVERPASS_DENTIST_PUNE));
    await huntMaps("dentist", "Pune", 100);
    expect(mock.lastCall().form.get("data")).toContain("out center 160;");
    const one = await huntMaps("dentist", "Pune", 1);
    expect(one).toHaveLength(1);
  });

  it("AUDIT §6.4 (documents the injection — flip this assertion after the escapeRe fix): the raw niche, quotes and all, is interpolated into the QL string", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api/, jsonResponse({ elements: [] }));
    await huntMaps('x"; out meta; //', "Pune", 5);
    const q = mock.lastCall().form.get("data")!;
    // escapeRe (hunt.ts:80-82) escapes regex metacharacters but NOT `"`, so the quote
    // after `x` terminates the QL string literal and `out meta;` executes as a statement.
    expect(q).toContain('node["name"~"x"; out meta; //",i]');
    // After the §6.4 fix, change this to assert the *escaped* form, e.g. `x\"; out meta; //`
    // (or, better, that a quote-bearing niche is rejected before query construction).
  });

  it("throws a friendly error when the city is unknown", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse([]));
    await expect(huntMaps("dentist", "Atlantis", 5)).rejects.toThrow(
      'City "Atlantis" not found in the maps index',
    );
  });

  it("throws when the geocoder fails", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse("boom", 500));
    await expect(huntMaps("dentist", "Pune", 5)).rejects.toThrow("City lookup failed (500)");
  });

  it("throws when the Overpass endpoint fails", async () => {
    const mock = installFetchMock();
    mock.on(/nominatim/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api/, jsonResponse({ error: "rate limited" }, 502));
    await expect(huntMaps("dentist", "Pune", 5)).rejects.toThrow("Map directory returned 502");
  });
});

/* ───────────────────────── huntSearch ───────────────────────── */

describe("huntSearch", () => {
  it("parses the fixture HTML: decodes uddg redirects, strips tags/entities, skips /y.js ads", async () => {
    const mock = installFetchMock();
    mock.on(/duckduckgo\.com/, htmlResponse(DDG_HTML));

    const out = await huntSearch("sharma dental pune", 25);

    expect(mock.callTo("html.duckduckgo.com")!.url).toBe(
      "https://html.duckduckgo.com/html/?q=sharma%20dental%20pune",
    );
    expect(out).toHaveLength(4); // 5 anchors minus the ad
    expect(out[0].website).toBe("https://www.sharmadental.in/"); // uddg decoded
    expect(out[0].name).toBe("Sharma Dental Clinic Dentist in Kothrud, Pune & PCMC"); // <b> + &amp; stripped
    expect(out[0].meta).toContain("Book an appointment online. Call now '+91 98765 43210'."); // &#x27; decoded
    expect(out[0].source).toBe("search");
    expect(out[1].website).toBe("https://www.toastcafe.in/menu"); // direct link untouched
    expect(out[1].meta).toBe("coffee & bakery · open till 11pm · Koramangala");
    expect(out[2].website).toBe("https://namastehostel.in/rooms?ref=ddg"); // %3F/%3D decoded
    expect(out[3].name).toBe("onlyhost.in"); // empty anchor text → hostOf fallback
    expect(out.map((c) => c.website)).not.toContain(expect.stringContaining("y.js"));
    expect(out.map((c) => c.name)).not.toContain("Sponsored: Cheapest Dentist Deals");
  });

  it("ids are web-<base36 now>-<index> and stable under a frozen clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/duckduckgo\.com/, htmlResponse(DDG_HTML));
    const out = await huntSearch("q", 25);
    const ts = new Date("2026-08-29T06:00:00.000Z").getTime().toString(36);
    expect(out.map((c) => c.id)).toEqual([
      `web-${ts}-0`,
      `web-${ts}-1`,
      `web-${ts}-2`,
      `web-${ts}-3`,
    ]);
  });

  it("falls back to the lite endpoint when the HTML endpoint is blocked", async () => {
    const mock = installFetchMock();
    mock.on("html.duckduckgo.com", htmlResponse("<html>blocked by bot-wall</html>", 403));
    mock.on("lite.duckduckgo.com", htmlResponse(DDG_HTML));
    const out = await huntSearch("q", 25);
    expect(out).toHaveLength(4);
    expect(mock.callTo("lite.duckduckgo.com")).toBeDefined();
  });

  it("falls back when the first endpoint answers ok-but-tiny HTML (length ≤ 500)", async () => {
    const mock = installFetchMock();
    mock.on("html.duckduckgo.com", htmlResponse("<html>403</html>"));
    mock.on("lite.duckduckgo.com", htmlResponse(DDG_HTML));
    await expect(huntSearch("q", 25)).resolves.toHaveLength(4);
    expect(mock.calls).toHaveLength(2);
  });

  it("throws when every search frontend is unreachable", async () => {
    const mock = installFetchMock();
    mock.on(/duckduckgo\.com/, htmlResponse("", 503));
    await expect(huntSearch("q", 10)).rejects.toThrow(
      "Search engine unreachable from this machine",
    );
  });

  it("slices results to the requested limit", async () => {
    const mock = installFetchMock();
    mock.on(/duckduckgo\.com/, htmlResponse(DDG_HTML));
    await expect(huntSearch("q", 2)).resolves.toHaveLength(2);
  });
});

/* ───────────────────────── huntCrawl ───────────────────────── */

const HOME_NO_CONTACTS = `<!doctype html><html><head><title>Brush &amp; Blush Studio</title></head>
<body><nav><a href="/contact">Contact us</a><a href="/pricing">Pricing</a></nav></body></html>`;
const CONTACT_PAGE = `<html><body><p>Write to hello@brushblush.in or sales@brushblush.in — call 020-4004-5005 · chat wa.me/919876543210</p></body></html>`;
const HOME_WITH_CONTACTS = `<html><head><title>Acme Dental</title></head><body><p>mail care@acmedental.in or call +91 98765 43210</p></body></html>`;

describe("huntCrawl", () => {
  it("returns homepage contacts directly without following anything", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(HOME_WITH_CONTACTS));
    const [c] = await huntCrawl("acmedental.in");
    expect(mock.calls).toHaveLength(1);
    expect(c.name).toBe("Acme Dental");
    expect(c.email).toBe("care@acmedental.in");
    expect(c.phone).toBe("+919876543210"); // cleanPhone keeps the +
    expect(c.source).toBe("crawl");
    expect(c.meta).toBe("homepage deep-crawl"); // only one email found
  });

  it("follows the first /contact-ish link only when the homepage yields nothing", async () => {
    const mock = installFetchMock();
    mock.on("brushblush.in/contact", htmlResponse(CONTACT_PAGE));
    mock.on("brushblush.in", htmlResponse(HOME_NO_CONTACTS));
    const [c] = await huntCrawl("brushblush.in");
    expect(mock.calls.map((x) => x.url)).toEqual([
      "https://brushblush.in",
      "https://brushblush.in/contact",
    ]);
    expect(c.email).toBe("hello@brushblush.in");
    expect(c.phone).toBe("02040045005");
    expect(c.whatsapp).toBe("919876543210");
    expect(c.meta).toBe("also found: sales@brushblush.in"); // extra emails go to meta
    // Crawl titles are NOT entity-decoded (micro-bug worth fixing while here):
    expect(c.name).toBe("Brush &amp; Blush Studio");
  });

  it("returns an empty-contact candidate when the followed page has nothing (no crash, no extra pages)", async () => {
    const mock = installFetchMock();
    mock.on("brushblush.in/contact", htmlResponse("<html><body>coming soon</body></html>"));
    mock.on("brushblush.in", htmlResponse(HOME_NO_CONTACTS));
    const [c] = await huntCrawl("brushblush.in");
    expect(mock.calls).toHaveLength(2); // it does NOT also try /contact-us or /about
    expect(c.email).toBeUndefined();
    expect(c.phone).toBeUndefined();
    expect(c.meta).toBe("homepage deep-crawl");
  });

  it("ignores errors on the followed page", async () => {
    const mock = installFetchMock();
    mock.on("brushblush.in/contact", () => {
      throw new Error("timed out");
    });
    mock.on("brushblush.in", htmlResponse(HOME_NO_CONTACTS));
    const [c] = await huntCrawl("brushblush.in");
    expect(c.email).toBeUndefined();
  });

  it("throws when the site itself fails", async () => {
    const mock = installFetchMock();
    mock.on(/deadshop\.in/, htmlResponse("", 500));
    await expect(huntCrawl("deadshop.in")).rejects.toThrow("Site returned 500");
  });

  it("falls back to the hostname when <title> is missing", async () => {
    const mock = installFetchMock();
    mock.on(/notitle\.in/, htmlResponse("<html><body><p>hi</p></body></html>"));
    const [c] = await huntCrawl("notitle.in");
    expect(c.name).toBe("notitle.in");
  });
});
```

### 3.d `tests/unit/audit.test.ts` (complete)

Covers: the two pre-baked failure results (no website → ₹30,000; unreachable → ₹28,000); latency capture via the fake-`Date`-only clock (3.5 s → slow note + −15; 300 ms → fast +10); the HTTPS derivation including the `res.url` downgrade case; the §7.17 CTA regex false positive (`border` contains `order`); viewport/title branches; both clamp bounds (floor 3 reachable, ceiling 98 provably unreachable with current weights — max is 78); the fabricated `estLeakPerMonth` formula pinned exactly (base 15,000 + score tier 12,000/7,000/3,000 + `min(max(reviews,10)*60, 9000)`); and a full-object deterministic pin of the success shape.

```ts
import { describe, expect, it, vi } from "vitest";
import { auditSite } from "@/lib/engines/audit";
import { htmlResponse, installFetchMock } from "../helpers/fetch-mock";
import { makeLead } from "../helpers/factories";

const SITE_OK = `<!doctype html><html><head><title>Sharma Dental Care — Best dentist in Pune</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><a class="btn" href="/book">Book an appointment</a></body></html>`;

const SITE_MIN = `<html><head><title>x</title></head><body>nothing here</body></html>`;

const SITE_BORDER_ONLY = `<html><body><style>.btn{border:1px solid}</style></body></html>`;

describe("auditSite — pre-baked failure results", () => {
  it("no website → the no-site failure with the ₹30,000 leak, without any fetch", async () => {
    const mock = installFetchMock();
    const r = await auditSite(makeLead({ website: undefined }));
    expect(mock.calls).toHaveLength(0);
    expect(r.ok).toBe(false);
    expect(r.https).toBe(false);
    expect(r.ms).toBe(0);
    expect(r.score).toBe(0);
    expect(r.estLeakPerMonth).toBe(30000);
    expect(r.notes).toEqual(["No website found — every enquiry is going to competitors."]);
    expect(typeof r.at).toBe("string");
  });

  it("unreachable site → the dead-link failure with the ₹28,000 leak", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      throw new Error("ECONNREFUSED");
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.ok).toBe(false);
    expect(r.estLeakPerMonth).toBe(28000);
    expect(r.notes).toEqual([
      "Website unreachable or timed out — dead link is costing them leads every day.",
    ]);
  });
});

describe("auditSite — latency capture (fake Date only, clock advanced inside the mock)", () => {
  it("a 3.5 s load earns the slow note and the −15 penalty", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(3500);
      return htmlResponse(SITE_OK);
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.ms).toBe(3500);
    expect(r.at).toBe("2026-08-29T06:00:00.000Z"); // captured before the fetch
    expect(r.notes).toContain("Loads in 3.5s — visitors bounce before it renders.");
    // 50 +10 https −15 slow +8 title = 53
    expect(r.score).toBe(53);
    // leak: 15000 + tier(<65 → 7000) + 30*60 = 23800
    expect(r.estLeakPerMonth).toBe(23800);
  });

  it("a 300 ms load earns the +10 fast bonus", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(300);
      return htmlResponse(SITE_OK);
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.ms).toBe(300);
    expect(r.score).toBe(78); // 50 +10 https +10 fast +8 title
    expect(r.notes).toEqual(["Solid site — pitch SEO / speed / conversion polish instead."]);
  });
});

describe("auditSite — HTTPS derivation", () => {
  it("https website with a clean final URL → https: true", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(SITE_OK)); // constructed Response.url defaults to ""
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.https).toBe(true);
  });

  it("http:// website → https: false with the 'Not secure' note (−20)", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(100);
      return htmlResponse(SITE_OK);
    });
    const r = await auditSite(makeLead({ website: "http://acmedental.in" }));
    expect(r.https).toBe(false);
    expect(r.notes).toContain("No HTTPS — browsers flag it 'Not secure'.");
  });

  it("https website downgraded to http:// in res.url → https: false", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(SITE_OK, 200, "http://acmedental.in/"));
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.https).toBe(false);
  });
});

describe("auditSite — signal detection", () => {
  it("AUDIT §7.17 (known bug): the word 'border' (as in CSS) satisfies the CTA regex", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(100);
      return htmlResponse(SITE_BORDER_ONLY);
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.hasCta).toBe(true); // "border" contains "order" — the −12 penalty is skipped
    expect(r.hasViewport).toBe(false);
    expect(r.notes).toContain("No mobile viewport tag — layout breaks on phones.");
    expect(r.notes).toContain("Missing/weak page title — invisible to local search.");
    expect(r.score).toBe(45); // 50 +10 https +10 fast −25 viewport
  });

  it("viewport and CTA detection on a healthy page", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(300);
      return htmlResponse(SITE_OK);
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.hasViewport).toBe(true);
    expect(r.hasCta).toBe(true);
    expect(r.title).toBe("Sharma Dental Care — Best dentist in Pune");
  });
});

describe("auditSite — clamps (audit.ts:62)", () => {
  it("clamps at the 3 floor for a maximally bad page", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(3500);
      return htmlResponse(SITE_MIN);
    });
    const r = await auditSite(makeLead({ website: "http://acmedental.in" }));
    // 50 −20 http −15 slow −25 viewport −12 no-CTA = −22 → clamped to 3
    expect(r.score).toBe(3);
  });

  it("the 98 ceiling is unreachable with current weights (best case is 78)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(300);
      return htmlResponse(SITE_OK);
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in" }));
    expect(r.score).toBe(78);
    expect(r.score).toBeLessThanOrEqual(98);
  });
});

describe("auditSite — the fabricated estLeakPerMonth formula (AUDIT §4.3, pinned exactly)", () => {
  // 15000 + (score<40 ? 12000 : score<65 ? 7000 : 3000) + min(max(reviews,10) * 60, 9000)
  it.each([
    [
      "good site (78) + 200 reviews → tier 3,000 + capped reviews 9,000",
      SITE_OK,
      "https://acmedental.in",
      200,
      300,
      15000 + 3000 + 9000,
    ],
    [
      "good site (78) + no reviews → default 30 × 60 = 1,800",
      SITE_OK,
      "https://acmedental.in",
      undefined,
      300,
      15000 + 3000 + 1800,
    ],
    [
      "good site (78) + 5 reviews → floored at 10 × 60 = 600",
      SITE_OK,
      "https://acmedental.in",
      5,
      300,
      15000 + 3000 + 600,
    ],
    [
      "mid site (45: https+fast, no viewport, border-CTA) → tier 7,000",
      SITE_BORDER_ONLY,
      "https://acmedental.in",
      undefined,
      100,
      15000 + 7000 + 1800,
    ],
    [
      "bad site (3: http+slow, no viewport, no CTA) → tier 12,000",
      SITE_MIN,
      "http://acmedental.in",
      undefined,
      3500,
      15000 + 12000 + 1800,
    ],
  ])("%s", async (_label, html, website, reviews, msAdvance, want) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(msAdvance);
      return htmlResponse(html);
    });
    const r = await auditSite(makeLead({ website, reviews }));
    expect(r.estLeakPerMonth).toBe(want);
  });

  it("pins the full success shape deterministically (frozen clock)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(300);
      return htmlResponse(SITE_OK);
    });
    const r = await auditSite(makeLead({ website: "https://acmedental.in", reviews: 200 }));
    expect(r).toEqual({
      ok: true,
      https: true,
      ms: 300,
      title: "Sharma Dental Care — Best dentist in Pune",
      hasViewport: true,
      hasCta: true,
      score: 78,
      estLeakPerMonth: 27000, // 15000 + 3000 + 9000
      notes: ["Solid site — pitch SEO / speed / conversion polish instead."],
      at: "2026-08-29T06:00:00.000Z",
    });
  });
});
```

### 3.e `tests/unit/outreach.test.ts` (complete)

Covers the full `buildSequence` matrix (email / whatsapp / instagram / facebook × english / hinglish — note the actual `Tone` union is `english | "hinglish"`, not "formal/casual"), message counts/days/labels, subject presence (email only), universal demo-link and email-pricing invariants, the salutation-name derivation rule, all five `gapLine` branches (including the double-space quirk when a website exists but there is no audit), the `leakLine` en-IN digit grouping (`₹1,23,456`), env-driven pricing/currency/demo URL, and every `outreachLinks` deep link including the 600-character WhatsApp truncation and the encoded mailto body.

```ts
import { describe, expect, it, vi } from "vitest";
import { buildSequence, outreachLinks } from "@/lib/engines/outreach";
import type { Lead } from "@/lib/types";
import { makeAudit, makeLead } from "../helpers/factories";

const noSiteLead = (over: Partial<Lead> = {}) =>
  makeLead({ website: undefined, category: "dentist", ...over });

const auditedLead = (over: Partial<Lead> = {}) =>
  makeLead({
    website: "https://sharmadental.in",
    audit: makeAudit({ score: 62, ms: 900, estLeakPerMonth: 123456 }),
    ...over,
  });

describe("buildSequence — channel × tone matrix", () => {
  const LABELS: Record<string, string[]> = {
    email: ["Day 1 · Hook", "Day 3 · Inaction cost", "Day 7 · Soft close"],
    whatsapp: ["Day 1 · Hook", "Day 3 · Cost", "Day 7 · Close"],
    instagram: ["DM · Hook", "DM · Follow-up"],
    facebook: ["DM · Hook", "DM · Follow-up"],
  };

  it.each(
    (["email", "whatsapp", "instagram", "facebook"] as const).flatMap((ch) =>
      (["english", "hinglish"] as const).map((t) => [ch, t] as const),
    ),
  )("%s × %s returns a well-formed sequence", (channel, tone) => {
    const msgs = buildSequence(makeLead(), channel, tone);
    const isDm = channel === "instagram" || channel === "facebook";
    expect(msgs).toHaveLength(isDm ? 2 : 3);
    expect(msgs.map((m) => m.day)).toEqual(isDm ? [1, 3] : [1, 3, 7]);
    expect(msgs.map((m) => m.label)).toEqual(LABELS[channel]);
    for (const m of msgs) {
      if (channel === "email") expect(m.subject, m.label).toBeTruthy();
      else expect(m.subject, m.label).toBeUndefined();
      expect(m.body.length, m.label).toBeGreaterThan(40);
      // every sequence ends on the demo link (DM day-1 hooks deliberately omit it):
      expect(msgs[msgs.length - 1].body).toContain("https://demo.example.com");
      // pricing appears only in the email Day-3 touch:
      if (channel === "email" && m.day === 3) expect(m.body).toContain("₹14,999");
    }
  });

  it("hinglish register is visibly different from english", () => {
    const en = buildSequence(noSiteLead(), "email", "english")[0];
    const hi = buildSequence(noSiteLead(), "email", "hinglish")[0];
    expect(en.subject).toBe("Quick idea to get Sharma Dental Care more enquiries");
    expect(hi.subject).toContain("ek chhota fix jo enquiries double kar sakta hai");
    expect(hi.body).toContain("Namaste!");
    expect(hi.body).toContain('right now customers searching "dentist"');
  });

  it("derives the salutation from the first comma segment, max 4 words", () => {
    const lead = makeLead({ name: "Sharma Dental Care Pvt Ltd, Juhu, Mumbai" });
    const [d1] = buildSequence(lead, "email", "english");
    expect(d1.subject).toBe("Quick idea to get Sharma Dental Care Pvt more enquiries");
  });

  it("rating/review bits are interpolated when present", () => {
    const body = buildSequence(makeLead({ rating: 4.6, reviews: 87 }), "whatsapp", "english")[0]
      .body;
    expect(body).toContain("(4.6★, 87 reviews)");
  });
});

describe("buildSequence — gapLine branches (surfaced in the Day-1 email body)", () => {
  it("no website → invisible-in-search line, category preferred over name", () => {
    const body = buildSequence(noSiteLead(), "email", "english")[0].body;
    expect(body).toContain('right now customers searching "dentist" online can\'t find you at all');
  });

  it("audit.ok === false → site-down line", () => {
    const body = buildSequence(
      makeLead({ website: "https://x.in", audit: makeAudit({ ok: false }) }),
      "email",
      "english",
    )[0].body;
    expect(body).toContain("your website isn't loading for visitors right now");
  });

  it("audit.ms > 3000 → load-time line", () => {
    const body = buildSequence(
      makeLead({ website: "https://x.in", audit: makeAudit({ ms: 4200 }) }),
      "email",
      "english",
    )[0].body;
    expect(body).toContain("your site takes 4.2s to load on mobile");
  });

  it("no viewport → mobile line", () => {
    const body = buildSequence(
      makeLead({ website: "https://x.in", audit: makeAudit({ ms: 900, hasViewport: false }) }),
      "email",
      "english",
    )[0].body;
    expect(body).toContain("your website isn't built for mobile screens");
  });

  it("healthy audit → the score line (62/100)", () => {
    const body = buildSequence(auditedLead(), "email", "english")[0].body;
    expect(body).toContain("your 62/100 site is leaving bookings on the table");
  });

  it("website but NO audit object → the generic line with a double space (latent template quirk)", () => {
    const body = buildSequence(makeLead({ website: "https://x.in" }), "email", "english")[0].body;
    expect(body).toContain("your  site is leaving bookings on the table");
  });
});

describe("buildSequence — leakLine formatting", () => {
  it("formats the leak figure with en-IN digit grouping (₹1,23,456)", () => {
    const body = buildSequence(auditedLead(), "whatsapp", "english")[1].body;
    expect(body).toContain("that's roughly ₹1,23,456 in lost enquiries every month");
  });

  it("english email Day-1 strips the 'that's roughly' prefix", () => {
    const body = buildSequence(auditedLead(), "email", "english")[0].body;
    expect(body).toContain("around ₹1,23,456 in lost enquiries every month");
  });

  it("no audit → the soft fallback line", () => {
    const body = buildSequence(makeLead({ website: "https://x.in" }), "whatsapp", "english")[1]
      .body;
    expect(body).toContain("every week without fixing this means lost enquiries");
  });
});

describe("env-driven pricing & branding", () => {
  it("honours LEADFORGE_CURRENCY / _PRICE_STARTER / _DEMO_URL", () => {
    vi.stubEnv("LEADFORGE_CURRENCY", "$");
    vi.stubEnv("LEADFORGE_PRICE_STARTER", "25,000");
    vi.stubEnv("LEADFORGE_DEMO_URL", "https://demo.acme.dev");
    const [d1, d3] = buildSequence(makeLead({ website: "https://x.in" }), "email", "english");
    expect(d1.body).toContain("https://demo.acme.dev");
    expect(d3.body).toContain("$25,000");
    expect(d1.body).not.toContain("₹");
  });
});

describe("outreachLinks", () => {
  it("builds every deep link for a fully-populated lead", () => {
    const lead = makeLead({
      phone: "+91 98765 43210",
      whatsapp: "919876543210",
      email: "care@sharmadental.in",
      instagram: "sharmadental",
      facebook: "SharmaDentalPune",
    });
    const links = outreachLinks(lead);
    expect(links.whatsapp).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(links.instagram).toBe("https://ig.me/m/sharmadental");
    expect(links.facebook).toBe("https://m.me/SharmaDentalPune");
    expect(links.call).toBe("tel:+91 98765 43210");

    const mail = new URL(links.email!);
    expect(mail.protocol).toBe("mailto:");
    expect(mail.searchParams.get("subject")).toBe("Quick idea to get more enquiries");
    expect(mail.searchParams.get("body")).toBe(buildSequence(lead, "email", "english")[0].body);
  });

  it("truncates the prefilled WhatsApp text to 600 chars", () => {
    const lead = makeLead({ name: "Acme", category: "x".repeat(900) }); // no website → long gapLine
    const link = outreachLinks(lead).whatsapp!;
    const text = new URL(link).searchParams.get("text")!;
    expect(text).toHaveLength(600);
    const day1 = buildSequence(lead, "whatsapp", "english")[0].body.replace(/\n/g, " ");
    expect(text).toBe(day1.slice(0, 600));
  });

  it("wa.me prefers whatsapp over phone and strips non-digits; phone-only leads still get a link", () => {
    const both = makeLead({ phone: "+91 98765 43210", whatsapp: "919876543210" });
    expect(outreachLinks(both).whatsapp).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    const phoneOnly = makeLead({ phone: "+91 98765 43210" });
    expect(outreachLinks(phoneOnly).whatsapp).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
  });

  it("returns undefined links for a lead with no contact fields", () => {
    expect(outreachLinks(makeLead())).toEqual({
      whatsapp: undefined,
      instagram: undefined,
      facebook: undefined,
      email: undefined,
      call: undefined,
    });
  });
});
```

### 3.f `tests/unit/enrich.test.ts` (complete)

Covers: no-website short-circuit (no fetch); silent `{}` on homepage failure (and no contact-page follow-up after a hard throw); homepage extraction of every contact kind with the engine's own `Mozilla/5.0 LeadForge` UA; strict fill-if-empty merge semantics; the `/contact → /contact-us → /about` fallback order (first page with emails OR phones wins; `/about` never fetched when `/contact-us` hits); the loop still running after a non-ok homepage; the noreply-class email filter; digit-only WhatsApp normalization; and a contract pin of the **route-level** Indian-phone WhatsApp promotion regex (`src/app/api/enrich/route.ts:15` — it lives in the route, not the engine, so it is pinned verbatim here until extracted).

```ts
import { describe, expect, it } from "vitest";
import { enrich } from "@/lib/engines/enrich";
import { htmlResponse, installFetchMock } from "../helpers/fetch-mock";
import { makeLead } from "../helpers/factories";

const HOME_RICH = `<html><head><title>Acme Dental</title></head><body>
  <p>Mail care@acmedental.in · call +91 98765 43210 · chat wa.me/919876543210</p>
  <a href="https://www.instagram.com/acmedental">ig</a> <a href="https://facebook.com/AcmeDentalPune">fb</a>
</body></html>`;

const HOME_EMPTY = `<html><head><title>Acme Dental</title></head><body>Welcome!</body></html>`;

const CONTACT_US = `<html><body><p>Write to hello@acmedental.in or sales@acmedental.in, phone 020-4004-5005</p></body></html>`;

describe("enrich", () => {
  it("returns {} without any fetch when the lead has no website", async () => {
    const mock = installFetchMock();
    await expect(enrich(makeLead())).resolves.toEqual({});
    expect(mock.calls).toHaveLength(0);
  });

  it("returns {} silently when the homepage is unreachable — no fallback pages either", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      throw new Error("DNS fail");
    });
    await expect(enrich(makeLead({ website: "acmedental.in" }))).resolves.toEqual({});
    expect(mock.calls).toHaveLength(1);
  });

  it("extracts every contact kind from the homepage, using its own Mozilla UA", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(HOME_RICH));
    const patch = await enrich(makeLead({ website: "acmedental.in" }));
    expect(mock.calls[0].headers["user-agent"]).toBe("Mozilla/5.0 LeadForge");
    expect(patch).toEqual({
      email: "care@acmedental.in",
      phone: "+919876543210",
      whatsapp: "919876543210", // engine strips \D from the wa.me capture
      instagram: "acmedental",
      facebook: "AcmeDentalPune",
    });
  });

  it("fill-if-empty: already-known fields are never overwritten", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(HOME_RICH));
    const patch = await enrich(
      makeLead({
        website: "acmedental.in",
        email: "owner@acmedental.in",
        phone: "1800 000 000",
        whatsapp: "9999999999",
        instagram: "knownhandle",
        facebook: "KnownPage",
      }),
    );
    expect(patch).toEqual({});
  });

  it("falls back through /contact → /contact-us → /about, stopping at the first page with contacts", async () => {
    const mock = installFetchMock();
    mock.on("acmedental.in/contact-us", htmlResponse(CONTACT_US));
    mock.on(
      "acmedental.in/contact",
      htmlResponse("<html><body>form only, no text contacts</body></html>"),
    );
    mock.on(/acmedental\.in/, htmlResponse(HOME_EMPTY));
    const patch = await enrich(makeLead({ website: "acmedental.in" }));
    expect(mock.calls.map((c) => c.url)).toEqual([
      "https://acmedental.in",
      "https://acmedental.in/contact",
      "https://acmedental.in/contact-us",
    ]); // /about is never fetched — /contact-us won
    expect(patch.email).toBe("hello@acmedental.in");
    expect(patch.phone).toBe("02040045005");
  });

  it("exhausts all three fallback pages and returns {} when nothing is found", async () => {
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(HOME_EMPTY));
    const patch = await enrich(makeLead({ website: "acmedental.in" }));
    expect(patch).toEqual({});
    expect(mock.calls).toHaveLength(4); // homepage + 3 fallbacks
  });

  it("still tries the fallback pages when the homepage answers but is NOT ok", async () => {
    const mock = installFetchMock();
    mock.on("acmedental.in/contact", htmlResponse(CONTACT_US));
    mock.on(/acmedental\.in/, htmlResponse("", 404));
    const patch = await enrich(makeLead({ website: "acmedental.in" }));
    expect(patch.email).toBe("hello@acmedental.in");
  });

  it("skips noreply-style addresses when choosing the email", async () => {
    const page = `<html><body><p>noreply@acmedental.in · no-reply@acmedental.in · donotreply@acmedental.in · support@wordpress.com · team@acmedental.in</p></body></html>`;
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(page));
    const patch = await enrich(makeLead({ website: "acmedental.in" }));
    expect(patch.email).toBe("team@acmedental.in");
  });

  it("keeps {} when every harvested email is noreply-class", async () => {
    const page = `<html><body><p>noreply@acmedental.in · no-reply@acmedental.in</p></body></html>`;
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, htmlResponse(page));
    await expect(enrich(makeLead({ website: "acmedental.in" }))).resolves.toEqual({});
  });

  it("AUDIT §4.2 (documented contract): the enrich ROUTE's Indian-phone WhatsApp promotion regex", () => {
    // Verbatim from src/app/api/enrich/route.ts:15 — the route applies this to lead.phone
    // AFTER stripping spaces/dashes. Pinned here as a contract until the regex is
    // extracted into the engine; update both sites together if it changes.
    const promo = /^\+?9[1-8]?[6-9]\d{9}$/;
    const strip = (s: string) => s.replace(/[\s-]/g, "");
    expect(strip("+91 98765 43210")).toMatch(promo);
    expect(strip("+919876543210")).toMatch(promo);
    expect(strip("919876543210")).toMatch(promo);
    expect("9876543210").not.toMatch(promo); // 10-digit local number without the 91 prefix
    expect("+819012345678").not.toMatch(promo); // not an IN-style prefix
    // Known over-match (§4.2): other +9x country codes pass too.
    expect("+929876543210").toMatch(promo);
  });
});
```

---

## 4) Known-bug pin registry (what flips when the audit's P0/P1 fixes land)

| Audit ref | Bug                                                         | Test location                      | Current pin                                                                                   | Post-fix action                                                                          |
| --------- | ----------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| §7.3      | `ok` at turn ≥ 4 locks a ₹14,999 deal                       | `negotiator.test.ts`               | `it.fails` asserts the _desired_ behavior (fails today) + a shadow test pins today's behavior | Fix lands → `it.fails` goes green → **delete the shadow test and the `.fails` modifier** |
| §7.4      | `DEAL_LOCKED` sentinel honors untrusted model output        | `negotiator.test.ts` Gemini path   | Locked behavior pinned as current                                                             | If sentinel is replaced with structured tool-calls, rewrite the sentinel test            |
| §6.4      | `escapeRe` doesn't escape `"` → Overpass QL injection       | `hunt.test.ts` huntMaps            | Asserts the raw payload lands in the query (current, vulnerable)                              | Flip the assertion to expect the escaped/rejected form (instructions inline)             |
| §7.5      | IG `/reel/`/`/tv/` and FB `profile.php` captured as handles | `hunt.test.ts` extractContacts     | Pinned as current                                                                             | Tighten regexes → change to `toBeUndefined()`                                            |
| §7.6      | node/way id-space dedupe collision                          | `hunt.test.ts` huntMaps happy path | `Kolab Gym` (way 501) asserted absent                                                         | Fix to `${type}-${id}` → add `Kolab Gym` to expectations                                 |
| §7.17     | CTA regex matches `border`                                  | `audit.test.ts`                    | `hasCta === true` for a border-only page                                                      | Add word boundaries → flip to `false`                                                    |
| §7.18     | `PHONE_RE` harvests date+price runs                         | `hunt.test.ts` extractContacts     | `"2024202514999"` pinned as a phone                                                           | Tighten regex → flip to `[]`                                                             |
| §8.3      | Dead ternary `negotiator.ts:99`                             | `negotiator.test.ts`               | Both stage outcomes asserted equal (`"negotiating"`)                                          | Simplify to `stage: "negotiating"` — test stays green                                    |
| §7.24     | `scoreReason` comma-join contract                           | `score.test.ts`                    | Invariant: no reason contains `", "`                                                          | Structural fix (`string[]` end-to-end) keeps this green                                  |

---

## 5) Coverage map for the six engine files

| File                            | Tested surfaces                                                                                                                                                                                                                                                                          | Stmts | Branch | Notes                                                                                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/engines/score.ts`      | all 9 weights, boundaries (4.3 / 50 / 2500 ms), XOR interactions, both clamps, fallback reason, no-comma invariant                                                                                                                                                                       | ~100% | ~100%  | fully pure — nothing left                                                                                                                                     |
| `src/lib/engines/outreach.ts`   | 4×2 matrix, labels/days/subjects, 5 gapLine branches, leakLine incl. en-IN grouping, env overrides, all 5 deep links, 600-char truncation                                                                                                                                                | ~100% | ~100%  | the dead `platform` variable (§8.1) is the only unexecutable line                                                                                             |
| `src/lib/engines/enrich.ts`     | all merge guards, 3-page fallback order, noreply filter, homepage failure/404 paths, digit-stripped whatsapp                                                                                                                                                                             | ~100% | ~95%   | only the 8 s timeout constants remain unexercised                                                                                                             |
| `src/lib/engines/audit.ts`      | both pre-baked failures, latency (fast/slow), HTTPS incl. downgrade, viewport/CTA/title branches, clamp floor + ceiling proof, full leak formula                                                                                                                                         | ~100% | ~100%  | `res.ok` is never read by the code (itself worth pinning if Part 2 adds route tests)                                                                          |
| `src/lib/engines/negotiator.ts` | agreement table + negatives, lock gate, 4 objection handlers, opening/ctx, generic advance both parities, ternary pin, env pricing, Gemini: no-key fallback, last-8 window, role mapping, sentinel, 3 failure fallbacks                                                                  | ~97%  | ~93%   | `decodeDdg`-style micro-catches aside, the only gaps are inside the Gemini response-shape optional chain                                                      |
| `src/lib/engines/hunt.ts`       | extractContacts (5 contact kinds + 4 bug pins), normalizeUrl/hostOf tables, huntMaps (query construction, TAG_MAP exact/substring/none, caps, mapping, dedupe collision, injection pin, 3 error paths), huntSearch (parse/decode/ad-skip/fallbacks/error/limit/ids), huntCrawl (7 paths) | ~90%  | ~85%   | private helpers (`fetchT` defaults, `decodeDdg` catch, `cityBbox` label tail) covered transitively; export them for direct pins if tighter numbers are wanted |

Suite-level target enforced in `vitest.config.ts`: **≥ 85% lines/functions, ≥ 80% branches** over `src/lib/engines/**`. Estimated total: ~120 assertions across 6 files, wall-clock well under 5 s (no sleeps — all latency is faked-clock).

### CI snippet

```yaml
# .github/workflows/tests.yml
name: tests
on: [push, pull_request]
jobs:
  engines:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm run test:coverage
```

(No CI exists today — audit §10 — so this file is net-new. Part 2 can add a second job for route/component tests to the same workflow.)

---

## 6) Running the suite

```bash
cd C:\Users\AUSU\leadforge
npm i -D vitest @vitest/coverage-v8
npm test                    # one-shot
npm run test:watch          # watch mode
npm run test:coverage       # engine coverage table + html report
npx vitest run tests/unit/score.test.ts   # single file
```

Design rules this suite commits to: never touch the network (a mock miss throws), never quote secret values (placeholders only), fake only the clock (never all timers), and pin every audited bug either as current behavior with a flip instruction or as `it.fails` with a shadow — so the P0/P1 fixes in the audit roadmap can land with the suite turning green rather than red.

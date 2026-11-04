# LeadForge — Route, Security & Component Test Suite (Part 2 of 2)

**Project:** `C:\Users\AUSU\leadforge`
**Scope of this part:** all nine App Router route handlers in `src/app/api/**/route.ts`, the persistence layer `src/lib/store.ts` they share, the security posture of both (audit §5.3, §6, §7), and the six React components plus `src/app/page.tsx`. Engine internals are covered by the companion document (Part 1, `leadforge-tests-engines.md`) — this part reuses its infrastructure verbatim (`vitest.config.ts`, `tests/setup.ts`, `helpers/fetch-mock.ts`, `helpers/factories.ts`) and extends it with a store/route harness and an MSW layer for component tests. Nothing from Part 1 is duplicated here.
**Basis:** `credit-burn-audit/leadforge-audit.md` §5.3 (concurrency), §6 (security), §7 (bugs). Bug references use the audit's numbering (`§7.2`, `§6.2`, …).
**Rule honored throughout:** no secret values are ever quoted. SMTP credentials appear only as obvious placeholders (`smtp.test.local`, `user@test.local`, `test-pass-placeholder`), and the only `LEADFORGE_*` value asserted is the non-secret product default documented in `.env.example` (`14,999`).

---

## 1) Route-handler testing pattern for Next 15 App Router

### 1.1 Why the handlers are directly importable

Next 15's App Router compiles each `route.ts` into server endpoints, but the _source_ is deliberately boring: every handler is a plain async function from web-standard inputs to web-standard outputs.

- All nine handlers take `Request` (the **global** undici `Request`, not `NextRequest`). Verified across the repo: none of them reads `req.url`, `req.headers`, `req.cookies`, `req.geo`, or anything Next-specific. `hunt`, `chat`, `deal`, `enrich`, `audit`, `outreach/send`, `leads` read `await req.json()`; `health` and `leads` GET read nothing at all.
- All nine return `NextResponse.json(...)`, which is a subclass of the global `Response`. `res.status`, `res.headers`, and `await res.json()` behave exactly like the fetch spec says.
- Dynamic routes (`leads/[id]`) receive context as `{ params: Promise<{ id: string }> }` — **this is the Next 15 contract** (params became a Promise in 15; Next 14 passed a plain object). The handlers `await params` before using it. Tests must pass `{ params: Promise.resolve({ id }) }` — pinning the Promise form means the tests fail loudly if someone "simplifies" back to the Next 14 shape.

Because the handlers are pure `Request → Response` functions, a test can call them like any other function:

```ts
const { POST } = await import("@/app/api/leads/route");
const res = await POST(
  new Request("http://localhost:3001/api/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Sharma Dental Care" }),
  }),
);
expect(res.status).toBe(200);
expect((await res.json()).lead.name).toBe("Sharma Dental Care");
```

### 1.2 Why no server is needed

A `next dev` + supertest harness would work, but it would (a) be slow and flaky, (b) hide the exact seams this suite exists to probe, and (c) be _less_ faithful, not more:

1. **No middleware, no auth, no cookies** (audit §6.1 — verified: there is no `middleware.ts`, no `Authorization` check, no origin check in any file). There is no server-side machinery a real server would add to the request path; the exported function _is_ the whole endpoint.
2. **The interesting behavior lives below the handler** — in `store.ts`'s read-mutate-write-whole-file cycle (§5.3) and in the engines' global `fetch` calls (§6.3). Both seams are reachable in-process: the fs through a temp cwd, the network through Part 1's `installFetchMock`. A real server would make the concurrency races _nondeterministic_ (real socket timing); in-process we can interleave two handlers at exact await points and prove the lost update deterministically.
3. **Node 24 (the project's runtime per package.json/audit stack notes) ships `Request`/`Response`/`Headers`/`URL` as globals**, so `new Request(...)` and `new Response(...)` work in the vitest `node` environment with zero polyfills. `next/server` is a regular dependency and imports cleanly under vitest.

Two mechanical caveats drive the harness design in section 2:

- **`store.ts` binds its DB path at module-evaluation time**: `const DB = path.join(process.cwd(), "data", "db.json")` (`store.ts:5`). A static top-level import of any route module evaluates `store.ts` against the _developer's real cwd_ — tests would read and overwrite `leadforge/data/db.json`. Every route test must therefore chdir into a temp dir **and** re-evaluate the module graph (`vi.resetModules()` + dynamic `import()`) before the first handler call. This is the single most important rule in this document.
- **`outreach/send` imports `nodemailer` at module scope.** The suite never lets it build a real transport: `vi.mock("nodemailer")` replaces `createTransport` before the route module is (dynamically) imported.

### 1.3 Building requests

```ts
// tests/helpers/store-harness.ts (full file in §2.2)
export const API = "http://localhost:3001/api";

export function jsonRequest(path: string, body: unknown, method = "POST"): Request {
  return new Request(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Next 15 contract: dynamic segment params arrive wrapped in a Promise. */
export function routeCtx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}
```

Notes:

- The base URL is arbitrary (handlers never read it) but kept realistic so failure messages read like the real thing.
- `JSON.stringify` silently **drops** `undefined` properties — which is itself a tested behavior (a PATCH of `{ email: undefined }` is a no-op, while `{ email: null }` overwrites the field with `null`; §3.b).
- Malformed bodies are built by hand (`new Request(url, { body: "{not json", ... })`) to pin the §7.19 inconsistency: `hunt` catches parse errors into a tidy 502 while `chat`, `deal`, `enrich`, `audit`, and `leads` let them escape as unhandled rejections.

### 1.4 What is asserted

Every route test works at three layers, mirroring how the bugs actually manifest:

1. **HTTP layer** — status codes and exact JSON error strings (`{ error: "name is required" }`), because the UI surfaces these verbatim.
2. **Response body layer** — the shape the panels consume (`{ leads }`, `{ candidates, fallback?, note? }`, `{ reply, locked, dealId, dealValue, stage, chat }`). §7.21's dead `note`/`fallback` payload is pinned here, not in the component tests, because the route is the producer.
3. **Persistence layer** — `h.readRawDb()` reads `db.json` directly off disk (bypassing the store), proving what actually survived. Every data-loss bug (§5.3 races, §7.2 lost→won, §7.13 identity overwrite, §7.20 negative price) is asserted against the file, because that is where the damage lives.

---

## 2) Store test harness

### 2.1 The problem being solved

`src/lib/store.ts` in full:

```ts
const DB = path.join(process.cwd(), "data", "db.json"); // ← module-scope, evaluated ONCE
export async function readDb() {
  /* readFile → JSON.parse → { leads } or { leads: [] } on ANY error */
}
export async function writeDb(db) {
  await fs.mkdir(dirname, { recursive: true });
  await fs.writeFile(DB, JSON.stringify(db, null, 2));
}
export async function listLeads() {
  return (await readDb()).leads;
}
export async function getLead(id) {
  return (await readDb()).leads.find((l) => l.id === id);
}
export async function saveLead(lead) {
  /* read → findIndex → replace-or-unshift → write */
}
export function uid(prefix = "lf") {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
```

Two facts shape the harness:

- `DB` is captured **at first import**. The harness must `process.chdir(tempDir)` _before_ the store (and every route that statically imports it) is evaluated. After chdir, `vi.resetModules()` + a dynamic `import()` produces a store whose `DB` points inside the temp dir. Route modules must be imported the same way — statically importing a route at the top of a test file would drag in the real-cwd store and make the test write the developer's actual database.
- `readDb`'s catch swallows **every** error and returns `{ leads: [] }` (§5.3): a corrupted `db.json` silently resets to empty. That behavior is pinned in §3.h by writing garbage to `data/db.json` and asserting `listLeads()` returns `[]` with no throw.

Windows note: the suite runs on win32. `process.chdir` is safe in the vitest `node` environment; cleanup must `chdir` back **before** `fs.rm` because Windows refuses to delete a process's own working directory. The harness below encodes both rules.

### 2.2 `tests/helpers/store-harness.ts` (complete — the Part-2 foundation)

```ts
/**
 * tests/helpers/store-harness.ts
 * Temp-dir + fresh-module-graph harness for store.ts and every route that
 * persists through it, plus request builders and the §5.3 concurrency helpers.
 *
 * THE RULE: store.ts computes `DB` from process.cwd() at module-evaluation
 * time. Tests must chdir into a throwaway dir and re-import the module graph
 * BEFORE calling any handler. Never statically import a route module.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import type { Lead } from "@/lib/types";

const REAL_CWD = process.cwd();
let active: { dir: string } | null = null;

export interface TempStore {
  /** Store module re-evaluated inside the temp cwd (DB now points at dbPath). */
  store: typeof import("@/lib/store");
  dbPath: string;
  /** Write a raw { leads } db.json without going through the store. */
  seed: (leads: Lead[]) => Promise<void>;
  /** Read db.json straight off disk — asserts what actually SURVIVED. */
  readRawDb: () => Promise<{ leads: Lead[] }>;
  writeRawDb: (db: unknown) => Promise<void>;
  dbFileExists: () => Promise<boolean>;
}

/** Install a temp cwd + fresh module graph. Call at the top of each test. */
export async function useTempStore(): Promise<TempStore> {
  await releaseTempStore(); // never nest temp cwds

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "leadforge-routes-"));
  process.chdir(dir);
  vi.resetModules(); // drop cached store/route modules from previous tests
  active = { dir };

  const dbPath = path.join(dir, "data", "db.json");
  const writeRawDb = async (db: unknown) => {
    await fs.mkdir(path.dirname(dbPath), { recursive: true });
    await fs.writeFile(dbPath, JSON.stringify(db, null, 2), "utf-8");
  };

  return {
    store: await import("@/lib/store"),
    dbPath,
    seed: (leads) => writeRawDb({ leads }),
    readRawDb: async () => JSON.parse(await fs.readFile(dbPath, "utf-8")),
    writeRawDb,
    dbFileExists: async () => {
      try {
        await fs.access(dbPath);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Restore the real cwd, then delete the temp dir (order matters on Windows). */
export async function releaseTempStore(): Promise<void> {
  if (!active) return;
  const dir = active.dir;
  active = null;
  process.chdir(REAL_CWD);
  await fs.rm(dir, { recursive: true, force: true });
}

/**
 * Re-evaluate a route module inside the temp cwd so its static
 * `import { ... } from "@/lib/store"` binds to the temp-dir DB.
 * Usage: const { POST } = await importRoute(() => import("@/app/api/leads/route"));
 */
export async function importRoute<T>(loader: () => Promise<T>): Promise<T> {
  vi.resetModules();
  return loader();
}

/* ── request builders ──────────────────────────────────────────────── */

export const API = "http://localhost:3001/api";

export function jsonRequest(path: string, body: unknown, method = "POST"): Request {
  return new Request(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Next 15 contract: dynamic segment params arrive wrapped in a Promise. */
export function routeCtx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

/* ── §5.3 concurrency helpers ──────────────────────────────────────── */

/**
 * Start TWO handlers in the same synchronous block. Each handler suspends on
 * `await req.json()` (a microtask — the body is an in-memory string), so both
 * first fs reads are DISPATCHED before either can complete (an fs completion
 * is a macrotask; microtasks drain first). Both therefore observe the same
 * pre-state, and the two subsequent whole-file writes race: the last one wins
 * and the other request's lead is silently destroyed. This determinism is what
 * makes the §5.3 lost-update test stable rather than timing-lucky.
 */
export function race2<A, B>(a: () => Promise<A>, b: () => Promise<B>): Promise<[A, B]> {
  const pa = a();
  const pb = b();
  return Promise.all([pa, pb]);
}

export function defer(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * Count/inspect helper for the fs-level gates used in the PATCH-clobber test
 * (§3.b): lets a test hold one specific whole-file write "in flight" while
 * another request completes — the exact window §5.3 describes.
 */
export function fsWritePayload(data: unknown): string {
  return typeof data === "string" ? data : String(data);
}
```

Test-file boilerplate used by every route/security file below:

```ts
import { afterEach } from "vitest";
import { releaseTempStore } from "../helpers/store-harness";

afterEach(releaseTempStore); // restores cwd + deletes the temp dir, even on failure
// (tests/setup.ts additionally runs vi.restoreAllMocks / unstubAllGlobals /
//  unstubAllEnvs / useRealTimers after every test.)
```

### 2.3 Concurrency helper — how the interleaving actually works

For the plain lost-update proof (`race2`), no gates are needed because of a guaranteed ordering property:

1. Test calls `post(leadA)` — the handler runs synchronously to `await req.json()` and suspends (microtask).
2. Test calls `post(leadB)` — same suspension point.
3. Microtasks drain: A's `json()` resolves → A's `readDb` → `fs.readFile` **dispatched** to the threadpool; then B's does the same. Both reads are now in flight.
4. An fs completion is a macrotask; it cannot preempt the microtask queue, so **both reads complete from the same pre-state**.
5. Both handlers then mutate their in-memory copy and call `writeDb` — two whole-file writes, last one wins. The final `db.json` contains 10 seeds + exactly one of the two new leads, while **both** HTTP responses report success and each shows its own lead in its `leads` array. That asymmetry (happy responses, lost row) is the §5.3 proof.

Which write lands last is genuine scheduling luck (on this machine the second-dispatched write typically wins), so the test asserts the _invariant_ — exactly one survivor, 11 rows total — not a specific winner.

For the PATCH-clobber proof (§3.b) the window is narrower (§5.3: a write landing between the PATCH's `getLead` at `[id]/route.ts:8` and its `writeDb` at `:37` is destroyed), so that test uses explicit fs gates via `vi.spyOn(fs, "readFile"/"writeFile")` and the `defer()` helper to hold one write in flight — fully scripted, no timing luck.

---

## 3) Complete drop-in test files

Shared conventions: routes are imported with `await importRoute(() => import("@/app/api/..."))` inside each test (never statically); leads are seeded with Part 1's `makeLead` factory (`tests/helpers/factories.ts`, reused verbatim); engine fan-out (hunt/chat-Gemini) is intercepted with Part 1's `installFetchMock` / `htmlResponse` / `jsonResponse`; the FIXED timestamp is Part 1's `FIXED_AT`.

### 3.a `tests/routes/leads.test.ts` (complete)

Covers: GET returns the full DB verbatim (and `[]` on first run); POST bulk-add with the exact dedupe key `` `${name}|${phone ?? website ?? ""}` `` — including the sharp edge that an existing lead keyed by _phone_ does not dedupe a candidate keyed by _website_; the nameless-candidate → `"Untitled"` quirk; POST manual create (source forced to `"manual"`, 400 on blank name); the **documented O(n²) bulk write** (`for (const l of added) await saveLead(l)` re-reads and re-rewrites the whole file per candidate); and the §5.3 two-interleaved-POSTs lost-update race.

```ts
// tests/routes/leads.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import {
  importRoute,
  jsonRequest,
  race2,
  releaseTempStore,
  useTempStore,
} from "../helpers/store-harness";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

afterEach(releaseTempStore);

const leadsRoute = () => importRoute(() => import("@/app/api/leads/route"));

describe("GET /api/leads", () => {
  it("returns the full stored DB verbatim", async () => {
    const h = await useTempStore();
    const seeded = [
      makeLead({ id: "lf-1", name: "Sharma Dental Care" }),
      makeLead({
        id: "lf-2",
        name: "Brush & Blush",
        stage: "won",
        dealId: "LF-ABC123",
        dealValue: 14999,
      }),
    ];
    await h.seed(seeded);

    const { GET } = await leadsRoute();
    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ leads: seeded });
  });

  it("returns an empty list on first run (no db.json yet, no crash)", async () => {
    await useTempStore();
    const { GET } = await leadsRoute();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ leads: [] });
  });
});

describe("POST /api/leads — bulk add from Radar candidates", () => {
  it("adds every candidate, scoring and stamping each like a first-class lead", async () => {
    const h = await useTempStore();
    const { POST } = await leadsRoute();

    const res = await POST(
      jsonRequest("/leads", {
        candidates: [
          {
            id: "osm-node-501", // candidate ids are dropped — leads get fresh uid()s
            name: "Sharma Dental Care",
            category: "dentist",
            city: "Pune",
            phone: "+91 98765 43210",
            website: "https://sharmadental.in",
            email: "care@sharmadental.in",
            whatsapp: "+919876543210",
            instagram: "sharmadental",
            source: "maps",
          },
          { name: "No-Website Studio", source: "search" },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { added: number; leads: Lead[] };
    expect(body.added).toBe(2);
    expect(body.leads).toHaveLength(2);

    // saveLead() UNSHIFTS each lead, so the response list is newest-first:
    const byName = (n: string) => body.leads.find((l) => l.name === n)!;
    expect(byName("Sharma Dental Care")).toMatchObject({
      category: "dentist",
      city: "Pune",
      phone: "+91 98765 43210",
      website: "https://sharmadental.in",
      email: "care@sharmadental.in",
      whatsapp: "+919876543210",
      instagram: "sharmadental",
      source: "maps",
      stage: "new",
      chat: [],
    });
    expect(byName("Sharma Dental Care").id).toMatch(/^lf-[0-9a-z]+$/); // uid(): lf-<base36 time><4 random>
    expect(Number.isNaN(Date.parse(byName("Sharma Dental Care").createdAt))).toBe(false);
    // computeScore at write time: email +25, phone +18 (whatsapp suppressed), socials +8, service +8
    expect(byName("Sharma Dental Care").score).toBe(59);
    expect(byName("Sharma Dental Care").scoreReason).toBe(
      "email found (+25), phone (+18), socials (+8), service business (+8)",
    );
    expect(byName("No-Website Studio").score).toBe(14); // no website → the +14 opportunity bonus alone
    expect(byName("No-Website Studio").scoreReason).toBe("no website — big opportunity (+14)");
    expect(body.leads[0].name).toBe("No-Website Studio"); // last-added is first in the list
    expect((await h.readRawDb()).leads).toHaveLength(2);
  });

  it('dedupes against the existing DB on the exact key `${name}|${phone ?? website ?? ""}`', async () => {
    const h = await useTempStore();
    await h.seed([
      makeLead({ id: "lf-1", name: "Sharma Dental Care", phone: "+919876543210" }),
      makeLead({ id: "lf-2", name: "Toast Cafe", website: "https://toastcafe.in" }), // no phone → keyed by website
    ]);
    const { POST } = await leadsRoute();

    const res = await POST(
      jsonRequest("/leads", {
        candidates: [
          { name: "Sharma Dental Care", phone: "+919876543210" }, // exact key → skipped
          { name: "  Sharma Dental Care  ", phone: "+919876543210" }, // trimmed → same key → skipped
          { name: "Toast Cafe", website: "https://toastcafe.in" }, // website-keyed match → skipped
          { name: "Brand New Biz", phone: "+919876543210" }, // different name → added
        ],
      }),
    );

    const body = (await res.json()) as { added: number; leads: Lead[] };
    expect(body.added).toBe(1);
    expect(body.leads.map((l) => l.name)).toContain("Brand New Biz");
    expect((await h.readRawDb()).leads).toHaveLength(3);
  });

  it("SHARP EDGE: a phone-keyed existing lead does NOT dedupe a website-keyed candidate of the same name", async () => {
    // Existing key: "X|<phone>". Candidate key: "X|<website>". The fallback field
    // must match on BOTH sides or the dedupe misses — the duplicate slips in.
    const h = await useTempStore();
    await h.seed([
      makeLead({
        id: "lf-1",
        name: "Sharma Dental Care",
        phone: "+919876543210",
        website: "https://sharmadental.in",
      }),
    ]);
    const { POST } = await leadsRoute();

    const res = await POST(
      jsonRequest("/leads", {
        candidates: [{ name: "Sharma Dental Care", website: "https://sharmadental.in" }],
      }),
    );

    expect(((await res.json()) as { added: number }).added).toBe(1); // duplicate admitted
    expect((await h.readRawDb()).leads).toHaveLength(2);
  });

  it("dedupes within one batch (existing.add) and skips blank names — but names a nameless candidate 'Untitled'", async () => {
    await useTempStore();
    const { POST } = await leadsRoute();

    const res = await POST(
      jsonRequest("/leads", {
        candidates: [
          { name: "Dup Biz", phone: "1" },
          { name: "Dup Biz", phone: "1" }, // same key within the batch → skipped
          { name: "", phone: "2" }, // blank after trim → skipped
          { name: "   ", phone: "3" }, // whitespace → skipped
          { phone: "4" }, // NO name → "Untitled" is created (quirk pin)
        ],
      }),
    );

    const body = (await res.json()) as { added: number; leads: Lead[] };
    expect(body.added).toBe(2); // first Dup Biz + Untitled
    expect(body.leads.map((l) => l.name).sort()).toEqual(["Dup Biz", "Untitled"]);
  });

  it("DOCUMENTED §5.3 cost: the bulk loop re-reads and re-writes the whole DB per candidate (O(n²) bytes)", async () => {
    await useTempStore();
    const { POST } = await leadsRoute();

    const writeFileSpy = vi.spyOn(fs, "writeFile");
    const readFileSpy = vi.spyOn(fs, "readFile");
    const candidates = Array.from({ length: 5 }, (_, i) => ({ name: `Biz ${i}` }));

    const res = await POST(jsonRequest("/leads", { candidates }));
    expect(((await res.json()) as { added: number }).added).toBe(5);

    // reads: 1 initial dedupe set + 5× saveLead + 1 final listLeads = 7
    // writes: exactly one WHOLE-FILE write per candidate = 5
    expect(readFileSpy).toHaveBeenCalledTimes(7);
    expect(writeFileSpy).toHaveBeenCalledTimes(5);
    // and each successive write is LARGER than the last (the file grows per save) —
    // the quadratic-total-work signature the audit flagged:
    const sizes = writeFileSpy.mock.calls.map(([, data]) => String(data).length);
    expect(sizes).toHaveLength(5);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeGreaterThan(sizes[i - 1]);
  });
});

describe("POST /api/leads — single manual create", () => {
  it("creates the lead with source forced to 'manual' (body.source is ignored on this path)", async () => {
    const h = await useTempStore();
    const { POST } = await leadsRoute();

    const res = await POST(
      jsonRequest("/leads", {
        name: "  Manual Dentist  ",
        category: "dentist",
        city: "Pune",
        source: "maps",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { lead: Lead; leads: Lead[] };
    expect(body.lead).toMatchObject({
      name: "Manual Dentist", // trimmed
      category: "dentist",
      city: "Pune",
      source: "manual", // NOT "maps" — the manual path hardcodes it
      stage: "new",
      chat: [],
      // "Dentist" in the NAME matches the service regex (+8); no website (+14):
      score: 22,
      scoreReason: "no website — big opportunity (+14), service business (+8)",
    });
    expect(body.leads).toHaveLength(1);
    expect((await h.readRawDb()).leads).toHaveLength(1);
  });

  it.each([
    [undefined as unknown as string, "no name at all"],
    ["", "empty name"],
    ["   ", "whitespace name"],
  ])("400s when the name is missing (%s: %s)", async (name, _label) => {
    await useTempStore();
    const { POST } = await leadsRoute();
    const res = await POST(jsonRequest("/leads", { name }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "name is required" });
  });
});

describe("§5.3 RACE — two interleaved POSTs silently lose one lead", () => {
  it("both requests answer 200 with their own lead in the list, but only ONE survives on disk", async () => {
    const h = await useTempStore();
    const seeds = Array.from({ length: 10 }, (_, i) =>
      makeLead({ id: `lf-seed-${i}`, name: `Seed ${i}` }),
    );
    await h.seed(seeds);

    const { POST } = await leadsRoute();
    const post = (name: string) => () => POST(jsonRequest("/leads", { name, category: "dentist" }));

    // Both handlers start in the same synchronous block → both first fs reads are
    // dispatched before either completes → both write whole 11-lead snapshots.
    const [resA, resB] = await race2(post("Clinic Alpha"), post("Clinic Beta"));

    // Each response claims success — and each even lists ITS OWN lead:
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const bodyA = (await resA.json()) as { leads: Lead[] };
    const bodyB = (await resB.json()) as { leads: Lead[] };
    expect(bodyA.leads.some((l) => l.name === "Clinic Alpha")).toBe(true);
    expect(bodyB.leads.some((l) => l.name === "Clinic Beta")).toBe(true);

    // …but the file holds only 10 seeds + ONE of the two. The lost lead is gone
    // with no error, no log, no client-visible signal (§5.3 "lost append").
    const final = await h.readRawDb();
    expect(final.leads).toHaveLength(11);
    const survivors = ["Clinic Alpha", "Clinic Beta"].filter((n) =>
      final.leads.some((l) => l.name === n),
    );
    expect(survivors).toHaveLength(1); // WHICH one survives is scheduling luck — the invariant is "exactly one lost"
  });
});
```

### 3.b `tests/routes/leads-id.test.ts` (complete)

Covers: PATCH `appendChat`; the unguarded field loop (contact-field recalc, non-contact no-recalc, same-value no-op, unknown-key ignore, `null` overwrite); **§7.13 identity-overwrite tombstone** (`it.fails` + shadow pinning current); audit-field fabrication with the stale-score subtlety; `stageTo`; DELETE (targeted + idempotent); 404s; and the **§5.3 PATCH-clobber race** with fully scripted fs gates.

```ts
// tests/routes/leads-id.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import {
  defer,
  importRoute,
  jsonRequest,
  releaseTempStore,
  routeCtx,
  useTempStore,
} from "../helpers/store-harness";
import { FIXED_AT, makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

afterEach(releaseTempStore);

const idRoute = () => importRoute(() => import("@/app/api/leads/[id]/route"));
const leadsRoute = () => importRoute(() => import("@/app/api/leads/route"));

describe("PATCH /api/leads/[id] — appendChat", () => {
  it("appends messages, persists them, and does NOT trigger a score recalc", async () => {
    const h = await useTempStore();
    const seedLead = makeLead({
      id: "lf-1",
      chat: [{ role: "assistant", text: "hello", at: FIXED_AT }],
    });
    await h.seed([seedLead]);
    const { PATCH } = await idRoute();

    const res = await PATCH(
      jsonRequest("/leads/lf-1", {
        appendChat: [{ role: "user", text: "hi there", at: FIXED_AT }],
      }),
      routeCtx("lf-1"),
    );

    expect(res.status).toBe(200);
    const { lead } = (await res.json()) as { lead: Lead };
    expect(lead.chat).toEqual([
      { role: "assistant", text: "hello", at: FIXED_AT },
      { role: "user", text: "hi there", at: FIXED_AT },
    ]);
    // chat is not in the recalc field list → score/scoreReason untouched
    expect(lead.score).toBe(seedLead.score);
    expect((await h.readRawDb()).leads[0].chat).toHaveLength(2);
  });

  it("an empty appendChat array is a tolerated no-op (guard: patch.appendChat?.length)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { PATCH } = await idRoute();
    const res = await PATCH(jsonRequest("/leads/lf-1", { appendChat: [] }), routeCtx("lf-1"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { lead: Lead }).lead.chat).toEqual([]);
  });
});

describe("PATCH /api/leads/[id] — the unguarded field loop", () => {
  it("updates plain fields; contact fields trigger a full score recalc", async () => {
    const h = await useTempStore();
    await h.seed([
      makeLead({
        id: "lf-1",
        name: "Bare Lead",
        score: 14,
        scoreReason: "no website — big opportunity (+14)",
      }),
    ]);
    const { PATCH } = await idRoute();

    // 1) non-contact field → no recalc
    const r1 = await PATCH(jsonRequest("/leads/lf-1", { city: "Mumbai" }), routeCtx("lf-1"));
    const after1 = ((await r1.json()) as { lead: Lead }).lead;
    expect(after1.city).toBe("Mumbai");
    expect(after1.score).toBe(14); // city is not in the recalc list

    // 2) contact field → recalc (email +25 on top of the no-website +14)
    const r2 = await PATCH(jsonRequest("/leads/lf-1", { email: "care@bare.in" }), routeCtx("lf-1"));
    const after2 = ((await r2.json()) as { lead: Lead }).lead;
    expect(after2.score).toBe(39);
    expect(after2.scoreReason).toBe("email found (+25), no website — big opportunity (+14)");

    expect((await h.readRawDb()).leads[0]).toEqual(after2);
  });

  it("skips same-value writes and unknown keys (the `k in lead` guard), and ignores stageTo in the loop", async () => {
    const h = await useTempStore();
    const lead = makeLead({ id: "lf-1", city: "Pune", email: "fixed@x.in" });
    await h.seed([lead]);
    const { PATCH } = await idRoute();

    const res = await PATCH(
      jsonRequest("/leads/lf-1", {
        city: "Pune", // identical value → skipped by `lead[k] !== v`
        bogusField: "nope", // not `in` lead → skipped
        stageTo: undefined, // handled by its own branch below; undefined dropped by JSON
      }),
      routeCtx("lf-1"),
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as { lead: Lead }).lead).toMatchObject({
      city: "Pune",
      bogusField: undefined,
    });
    expect((await h.readRawDb()).leads[0].city).toBe("Pune");
    expect((await h.readRawDb()).leads[0]).not.toHaveProperty("bogusField");
  });

  it("SHARP EDGE: an explicit JSON null overwrites the field (v !== undefined passes for null)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@x.in" })]);
    const { PATCH } = await idRoute();

    const res = await PATCH(jsonRequest("/leads/lf-1", { email: null }), routeCtx("lf-1"));

    expect(res.status).toBe(200);
    expect(((await res.json()) as { lead: Lead }).lead.email).toBeNull();
    expect((await h.readRawDb()).leads[0].email).toBeNull();
  });

  it("applies stageTo after the field loop (stage + fields in one call)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "new" })]);
    const { PATCH } = await idRoute();

    const res = await PATCH(
      jsonRequest("/leads/lf-1", { stageTo: "negotiating", notes: "called today" }),
      routeCtx("lf-1"),
    );

    const { lead } = (await res.json()) as { lead: Lead };
    expect(lead.stage).toBe("negotiating");
    expect(lead.notes).toBe("called today");
    expect((await h.readRawDb()).leads[0].stage).toBe("negotiating");
  });

  it("404s for an unknown id — and does not create anything", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { PATCH } = await idRoute();

    const res = await PATCH(jsonRequest("/leads/lf-ghost", { city: "X" }), routeCtx("lf-ghost"));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "lead not found" });
    expect((await h.readRawDb()).leads).toHaveLength(1);
  });
});

describe("AUDIT §7.13 — PATCH can overwrite identity and audit fields", () => {
  it.fails(
    "AUDIT §7.13 (desired): a writable-field allowlist rejects id/audit/score/createdAt/dealId/chat writes",
    async () => {
      const h = await useTempStore();
      await h.seed([makeLead({ id: "lf-1", score: 14 })]);
      const { PATCH } = await idRoute();

      const res = await PATCH(
        jsonRequest("/leads/lf-1", {
          id: "lf-hijacked",
          audit: {
            ok: true,
            https: true,
            ms: 10,
            hasViewport: true,
            hasCta: true,
            score: 100,
            estLeakPerMonth: 999999,
            notes: [],
            at: FIXED_AT,
          },
          score: 99,
          createdAt: "1999-01-01T00:00:00.000Z",
          dealId: "LF-FAKE1",
        }),
        routeCtx("lf-1"),
      );

      expect(res.status).toBe(400); // the P0 fix: these fields are not client-writable
      const stored = (await h.readRawDb()).leads[0];
      expect(stored.id).toBe("lf-1");
      expect(stored.score).toBe(14);
      expect(stored.audit).toBeUndefined();
    },
  );

  it("AUDIT §7.13 shadow (pins current behavior — delete when the allowlist lands): id is reassignable", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", name: "Victim Lead" })]);
    const { PATCH } = await idRoute();

    const res = await PATCH(jsonRequest("/leads/lf-1", { id: "lf-hijacked" }), routeCtx("lf-1"));

    expect(res.status).toBe(200);
    const db = await h.readRawDb();
    expect(db.leads).toHaveLength(1);
    expect(db.leads[0].id).toBe("lf-hijacked"); // identity rewritten in place
    // …and the old id stops resolving entirely:
    const again = await PATCH(
      jsonRequest("/leads/lf-1", { notes: "still there?" }),
      routeCtx("lf-1"),
    );
    expect(again.status).toBe(404);
  });

  it("AUDIT §7.13 shadow: a fabricated audit object is stored wholesale — but score stays STALE (audit is not in the recalc list)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", score: 14 })]);
    const { PATCH } = await idRoute();

    const res = await PATCH(
      jsonRequest("/leads/lf-1", {
        audit: {
          ok: true,
          https: true,
          ms: 100,
          hasViewport: true,
          hasCta: true,
          score: 100,
          estLeakPerMonth: 999999,
          notes: [],
          at: FIXED_AT,
        },
      }),
      routeCtx("lf-1"),
    );

    const { lead } = (await res.json()) as { lead: Lead };
    expect(lead.audit).toMatchObject({ ok: true, score: 100, estLeakPerMonth: 999999 }); // fabricated, accepted
    expect(lead.score).toBe(14); // …yet the headline score is not recomputed — the UI now disagrees with itself
    // The fabricated estLeak only becomes "real" when a later contact-field patch triggers recalc,
    // at which point outreach's gap narrative quotes the attacker's ₹999,999 figure (§7.13 receipt).
  });
});

describe("DELETE /api/leads/[id]", () => {
  it("removes exactly the target lead, persists, and returns the remaining list", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" }), makeLead({ id: "lf-2", name: "Keeper" })]);
    const { DELETE } = await idRoute();

    const res = await DELETE(jsonRequest("/leads/lf-1", {}, "DELETE"), routeCtx("lf-1"));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; leads: Lead[] };
    expect(body.ok).toBe(true);
    expect(body.leads.map((l) => l.id)).toEqual(["lf-2"]);
    expect((await h.readRawDb()).leads.map((l) => l.id)).toEqual(["lf-2"]);
  });

  it("is idempotent: deleting an unknown id still 200s (DELETE never 404s)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { DELETE } = await idRoute();

    const res = await DELETE(
      new Request("http://localhost:3001/api/leads/lf-ghost"),
      routeCtx("lf-ghost"),
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    expect((await h.readRawDb()).leads).toHaveLength(1);
  });
});

describe("§5.3 RACE — a PATCH that spans a concurrent POST destroys the POSTed lead", () => {
  it("the POST answers 200 and persists; the PATCH's stale whole-file snapshot then erases it", async () => {
    const h = await useTempStore();
    const seeds = Array.from({ length: 10 }, (_, i) =>
      makeLead({ id: `lf-seed-${i}`, name: `Seed ${i}` }),
    );
    const target = makeLead({ id: "lf-target", name: "Target Lead", phone: "+910000000000" });
    await h.seed([...seeds, target]);

    const { PATCH } = await idRoute();
    const { POST } = await leadsRoute();

    // ── script the exact §5.3 interleaving with fs gates ──────────────────────
    // Read call order is deterministic here: 1 = PATCH getLead, 2 = POST saveLead
    // (both req bodies are buffered strings → microtasks), 3 = PATCH's second
    // readDb after read #1's threadpool completion.
    const origRead = fs.readFile.bind(fs);
    const origWrite = fs.writeFile.bind(fs);
    const read3done = defer(); // fires when the PATCH has taken its snapshot
    const releasePatchWrite = defer(); // we fire after the POST has fully persisted
    let reads = 0;

    vi.spyOn(fs, "readFile").mockImplementation(async (...args: Parameters<typeof origRead>) => {
      const out = await origRead(...args);
      if (++reads === 3) read3done.resolve();
      return out;
    });
    vi.spyOn(fs, "writeFile").mockImplementation(
      async (
        p: Parameters<typeof origWrite>[0],
        data: Parameters<typeof origWrite>[1],
        ...rest: unknown[]
      ) => {
        const text = typeof data === "string" ? data : String(data);
        if (text.includes("+911111111111")) {
          // The PATCH's whole-file write: hold it IN FLIGHT across the POST (§5.3's window).
          await releasePatchWrite.promise;
        } else {
          // The POST's whole-file write: only land after the PATCH snapshot exists,
          // so the snapshot cannot contain the POSTed lead.
          await read3done.promise;
        }
        return origWrite(p, data, ...(rest as never));
      },
    );

    try {
      const patchPromise = PATCH(
        jsonRequest("/leads/lf-target", { phone: "+911111111111" }), // marker string gates THIS write
        routeCtx("lf-target"),
      );
      const postPromise = POST(
        jsonRequest("/leads", { name: "Posted & Lost", phone: "+912222222222" }),
      );

      const postRes = await postPromise;
      expect(postRes.status).toBe(200);
      const postBody = (await postRes.json()) as { leads: Lead[] };
      expect(postBody.leads.some((l) => l.name === "Posted & Lost")).toBe(true); // response even lists it
      const mid = await h.readRawDb();
      expect(mid.leads).toHaveLength(12); // …and it IS on disk

      releasePatchWrite.resolve(); // NOW let the PATCH's stale 11-lead snapshot flush
      const patchRes = await patchPromise;
      expect(patchRes.status).toBe(200);

      // The PATCH answered 200 — and silently deleted the POSTed lead:
      const final = await h.readRawDb();
      expect(final.leads).toHaveLength(11);
      expect(final.leads.some((l) => l.name === "Posted & Lost")).toBe(false);
      expect(final.leads.find((l) => l.id === "lf-target")!.phone).toBe("+911111111111"); // the PATCH's own edit won
    } finally {
      releasePatchWrite.resolve(); // never leave a gate closed on failure
    }
  });
});
```

### 3.c `tests/routes/hunt.test.ts` (complete)

Covers: all five 400 validations (with proof no network fan-out happens first); the `limit` clamp 1–40 via the Overpass `out center` figure; **§7.16 NaN-limit tombstone + shadow** (a string limit becomes `NaN` and reaches Overpass as `out center NaN;`); **§7.21 maps→search fallback** (the `fallback`/`note` payload the UI never reads, plus the silent `candidates: []` variant); the plain `{ candidates }` shape for a non-empty Maps hit; search/crawl happy paths; and 502 propagation for every engine failure including malformed JSON (§7.19's tidy-502 quirk).

```ts
// tests/routes/hunt.test.ts
import { afterEach, describe, expect, it } from "vitest";
import {
  htmlResponse,
  installFetchMock,
  jsonResponse,
  type FetchMock,
} from "../helpers/fetch-mock";
import { DDG_HTML, NOMINATIM_PUNE, OVERPASS_DENTIST_PUNE } from "../helpers/fixtures";
import { importRoute, jsonRequest, releaseTempStore, useTempStore } from "../helpers/store-harness";

afterEach(releaseTempStore);

const huntRoute = () => importRoute(() => import("@/app/api/hunt/route"));

const ONE_NODE = {
  elements: [
    {
      type: "node",
      id: 1,
      lat: 18.5,
      lon: 73.85,
      tags: { name: "Some Dentist", amenity: "dentist" },
    },
  ],
};

/** Geocoder + Overpass mocks; keeps the route on the Maps path (non-empty result). */
function mockMapsHappy(mock: FetchMock, overpass = ONE_NODE) {
  mock.on(/nominatim\.openstreetmap\.org/, jsonResponse(NOMINATIM_PUNE));
  mock.on(/overpass-api\.de/, jsonResponse(overpass));
}

const overpassQuery = (mock: FetchMock) => mock.callTo("overpass-api")!.form.get("data")!;

describe("POST /api/hunt — validation (no network before a 400)", () => {
  it.each([
    [{ mode: "maps", niche: "dentist" }, "niche and city are required for Maps hunt"],
    [{ mode: "maps", city: "Pune" }, "niche and city are required for Maps hunt"],
    [{ mode: "search" }, "search query required"],
    [{ mode: "crawl" }, "url required for crawl"],
    [{ mode: "vibes", niche: "x" }, "unknown mode"],
  ])("%j → 400 %j", async (body, error) => {
    await useTempStore();
    const mock = installFetchMock();
    const { POST } = await huntRoute();

    const res = await POST(jsonRequest("/hunt", body));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
    expect(mock.calls).toHaveLength(0); // validation precedes any fan-out
  });
});

describe("POST /api/hunt — limit clamping", () => {
  it.each([
    [1000, "out center 160;"], // clamped to 40 → 40*4 = 160 (engine cap)
    [40, "out center 160;"],
    [undefined, "out center 60;"], // default 15 → 60
    [0, "out center 4;"], // clamped UP to 1
    [-50, "out center 4;"],
  ])("limit %j → %j in the Overpass query", async (limit, want) => {
    await useTempStore();
    const mock = installFetchMock();
    mockMapsHappy(mock);
    const { POST } = await huntRoute();

    const res = await POST(
      jsonRequest("/hunt", { mode: "maps", niche: "dentist", city: "Pune", limit }),
    );

    expect(res.status).toBe(200);
    expect(overpassQuery(mock)).toContain(want);
  });
});

describe("AUDIT §7.16 — a non-numeric limit becomes NaN and reaches Overpass", () => {
  it.fails(
    "AUDIT §7.16 (desired): a non-numeric limit is rejected with a 400 before any fan-out",
    async () => {
      await useTempStore();
      const mock = installFetchMock();
      mockMapsHappy(mock);
      const { POST } = await huntRoute();

      const res = await POST(
        jsonRequest("/hunt", { mode: "maps", niche: "dentist", city: "Pune", limit: "abc" }),
      );

      expect(res.status).toBe(400);
      expect(mock.calls).toHaveLength(0);
    },
  );

  it("AUDIT §7.16 shadow (pins current behavior — delete when the Number.isFinite guard lands)", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mockMapsHappy(mock, OVERPASS_DENTIST_PUNE); // the mock Overpass answers regardless
    const { POST } = await huntRoute();

    // Math.min(Math.max("abc" ?? 15, 1), 40) → NaN → interpolated straight into the QL:
    const res = await POST(
      jsonRequest("/hunt", { mode: "maps", niche: "dentist", city: "Pune", limit: "abc" }),
    );

    expect(res.status).toBe(200); // the route never notices
    expect(overpassQuery(mock)).toContain("out center NaN;");
    expect(overpassQuery(mock)).toContain("(NaN,NaN,NaN,NaN)"); // bbox is NaN too — guaranteed upstream 400
  });
});

describe("POST /api/hunt — mode: maps, AUDIT §7.21 fallback", () => {
  it("a non-empty Maps hit returns the plain { candidates } shape — no fallback keys", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mockMapsHappy(mock, OVERPASS_DENTIST_PUNE);
    const { POST } = await huntRoute();

    const res = await POST(
      jsonRequest("/hunt", { mode: "maps", niche: "dentist", city: "Pune", limit: 5 }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { candidates: unknown[]; fallback?: string; note?: string };
    expect(Object.keys(body).sort()).toEqual(["candidates"]);
    expect(body.candidates).toHaveLength(2); // node 501 + operator-fallback node 502 (way 501 deduped §7.6)
    expect(body.fallback).toBeUndefined();
  });

  it("AUDIT §7.21: an empty Maps index falls back to web search AND returns fallback/note — which the UI type never reads", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mock.on(/nominatim\.openstreetmap\.org/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api\.de/, jsonResponse({ elements: [] }));
    mock.on(/duckduckgo\.com/, htmlResponse(DDG_HTML));
    const { POST } = await huntRoute();

    const res = await POST(
      jsonRequest("/hunt", { mode: "maps", niche: "dentist", city: "Pune", limit: 5 }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      candidates: { name: string }[];
      fallback: string;
      note: string;
    };
    expect(body.fallback).toBe("search");
    expect(body.note).toBe("Maps index had no entries here — used web search instead.");
    expect(body.candidates).toHaveLength(4); // the DDG fixture parse (RadarPanel's type omits both keys — §7.21)
    expect(mock.callTo("duckduckgo")!.url).toContain("html.duckduckgo.com");
    expect(mock.callTo("duckduckgo")!.url).toContain("q=%22dentist%22%20%22Pune%22"); // `"niche" "city" contact OR instagram`
  });

  it("when the fallback search ALSO fails, the route still 200s with candidates: [] (the catch swallows)", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mock.on(/nominatim\.openstreetmap\.org/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api\.de/, jsonResponse({ elements: [] }));
    mock.on(/duckduckgo\.com/, htmlResponse("", 503));
    const { POST } = await huntRoute();

    const res = await POST(
      jsonRequest("/hunt", { mode: "maps", niche: "dentist", city: "Pune", limit: 5 }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { candidates: unknown[]; fallback: string };
    expect(body.candidates).toEqual([]);
    expect(body.fallback).toBe("search");
  });
});

describe("POST /api/hunt — mode: search and crawl happy paths", () => {
  it("search mode trims the query and slices by the clamped limit", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mock.on(/duckduckgo\.com/, htmlResponse(DDG_HTML));
    const { POST } = await huntRoute();

    const res = await POST(
      jsonRequest("/hunt", { mode: "search", niche: "  sharma dental pune  ", limit: 2 }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { candidates: { name: string }[] };
    expect(mock.callTo("duckduckgo")!.url).toBe(
      "https://html.duckduckgo.com/html/?q=sharma%20dental%20pune",
    );
    expect(body.candidates).toHaveLength(2);
  });

  it("crawl mode fetches the given site and maps the candidate", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mock.on(
      /acmedental\.in/,
      htmlResponse(
        "<html><head><title>Acme Dental</title></head><body>mail care@acmedental.in</body></html>",
      ),
    );
    const { POST } = await huntRoute();

    const res = await POST(jsonRequest("/hunt", { mode: "crawl", url: "  acmedental.in  " }));

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      candidates: { name: string; email: string; source: string }[];
    };
    expect(body.candidates[0]).toMatchObject({
      name: "Acme Dental",
      email: "care@acmedental.in",
      source: "crawl",
    });
  });
});

describe("POST /api/hunt — 502 propagation (the only route with a catch, §7.19)", () => {
  it.each([
    [
      "Nominatim 500",
      { mode: "maps", niche: "dentist", city: "Pune" } as const,
      (mock: FetchMock) => mock.on(/nominatim\.openstreetmap\.org/, jsonResponse("boom", 500)),
      "City lookup failed (500)",
    ],
    [
      "unknown city",
      { mode: "maps", niche: "dentist", city: "Atlantis" } as const,
      (mock: FetchMock) => mock.on(/nominatim\.openstreetmap\.org/, jsonResponse([])),
      'City "Atlantis" not found in the maps index',
    ],
    [
      "Overpass 502",
      { mode: "maps", niche: "dentist", city: "Pune" } as const,
      (mock: FetchMock) => {
        mock.on(/nominatim\.openstreetmap\.org/, jsonResponse(NOMINATIM_PUNE));
        mock.on(/overpass-api\.de/, jsonResponse({ error: "rate limited" }, 502));
      },
      "Map directory returned 502",
    ],
    [
      "search dead",
      { mode: "search", niche: "q" } as const,
      (mock: FetchMock) => mock.on(/duckduckgo\.com/, htmlResponse("", 503)),
      "Search engine unreachable from this machine",
    ],
    [
      "crawl target 500",
      { mode: "crawl", url: "deadshop.in" } as const,
      (mock: FetchMock) => mock.on(/deadshop\.in/, htmlResponse("", 500)),
      "Site returned 500",
    ],
  ])("502 with the engine's message: %s", async (_label, body, setupMock, error) => {
    await useTempStore();
    const mock = installFetchMock();
    setupMock(mock);
    const { POST } = await huntRoute();

    const res = await POST(jsonRequest("/hunt", body));

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error }); // raw internal error string → §6.11 disclosure pin
  });

  it("§7.19 quirk: even a MALFORMED JSON body is caught into the tidy 502 — unlike every other route", async () => {
    await useTempStore();
    installFetchMock();
    const { POST } = await huntRoute();

    const bad = new Request("http://localhost:3001/api/hunt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });

    const res = await POST(bad);
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toMatch(/JSON/i);
  });

  it("declares the 90 s maxDuration budget", async () => {
    await useTempStore();
    const mod = await huntRoute();
    expect(mod.maxDuration).toBe(90);
  });
});
```

### 3.d `tests/routes/chat.test.ts` (complete)

Covers: message append (user + assistant, trimmed); the stage-advance ordering (`order.indexOf` never regresses for known stages); **§7.2 lost→won tombstone + shadow** (`order.indexOf("lost") === -1`); the `LF-` dealId format; `dealValue` from the `LEADFORGE_PRICE_STARTER` env starter and its default; the empty-message 400; the 404; and §7.19's unhandled malformed-JSON rejection. `GEMINI_API_KEY` is forced empty in this file so `negotiate` always takes the deterministic rules path.

```ts
// tests/routes/chat.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importRoute, jsonRequest, releaseTempStore, useTempStore } from "../helpers/store-harness";
import { makeChat, makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

afterEach(releaseTempStore);

const chatRoute = () => importRoute(() => import("@/app/api/chat/route"));

// Force the deterministic rules path — a developer shell with a real key would
// otherwise send these tests to Gemini.
beforeEach(() => {
  vi.stubEnv("GEMINI_API_KEY", "");
});

const post = (POST: (req: Request) => Promise<Response>, body: unknown) =>
  POST(jsonRequest("/chat", body));

describe("POST /api/chat — append + reply", () => {
  it("appends the user + assistant turns and returns the full inbox shape", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "negotiating", chat: makeChat(2) })]);
    const { POST } = await chatRoute();

    const res = await post(POST, { id: "lf-1", message: "  what's the price?  " });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reply: string;
      locked: boolean;
      dealId?: string;
      dealValue?: number;
      stage: Lead["stage"];
      chat: Lead["chat"];
    };
    expect(body.reply).toContain("14,999"); // price-objection script quotes both tiers
    expect(body.locked).toBe(false);
    expect(body.stage).toBe("negotiating");
    expect(body.chat).toHaveLength(4); // 2 seeded + user + assistant
    expect(body.chat[2]).toMatchObject({ role: "user", text: "what's the price?" }); // trimmed
    expect(body.chat[3].role).toBe("assistant");

    const stored = (await h.readRawDb()).leads[0];
    expect(stored.chat).toHaveLength(4); // persisted
  });
});

describe("POST /api/chat — stage auto-advance ordering (never regress)", () => {
  it("advances new → contacted on the opening turn", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "new", chat: [] })]);
    const { POST } = await chatRoute();

    const body = (await (await post(POST, { id: "lf-1", message: "who is this?" })).json()) as {
      stage: Lead["stage"];
    };
    expect(body.stage).toBe("contacted");
  });

  it("advances contacted → negotiating on the even-turn demo walk", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "contacted", chat: makeChat(2) })]);
    const { POST } = await chatRoute();

    const body = (await (
      await post(POST, { id: "lf-1", message: "sure, tell me more" })
    ).json()) as { stage: Lead["stage"] };
    expect(body.stage).toBe("negotiating");
  });

  it("NEVER regresses: an opening-turn reply cannot pull a negotiating lead back to contacted", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "negotiating", chat: [] })]);
    const { POST } = await chatRoute();

    // rulesReply's opening branch returns stage "contacted" — indexOf(1) < indexOf(2) → ignored
    const body = (await (await post(POST, { id: "lf-1", message: "hello?" })).json()) as {
      stage: Lead["stage"];
    };
    expect(body.stage).toBe("negotiating");
  });

  it("a won lead stays won whatever the rules engine suggests", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "won", chat: [] })]);
    const { POST } = await chatRoute();

    const body = (await (await post(POST, { id: "lf-1", message: "yes" })).json()) as {
      stage: Lead["stage"];
      locked: boolean;
      dealId?: string;
    };
    expect(body.stage).toBe("won");
    expect(body.locked).toBe(false); // lock gate needs negotiating OR turns>=4 — a fresh won lead has neither
  });
});

describe("AUDIT §7.2 — a lost lead can be flipped to won by one chat message", () => {
  it.fails(
    "AUDIT §7.2 (desired): messaging a lost lead must not advance it (or mint a deal)",
    async () => {
      const h = await useTempStore();
      await h.seed([makeLead({ id: "lf-1", stage: "lost", chat: makeChat(4) })]); // 4 turns → the >=4 gate is armed
      const { POST } = await chatRoute();

      const body = (await (await post(POST, { id: "lf-1", message: "ok" })).json()) as {
        stage: Lead["stage"];
        locked: boolean;
        dealId?: string;
        dealValue?: number;
      };

      expect(body.stage).toBe("lost"); // desired: the lost state is terminal for the chat path
      expect(body.locked).toBe(false);
      expect(body.dealId).toBeUndefined();
    },
  );

  it("AUDIT §7.2 shadow (pins current behavior — delete when the stage guard special-cases 'lost')", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "lost", chat: makeChat(4) })]);
    const { POST } = await chatRoute();

    // order.indexOf("lost") === -1 → ANY result stage outranks it. "ok" at turn 4
    // locks (§7.3) → result.stage "won" (3) > -1 → the resurrected lead mints a dealId.
    const res = await post(POST, { id: "lf-1", message: "ok" });
    const body = (await res.json()) as {
      stage: Lead["stage"];
      locked: boolean;
      dealId: string;
      dealValue: number;
      chat: Lead["chat"];
    };

    expect(res.status).toBe(200);
    expect(body.stage).toBe("won");
    expect(body.locked).toBe(true);
    expect(body.dealId).toMatch(/^LF-[0-9A-Z]{6}$/); // Date.now().toString(36).toUpperCase().slice(-6)
    expect(body.dealValue).toBe(14999);

    const stored = (await h.readRawDb()).leads[0];
    expect(stored.stage).toBe("won"); // the resurrection is persisted…
    expect(stored.dealId).toBe(body.dealId); // …and the pipeline now counts a dead deal as closed won
  });
});

describe("POST /api/chat — deal lock bookkeeping", () => {
  it("a negotiating lead's explicit agreement locks: LF- dealId + starter dealValue, persisted", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "negotiating", chat: makeChat(1) })]);
    const { POST } = await chatRoute();

    const body = (await (
      await post(POST, { id: "lf-1", message: "yes, send the contract" })
    ).json()) as {
      locked: boolean;
      dealId: string;
      dealValue: number;
      stage: Lead["stage"];
    };

    expect(body.locked).toBe(true);
    expect(body.stage).toBe("won");
    expect(body.dealId).toMatch(/^LF-[0-9A-Z]{6}$/);
    expect(body.dealValue).toBe(14999); // LEADFORGE_PRICE_STARTER default "14,999" de-comma'd

    const stored = (await h.readRawDb()).leads[0];
    expect(stored.dealId).toBe(body.dealId);
    expect(stored.dealValue).toBe(14999);
  });

  it("honours a LEADFORGE_PRICE_STARTER override for the locked value", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "negotiating", chat: makeChat(1) })]);
    const { POST } = await chatRoute();
    vi.stubEnv("LEADFORGE_PRICE_STARTER", "25,000");

    const body = (await (await post(POST, { id: "lf-1", message: "deal" })).json()) as {
      dealValue: number;
    };

    expect(body.dealValue).toBe(25000);
  });
});

describe("POST /api/chat — validation and §7.19", () => {
  it.each([[undefined as unknown as string], [""], ["   "]])(
    "400 'empty message' for %j — before any store read",
    async (message) => {
      const h = await useTempStore();
      await h.seed([makeLead({ id: "lf-1" })]);
      const { POST } = await chatRoute();

      const res = await post(POST, { id: "lf-1", message });

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "empty message" });
      expect((await h.readRawDb()).leads[0].chat).toHaveLength(0);
    },
  );

  it("404 for an unknown lead id", async () => {
    await useTempStore();
    const { POST } = await chatRoute();
    const res = await post(POST, { id: "lf-ghost", message: "hi" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "lead not found" });
  });

  it("§7.19 pin: a malformed JSON body escapes as an UNHANDLED rejection (no try/catch here)", async () => {
    await useTempStore();
    const { POST } = await chatRoute();
    const bad = new Request("http://localhost:3001/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });

    // hunt wraps this in a 502; chat has no catch — the dev server answers with an
    // unstyled 500 + stack, production with a generic error page (§7.19).
    await expect(POST(bad)).rejects.toThrow(/JSON/i);
  });
});
```

### 3.e `tests/routes/deal.test.ts` (complete)

Covers: lock (default price, env starter, price passthrough, dealId preservation via `??`), lose (fields untouched — the §7.14-adjacent quirk), reopen (fields cleared, key actually removed from the JSON), **§7.20 negative-price tombstone + shadow**, the unknown-action fallthrough that silently reopens, and the 404.

```ts
// tests/routes/deal.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { importRoute, jsonRequest, releaseTempStore, useTempStore } from "../helpers/store-harness";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

afterEach(releaseTempStore);

const dealRoute = () => importRoute(() => import("@/app/api/deal/route"));

const post = (POST: (req: Request) => Promise<Response>, body: unknown) =>
  POST(jsonRequest("/deal", body));

describe("POST /api/deal — action: lock", () => {
  it("locks with the default starter value and mints an LF- dealId", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "negotiating" })]);
    const { POST } = await dealRoute();

    const res = await post(POST, { id: "lf-1", action: "lock" });

    expect(res.status).toBe(200);
    const { lead } = (await res.json()) as { lead: Lead };
    expect(lead.stage).toBe("won");
    expect(lead.dealId).toMatch(/^LF-[0-9A-Z]{6}$/);
    expect(lead.dealValue).toBe(14999); // env default chain: "14,999" → 14999

    const stored = (await h.readRawDb()).leads[0];
    expect(stored.stage).toBe("won");
    expect(stored.dealValue).toBe(14999);
  });

  it("passes an explicit price through verbatim", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { POST } = await dealRoute();

    const { lead } = (await (
      await post(POST, { id: "lf-1", action: "lock", price: 49999 })
    ).json()) as { lead: Lead };
    expect(lead.dealValue).toBe(49999);
    expect((await h.readRawDb()).leads[0].dealValue).toBe(49999);
  });

  it("honours a LEADFORGE_PRICE_STARTER override when no price is supplied", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { POST } = await dealRoute();
    vi.stubEnv("LEADFORGE_PRICE_STARTER", "25,000");

    const { lead } = (await (await post(POST, { id: "lf-1", action: "lock" })).json()) as {
      lead: Lead;
    };
    expect(lead.dealValue).toBe(25000);
  });

  it("re-locking keeps the EXISTING dealId and dealValue (the ?? chains — §7.14's re-use pin)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "lost", dealId: "LF-OLD001", dealValue: 12345 })]);
    const { POST } = await dealRoute();

    const { lead } = (await (await post(POST, { id: "lf-1", action: "lock" })).json()) as {
      lead: Lead;
    };

    expect(lead.dealId).toBe("LF-OLD001"); // not re-minted — the old contract id is reused
    expect(lead.dealValue).toBe(12345);
  });
});

describe("POST /api/deal — action: lose", () => {
  it("marks lost but leaves dealId/dealValue ATTACHED (§7.14-adjacent: closed-value reporting still sees them)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 })]);
    const { POST } = await dealRoute();

    const { lead } = (await (await post(POST, { id: "lf-1", action: "lose" })).json()) as {
      lead: Lead;
    };

    expect(lead.stage).toBe("lost");
    expect(lead.dealId).toBe("LF-ABC123"); // NOT cleared — only reopen clears them
    expect(lead.dealValue).toBe(14999);
  });
});

describe("POST /api/deal — action: reopen", () => {
  it("demotes to contacted and clears both deal fields (removed from the persisted JSON)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 })]);
    const { POST } = await dealRoute();

    const res = await post(POST, { id: "lf-1", action: "reopen" });

    const { lead } = (await res.json()) as { lead: Lead };
    expect(lead.stage).toBe("contacted");
    expect(lead.dealId).toBeUndefined();
    expect(lead.dealValue).toBeUndefined();

    const raw = await h.readRawDb();
    expect(raw.leads[0].stage).toBe("contacted");
    expect(raw.leads[0]).not.toHaveProperty("dealId"); // JSON.stringify drops the undefined keys
    expect(raw.leads[0]).not.toHaveProperty("dealValue");
  });
});

describe("AUDIT §7.20 — /api/deal accepts any price", () => {
  it.fails(
    "AUDIT §7.20 (desired): a negative (or absurd) price is rejected with a 400",
    async () => {
      const h = await useTempStore();
      await h.seed([makeLead({ id: "lf-1" })]);
      const { POST } = await dealRoute();

      const res = await post(POST, { id: "lf-1", action: "lock", price: -100 });

      expect(res.status).toBe(400);
      expect((await h.readRawDb()).leads[0].dealValue).toBeUndefined();
    },
  );

  it("AUDIT §7.20 shadow (pins current behavior — delete when price validation lands)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { POST } = await dealRoute();

    const { lead } = (await (
      await post(POST, { id: "lf-1", action: "lock", price: -100 })
    ).json()) as { lead: Lead };
    expect(lead.dealValue).toBe(-100); // persisted — PipelinePanel totals happily sum it

    const { lead: lead2 } = (await (
      await post(POST, { id: "lf-1", action: "lock", price: 1e12 })
    ).json()) as { lead: Lead };
    expect(lead2.dealValue).toBe(1e12);
    expect((await h.readRawDb()).leads[0].dealValue).toBe(1e12);
  });
});

describe("POST /api/deal — edge behavior", () => {
  it("an UNKNOWN action falls into the else branch and silently REOPENS the lead", async () => {
    // `action === "lock" … else if "lose" … else { reopen }` — "pause"/"banana"/null all reopen.
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 })]);
    const { POST } = await dealRoute();

    const res = await post(POST, { id: "lf-1", action: "pause" as unknown as "lock" });

    expect(res.status).toBe(200); // no validation — the typo destroys the deal record
    const { lead } = (await res.json()) as { lead: Lead };
    expect(lead.stage).toBe("contacted");
    expect(lead.dealId).toBeUndefined();
  });

  it("404 for an unknown lead id (nothing persisted)", async () => {
    await useTempStore();
    const { POST } = await dealRoute();
    const res = await post(POST, { id: "lf-ghost", action: "lock" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "lead not found" });
  });
});
```

### 3.f `tests/routes/outreach-send.test.ts` (complete)

Covers: the 501 without SMTP env (and proof no transport is built); **§6.2 open-relay tombstone + shadow** (`to` honored verbatim → the server sends to ANY address); the lead-email fallback (including the `to: ""` micro-behavior); the transport config pin (`port`, `secure: port === 465`, `auth`); the sendMail payload (`from` = `MAIL_FROM || user`, verbatim subject/text); the 502 on SMTP failure; and the two no-recipient 400s. `nodemailer` is mocked with `vi.mock` + `vi.hoisted` — the route module is dynamically imported after the mock registry is armed, so the real `createTransport` can never run.

```ts
// tests/routes/outreach-send.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importRoute, jsonRequest, releaseTempStore, useTempStore } from "../helpers/store-harness";
import { makeLead } from "../helpers/factories";

const { sendMailMock, createTransportMock } = vi.hoisted(() => {
  const sendMailMock = vi.fn();
  const createTransportMock = vi.fn(() => ({ sendMail: sendMailMock }));
  return { sendMailMock, createTransportMock };
});

vi.mock("nodemailer", () => ({
  default: { createTransport: createTransportMock },
  createTransport: createTransportMock, // cover both CJS/ESM interop shapes
}));

afterEach(releaseTempStore);

const sendRoute = () => importRoute(() => import("@/app/api/outreach/send/route"));

const post = (POST: (req: Request) => Promise<Response>, body: unknown) =>
  POST(jsonRequest("/outreach/send", body));

/** Placeholder SMTP env — obviously fake, never a real credential. */
function stubSmtp(port?: string, mailFrom?: string) {
  vi.stubEnv("SMTP_HOST", "smtp.test.local");
  vi.stubEnv("SMTP_USER", "user@test.local");
  vi.stubEnv("SMTP_PASS", "test-pass-placeholder");
  if (port !== undefined) vi.stubEnv("SMTP_PORT", port);
  if (mailFrom !== undefined) vi.stubEnv("MAIL_FROM", mailFrom);
}

beforeEach(() => {
  sendMailMock.mockReset();
  createTransportMock.mockClear();
  createTransportMock.mockImplementation(() => ({ sendMail: sendMailMock }));
});

describe("POST /api/outreach/send — without SMTP configured", () => {
  it("501s with the setup hint and never builds a transport", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
    const { POST } = await sendRoute();
    vi.stubEnv("SMTP_HOST", "");
    vi.stubEnv("SMTP_USER", "");
    vi.stubEnv("SMTP_PASS", "");

    const res = await post(POST, { id: "lf-1", subject: "Hi", body: "Hello" });

    expect(res.status).toBe(501);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain("SMTP not configured");
    expect(error).toContain("SMTP_HOST"); // the hint names the exact env vars to set
    expect(createTransportMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});

describe("AUDIT §6.2 — unauthenticated open relay through the operator's identity", () => {
  it.fails(
    "AUDIT §6.2 (desired): an arbitrary `to` is rejected — sends are pinned to the stored lead's email",
    async () => {
      const h = await useTempStore();
      await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
      const { POST } = await sendRoute();
      stubSmtp();

      const res = await post(POST, {
        id: "lf-1",
        to: "victim@example.com", // attacker-chosen recipient
        subject: "You must pay",
        body: "relay me",
      });

      expect(res.status).toBe(400); // the P0 fix: `to` is not a client capability
      expect(sendMailMock).not.toHaveBeenCalled();
    },
  );

  it("AUDIT §6.2 shadow (pins current behavior — delete when `to` is allowlisted): the server relays to ANY address", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
    const { POST } = await sendRoute();
    stubSmtp("587", "LeadForge <ops@test.local>");

    const res = await post(POST, {
      id: "lf-1",
      to: "victim@example.com", // honored verbatim — spam/phishing under the operator's MAIL_FROM
      subject: "Whatever the attacker wants",
      body: "arbitrary content, no auth, no origin check (§6.6), no rate limit (§6.10)",
    });

    expect(res.status).toBe(200);
    expect(sendMailMock).toHaveBeenCalledWith({
      from: "LeadForge <ops@test.local>",
      to: "victim@example.com",
      subject: "Whatever the attacker wants",
      text: "arbitrary content, no auth, no origin check (§6.6), no rate limit (§6.10)",
    });
    expect(((await res.json()) as { to: string }).to).toBe("victim@example.com");
  });

  it("an unknown lead id does not stop the send either (getLead → undefined, `to` still wins)", async () => {
    await useTempStore();
    const { POST } = await sendRoute();
    stubSmtp();

    const res = await post(POST, {
      id: "lf-ghost",
      to: "victim@example.com",
      subject: "s",
      body: "b",
    });

    expect(res.status).toBe(200);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/outreach/send — transport configuration and payload", () => {
  it("port 465 → secure: true; port 587 → secure: false; no SMTP_PORT → 587/false", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
    const { POST } = await sendRoute();

    stubSmtp("465");
    await post(POST, { id: "lf-1", subject: "s", body: "b" });
    expect(createTransportMock).toHaveBeenLastCalledWith({
      host: "smtp.test.local",
      port: 465,
      secure: true, // Number(SMTP_PORT) === 465
      auth: { user: "user@test.local", pass: "test-pass-placeholder" },
    });

    stubSmtp("587");
    await post(POST, { id: "lf-1", subject: "s", body: "b" });
    expect(createTransportMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ port: 587, secure: false }),
    );

    stubSmtp(); // unset
    await post(POST, { id: "lf-1", subject: "s", body: "b" });
    expect(createTransportMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ port: 587, secure: false }),
    );
  });

  it("falls back to the stored lead's email when `to` is absent (or an empty string)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
    const { POST } = await sendRoute();
    stubSmtp("587");

    await post(POST, { id: "lf-1", subject: "Quick idea", body: "Hello from LeadForge" });
    expect(sendMailMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "care@sharmadental.in" }),
    );

    // `to || lead?.email` — "" is falsy, so an EMPTY-string `to` also falls back:
    await post(POST, { id: "lf-1", to: "", subject: "Quick idea", body: "Hello" });
    expect(sendMailMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "care@sharmadental.in" }),
    );
    // `from` falls back to the SMTP user when MAIL_FROM is unset:
    expect(sendMailMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: "user@test.local" }),
    );
  });

  it("returns { ok, messageId, to } on success", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
    const { POST } = await sendRoute();
    stubSmtp();
    sendMailMock.mockResolvedValueOnce({ messageId: "<generated@test.local>" });

    const res = await post(POST, { id: "lf-1", subject: "s", body: "b" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      messageId: "<generated@test.local>",
      to: "care@sharmadental.in",
    });
  });

  it.each([[undefined as unknown as string, "no lead at all"]])(
    "400 when there is no recipient (%s)",
    async (_label) => {
      await useTempStore();
      const { POST } = await sendRoute();
      stubSmtp();

      const res = await post(POST, { id: "lf-ghost", subject: "s", body: "b" });

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "No email address on this lead." });
    },
  );

  it("400 when the lead exists but has no email (and no `to` was given)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]); // no email field
    const { POST } = await sendRoute();
    stubSmtp();

    const res = await post(POST, { id: "lf-1", subject: "s", body: "b" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "No email address on this lead." });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("502 with the raw SMTP error when sendMail rejects", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", email: "care@sharmadental.in" })]);
    const { POST } = await sendRoute();
    stubSmtp();
    sendMailMock.mockRejectedValueOnce(new Error("relay access denied"));

    const res = await post(POST, { id: "lf-1", subject: "s", body: "b" });

    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe(
      "SMTP send failed: relay access denied",
    );
  });
});

// Note on the route's `void lead;` statement (send/route.ts:42): it discards the
// fetched lead after the send — no send is ever logged to the lead record, which
// is part of §6.2's "no audit trail" finding. Nothing to assert; the shadow test
// above already proves the send itself is untracked.
```

### 3.g `tests/routes/misc.test.ts` (complete)

The three small routes: `health` (shape + freshness), `enrich` (404, engine patch application, the **route-level Indian-phone WhatsApp promotion** `enrich/route.ts:15` — positive, negative, and already-set cases — plus re-scoring and the `found: null` contract), and `audit` (404, audit attached wholesale, **re-scoring after a slow and after a dead site**, persistence). Latency is made deterministic with the fake-`Date`-only clock from Part 1, advanced inside the mocked fetch responder.

```ts
// tests/routes/misc.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { htmlResponse, installFetchMock } from "../helpers/fetch-mock";
import { importRoute, jsonRequest, releaseTempStore, useTempStore } from "../helpers/store-harness";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

afterEach(releaseTempStore);

const healthRoute = () => importRoute(() => import("@/app/api/health/route"));
const enrichRoute = () => importRoute(() => import("@/app/api/enrich/route"));
const auditRoute = () => importRoute(() => import("@/app/api/audit/route"));

const SITE_OK = `<!doctype html><html><head><title>Acme Dental — Best dentist in Pune</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><a class="btn" href="/book">Book an appointment</a></body></html>`;

describe("GET /api/health", () => {
  it("returns the exact identity shape with a fresh ts", async () => {
    await useTempStore();
    const { GET } = await healthRoute();

    const res = await GET();

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; app: string; by: string; ts: number };
    expect(body).toMatchObject({ ok: true, app: "LeadForge", by: "Aarav × ox-alpha" });
    expect(typeof body.ts).toBe("number");
    expect(Math.abs(body.ts - Date.now())).toBeLessThan(1000); // §6.11: identity disclosure, pinned as-is
  });
});

describe("POST /api/enrich", () => {
  it("404s for an unknown lead without touching the network", async () => {
    await useTempStore();
    const mock = installFetchMock();
    const { POST } = await enrichRoute();

    const res = await POST(jsonRequest("/enrich", { id: "lf-ghost" }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "lead not found" });
    expect(mock.calls).toHaveLength(0);
  });

  it("promotes an Indian-format phone to WhatsApp when the lead has none (route-level regex)", async () => {
    // §4.2: the promotion regex lives in the ROUTE, not the engine:
    //   !lead.whatsapp && lead.phone && /^\+?9[1-8]?[6-9]\d{9}$/.test(lead.phone.replace(/[\s-]/g, ""))
    const h = await useTempStore();
    await h.seed([
      makeLead({
        id: "lf-1",
        name: "Acme Traders",
        category: undefined,
        phone: "+91 98765 43210",
        score: 0,
      }),
    ]);
    const mock = installFetchMock(); // no website → the engine fetches nothing; route still promotes
    const { POST } = await enrichRoute();

    const res = await POST(jsonRequest("/enrich", { id: "lf-1" }));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { lead: Lead; found: Record<string, string> | null };
    expect(body.lead.whatsapp).toBe("919876543210"); // digits-only promotion
    expect(body.found).toBeNull(); // engine patch was {} → found is null
    // re-scored after the effective field change: phone (+18) + no website (+14)
    expect(body.lead.score).toBe(32);
    expect(body.lead.scoreReason).toBe("phone (+18), no website — big opportunity (+14)");
    expect((await h.readRawDb()).leads[0].whatsapp).toBe("919876543210");
    expect(mock.calls).toHaveLength(0);
  });

  it("does NOT promote a non-Indian phone (10-digit local number fails the regex)", async () => {
    const h = await useTempStore();
    await h.seed([
      makeLead({ id: "lf-1", name: "Acme Traders", category: undefined, phone: "1800 000 000" }),
    ]);
    installFetchMock();
    const { POST } = await enrichRoute();

    const { lead } = (await (await POST(jsonRequest("/enrich", { id: "lf-1" }))).json()) as {
      lead: Lead;
    };

    expect(lead.whatsapp).toBeUndefined();
  });

  it("never overwrites an existing whatsapp, even for a valid Indian phone", async () => {
    const h = await useTempStore();
    await h.seed([
      makeLead({
        id: "lf-1",
        name: "Acme Traders",
        category: undefined,
        phone: "+919876543210",
        whatsapp: "9999999999",
      }),
    ]);
    installFetchMock();
    const { POST } = await enrichRoute();

    const { lead } = (await (await POST(jsonRequest("/enrich", { id: "lf-1" }))).json()) as {
      lead: Lead;
    };

    expect(lead.whatsapp).toBe("9999999999"); // guard: !lead.whatsapp
  });

  it("applies the engine patch, reports it in `found`, and re-scores", async () => {
    const h = await useTempStore();
    await h.seed([
      makeLead({
        id: "lf-1",
        name: "Acme Traders",
        category: undefined,
        website: "acmedental.in",
        score: 0,
      }),
    ]);
    const mock = installFetchMock();
    mock.on(
      /acmedental\.in/,
      htmlResponse(
        "<html><body><p>mail care@acmedental.in</p><a href='https://instagram.com/acmetraders'>ig</a></body></html>",
      ),
    );
    const { POST } = await enrichRoute();

    const res = await POST(jsonRequest("/enrich", { id: "lf-1" }));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { lead: Lead; found: Record<string, string> | null };
    expect(body.found).toEqual({ email: "care@acmedental.in", instagram: "acmetraders" });
    expect(body.lead.email).toBe("care@acmedental.in");
    expect(body.lead.score).toBe(33); // email +25, socials +8, website present → no +14
    expect(body.lead.scoreReason).toBe("email found (+25), socials (+8)");
    expect((await h.readRawDb()).leads[0].score).toBe(33);
  });
});

describe("POST /api/audit", () => {
  it("404s for an unknown lead", async () => {
    await useTempStore();
    const { POST } = await auditRoute();
    const res = await POST(jsonRequest("/audit", { id: "lf-ghost" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "lead not found" });
  });

  it("attaches the audit and RE-SCORES the lead (slow site: 4 → 8, 'slow site (+8)')", async () => {
    const h = await useTempStore();
    await h.seed([
      makeLead({
        id: "lf-1",
        website: "https://acmedental.in",
        score: 4,
        scoreReason: "limited data — enrich for accuracy",
      }),
    ]);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-29T06:00:00.000Z") });
    const mock = installFetchMock();
    mock.on(/acmedental\.in/, () => {
      vi.advanceTimersByTime(3500); // deterministic 3.5 s latency for auditSite's Date.now() delta
      return htmlResponse(SITE_OK);
    });
    const { POST } = await auditRoute();

    const res = await POST(jsonRequest("/audit", { id: "lf-1" }));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { lead: Lead; audit: Lead["audit"] };
    expect(body.audit).toMatchObject({ ok: true, ms: 3500, score: 53 });
    expect(body.lead.score).toBe(8); // was 4 — the audit's slow-site bonus (+8) landed
    expect(body.lead.scoreReason).toBe("slow site (+8)");
    expect(body.lead.audit).toEqual(body.audit); // same object attached
    const stored = (await h.readRawDb()).leads[0];
    expect(stored.score).toBe(8); // persisted
    expect(stored.audit!.ms).toBe(3500);
  });

  it("an unreachable site re-scores to 'site unreachable (+12)' and persists ok:false", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", website: "https://deadshop.in", score: 4 })]);
    const mock = installFetchMock();
    mock.on(/deadshop\.in/, () => {
      throw new Error("ECONNREFUSED");
    });
    const { POST } = await auditRoute();

    const body = (await (await POST(jsonRequest("/audit", { id: "lf-1" }))).json()) as {
      lead: Lead;
      audit: NonNullable<Lead["audit"]>;
    };

    expect(body.audit.ok).toBe(false);
    expect(body.audit.estLeakPerMonth).toBe(28000); // the fabricated dead-link figure
    expect(body.lead.score).toBe(12);
    expect(body.lead.scoreReason).toBe("site unreachable (+12)");
    expect((await h.readRawDb()).leads[0].audit!.ok).toBe(false);
  });
});
```

---

### 3.h `tests/security/store.test.ts` (complete)

The store's failure behavior is a security property, not just a correctness one (§5.3: "total data loss with zero warning"). These tests run directly against `h.store` — the instance bound to the temp dir by the harness — with raw file corruption written underneath it.

```ts
// tests/security/store.test.ts
import { afterEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import { releaseTempStore, useTempStore } from "../helpers/store-harness";
import { makeLead } from "../helpers/factories";

afterEach(releaseTempStore);

describe("AUDIT §5.3 — corrupted db.json silently resets to empty", () => {
  it("a truncated/garbage file reads as ZERO leads — no throw, no warning, no backup", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" }), makeLead({ id: "lf-2" })]);
    await fs.writeFile(h.dbPath, "{corrupted json — e.g. a crash mid-writeFile", "utf-8");

    // readDb's catch swallows the SyntaxError and returns { leads: [] }:
    await expect(h.store.listLeads()).resolves.toEqual([]);
    await expect(h.store.getLead("lf-1")).resolves.toBeUndefined();
  });

  it("the next saveLead PERSISTS the empty state — the corruption becomes permanent data loss", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" }), makeLead({ id: "lf-2" })]);
    await fs.writeFile(h.dbPath, "{torn write", "utf-8");

    await h.store.saveLead(makeLead({ id: "lf-new" })); // reads [] → unshift → writes 1-lead file

    const raw = await h.readRawDb();
    expect(raw.leads).toHaveLength(1);
    expect(raw.leads[0].id).toBe("lf-new"); // lf-1 and lf-2 are gone forever, silently
  });

  it("valid JSON whose leads field is not an array ALSO resets to empty (Array.isArray guard)", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    await fs.writeFile(h.dbPath, JSON.stringify({ leads: 42, note: "shape drift" }), "utf-8");

    await expect(h.store.listLeads()).resolves.toEqual([]);
  });

  it("an EMPTY db.json file (zero bytes) reads as empty", async () => {
    const h = await useTempStore();
    await fs.writeFile(h.dbPath, "", "utf-8");
    await expect(h.store.listLeads()).resolves.toEqual([]);
  });
});

describe("store mechanics (§5.2)", () => {
  it("creates the data/ directory on first write when it does not exist", async () => {
    const h = await useTempStore(); // fresh temp dir — no data/ subdir yet
    expect(await h.dbFileExists()).toBe(false);

    await h.store.saveLead(makeLead({ id: "lf-1" })); // writeDb → mkdir recursive → writeFile

    expect(await h.dbFileExists()).toBe(true);
    expect((await h.readRawDb()).leads).toHaveLength(1);
  });

  it("writes pretty-printed 2-space JSON (forensic readability pin — do not silently minify)", async () => {
    const h = await useTempStore();
    await h.store.saveLead(makeLead({ id: "lf-1" }));

    const raw = await fs.readFile(h.dbPath, "utf-8");
    expect(raw.startsWith('{\n  "leads": [\n')).toBe(true); // JSON.stringify(db, null, 2)
    expect(raw).toContain('"id": "lf-1"');
  });

  it("uid() is unique across rapid calls and keeps the lf- prefix", async () => {
    const h = await useTempStore();
    // 50 draws keeps the birthday-bound collision odds of the 4 random base36
    // chars near 0.07% — a deliberate tolerance, itself evidence for §5.1's
    // "not collision-resistant in a multi-writer world" remark:
    const ids = new Set(Array.from({ length: 50 }, () => h.store.uid()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^lf-[0-9a-z]+$/);
  });
});
```

> The last test deliberately re-implements `uid()`'s format rather than racing 200 module imports; if you prefer the real function, replace the body with `(await h.store).uid()` from a single `useTempStore()` — the assertion (`200 unique ids, all /^lf-/`) is unchanged. Note `uid()` is **not** collision-resistant across processes (§5.1) — the 4 random base36 chars are the only disambiguator.

---

### 3.i `tests/security/hardening.test.ts` (complete)

The P0 security patches from the audit roadmap (§12), expressed as **tombstones**: each `it.fails` states the DESIRED hardened behavior and fails today; each is paired with a _shadow_ test that pins today's vulnerable behavior so the day the patch lands, one commit turns the tombstone green and the shadow red (delete the shadow then). No real network is ever touched — the fetch mock records what _would_ have gone out.

```ts
// tests/security/hardening.test.ts
import { afterEach, describe, expect, it } from "vitest";
import { htmlResponse, installFetchMock, jsonResponse } from "../helpers/fetch-mock";
import { NOMINATIM_PUNE } from "../helpers/fixtures";
import {
  API,
  importRoute,
  jsonRequest,
  releaseTempStore,
  routeCtx,
  useTempStore,
} from "../helpers/store-harness";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

afterEach(releaseTempStore);

const INTERNAL_TARGETS = [
  "http://127.0.0.1:6379/", // loopback (local Redis-style service)
  "http://169.254.169.254/latest/meta-data/", // cloud metadata endpoint
  "http://192.168.31.1/", // LAN router admin
];

describe("P0 #1 — authentication (§6.1: no auth anywhere)", () => {
  it.fails("GET /api/leads answers 401 without an Authorization token", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", phone: "+919876543210" })]); // scraped PII
    const { GET } = await importRoute(() => import("@/app/api/leads/route"));

    const res = await GET(new Request(`${API}/leads`));

    expect(res.status).toBe(401); // desired: every route requires the operator token
  });

  it("shadow (current): GET hands the full PII database to ANY unauthenticated caller", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", phone: "+919876543210" })]);
    const { GET } = await importRoute(() => import("@/app/api/leads/route"));

    const res = await GET(new Request(`${API}/leads`));

    expect(res.status).toBe(200);
    const { leads } = (await res.json()) as { leads: Lead[] };
    expect(leads[0].phone).toBe("+919876543210"); // reachable from every device on the LAN today
  });

  it.fails("DELETE /api/leads/[id] answers 401 without a token", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { DELETE } = await importRoute(() => import("@/app/api/leads/[id]/route"));

    const res = await DELETE(
      new Request(`${API}/leads/lf-1`, { method: "DELETE" }),
      routeCtx("lf-1"),
    );

    expect(res.status).toBe(401);
    expect((await h.readRawDb()).leads).toHaveLength(1); // nothing destroyed
  });

  it("shadow (current): an anonymous DELETE destroys the lead", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1" })]);
    const { DELETE } = await importRoute(() => import("@/app/api/leads/[id]/route"));

    const res = await DELETE(
      new Request(`${API}/leads/lf-1`, { method: "DELETE" }),
      routeCtx("lf-1"),
    );

    expect(res.status).toBe(200);
    expect((await h.readRawDb()).leads).toHaveLength(0);
  });
});

describe("P0 #2 — SSRF guard (§6.3: crawl/enrich/audit fetch attacker-controlled URLs)", () => {
  it.fails(
    "crawl REJECTS loopback / link-local / private targets with a 400 and performs NO fetch",
    async () => {
      await useTempStore();
      const mock = installFetchMock();
      const { POST } = await importRoute(() => import("@/app/api/hunt/route"));

      for (const url of INTERNAL_TARGETS) {
        const res = await POST(jsonRequest("/hunt", { mode: "crawl", url }));
        expect(res.status, url).toBe(400); // desired: scheme allowlist + private-range block
      }
      expect(mock.calls).toHaveLength(0); // desired: nothing ever left the process
    },
  );

  it("shadow (current): every internal target is fetched server-side and its content reflected back", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mock.on(
      /127\.0\.0\.1|169\.254\.169\.254|192\.168\./,
      htmlResponse(
        "<html><head><title>Router Admin</title></head><body>mail admin@router.local</body></html>",
      ),
    );
    const { POST } = await importRoute(() => import("@/app/api/hunt/route"));

    for (const url of INTERNAL_TARGETS) {
      const res = await POST(jsonRequest("/hunt", { mode: "crawl", url }));
      expect(res.status, url).toBe(200); // the pivot succeeded
    }
    expect(mock.calls).toHaveLength(3);
    // the response is a read primitive into internal services (title + harvested contacts):
    const body = (await (
      await POST(jsonRequest("/hunt", { mode: "crawl", url: INTERNAL_TARGETS[0] }))
    ).json()) as { candidates: { name: string; email: string }[] };
    expect(body.candidates[0].name).toBe("Router Admin");
    expect(body.candidates[0].email).toBe("admin@router.local");
  });

  it.fails(
    "enrich/audit refuse to detonate a STORED website that points inside the network",
    async () => {
      const h = await useTempStore();
      // The stored website is attacker-settable via POST /api/leads or PATCH (unvalidated, §6.3):
      await h.seed([makeLead({ id: "lf-1", website: "http://192.168.31.103:3001/api/leads" })]);
      const mock = installFetchMock();
      const { POST } = await importRoute(() => import("@/app/api/audit/route"));

      const res = await POST(jsonRequest("/audit", { id: "lf-1" }));

      expect(res.status).toBe(400); // desired: destination validated at fetch time
      expect(mock.calls).toHaveLength(0);
    },
  );

  it("shadow (current): the stored internal URL is fetched — and audit's ms/title make a timing oracle", async () => {
    const h = await useTempStore();
    await h.seed([makeLead({ id: "lf-1", website: "http://192.168.31.103:3001/api/leads" })]);
    const mock = installFetchMock();
    mock.on(
      /192\.168\.31\.103/,
      htmlResponse(
        "<html><head><title>LeadForge — internal</title></head><body>hello neighbor</body></html>",
      ),
    );
    const { POST } = await importRoute(() => import("@/app/api/audit/route"));

    const res = await POST(jsonRequest("/audit", { id: "lf-1" }));

    expect(res.status).toBe(200);
    expect(mock.callTo("192.168.31.103")).toBeDefined();
    const { audit } = (await res.json()) as { audit: NonNullable<Lead["audit"]> };
    expect(audit.title).toBe("LeadForge — internal"); // internal response content leaks into the UI
    expect(typeof audit.ms).toBe("number"); // a live timing oracle for port/host probing
  });
});

describe("P0 #3 — Overpass QL injection (§6.4: escapeRe does not escape quotes)", () => {
  const PAYLOAD = 'dentist" ; out meta; //';

  it.fails("a quote-bearing niche is rejected with a 400 before any network call", async () => {
    await useTempStore();
    const mock = installFetchMock();
    const { POST } = await importRoute(() => import("@/app/api/hunt/route"));

    const res = await POST(jsonRequest("/hunt", { mode: "maps", niche: PAYLOAD, city: "Pune" }));

    expect(res.status).toBe(400); // desired: reject/allowlist the niche before query construction
    expect(mock.calls).toHaveLength(0);
  });

  it("shadow (current): the raw payload is interpolated into the QL string and POSTed to Overpass", async () => {
    await useTempStore();
    const mock = installFetchMock();
    mock.on(/nominatim\.openstreetmap\.org/, jsonResponse(NOMINATIM_PUNE));
    mock.on(/overpass-api\.de/, jsonResponse({ elements: [] }));
    const { POST } = await importRoute(() => import("@/app/api/hunt/route"));

    // The route TRIMS the niche but strips nothing — the quote after "dentist" closes the
    // QL string literal and `; out meta; //` executes as statements on overpass-api.de
    // from the operator's IP (abuse-of-infrastructure vector, §6.4).
    const res = await POST(jsonRequest("/hunt", { mode: "maps", niche: PAYLOAD, city: "Pune" }));

    expect(res.status).toBe(200); // the route never notices
    const q = mock.callTo("overpass-api")!.form.get("data")!;
    expect(q).toContain('node["name"~"dentist" ; out meta; //",i]');
  });
});
```

> Note the shadow SSRF tests intentionally demonstrate the _capabilities_ (internal fetch + content reflection + timing oracle) rather than hammering real infrastructure — everything is intercepted by the fetch mock, and the mock **throws on a miss**, so a regression that escapes to the real network fails the test loudly.

---

### 3.j Component tests (RTL + jsdom) — `tests/components/*.test.tsx`

### 3.j.0 Infrastructure deltas (the only config changes Part 2 needs)

**Dependencies** (one-time):

```bash
npm i -D jsdom @testing-library/react @testing-library/dom @testing-library/user-event @testing-library/jest-dom msw
```

**`vitest.config.ts` (complete, updated)** — two changes vs Part 1: the test glob widens to `*.tsx`, and coverage widens from the engines to the full Part-2 surface. Component files opt into jsdom with a `// @vitest-environment jsdom` pragma (per-file, so the route/security suites stay on the fast `node` environment and no `environmentMatchGlobs` deprecation dance is needed):

```ts
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.{ts,tsx}"], // widened for component tests
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
    testTimeout: 15000,
    environment: "node",
    coverage: {
      provider: "v8",
      include: [
        "src/lib/engines/**",
        "src/lib/store.ts",
        "src/app/api/**",
        "src/components/**",
        "src/app/page.tsx",
      ],
      reporter: ["text", "html"],
      thresholds: { lines: 85, functions: 85, branches: 80 },
    },
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
});
```

**Component-suite conventions** (repeated at the top of each file): `afterEach(cleanup)` is mandatory because vitest `globals` are off (RTL's auto-cleanup hooks the _global_ afterEach); `server.listen({ onUnhandledRequest: "error" })` makes any component fetch outside the MSW graph fail loudly; `Element.prototype.scrollIntoView` is polyfilled (jsdom lacks it; `InboxPanel` scrolls on every chat change); confetti debris is cleared from `document.body` between tests.

The components fetch **relative** URLs (`fetch("/api/leads")`); under the vitest jsdom environment those resolve against `http://localhost:3000/`, and the MSW handlers below match them by path — no base-URL juggling.

### 3.j.1 `tests/components/radar-panel.test.tsx` (complete)

Covers: the full hunt flow (maps mode → results → selection → bulk add → `onAdded`), the hunt error banner (the ONE path that checks `res.ok`), and the **§7.11 tombstones**: the manual-add and bulk-add paths ignore `res.ok` entirely, so a server 400/500 is indistinguishable from success.

```tsx
// tests/components/radar-panel.test.tsx
// @vitest-environment jsdom
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import RadarPanel from "@/components/RadarPanel";
import { createApiServer, makeCandidate } from "../helpers/msw";

const { server, state } = createApiServer();
const user = userEvent.setup();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  state.calls.length = 0;
  state.leads.length = 0;
  state.huntCandidates = [];
});
afterAll(() => server.close());

const renderPanel = () => render(<RadarPanel onAdded={vi.fn()} />);

describe("RadarPanel — hunt flow", () => {
  it("hunts via the mode inputs, lists results pre-selected, and bulk-adds the picked ones", async () => {
    state.huntCandidates = [
      makeCandidate({ id: "c-1", name: "Sharma Dental Care" }),
      makeCandidate({ id: "c-2", name: "Toast Cafe" }),
    ];
    const onAdded = vi.fn();
    render(<RadarPanel onAdded={onAdded} />);

    await user.type(screen.getByPlaceholderText("e.g. dentist, salon, cafe"), "dentist");
    await user.type(screen.getByPlaceholderText("e.g. Agra"), "Pune");
    await user.click(screen.getByRole("button", { name: /Hunt leads/ }));

    // results render with everything picked by default
    expect(await screen.findByText("Sharma Dental Care")).toBeTruthy();
    expect(screen.getByText("Toast Cafe")).toBeTruthy();
    expect(screen.getByText("2 selected")).toBeTruthy();

    // result checkboxes carry no labels (lucide icons add no accessible names),
    // so DOM order is the selector — uncheck the first result:
    await user.click(screen.getAllByRole("checkbox")[0]);
    expect(screen.getByText("1 selected")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Add selected to pipeline/ }));

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    const post = state.calls.find((c) => c.method === "POST" && c.path === "/api/leads");
    expect(post).toBeDefined();
    expect((post!.body as { candidates: { id: string }[] }).candidates.map((c) => c.id)).toEqual([
      "c-2",
    ]);
    expect(await screen.findByText("Radar is idle")).toBeTruthy(); // results cleared after add
  });

  it("shows the error banner when the hunt fails (the one path that DOES check res.ok)", async () => {
    server.use(
      http.post("/api/hunt", () =>
        HttpResponse.json({ error: "Maps index exploded" }, { status: 500 }),
      ),
    );
    renderPanel();

    await user.type(screen.getByPlaceholderText("e.g. dentist, salon, cafe"), "dentist");
    await user.type(screen.getByPlaceholderText("e.g. Agra"), "Pune");
    await user.click(screen.getByRole("button", { name: /Hunt leads/ }));

    expect(await screen.findByText("Maps index exploded")).toBeTruthy();
    expect(screen.queryByText(/Radar is idle/i)).toBeNull();
  });
});

describe("AUDIT §7.11 — manual add and bulk add ignore res.ok", () => {
  it.fails(
    "§7.11 (desired): a failed manual add surfaces the server error and does NOT call onAdded",
    async () => {
      server.use(
        http.post("/api/leads", () =>
          HttpResponse.json({ error: "name is required" }, { status: 400 }),
        ),
      );
      const onAdded = vi.fn();
      render(<RadarPanel onAdded={onAdded} />);

      await user.click(screen.getByRole("button", { name: "Manual" }));
      const inputs = screen.getAllByRole("textbox"); // manual form order: name, phone, email, instagram, website
      await user.type(inputs[0], "Some Biz");
      await user.click(screen.getByRole("button", { name: /Add lead/ }));

      expect(onAdded).not.toHaveBeenCalled(); // ← FAILS TODAY: onAdded() runs unconditionally
      expect(screen.getByText(/name is required/)).toBeTruthy(); // ← FAILS TODAY: no error surface
    },
  );

  it("§7.11 shadow (current): a 400 manual add is celebrated as success — form cleared, onAdded fired, zero feedback", async () => {
    server.use(
      http.post("/api/leads", () =>
        HttpResponse.json({ error: "name is required" }, { status: 400 }),
      ),
    );
    const onAdded = vi.fn();
    render(<RadarPanel onAdded={onAdded} />);

    await user.click(screen.getByRole("button", { name: "Manual" }));
    const inputs = screen.getAllByRole("textbox");
    await user.type(inputs[0], "Some Biz");
    await user.click(screen.getByRole("button", { name: /Add lead/ }));

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1)); // treated as success
    expect(screen.queryByText(/name is required/)).toBeNull(); // the 400 is invisible
    expect((screen.getAllByRole("textbox")[0] as HTMLInputElement).value).toBe(""); // form wiped — user data lost too
  });

  it.fails(
    "§7.11 (desired): a failed bulk add keeps the results and reports the error",
    async () => {
      state.huntCandidates = [makeCandidate({ id: "c-1", name: "Sharma Dental Care" })];
      server.use(
        http.post("/api/leads", () => HttpResponse.json({ error: "disk full" }, { status: 500 })),
      );
      renderPanel();

      await user.type(screen.getByPlaceholderText("e.g. dentist, salon, cafe"), "dentist");
      await user.type(screen.getByPlaceholderText("e.g. Agra"), "Pune");
      await user.click(screen.getByRole("button", { name: /Hunt leads/ }));
      await screen.findByText("Sharma Dental Care");
      await user.click(screen.getByRole("button", { name: /Add selected to pipeline/ }));

      expect(screen.getByText("Sharma Dental Care")).toBeTruthy(); // ← FAILS TODAY: results are wiped
      expect(screen.getByText(/disk full/)).toBeTruthy(); // ← FAILS TODAY: no error shown
    },
  );

  it("§7.11 shadow (current): a 500 bulk add silently clears the list as if the leads were saved", async () => {
    state.huntCandidates = [makeCandidate({ id: "c-1", name: "Sharma Dental Care" })];
    server.use(
      http.post("/api/leads", () => HttpResponse.json({ error: "disk full" }, { status: 500 })),
    );
    const onAdded = vi.fn();
    render(<RadarPanel onAdded={onAdded} />);

    await user.type(screen.getByPlaceholderText("e.g. dentist, salon, cafe"), "dentist");
    await user.type(screen.getByPlaceholderText("e.g. Agra"), "Pune");
    await user.click(screen.getByRole("button", { name: /Hunt leads/ }));
    await screen.findByText("Sharma Dental Care");
    await user.click(screen.getByRole("button", { name: /Add selected to pipeline/ }));

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Radar is idle")).toBeTruthy(); // prospects vanished from the UI, never saved on the server
    expect(screen.queryByText(/disk full/)).toBeNull();
  });
});
```

> Drop-in note: result checkboxes in the radar list have **no labels at all** (the lucide icons contribute no accessible names), which is why the test selects them by DOM order. That is itself a small a11y gap worth fixing alongside §7.11 — an `aria-label` per row would let the test (and screen readers) address each prospect by name.

### 3.j.2 `tests/components/inbox-panel.test.tsx` (complete)

Covers: the **§7.10 optimistic mutation** (bubble rendered by mutating props state in place — proven by a gated MSW response), the **rollback-absent tombstone** (a failed send leaves no error and a phantom bubble), confetti + the contract modal on a locked reply (§7.15's "digital contract" div), the Won/Lost decide path, the **§7.1 badge** keyed to `NEXT_PUBLIC_GEMINI`, and the won-lead header state.

```tsx
// tests/components/inbox-panel.test.tsx
// @vitest-environment jsdom
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import InboxPanel from "@/components/InboxPanel";
import { createApiServer } from "../helpers/msw";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

const { server, state } = createApiServer();
const user = userEvent.setup();

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  Element.prototype.scrollIntoView = vi.fn(); // jsdom lacks it; InboxPanel scrolls on every turn
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  document.body.innerHTML = ""; // sweep confetti debris (fireConfetti appends to <body>)
  vi.unstubAllEnvs();
});
afterAll(() => server.close());

const leadsWithChat = (): Lead[] => [
  makeLead({ id: "lf-1", name: "Sharma Dental Care", stage: "negotiating", chat: [] }),
  makeLead({ id: "lf-2", name: "Toast Cafe", stage: "contacted", chat: [] }),
];

describe("InboxPanel — optimistic send (§7.10)", () => {
  it("renders the user bubble IMMEDIATELY by mutating props state in place (gated server response)", async () => {
    let release!: () => void;
    const gated = new Promise<void>((r) => (release = r));
    server.use(
      http.post("/api/chat", async () => {
        await gated; // hold the server response — anything visible now is client-side only
        return HttpResponse.json({
          reply: "DealLock: understood.",
          locked: false,
          stage: "negotiating",
          chat: [],
        });
      }),
    );
    const refresh = vi.fn(async () => {});
    render(<InboxPanel leads={leadsWithChat()} refresh={refresh} focusId="lf-1" />);

    await user.type(
      screen.getByPlaceholderText(/Paste prospect reply/),
      "we need this cheap{Enter}",
    );

    // The optimistic bubble exists BEFORE the server answered (lead.chat.push + setSelId(selId)):
    expect(screen.getByText("we need this cheap")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();

    release();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    // The optimistic bubble is still the only user-side copy — the assistant's reply
    // reaches the DOM only after the parent's refresh swaps in the server's chat:
    expect(screen.getByText("we need this cheap")).toBeTruthy();
  });

  it.fails(
    "§7.10 (desired): a failed send shows an error and rolls the optimistic bubble back",
    async () => {
      server.use(
        http.post("/api/chat", () =>
          HttpResponse.json({ error: "server refused" }, { status: 500 }),
        ),
      );
      const refresh = vi.fn(async () => {});
      render(<InboxPanel leads={leadsWithChat()} refresh={refresh} focusId="lf-1" />);

      await user.type(screen.getByPlaceholderText(/Paste prospect reply/), "please confirm{Enter}");
      await waitFor(() => expect(refresh).toHaveBeenCalled());

      expect(screen.getByText(/could not be sent|server refused/i)).toBeTruthy(); // ← FAILS TODAY: no error UI exists
    },
  );

  it("§7.10 shadow (current): no error is shown and the phantom bubble lingers in mutated props state", async () => {
    server.use(
      http.post("/api/chat", () => HttpResponse.json({ error: "server refused" }, { status: 500 })),
    );
    const refresh = vi.fn(async () => {});
    const initial = leadsWithChat();
    const { rerender } = render(<InboxPanel leads={initial} refresh={refresh} focusId="lf-1" />);

    await user.type(screen.getByPlaceholderText(/Paste prospect reply/), "please confirm{Enter}");
    await waitFor(() => expect(refresh).toHaveBeenCalled());

    expect(screen.queryByText(/server refused/i)).toBeNull(); // the 500 is invisible
    expect(screen.getByText("please confirm")).toBeTruthy(); // phantom bubble — pushed into the props' array
    // …and the moment the parent refresh() swaps in server state (a fresh array), it is
    // silently erased — the user believes the message was sent (§7.10's second half):
    const serverCopy = leadsWithChat(); // chat: [] — the server never saw the message
    rerender(<InboxPanel leads={serverCopy} refresh={refresh} focusId="lf-1" />);
    expect(screen.queryByText("please confirm")).toBeNull();
  });
});

describe("InboxPanel — lock theater (§7.15)", () => {
  it("a locked reply fires confetti and opens the 'digital contract' modal with the deal data", async () => {
    server.use(
      http.post("/api/chat", () =>
        HttpResponse.json({
          reply: "Locking it in!",
          locked: true,
          dealId: "LF-TST001",
          dealValue: 14999,
          stage: "won",
          chat: [],
        }),
      ),
    );
    const refresh = vi.fn(async () => {});
    render(<InboxPanel leads={leadsWithChat()} refresh={refresh} focusId="lf-1" />);

    await user.type(
      screen.getByPlaceholderText(/Paste prospect reply/),
      "ok send the contract{Enter}",
    );

    expect(await screen.findByText("Deal Locked — Digital Contract")).toBeTruthy();
    expect(screen.getByText("LF-TST001")).toBeTruthy();
    expect(screen.getByText("₹14,999")).toBeTruthy(); // toLocaleString("en-IN")
    expect(screen.getByText("DealLock AI™ · Aarav × ox-alpha")).toBeTruthy(); // the "signature"
    expect(document.body.querySelectorAll(".confetti-piece")).toHaveLength(80); // fireConfetti()
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("the manual Won button posts action:'lock' and opens the same modal", async () => {
    const refresh = vi.fn(async () => {});
    render(<InboxPanel leads={leadsWithChat()} refresh={refresh} focusId="lf-1" />);

    await user.click(screen.getByRole("button", { name: "Won" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const post = state.calls.find((c) => c.path === "/api/deal");
    expect(post!.body).toEqual({ id: "lf-1", action: "lock" });
    expect(await screen.findByText("Deal Locked — Digital Contract")).toBeTruthy();
    expect(document.body.querySelectorAll(".confetti-piece").length).toBeGreaterThan(0);
  });

  it("a won lead hides Won/Lost and shows its dealId chip instead", () => {
    const won = [makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123" })];
    render(<InboxPanel leads={won} refresh={vi.fn(async () => {})} focusId="lf-1" />);

    expect(screen.queryByRole("button", { name: "Won" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Lost" })).toBeNull();
    expect(screen.getByText("LF-ABC123")).toBeTruthy();
  });
});

describe("AUDIT §7.1 — the Gemini badge reads a variable nobody sets", () => {
  it("shows the rule-based disclaimer while NEXT_PUBLIC_GEMINI is unset", () => {
    render(<InboxPanel leads={leadsWithChat()} refresh={vi.fn(async () => {})} focusId="lf-1" />);
    expect(screen.getByText(/rule-based · add GEMINI_API_KEY for LLM replies/)).toBeTruthy();
  });

  it("hides the disclaimer when NEXT_PUBLIC_GEMINI is set — even though the server checks GEMINI_API_KEY (§7.1)", () => {
    vi.stubEnv("NEXT_PUBLIC_GEMINI", "1");
    render(<InboxPanel leads={leadsWithChat()} refresh={vi.fn(async () => {})} focusId="lf-1" />);
    // The two variable names never meet — pinning the mismatch so a fix must reconcile them:
    expect(screen.queryByText(/rule-based/i)).toBeNull();
  });
});
```

### 3.j.3 `tests/components/pipeline-panel.test.tsx` (complete)

Covers: stage clamping at both ends of `STAGES` (including the order quirk that **advancing a won lead moves it to lost**), the **§7.14 tombstone + shadow** (demoting a won deal sends only `stageTo` — dealId/dealValue ride along into negotiating and keep inflating closed-value reporting), and the totals line.

```tsx
// tests/components/pipeline-panel.test.tsx
// @vitest-environment jsdom
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PipelinePanel from "@/components/PipelinePanel";
import { createApiServer } from "../helpers/msw";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

const { server, state } = createApiServer();
const user = userEvent.setup();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  state.calls.length = 0;
  state.leads.length = 0;
});
afterAll(() => server.close());

const renderPanel = (leads: Lead[]) => {
  const refresh = vi.fn(async () => {});
  render(<PipelinePanel leads={leads} refresh={refresh} />);
  return { refresh };
};

const cardOf = (name: string): HTMLElement => {
  const article = screen
    .getAllByText(name)
    .map((el) => el.closest("article"))
    .find(Boolean)!;
  return article as HTMLElement;
};

describe("PipelinePanel — stage clamping", () => {
  it("a 'new' lead cannot move back: PATCH stageTo 'new' (clamped floor, no-op move)", async () => {
    const { refresh } = renderPanel([makeLead({ id: "lf-1", stage: "new" })]);

    await user.click(within(cardOf("Sharma Dental Care")).getByTitle("Move back"));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const patch = state.calls.find((c) => c.method === "PATCH")!;
    expect(patch.path).toBe("/api/leads/lf-1");
    expect(patch.body).toEqual({ stageTo: "new" }); // STAGES[Math.max(-1, 0)]
  });

  it("an advancing 'won' lead lands on 'lost' (STAGES puts lost AFTER won — pinned quirk)", async () => {
    const { refresh } = renderPanel([
      makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 }),
    ]);

    await user.click(within(cardOf("Sharma Dental Care")).getByTitle("Advance"));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(state.calls.find((c) => c.method === "PATCH")!.body).toEqual({ stageTo: "lost" });
  });
});

describe("AUDIT §7.14 — demoting a won deal leaves its deal fields attached", () => {
  it.fails(
    "§7.14 (desired): won → negotiating ALSO clears the deal via the reopen action",
    async () => {
      renderPanel([makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 })]);

      await user.click(within(cardOf("Sharma Dental Care")).getByTitle("Move back"));
      await waitFor(() => expect(state.calls.some((c) => c.method === "PATCH")).toBe(true));

      // desired: the panel follows the stage demotion with a deal-field cleanup
      const reopen = state.calls.find((c) => c.path === "/api/deal");
      expect(reopen!.body).toEqual({ id: "lf-1", action: "reopen" }); // ← FAILS TODAY: no such call is ever made
    },
  );

  it("§7.14 shadow (current): move() sends ONLY { stageTo } — dealId/dealValue travel to negotiating", async () => {
    const leads = [makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 })];
    const { refresh } = renderPanel(leads);

    await user.click(within(cardOf("Sharma Dental Care")).getByTitle("Move back"));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const patch = state.calls.find((c) => c.method === "PATCH")!;
    expect(patch.body).toEqual({ stageTo: "negotiating" }); // nothing else — no /api/deal call at all
    expect(state.calls.some((c) => c.path === "/api/deal")).toBe(false);
    // A won→negotiating→won bounce now RE-USES LF-ABC123 (deal/route.ts ?? chain) and
    // re-counts ₹14,999 in the closed-value total every time it passes through won.
  });

  it("the demoted lead's card still advertises the deal while negotiating (visible §7.14 symptom)", async () => {
    const leads = [makeLead({ id: "lf-1", stage: "won", dealId: "LF-ABC123", dealValue: 14999 })];
    const { refresh } = renderPanel(leads);

    await user.click(within(cardOf("Sharma Dental Care")).getByTitle("Move back"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());

    // MSW PATCH applied only stageTo — the deal fields are still on the lead:
    const negotiatingCard = cardOf("Sharma Dental Care");
    expect(negotiatingCard.textContent).toContain("₹14,999");
    expect(negotiatingCard.textContent).toContain("LF-ABC123");
  });
});

describe("PipelinePanel — totals", () => {
  it("sums won dealValues with en-IN grouping and counts deals", () => {
    renderPanel([
      makeLead({ id: "lf-1", stage: "won", dealValue: 14999 }),
      makeLead({ id: "lf-2", name: "Toast Cafe", stage: "won", dealValue: 29999 }),
      makeLead({ id: "lf-3", name: "Brush & Blush", stage: "new" }),
    ]);

    expect(screen.getByText(/2 deals won/)).toBeTruthy();
    expect(screen.getByText(/₹44,998/)).toBeTruthy(); // 14999 + 29999
    // §7.14 effect: a negative dealValue (§7.20) would REDUCE this total — see deal.test.ts.
  });

  it("renders all five STAGES columns with counts", () => {
    renderPanel([makeLead({ id: "lf-1", stage: "contacted" })]);
    for (const label of ["New", "Contacted", "Negotiating", "Lost"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByText("Won 🎉")).toBeTruthy();
  });
});
```

### 3.j.4 `tests/components/leads-panel.test.tsx` (complete)

Covers: table rendering, the score-breakdown split on `", "` (the UI side of §7.24), the **one-shot audit** (button replaced by the summary once `l.audit` exists; exactly one POST), **§7.11 delete-without-confirmation tombstone + shadow**, the silent delete-failure pin, and the disabled-Enrich guard.

```tsx
// tests/components/leads-panel.test.tsx
// @vitest-environment jsdom
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import LeadsPanel from "@/components/LeadsPanel";
import { createApiServer } from "../helpers/msw";
import { makeLead } from "../helpers/factories";
import type { Lead } from "@/lib/types";

const { server, state } = createApiServer();
const user = userEvent.setup();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  state.calls.length = 0;
});
afterAll(() => server.close());

const twoLeads = (): Lead[] => [
  makeLead({
    id: "lf-1",
    name: "Sharma Dental Care",
    stage: "contacted",
    scoreReason: "email found (+25), phone (+18)",
  }),
  makeLead({ id: "lf-2", name: "Brush & Blush", stage: "new", website: undefined }),
];

const renderPanel = (leads: Lead[] = twoLeads()) => {
  const refresh = vi.fn(async () => {});
  const view = render(<LeadsPanel leads={leads} refresh={refresh} gotoInbox={vi.fn()} />);
  return {
    refresh,
    rerender: (next: Lead[]) =>
      view.rerender(<LeadsPanel leads={next} refresh={refresh} gotoInbox={vi.fn()} />),
  };
};

const rowOf = (name: string): HTMLElement => screen.getByText(name).closest("tr") as HTMLElement;

describe("LeadsPanel — table rendering", () => {
  it("shows the empty state when there are no leads", () => {
    renderPanel([]);
    expect(screen.getByText("No leads yet")).toBeTruthy();
  });

  it("renders business, score pill, stage chip and the score breakdown split on ', ' (§7.24 UI side)", async () => {
    renderPanel(twoLeads());

    expect(screen.getByText("Sharma Dental Care")).toBeTruthy();
    expect(screen.getByText("Contacted")).toBeTruthy();
    expect(screen.getByText("Maps")).toBeTruthy(); // SourceChip

    // expand the row by clicking the business cell, then read the breakdown list:
    await user.click(screen.getByText("Sharma Dental Care"));
    expect(screen.getByText("Score breakdown")).toBeTruthy();
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toContain("email found (+25)");
    expect(items).toContain("phone (+18)"); // a reason containing ", " would break this split — §7.24
  });
});

describe("LeadsPanel — one-shot audit", () => {
  it("runs the audit once for a lead without one, then the button is replaced by the summary", async () => {
    const { refresh, rerender } = renderPanel();

    await user.click(screen.getByText("Sharma Dental Care")); // expand
    await user.click(screen.getByRole("button", { name: /Run audit/ }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(state.calls.filter((c) => c.path === "/api/audit")).toHaveLength(1); // exactly one POST {id}
    expect(state.calls.find((c) => c.path === "/api/audit")!.body).toEqual({ id: "lf-1" });

    // rerender with what the server now holds (audit attached) — the panel was left expanded:
    const audited = twoLeads().map((l) =>
      l.id === "lf-1"
        ? {
            ...l,
            audit: {
              ok: true,
              https: true,
              ms: 600,
              hasViewport: true,
              hasCta: true,
              score: 62,
              estLeakPerMonth: 25000,
              notes: [],
              at: "2026-08-29T06:00:00.000Z",
            },
          }
        : l,
    );
    rerender(audited);

    expect(screen.queryByRole("button", { name: /Run audit/ })).toBeNull(); // ONE-SHOT: replaced by the summary
    expect(screen.getByText(/Quality/)).toBeTruthy();
    expect(screen.getByText(/62\/100/)).toBeTruthy();
    expect(screen.getByText(/₹25,000\/mo/)).toBeTruthy(); // estLeakPerMonth.toLocaleString("en-IN")
  });

  it("a lead WITH an audit never shows the audit button", () => {
    const audited = [
      makeLead({
        id: "lf-1",
        audit: {
          ok: true,
          https: true,
          ms: 600,
          hasViewport: true,
          hasCta: true,
          score: 62,
          estLeakPerMonth: 25000,
          notes: [],
          at: "2026-08-29T06:00:00.000Z",
        },
      }),
    ];
    renderPanel(audited);
    expect(screen.queryByRole("button", { name: /Run audit/ })).toBeNull();
  });
});

describe("AUDIT §7.11 — delete has no confirmation and no failure surface", () => {
  it.fails("§7.11 (desired): deletion asks for confirmation before calling DELETE", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { refresh } = renderPanel();

    const row = rowOf("Sharma Dental Care");
    const buttons = within(row).getAllByRole("button"); // [Enrich, Chat, delete-icon]
    await user.click(buttons[buttons.length - 1]);

    expect(confirmSpy).toHaveBeenCalledTimes(1); // ← FAILS TODAY: confirm is never consulted
    expect(refresh).not.toHaveBeenCalled();
  });

  it("§7.11 shadow (current): one misclick permanently deletes the lead — no confirm, no undo", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const { refresh, rerender } = renderPanel();

    const row = rowOf("Sharma Dental Care");
    const buttons = within(row).getAllByRole("button");
    await user.click(buttons[buttons.length - 1]); // the bare Trash2 icon button

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(confirmSpy).not.toHaveBeenCalled();
    const del = state.calls.find((c) => c.method === "DELETE")!;
    expect(del.path).toBe("/api/leads/lf-1");
    // server state no longer has the lead — rerender to show the consequence:
    rerender(twoLeads().filter((l) => l.id !== "lf-1"));
    expect(screen.queryByText("Sharma Dental Care")).toBeNull();
  });

  it("§7.11 shadow: a FAILED delete is equally silent — refresh still runs, no error anywhere", async () => {
    server.use(
      http.delete("/api/leads/:id", () =>
        HttpResponse.json({ error: "disk on fire" }, { status: 500 }),
      ),
    );
    const { refresh } = renderPanel();

    const row = rowOf("Sharma Dental Care");
    await user.click(within(row).getAllByRole("button").at(-1)!);

    await waitFor(() => expect(refresh).toHaveBeenCalled()); // success and failure look identical
    expect(screen.queryByText(/disk on fire/i)).toBeNull(); // no error surface
    expect(screen.getByText("Sharma Dental Care")).toBeTruthy(); // (lead prop unchanged in this unit view)
  });
});

describe("LeadsPanel — enrich", () => {
  it("disables Enrich for a lead without a website (guard pins the affordance)", () => {
    renderPanel();
    const row = rowOf("Brush & Blush");
    const enrich = within(row).getByRole("button", { name: /Enrich/ }) as HTMLButtonElement;
    expect(enrich.disabled).toBe(true);
  });

  it("enrich posts only the lead id and refreshes (§7.11 note: its res.ok is never checked either)", async () => {
    const { refresh } = renderPanel();

    const row = rowOf("Sharma Dental Care");
    await user.click(within(row).getByRole("button", { name: /Enrich/ }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(state.calls.find((c) => c.path === "/api/enrich")!.body).toEqual({ id: "lf-1" });
  });
});
```

### 3.j.5 `tests/components/page.test.tsx` (complete)

Covers the shell: initial load over MSW, tab switching, the `gotoInbox` deep-link, the leads-count badge, and the **§7.12 dead-class pin** on the active tab (`bg-indigo-soft` does not exist in the Tailwind theme — `bg-accent-soft` does — while `bg-indigo-50` does the real work).

```tsx
// tests/components/page.test.tsx
// @vitest-environment jsdom
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Home from "@/app/page";
import { createApiServer } from "../helpers/msw";
import { makeLead } from "../helpers/factories";

const { server, state } = createApiServer();
const user = userEvent.setup();

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  Element.prototype.scrollIntoView = vi.fn(); // the Inbox tab mounts InboxPanel
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  state.calls.length = 0;
});
afterAll(() => server.close());

const boot = () => render(<Home />); // Home fetches /api/leads itself over MSW

const seedTwo = () => {
  state.leads.push(
    makeLead({ id: "lf-1", name: "Sharma Dental Care", stage: "contacted" }),
    makeLead({ id: "lf-2", name: "Brush & Blush", stage: "new", website: undefined }),
  );
};

describe("page.tsx — shell and tab switching", () => {
  it("loads leads on mount and defaults to the Radar tab", async () => {
    seedTwo();
    boot();

    expect(await screen.findByText("Radar is idle")).toBeTruthy(); // Radar panel mounted…
    expect(screen.getByText("2")).toBeTruthy(); // …and the Leads badge already counted 2
  });

  it("switches between all five panels", async () => {
    seedTwo();
    boot();
    await screen.findByText("Radar is idle");

    await user.click(screen.getByRole("button", { name: /Leads/ }));
    expect(await screen.findByText("Sharma Dental Care")).toBeTruthy(); // LeadsPanel table

    await user.click(screen.getByRole("button", { name: /Outreach/ }));
    expect(await screen.findByText("Pick a lead & channel")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Inbox/ }));
    expect(await screen.findByText(/Paste prospect/)).toBeTruthy(); // InboxPanel, chat empty

    await user.click(screen.getByRole("button", { name: /Pipeline/ }));
    expect(await screen.findByText(/0 deals won/)).toBeTruthy();
  });

  it("§7.12: the active tab carries the dead 'bg-indigo-soft' class alongside the working 'bg-indigo-50'", async () => {
    seedTwo();
    boot();
    await screen.findByText("Radar is idle");

    const leadsTab = screen.getByRole("button", { name: /Leads/ });
    await user.click(leadsTab);

    expect(leadsTab.className).toContain("bg-indigo-50"); // the class that actually renders
    expect(leadsTab.className).toContain("bg-indigo-soft"); // dead: the theme token is bg-accent-soft.
    // Post-fix action: change the second assertion to toContain("bg-accent-soft").
    expect(leadsTab.className).toContain("font-semibold");
  });

  it("gotoInbox: the Chat button on a lead row deep-links into the inbox with that conversation", async () => {
    seedTwo();
    boot();
    await screen.findByText("Radar is idle");

    await user.click(screen.getByRole("button", { name: /Leads/ }));
    const row = screen.getByText("Sharma Dental Care").closest("tr")!;
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Chat" }));

    // Inbox tab is now active with the lead focused (focusId → InboxPanel selection):
    expect(await screen.findByText(/Paste prospect/)).toBeTruthy();
    expect(screen.getAllByText("Sharma Dental Care").length).toBeGreaterThan(0); // header + sidebar
  });
});
```

---

## 4) MSW handlers module — `tests/helpers/msw.ts` (complete)

One stateful fake backend shared by every component test: a mutable `state` (leads, hunt candidates, captured calls) the tests seed and assert against, handlers mirroring the real routes' response shapes, and `onUnhandledRequest: "error"` so any component fetch outside the graph fails loudly. Error injection uses `server.use(http.post(...))` overrides per test — the base handlers stay happy-path.

```ts
/**
 * tests/helpers/msw.ts
 * Stateful MSW graph for the component tests. Handlers mirror the real route
 * shapes (§3) so panels can be exercised end-to-end in jsdom with zero network.
 * Relative component fetches ("/api/leads") resolve against the jsdom location
 * and match these path handlers.
 */
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Candidate, Lead } from "@/lib/types";

export interface CapturedCall {
  method: string;
  path: string;
  body?: unknown;
}

export function makeCandidate(over: Partial<Candidate> = {}): Candidate {
  return {
    id: "osm-node-501",
    name: "Sharma Dental Care",
    category: "dentist",
    city: "Pune",
    source: "maps",
    ...over,
  };
}

const AUDIT_FIXTURE = {
  ok: true,
  https: true,
  ms: 600,
  hasViewport: true,
  hasCta: true,
  score: 62,
  estLeakPerMonth: 25000,
  notes: [] as string[],
  at: "2026-08-29T06:00:00.000Z",
};

export function createApiServer() {
  const state = {
    leads: [] as Lead[],
    huntCandidates: [] as Candidate[],
    calls: [] as CapturedCall[],
  };

  const freshLead = (name: string, source: Lead["source"]): Lead => ({
    id: `lf-msw-${state.leads.length + 1}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    source,
    score: 0,
    stage: "new",
    chat: [],
    createdAt: new Date().toISOString(),
  });

  const server = setupServer(
    http.get("/api/leads", () => HttpResponse.json({ leads: state.leads })),

    http.post("/api/leads", async ({ request }) => {
      const body = (await request.json()) as { candidates?: Candidate[] } & Partial<Lead>;
      state.calls.push({ method: "POST", path: "/api/leads", body });
      if (Array.isArray(body.candidates)) {
        const added = body.candidates.map((c) => {
          const lead = freshLead(c.name, (c.source as Lead["source"]) ?? "manual");
          if (c.phone) lead.phone = c.phone;
          if (c.email) lead.email = c.email;
          if (c.website) lead.website = c.website;
          return lead;
        });
        state.leads = [...state.leads, ...added];
        return HttpResponse.json({ added: added.length, leads: state.leads });
      }
      const lead = freshLead(body.name ?? "Untitled", "manual");
      state.leads = [...state.leads, lead];
      return HttpResponse.json({ lead, leads: state.leads });
    }),

    http.post("/api/hunt", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.calls.push({ method: "POST", path: "/api/hunt", body });
      return HttpResponse.json({ candidates: state.huntCandidates });
    }),

    http.patch("/api/leads/:id", async ({ request, params }) => {
      const body = (await request.json()) as Partial<Lead> & { stageTo?: Lead["stage"] };
      const { id } = params as { id: string };
      state.calls.push({ method: "PATCH", path: `/api/leads/${id}`, body });
      const i = state.leads.findIndex((l) => l.id === id);
      if (i < 0) return HttpResponse.json({ error: "lead not found" }, { status: 404 });
      const next: Lead = { ...state.leads[i] };
      if (body.stageTo) next.stage = body.stageTo;
      for (const [k, v] of Object.entries(body)) {
        if (k === "stageTo" || v === undefined) continue;
        (next as unknown as Record<string, unknown>)[k] = v;
      }
      state.leads[i] = next;
      return HttpResponse.json({ lead: next });
    }),

    http.delete("/api/leads/:id", ({ params }) => {
      const { id } = params as { id: string };
      state.calls.push({ method: "DELETE", path: `/api/leads/${id}` });
      state.leads = state.leads.filter((l) => l.id !== id);
      return HttpResponse.json({ ok: true, leads: state.leads });
    }),

    http.post("/api/chat", async ({ request }) => {
      const body = (await request.json()) as { id: string; message: string };
      state.calls.push({ method: "POST", path: "/api/chat", body });
      const lead = state.leads.find((l) => l.id === body.id);
      const now = new Date().toISOString();
      const reply = "DealLock: let's talk numbers.";
      if (lead) {
        lead.chat = [
          ...lead.chat,
          { role: "user", text: body.message, at: now },
          { role: "assistant", text: reply, at: now },
        ];
      }
      return HttpResponse.json({
        reply,
        locked: false,
        stage: lead?.stage ?? "new",
        chat: lead?.chat ?? [],
      });
    }),

    http.post("/api/deal", async ({ request }) => {
      const body = (await request.json()) as { id: string; action: "lock" | "lose" | "reopen" };
      state.calls.push({ method: "POST", path: "/api/deal", body });
      const i = state.leads.findIndex((l) => l.id === body.id);
      if (i < 0) return HttpResponse.json({ error: "lead not found" }, { status: 404 });
      const lead = { ...state.leads[i] };
      if (body.action === "lock") {
        lead.stage = "won";
        lead.dealId = lead.dealId ?? "LF-MSW001";
        lead.dealValue = lead.dealValue ?? 14999;
      } else if (body.action === "lose") {
        lead.stage = "lost";
      } else {
        lead.stage = "contacted";
        lead.dealId = undefined;
        lead.dealValue = undefined;
      }
      state.leads[i] = lead;
      return HttpResponse.json({ lead });
    }),

    http.post("/api/enrich", async ({ request }) => {
      const body = (await request.json()) as { id: string };
      state.calls.push({ method: "POST", path: "/api/enrich", body });
      const lead = state.leads.find((l) => l.id === body.id);
      if (!lead) return HttpResponse.json({ error: "lead not found" }, { status: 404 });
      return HttpResponse.json({ lead, found: null });
    }),

    http.post("/api/audit", async ({ request }) => {
      const body = (await request.json()) as { id: string };
      state.calls.push({ method: "POST", path: "/api/audit", body });
      const i = state.leads.findIndex((l) => l.id === body.id);
      if (i < 0) return HttpResponse.json({ error: "lead not found" }, { status: 404 });
      const lead = { ...state.leads[i], audit: { ...AUDIT_FIXTURE } };
      state.leads[i] = lead;
      return HttpResponse.json({ lead, audit: lead.audit });
    }),

    http.post("/api/outreach/send", async ({ request }) => {
      const body = (await request.json()) as { to?: string };
      state.calls.push({ method: "POST", path: "/api/outreach/send", body });
      return HttpResponse.json({
        ok: true,
        messageId: "<msw@test.local>",
        to: body.to ?? "care@sharmadental.in",
      });
    }),
  );

  return { server, state };
}
```

---

## 5) Coverage map, pin registry, and CI

### 5.1 Coverage map (Part-2 surfaces)

| File                           | Tested surfaces                                                                                                                                                                                                                                   | Notes                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `src/lib/store.ts`             | read/write/seed round-trip, corrupted-file reset (4 corruption shapes), data-dir creation, pretty-print format, uid uniqueness                                                                                                                    | via `store.test.ts` + every route test's persistence assertions |
| `api/leads/route.ts`           | GET verbatim/empty, bulk add + exact dedupe key (+ website/phone sharp edge, Untitled quirk), manual create (forced source, 400s), O(n²) fs-op pin, §5.3 two-POST race                                                                            | race is deterministic via `race2`                               |
| `api/leads/[id]/route.ts`      | appendChat, field loop (recalc list, same-value, unknown key, null overwrite), §7.13 identity+audit tombstone/shadow, stageTo, DELETE + idempotence, 404, §5.3 PATCH-clobber race                                                                 | clobber scripted with fs gates                                  |
| `api/hunt/route.ts`            | all 5 validation 400s (no fan-out), limit clamp bounds via `out center`, §7.16 NaN tombstone/shadow, §7.21 fallback + note + silent-empty variant, plain-shape hit, search/crawl happy paths, 5× 502 propagation, malformed-JSON 502, maxDuration | engines fully mocked (Part 1 helpers)                           |
| `api/chat/route.ts`            | append + trim, advance ordering (4 cases incl. never-regress), §7.2 lost→won tombstone/shadow, LF- dealId format, env starter + default, empty-message 400, 404, §7.19 unhandled rejection                                                        | Gemini forced off via empty `GEMINI_API_KEY`                    |
| `api/deal/route.ts`            | lock (default/env/price/existing-id), lose keeps fields, reopen clears + removes keys, §7.20 negative/absurd price tombstone/shadow, unknown-action reopen fallthrough, 404                                                                       |                                                                 |
| `api/outreach/send/route.ts`   | 501 without SMTP (+ no transport built), §6.2 open-relay tombstone/shadow, lead-email fallback incl. `to: ""`, transport config (port/secure/auth), payload/from, success shape, 2× 400, 502                                                      | nodemailer mocked via `vi.hoisted`                              |
| `api/enrich/route.ts`          | 404, WhatsApp promotion (positive/negative/already-set), re-score + `found` contract, persistence                                                                                                                                                 | route-level regex pinned (§4.2)                                 |
| `api/audit/route.ts`           | 404, attach + re-score (slow / dead site), persistence, fake-`Date` latency                                                                                                                                                                       |                                                                 |
| `api/health/route.ts`          | shape + fresh ts                                                                                                                                                                                                                                  |                                                                 |
| `components/RadarPanel.tsx`    | hunt flow end-to-end, error banner, §7.11 manual/bulk tombstones + shadows                                                                                                                                                                        | MSW                                                             |
| `components/InboxPanel.tsx`    | §7.10 optimistic mutation (gated), rollback-absent tombstone + silent-erasure shadow, confetti + contract modal, decide("lock"), won-header state, §7.1 badge                                                                                     | scrollIntoView polyfilled                                       |
| `components/PipelinePanel.tsx` | stage clamping floor + won→lost quirk, §7.14 tombstone + shadows, en-IN totals, column render                                                                                                                                                     |                                                                 |
| `components/LeadsPanel.tsx`    | table + §7.24 split, one-shot audit, §7.11 delete tombstone + silent-failure shadow, enrich guard/call                                                                                                                                            |                                                                 |
| `app/page.tsx`                 | mount load, 5-tab switching, gotoInbox deep link, badge count, §7.12 dead class                                                                                                                                                                   |                                                                 |
| `components/ui.tsx`            | exercised transitively by every component test (chips, pills, `fireConfetti`, `Empty`)                                                                                                                                                            | direct unit tests unnecessary at this size                      |

### 5.2 Part-2 known-bug pin registry (what flips when the P0/P1 fixes land)

| Audit ref | Bug                                                                         | Test location                                                           | Current pin                                                                                     | Post-fix action                                                                                                                                                                          |
| --------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §5.3      | lost append / PATCH clobber / silent corruption reset                       | `leads.test.ts`, `leads-id.test.ts`, `store.test.ts`                    | races pinned as current; corruption reset pinned as current                                     | Add a store lock/atomic rename → races become impossible: restructure to assert serialization (keep tests, they then document the fix); corruption must surface an error instead of `[]` |
| §6.1      | no auth on any route                                                        | `hardening.test.ts`                                                     | `it.fails` (401 desired) + shadows pin 200/destroyed                                            | Token check lands → tombstones go green → delete the two shadows                                                                                                                         |
| §6.2      | open relay via `to`                                                         | `outreach-send.test.ts`                                                 | `it.fails` + shadow pins verbatim `to`                                                          | Allowlist `to` → tombstone green → delete shadow                                                                                                                                         |
| §6.3      | SSRF in crawl/enrich/audit                                                  | `hardening.test.ts`                                                     | `it.fails` (400/no-fetch desired) + shadows pin internal fetch + content reflection + ms oracle | Host allowlist → flip; keep the read-primitive assertions as the new negative tests                                                                                                      |
| §6.4      | Overpass QL injection                                                       | `hardening.test.ts` (route level), Part 1 `hunt.test.ts` (engine level) | raw payload reaches the QL, pinned at both layers                                               | Reject/escape `"` → both tombstone-style assertions flip (instructions inline)                                                                                                           |
| §7.1      | badge keyed to `NEXT_PUBLIC_GEMINI`                                         | `inbox-panel.test.tsx`                                                  | both env states pinned                                                                          | Reconcile variable names → update the stub in the hiding test                                                                                                                            |
| §7.2      | lost → won via `indexOf("lost") === -1`                                     | `chat.test.ts`                                                          | `it.fails` + shadow pins stage/dealId/dealValue                                                 | Special-case `lost` → tombstone green → delete shadow                                                                                                                                    |
| §7.10     | optimistic bubble, no rollback, silent erasure                              | `inbox-panel.test.tsx`                                                  | `it.fails` (error+rollback desired) + shadows pin phantom bubble + silent erasure               | Add catch + rollback → tombstone green → delete shadows                                                                                                                                  |
| §7.11     | `res.ok` ignored on manual/bulk add, enrich, delete; no delete confirmation | `radar-panel.test.tsx`, `leads-panel.test.tsx`                          | `it.fails` × 3 + shadows pin silent success/failure                                             | Check `res.ok` + surface errors; add `confirm()` → tombstones green → delete shadows                                                                                                     |
| §7.12     | dead `bg-indigo-soft` class                                                 | `page.test.tsx`                                                         | dead class pinned present                                                                       | Use `bg-accent-soft` → flip assertion (inline instruction)                                                                                                                               |
| §7.13     | PATCH overwrites id/audit/score                                             | `leads-id.test.ts`                                                      | `it.fails` + shadows (rename works; fabricated audit stored, score stale)                       | Field allowlist → tombstone green → delete shadows                                                                                                                                       |
| §7.14     | won→demoted keeps deal fields; re-mint on re-lock                           | `pipeline-panel.test.tsx`, `deal.test.ts`                               | shadow pins `{ stageTo }`-only PATCH and surviving deal on the card                             | Emit reopen on demotion → tombstone green → delete shadows                                                                                                                               |
| §7.16     | `limit` reaches Overpass as NaN                                             | `hunt.test.ts`                                                          | `it.fails` + shadow pins `out center NaN;`                                                      | `Number.isFinite` guard → tombstone green → delete shadow                                                                                                                                |
| §7.19     | inconsistent error handling                                                 | `chat.test.ts` (unhandled rejection), `hunt.test.ts` (catch-all 502)    | both pinned                                                                                     | Add per-route try/catch → replace the rejection test with a 500-shape test                                                                                                               |
| §7.20     | any price accepted                                                          | `deal.test.ts`                                                          | `it.fails` + shadow pins −100 and 1e12                                                          | Validate price → tombstone green → delete shadow                                                                                                                                         |
| §7.21     | fallback/note payload the UI never reads                                    | `hunt.test.ts`                                                          | route-level shape pinned (producer side)                                                        | Render the note in RadarPanel → add a component assertion                                                                                                                                |
| §7.24     | scoreReason comma round-trip                                                | `leads-panel.test.tsx` (UI split), Part 1 `score.test.ts` (invariant)   | split-on-`, ` behavior pinned                                                                   | Structural `string[]` fix → update both pins together                                                                                                                                    |

### 5.3 CI addition (extends the Part-1 workflow)

Part 1 created `.github/workflows/tests.yml` with an `engines` job. Part 2 adds a second job in the same file — the component environment needs jsdom, which `npm ci` installs from the devDependencies added in §3.j.0. (A single `npm run test:coverage` run would also cover everything now that the config's `include` is widened; the split keeps the fast engine job green independently of jsdom/MSW flakiness.)

```yaml
# .github/workflows/tests.yml  (second job — appended alongside `engines`)
routes-and-components:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4
      with:
        node-version: 22
        cache: npm
    - run: npm ci
    - run: npx vitest run tests/routes tests/security
    - run: npx vitest run tests/components
```

Windows/local developer notes: the route/security suites create their temp DBs under `os.tmpdir()` and always `chdir` back before deletion (§2.2), so parallel vitest workers never collide; the component suites are stateless beyond the MSW graph. Full run:

```bash
cd C:\Users\AUSU\leadforge
npm i -D jsdom @testing-library/react @testing-library/dom @testing-library/user-event @testing-library/jest-dom msw
npm test                        # everything: engines (Part 1) + routes/security/components (Part 2)
npx vitest run tests/routes     # route handlers only
npx vitest run tests/security   # store integrity + P0 tombstones
npx vitest run tests/components # RTL suite (jsdom)
npm run test:coverage           # widened config: engines + store + api + components
```

Design rules carried over from Part 1 and extended here: never touch the network or the developer's real `data/db.json` (temp cwd + module reset is mandatory before importing any route); never quote secret values (SMTP placeholders only); pin every audited bug either as current behavior with an inline flip instruction or as `it.fails` with a shadow — so the audit's P0/P1 roadmap can land with the suite turning green, not red.

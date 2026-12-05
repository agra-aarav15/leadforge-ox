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

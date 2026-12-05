// src/lib/store.ts
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Lead } from "./types";

const DATA_DIR = path.join(process.cwd(), "data");
const DB = path.join(DATA_DIR, "db.json");

export interface Db {
  leads: Lead[];
}

/* ── single-writer serialization ─────────────────────────────────────────── */

// All mutations flow through one promise chain: read → mutate → write completes
// before the next begins. This closes the read-modify-write interleavings of the
// old code (lost appends, PATCH clobbers — audit §5.3) within the process.
let tail: Promise<unknown> = Promise.resolve();

export function withDbLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/* ── validation & quarantine ─────────────────────────────────────────────── */

function isValidDb(v: unknown): v is Db {
  return typeof v === "object" && v !== null && Array.isArray((v as Db).leads);
}

async function quarantine(reason: string): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = `${DB}.corrupt-${stamp}`;
  try {
    await fs.rename(DB, dest);
    console.error(
      `[store] Database was ${reason}; quarantined to ${dest}. A fresh database starts now — ` +
        `restore leads by inspecting the quarantined file (scripts/migrate-db.mjs can validate a repaired copy).`,
    );
  } catch (e) {
    console.error(`[store] CRITICAL: database ${reason} and quarantine also failed:`, e);
  }
}

/* ── core read/write ─────────────────────────────────────────────────────── */

export async function readDb(): Promise<Db> {
  let raw: string;
  try {
    raw = await fs.readFile(DB, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { leads: [] }; // first run
    await quarantine("unreadable");
    return { leads: [] };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isValidDb(parsed)) return parsed;
    await quarantine("corrupt (leads is not an array)");
  } catch {
    // A truncated/failed write used to SILENTLY RESET the DB to empty (audit §5.3);
    // now the broken file is preserved and the operator is told.
    await quarantine("corrupt (unparseable JSON)");
  }
  return { leads: [] };
}

export async function writeDb(db: Db): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${DB}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  const handle = await fs.open(tmp, "w");
  try {
    await handle.writeFile(JSON.stringify(db, null, 2), "utf-8");
    await handle.sync(); // flush to disk before the rename makes it visible
  } finally {
    await handle.close();
  }
  // Atomic publish. On Windows, rename-over-existing can transiently fail with
  // EPERM/EBUSY (AV scanners, indexers) — retry briefly before giving up.
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, DB);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === "EPERM" || code === "EBUSY") && attempt < 4) {
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
        continue;
      }
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}

/** Read → mutate → atomic write, all inside the single-writer lock. */
export async function updateDb<T>(fn: (db: Db) => T | Promise<T>): Promise<T> {
  return withDbLock(async () => {
    const db = await readDb();
    const result = await fn(db);
    await writeDb(db);
    return result;
  });
}

/* ── convenience API (unchanged signatures — all callers keep working) ───── */

export async function listLeads(): Promise<Lead[]> {
  return (await readDb()).leads;
}

export async function getLead(id: string): Promise<Lead | undefined> {
  return (await readDb()).leads.find((l) => l.id === id);
}

export async function saveLead(lead: Lead): Promise<void> {
  await updateDb((db) => {
    const i = db.leads.findIndex((l) => l.id === lead.id);
    if (i >= 0) db.leads[i] = lead;
    else db.leads.unshift(lead);
  });
}

export function uid(prefix = "lf"): string {
  // crypto randomness instead of Math.random for the id tail (uniqueness under concurrency).
  // Phase 3 moves this to src/lib/ids.ts; callers keep working until then.
  return `${prefix}-${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
}

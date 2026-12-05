// scripts/migrate-db.mjs
//
// Validates, backs up and normalizes data/db.json. Run with:
//   node scripts/migrate-db.mjs            # validate + normalize + write back
//   node scripts/migrate-db.mjs --check    # validate only, exit 1 on problems, no writes
//
// Steps:
//   1. Exit 0 with a notice if data/db.json does not exist (fresh install).
//   2. Back up to data/backups/db-backup-<timestamp>.json (skipped in --check).
//   3. Parse; on failure print the error and exit 1 (never quarantine here — the
//      operator inspects; store.ts quarantine handles runtime corruption).
//   4. Normalize each lead:
//        - id: generate lf-<base36 time><hex> if missing/empty
//        - name: coerce to non-empty string (drop the lead and report if impossible)
//        - stage: must be one of the five stages, else "new"
//        - chat: must be an array; entries get role/text normalized and `at` filled
//        - score: must be a finite number, else 0 (reported for re-scoring)
//        - scoreReason: string → left as string in v1; run again after Phase 3,
//          where the script ALSO converts it to string[] (step gated on --reasons)
//   5. Write back pretty-printed via temp file + rename (same atomicity as store.ts).

import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

const checkOnly = process.argv.includes("--check");
const reasonsToo = process.argv.includes("--reasons"); // Phase 3 enables the array conversion
const DB = path.join(process.cwd(), "data", "db.json");
const STAGES = ["new", "contacted", "negotiating", "won", "lost"];

const newId = () => `lf-${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

let raw;
try {
  raw = await fs.readFile(DB, "utf-8");
} catch (err) {
  if (err.code === "ENOENT") {
    console.log("[migrate] no data/db.json — nothing to migrate (fresh install).");
    process.exit(0);
  }
  console.error(`[migrate] cannot read ${DB}:`, err.message);
  process.exit(1);
}

let db;
try {
  db = JSON.parse(raw);
} catch (e) {
  console.error(
    `[migrate] ${DB} is not valid JSON (${e.message}). Inspect it manually; ` +
      `the runtime store will quarantine it on next boot.`,
  );
  process.exit(1);
}
if (!db || !Array.isArray(db.leads)) {
  console.error("[migrate] db.json does not have a `leads` array — not a LeadForge database.");
  process.exit(1);
}

const fixes = [];
const kept = [];
for (const l of db.leads) {
  if (!l || typeof l !== "object") {
    fixes.push("dropped a non-object entry");
    continue;
  }
  if (!l.id) {
    l.id = newId();
    fixes.push(`generated id for "${String(l.name).slice(0, 40)}"`);
  }
  if (typeof l.name !== "string" || !l.name.trim()) {
    fixes.push("dropped a lead with no name");
    continue;
  }
  if (!STAGES.includes(l.stage)) {
    l.stage = "new";
    fixes.push(`stage reset to "new" for ${l.id}`);
  }
  if (!Array.isArray(l.chat)) {
    fixes.push(`chat normalized to [] for ${l.id}`);
    l.chat = [];
  } else {
    l.chat = l.chat
      .filter(
        (m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string",
      )
      .map((m) => ({
        role: m.role,
        text: m.text.slice(0, 4000),
        at: m.at ?? new Date().toISOString(),
      }));
  }
  if (typeof l.score !== "number" || !Number.isFinite(l.score)) {
    l.score = 0;
    fixes.push(`score reset to 0 for ${l.id} (re-run Enrich/Audit or re-add to re-score)`);
  }
  if (reasonsToo && typeof l.scoreReason === "string") {
    l.scoreReason = l.scoreReason.split(", ").filter(Boolean);
    fixes.push(`scoreReason string → array for ${l.id}`);
  }
  if (typeof l.createdAt !== "string") {
    l.createdAt = new Date().toISOString();
    fixes.push(`createdAt filled for ${l.id}`);
  }
  kept.push(l);
}

console.log(
  `[migrate] leads: ${db.leads.length} read, ${kept.length} kept, ${db.leads.length - kept.length} dropped`,
);
if (fixes.length) console.log(`[migrate] fixes:\n  - ${fixes.join("\n  - ")}`);
else console.log("[migrate] no fixes needed");

if (checkOnly) {
  console.log("[migrate] --check: no writes performed");
  process.exit(fixes.length ? 1 : 0);
}

const backupDir = path.join(process.cwd(), "data", "backups");
await fs.mkdir(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
await fs.writeFile(path.join(backupDir, `db-backup-${stamp}.json`), raw, "utf-8");
console.log(`[migrate] backup written to data/backups/db-backup-${stamp}.json`);

const out = JSON.stringify({ leads: kept }, null, 2);
const tmp = `${DB}.tmp-migrate-${process.pid}`;
await fs.writeFile(tmp, out, "utf-8");
await fs.rename(tmp, DB);
console.log("[migrate] db.json rewritten atomically. Done.");

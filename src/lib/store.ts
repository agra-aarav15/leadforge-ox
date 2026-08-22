import { promises as fs } from "node:fs";
import path from "node:path";
import type { Lead } from "./types";

const DB = path.join(process.cwd(), "data", "db.json");

interface Db {
  leads: Lead[];
}

export async function readDb(): Promise<Db> {
  try {
    const raw = await fs.readFile(DB, "utf-8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.leads)) return parsed as Db;
  } catch {
    /* first run */
  }
  return { leads: [] };
}

export async function writeDb(db: Db): Promise<void> {
  await fs.mkdir(path.dirname(DB), { recursive: true });
  await fs.writeFile(DB, JSON.stringify(db, null, 2), "utf-8");
}

export async function listLeads(): Promise<Lead[]> {
  return (await readDb()).leads;
}

export async function getLead(id: string): Promise<Lead | undefined> {
  return (await readDb()).leads.find((l) => l.id === id);
}

export async function saveLead(lead: Lead): Promise<void> {
  const db = await readDb();
  const i = db.leads.findIndex((l) => l.id === lead.id);
  if (i >= 0) db.leads[i] = lead;
  else db.leads.unshift(lead);
  await writeDb(db);
}

export function uid(prefix = "lf"): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

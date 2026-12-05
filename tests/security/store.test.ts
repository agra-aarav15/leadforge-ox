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
    await h.seed([]); // creates data/ + db.json; the spec test wrote into a directory nothing created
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

import { NextResponse } from "next/server";
import { computeScore } from "@/lib/engines/score";
import { getLead, readDb, writeDb } from "@/lib/store";
import type { Lead, Stage } from "@/lib/types";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const lead = await getLead(id);
  if (!lead) return NextResponse.json({ error: "lead not found" }, { status: 404 });

  const patch = (await req.json()) as Partial<Lead> & {
    appendChat?: Lead["chat"];
    stageTo?: Stage;
  };

  if (patch.appendChat?.length) lead.chat.push(...patch.appendChat);
  delete patch.appendChat;

  let recalc = false;
  for (const [k, v] of Object.entries(patch)) {
    if (k === "stageTo") continue;
    if (v !== undefined && k in lead && (lead as unknown as Record<string, unknown>)[k] !== v) {
      (lead as unknown as Record<string, unknown>)[k] = v;
      if (["email", "phone", "whatsapp", "website", "instagram", "facebook"].includes(k))
        recalc = true;
    }
  }
  if (patch.stageTo) lead.stage = patch.stageTo;
  if (recalc) {
    const s = computeScore(lead);
    lead.score = s.score;
    lead.scoreReason = s.reason.join(", ");
  }

  const db = await readDb();
  const i = db.leads.findIndex((l) => l.id === id);
  if (i >= 0) db.leads[i] = lead;
  await writeDb(db);
  return NextResponse.json({ lead });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await readDb();
  db.leads = db.leads.filter((l) => l.id !== id);
  await writeDb(db);
  return NextResponse.json({ ok: true, leads: db.leads });
}

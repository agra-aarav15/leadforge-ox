import { NextResponse } from "next/server";
import { auditSite } from "@/lib/engines/audit";
import { computeScore } from "@/lib/engines/score";
import { getLead, saveLead } from "@/lib/store";

export const maxDuration = 60;

export async function POST(req: Request) {
  const { id } = (await req.json()) as { id: string };
  const lead = await getLead(id);
  if (!lead) return NextResponse.json({ error: "lead not found" }, { status: 404 });

  lead.audit = await auditSite(lead);
  const s = computeScore(lead);
  lead.score = s.score;
  lead.scoreReason = s.reason.join(", ");
  await saveLead(lead);

  return NextResponse.json({ lead, audit: lead.audit });
}

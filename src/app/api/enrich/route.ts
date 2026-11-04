import { NextResponse } from "next/server";
import { enrich } from "@/lib/engines/enrich";
import { computeScore } from "@/lib/engines/score";
import { getLead, saveLead } from "@/lib/store";

export const maxDuration = 60;

export async function POST(req: Request) {
  const { id } = (await req.json()) as { id: string };
  const lead = await getLead(id);
  if (!lead) return NextResponse.json({ error: "lead not found" }, { status: 404 });

  const patch = await enrich(lead);
  Object.assign(lead, patch);
  if (
    !lead.whatsapp &&
    lead.phone &&
    /^\+?9[1-8]?[6-9]\d{9}$/.test(lead.phone.replace(/[\s-]/g, ""))
  )
    lead.whatsapp = lead.phone.replace(/\D/g, "");
  const s = computeScore(lead);
  lead.score = s.score;
  lead.scoreReason = s.reason.join(", ");
  await saveLead(lead);

  return NextResponse.json({
    lead,
    found: Object.keys(patch).length ? patch : null,
  });
}

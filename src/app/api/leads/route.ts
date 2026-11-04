import { NextResponse } from "next/server";
import { computeScore } from "@/lib/engines/score";
import { listLeads, saveLead, uid } from "@/lib/store";
import type { Lead, Source } from "@/lib/types";

export async function GET() {
  const leads = await listLeads();
  return NextResponse.json({ leads });
}

export async function POST(req: Request) {
  const body = (await req.json()) as Partial<Lead> & {
    candidates?: Array<Record<string, unknown>>;
  };

  // bulk add from Radar candidates
  if (Array.isArray(body.candidates)) {
    const existing = new Set(
      (await listLeads()).map((l) => `${l.name}|${l.phone ?? l.website ?? ""}`),
    );
    const added: Lead[] = [];
    for (const c of body.candidates) {
      const name = String(c.name ?? "Untitled").trim();
      const key = `${name}|${(c.phone as string) ?? (c.website as string) ?? ""}`;
      if (!name || existing.has(key)) continue;
      existing.add(key);
      const partial = {
        name,
        category: c.category as string | undefined,
        city: c.city as string | undefined,
        address: c.address as string | undefined,
        phone: c.phone as string | undefined,
        whatsapp: c.whatsapp as string | undefined,
        email: c.email as string | undefined,
        website: c.website as string | undefined,
        instagram: c.instagram as string | undefined,
        facebook: c.facebook as string | undefined,
        source: (c.source as Source) ?? "manual",
      };
      const { score, reason } = computeScore(partial);
      added.push({
        id: uid(),
        ...partial,
        score,
        scoreReason: reason.join(", "),
        stage: "new",
        chat: [],
        createdAt: new Date().toISOString(),
      });
    }
    for (const l of added) await saveLead(l);
    return NextResponse.json({ added: added.length, leads: await listLeads() });
  }

  // single manual lead
  if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
  const partial = {
    name: body.name.trim(),
    category: body.category,
    city: body.city,
    address: body.address,
    phone: body.phone,
    whatsapp: body.whatsapp,
    email: body.email,
    website: body.website,
    instagram: body.instagram,
    facebook: body.facebook,
    source: "manual" as Source,
  };
  const { score, reason } = computeScore(partial);
  const lead: Lead = {
    id: uid(),
    ...partial,
    score,
    scoreReason: reason.join(", "),
    stage: "new",
    chat: [],
    createdAt: new Date().toISOString(),
  };
  await saveLead(lead);
  return NextResponse.json({ lead, leads: await listLeads() });
}

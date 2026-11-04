import { NextResponse } from "next/server";
import { getLead, saveLead } from "@/lib/store";

export async function POST(req: Request) {
  const { id, action, price } = (await req.json()) as {
    id: string;
    action: "lock" | "lose" | "reopen";
    price?: number;
  };
  const lead = await getLead(id);
  if (!lead) return NextResponse.json({ error: "lead not found" }, { status: 404 });

  if (action === "lock") {
    lead.stage = "won";
    lead.dealId = lead.dealId ?? `LF-${Date.now().toString(36).toUpperCase().slice(-6)}`;
    lead.dealValue =
      price ??
      lead.dealValue ??
      Number(process.env.LEADFORGE_PRICE_STARTER?.replace(/,/g, "") ?? 14999);
  } else if (action === "lose") {
    lead.stage = "lost";
  } else {
    lead.stage = "contacted";
    lead.dealId = undefined;
    lead.dealValue = undefined;
  }
  await saveLead(lead);
  return NextResponse.json({ lead });
}

import { NextResponse } from "next/server";
import { negotiate } from "@/lib/engines/negotiator";
import { getLead, saveLead } from "@/lib/store";
import type { ChatMessage } from "@/lib/types";

export const maxDuration = 60;

export async function POST(req: Request) {
  const { id, message } = (await req.json()) as { id: string; message: string };
  if (!message?.trim()) return NextResponse.json({ error: "empty message" }, { status: 400 });

  const lead = await getLead(id);
  if (!lead) return NextResponse.json({ error: "lead not found" }, { status: 404 });

  const userMsg: ChatMessage = { role: "user", text: message.trim(), at: new Date().toISOString() };
  const result = await negotiate(lead, message.trim(), lead.chat);

  const botMsg: ChatMessage = {
    role: "assistant",
    text: result.reply,
    at: new Date().toISOString(),
  };
  lead.chat.push(userMsg, botMsg);

  // auto-advance stage as negotiation progresses (never regress)
  const order = ["new", "contacted", "negotiating", "won"] as const;
  if (
    order.indexOf(result.stage as (typeof order)[number]) >
    order.indexOf(lead.stage as (typeof order)[number])
  ) {
    lead.stage = result.stage;
  }
  if (result.locked) {
    lead.dealId = `LF-${Date.now().toString(36).toUpperCase().slice(-6)}`;
    lead.dealValue = result.dealValue;
  }
  await saveLead(lead);

  return NextResponse.json({
    reply: result.reply,
    locked: result.locked,
    dealId: lead.dealId,
    dealValue: lead.dealValue,
    stage: lead.stage,
    chat: lead.chat,
  });
}

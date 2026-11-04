import type { ChatMessage, Lead, Stage } from "../types";

/**
 * DealLock™ closer engine.
 * Rule-based multi-turn sales negotiation by default; upgrades to Gemini
 * automatically when GEMINI_API_KEY is set.
 */

const cur = () => process.env.LEADFORGE_CURRENCY || "₹";
const pStarter = () => process.env.LEADFORGE_PRICE_STARTER || "14,999";
const pPro = () => process.env.LEADFORGE_PRICE_PRO || "29,999";
const demo = () => process.env.LEADFORGE_DEMO_URL || "https://demo.example.com";

export interface NegotiatorResult {
  reply: string;
  stage: Stage;
  locked: boolean;
  dealValue?: number;
}

function ctx(lead: Lead): string {
  const bits = [lead.name];
  if (lead.category) bits.push(lead.category);
  if (lead.city) bits.push(lead.city);
  if (lead.rating) bits.push(`${lead.rating}★`);
  if (!lead.website) bits.push("has NO website");
  else if (lead.audit?.score) bits.push(`website scores ${lead.audit.score}/100`);
  if (lead.audit?.estLeakPerMonth)
    bits.push(`losing ~${cur()}${lead.audit.estLeakPerMonth}/month to the gap`);
  return bits.join(" · ");
}

function detect(msg: string, re: RegExp): boolean {
  return re.test(msg.toLowerCase());
}

export function ruleReply(lead: Lead, msg: string, history: ChatMessage[]): NegotiatorResult {
  const m = msg.toLowerCase();
  const turns = history.length;
  const agreed = detect(
    m,
    /\b(yes|haan|ha|ok(?:ay)?|done|deal|final|finalised|finalize|let'?s do|go ahead|send (?:the )?(?:contract|agreement|invoice)|karn[a|i] hai|karwana|book it|accept)\b/,
  );

  // ── close the deal
  if (agreed && (lead.stage === "negotiating" || turns >= 4)) {
    return {
      reply: `Fantastic 🤝 Locking it in.\n\n• Scope: ${process.env.LEADFORGE_OFFER || "conversion-ready website + local SEO"}\n• Investment: ${cur()}${pStarter()} (milestone split: 50% start / 50% at handover)\n• Timeline: 7 working days\n• Includes: mobile-first design, click-to-call & WhatsApp buttons, Google schema, speed tuning\n\nYour signed digital contract is generated — check the Deals board. Welcome aboard!`,
      stage: "won",
      locked: true,
      dealValue: Number(String(pStarter()).replace(/,/g, "")),
    };
  }

  if (
    detect(m, /(too )?(expensive|price|costly|budget|paisa|rate|mehnga|mahnga|discount|kam kar)/)
  ) {
    return {
      reply: `Totally fair question. Two ways to look at it:\n\n1. You're currently losing ~${cur()}${(lead.audit?.estLeakPerMonth ?? 20000).toLocaleString("en-IN")}/month from this gap — the fix pays for itself in weeks.\n2. Starter package is a one-time ${cur()}${pStarter()}, no monthly lock-in. Or Pro at ${cur()}${pPro()} adds booking automation + 3 months of SEO.\n\nPrefer milestone payments? 50/50 split works. Shall I reserve this week's slot for you?`,
      stage: "negotiating",
      locked: false,
    };
  }

  if (detect(m, /(trust|scam|fake|prove|portfolio|previous work|guarantee|refund)/)) {
    return {
      reply: `Smart to ask. Here's how we de-risk it:\n\n• Live sample built for YOUR business first: ${demo()}\n• 7-day delivery or you don't pay the final milestone\n• Unlimited revisions in week one + full code ownership\n• Written agreement before any payment\n\nWant me to send 2 recent client results while you decide?`,
      stage: "negotiating",
      locked: false,
    };
  }

  if (detect(m, /(busy|time|later|baad mein|call back|meeting|schedule|free nahi)/)) {
    return {
      reply: `No problem — I respect your time. It's literally a 10-minute call where I show your live mock and the exact revenue gap.\n\nToday 5pm or tomorrow 11am? Pick either and I'll send a calendar invite. Meanwhile the demo stays here 👉 ${demo()}`,
      stage: lead.stage === "new" ? "contacted" : lead.stage,
      locked: false,
    };
  }

  if (detect(m, /(competitor|already (have|had|working)|agency|developer|other company)/)) {
    return {
      reply: `Good — that means you already value this. Quick differentiators:\n\n• We build for conversion (click-to-call, WhatsApp-first CTAs, local schema), not just looks\n• Speed guarantee: sub-2s mobile load or we keep optimising free\n• You own everything: domain, code, analytics\n\nHappy to do a side-by-side teardown of what you have vs ours. Fair?`,
      stage: "negotiating",
      locked: false,
    };
  }

  // opening / discovery
  if (turns < 2 || detect(m, /(hi|hello|hey|namaste|who is this|kaun)/)) {
    return {
      reply: `Hi! Thanks for replying 🙏 I'll keep this short.\n\nI noticed ${ctx(lead)} — and specifically that ${lead.website ? "your site has friction costing you enquiries" : "you're invisible in online searches where customers look daily"}.\n\nWe fix exactly that (${process.env.LEADFORGE_OFFER || "conversion-ready website + local SEO"}), live demo already mocked for you 👉 ${demo()}\n\nQuick one: how are most of your new customers finding you today?`,
      stage: "contacted",
      locked: false,
    };
  }

  // generic advance
  return {
    reply:
      turns % 2 === 0
        ? `Makes sense. Here's the simplest next step: I'll walk you through the live demo (2 minutes, no slides). If you like it we talk price; if not, you keep the ideas free.\n\nWhen can I ping you — today evening or tomorrow morning?`
        : `Understood 👍 Let me put it plainly:\n\n• The gap: ${lead.audit ? `~${cur()}${lead.audit.estLeakPerMonth.toLocaleString("en-IN")}/month` : "lost online enquiries"}\n• The fix: ${cur()}${pStarter()} one-time, delivered in 7 days\n• The risk: none until you've seen your own live demo\n\nShall we lock this week's slot?`,
    stage: lead.stage === "new" ? "negotiating" : "negotiating",
    locked: false,
  };
}

/* ── optional Gemini upgrade ─────────────────────────────────── */

async function geminiReply(
  lead: Lead,
  msg: string,
  history: ChatMessage[],
): Promise<NegotiatorResult | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const sys = `You are DealLock, an elite B2B closer for "${process.env.LEADFORGE_OFFER || "conversion-ready websites + local SEO"}". Prospect: ${ctx(lead)}. Price floor ${cur()}${pStarter()}, pro tier ${cur()}${pPro()}. Rules: be concise (<120 words), handle objections (price/trust/time/competitors) with proof and risk-reversal, always end with ONE clear question advancing to the close. When prospect clearly agrees, output EXACTLY "DEAL_LOCKED" as the whole message.`;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${key}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          system_instruction: { parts: [{ text: sys }] },
          contents: [
            ...history.slice(-8).map((h) => ({
              role: h.role === "assistant" ? "model" : "user",
              parts: [{ text: h.text }],
            })),
            { role: "user", parts: [{ text: msg }] },
          ],
          generationConfig: { temperature: 0.7, maxOutputTokens: 300 },
        }),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!text) return null;
    if (/DEAL_LOCKED/.test(text))
      return {
        reply: ruleReply(lead, "deal", history).reply,
        stage: "won",
        locked: true,
        dealValue: Number(String(pStarter()).replace(/,/g, "")),
      };
    return {
      reply: text,
      stage: lead.stage === "new" ? "contacted" : "negotiating",
      locked: false,
    };
  } catch {
    return null;
  }
}

export async function negotiate(
  lead: Lead,
  msg: string,
  history: ChatMessage[],
): Promise<NegotiatorResult> {
  return (await geminiReply(lead, msg, history)) ?? ruleReply(lead, msg, history);
}

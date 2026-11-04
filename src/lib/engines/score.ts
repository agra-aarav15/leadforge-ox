import type { Lead } from "../types";

/**
 * Conversion-potential score 0–99.
 * Reachability weighs most, then demand signals and opportunity gaps.
 */
export function computeScore(lead: Partial<Lead>): { score: number; reason: string[] } {
  let s = 0;
  const why: string[] = [];

  if (lead.email) {
    s += 25;
    why.push("email found (+25)");
  }
  if (lead.phone) {
    s += 18;
    why.push("phone (+18)");
  }
  if (lead.whatsapp && !lead.phone) {
    s += 12;
    why.push("WhatsApp (+12)");
  }
  if (lead.instagram || lead.facebook) {
    s += 8;
    why.push("socials (+8)");
  }
  if (typeof lead.rating === "number" && lead.rating >= 4.3) {
    s += 10;
    why.push(`rating ${lead.rating}★ (+10)`);
  }
  if (typeof lead.reviews === "number" && lead.reviews >= 50) {
    s += 8;
    why.push(`${lead.reviews} reviews — real demand (+8)`);
  }
  if (!lead.website) {
    s += 14;
    why.push("no website — big opportunity (+14)");
  } else if (lead.audit && !lead.audit.ok) {
    s += 12;
    why.push("site unreachable (+12)");
  } else if (lead.audit && lead.audit.ms > 2500) {
    s += 8;
    why.push("slow site (+8)");
  }

  const svc =
    /dentist|salon|clinic|spa|gym|restaurant|cafe|lawyer|coaching|real ?estate|agency|studio|hotel|bakery/i;
  if (svc.test(lead.category ?? "") || svc.test(lead.name ?? "")) {
    s += 8;
    why.push("service business (+8)");
  }

  const score = Math.max(4, Math.min(99, Math.round(s)));
  return { score, reason: why.length ? why : ["limited data — enrich for accuracy"] };
}

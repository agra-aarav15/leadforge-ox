import type { AuditResult, Lead } from "../types";
import { normalizeUrl } from "./hunt";

/** Lightweight website audit: reachability, speed, mobile viewport, CTA + revenue-leak estimate. */
export async function auditSite(lead: Lead): Promise<AuditResult> {
  const at = new Date().toISOString();
  const base: AuditResult = {
    ok: false,
    https: false,
    ms: 0,
    hasViewport: false,
    hasCta: false,
    score: 0,
    estLeakPerMonth: 25000,
    notes: [],
    at,
  };

  if (!lead.website) {
    return {
      ...base,
      estLeakPerMonth: 30000,
      notes: ["No website found — every enquiry is going to competitors."],
    };
  }

  const url = normalizeUrl(lead.website);
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      headers: { "user-agent": "Mozilla/5.0 LeadForge" },
    });
    const ms = Date.now() - t0;
    const html = await res.text();
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
    const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
    const hasCta = /(book|appointment|contact|call now|get a quote|order)/i.test(html);
    const https = url.startsWith("https://") && !res.url.startsWith("http://");

    let score = 50;
    const notes: string[] = [];
    if (!https) {
      score -= 20;
      notes.push("No HTTPS — browsers flag it 'Not secure'.");
    } else score += 10;
    if (ms > 3000) {
      score -= 15;
      notes.push(`Loads in ${(ms / 1000).toFixed(1)}s — visitors bounce before it renders.`);
    } else if (ms < 800) score += 10;
    if (!hasViewport) {
      score -= 25;
      notes.push("No mobile viewport tag — layout breaks on phones.");
    }
    if (!hasCta) {
      score -= 12;
      notes.push("No clear booking/contact CTA above the fold.");
    }
    if (title && title.length > 5) score += 8;
    else notes.push("Missing/weak page title — invisible to local search.");

    score = Math.max(3, Math.min(98, score));

    const leak =
      15000 +
      (score < 40 ? 12000 : score < 65 ? 7000 : 3000) +
      Math.min(Math.max(lead.reviews ?? 30, 10) * 60, 9000);

    if (!notes.length) notes.push("Solid site — pitch SEO / speed / conversion polish instead.");

    return {
      ok: true,
      https,
      ms,
      title,
      hasViewport,
      hasCta,
      score,
      estLeakPerMonth: leak,
      notes,
      at,
    };
  } catch {
    return {
      ...base,
      notes: ["Website unreachable or timed out — dead link is costing them leads every day."],
      estLeakPerMonth: 28000,
    };
  }
}

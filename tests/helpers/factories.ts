import type { AuditResult, ChatMessage, Lead } from "@/lib/types";

export const FIXED_AT = "2026-08-29T06:00:00.000Z";

export function makeAudit(over: Partial<AuditResult> = {}): AuditResult {
  return {
    ok: true,
    https: true,
    ms: 600,
    hasViewport: true,
    hasCta: true,
    score: 62,
    estLeakPerMonth: 25000,
    notes: [],
    at: FIXED_AT,
    ...over,
  };
}

export function makeLead(over: Partial<Lead> = {}): Lead {
  return {
    id: "lf-test-0001",
    name: "Sharma Dental Care",
    category: "dentist",
    city: "Pune",
    source: "maps",
    score: 0,
    stage: "new",
    chat: [],
    createdAt: FIXED_AT,
    ...over,
  };
}

/** Alternating user/assistant chat history of exactly `n` messages. */
export function makeChat(n: number): ChatMessage[] {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `turn ${i}`,
    at: FIXED_AT,
  }));
}

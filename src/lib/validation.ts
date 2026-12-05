// src/lib/validation.ts
import { z } from "zod";
import { normalizeUrl } from "./engines/hunt";
import { isBlockedHostname, isPrivateIpLiteral } from "./net/guard";

/* ── primitives ──────────────────────────────────────────────────────────── */

export const stageSchema = z.enum(["new", "contacted", "negotiating", "won", "lost"]);
export const idSchema = z.string().trim().min(1).max(64);

const shortText = (max: number) => z.string().trim().max(max);

const handleMsg = (chars: string) => `Handle may contain ${chars} only`;
export const instagramSchema = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .regex(/^[A-Za-z0-9._]+$/, handleMsg("letters, digits, dots, underscores"));
export const facebookSchema = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .regex(/^[A-Za-z0-9.\-]+$/, handleMsg("letters, digits, dots, hyphens"));

export const emailSchema = z.string().trim().max(254).email();
export const phoneSchema = z
  .string()
  .trim()
  .max(24)
  .regex(/^\+?[0-9][0-9\s\-().]{6,22}$/, "This does not look like a phone number");

/**
 * Website normalization + scheme gate at WRITE time (no DNS here on purpose:
 * adding leads must work offline; full DNS enforcement happens at fetch time
 * in assertPublicHttpUrl — see §4.3). Kills javascript:/data: hrefs, IP-literal
 * planting of loopback/metadata addresses (e.g. "http://169.254.169.254/..."),
 * localhost-style hostnames, and embedded credentials.
 */
export const websiteSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((s) => normalizeUrl(s))
  .refine((s) => {
    try {
      const u = new URL(s);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      if (u.username || u.password) return false;
      const host = u.hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
      if (!host) return false;
      if (isBlockedHostname(host)) return false; // localhost, *.local, *.internal, …
      if (isPrivateIpLiteral(host)) return false; // 127.0.0.1, 10.x, 192.168.x, ::1, …
      // A public site needs a dotted hostname or an explicit (now-verified-public) IP literal.
      return host.includes(".") || host.includes(":");
    } catch {
      return false;
    }
  }, "Website must be a reachable public http(s) URL");

/* ── candidates / leads ──────────────────────────────────────────────────── */

export const candidateSchema = z
  .object({
    id: z.string().max(64).optional(),
    name: z.string().trim().min(1).max(120),
    category: shortText(80).optional(),
    city: shortText(80).optional(),
    address: shortText(200).optional(),
    phone: phoneSchema.optional(),
    whatsapp: phoneSchema.optional(),
    email: emailSchema.optional(),
    website: websiteSchema.optional(),
    instagram: instagramSchema.optional(),
    facebook: facebookSchema.optional(),
    rating: z.number().min(0).max(5).optional(),
    reviews: z.number().int().min(0).max(100_000).optional(),
    source: z.enum(["maps", "search", "crawl", "manual"]).optional(),
    meta: z.string().max(300).optional(),
  })
  .strict();

export const manualLeadSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    category: shortText(80).optional(),
    city: shortText(80).optional(),
    address: shortText(200).optional(),
    phone: phoneSchema.optional(),
    whatsapp: phoneSchema.optional(),
    email: emailSchema.optional(),
    website: websiteSchema.optional(),
    instagram: instagramSchema.optional(),
    facebook: facebookSchema.optional(),
    rating: z.number().min(0).max(5).optional(),
    reviews: z.number().int().min(0).max(100_000).optional(),
    source: z.literal("manual").optional(),
  })
  .strict();

export const leadsPostSchema = z.union([
  z.object({ candidates: z.array(candidateSchema).min(1).max(50) }).strict(),
  manualLeadSchema,
]);

/** PATCH allowlist — everything NOT listed here is structurally un-writable. */
export const leadPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    category: shortText(80).optional(),
    city: shortText(80).optional(),
    address: shortText(200).optional(),
    phone: phoneSchema.optional(),
    whatsapp: phoneSchema.optional(),
    email: emailSchema.optional(),
    website: websiteSchema.optional(),
    instagram: instagramSchema.optional(),
    facebook: facebookSchema.optional(),
    rating: z.number().min(0).max(5).optional(),
    reviews: z.number().int().min(0).max(100_000).optional(),
    notes: z.string().max(4000).optional(),
    doNotContact: z.boolean().optional(),
    stageTo: stageSchema.optional(),
  })
  .strict();

export type LeadPatch = z.infer<typeof leadPatchSchema>;

/* ── hunt ────────────────────────────────────────────────────────────────── */

/** Niche charset: letters/digits/space/._&'’- — quotes and semicolons (the QL
 *  injection vectors, audit §6.4) cannot appear at all; length ≤ 60. */
export const nicheSchema = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .regex(/^[\p{L}\p{N} .&'’-]+$/u, "Niche contains characters that are not allowed");

export const huntSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("maps"),
      niche: nicheSchema,
      city: z.string().trim().min(2).max(80),
      limit: z.number().int().min(1).max(40).optional(), // kills the NaN → "out center NaN" bug (audit §7.16)
    })
    .strict(),
  z
    .object({
      mode: z.literal("search"),
      niche: z.string().trim().min(2).max(200),
      limit: z.number().int().min(1).max(40).optional(),
    })
    .strict(),
  z.object({ mode: z.literal("crawl"), url: z.string().trim().min(3).max(2048) }).strict(),
]);

/* ── per-route bodies ────────────────────────────────────────────────────── */

export const enrichSchema = z.object({ id: idSchema }).strict();
export const auditSchema = enrichSchema;

export const chatSchema = z
  .object({ id: idSchema, message: z.string().trim().min(1).max(4000) })
  .strict();

export const dealSchema = z
  .object({
    id: idSchema,
    action: z.enum(["lock", "lose", "reopen"]),
    price: z.number().int().min(0).max(100_000_000).optional(),
  })
  .strict();

export const sendSchema = z
  .object({
    id: idSchema,
    subject: z.string().trim().min(1).max(200),
    body: z.string().min(1).max(20_000),
    // Legacy clients (OutreachPanel) still send `to: lead.email`. Accepted and
    // DISCARDED: the recipient is always the stored lead's email (§4.10 route 9).
    to: z.string().max(254).optional(),
  })
  .strict();

export const loginSchema = z.object({ token: z.string().min(1).max(400) }).strict();

/* ── helpers ─────────────────────────────────────────────────────────────── */

export function formatZodError(e: z.ZodError): string {
  const first = e.issues[0];
  return first ? `${first.path.join(".") || "body"}: ${first.message}` : "Invalid request body.";
}

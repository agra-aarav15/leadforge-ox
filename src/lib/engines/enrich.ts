import type { Lead } from "../types";
import { extractContacts, normalizeUrl } from "./hunt";

/** Visit the lead's website (+ contact page) and pull missing emails / phones / socials. */
export async function enrich(lead: Lead): Promise<Partial<Lead>> {
  if (!lead.website) return {};
  const base = normalizeUrl(lead.website);
  const patch: Partial<Lead> = {};

  let contacts = extractContacts("");
  try {
    const res = await fetch(base, {
      signal: AbortSignal.timeout(12000),
      headers: { "user-agent": "Mozilla/5.0 LeadForge" },
    });
    if (res.ok) contacts = extractContacts(await res.text());
  } catch {
    return {};
  }

  if (!contacts.emails.length) {
    for (const path of ["/contact", "/contact-us", "/about"]) {
      try {
        const res = await fetch(new URL(path, base).toString(), {
          signal: AbortSignal.timeout(8000),
          headers: { "user-agent": "Mozilla/5.0 LeadForge" },
        });
        if (!res.ok) continue;
        const found = extractContacts(await res.text());
        if (found.emails.length || found.phones.length) {
          contacts.emails.push(...found.emails);
          contacts.phones.push(...found.phones);
          break;
        }
      } catch {
        /* skip */
      }
    }
  }

  const email = [...new Set(contacts.emails)].find(
    (e) => !/^(noreply|no-reply|donotreply|support@wordpress)/.test(e),
  );
  if (!lead.email && email) patch.email = email;
  if (!lead.phone && contacts.phones[0]) patch.phone = contacts.phones[0];
  if (!lead.whatsapp && contacts.whatsapp) patch.whatsapp = contacts.whatsapp.replace(/\D/g, "");
  if (!lead.instagram && contacts.instagram) patch.instagram = contacts.instagram;
  if (!lead.facebook && contacts.facebook) patch.facebook = contacts.facebook;

  return patch;
}

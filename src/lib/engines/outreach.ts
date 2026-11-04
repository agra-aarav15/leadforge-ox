import type { Lead } from "../types";

export type Channel = "email" | "whatsapp" | "instagram" | "facebook";
export type Tone = "english" | "hinglish";

export interface SequenceMsg {
  day: number;
  label: string;
  subject?: string;
  body: string;
}

const cur = () => process.env.LEADFORGE_CURRENCY || "₹";
const starter = () => process.env.LEADFORGE_PRICE_STARTER || "14,999";
const demo = () => process.env.LEADFORGE_DEMO_URL || "https://demo.example.com";

function gapLine(l: Lead): string {
  if (!l.website)
    return `right now customers searching "${l.category ?? l.name}" online can't find you at all`;
  if (l.audit && !l.audit.ok) return "your website isn't loading for visitors right now";
  if (l.audit && l.audit.ms > 3000)
    return `your site takes ${(l.audit.ms / 1000).toFixed(1)}s to load on mobile — most visitors leave before it opens`;
  if (l.audit && !l.audit.hasViewport)
    return "your website isn't built for mobile screens where most of your customers are";
  return `your ${l.audit ? `${l.audit.score}/100` : ""} site is leaving bookings on the table`;
}

function leakLine(l: Lead): string {
  if (l.audit?.estLeakPerMonth)
    return `that's roughly ${cur()}${l.audit.estLeakPerMonth.toLocaleString("en-IN")} in lost enquiries every month`;
  return "every week without fixing this means lost enquiries";
}

export function buildSequence(lead: Lead, channel: Channel, tone: Tone): SequenceMsg[] {
  const hi = tone === "hinglish";
  const name = lead.name.split(",")[0].split(" ").slice(0, 4).join(" ");
  const ratingBit = lead.rating ? ` (${lead.rating}★, ${lead.reviews ?? "many"} reviews)` : "";
  const cityBit = lead.city ? ` in ${lead.city}` : "";

  if (channel === "email") {
    return [
      {
        day: 1,
        label: "Day 1 · Hook",
        subject: hi
          ? `${name}${cityBit} — ek chhota fix jo enquiries double kar sakta hai`
          : `Quick idea to get ${name} more enquiries`,
        body: hi
          ? `Namaste!\n\n${name}${ratingBit} ka reviews dekh ke impressive laga — clearly log aapko pasand karte hain.\n\nLekin notice kiya: ${gapLine(lead)}. Iska matlab ${leakLine(lead)}.\n\nMaine aapke business ke liye ek modern, fast sample concept banaya hai: ${demo()}\n\n30 second lagega dekhne mein. Interested ho toh bas "YES" reply kar do — na chaho toh "NO", woh bhi chalega. 🙂`
          : `Hi,\n\nI came across ${name}${ratingBit} and the reviews genuinely impressed me.\n\nOne thing stood out though — ${gapLine(lead)}. That likely costs you around ${leakLine(lead).replace("that's roughly ", "")}.\n\nI mocked up a fast, modern concept for your business here: ${demo()}\n\nWorth a 30-second look? Reply YES if interested, NO if not — both are fine.`,
      },
      {
        day: 3,
        label: "Day 3 · Inaction cost",
        subject: hi
          ? `Re: ${name} — har mahine kitna ja raha hai?`
          : `Re: what this is costing every month`,
        body: hi
          ? `Sir/Ma'am, pichle message mein point yeh tha: ${leakLine(lead)}.\n\nCompetitors jo mobile-friendly hain, wahi searches jeet rahe hain. Fix karna 7 din ka kaam hai, starting ${cur()}${starter()} se.\n\n5 minute call rakhein? Aaj ya kal dono theek hai.`
          : `Following up with the number that matters: ${leakLine(lead)}.\n\nBusinesses that fix this usually recover it within weeks — the work takes ~7 days and starts at ${cur()}${starter()}.\n\nOpen to a 5-minute call today or tomorrow?`,
      },
      {
        day: 7,
        label: "Day 7 · Soft close",
        subject: hi ? `Last message — ${name}` : `Closing the loop — ${name}`,
        body: hi
          ? `Main aapko aur disturb nahi karunga — bas demo link yahan rakh raha hoon: ${demo()}\n\nAgar kabhi bhi online enquiries badhani ho, isi mail pe reply kar dena. All the best! 🙌`
          : `I'll stop here — the demo stays live if you'd like to see it: ${demo()}\n\nIf growing online enquiries ever becomes a priority, just reply to this email. Wishing you a great month ahead!`,
      },
    ];
  }

  if (channel === "whatsapp") {
    return [
      {
        day: 1,
        label: "Day 1 · Hook",
        body: hi
          ? `👋 Namaste! ${name}${ratingBit} — reviews padh ke laga aapki service solid hai.\n\nEk cheez notice ki: ${gapLine(lead)}.\n\nDemo ready hai 👉 ${demo()}\n\nYES likho toh details bhejta hoon, NO toh bilkul theek 🙂`
          : `Hi! I saw ${name}${ratingBit} — great reputation 👏\n\nOne gap: ${gapLine(lead)}.\n\nMade you a quick concept 👉 ${demo()}\n\nReply YES for details or NO if not interested 🙂`,
      },
      {
        day: 3,
        label: "Day 3 · Cost",
        body: hi
          ? `Ek number share karna tha: ${leakLine(lead)} 💸\n\nFix sirf 7 din ka hai. 5 min call? Aaj evening chalega?`
          : `The number: ${leakLine(lead)} 💸\n\nFixable in ~7 days. Free for a 5-min call this evening?`,
      },
      {
        day: 7,
        label: "Day 7 · Close",
        body: hi
          ? `Aur ping nahi karunga 😊 Demo: ${demo()} — kabhi mann ho toh yahin reply kar dena. Best wishes!`
          : `Last ping from me 😊 Demo stays here: ${demo()} — reply anytime. Best wishes!`,
      },
    ];
  }

  // instagram / facebook DMs — short & casual
  const platform = channel === "instagram" ? "IG" : "FB";
  void platform;
  return [
    {
      day: 1,
      label: "DM · Hook",
      body: hi
        ? `Hey! ${name} ki posts/reviews mast hain 🔥 Ek baat: ${gapLine(lead)}. Maine ek quick demo banaya — bhejoon?`
        : `Hey! Love ${name}'s presence 🔥 One thing though: ${gapLine(lead)}. I mocked a quick fix — want me to send it?`,
    },
    {
      day: 3,
      label: "DM · Follow-up",
      body: hi
        ? `Demo bhejoon? Free hai, sirf dekh lo 🙂 ${demo()}`
        : `Still happy to send the free mock 🙂 ${demo()}`,
    },
  ];
}

/* ── deep links ─────────────────────────────────────────────── */

export function outreachLinks(lead: Lead) {
  const first = buildSequence(lead, "whatsapp", "english")[0].body.replace(/\n/g, " ");
  return {
    whatsapp:
      (lead.whatsapp ?? lead.phone)
        ? `https://wa.me/${(lead.whatsapp ?? lead.phone ?? "").replace(/\D/g, "")}?text=${encodeURIComponent(first.slice(0, 600))}`
        : undefined,
    instagram: lead.instagram ? `https://ig.me/m/${lead.instagram}` : undefined,
    facebook: lead.facebook ? `https://m.me/${lead.facebook}` : undefined,
    email: lead.email
      ? `mailto:${lead.email}?subject=${encodeURIComponent(`Quick idea to get more enquiries`)}&body=${encodeURIComponent(buildSequence(lead, "email", "english")[0].body)}`
      : undefined,
    call: lead.phone ? `tel:${lead.phone}` : undefined,
  };
}

import type { Candidate } from "../types";
import { safeFetchText } from "../net/guard.ts";

const UA =
  "LeadForge/1.0 (Lead research dashboard; co-built by Aarav & ox-alpha; contact via GitHub)";

async function fetchT(url: string, ms = 12000, headers: Record<string, string> = {}) {
  return fetch(url, {
    signal: AbortSignal.timeout(ms),
    headers: { "user-agent": UA, ...headers },
  });
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PHONE_RE = /(\+?\d[\d\s\-().]{7,16}\d)/g;

function cleanPhone(raw: string): string | undefined {
  const p = raw.replace(/[^\d+]/g, "");
  if (p.replace(/\D/g, "").length >= 10) return p;
  return undefined;
}

export function extractContacts(html: string) {
  const emails = [...new Set((html.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))].filter(
    (e) => !/\.(png|jpg|jpeg|gif|webp|svg|css|js)$/.test(e),
  );
  const phones = [
    ...new Set((html.match(PHONE_RE) ?? []).map(cleanPhone).filter(Boolean) as string[]),
  ];
  const ig = html.match(/instagram\.com\/([A-Za-z0-9_.]{2,30})/i)?.[1];
  const fb = html.match(/facebook\.com\/([A-Za-z0-9_.-]{2,60})/i)?.[1];
  const wa = html.match(/wa\.me\/(\+?\d{8,15})/)?.[1];
  return { emails, phones, instagram: ig, facebook: fb, whatsapp: wa };
}

/* ───────────────────────── Google Maps-style business directory (OpenStreetMap Overpass — free, no key) ───────────────────────── */

interface NomPlace {
  place_id?: number;
  display_name: string;
  boundingbox: [string, string, string, string]; // south, north, west, east
}

interface OsmElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** niche keywords → OSM tag filters */
const TAG_MAP: Record<string, string[]> = {
  dentist: ['"amenity"="dentist"', '"healthcare"="dentist"'],
  dental: ['"amenity"="dentist"', '"healthcare"="dentist"'],
  clinic: [
    '"amenity"="clinic"',
    '"amenity"="doctors"',
    '"healthcare"="clinic"',
    '"healthcare"="doctor"',
  ],
  doctor: ['"amenity"="doctors"', '"amenity"="clinic"', '"healthcare"="doctor"'],
  hospital: ['"amenity"="hospital"'],
  pharmacy: ['"amenity"="pharmacy"'],
  chemist: ['"amenity"="pharmacy"'],
  salon: ['"shop"="hairdresser"', '"shop"="beauty"'],
  barber: ['"shop"="hairdresser"'],
  beauty: ['"shop"="beauty"', '"shop"="hairdresser"'],
  spa: ['"shop"="beauty"', '"leisure"="spa"', '"amenity"="public_bath"'],
  gym: ['"leisure"="fitness_centre"', '"sport"="fitness"'],
  fitness: ['"leisure"="fitness_centre"'],
  restaurant: ['"amenity"="restaurant"'],
  dhaba: ['"amenity"="restaurant"', '"amenity"="fast_food"'],
  cafe: ['"amenity"="cafe"'],
  coffee: ['"amenity"="cafe"'],
  bakery: ['"shop"="bakery"'],
  hotel: ['"tourism"="hotel"', '"tourism"="guest_house"'],
  lodge: ['"tourism"="guest_house"', '"tourism"="hotel"'],
  lawyer: ['"office"="lawyer"'],
  advocate: ['"office"="lawyer"'],
  bar: ['"amenity"="bar"', '"amenity"="pub"'],
  pub: ['"amenity"="pub"', '"amenity"="bar"'],
  school: ['"amenity"="school"'],
  tuition: ['"amenity"="prep_school"', '"amenity"="school"'],
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function cityBbox(city: string): Promise<{ bbox: string; label: string }> {
  const u = new URL("https://nominatim.openstreetmap.org/search");
  u.searchParams.set("q", city);
  u.searchParams.set("format", "json");
  u.searchParams.set("limit", "1");
  const res = await fetchT(u.toString(), 15000);
  if (!res.ok) throw new Error(`City lookup failed (${res.status})`);
  const places = (await res.json()) as NomPlace[];
  if (!places.length) throw new Error(`City "${city}" not found in the maps index`);
  const bb = places[0].boundingbox.map(Number); // s, n, w, e
  return {
    bbox: `${bb[0]},${bb[2]},${bb[1]},${bb[3]}`,
    label: places[0].display_name.split(",").slice(-3).join(",").trim(),
  };
}

export async function huntMaps(niche: string, city: string, limit: number): Promise<Candidate[]> {
  const { bbox } = await cityBbox(city);
  const key = niche.toLowerCase().trim();
  const tagFilters =
    TAG_MAP[key] ?? Object.entries(TAG_MAP).find(([k]) => key.includes(k))?.[1] ?? [];

  const parts = [
    ...tagFilters.flatMap((t) => [`node[${t}](${bbox});`, `way[${t}](${bbox});`]),
    `node["name"~"${escapeRe(niche)}",i](${bbox});`,
    `way["name"~"${escapeRe(niche)}",i](${bbox});`,
    `node["cuisine"~"${escapeRe(niche)}",i](${bbox});`,
    `way["cuisine"~"${escapeRe(niche)}",i](${bbox});`,
  ];
  const query = `[out:json][timeout:40];(${parts.join("")});out center ${Math.min(limit * 4, 160)};`;

  const post = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    signal: AbortSignal.timeout(60000),
    headers: { "user-agent": UA },
    body: new URLSearchParams({ data: query }).toString(),
  });
  if (!post.ok) throw new Error(`Map directory returned ${post.status}`);
  const data = (await post.json()) as { elements: OsmElement[] };

  const seen = new Set<number>();
  const out: Candidate[] = [];
  for (const el of data.elements ?? []) {
    if (seen.has(el.id)) continue;
    seen.add(el.id);
    const t = el.tags ?? {};
    const name = t.name || t.operator || t.brand;
    if (!name) continue;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    out.push({
      id: `osm-${el.type}-${el.id}`,
      name,
      category: t.amenity ?? t.shop ?? t.office ?? t.tourism ?? t.leisure ?? niche,
      city,
      address:
        [t["addr:housenumber"], t["addr:street"], t["addr:suburb"], t["addr:city"]]
          .filter(Boolean)
          .join(" ") || undefined,
      phone: t.phone ?? t["contact:phone"] ?? cleanPhone(t.contact ?? "") ?? undefined,
      website:
        (t.website ?? t["contact:website"])
          ? normalizeUrl(t.website ?? t["contact:website"]!)
          : undefined,
      email: t.email ?? t["contact:email"] ?? undefined,
      whatsapp: t["contact:whatsapp"] ?? undefined,
      instagram: t["contact:instagram"]?.split("/").pop(),
      facebook: t["contact:facebook"]?.split("/").pop(),
      source: "maps",
      meta: `${t.cuisine ? `${t.cuisine} · ` : ""}${lat && lon ? `${lat.toFixed(4)}, ${lon.toFixed(4)}` : ""}${t.opening_hours ? ` · ${t.opening_hours}` : ""}`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* ───────────────────────── Web search (DuckDuckGo HTML — free, no key) ───────────────────────── */

interface DdgResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeDdg(href: string): string {
  try {
    if (href.startsWith("//duckduckgo.com/l/") || href.includes("/l/?uddg=")) {
      const u = new URL(`https:${href.startsWith("//") ? href : href.replace(/^https?:/, "")}`);
      return decodeURIComponent(u.searchParams.get("uddg") ?? href);
    }
    return href.startsWith("//") ? `https:${href}` : href;
  } catch {
    return href;
  }
}

function parseDdg(html: string): DdgResult[] {
  const out: DdgResult[] = [];
  const re =
    /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < 25) {
    const strip = (s: string) =>
      s
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&#x27;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&nbsp;/g, " ")
        .trim();
    const url = decodeDdg(m[1]);
    if (/duckduckgo\.com\/y\.js/.test(url)) continue;
    out.push({ url, title: strip(m[2] ?? ""), snippet: strip(m[3] ?? "") });
  }
  return out;
}

export async function huntSearch(query: string, limit: number): Promise<Candidate[]> {
  let html = "";
  for (const base of [
    "https://html.duckduckgo.com/html/?q=",
    "https://lite.duckduckgo.com/lite/?q=",
  ]) {
    try {
      const res = await fetchT(base + encodeURIComponent(query), 15000);
      if (res.ok) {
        html = await res.text();
        if (html.length > 500) break;
      }
    } catch {
      /* try next */
    }
  }
  if (!html) throw new Error("Search engine unreachable from this machine");

  return parseDdg(html)
    .slice(0, limit)
    .map((r, i) => ({
      id: `web-${Date.now().toString(36)}-${i}`,
      name: r.title.slice(0, 90) || hostOf(r.url),
      category: query,
      website: r.url,
      address: undefined,
      source: "search" as const,
      meta: r.snippet.slice(0, 180),
    }));
}

/* ───────────────────────── Deep crawl a single website ───────────────────────── */

export async function huntCrawl(siteUrl: string): Promise<Candidate[]> {
  const u = normalizeUrl(siteUrl);
  const res = await safeFetchText(u, { timeoutMs: 15000 });
  if (!res.ok) throw new Error(`Site returned ${res.status}`);
  const html = res.text;
  const c = extractContacts(html);
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? hostOf(u))
    .trim()
    .slice(0, 90);

  // follow a contact page if the homepage gave us nothing
  let contacts = c;
  if (!contacts.emails.length && !contacts.phones.length) {
    const contactHref = html.match(
      /href=["'](\/(?:contact|contact-us|about|about-us)[^"']*)["']/i,
    )?.[1];
    if (contactHref) {
      try {
        const res2 = await safeFetchText(new URL(contactHref, u).toString(), { timeoutMs: 10000 });
        if (res2.ok) contacts = extractContacts(res2.text);
      } catch {
        /* ignore */
      }
    }
  }

  return [
    {
      id: `crawl-${Date.now().toString(36)}`,
      name: title,
      website: u,
      email: contacts.emails[0],
      phone: contacts.phones[0],
      whatsapp: contacts.whatsapp,
      instagram: contacts.instagram,
      facebook: contacts.facebook,
      source: "crawl",
      meta:
        contacts.emails.length > 1
          ? `also found: ${contacts.emails.slice(1, 3).join(", ")}`
          : "homepage deep-crawl",
    },
  ];
}

/* ───────────────────────── helpers ───────────────────────── */

export function normalizeUrl(u: string): string {
  const s = u.trim();
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

export function hostOf(u: string): string {
  try {
    return new URL(normalizeUrl(u)).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
}

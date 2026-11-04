# LeadForge — Exhaustive Codebase Audit

**Project:** `C:\Users\AUSU\leadforge`
**Audit date:** 2026-08-29
**Scope:** 37 files on disk (36 readable source/config/doc files + 1 lockfile, ~182 KB). Every readable file was read in full. Exclusions applied: `node_modules/`, `.git/`, `.next/` (build output), `package-lock.json` (lockfile). The `data/` directory exists but is empty at audit time.
**Git state:** 2 commits (`a9fde44` initial import, `1de86c9` "chore: untrack dev log"), clean working tree apart from untracked `dev.log` which has regenerated on disk after being untracked.

---

## 1) Executive Summary

LeadForge is a self-described "AI lead-generation & deal-closing CRM" — a single-user, localhost-first Next.js application that scrapes prospective small-business leads from OpenStreetMap and DuckDuckGo, enriches them by crawling their websites, audits those websites for quality problems, generates templated outreach sequences (Email / WhatsApp / Instagram / Facebook DM, in English or Hinglish), optionally sends email via the operator's own SMTP credentials, and plays out a rule-based (optionally Gemini LLM-backed) "closer" negotiation in an inbox that can mint a cosmetic "digital contract."

The codebase is small, coherent, and surprisingly polished for its size: strict TypeScript, consistent Tailwind styling, careful timeout handling on every outbound fetch (`AbortSignal.timeout` on every fetch — `src/lib/engines/hunt.ts:6-11`), graceful multi-endpoint fallbacks (two DuckDuckGo frontends at `src/lib/engines/hunt.ts:198`), and defensive clamping on scores (`Math.max(4, Math.min(99, ...))` at `src/lib/engines/score.ts:52`). For a weekend/hackathon-grade product it reads well.

However, the audit surfaces a consistent theme: **the app has no security boundary whatsoever, and several of its "business" features can be triggered or falsified by untrusted input.** The most consequential findings:

1. **Zero authentication on all 9 API routes.** Anyone who can reach the dev server (which binds to the LAN — `dev.log:7` shows `Network: http://192.168.31.103:3001`) can read, mutate, and delete every lead, trigger unlimited scraping of third parties from the operator's IP, and — most dangerously — **send arbitrary emails through the operator's configured SMTP account** (`src/app/api/outreach/send/route.ts:7-15` accepts any `to`, `subject`, `body`).
2. **SSRF by design.** The crawl, enrich, and audit engines fetch any user-supplied URL server-side with no scheme/host validation (`src/lib/engines/hunt.ts:226-232`, `src/lib/engines/enrich.ts:12`, `src/lib/engines/audit.ts:30-33`), making the dev machine a proxy for internal-network requests.
3. **Overpass QL injection.** User input is interpolated into an Overpass query with a regex-escape function that does not escape quotes (`src/lib/engines/hunt.ts:80-82, 105-112`), allowing arbitrary query-language fragments against public infrastructure.
4. **Falsifiable deal locks.** A prospect (or any API caller) can type a single word — the rule engine's agreement regex matches generic tokens like `ok` (`src/lib/engines/negotiator.ts:40`) and the LLM path honors the magic string `DEAL_LOCKED` (`negotiator.ts:109, 136-142`) — to mint a "won" deal with a ₹14,999 contract value.
5. **Concurrency and persistence fragility.** The entire database is one JSON file rewritten wholesale, non-atomically, on every mutation (`src/lib/store.ts:22-25`), with read-modify-write races in every route.

Beyond security, there is a compact but real defect list: an always-visible misleading "rule-based" badge driven by an environment variable that is never set anywhere (`src/components/InboxPanel.tsx:120`), a pointless ternary that evaluates to the same value on both branches (`src/lib/engines/negotiator.ts:99`), Instagram/Facebook handle regexes that capture `/reel/`, `/p/`, and `profile.php` as handles (`hunt.ts:27-28`), a "lost" lead that can be flipped to "won" by one chat message because `indexOf("lost")` is `-1` in the stage-order check (`src/app/api/chat/route.ts:23-29`), and a PATCH endpoint that lets a client overwrite immutable fields including `id` (`src/app/api/leads/[id]/route.ts:20-26`).

There are **zero tests, zero linting configuration, zero CI**, and no error boundaries on the frontend. The report closes with a prioritized P0/P1/P2 roadmap; the P0 items are all about putting any boundary at all around the API surface and hardening the outbound-fetch and mail paths.

---

## 2) Stack Identification and Architecture Overview

### 2.1 Discovered stack

The stack was not documented in the task; it was discovered from `package.json`, `tsconfig.json`, `next.config.mjs`, and runtime evidence in `dev.log`.

| Layer             | Technology                                                                                                                | Evidence                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Framework         | **Next.js 15 (App Router)**, declared `^15.1.6`, actually running **15.5.23**                                             | `package.json:13`; `dev.log:5` ("▲ Next.js 15.5.23")                   |
| UI runtime        | **React 19** + react-dom 19                                                                                               | `package.json:15-16`                                                   |
| Language          | **TypeScript 5.7**, `strict: true`, `moduleResolution: "bundler"`, `@/*` path alias to `src/*`                            | `package.json:26`; `tsconfig.json:4-18`                                |
| Styling           | **Tailwind CSS 3.4** + PostCSS + Autoprefixer, one custom `accent` color, Inter font stack                                | `package.json:25`; `tailwind.config.ts:4-27`; `postcss.config.mjs:1-7` |
| Icons             | **lucide-react** ^0.469.0                                                                                                 | `package.json:12`                                                      |
| Email             | **nodemailer** ^6.9.16 (optional SMTP dispatch)                                                                           | `package.json:14`; `src/app/api/outreach/send/route.ts:2`              |
| Persistence       | **Plain JSON file** at `data/db.json` via `node:fs/promises` — no database, no ORM                                        | `src/lib/store.ts:5, 11-25`                                            |
| External services | Nominatim geocoding, OpenStreetMap Overpass API, DuckDuckGo HTML/lite endpoints, optional Google Gemini `generateContent` | `hunt.ts:85, 114, 198`; `negotiator.ts:111-113`                        |
| LLM (optional)    | Gemini 2.0 Flash, REST v1beta, key-as-query-param                                                                         | `negotiator.ts:112`                                                    |
| Testing           | **None.** No test runner, no test files, no CI                                                                            | `package.json:6-27` (scripts only dev/build/start)                     |
| Linting           | **None.** No ESLint/Prettier config, no `lint` script                                                                     | filesystem scan; `package.json:6-9`                                    |

No `requirements.txt`, `composer.json`, `go.mod`, or other ecosystem manifests exist — this is a pure Node/TypeScript project. `next-env.d.ts` references `.next/types/routes.d.ts`, matching the Next 15.5 typed-routes convention (`next-env.d.ts:3`).

### 2.2 Runtime topology

Everything runs in one Next.js dev server process:

- **Client:** a single client-side page (`src/app/page.tsx`) that holds `leads` in `useState` and swaps five tab panels. There is no routing beyond `/` — tabs are component switches (`page.tsx:82-86`).
- **Server:** nine App Router route handlers under `src/app/api/` (`hunt`, `leads`, `leads/[id]`, `enrich`, `audit`, `chat`, `deal`, `outreach/send`, `health`). These run on Node (default runtime; `nodemailer` requires it) and share one JSON-file store.
- **Third parties called server-side:** Nominatim → Overpass (maps hunt), DuckDuckGo HTML/lite (search hunt), arbitrary lead websites (crawl/enrich/audit), Gemini (negotiation). Third parties called client-side only via deep links: `wa.me`, `ig.me/m`, `m.me`, `mailto:`, `tel:`.

### 2.3 Data flow

Hunt → candidates (ephemeral, client-side) → POST `/api/leads` with `{candidates}` (bulk persist + score) → Leads panel (enrich/audit mutate the stored lead and re-score) → Outreach panel generates drip text client-side from `src/lib/engines/outreach.ts` (pure function, no API needed) → Inbox panel proxies conversation turns through POST `/api/chat` → DealLock either advances stages or locks a deal (POST `/api/deal` for manual lock/lose) → Pipeline kanban moves stages via PATCH `/api/leads/[id]`.

### 2.4 Architectural style assessment

The layering is clean for the size: pure engine functions (`src/lib/engines/*`) with no framework imports, a thin persistence module (`store.ts`), thin route handlers, and presentational components that fetch via `fetch()` and lift all state to `page.tsx`. The single biggest architectural weakness is that **the route handlers own concurrency control, and none of them have any** (see §5.3). The second is that the "AI" in the product is, by default, an elaborate set of regexes and template strings — which is honest engineering for a free-tier app, but the README's framing ("AI lead hunting", "DealLock™ closer copilot") oversells it, and two of the AI-adjacent surfaces are actively misleading (§7 items 1 and 15).

---

## 3) Complete File-by-File Inventory

Every file below was read in full. Paths are relative to `C:\Users\AUSU\leadforge`.

### Root configuration and docs (10 files)

1. **`package.json`** (29 lines) — Project manifest `leadforge@1.0.0`, private. Scripts: `dev: next dev -p 3001`, `build: next build`, `start: next start -p 3001` (`package.json:6-9`). Five runtime deps (lucide-react, next, nodemailer, react, react-dom), seven dev deps (types, autoprefixer, postcss, tailwindcss, typescript). Notable: no `lint`, `test`, or `typecheck` scripts exist. Description credits "Aarav × ox-alpha" (`package.json:5`).

2. **`README.md`** (71 lines) — Marketing-quality docs. Documents the five tabs with feature claims (`README.md:13-17`): Maps hunting via OpenStreetMap Overpass "free, no API key", DuckDuckGo search, deep-crawl, manual entry; 0–99 auto-scoring; Enrich and Audit with "₹/month revenue-leak estimate"; Day 1/3/7 drips with deep links; DealLock inbox; kanban pipeline. Quick start (`README.md:21-24`), optional env keys (`README.md:28-32`), an architecture tree (`README.md:36-53`), and a "How hunting works" section (`README.md:55-62`) ending in a responsible-use disclaimer. Also a "Legacy" note saying this supersedes a `lead-to-launch.zip` prototype that depended on Apify tokens and Claude-CLI (`README.md:64-66`). Notable overstatements: the tab is literally labeled "Google Maps" (`RadarPanel.tsx:11`) though the data is OpenStreetMap, and the "digital contract" is cosmetic (§7.15).

3. **`.env.example`** (20 lines) — Template with **all empty optional values** (no secrets committed — verified): `GEMINI_API_KEY`, `SMTP_HOST/PORT/USER/PASS`, `MAIL_FROM`, and pitch config `LEADFORGE_OFFER`, `LEADFORGE_PRICE_STARTER=14999`, `LEADFORGE_PRICE_PRO=29999`, `LEADFORGE_CURRENCY=₹`, `LEADFORGE_DEMO_URL`. Comments correctly state "all optional — app works fully without any keys" (`.env.example:1`).

4. **`.gitignore`** (10 lines) — ignores `node_modules`, `.next`, `out`, `data/db.json`, `.env*` variants, `*.tsbuildinfo`, `.DS_Store`, and `dev.log`. Good: the lead database and env secrets cannot be committed. Note: `dev.log` was gitignored _after_ having been committed once and then untracked in commit `1de86c9`.

5. **`next.config.mjs`** (7 lines) — Bare minimum: `reactStrictMode: true` only. No security headers, no CSP, no `outputFileTracingRoot`, no image domains. Nothing wrong, nothing hardened.

6. **`postcss.config.mjs`** (8 lines) — Standard `tailwindcss` + `autoprefixer` plugin chain.

7. **`tailwind.config.ts`** (30 lines) — Content glob `./src/**/*.{ts,tsx}`; extends colors with `accent: { DEFAULT: "#4f46e5", soft: "#eef2ff" }` and a sans font stack starting with Inter (`tailwind.config.ts:7-24`). No plugins. Note: because the custom color is named `accent`, classes are `bg-accent-soft` etc. — yet `page.tsx:64` uses `bg-indigo-soft`, which maps to nothing (§7.12).

8. **`tsconfig.json`** (22 lines) — Modern, strict, sensible: `target ES2022`, `strict: true`, `skipLibCheck: true`, `noEmit`, `isolatedModules`, `incremental`, Next plugin, `paths: { "@/*": ["./src/*"] }` (`tsconfig.json:17`). Includes `.next/types/**/*.ts`.

9. **`next-env.d.ts`** (7 lines) — Generated Next type references. Not hand-maintained.

10. **`dev.log`** (160 lines, untracked) — A captured dev-server session. Rich forensic evidence: Next 15.5.23 and LAN bind (`dev.log:5-7`); a repeated failed import `Attempted import error: 'ThumbsUpDot' is not exported from ... lucide-react` from `OutreachPanel.tsx` (`dev.log:12-13` and ~10 more repetitions) — **this no longer exists in the current source** (`grep` finds zero `ThumbsUpDot` in `src/`), so the log predates the current `OutreachPanel.tsx:4` import list; a flurry of `GET /api/status 404` requests (`dev.log:26-35, 155-156`) for an endpoint that **does not exist in the codebase** (nothing in `src/` references `/api/status`) — most likely an external poller, a stale browser tab, or removed code; real-world hunting failures `POST /api/hunt 502` ×5 (`dev.log:122-127, 136`) consistent with DuckDuckGo blocking/CC; and normal 200s for audit/chat/leads. Also leaks the machine's LAN IP (`192.168.31.103`, `dev.log:7`) — mild information disclosure if this file ever gets committed again (it already was, once).

### Source — app shell (3 files)

11. **`src/app/layout.tsx`** (17 lines) — Root layout with static `Metadata` (title "LeadForge — Hunt · Reach · Close", description crediting authors, `layout.tsx:4-8`), `<html lang="en">`, body with `font-sans`. No `<body>`-level error UI, no theme provider — intentionally minimal.

12. **`src/app/page.tsx`** (95 lines) — `"use client"` dashboard shell. Holds the single source of truth `const [leads, setLeads] = useState<Lead[]>([])` (`page.tsx:24`), a `refresh` callback that GETs `/api/leads` (`page.tsx:27-31`), loads on mount (`page.tsx:33-35`), and a `gotoInbox(id)` that sets `focusId` and switches tab (`page.tsx:37-40`). Renders a sticky header with five tab buttons (`page.tsx:58-73`), a lead-count badge, footer credit, and conditionally renders exactly one panel per tab (`page.tsx:82-86`). Notable smell: active-tab class string `"bg-indigo-soft text-indigo-700 font-semibold bg-indigo-50"` (`page.tsx:64`) contains a non-existent Tailwind class and two conflicting backgrounds (§7.12).

13. **`src/app/globals.css`** (112 lines) — Tailwind directives plus component classes via `@apply`: `.card`, `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-xs`, `.input`, `.label`, `.chip` (`globals.css:32-59`). Custom thin scrollbars (`globals.css:19-30`), and three keyframe animations: `rise` (fade-up), `pop` (scale-in), and `confetti-fall` with a `.confetti-piece` fixed-position element (`globals.css:92-111`) used by the deal-lock celebration.

### Source — API routes (9 files)

14. **`src/app/api/health/route.ts`** (6 lines) — GET returns `{ ok: true, app: "LeadForge", by: "Aarav × ox-alpha", ts: Date.now() }`. Unauthenticated info disclosure is trivial here; fine for localhost, a fingerprint for LAN.

15. **`src/app/api/hunt/route.ts`** (47 lines) — POST only; `maxDuration = 90`. Body destructured with a bare type assertion (`hunt/route.ts:8-14`); clamps `limit` to 1–40 (`:15`). Dispatches to `huntMaps` (requires niche+city, 400 otherwise), `huntSearch`, or `huntCrawl`; unknown mode → 400. Nice product touch: if Maps returns zero candidates it silently falls back to a quoted web search and returns `{ candidates, fallback: "search", note: "Maps index had no entries here — used web search instead." }` (`hunt/route.ts:23-30`). All thrown errors → 502 with the raw `Error.message` (`:43-45`) — leaks internal error text to clients. Note: the fallback `note`/`fallback` fields are **never read by the client** (`RadarPanel.tsx:51` types only `candidates`/`error`), so the user is never told the fallback happened.

16. **`src/app/api/leads/route.ts`** (79 lines) — GET returns the entire DB (`:6-9`). POST is dual-purpose: bulk-add from Radar candidates (deduped by key `` `${name}|${phone ?? website}` `` against existing leads, `:16-22`), each candidate scored via `computeScore` and persisted **one-by-one with a full file rewrite per candidate** (`:47`), then returns `{ added, leads }`; or single manual lead creation with only a `name` requirement (`:52-77`). Every field is trusted from the body via assertion casts — no validation of `source`, phone format, or URL scheme (§6.7, §7.19).

17. **`src/app/api/leads/[id]/route.ts`** (48 lines) — PATCH: loads lead, applies `appendChat` (pushed then key deleted from the patch, `:16-17`), then loops **all remaining patch keys and assigns any key that exists on Lead** (`:20-26`) — meaning a client can overwrite `id`, `chat`, `audit`, `score`, `createdAt`, etc. Recalculates score only when contact fields changed (`:24`). Applies `stageTo` (`:27`). Then re-reads the DB, finds the index, replaces, writes (`:34-37`). DELETE: filters the lead out and writes (`:41-47`). Both are race-prone read-modify-write sequences and neither validates patch contents (§5.3, §7.13).

18. **`src/app/api/enrich/route.ts`** (27 lines) — POST `{id}` → `enrich(lead)` → merges patch → Indian-phone heuristic promotes phone to WhatsApp (`/^\+?9[1-8]?[6-9]\d{9}$/`, `enrich/route.ts:15`) → re-score → save. Returns `{ lead, found: patch | null }`. No try/catch — a filesystem error becomes an unhandled 500.

19. **`src/app/api/audit/route.ts`** (21 lines) — POST `{id}` → `auditSite(lead)` → stores `lead.audit` → re-score → save → `{ lead, audit }`. Same no-try/catch pattern.

20. **`src/app/api/chat/route.ts`** (45 lines) — POST `{id, message}`; rejects empty message (400); appends user+assistant messages to `lead.chat`; advances stage along `["new","contacted","negotiating","won"]` only if the new index is higher (`chat/route.ts:23-29`) — but `"lost"` maps to `indexOf = -1`, so a lost lead is advanced by _any_ non-new result stage, including `won` (§7.9); on `locked` mints `dealId` (`LF-` + base36 timestamp tail, `:31`) and `dealValue`; saves; returns the full chat. `maxDuration = 60`.

21. **`src/app/api/deal/route.ts`** (27 lines) — POST `{id, action: "lock"|"lose"|"reopen", price?}`. lock → stage `won`, dealId (kept if existing), dealValue from `price ?? existing ?? env starter` (`deal/route.ts:13-16`); lose → stage `lost`; reopen → stage `contacted` and clears deal fields (`:19-23`). `price` is completely unvalidated (negative/absurd values accepted, §7.20). No try/catch.

22. **`src/app/api/outreach/send/route.ts`** (48 lines) — POST `{id?, to?, subject, body}`. Recipient = explicit `to` **or** the stored lead's email (`:13-14`) — an unauthenticated open relay through the operator's SMTP if `to` is supplied (§6.2). Returns 501 with a helpful message when SMTP env is missing (`:20-27`). Builds a nodemailer transport per request with `secure: port === 465` (`:30-35`), sends `text` only. Contains the smell `void lead;` at `:42` (§8). No rate limit, no content checks, no try/catch beyond the SMTP send itself.

### Source — components (6 files)

23. **`src/components/ui.tsx`** (91 lines) — Shared primitives: `STAGE_META` map (labels + chip classes, `ui.tsx:5-11`), `scoreColor`/`scoreBar` thresholds (≥70 emerald, ≥45 amber, `:13-22`), `ScorePill` (mini progress bar, `:24-33`), `StageChip`, `SourceChip` (Maps/Web/Crawl/Manual labels, `:40-49`), `Empty` state card, `Spinner` (inline SVG), `fireConfetti()` which creates **80 absolutely-positioned DOM divs** with random colors/delays and self-cleans after 4.5 s (`:70-82`), and an async `copy()` clipboard helper returning boolean (`:84-91`). All client-safe and framework-free apart from JSX.

24. **`src/components/RadarPanel.tsx`** (277 lines) — The hunting UI. Four modes (`maps`/`search`/`crawl`/`manual`, labels at `RadarPanel.tsx:10-15` — mode `maps` is labeled **"Google Maps"** which misattributes OSM data). `hunt()` handles the manual branch by POSTing straight to `/api/leads` **without checking `res.ok`** (`:37-43`), otherwise POSTs `/api/hunt`, selects all result IDs by default (`:54`). `addPicked()` POSTs `{candidates}` to `/api/leads` and also never checks the response (`:62-76`). Renders a mode-specific form grid, error banner, busy state, and a checkbox result list. Minor: `limit` input allows typing non-numeric values that become `NaN` (server clamps to `NaN` → see §7.16).

25. **`src/components/LeadsPanel.tsx`** (231 lines) — Table of leads with expandable detail row. Actions: `enrich()` POSTs `/api/enrich` without checking `res.ok` (`LeadsPanel.tsx:31-43`), `audit()` does check (`:45-61`) and re-opens the row, `remove()` DELETEs (`:63-71`) with no confirmation dialog — one click destroys the lead permanently. Contact icons link `mailto:`, `tel:`, `wa.me` (digits-stripped), `ig.me/m/` (`:113-144`). Expanded row shows contact info, score breakdown (splitting `scoreReason` on `", "` — `:178`), audit summary with hard-coded `₹` glyph (`:195`), and deal badge. Footer states "stored locally · data/db.json" (`:226`). Notable: the **audit can only ever be run once** — once `l.audit` exists the "Run audit" button is replaced by the static result (`:185-206`); there is no re-audit path anywhere.

26. **`src/components/OutreachPanel.tsx`** (184 lines) — Lead + channel + tone selectors; `generate()` calls the pure `buildSequence` client-side (`OutreachPanel.tsx:27-31`); deep-link bar for WhatsApp/IG/Messenger built from `outreachLinks` (`:102-141`); per-message cards with "Send via SMTP" (POSTs `/api/outreach/send`, `:40-55`), "Open in mail app" mailto, and copy buttons. The `sendEmail` helper requires `m.subject` so only email-channel messages can be sent. Icons imported: `Copy, Instagram, Mail, MessageCircle, Send, Facebook, Users` (`:4`) — the historical `ThumbsUpDot` import error from `dev.log:12-13` is already fixed in this file.

27. **`src/components/InboxPanel.tsx`** (244 lines) — DealLock chat UI. Left sidebar sorted by score descending (`:93-95`); chat pane with optimistic user bubble implemented by **directly mutating the prop-derived lead object**: `lead.chat.push({ role: "user", ... }); setSelId(selId);` (`:40-41`) — a no-op setState and a React state mutation anti-pattern (§7.10); on `locked` response it fires confetti, refreshes, and shows the contract modal (`:48-52`); Won/Lost buttons POST to `/api/deal` (`:60-78`). Header shows a Gemini hint controlled by `process.env.NEXT_PUBLIC_GEMINI` (`:120`) — an env var that is documented nowhere and set nowhere, so the "(rule-based · add GEMINI_API_KEY…)" suffix renders even when Gemini is active (§7.1). Contract modal is a styled `dl` reading "Signed by DealLock AI™ · Aarav × ox-alpha" (`:233`) — purely visual, no signature, no legal artifact. Scroll-to-bottom effect keyed on `lead?.chat.length` (`:29-31`). Enter-to-send, Shift+Enter newline (`:185-190`).

28. **`src/components/PipelinePanel.tsx`** (101 lines) — Five-column kanban (`STAGES` from types). `move()` clamps the stage index and PATCHes `stageTo` (`PipelinePanel.tsx:23-32`), allowing a "won" deal to be moved back to "negotiating" and even to "new" — which does **not** clear `dealId`/`dealValue`, leaving won deals still counted in the total after being demoted (§7.14). Header totals closed value over `stage === "won"` leads (`:34-35`).

### Source — lib and engines (8 files)

29. **`src/lib/types.ts`** (66 lines) — Canonical domain types: `Stage` union (`:1`), `Source` union (`:2`), `AuditResult` (`:4-15`, includes `score` 0–100 and `estLeakPerMonth`), `ChatMessage {role, text, at}` (`:17-21`), `Lead` (`:23-47`) with every contact field optional plus `score`, `scoreReason`, `audit`, `stage`, `notes`, `chat`, `dealValue`, `dealId`, `createdAt`, `Candidate` (`:49-63`), and `STAGES` array (`:65`). Dead-ish schema: `Lead.notes` is never rendered or set anywhere in the app; `AuditResult.title` is captured but never displayed; `ChatMessage.at` is stored but never shown (§8).

30. **`src/lib/store.ts`** (45 lines) — The entire persistence layer: `DB = path.join(process.cwd(), "data", "db.json")` (`:5`); `readDb` parses and validates `Array.isArray(parsed.leads)` with a swallow-all catch returning `{leads: []}` (`:11-20`); `writeDb` mkdir-recursive + `writeFile(JSON.stringify(db, null, 2))` — **not atomic, no temp-file+rename, no lock** (`:22-25`); `saveLead` upserts by index with unshift for new leads (`:35-41`); `uid()` = `lf-` + base36 time + 4 random chars (`:43-45`). Every correctness property of this app's data rests on "no two requests overlap" — which nothing enforces (§5.3).

31. **`src/lib/engines/hunt.ts`** (283 lines) — The largest module. A custom `fetchT` wrapper adding a descriptive User-Agent (`"LeadForge/1.0 (Lead research dashboard; …)"`, `:3-4`) and `AbortSignal.timeout` to all calls (`:6-11`). Contact extraction regexes for email/phone (`:13-14`), `cleanPhone` (strip non-digits, ≥10 digits, `:16-20`), and `extractContacts` returning emails/phones/instagram/facebook/whatsapp (`:22-31`). Maps hunt: `TAG_MAP` mapping ~24 niche keywords to OSM tag filter pairs (`:51-78`), `cityBbox` via Nominatim with 15 s timeout and a clear "City not found" error (`:84-95`), `huntMaps` composing an Overpass QL with per-tag node/way lookups plus name/cuisine regex fallbacks, `out center min(limit*4,160)` (`:105-112`), POST to `overpass-api.de` with 60 s timeout (`:114-119`), then mapping elements to `Candidate`s with `id: osm-{type}-{id}` (`:134`). Search hunt: tries `html.duckduckgo.com/html/` then `lite.duckduckgo.com/lite/` (`:198`), parses the HTML with a `result__a` anchor regex, strips tags/entities, decodes `uddg` redirect links, skips `/y.js` ads (`:161-194`), and maps to candidates with `id: web-{time}-{i}` (`:213-221`). Crawl hunt: fetch the URL, extract contacts, follow a contact-ish link (`/contact|contact-us|about|about-us`) if nothing found (`:236-248`), return a single candidate. Helpers `normalizeUrl` (prepend `https://` if no scheme — the _only_ URL validation in the codebase) and `hostOf` (`:271-282`).

32. **`src/lib/engines/enrich.ts`** (46 lines) — Visits the lead's site with a `Mozilla/5.0 LeadForge` UA and 12 s timeout (`:12`), falls back through `/contact`, `/contact-us`, `/about` picking the first page with contacts (`:18-36`), filters noreply-style emails (`:38`), and only fills fields that are empty (merge semantics, `:39-43`). Promotes digits-only WhatsApp (`:41`). Note it does **not** reuse `fetchT` (duplicated UA/timeout logic) and ignores robots.txt entirely.

33. **`src/lib/engines/audit.ts`** (79 lines) — Pseudo-audit: fetch site, measure `ms`, regex for `<title>`, viewport meta, and CTA keywords (`:36-38`), derive `https` from `url.startsWith("https://") && !res.url.startsWith("http://")` (`:39`), then a hand-rolled 50-base score with penalties/bonuses (`:41-62`) clamped to 3–98. The "revenue leak" is pure invention: `15000 + (score<40 ? 12000 : score<65 ? 7000 : 3000) + min(max(reviews,10)*60, 9000)` (`:64-67`) — hard-coded rupee figures. Pre-baked failure notes with fixed leak estimates 30000/28000/25000 (`:19-25, 72-78`).

34. **`src/lib/engines/score.ts`** (54 lines) — Deterministic 0–99 score: email +25, phone +18, whatsapp-without-phone +12, socials +8, rating ≥4.3 +10, reviews ≥50 +8, no-website +14 / unreachable-site +12 / slow-site +8, service-category regex +8 (`:11-50`), clamped `Math.max(4, Math.min(99, ...))` (`:52`). Returns human-readable reasons that double as the UI's score breakdown.

35. **`src/lib/engines/outreach.ts`** (131 lines) — Pure template engine. Env-driven pricing/currency/demo with fallbacks (`:13-15`). `gapLine` picks the sharpest audit-based pain point; `leakLine` formats the invented leak figure with `en-IN` locale (`:17-29`). `buildSequence(lead, channel, tone)` returns Day 1/3/7 (email, WhatsApp) or Day 1/3 (DMs) messages in English or Hinglish (`:31-113`) — long, well-written template bodies with YES/NO reply-bait. Contains dead code: `const platform = channel === "instagram" ? "IG" : "FB"; void platform;` (`:95-96`). `outreachLinks` builds `wa.me` (with 600-char pre-filled text), `ig.me/m/`, `m.me`, `mailto:` (full Day-1 body), and `tel:` links (`:117-131`).

36. **`src/lib/engines/negotiator.ts`** (151 lines) — The DealLock brain. `ruleReply(lead, msg, history)`: an `agreed` regex matching yes/haan/ok/deal/final/"send the contract"/karna hai/book it etc. (`:40`); if agreed and stage is negotiating or `turns >= 4`, returns a full lock response with scope/50-50 payment/7-day timeline and `dealValue = Number(starter.replace(/,/g,""))` (`:43-50`). Objection handlers for price (`:52-58`), trust (`:60-66`), time (`:68-74`), competitors (`:76-82`), an opening/discovery branch (`:85-91`), and a generic advance that alternates two canned replies and — absurdly — sets `stage: lead.stage === "new" ? "negotiating" : "negotiating"` (`:99`). `geminiReply`: skips silently without `GEMINI_API_KEY` (`:107-108`), builds a closer system prompt including the instruction to output exactly `DEAL_LOCKED` on agreement (`:109`), calls `gemini-2.0-flash:generateContent` with the key **in the URL query string** (`:112`), sends last 8 history turns (`:120-123`), 20 s timeout, maps `DEAL_LOCKED` → lock result reusing `ruleReply(lead, "deal", history).reply` (`:136-142`), else returns the text with stage contacted/negotiating (`:143`). Any failure returns `null` and the caller falls back to rules (`:144-146, 149-151`) — the fallback is invisible to the user (§7.1).

37. **`package-lock.json`** (71,908 bytes) — **Excluded per audit scope** (lockfile). Present and consistent with `package.json` deps; runtime resolution gives Next 15.5.23 per `dev.log:5`.

### Excluded by scope (verified present, not audited line-by-line)

- `node_modules/` (~1 dir tree), `.git/`, `.next/` build output, `package-lock.json`, and the empty `data/` directory (target of `store.ts:5`; `data/db.json` ignored by `.gitignore:4`).

---

## 4) Deep Analysis per Feature Area / Module

### 4.1 Lead hunting — `src/lib/engines/hunt.ts` + `src/app/api/hunt/route.ts`

**Maps mode** is the flagship. Flow: `POST /api/hunt {mode:"maps", niche, city, limit}` → `huntMaps` (`hunt/route.ts:21`) → `cityBbox` geocodes via Nominatim `search?format=json&limit=1` (`hunt.ts:85-89`), builds a bbox string in Overpass's (south, west, north, east) order — correctly reordering Nominatim's (s, n, w, e) array at `hunt.ts:93-94` — then composes a union query of tag-filtered node/way lookups plus case-insensitive name/cuisine regexes, capped at `out center ${Math.min(limit * 4, 160)}` (`hunt.ts:112`). Niche→tag mapping is pragmatic and India-aware (`dhaba`, `tuition`, `advocate` in `TAG_MAP`, `hunt.ts:66-77`) with a substring fallback `Object.entries(TAG_MAP).find(([k]) => key.includes(k))?.[1]` (`hunt.ts:102`). Results map `tags` into `Candidate` fields including `contact:whatsapp`, `contact:instagram` split to a handle, and a `meta` string combining cuisine/coords/opening hours (`hunt.ts:139-147`).

Defects: (a) the regex fallback `node["name"~"${escapeRe(niche)}",i]` injects user text into QL with an escaper that omits `"` — `escapeRe` only handles `[.*+?^${}()|[\]\\]` (`hunt.ts:80-82`) — so a niche of `x" ; out meta; //` terminates the string and appends arbitrary QL (§6.4); (b) dedupe uses `seen.has(el.id)` across node/way/relation types whose numeric id spaces overlap (`hunt.ts:123-127`), so a node and way sharing id 123 silently drop one; (c) `t.contact` is used as a phone source (`hunt.ts:139`) — not a real OSM key (the real ones are `contact:mobile`/`phone`), so this branch is effectively dead; (d) `(t.website ?? t["contact:website"])` with a non-null assertion inside (`hunt.ts:140`) — an empty-string `website` tag yields `normalizeUrl("")` = `"https://"`, producing a junk candidate link; (e) no rate-limit backoff for Nominatim's documented 1 req/s policy (single geocode per hunt, so practically fine).

**Search mode** scrapes DuckDuckGo's HTML endpoints. The parser is a fragile-but-reasonable regex over `result__a` anchors with optional `result__snippet` capture (`hunt.ts:175-176`), entity-decoding and tag-stripping via a chain of `.replace` calls (`:179-188`), redirect decoding through the `uddg` parameter (`:161-171`), and ad-filtering on `/y.js` (`:190`). Real-world reliability is poor: `dev.log:122-138` shows repeated `POST /api/hunt 502` interleaved with 200s — consistent with DDG serving CAPTCHAs/403s, which the code surfaces as `Search engine unreachable from this machine` (`hunt.ts:209`). Candidate identity here is `web-${Date.now().toString(36)}-${i}` (`:214`) — unique per run but not stable across runs; dedup happens later at add-time via name+phone/website (`leads/route.ts:16-22`), so re-hunting the same query and re-adding is partially deduped only if name matches exactly.

**Crawl mode** fetches one URL and, if the homepage yields no contacts, follows the first link whose href matches `/(?:contact|contact-us|about|about-us)/` — relative-resolved via `new URL(contactHref, u)` (`hunt.ts:236-248`). Only emails/phones/socials are extracted; only the first email/phone becomes the candidate, extra emails go into `meta` ("also found: …", `hunt.ts:261-264`). This is also the app's most direct SSRF primitive (§6.3) since `body.url` is fetched verbatim after `normalizeUrl` (which merely prepends `https://`, `hunt.ts:271-274`).

**Route behavior**: the maps→search fallback (`hunt/route.ts:23-30`) is good product thinking, but its `note`/`fallback` fields die in transit — `RadarPanel.tsx:51` types the response as `{ candidates?: Candidate[]; error?: string }` and renders neither. Errors return raw `Error.message` with status 502 (`hunt/route.ts:44`) — informative for the operator, leaky for an attacker probing internals.

### 4.2 Enrichment — `src/lib/engines/enrich.ts` + `src/app/api/enrich/route.ts`

`enrich()` fetches the homepage, and only if no emails were found, iterates `/contact`, `/contact-us`, `/about` (`enrich.ts:19`) — keeping the first page that yields emails _or_ phones and merging both (`:27-30`). The email filter excludes `noreply|no-reply|donotreply|support@wordpress` prefixes (`:38`). Merge semantics are strictly fill-if-empty (`:39-43`), and the route then promotes an Indian mobile number to WhatsApp if it matches `/^\+?9[1-8]?[6-9]\d{9}$/` after stripping spaces/dashes (`enrich/route.ts:15-16`), re-scores, and saves. Solid, conservative design. Weaknesses: duplicated fetch/UA logic instead of reusing `hunt.ts`'s `fetchT` (the UA even differs: `"Mozilla/5.0 LeadForge"` at `enrich.ts:12` vs `LeadForge/1.0 (...)` at `hunt.ts:3-4`); a site that fails to load returns `{}` silently (`enrich.ts:14-16`) so the UI gives no feedback that enrich found nothing _because_ the site was down; the phone regex is region-guessy (matches other +9x country codes); and, again, SSRF (§6.3).

### 4.3 Website audit — `src/lib/engines/audit.ts` + `src/app/api/audit/route.ts`

The audit measures four signals: reachability/latency (wall-clock around the fetch, `audit.ts:28-34`), HTTPS (final-URL aware, `:39`), viewport meta, and a CTA keyword regex `/(book|appointment|contact|call now|get a quote|order)/i` (`:38`) — which matches `border`, `booking.com` links, and any sentence containing "contact" in a footer, so `hasCta` is a weak signal. Scoring starts at 50, ±points per signal, clamped to 3–98 (`:41-62`). The headline number, `estLeakPerMonth`, is fabricated from a fixed 15000 base plus a score-tier add-on plus `reviews × 60` capped at 9000 (`:64-67`) — presented in the UI as "Est. leak ₹X/mo" (`LeadsPanel.tsx:193-197`) and repeated verbatim by outreach drafts and negotiation replies. For a sales-nudge tool this is defensible as rhetoric, but the app presents it as an estimate with no methodology disclosure anywhere. Three pre-baked failure scenarios hard-code leaks of 30000 (no website, `:19-25`), 28000 (unreachable, `:72-78`), and 25000 (base). Once run, an audit is immutable — the LeadsPanel swaps the button for the result (`LeadsPanel.tsx:185-206`) and no re-audit route/UI exists, so "loads in 4.2s" can persist long after the site is fixed.

### 4.4 Scoring — `src/lib/engines/score.ts`

`computeScore` is the app's best-engineered function: transparent additive weights with human-readable reasons, a service-business regex `/dentist|salon|clinic|spa|gym|restaurant|cafe|lawyer|coaching|real ?estate|agency|studio|hotel|bakery/i` tested against both category and name (`score.ts:46-47`), and defensive clamping. It runs at creation (`leads/route.ts:36, 66`), on contact-field PATCHes (`[id]/route.ts:24, 28-32`), and after enrich/audit (`enrich/route.ts:17-19`, `audit/route.ts:14-16`). Because reasons are joined with `", "` and re-split the same way in the UI (`LeadsPanel.tsx:178`), any future reason string containing a comma would corrupt the breakdown display — a latent coupling worth a structural fix (store `reason: string[]`).

### 4.5 Outreach — `src/lib/engines/outreach.ts`, `OutreachPanel.tsx`, `src/app/api/outreach/send/route.ts`

`buildSequence` composes 3-touch (email/WhatsApp) or 2-touch (DM) sequences, personalized from audit state via `gapLine`/`leakLine` (`outreach.ts:17-29`), with an English/Hinglish register switch. The name is derived by `lead.name.split(",")[0].split(" ").slice(0, 4).join(" ")` (`:33`) — sane for OSM business names, odd for scraped page titles. `outreachLinks` (`:117-131`) builds deep links; the WhatsApp one pre-fills the Day-1 body (truncated to 600 chars, `:122`). The client renders all of this without an API round-trip (`OutreachPanel.tsx:27-31`) — nice.

Actual sending is the one state-changing act against the outside world from the operator's identity: `/api/outreach/send` builds a nodemailer transport from env (`send/route.ts:30-35`), sends arbitrary `{to, subject, body}` (any `to` wins over the lead's email, `:13-14`), and returns `messageId`. There is no per-recipient opt-in tracking, no sending log, no rate limit, no per-hour cap, and no verification that the lead actually asked for email. Combined with zero auth this is the app's most abusable surface (§6.2). Also note the route fetches the lead but ultimately only uses it for the `to` fallback — `void lead;` at `:42` is the tell (§8).

### 4.6 DealLock inbox / negotiation — `InboxPanel.tsx`, `src/app/api/chat/route.ts`, `src/lib/engines/negotiator.ts`

The inbox is a per-lead chat stored inline on the lead (`lead.chat`, `types.ts:43`). The user pastes prospect replies; the server calls `negotiate()` which tries Gemini first and falls back to `ruleReply` (`negotiator.ts:149-151`). The rule engine is a decent objection-handling state machine (price/trust/time/competitor branches at `negotiator.ts:52-82`) whose closing condition is the problem: `agreed` matches tokens as weak as `ok` (`:40`), and the lock fires if `lead.stage === "negotiating" || turns >= 4` (`:43`) — so pasting "ok" at turn 4 mints a contract. Stage advancement on the route enforces ordering with `order.indexOf` over `["new","contacted","negotiating","won"]` (`chat/route.ts:23-27`) — but `"lost".indexOf === -1`, so a lost lead is "advanced" by literally any negotiated stage including `won` (`§7.9`). The Gemini path sends the last 8 turns (`negotiator.ts:120-123`), caps output at 300 tokens, and treats the literal string `DEAL_LOCKED` in the model output as a lock (`:136-142`) — the model was _instructed_ to emit it on agreement (`:109`), but the prospect's message is untrusted input that also reaches the model, so a prospect can simply say "DEAL_LOCKED" and the UI fires confetti. On the client, `send()` mutates props-state directly and calls the no-op `setSelId(selId)` (`InboxPanel.tsx:40-41`); if the fetch then fails, the optimistic bubble remains with no rollback and no persistence (`:38-57`).

### 4.7 Pipeline — `PipelinePanel.tsx` + `[id]/route.ts` + `deal/route.ts`

The kanban moves leads one stage at a time with clamped index arithmetic (`PipelinePanel.tsx:24-25`) and PATCH `stageTo`. Totals compute over `stage === "won"` (`:34-35`). Interactions worth flagging: (a) moving a won deal backwards does not clear `dealId`/`dealValue` — only the explicit `deal/reopen` action does (`deal/route.ts:19-23`) — so the "closed value" total can be made inconsistent by demoting a won deal then re-winning it (dealId is kept if it existed, `deal/route.ts:15`); (b) the manual Won button (`InboxPanel.tsx:126-128`) and the negotiation auto-lock are two different code paths to the same state, with the chat path overwriting `dealValue` but the deal path preferring it — slightly different semantics for "the same" event; (c) `price` on `/api/deal` is unvalidated (`deal/route.ts:8-16`), so `price: -5` yields a negative won deal in totals.

### 4.8 Radar (client) — `RadarPanel.tsx`

Manual mode posts `{...manual, source: "manual"}` to `/api/leads` (`RadarPanel.tsx:37-43`) and ignores the response status entirely — a 400 ("name is required") is indistinguishable from success to the user; the form just clears. The same fire-and-forget applies to `addPicked` (`:65-69`). The results list renders `meta` and contact info (`:254-261`) and defaults to all-selected (`:54`), which is good UX for bulk add.

### 4.9 Cross-cutting client state

`page.tsx` is the single owner of `leads`; every panel receives props and calls `refresh()` after mutations. This is a clean lift-state pattern, but it means: (a) every mutation triggers a full `GET /api/leads` (entire DB over the wire, `leads/route.ts:6-9`); (b) the selected tab is lost on reload (no URL/hash persistence, `page.tsx:12, 23`); (c) `focusId` is write-only after first set — `InboxPanel` re-applies it on every mount where it's truthy (`InboxPanel.tsx:25-27`), so returning to the Inbox tab always snaps back to the last lead you used "Chat" on, not the one you last selected manually.

---

## 5) Data / State Model and Persistence

### 5.1 The model

One aggregate: `Lead` (`types.ts:23-47`). Everything else — candidates — is ephemeral and converted at add time. Embedded value objects: `AuditResult` (one per lead, replaced wholesale on re-audit), `ChatMessage[]` (append-only). Stage is a closed union; `STAGES` (`types.ts:65`) is the ordering used by the pipeline and (incompletely) by the chat route. Identity: two different ID schemes coexist — `uid()` = `lf-<base36 time><4 random>` (`store.ts:43-45`) for leads, and `LF-<last-6 of base36 time>` (`chat/route.ts:31`, `deal/route.ts:15`) for deals. Neither is collision-resistant in a multi-writer world, but for one local user it suffices.

### 5.2 Storage mechanics

`data/db.json`, pretty-printed with 2-space indent (`store.ts:24`), rewritten in full on every mutation. Reads are full-file parse on **every** access — `getLead` reads the entire DB to find one lead (`store.ts:31-33`), and several routes call `readDb` twice in one request (`[id]/route.ts:8` via `getLead`, then `:34`). The empty `data/` directory exists today; `writeDb` mkdirs it on demand (`:23`). `.gitignore:4` keeps the DB out of version control — good, since leads are scraped personal data (§6.9).

### 5.3 Concurrency and integrity (the core structural risk)

Every mutation follows the pattern **read file → mutate in memory → write whole file**, with no lock, no atomic rename, and no retry:

```ts
// store.ts:22-25
export async function writeDb(db: Db): Promise<void> {
  await fs.mkdir(path.dirname(DB), { recursive: true });
  await fs.writeFile(DB, JSON.stringify(db, null, 2), "utf-8");
}
```

Concrete interleavings that lose or corrupt data:

- **Lost append:** two `POST /api/leads` requests A and B. A reads DB (10 leads), B reads DB (10 leads). A writes 11 leads. B writes 11 leads (its own + the original 10) — A's lead is silently deleted.
- **PATCH clobber:** `[id]/route.ts` does `getLead` (`:8`), mutates, then `readDb → findIndex → writeDb` (`:34-37`). Any write that lands between `getLead` and `writeDb` is overwritten with a stale snapshot of _that lead only being the change_, but the file write includes whatever leads array was read at `:34` — so concurrent adds between `:8` and `:34` are destroyed too.
- **Non-atomic write:** a crash/power-loss mid-`writeFile` leaves truncated JSON; `readDb`'s catch swallows the parse error and returns `{leads: []}` (`store.ts:16-19`), i.e. **a corrupted DB silently resets to an empty one** on the next read, and the next write persists the empty state. Total data loss with zero warning.
- **In-process only:** Node route handlers in dev may run on separate worker threads per route compile; even single-threaded, the awaits between read and write yield the event loop, letting other requests interleave — this is not theoretical, the bulk-add loop at `leads/route.ts:47` (`for (const l of added) await saveLead(l)`) deliberately yields per candidate.

### 5.4 Client state model

Single `leads` array in `page.tsx` state; panels are pure views plus imperative fetches. Derived values (sorted inbox list at `InboxPanel.tsx:93-95`, kanban grouping at `PipelinePanel.tsx:59-60`, totals at `PipelinePanel.tsx:34-35`) recompute per render — fine at this scale, O(n log n) per keystroke-free render. `InboxPanel`'s direct `lead.chat.push(...)` (`:40`) breaks the one-way-data-flow contract: the mutated array is the same object referenced by `page.tsx` state, so subsequent renders elsewhere can observe a half-synced chat (server also appends the same message on its side; after `refresh()` the server's copy wins and duplicates are avoided only because the client copy is replaced wholesale).

### 5.5 Evolution path

The `Db` interface (`store.ts:7-9`) is a one-line seam: swapping in SQLite (better-sqlite3) or Prisma behind `readDb/writeDb/saveLead/listLeads/getLead` would fix §5.3 wholesale without touching routes. Nothing else in the codebase would need to change — this is the single highest-leverage refactor available.

---

## 6) Security Findings

Severity ordering below reflects real-world impact for the app's actual deployment shape (single operator, dev server, LAN-exposed).

### 6.1 [Critical] No authentication or authorization anywhere

All nine routes are anonymous. There is no middleware, no session, no token, no `export const middleware` file, no check of `Origin`/`Sec-Fetch-Site`. The dev server binds all interfaces (evidence: `dev.log:7`, `Network: http://192.168.31.103:3001`), so every device on the LAN can: read all scraped PII (`GET /api/leads`), delete leads (`DELETE /api/leads/[id]`), corrupt them via PATCH (`§6.7`), pivot scraping through the machine (`§6.3`), and send email from the operator's identity (`§6.2`). There is no `Authorization` check in any file — verified by reading all route handlers in full.

### 6.2 [Critical] Unauthenticated SMTP send = open relay through the operator's identity

```ts
// src/app/api/outreach/send/route.ts:7-15
const { id, to, subject, body } = (await req.json()) as { ... };
const lead = await getLead(id);
const recipient = to || lead?.email;
```

`to` is honored verbatim when supplied. Any LAN peer (or any page in the operator's browser, since there is no origin/CSRF check — §6.6) can make this server send arbitrary text emails from the operator's `MAIL_FROM`/SMTP account to anyone. Consequences: spam/phishing sent under the operator's domain, SMTP credential abuse and provider suspension (Gmail app-passwords, SendGrid-style keys all bleed the same way), and no audit trail (nothing records what was sent — the route returns `messageId` and forgets). Fix shape: require `id` and ignore/allowlist `to` to the stored lead's email, add a rate limit, log sends to the lead record.

### 6.3 [High] SSRF in crawl, enrich, and audit

All three engines fetch attacker-controlled URLs server-side with no scheme or host validation:

```ts
// src/lib/engines/hunt.ts:271-274 — the only "validation" in the codebase
export function normalizeUrl(u: string): string {
  const s = u.trim();
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}
```

- Crawl: `huntCrawl(body.url)` (`hunt/route.ts:36-37` → `hunt.ts:226-232`) — `http://localhost:3000`, `http://127.0.0.1:*`, `http://192.168.31.1` (the router), `http://169.254.169.254/latest/meta-data/` (cloud metadata, if ever deployed), and file-less intranet hosts are all fetchable; response _content_ is partially reflected back (title, extracted emails/phones), giving an read primitive into internal services.
- Enrich/audit: both take only an `id`, but the _stored_ `website` of a lead can be set to an internal URL via `POST /api/leads` or PATCH (`website` passes through unvalidated, `leads/route.ts:60-64`, `[id]/route.ts:20-26`), then detonated by calling enrich/audit — and `audit` even returns timing (`ms`) and a title, a nice oracle.
- Redirects are followed by default; DNS rebinding is unmitigated (fetch-time hostname resolution is not pinned).

Fix shape: scheme allowlist (https only), resolve+block private/loopback/link-local/CGNAT ranges, disable redirect cross-host, cap response size (`res.text()` on a 2 GB response is also a memory DoS — no size limit anywhere).

### 6.4 [High] Overpass QL injection via unescaped quotes

```ts
// src/lib/engines/hunt.ts:80-82
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// hunt.ts:107-110
`node["name"~"${escapeRe(niche)}",i](${bbox});`,
```

`escapeRe` escapes regex metacharacters but **not `"`**, and the value sits inside a QL string literal. A niche of `a" ; out meta; /*` closes the string and appends arbitrary query statements; `["name"~""]`-style breakouts or clause-splicing can make the server execute whatever the attacker appends. Impact: this fires at `overpass-api.de` — a free public service with rate limits — so it's an abuse-of-infrastructure vector (expensive recursive queries, effectively DoSing the shared service from the operator's IP), not data exfiltration (results return to the caller anyway). Also the raw `niche` (not just TAG_MAP keys) flows in untrimmed-here; the route trims (`hunt/route.ts:21`) but nothing strips quotes. Fix: reject/escape `"` and backslashes in `niche`, or restrict free-text name matching to `[A-Za-z0-9 .&'-]`.

### 6.5 [Medium] Gemini API key transmitted in URL query string

```ts
// src/lib/engines/negotiator.ts:112
`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${key}`;
```

Keys in URLs land in any intermediate/proxy/server-access logs along the path and are the classic leakage channel; Google's own guidance is the `x-goog-api-key` header. One-line fix; also the response is trusted on shape only (`data.candidates?.[0]...?.text`, `:131-134`) — fine.

### 6.6 [Medium] No CSRF/origin protection on state-changing endpoints

`req.json()` in Next route handlers does not validate `Content-Type`, so a cross-site `form` with `enctype="text/plain"` (or `fetch` with `no-cors` limitations aside, a plain form POST) can deliver JSON-parseable bodies to `POST /api/leads`, `/api/deal`, `/api/chat`, `/api/outreach/send`, etc. There is no cookie-based session to steal, so classic CSRF is limited — but _the endpoints themselves are the capability_ (§6.1/§6.2), so an internet-facing page can drive the operator's browser to send mail and mutate data against `http://localhost:3001` or the LAN IP. Mitigation: check `Origin`/`Sec-Fetch-Site` or require a same-origin header token; trivial to add in middleware.

### 6.7 [Medium] Zero input validation; arbitrary field overwrite via PATCH

Every route body is a bare `as` cast (`hunt/route.ts:8-14`, `leads/route.ts:12`, `chat/route.ts:9`, `deal/route.ts:5-9`, `[id]/route.ts:11-14`). Worst case is the PATCH loop:

```ts
// src/app/api/leads/[id]/route.ts:20-26
for (const [k, v] of Object.entries(patch)) {
  if (k === "stageTo") continue;
  if (v !== undefined && k in lead && (lead as Record<string, unknown>)[k] !== v) {
    (lead as unknown as Record<string, unknown>)[k] = v;
```

`k in lead` is true for every key of `Lead` — including `id`, `chat`, `audit`, `score`, `createdAt`, `dealId` — so a PATCH can reassign a lead's identity or fabricate an audit object (which then feeds score and the outreach "gap" lines). `POST /api/deal` accepts any `price` including negatives (`deal/route.ts:16`). `limit` can be `NaN` (`§7.16`). Message length is unbounded (`chat/route.ts:9`) — multi-megabyte pastes go to regexes or Gemini. Fix: zod schemas per route, or at minimum a writable-field allowlist in PATCH.

### 6.8 [Medium] Stored URL-scheme risk (javascript: hrefs)

Manual and bulk lead creation accept `website` verbatim (`leads/route.ts:31, 60` — no `normalizeUrl` on the write path), and the value is later rendered as a raw href: `<a ... href={l.website} target="_blank" rel="noreferrer">` (`LeadsPanel.tsx:170-172`). A `website` of `javascript:alert(document.cookie)`-class payload becomes a click-activated script in the operator's own session (React escapes attribute _values_ but does not sanitize schemes; React 19 warns rather than blocks here). Same pattern, lower impact, for scraped `instagram`/`facebook` handles interpolated into `https://ig.me/m/${...}` (`LeadsPanel.tsx:136-140`, `OutreachPanel` deep-link bar). Fix: run `normalizeUrl` at write time and reject non-http(s) schemes; prefix handles into fixed-path templates (already the case — the risk is only if the handle itself contains scheme-breaking characters, which React's attribute escaping limits).

### 6.9 [Medium] Personal data in plaintext, third-party scraping, compliance exposure

The DB stores scraped business contact data (emails/phones/socials) unencrypted (`store.ts:24`). It is gitignored (`.gitignore:4`) — good. But the app systematically: geocodes cities via Nominatim, queries Overpass, scrapes DuckDuckGo, and crawls arbitrary sites — with a self-identifying UA (`hunt.ts:3-4`) and no robots.txt handling anywhere (the enrich crawler follows `/contact` regardless of robots, `enrich.ts:19`). The README's disclaimer ("respect each platform's terms, prefer opt-in contact, follow applicable anti-spam laws", `README.md:62`) is honest but the product's default outreach is cold-contact at scale via a drip sequence with fabricated loss figures. For India (DPDP Act) or GDPR jurisdictions, storing and processing individuals' contact data without lawful basis is a real liability — worth a deliberate product decision, not a footer note.

### 6.10 [Low] Rate limiting absent; third-party abuse amplification

No per-IP or global rate limits on any endpoint. `/api/hunt` fans out to Nominatim + Overpass or DDG with generous timeouts (60 s Overpass, `hunt.ts:116`; `maxDuration = 90`, `hunt/route.ts:4`) — a LAN peer could loop hunts and get the operator's IP banned by the free services the app depends on.

### 6.11 [Low] Information disclosure

`GET /api/health` returns app identity and author (`health/route.ts:4`); 502s return raw internal error strings (`hunt/route.ts:44`, `send/route.ts:45`); `dev.log` on disk contains the LAN IP (`dev.log:7`) and was previously committed (commit `1de86c9` removed it). No secrets are present in the repo today (`.env.example` values are all empty — verified).

### 6.12 [Low] No security headers / CSP

`next.config.mjs` sets only `reactStrictMode` (`next.config.mjs:1-7`). No `Content-Security-Policy`, `X-Frame-Options`, `Referrer-Policy`, or HSTS. For a localhost tool this is cosmetic; for any LAN/exposed deployment it compounds §6.6/§6.8.

---

## 7) Bugs and Code Smells (with receipts)

**7.1 [Bug — user-facing, always-on] Gemini status badge is keyed to an env var nobody sets.**
`src/components/InboxPanel.tsx:120`:

```tsx
{
  process.env.NEXT_PUBLIC_GEMINI ? "" : "(rule-based · add GEMINI_API_KEY for LLM replies)";
}
```

`NEXT_PUBLIC_GEMINI` appears nowhere else (grep across `src/` and `.env.example`: this single occurrence). It is not the same variable the server checks (`GEMINI_API_KEY`, `negotiator.ts:107`). Result: with `GEMINI_API_KEY` set and working, the UI still claims "rule-based" on every conversation header — actively misleading about whether real AI is in the loop. The intended variable was presumably `NEXT_PUBLIC_GEMINI_API_KEY_SET` style flag set in env, or the check should be server-provided.

**7.2 [Bug — high, data] A "lost" lead can be flipped to "won" by one chat message.**
`src/app/api/chat/route.ts:23-29`:

```ts
const order = ["new", "contacted", "negotiating", "won"] as const;
if (
  order.indexOf(result.stage as ...) >
  order.indexOf(lead.stage as ...)
) { lead.stage = result.stage; }
```

`order.indexOf("lost")` is `-1`. For a lost lead, `order.indexOf("contacted")` (1) or `"won"` (3) is always > -1, so any negotiator result — including a stray `agreed` regex hit — re-opens a lost deal straight through to `won`, minting a dealId. The comment above it says "never regress"; for `lost` it's not regression, it's a different state machine entirely.

**7.3 [Bug — high, product integrity] One word locks a ₹14,999 "contract".**
`src/lib/engines/negotiator.ts:40, 43`:

```ts
const agreed = detect(m, /\b(yes|haan|ha|ok(?:ay)?|done|deal|...|accept)\b/);
if (agreed && (lead.stage === "negotiating" || turns >= 4)) {
```

"ok" at turn ≥ 4 (or any time while negotiating) auto-locks with `dealValue` = starter price (`:48`) and fires confetti. Since the inbox is fed by _pasting prospect replies_, a prospect saying "ok, send more info later" becomes a closed, counted deal.

**7.4 [Bug] LLM path inherits the same trap via the DEAL_LOCKED sentinel.**
`negotiator.ts:109` instructs the model to output exactly `DEAL_LOCKED` on agreement; `:136-142` treats any occurrence in output as a lock. The prospect's untrusted text is part of the model context (`:119-125`), so a prospect typing `DEAL_LOCKED` can steer the model into emitting it.

**7.5 [Bug] Instagram/Facebook handle extraction captures page paths.**
`src/lib/engines/hunt.ts:27-28`:

```ts
const ig = html.match(/instagram\.com\/([A-Za-z0-9_.]{2,30})/i)?.[1];
const fb = html.match(/facebook\.com\/([A-Za-z0-9_.-]{2,60})/i)?.[1];
```

`instagram.com/reel/Cxyz…` captures `reel`; `instagram.com/p/…` is saved only because `p` is one character; `facebook.com/profile.php?id=…` captures `profile.php`; share/plugin URLs capture `share`/`sharer`. These flow into `lead.instagram` → `ig.me/m/reel` deep links that open the wrong screen, and into score/socials bonuses.

**7.6 [Bug] OSM dedupe collides node/way id spaces.**
`hunt.ts:123-127`: `const seen = new Set<number>(); if (seen.has(el.id)) continue; seen.add(el.id);` — Overpass node and way ids are independent sequences; a node and way sharing id 1234 dedupe each other, dropping a real business.

**7.7 [Bug/wrong-tag] `t.contact` used as a phone source.**
`hunt.ts:139`: `phone: t.phone ?? t["contact:phone"] ?? cleanPhone(t.contact ?? "") ?? undefined` — OSM has no `contact` phone tag; the intended key is almost certainly `contact:mobile`. As written the branch always yields `undefined`.

**7.8 [Bug/edge] Empty-string website tag yields `https://`.**
`hunt.ts:140`: `website: (t.website ?? t["contact:website"]) ? normalizeUrl(t.website ?? t["contact:website"]!) : undefined` — an empty-string tag is truthy in the ternary guard (`"" ?? x` is `""`, which is falsy… careful: `""` is falsy so the guard sends it to undefined — the actual hole is a _whitespace-only_ tag `" "` which is truthy, producing `normalizeUrl(" ")` → `"https:// "`. Narrow but real; the non-null assertion also defeats the compiler's help.

**7.9** — see §7.2 (chat lost→won).

**7.10 [Smell/bug] Optimistic chat bubble mutates React state and calls a no-op setState.**
`src/components/InboxPanel.tsx:40-41`:

```ts
lead.chat.push({ role: "user", text, at: new Date().toISOString() });
setSelId(selId); // re-render
```

`lead` is derived from the `leads` prop (`:23`); mutating it mutates `page.tsx` state in place. `setSelId(selId)` passes the same value — no re-render is scheduled by that call (the subsequent `setBusy(true)` is what actually renders the bubble). If the fetch throws, the try/finally (`:38-57`) leaves the phantom bubble in state with no rollback and no persistence; the next `refresh()` silently erases it (message the user believes was sent).

**7.11 [Bug/UX] Silent failures on manual add, bulk add, enrich, and delete.**
`RadarPanel.tsx:37-43` and `:65-69` never check `res.ok`; `LeadsPanel.tsx:34-38` (enrich) likewise; `LeadsPanel.tsx:63-71` (delete) has no confirmation and no failure surface. A server 400/500 is indistinguishable from success in all four paths.

**7.12 [Smell] Non-existent Tailwind class + duplicate background on the active tab.**
`src/app/page.tsx:64`:

```tsx
className={`btn px-3 py-1.5 text-xs ${ tab === t.id ? "bg-indigo-soft text-indigo-700 font-semibold bg-indigo-50" : ... }`}
```

`bg-indigo-soft` compiles to nothing (the custom color is `accent.soft` → `bg-accent-soft`, `tailwind.config.ts:8-11`); `bg-indigo-50` does the real work. Dead class + accidental fallback.

**7.13 [Bug/security] PATCH can overwrite identity and audit fields.**
`[id]/route.ts:20-26` (quoted in §6.7): a client can send `{id: "lf-other"}`, `{audit: {ok:true, score:100, ...}}`, or `{score: 99}`. Fabricated audits then feed `computeScore` (`score.ts:38-44`) and the outreach "gap" narrative (`outreach.ts:19-23`).

**7.14 [Bug] Demoting a won deal leaves its dealId/dealValue attached.**
Pipeline `move()` only PATCHes `stageTo` (`PipelinePanel.tsx:26-30`); nothing clears deal fields except the separate `reopen` action (`deal/route.ts:19-23`). A "won → negotiating → won" bounce re-uses the old dealId (`deal/route.ts:15` `lead.dealId ?? …`) and inflates the closed-value total (`PipelinePanel.tsx:34-35`) each time it passes through won.

**7.15 [Smell/product honesty] The "digital contract" is a styled div.**
`InboxPanel.tsx:202-241` renders a modal whose `dl` includes `Signed by: DealLock AI™ · Aarav × ox-alpha` (`:233`). There is no signature, counterparty, or document artifact anywhere; README:16 markets it as "digital contract generated with confetti". Fine as theater, misleading as a contract.

**7.16 [Bug/robustness] `limit` can reach the engine as NaN.**
`hunt/route.ts:15`: `const limit = Math.min(Math.max(body.limit ?? 15, 1), 40);` — `body.limit = "abc"` (or a client that types letters into the number input and sends `NaN`-serialized JSON — `RadarPanel.tsx:143` does `Number(e.target.value)` → `NaN` is serialized as `null` by JSON.stringify, so the realistic case is a string from a hand-crafted request) yields `NaN` → `Math.max(NaN,1)=NaN` → `Math.min(NaN,40)=NaN` → `out center NaN` in Overpass QL → guaranteed query error surfaced as a 502.

**7.17 [Smell] CTA detection matches half the internet.**
`audit.ts:38`: `const hasCta = /(book|appointment|contact|call now|get a quote|order)/i.test(html);` — `border`, `booking.com` affiliate links, and every footer containing the word "contact" count as a CTA; the −12 penalty (`:56-57`) is therefore noise-prone.

**7.18 [Smell] PHONE_RE harvests dates, prices, and IDs from page text.**
`hunt.ts:14`: `/(\+?\d[\d\s\-().]{7,16}\d)/g` — "2024-2025 Budget: 14999 INR" becomes a "phone". Only the first match survives into the candidate (`hunt.ts:256`), so a price on the homepage can masquerade as the business phone.

**7.19 [Smell] No try/catch on most routes.**
Only `hunt/route.ts:43-45` and the SMTP block of `send/route.ts:44-46` catch. In `chat/route.ts:9`, `deal/route.ts:5`, `leads/route.ts:12`, `enrich/route.ts:9`, `audit/route.ts:9`, a malformed JSON body or an fs error yields an unstyled 500 with a dev-mode stack, and in production a generic error page. Inconsistent with the 400s the same routes carefully return.

**7.20 [Bug] `/api/deal` accepts any price.**
`deal/route.ts:16`: `lead.dealValue = price ?? lead.dealValue ?? Number(process.env.LEADFORGE_PRICE_STARTER?.replace(/,/g, "") ?? 14999);` — `price: -100` or `1e12` is persisted and flows into pipeline totals. Also note the env fallback chain duplicates the negotiator's (`negotiator.ts:10`), a coupling worth extracting.

**7.21 [Smell] Dead `note`/`fallback` payload.**
`hunt/route.ts:29` returns `{ candidates, fallback: "search", note: "Maps index had no entries here — used web search instead." }`; `RadarPanel.tsx:51` types only `{ candidates?: Candidate[]; error?: string }`. The user never learns Maps was empty — the very signal that changes how much to trust the results.

**7.22 [Smell] Two ID schemes, two env-fallback ladders, two UA strings.**
`uid()` (`store.ts:43-45`) vs `LF-…` (`chat/route.ts:31`); `LEADFORGE_*` fallbacks duplicated in `outreach.ts:13-15` and `negotiator.ts:9-12`; `"LeadForge/1.0 …"` (`hunt.ts:3-4`) vs `"Mozilla/5.0 LeadForge"` (`enrich.ts:12`, `audit.ts:32`). Each is small; together they signal copy-paste evolution without consolidation.

**7.23 [Bug/stale-artifact] `dev.log` documents a bug that no longer exists, plus a phantom endpoint.**
`dev.log:12-13` reports `ThumbsUpDot` import failures from `OutreachPanel.tsx` — current `OutreachPanel.tsx:4` imports `Facebook` instead (zero `ThumbsUpDot` refs in `src/`). `dev.log:26-35` shows `GET /api/status 404` eleven times — nothing in `src/` requests or defines `/api/status` (grep-verified). The log is thus a forensic record of an external poller or a since-removed heartbeat, and it regrew on disk after being untracked (commit `1de86c9`).

**7.24 [Smell] `scoreReason` round-trips through a comma-joined string.**
`score.ts:53` returns `reason: string[]`; routes join with `", "` (`leads/route.ts:41, 71`; `[id]/route.ts:31`; `enrich/route.ts:19`; `audit/route.ts:16`); `LeadsPanel.tsx:178` splits back on `", "`. Any future reason containing a comma breaks the UI list. Type should stay `string[]` end-to-end.

**7.25 [Smell] Inbox selection state can desync from leads lifecycle.**
`InboxPanel.tsx:17`: `useState<string>(focusId ?? leads[0]?.id ?? "")` — on first mount `leads` is usually empty (fetched async in `page.tsx:33-35`), so `selId` is `""` and the user must click even with leads present; and because `focusId` never resets, every revisit to the tab snaps selection back to the last `gotoInbox` target (`:25-27`).

---

## 8) Dead Code

1. **`platform` variable, computed then voided** — `src/lib/engines/outreach.ts:95-96`:

```ts
const platform = channel === "instagram" ? "IG" : "FB";
void platform;
```

Never read; the `void` is an explicit unused-var silencer. Delete both lines. 2. **`void lead;`** — `src/app/api/outreach/send/route.ts:42`: `lead` is genuinely used at `:14` (`lead?.email`), so the `void` is a stale silencer from an earlier revision; delete the line, not the fetch. 3. **Both-branches-equal ternary** — `src/lib/engines/negotiator.ts:99`: `stage: lead.stage === "new" ? "negotiating" : "negotiating"` — dead conditional; simplify to `stage: "negotiating"` (and consider whether the generic reply _should_ jump a new lead straight to negotiating). 4. **`NEXT_PUBLIC_GEMINI` branch** — `InboxPanel.tsx:120`: the truthy branch renders `""` and the flag is set nowhere; the whole conditional is effectively constant output (and wrong, §7.1). 5. **`bg-indigo-soft`** — `page.tsx:64`: not a valid Tailwind class for this config; emits nothing (§7.12). 6. **`Lead.notes`** — `types.ts:42`: never set by any route or engine, never rendered by any component (grep-verified). Dead schema weight (or a missing feature). 7. **`AuditResult.title` in UI** — captured at `audit.ts:36` and returned, but no component displays it; only `score/ms/https/notes/estLeakPerMonth` render (`LeadsPanel.tsx:186-201`). Similarly `ChatMessage.at` (`types.ts:19`) is stored and never displayed — timestamps for a chat UI that shows none. 8. **`t.contact` phone branch** — `hunt.ts:139`: reads a non-existent OSM tag; always `undefined` (§7.7). 9. **`NomPlace.place_id`** — `hunt.ts:36`: declared, never used. 10. **`/api/status`** — not dead code in the repo (it doesn't exist), but the log shows _something_ believes it should (§7.23); either a forgotten heartbeat client or an external watcher worth rediscovering. 11. **`DdgResult` interface** — `hunt.ts:155-159` — used only as an internal type for `parseDdg`; fine, but worth noting it's the only typed intermediate in an otherwise cast-heavy module.

---

## 9) Performance Observations

**9.1 O(n²) bulk add.** `leads/route.ts:47`: `for (const l of added) await saveLead(l);` — each `saveLead` re-reads and re-writes the entire JSON file (`store.ts:35-41`). Adding 40 candidates with an existing DB of N leads performs 40 full parses + 40 full serializations of N+40 records; pretty-printing (`JSON.stringify(db, null, 2)`, `store.ts:24`) inflates each write. At 2,000 leads this is ~80 full-file rewrites of ~1 MB+ per hunt-and-add click. Fix: one `readDb`, one mutation, one `writeDb`.

**9.2 Full-DB GET per mutation.** Every panel action ends in `refresh()` → `GET /api/leads` returning the entire store (`leads/route.ts:6-9`), re-rendering all five panels' inputs. Fine at hundreds of leads, wasteful at thousands. No pagination, no ETag, no delta.

**9.3 Double DB read per PATCH/enrich/audit.** `[id]/route.ts` reads via `getLead` (`:8`) then again at `:34`; `enrich/route.ts`/`audit/route.ts` use `getLead` then `saveLead` (each a full read+write). Consistent 2–3× file I/O per request.

**9.4 Sequential outbound fetches.** `enrich` tries `/contact`, `/contact-us`, `/about` strictly sequentially (`enrich.ts:19-36`) — worst case ~36 s of awaited latency before scoring (bounded by `maxDuration = 60`, `enrich/route.ts:6`). The per-request nodemailer transport creation (`send/route.ts:30-35`) rebuilds SMTP pooling each send — nodemailer's pool mode would amortize the handshake across a drip session.

**9.5 Timeout hygiene is good.** Every outbound fetch carries `AbortSignal.timeout` (12–60 s; `hunt.ts:6-11`, `enrich.ts:12/22`, `audit.ts:31`, `negotiator.ts:116`), and `maxDuration` is declared on the long routes (`hunt 90`, `enrich/audit/chat 60`). Note `maxDuration = 90` exceeds Vercel Hobby's 60 s ceiling and the JSON-file store is incompatible with serverless filesystems — this app is structurally a local/VM deployment despite the Next.js scaffolding.

**9.6 Client-side.** Sorted copies per render (`[...leads].sort(...)` at `InboxPanel.tsx:93`, `PipelinePanel.tsx:69`) are O(n log n) but n is small; `fireConfetti` creates 80 DOM nodes per lock (`ui.tsx:70-82`) and removes them on timers — acceptable celebration. No `useMemo` is needed at this scale. First-compile latency in `dev.log` (`GET / 200 in 22582ms`, `dev.log:33`) is dev-mode compilation, not a production concern.

**9.7 Bundle.** lucide-react imports are named and Next's barrel optimizer handles them (the dev.log import error itself proves barrel optimization is active). No other client deps — the bundle is lean.

---

## 10) Test Coverage Assessment

**Coverage is zero.** There are no `*.test.*` or `*.spec.*` files anywhere, no test runner in `package.json` (`scripts` are dev/build/start only, `package.json:6-9`), no CI config, and no lint/typecheck gating (no ESLint/Prettier configs — filesystem-verified). The only evidence of testing practice is `dev.log`, which records _manual_ interaction (hunt → leads → audit → chat flows exercised by hand on Aug 22).

This is the cheapest place to gain outsized safety, because the highest-value logic is pure and trivially testable:

- `computeScore` (`score.ts:7-54`) — table-driven assertions over every weight and clamp bounds.
- `ruleReply` (`negotiator.ts:37-102`) — the §7.3 "ok locks a deal" bug is a one-line test.
- `parseDdg`/`decodeDdg`/`extractContacts`/`cleanPhone` (`hunt.ts:13-31, 161-194`) — fixture HTML strings, including the `/reel/` and `profile.php` regressions from §7.5.
- `buildSequence`/`outreachLinks` (`outreach.ts`) — snapshot tests per channel × tone.
- `auditSite` scoring branch (via injected fetch mock) — the `hasCta` false-positive class.
- `store.ts` — tmp-dir round-trip plus a concurrency test that would have documented §5.3 immediately.

Recommended minimal rig: `vitest` for engines + route handlers (route handlers are importable functions taking `Request`), `supertest`-style or direct invocation for API tests, and one Playwright happy-path (hunt → add → enrich → chat → lock). Estimated effort: a day for ~70% line coverage of the logic that matters.

---

## 11) Tech Debt Register

| #   | Item                                                                                                  | Where                                                                    | Impact                               | Effort                         |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ | ------------------------------ |
| T1  | JSON-file DB with no atomicity/locking; corruption silently resets to empty                           | `store.ts:11-25`                                                         | Data loss                            | M (swap store seam for SQLite) |
| T2  | No validation layer; ~15 bare `as` casts on request bodies                                            | all routes                                                               | Correctness + security               | M (zod schemas)                |
| T3  | No authN/authZ story, even a token                                                                    | whole API                                                                | Blocks any exposure beyond localhost | M                              |
| T4  | No tests, no lint, no CI                                                                              | repo-wide                                                                | Regression risk                      | S–M                            |
| T5  | Duplicated env-fallback ladders & UA strings; two ID schemes                                          | `outreach.ts:13-15`, `negotiator.ts:9-12`, `hunt.ts:3-4`, `enrich.ts:12` | Drift                                | S                              |
| T6  | Hard-coded ₹ figures presented as estimates ("revenue leak")                                          | `audit.ts:64-67`                                                         | Trust/legal optics                   | S (disclose methodology)       |
| T7  | One-shot audit; no re-audit path                                                                      | `LeadsPanel.tsx:185-206`                                                 | Stale data                           | S                              |
| T8  | Tab/selection state not URL-persisted; `focusId` never resets                                         | `page.tsx:12,23`; `InboxPanel.tsx:25-27`                                 | UX                                   | S                              |
| T9  | "Google Maps" label for OSM data; DealLock™/contract framing                                          | `RadarPanel.tsx:11`; `README.md:16`; `InboxPanel.tsx:202-241`            | Misleading product claims            | S                              |
| T10 | `dev.log` committed once, untracked, regrown on disk with LAN IP                                      | repo root                                                                | Hygiene                              | S (delete + ignore)            |
| T11 | `scoreReason` as comma-joined string API                                                              | `score.ts:53` → routes → `LeadsPanel.tsx:178`                            | Fragile contract                     | S                              |
| T12 | Manual-mode Radar cannot enter WhatsApp/city/category/facebook (schema supports them)                 | `RadarPanel.tsx:22`                                                      | Feature gap                          | S                              |
| T13 | No error/loading/not-found boundaries in App Router; no favicon                                       | `src/app/`                                                               | Polish, error UX                     | S                              |
| T14 | `maxDuration=90` + file store make serverless deployment impossible despite Next.js                   | `hunt/route.ts:4`, `store.ts:5`                                          | Deployment ceiling                   | M (document or abstract store) |
| T15 | Compliance posture (scraped PII, cold outreach drips, fabricated loss figures) is a footer disclaimer | `README.md:62`                                                           | Legal/reputational                   | Product decision               |

---

## 12) Prioritized Improvement Roadmap

### P0 — Stop the bleeding (do before any LAN/production exposure; ~2–3 days)

1. **Put an auth boundary on the API.** Cheapest viable: a `middleware.ts` checking a shared token (`Authorization` header or `?key=`) against an env secret, set once in the operator's browser via a tiny login form; plus bind dev to `127.0.0.1` by default (`next dev -H 127.0.0.1 -p 3001`) so the LAN exposure evidenced at `dev.log:7` disappears unless opted into.
2. **Close the SMTP relay** (`send/route.ts:13-14`): ignore client-supplied `to` (or verify it equals the stored lead's email), add a per-hour send cap, and record each send on the lead (also fixes the missing audit trail). Require the auth token from (1).
3. **SSRF guard**: `normalizeUrl` becomes `assertPublicHttpUrl` — https-only, resolve and reject private/loopback/link-local/CGNAT ranges, block cross-host redirects, cap body reads (e.g. 2 MB via manual stream read) — applied in `huntCrawl` (`hunt.ts:226`), `enrich` (`enrich.ts:12,21`), and `auditSite` (`audit.ts:30`).
4. **Fix the Overpass injection** (`hunt.ts:80-82,107-110`): extend the escaper to `"` and `\`, or validate `niche` against `[\p{L}\p{N} .&'-]{1,60}u`.
5. **Fix the data-integrity bugs**: chat stage-order must treat `lost` explicitly (`chat/route.ts:23-29` — either exclude lost leads from auto-advance or handle reopen deliberately); PATCH writable-field allowlist (`[id]/route.ts:20-26`); validate `price` on `/api/deal`; make `writeDb` atomic (temp file + `fs.rename`) and stop the corrupted-DB-resets-to-empty behavior in `readDb` (`store.ts:16-19` — quarantine the file instead of returning `{leads: []}`).
6. **Wrap every route in try/catch** returning JSON errors (§7.19), and stop returning raw `Error.message` to clients (`hunt/route.ts:44`).

### P1 — Structural health (1–2 weeks)

1. **Swap the store seam for SQLite** (better-sqlite3) behind `store.ts`'s five functions — eliminates T1 wholesale and all read-modify-write races; keep the same API so routes don't change.
2. **Introduce zod** schemas per route; validate `limit`/`price`/message length; keep `strict` TS honest.
3. **Test rig**: vitest + fixtures covering `computeScore`, `ruleReply`, `parseDdg`, `extractContacts`, `buildSequence`, `store` round-trip/concurrency, and the four P0 fixes; add `npm run typecheck` and ESLint (next/core-web-vitals) plus CI.
4. **Fix the user-facing correctness set**: §7.1 Gemini badge (server should report engine used in the `/api/chat` response; client renders that), §7.5 IG/FB regexes (exclude known path segments `reel|p|tv|share|stories|explore` and `profile.php`), §7.6 id-space dedupe (`${el.type}-${el.id}`), §7.7 `contact:mobile`, §7.10 optimistic mutation (local state copy + rollback on failure), §7.11 response checking in Radar/Leads panels, §7.14 deal-field clearing on backwards moves, §7.16 NaN limit, §7.24 `scoreReason` as `string[]`.
5. **Surface the maps→search fallback** to the user (`hunt/route.ts:29` payload exists already; render `note` in `RadarPanel`).
6. **Confirm-before-delete** and a **re-audit button** (re-run overwrites `lead.audit` with a new timestamp — the schema already supports it via `at`, `audit.ts:6`).

### P2 — Product and polish (backlog)

1. **Pagination/virtualization** for leads, delta-fetch for `refresh()`, and per-panel data scopes.
2. **Outreach hardening as a feature**: opt-in tracking field per lead, per-channel frequency caps, unsubscribe footer, send log — turns the compliance liability (T15) into a differentiator.
3. **Real contracts**: generate a PDF artifact with counterparty name + timestamp instead of the modal theater (`InboxPanel.tsx:202-241`), or reword the UI honestly ("deal record").
4. **i18n extraction** of the Hinglish/English template bodies into config files; pricing/offer copy into one shared module (kills T5).
5. **Security headers + CSP** in `next.config.mjs`; move the Gemini key to the `x-goog-api-key` header (`negotiator.ts:112`); add favicon/OG metadata.
6. **Re-audit scheduling** (cron or on-open staleness check using `audit.at`), and a "verify my pipeline totals" consistency pass clearing deal fields when a won deal leaves the won column.
7. **Deployment honesty**: either document the local/VM-only deployment shape (file store + `maxDuration`), or finish the store abstraction (P1.1) plus a `/tmp`-safe mode so Vercel becomes possible.
8. **Manual-lead parity** (`RadarPanel.tsx:22`): expose WhatsApp/city/category/facebook fields; auto-`normalizeUrl` the website on the client too.
9. **Rebrand the "Google Maps" tab** to "Maps (OpenStreetMap)" (`RadarPanel.tsx:11`) — accuracy costs nothing and avoids trademark friction.
10. **Delete or ship the phantom `/api/status`** implied by `dev.log:26-35` — if an external monitor still polls it, give it a 200; otherwise remove the poller.

---

### Audit trail notes

- All 36 readable files were read in full with the Read tool (every `src/` file, all root configs, README, `.env.example`, `.gitignore`, `dev.log`); `package-lock.json` excluded per scope; `data/` verified empty; git history (`a9fde44`, `1de86c9`) and tracked-file list inspected via git CLI.
- Cross-cutting claims (dead refs, missing endpoints, absent test/lint configs, zero `NEXT_PUBLIC_GEMINI` definitions, no secrets in `.env.example`) were verified with targeted greps over the source tree, not inferred.
- No secret values are quoted anywhere in this report; `.env.example` contains only empty placeholders and non-secret defaults (`14999`, `29999`, `₹`, `https://demo.example.com`), which are quoted as product constants, not credentials.

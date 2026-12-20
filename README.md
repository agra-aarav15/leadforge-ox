# LeadForge ⚡

**Hunt · Reach · Close** — an autonomous lead-generation & deal-closing workspace for freelancers and small agencies.

Built by **Aarav ([@agra-aarav15](https://github.com/agra-aarav15))**.

---

## What it does

| Tab          | Power                                                                                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Radar**    | Hunt real leads from 4 sources: Google-Maps-style business directory (OpenStreetMap Overpass — free, no API key), Web search (DuckDuckGo — no key), deep-crawl any website for emails/phones/socials, or manual entry                                                              |
| **Leads**    | Every lead auto-scored 0–99 for conversion potential, one-click **Enrich** (finds email/phone/Instagram/Facebook from their website) and **Audit** (speed + HTTPS + mobile + CTA checks with ₹/month revenue-leak estimate)                                                        |
| **Outreach** | Personalised Day 1 / 3 / 7 drip sequences in English or Hinglish for Email / WhatsApp / Instagram DM — copy buttons plus deep links (`wa.me`, `ig.me/m`, `m.me`, `mailto:`). Optional real SMTP sending                                                                            |
| **Inbox**    | **DealLock™ closer copilot** — paste what the prospect says; it reads objections (price, trust, time, competitors) and writes your next winning message. When they say yes → digital contract generated with confetti 🎉. Upgrade to LLM replies by adding a free `GEMINI_API_KEY` |
| **Pipeline** | Kanban board: New → Contacted → Negotiating → Won/Lost, with closed-value totals                                                                                                                                                                                                   |

## Quick start

```bash
npm install
npm run dev
```

Open **http://localhost:3001**

No API keys required. Optional upgrades live in `.env` (copy `.env.example`):

- `GEMINI_API_KEY` — LLM-powered negotiation replies in the Inbox
- `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` — send outreach emails directly from the app
- `LEADFORGE_OFFER`, `LEADFORGE_PRICE_*`, `LEADFORGE_DEMO_URL` — your pitch, pricing & demo link used across all drafts

## Demo (sample data)

![Demo (sample data)](docs/demo.png)

> **Every lead in this screenshot is sample data** — six invented entries named "Sample …", seeded locally so the Pipeline board has something in it. None of them are real businesses, and no real leads are shown anywhere in this repository.

## Tests

```bash
npm test
```

Two suites are available, and CI runs both before the production build:

- `npm test` runs the Vitest suite (11 tests) covering lead storage and hunt guards.
- `npm run test:core` runs the core-logic suite (`test/*.test.ts`, 24 tests) on Node 24's built-in test runner: lead scoring, the DealLock negotiation engine, the Day 1/3/7 outreach builder, and the website contact extractor.

Neither suite needs a network connection or API keys.

## Architecture

```
src/
├── app/
│   ├── page.tsx                 # dashboard shell (5 tabs)
│   └── api/
│       ├── hunt/                # multi-source lead radar
│       ├── leads/[id]/          # CRUD + stage moves
│       ├── enrich/              # website contact extractor
│       ├── audit/               # site quality + revenue leak
│       ├── outreach/send/       # optional SMTP dispatch
│       ├── chat/                # DealLock negotiation engine
│       └── deal/                # lock / lose / reopen
├── components/                  # RadarPanel, LeadsPanel, OutreachPanel,
│                                # InboxPanel, PipelinePanel, ui helpers
└── lib/
    ├── store.ts                 # JSON-file persistence (data/db.json)
    └── engines/                 # hunt · enrich · audit · score · outreach · negotiator
```

## How hunting works (no paid APIs)

- **Maps mode**: geocodes your city via Nominatim, then queries OpenStreetMap's Overpass engine for matching businesses (dentists, salons, cafes…) in that bounding box — names, phones, websites, socials included when mapped.
- **Web search mode**: scrapes DuckDuckGo HTML results — works anywhere, zero keys.
- **Crawl mode**: fetches any URL (+ its `/contact` page) and extracts emails, phones, `wa.me`, Instagram & Facebook handles.
- If Maps coverage is thin in your area, Radar automatically falls back to web search.

> Please use responsibly: respect each platform's terms, prefer opt-in contact, and follow applicable anti-spam laws.

## Legacy

This project supersedes `lead-to-launch.zip` (Apify-token-dependent, Claude-CLI-dependent, draft-only). LeadForge runs fully self-contained.

---

MIT © Aarav

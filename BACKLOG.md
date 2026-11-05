# BACKLOG — LeadForge rebuild (v2.0 per refactor spec)

Master reference: `docs/spec/leadforge-refactor-spec.md` — a phased build plan with
complete drop-in code, acceptance criteria (§x.y "acceptance") and commit plans.
Supporting docs in the same folder: `leadforge-audit.md` (findings),
`leadforge-security-hardening.md` (threat models), `leadforge-tests-*.md` (test suites).

Rules for every job:

- Read the referenced spec section FIRST, then apply the code as written.
- Follow the section's commit plan (small, separate commits) and acceptance criteria.
- Never touch `.env*`. Never push — local commits only (ARIA handles checkpoints).
- Verify with the section's test commands (`npm test`, `npm run build`).

## Phase 0 — hygiene (spec §2)

- [x] Phase 0: apply spec §2 in order — .gitignore (§2.2), package.json scripts (§2.3), ESLint flat config (§2.4), Prettier (§2.5), CI workflow (§2.6), vitest.config.ts + tests/setup.ts (§2.7). Commit per §2.9. Acceptance: §2.8.

## Phase 1 — storage (spec §3)

- [!] Phase 1: replace src/lib/store.ts with the atomic single-writer self-healing store (§3.2) and add scripts/migrate-db.mjs (§3.3). Commits per §3.5. Acceptance: §3.4 (run the store tests). (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)

## Phase 2 — validation & security (spec §4) — the critical one

- [!] Phase 2a: create src/lib/validation.ts — the zod boundary (§4.1) and src/lib/net/guard.ts — the SSRF guard (§4.2), exactly as written. (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)
- [!] Phase 2b: operator authentication (§4.3+) — session secret + cookie/middleware, and lock ALL 9 API routes behind it. This kills the unauthenticated SMTP relay and CSRF surface (threat models: hardening doc §2.1-2.2). (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)
- [!] Phase 2c: rewrite every API route to its final form (§4 route sections): hunt, enrich, audit (SSRF-guarded), outreach/send (auth + limits), chat, pipeline [id] + deal (PATCH identity-overwrite §2.5, deal-value falsification §2.6 fix), leads CRUD. Acceptance: §4.14. (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)
- [!] Phase 2d: route + security test suite per docs/spec/leadforge-tests-routes.md — create the listed test files, make them pass. Commits per §4.15. (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)

## Phase 3 — engines (spec §5)

- [!] Phase 3: consolidate the six engines to their final typed forms (§5), fix the Overpass QL injection (§2.4 of hardening doc) via the spec's escaping. Add engine tests per docs/spec/leadforge-tests-engines.md. Acceptance: §5.9, commits per §5.10. (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)

## Phase 4 — frontend (spec §6)

- [!] Phase 4: typed client state, honest I/O boundaries, panel updates per §6. Acceptance: §6.8, commits per §6.9. (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)

## Phase 5 — product honesty (spec §7)

- [!] Phase 5: honest claims + compliance floor per §7 (no fabricated audit numbers reaching outreach text, disclaimers, deal-value handling). Acceptance: §7.5, commits per §7.6. (auto-blocked: worker opencode unavailable: [WinError 2] The system cannot find the file specified)

## Wrap-up

- [~] Final: full `npm test` green, `npm run build` passes, `npm run lint` clean; update README.md to describe v2 (auth, guardrails, test suite); delete this backlog's stale items.

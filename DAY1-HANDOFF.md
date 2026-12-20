# Day 1 — LeadForge handoff

Date: 2026-12-05 · Repo: `F:\LeadForge` · Branch: `main` · HEAD: `236ad4a`
Phase 0 (relocation), Phase 1 (spec application), Phase 2a (validation + SSRF guard) and Phase 2b (operator auth) are **landed and verified**. Phase 2c was not started, by instruction.

---

## 1. What changed

Ten local commits: nine of code, one per spec section, plus this handoff. Nothing was pushed — `origin` is still `agra-aarav15/leadforge-ox`, and local `main` is 41 commits ahead (10 from today, 31 pre-existing).

| Commit    | Section           | Content                                                                                                                                                                                             |
| --------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `af43f10` | —                 | carried over a one-line `BACKLOG.md` edit that was already uncommitted in the old checkout                                                                                                          |
| `c80d605` | §3.2              | `src/lib/store.ts` rewritten: single-writer promise-chain lock, tmp+fsync+rename with EPERM/EBUSY retry, corruption quarantine to `db.json.corrupt-<ts>`, `updateDb` primitive, crypto-random `uid` |
| `5fd07f3` | §3.3              | `scripts/migrate-db.mjs`: validate / backup / normalize, `--check` mode                                                                                                                             |
| `305e16e` | §3.4              | `tests/helpers/{factories,store-harness}.ts` + `tests/security/store.test.ts`                                                                                                                       |
| `8445789` | §3.3(h) + §3.6(h) | `src/lib/auth.ts` (Web-Crypto sessions) + `src/lib/ratelimit.ts`                                                                                                                                    |
| `e290675` | §4.4 + §4.5       | `src/middleware.ts`, `src/app/api/auth/login/route.ts`, `src/app/login/{page,login-form}`                                                                                                           |
| `91aadf3` | §4.1              | `src/lib/validation.ts` — byte-identical to the spec, 195 lines                                                                                                                                     |
| `b95bae5` | §4.2              | `src/lib/net/guard.ts` — spec logic, typing-only corrections (defect D? below)                                                                                                                      |
| `236ad4a` | §4.4 delta        | `/api/health` kept outside the auth boundary                                                                                                                                                        |

File sizes, all byte-identical to the spec extracts used as ground truth (`F:\_tmp\truth\`):

| File                              | Lines | Bytes | vs spec                                      |
| --------------------------------- | ----- | ----- | -------------------------------------------- |
| `src/lib/store.ts`                | 133   | 4855  | identical                                    |
| `scripts/migrate-db.mjs`          | 129   | 4767  | identical                                    |
| `tests/helpers/factories.ts`      | 42    | 960   | identical                                    |
| `tests/helpers/store-harness.ts`  | 129   | 4846  | identical                                    |
| `tests/security/store.test.ts`    | 76    | 3403  | identical + 1 line (D1)                      |
| `src/lib/validation.ts`           | 195   | 7473  | identical                                    |
| `src/lib/net/guard.ts`            | 420   | 15984 | spec §4.2 does not compile — see D4          |
| `src/lib/auth.ts`                 | 111   | 4059  | identical                                    |
| `src/lib/ratelimit.ts`            | 42    | 1522  | identical                                    |
| `src/middleware.ts`               | 104   | 4220  | identical + 6-line health exemption          |
| `src/app/api/auth/login/route.ts` | 45    | 1691  | identical + `dynamic` line + import fix (D2) |
| `src/app/login/page.tsx`          | 31    | 1328  | identical + 2 lines (D3)                     |
| `src/app/login/login-form.tsx`    | 57    | 1739  | identical                                    |

---

## 2. Gates — all passed

| Gate            | Result | Evidence                                                                                                                                                                                                                               |
| --------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G0 relocate     | pass   | `git status --porcelain` identical to the old checkout (same 3 entries), `npm ci` exit 0 (455 packages), `npm run typecheck` exit 0. Old tree moved to `C:\AUSU-leadforge-OLD-do-not-use`; `C:\Users\AUSU\leadforge` no longer exists. |
| G1 status       | pass   | `git status --porcelain` → **CLEAN**. Every file that ever appeared in `status` is named by the plan.                                                                                                                                  |
| G2 typecheck    | pass   | `npx tsc --noEmit` → exit 0                                                                                                                                                                                                            |
| G3 tests        | pass   | `npm test` → exit 0, `tests/security/store.test.ts` 7/7 passed (the store suite is in the output)                                                                                                                                      |
| G4 build        | pass   | `npm run build` → exit 0, compiled in ~31 s, `ƒ Middleware 35.1 kB`                                                                                                                                                                    |
| G5 runtime      | pass   | see below                                                                                                                                                                                                                              |
| G6 commits      | pass   | `git log --oneline` — 9 commits, each naming its §                                                                                                                                                                                     |
| G7 diff honesty | pass   | every commit's `--stat` matches what the worker claimed (below)                                                                                                                                                                        |

### G5 runtime, `next start` on 127.0.0.1:3001 with `LEADFORGE_TOKEN` in the environment

```
POST /api/outreach/send          -> 401  (was: unauthenticated SMTP relay)
GET  /api/leads                  -> 401
GET  /api/health                 -> 200  {"ok":true,"app":"LeadForge",...}
GET  /api/leads + Bearer         -> 200
GET  /login                      -> 200, renders the form (not the setup panel)
POST /api/auth/login (good token)-> 200 + Set-Cookie lf_session=v1.<payload>.<hmac>; HttpOnly; Secure; SameSite=strict; Max-Age=604800
GET  /api/leads  (that cookie)   -> 200
POST /api/auth/login (bad token) -> 401
GET  /api/leads  (no cookie)     -> 401
POST /api/leads  (cookie, cross-origin) -> 403
```

All nine API routes are behind the boundary; the only public endpoint is `/api/health` (plus `/login` and `/api/auth/login`, which must be reachable to sign in).

### G7 per-commit diffstat

```
c80d605  src/lib/store.ts            102 +  14 -
5fd07f3  scripts/migrate-db.mjs      129 +
305e16e  tests/... 3 files           248 +
8445789  src/lib/{auth,ratelimit}.ts 153 +
e290675  middleware + login, 4 files 239 +
91aadf3  src/lib/validation.ts       195 +
b95bae5  src/lib/net/guard.ts        420 +
236ad4a  src/middleware.ts             6 +
```

---

## 3. Defects found in the spec

The spec is described as drop-in code. Four places were **not** drop-in. Each fix is minimal and is the only deviation from the spec text; everything else is byte-identical.

**D1 — §3.4 test writes into a directory nothing creates.** `tests/security/store.test.ts` line 42 called `fs.writeFile(h.dbPath, "")` on a fresh temp dir, but only `seed()` creates `data/`. `ENOENT`, test red. Fix: one added line, `await h.seed([]);` before the truncation. Intent ("an empty db.json reads as empty") is unchanged.

**D2 — §3.5 login route uses an unimported constant.** It calls `SESSION_TTL_HOURS` but imports only `SESSION_COOKIE, mintSessionToken, verifyBearerToken`; `TS2304`. Fix: add `SESSION_TTL_HOURS` to the import.

**D3 — §4.5 puts `force-dynamic` on the wrong file.** The line was prescribed for the API route, but the stale-`configured`-flag risk lives in `src/app/login/page.tsx`, which is a server component that reads `process.env.LEADFORGE_TOKEN`. Built as static (`○ /login`), the flag is frozen at build time and the operator **always** sees the "Setup required" panel — a real lockout. Fix: `export const dynamic = "force-dynamic";` added to `page.tsx`. The build now reports `ƒ /login`, and the runtime test confirms the form renders. The route keeps its (harmless) prescribed line.

**D4 — §4.2 `guard.ts` does not compile.** It does `import { promises as dns } from "node:dns"` and then calls the callback form, so `TS2554: Expected 1-2 arguments, but got 3`. The committed `guard.ts` is the same logic with the minimum typing corrections (separate callback/`promises` imports, an explicit lookup-callback type, `cb(err, [], 0)`). Export names are identical; 56 diff lines, all inside the lookup callback and its imports.

---

## 4. What is NOT proven — read this before the next session

1. **The SSRF guard is available, not in force.** `src/lib/net/guard.ts` is not imported by any route. `audit` and `enrich` still call `fetch` directly. Until Phase 2c, an operator-authenticated request can still be pointed at `169.254.169.254`.
2. **The zod boundary is available, not in force.** `src/lib/validation.ts` is used only by the login route. The other routes still parse arbitrary JSON — a malformed body produced a 500 during testing.
3. **The rate limiter protects only `/api/auth/login`.** §3.6's per-route limits for hunt/enrich/audit/outreach are Phase 2c.
4. **§3.4's five store behaviours are not covered by executable tests.** The harness and the tombstone suite pass, but nothing tests the +80-writer concurrency, the crash/quarantine path, or the EPERM retry. The spec gives no code for those. Treat the hardened store as _reviewed and compiling_, not _proven under load_.
5. **No route-level tests exist.** `tests/` contains one file. The suites in `docs/spec/leadforge-tests-routes.md` are Phase 2d.
6. **Sessions were tested with curl, not a browser.** The cookie round-trip, the cross-origin 403 and the 401s are proven; the React form's actual submit path was not clicked.
7. **C: free space moved from ~5.5 GB to ~4.8 GB during the session and is not fully accounted for.** No project content was written to C: — npm cache is redirected to `F:\c_drive_garbage\DevCache\npm` and absent from C:, `node_modules` and `.next` live on F:, and the only C: artefacts are 0.37 MB of agent logs. The largest attributable writes are ~175 MB of unrelated tool DLLs in `%LOCALAPPDATA%\Temp`. Re-measure after a reboot before trusting either number.
8. **`npm test` currently runs one file.** A green G3 is a narrow green.

---

## 5. Next session — Phase 2c

Resume:

```powershell
cd F:\LeadForge
$env:TEMP='F:\_tmp\vt'; $env:TMP='F:\_tmp\vt'
$env:npm_config_cache='F:\c_drive_garbage\DevCache\npm'
git status --porcelain; git log --oneline -5
npm run typecheck; npm test; npm run build
```

Run the server without ever creating a `.env` (rule 2):

```powershell
$env:LEADFORGE_TOKEN = '<long random string>'   # never printed, never committed
npm run start                                   # 127.0.0.1:3001
```

Phase 2c = rewrite every API route to its final form (§4 route sections): hunt, enrich, audit (guard-wired), outreach/send (auth + limits), chat, `leads/[id]` + deal (PATCH identity-overwrite §2.5, deal-value falsification §2.6), leads CRUD. Acceptance: §4.14. That is the phase where defects 1–3 above stop being theoretical.

---

## 6. Ground rules that held

- Nothing written outside `F:\LeadForge` except scratch files in `F:\_tmp`.
- No `.env` created or read; only `.env.example` exists.
- No `git push`; all commits local.
- `C:\Users\AUSU\leadforge` was moved to `C:\AUSU-leadforge-OLD-do-not-use` and never touched again.

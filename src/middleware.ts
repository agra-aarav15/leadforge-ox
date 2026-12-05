// src/middleware.ts
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifyBearerToken, verifySessionToken } from "@/lib/auth";

const TOKEN_HEADER = "x-leadforge-token";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const config = {
  // Everything except Next's internals and the favicon.
  matcher: ["/((?!_next|favicon.ico).*)"],
};

function unauthorizedJson(why: "auth" | "setup"): NextResponse {
  return NextResponse.json(
    {
      error:
        why === "setup"
          ? "LeadForge is locked: LEADFORGE_TOKEN is not configured. Add it to .env and restart the server."
          : "Unauthorized. Sign in at /login or pass 'Authorization: Bearer <token>'.",
    },
    { status: why === "setup" ? 503 : 401 },
  );
}

function redirectToLogin(req: NextRequest, why: "auth" | "setup"): NextResponse {
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search =
    why === "auth" && req.nextUrl.pathname !== "/"
      ? `?next=${encodeURIComponent(req.nextUrl.pathname)}`
      : "";
  const res = NextResponse.redirect(url);
  if (why === "auth") res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}

export async function middleware(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;

  // Day 1 delta (spec §4.4): /api/health is the liveness probe. It exposes no
  // lead data and must answer 200 for uptime checks and the acceptance gate,
  // including on a host where LEADFORGE_TOKEN is not configured yet, so it sits
  // outside the auth boundary. Exact match: no prefix bleed onto sibling routes.
  if (pathname === "/api/health") return NextResponse.next();

  // Logout is always allowed: it only clears a cookie.
  if (pathname === "/api/auth/logout") {
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, "", {
      httpOnly: true,
      path: "/",
      sameSite: "strict",
      maxAge: 0,
    });
    return res;
  }

  // Escape hatch for explicitly opt-in unauthenticated experiments.
  if (process.env.LEADFORGE_ALLOW_UNAUTHENTICATED === "1") {
    console.warn(
      "[auth] LEADFORGE_ALLOW_UNAUTHENTICATED=1 — the API boundary is DISABLED. Do not expose this server.",
    );
    return NextResponse.next();
  }

  const token = process.env.LEADFORGE_TOKEN;
  if (!token) {
    // Fail closed: only the login page and the login endpoint respond without configuration.
    if (pathname === "/login" || pathname === "/api/auth/login") return NextResponse.next();
    return pathname.startsWith("/api/") ? unauthorizedJson("setup") : redirectToLogin(req, "setup");
  }

  if (pathname === "/login" || pathname === "/api/auth/login") return NextResponse.next();

  // 1) Bearer / custom-header credentials (curl, scripts) — CSRF-immune by construction.
  const presented =
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    req.headers.get(TOKEN_HEADER) ??
    "";
  const viaHeader = presented.length > 0 && (await verifyBearerToken(presented, token));

  // 2) Session cookie (browser UI).
  const viaCookie =
    !viaHeader && (await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value, token));

  if (!viaHeader && !viaCookie) {
    return pathname.startsWith("/api/") ? unauthorizedJson("auth") : redirectToLogin(req, "auth");
  }

  // 3) Same-origin enforcement for cookie-authenticated mutations (CSRF, incl. text/plain form POST).
  if (viaCookie && !SAFE_METHODS.has(req.method)) {
    const site = req.headers.get("sec-fetch-site");
    if (site === "cross-site" || site === "same-site") {
      return NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 });
    }
    const origin = req.headers.get("origin");
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.get("host")) {
          return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ error: "Malformed Origin header." }, { status: 403 });
      }
    }
    // Both headers absent → non-browser client (curl/test) using cookie auth: allowed.
  }

  return NextResponse.next();
}

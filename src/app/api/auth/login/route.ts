// src/app/api/auth/login/route.ts
import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_TTL_HOURS, mintSessionToken, verifyBearerToken } from "@/lib/auth";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { loginSchema, formatZodError } from "@/lib/validation";

export const runtime = "nodejs"; // reads process.env comfortably; shares Web Crypto with middleware
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  const token = process.env.LEADFORGE_TOKEN;
  if (!token) {
    return NextResponse.json(
      { error: "LEADFORGE_TOKEN is not set. Add it to .env and restart the server." },
      { status: 503 },
    );
  }

  const rl = rateLimit(`login:${clientIp(req)}`, 5, 15 * 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429, headers: { "retry-after": String(rl.retryAfterSec) } },
    );
  }

  const parsed = loginSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: formatZodError(parsed.error) }, { status: 400 });

  if (!(await verifyBearerToken(parsed.data.token, token))) {
    return NextResponse.json({ error: "Invalid token." }, { status: 401 });
  }

  const { value, expiresAt } = await mintSessionToken(token);
  const res = NextResponse.json({ ok: true, expiresAt });
  res.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production" && process.env.LEADFORGE_INSECURE_COOKIE !== "1",
    path: "/",
    maxAge: SESSION_TTL_HOURS * 3600,
  });
  return res;
}

import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({ ok: true, app: "LeadForge", by: "Aarav × ox-alpha", ts: Date.now() });
}

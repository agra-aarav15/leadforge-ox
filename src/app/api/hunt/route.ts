import { NextResponse } from "next/server";
import { huntCrawl, huntMaps, huntSearch } from "@/lib/engines/hunt";
import type { Candidate } from "@/lib/types";
import { GuardError } from "@/lib/net/guard";

export const maxDuration = 90;

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      mode: "maps" | "search" | "crawl";
      niche?: string;
      city?: string;
      url?: string;
      limit?: number;
    };
    const limit = Math.min(Math.max(body.limit ?? 15, 1), 40);

    let candidates: Candidate[] = [];
    if (body.mode === "maps") {
      if (!body.niche || !body.city)
        return NextResponse.json(
          { error: "niche and city are required for Maps hunt" },
          { status: 400 },
        );
      candidates = await huntMaps(body.niche.trim(), body.city.trim(), limit);
      // sparse map coverage? fall back to web search so the user always gets prospects
      if (!candidates.length) {
        try {
          candidates = await huntSearch(
            `"${body.niche.trim()}" "${body.city.trim()}" contact OR instagram`,
            limit,
          );
        } catch {
          candidates = [];
        }
        return NextResponse.json({
          candidates,
          fallback: "search",
          note: "Maps index had no entries here — used web search instead.",
        });
      }
    } else if (body.mode === "search") {
      if (!body.niche)
        return NextResponse.json({ error: "search query required" }, { status: 400 });
      candidates = await huntSearch(body.niche.trim(), limit);
    } else if (body.mode === "crawl") {
      if (!body.url) return NextResponse.json({ error: "url required for crawl" }, { status: 400 });
      candidates = await huntCrawl(body.url.trim());
    } else {
      return NextResponse.json({ error: "unknown mode" }, { status: 400 });
    }

    return NextResponse.json({ candidates });
  } catch (e) {
    if (e instanceof GuardError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 400 });
    }
    return NextResponse.json({ error: (e as Error).message || "hunt failed" }, { status: 502 });
  }
}

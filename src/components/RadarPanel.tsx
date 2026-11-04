"use client";

import { useState } from "react";
import { Crosshair, Globe, LayoutGrid, Plus, Search, MousePointerClick } from "lucide-react";
import type { Candidate } from "@/lib/types";
import { Empty, Spinner } from "./ui";

type Mode = "maps" | "search" | "crawl" | "manual";

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "maps", label: "Google Maps", hint: "Businesses by niche + city (live directory data)" },
  { id: "search", label: "Web Search", hint: "Google-style results via DuckDuckGo — no API key" },
  { id: "crawl", label: "Crawl URL", hint: "Deep-crawl any website for emails & socials" },
  { id: "manual", label: "Manual", hint: "Add a lead you found yourself" },
];

export default function RadarPanel({ onAdded }: { onAdded: () => void }) {
  const [mode, setMode] = useState<Mode>("maps");
  const [niche, setNiche] = useState("");
  const [city, setCity] = useState("");
  const [url, setUrl] = useState("");
  const [manual, setManual] = useState({
    name: "",
    phone: "",
    email: "",
    website: "",
    instagram: "",
  });
  const [limit, setLimit] = useState(15);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<Candidate[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);

  async function hunt() {
    setBusy(true);
    setErr(null);
    setResults([]);
    try {
      if (mode === "manual") {
        if (!manual.name.trim()) throw new Error("Name is required");
        await fetch("/api/leads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...manual, source: "manual" }),
        });
        onAdded();
        setManual({ name: "", phone: "", email: "", website: "", instagram: "" });
        return;
      }
      const res = await fetch("/api/hunt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, niche, city, url, limit }),
      });
      const data = (await res.json()) as { candidates?: Candidate[]; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `Hunt failed (${res.status})`);
      setResults(data.candidates ?? []);
      setPicked(new Set((data.candidates ?? []).map((c) => c.id)));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addPicked() {
    setAdding(true);
    try {
      await fetch("/api/leads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ candidates: results.filter((c) => picked.has(c.id)) }),
      });
      setResults([]);
      setPicked(new Set());
      onAdded();
    } finally {
      setAdding(false);
    }
  }

  function toggle(id: string) {
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  return (
    <div className="space-y-5">
      <section className="card p-5">
        <div className="mb-4 flex flex-wrap gap-2">
          {MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className={`btn px-3 py-1.5 text-xs ${
                mode === m.id
                  ? "bg-indigo-600 text-white"
                  : "border border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {m.id === "maps" && <Crosshair className="h-3.5 w-3.5" />}
              {m.id === "search" && <Search className="h-3.5 w-3.5" />}
              {m.id === "crawl" && <MousePointerClick className="h-3.5 w-3.5" />}
              {m.id === "manual" && <Plus className="h-3.5 w-3.5" />}
              {m.label}
            </button>
          ))}
        </div>
        <p className="mb-4 text-xs text-slate-400">{MODES.find((m) => m.id === mode)?.hint}</p>

        {(mode === "maps" || mode === "search") && (
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_90px_auto] sm:items-end">
            <div>
              <label className="label">
                {mode === "maps" ? "Niche / business type" : "Search query"}
              </label>
              <input
                className="input"
                placeholder={
                  mode === "maps"
                    ? "e.g. dentist, salon, cafe"
                    : 'e.g. "dentist" site:instagram.com'
                }
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
              />
            </div>
            {mode === "maps" ? (
              <div>
                <label className="label">City / area</label>
                <input
                  className="input"
                  placeholder="e.g. Agra"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && hunt()}
                />
              </div>
            ) : (
              <div />
            )}
            {mode === "search" && <div />}
            <div>
              <label className="label">Max</label>
              <input
                type="number"
                min={1}
                max={40}
                className="input"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
              />
            </div>
            <button className="btn-primary h-[38px]" onClick={hunt} disabled={busy}>
              {busy ? <Spinner /> : <Crosshair className="h-4 w-4" />}
              Hunt leads
            </button>
          </div>
        )}

        {mode === "crawl" && (
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <div>
              <label className="label">Website URL</label>
              <input
                className="input"
                placeholder="https://some-business.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && hunt()}
              />
            </div>
            <button className="btn-primary h-[38px]" onClick={hunt} disabled={busy}>
              {busy ? <Spinner /> : <Globe className="h-4 w-4" />}
              Crawl contacts
            </button>
          </div>
        )}

        {mode === "manual" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-3">
              <label className="label">Business name *</label>
              <input
                className="input"
                value={manual.name}
                onChange={(e) => setManual({ ...manual, name: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Phone</label>
              <input
                className="input"
                value={manual.phone}
                onChange={(e) => setManual({ ...manual, phone: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Email</label>
              <input
                className="input"
                value={manual.email}
                onChange={(e) => setManual({ ...manual, email: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Instagram handle</label>
              <input
                className="input"
                value={manual.instagram}
                onChange={(e) => setManual({ ...manual, instagram: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Website</label>
              <input
                className="input"
                value={manual.website}
                onChange={(e) => setManual({ ...manual, website: e.target.value })}
              />
            </div>
            <div className="flex items-end">
              <button className="btn-primary w-full" onClick={hunt} disabled={busy}>
                <Plus className="h-4 w-4" /> Add lead
              </button>
            </div>
          </div>
        )}
      </section>

      {err && (
        <div className="rounded-lg border border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-600">
          {err}
        </div>
      )}

      {busy && (
        <div className="card flex items-center gap-3 p-6 text-sm text-slate-500">
          <Spinner className="text-indigo-500" /> Scanning sources…
        </div>
      )}

      {results.length > 0 && (
        <section className="card rise overflow-hidden">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3">
            <p className="text-sm font-medium">
              Found <span className="text-indigo-600">{results.length}</span> prospects ·{" "}
              <span className="text-slate-400">{picked.size} selected</span>
            </p>
            <button
              className="btn-primary !py-1.5"
              onClick={addPicked}
              disabled={adding || !picked.size}
            >
              <Plus className="h-4 w-4" /> Add selected to pipeline
            </button>
          </header>
          <ul className="divide-y divide-slate-50">
            {results.map((c) => (
              <li key={c.id} className="flex items-start gap-3 px-5 py-3 hover:bg-slate-50/60">
                <input
                  type="checkbox"
                  checked={picked.has(c.id)}
                  onChange={() => toggle(c.id)}
                  className="mt-1 accent-indigo-600"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{c.name}</p>
                  <p className="truncate text-xs text-slate-400">
                    {[c.category, c.city, c.meta].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {[c.phone, c.email, c.website].filter(Boolean).join("  ·  ") ||
                      "no contact info yet — enrich after adding"}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!busy && results.length === 0 && !err && (
        <Empty
          icon={<LayoutGrid className="h-10 w-10" />}
          title="Radar is idle"
          sub="Pick a source above and hunt your first real leads — Maps by niche+city, web search, or deep-crawl any website."
        />
      )}
    </div>
  );
}

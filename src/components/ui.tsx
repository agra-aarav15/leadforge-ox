"use client";

import type { Lead, Stage } from "@/lib/types";

export const STAGE_META: Record<Stage, { label: string; cls: string }> = {
  new: { label: "New", cls: "bg-slate-100 text-slate-600" },
  contacted: { label: "Contacted", cls: "bg-blue-50 text-blue-700" },
  negotiating: { label: "Negotiating", cls: "bg-amber-50 text-amber-700" },
  won: { label: "Won 🎉", cls: "bg-emerald-50 text-emerald-700" },
  lost: { label: "Lost", cls: "bg-rose-50 text-rose-600" },
};

export function scoreColor(s: number): string {
  if (s >= 70) return "text-emerald-600";
  if (s >= 45) return "text-amber-600";
  return "text-slate-400";
}
export function scoreBar(s: number): string {
  if (s >= 70) return "bg-emerald-500";
  if (s >= 45) return "bg-amber-500";
  return "bg-slate-300";
}

export function ScorePill({ s }: { s: number }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${scoreColor(s)}`}>
      <span className="relative inline-block h-1.5 w-10 overflow-hidden rounded-full bg-slate-100">
        <span
          className={`absolute inset-y-0 left-0 rounded-full ${scoreBar(s)}`}
          style={{ width: `${s}%` }}
        />
      </span>
      {s}
    </span>
  );
}

export function StageChip({ stage }: { stage: Stage }) {
  const m = STAGE_META[stage];
  return <span className={`chip ${m.cls}`}>{m.label}</span>;
}

export function SourceChip({ source }: { source: Lead["source"] }) {
  const map = {
    maps: ["Maps", "bg-indigo-50 text-indigo-600"],
    search: ["Web", "bg-violet-50 text-violet-600"],
    crawl: ["Crawl", "bg-teal-50 text-teal-600"],
    manual: ["Manual", "bg-slate-100 text-slate-500"],
  } as const;
  const [label, cls] = map[source] ?? ["?", "bg-slate-100"];
  return <span className={`chip ${cls}`}>{label}</span>;
}

export function Empty({
  icon,
  title,
  sub,
}: {
  icon?: React.ReactNode;
  title: string;
  sub?: string;
}) {
  return (
    <div className="card flex flex-col items-center gap-2 px-6 py-14 text-center">
      {icon && <div className="mb-1 text-slate-300">{icon}</div>}
      <p className="font-medium text-slate-600">{title}</p>
      {sub && <p className="max-w-sm text-sm text-slate-400">{sub}</p>}
    </div>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <svg className={`h-4 w-4 animate-spin ${className}`} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-20" />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function fireConfetti() {
  const colors = ["#6366f1", "#34d399", "#fbbf24", "#f472b6", "#38bdf8"];
  for (let i = 0; i < 80; i++) {
    const el = document.createElement("div");
    el.className = "confetti-piece";
    el.style.left = `${Math.random() * 100}vw`;
    el.style.background = colors[i % colors.length];
    el.style.animationDuration = `${2 + Math.random() * 2}s`;
    el.style.animationDelay = `${Math.random() * 0.4}s`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }
}

export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

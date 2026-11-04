"use client";

import { useCallback, useEffect, useState } from "react";
import { Inbox, KanbanSquare, Radar, Users, Zap } from "lucide-react";
import type { Lead } from "@/lib/types";
import RadarPanel from "@/components/RadarPanel";
import LeadsPanel from "@/components/LeadsPanel";
import OutreachPanel from "@/components/OutreachPanel";
import InboxPanel from "@/components/InboxPanel";
import PipelinePanel from "@/components/PipelinePanel";

type Tab = "radar" | "leads" | "outreach" | "inbox" | "pipeline";

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: "radar", label: "Radar", icon: <Radar className="h-4 w-4" /> },
  { id: "leads", label: "Leads", icon: <Users className="h-4 w-4" /> },
  { id: "outreach", label: "Outreach", icon: <Zap className="h-4 w-4" /> },
  { id: "inbox", label: "Inbox", icon: <Inbox className="h-4 w-4" /> },
  { id: "pipeline", label: "Pipeline", icon: <KanbanSquare className="h-4 w-4" /> },
];

export default function Home() {
  const [tab, setTab] = useState<Tab>("radar");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [focusId, setFocusId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/leads");
    const data = (await res.json()) as { leads: Lead[] };
    setLeads(data.leads ?? []);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  function gotoInbox(id: string) {
    setFocusId(id);
    setTab("inbox");
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-slate-100 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm shadow-indigo-200">
              <Zap className="h-4 w-4" />
            </span>
            <div>
              <p className="text-[15px] font-bold leading-none tracking-tight">
                Lead<span className="text-indigo-600">Forge</span>
              </p>
              <p className="mt-0.5 text-[10px] uppercase tracking-widest text-slate-400">
                Hunt · Reach · Close
              </p>
            </div>
          </div>

          <nav className="flex flex-wrap gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`btn px-3 py-1.5 text-xs ${
                  tab === t.id
                    ? "bg-indigo-soft text-indigo-700 font-semibold bg-indigo-50"
                    : "text-slate-500 hover:bg-slate-50"
                }`}
              >
                {t.icon} {t.label}
                {t.id === "leads" && leads.length > 0 && (
                  <span className="ml-1 rounded-full bg-slate-100 px-1.5 text-[10px] text-slate-500">
                    {leads.length}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <p className="ml-auto hidden text-[11px] text-slate-300 md:block">Aarav × ox-alpha</p>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {tab === "radar" && <RadarPanel onAdded={refresh} />}
        {tab === "leads" && <LeadsPanel leads={leads} refresh={refresh} gotoInbox={gotoInbox} />}
        {tab === "outreach" && <OutreachPanel leads={leads} />}
        {tab === "inbox" && <InboxPanel leads={leads} refresh={refresh} focusId={focusId} />}
        {tab === "pipeline" && <PipelinePanel leads={leads} refresh={refresh} />}
      </main>

      <footer className="py-8 text-center text-xs text-slate-300">
        LeadForge — crafted by Aarav (@agra-aarav15) × ox-alpha
      </footer>
    </div>
  );
}

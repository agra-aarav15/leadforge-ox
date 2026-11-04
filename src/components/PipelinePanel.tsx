"use client";

import { ChevronLeft, ChevronRight, KanbanSquare, Trophy } from "lucide-react";
import type { Lead, Stage } from "@/lib/types";
import { STAGES } from "@/lib/types";
import { ScorePill, SourceChip, STAGE_META, Empty } from "./ui";

const COL: Record<Stage, { head: string; ring: string }> = {
  new: { head: "bg-slate-100 text-slate-600", ring: "" },
  contacted: { head: "bg-blue-50 text-blue-700", ring: "border-t-blue-200" },
  negotiating: { head: "bg-amber-50 text-amber-700", ring: "border-t-amber-200" },
  won: { head: "bg-emerald-50 text-emerald-700", ring: "border-t-emerald-200" },
  lost: { head: "bg-rose-50 text-rose-600", ring: "border-t-rose-200" },
};

export default function PipelinePanel({
  leads,
  refresh,
}: {
  leads: Lead[];
  refresh: () => Promise<void>;
}) {
  async function move(lead: Lead, dir: -1 | 1) {
    const i = STAGES.indexOf(lead.stage);
    const next = STAGES[Math.min(Math.max(i + dir, 0), STAGES.length - 1)];
    await fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stageTo: next }),
    });
    await refresh();
  }

  const won = leads.filter((l) => l.stage === "won");
  const totalWon = won.reduce((s, l) => s + (l.dealValue ?? 0), 0);

  if (!leads.length)
    return (
      <Empty
        icon={<KanbanSquare className="h-10 w-10" />}
        title="Pipeline is empty"
        sub="Leads you hunt land here automatically. Move them across stages as deals progress."
      />
    );

  return (
    <div className="space-y-4">
      <section className="card flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="text-sm text-slate-500">
          {won.length} deal{won.length === 1 ? "" : "s"} won ·{" "}
          <b className="text-emerald-600">₹{totalWon.toLocaleString("en-IN")}</b> closed value
        </p>
        <p className="inline-flex items-center gap-1 text-xs text-slate-400">
          <Trophy className="h-3.5 w-3.5 text-amber-400" /> use arrows to move leads between stages
        </p>
      </section>

      <div className="grid gap-3 overflow-x-auto md:grid-cols-5">
        {STAGES.map((stage) => {
          const items = leads.filter((l) => l.stage === stage);
          return (
            <div key={stage} className={`card min-w-[210px] border-t-2 ${COL[stage].ring}`}>
              <header
                className={`flex items-center justify-between rounded-b-none px-3 py-2 text-xs font-semibold uppercase tracking-wide first:rounded-t-xl ${COL[stage].head}`}
              >
                <span>{STAGE_META[stage].label}</span>
                <span>{items.length}</span>
              </header>
              <div className="space-y-2 p-2.5">
                {items.length === 0 && (
                  <p className="px-1 py-3 text-center text-xs text-slate-300">empty</p>
                )}
                {[...items]
                  .sort((a, b) => b.score - a.score)
                  .map((l) => (
                    <article
                      key={l.id}
                      className="rise rounded-lg border border-slate-100 bg-white p-2.5 shadow-sm hover:border-indigo-200"
                    >
                      <p className="truncate text-sm font-medium">{l.name}</p>
                      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-400">
                        <SourceChip source={l.source} />
                        <ScorePill s={l.score} />
                      </p>
                      {l.dealValue && (
                        <p className="mt-1 text-xs font-medium text-emerald-600">
                          ₹{Number(l.dealValue).toLocaleString("en-IN")}
                          {l.dealId ? ` · ${l.dealId}` : ""}
                        </p>
                      )}
                      <div className="mt-1.5 flex gap-1">
                        <button
                          className="btn-xs !px-1.5"
                          onClick={() => move(l, -1)}
                          title="Move back"
                        >
                          <ChevronLeft className="h-3 w-3" />
                        </button>
                        <button
                          className="btn-xs !px-1.5"
                          onClick={() => move(l, 1)}
                          title="Advance"
                        >
                          <ChevronRight className="h-3 w-3" />
                        </button>
                      </div>
                    </article>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

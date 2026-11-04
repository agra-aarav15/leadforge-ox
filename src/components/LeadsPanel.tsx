"use client";

import { Fragment, useState } from "react";
import {
  Building2,
  Globe,
  Instagram,
  Mail,
  MessageCircle,
  Phone,
  Radar,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Lead } from "@/lib/types";
import { Empty, ScorePill, SourceChip, Spinner, StageChip } from "./ui";

export default function LeadsPanel({
  leads,
  refresh,
  gotoInbox,
}: {
  leads: Lead[];
  refresh: () => Promise<void>;
  gotoInbox: (id: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function enrich(l: Lead) {
    setBusyId(l.id);
    try {
      await fetch("/api/enrich", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: l.id }),
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function audit(l: Lead) {
    setBusyId(l.id);
    try {
      const res = await fetch("/api/audit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: l.id }),
      });
      if (res.ok) {
        const d = (await res.json()) as { lead: Lead };
        setOpen(d.lead.id); // keep expanded to show fresh audit
      }
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function remove(id: string) {
    setBusyId(id);
    try {
      await fetch(`/api/leads/${id}`, { method: "DELETE" });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  if (!leads.length)
    return (
      <Empty
        icon={<Radar className="h-10 w-10" />}
        title="No leads yet"
        sub="Head to the Radar tab and hunt leads from Maps, web search or a website crawl."
      />
    );

  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead>
          <tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-400">
            <th className="px-5 py-3 font-medium">Business</th>
            <th className="px-3 py-3 font-medium">Score</th>
            <th className="px-3 py-3 font-medium">Stage</th>
            <th className="px-3 py-3 font-medium">Contacts</th>
            <th className="px-3 py-3 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-50">
          {leads.map((l) => (
            <Fragment key={l.id}>
              <tr className={`hover:bg-slate-50/60 ${open === l.id ? "bg-slate-50/70" : ""}`}>
                <td
                  className="max-w-[260px] cursor-pointer px-5 py-3"
                  onClick={() => setOpen(open === l.id ? null : l.id)}
                >
                  <p className="truncate font-medium">{l.name}</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-400">
                    <SourceChip source={l.source} />
                    <span className="truncate">
                      {[l.category, l.city].filter(Boolean).join(" · ")}
                    </span>
                  </p>
                </td>
                <td className="px-3 py-3">
                  <ScorePill s={l.score} />
                </td>
                <td className="px-3 py-3">
                  <StageChip stage={l.stage} />
                </td>
                <td className="px-3 py-3">
                  <div className="flex gap-1.5 text-slate-400">
                    {l.email && (
                      <a
                        href={`mailto:${l.email}`}
                        title={l.email}
                        className="hover:text-indigo-600"
                      >
                        <Mail className="h-4 w-4" />
                      </a>
                    )}
                    {l.phone && (
                      <a href={`tel:${l.phone}`} title={l.phone} className="hover:text-indigo-600">
                        <Phone className="h-4 w-4" />
                      </a>
                    )}
                    {(l.whatsapp || l.phone) && (
                      <a
                        href={`https://wa.me/${(l.whatsapp ?? l.phone ?? "").replace(/\D/g, "")}`}
                        target="_blank"
                        rel="noreferrer"
                        title="WhatsApp"
                        className="hover:text-emerald-600"
                      >
                        <MessageCircle className="h-4 w-4" />
                      </a>
                    )}
                    {l.instagram && (
                      <a
                        href={`https://ig.me/m/${l.instagram}`}
                        target="_blank"
                        rel="noreferrer"
                        title={`@${l.instagram}`}
                        className="hover:text-pink-600"
                      >
                        <Instagram className="h-4 w-4" />
                      </a>
                    )}
                    {!l.email && !l.phone && !l.instagram && (
                      <span className="text-xs text-slate-300">—</span>
                    )}
                  </div>
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-right">
                  <button
                    className="btn-xs"
                    onClick={() => enrich(l)}
                    disabled={busyId === l.id || !l.website}
                  >
                    {busyId === l.id ? <Spinner /> : <Sparkles className="h-3 w-3" />} Enrich
                  </button>{" "}
                  <button className="btn-xs" onClick={() => gotoInbox(l.id)}>
                    Chat
                  </button>{" "}
                  <button
                    className="btn-xs hover:!text-rose-600"
                    onClick={() => remove(l.id)}
                    disabled={busyId === l.id}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </td>
              </tr>
              {open === l.id && (
                <tr className="bg-slate-50/40">
                  <td colSpan={5} className="px-5 pb-5 pt-1">
                    <div className="grid gap-4 rounded-lg border border-slate-100 bg-white p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
                      <div className="space-y-1.5">
                        <p className="label mb-0">Contact</p>
                        <p>{l.address ?? "—"}</p>
                        <p>{l.phone ?? "no phone"}</p>
                        <p>{l.email ?? "no email — hit Enrich"}</p>
                        {l.website && (
                          <a
                            className="text-indigo-600 hover:underline"
                            href={l.website}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {l.website}
                          </a>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <p className="label mb-0">Score breakdown</p>
                        <ul className="list-disc space-y-0.5 pl-4 text-xs text-slate-500">
                          {(l.scoreReason ?? "").split(", ").map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="space-y-1.5">
                        <p className="label mb-0">Site audit</p>
                        {l.audit ? (
                          <ul className="space-y-0.5 text-xs text-slate-500">
                            <li>
                              Quality <b className="text-slate-700">{l.audit.score}/100</b> ·{" "}
                              {l.audit.ok
                                ? `${(l.audit.ms / 1000).toFixed(1)}s load`
                                : "unreachable"}{" "}
                              · {l.audit.https ? "HTTPS ✓" : "HTTPS ✗"}
                            </li>
                            <li>
                              Est. leak{" "}
                              <b className="text-rose-600">
                                ₹{l.audit.estLeakPerMonth.toLocaleString("en-IN")}/mo
                              </b>
                            </li>
                            {l.audit.notes.map((n, i) => (
                              <li key={i}>· {n}</li>
                            ))}
                          </ul>
                        ) : (
                          <button className="btn-xs" onClick={() => audit(l)} disabled={!l.website}>
                            <Search className="h-3 w-3" /> Run audit
                          </button>
                        )}
                        {l.dealId && (
                          <p className="mt-2 rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-700">
                            Deal {l.dealId} · ₹{Number(l.dealValue ?? 0).toLocaleString("en-IN")}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      <footer className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1">
          <Building2 className="h-3.5 w-3.5" /> {leads.length} leads in pipeline
        </span>
        <span className="inline-flex items-center gap-1">
          <Globe className="h-3.5 w-3.5" /> stored locally · data/db.json
        </span>
      </footer>
    </div>
  );
}

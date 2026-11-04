"use client";

import { useMemo, useState } from "react";
import { Copy, Instagram, Mail, MessageCircle, Send, Facebook, Users } from "lucide-react";
import type { Lead } from "@/lib/types";
import {
  outreachLinks,
  type Channel,
  type SequenceMsg,
  buildSequence,
  type Tone,
} from "@/lib/engines/outreach";
import { Empty, copy as copyText } from "./ui";

const CHANNELS: { id: Channel; label: string; icon: React.ReactNode }[] = [
  { id: "email", label: "Email", icon: <Mail className="h-3.5 w-3.5" /> },
  { id: "whatsapp", label: "WhatsApp", icon: <MessageCircle className="h-3.5 w-3.5" /> },
  { id: "instagram", label: "Instagram DM", icon: <Instagram className="h-3.5 w-3.5" /> },
];

export default function OutreachPanel({ leads }: { leads: Lead[] }) {
  const [leadId, setLeadId] = useState("");
  const [channel, setChannel] = useState<Channel>("email");
  const [tone, setTone] = useState<Tone>("english");
  const [msgs, setMsgs] = useState<SequenceMsg[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState<string | null>(null);

  const lead = leads.find((l) => l.id === leadId);
  const links = useMemo(() => (lead ? outreachLinks(lead) : null), [lead]);

  function generate() {
    if (!lead) return;
    setMsgs(buildSequence(lead, channel, tone));
    setSendNote(null);
  }

  async function doCopy(i: number, text: string) {
    if (await copyText(text)) {
      setCopied(i);
      setTimeout(() => setCopied(null), 1500);
    }
  }

  async function sendEmail(m: SequenceMsg) {
    if (!lead?.email || !m.subject) return;
    setSending(true);
    setSendNote(null);
    try {
      const res = await fetch("/api/outreach/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: lead.id, to: lead.email, subject: m.subject, body: m.body }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; to?: string };
      setSendNote(data.ok ? `Sent ✓ to ${data.to}` : (data.error ?? "Send failed"));
    } finally {
      setSending(false);
    }
  }

  if (!leads.length)
    return (
      <Empty
        icon={<Users className="h-10 w-10" />}
        title="No leads to reach yet"
        sub="Hunt and add leads first — then generate a Day 1 / 3 / 7 drip for any channel."
      />
    );

  return (
    <div className="space-y-5">
      <section className="card grid gap-4 p-5 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
        <div>
          <label className="label">Lead</label>
          <select className="input" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
            <option value="">Select a lead…</option>
            {leads.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.stage})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Channel</label>
          <select
            className="input"
            value={channel}
            onChange={(e) => setChannel(e.target.value as Channel)}
          >
            {CHANNELS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Tone</label>
          <select className="input" value={tone} onChange={(e) => setTone(e.target.value as Tone)}>
            <option value="english">English</option>
            <option value="hinglish">Hinglish</option>
          </select>
        </div>
        <button className="btn-primary h-[38px]" onClick={generate} disabled={!lead}>
          <Send className="h-4 w-4" /> Generate
        </button>
      </section>

      {lead && links && (
        <section className="card flex flex-wrap items-center gap-2 p-4 text-sm">
          <span className="mr-1 text-xs font-medium uppercase tracking-wide text-slate-400">
            Open channel:
          </span>
          <a
            className={`btn-xs ${links.whatsapp ? "" : "pointer-events-none opacity-40"}`}
            href={links.whatsapp ?? "#"}
            target="_blank"
            rel="noreferrer"
          >
            <MessageCircle className="h-3 w-3 text-emerald-500" /> WhatsApp
          </a>
          <a
            className={`btn-xs ${links.instagram ? "" : "pointer-events-none opacity-40"}`}
            href={links.instagram ?? "#"}
            target="_blank"
            rel="noreferrer"
          >
            <Instagram className="h-3 w-3 text-pink-500" /> Instagram DM
          </a>
          <a
            className={`btn-xs ${links.facebook ? "" : "pointer-events-none opacity-40"}`}
            href={links.facebook ?? "#"}
            target="_blank"
            rel="noreferrer"
          >
            <Facebook className="h-3 w-3 text-blue-500" /> Messenger
          </a>
          <span
            className={`btn-xs ${links.call ? "" : "pointer-events-none opacity-40"}`}
            title={lead.phone ? "Call from your dialer app" : "No phone"}
          >
            {lead.phone ?? "no phone"}
          </span>
          {!lead.email && !lead.instagram && !lead.phone && (
            <span className="text-xs text-amber-600">
              No contact info on this lead — run Enrich in the Leads tab first.
            </span>
          )}
        </section>
      )}

      {msgs && (
        <section className="space-y-3">
          {msgs.map((m, i) => (
            <article key={i} className="card rise p-5">
              <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
                  {m.label}
                </p>
                <div className="flex gap-1.5">
                  {channel === "email" && lead?.email && m.subject && (
                    <>
                      <button className="btn-xs" onClick={() => sendEmail(m)} disabled={sending}>
                        <Mail className="h-3 w-3" /> Send via SMTP
                      </button>
                      <a
                        className="btn-xs"
                        href={`mailto:${lead.email}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`}
                      >
                        Open in mail app
                      </a>
                    </>
                  )}
                  <button
                    className="btn-xs"
                    onClick={() => doCopy(i, `${m.subject ? `${m.subject}\n\n` : ""}${m.body}`)}
                  >
                    <Copy className="h-3 w-3" /> {copied === i ? "Copied ✓" : "Copy"}
                  </button>
                </div>
              </header>
              {m.subject && <p className="mb-1 text-sm font-medium">{m.subject}</p>}
              <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-700">
                {m.body}
              </pre>
            </article>
          ))}
          {sendNote && (
            <p
              className={`rounded-lg px-4 py-2.5 text-sm ${
                sendNote.startsWith("Sent")
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-rose-50 text-rose-600"
              }`}
            >
              {sendNote}
            </p>
          )}
        </section>
      )}

      {!msgs && !lead && (
        <Empty
          title="Pick a lead & channel"
          sub="LeadForge writes personalised drips using each lead's real audit data."
        />
      )}
    </div>
  );
}

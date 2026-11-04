"use client";

import { useEffect, useRef, useState } from "react";
import {
  Bot,
  CheckCheck,
  FileSignature,
  MessagesSquare,
  SendHorizonal,
  Trophy,
  X,
} from "lucide-react";
import type { Lead } from "@/lib/types";
import { Empty, Spinner, fireConfetti } from "./ui";

export default function InboxPanel({
  leads,
  refresh,
  focusId,
}: {
  leads: Lead[];
  refresh: () => Promise<void>;
  focusId?: string | null;
}) {
  const [selId, setSelId] = useState<string>(focusId ?? leads[0]?.id ?? "");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [contract, setContract] = useState<Lead | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const lead = leads.find((l) => l.id === selId);

  useEffect(() => {
    if (focusId) setSelId(focusId);
  }, [focusId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lead?.chat.length, selId]);

  async function send() {
    const text = draft.trim();
    if (!text || !lead || busy) return;
    setDraft("");
    setBusy(true);
    try {
      // optimistic user bubble
      lead.chat.push({ role: "user", text, at: new Date().toISOString() });
      setSelId(selId); // re-render
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: lead.id, message: text }),
      });
      const data = (await res.json()) as { locked?: boolean; dealId?: string };
      if (data.locked) {
        fireConfetti();
        await refresh();
        setContract({ ...lead, stage: "won", dealId: data.dealId });
      } else {
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  async function decide(action: "lock" | "lose") {
    if (!lead) return;
    setBusy(true);
    try {
      const res = await fetch("/api/deal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: lead.id, action }),
      });
      const { lead: updated } = (await res.json()) as { lead: Lead };
      if (action === "lock") {
        fireConfetti();
        setContract(updated);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  if (!leads.length)
    return (
      <Empty
        icon={<MessagesSquare className="h-10 w-10" />}
        title="Inbox empty"
        sub="Add leads first. Then paste what your prospect says — DealLock drafts the perfect closer reply each turn and locks the deal when they say yes."
      />
    );

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      {/* lead list */}
      <aside className="card max-h-[70vh] overflow-y-auto p-2">
        {[...leads]
          .sort((a, b) => b.score - a.score)
          .map((l) => (
            <button
              key={l.id}
              onClick={() => setSelId(l.id)}
              className={`mb-1 w-full rounded-lg px-3 py-2 text-left transition-colors ${
                l.id === selId ? "bg-indigo-50 ring-1 ring-indigo-200" : "hover:bg-slate-50"
              }`}
            >
              <p className="truncate text-sm font-medium">{l.name}</p>
              <p className="text-xs capitalize text-slate-400">
                {l.stage} · score {l.score}
              </p>
            </button>
          ))}
      </aside>

      {/* chat */}
      <section className="card flex h-[70vh] flex-col overflow-hidden">
        {!lead ? (
          <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
            Select a conversation
          </div>
        ) : (
          <>
            <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{lead.name}</p>
                <p className="text-xs capitalize text-slate-400">
                  {lead.category ?? "prospect"} · DealLock™ copilot{" "}
                  {process.env.NEXT_PUBLIC_GEMINI
                    ? ""
                    : "(rule-based · add GEMINI_API_KEY for LLM replies)"}
                </p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {lead.stage !== "won" && (
                  <>
                    <button
                      className="btn-xs !text-emerald-600"
                      onClick={() => decide("lock")}
                      disabled={busy}
                    >
                      <Trophy className="h-3 w-3" /> Won
                    </button>
                    <button
                      className="btn-xs !text-rose-500"
                      onClick={() => decide("lose")}
                      disabled={busy}
                    >
                      <X className="h-3 w-3" /> Lost
                    </button>
                  </>
                )}
                {lead.stage === "won" && (
                  <span className="chip bg-emerald-50 px-2.5 py-1 text-emerald-700">
                    <CheckCheck className="h-3 w-3" /> {lead.dealId}
                  </span>
                )}
              </div>
            </header>

            <div className="flex-1 space-y-3 overflow-y-auto bg-[#fafafa] p-5">
              {lead.chat.length === 0 && (
                <p className="mx-auto max-w-sm rounded-lg border border-dashed border-slate-200 bg-white px-4 py-3 text-center text-xs text-slate-400">
                  Paste your prospect&apos;s reply here (WhatsApp/IG/email). DealLock reads their
                  objection and writes your next winning message.
                </p>
              )}
              {lead.chat.map((m, i) => (
                <div
                  key={i}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`pop max-w-[78%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      m.role === "user"
                        ? "rounded-br-md bg-indigo-600 text-white"
                        : "rounded-bl-md border border-slate-100 bg-white text-slate-700 shadow-sm"
                    }`}
                  >
                    {m.role === "assistant" && (
                      <span className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-400">
                        <Bot className="h-3 w-3" /> DealLock
                      </span>
                    )}
                    {m.text}
                  </div>
                </div>
              ))}
              {busy && (
                <div className="flex justify-start">
                  <div className="rounded-2xl rounded-bl-md border border-slate-100 bg-white px-4 py-3 shadow-sm">
                    <Spinner className="text-indigo-400" />
                  </div>
                </div>
              )}
              <div ref={endRef} />
            </div>

            <footer className="border-t border-slate-100 p-3">
              <div className="flex gap-2">
                <textarea
                  rows={1}
                  className="input max-h-32 min-h-[42px] resize-y"
                  placeholder='Paste prospect reply… e.g. "price is too high"'
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      send();
                    }
                  }}
                />
                <button
                  className="btn-primary !px-3.5"
                  onClick={send}
                  disabled={busy || !draft.trim()}
                >
                  <SendHorizonal className="h-4 w-4" />
                </button>
              </div>
            </footer>
          </>
        )}
      </section>

      {/* contract modal */}
      {contract && contract.dealId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
          onClick={() => setContract(null)}
        >
          <div className="card pop w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center gap-2 text-emerald-600">
              <FileSignature className="h-6 w-6" />
              <h3 className="text-lg font-semibold">Deal Locked — Digital Contract</h3>
            </div>
            <dl className="space-y-2 rounded-lg bg-emerald-50/60 p-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">Contract ID</dt>
                <dd className="font-mono font-semibold">{contract.dealId}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Client</dt>
                <dd className="font-medium">{contract.name}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Value</dt>
                <dd className="font-semibold text-emerald-700">
                  ₹{Number(contract.dealValue ?? 0).toLocaleString("en-IN")}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Terms</dt>
                <dd>50% advance · 7-day delivery</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Signed by</dt>
                <dd>DealLock AI™ · Aarav × ox-alpha</dd>
              </div>
            </dl>
            <button className="btn-primary mt-4 w-full" onClick={() => setContract(null)}>
              Celebrate 🎉
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

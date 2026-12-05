// src/app/login/login-form.tsx
"use client";

import { useState } from "react";

export default function LoginForm() {
  const [token, setToken] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        const params = new URLSearchParams(window.location.search);
        const next = params.get("next");
        window.location.href = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setErr(data.error ?? `Sign-in failed (${res.status})`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-3 p-5">
      <label className="label" htmlFor="token">
        Access token
      </label>
      <input
        id="token"
        type="password"
        autoComplete="current-password"
        className="input"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        disabled={busy}
      />
      {err && <p className="text-sm text-rose-600">{err}</p>}
      <button className="btn-primary w-full" disabled={busy || !token}>
        {busy ? "Checking…" : "Sign in"}
      </button>
      <p className="text-xs text-slate-400">
        The token lives in .env on this machine. It is never stored in the browser.
      </p>
    </form>
  );
}

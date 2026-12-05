// src/app/login/page.tsx
import LoginForm from "./login-form";

// Read LEADFORGE_TOKEN at request time: as a static page the configured flag would be
// baked in at build time and the operator would always see the setup panel (spec §4.5).
export const dynamic = "force-dynamic";

export default function LoginPage() {
  const configured = Boolean(process.env.LEADFORGE_TOKEN);
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <h1 className="mb-1 text-xl font-bold">LeadForge</h1>
      <p className="mb-6 text-sm text-slate-500">Sign in to the local workspace.</p>
      {configured ? (
        <LoginForm />
      ) : (
        <div className="card p-5 text-sm text-slate-600">
          <p className="mb-2 font-medium">Setup required</p>
          <p className="mb-2">
            Generate a token and add it to <code>.env</code>, then restart the server:
          </p>
          <pre className="rounded bg-slate-50 p-2 text-xs">
            node -e
            &quot;console.log(require(&apos;crypto&apos;).randomBytes(32).toString(&apos;base64url&apos;))&quot;
          </pre>
          <pre className="mt-2 rounded bg-slate-50 p-2 text-xs">
            LEADFORGE_TOKEN=&lt;paste the generated value&gt;
          </pre>
        </div>
      )}
    </main>
  );
}

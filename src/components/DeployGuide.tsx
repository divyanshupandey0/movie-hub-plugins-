export function DeployGuide() {
  return (
    <section
      id="vercel-deploy"
      className="border-t border-slate-200 bg-slate-50"
    >
      <div className="mx-auto max-w-6xl px-6 py-12">
        <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          Vercel Serverless Architecture
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-slate-600">
          Push this repository to GitHub and import it into Vercel. Rewrites in{' '}
          <code className="font-mono text-xs text-slate-900">vercel.json</code> map
          Stremio paths directly to Node.js ESM serverless functions.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              1. Vercel Rewrites
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Routes <code className="font-mono text-slate-900">/manifest.json</code>{' '}
              to <code className="font-mono text-slate-900">/api/manifest</code> and{' '}
              <code className="font-mono text-slate-900">
                /stream/:type/:id.json
              </code>{' '}
              to{' '}
              <code className="font-mono text-slate-900">
                /api/stream?type=:type&amp;id=:id
              </code>
              .
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              2. Environment Variables
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Set{' '}
              <code className="font-mono text-slate-900">STREAM_SOURCES</code> in
              Vercel Project Settings with comma-separated Stremio-compatible
              upstream base URLs and optional{' '}
              <code className="font-mono text-slate-900">STREAM_TIMEOUT_MS</code>.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              3. Stremio Installation
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Paste your deployed{' '}
              <code className="font-mono text-slate-900">
                https://your-app.vercel.app/manifest.json
              </code>{' '}
              URL into Stremio Add-ons search or open the{' '}
              <code className="font-mono text-slate-900">stremio://</code> deep link.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

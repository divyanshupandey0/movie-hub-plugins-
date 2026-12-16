import { useEffect, useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { MANIFEST } from '../../api/_lib/streamEngine.js';

interface ManifestInspectorProps {
  manifestUrl: string;
  stremioInstallUrl: string;
}

export function ManifestInspector({
  manifestUrl,
  stremioInstallUrl,
}: ManifestInspectorProps) {
  const [liveManifest, setLiveManifest] = useState<string>(
    JSON.stringify(MANIFEST, null, 2)
  );
  const [corsHeader, setCorsHeader] = useState<string>('*');
  const [statusCode, setStatusCode] = useState<number>(200);
  const [loading, setLoading] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  async function loadManifest() {
    setLoading(true);
    setFetchError(null);
    try {
      const response = await fetch('/manifest.json');
      setStatusCode(response.status);
      setCorsHeader(response.headers.get('access-control-allow-origin') || 'none');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      setLiveManifest(JSON.stringify(data, null, 2));
    } catch (err) {
      setFetchError(
        err instanceof Error ? err.message : 'Unable to fetch /manifest.json'
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadManifest();
  }, []);

  async function handleCopyUrl() {
    try {
      await navigator.clipboard.writeText(manifestUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section id="overview" className="border-b border-slate-200 bg-white">
      <div className="mx-auto max-w-6xl px-6 py-12">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
          <div className="lg:col-span-7">
            <p className="text-xs font-medium text-slate-500">
              Stremio Add-on · Node.js ESM · Vercel Serverless
            </p>
            <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance]">
              Hindi &amp; Multi-Audio stream aggregation up to 1080p
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600">
              Movie Hub Hindi exposes Stremio-compliant{' '}
              <code className="font-mono text-sm text-slate-900">/manifest.json</code>{' '}
              and{' '}
              <code className="font-mono text-sm text-slate-900">
                /stream/:type/:id.json
              </code>{' '}
              serverless endpoints with CORS enabled, concurrent upstream queries,
              language prioritization, and URL deduplication.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <a
                href={stremioInstallUrl}
                className="inline-flex items-center justify-center rounded-lg bg-orange-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-orange-800 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700"
              >
                Open in Stremio
              </a>
              <button
                type="button"
                onClick={handleCopyUrl}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700"
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    <span>Manifest URL Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    <span>Copy Manifest URL</span>
                  </>
                )}
              </button>
            </div>

            <div className="mt-4">
              <p className="text-xs text-slate-500">Manifest endpoint</p>
              <p
                data-testid="manifest-url"
                className="mt-1 truncate font-mono text-xs text-slate-700"
              >
                {manifestUrl}
              </p>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50 p-5">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Live Manifest Payload
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                  HTTP {statusCode} · CORS: {corsHeader}
                </p>
              </div>
              <button
                type="button"
                onClick={loadManifest}
                disabled={loading}
                aria-label="Refresh live manifest"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            </div>

            {fetchError ? (
              <p role="alert" className="mt-3 text-xs font-medium text-red-700">
                Failed to load manifest: {fetchError}
              </p>
            ) : (
              <pre
                data-testid="manifest-json"
                className="mt-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-800 font-mono"
              >
                {liveManifest}
              </pre>
            )}
          </div>
        </div>

        <dl className="mt-10 grid grid-cols-1 gap-6 border-t border-slate-200 pt-8 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium text-slate-500">Add-on Identifier</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-900 break-all">
              {MANIFEST.id}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Supported Types</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-900">
              {MANIFEST.types.join(' · ')}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Audio Priority</dt>
            <dd className="mt-1 text-sm font-semibold text-slate-900">
              Hindi, [hi], Dual Audio
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Resolution Ceiling</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
              1080p max
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

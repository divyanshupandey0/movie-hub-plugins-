import { useState, type FormEvent } from 'react';
import { Play } from 'lucide-react';
import { parseStreamRequest } from '../../api/_lib/streamEngine.js';

interface StreamResponseItem {
  name?: string;
  title?: string;
  url: string;
}

interface ProviderDiagnostic {
  provider: string;
  ok: boolean;
  status: number | null;
  error: string | null;
  responseTimeMs: number;
  rawCount: number;
  acceptedCount: number;
  rejectedCount: number;
  verifiedHindiCount?: number;
  missingFileIdxCount?: number;
}

interface QueryResult {
  endpoint: string;
  status: number;
  cors: string;
  durationMs: number;
  streams: StreamResponseItem[];
  providers?: ProviderDiagnostic[];
  rawJson: string;
}

const PRESETS = [
  { label: 'Dune: Part Two (Movie)', type: 'movie' as const, id: 'tt15239678' },
  { label: 'Stranger Things S1E1 (Series)', type: 'series' as const, id: 'tt4574334:1:1' },
  { label: 'RRR (Movie)', type: 'movie' as const, id: 'tt8178634' },
];

export function StreamTester() {
  const [mediaType, setMediaType] = useState<'movie' | 'series'>('movie');
  const [imdbId, setImdbId] = useState<string>('tt15239678');
  const [includeDiagnostics, setIncludeDiagnostics] = useState<boolean>(true);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [result, setResult] = useState<QueryResult | null>(null);

  async function executeQuery(nextType: 'movie' | 'series', nextId: string) {
    const trimmedId = nextId.trim();
    const check = parseStreamRequest({ type: nextType, id: trimmedId });
    if (!check.valid) {
      setValidationError(
        nextType === 'movie'
          ? 'Enter a valid movie IMDb ID (example: tt15239678).'
          : 'Enter a valid series ID with season and episode (example: tt4574334:1:1).'
      );
      return;
    }

    setValidationError(null);
    setLoading(true);
    const baseEndpoint = `/stream/${nextType}/${encodeURIComponent(check.id)}.json`;
    const endpoint = includeDiagnostics ? `${baseEndpoint}?debug=1` : baseEndpoint;
    const started = performance.now();

    try {
      const response = await fetch(endpoint);
      const durationMs = Math.round(performance.now() - started);
      const cors = response.headers.get('access-control-allow-origin') || 'none';
      const data = await response.json();
      const streams = Array.isArray(data?.streams) ? data.streams : [];
      const providers = Array.isArray(data?.diagnostics?.providers)
        ? data.diagnostics.providers
        : undefined;
      setResult({
        endpoint: baseEndpoint,
        status: response.status,
        cors,
        durationMs,
        streams,
        providers,
        rawJson: JSON.stringify({ streams }, null, 2),
      });
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : 'Stream endpoint request failed.'
      );
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void executeQuery(mediaType, imdbId);
  }

  function handlePreset(preset: (typeof PRESETS)[number]) {
    setMediaType(preset.type);
    setImdbId(preset.id);
    setValidationError(null);
    void executeQuery(preset.type, preset.id);
  }

  return (
    <section id="stream-tester" className="mx-auto max-w-6xl px-6 py-12">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Live Stream Endpoint Tester
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Query the serverless{' '}
            <code className="font-mono text-xs text-slate-900">
              /stream/:type/:id.json
            </code>{' '}
            route directly and inspect returned JSON and headers.
          </p>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-12">
        <form
          onSubmit={handleSubmit}
          noValidate
          className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6"
        >
          <div className="space-y-5">
            <div>
              <span className="block text-xs font-semibold text-slate-700">
                Media Type
              </span>
              <div
                role="group"
                aria-label="Media type"
                className="mt-2 inline-flex rounded-lg bg-slate-100 p-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMediaType('movie');
                    setValidationError(null);
                  }}
                  aria-pressed={mediaType === 'movie'}
                  className={`rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    mediaType === 'movie'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Movie
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMediaType('series');
                    setValidationError(null);
                  }}
                  aria-pressed={mediaType === 'series'}
                  className={`rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    mediaType === 'series'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Series
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="imdb-id-input"
                className="block text-xs font-semibold text-slate-700"
              >
                IMDb ID {mediaType === 'series' ? '(ttID:season:episode)' : '(ttID)'}
              </label>
              <input
                id="imdb-id-input"
                type="text"
                value={imdbId}
                onChange={(e) => {
                  setImdbId(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                placeholder={mediaType === 'movie' ? 'tt15239678' : 'tt4574334:1:1'}
                className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-700 focus:outline-none focus:ring-2 focus:ring-orange-700/20"
              />
              {validationError && (
                <p
                  role="alert"
                  data-testid="stream-validation-error"
                  className="mt-2 text-xs font-medium text-red-700"
                >
                  {validationError}
                </p>
              )}
            </div>

            <div>
              <p className="text-xs font-medium text-slate-500">Quick Presets</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handlePreset(preset)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={includeDiagnostics}
                onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-orange-700 focus:ring-orange-700"
              />
              <span>Include per-provider diagnostics (?debug=1)</span>
            </label>

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>{loading ? 'Querying Endpoint...' : 'Query Stream Endpoint'}</span>
            </button>
          </div>
        </form>

        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6">
          {!result ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
              <p className="text-sm font-semibold text-slate-900">
                No stream query executed yet
              </p>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                Submit an IMDb ID or pick a preset to inspect the live{' '}
                <code className="font-mono text-slate-700">/stream/:type/:id.json</code>{' '}
                response, status code, and CORS headers.
              </p>
            </div>
          ) : (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3">
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs font-semibold text-slate-900">
                    GET {result.endpoint}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                    HTTP {result.status} · CORS {result.cors} · {result.durationMs} ms ·{' '}
                    {result.streams.length} streams
                  </p>
                </div>
              </div>

              {result.providers && result.providers.length > 0 && (
                <div className="mt-4 overflow-x-auto border-b border-slate-200 pb-4">
                  <table className="w-full text-left text-xs">
                    <thead className="text-slate-500">
                      <tr>
                        <th scope="col" className="pb-2 pr-3 font-medium">Provider</th>
                        <th scope="col" className="pb-2 pr-3 font-medium">Status</th>
                        <th scope="col" className="pb-2 pr-3 font-medium text-right">Time</th>
                        <th scope="col" className="pb-2 pr-3 font-medium text-right">Raw</th>
                        <th scope="col" className="pb-2 pr-3 font-medium text-right">Kept</th>
                        <th scope="col" className="pb-2 font-medium text-right">Verified HI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {result.providers.map((p) => (
                        <tr key={p.provider}>
                          <td className="py-1.5 pr-3 text-slate-900">{p.provider}</td>
                          <td className={`py-1.5 pr-3 ${p.ok ? 'text-emerald-700' : 'text-red-700'}`}>
                            {p.ok ? `HTTP ${p.status}` : p.error || `HTTP ${p.status ?? 'ERR'}`}
                          </td>
                          <td className="py-1.5 pr-3 text-right text-slate-600">
                            {p.responseTimeMs} ms
                          </td>
                          <td className="py-1.5 pr-3 text-right text-slate-600">{p.rawCount}</td>
                          <td className="py-1.5 pr-3 text-right text-slate-900">{p.acceptedCount}</td>
                          <td className="py-1.5 text-right text-slate-700">
                            {p.verifiedHindiCount ?? 0}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {result.streams.length === 0 ? (
                <div className="mt-4">
                  <p className="text-xs leading-relaxed text-slate-600">
                    No streams up to 1080p were returned for this title from the
                    active upstream sources. Override{' '}
                    <code className="font-mono text-slate-900">STREAM_SOURCES</code>{' '}
                    in environment variables to customize upstream providers.
                  </p>
                  <pre
                    data-testid="stream-response-json"
                    className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-4 font-mono text-xs text-slate-800"
                  >
                    {result.rawJson}
                  </pre>
                </div>
              ) : (
                <pre
                  data-testid="stream-response-json"
                  className="mt-4 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-4 font-mono text-xs text-slate-800"
                >
                  {result.rawJson}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

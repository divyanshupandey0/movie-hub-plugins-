import { useState, type FormEvent } from 'react';
import { Play } from 'lucide-react';
import { parseStreamRequest } from '../../api/_lib/streamEngine.js';

interface StreamResponseItem {
  name?: string;
  title?: string;
  url: string;
}

interface QueryResult {
  endpoint: string;
  status: number;
  cors: string;
  durationMs: number;
  streams: StreamResponseItem[];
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
    const endpoint = `/stream/${nextType}/${encodeURIComponent(check.id)}.json`;
    const started = performance.now();

    try {
      const response = await fetch(endpoint);
      const durationMs = Math.round(performance.now() - started);
      const cors = response.headers.get('access-control-allow-origin') || 'none';
      const data = await response.json();
      const streams = Array.isArray(data?.streams) ? data.streams : [];
      setResult({
        endpoint,
        status: response.status,
        cors,
        durationMs,
        streams,
        rawJson: JSON.stringify(data, null, 2),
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

              {result.streams.length === 0 ? (
                <div className="mt-4">
                  <p className="text-xs leading-relaxed text-slate-600">
                    No Hindi or Multi-Audio streams up to 1080p were returned for
                    this title from the active upstream sources (or upstream
                    requests timed out). Override{' '}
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

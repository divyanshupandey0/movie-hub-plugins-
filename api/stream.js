import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_STREAM_SOURCES,
  DEFAULT_TIMEOUT_MS,
  parseConfiguredSources,
  parseStreamRequest,
  resolveStreams,
  setCorsHeaders,
} from './_lib/streamEngine.js';

function parseBoundedInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export default async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method && req.method !== 'GET') {
    return res.status(405).json({
      error: 'Method not allowed',
      streams: [],
    });
  }

  try {
    const { valid, type, id, error } = parseStreamRequest(req.query, req.url);
    if (!valid) {
      return res.status(400).json({
        error: error || 'Invalid stream request parameters',
        streams: [],
      });
    }

    const sources = parseConfiguredSources(
      process.env.STREAM_SOURCES,
      DEFAULT_STREAM_SOURCES
    );

    const envTimeout = parseBoundedInt(
      process.env.STREAM_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      500,
      15000
    );
    const timeoutMs = parseBoundedInt(req.query?.timeout, envTimeout, 500, 15000);
    const maxRetries = parseBoundedInt(
      process.env.STREAM_RETRIES,
      DEFAULT_MAX_RETRIES,
      0,
      3
    );

    const { streams, diagnostics } = await resolveStreams({
      type,
      id,
      sources,
      timeoutMs,
      maxRetries,
    });

    console.info(
      JSON.stringify({
        event: 'stremio_stream_resolve',
        type,
        id,
        ...diagnostics,
      })
    );

    res.setHeader('X-Stream-Raw-Count', String(diagnostics.rawTotal));
    res.setHeader('X-Stream-Count', String(diagnostics.acceptedTotal));
    res.setHeader('X-Stream-Duration-Ms', String(diagnostics.totalDurationMs));

    const includeDiagnostics =
      req.query?.debug === '1' || req.headers?.['x-debug'] === '1';

    if (diagnostics.allProvidersFailed) {
      const status = diagnostics.allProvidersTimedOut ? 504 : 502;
      return res.status(status).json({
        error: diagnostics.allProvidersTimedOut
          ? 'All upstream stream providers timed out'
          : 'All upstream stream providers failed',
        streams: [],
        diagnostics,
      });
    }

    res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=120');

    if (includeDiagnostics) {
      return res.status(200).json({ streams, diagnostics });
    }

    return res.status(200).json({ streams });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'stremio_stream_error',
        error: err instanceof Error ? err.message : String(err),
      })
    );

    return res.status(500).json({
      error: 'Internal server error while resolving streams',
      message: err instanceof Error ? err.message : 'Unknown error',
      streams: [],
    });
  }
}

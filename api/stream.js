import {
  DEFAULT_TIMEOUT_MS,
  parseConfiguredSources,
  parseStreamRequest,
  resolveStreams,
  setCorsHeaders,
} from './_lib/streamEngine.js';

const DEFAULT_SOURCES = [
  'https://pengu.uk',
  'https://torrentio.strem.fun',
  'https://peerflix.mov',
];

export default async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method && req.method !== 'GET') {
    return res.status(200).json({ streams: [] });
  }

  try {
    const { valid, type, id } = parseStreamRequest(req.query);
    if (!valid) {
      return res.status(200).json({ streams: [] });
    }

    const sources = parseConfiguredSources(
      process.env.STREAM_SOURCES,
      DEFAULT_SOURCES
    );
    const parsedTimeout = Number.parseInt(process.env.STREAM_TIMEOUT_MS || '', 10);
    const timeoutMs =
      Number.isFinite(parsedTimeout) && parsedTimeout > 0
        ? parsedTimeout
        : DEFAULT_TIMEOUT_MS;

    const result = await resolveStreams({
      type,
      id,
      sources,
      timeoutMs,
    });

    res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=120');
    return res.status(200).json(result);
  } catch {
    return res.status(200).json({ streams: [] });
  }
}

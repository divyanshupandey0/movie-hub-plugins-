/**
 * Core Stremio manifest, stream filtering, ranking, deduplication,
 * and concurrent upstream fetching engine (Node.js ESM).
 */

export const MANIFEST = Object.freeze({
  id: 'com.moviehub.hindi.custom',
  version: '1.0.0',
  name: 'Movie Hub Hindi',
  description: 'Hindi & Multi-Audio streams for Movie Hub',
  resources: ['stream'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [],
});

export const DEFAULT_STREAM_SOURCES = Object.freeze([
  'https://pengu.uk',
  'https://torrentio.strem.fun',
  'https://peerflix.mov',
]);

export const DEFAULT_TIMEOUT_MS = 8000;
export const MAX_ALLOWED_RESOLUTION = 1080;

const VALID_TYPES = new Set(['movie', 'series']);
const IMDB_ID_PATTERN = /^tt\d+(?::\d+:\d+)?$/;

export function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

/**
 * Validates and normalizes `type` and `id` query parameters.
 * @param {Record<string, unknown> | undefined} query
 * @returns {{ valid: boolean, type: string, id: string }}
 */
export function parseStreamRequest(query = {}) {
  const rawType = typeof query.type === 'string' ? query.type.trim().toLowerCase() : '';
  let rawId = typeof query.id === 'string' ? query.id.trim() : '';

  try {
    rawId = decodeURIComponent(rawId);
  } catch {
    // Keep original string if URI decoding fails
  }

  if (rawId.endsWith('.json')) {
    rawId = rawId.slice(0, -5);
  }

  const valid = VALID_TYPES.has(rawType) && IMDB_ID_PATTERN.test(rawId);
  return { valid, type: rawType, id: rawId };
}

/**
 * Parses comma or newline-separated upstream Stremio-compatible base URLs.
 * @param {string | undefined} rawSources
 * @param {readonly string[]} [fallbackSources]
 * @returns {string[]}
 */
export function parseConfiguredSources(
  rawSources,
  fallbackSources = DEFAULT_STREAM_SOURCES
) {
  if (!rawSources || typeof rawSources !== 'string') {
    return [...fallbackSources];
  }

  const unique = new Set();
  for (const entry of rawSources.split(/[\s,]+/)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        unique.add(parsed.toString().replace(/\/+$/, ''));
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return unique.size > 0 ? Array.from(unique) : [...fallbackSources];
}

function getStreamSearchText(stream) {
  const parts = [
    stream?.name,
    stream?.title,
    stream?.description,
    stream?.behaviorHints?.filename,
    stream?.behaviorHints?.bingeGroup,
  ];
  return parts.filter((v) => typeof v === 'string' && v.length > 0).join(' ');
}

export function analyzeAudioLanguage(stream) {
  const text = getStreamSearchText(stream);
  if (!text) {
    return { matched: false, priority: 0, label: 'Unknown' };
  }

  const hasExplicitHindi =
    /\[hi\b|\(hi\b|\bhi-in\b|\bhindi\b|\bhin\b|\bhi\b|हिंदी|हिन्दी/i.test(text);
  const hasDualOrMultiAudio =
    /\bdual[\s._-]*audio\b|\bmulti[\s._-]*audio\b|\bmulti[\s._-]*lang(?:uage)?\b/i.test(
      text
    );

  if (hasExplicitHindi && hasDualOrMultiAudio) {
    return { matched: true, priority: 2, label: 'Hindi · Dual Audio' };
  }
  if (hasExplicitHindi) {
    return { matched: true, priority: 2, label: 'Hindi' };
  }
  if (hasDualOrMultiAudio) {
    return { matched: true, priority: 1, label: 'Dual / Multi-Audio' };
  }

  return { matched: false, priority: 0, label: 'Other' };
}

export function parseResolution(stream) {
  const text = getStreamSearchText(stream);

  if (/\b(2160p|4k|uhd)\b/i.test(text)) {
    return { height: 2160, label: '2160p', allowed: false };
  }
  if (/\b(1440p|2k|qhd)\b/i.test(text)) {
    return { height: 1440, label: '1440p', allowed: false };
  }
  if (/\b(1080p|fhd|full[\s._-]*hd)\b/i.test(text)) {
    return { height: 1080, label: '1080p', allowed: true };
  }
  if (/\b(720p|hd)\b/i.test(text)) {
    return { height: 720, label: '720p', allowed: true };
  }
  if (/\b(480p|sd)\b/i.test(text)) {
    return { height: 480, label: '480p', allowed: true };
  }
  if (/\b(360p)\b/i.test(text)) {
    return { height: 360, label: '360p', allowed: true };
  }

  return { height: 0, label: 'SD', allowed: true };
}

export function normalizeStreamUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Filters for Hindi / Multi-Audio streams up to 1080p, deduplicates by URL/infoHash,
 * prioritizes Hindi + highest allowed resolution, and returns Stremio stream items.
 * @param {Array<Record<string, any>>} rawStreams
 * @returns {Array<Record<string, any>>}
 */
export function filterAndRankStreams(rawStreams) {
  if (!Array.isArray(rawStreams) || rawStreams.length === 0) {
    return [];
  }

  const byKey = new Map();

  for (const item of rawStreams) {
    if (!item || typeof item !== 'object') continue;

    const url = normalizeStreamUrl(item.url);
    const infoHash =
      typeof item.infoHash === 'string' && item.infoHash.trim().length > 0
        ? item.infoHash.trim().toLowerCase()
        : null;
    if (!url && !infoHash) continue;

    const lang = analyzeAudioLanguage(item);
    if (!lang.matched) continue;

    const resInfo = parseResolution(item);
    if (!resInfo.allowed || resInfo.height > MAX_ALLOWED_RESOLUTION) continue;

    const score = lang.priority * 10000 + resInfo.height;
    const formattedName =
      typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name.trim()
        : `Movie Hub Hindi · ${resInfo.label}`;
    const formattedTitle =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.trim()
        : typeof item.description === 'string' && item.description.trim().length > 0
          ? item.description.trim()
          : `${lang.label} · ${resInfo.label}`;

    const stremioStream = {
      name: formattedName,
      title: formattedTitle,
      ...(url
        ? { url }
        : {
            infoHash,
            ...(item.fileIdx !== undefined ? { fileIdx: item.fileIdx } : {}),
          }),
      ...(item.behaviorHints && typeof item.behaviorHints === 'object'
        ? { behaviorHints: item.behaviorHints }
        : {}),
    };

    const dedupKey = url || `hash:${infoHash}:${item.fileIdx ?? ''}`;
    const existing = byKey.get(dedupKey);
    if (!existing || score > existing.score) {
      byKey.set(dedupKey, { score, stream: stremioStream });
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.stream);
}

/**
 * Fetches streams from a single Stremio-compatible source URL with an AbortController timeout.
 * @param {string} baseUrl
 * @param {string} type
 * @param {string} id
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function fetchStreamsFromSource(baseUrl, type, id, options = {}) {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    return [];
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const endpoint = `${baseUrl}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      signal: controller.signal,
    });

    if (!response || !response.ok) {
      return [];
    }

    const payload = await response.json();
    if (!payload || !Array.isArray(payload.streams)) {
      return [];
    }

    return payload.streams;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Concurrently queries all configured sources, applies Hindi/Multi-Audio + <=1080p filtering,
 * deduplicates, and returns the Stremio `{ streams }` payload.
 * @param {{
 *   type: string,
 *   id: string,
 *   sources?: string[],
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch
 * }} params
 * @returns {Promise<{ streams: Array<Record<string, any>> }>}
 */
export async function resolveStreams({
  type,
  id,
  sources = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  if (!VALID_TYPES.has(type) || !IMDB_ID_PATTERN.test(id) || sources.length === 0) {
    return { streams: [] };
  }

  try {
    const settled = await Promise.allSettled(
      sources.map((baseUrl) =>
        fetchStreamsFromSource(baseUrl, type, id, { timeoutMs, fetchImpl })
      )
    );

    const combined = [];
    for (const result of settled) {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) {
        combined.push(...result.value);
      }
    }

    return {
      streams: filterAndRankStreams(combined),
    };
  } catch {
    return { streams: [] };
  }
}

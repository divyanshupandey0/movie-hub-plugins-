/**
 * Core Stremio manifest, verified audio track inspection, Hindi ISO normalization,
 * torrent infoHash/fileIdx verification, stream ranking/deduplication, and diagnostics engine (Node.js ESM).
 */

import {
  buildTorrentSources,
  fetchTorrentFiles,
  parseStreamSeeders,
  probeDirectMediaAudioTracks,
  scrapeTorrentPeersBatchUdp,
  verifyTorrentFileSelection,
} from './mediaInspector.js';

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

export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_SOFT_DEADLINE_MS = 1800;
export const DEFAULT_SOFT_GRACE_MS = 950;
export const DEFAULT_MAX_RETRIES = 0;
export const DEFAULT_PROBE_TIMEOUT_MS = 1200;
export const MAX_ALLOWED_RESOLUTION = 1080;

const RESPONSE_CACHE_TTL_MS = 120_000;
const RESPONSE_CACHE_STALE_MS = 600_000;
const MAX_RESPONSE_CACHE_ENTRIES = 250;

const RESPONSE_CACHE = new Map();
const IN_FLIGHT_REQUESTS = new Map();
const PROVIDER_HEALTH = new Map();

export function clearStreamCache() {
  RESPONSE_CACHE.clear();
  IN_FLIGHT_REQUESTS.clear();
  PROVIDER_HEALTH.clear();
}

const VALID_TYPES = new Set(['movie', 'series']);
const IMDB_ID_PATTERN = /^tt\d+(?::\d+:\d+)?$/;

const LANGUAGE_ALIASES = new Map([
  ['hi', 'hi'],
  ['hin', 'hi'],
  ['hi-in', 'hi'],
  ['hin-in', 'hi'],
  ['hi-latn', 'hi'],
  ['hi-deva', 'hi'],
  ['hindi', 'hi'],
  ['hindustani', 'hi'],
  ['हिंदी', 'hi'],
  ['हिन्दी', 'hi'],
  ['en', 'en'],
  ['eng', 'en'],
  ['english', 'en'],
  ['es', 'es'],
  ['spa', 'es'],
  ['esp', 'es'],
  ['spanish', 'es'],
  ['castellano', 'es'],
  ['latino', 'es'],
  ['ta', 'ta'],
  ['tam', 'ta'],
  ['tamil', 'ta'],
  ['te', 'te'],
  ['tel', 'te'],
  ['telugu', 'te'],
  ['ml', 'ml'],
  ['mal', 'ml'],
  ['malayalam', 'ml'],
  ['kn', 'kn'],
  ['kan', 'kn'],
  ['kannada', 'kn'],
  ['mr', 'mr'],
  ['mar', 'mr'],
  ['marathi', 'mr'],
  ['bn', 'bn'],
  ['ben', 'bn'],
  ['bengali', 'bn'],
  ['pa', 'pa'],
  ['pan', 'pa'],
  ['punjabi', 'pa'],
  ['fr', 'fr'],
  ['fre', 'fr'],
  ['fra', 'fr'],
  ['french', 'fr'],
  ['de', 'de'],
  ['ger', 'de'],
  ['deu', 'de'],
  ['german', 'de'],
  ['ja', 'ja'],
  ['jpn', 'ja'],
  ['japanese', 'ja'],
  ['ko', 'ko'],
  ['kor', 'ko'],
  ['korean', 'ko'],
  ['ru', 'ru'],
  ['rus', 'ru'],
  ['russian', 'ru'],
  ['it', 'it'],
  ['ita', 'it'],
  ['italian', 'it'],
  ['pt', 'pt'],
  ['por', 'pt'],
  ['portuguese', 'pt'],
  ['ar', 'ar'],
  ['ara', 'ar'],
  ['arabic', 'ar'],
  ['zh', 'zh'],
  ['chi', 'zh'],
  ['zho', 'zh'],
  ['chinese', 'zh'],
  ['und', 'und'],
  ['unknown', 'und'],
]);

/**
 * Normalizes a language tag or name (e.g. `hi`, `hin`, `hi-IN`, `Hindi`) to canonical ISO-639-1.
 * @param {unknown} rawCode
 * @returns {string}
 */
export function normalizeLanguageCode(rawCode) {
  if (typeof rawCode !== 'string') return 'und';
  const cleaned = rawCode.trim().toLowerCase().replace(/_/g, '-');
  if (!cleaned) return 'und';

  if (LANGUAGE_ALIASES.has(cleaned)) {
    return LANGUAGE_ALIASES.get(cleaned);
  }

  const baseSubtag = cleaned.split('-')[0];
  if (LANGUAGE_ALIASES.has(baseSubtag)) {
    return LANGUAGE_ALIASES.get(baseSubtag);
  }

  // Handle parenthesized/bracketed tags like "Hindi (India)", "Hindi [hin]", or ISO strings
  const words = cleaned.split(/[\s()[\]:;,/+|]+/).filter(Boolean);
  if (words.length > 1) {
    for (const word of words) {
      const candidate = LANGUAGE_ALIASES.get(word) ?? LANGUAGE_ALIASES.get(word.split('-')[0]);
      if (candidate && candidate !== 'und') {
        return candidate;
      }
    }
  }

  if (/^[a-z]{2,3}$/.test(baseSubtag)) {
    return baseSubtag;
  }

  return 'und';
}

/**
 * Splits structured multi-language strings such as `"hi, en"` or `"Hindi / English"` into unique tokens.
 * @param {unknown} rawValue
 * @returns {Array<{ raw: string, code: string }>}
 */
function parseStructuredLanguageList(rawValue) {
  if (typeof rawValue !== 'string') return [];
  const trimmed = rawValue.trim();
  if (!trimmed) return [];

  const direct = normalizeLanguageCode(trimmed);
  if (!/[,/|+]/.test(trimmed)) {
    return direct !== 'und' ? [{ raw: trimmed, code: direct }] : [];
  }

  const out = [];
  const seenCodes = new Set();
  for (const segment of trimmed.split(/[,/|+\s]+/)) {
    const cleanedSeg = segment.replace(/^[([{]+|[)\]}]+$/g, '').trim();
    if (!cleanedSeg) continue;
    const code = normalizeLanguageCode(cleanedSeg);
    if (code !== 'und' && !seenCodes.has(code)) {
      seenCodes.add(code);
      out.push({ raw: cleanedSeg, code });
    }
  }
  return out;
}

/**
 * Extracts verified/structured audio track descriptors from a stream object.
 * Never fabricates audio tracks from `behaviorHints.filename` or release titles.
 * @param {Record<string, any>} stream
 * @returns {Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }>}
 */
export function extractAudioTracks(stream) {
  if (!stream || typeof stream !== 'object') return [];

  const tracks = [];

  const AUDIO_TRACK_KINDS = new Set(['audio', 'main', 'alternative', 'translation', 'dub']);

  const structuredTrackLists = [
    Array.isArray(stream.probedAudioTracks) ? stream.probedAudioTracks : null,
    Array.isArray(stream.audioTracks) ? stream.audioTracks : null,
    Array.isArray(stream.tracks)
      ? stream.tracks.filter((t) => {
          if (!t || typeof t !== 'object') return false;
          const tType = t.type !== undefined ? String(t.type).toLowerCase() : '';
          const codecType =
            t.codec_type !== undefined ? String(t.codec_type).toLowerCase() : '';
          const trackType =
            t.trackType !== undefined ? String(t.trackType).toLowerCase() : '';
          const kind = t.kind !== undefined ? String(t.kind).toLowerCase() : '';
          const isAudioType =
            (!tType || tType === 'audio' || tType === '2') &&
            (!codecType || codecType === 'audio') &&
            (!trackType || trackType === 'audio');
          const isAllowedKind = !kind || AUDIO_TRACK_KINDS.has(kind);
          return isAudioType && isAllowedKind;
        })
      : null,
    Array.isArray(stream.mediaInfo?.audio) ? stream.mediaInfo.audio : null,
  ].filter(Boolean);

  if (structuredTrackLists.length > 0) {
    const primaryList = structuredTrackLists[0];
    primaryList.forEach((entry, idx) => {
      if (typeof entry === 'string') {
        const languageCode = normalizeLanguageCode(entry);
        tracks.push({
          index: idx,
          rawLanguage: entry,
          languageCode,
          label: entry.trim() || languageCode,
          isDefault: idx === 0,
        });
      } else if (entry && typeof entry === 'object') {
        const rawLang =
          entry.language ??
          entry.languageCode ??
          entry.langCode ??
          entry.lang ??
          entry.iso639 ??
          entry.iso639_1 ??
          entry.iso639_2 ??
          entry.bcp47 ??
          entry.locale ??
          entry.label ??
          entry.title ??
          entry.name ??
          '';
        const languageCode = normalizeLanguageCode(String(rawLang));
        tracks.push({
          index: typeof entry.index === 'number' ? entry.index : idx,
          rawLanguage: String(entry.rawLanguage ?? rawLang),
          languageCode,
          label:
            typeof entry.label === 'string' && entry.label.trim()
              ? entry.label.trim()
              : typeof entry.title === 'string' && entry.title.trim()
                ? entry.title.trim()
                : typeof entry.name === 'string' && entry.name.trim()
                  ? entry.name.trim()
                  : languageCode,
          isDefault: Boolean(entry.isDefault ?? entry.default ?? idx === 0),
        });
      }
    });
    return tracks;
  }

  if (Array.isArray(stream.languages) && stream.languages.length > 0) {
    stream.languages.forEach((lang) => {
      const rawLang = String(lang ?? '').trim();
      if (!rawLang) return;
      const parsed = parseStructuredLanguageList(rawLang);
      if (parsed.length > 0) {
        for (const token of parsed) {
          tracks.push({
            index: tracks.length,
            rawLanguage: token.raw,
            languageCode: token.code,
            label: token.raw,
            isDefault: tracks.length === 0,
          });
        }
      } else {
        const languageCode = normalizeLanguageCode(rawLang);
        tracks.push({
          index: tracks.length,
          rawLanguage: rawLang,
          languageCode,
          label: rawLang,
          isDefault: tracks.length === 0,
        });
      }
    });
    return tracks;
  }

  if (typeof stream.language === 'string' && stream.language.trim().length > 0) {
    const rawLang = stream.language.trim();
    const parsed = parseStructuredLanguageList(rawLang);
    if (parsed.length > 0) {
      for (const token of parsed) {
        tracks.push({
          index: tracks.length,
          rawLanguage: token.raw,
          languageCode: token.code,
          label: token.raw,
          isDefault: tracks.length === 0,
        });
      }
    } else {
      const languageCode = normalizeLanguageCode(rawLang);
      tracks.push({
        index: 0,
        rawLanguage: rawLang,
        languageCode,
        label: rawLang,
        isDefault: true,
      });
    }
  }

  return tracks;
}

/**
 * Selects the preferred verified Hindi audio track if present, otherwise falls back
 * gracefully to the default/original audio track.
 * @param {Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }>} tracks
 * @returns {{ selectedTrack: { index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean } | null, reason: string }}
 */
export function selectPreferredAudioTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return { selectedTrack: null, reason: 'no_verified_tracks' };
  }

  const hindiTrack = tracks.find((t) => t.languageCode === 'hi');
  if (hindiTrack) {
    return { selectedTrack: hindiTrack, reason: 'verified_hindi_track' };
  }

  const defaultTrack = tracks.find((t) => t.isDefault) || tracks[0];
  return { selectedTrack: defaultTrack, reason: 'fallback_default_audio' };
}

/**
 * Normalizes torrent `fileIdx` strictly to a non-negative integer or `null`.
 * @param {unknown} rawFileIdx
 * @returns {number | null}
 */
export function normalizeFileIdx(rawFileIdx) {
  if (rawFileIdx === undefined || rawFileIdx === null || rawFileIdx === '') {
    return null;
  }
  const num =
    typeof rawFileIdx === 'number'
      ? rawFileIdx
      : Number.parseInt(String(rawFileIdx).trim(), 10);
  if (!Number.isInteger(num) || num < 0) {
    return null;
  }
  return num;
}

/**
 * Applies standard CORS headers required by Stremio Web, Desktop, and Android clients.
 * @param {import('http').ServerResponse & { setHeader: Function }} res
 */
export function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

/**
 * Validates and normalizes `type` and `id` query parameters (with URL pathname fallback).
 * @param {Record<string, unknown> | undefined} query
 * @param {string} [requestUrl]
 * @returns {{ valid: boolean, type: string, id: string, error?: string }}
 */
export function parseStreamRequest(query = {}, requestUrl = '') {
  let rawType = typeof query.type === 'string' ? query.type.trim().toLowerCase() : '';
  let rawId = typeof query.id === 'string' ? query.id.trim() : '';

  if ((!rawType || !rawId) && typeof requestUrl === 'string' && requestUrl.length > 0) {
    const pathname = requestUrl.split('?')[0];
    const match = pathname.match(/^\/stream\/([^/]+)\/([^/]+?)(?:\.json)?$/i);
    if (match) {
      if (!rawType) rawType = match[1].trim().toLowerCase();
      if (!rawId) rawId = match[2].trim();
    }
  }

  try {
    rawId = decodeURIComponent(rawId);
  } catch {
    // Keep original string if URI decoding fails
  }

  if (rawId.endsWith('.json')) {
    rawId = rawId.slice(0, -5);
  }

  if (!VALID_TYPES.has(rawType)) {
    return {
      valid: false,
      type: rawType,
      id: rawId,
      error: `Invalid stream type "${rawType || 'missing'}". Expected "movie" or "series".`,
    };
  }

  if (!IMDB_ID_PATTERN.test(rawId)) {
    return {
      valid: false,
      type: rawType,
      id: rawId,
      error: `Invalid IMDb ID "${rawId || 'missing'}". Expected format "tt1234567" or "tt1234567:1:1".`,
    };
  }

  return { valid: true, type: rawType, id: rawId };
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
        parsed.hash = '';
        parsed.search = '';
        parsed.pathname = parsed.pathname.replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
        unique.add(parsed.toString().replace(/\/+$/, ''));
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return unique.size > 0 ? Array.from(unique) : [...fallbackSources];
}

/**
 * Extracts title/description text (excluding `behaviorHints.filename` for audio verification
 * so we never claim Hindi/Multi-Audio from filename alone).
 * @param {Record<string, any>} stream
 * @returns {string}
 */
function getStreamTitleText(stream) {
  const parts = [stream?.name, stream?.title, stream?.description];
  return parts.filter((v) => typeof v === 'string' && v.length > 0).join(' ');
}

/**
 * Extracts searchable metadata text for resolution inspection.
 * @param {Record<string, any>} stream
 * @returns {string}
 */
function getResolutionSearchText(stream) {
  const parts = [
    stream?.name,
    stream?.title,
    stream?.description,
    stream?.quality,
    stream?.behaviorHints?.filename,
    stream?.behaviorHints?.bingeGroup,
  ];
  return parts.filter((v) => typeof v === 'string' && v.length > 0).join(' ');
}

/**
 * Strips or neutralizes misleading unverified Hindi / Multi-Audio / flag claims from display text
 * so players and UIs never display false Hindi badges when audio is non-Hindi or unverified.
 * @param {string} text
 * @returns {string}
 */
function sanitizeUnverifiedAudioClaims(text) {
  if (typeof text !== 'string' || text.length === 0) return text;
  return text
    .replace(/\s*🇮🇳\s*/g, ' ')
    .replace(
      /(?:^|(?<=[\s.[(\-_/|]))(?:hindi(?:\s+ddp(?:\s*5\.1)?)?\s*[+\-–/]\s*eng(?:lish)?|hindi\s+ddp(?:\s*5\.1)?|dual[\s._-]*audio|multi[\s._-]*(?:audio|lang(?:uage)?)|hindi|\[hi\]|\(hi\)|हिंदी|हिन्दी)(?=$|[\s.\])\-_/|,])/gi,
      ''
    )
    .replace(/\[\s*\]|\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/(\r?\n){2,}/g, '\n')
    .trim();
}

const STANDARD_BEHAVIOR_HINT_KEYS = [
  'notWebReady',
  'bingeGroup',
  'filename',
  'videoSize',
  'videoHash',
  'countryWhitelist',
  'proxyHeaders',
];

function deriveFallbackFilename(rawTitle, resInfo, url, infoHash) {
  const firstLine = (rawTitle || '').split(/\r?\n/)[0].trim();
  if (/\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts)$/i.test(firstLine)) {
    return firstLine.replace(/[/\\:*?"<>|]/g, '.');
  }
  if (url) {
    try {
      const lastSeg = new URL(url).pathname.split('/').pop() || '';
      if (/\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts|m3u8)$/i.test(lastSeg)) {
        return lastSeg;
      }
    } catch {
      // Ignore malformed URL
    }
  }
  const cleanStem = firstLine
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9._ -]+/gi, ' ')
    .trim()
    .replace(/\s+/g, '.')
    .slice(0, 72);
  const resSuffix = resInfo?.height ? `.${resInfo.height}p` : '';
  const stem = cleanStem || (infoHash ? `stream.${infoHash.slice(0, 8)}` : 'stream');
  return `${stem}${stem.includes(resSuffix) ? '' : resSuffix}.mkv`;
}

/**
 * Evaluates audio language honestly:
 * - Only claims verified Hindi / Multi-Audio when structured track/container metadata confirms it.
 * - Never uses `behaviorHints.filename` or `🇮🇳` region flag alone to claim Hindi.
 * - Missing metadata is labeled `Unknown` and kept playable.
 * - Priority: 4 = Verified Hindi, 3 = Verified Multi-Audio, 2 = Unverified Title Hint (Hindi), 1 = Unknown, 0 = Verified Non-Hindi.
 * @param {Record<string, any>} stream
 * @returns {{
 *   matched: boolean,
 *   verified: boolean,
 *   priority: number,
 *   label: string,
 *   languageCodes: string[],
 *   tracks: Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }>,
 *   selectedTrack: { index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean } | null,
 *   selectionReason: string
 * }}
 */
export function analyzeAudioLanguage(stream) {
  const tracks = extractAudioTracks(stream);
  const rawCodes = Array.from(
    new Set(tracks.map((t) => t.languageCode).filter((c) => c && c !== 'und'))
  );
  const { selectedTrack, reason: selectionReason } = selectPreferredAudioTrack(tracks);

  // Order languageCodes so the selected/preferred language (e.g. 'hi') comes first
  const languageCodes =
    selectedTrack && selectedTrack.languageCode !== 'und'
      ? [
          selectedTrack.languageCode,
          ...rawCodes.filter((c) => c !== selectedTrack.languageCode),
        ]
      : rawCodes;

  const normalizedTracks =
    selectedTrack && tracks.length > 0
      ? tracks.map((t) => ({
          ...t,
          isDefault: t.index === selectedTrack.index,
        }))
      : tracks;

  if (tracks.length > 0 && languageCodes.length > 0) {
    const hasVerifiedHindi = languageCodes.includes('hi');
    if (hasVerifiedHindi && languageCodes.length > 1) {
      return {
        matched: true,
        verified: true,
        priority: 4,
        label: 'Hindi · Multi-Audio (Verified)',
        languageCodes,
        tracks: normalizedTracks,
        selectedTrack: selectedTrack ? { ...selectedTrack, isDefault: true } : null,
        selectionReason,
      };
    }
    if (hasVerifiedHindi) {
      return {
        matched: true,
        verified: true,
        priority: 4,
        label: 'Hindi (Verified)',
        languageCodes,
        tracks: normalizedTracks,
        selectedTrack: selectedTrack ? { ...selectedTrack, isDefault: true } : null,
        selectionReason,
      };
    }
    if (languageCodes.length > 1) {
      return {
        matched: true,
        verified: true,
        priority: 3,
        label: `Multi-Audio (${languageCodes.join(', ')})`,
        languageCodes,
        tracks: normalizedTracks,
        selectedTrack: selectedTrack ? { ...selectedTrack, isDefault: true } : null,
        selectionReason,
      };
    }

    const singleCode = languageCodes[0];
    return {
      matched: true,
      verified: true,
      priority: 0,
      label: singleCode.toUpperCase(),
      languageCodes,
      tracks: normalizedTracks,
      selectedTrack: selectedTrack ? { ...selectedTrack, isDefault: true } : null,
      selectionReason,
    };
  }

  // No structured audio tracks — inspect title/description and filename ONLY as an unverified Hindi candidate
  // (never claim verified audio or emit `stream.languages` from filename/title alone).
  const hindiHintPattern =
    /(?:^|[^a-z0-9])(hindi|hin|hi-in|hin-in|hi-deva|hi-latn|hindustani)(?:[^a-z0-9]|$)|hindi(?:ddp|dd|aac|ac3|\+|5\.1)|(?:\[|\(|\+\s*|\/\s*)hi(?:\]|\)|\s*\+|\s*\/)|हिंदी|हिन्दी/i;
  const titleText = getStreamTitleText(stream);
  const filenameText =
    typeof stream?.behaviorHints?.filename === 'string'
      ? stream.behaviorHints.filename
      : '';
  const hasUnverifiedTitleHindi = hindiHintPattern.test(titleText);
  const hasUnverifiedFilenameHindi = !hasUnverifiedTitleHindi && hindiHintPattern.test(filenameText);

  if (hasUnverifiedTitleHindi || hasUnverifiedFilenameHindi) {
    return {
      matched: true,
      verified: false,
      priority: 2,
      label: hasUnverifiedTitleHindi
        ? 'Hindi candidate (unverified — title)'
        : 'Hindi candidate (unverified — filename)',
      languageCodes: [],
      tracks: [],
      selectedTrack: null,
      selectionReason: hasUnverifiedTitleHindi
        ? 'unverified_title_hint'
        : 'unverified_filename_hint',
    };
  }

  const otherLangMatch = titleText.match(
    /(?:^|[^a-z0-9])(english|eng|spanish|esp|french|fre|german|ger|deu|russian|rus|italian|ita|portuguese|por|tamil|tam|telugu|tel|malayalam|mal|kannada|kan|japanese|jpn|korean|kor|arabic|ara|chinese|chi|zho|latino|castellano)(?:[^a-z0-9]|$)/i
  );

  if (otherLangMatch) {
    const normalized = normalizeLanguageCode(otherLangMatch[1]);
    return {
      matched: true,
      verified: false,
      priority: 0,
      label: normalized !== 'und' ? normalized.toUpperCase() : 'Other',
      languageCodes: normalized !== 'und' ? [normalized] : [],
      tracks: [],
      selectedTrack: null,
      selectionReason: 'title_non_hindi',
    };
  }

  return {
    matched: true,
    verified: false,
    priority: 1,
    label: 'Unknown',
    languageCodes: [],
    tracks: [],
    selectedTrack: null,
    selectionReason: 'no_verified_tracks',
  };
}

function matchLowerRes(text) {
  if (/(?:^|[^a-z0-9])(1080p|fhd|full[\s._-]*hd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 1080, label: '1080p', allowed: true };
  }
  if (/(?:^|[^a-z0-9])(720p|hd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 720, label: '720p', allowed: true };
  }
  if (/(?:^|[^a-z0-9])(480p|sd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 480, label: '480p', allowed: true };
  }
  if (/(?:^|[^a-z0-9])(360p)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 360, label: '360p', allowed: true };
  }
  return null;
}

function matchHighRes(text) {
  if (/(?:^|[^a-z0-9])(2160p|4k|uhd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 2160, label: '2160p', allowed: false };
  }
  if (/(?:^|[^a-z0-9])(1440p|2k|qhd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 1440, label: '1440p', allowed: false };
  }
  return null;
}

/**
 * Detects video resolution from a stream object and enforces the 1080p ceiling.
 * Rejects 4K (2160p/UHD) and 1440p (2K/QHD). Preserves 1080p/720p encodes mastered from UHD/4K sources.
 * @param {Record<string, any>} stream
 * @returns {{ height: number, label: string, allowed: boolean }}
 */
export function parseResolution(stream) {
  const badgeText = [stream?.name, stream?.quality]
    .filter((v) => typeof v === 'string' && v.length > 0)
    .join(' ');
  const filenameText =
    typeof stream?.behaviorHints?.filename === 'string'
      ? stream.behaviorHints.filename
      : '';

  // 1. Respect explicit target resolution in stream badge (`name`/`quality`) when not 4K/1440p
  if (badgeText) {
    const badgeHigh = matchHighRes(badgeText);
    const badgeLow = matchLowerRes(badgeText);
    if (badgeHigh && !badgeLow) return badgeHigh;
    if (badgeLow && !badgeHigh) {
      // Allow 1080p/720p rips that cite UHD/4K source (e.g., "1080p Hybrid UHD WEB-DL" or "1080p 4K RM")
      const hasExplicit2160or1440File = /(?:^|[^a-z0-9])(2160p|1440p)(?:[^a-z0-9]|$)/i.test(
        filenameText
      );
      if (!hasExplicit2160or1440File) {
        return badgeLow;
      }
    }
  }

  // 2. Respect explicit target encode resolution in selected filename (`1080p UHD BluRay` -> 1080p)
  if (filenameText) {
    const fileLow = matchLowerRes(filenameText);
    const hasExplicitHighPixels = /(?:^|[^a-z0-9])(2160p|1440p)(?:[^a-z0-9]|$)/i.test(
      filenameText
    );
    if (fileLow && !hasExplicitHighPixels) {
      return fileLow;
    }
  }

  // 3. Fallback across all metadata fields
  const text = getResolutionSearchText(stream);
  const fullHigh = matchHighRes(text);
  if (fullHigh) return fullHigh;
  const fullLow = matchLowerRes(text);
  if (fullLow) return fullLow;

  return { height: 0, label: 'Unknown', allowed: true };
}

/**
 * Normalizes a stream URL for deduplication and validates HTTP(S) scheme.
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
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
 * Evaluates a single raw upstream stream item, normalizing `fileIdx` (and verifying
 * multi-file torrent selections when `torrentFiles` are present), exposing verified
 * audio tracks with Hindi selected by default when present, and never claiming
 * unverified Hindi/Multi-Audio from filenames.
 * @param {Record<string, any>} item
 * @param {{ type?: string, id?: string }} [context]
 * @returns {{
 *   accepted: boolean,
 *   reason?: string,
 *   dedupKey?: string,
 *   score?: number,
 *   selectedFileIdx?: number | null,
 *   fileVerification?: Record<string, any> | null,
 *   lang?: ReturnType<typeof analyzeAudioLanguage>,
 *   audioVerification?: 'verified_hindi' | 'verified_non_hindi' | 'unverified',
 *   parsedSeeders?: number | null,
 *   liveSeeders?: number | null,
 *   effectiveSeeders?: number | null,
 *   isDeadZeroSeeder?: boolean,
 *   resInfo?: { height: number, label: string, allowed: boolean },
 *   stream?: Record<string, any>
 * }}
 */
export function evaluateStreamItem(item, context = {}) {
  if (!item || typeof item !== 'object') {
    return { accepted: false, reason: 'invalid_stream_object' };
  }

  const hasRawUrl = typeof item.url === 'string' && item.url.trim().length > 0;
  const url = normalizeStreamUrl(item.url);

  const hasRawExternalUrl =
    typeof item.externalUrl === 'string' && item.externalUrl.trim().length > 0;
  const externalUrl = normalizeStreamUrl(item.externalUrl);

  const infoHash =
    typeof item.infoHash === 'string' && item.infoHash.trim().length > 0
      ? item.infoHash.trim().toLowerCase()
      : null;

  if (hasRawUrl && !url && !infoHash && !externalUrl) {
    return { accepted: false, reason: 'invalid_url' };
  }

  if (hasRawExternalUrl && !externalUrl && !url && !infoHash) {
    return { accepted: false, reason: 'invalid_external_url' };
  }

  if (!url && !infoHash && !externalUrl) {
    return { accepted: false, reason: 'unplayable_missing_source' };
  }

  const resInfo = parseResolution(item);
  if (!resInfo.allowed || resInfo.height > MAX_ALLOWED_RESOLUTION) {
    return { accepted: false, reason: 'resolution_above_1080p', resInfo };
  }

  const rawFileIdx = normalizeFileIdx(
    item.fileIdx ?? item.behaviorHints?.fileIdx ?? item.torrent?.fileIdx
  );
  let selectedFileIdx = rawFileIdx;
  let fileVerification = item._fileVerification ?? null;

  const torrentFiles = Array.isArray(item.torrentFiles)
    ? item.torrentFiles
    : Array.isArray(item.files)
      ? item.files
      : null;

  if (infoHash && torrentFiles && torrentFiles.length > 0) {
    fileVerification = verifyTorrentFileSelection(torrentFiles, rawFileIdx, context);
    if (
      !fileVerification.verified &&
      (fileVerification.reason === 'requested_episode_not_found' ||
        fileVerification.reason === 'no_video_files_in_torrent')
    ) {
      return { accepted: false, reason: fileVerification.reason, resInfo, fileVerification };
    }
    if (fileVerification.verified && fileVerification.fileIdx !== null) {
      selectedFileIdx = fileVerification.fileIdx;
    }
  }

  const lang = analyzeAudioLanguage(item);
  const hasVerifiedHindi = lang.verified && lang.languageCodes.includes('hi');
  const audioVerification = hasVerifiedHindi
    ? 'verified_hindi'
    : lang.verified
      ? 'verified_non_hindi'
      : 'unverified';

  const parsedSeeders = parseStreamSeeders(item);
  const liveSeeders =
    typeof item._liveSeeders === 'number' && Number.isFinite(item._liveSeeders)
      ? item._liveSeeders
      : null;
  const effectiveSeeders = liveSeeders !== null ? liveSeeders : parsedSeeders;
  const isDeadZeroSeeder = effectiveSeeders === 0;

  let seederScore = 0;
  if (isDeadZeroSeeder) {
    seederScore = -500000;
  } else if (effectiveSeeders !== null) {
    if (effectiveSeeders >= 10) {
      seederScore = 120000 + Math.min(effectiveSeeders, 500) * 50;
    } else if (effectiveSeeders >= 5) {
      seederScore = 60000 + effectiveSeeders * 2000;
    } else if (effectiveSeeders >= 2) {
      seederScore = 20000 + effectiveSeeders * 2000;
    } else if (effectiveSeeders === 1) {
      seederScore = -120000;
    }
  }

  const baseName =
    typeof item.name === 'string' && item.name.trim().length > 0
      ? item.name.trim()
      : `Movie Hub · ${resInfo.label}`;

  const rawTitle =
    typeof item.title === 'string' && item.title.trim().length > 0
      ? item.title.trim()
      : typeof item.description === 'string' && item.description.trim().length > 0
        ? item.description.trim()
        : `${lang.label} · ${resInfo.label}`;

  const isAuthWallPlaceholder =
    Boolean(url && /\/signin\.mp4(?:$|\?)/i.test(url)) ||
    /you must sign in|sign in required|login required/i.test(`${baseName} ${rawTitle}`);
  const isCamOrTelesync =
    /(?:^|[^a-z0-9.])(cam|camrip|hdcam|hdts|telesync|telecine|ts)(?=$|[^a-z0-9])/i.test(
      `${baseName} ${rawTitle} ${item.behaviorHints?.filename || ''}`
    );

  const missingFileIdxPenalty = infoHash && selectedFileIdx === null ? -40000 : 0;
  const authWallPenalty = isAuthWallPlaceholder ? -400000 : 0;
  const camPenalty = isCamOrTelesync ? -105000 : 0;
  const transportBonus = url ? 15000 : infoHash ? 1000 : 0;
  const score =
    lang.priority * 100000 +
    seederScore +
    missingFileIdxPenalty +
    authWallPenalty +
    camPenalty +
    resInfo.height * 10 +
    transportBonus;

  let finalName = baseName;
  let finalTitle = rawTitle;

  if (hasVerifiedHindi && lang.selectedTrack) {
    finalTitle = `[Verified Audio: HI · Default Track #${lang.selectedTrack.index}] ${rawTitle}`;
  } else if (lang.verified && lang.selectedTrack) {
    // Verified container tracks PROVE Hindi is NOT present -> strip false Hindi claims
    const cleanTitle = sanitizeUnverifiedAudioClaims(rawTitle);
    const cleanName = sanitizeUnverifiedAudioClaims(baseName);
    finalName = cleanName || baseName;
    finalTitle = `[Verified Audio: ${lang.selectedTrack.languageCode.toUpperCase()} · Original] ${cleanTitle}`;
  } else if (!lang.verified && rawTitle !== `${lang.label} · ${resInfo.label}`) {
    // Unverified upstream stream: label honestly without erasing release language text from title/description
    // and never emit `stream.languages` unless container tracks are verified.
    const hasAudioClaim =
      lang.selectionReason === 'unverified_title_hint' ||
      lang.selectionReason === 'unverified_filename_hint' ||
      /hindi|hin|\[hi\]|\(hi\)|dual[\s._-]*audio|multi[\s._-]*(?:audio|lang(?:uage)?)|🇮🇳|हिंदी|हिन्दी/i.test(
        `${baseName} ${rawTitle} ${item.behaviorHints?.filename || ''}`
      );
    if (hasAudioClaim && !/^\[Audio: Unverified\]/i.test(rawTitle)) {
      finalTitle = `[Audio: Unverified] ${rawTitle}`;
    }
  }

  // Strictly Stremio-compatible Stream object (no unknown top-level/behaviorHint properties)
  const stremioStream = {
    name: finalName,
    title: finalTitle,
  };

  if (typeof item.description === 'string' && item.description.trim().length > 0) {
    stremioStream.description =
      lang.verified && !hasVerifiedHindi
        ? sanitizeUnverifiedAudioClaims(item.description.trim()) || item.description.trim()
        : item.description.trim();
  }
  if (url) {
    stremioStream.url = url;
  }
  if (infoHash) {
    stremioStream.infoHash = infoHash;
    if (selectedFileIdx !== null) {
      stremioStream.fileIdx = selectedFileIdx;
    }
    stremioStream.sources = buildTorrentSources(infoHash, item.sources);
  }
  if (externalUrl) {
    stremioStream.externalUrl = externalUrl;
  }

  const baseHints = {};
  if (item.behaviorHints && typeof item.behaviorHints === 'object') {
    for (const key of STANDARD_BEHAVIOR_HINT_KEYS) {
      if (item.behaviorHints[key] !== undefined) {
        baseHints[key] = item.behaviorHints[key];
      }
    }
  }

  if (fileVerification?.verified && fileVerification.selectedPath) {
    const parts = fileVerification.selectedPath.split('/');
    baseHints.filename = parts[parts.length - 1];
    if (!baseHints.videoSize && typeof fileVerification.selectedLength === 'number') {
      baseHints.videoSize = fileVerification.selectedLength;
    }
  } else if (infoHash && !baseHints.filename) {
    baseHints.filename = deriveFallbackFilename(rawTitle, resInfo, url, infoHash);
  }

  const hasHeaders =
    item.headers && typeof item.headers === 'object' && !Array.isArray(item.headers);
  const refererVal =
    typeof item.referer === 'string' && item.referer.trim().length > 0
      ? item.referer.trim()
      : null;

  if ((hasHeaders || refererVal) && !baseHints.proxyHeaders) {
    baseHints.proxyHeaders = {
      request: {
        ...(hasHeaders ? item.headers : {}),
        ...(refererVal ? { Referer: refererVal } : {}),
      },
    };
  }

  if (Object.keys(baseHints).length > 0) {
    stremioStream.behaviorHints = baseHints;
  }

  if (hasHeaders) {
    stremioStream.headers = item.headers;
  }
  if (refererVal) {
    stremioStream.referer = refererVal;
  }
  if (Array.isArray(item.subtitles) && item.subtitles.length > 0) {
    stremioStream.subtitles = item.subtitles;
  }

  if (lang.verified && lang.languageCodes.length > 0) {
    stremioStream.languages = lang.languageCodes;
  }

  const dedupKey = url
    ? `url:${url}`
    : infoHash
      ? `hash:${infoHash}:${selectedFileIdx ?? 'none'}`
      : `ext:${externalUrl}`;

  return {
    accepted: true,
    dedupKey,
    score,
    selectedFileIdx,
    fileVerification,
    lang,
    audioVerification,
    parsedSeeders,
    liveSeeders,
    effectiveSeeders,
    isDeadZeroSeeder,
    resInfo,
    stream: stremioStream,
  };
}

function deduplicateStreamMap(byKey) {
  const concreteHashes = new Set();
  for (const key of byKey.keys()) {
    if (key.startsWith('hash:') && !key.endsWith(':none')) {
      const parts = key.split(':');
      if (parts[1]) concreteHashes.add(parts[1]);
    }
  }
  for (const hash of concreteHashes) {
    byKey.delete(`hash:${hash}:none`);
  }
  return Array.from(byKey.values()).sort((a, b) => b.score - a.score);
}

/**
 * Filters streams up to 1080p, preserves playable streams without fabricating Hindi,
 * deduplicates by URL/infoHash+fileIdx/externalUrl, and ranks verified Hindi first.
 * @param {Array<Record<string, any>>} rawStreams
 * @param {{ type?: string, id?: string }} [context]
 * @returns {Array<Record<string, any>>}
 */
export function filterAndRankStreams(rawStreams, context = {}) {
  if (!Array.isArray(rawStreams) || rawStreams.length === 0) {
    return [];
  }

  const byKey = new Map();

  for (const item of rawStreams) {
    const result = evaluateStreamItem(item, context);
    if (!result.accepted || !result.dedupKey || !result.stream) continue;

    const existing = byKey.get(result.dedupKey);
    if (!existing || (result.score ?? 0) > existing.score) {
      byKey.set(result.dedupKey, {
        score: result.score ?? 0,
        stream: result.stream,
      });
    }
  }

  return deduplicateStreamMap(byKey).map((entry) => entry.stream);
}

/**
 * Enriches top playable candidates with `.torrent` `infoHash`+`fileIdx` file verification
 * and optional direct HTTP/HLS container audio probing within a strict time budget.
 * @param {Array<Record<string, any>>} rawStreams
 * @param {{
 *   type?: string,
 *   id?: string,
 *   verifyTorrents?: boolean,
 *   probeMediaUrls?: boolean,
 *   maxVerifyCandidates?: number,
 *   probeTimeoutMs?: number,
 *   fetchImpl?: typeof fetch
 * }} [options]
 */
export async function enrichStreamsWithVerification(rawStreams, options = {}) {
  if (!Array.isArray(rawStreams) || rawStreams.length === 0) return rawStreams;

  const verifyTorrents = options.verifyTorrents !== false;
  const verifyPeers = options.verifyPeers ?? verifyTorrents;
  const probeMediaUrls = options.probeMediaUrls !== false;
  const maxVerifyCandidates = options.maxVerifyCandidates ?? 16;
  const maxPeerScrapeCandidates = options.maxPeerScrapeCandidates ?? 25;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if ((!verifyTorrents && !probeMediaUrls && !verifyPeers) || typeof fetchImpl !== 'function') {
    return rawStreams;
  }

  const allowedCandidates = rawStreams.filter(
    (item) => item && typeof item === 'object' && parseResolution(item).allowed
  );

  // Order for .torrent fileIdx verification: missing fileIdx first, then highest language/seeder rank
  const fileCheckOrdered = [...allowedCandidates].sort((a, b) => {
    const aMissing = a.infoHash && normalizeFileIdx(a.fileIdx) === null ? 1 : 0;
    const bMissing = b.infoHash && normalizeFileIdx(b.fileIdx) === null ? 1 : 0;
    if (aMissing !== bMissing) return bMissing - aMissing;
    const langDiff = analyzeAudioLanguage(b).priority - analyzeAudioLanguage(a).priority;
    if (langDiff !== 0) return langDiff;
    return (parseStreamSeeders(b) ?? 0) - (parseStreamSeeders(a) ?? 0);
  });

  // Order for UDP peer/seeder verification: highest ranked candidates first so ALL top picks get live peer counts
  const peerCheckOrdered = [...allowedCandidates].sort((a, b) => {
    const langDiff = analyzeAudioLanguage(b).priority - analyzeAudioLanguage(a).priority;
    if (langDiff !== 0) return langDiff;
    return (parseStreamSeeders(b) ?? 0) - (parseStreamSeeders(a) ?? 0);
  });

  const torrentHashesToCheck = new Set();
  const urlsToProbe = new Set();
  const hashesForPeerCheck = new Set();

  // Always verify .torrent metadata for top 3 ranked hashes + missing-fileIdx candidates (up to maxVerifyCandidates)
  for (const item of peerCheckOrdered) {
    const hash =
      typeof item?.infoHash === 'string' ? item.infoHash.trim().toLowerCase() : '';
    if (
      verifyTorrents &&
      /^[a-f0-9]{40}$/.test(hash) &&
      !Array.isArray(item.torrentFiles) &&
      !Array.isArray(item.files) &&
      torrentHashesToCheck.size < Math.min(4, maxVerifyCandidates)
    ) {
      torrentHashesToCheck.add(hash);
    }
    if (verifyPeers && /^[a-f0-9]{40}$/.test(hash) && hashesForPeerCheck.size < maxPeerScrapeCandidates) {
      hashesForPeerCheck.add(hash);
    }
  }

  for (const item of fileCheckOrdered) {
    const hash =
      typeof item?.infoHash === 'string' ? item.infoHash.trim().toLowerCase() : '';
    if (
      verifyTorrents &&
      /^[a-f0-9]{40}$/.test(hash) &&
      !Array.isArray(item.torrentFiles) &&
      !Array.isArray(item.files) &&
      torrentHashesToCheck.size < maxVerifyCandidates
    ) {
      torrentHashesToCheck.add(hash);
    }

    const url = normalizeStreamUrl(item?.url);
    const hasStructured = extractAudioTracks(item).length > 0;
    if (
      probeMediaUrls &&
      url &&
      !hasStructured &&
      urlsToProbe.size < maxVerifyCandidates
    ) {
      urlsToProbe.add(url);
    }
  }

  const torrentFileMap = new Map();
  const probedUrlMap = new Map();
  let peerScrapeMap = new Map();

  await Promise.allSettled([
    ...Array.from(torrentHashesToCheck).map(async (hash) => {
      const files = await fetchTorrentFiles(hash, {
        timeoutMs: probeTimeoutMs,
        fetchImpl,
      });
      if (files) {
        torrentFileMap.set(hash, files);
      } else {
        console.warn(
          JSON.stringify({
            event: 'stremio_playback_probe_failure',
            probe: 'torrent_metadata',
            infoHash: hash,
            reason: 'itorrents_unavailable_or_timeout',
          })
        );
      }
    }),
    ...Array.from(urlsToProbe).map(async (url) => {
      const tracks = await probeDirectMediaAudioTracks(url, normalizeLanguageCode, {
        timeoutMs: probeTimeoutMs,
        fetchImpl,
      });
      if (tracks) probedUrlMap.set(url, tracks);
    }),
    (async () => {
      if (!verifyPeers || hashesForPeerCheck.size === 0) return;
      peerScrapeMap = await scrapeTorrentPeersBatchUdp(Array.from(hashesForPeerCheck), {
        timeoutMs: Math.max(1400, Math.min(1800, probeTimeoutMs + 300)),
      });
      for (const [hash, peerInfo] of peerScrapeMap.entries()) {
        if (peerInfo.seeders === 0) {
          console.warn(
            JSON.stringify({
              event: 'stremio_playback_probe_failure',
              probe: 'udp_tracker_scrape',
              infoHash: hash,
              liveSeeders: 0,
              leechers: peerInfo.leechers,
              tracker: peerInfo.tracker,
              reason: 'zero_live_seeders',
            })
          );
        }
      }
    })(),
  ]);

  return rawStreams.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const hash =
      typeof item.infoHash === 'string' ? item.infoHash.trim().toLowerCase() : '';
    const url = normalizeStreamUrl(item.url);

    const torrentFiles = torrentFileMap.get(hash);
    const probedTracks = url ? probedUrlMap.get(url) : undefined;
    const peerInfo = hash ? peerScrapeMap.get(hash) : undefined;

    if (!torrentFiles && !probedTracks && !peerInfo) return item;

    return {
      ...item,
      ...(torrentFiles ? { torrentFiles } : {}),
      ...(probedTracks ? { probedAudioTracks: probedTracks } : {}),
      ...(peerInfo ? { _liveSeeders: peerInfo.seeders, _liveLeechers: peerInfo.leechers } : {}),
    };
  });
}

/**
 * Evaluates a single provider's raw streams for per-provider, seeder, and audio-track diagnostics.
 * @param {Array<Record<string, any>>} rawStreams
 * @param {{ type?: string, id?: string }} [context]
 */
function analyzeProviderStreams(rawStreams, context = {}) {
  const seenKeys = new Set();
  const rejectionReasons = {};
  const audioSample = [];
  let acceptedCount = 0;
  let rejectedCount = 0;
  let verifiedHindiCount = 0;
  let verifiedNonHindiCount = 0;
  let unknownAudioCount = 0;
  let missingFileIdxCount = 0;
  let verifiedFileIdxCount = 0;
  let correctedFileIdxCount = 0;
  let zeroSeederCount = 0;

  for (const item of rawStreams) {
    const evaluation = evaluateStreamItem(item, context);
    if (!evaluation.accepted || !evaluation.dedupKey) {
      rejectedCount++;
      const reason = evaluation.reason || 'rejected';
      rejectionReasons[reason] = (rejectionReasons[reason] || 0) + 1;
      continue;
    }

    if (seenKeys.has(evaluation.dedupKey)) {
      rejectedCount++;
      const dupReason = evaluation.dedupKey.startsWith('url:')
        ? 'duplicate_url'
        : evaluation.dedupKey.startsWith('hash:')
          ? 'duplicate_infohash'
          : 'duplicate_external_url';
      rejectionReasons[dupReason] = (rejectionReasons[dupReason] || 0) + 1;
      continue;
    }

    seenKeys.add(evaluation.dedupKey);
    acceptedCount++;

    if (evaluation.audioVerification === 'verified_hindi') {
      verifiedHindiCount++;
    } else if (evaluation.audioVerification === 'verified_non_hindi') {
      verifiedNonHindiCount++;
    } else {
      unknownAudioCount++;
    }

    if (evaluation.isDeadZeroSeeder) {
      zeroSeederCount++;
    }

    if (evaluation.stream?.infoHash && evaluation.selectedFileIdx === null) {
      missingFileIdxCount++;
    }

    if (evaluation.fileVerification?.verified) {
      verifiedFileIdxCount++;
      if (evaluation.fileVerification.corrected) {
        correctedFileIdxCount++;
      }
    }

    const sampleEntry = {
      name: evaluation.stream?.name,
      selectedFileIdx: evaluation.selectedFileIdx ?? null,
      fileVerified: Boolean(evaluation.fileVerification?.verified),
      fileCorrected: Boolean(evaluation.fileVerification?.corrected),
      selectedFilePath: evaluation.fileVerification?.selectedPath ?? null,
      filename: evaluation.stream?.behaviorHints?.filename ?? null,
      trackersCount: Array.isArray(evaluation.stream?.sources)
        ? evaluation.stream.sources.length
        : 0,
      parsedSeeders: evaluation.parsedSeeders ?? null,
      liveSeeders: evaluation.liveSeeders ?? null,
      detectedLanguageCodes: evaluation.lang?.languageCodes ?? [],
      detectedAudioTracks: evaluation.lang?.tracks ?? [],
      selectedAudioTrack: evaluation.lang?.selectedTrack ?? null,
      selectionReason: evaluation.lang?.selectionReason ?? 'unknown',
      audioVerification: evaluation.audioVerification ?? 'unverified',
    };

    if (audioSample.length < 5) {
      audioSample.push(sampleEntry);
    } else if (
      (sampleEntry.fileVerified || sampleEntry.audioVerification !== 'unverified') &&
      audioSample.some((s) => !s.fileVerified && s.audioVerification === 'unverified')
    ) {
      const replaceIdx = audioSample.findIndex(
        (s) => !s.fileVerified && s.audioVerification === 'unverified'
      );
      if (replaceIdx !== -1) {
        audioSample[replaceIdx] = sampleEntry;
      }
    }
  }

  return {
    acceptedCount,
    rejectedCount,
    rejectionReasons,
    verifiedHindiCount,
    verifiedNonHindiCount,
    unknownAudioCount,
    missingFileIdxCount,
    verifiedFileIdxCount,
    correctedFileIdxCount,
    zeroSeederCount,
    audioSample,
  };
}

/**
 * Fetches streams from a single Stremio-compatible source URL with timeout and configurable retries.
 * @param {string} baseUrl
 * @param {string} type
 * @param {string} id
 * @param {{ timeoutMs?: number, maxRetries?: number, retryDelayMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{
 *   streams: Array<Record<string, any>>,
 *   diagnostic: Record<string, any>
 * }>}
 */
export async function fetchStreamsFromSourceWithDiagnostics(
  baseUrl,
  type,
  id,
  options = {}
) {
  const health = PROVIDER_HEALTH.get(baseUrl);
  const now = Date.now();
  const hasRecentTimeouts =
    health &&
    health.consecutiveTimeouts >= 2 &&
    now - health.updatedAt < 60_000;

  const baseTimeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const timeoutMs = hasRecentTimeouts
    ? Math.min(baseTimeoutMs, 850)
    : baseTimeoutMs;

  const maxRetries =
    typeof options.maxRetries === 'number' && options.maxRetries >= 0
      ? options.maxRetries
      : DEFAULT_MAX_RETRIES;
  const retryDelayMs =
    typeof options.retryDelayMs === 'number' && options.retryDelayMs >= 0
      ? options.retryDelayMs
      : 100;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const skipPerItemStats = options.skipPerItemStats === true;
  const externalSignal = options.signal;

  const startedAt = Date.now();
  const endpoint = `${baseUrl}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;

  if (typeof fetchImpl !== 'function') {
    return {
      streams: [],
      diagnostic: {
        provider: baseUrl,
        ok: false,
        status: null,
        error: 'fetch_unavailable',
        attempts: 0,
        responseTimeMs: Date.now() - startedAt,
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        rejectionReasons: {},
      },
    };
  }

  let attempts = 0;
  let lastStatus = null;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    attempts++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
    const onExternalAbort = () => controller.abort(externalSignal?.reason || 'soft_deadline');
    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        signal: controller.signal,
      });

      lastStatus = response?.status ?? null;

      if (!response || !response.ok) {
        lastError = `http_${lastStatus ?? 'error'}`;
        if (attempt < maxRetries && lastStatus && (lastStatus >= 500 || lastStatus === 429)) {
          if (retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, retryDelayMs));
          }
          continue;
        }
        return {
          streams: [],
          diagnostic: {
            provider: baseUrl,
            ok: false,
            status: lastStatus,
            error: lastError,
            attempts,
            responseTimeMs: Date.now() - startedAt,
            rawCount: 0,
            acceptedCount: 0,
            rejectedCount: 0,
            rejectionReasons: {},
          },
        };
      }

      let payload;
      try {
        payload = await response.json();
      } catch {
        return {
          streams: [],
          diagnostic: {
            provider: baseUrl,
            ok: false,
            status: lastStatus,
            error: 'invalid_json',
            attempts,
            responseTimeMs: Date.now() - startedAt,
            rawCount: 0,
            acceptedCount: 0,
            rejectedCount: 0,
            rejectionReasons: {},
          },
        };
      }

      if (!payload || !Array.isArray(payload.streams)) {
        return {
          streams: [],
          diagnostic: {
            provider: baseUrl,
            ok: false,
            status: lastStatus,
            error: 'missing_streams_array',
            attempts,
            responseTimeMs: Date.now() - startedAt,
            rawCount: 0,
            acceptedCount: 0,
            rejectedCount: 0,
            rejectionReasons: {},
          },
        };
      }

      const elapsed = Date.now() - startedAt;
      PROVIDER_HEALTH.set(baseUrl, {
        consecutiveTimeouts: 0,
        lastLatencyMs: elapsed,
        updatedAt: Date.now(),
      });

      const rawStreams = payload.streams;
      const stats = skipPerItemStats
        ? {
            acceptedCount: rawStreams.length,
            rejectedCount: 0,
            rejectionReasons: {},
          }
        : analyzeProviderStreams(rawStreams, { type, id });

      return {
        streams: rawStreams.map((s) => ({ ...s, _provider: baseUrl })),
        diagnostic: {
          provider: baseUrl,
          ok: true,
          status: lastStatus,
          error: null,
          attempts,
          responseTimeMs: elapsed,
          rawCount: rawStreams.length,
          acceptedCount: stats.acceptedCount,
          rejectedCount: stats.rejectedCount,
          rejectionReasons: stats.rejectionReasons,
          verifiedHindiCount: stats.verifiedHindiCount ?? 0,
          verifiedNonHindiCount: stats.verifiedNonHindiCount ?? 0,
          unknownAudioCount: stats.unknownAudioCount ?? 0,
          missingFileIdxCount: stats.missingFileIdxCount ?? 0,
          verifiedFileIdxCount: stats.verifiedFileIdxCount ?? 0,
          correctedFileIdxCount: stats.correctedFileIdxCount ?? 0,
          audioSample: stats.audioSample ?? [],
        },
      };
    } catch (err) {
      const isAbort =
        (err instanceof Error && err.name === 'AbortError') ||
        err === 'timeout' ||
        err === 'soft_deadline' ||
        controller.signal.aborted ||
        Boolean(externalSignal?.aborted);
      const abortReason = externalSignal?.aborted
        ? String(externalSignal.reason || 'soft_deadline')
        : controller.signal.aborted
          ? String(controller.signal.reason || 'timeout')
          : typeof err === 'string'
            ? err
            : null;
      lastError = isAbort
        ? abortReason === 'soft_deadline'
          ? 'soft_deadline_timeout'
          : 'timeout'
        : err instanceof Error
          ? err.message
          : 'network_error';

      if (isAbort) {
        const prev = PROVIDER_HEALTH.get(baseUrl);
        PROVIDER_HEALTH.set(baseUrl, {
          consecutiveTimeouts: (prev?.consecutiveTimeouts ?? 0) + 1,
          lastLatencyMs: Date.now() - startedAt,
          updatedAt: Date.now(),
        });
      }

      if (!isAbort && attempt < maxRetries) {
        if (retryDelayMs > 0) {
          await new Promise((r) => setTimeout(r, retryDelayMs));
        }
        continue;
      }

      return {
        streams: [],
        diagnostic: {
          provider: baseUrl,
          ok: false,
          status: lastStatus,
          error: lastError,
          attempts,
          responseTimeMs: Date.now() - startedAt,
          rawCount: 0,
          acceptedCount: 0,
          rejectedCount: 0,
          rejectionReasons: {},
        },
      };
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  return {
    streams: [],
    diagnostic: {
      provider: baseUrl,
      ok: false,
      status: lastStatus,
      error: lastError || 'unknown_error',
      attempts,
      responseTimeMs: Date.now() - startedAt,
      rawCount: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      rejectionReasons: {},
    },
  };
}

/**
 * Backward-compatible helper returning raw streams array from a single source.
 * @param {string} baseUrl
 * @param {string} type
 * @param {string} id
 * @param {{ timeoutMs?: number, maxRetries?: number, retryDelayMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function fetchStreamsFromSource(baseUrl, type, id, options = {}) {
  const { streams } = await fetchStreamsFromSourceWithDiagnostics(
    baseUrl,
    type,
    id,
    options
  );
  return streams;
}

/**
 * Queries all providers concurrently with an adaptive soft deadline so slow/hung
 * providers never block fast responsive providers.
 */
async function queryProvidersConcurrently({
  type,
  id,
  sources,
  timeoutMs,
  softDeadlineMs,
  softGraceMs,
  maxRetries,
  retryDelayMs,
  fetchImpl,
}) {
  const startedAt = Date.now();
  const controllers = sources.map(() => new AbortController());
  const results = new Array(sources.length);

  let settledCount = 0;
  let firstStreamsAt = null;
  let softTimer = null;

  return new Promise((resolve) => {
    let finished = false;

    const finalize = () => {
      if (finished) return;
      finished = true;
      if (softTimer) clearTimeout(softTimer);

      const combined = [];
      const providers = [];

      for (let i = 0; i < sources.length; i++) {
        if (results[i]) {
          combined.push(...results[i].streams);
          providers.push(results[i].diagnostic);
        } else {
          controllers[i].abort('soft_deadline');
          const prev = PROVIDER_HEALTH.get(sources[i]);
          PROVIDER_HEALTH.set(sources[i], {
            consecutiveTimeouts: (prev?.consecutiveTimeouts ?? 0) + 1,
            lastLatencyMs: Date.now() - startedAt,
            updatedAt: Date.now(),
          });
          providers.push({
            provider: sources[i],
            ok: false,
            status: null,
            error: 'soft_deadline_timeout',
            attempts: 1,
            responseTimeMs: Date.now() - startedAt,
            rawCount: 0,
            acceptedCount: 0,
            rejectedCount: 0,
            rejectionReasons: {},
          });
        }
      }

      resolve({
        combined,
        providers,
        discoveryDurationMs: Date.now() - startedAt,
      });
    };

    const scheduleSoftDeadline = () => {
      if (softTimer || finished) return;
      const now = Date.now();
      const elapsed = now - startedAt;
      const minWait = Math.min(timeoutMs, Math.max(softGraceMs, 600));
      const desiredTotal = Math.min(
        timeoutMs,
        Math.max(minWait, Math.min(softDeadlineMs, elapsed + softGraceMs))
      );
      const remaining = Math.max(0, desiredTotal - elapsed);
      softTimer = setTimeout(finalize, remaining);
    };

    sources.forEach((baseUrl, index) => {
      fetchStreamsFromSourceWithDiagnostics(baseUrl, type, id, {
        timeoutMs,
        maxRetries,
        retryDelayMs,
        fetchImpl,
        skipPerItemStats: true,
        signal: controllers[index].signal,
      })
        .then((res) => {
          results[index] = res;
          if (res.diagnostic.ok && res.streams.length > 0 && firstStreamsAt === null) {
            firstStreamsAt = Date.now();
            if (softDeadlineMs > 0 && softDeadlineMs < timeoutMs) {
              scheduleSoftDeadline();
            }
          }
        })
        .catch((err) => {
          results[index] = {
            streams: [],
            diagnostic: {
              provider: baseUrl,
              ok: false,
              status: null,
              error: err instanceof Error ? err.message : 'rejected',
              attempts: 1,
              responseTimeMs: Date.now() - startedAt,
              rawCount: 0,
              acceptedCount: 0,
              rejectedCount: 0,
              rejectionReasons: {},
            },
          };
        })
        .finally(() => {
          settledCount++;
          if (settledCount === sources.length) {
            finalize();
          }
        });
    });
  });
}

async function executeFreshResolve({
  type,
  id,
  sources,
  timeoutMs,
  softDeadlineMs,
  softGraceMs,
  maxRetries,
  retryDelayMs,
  verifyTorrents,
  verifyPeers,
  probeMediaUrls,
  probeTimeoutMs,
  fetchImpl,
}) {
  const startedAt = Date.now();
  console.info(
    JSON.stringify({
      event: 'stremio_resolution_start',
      type,
      id,
      sources,
      timeoutMs,
      softDeadlineMs,
    })
  );

  const { combined, providers, discoveryDurationMs } =
    await queryProvidersConcurrently({
      type,
      id,
      sources,
      timeoutMs,
      softDeadlineMs,
      softGraceMs,
      maxRetries,
      retryDelayMs,
      fetchImpl,
    });

  for (const diag of providers) {
    if (!diag.ok) {
      console.warn(
        JSON.stringify({
          event:
            diag.error === 'timeout' || diag.error === 'soft_deadline_timeout'
              ? 'stremio_provider_timeout'
              : 'stremio_provider_failure',
          type,
          id,
          provider: diag.provider,
          error: diag.error,
          status: diag.status,
          responseTimeMs: diag.responseTimeMs,
        })
      );
    }
  }

  const probeStartedAt = Date.now();
  const enriched = await enrichStreamsWithVerification(combined, {
    type,
    id,
    verifyTorrents,
    verifyPeers,
    probeMediaUrls,
    probeTimeoutMs,
    fetchImpl,
  });
  const playbackResolutionMs = Date.now() - probeStartedAt;

  // Single-pass per-provider & ranked stream computation
  const byKey = new Map();
  const providerBuckets = new Map();
  for (const item of enriched) {
    const prov = item?._provider;
    if (prov) {
      let arr = providerBuckets.get(prov);
      if (!arr) {
        arr = [];
        providerBuckets.set(prov, arr);
      }
      arr.push(item);
    }

    const res = evaluateStreamItem(item, { type, id });
    if (!res.accepted || !res.dedupKey || !res.stream) continue;
    const existing = byKey.get(res.dedupKey);
    if (!existing || (res.score ?? 0) > existing.score) {
      byKey.set(res.dedupKey, {
        score: res.score ?? 0,
        stream: res.stream,
        eval: res,
      });
    }
  }

  let zeroSeederDemotedCount = 0;
  for (const diag of providers) {
    if (!diag.ok) continue;
    const bucket = providerBuckets.get(diag.provider);
    if (bucket && bucket.length > 0) {
      const updatedStats = analyzeProviderStreams(bucket, { type, id });
      diag.acceptedCount = updatedStats.acceptedCount;
      diag.rejectedCount = updatedStats.rejectedCount;
      diag.rejectionReasons = updatedStats.rejectionReasons;
      diag.verifiedHindiCount = updatedStats.verifiedHindiCount;
      diag.verifiedNonHindiCount = updatedStats.verifiedNonHindiCount;
      diag.unknownAudioCount = updatedStats.unknownAudioCount;
      diag.missingFileIdxCount = updatedStats.missingFileIdxCount;
      diag.verifiedFileIdxCount = updatedStats.verifiedFileIdxCount;
      diag.correctedFileIdxCount = updatedStats.correctedFileIdxCount;
      diag.zeroSeederCount = updatedStats.zeroSeederCount;
      diag.audioSample = updatedStats.audioSample;
      zeroSeederDemotedCount += updatedStats.zeroSeederCount;
    }
  }

  const rankedEntries = deduplicateStreamMap(byKey);
  const streams = rankedEntries.map((entry) => entry.stream);

  const rawTotal = enriched.length;
  const acceptedTotal = streams.length;
  const rejectedTotal = Math.max(0, rawTotal - acceptedTotal);
  const allProvidersFailed = providers.length > 0 && providers.every((p) => !p.ok);
  const allProvidersTimedOut =
    providers.length > 0 &&
    providers.every((p) => p.error === 'timeout' || p.error === 'soft_deadline_timeout');

  const topSelections = rankedEntries.slice(0, 3).map((entry, idx) => ({
    rank: idx + 1,
    name: entry.stream.name,
    infoHash: entry.stream.infoHash ?? null,
    url: entry.stream.url ?? null,
    fileIdx: entry.stream.fileIdx ?? null,
    filename: entry.stream.behaviorHints?.filename ?? null,
    trackersCount: Array.isArray(entry.stream.sources) ? entry.stream.sources.length : 0,
    parsedSeeders: entry.eval.parsedSeeders ?? null,
    liveSeeders: entry.eval.liveSeeders ?? null,
    audioVerification: entry.eval.audioVerification ?? 'unverified',
    score: entry.score,
  }));

  console.info(
    JSON.stringify({
      event: 'stremio_source_selection',
      type,
      id,
      topSelections,
      zeroSeederDemotedCount,
    })
  );

  const totalDurationMs = Date.now() - startedAt;
  console.info(
    JSON.stringify({
      event: 'stremio_resolution_result',
      type,
      id,
      acceptedTotal,
      rawTotal,
      totalDurationMs,
      discoveryDurationMs,
      playbackResolutionMs,
      allProvidersFailed,
    })
  );

  return {
    streams,
    diagnostics: {
      totalDurationMs,
      discoveryDurationMs,
      playbackResolutionMs,
      timeoutMs,
      softDeadlineMs,
      maxRetries,
      cacheStatus: 'MISS',
      coalesced: false,
      rawTotal,
      acceptedTotal,
      rejectedTotal,
      zeroSeederDemotedCount,
      topSelections,
      allProvidersFailed,
      allProvidersTimedOut,
      providers,
    },
  };
}

function writeResponseCache(cacheKey, payload) {
  if (payload?.diagnostics?.allProvidersFailed) return;
  if (RESPONSE_CACHE.size >= MAX_RESPONSE_CACHE_ENTRIES) {
    const oldest = RESPONSE_CACHE.keys().next().value;
    if (oldest) RESPONSE_CACHE.delete(oldest);
  }
  RESPONSE_CACHE.set(cacheKey, {
    storedAt: Date.now(),
    payload,
  });
}

/**
 * Concurrently queries all configured sources with soft-deadline early return,
 * coalesces identical simultaneous requests, serves SWR in-memory cache on repeat calls,
 * verifies `infoHash`+`fileIdx` and audio tracks, and ranks Hindi-first up to 1080p.
 * @param {{
 *   type: string,
 *   id: string,
 *   sources?: string[],
 *   timeoutMs?: number,
 *   softDeadlineMs?: number,
 *   softGraceMs?: number,
 *   maxRetries?: number,
 *   retryDelayMs?: number,
 *   verifyTorrents?: boolean,
 *   verifyPeers?: boolean,
 *   probeMediaUrls?: boolean,
 *   probeTimeoutMs?: number,
 *   useCache?: boolean,
 *   bypassCache?: boolean,
 *   cacheTtlMs?: number,
 *   staleTtlMs?: number,
 *   fetchImpl?: typeof fetch
 * }} params
 */
export async function resolveStreams({
  type,
  id,
  sources = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  softDeadlineMs = DEFAULT_SOFT_DEADLINE_MS,
  softGraceMs = DEFAULT_SOFT_GRACE_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = 100,
  verifyTorrents = true,
  verifyPeers,
  probeMediaUrls = true,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  useCache,
  bypassCache = false,
  cacheTtlMs = RESPONSE_CACHE_TTL_MS,
  staleTtlMs = RESPONSE_CACHE_STALE_MS,
  fetchImpl,
}) {
  const startedAt = Date.now();

  if (!VALID_TYPES.has(type) || !IMDB_ID_PATTERN.test(id) || sources.length === 0) {
    return {
      streams: [],
      diagnostics: {
        totalDurationMs: Date.now() - startedAt,
        discoveryDurationMs: 0,
        playbackResolutionMs: 0,
        timeoutMs,
        softDeadlineMs,
        maxRetries,
        cacheStatus: 'BYPASS',
        coalesced: false,
        rawTotal: 0,
        acceptedTotal: 0,
        rejectedTotal: 0,
        allProvidersFailed: false,
        allProvidersTimedOut: false,
        providers: [],
      },
    };
  }

  const effectiveFetch = fetchImpl ?? globalThis.fetch;
  const effectiveVerifyPeers =
    verifyPeers !== undefined ? Boolean(verifyPeers) : verifyTorrents && fetchImpl === undefined;
  // Default to enabled for real runtime calls; opt-in when unit tests supply custom mock fetchImpl
  const shouldWriteCache = useCache !== undefined ? Boolean(useCache) : fetchImpl === undefined;
  const cacheEnabled = !bypassCache && shouldWriteCache;

  const cacheKey = `${sources.join(',')}|${type}|${id}|v=${verifyTorrents ? 1 : 0}|p=${probeMediaUrls ? 1 : 0}|vp=${effectiveVerifyPeers ? 1 : 0}`;

  if (cacheEnabled) {
    const cached = RESPONSE_CACHE.get(cacheKey);
    if (cached) {
      const ageMs = Date.now() - cached.storedAt;
      if (ageMs <= cacheTtlMs) {
        return {
          streams: cached.payload.streams,
          diagnostics: {
            ...cached.payload.diagnostics,
            totalDurationMs: Math.max(0, Date.now() - startedAt),
            cacheStatus: 'HIT',
            cacheAgeMs: ageMs,
            coalesced: false,
          },
        };
      }

      if (ageMs <= staleTtlMs) {
        // Trigger background SWR refresh if not already running
        if (!IN_FLIGHT_REQUESTS.has(cacheKey)) {
          const refreshPromise = executeFreshResolve({
            type,
            id,
            sources,
            timeoutMs,
            softDeadlineMs,
            softGraceMs,
            maxRetries,
            retryDelayMs,
            verifyTorrents,
            verifyPeers: effectiveVerifyPeers,
            probeMediaUrls,
            probeTimeoutMs,
            fetchImpl: effectiveFetch,
          })
            .then((fresh) => {
              writeResponseCache(cacheKey, fresh);
              return fresh;
            })
            .finally(() => {
              IN_FLIGHT_REQUESTS.delete(cacheKey);
            });
          IN_FLIGHT_REQUESTS.set(cacheKey, refreshPromise);
        }

        return {
          streams: cached.payload.streams,
          diagnostics: {
            ...cached.payload.diagnostics,
            totalDurationMs: Math.max(0, Date.now() - startedAt),
            cacheStatus: 'STALE',
            cacheAgeMs: ageMs,
            coalesced: false,
          },
        };
      }
    }
  }

  // Coalesce duplicate simultaneous in-flight requests for the same key
  if (IN_FLIGHT_REQUESTS.has(cacheKey)) {
    const shared = await IN_FLIGHT_REQUESTS.get(cacheKey);
    return {
      streams: shared.streams,
      diagnostics: {
        ...shared.diagnostics,
        totalDurationMs: Math.max(0, Date.now() - startedAt),
        cacheStatus: bypassCache ? 'BYPASS' : 'MISS',
        coalesced: true,
      },
    };
  }

  const runPromise = executeFreshResolve({
    type,
    id,
    sources,
    timeoutMs,
    softDeadlineMs,
    softGraceMs,
    maxRetries,
    retryDelayMs,
    verifyTorrents,
    verifyPeers: effectiveVerifyPeers,
    probeMediaUrls,
    probeTimeoutMs,
    fetchImpl: effectiveFetch,
  })
    .then((result) => {
      if (shouldWriteCache) {
        writeResponseCache(cacheKey, result);
      }
      return result;
    })
    .finally(() => {
      IN_FLIGHT_REQUESTS.delete(cacheKey);
    });

  IN_FLIGHT_REQUESTS.set(cacheKey, runPromise);
  const resolved = await runPromise;

  return {
    streams: resolved.streams,
    diagnostics: {
      ...resolved.diagnostics,
      cacheStatus: bypassCache ? 'BYPASS' : 'MISS',
      coalesced: false,
    },
  };
}

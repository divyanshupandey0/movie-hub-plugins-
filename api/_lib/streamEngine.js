/**
 * Core Stremio manifest, verified audio track inspection, Hindi ISO normalization,
 * torrent infoHash/fileIdx verification, stream ranking/deduplication, and diagnostics engine (Node.js ESM).
 */

import {
  fetchTorrentFiles,
  probeDirectMediaAudioTracks,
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

export const DEFAULT_TIMEOUT_MS = 4500;
export const DEFAULT_MAX_RETRIES = 1;
export const MAX_ALLOWED_RESOLUTION = 1080;

const VALID_TYPES = new Set(['movie', 'series']);
const IMDB_ID_PATTERN = /^tt\d+(?::\d+:\d+)?$/;

const LANGUAGE_ALIASES = new Map([
  ['hi', 'hi'],
  ['hin', 'hi'],
  ['hi-in', 'hi'],
  ['hin-in', 'hi'],
  ['hindi', 'hi'],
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

  if (/^[a-z]{2,3}$/.test(baseSubtag)) {
    return baseSubtag;
  }

  return 'und';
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

  const structuredTrackLists = [
    Array.isArray(stream.probedAudioTracks) ? stream.probedAudioTracks : null,
    Array.isArray(stream.audioTracks) ? stream.audioTracks : null,
    Array.isArray(stream.tracks)
      ? stream.tracks.filter(
          (t) =>
            t &&
            typeof t === 'object' &&
            (!t.type || String(t.type).toLowerCase() === 'audio') &&
            (!t.kind || String(t.kind).toLowerCase() === 'audio')
        )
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
          entry.lang ??
          entry.iso639 ??
          entry.label ??
          entry.title ??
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
                : languageCode,
          isDefault: Boolean(entry.isDefault ?? entry.default ?? idx === 0),
        });
      }
    });
    return tracks;
  }

  if (Array.isArray(stream.languages) && stream.languages.length > 0) {
    stream.languages.forEach((lang, idx) => {
      const rawLang = String(lang ?? '').trim();
      if (!rawLang) return;
      const languageCode = normalizeLanguageCode(rawLang);
      tracks.push({
        index: idx,
        rawLanguage: rawLang,
        languageCode,
        label: rawLang,
        isDefault: idx === 0,
      });
    });
    return tracks;
  }

  if (typeof stream.language === 'string' && stream.language.trim().length > 0) {
    const rawLang = stream.language.trim();
    const languageCode = normalizeLanguageCode(rawLang);
    tracks.push({
      index: 0,
      rawLanguage: rawLang,
      languageCode,
      label: rawLang,
      isDefault: true,
    });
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
      'Audio-Unverified'
    )
    .replace(/(?:Audio-Unverified[\s+._/-]*){2,}/gi, 'Audio-Unverified ')
    .replace(/\s{2,}/g, ' ')
    .trim();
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

  // No structured audio tracks — inspect title/description ONLY as an unverified hint
  // (never use behaviorHints.filename or 🇮🇳 flag alone to claim Hindi).
  const titleText = getStreamTitleText(stream);
  const hasUnverifiedHindiHint =
    /(?:^|[^a-z0-9])(hindi|hin|hi-in|\[hi\]|\(hi\))(?:[^a-z0-9]|$)|हिंदी|हिन्दी/i.test(
      titleText
    );

  if (hasUnverifiedHindiHint) {
    return {
      matched: true,
      verified: false,
      priority: 2,
      label: 'Unknown (Title mentions Hindi — unverified)',
      languageCodes: [],
      tracks: [],
      selectedTrack: null,
      selectionReason: 'unverified_title_hint',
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

/**
 * Detects video resolution from a stream object and enforces the 1080p ceiling.
 * Rejects 4K (2160p/UHD) and 1440p (2K/QHD). Keeps <=1080p and unknown resolutions.
 * @param {Record<string, any>} stream
 * @returns {{ height: number, label: string, allowed: boolean }}
 */
export function parseResolution(stream) {
  const text = getResolutionSearchText(stream);

  if (/(?:^|[^a-z0-9])(2160p|4k|uhd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 2160, label: '2160p', allowed: false };
  }
  if (/(?:^|[^a-z0-9])(1440p|2k|qhd)(?:[^a-z0-9]|$)/i.test(text)) {
    return { height: 1440, label: '1440p', allowed: false };
  }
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
    if (fileVerification.verified && fileVerification.fileIdx !== null) {
      selectedFileIdx = fileVerification.fileIdx;
    }
  }

  const lang = analyzeAudioLanguage(item);
  const hasVerifiedHindi = lang.verified && lang.languageCodes.includes('hi');

  const transportBonus = url ? 2000 : infoHash ? 1000 : 0;
  const score = lang.priority * 10000 + transportBonus + resInfo.height;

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

  let finalName = baseName;
  let finalTitle = rawTitle;

  if (hasVerifiedHindi && lang.selectedTrack) {
    finalTitle = `[Verified Audio: HI · Default Track #${lang.selectedTrack.index}] ${rawTitle}`;
  } else if (lang.verified && lang.selectedTrack) {
    const cleanTitle = sanitizeUnverifiedAudioClaims(rawTitle);
    const cleanName = sanitizeUnverifiedAudioClaims(baseName);
    finalName = cleanName || baseName;
    finalTitle = `[Verified Audio: ${lang.selectedTrack.languageCode.toUpperCase()} · Original] ${cleanTitle}`;
  } else if (!lang.verified && rawTitle !== `${lang.label} · ${resInfo.label}`) {
    // Do not expose misleading unverified Hindi / Dual Audio / 🇮🇳 badges as verified Hindi
    const hasMisleadingClaim =
      /hindi|hin|\[hi\]|\(hi\)|dual[\s._-]*audio|multi[\s._-]*audio|🇮🇳|हिंदी|हिन्दी/i.test(
        `${baseName} ${rawTitle}`
      );
    if (hasMisleadingClaim) {
      finalName = sanitizeUnverifiedAudioClaims(baseName) || baseName;
      finalTitle = `[Audio: Unverified] ${sanitizeUnverifiedAudioClaims(rawTitle)}`;
    }
  }

  const stremioStream = {
    name: finalName,
    title: finalTitle,
  };

  if (typeof item.description === 'string' && item.description.trim().length > 0) {
    stremioStream.description = item.description.trim();
  }
  if (url) {
    stremioStream.url = url;
  }
  if (infoHash) {
    stremioStream.infoHash = infoHash;
    if (selectedFileIdx !== null) {
      stremioStream.fileIdx = selectedFileIdx;
    }
    if (Array.isArray(item.sources) && item.sources.length > 0) {
      stremioStream.sources = item.sources;
    }
  }
  if (externalUrl) {
    stremioStream.externalUrl = externalUrl;
  }

  const baseHints =
    item.behaviorHints && typeof item.behaviorHints === 'object'
      ? { ...item.behaviorHints }
      : {};

  if (fileVerification?.verified && fileVerification.selectedPath) {
    if (!baseHints.filename) {
      const parts = fileVerification.selectedPath.split('/');
      baseHints.filename = parts[parts.length - 1];
    }
    if (!baseHints.videoSize && typeof fileVerification.selectedLength === 'number') {
      baseHints.videoSize = fileVerification.selectedLength;
    }
  }

  if (lang.verified && lang.selectedTrack) {
    baseHints.defaultAudioLanguage = lang.selectedTrack.languageCode;
    baseHints.preferredAudioTrackIndex = lang.selectedTrack.index;
    baseHints.audioTracksVerified = true;
  } else if (Object.keys(baseHints).length > 0) {
    baseHints.audioTracksVerified = false;
  }

  if (Object.keys(baseHints).length > 0) {
    stremioStream.behaviorHints = baseHints;
  }

  if (item.headers && typeof item.headers === 'object' && !Array.isArray(item.headers)) {
    stremioStream.headers = item.headers;
  }
  if (typeof item.referer === 'string' && item.referer.trim().length > 0) {
    stremioStream.referer = item.referer.trim();
  }
  if (Array.isArray(item.subtitles) && item.subtitles.length > 0) {
    stremioStream.subtitles = item.subtitles;
  }

  if (lang.verified && lang.languageCodes.length > 0) {
    stremioStream.languages = lang.languageCodes;
    stremioStream.language = lang.selectedTrack?.languageCode ?? lang.languageCodes[0];
  }
  if (lang.verified && lang.tracks.length > 0) {
    stremioStream.audioTracks = lang.tracks;
    stremioStream.selectedAudioTrack = lang.selectedTrack;
  }

  stremioStream.audioVerification = hasVerifiedHindi
    ? 'verified_hindi'
    : lang.verified
      ? 'verified_non_hindi'
      : 'unverified';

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
    resInfo,
    stream: stremioStream,
  };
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

  return Array.from(byKey.values())
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.stream);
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
  const probeMediaUrls = options.probeMediaUrls !== false;
  const maxVerifyCandidates = options.maxVerifyCandidates ?? 6;
  const probeTimeoutMs = options.probeTimeoutMs ?? 2200;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if ((!verifyTorrents && !probeMediaUrls) || typeof fetchImpl !== 'function') {
    return rawStreams;
  }

  // Prioritize streams missing fileIdx or claiming Hindi/Multi-Audio up to 1080p
  const orderedCandidates = rawStreams
    .filter((item) => item && typeof item === 'object' && parseResolution(item).allowed)
    .sort((a, b) => {
      const aMissing = a.infoHash && normalizeFileIdx(a.fileIdx) === null ? 1 : 0;
      const bMissing = b.infoHash && normalizeFileIdx(b.fileIdx) === null ? 1 : 0;
      if (aMissing !== bMissing) return bMissing - aMissing;
      return analyzeAudioLanguage(b).priority - analyzeAudioLanguage(a).priority;
    });

  const torrentHashesToCheck = new Set();
  const urlsToProbe = new Set();

  for (const item of orderedCandidates) {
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

  await Promise.allSettled([
    ...Array.from(torrentHashesToCheck).map(async (hash) => {
      const files = await fetchTorrentFiles(hash, {
        timeoutMs: probeTimeoutMs,
        fetchImpl,
      });
      if (files) torrentFileMap.set(hash, files);
    }),
    ...Array.from(urlsToProbe).map(async (url) => {
      const tracks = await probeDirectMediaAudioTracks(url, normalizeLanguageCode, {
        timeoutMs: probeTimeoutMs,
        fetchImpl,
      });
      if (tracks) probedUrlMap.set(url, tracks);
    }),
  ]);

  return rawStreams.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const hash =
      typeof item.infoHash === 'string' ? item.infoHash.trim().toLowerCase() : '';
    const url = normalizeStreamUrl(item.url);

    const torrentFiles = torrentFileMap.get(hash);
    const probedTracks = url ? probedUrlMap.get(url) : undefined;

    if (!torrentFiles && !probedTracks) return item;

    return {
      ...item,
      ...(torrentFiles ? { torrentFiles } : {}),
      ...(probedTracks ? { probedAudioTracks: probedTracks } : {}),
    };
  });
}

/**
 * Evaluates a single provider's raw streams for per-provider and audio-track diagnostics.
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

    if (evaluation.lang?.verified && evaluation.lang.languageCodes.includes('hi')) {
      verifiedHindiCount++;
    } else if (evaluation.lang?.verified) {
      verifiedNonHindiCount++;
    } else {
      unknownAudioCount++;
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
      detectedLanguageCodes: evaluation.lang?.languageCodes ?? [],
      detectedAudioTracks: evaluation.lang?.tracks ?? [],
      selectedAudioTrack: evaluation.lang?.selectedTrack ?? null,
      selectionReason: evaluation.lang?.selectionReason ?? 'unknown',
      audioVerification: evaluation.stream?.audioVerification ?? 'unverified',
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
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const maxRetries =
    typeof options.maxRetries === 'number' && options.maxRetries >= 0
      ? options.maxRetries
      : DEFAULT_MAX_RETRIES;
  const retryDelayMs =
    typeof options.retryDelayMs === 'number' && options.retryDelayMs >= 0
      ? options.retryDelayMs
      : 150;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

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
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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

      const rawStreams = payload.streams;
      const stats = analyzeProviderStreams(rawStreams, { type, id });
      return {
        streams: rawStreams.map((s) => ({ ...s, _provider: baseUrl })),
        diagnostic: {
          provider: baseUrl,
          ok: true,
          status: lastStatus,
          error: null,
          attempts,
          responseTimeMs: Date.now() - startedAt,
          rawCount: rawStreams.length,
          acceptedCount: stats.acceptedCount,
          rejectedCount: stats.rejectedCount,
          rejectionReasons: stats.rejectionReasons,
          verifiedHindiCount: stats.verifiedHindiCount,
          verifiedNonHindiCount: stats.verifiedNonHindiCount,
          unknownAudioCount: stats.unknownAudioCount,
          missingFileIdxCount: stats.missingFileIdxCount,
          verifiedFileIdxCount: stats.verifiedFileIdxCount,
          correctedFileIdxCount: stats.correctedFileIdxCount,
          audioSample: stats.audioSample,
        },
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      lastError = isAbort ? 'timeout' : err instanceof Error ? err.message : 'network_error';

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
 * Concurrently queries all configured sources, verifies `infoHash`+`fileIdx` and media audio
 * tracks on top candidates, applies <=1080p filtering + verified-Hindi-first ranking,
 * deduplicates, and returns Stremio `{ streams }` alongside per-provider diagnostics.
 * @param {{
 *   type: string,
 *   id: string,
 *   sources?: string[],
 *   timeoutMs?: number,
 *   maxRetries?: number,
 *   retryDelayMs?: number,
 *   verifyTorrents?: boolean,
 *   probeMediaUrls?: boolean,
 *   probeTimeoutMs?: number,
 *   fetchImpl?: typeof fetch
 * }} params
 * @returns {Promise<{
 *   streams: Array<Record<string, any>>,
 *   diagnostics: {
 *     totalDurationMs: number,
 *     timeoutMs: number,
 *     maxRetries: number,
 *     rawTotal: number,
 *     acceptedTotal: number,
 *     rejectedTotal: number,
 *     allProvidersFailed: boolean,
 *     allProvidersTimedOut: boolean,
 *     providers: Array<Record<string, any>>
 *   }
 * }>}
 */
export async function resolveStreams({
  type,
  id,
  sources = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = 150,
  verifyTorrents = true,
  probeMediaUrls = true,
  probeTimeoutMs = 2200,
  fetchImpl = globalThis.fetch,
}) {
  const startedAt = Date.now();

  if (!VALID_TYPES.has(type) || !IMDB_ID_PATTERN.test(id) || sources.length === 0) {
    return {
      streams: [],
      diagnostics: {
        totalDurationMs: Date.now() - startedAt,
        timeoutMs,
        maxRetries,
        rawTotal: 0,
        acceptedTotal: 0,
        rejectedTotal: 0,
        allProvidersFailed: false,
        allProvidersTimedOut: false,
        providers: [],
      },
    };
  }

  const settled = await Promise.allSettled(
    sources.map((baseUrl) =>
      fetchStreamsFromSourceWithDiagnostics(baseUrl, type, id, {
        timeoutMs,
        maxRetries,
        retryDelayMs,
        fetchImpl,
      })
    )
  );

  const combined = [];
  const providers = [];

  for (let i = 0; i < settled.length; i++) {
    const result = settled[i];
    if (result.status === 'fulfilled' && result.value) {
      combined.push(...result.value.streams);
      providers.push(result.value.diagnostic);
    } else {
      providers.push({
        provider: sources[i],
        ok: false,
        status: null,
        error:
          result.status === 'rejected' && result.reason instanceof Error
            ? result.reason.message
            : 'rejected',
        attempts: 1,
        responseTimeMs: Date.now() - startedAt,
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        rejectionReasons: {},
      });
    }
  }

  const enriched = await enrichStreamsWithVerification(combined, {
    type,
    id,
    verifyTorrents,
    probeMediaUrls,
    probeTimeoutMs,
    fetchImpl,
  });

  // Update per-provider diagnostics after torrent/container verification
  for (const diag of providers) {
    if (!diag.ok) continue;
    const providerStreams = enriched.filter((s) => s?._provider === diag.provider);
    if (providerStreams.length > 0) {
      const updatedStats = analyzeProviderStreams(providerStreams, { type, id });
      diag.acceptedCount = updatedStats.acceptedCount;
      diag.rejectedCount = updatedStats.rejectedCount;
      diag.rejectionReasons = updatedStats.rejectionReasons;
      diag.verifiedHindiCount = updatedStats.verifiedHindiCount;
      diag.verifiedNonHindiCount = updatedStats.verifiedNonHindiCount;
      diag.unknownAudioCount = updatedStats.unknownAudioCount;
      diag.missingFileIdxCount = updatedStats.missingFileIdxCount;
      diag.verifiedFileIdxCount = updatedStats.verifiedFileIdxCount;
      diag.correctedFileIdxCount = updatedStats.correctedFileIdxCount;
      diag.audioSample = updatedStats.audioSample;
    }
  }

  const streams = filterAndRankStreams(enriched, { type, id });
  const rawTotal = enriched.length;
  const acceptedTotal = streams.length;
  const rejectedTotal = Math.max(0, rawTotal - acceptedTotal);
  const allProvidersFailed = providers.length > 0 && providers.every((p) => !p.ok);
  const allProvidersTimedOut =
    providers.length > 0 && providers.every((p) => p.error === 'timeout');

  return {
    streams,
    diagnostics: {
      totalDurationMs: Date.now() - startedAt,
      timeoutMs,
      maxRetries,
      rawTotal,
      acceptedTotal,
      rejectedTotal,
      allProvidersFailed,
      allProvidersTimedOut,
      providers,
    },
  };
}

/**
 * Media & Torrent Verification Inspector (Node.js ESM, zero external dependencies).
 *
 * - Decodes BitTorrent `.torrent` metadata to verify `infoHash` + `fileIdx` selection in
 *   single-file and multi-file torrents (e.g., season packs, featurettes, .txt/.url files).
 * - Parses HLS `#EXT-X-MEDIA:TYPE=AUDIO`, MP4 ISOBMFF (`moov/trak/mdia/mdhd`), and
 *   Matroska/WebM EBML (`Tracks/TrackEntry`) headers to extract real container audio tracks
 *   without relying on filenames.
 */

const VIDEO_EXT_PATTERN = /\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts)$/i;
const NON_FEATURE_PATTERN =
  /(?:^|[\\/\s._-])(sample|trailer|teaser|featurette|making[._\s-]*of|deleted[._\s-]*scenes?|bonus|extras?)(?:$|[\\/\s._-])/i;

const TORRENT_CACHE = new Map();
const MAX_TORRENT_CACHE = 200;

const PEER_SCRAPE_CACHE = new Map();
const PEER_SCRAPE_TTL_MS = 180_000;
const MAX_PEER_SCRAPE_CACHE = 200;

export const DEFAULT_PUBLIC_TRACKERS = Object.freeze([
  'tracker:udp://tracker.opentrackr.org:1337/announce',
  'tracker:udp://open.stealth.si:80/announce',
  'tracker:udp://tracker.torrent.eu.org:451/announce',
  'tracker:udp://open.demonii.com:1337/announce',
  'tracker:udp://exodus.desync.com:6969/announce',
  'tracker:udp://explodie.org:6969/announce',
]);

const DEFAULT_UDP_SCRAPE_TRACKERS = Object.freeze([
  { host: 'tracker.opentrackr.org', port: 1337 },
  { host: 'tracker.torrent.eu.org', port: 451 },
  { host: 'open.demonii.com', port: 1337 },
]);

const isNodeRuntime =
  typeof process !== 'undefined' && Boolean(process.versions?.node);

/**
 * Decodes a Bencode buffer into primitives, Buffers, Arrays, and plain Objects.
 * @param {Uint8Array} buf
 * @param {{ pos: number }} [cursor]
 * @returns {any}
 */
export function decodeBencode(buf, cursor = { pos: 0 }) {
  if (!(buf instanceof Uint8Array) || cursor.pos >= buf.length) {
    throw new Error('Unexpected end of bencode buffer');
  }

  const ch = buf[cursor.pos];

  // Integer: i<number>e
  if (ch === 105) {
    cursor.pos++;
    const end = buf.indexOf(101, cursor.pos);
    if (end === -1) throw new Error('Unterminated bencode integer');
    const numStr = Buffer.from(buf.subarray(cursor.pos, end)).toString('utf8');
    cursor.pos = end + 1;
    return Number(numStr);
  }

  // List: l<items>e
  if (ch === 108) {
    cursor.pos++;
    const list = [];
    while (cursor.pos < buf.length && buf[cursor.pos] !== 101) {
      list.push(decodeBencode(buf, cursor));
    }
    if (buf[cursor.pos] !== 101) throw new Error('Unterminated bencode list');
    cursor.pos++;
    return list;
  }

  // Dictionary: d<key><val>e
  if (ch === 100) {
    cursor.pos++;
    const dict = {};
    while (cursor.pos < buf.length && buf[cursor.pos] !== 101) {
      const keyBuf = decodeBencode(buf, cursor);
      const key = Buffer.isBuffer(keyBuf)
        ? keyBuf.toString('utf8')
        : Buffer.from(keyBuf).toString('utf8');
      dict[key] = decodeBencode(buf, cursor);
    }
    if (buf[cursor.pos] !== 101) throw new Error('Unterminated bencode dictionary');
    cursor.pos++;
    return dict;
  }

  // Byte string: <len>:<bytes>
  const colon = buf.indexOf(58, cursor.pos);
  if (colon === -1) throw new Error('Invalid bencode byte string');
  const len = Number.parseInt(
    Buffer.from(buf.subarray(cursor.pos, colon)).toString('ascii'),
    10
  );
  if (!Number.isFinite(len) || len < 0) {
    throw new Error('Invalid bencode string length');
  }
  const start = colon + 1;
  const end = start + len;
  if (end > buf.length) throw new Error('Truncated bencode byte string');
  cursor.pos = end;
  return Buffer.from(buf.subarray(start, end));
}

/**
 * Extracts normalized file descriptors `{ index, path, length }` from a `.torrent` buffer.
 * @param {Uint8Array | ArrayBuffer} input
 * @returns {Array<{ index: number, path: string, length: number }>}
 */
export function parseTorrentFiles(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const meta = decodeBencode(bytes);
  const info = meta?.info;
  if (!info || typeof info !== 'object') {
    return [];
  }

  if (Array.isArray(info.files)) {
    return info.files.map((entry, index) => {
      const pathParts = Array.isArray(entry?.path)
        ? entry.path.map((part) => Buffer.from(part).toString('utf8'))
        : [];
      return {
        index,
        path: pathParts.join('/'),
        length: typeof entry?.length === 'number' ? entry.length : 0,
      };
    });
  }

  const singleName = info.name
    ? Buffer.from(info.name).toString('utf8')
    : 'video.mkv';
  return [
    {
      index: 0,
      path: singleName,
      length: typeof info.length === 'number' ? info.length : 0,
    },
  ];
}

/**
 * Checks whether a path matches a requested `series` `ttID:season:episode`.
 * @param {string} filePath
 * @param {number} season
 * @param {number} episode
 * @returns {boolean}
 */
function matchesEpisodePath(filePath, season, episode) {
  const sPad = String(season).padStart(2, '0');
  const ePad = String(episode).padStart(2, '0');

  const seRegex = new RegExp(
    `(?:^|[^a-z0-9])s0*${season}[\\s._-]*e0*${episode}(?:[^0-9]|$)`,
    'i'
  );
  if (seRegex.test(filePath)) return true;

  const xRegex = new RegExp(
    `(?:^|[^a-z0-9])0*${season}x0*${episode}(?:[^0-9]|$)`,
    'i'
  );
  if (xRegex.test(filePath)) return true;

  // "Season 1 Episode 01", "Season 01 Ep 1", or nested "Season 1/Disc 1/01 - Title.mkv"
  const inlineSeasonEpisodeRegex = new RegExp(
    `(?:^|[^a-z0-9])(?:season|series)[\\s._-]*0*${season}[\\s._-]+(?:ep?(?:isode)?)[\\s._-]*0*${episode}(?:[^0-9]|$)`,
    'i'
  );
  if (inlineSeasonEpisodeRegex.test(filePath)) return true;

  const baseName = filePath.split(/[\\/]/).pop() || filePath;
  const cleanBaseName = baseName
    .replace(/(?:ddp?|aac|ac3|dts)?\s*[257]\.[01]/gi, '')
    .replace(/[xh]\.?26[45]/gi, '');

  const folderSeasonRegex = new RegExp(`(?:season[\\s._-]*0*${season}|s0*${season})[\\\\/]`, 'i');
  const epOnlyRegex = new RegExp(`(?:^|[\\s._-])(?:ep?(?:isode)?[\\s._-]*)?0*${episode}(?:[^0-9]|$)`, 'i');
  if (folderSeasonRegex.test(filePath) && epOnlyRegex.test(cleanBaseName)) {
    return true;
  }

  // Fallback for single-season torrents without season prefix (e.g. "Episode 01.mkv", "EP01.mkv")
  const hasOtherSeasonMarker = /(?:^|[^a-z0-9])(?:s\d+|season[\s._-]*\d+)/i.test(filePath);
  const explicitEpRegex = new RegExp(
    `(?:^|[\\\\/\\s._-])(?:ep?(?:isode)?)[\\s._-]*0*${episode}(?:[^0-9]|$)`,
    'i'
  );
  if (!hasOtherSeasonMarker && explicitEpRegex.test(filePath)) {
    return true;
  }

  return filePath.toLowerCase().includes(`s${sPad}e${ePad}`);
}

/**
 * Detects whether a video filename explicitly specifies a season/episode identifier.
 * @param {string} filePath
 * @returns {boolean}
 */
function hasExplicitEpisodeMarker(filePath) {
  return (
    /(?:^|[^a-z0-9])s\d{1,3}[\s._-]*e\d{1,4}(?:[^0-9]|$)/i.test(filePath) ||
    /(?:^|[^a-z0-9])\d{1,2}x\d{1,4}(?:[^0-9]|$)/i.test(filePath) ||
    /(?:^|[^a-z0-9])(?:season|series)[\s._-]*\d{1,3}[\s._/\\-]+(?:ep?(?:isode)?[\s._-]*)?\d{1,4}(?:[^0-9]|$)/i.test(filePath) ||
    /(?:^|[\\/\s._-])(?:ep?(?:isode)?)[\s._-]*\d{1,4}(?:[^0-9]|$)/i.test(filePath)
  );
}

/**
 * Verifies `fileIdx` against the actual torrent `files` list and requested media ID.
 * Automatically repairs missing, out-of-range, non-video, trailer/sample, or wrong-episode `fileIdx`.
 * Never silently falls back to a different episode when the requested episode is missing.
 * @param {Array<{ index: number, path: string, length: number }>} files
 * @param {number | null} requestedFileIdx
 * @param {{ type?: string, id?: string }} [context]
 * @returns {{
 *   verified: boolean,
 *   corrected: boolean,
 *   fileIdx: number | null,
 *   selectedPath: string | null,
 *   selectedLength: number | null,
 *   totalFiles: number,
 *   reason: string
 * }}
 */
export function verifyTorrentFileSelection(files, requestedFileIdx, context = {}) {
  if (!Array.isArray(files) || files.length === 0) {
    return {
      verified: false,
      corrected: false,
      fileIdx: requestedFileIdx ?? null,
      selectedPath: null,
      selectedLength: null,
      totalFiles: 0,
      reason: 'no_torrent_files',
    };
  }

  let season = null;
  let episode = null;
  if (context.type === 'series' && typeof context.id === 'string') {
    const parts = context.id.split(':');
    if (parts.length === 3) {
      const s = Number.parseInt(parts[1], 10);
      const e = Number.parseInt(parts[2], 10);
      if (Number.isInteger(s) && Number.isInteger(e)) {
        season = s;
        episode = e;
      }
    }
  }

  const videoFiles = files.filter((f) => VIDEO_EXT_PATTERN.test(f.path));
  const featureVideoFiles = videoFiles.filter((f) => !NON_FEATURE_PATTERN.test(f.path));
  const candidateVideos = featureVideoFiles.length > 0 ? featureVideoFiles : videoFiles;

  if (candidateVideos.length === 0) {
    return {
      verified: false,
      corrected: false,
      fileIdx: requestedFileIdx ?? null,
      selectedPath: null,
      selectedLength: null,
      totalFiles: files.length,
      reason: 'no_video_files_in_torrent',
    };
  }

  const epMatches =
    season !== null && episode !== null
      ? candidateVideos.filter((v) => matchesEpisodePath(v.path, season, episode))
      : [];

  // Never silently play a wrong episode when the requested episode cannot be found
  const missingRequestedEpisode =
    season !== null &&
    episode !== null &&
    epMatches.length === 0 &&
    (candidateVideos.length > 1 || hasExplicitEpisodeMarker(candidateVideos[0].path));

  if (missingRequestedEpisode) {
    return {
      verified: false,
      corrected: false,
      fileIdx: null,
      selectedPath: null,
      selectedLength: null,
      totalFiles: files.length,
      reason: 'requested_episode_not_found',
    };
  }

  const isValidSelection = (file) => {
    if (!file) return false;
    if (!VIDEO_EXT_PATTERN.test(file.path)) return false;
    if (NON_FEATURE_PATTERN.test(file.path) && featureVideoFiles.length > 0) return false;
    if (season !== null && episode !== null && epMatches.length > 0) {
      return matchesEpisodePath(file.path, season, episode);
    }
    return true;
  };

  if (
    typeof requestedFileIdx === 'number' &&
    Number.isInteger(requestedFileIdx) &&
    requestedFileIdx >= 0 &&
    requestedFileIdx < files.length
  ) {
    const chosen = files[requestedFileIdx];
    if (isValidSelection(chosen)) {
      return {
        verified: true,
        corrected: false,
        fileIdx: chosen.index,
        selectedPath: chosen.path,
        selectedLength: chosen.length,
        totalFiles: files.length,
        reason: 'verified_requested_file_idx',
      };
    }
  }

  let bestFile = null;
  if (epMatches.length > 0) {
    bestFile = [...epMatches].sort((a, b) => b.length - a.length)[0];
  } else {
    bestFile = [...candidateVideos].sort((a, b) => b.length - a.length)[0];
  }

  return {
    verified: true,
    corrected: bestFile.index !== requestedFileIdx,
    fileIdx: bestFile.index,
    selectedPath: bestFile.path,
    selectedLength: bestFile.length,
    totalFiles: files.length,
    reason:
      requestedFileIdx === null || requestedFileIdx === undefined
        ? 'resolved_missing_file_idx'
        : 'corrected_invalid_file_idx',
  };
}

/**
 * Parses HLS master playlist `#EXT-X-MEDIA:TYPE=AUDIO` lines into raw track descriptors.
 * @param {string} m3u8Text
 * @param {(code: unknown) => string} normalizeLang
 * @returns {Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }>}
 */
export function parseHlsAudioTracks(m3u8Text, normalizeLang) {
  if (typeof m3u8Text !== 'string' || !m3u8Text.includes('#EXT-X-MEDIA')) {
    return [];
  }

  const tracks = [];
  const lines = m3u8Text.split(/\r?\n/);

  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    if (!/TYPE=AUDIO/i.test(line)) continue;

    const langMatch = line.match(/LANGUAGE=(?:"([^"]+)"|'([^']+)'|([^,\s]+))/i);
    const nameMatch = line.match(/NAME=(?:"([^"]+)"|'([^']+)'|([^,\s]+))/i);
    const defaultMatch = line.match(/DEFAULT=(YES|NO)/i);

    const parsedLang = (langMatch?.[1] || langMatch?.[2] || langMatch?.[3] || '').trim();
    const parsedName = (nameMatch?.[1] || nameMatch?.[2] || nameMatch?.[3] || '').trim();
    const normalizedFromLang = parsedLang ? normalizeLang(parsedLang) : 'und';
    const rawLanguage =
      normalizedFromLang !== 'und' ? parsedLang : parsedName || parsedLang;
    if (!rawLanguage) continue;

    const languageCode = normalizeLang(rawLanguage);
    tracks.push({
      index: tracks.length,
      rawLanguage,
      languageCode,
      label: parsedName || rawLanguage,
      isDefault: defaultMatch ? defaultMatch[1].toUpperCase() === 'YES' : tracks.length === 0,
    });
  }

  return tracks;
}

/**
 * Parses ISOBMFF / MP4 `moov/trak/mdia` boxes to extract verified audio track language codes (`mdhd`).
 * @param {Uint8Array} buf
 * @param {(code: unknown) => string} normalizeLang
 * @returns {Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }>}
 */
export function parseMp4AudioTracks(buf, normalizeLang) {
  if (!(buf instanceof Uint8Array) || buf.length < 16) return [];

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tracks = [];

  function readAscii(start, len) {
    if (start + len > buf.length) return '';
    return Buffer.from(buf.subarray(start, start + len)).toString('ascii');
  }

  function decodePackedLang(val) {
    const c1 = ((val >> 10) & 0x1f) + 0x60;
    const c2 = ((val >> 5) & 0x1f) + 0x60;
    const c3 = (val & 0x1f) + 0x60;
    if (c1 < 97 || c1 > 122 || c2 < 97 || c2 > 122 || c3 < 97 || c3 > 122) {
      return 'und';
    }
    return String.fromCharCode(c1, c2, c3);
  }

  function walkBoxes(start, end, depth, currentTrak) {
    let offset = start;
    while (offset + 8 <= end && depth < 8) {
      let size = view.getUint32(offset);
      const type = readAscii(offset + 4, 4);
      let headerLen = 8;

      if (size === 1 && offset + 16 <= end) {
        size = Number(view.getBigUint64(offset + 8));
        headerLen = 16;
      } else if (size === 0) {
        size = end - offset;
      }

      const isContainerBox = type === 'moov' || type === 'trak' || type === 'mdia';
      if (size < headerLen || (!isContainerBox && offset + size > end + 4096)) break;
      const boxEnd = Math.min(end, offset + size);
      const payloadStart = offset + headerLen;

      if (type === 'moov' || type === 'mdia') {
        walkBoxes(payloadStart, boxEnd, depth + 1, currentTrak);
      } else if (type === 'trak') {
        const trakState = { isAudio: false, rawLanguage: 'und', trackEnabled: true };
        walkBoxes(payloadStart, boxEnd, depth + 1, trakState);
        if (trakState.isAudio) {
          const code = normalizeLang(trakState.rawLanguage);
          tracks.push({
            index: tracks.length,
            rawLanguage: trakState.rawLanguage,
            languageCode: code,
            label: trakState.rawLanguage,
            isDefault: tracks.length === 0 || trakState.trackEnabled,
          });
        }
      } else if (type === 'tkhd' && currentTrak && payloadStart + 4 <= boxEnd) {
        const flags = view.getUint32(payloadStart) & 0x00ffffff;
        currentTrak.trackEnabled = (flags & 0x1) !== 0;
      } else if (type === 'hdlr' && currentTrak && payloadStart + 12 <= boxEnd) {
        const handlerType = readAscii(payloadStart + 8, 4);
        if (handlerType === 'soun') {
          currentTrak.isAudio = true;
        }
      } else if (type === 'mdhd' && currentTrak && payloadStart + 24 <= boxEnd) {
        const version = buf[payloadStart];
        const langOffset = version === 1 ? payloadStart + 28 : payloadStart + 20;
        if (langOffset + 2 <= boxEnd) {
          const packed = view.getUint16(langOffset);
          currentTrak.rawLanguage = decodePackedLang(packed);
        }
      }

      offset += size;
    }
  }

  walkBoxes(0, buf.length, 0, null);
  return tracks;
}

/**
 * Reads an EBML variable-size integer (VINT) from buffer.
 * @param {Uint8Array} buf
 * @param {number} pos
 * @param {boolean} [maskLeadingBit]
 */
function readEbmlVint(buf, pos, maskLeadingBit = true) {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || pos + length > buf.length) return null;

  let value = maskLeadingBit ? first & ~mask : first;
  for (let i = 1; i < length; i++) {
    value = value * 256 + buf[pos + i];
  }
  return { value, length };
}

/**
 * Parses Matroska/MKV/WebM EBML `Tracks` (`0x1654AE6B`) elements to extract verified audio tracks.
 * @param {Uint8Array} buf
 * @param {(code: unknown) => string} normalizeLang
 * @returns {Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }>}
 */
export function parseMkvAudioTracks(buf, normalizeLang) {
  if (!(buf instanceof Uint8Array) || buf.length < 16) return [];

  // Locate Tracks element ID: 0x16 0x54 0xAE 0x6B
  let tracksStart = -1;
  for (let i = 0; i <= buf.length - 6; i++) {
    if (
      buf[i] === 0x16 &&
      buf[i + 1] === 0x54 &&
      buf[i + 2] === 0xae &&
      buf[i + 3] === 0x6b
    ) {
      tracksStart = i;
      break;
    }
  }
  if (tracksStart === -1) return [];

  const tracksSize = readEbmlVint(buf, tracksStart + 4, true);
  if (!tracksSize) return [];

  const bodyStart = tracksStart + 4 + tracksSize.length;
  const bodyEnd = Math.min(buf.length, bodyStart + tracksSize.value);

  const audioTracks = [];
  let pos = bodyStart;

  while (pos < bodyEnd) {
    const id = readEbmlVint(buf, pos, false);
    if (!id) break;
    pos += id.length;
    const size = readEbmlVint(buf, pos, true);
    if (!size) break;
    pos += size.length;
    const elemEnd = Math.min(bodyEnd, pos + size.value);

    // TrackEntry ID = 0xAE
    if (id.value === 0xae) {
      let trackType = 0;
      let language = '';
      let languageBcp47 = '';
      let name = '';
      let flagDefault = true;

      let sub = pos;
      while (sub < elemEnd) {
        const sid = readEbmlVint(buf, sub, false);
        if (!sid) break;
        sub += sid.length;
        const ssize = readEbmlVint(buf, sub, true);
        if (!ssize) break;
        sub += ssize.length;
        const sEnd = Math.min(elemEnd, sub + ssize.value);
        const slice = buf.subarray(sub, sEnd);

        if (sid.value === 0x83 && slice.length >= 1) {
          // TrackType: 1 = video, 2 = audio
          trackType = slice[slice.length - 1];
        } else if (sid.value === 0x88 && slice.length >= 1) {
          // FlagDefault
          flagDefault = slice[slice.length - 1] !== 0;
        } else if (sid.value === 0x22b59c) {
          // Language (ISO-639-2)
          language = Buffer.from(slice).toString('utf8').replace(/\0/g, '').trim();
        } else if (sid.value === 0x22b59d) {
          // LanguageBCP47
          languageBcp47 = Buffer.from(slice).toString('utf8').replace(/\0/g, '').trim();
        } else if (sid.value === 0x536e) {
          // Name
          name = Buffer.from(slice).toString('utf8').replace(/\0/g, '').trim();
        }

        sub = sEnd;
      }

      if (trackType === 2) {
        const tagLanguage = languageBcp47 || language;
        const normalizedTag = tagLanguage ? normalizeLang(tagLanguage) : 'und';
        let rawLanguage = normalizedTag !== 'und' ? tagLanguage : 'und';
        let languageCode = normalizedTag;

        // Many Hindi MKV releases omit EBML Language ('und') and label audio in TrackEntry.Name
        if (languageCode === 'und' && name) {
          const nameCode = normalizeLang(name);
          if (nameCode !== 'und') {
            rawLanguage = name;
            languageCode = nameCode;
          } else {
            const tokens = name.split(/[\s,;/|+()[\]]+/).filter(Boolean);
            for (const token of tokens) {
              const tokenCode = normalizeLang(token);
              if (tokenCode !== 'und') {
                rawLanguage = token;
                languageCode = tokenCode;
                break;
              }
            }
          }
        }

        audioTracks.push({
          index: audioTracks.length,
          rawLanguage,
          languageCode,
          label: name || rawLanguage,
          isDefault: flagDefault,
        });
      }
    }

    pos = elemEnd;
  }

  return audioTracks;
}

/**
 * Fetches and decodes `.torrent` file metadata for an `infoHash` with in-memory caching.
 * @param {string} infoHash
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<Array<{ index: number, path: string, length: number }> | null>}
 */
export async function fetchTorrentFiles(infoHash, options = {}) {
  if (typeof infoHash !== 'string' || !/^[a-f0-9]{40}$/i.test(infoHash.trim())) {
    return null;
  }
  const normalizedHash = infoHash.trim().toUpperCase();
  if (TORRENT_CACHE.has(normalizedHash)) {
    return TORRENT_CACHE.get(normalizedHash);
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 1200;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(
      `https://itorrents.org/torrent/${normalizedHash}.torrent`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/x-bittorrent, application/octet-stream',
          'User-Agent': 'MovieHubAddon/1.0',
        },
        signal: controller.signal,
      }
    );

    if (!response || !response.ok || typeof response.arrayBuffer !== 'function') {
      return null;
    }

    const buf = new Uint8Array(await response.arrayBuffer());
    const files = parseTorrentFiles(buf);
    if (files.length === 0) return null;

    if (TORRENT_CACHE.size >= MAX_TORRENT_CACHE) {
      const oldestKey = TORRENT_CACHE.keys().next().value;
      if (oldestKey) TORRENT_CACHE.delete(oldestKey);
    }
    TORRENT_CACHE.set(normalizedHash, files);
    return files;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes a direct HTTP(S) HLS `.m3u8` or MP4/MKV `url` for actual container audio tracks.
 * @param {string} url
 * @param {(code: unknown) => string} normalizeLang
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<Array<{ index: number, rawLanguage: string, languageCode: string, label: string, isDefault: boolean }> | null>}
 */
export async function probeDirectMediaAudioTracks(url, normalizeLang, options = {}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 1200;

  const isHls = /\.m3u8(?:$|\?)/i.test(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = isHls
      ? { Accept: 'application/vnd.apple.mpegurl, text/plain' }
      : { Range: 'bytes=0-131071' };

    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });

    if (!response || !response.ok) return null;

    if (isHls && typeof response.text === 'function') {
      const text = await response.text();
      const tracks = parseHlsAudioTracks(text, normalizeLang);
      return tracks.length > 0 ? tracks : null;
    }

    if (typeof response.arrayBuffer === 'function') {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length < 16) return null;

      // Matroska/EBML magic: 1A 45 DF A3
      if (
        bytes[0] === 0x1a &&
        bytes[1] === 0x45 &&
        bytes[2] === 0xdf &&
        bytes[3] === 0xa3
      ) {
        const mkvTracks = parseMkvAudioTracks(bytes, normalizeLang);
        return mkvTracks.length > 0 ? mkvTracks : null;
      }

      const mp4Tracks = parseMp4AudioTracks(bytes, normalizeLang);
      return mp4Tracks.length > 0 ? mp4Tracks : null;
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ensures every torrent stream has Stremio-compatible tracker `sources` and `dht:<infoHash>`
 * even when upstream addons (e.g., Torrentio/itorrents) omit `sources` / `announce-list`.
 * @param {string} infoHash
 * @param {unknown} [existingSources]
 * @returns {string[]}
 */
export function buildTorrentSources(infoHash, existingSources) {
  const normalizedHash =
    typeof infoHash === 'string' ? infoHash.trim().toLowerCase() : '';
  const unique = new Set();

  if (Array.isArray(existingSources)) {
    for (const src of existingSources) {
      if (typeof src !== 'string') continue;
      const trimmed = src.trim();
      if (!trimmed) continue;
      if (
        trimmed.startsWith('tracker:') ||
        trimmed.startsWith('dht:') ||
        /^https?:\/\//i.test(trimmed) ||
        /^udp:\/\//i.test(trimmed)
      ) {
        unique.add(
          trimmed.startsWith('udp://') || trimmed.startsWith('http')
            ? `tracker:${trimmed}`
            : trimmed
        );
      }
    }
  }

  for (const tracker of DEFAULT_PUBLIC_TRACKERS) {
    unique.add(tracker);
  }

  if (/^[a-f0-9]{40}$/.test(normalizedHash)) {
    unique.add(`dht:${normalizedHash}`);
  }

  return Array.from(unique);
}

/**
 * Extracts reported seeder count from upstream stream fields, title, or description.
 * Returns `null` if no seeder count is present.
 * @param {Record<string, any>} stream
 * @returns {number | null}
 */
export function parseStreamSeeders(stream) {
  if (!stream || typeof stream !== 'object') return null;

  for (const candidate of [stream.seeders, stream.seeds, stream._seeders]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
      return Math.floor(candidate);
    }
    if (typeof candidate === 'string' && /^\d+$/.test(candidate.trim())) {
      return Number.parseInt(candidate.trim(), 10);
    }
  }

  const text = [stream.description, stream.title, stream.name]
    .filter((v) => typeof v === 'string' && v.length > 0)
    .join('\n');

  if (!text) return null;

  const emojiMatch = text.match(/👤\s*(\d+)/);
  if (emojiMatch) {
    return Number.parseInt(emojiMatch[1], 10);
  }

  const labelMatch = text.match(/(?:seeders?|seeds?)\s*[:\-]?\s*(\d+)/i);
  if (labelMatch) {
    return Number.parseInt(labelMatch[1], 10);
  }

  return null;
}

/**
 * Performs a BEP-15 UDP tracker connect + multi-hash scrape (up to 74 hashes in one packet).
 * @param {string} host
 * @param {number} port
 * @param {string[]} infoHashes
 * @param {number} timeoutMs
 * @param {any} dgramMod
 * @returns {Promise<Map<string, { tracker: string, seeders: number, completed: number, leechers: number }>>}
 */
function scrapeBatchUdpTracker(host, port, infoHashes, timeoutMs, dgramMod) {
  const empty = new Map();
  if (!Array.isArray(infoHashes) || infoHashes.length === 0) {
    return Promise.resolve(empty);
  }
  const chunk = infoHashes.slice(0, 74);

  return new Promise((resolve) => {
    let socket;
    let settled = false;
    const txConnect = (Math.random() * 0xffffffff) >>> 0;
    const txScrape = (Math.random() * 0xffffffff) >>> 0;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        // Ignore close errors
      }
      resolve(value);
    };

    const timer = setTimeout(() => finish(empty), timeoutMs);

    try {
      socket = dgramMod.createSocket('udp4');
      socket.on('error', () => finish(empty));

      socket.on('message', (msg) => {
        if (!Buffer.isBuffer(msg) || msg.length < 8) return;
        const action = msg.readUInt32BE(0);
        const rxTx = msg.readUInt32BE(4);

        // Connect response (action=0) -> send batch scrape request (action=2)
        if (action === 0 && rxTx === txConnect && msg.length >= 16) {
          const connectionId = msg.subarray(8, 16);
          const req = Buffer.alloc(16 + chunk.length * 20);
          connectionId.copy(req, 0);
          req.writeUInt32BE(2, 8); // action = scrape
          req.writeUInt32BE(txScrape, 12);
          chunk.forEach((hex, idx) => {
            Buffer.from(hex, 'hex').copy(req, 16 + idx * 20);
          });
          socket.send(req, port, host, (err) => {
            if (err) finish(empty);
          });
          return;
        }

        // Batch scrape response (action=2) -> 12 bytes per infoHash
        if (action === 2 && rxTx === txScrape && msg.length >= 20) {
          const out = new Map();
          const maxItems = Math.min(chunk.length, Math.floor((msg.length - 8) / 12));
          for (let i = 0; i < maxItems; i++) {
            const offset = 8 + i * 12;
            const seeders = msg.readUInt32BE(offset);
            const completed = msg.readUInt32BE(offset + 4);
            const leechers = msg.readUInt32BE(offset + 8);
            out.set(chunk[i], {
              tracker: `udp://${host}:${port}`,
              seeders,
              completed,
              leechers,
            });
          }
          finish(out);
        }
      });

      const connectReq = Buffer.alloc(16);
      connectReq.writeBigUInt64BE(0x41727101980n, 0); // BEP-15 magic protocol_id
      connectReq.writeUInt32BE(0, 8); // action = connect
      connectReq.writeUInt32BE(txConnect, 12);

      socket.send(connectReq, port, host, (err) => {
        if (err) finish(empty);
      });
    } catch {
      finish(empty);
    }
  });
}

/**
 * Batch-checks real live peer/seeder availability across public UDP trackers in ONE round-trip per tracker.
 * @param {string[]} infoHashes
 * @param {{ timeoutMs?: number, trackers?: ReadonlyArray<{ host: string, port: number }> }} [options]
 * @returns {Promise<Map<string, { ok: boolean, seeders: number, leechers: number, completed: number, tracker: string | null }>>}
 */
export async function scrapeTorrentPeersBatchUdp(infoHashes, options = {}) {
  const results = new Map();
  if (!isNodeRuntime || !Array.isArray(infoHashes) || infoHashes.length === 0) {
    return results;
  }

  const normalizedUnique = [];
  const seen = new Set();
  const now = Date.now();

  for (const h of infoHashes) {
    if (typeof h !== 'string') continue;
    const norm = h.trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(norm) || seen.has(norm)) continue;
    seen.add(norm);

    const cached = PEER_SCRAPE_CACHE.get(norm);
    if (cached && now - cached.storedAt <= PEER_SCRAPE_TTL_MS) {
      results.set(norm, cached.result);
    } else {
      normalizedUnique.push(norm);
    }
  }

  if (normalizedUnique.length === 0) {
    return results;
  }

  let dgramMod;
  try {
    dgramMod = await import(/* @vite-ignore */ 'node:dgram');
  } catch {
    return results;
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 1400;
  const trackers = Array.isArray(options.trackers) && options.trackers.length > 0
    ? options.trackers
    : DEFAULT_UDP_SCRAPE_TRACKERS;

  try {
    const settledMaps = await Promise.all(
      trackers.map((t) =>
        scrapeBatchUdpTracker(t.host, t.port, normalizedUnique, timeoutMs, dgramMod)
      )
    );

    for (const hash of normalizedUnique) {
      let best = null;
      for (const map of settledMaps) {
        const entry = map.get(hash);
        if (!entry) continue;
        if (!best || entry.seeders > best.seeders) {
          best = entry;
        }
      }

      if (best) {
        const peerResult = {
          ok: true,
          seeders: best.seeders,
          leechers: best.leechers,
          completed: best.completed,
          tracker: best.tracker,
        };
        if (PEER_SCRAPE_CACHE.size >= MAX_PEER_SCRAPE_CACHE) {
          const oldest = PEER_SCRAPE_CACHE.keys().next().value;
          if (oldest) PEER_SCRAPE_CACHE.delete(oldest);
        }
        PEER_SCRAPE_CACHE.set(hash, { storedAt: Date.now(), result: peerResult });
        results.set(hash, peerResult);
      }
    }

    return results;
  } catch {
    return results;
  }
}

/**
 * Checks real live peer/seeder availability for a single `infoHash` via BEP-15 UDP scrape.
 * Safe no-op (`null`) in browser bundles or when UDP sockets are unavailable.
 * @param {string} infoHash
 * @param {{ timeoutMs?: number, trackers?: ReadonlyArray<{ host: string, port: number }> }} [options]
 * @returns {Promise<{ ok: boolean, seeders: number, leechers: number, completed: number, tracker: string | null } | null>}
 */
export async function scrapeTorrentPeersUdp(infoHash, options = {}) {
  if (typeof infoHash !== 'string') return null;
  const norm = infoHash.trim().toLowerCase();
  const map = await scrapeTorrentPeersBatchUdp([norm], options);
  return map.get(norm) ?? null;
}

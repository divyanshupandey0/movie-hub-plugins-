import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STREAM_SOURCES,
  MANIFEST,
  analyzeAudioLanguage,
  clearStreamCache,
  evaluateStreamItem,
  extractAudioTracks,
  filterAndRankStreams,
  normalizeFileIdx,
  normalizeLanguageCode,
  parseConfiguredSources,
  parseResolution,
  parseStreamRequest,
  resolveStreams,
  selectPreferredAudioTrack,
} from '../api/_lib/streamEngine.js';
import {
  buildTorrentSources,
  parseHlsAudioTracks,
  parseMkvAudioTracks,
  parseMp4AudioTracks,
  parseStreamSeeders,
  parseTorrentFiles,
  verifyTorrentFileSelection,
} from '../api/_lib/mediaInspector.js';
import manifestHandler from '../api/manifest.js';
import streamHandler from '../api/stream.js';

function createMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = null;
  let ended = false;

  return {
    setHeader(key: string, value: string) {
      headers.set(key.toLowerCase(), value);
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      ended = true;
      return this;
    },
    end() {
      ended = true;
      return this;
    },
    getHeaders() {
      return headers;
    },
    getStatus() {
      return statusCode;
    },
    getBody() {
      return body;
    },
    isEnded() {
      return ended;
    },
  };
}

function encodeBencode(value: unknown): Buffer {
  if (typeof value === 'number') {
    return Buffer.from(`i${value}e`, 'utf8');
  }
  if (typeof value === 'string') {
    const b = Buffer.from(value, 'utf8');
    return Buffer.concat([Buffer.from(`${b.length}:`, 'ascii'), b]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from('l'), ...value.map(encodeBencode), Buffer.from('e')]);
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts: Buffer[] = [Buffer.from('d')];
    for (const k of keys) {
      parts.push(encodeBencode(k));
      parts.push(encodeBencode((value as Record<string, unknown>)[k]));
    }
    parts.push(Buffer.from('e'));
    return Buffer.concat(parts);
  }
  return Buffer.alloc(0);
}

function makeMp4Box(type: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(8 + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, 4, 'ascii');
  payload.copy(out, 8);
  return out;
}

function packIso639(code: string): number {
  return (
    ((code.charCodeAt(0) - 0x60) << 10) |
    ((code.charCodeAt(1) - 0x60) << 5) |
    (code.charCodeAt(2) - 0x60)
  );
}

function buildSampleMp4Moov(langCodes: string[]): Buffer {
  const traks = langCodes.map((code) => {
    const tkhdPayload = Buffer.alloc(16);
    tkhdPayload.writeUInt32BE(1, 0); // enabled flag

    const hdlrPayload = Buffer.alloc(16);
    hdlrPayload.write('soun', 8, 4, 'ascii');

    const mdhdPayload = Buffer.alloc(24);
    mdhdPayload.writeUInt16BE(packIso639(code), 20);

    const mdia = makeMp4Box(
      'mdia',
      Buffer.concat([makeMp4Box('mdhd', mdhdPayload), makeMp4Box('hdlr', hdlrPayload)])
    );
    return makeMp4Box('trak', Buffer.concat([makeMp4Box('tkhd', tkhdPayload), mdia]));
  });
  return makeMp4Box('moov', Buffer.concat(traks));
}

function makeEbmlElem(idBytes: number[], payload: Buffer): Buffer {
  const id = Buffer.from(idBytes);
  const len = payload.length;
  // 2-byte VINT supports up to 16382 bytes
  const size = Buffer.from([0x40 | ((len >> 8) & 0x3f), len & 0xff]);
  return Buffer.concat([id, size, payload]);
}

function buildSampleMkvTracks(
  entries: Array<{ type: number; lang: string; name: string; flagDefault: number }>
): Buffer {
  const trackEntries = entries.map((e) =>
    makeEbmlElem(
      [0xae],
      Buffer.concat([
        makeEbmlElem([0x83], Buffer.from([e.type])),
        makeEbmlElem([0x88], Buffer.from([e.flagDefault])),
        makeEbmlElem([0x22, 0xb5, 0x9c], Buffer.from(e.lang, 'ascii')),
        makeEbmlElem([0x53, 0x6e], Buffer.from(e.name, 'utf8')),
      ])
    )
  );
  return makeEbmlElem([0x16, 0x54, 0xae, 0x6b], Buffer.concat(trackEntries));
}

test('MANIFEST matches required Stremio specification', () => {
  assert.deepEqual(MANIFEST, {
    id: 'com.moviehub.hindi.custom',
    version: '1.0.0',
    name: 'Movie Hub Hindi',
    description: 'Hindi & Multi-Audio streams for Movie Hub',
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: [],
  });
});

test('parseStreamRequest validates query params and URL pathname fallback', () => {
  assert.deepEqual(parseStreamRequest({ type: 'movie', id: 'tt15239678' }), {
    valid: true,
    type: 'movie',
    id: 'tt15239678',
  });
  assert.deepEqual(parseStreamRequest({ type: 'series', id: 'tt4574334:1:1.json' }), {
    valid: true,
    type: 'series',
    id: 'tt4574334:1:1',
  });
  assert.deepEqual(
    parseStreamRequest({}, '/stream/series/tt4574334%3A1%3A1.json'),
    {
      valid: true,
      type: 'series',
      id: 'tt4574334:1:1',
    }
  );
  assert.equal(parseStreamRequest({ type: 'anime', id: 'tt15239678' }).valid, false);
  assert.equal(parseStreamRequest({ type: 'movie', id: 'kitsu:123' }).valid, false);
});

test('parseConfiguredSources extracts valid unique HTTP(S) URLs, strips /manifest.json, and falls back to defaults', () => {
  const parsed = parseConfiguredSources(
    'https://one.example.com/manifest.json, HTTPS://ONE.EXAMPLE.COM/ , http://two.example.com , ftp://bad.example.com, https://one.example.com'
  );
  assert.deepEqual(parsed, ['https://one.example.com', 'http://two.example.com']);

  assert.deepEqual(parseConfiguredSources(undefined), [...DEFAULT_STREAM_SOURCES]);
  assert.deepEqual(parseConfiguredSources('   '), [...DEFAULT_STREAM_SOURCES]);
});

test('normalizeLanguageCode normalizes Hindi and ISO-639 codes consistently', () => {
  assert.equal(normalizeLanguageCode('hi'), 'hi');
  assert.equal(normalizeLanguageCode('hin'), 'hi');
  assert.equal(normalizeLanguageCode('hi-IN'), 'hi');
  assert.equal(normalizeLanguageCode('hin_IN'), 'hi');
  assert.equal(normalizeLanguageCode('hi-Deva'), 'hi');
  assert.equal(normalizeLanguageCode('hi-Latn'), 'hi');
  assert.equal(normalizeLanguageCode('Hindi'), 'hi');
  assert.equal(normalizeLanguageCode('Hindi (India)'), 'hi');
  assert.equal(normalizeLanguageCode('Hindi [hin]'), 'hi');
  assert.equal(normalizeLanguageCode('हिंदी'), 'hi');
  assert.equal(normalizeLanguageCode('हिन्दी'), 'hi');
  assert.equal(normalizeLanguageCode('eng'), 'en');
  assert.equal(normalizeLanguageCode('English'), 'en');
  assert.equal(normalizeLanguageCode('tel'), 'te');
  assert.equal(normalizeLanguageCode(''), 'und');
  assert.equal(normalizeLanguageCode(null), 'und');
});

test('torrent bencode decoding and multi-file selection verification fix missing/wrong fileIdx', () => {
  // Multi-file movie torrent with trailers + main movie (Jawan pattern)
  const movieTorrent = encodeBencode({
    info: {
      name: 'Jawan',
      files: [
        { length: 6512709250, path: ['Jawan.2023.1080p.BluRay.mkv'] },
        { length: 45000000, path: ['Featurettes', 'Official Trailer.mkv'] },
      ],
    },
  });
  const movieFiles = parseTorrentFiles(movieTorrent);
  assert.equal(movieFiles.length, 2);

  const missingIdx = verifyTorrentFileSelection(movieFiles, null, {
    type: 'movie',
    id: 'tt15354916',
  });
  assert.equal(missingIdx.verified, true);
  assert.equal(missingIdx.corrected, true);
  assert.equal(missingIdx.fileIdx, 0);
  assert.equal(missingIdx.reason, 'resolved_missing_file_idx');

  // Non-video .txt at index 0 -> corrects to video at index 1 (RRR Musafirboy pattern)
  const txtFirstFiles = [
    { index: 0, path: 'Encoded.txt', length: 397 },
    { index: 1, path: 'RRR.2022.1080p.mkv', length: 5649929514 },
  ];
  const correctedTxt = verifyTorrentFileSelection(txtFirstFiles, 0, {
    type: 'movie',
    id: 'tt8178634',
  });
  assert.equal(correctedTxt.verified, true);
  assert.equal(correctedTxt.corrected, true);
  assert.equal(correctedTxt.fileIdx, 1);

  // Multi-season pack where S03E08 is index 0 and S01E01 is index 1 (Stranger Things pattern)
  const seasonFiles = [
    { index: 0, path: 'Season 03/Stranger.Things.S03E08.1080p.mkv', length: 4039287940 },
    { index: 1, path: 'Season 01/Stranger.Things.S01E01.1080p.mkv', length: 2512233795 },
  ];
  const wrongEp = verifyTorrentFileSelection(seasonFiles, 0, {
    type: 'series',
    id: 'tt4574334:1:1',
  });
  assert.equal(wrongEp.verified, true);
  assert.equal(wrongEp.corrected, true);
  assert.equal(wrongEp.fileIdx, 1);
  assert.equal(wrongEp.selectedPath, 'Season 01/Stranger.Things.S01E01.1080p.mkv');
});

test('container and playlist parsers extract real audio tracks from HLS, MP4, and MKV headers', () => {
  const hlsPlaylist = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="eng",DEFAULT=YES,AUTOSELECT=YES',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="Hindi",LANGUAGE="hin",DEFAULT=NO,AUTOSELECT=YES',
  ].join('\n');
  const hlsTracks = parseHlsAudioTracks(hlsPlaylist, normalizeLanguageCode);
  assert.equal(hlsTracks.length, 2);
  assert.equal(hlsTracks[0].languageCode, 'en');
  assert.equal(hlsTracks[1].languageCode, 'hi');

  const mp4Buf = buildSampleMp4Moov(['eng', 'hin']);
  const mp4Tracks = parseMp4AudioTracks(mp4Buf, normalizeLanguageCode);
  assert.equal(mp4Tracks.length, 2);
  assert.deepEqual(
    mp4Tracks.map((t) => t.languageCode),
    ['en', 'hi']
  );

  const mkvBuf = buildSampleMkvTracks([
    { type: 1, lang: 'und', name: 'Video H265', flagDefault: 1 },
    { type: 2, lang: 'eng', name: 'English DDP 5.1', flagDefault: 1 },
    { type: 2, lang: 'hin', name: 'Hindi DDP 5.1', flagDefault: 0 },
  ]);
  const mkvTracks = parseMkvAudioTracks(mkvBuf, normalizeLanguageCode);
  assert.equal(mkvTracks.length, 2);
  assert.equal(mkvTracks[0].languageCode, 'en');
  assert.equal(mkvTracks[0].isDefault, true);
  assert.equal(mkvTracks[1].languageCode, 'hi');
  assert.equal(mkvTracks[1].isDefault, false);

  // Selection prioritizes verified Hindi even when English is container default
  const selection = selectPreferredAudioTrack(mkvTracks);
  assert.equal(selection.reason, 'verified_hindi_track');
  assert.equal(selection.selectedTrack?.index, 1);
  assert.equal(selection.selectedTrack?.languageCode, 'hi');
});

test('three Hindi/Multi-Audio sample scenarios expose verified Hindi, strip false non-Hindi claims, emit strict Stremio keys, and guard filename-only streams', () => {
  // Sample 1: Verified Multi-Audio (English track #0 default + Hindi track #1) -> selects Hindi by default
  const sample1 = evaluateStreamItem({
    name: 'Peerflix 1080p',
    title: 'Dune Part Two (2024) 1080p WEB-DL',
    infoHash: '3df7451877a1b43a5380fda545c2a5900830b3a3',
    fileIdx: 0,
    audioTracks: [
      { index: 0, language: 'eng', label: 'English DDP 5.1', isDefault: true },
      { index: 1, language: 'hin', label: 'Hindi DDP 5.1', isDefault: false },
    ],
  });
  assert.equal(sample1.accepted, true);
  assert.equal(sample1.audioVerification, 'verified_hindi');
  assert.deepEqual(sample1.stream?.languages, ['hi', 'en']);
  assert.equal(sample1.lang?.tracks?.[0].isDefault, false); // English no longer default
  assert.equal(sample1.lang?.tracks?.[1].isDefault, true); // Hindi set as default!
  assert.equal(sample1.lang?.selectedTrack?.index, 1);
  // Strict Stremio-spec compliance: no custom audioTracks / audioVerification / non-standard behaviorHints keys on wire stream
  assert.equal('audioVerification' in (sample1.stream ?? {}), false);
  assert.equal('audioTracks' in (sample1.stream ?? {}), false);
  assert.equal('selectedAudioTrack' in (sample1.stream ?? {}), false);
  assert.equal('defaultAudioLanguage' in (sample1.stream?.behaviorHints ?? {}), false);
  // Guarantees fallback filename + public trackers for torrent playback
  assert.ok(sample1.stream?.behaviorHints?.filename?.endsWith('.mkv'));
  assert.ok(Array.isArray(sample1.stream?.sources) && sample1.stream.sources.length >= 6);
  assert.ok(sample1.stream?.sources?.includes('dht:3df7451877a1b43a5380fda545c2a5900830b3a3'));

  // Sample 2: Filename & title claim "Hindi DDP 5.1", but verified audio tracks contain ONLY English -> never labeled Hindi
  const sample2 = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'Oppenheimer (2023) 1080p [Hindi DDP 5.1 + English] 🇮🇳',
    url: 'https://cdn.example.com/oppenheimer-en-only.mp4',
    audioTracks: [{ index: 0, language: 'eng', label: 'English DTS 5.1', isDefault: true }],
    behaviorHints: { filename: 'Oppenheimer.2023.Hindi.DDP.5.1.1080p.mkv' },
  });
  assert.equal(sample2.accepted, true);
  assert.equal(sample2.audioVerification, 'verified_non_hindi');
  assert.deepEqual(sample2.stream?.languages, ['en']);
  assert.equal(sample2.lang?.selectedTrack?.languageCode, 'en');
  assert.equal(/hindi|🇮🇳/i.test(sample2.stream?.title || ''), false);
  assert.match(sample2.stream?.title || '', /Verified Audio: EN · Original/);

  // Sample 3: Raw Torrentio infoHash stream with filename claiming Hindi, ZERO verified audio metadata
  // Must NOT claim verified Hindi (`languages` omitted), while preserving original title text for discovery
  const sample3 = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'RRR (2022) DUAL (Hindi Telugu) 1080p\n🇮🇳',
    infoHash: '19e96f6ed81d8b739c2c58a61067d5e24ca0f1a7',
    fileIdx: 2,
    behaviorHints: {
      filename: 'RRR.(2022).Hindi.DDP.1080p.mkv',
    },
  });
  assert.equal(sample3.accepted, true);
  assert.equal(sample3.audioVerification, 'unverified');
  assert.equal(sample3.stream?.languages, undefined);
  assert.equal('audioTracksVerified' in (sample3.stream?.behaviorHints ?? {}), false);
  assert.match(sample3.stream?.title || '', /^\[Audio: Unverified\]/);
  assert.match(sample3.stream?.title || '', /Hindi/);
});

test('handles Hindi-only, English-only, Hindi+English multi-audio, delimited language strings, MKV Name fallback, UHD-mastered 1080p, and non-Hindi filenames', () => {
  // 1. Hindi-only MKV where EBML Language='und' but container TrackEntry.Name='Hindi DDP 5.1'
  const mkvHindiNameOnly = buildSampleMkvTracks([
    { type: 1, lang: 'und', name: 'Video HEVC', flagDefault: 1 },
    { type: 2, lang: 'und', name: 'Hindi DDP 5.1', flagDefault: 1 },
  ]);
  const parsedMkvHi = parseMkvAudioTracks(mkvHindiNameOnly, normalizeLanguageCode);
  assert.equal(parsedMkvHi.length, 1);
  assert.equal(parsedMkvHi[0].languageCode, 'hi');

  const hindiOnlyEval = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'Jawan (2023) 1080p NF WEB-DL',
    infoHash: '1630dbdd89f1f86778e5753826f9a0d25d1a14d9',
    fileIdx: 0,
    probedAudioTracks: parsedMkvHi,
  });
  assert.equal(hindiOnlyEval.accepted, true);
  assert.equal(hindiOnlyEval.audioVerification, 'verified_hindi');
  assert.deepEqual(hindiOnlyEval.stream?.languages, ['hi']);
  assert.equal(hindiOnlyEval.lang?.selectedTrack?.index, 0);

  // 2. English-only file (non-Hindi filename accepted cleanly, uses original EN audio)
  const enOnlyEval = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'Oppenheimer (2023) 1080p BluRay',
    infoHash: '491aa0e19cbdb03b100961db82315c08643a6139',
    fileIdx: 1,
    audioTracks: [{ index: 0, language: 'eng', label: 'English DTS-HD', isDefault: true }],
    behaviorHints: { filename: 'Oppenheimer.2023.1080p.BluRay.x264-GalaxyRG.mkv' },
  });
  assert.equal(enOnlyEval.accepted, true);
  assert.equal(enOnlyEval.audioVerification, 'verified_non_hindi');
  assert.deepEqual(enOnlyEval.stream?.languages, ['en']);
  assert.equal(enOnlyEval.lang?.selectedTrack?.languageCode, 'en');

  // 3. Hindi + English multi-audio via comma-delimited `language` & Media3 `kind: 'main'` tracks
  const tracksMain = extractAudioTracks({
    tracks: [
      { type: 'audio', kind: 'main', locale: 'en-US', name: 'English Original' },
      { type: 'audio', kind: 'translation', iso639_2: 'hin', name: 'Hindi Dub' },
    ],
  });
  assert.deepEqual(
    tracksMain.map((t) => t.languageCode),
    ['en', 'hi']
  );
  const multiLangStringEval = evaluateStreamItem({
    name: 'Direct 1080p',
    title: 'RRR (2022) 1080p WEB-DL',
    url: 'https://cdn.example.com/rrr-1080.mp4',
    language: 'en, hin',
  });
  assert.equal(multiLangStringEval.accepted, true);
  assert.equal(multiLangStringEval.audioVerification, 'verified_hindi');
  assert.deepEqual(multiLangStringEval.stream?.languages, ['hi', 'en']);
  assert.equal(multiLangStringEval.lang?.selectedTrack?.languageCode, 'hi');

  // 4. Never rejects 1080p Hindi releases mastered from UHD/4K sources
  assert.deepEqual(
    parseResolution({
      name: 'Torrentio\n1080p',
      title: 'RRR (2022) (1080p Hybrid WEB-DL x265 Multi5 Telugu Malayalam Tamil Kannada Hindi)',
      behaviorHints: {
        filename: 'RRR (2022) (1080p Hybrid UHD WEB-DL x265 Multi5).mkv',
      },
    }),
    { height: 1080, label: '1080p', allowed: true }
  );

  // 5. Demotes PenguPlay auth-wall and CAM/TS below clean 1080p WEB-DL Hindi streams
  const ranked = filterAndRankStreams([
    {
      name: 'PenguPlay',
      title: 'You must sign in',
      url: 'https://pengu.uk/signin.mp4',
    },
    {
      name: 'Torrentio TeleSync',
      title: 'Jawan 2023 1080p Hindi HDTS\n👤 27 💾 2.5 GB',
      infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      fileIdx: 0,
      _liveSeeders: 27,
    },
    {
      name: 'Torrentio 1080p',
      title: 'Jawan 2023 1080p Hindi NF WEB-DL\n👤 25 💾 3.1 GB',
      infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      fileIdx: 0,
      _liveSeeders: 25,
    },
  ]);
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].infoHash, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(ranked[2].url, 'https://pengu.uk/signin.mp4');

  // 6. Jawan unverified filename-only Hindi candidate is preserved & ranked as candidate without fabricating `languages`
  const jawanCandidate = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'Jawan (2023) 1080p WEBRip',
    infoHash: 'cccccccccccccccccccccccccccccccccccccccc',
    fileIdx: 0,
    behaviorHints: { filename: 'Jawan.2023.WebRip.1080p.x264.[Hindi].DD5.1.ESub.mkv' },
  });
  assert.equal(jawanCandidate.accepted, true);
  assert.equal(jawanCandidate.audioVerification, 'unverified');
  assert.equal(jawanCandidate.lang?.priority, 2);
  assert.equal(jawanCandidate.lang?.selectionReason, 'unverified_filename_hint');
  assert.equal(jawanCandidate.stream?.languages, undefined);
  assert.match(jawanCandidate.stream?.title || '', /^\[Audio: Unverified\]/);

  // 7. Filename claims Hindi ("Jawan.2023...Hindi...") when actual audio is English-only -> retained, uses EN
  const jawanFalseHindi = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'Jawan (2023) Hindi 1080p WEBRip',
    url: 'https://cdn.example.com/jawan-en-only.mp4',
    audioTracks: [{ index: 0, language: 'eng', label: 'English AAC', isDefault: true }],
    behaviorHints: { filename: 'Jawan.2023.WebRip.1080p.x264.[Hindi].DD5.1.ESub.mkv' },
  });
  assert.equal(jawanFalseHindi.accepted, true);
  assert.equal(jawanFalseHindi.audioVerification, 'verified_non_hindi');
  assert.deepEqual(jawanFalseHindi.stream?.languages, ['en']);
  assert.equal(jawanFalseHindi.lang?.selectedTrack?.languageCode, 'en');
  assert.equal(/hindi/i.test(jawanFalseHindi.stream?.title || ''), false);

  // 8. Multi-file torrent preserves distinct fileIdx entries and resolves Episode 01 without Season prefix
  const multiCutHash = 'dddddddddddddddddddddddddddddddddddddddd';
  const multiCutFiles = [
    { index: 0, path: 'Jawan.2023.Extended.Cut.HINDI.1080p.mkv', length: 3200000000 },
    { index: 1, path: 'Jawan.2023.Theatrical.HINDI.1080p.mkv', length: 2900000000 },
  ];
  const cuts = filterAndRankStreams([
    {
      name: 'Torrentio 1080p',
      title: 'Jawan Extended Cut',
      infoHash: multiCutHash,
      fileIdx: 0,
      torrentFiles: multiCutFiles,
    },
    {
      name: 'Torrentio 1080p',
      title: 'Jawan Theatrical Cut',
      infoHash: multiCutHash,
      fileIdx: 1,
      torrentFiles: multiCutFiles,
    },
  ]);
  assert.equal(cuts.length, 2);
  assert.deepEqual(
    cuts.map((c) => c.fileIdx).sort((a, b) => a - b),
    [0, 1]
  );

  const epOnlyPack = verifyTorrentFileSelection(
    [
      { index: 0, path: 'Episode 01.mkv', length: 500000000 },
      { index: 1, path: 'Episode 02.mkv', length: 650000000 },
    ],
    null,
    { type: 'series', id: 'tt6473300:1:1' }
  );
  assert.equal(epOnlyPack.verified, true);
  assert.equal(epOnlyPack.fileIdx, 0);

  // 9. Truncated faststart MP4 `moov` larger than Range slice still extracts parsed audio tracks
  const fullMoov = buildSampleMp4Moov(['eng', 'hin']);
  const truncatedMoov = Buffer.concat([fullMoov, Buffer.alloc(64)]);
  // Inflate declared moov box size beyond buffer length to simulate large video stbl tail
  truncatedMoov.writeUInt32BE(truncatedMoov.length + 500000, 0);
  const parsedTruncatedMp4 = parseMp4AudioTracks(truncatedMoov, normalizeLanguageCode);
  assert.deepEqual(
    parsedTruncatedMp4.map((t) => t.languageCode),
    ['en', 'hi']
  );

  // 10. .ts transport file extension is not treated as CAM/TeleSync
  const tsEval = evaluateStreamItem({
    name: 'Direct 1080p',
    title: 'Jawan 1080p Stream',
    url: 'https://cdn.example.com/jawan.ts',
    languages: ['hi'],
  });
  const mp4Eval = evaluateStreamItem({
    name: 'Direct 1080p',
    title: 'Jawan 1080p Stream',
    url: 'https://cdn.example.com/jawan.mp4',
    languages: ['hi'],
  });
  assert.equal(tsEval.score, mp4Eval.score);
});

test('normalizeFileIdx handles zero, positive ints, numeric strings, and invalid values cleanly', () => {
  assert.equal(normalizeFileIdx(0), 0);
  assert.equal(normalizeFileIdx(33), 33);
  assert.equal(normalizeFileIdx('12'), 12);
  assert.equal(normalizeFileIdx(-1), null);
  assert.equal(normalizeFileIdx('abc'), null);
  assert.equal(normalizeFileIdx(undefined), null);
  assert.equal(normalizeFileIdx(null), null);

  const ep1 = evaluateStreamItem({
    name: 'Episode 1',
    title: 'Stranger Things S01E01 1080p',
    infoHash: 'AABBCCDD11223344556677889900AABBCCDD1122',
    fileIdx: 0,
  });
  const ep2 = evaluateStreamItem({
    name: 'Episode 2',
    title: 'Stranger Things S01E02 1080p',
    infoHash: 'AABBCCDD11223344556677889900AABBCCDD1122',
    fileIdx: '1',
  });
  assert.equal(ep1.selectedFileIdx, 0);
  assert.equal(ep2.selectedFileIdx, 1);
  assert.notEqual(ep1.dedupKey, ep2.dedupKey);
  assert.equal(ep1.stream?.fileIdx, 0);
  assert.equal(ep2.stream?.fileIdx, 1);

  const badIdx = evaluateStreamItem({
    name: 'Bad Index',
    infoHash: 'aabbccdd11223344556677889900aabbccdd1122',
    fileIdx: -5,
  });
  assert.equal(badIdx.selectedFileIdx, null);
  assert.equal('fileIdx' in (badIdx.stream ?? {}), false);
});

test('parseResolution enforces 1080p ceiling and rejects 4K and 1440p', () => {
  assert.equal(parseResolution({ title: 'Movie_2160p_Hindi.mkv' }).allowed, false);
  assert.equal(parseResolution({ title: 'Movie 4K UHD Hindi' }).allowed, false);
  assert.equal(parseResolution({ title: 'Movie 1440p QHD Hindi' }).allowed, false);
  assert.deepEqual(parseResolution({ title: 'Movie_1080p_Hindi.mkv' }), {
    height: 1080,
    label: '1080p',
    allowed: true,
  });
  assert.deepEqual(parseResolution({ url: 'https://cdn.example.com/hls/master.m3u8' }), {
    height: 0,
    label: 'Unknown',
    allowed: true,
  });
});

test('filterAndRankStreams ranks verified Hindi > verified Multi-Audio > title hint > Unknown > verified non-Hindi and preserves metadata', () => {
  const input = [
    {
      name: '4K Rejected',
      title: 'Dune 2160p',
      languages: ['hi'],
      url: 'https://cdn.example.com/4k.mp4',
    },
    {
      name: '1440p Rejected',
      title: 'Dune 1440p',
      languages: ['hi'],
      url: 'https://cdn.example.com/1440p.mp4',
    },
    {
      name: 'Invalid URL',
      title: 'Dune 1080p',
      url: 'ftp://invalid.example.com/dune.mp4',
    },
    {
      name: 'Missing Source',
      title: 'Dune 1080p',
    },
    {
      name: 'Verified English 1080p',
      title: 'Dune 1080p',
      languages: ['eng'],
      url: 'https://cdn.example.com/en-1080.mp4',
    },
    {
      name: 'Unknown Language HLS',
      title: '',
      url: 'https://cdn.example.com/hls/master.m3u8',
      headers: { Authorization: 'Bearer token' },
      referer: 'https://player.example.com/',
      behaviorHints: { notWebReady: false },
    },
    {
      name: 'Verified Multi-Audio Non-Hindi 720p',
      title: 'Dune 720p',
      languages: ['eng', 'spa'],
      url: 'https://cdn.example.com/dual-en-es-720.mp4',
    },
    {
      name: 'Verified Hindi + English 1080p',
      title: 'Dune 1080p',
      audioTracks: [
        { index: 0, language: 'eng', isDefault: true },
        { index: 1, language: 'hin', isDefault: false },
      ],
      url: 'https://cdn.example.com/hi-1080.mp4',
    },
    {
      name: 'Duplicate Hindi 1080p',
      title: 'Dune Hindi 1080p mirror',
      languages: ['hi'],
      url: 'https://cdn.example.com/hi-1080.mp4',
    },
    {
      name: 'External Player Verified Hindi',
      title: 'Dune Hindi Web',
      languages: ['hi-IN'],
      externalUrl: 'https://watch.example.com/dune-hi',
    },
  ];

  const output = filterAndRankStreams(input);
  assert.equal(output.length, 5);

  assert.equal(output[0].url, 'https://cdn.example.com/hi-1080.mp4');
  assert.deepEqual(output[0].languages, ['hi', 'en']);
  assert.equal(output[1].externalUrl, 'https://watch.example.com/dune-hi');
  assert.equal(output[2].url, 'https://cdn.example.com/dual-en-es-720.mp4');
  assert.equal(output[3].url, 'https://cdn.example.com/hls/master.m3u8');
  assert.equal(output[3].title, 'Unknown · Unknown');
  assert.deepEqual(output[3].headers, { Authorization: 'Bearer token' });
  assert.equal(output[3].referer, 'https://player.example.com/');
  assert.deepEqual(output[3].behaviorHints, {
    notWebReady: false,
    proxyHeaders: {
      request: {
        Authorization: 'Bearer token',
        Referer: 'https://player.example.com/',
      },
    },
  });
  assert.equal(output[4].url, 'https://cdn.example.com/en-1080.mp4');

  assert.equal(evaluateStreamItem({ url: 'not-a-url' }).reason, 'invalid_url');
  assert.equal(evaluateStreamItem({ title: 'No url' }).reason, 'unplayable_missing_source');
});

test('buildTorrentSources, parseStreamSeeders, and 0-seeder demotion prevent dead torrent playback failures', () => {
  const hash = 'a58e4de5c1db019b31a30bb73e226fd99e8af0a5';
  const sources = buildTorrentSources(hash, ['tracker:udp://custom.tracker:1337/announce']);
  assert.ok(sources.includes('tracker:udp://custom.tracker:1337/announce'));
  assert.ok(sources.includes('tracker:udp://tracker.opentrackr.org:1337/announce'));
  assert.ok(sources.includes(`dht:${hash}`));

  assert.equal(parseStreamSeeders({ title: 'Show S01E01 1080p\n👤 115 💾 2.34 GB' }), 115);
  assert.equal(parseStreamSeeders({ description: 'Seeders: 0' }), 0);
  assert.equal(parseStreamSeeders({ title: 'No peer count' }), null);

  // Dead 0-live-seeder torrent claiming Hindi/Spanish MUST rank below healthy 115-seeder torrent
  const ranked = filterAndRankStreams([
    {
      name: 'Torrentio 1080p',
      title: 'Stranger.Things.S01E01.Hindi.1080p.mkv\n👤 0 💾 2.5 GB',
      infoHash: hash,
      fileIdx: 0,
      _liveSeeders: 0,
    },
    {
      name: 'Torrentio 1080p',
      title: 'Stranger.Things.S01E01.1080p.BluRay.x264-SHORTBREHD\n👤 115 💾 2.34 GB',
      infoHash: '7f4f499d35e4ee8f8df1070be4ddad4883b0e62b',
      fileIdx: 0,
      _liveSeeders: 115,
    },
  ]);

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].infoHash, '7f4f499d35e4ee8f8df1070be4ddad4883b0e62b');
  assert.equal(ranked[1].infoHash, hash);
  assert.ok(ranked[0].sources.length >= 6);
  assert.ok(ranked[0].behaviorHints?.filename?.endsWith('.mkv'));

  // Same infoHash with fileIdx: undefined folds into concrete fileIdx: 0 while distinct fileIdx: 1 stays separate
  const dedupedPack = filterAndRankStreams([
    { name: 'Peerflix', title: 'Episode 1 1080p', infoHash: hash },
    { name: 'Torrentio Ep1', title: 'Episode 1 1080p', infoHash: hash, fileIdx: 0 },
    { name: 'Torrentio Ep2', title: 'Episode 2 1080p', infoHash: hash, fileIdx: 1 },
  ]);
  assert.equal(dedupedPack.length, 2);
  assert.deepEqual(
    dedupedPack.map((s) => s.fileIdx).sort((a, b) => a - b),
    [0, 1]
  );
});

test('resolveStreams verifies HLS container audio and torrent multi-file selection via mocked network probes', async () => {
  const hash = '2222333344445555666677778888999900001111';
  const torrentBytes = encodeBencode({
    info: {
      name: 'SeasonPack',
      files: [
        { length: 200, path: ['ReadMe.txt'] },
        { length: 2500000000, path: ['Show.S01E01.1080p.mkv'] },
      ],
    },
  });

  const mockFetch = async (url: string) => {
    if (url.includes(hash.toUpperCase())) {
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return torrentBytes;
        },
      };
    }
    if (url === 'https://cdn.example.com/movie/master.m3u8') {
      return {
        ok: true,
        status: 200,
        async text() {
          return [
            '#EXTM3U',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="eng",DEFAULT=YES',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Hindi",LANGUAGE="hin",DEFAULT=NO',
          ].join('\n');
        },
      };
    }
    if (url.startsWith('https://source.example.com')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            streams: [
              {
                name: 'Torrent Pack',
                title: 'Show S01E01 1080p',
                infoHash: hash,
                fileIdx: 0, // Points to ReadMe.txt — must auto-correct to index 1!
              },
              {
                name: 'HLS Stream',
                title: 'Show S01E01 1080p',
                url: 'https://cdn.example.com/movie/master.m3u8',
              },
            ],
          };
        },
      };
    }
    return { ok: true, status: 200, async json() { return { streams: [] }; } };
  };

  const result = await resolveStreams({
    type: 'series',
    id: 'tt4574334:1:1',
    sources: ['https://source.example.com'],
    timeoutMs: 100,
    maxRetries: 0,
    fetchImpl: mockFetch as unknown as typeof fetch,
  });

  assert.equal(result.streams.length, 2);
  // HLS stream was probed, found Hindi track #1, ranked first with languages: ['hi', 'en']
  assert.equal(result.streams[0].url, 'https://cdn.example.com/movie/master.m3u8');
  assert.deepEqual(result.streams[0].languages, ['hi', 'en']);
  assert.match(result.streams[0].title, /Track #1/);

  // Torrent pack had fileIdx: 0 pointing to ReadMe.txt -> corrected to fileIdx: 1 + populated trackers
  assert.equal(result.streams[1].infoHash, hash);
  assert.equal(result.streams[1].fileIdx, 1);
  assert.equal(result.streams[1].behaviorHints?.filename, 'Show.S01E01.1080p.mkv');
  assert.ok(Array.isArray(result.streams[1].sources) && result.streams[1].sources.length >= 6);
  assert.equal(result.diagnostics.providers[0].correctedFileIdxCount, 1);
  assert.equal(result.diagnostics.providers[0].verifiedFileIdxCount, 1);
  assert.equal(result.diagnostics.providers[0].verifiedHindiCount, 1);
});

test('resolveStreams returns fast via soft-deadline without waiting on hung providers', async () => {
  clearStreamCache();
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://hung.example.com')) {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          streams: [
            {
              name: 'Fast 1080p',
              title: 'Sample Movie 1080p',
              url: 'https://cdn.example.com/fast-1080.mp4',
              languages: ['hi'],
            },
          ],
        };
      },
    };
  };

  const started = Date.now();
  const res = await resolveStreams({
    type: 'movie',
    id: 'tt15239678',
    sources: ['https://hung.example.com', 'https://fast.example.com'],
    timeoutMs: 4000,
    softDeadlineMs: 120,
    softGraceMs: 80,
    verifyTorrents: false,
    probeMediaUrls: false,
    fetchImpl: mockFetch as unknown as typeof fetch,
  });
  const elapsed = Date.now() - started;

  assert.equal(res.streams.length, 1);
  assert.ok(elapsed < 1000, `Expected soft-deadline return <1000ms, got ${elapsed}ms`);
  assert.equal(res.diagnostics.providers[0].error, 'soft_deadline_timeout');
  assert.equal(res.diagnostics.providers[1].ok, true);
});

test('resolveStreams coalesces duplicate simultaneous requests and serves SWR cache on repeat calls', async () => {
  clearStreamCache();
  let fetchCount = 0;

  const mockFetch = async () => {
    fetchCount++;
    await new Promise((r) => setTimeout(r, 25));
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          streams: [
            {
              name: 'Cached Stream',
              title: 'Movie 1080p',
              url: 'https://cdn.example.com/movie-1080.mp4',
              languages: ['hin', 'eng'],
            },
          ],
        };
      },
    };
  };

  // Fire 5 simultaneous identical requests -> only 1 upstream fetch executes
  const parallel = await Promise.all(
    Array.from({ length: 5 }, () =>
      resolveStreams({
        type: 'movie',
        id: 'tt8178634',
        sources: ['https://fast.example.com'],
        useCache: true,
        verifyTorrents: false,
        probeMediaUrls: false,
        fetchImpl: mockFetch as unknown as typeof fetch,
      })
    )
  );

  assert.equal(fetchCount, 1);
  assert.equal(parallel[0].diagnostics.cacheStatus, 'MISS');
  assert.equal(parallel[0].diagnostics.coalesced, false);
  assert.equal(parallel[1].diagnostics.coalesced, true);

  // Subsequent warm call hits in-memory cache immediately with 0 extra fetches
  const warm = await resolveStreams({
    type: 'movie',
    id: 'tt8178634',
    sources: ['https://fast.example.com'],
    useCache: true,
    verifyTorrents: false,
    probeMediaUrls: false,
    fetchImpl: mockFetch as unknown as typeof fetch,
  });
  assert.equal(fetchCount, 1);
  assert.equal(warm.diagnostics.cacheStatus, 'HIT');
  assert.equal(warm.streams.length, 1);

  // Stale-while-revalidate window returns immediately and triggers 1 background refresh
  await new Promise((r) => setTimeout(r, 15));
  const stale = await resolveStreams({
    type: 'movie',
    id: 'tt8178634',
    sources: ['https://fast.example.com'],
    useCache: true,
    cacheTtlMs: 5,
    staleTtlMs: 5000,
    verifyTorrents: false,
    probeMediaUrls: false,
    fetchImpl: mockFetch as unknown as typeof fetch,
  });
  assert.equal(stale.diagnostics.cacheStatus, 'STALE');
  assert.equal(stale.streams.length, 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(fetchCount, 2);
});

test('api/manifest and api/stream handlers return proper status codes, strict Stremio JSON, and diagnostics', async () => {
  clearStreamCache();
  const manifestRes = createMockRes();
  await manifestHandler({ method: 'GET' }, manifestRes);
  assert.equal(manifestRes.getStatus(), 200);
  assert.equal(manifestRes.getHeaders().get('access-control-allow-origin'), '*');
  assert.deepEqual(manifestRes.getBody(), MANIFEST);

  const badIdRes = createMockRes();
  await streamHandler(
    { method: 'GET', query: { type: 'movie', id: 'bad-id' } },
    badIdRes
  );
  assert.equal(badIdRes.getStatus(), 400);
  assert.deepEqual((badIdRes.getBody() as { streams: unknown[] }).streams, []);

  const badMethodRes = createMockRes();
  await streamHandler({ method: 'POST', query: {} }, badMethodRes);
  assert.equal(badMethodRes.getStatus(), 405);

  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.STREAM_SOURCES;
  delete process.env.STREAM_SOURCES;

  globalThis.fetch = (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
  try {
    const failedRes = createMockRes();
    await streamHandler(
      { method: 'GET', query: { type: 'movie', id: 'tt15239678' } },
      failedRes
    );
    assert.equal(failedRes.getStatus(), 502);
    assert.equal(
      (failedRes.getBody() as { diagnostics: { allProvidersFailed: boolean } })
        .diagnostics.allProvidersFailed,
      true
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = (async (url: string) => {
    if (url.startsWith('https://pengu.uk/')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            streams: [
              {
                name: 'Pengu Direct',
                title: 'Dune Part Two 1080p',
                url: 'https://cdn.example.com/dune-unknown-1080.mp4',
              },
            ],
          };
        },
      };
    }
    if (url.startsWith('https://itorrents.org/')) {
      return { ok: false, status: 404 };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          streams: [
            {
              name: 'Peerflix Hindi',
              title: 'Dune Part Two 1080p',
              infoHash: '3df7451877a1b43a5380fda545c2a5900830b3a3',
              fileIdx: 0,
              languages: ['hin', 'eng'],
            },
          ],
        };
      },
    };
  }) as unknown as typeof fetch;

  try {
    const okRes = createMockRes();
    await streamHandler(
      { method: 'GET', query: { type: 'movie', id: 'tt15239678' } },
      okRes
    );
    assert.equal(okRes.getStatus(), 200);
    const body = okRes.getBody() as Record<string, unknown>;
    assert.deepEqual(Object.keys(body), ['streams']);
    assert.equal((body.streams as unknown[]).length, 2);

    const debugRes = createMockRes();
    await streamHandler(
      { method: 'GET', query: { type: 'movie', id: 'tt15239678', debug: '1' } },
      debugRes
    );
    assert.equal(debugRes.getStatus(), 200);
    const debugBody = debugRes.getBody() as {
      streams: unknown[];
      diagnostics: { providers: Array<{ verifiedHindiCount: number }> };
    };
    assert.equal(debugBody.streams.length, 2);
    assert.equal(debugBody.diagnostics.providers.length, 3);
    assert.equal(debugBody.diagnostics.providers[1].verifiedHindiCount, 1);

    // Regression guard: stale single-source STREAM_SOURCES="https://pengu.uk" preserves default ecosystem
    process.env.STREAM_SOURCES = 'https://pengu.uk';
    const partialEnvRes = createMockRes();
    await streamHandler(
      { method: 'GET', query: { type: 'movie', id: 'tt15239678', debug: '1', nocache: '1' } },
      partialEnvRes
    );
    assert.equal(partialEnvRes.getStatus(), 200);
    const partialBody = partialEnvRes.getBody() as {
      streams: unknown[];
      diagnostics: { providers: Array<{ provider: string }> };
    };
    assert.equal(partialBody.diagnostics.providers.length, 3);
    assert.equal(partialBody.streams.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv !== undefined) {
      process.env.STREAM_SOURCES = originalEnv;
    } else {
      delete process.env.STREAM_SOURCES;
    }
  }
});

test('Part H matrix: regional languages (tam/tel/kan/mal), hi+en+ta track selection, and magnet vs direct fallback', () => {
  // Regional ISO-639 normalization
  assert.equal(normalizeLanguageCode('tam'), 'ta');
  assert.equal(normalizeLanguageCode('Tamil'), 'ta');
  assert.equal(normalizeLanguageCode('tel'), 'te');
  assert.equal(normalizeLanguageCode('Telugu'), 'te');
  assert.equal(normalizeLanguageCode('kan'), 'kn');
  assert.equal(normalizeLanguageCode('Kannada'), 'kn');
  assert.equal(normalizeLanguageCode('mal'), 'ml');
  assert.equal(normalizeLanguageCode('Malayalam'), 'ml');

  // Hindi + English + Tamil -> verified Hindi selected over English & Tamil
  const hiEnTa = evaluateStreamItem({
    name: 'Torrentio 1080p',
    title: 'RRR 2022 1080p WEB-DL',
    infoHash: '1111111111111111111111111111111111111111',
    fileIdx: 0,
    audioTracks: [
      { index: 0, language: 'eng', label: 'English', isDefault: true },
      { index: 1, language: 'tam', label: 'Tamil', isDefault: false },
      { index: 2, language: 'hin', label: 'Hindi', isDefault: false },
    ],
    _liveSeeders: 42,
  });
  assert.equal(hiEnTa.accepted, true);
  assert.equal(hiEnTa.audioVerification, 'verified_hindi');
  assert.equal(hiEnTa.lang?.selectedTrack?.index, 2);
  assert.equal(hiEnTa.lang?.selectedTrack?.languageCode, 'hi');
  assert.deepEqual(hiEnTa.stream?.languages, ['hi', 'en', 'ta']);

  // Pure Tamil/Telugu/Kannada/Malayalam release (no Hindi) preserves verified original language
  const tamOnly = evaluateStreamItem({
    name: 'Peerflix 1080p',
    title: 'Jailer 2023 1080p',
    url: 'https://cdn.example.com/jailer-ta.mp4',
    languages: ['tam', 'tel'],
  });
  assert.equal(tamOnly.accepted, true);
  assert.equal(tamOnly.audioVerification, 'verified_non_hindi');
  assert.deepEqual(tamOnly.stream?.languages, ['ta', 'te']);
  assert.equal(tamOnly.lang?.selectedTrack?.languageCode, 'ta');

  // Movie without Hindi in filename and zero metadata -> retained as Unknown (never dropped)
  const unknownMovie = evaluateStreamItem({
    name: 'Pengu Direct',
    title: 'Inception (2010) 1080p',
    url: 'https://cdn.example.com/inception-1080.mp4',
    behaviorHints: { filename: 'Inception.2010.1080p.mkv' },
  });
  assert.equal(unknownMovie.accepted, true);
  assert.equal(unknownMovie.audioVerification, 'unverified');
  assert.equal(unknownMovie.lang?.label, 'Unknown');
  assert.equal(unknownMovie.lang?.selectedTrack, null);
  assert.equal(unknownMovie.stream?.languages, undefined);

  // Dead 0-seeder vs healthy magnet vs direct HTTP fallback ordering
  const rankedFallback = filterAndRankStreams([
    {
      name: 'Dead Magnet',
      title: 'Movie Hindi 1080p',
      infoHash: '2222222222222222222222222222222222222222',
      fileIdx: 0,
      languages: ['hi'],
      _liveSeeders: 0,
    },
    {
      name: 'Healthy Magnet',
      title: 'Movie Unknown 1080p',
      infoHash: '3333333333333333333333333333333333333333',
      fileIdx: 0,
      _liveSeeders: 85,
    },
    {
      name: 'Healthy Direct MP4',
      title: 'Movie Unknown 1080p',
      url: 'https://cdn.example.com/movie-1080.mp4',
    },
  ]);
  assert.equal(rankedFallback.length, 3);
  assert.equal(rankedFallback[2].infoHash, '2222222222222222222222222222222222222222');
});

test('Part H series matrix: matches S1E1, 1x01, Season 1 Episode 01, nested folders, and rejects missing episodes', () => {
  // S1E1 and 1x01
  const s1e1 = verifyTorrentFileSelection(
    [
      { index: 0, path: 'Show.S1E2.720p.mkv', length: 900000000 },
      { index: 1, path: 'Show.S1E1.1080p.mkv', length: 1400000000 },
    ],
    null,
    { type: 'series', id: 'tt4574334:1:1' }
  );
  assert.equal(s1e1.verified, true);
  assert.equal(s1e1.fileIdx, 1);

  const oneX = verifyTorrentFileSelection(
    [
      { index: 0, path: 'Mirzapur.1x02.mkv', length: 800000000 },
      { index: 1, path: 'Mirzapur.1x01.mkv', length: 850000000 },
    ],
    0,
    { type: 'series', id: 'tt6473300:1:1' }
  );
  assert.equal(oneX.verified, true);
  assert.equal(oneX.corrected, true);
  assert.equal(oneX.fileIdx, 1);

  // "Season 1 Episode 01" inline and nested "Season 01/Disc 1/01 - Pilot.mkv"
  const inlineSeasonEp = verifyTorrentFileSelection(
    [
      { index: 0, path: 'Season 1 Episode 02.mkv', length: 700000000 },
      { index: 1, path: 'Season 1 Episode 01.mkv', length: 750000000 },
    ],
    null,
    { type: 'series', id: 'tt6473300:1:1' }
  );
  assert.equal(inlineSeasonEp.verified, true);
  assert.equal(inlineSeasonEp.fileIdx, 1);

  const nestedDiscPack = verifyTorrentFileSelection(
    [
      { index: 0, path: 'Season 01/Disc 1/01 - Pilot.mkv', length: 1100000000 },
      { index: 1, path: 'Season 01/Disc 1/02 - Second.mkv', length: 1200000000 },
    ],
    1,
    { type: 'series', id: 'tt6473300:1:1' }
  );
  assert.equal(nestedDiscPack.verified, true);
  assert.equal(nestedDiscPack.corrected, true);
  assert.equal(nestedDiscPack.fileIdx, 0);

  // Missing episode inside multi-episode or explicit-episode torrent MUST reject cleanly (never play wrong episode)
  const missingFromPack = verifyTorrentFileSelection(
    [
      { index: 0, path: 'Show.S01E01.1080p.mkv', length: 1000000000 },
      { index: 1, path: 'Show.S01E02.1080p.mkv', length: 1000000000 },
    ],
    0,
    { type: 'series', id: 'tt4574334:1:9' }
  );
  assert.equal(missingFromPack.verified, false);
  assert.equal(missingFromPack.reason, 'requested_episode_not_found');

  const wrongSingleEpEval = evaluateStreamItem(
    {
      name: 'Torrentio Ep',
      title: 'Mirzapur S01E03 1080p Hindi',
      infoHash: '4444444444444444444444444444444444444444',
      fileIdx: 0,
      torrentFiles: [{ index: 0, path: 'Mirzapur.S01E03.1080p.mkv', length: 1200000000 }],
    },
    { type: 'series', id: 'tt6473300:1:1' }
  );
  assert.equal(wrongSingleEpEval.accepted, false);
  assert.equal(wrongSingleEpEval.reason, 'requested_episode_not_found');

  // Series episode with Hindi + English verified tracks selects Hindi
  const epMultiAudio = evaluateStreamItem(
    {
      name: 'Peerflix Series',
      title: 'Stranger Things S01E01 1080p',
      infoHash: '5555555555555555555555555555555555555555',
      fileIdx: 0,
      torrentFiles: [
        { index: 0, path: 'Season 01/Stranger.Things.S01E01.1080p.mkv', length: 1500000000 },
        { index: 1, path: 'Season 01/Stranger.Things.S01E02.1080p.mkv', length: 1500000000 },
      ],
      audioTracks: [
        { index: 0, language: 'eng', isDefault: true },
        { index: 1, language: 'hin', isDefault: false },
      ],
    },
    { type: 'series', id: 'tt4574334:1:1' }
  );
  assert.equal(epMultiAudio.accepted, true);
  assert.equal(epMultiAudio.selectedFileIdx, 0);
  assert.equal(epMultiAudio.audioVerification, 'verified_hindi');
  assert.deepEqual(epMultiAudio.stream?.languages, ['hi', 'en']);
});


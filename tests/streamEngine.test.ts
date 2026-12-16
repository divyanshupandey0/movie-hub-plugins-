import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STREAM_SOURCES,
  MANIFEST,
  analyzeAudioLanguage,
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

test('parseConfiguredSources extracts valid unique HTTP(S) URLs and falls back to defaults', () => {
  const parsed = parseConfiguredSources(
    'https://one.example.com/, http://two.example.com , ftp://bad.example.com, https://one.example.com'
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
  assert.equal(normalizeLanguageCode('Hindi'), 'hi');
  assert.equal(normalizeLanguageCode('हिंदी'), 'hi');
  assert.equal(normalizeLanguageCode('हिन्दी'), 'hi');
  assert.equal(normalizeLanguageCode('eng'), 'en');
  assert.equal(normalizeLanguageCode('English'), 'en');
  assert.equal(normalizeLanguageCode('tel'), 'te');
  assert.equal(normalizeLanguageCode(''), 'und');
  assert.equal(normalizeLanguageCode(null), 'und');
});

test('extractAudioTracks and selectPreferredAudioTrack prefer verified Hindi and fall back gracefully', () => {
  // Multi-audio container where English is track 0 (default) and Hindi (hin) is track 1
  const multiTracks = extractAudioTracks({
    audioTracks: [
      { index: 0, language: 'eng', label: 'English DDP 5.1', isDefault: true },
      { index: 1, language: 'hin', label: 'Hindi DDP 5.1', isDefault: false },
    ],
  });
  assert.equal(multiTracks.length, 2);
  const hindiSelection = selectPreferredAudioTrack(multiTracks);
  assert.equal(hindiSelection.reason, 'verified_hindi_track');
  assert.equal(hindiSelection.selectedTrack?.index, 1);
  assert.equal(hindiSelection.selectedTrack?.languageCode, 'hi');

  // English-only / non-Hindi container falls back to default/original audio
  const enOnlyTracks = extractAudioTracks({
    audioTracks: [
      { index: 0, language: 'tel', label: 'Telugu', isDefault: false },
      { index: 1, language: 'eng', label: 'English', isDefault: true },
    ],
  });
  const fallbackSelection = selectPreferredAudioTrack(enOnlyTracks);
  assert.equal(fallbackSelection.reason, 'fallback_default_audio');
  assert.equal(fallbackSelection.selectedTrack?.index, 1);
  assert.equal(fallbackSelection.selectedTrack?.languageCode, 'en');

  // Never fabricates tracks from filename
  const noTracks = extractAudioTracks({
    title: 'Oppenheimer.2023.1080p',
    behaviorHints: { filename: 'Oppenheimer.Hindi.DDP.5.1.Dual.Audio.mkv' },
  });
  assert.deepEqual(noTracks, []);
  assert.equal(selectPreferredAudioTrack(noTracks).selectedTrack, null);
});

test('analyzeAudioLanguage never claims Hindi or Multi-Audio from filename or flag emoji alone', () => {
  // 1. Verified Hindi single audio
  const verifiedHindi = analyzeAudioLanguage({
    title: 'Dune Part Two 1080p',
    languages: ['hin'],
  });
  assert.equal(verifiedHindi.verified, true);
  assert.equal(verifiedHindi.priority, 4);
  assert.equal(verifiedHindi.label, 'Hindi (Verified)');
  assert.deepEqual(verifiedHindi.languageCodes, ['hi']);

  // 2. Verified Hindi + English Multi-Audio
  const verifiedMulti = analyzeAudioLanguage({
    title: 'Dune Part Two 1080p',
    audioTracks: [
      { index: 0, language: 'en', isDefault: true },
      { index: 1, language: 'hi-IN', isDefault: false },
    ],
  });
  assert.equal(verifiedMulti.verified, true);
  assert.equal(verifiedMulti.priority, 4);
  assert.equal(verifiedMulti.label, 'Hindi · Multi-Audio (Verified)');
  assert.equal(verifiedMulti.selectedTrack?.index, 1);

  // 3. Filename-only Hindi claim MUST NOT be treated as verified Hindi or Multi-Audio
  const filenameOnly = analyzeAudioLanguage({
    title: 'Dune.Part.Two.2024.1080p.WEB-DL',
    behaviorHints: {
      filename: 'Dune.Part.Two.Hindi.DDP.Dual.Audio.1080p.mkv',
    },
  });
  assert.equal(filenameOnly.verified, false);
  assert.equal(filenameOnly.priority, 1);
  assert.equal(filenameOnly.label, 'Unknown');
  assert.deepEqual(filenameOnly.tracks, []);

  // 4. India flag emoji + "Dual Audio" without Hindi metadata (e.g. RRR / Oppenheimer torrentio entries)
  const flagDecoy = analyzeAudioLanguage({
    title: 'Oppenheimer.2023.1080p.DUAL.DTS.HD.MA.5.1 \n🇮🇳',
  });
  assert.equal(flagDecoy.verified, false);
  assert.equal(flagDecoy.label, 'Unknown');

  // 5. Title explicitly mentions Hindi without structured tracks -> clearly marked unverified
  const titleHintOnly = analyzeAudioLanguage({ title: 'Movie [hi] 1080p' });
  assert.equal(titleHintOnly.verified, false);
  assert.equal(titleHintOnly.priority, 2);
  assert.equal(titleHintOnly.label, 'Unknown (Title mentions Hindi — unverified)');

  // 6. Verified English-only file despite "Hindi" in filename -> EN, fallback to English
  const mismatchedFilename = analyzeAudioLanguage({
    title: 'Movie 1080p',
    languages: ['eng'],
    behaviorHints: { filename: 'Movie.2024.Hindi.Dual.Audio.1080p.mkv' },
  });
  assert.equal(mismatchedFilename.verified, true);
  assert.equal(mismatchedFilename.priority, 0);
  assert.equal(mismatchedFilename.label, 'EN');
  assert.equal(mismatchedFilename.selectedTrack?.languageCode, 'en');
  assert.equal(mismatchedFilename.selectionReason, 'fallback_default_audio');
});

test('normalizeFileIdx handles zero, positive ints, numeric strings, and invalid values cleanly', () => {
  assert.equal(normalizeFileIdx(0), 0);
  assert.equal(normalizeFileIdx(33), 33);
  assert.equal(normalizeFileIdx('12'), 12);
  assert.equal(normalizeFileIdx(-1), null);
  assert.equal(normalizeFileIdx('abc'), null);
  assert.equal(normalizeFileIdx(undefined), null);
  assert.equal(normalizeFileIdx(null), null);

  // Two episodes from the same multi-file season pack infoHash with different fileIdx must NOT collapse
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

  // Invalid negative fileIdx must not be emitted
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

  // Ranking: Verified Hindi direct URL > Verified Hindi externalUrl > Verified Non-Hindi Multi-Audio > Unknown > Verified English
  assert.equal(output[0].url, 'https://cdn.example.com/hi-1080.mp4');
  assert.deepEqual(output[0].languages, ['en', 'hi']);
  assert.equal(output[1].externalUrl, 'https://watch.example.com/dune-hi');
  assert.equal(output[2].url, 'https://cdn.example.com/dual-en-es-720.mp4');
  assert.equal(output[3].url, 'https://cdn.example.com/hls/master.m3u8');
  assert.equal(output[3].title, 'Unknown · Unknown');
  assert.deepEqual(output[3].headers, { Authorization: 'Bearer token' });
  assert.equal(output[3].referer, 'https://player.example.com/');
  assert.deepEqual(output[3].behaviorHints, { notWebReady: false });
  assert.equal(output[4].url, 'https://cdn.example.com/en-1080.mp4');

  assert.equal(evaluateStreamItem({ url: 'not-a-url' }).reason, 'invalid_url');
  assert.equal(evaluateStreamItem({ title: 'No url' }).reason, 'unplayable_missing_source');
});

test('resolveStreams reports detected audio tracks, language codes, selected track, and selected fileIdx in diagnostics', async () => {
  let retryAttempt = 0;

  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://slow.example.com')) {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }
    if (url.startsWith('https://flaky.example.com')) {
      retryAttempt++;
      if (retryAttempt === 1) {
        return { ok: false, status: 502 };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            streams: [
              {
                name: 'Flaky Recovered',
                title: 'Show S01E01 1080p',
                infoHash: '1111222233334444555566667777888899990000',
                fileIdx: 4,
                audioTracks: [
                  { index: 0, language: 'eng', label: 'English', isDefault: true },
                  { index: 1, language: 'hin', label: 'Hindi', isDefault: false },
                ],
                behaviorHints: { filename: 'Show.S01E01.1080p.mkv' },
              },
            ],
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { streams: [] };
      },
    };
  };

  const result = await resolveStreams({
    type: 'series',
    id: 'tt4574334:1:1',
    sources: [
      'https://empty.example.com',
      'https://flaky.example.com',
      'https://slow.example.com',
    ],
    timeoutMs: 30,
    maxRetries: 1,
    retryDelayMs: 0,
    fetchImpl: mockFetch as unknown as typeof fetch,
  });

  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].fileIdx, 4);
  assert.equal(result.diagnostics.rawTotal, 1);
  assert.equal(result.diagnostics.acceptedTotal, 1);
  assert.equal(result.diagnostics.allProvidersFailed, false);
  assert.equal(result.diagnostics.providers.length, 3);
  assert.equal(result.diagnostics.providers[0].rawCount, 0);
  assert.equal(result.diagnostics.providers[1].attempts, 2);
  assert.equal(result.diagnostics.providers[1].ok, true);
  assert.equal(result.diagnostics.providers[1].verifiedHindiCount, 1);
  assert.equal(result.diagnostics.providers[1].audioSample[0].selectedFileIdx, 4);
  assert.deepEqual(result.diagnostics.providers[1].audioSample[0].detectedLanguageCodes, [
    'en',
    'hi',
  ]);
  assert.equal(result.diagnostics.providers[1].audioSample[0].selectedAudioTrack.index, 1);
  assert.equal(
    result.diagnostics.providers[1].audioSample[0].selectionReason,
    'verified_hindi_track'
  );
  assert.equal(result.diagnostics.providers[2].error, 'timeout');
});

test('api/manifest and api/stream handlers return proper status codes, strict Stremio JSON, and diagnostics', async () => {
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

  // Case 1: All providers fail -> 502 diagnostic error instead of silent 200 empty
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

  // Case 2: Valid providers return strict { streams } by default, and diagnostics with ?debug=1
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
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv !== undefined) {
      process.env.STREAM_SOURCES = originalEnv;
    } else {
      delete process.env.STREAM_SOURCES;
    }
  }
});

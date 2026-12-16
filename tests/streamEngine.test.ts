import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STREAM_SOURCES,
  MANIFEST,
  analyzeAudioLanguage,
  filterAndRankStreams,
  parseConfiguredSources,
  parseResolution,
  parseStreamRequest,
  resolveStreams,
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

test('parseStreamRequest validates movie and series IMDb IDs', () => {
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
  assert.equal(parseStreamRequest({ type: 'anime', id: 'tt15239678' }).valid, false);
  assert.equal(parseStreamRequest({ type: 'movie', id: 'kitsu:123' }).valid, false);
});

test('parseConfiguredSources extracts valid unique HTTP(S) URLs and falls back to defaults', () => {
  const parsed = parseConfiguredSources(
    'https://one.example.com/, http://two.example.com , ftp://bad.example.com, https://one.example.com'
  );
  assert.deepEqual(parsed, ['https://one.example.com', 'http://two.example.com']);

  assert.deepEqual(parseConfiguredSources(undefined), [
    'https://pengu.uk',
    'https://torrentio.strem.fun',
    'https://peerflix.mov',
  ]);
  assert.deepEqual(parseConfiguredSources('   '), [...DEFAULT_STREAM_SOURCES]);
});

test('analyzeAudioLanguage prioritizes Hindi over Dual/Multi-Audio and drops others', () => {
  assert.equal(analyzeAudioLanguage({ title: 'Movie [hi] 1080p' }).priority, 2);
  assert.equal(analyzeAudioLanguage({ title: 'Movie Hindi 720p' }).priority, 2);
  assert.equal(analyzeAudioLanguage({ title: 'Movie Dual Audio 1080p' }).priority, 1);
  assert.equal(analyzeAudioLanguage({ title: 'Movie English 1080p' }).matched, false);
});

test('parseResolution enforces 1080p cap', () => {
  assert.deepEqual(parseResolution({ title: 'Movie 2160p 4K Hindi' }), {
    height: 2160,
    label: '2160p',
    allowed: false,
  });
  assert.deepEqual(parseResolution({ title: 'Movie 1080p Hindi' }), {
    height: 1080,
    label: '1080p',
    allowed: true,
  });
});

test('filterAndRankStreams filters, ranks, and deduplicates by URL', () => {
  const input = [
    {
      name: 'Source 4K',
      title: 'Dune 2160p Hindi',
      url: 'https://cdn.example.com/4k.mp4',
    },
    {
      name: 'Source Dual 1080p',
      title: 'Dune Dual Audio 1080p',
      url: 'https://cdn.example.com/dual-1080.mp4',
    },
    {
      name: 'Source Hindi 720p',
      title: 'Dune [hi] 720p',
      url: 'https://cdn.example.com/hi-720.mp4',
    },
    {
      name: 'Source Hindi 1080p',
      title: 'Dune Hindi 1080p',
      url: 'https://cdn.example.com/hi-1080.mp4',
    },
    {
      name: 'Duplicate Hindi 1080p',
      title: 'Dune [hi] 1080p mirror',
      url: 'https://cdn.example.com/hi-1080.mp4',
    },
    {
      name: 'English Only',
      title: 'Dune 1080p English',
      url: 'https://cdn.example.com/en-1080.mp4',
    },
  ];

  const output = filterAndRankStreams(input);
  assert.equal(output.length, 3);
  assert.deepEqual(
    output.map((s) => s.url),
    [
      'https://cdn.example.com/hi-1080.mp4',
      'https://cdn.example.com/hi-720.mp4',
      'https://cdn.example.com/dual-1080.mp4',
    ]
  );
});

test('resolveStreams handles concurrent sources, errors, and timeouts gracefully', async () => {
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://slow.example.com')) {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }
    if (url.startsWith('https://broken.example.com')) {
      return { ok: false, status: 502 };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          streams: [
            {
              name: 'Good Source',
              title: 'Show S01E01 [hi] 1080p',
              url: 'https://media.example.com/ep1-hi-1080.mp4',
            },
            {
              name: '4K Dropped',
              title: 'Show S01E01 Hindi 2160p',
              url: 'https://media.example.com/ep1-hi-2160.mp4',
            },
          ],
        };
      },
    };
  };

  const result = await resolveStreams({
    type: 'series',
    id: 'tt4574334:1:1',
    sources: [
      'https://good.example.com',
      'https://broken.example.com',
      'https://slow.example.com',
    ],
    timeoutMs: 30,
    fetchImpl: mockFetch as unknown as typeof fetch,
  });

  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].url, 'https://media.example.com/ep1-hi-1080.mp4');
});

test('api/manifest and api/stream handlers set CORS and query default fallback sources concurrently', async () => {
  const manifestRes = createMockRes();
  await manifestHandler({ method: 'GET' }, manifestRes);
  assert.equal(manifestRes.getStatus(), 200);
  assert.equal(manifestRes.getHeaders().get('access-control-allow-origin'), '*');
  assert.deepEqual(manifestRes.getBody(), MANIFEST);

  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.STREAM_SOURCES;
  const requestedUrls: string[] = [];

  delete process.env.STREAM_SOURCES;
  globalThis.fetch = (async (url: string) => {
    requestedUrls.push(url);
    if (url.startsWith('https://pengu.uk/')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            streams: [
              {
                name: 'Pengu 1080p',
                title: 'Dune Part Two [hi] 1080p',
                url: 'https://cdn.example.com/dune-hi-1080.mp4',
              },
            ],
          };
        },
      };
    }
    if (url.startsWith('https://torrentio.strem.fun/')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            streams: [
              {
                name: 'Torrentio Duplicate',
                title: 'Dune Part Two Hindi 1080p',
                url: 'https://cdn.example.com/dune-hi-1080.mp4',
              },
              {
                name: 'Torrentio 4K',
                title: 'Dune Part Two Hindi 2160p',
                url: 'https://cdn.example.com/dune-hi-2160.mp4',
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
              name: 'Peerflix 720p',
              title: 'Dune Part Two Dual Audio 720p',
              url: 'https://cdn.example.com/dune-dual-720.mp4',
            },
          ],
        };
      },
    };
  }) as unknown as typeof fetch;

  try {
    const streamRes = createMockRes();
    await streamHandler(
      { method: 'GET', query: { type: 'movie', id: 'tt15239678' } },
      streamRes
    );
    assert.equal(streamRes.getStatus(), 200);
    assert.equal(streamRes.getHeaders().get('access-control-allow-origin'), '*');
    assert.deepEqual(requestedUrls.sort(), [
      'https://peerflix.mov/stream/movie/tt15239678.json',
      'https://pengu.uk/stream/movie/tt15239678.json',
      'https://torrentio.strem.fun/stream/movie/tt15239678.json',
    ]);
    const body = streamRes.getBody() as { streams: Array<{ url: string }> };
    assert.deepEqual(
      body.streams.map((s) => s.url),
      [
        'https://cdn.example.com/dune-hi-1080.mp4',
        'https://cdn.example.com/dune-dual-720.mp4',
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv !== undefined) {
      process.env.STREAM_SOURCES = originalEnv;
    } else {
      delete process.env.STREAM_SOURCES;
    }
  }
});

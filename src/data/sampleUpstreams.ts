export interface RawUpstreamStream {
  id: string;
  source: string;
  name: string;
  title: string;
  url?: string;
  infoHash?: string;
  fileIdx?: number;
  languages?: string[];
  audioTracks?: Array<{
    index?: number;
    language?: string;
    label?: string;
    isDefault?: boolean;
  }>;
  behaviorHints?: {
    filename?: string;
    notWebReady?: boolean;
  };
}

export const SAMPLE_UPSTREAM_STREAMS: RawUpstreamStream[] = [
  {
    id: 's1',
    source: 'Upstream Alpha',
    name: 'Alpha · 2160p 4K',
    title: 'Dune.Part.Two.2024.2160p.WEB-DL.mkv',
    url: 'https://cdn-alpha.example.net/streams/dune2-2160p-hindi.mp4',
    languages: ['hin'],
  },
  {
    id: 's2',
    source: 'Peerflix · Verified Tracks',
    name: 'Peerflix · 1080p',
    title: 'Dune Part Two (2024) 1080p WEB-DL',
    infoHash: '3df7451877a1b43a5380fda545c2a5900830b3a3',
    fileIdx: 2,
    audioTracks: [
      { index: 0, language: 'eng', label: 'English DDP 5.1', isDefault: true },
      { index: 1, language: 'hin', label: 'Hindi DDP 5.1', isDefault: false },
    ],
  },
  {
    id: 's3',
    source: 'Torrentio · Filename Only',
    name: 'Torrentio · 1080p',
    title: 'Dune.Part.Two.2024.1080p.WEB-DL.x264',
    infoHash: '9ab1234567890abcdef1234567890abcdef12345',
    fileIdx: 0,
    behaviorHints: {
      filename: 'Dune.Part.Two.2024.Hindi.DDP.5.1.1080p.mkv',
    },
  },
  {
    id: 's4',
    source: 'Upstream Beta · Mirror',
    name: 'Beta · 1080p Mirror',
    title: 'Dune Part Two (2024) 1080p Hindi',
    url: 'https://cdn-beta.example.net/streams/dune2-1080p-hi.mp4',
    languages: ['hi-IN'],
  },
  {
    id: 's5',
    source: 'Upstream Beta · Duplicate',
    name: 'Beta · 1080p Duplicate',
    title: 'Dune Part Two (2024) 1080p Mirror',
    url: 'https://cdn-beta.example.net/streams/dune2-1080p-hi.mp4',
    languages: ['hi'],
  },
  {
    id: 's6',
    source: 'Torrentio · Flag Decoy',
    name: 'Torrentio · 1080p',
    title: 'Oppenheimer.2023.1080p.DUAL.DTS.HD.MA.5.1 🇮🇳',
    url: 'https://cdn-gamma.example.net/streams/oppenheimer-en-only.mp4',
    languages: ['eng'],
  },
];

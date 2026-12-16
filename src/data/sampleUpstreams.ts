export interface RawUpstreamStream {
  id: string;
  source: string;
  name: string;
  title: string;
  url: string;
}

export const SAMPLE_UPSTREAM_STREAMS: RawUpstreamStream[] = [
  {
    id: 's1',
    source: 'Upstream Alpha',
    name: 'Alpha · 2160p 4K',
    title: 'Dune.Part.Two.2024.2160p.WEB-DL.Hindi.DDP5.1.mkv',
    url: 'https://cdn-alpha.example.net/streams/dune2-2160p-hindi.mp4',
  },
  {
    id: 's2',
    source: 'Upstream Alpha',
    name: 'Alpha · 1080p',
    title: 'Dune Part Two (2024) [hi] 1080p WEB-DL H.264',
    url: 'https://cdn-alpha.example.net/streams/dune2-1080p-hi.mp4',
  },
  {
    id: 's3',
    source: 'Upstream Beta',
    name: 'Beta · 1080p',
    title: 'Dune.Part.Two.2024.1080p.Hindi.AAC.mp4',
    url: 'https://cdn-alpha.example.net/streams/dune2-1080p-hi.mp4',
  },
  {
    id: 's4',
    source: 'Upstream Beta',
    name: 'Beta · 720p',
    title: 'Dune Part Two (2024) Dual Audio [Hindi + English] 720p',
    url: 'https://cdn-beta.example.net/streams/dune2-720p-dual.mp4',
  },
  {
    id: 's5',
    source: 'Upstream Gamma',
    name: 'Gamma · 1080p',
    title: 'Dune.Part.Two.2024.1080p.English.WEB-DL.x264',
    url: 'https://cdn-gamma.example.net/streams/dune2-1080p-en.mp4',
  },
  {
    id: 's6',
    source: 'Upstream Gamma',
    name: 'Gamma · 480p',
    title: 'Dune Part Two (2024) Multi-Audio 480p x264',
    url: 'https://cdn-gamma.example.net/streams/dune2-480p-multi.mp4',
  },
];

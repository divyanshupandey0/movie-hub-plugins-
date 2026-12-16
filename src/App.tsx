/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useMemo } from 'react';
import { TopBar } from './components/TopBar';
import { ManifestInspector } from './components/ManifestInspector';
import { StreamTester } from './components/StreamTester';
import { FilterSimulator } from './components/FilterSimulator';
import { DeployGuide } from './components/DeployGuide';

export default function App() {
  const { manifestUrl, stremioInstallUrl } = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost:3000';
    const fullManifest = `${origin}/manifest.json`;
    const hostWithoutProtocol = fullManifest.replace(/^https?:\/\//, '');
    return {
      manifestUrl: fullManifest,
      stremioInstallUrl: `stremio://${hostWithoutProtocol}`,
    };
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar stremioInstallUrl={stremioInstallUrl} />
      <main>
        <ManifestInspector
          manifestUrl={manifestUrl}
          stremioInstallUrl={stremioInstallUrl}
        />
        <StreamTester />
        <FilterSimulator />
        <DeployGuide />
      </main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-6 text-xs text-slate-500">
          <span>Movie Hub Hindi · com.moviehub.hindi.custom</span>
          <span>Node.js ESM · Vercel Serverless Ready</span>
        </div>
      </footer>
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  evaluateStreamItem,
  filterAndRankStreams,
} from '../../api/_lib/streamEngine.js';
import {
  SAMPLE_UPSTREAM_STREAMS,
  type RawUpstreamStream,
} from '../data/sampleUpstreams';

export function FilterSimulator() {
  const [items, setItems] = useState<RawUpstreamStream[]>(SAMPLE_UPSTREAM_STREAMS);
  const [disabledIds, setDisabledIds] = useState<Set<string>>(new Set());

  const activeInputs = useMemo(
    () => items.filter((item) => !disabledIds.has(item.id)),
    [items, disabledIds]
  );

  const outputStreams = useMemo(
    () => filterAndRankStreams(activeInputs),
    [activeInputs]
  );

  const evaluations = useMemo(() => {
    const seenKeys = new Set<string>();
    return activeInputs.map((item) => {
      const result = evaluateStreamItem(item);
      if (!result.accepted || !result.dedupKey || !result.lang || !result.resInfo) {
        const droppedReason =
          result.reason === 'resolution_above_1080p'
            ? `Dropped: ${result.resInfo?.label || 'Above 1080p'} exceeds 1080p ceiling`
            : `Dropped: ${result.reason || 'invalid stream'}`;
        return { item, passed: false, decision: droppedReason, trackNote: null };
      }

      if (seenKeys.has(result.dedupKey)) {
        return {
          item,
          passed: false,
          decision: 'Deduplicated: duplicate stream key',
          trackNote: null,
        };
      }

      seenKeys.add(result.dedupKey);
      const trackNote = result.lang.selectedTrack
        ? `Selected track #${result.lang.selectedTrack.index} (${result.lang.selectedTrack.languageCode})`
        : item.behaviorHints?.filename
          ? 'Filename ignored (no structured audio tracks)'
          : 'No structured audio metadata';

      const fileIdxNote =
        result.selectedFileIdx !== null && result.selectedFileIdx !== undefined
          ? ` · fileIdx=${result.selectedFileIdx}`
          : '';

      return {
        item,
        passed: true,
        decision: `Included: ${result.lang.label} · ${result.resInfo.label}`,
        trackNote: `${trackNote}${fileIdxNote}`,
      };
    });
  }, [activeInputs]);

  function toggleItem(id: string) {
    setDisabledIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function resetItems() {
    setItems(SAMPLE_UPSTREAM_STREAMS);
    setDisabledIds(new Set());
  }

  return (
    <section
      id="filter-pipeline"
      className="border-t border-slate-200 bg-white"
    >
      <div className="mx-auto max-w-6xl px-6 py-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Verified Hindi &amp; 1080p Filter Pipeline
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Interactive verification of{' '}
              <code className="font-mono text-xs text-slate-900">
                filterAndRankStreams()
              </code>{' '}
              auto-selecting verified <code className="font-mono text-xs">hi/hin</code>{' '}
              tracks, ignoring filename-only Hindi claims, validating{' '}
              <code className="font-mono text-xs">fileIdx</code>, and enforcing 1080p max.
            </p>
          </div>
          <button
            type="button"
            onClick={resetItems}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            Reset Sample Batch
          </button>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-7 overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Include
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Upstream Stream
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Pipeline Verdict
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((item) => {
                  const enabled = !disabledIds.has(item.id);
                  const evalRow = evaluations.find((e) => e.item.id === item.id);
                  return (
                    <tr
                      key={item.id}
                      className={enabled ? 'bg-white' : 'bg-slate-50 opacity-60'}
                    >
                      <td className="px-4 py-3 align-top">
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={() => toggleItem(item.id)}
                          aria-label={`Toggle stream ${item.title}`}
                          className="h-4 w-4 rounded border-slate-300 text-orange-700 focus:ring-orange-700"
                        />
                      </td>
                      <td className="px-4 py-3 align-top">
                        <p className="font-medium text-slate-900">{item.title}</p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {item.source} · {item.name}
                        </p>
                      </td>
                      <td className="px-4 py-3 align-top">
                        {!enabled ? (
                          <span className="text-slate-500">Excluded by toggle</span>
                        ) : evalRow?.passed ? (
                          <div>
                            <span className="font-medium text-emerald-700">
                              {evalRow.decision}
                            </span>
                            {evalRow.trackNote && (
                              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                                {evalRow.trackNote}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="font-medium text-amber-700">
                            {evalRow?.decision}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50 p-5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Ranked Stremio Output
              </h3>
              <span
                data-testid="filtered-count"
                className="font-mono text-xs font-semibold text-slate-700 tabular-nums"
              >
                {outputStreams.length} / {activeInputs.length} kept
              </span>
            </div>
            <pre
              data-testid="filtered-output-json"
              className="mt-3 max-h-80 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-slate-800"
            >
              {JSON.stringify({ streams: outputStreams }, null, 2)}
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}

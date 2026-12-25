import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, RefreshCw, X } from 'lucide-react';
import {
  fetchAdminIndexImageBlob,
  getPendingPhotos,
  resetEventIndex,
  savePhotoEmbeddings,
  syncEventFolder,
} from '../lib/api';
import {
  detectFacesWithEmbeddings,
  loadFaceModels,
  loadImageFromBlob,
} from '../lib/faceEngine';
import type { AdminEvent, EmbeddingSavePayload } from '../types';

interface IndexingDrawerProps {
  event: AdminEvent;
  onEventUpdated: (event: AdminEvent) => void;
  onClose: () => void;
}

const SAVE_BATCH_SIZE = 10;

export function IndexingDrawer({ event, onEventUpdated, onClose }: IndexingDrawerProps) {
  const [liveEvent, setLiveEvent] = useState<AdminEvent>(event);
  const [phase, setPhase] = useState<
    'idle' | 'syncing' | 'loading-models' | 'indexing' | 'paused' | 'done' | 'error'
  >('idle');
  const [currentFile, setCurrentFile] = useState<string>('');
  const [sessionProcessed, setSessionProcessed] = useState(0);
  const [sessionTotal, setSessionTotal] = useState(0);
  const [sessionFaces, setSessionFaces] = useState(0);
  const [sessionFailed, setSessionFailed] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pauseRequestedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pauseRequestedRef.current = true;
    };
  }, []);

  const updateEvent = useCallback(
    (next: AdminEvent) => {
      setLiveEvent(next);
      onEventUpdated(next);
    },
    [onEventUpdated],
  );

  const runIndexing = async (options: { syncFirst: boolean; retryFailed?: boolean }) => {
    pauseRequestedRef.current = false;
    setError(null);
    setMessage(null);
    setSessionProcessed(0);
    setSessionFaces(0);
    setSessionFailed(0);

    try {
      if (options.retryFailed) {
        setPhase('syncing');
        setMessage('Resetting failed photos');
        const { event: refreshed } = await resetEventIndex(liveEvent.id, true);
        if (refreshed) updateEvent(refreshed);
      }

      if (options.syncFirst) {
        setPhase('syncing');
        setMessage('Scanning Google Drive folder');
        const syncRes = await syncEventFolder(liveEvent.id);
        if (syncRes.event) updateEvent(syncRes.event);
        setMessage(`Synced ${syncRes.total_found} photos (${syncRes.added} new)`);
      }

      setPhase('loading-models');
      await loadFaceModels((status) => {
        if (mountedRef.current) setMessage(status);
      });

      const { photos: queue } = await getPendingPhotos(liveEvent.id, 1000, false);
      if (queue.length === 0) {
        setPhase('done');
        setMessage('All photos are indexed.');
        return;
      }

      setPhase('indexing');
      setSessionTotal(queue.length);
      setMessage(null);

      let pendingBatch: EmbeddingSavePayload[] = [];
      let processedCount = 0;
      let faceSum = 0;
      let failSum = 0;

      const flushBatch = async () => {
        if (pendingBatch.length === 0) return;
        const batch = pendingBatch;
        pendingBatch = [];
        const saved = await savePhotoEmbeddings(liveEvent.id, batch);
        if (saved.event && mountedRef.current) {
          updateEvent(saved.event);
        }
      };

      for (let i = 0; i < queue.length; i += 1) {
        if (pauseRequestedRef.current) {
          await flushBatch();
          if (mountedRef.current) {
            setPhase('paused');
            setCurrentFile('');
            setMessage('Indexing paused. Progress is saved.');
          }
          return;
        }

        const item = queue[i];
        if (mountedRef.current) setCurrentFile(item.filename);

        try {
          const blob = await fetchAdminIndexImageBlob(liveEvent.id, item.id);
          const img = await loadImageFromBlob(blob);
          const { faces, width, height } = await detectFacesWithEmbeddings(img, {
            minConfidence: 0.48,
            includeCrops: false,
          });

          pendingBatch.push({
            photo_id: item.id,
            status: 'indexed',
            width,
            height,
            faces: faces.map((f) => ({
              embedding: f.embedding,
              box_x: f.box_x,
              box_y: f.box_y,
              box_w: f.box_w,
              box_h: f.box_h,
              detection_score: f.detection_score,
            })),
          });
          faceSum += faces.length;
        } catch (err) {
          failSum += 1;
          pendingBatch.push({
            photo_id: item.id,
            status: 'failed',
            error: err instanceof Error ? err.message : 'Decode or detection failed.',
          });
        }

        processedCount += 1;
        if (mountedRef.current) {
          setSessionProcessed(processedCount);
          setSessionFaces(faceSum);
          setSessionFailed(failSum);
        }

        if (pendingBatch.length >= SAVE_BATCH_SIZE) {
          await flushBatch();
        }
      }

      await flushBatch();
      if (mountedRef.current) {
        setPhase('done');
        setCurrentFile('');
        setMessage('Indexing complete.');
      }
    } catch (err) {
      if (mountedRef.current) {
        setPhase('error');
        setError(err instanceof Error ? err.message : 'Indexing failed.');
      }
    }
  };

  const handleFullReindex = async () => {
    const confirmed = window.confirm(
      'Clear all indexed face data for this event and re-scan every photo?',
    );
    if (!confirmed) return;
    setPhase('syncing');
    setError(null);
    try {
      const { event: reset } = await resetEventIndex(liveEvent.id, false);
      if (reset) updateEvent(reset);
      await runIndexing({ syncFirst: true });
    } catch (err) {
      setPhase('error');
      setError(err instanceof Error ? err.message : 'Failed to reset index.');
    }
  };

  const isRunning = phase === 'syncing' || phase === 'loading-models' || phase === 'indexing';
  const totalPct =
    liveEvent.total_photos > 0
      ? Math.round((liveEvent.indexed_photos / liveEvent.total_photos) * 100)
      : 0;
  const sessionPct =
    sessionTotal > 0 ? Math.round((sessionProcessed / sessionTotal) * 100) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Index ${liveEvent.title}`}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-lg border border-hairline bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">
              Sync and index
            </h2>
            <p className="truncate text-[12px] text-ink-muted">{liveEvent.drive_folder_name}</p>
          </div>
          <button
            type="button"
            disabled={isRunning}
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:bg-canvas hover:text-ink disabled:opacity-40"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="space-y-5 p-6">
          {/* Totals strip */}
          <div className="grid grid-cols-3 divide-x divide-hairline rounded-md border border-hairline bg-canvas">
            <div className="p-3.5 text-center">
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {liveEvent.indexed_photos}
                <span className="text-[13px] font-normal text-ink-subtle">
                  /{liveEvent.total_photos}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] uppercase tracking-[0.04em] text-ink-subtle">
                Indexed
              </div>
            </div>
            <div className="p-3.5 text-center">
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {liveEvent.total_faces}
              </div>
              <div className="mt-0.5 text-[11px] uppercase tracking-[0.04em] text-ink-subtle">
                Faces
              </div>
            </div>
            <div className="p-3.5 text-center">
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {liveEvent.failed_photos}
              </div>
              <div className="mt-0.5 text-[11px] uppercase tracking-[0.04em] text-ink-subtle">
                Failed
              </div>
            </div>
          </div>

          {/* Progress bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px] text-ink-muted">
              <span className="truncate pr-3">
                {phase === 'indexing' && currentFile
                  ? currentFile
                  : message ?? 'Ready to sync Drive folder'}
              </span>
              <span className="shrink-0 tabular-nums">
                {phase === 'indexing' ? `${sessionPct}%` : `${totalPct}%`}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-hairline">
              <div
                className="h-full bg-ink transition-all duration-300"
                style={{ width: `${phase === 'indexing' ? sessionPct : totalPct}%` }}
              />
            </div>
            {(phase === 'indexing' || phase === 'paused' || phase === 'done') &&
              sessionTotal > 0 && (
                <div className="flex items-center justify-between text-[12px] text-ink-subtle tabular-nums">
                  <span>
                    Processed {sessionProcessed} of {sessionTotal}
                  </span>
                  <span>
                    {sessionFaces} faces, {sessionFailed} failed
                  </span>
                </div>
              )}
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              {isRunning ? (
                <button
                  type="button"
                  onClick={() => {
                    pauseRequestedRef.current = true;
                  }}
                  className="inline-flex h-9 items-center gap-2 rounded-md border border-hairline-strong bg-surface px-4 text-[13px] font-medium text-ink hover:bg-canvas"
                >
                  <Pause className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => runIndexing({ syncFirst: true })}
                  className="inline-flex h-9 items-center gap-2 rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90"
                >
                  <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>
                    {liveEvent.indexed_photos > 0 &&
                    liveEvent.indexed_photos < liveEvent.total_photos
                      ? 'Resume indexing'
                      : 'Sync and index'}
                  </span>
                </button>
              )}

              {!isRunning && liveEvent.failed_photos > 0 && (
                <button
                  type="button"
                  onClick={() => runIndexing({ syncFirst: false, retryFailed: true })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline px-3 text-[13px] font-medium text-ink-muted hover:border-hairline-strong hover:text-ink"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Retry failed</span>
                </button>
              )}
            </div>

            {!isRunning && liveEvent.total_photos > 0 && (
              <button
                type="button"
                onClick={handleFullReindex}
                className="text-[12px] font-medium text-ink-subtle transition-colors hover:text-ink"
              >
                Re-index all
              </button>
            )}

            {isRunning && <Loader2 className="h-4 w-4 animate-spin text-ink-subtle" />}
          </div>

          <p className="text-[12px] text-ink-subtle">
            Keep this tab open while indexing runs. Progress saves automatically in batches of{' '}
            {SAVE_BATCH_SIZE}.
          </p>
        </div>
      </div>
    </div>
  );
}

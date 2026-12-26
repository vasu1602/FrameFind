import { useCallback, useEffect, useState } from 'react';
import { Check, Download, Loader2, X } from 'lucide-react';
import { fetchAdminEventPhotos } from '../lib/api';
import { downloadPhotosAsZip, triggerSingleDownload } from '../lib/zipDownload';
import type { AdminEvent, MatchedPhoto } from '../types';
import { LightboxModal } from './LightboxModal';

interface AdminGalleryModalProps {
  event: AdminEvent;
  onClose: () => void;
}

const PAGE_SIZE = 60;

export function AdminGalleryModal({ event, onClose }: AdminGalleryModalProps) {
  const [photos, setPhotos] = useState<MatchedPhoto[]>([]);
  const [totalCount, setTotalCount] = useState(event.total_photos);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedThumbs, setLoadedThumbs] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);

  const loadPage = useCallback(
    async (nextPage: number, append: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchAdminEventPhotos({
          event_id: event.id,
          page: nextPage,
          page_size: PAGE_SIZE,
        });
        setTotalCount(res.total_count);
        setPage(res.page);
        setHasMore(res.has_more);
        setPhotos((prev) => (append ? [...prev, ...res.photos] : res.photos));
        if (!append) {
          setLoadedThumbs(new Set());
          setSelectedIds(new Set());
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load event photos.');
      } finally {
        setLoading(false);
      }
    },
    [event.id],
  );

  useEffect(() => {
    loadPage(1, false);
  }, [loadPage]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === photos.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(photos.map((p) => p.id)));
  };

  const handleDownloadZip = async () => {
    const targets = selectedIds.size > 0 ? photos.filter((p) => selectedIds.has(p.id)) : photos;
    if (targets.length === 0) return;
    setDownloadMessage(null);
    setZipProgress({ done: 0, total: targets.length });
    try {
      const { downloaded, failed } = await downloadPhotosAsZip(
        targets,
        `${event.slug}-all-photos.zip`,
        (done, total) => setZipProgress({ done, total }),
      );
      if (failed > 0) {
        setDownloadMessage(`Downloaded ${downloaded} photos. ${failed} could not be fetched.`);
      }
    } catch (err) {
      setDownloadMessage(err instanceof Error ? err.message : 'ZIP download failed.');
    } finally {
      setZipProgress(null);
    }
  };

  const handleSingleDownload = async (e: React.MouseEvent, photo: MatchedPhoto) => {
    e.stopPropagation();
    setDownloadMessage(null);
    try {
      await triggerSingleDownload(photo);
    } catch (err) {
      setDownloadMessage(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex flex-col bg-canvas"
        role="dialog"
        aria-modal="true"
        aria-label={`All photos for ${event.title}`}
      >
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-hairline bg-surface px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">
                {event.title}
              </h2>
              <span className="shrink-0 rounded border border-hairline bg-canvas px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.04em] text-ink-muted">
                Admin only
              </span>
            </div>
            <p className="text-[12px] text-ink-subtle tabular-nums">
              {photos.length} of {totalCount} photos
            </p>
          </div>

          <div className="flex items-center gap-2">
            {photos.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="hidden h-9 items-center px-2.5 text-[13px] font-medium text-ink-muted hover:text-ink sm:inline-flex"
                >
                  {selectedIds.size === photos.length ? 'Clear selection' : 'Select all'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(zipProgress)}
                  onClick={handleDownloadZip}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-3.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-60"
                >
                  {zipProgress ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span className="tabular-nums">
                        Zipping {zipProgress.done}/{zipProgress.total}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span className="tabular-nums">
                        {selectedIds.size > 0
                          ? `Download ZIP (${selectedIds.size})`
                          : 'Download loaded'}
                      </span>
                    </>
                  )}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close gallery"
              className="ml-1 flex h-9 w-9 items-center justify-center rounded-md border border-hairline text-ink-muted hover:border-hairline-strong hover:text-ink"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-7">
          <div className="mx-auto max-w-6xl">
            {downloadMessage && (
              <div className="mb-5 rounded-md border border-hairline bg-surface px-4 py-2.5 text-[13px] text-ink-muted">
                {downloadMessage}
              </div>
            )}

            {error && (
              <div className="mb-5 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => loadPage(Math.max(1, page || 1), page > 0)}
                  className="font-medium underline"
                >
                  Retry
                </button>
              </div>
            )}

            {loading && photos.length === 0 ? (
              <div className="flex min-h-[40vh] items-center justify-center">
                <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
              </div>
            ) : photos.length === 0 && !error ? (
              <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface px-6 py-12 text-center">
                <p className="text-[14px] font-medium text-ink">No photos synced yet</p>
                <p className="mt-1 text-[13px] text-ink-muted">
                  Run Sync and index from the Events table to load photos from Google Drive.
                </p>
              </div>
            ) : (
              <>
                <div className="masonry-grid">
                  {photos.map((photo, idx) => {
                    const isSelected = selectedIds.has(photo.id);
                    const isLoaded = loadedThumbs.has(photo.id);
                    const aspectRatio =
                      photo.width && photo.height ? `${photo.width} / ${photo.height}` : '4 / 3';

                    return (
                      <div key={photo.id} className="masonry-item">
                        <div
                          onClick={() => setLightboxIndex(idx)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setLightboxIndex(idx);
                            }
                          }}
                          className={`group relative overflow-hidden rounded-md bg-surface ring-1 transition-all ${
                            isSelected
                              ? 'ring-2 ring-ink'
                              : 'ring-hairline hover:ring-hairline-strong'
                          }`}
                        >
                          <div
                            style={{ aspectRatio: isLoaded ? undefined : aspectRatio }}
                            className={!isLoaded ? 'skeleton-shimmer w-full' : undefined}
                          >
                            <img
                              src={photo.thumb_url}
                              alt={photo.filename}
                              loading="lazy"
                              onLoad={() =>
                                setLoadedThumbs((prev) => {
                                  const next = new Set(prev);
                                  next.add(photo.id);
                                  return next;
                                })
                              }
                              className={`block w-full object-cover transition-all duration-300 group-hover:scale-[1.015] ${
                                isLoaded ? 'opacity-100' : 'opacity-0'
                              }`}
                            />
                          </div>

                          <button
                            type="button"
                            aria-label={isSelected ? 'Deselect photo' : 'Select photo'}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelect(photo.id);
                            }}
                            className={`absolute left-2.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-full border transition-all ${
                              isSelected
                                ? 'border-ink bg-ink text-white opacity-100'
                                : 'border-white/80 bg-black/30 text-transparent opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                          </button>

                          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/60 via-black/20 to-transparent px-3 pb-2.5 pt-8 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                            <span className="truncate pr-2 text-[11px] font-medium text-white/95">
                              {photo.filename}
                            </span>
                            <button
                              type="button"
                              aria-label={`Download ${photo.filename}`}
                              onClick={(e) => handleSingleDownload(e, photo)}
                              className="pointer-events-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/95 text-ink transition-transform hover:scale-105"
                            >
                              <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {hasMore && (
                  <div className="mt-10 flex justify-center">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => loadPage(page + 1, true)}
                      className="inline-flex h-10 items-center gap-2 rounded-md border border-hairline-strong bg-surface px-6 text-[13px] font-medium text-ink transition-colors hover:border-ink disabled:opacity-50"
                    >
                      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>Load more photos</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {lightboxIndex !== null && photos[lightboxIndex] && (
        <LightboxModal
          photos={photos}
          index={lightboxIndex}
          selectedIds={selectedIds}
          onClose={() => setLightboxIndex(null)}
          onChangeIndex={(next) => setLightboxIndex(next)}
          onToggleSelect={toggleSelect}
        />
      )}
    </>
  );
}

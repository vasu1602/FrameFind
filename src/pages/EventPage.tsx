import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Download,
  Images,
  Loader2,
  Lock,
  RefreshCw,
  ScanFace,
} from 'lucide-react';
import { LightboxModal } from '../components/LightboxModal';
import { SelfieCapture } from '../components/SelfieCapture';
import { SetupNotice } from '../components/SetupNotice';
import { SiteHeader } from '../components/SiteHeader';
import {
  fetchAllEventPhotos,
  fetchPublicEvent,
  matchFacesByEmbedding,
  verifyEventPin,
} from '../lib/api';
import { isSupabaseConfigured } from '../lib/supabase';
import { downloadPhotosAsZip, triggerSingleDownload } from '../lib/zipDownload';
import type { MatchedPhoto, PublicEventInfo } from '../types';

function formatDate(dateStr: string | null): string | null {
  if (!dateStr) return null;
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

const ALL_PHOTOS_PAGE_SIZE = 60;

export function EventPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialView = searchParams.get('view') === 'all' ? 'all' : 'selfie';

  const [eventInfo, setEventInfo] = useState<PublicEventInfo | null>(null);
  const [loadingEvent, setLoadingEvent] = useState(true);
  const [eventError, setEventError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'selfie' | 'all'>(initialView);

  const [pinInput, setPinInput] = useState('');
  const [verifiedPin, setVerifiedPin] = useState('');
  const [pinUnlocked, setPinUnlocked] = useState(false);
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  // Selfie match state
  const [lastEmbedding, setLastEmbedding] = useState<number[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [matches, setMatches] = useState<MatchedPhoto[]>([]);

  // All photos state
  const [allPhotos, setAllPhotos] = useState<MatchedPhoto[]>([]);
  const [allTotal, setAllTotal] = useState(0);
  const [allPage, setAllPage] = useState(0);
  const [allHasMore, setAllHasMore] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [allError, setAllError] = useState<string | null>(null);

  // Shared gallery UI state
  const [loadedThumbs, setLoadedThumbs] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);

  const loadEvent = useCallback(async () => {
    if (!isSupabaseConfigured || !slug) return;
    setLoadingEvent(true);
    setEventError(null);
    try {
      const info = await fetchPublicEvent(slug);
      setEventInfo(info);
      if (!info.requires_pin) {
        setPinUnlocked(true);
      }
      if (!info.allow_view_all) {
        setViewMode('selfie');
      } else if (new URLSearchParams(window.location.search).get('view') === 'all') {
        setViewMode('all');
      }
    } catch (err) {
      setEventError(err instanceof Error ? err.message : 'Event could not be loaded.');
    } finally {
      setLoadingEvent(false);
    }
  }, [slug]);

  useEffect(() => {
    loadEvent();
  }, [loadEvent]);

  const loadAllPhotosPage = useCallback(
    async (page: number, append: boolean, pinOverride?: string) => {
      if (!eventInfo || !eventInfo.allow_view_all) return;
      setLoadingAll(true);
      setAllError(null);
      setDownloadMessage(null);
      try {
        const res = await fetchAllEventPhotos({
          slug: eventInfo.slug,
          pin: eventInfo.requires_pin ? (pinOverride ?? verifiedPin) : undefined,
          page,
          page_size: ALL_PHOTOS_PAGE_SIZE,
        });
        setAllTotal(res.total_count);
        setAllPage(res.page);
        setAllHasMore(res.has_more);
        setAllPhotos((prev) => (append ? [...prev, ...res.photos] : res.photos));
        if (!append) {
          setSelectedIds(new Set());
          setLoadedThumbs(new Set());
        }
      } catch (err) {
        setAllError(err instanceof Error ? err.message : 'Unable to load event photos.');
      } finally {
        setLoadingAll(false);
      }
    },
    [eventInfo, verifiedPin],
  );

  // Automatically fetch first page when switching into "all" mode after unlock.
  useEffect(() => {
    if (
      eventInfo &&
      eventInfo.allow_view_all &&
      eventInfo.total_photos > 0 &&
      pinUnlocked &&
      viewMode === 'all' &&
      allPage === 0 &&
      !loadingAll &&
      !allError
    ) {
      loadAllPhotosPage(1, false);
    }
  }, [allError, allPage, eventInfo, loadAllPhotosPage, loadingAll, pinUnlocked, viewMode]);

  if (!isSupabaseConfigured) {
    return <SetupNotice />;
  }

  const switchView = (next: 'selfie' | 'all') => {
    if (next === viewMode) return;
    setViewMode(next);
    setSelectedIds(new Set());
    setLightboxIndex(null);
    setDownloadMessage(null);
    const params = new URLSearchParams(searchParams);
    if (next === 'all') {
      params.set('view', 'all');
    } else {
      params.delete('view');
    }
    setSearchParams(params, { replace: true });
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim() || !eventInfo) return;
    const trimmed = pinInput.trim();
    setVerifyingPin(true);
    setPinError(null);
    try {
      const valid = await verifyEventPin(eventInfo.slug, trimmed);
      if (valid) {
        setVerifiedPin(trimmed);
        setPinUnlocked(true);
        if (viewMode === 'all' && eventInfo.allow_view_all && eventInfo.total_photos > 0) {
          loadAllPhotosPage(1, false, trimmed);
        }
      } else {
        setPinError('Invalid event passcode.');
      }
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Unable to verify passcode.');
    } finally {
      setVerifyingPin(false);
    }
  };

  const runMatch = async (embedding: number[], threshold: number) => {
    if (!eventInfo) return;
    setMatching(true);
    setMatchError(null);
    setDownloadMessage(null);
    setLastEmbedding(embedding);
    setSelectedIds(new Set());
    setLoadedThumbs(new Set());
    try {
      const res = await matchFacesByEmbedding({
        slug: eventInfo.slug,
        embedding,
        pin: eventInfo.requires_pin ? verifiedPin : undefined,
        threshold,
      });
      setMatches(res.photos);
      setHasSearched(true);
    } catch (err) {
      setMatchError(err instanceof Error ? err.message : 'Search failed. Please try again.');
    } finally {
      setMatching(false);
    }
  };

  const activePhotos = viewMode === 'all' ? allPhotos : matches;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === activePhotos.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(activePhotos.map((p) => p.id)));
    }
  };

  const handleDownloadZip = async () => {
    if (!eventInfo) return;
    const targets =
      selectedIds.size > 0
        ? activePhotos.filter((m) => selectedIds.has(m.id))
        : activePhotos;
    if (targets.length === 0) return;

    setDownloadMessage(null);
    setZipProgress({ done: 0, total: targets.length });
    try {
      const suffix = viewMode === 'all' ? 'all-photos' : 'photos';
      const { downloaded, failed } = await downloadPhotosAsZip(
        targets,
        `${eventInfo.slug}-${suffix}.zip`,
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

  const handleNewSelfie = () => {
    setHasSearched(false);
    setMatches([]);
    setSelectedIds(new Set());
    setMatchError(null);
    setDownloadMessage(null);
  };

  const formattedDate = formatDate(eventInfo?.event_date ?? null);
  const totalCountDisplay = eventInfo
    ? Math.max(eventInfo.total_photos, eventInfo.indexed_photos)
    : 0;

  const renderPhotoGrid = (photos: MatchedPhoto[], showSimilarity: boolean) => (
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
                isSelected ? 'ring-2 ring-ink' : 'ring-hairline hover:ring-hairline-strong'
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
                <span className="truncate pr-2 text-[11px] font-medium text-white/95 tabular-nums">
                  {showSimilarity && photo.similarity !== null
                    ? `${photo.similarity}% match`
                    : photo.filename}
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
  );

  return (
    <div className="min-h-screen bg-canvas">
      <SiteHeader
        rightSlot={
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Back</span>
          </Link>
        }
      />

      <main className="mx-auto max-w-6xl px-6 py-12 sm:py-16">
        {loadingEvent ? (
          <div className="flex min-h-[45vh] items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
          </div>
        ) : eventError || !eventInfo ? (
          <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface p-8 text-center">
            <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
              Event unavailable
            </h1>
            <p className="mt-2 text-[14px] text-ink-muted">
              {eventError ?? 'Check the event code and try again.'}
            </p>
            <Link
              to="/"
              className="mt-6 inline-flex h-9 items-center rounded-md bg-ink px-4 text-[13px] font-medium text-white"
            >
              Return home
            </Link>
          </div>
        ) : (
          <>
            {/* Event heading */}
            <div className="mb-8 text-center">
              <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink sm:text-[34px]">
                {eventInfo.title}
              </h1>
              <div className="mt-2 flex items-center justify-center gap-3 text-[13px] text-ink-muted">
                {formattedDate && <span>{formattedDate}</span>}
                {formattedDate && <span className="text-hairline-strong">/</span>}
                <span className="tabular-nums">{totalCountDisplay} photos</span>
              </div>

              {pinUnlocked && eventInfo.allow_view_all && totalCountDisplay > 0 && (
                <div className="mt-6 inline-flex rounded-md border border-hairline bg-surface p-0.5">
                  <button
                    type="button"
                    onClick={() => switchView('selfie')}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-[5px] px-4 text-[13px] font-medium transition-colors ${
                      viewMode === 'selfie'
                        ? 'bg-ink text-white'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <ScanFace className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Find by selfie</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => switchView('all')}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-[5px] px-4 text-[13px] font-medium transition-colors ${
                      viewMode === 'all'
                        ? 'bg-ink text-white'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <Images className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span className="tabular-nums">All photos ({totalCountDisplay})</span>
                  </button>
                </div>
              )}
            </div>

            {totalCountDisplay === 0 ? (
              <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface p-8 text-center">
                <p className="text-[14px] font-medium text-ink">No photos synced yet</p>
                <p className="mt-1.5 text-[13px] text-ink-muted">
                  Photos from this event have not been synced yet. Check back shortly.
                </p>
              </div>
            ) : !pinUnlocked ? (
              <div className="mx-auto max-w-sm rounded-lg border border-hairline bg-surface p-7">
                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-md border border-hairline bg-canvas text-ink">
                  <Lock className="h-4 w-4" strokeWidth={1.75} />
                </div>
                <h2 className="text-[16px] font-semibold text-ink">Passcode required</h2>
                <p className="mt-1 text-[13px] text-ink-muted">
                  Enter the event passcode to access this gallery.
                </p>
                <form onSubmit={handlePinSubmit} className="mt-5 space-y-3">
                  <input
                    type="password"
                    autoFocus
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="Event passcode"
                    className="h-10 w-full rounded-md border border-hairline-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                  />
                  {pinError && <p className="text-[13px] text-status-err">{pinError}</p>}
                  <button
                    type="submit"
                    disabled={verifyingPin || !pinInput.trim()}
                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-ink text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    {verifyingPin && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Unlock gallery</span>
                  </button>
                </form>
              </div>
            ) : viewMode === 'all' ? (
              <div>
                <div className="sticky top-16 z-20 -mx-6 mb-7 border-b border-hairline bg-canvas/95 px-6 py-3.5 backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="text-[14px] font-semibold text-ink tabular-nums">
                        {allPhotos.length} of {allTotal || totalCountDisplay} photos
                      </span>
                      {allPhotos.length > 0 && (
                        <button
                          type="button"
                          onClick={toggleSelectAll}
                          className="text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
                        >
                          {selectedIds.size === allPhotos.length
                            ? 'Clear selection'
                            : 'Select all'}
                        </button>
                      )}
                    </div>

                    {allPhotos.length > 0 && (
                      <button
                        type="button"
                        disabled={Boolean(zipProgress)}
                        onClick={handleDownloadZip}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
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
                    )}
                  </div>
                </div>

                {downloadMessage && (
                  <div className="mb-5 rounded-md border border-hairline bg-surface px-4 py-2.5 text-[13px] text-ink-muted">
                    {downloadMessage}
                  </div>
                )}

                {allError && (
                  <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
                    <span>{allError}</span>
                    <button
                      type="button"
                      onClick={() => loadAllPhotosPage(Math.max(1, allPage || 1), allPage > 0)}
                      className="font-medium underline"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {loadingAll && allPhotos.length === 0 ? (
                  <div className="flex min-h-[30vh] items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
                  </div>
                ) : allPhotos.length === 0 && !allError ? (
                  <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface px-6 py-12 text-center">
                    <p className="text-[14px] font-medium text-ink">No photos available</p>
                  </div>
                ) : (
                  <>
                    {renderPhotoGrid(allPhotos, false)}
                    {allHasMore && (
                      <div className="mt-10 flex justify-center">
                        <button
                          type="button"
                          disabled={loadingAll}
                          onClick={() => loadAllPhotosPage(allPage + 1, true)}
                          className="inline-flex h-10 items-center gap-2 rounded-md border border-hairline-strong bg-surface px-6 text-[13px] font-medium text-ink transition-colors hover:border-ink disabled:opacity-50"
                        >
                          {loadingAll && <Loader2 className="h-4 w-4 animate-spin" />}
                          <span>Load more photos</span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : eventInfo.indexed_photos === 0 ? (
              <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface p-8 text-center">
                <p className="text-[14px] font-medium text-ink">Face indexing in progress</p>
                <p className="mt-1.5 text-[13px] text-ink-muted">
                  Selfie matching will be ready once indexing finishes.
                  {eventInfo.allow_view_all ? ' You can browse all photos right now.' : ''}
                </p>
                {eventInfo.allow_view_all && (
                  <button
                    type="button"
                    onClick={() => switchView('all')}
                    className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-[13px] font-medium text-white"
                  >
                    <Images className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>View all photos</span>
                  </button>
                )}
              </div>
            ) : !hasSearched ? (
              <div>
                <SelfieCapture
                  busy={matching}
                  defaultThreshold={eventInfo.match_threshold}
                  onSubmitEmbedding={runMatch}
                />
                {matchError && (
                  <div className="mx-auto mt-4 max-w-lg rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
                    {matchError}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="sticky top-16 z-20 -mx-6 mb-7 border-b border-hairline bg-canvas/95 px-6 py-3.5 backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="text-[14px] font-semibold text-ink tabular-nums">
                        {matches.length} {matches.length === 1 ? 'photo' : 'photos'} matched
                      </span>
                      {matches.length > 0 && (
                        <button
                          type="button"
                          onClick={toggleSelectAll}
                          className="text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
                        >
                          {selectedIds.size === matches.length ? 'Clear selection' : 'Select all'}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleNewSelfie}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline bg-surface px-3 text-[13px] font-medium text-ink hover:border-hairline-strong"
                      >
                        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <span>New selfie</span>
                      </button>

                      {matches.length > 0 && (
                        <button
                          type="button"
                          disabled={Boolean(zipProgress)}
                          onClick={handleDownloadZip}
                          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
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
                                  : 'Download all'}
                              </span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {downloadMessage && (
                  <div className="mb-5 rounded-md border border-hairline bg-surface px-4 py-2.5 text-[13px] text-ink-muted">
                    {downloadMessage}
                  </div>
                )}

                {matches.length === 0 ? (
                  <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface px-6 py-12 text-center">
                    <h2 className="text-[16px] font-semibold text-ink">No matching photos found</h2>
                    <p className="mt-1.5 text-[13px] text-ink-muted">
                      Try another front-facing selfie with clear lighting or search with broader sensitivity.
                    </p>
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                      {lastEmbedding && (
                        <button
                          type="button"
                          disabled={matching}
                          onClick={() =>
                            runMatch(lastEmbedding, Math.min(eventInfo.match_threshold + 0.06, 0.62))
                          }
                          className="inline-flex h-9 items-center rounded-md border border-hairline-strong px-4 text-[13px] font-medium text-ink hover:bg-canvas"
                        >
                          Try broader match
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleNewSelfie}
                        className="inline-flex h-9 items-center rounded-md bg-ink px-4 text-[13px] font-medium text-white"
                      >
                        New selfie
                      </button>
                    </div>
                  </div>
                ) : (
                  renderPhotoGrid(matches, true)
                )}
              </div>
            )}
          </>
        )}
      </main>

      {lightboxIndex !== null && activePhotos[lightboxIndex] && (
        <LightboxModal
          photos={activePhotos}
          index={lightboxIndex}
          selectedIds={selectedIds}
          onClose={() => setLightboxIndex(null)}
          onChangeIndex={(next) => setLightboxIndex(next)}
          onToggleSelect={toggleSelect}
        />
      )}
    </div>
  );
}

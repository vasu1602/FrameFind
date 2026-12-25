import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Download,
  Loader2,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { LightboxModal } from '../components/LightboxModal';
import { SelfieCapture } from '../components/SelfieCapture';
import { SetupNotice } from '../components/SetupNotice';
import { SiteHeader } from '../components/SiteHeader';
import {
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

export function EventPage() {
  const { slug = '' } = useParams<{ slug: string }>();

  const [eventInfo, setEventInfo] = useState<PublicEventInfo | null>(null);
  const [loadingEvent, setLoadingEvent] = useState(true);
  const [eventError, setEventError] = useState<string | null>(null);

  const [pinInput, setPinInput] = useState('');
  const [verifiedPin, setVerifiedPin] = useState('');
  const [pinUnlocked, setPinUnlocked] = useState(false);
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  const [lastEmbedding, setLastEmbedding] = useState<number[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [matches, setMatches] = useState<MatchedPhoto[]>([]);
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
    } catch (err) {
      setEventError(err instanceof Error ? err.message : 'Event could not be loaded.');
    } finally {
      setLoadingEvent(false);
    }
  }, [slug]);

  useEffect(() => {
    loadEvent();
  }, [loadEvent]);

  if (!isSupabaseConfigured) {
    return <SetupNotice />;
  }

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim() || !eventInfo) return;
    setVerifyingPin(true);
    setPinError(null);
    try {
      const valid = await verifyEventPin(eventInfo.slug, pinInput.trim());
      if (valid) {
        setVerifiedPin(pinInput.trim());
        setPinUnlocked(true);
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

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === matches.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(matches.map((p) => p.id)));
    }
  };

  const handleDownloadZip = async () => {
    if (!eventInfo) return;
    const targets =
      selectedIds.size > 0 ? matches.filter((m) => selectedIds.has(m.id)) : matches;
    if (targets.length === 0) return;

    setDownloadMessage(null);
    setZipProgress({ done: 0, total: targets.length });
    try {
      const { downloaded, failed } = await downloadPhotosAsZip(
        targets,
        `${eventInfo.slug}-photos.zip`,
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
            <div className="mb-10 text-center">
              <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink sm:text-[34px]">
                {eventInfo.title}
              </h1>
              <div className="mt-2 flex items-center justify-center gap-3 text-[13px] text-ink-muted">
                {formattedDate && <span>{formattedDate}</span>}
                {formattedDate && <span className="text-hairline-strong">/</span>}
                <span className="tabular-nums">
                  {eventInfo.indexed_photos} indexed photos
                </span>
              </div>
            </div>

            {eventInfo.indexed_photos === 0 ? (
              <div className="mx-auto max-w-md rounded-lg border border-hairline bg-surface p-8 text-center">
                <p className="text-[14px] font-medium text-ink">Gallery indexing in progress</p>
                <p className="mt-1.5 text-[13px] text-ink-muted">
                  Photos from this event have not finished indexing yet. Check back shortly.
                </p>
              </div>
            ) : !pinUnlocked ? (
              <div className="mx-auto max-w-sm rounded-lg border border-hairline bg-surface p-7">
                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-md border border-hairline bg-canvas text-ink">
                  <Lock className="h-4 w-4" strokeWidth={1.75} />
                </div>
                <h2 className="text-[16px] font-semibold text-ink">Passcode required</h2>
                <p className="mt-1 text-[13px] text-ink-muted">
                  Enter the event passcode to access selfie matching.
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
                  {pinError && (
                    <p className="text-[13px] text-status-err">{pinError}</p>
                  )}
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
                {/* Results toolbar */}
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
                    <div className="mt-6 flex items-center justify-center gap-2.5">
                      {lastEmbedding && (
                        <button
                          type="button"
                          disabled={matching}
                          onClick={() => runMatch(lastEmbedding, Math.min(eventInfo.match_threshold + 0.06, 0.62))}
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
                  <div className="masonry-grid">
                    {matches.map((photo, idx) => {
                      const isSelected = selectedIds.has(photo.id);
                      const isLoaded = loadedThumbs.has(photo.id);
                      const aspectRatio =
                        photo.width && photo.height
                          ? `${photo.width} / ${photo.height}`
                          : '4 / 3';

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

                            {/* Subtle selection toggle */}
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

                            {/* Hover footer overlay */}
                            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/60 via-black/20 to-transparent px-3 pb-2.5 pt-8 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                              <span className="text-[11px] font-medium text-white/95 tabular-nums">
                                {photo.similarity}% match
                              </span>
                              <button
                                type="button"
                                aria-label={`Download ${photo.filename}`}
                                onClick={(e) => handleSingleDownload(e, photo)}
                                className="pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full bg-white/95 text-ink transition-transform hover:scale-105"
                              >
                                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {lightboxIndex !== null && matches[lightboxIndex] && (
        <LightboxModal
          photos={matches}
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

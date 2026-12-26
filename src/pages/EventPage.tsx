import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Download,
  Images,
  Loader2,
  Lock,
  LogOut,
  MailCheck,
  RefreshCw,
  ScanFace,
} from 'lucide-react';
import { LightboxModal } from '../components/LightboxModal';
import { SelfieCapture } from '../components/SelfieCapture';
import { SetupNotice } from '../components/SetupNotice';
import { SiteHeader } from '../components/SiteHeader';
import {
  checkVisitorSession,
  fetchAllEventPhotos,
  fetchPublicEvent,
  logoutVisitor,
  matchFacesByEmbedding,
  sendVisitorOtp,
  verifyEventPin,
  verifyVisitorOtp,
} from '../lib/api';
import { isSupabaseConfigured } from '../lib/supabase';
import { downloadPhotosAsZip, triggerSingleDownload } from '../lib/zipDownload';
import type { MatchedPhoto, PublicEventInfo, VisitorSession } from '../types';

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

function visitorStorageKey(slug: string): string {
  return `framefind_visitor_${slug.trim().toLowerCase()}`;
}

function loadStoredVisitor(slug: string): VisitorSession | null {
  try {
    const raw = window.localStorage.getItem(visitorStorageKey(slug));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VisitorSession>;
    if (parsed.token && parsed.name && parsed.email) {
      return { token: parsed.token, name: parsed.name, email: parsed.email };
    }
    return null;
  } catch {
    return null;
  }
}

function saveStoredVisitor(slug: string, session: VisitorSession): void {
  try {
    window.localStorage.setItem(visitorStorageKey(slug), JSON.stringify(session));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function clearStoredVisitor(slug: string): void {
  try {
    window.localStorage.removeItem(visitorStorageKey(slug));
  } catch {
    // Ignore
  }
}

function isAuthResetError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('verify your email') ||
    lower.includes('name and email') ||
    lower.includes('blocked') ||
    lower.includes('suspended')
  );
}

export function EventPage() {
  const { slug = '' } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialView = searchParams.get('view') === 'all' ? 'all' : 'selfie';

  const [eventInfo, setEventInfo] = useState<PublicEventInfo | null>(null);
  const [loadingEvent, setLoadingEvent] = useState(true);
  const [eventError, setEventError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'selfie' | 'all'>(initialView);

  // Entry gate state (persistent one-time OTP login + optional passcode)
  const [gateStep, setGateStep] = useState<'details' | 'otp'>('details');
  const [visitorNameInput, setVisitorNameInput] = useState('');
  const [visitorEmailInput, setVisitorEmailInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [pinInput, setPinInput] = useState('');
  const [verifiedPin, setVerifiedPin] = useState('');
  const [visitorSession, setVisitorSession] = useState<VisitorSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(false);
  const [pinUnlocked, setPinUnlocked] = useState(false);
  const [submittingGate, setSubmittingGate] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);

  // Selfie match state
  const [lastEmbedding, setLastEmbedding] = useState<number[] | null>(null);
  const [lastThreshold, setLastThreshold] = useState<number | null>(null);
  const [matching, setMatching] = useState(false);
  const [loadingMoreMatches, setLoadingMoreMatches] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [matches, setMatches] = useState<MatchedPhoto[]>([]);
  const [matchTotal, setMatchTotal] = useState(0);
  const [matchPage, setMatchPage] = useState(0);
  const [matchHasMore, setMatchHasMore] = useState(false);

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

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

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

      if (info.require_visitor_info) {
        const cached = loadStoredVisitor(info.slug);
        if (cached) {
          setCheckingSession(true);
          try {
            const check = await checkVisitorSession(info.slug, cached.token);
            if (check.valid) {
              const verified: VisitorSession = {
                token: cached.token,
                name: check.name ?? cached.name,
                email: check.email ?? cached.email,
              };
              setVisitorSession(verified);
              setPinUnlocked(true);
            } else {
              clearStoredVisitor(info.slug);
              setVisitorSession(null);
              if (check.error) setGateError(check.error);
            }
          } finally {
            setCheckingSession(false);
          }
        }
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

  const isGateSatisfied = Boolean(
    eventInfo &&
      (!eventInfo.require_visitor_info || visitorSession) &&
      (!eventInfo.requires_pin || pinUnlocked || visitorSession),
  );

  const handleRevokedOrExpired = useCallback(
    (message: string) => {
      if (!eventInfo) return;
      clearStoredVisitor(eventInfo.slug);
      setVisitorSession(null);
      setPinUnlocked(!eventInfo.requires_pin);
      setAllPhotos([]);
      setAllPage(0);
      setMatches([]);
      setMatchTotal(0);
      setMatchPage(0);
      setMatchHasMore(false);
      setLastEmbedding(null);
      setLastThreshold(null);
      setHasSearched(false);
      setGateStep('details');
      setOtpInput('');
      setGateError(message);
    },
    [eventInfo],
  );

  const loadAllPhotosPage = useCallback(
    async (
      page: number,
      append: boolean,
      overrides?: { pin?: string; visitorToken?: string },
    ) => {
      if (!eventInfo || !eventInfo.allow_view_all) return;
      setLoadingAll(true);
      setAllError(null);
      setDownloadMessage(null);
      try {
        const res = await fetchAllEventPhotos({
          slug: eventInfo.slug,
          pin: eventInfo.requires_pin ? (overrides?.pin ?? verifiedPin) : undefined,
          visitor_token: overrides?.visitorToken ?? visitorSession?.token,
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
        const msg = err instanceof Error ? err.message : 'Unable to load event photos.';
        if (isAuthResetError(msg)) {
          handleRevokedOrExpired(msg);
          return;
        }
        setAllError(msg);
      } finally {
        setLoadingAll(false);
      }
    },
    [eventInfo, handleRevokedOrExpired, verifiedPin, visitorSession],
  );

  useEffect(() => {
    if (
      eventInfo &&
      eventInfo.allow_view_all &&
      eventInfo.total_photos > 0 &&
      isGateSatisfied &&
      viewMode === 'all' &&
      allPage === 0 &&
      !loadingAll &&
      !allError
    ) {
      loadAllPhotosPage(1, false);
    }
  }, [allError, allPage, eventInfo, isGateSatisfied, loadAllPhotosPage, loadingAll, viewMode]);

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
    if (next === 'all') params.set('view', 'all');
    else params.delete('view');
    setSearchParams(params, { replace: true });
  };

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!eventInfo) return;
    const trimmedName = visitorNameInput.trim();
    const trimmedEmail = visitorEmailInput.trim().toLowerCase();
    const trimmedPin = pinInput.trim();

    if (!trimmedName) {
      setGateError('Enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setGateError('Enter a valid email address.');
      return;
    }
    if (eventInfo.requires_pin && !trimmedPin) {
      setGateError('Enter the event passcode.');
      return;
    }

    setSubmittingGate(true);
    setGateError(null);
    try {
      const res = await sendVisitorOtp({
        slug: eventInfo.slug,
        name: trimmedName,
        email: trimmedEmail,
        pin: eventInfo.requires_pin ? trimmedPin : undefined,
      });
      setVisitorEmailInput(res.email);
      setResendCooldown(res.cooldown_seconds || 60);
      setGateStep('otp');
      setOtpInput('');
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Unable to send verification code.');
    } finally {
      setSubmittingGate(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventInfo) return;
    const code = otpInput.replace(/\D/g, '').trim();
    if (code.length !== 6) {
      setGateError('Enter the 6-digit code from your email.');
      return;
    }

    setSubmittingGate(true);
    setGateError(null);
    try {
      const session = await verifyVisitorOtp({
        slug: eventInfo.slug,
        email: visitorEmailInput.trim().toLowerCase(),
        code,
      });
      saveStoredVisitor(eventInfo.slug, session);
      setVisitorSession(session);
      setPinUnlocked(true);
      setOtpInput('');
      setGateStep('details');
      if (viewMode === 'all' && eventInfo.allow_view_all && eventInfo.total_photos > 0) {
        loadAllPhotosPage(1, false, { visitorToken: session.token });
      }
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setSubmittingGate(false);
    }
  };

  const handlePinOnlySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventInfo) return;
    const trimmedPin = pinInput.trim();
    if (!trimmedPin) {
      setGateError('Enter the event passcode.');
      return;
    }
    setSubmittingGate(true);
    setGateError(null);
    try {
      const valid = await verifyEventPin(eventInfo.slug, trimmedPin);
      if (!valid) {
        setGateError('Invalid event passcode.');
        return;
      }
      setVerifiedPin(trimmedPin);
      setPinUnlocked(true);
      if (viewMode === 'all' && eventInfo.allow_view_all && eventInfo.total_photos > 0) {
        loadAllPhotosPage(1, false, { pin: trimmedPin });
      }
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Unable to verify passcode.');
    } finally {
      setSubmittingGate(false);
    }
  };

  const handleVisitorSignOut = async () => {
    if (!eventInfo) return;
    if (visitorSession?.token) {
      await logoutVisitor(eventInfo.slug, visitorSession.token);
    }
    clearStoredVisitor(eventInfo.slug);
    setVisitorSession(null);
    setPinUnlocked(!eventInfo.requires_pin);
    setVerifiedPin('');
    setPinInput('');
    setGateStep('details');
    setOtpInput('');
    setMatches([]);
    setMatchTotal(0);
    setMatchPage(0);
    setMatchHasMore(false);
    setLastEmbedding(null);
    setLastThreshold(null);
    setHasSearched(false);
    setAllPhotos([]);
    setAllPage(0);
    setSelectedIds(new Set());
    setLightboxIndex(null);
  };

  const runMatch = async (
    embedding: number[],
    threshold: number,
    page = 1,
    append = false,
  ) => {
    if (!eventInfo) return;
    if (append) setLoadingMoreMatches(true);
    else setMatching(true);
    setMatchError(null);
    setDownloadMessage(null);
    setLastEmbedding(embedding);
    setLastThreshold(threshold);
    if (!append) {
      setSelectedIds(new Set());
      setLoadedThumbs(new Set());
    }
    try {
      const res = await matchFacesByEmbedding({
        slug: eventInfo.slug,
        embedding,
        pin: eventInfo.requires_pin ? verifiedPin : undefined,
        visitor_token: visitorSession?.token,
        threshold,
        page,
        page_size: ALL_PHOTOS_PAGE_SIZE,
      });
      setMatches((prev) => (append ? [...prev, ...res.photos] : res.photos));
      setMatchTotal(res.matched_count);
      setMatchPage(res.page);
      setMatchHasMore(res.has_more);
      setHasSearched(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Search failed. Please try again.';
      if (isAuthResetError(msg)) {
        handleRevokedOrExpired(msg);
        return;
      }
      setMatchError(msg);
    } finally {
      if (append) setLoadingMoreMatches(false);
      else setMatching(false);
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
    if (selectedIds.size === activePhotos.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(activePhotos.map((p) => p.id)));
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
    setMatchTotal(0);
    setMatchPage(0);
    setMatchHasMore(false);
    setLastEmbedding(null);
    setLastThreshold(null);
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
          <div className="flex items-center gap-4">
            {visitorSession && (
              <>
                <span className="hidden max-w-[180px] truncate text-[12px] text-ink-subtle sm:inline">
                  {visitorSession.email}
                </span>
                <button
                  type="button"
                  onClick={handleVisitorSignOut}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
                >
                  <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Sign out</span>
                </button>
              </>
            )}
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Home</span>
            </Link>
          </div>
        }
      />

      <main className="mx-auto max-w-6xl px-6 py-12 sm:py-16">
        {loadingEvent || checkingSession ? (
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
            <div className="mb-8 text-center">
              <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink sm:text-[34px]">
                {eventInfo.title}
              </h1>
              <div className="mt-2 flex items-center justify-center gap-3 text-[13px] text-ink-muted">
                {formattedDate && <span>{formattedDate}</span>}
                {formattedDate && <span className="text-hairline-strong">/</span>}
                <span className="tabular-nums">{totalCountDisplay} photos</span>
              </div>

              {isGateSatisfied && eventInfo.allow_view_all && totalCountDisplay > 0 && (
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
            ) : !isGateSatisfied ? (
              <div className="mx-auto max-w-sm rounded-lg border border-hairline bg-surface p-7">
                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-md border border-hairline bg-canvas text-ink">
                  {eventInfo.require_visitor_info ? (
                    <MailCheck className="h-4 w-4" strokeWidth={1.75} />
                  ) : (
                    <Lock className="h-4 w-4" strokeWidth={1.75} />
                  )}
                </div>

                {eventInfo.require_visitor_info ? (
                  gateStep === 'details' ? (
                    <>
                      <h2 className="text-[16px] font-semibold text-ink">Verify your email</h2>
                      <p className="mt-1 text-[13px] text-ink-muted">
                        We will send a 6-digit code to verify access. You stay signed in on this device until you sign out.
                      </p>
                      <form onSubmit={handleSendOtp} className="mt-5 space-y-3">
                        <input
                          type="text"
                          required
                          autoFocus
                          value={visitorNameInput}
                          onChange={(e) => setVisitorNameInput(e.target.value)}
                          placeholder="Full name"
                          autoComplete="name"
                          className="h-10 w-full rounded-md border border-hairline-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                        />
                        <input
                          type="email"
                          required
                          value={visitorEmailInput}
                          onChange={(e) => setVisitorEmailInput(e.target.value)}
                          placeholder="Email address"
                          autoComplete="email"
                          className="h-10 w-full rounded-md border border-hairline-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                        />
                        {eventInfo.requires_pin && (
                          <input
                            type="password"
                            required
                            value={pinInput}
                            onChange={(e) => setPinInput(e.target.value)}
                            placeholder="Event passcode"
                            className="h-10 w-full rounded-md border border-hairline-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                          />
                        )}
                        {gateError && <p className="text-[13px] text-status-err">{gateError}</p>}
                        <button
                          type="submit"
                          disabled={submittingGate}
                          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-ink text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                        >
                          {submittingGate && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>Send verification code</span>
                        </button>
                      </form>
                    </>
                  ) : (
                    <>
                      <h2 className="text-[16px] font-semibold text-ink">Enter 6-digit code</h2>
                      <p className="mt-1 text-[13px] text-ink-muted">
                        Sent to <span className="font-medium text-ink">{visitorEmailInput}</span>.
                      </p>
                      <form onSubmit={handleVerifyOtp} className="mt-5 space-y-3">
                        <input
                          type="text"
                          required
                          autoFocus
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={otpInput}
                          onChange={(e) =>
                            setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="000000"
                          className="h-12 w-full rounded-md border border-hairline-strong bg-surface px-3 text-center font-mono text-[20px] font-semibold tracking-[0.4em] text-ink placeholder:text-ink-subtle/60 focus:border-ink focus:outline-none"
                        />
                        {gateError && <p className="text-[13px] text-status-err">{gateError}</p>}
                        <button
                          type="submit"
                          disabled={submittingGate || otpInput.length !== 6}
                          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-ink text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                        >
                          {submittingGate && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>Verify and continue</span>
                        </button>
                      </form>

                      <div className="mt-4 flex items-center justify-between text-[12px] text-ink-muted">
                        <button
                          type="button"
                          onClick={() => {
                            setGateStep('details');
                            setGateError(null);
                            setOtpInput('');
                          }}
                          className="hover:text-ink"
                        >
                          Change email
                        </button>
                        <button
                          type="button"
                          disabled={resendCooldown > 0 || submittingGate}
                          onClick={() => handleSendOtp()}
                          className="tabular-nums hover:text-ink disabled:text-ink-subtle"
                        >
                          {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
                        </button>
                      </div>
                      <p className="mt-3 text-[12px] text-ink-subtle">
                        Check your Spam or Promotions folder if you do not see the email.
                      </p>
                    </>
                  )
                ) : (
                  <>
                    <h2 className="text-[16px] font-semibold text-ink">Passcode required</h2>
                    <p className="mt-1 text-[13px] text-ink-muted">
                      Enter the event passcode to access this gallery.
                    </p>
                    <form onSubmit={handlePinOnlySubmit} className="mt-5 space-y-3">
                      <input
                        type="password"
                        required
                        autoFocus
                        value={pinInput}
                        onChange={(e) => setPinInput(e.target.value)}
                        placeholder="Event passcode"
                        className="h-10 w-full rounded-md border border-hairline-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                      />
                      {gateError && <p className="text-[13px] text-status-err">{gateError}</p>}
                      <button
                        type="submit"
                        disabled={submittingGate}
                        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-ink text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                      >
                        {submittingGate && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Unlock gallery</span>
                      </button>
                    </form>
                  </>
                )}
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
                        {matchHasMore || matches.length < matchTotal
                          ? `${matches.length} of ${matchTotal} photos matched`
                          : `${matches.length} ${matches.length === 1 ? 'photo' : 'photos'} matched`}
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
                                  : matchHasMore
                                    ? 'Download loaded'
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
                  <>
                    {renderPhotoGrid(matches, true)}
                    {matchError && (
                      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
                        <span>{matchError}</span>
                        {lastEmbedding && lastThreshold !== null && (
                          <button
                            type="button"
                            onClick={() => runMatch(lastEmbedding, lastThreshold, matchPage + 1, true)}
                            className="font-medium underline"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    )}
                    {matchHasMore && lastEmbedding && lastThreshold !== null && (
                      <div className="mt-10 flex justify-center">
                        <button
                          type="button"
                          disabled={loadingMoreMatches}
                          onClick={() => runMatch(lastEmbedding, lastThreshold, matchPage + 1, true)}
                          className="inline-flex h-10 items-center gap-2 rounded-md border border-hairline-strong bg-surface px-6 text-[13px] font-medium text-ink transition-colors hover:border-ink disabled:opacity-50"
                        >
                          {loadingMoreMatches && <Loader2 className="h-4 w-4 animate-spin" />}
                          <span>Load more photos</span>
                        </button>
                      </div>
                    )}
                  </>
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

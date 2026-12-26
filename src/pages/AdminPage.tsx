import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import {
  Check,
  Copy,
  ExternalLink,
  FolderSync,
  Images,
  Loader2,
  Lock,
  LogOut,
  Plus,
  Settings,
  Trash2,
  Users,
} from 'lucide-react';
import { AccessLogsModal } from '../components/AccessLogsModal';
import { AdminGalleryModal } from '../components/AdminGalleryModal';
import { EventModal } from '../components/EventModal';
import { IndexingDrawer } from '../components/IndexingDrawer';
import { SetupNotice } from '../components/SetupNotice';
import { SiteHeader } from '../components/SiteHeader';
import {
  deleteAdminEvent,
  getDriveStatus,
  listAdminEvents,
  storeDriveCredentials,
} from '../lib/api';
import {
  GOOGLE_DRIVE_SCOPES,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import type { AdminEvent, DriveConnectionStatus } from '../types';

export function AdminPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [driveStatus, setDriveStatus] = useState<DriveConnectionStatus | null>(null);
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState<AdminEvent | null>(null);
  const [indexingEvent, setIndexingEvent] = useState<AdminEvent | null>(null);
  const [galleryEvent, setGalleryEvent] = useState<AdminEvent | null>(null);
  const [logsEvent, setLogsEvent] = useState<AdminEvent | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const savedRefreshTokenRef = useRef<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setLoadingData(true);
    setError(null);
    try {
      const [status, list] = await Promise.all([getDriveStatus(), listAdminEvents()]);
      setDriveStatus(status);
      setEvents(list.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace.');
    } finally {
      setLoadingData(false);
    }
  }, []);

  const syncProviderRefreshToken = useCallback(async (activeSession: Session | null) => {
    const refreshToken = activeSession?.provider_refresh_token;
    if (!activeSession || !refreshToken || savedRefreshTokenRef.current === refreshToken) {
      return;
    }
    savedRefreshTokenRef.current = refreshToken;
    try {
      const status = await storeDriveCredentials(refreshToken, activeSession.user.email);
      setDriveStatus(status);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not store Google Drive credentials.',
      );
    }
  }, []);

  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const queryParams = new URLSearchParams(window.location.search);
    const oauthError =
      hashParams.get('error_description') ?? queryParams.get('error_description');
    if (oauthError) {
      setError(oauthError.replace(/\+/g, ' '));
      window.history.replaceState({}, '', window.location.pathname);
    }

    if (!isSupabaseConfigured || !supabase) {
      setAuthReady(true);
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
      if (data.session) {
        syncProviderRefreshToken(data.session).then(loadWorkspace);
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) {
        syncProviderRefreshToken(nextSession).then(loadWorkspace);
      } else {
        setEvents([]);
        setDriveStatus(null);
      }
    });

    return () => listener.subscription.unsubscribe();
  }, [loadWorkspace, syncProviderRefreshToken]);

  if (!isSupabaseConfigured) {
    return <SetupNotice title="Admin setup required" />;
  }

  const handleGoogleSignIn = async () => {
    if (!supabase) return;
    setSigningIn(true);
    setError(null);
    const { error: oauthErr } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        scopes: GOOGLE_DRIVE_SCOPES,
        redirectTo: `${window.location.origin}/admin`,
        queryParams: {
          access_type: 'offline',
          prompt: 'consent',
        },
      },
    });
    if (oauthErr) {
      setError(oauthErr.message);
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
  };

  const handleDeleteEvent = async (ev: AdminEvent) => {
    const confirmed = window.confirm(
      `Delete "${ev.title}" and its indexed face data? Your Google Drive folder will not be touched.`,
    );
    if (!confirmed) return;
    setError(null);
    try {
      await deleteAdminEvent(ev.id);
      setEvents((prev) => prev.filter((item) => item.id !== ev.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete event.');
    }
  };

  const handleCopyShareLink = async (ev: AdminEvent) => {
    const url = `${window.location.origin}/e/${ev.slug}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(ev.id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const upsertLocalEvent = (updated: AdminEvent) => {
    setEvents((prev) => {
      const exists = prev.some((e) => e.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((e) => (e.id === updated.id ? updated : e));
    });
  };

  const totalIndexed = events.reduce((acc, ev) => acc + ev.indexed_photos, 0);
  const totalFaces = events.reduce((acc, ev) => acc + ev.total_faces, 0);
  const activeCount = events.filter((ev) => ev.is_active).length;

  if (!authReady) {
    return (
      <div className="min-h-screen bg-canvas">
        <SiteHeader />
        <div className="flex min-h-[60vh] items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-canvas">
        <SiteHeader />
        <main className="mx-auto max-w-md px-6 py-24">
          <div className="rounded-lg border border-hairline bg-surface p-8">
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
              Admin Console
            </h1>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">
              Sign in with Google to connect private Drive folders, index event photos, and manage guest access links.
            </p>
            {error && (
              <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-status-err">
                {error}
              </div>
            )}
            <button
              type="button"
              disabled={signingIn}
              onClick={handleGoogleSignIn}
              className="mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-ink text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {signingIn && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Continue with Google Drive</span>
            </button>
            <p className="mt-4 text-[12px] text-ink-subtle">
              Requests read-only access to folders you choose to index.
            </p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas">
      <SiteHeader
        rightSlot={
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="hidden items-center gap-2 rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] font-medium text-ink transition-colors hover:border-hairline-strong sm:inline-flex"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  driveStatus?.connected ? 'bg-status-ok' : 'bg-status-warn'
                }`}
              />
              <span>{driveStatus?.connected ? 'Drive connected' : 'Reconnect Drive'}</span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
            >
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Sign out</span>
            </button>
          </div>
        }
      />

      <main className="mx-auto max-w-6xl px-6 py-10">
        {/* Metrics strip */}
        <section className="grid grid-cols-2 divide-x divide-y divide-hairline overflow-hidden rounded-lg border border-hairline bg-surface sm:grid-cols-4 sm:divide-y-0">
          <div className="p-5">
            <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
              Events
            </div>
            <div className="mt-1.5 text-[24px] font-semibold tracking-[-0.025em] text-ink tabular-nums">
              {events.length}
            </div>
          </div>
          <div className="p-5">
            <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
              Indexed photos
            </div>
            <div className="mt-1.5 text-[24px] font-semibold tracking-[-0.025em] text-ink tabular-nums">
              {totalIndexed}
            </div>
          </div>
          <div className="p-5">
            <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
              Faces indexed
            </div>
            <div className="mt-1.5 text-[24px] font-semibold tracking-[-0.025em] text-ink tabular-nums">
              {totalFaces}
            </div>
          </div>
          <div className="p-5">
            <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
              Active galleries
            </div>
            <div className="mt-1.5 text-[24px] font-semibold tracking-[-0.025em] text-ink tabular-nums">
              {activeCount}
            </div>
          </div>
        </section>

        {driveStatus && !driveStatus.connected && (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50/70 px-5 py-3.5 text-[13px] text-amber-900">
            <span>
              Google Drive offline access is not connected yet. Reconnect to browse folders and serve private images.
            </span>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="h-8 rounded-md bg-ink px-3.5 text-[12px] font-medium text-white"
            >
              Connect Drive
            </button>
          </div>
        )}

        {error && (
          <div className="mt-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
            {error}
          </div>
        )}

        {/* Events header */}
        <div className="mt-9 mb-4 flex items-center justify-between gap-4">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">Events</h1>
          <button
            type="button"
            disabled={!driveStatus?.connected}
            onClick={() => setShowCreateModal(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            <span>New event</span>
          </button>
        </div>

        {/* Events list */}
        <div className="overflow-hidden rounded-lg border border-hairline bg-surface">
          {loadingData ? (
            <div className="flex h-48 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
            </div>
          ) : events.length === 0 ? (
            <div className="px-6 py-16 text-center">
              <p className="text-[14px] font-medium text-ink">No events created yet</p>
              <p className="mt-1 text-[13px] text-ink-muted">
                Create an event and choose a Google Drive folder to start indexing.
              </p>
              {driveStatus?.connected && (
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-[13px] font-medium text-white"
                >
                  <Plus className="h-4 w-4" strokeWidth={1.75} />
                  <span>Create first event</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-hairline bg-canvas text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
                    <th className="px-5 py-3">Event</th>
                    <th className="px-5 py-3">Drive folder</th>
                    <th className="px-5 py-3">Index progress</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {events.map((ev) => {
                    const pct =
                      ev.total_photos > 0
                        ? Math.round((ev.indexed_photos / ev.total_photos) * 100)
                        : 0;
                    return (
                      <tr key={ev.id} className="transition-colors hover:bg-canvas/60">
                        <td className="px-5 py-4">
                          <div className="flex items-center gap-2">
                            <span className="text-[14px] font-medium text-ink">{ev.title}</span>
                            {ev.has_pin && (
                              <span
                                title="Passcode protected"
                                className="inline-flex items-center gap-1 rounded border border-hairline px-1.5 py-0.5 text-[10px] font-medium text-ink-muted"
                              >
                                <Lock className="h-2.5 w-2.5" />
                                PIN
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[12px] text-ink-subtle">
                            /e/{ev.slug}
                          </div>
                        </td>
                        <td className="px-5 py-4 text-[13px] text-ink-muted">
                          {ev.drive_folder_name}
                        </td>
                        <td className="px-5 py-4">
                          <div className="w-36">
                            <div className="flex items-center justify-between text-[12px] text-ink tabular-nums">
                              <span>
                                {ev.indexed_photos}/{ev.total_photos}
                              </span>
                              <span className="text-ink-subtle">{ev.total_faces} faces</span>
                            </div>
                            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-hairline">
                              <div
                                className="h-full bg-ink transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-4">
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-muted">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                !ev.is_active
                                  ? 'bg-ink-subtle'
                                  : ev.indexed_photos > 0
                                    ? 'bg-status-ok'
                                    : 'bg-status-warn'
                              }`}
                            />
                            {!ev.is_active
                              ? 'Paused'
                              : ev.indexed_photos > 0
                                ? 'Ready'
                                : 'Needs index'}
                          </span>
                        </td>
                        <td className="px-5 py-4">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => setIndexingEvent(ev)}
                              title="Sync and index folder"
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink hover:border-hairline-strong"
                            >
                              <FolderSync className="h-3.5 w-3.5" strokeWidth={1.75} />
                              <span>Index</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyShareLink(ev)}
                              title="Copy invite link"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink"
                            >
                              {copiedId === ev.id ? (
                                <Check className="h-3.5 w-3.5 text-status-ok" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                              )}
                            </button>
                            <Link
                              to={`/e/${ev.slug}`}
                              title="Open gallery"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink"
                            >
                              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </Link>
                            <button
                              type="button"
                              onClick={() => setGalleryEvent(ev)}
                              title="View all photos (admin only)"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink"
                            >
                              <Images className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setLogsEvent(ev)}
                              title="Visitor access logs"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink"
                            >
                              <Users className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingEvent(ev)}
                              title="Event settings and QR"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink"
                            >
                              <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteEvent(ev)}
                              title="Delete event"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted hover:border-red-300 hover:text-status-err"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>

      {showCreateModal && (
        <EventModal
          onClose={() => setShowCreateModal(false)}
          onSaved={(created) => {
            upsertLocalEvent(created);
            setShowCreateModal(false);
            setIndexingEvent(created);
          }}
        />
      )}

      {editingEvent && (
        <EventModal
          event={editingEvent}
          onClose={() => setEditingEvent(null)}
          onSaved={(updated) => {
            upsertLocalEvent(updated);
            setEditingEvent(null);
          }}
        />
      )}

      {indexingEvent && (
        <IndexingDrawer
          event={indexingEvent}
          onEventUpdated={(updated) => {
            upsertLocalEvent(updated);
            setIndexingEvent(updated);
          }}
          onClose={() => setIndexingEvent(null)}
        />
      )}

      {galleryEvent && (
        <AdminGalleryModal
          event={galleryEvent}
          onClose={() => setGalleryEvent(null)}
        />
      )}

      {logsEvent && (
        <AccessLogsModal
          event={logsEvent}
          onClose={() => setLogsEvent(null)}
        />
      )}
    </div>
  );
}

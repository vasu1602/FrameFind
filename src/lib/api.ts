import { isSupabaseConfigured, supabase, supabaseFunctionsBaseUrl } from './supabase';
import type {
  AccessLogsResponse,
  AdminEvent,
  AllPhotosResponse,
  DriveConnectionStatus,
  DriveFolderItem,
  EmbeddingSavePayload,
  MatchResponse,
  PendingPhotoItem,
  PublicEventInfo,
  VisitorRestriction,
  VisitorSession,
} from '../types';

function assertConfigured(): void {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase environment variables are not configured.');
  }
}

async function getAccessToken(): Promise<string> {
  assertConfigured();
  const { data, error } = await supabase!.auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error('Admin session expired. Sign in again.');
  }
  return data.session.access_token;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) {
    throw new Error(data?.error ?? `Request failed (${res.status}).`);
  }
  if (!data) {
    throw new Error('Empty response from server.');
  }
  return data;
}

async function callAdmin<T>(payload: Record<string, unknown>): Promise<T> {
  const token = await getAccessToken();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/drive-admin`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<T>(res);
}

// ---------------------------------------------------------------------------
// Public Visitor API (match-faces)
// ---------------------------------------------------------------------------

export async function fetchPublicEvent(slug: string): Promise<PublicEventInfo> {
  assertConfigured();
  const res = await fetch(
    `${supabaseFunctionsBaseUrl}/match-faces?slug=${encodeURIComponent(slug.trim().toLowerCase())}`,
    { method: 'GET' },
  );
  const data = await parseJsonOrThrow<{ event: PublicEventInfo }>(res);
  return data.event;
}

export async function verifyEventPin(slug: string, pin: string): Promise<boolean> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'verify-pin',
      slug: slug.trim().toLowerCase(),
      pin: pin.trim(),
    }),
  });
  const data = await parseJsonOrThrow<{ valid: boolean }>(res);
  return data.valid;
}

export async function sendVisitorOtp(params: {
  slug: string;
  name: string;
  email: string;
  pin?: string;
}): Promise<{ sent: boolean; email: string; cooldown_seconds: number }> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'send-otp',
      slug: params.slug.trim().toLowerCase(),
      name: params.name.trim(),
      email: params.email.trim(),
      pin: params.pin?.trim() || undefined,
    }),
  });
  return parseJsonOrThrow(res);
}

export async function verifyVisitorOtp(params: {
  slug: string;
  email: string;
  code: string;
}): Promise<VisitorSession> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'verify-otp',
      slug: params.slug.trim().toLowerCase(),
      email: params.email.trim(),
      code: params.code.trim(),
    }),
  });
  const data = await parseJsonOrThrow<{
    visitor_token: string;
    visitor_name: string;
    visitor_email: string;
  }>(res);
  return {
    token: data.visitor_token,
    name: data.visitor_name,
    email: data.visitor_email,
  };
}

export async function checkVisitorSession(
  slug: string,
  visitorToken: string,
): Promise<{ valid: boolean; name?: string; email?: string; error?: string }> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'check-session',
      slug: slug.trim().toLowerCase(),
      visitor_token: visitorToken,
    }),
  });
  const data = (await res.json().catch(() => null)) as {
    valid?: boolean;
    visitor_name?: string;
    visitor_email?: string;
    error?: string;
  } | null;
  if (!res.ok) {
    return { valid: false, error: data?.error };
  }
  return {
    valid: Boolean(data?.valid),
    name: data?.visitor_name,
    email: data?.visitor_email,
  };
}

export async function logoutVisitor(slug: string, visitorToken: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'logout-visitor',
      slug: slug.trim().toLowerCase(),
      visitor_token: visitorToken,
    }),
  }).catch(() => undefined);
}

export async function matchFacesByEmbedding(params: {
  slug: string;
  embedding: number[];
  pin?: string;
  visitor_token?: string;
  threshold?: number;
  page?: number;
  page_size?: number;
}): Promise<MatchResponse> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'match',
      slug: params.slug.trim().toLowerCase(),
      embedding: params.embedding,
      pin: params.pin?.trim() || undefined,
      visitor_token: params.visitor_token || undefined,
      threshold: params.threshold,
      page: params.page ?? 1,
      page_size: params.page_size ?? 60,
    }),
  });
  return parseJsonOrThrow<MatchResponse>(res);
}

export async function fetchAdminEventPhotos(params: {
  event_id?: string;
  slug?: string;
  page?: number;
  page_size?: number;
}): Promise<AllPhotosResponse & { event_id: string }> {
  return callAdmin<AllPhotosResponse & { event_id: string }>({
    action: 'list-event-photos',
    event_id: params.event_id,
    slug: params.slug?.trim().toLowerCase(),
    page: params.page ?? 1,
    page_size: params.page_size ?? 60,
  });
}

export async function checkIsEventAdmin(slug: string): Promise<boolean> {
  if (!isSupabaseConfigured || !supabase) return false;
  const { data } = await supabase.auth.getSession();
  if (!data.session?.access_token) return false;
  try {
    const res = await fetch(`${supabaseFunctionsBaseUrl}/drive-admin`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'list-event-photos',
        slug: slug.trim().toLowerCase(),
        page: 1,
        page_size: 1,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Admin API (drive-admin)
// ---------------------------------------------------------------------------

export function getDriveStatus(): Promise<DriveConnectionStatus> {
  return callAdmin<DriveConnectionStatus>({ action: 'status' });
}

export function storeDriveCredentials(
  refreshToken: string,
  googleEmail?: string,
): Promise<DriveConnectionStatus> {
  return callAdmin<DriveConnectionStatus>({
    action: 'store-credentials',
    refresh_token: refreshToken,
    google_email: googleEmail,
  });
}

export function disconnectDrive(): Promise<{ connected: boolean }> {
  return callAdmin<{ connected: boolean }>({ action: 'disconnect-drive' });
}

export function listDriveFolders(
  parentId: string,
  search?: string,
): Promise<{ folders: DriveFolderItem[] }> {
  return callAdmin<{ folders: DriveFolderItem[] }>({
    action: 'list-folders',
    parent_id: parentId,
    search,
  });
}

export function resolveDriveFolder(folderIdOrUrl: string): Promise<{ folder: { id: string; name: string } }> {
  return callAdmin<{ folder: { id: string; name: string } }>({
    action: 'resolve-folder',
    folder_id: folderIdOrUrl,
  });
}

export function listAdminEvents(): Promise<{ events: AdminEvent[] }> {
  return callAdmin<{ events: AdminEvent[] }>({ action: 'list-events' });
}

export function createAdminEvent(input: {
  title: string;
  slug: string;
  event_date?: string | null;
  drive_folder_id: string;
  include_subfolders: boolean;
  require_visitor_info: boolean;
  pin?: string;
  match_threshold: number;
}): Promise<{ event: AdminEvent }> {
  return callAdmin<{ event: AdminEvent }>({ action: 'create-event', ...input });
}

export function updateAdminEvent(input: {
  event_id: string;
  title?: string;
  event_date?: string | null;
  include_subfolders?: boolean;
  require_visitor_info?: boolean;
  pin?: string;
  remove_pin?: boolean;
  match_threshold?: number;
  is_active?: boolean;
}): Promise<{ event: AdminEvent }> {
  return callAdmin<{ event: AdminEvent }>({ action: 'update-event', ...input });
}

export function getEventAccessLogs(eventId: string, limit = 500): Promise<AccessLogsResponse> {
  return callAdmin<AccessLogsResponse>({ action: 'get-access-logs', event_id: eventId, limit });
}

export function clearEventAccessLogs(eventId: string): Promise<{ cleared: boolean }> {
  return callAdmin<{ cleared: boolean }>({ action: 'clear-access-logs', event_id: eventId });
}

export function restrictVisitor(input: {
  event_id: string;
  email: string;
  restriction_type: 'blocked' | 'suspended';
  duration_hours?: number;
  reason?: string;
}): Promise<{ restriction: VisitorRestriction }> {
  return callAdmin<{ restriction: VisitorRestriction }>({ action: 'restrict-visitor', ...input });
}

export function unrestrictVisitor(
  eventId: string,
  email: string,
): Promise<{ restored: boolean }> {
  return callAdmin<{ restored: boolean }>({
    action: 'unrestrict-visitor',
    event_id: eventId,
    email,
  });
}

export function deleteAdminEvent(eventId: string): Promise<{ deleted: boolean }> {
  return callAdmin<{ deleted: boolean }>({ action: 'delete-event', event_id: eventId });
}

export function syncEventFolder(eventId: string): Promise<{
  added: number;
  removed: number;
  total_found: number;
  event: AdminEvent | null;
}> {
  return callAdmin({ action: 'sync-event', event_id: eventId });
}

export function getPendingPhotos(
  eventId: string,
  limit = 500,
  includeFailed = false,
): Promise<{ photos: PendingPhotoItem[] }> {
  return callAdmin({
    action: 'get-pending-photos',
    event_id: eventId,
    limit,
    include_failed: includeFailed,
  });
}

export function savePhotoEmbeddings(
  eventId: string,
  results: EmbeddingSavePayload[],
): Promise<{ saved: number; event: AdminEvent | null }> {
  return callAdmin({
    action: 'save-embeddings',
    event_id: eventId,
    results,
  });
}

export function resetEventIndex(
  eventId: string,
  failedOnly: boolean,
): Promise<{ event: AdminEvent | null }> {
  return callAdmin({
    action: 'reset-event-index',
    event_id: eventId,
    failed_only: failedOnly,
  });
}

export async function fetchAdminIndexImageBlob(eventId: string, photoId: string): Promise<Blob> {
  const token = await getAccessToken();
  const url = `${supabaseFunctionsBaseUrl}/drive-admin?action=index-image&event_id=${encodeURIComponent(eventId)}&photo_id=${encodeURIComponent(photoId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Image fetch failed (${res.status}).`);
  }
  return res.blob();
}

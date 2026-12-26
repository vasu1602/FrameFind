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

export async function registerVisitor(params: {
  slug: string;
  name: string;
  email: string;
  pin?: string;
}): Promise<VisitorSession> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'register-visitor',
      slug: params.slug.trim().toLowerCase(),
      name: params.name.trim(),
      email: params.email.trim(),
      pin: params.pin?.trim() || undefined,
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

export async function matchFacesByEmbedding(params: {
  slug: string;
  embedding: number[];
  pin?: string;
  visitor_token?: string;
  threshold?: number;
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
    }),
  });
  return parseJsonOrThrow<MatchResponse>(res);
}

export async function fetchAllEventPhotos(params: {
  slug: string;
  pin?: string;
  visitor_token?: string;
  page?: number;
  page_size?: number;
}): Promise<AllPhotosResponse> {
  assertConfigured();
  const res = await fetch(`${supabaseFunctionsBaseUrl}/match-faces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'list-all',
      slug: params.slug.trim().toLowerCase(),
      pin: params.pin?.trim() || undefined,
      visitor_token: params.visitor_token || undefined,
      page: params.page ?? 1,
      page_size: params.page_size ?? 60,
    }),
  });
  return parseJsonOrThrow<AllPhotosResponse>(res);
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
  allow_view_all: boolean;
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
  allow_view_all?: boolean;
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

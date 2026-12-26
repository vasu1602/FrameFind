import { corsHeaders, errorResponse, handleCors, jsonResponse } from '../_shared/cors.ts';
import {
  encryptText,
  getPhotoSigningSecret,
  getTokenEncryptionSecret,
  hashPin,
  signPhotoToken,
} from '../_shared/crypto.ts';
import {
  fetchDriveImageResponse,
  getDriveFolderMetadata,
  getOwnerAccessToken,
  listDriveFolders,
  listDriveImages,
} from '../_shared/google-drive.ts';
import { createAdminClient, requireAuthenticatedUser } from '../_shared/supabase.ts';

interface EventRow {
  id: string;
  owner_id: string;
  slug: string;
  title: string;
  event_date: string | null;
  drive_folder_id: string;
  drive_folder_name: string;
  include_subfolders: boolean;
  allow_view_all: boolean;
  require_visitor_info: boolean;
  pin_hash: string | null;
  match_threshold: number;
  is_active: boolean;
  total_photos: number;
  indexed_photos: number;
  failed_photos: number;
  total_faces: number;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

function serializeEvent(row: EventRow) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    event_date: row.event_date,
    drive_folder_id: row.drive_folder_id,
    drive_folder_name: row.drive_folder_name,
    include_subfolders: row.include_subfolders,
    allow_view_all: row.allow_view_all,
    require_visitor_info: row.require_visitor_info,
    has_pin: Boolean(row.pin_hash),
    match_threshold: row.match_threshold,
    is_active: row.is_active,
    total_photos: row.total_photos,
    indexed_photos: row.indexed_photos,
    failed_photos: row.failed_photos,
    total_faces: row.total_faces,
    last_synced_at: row.last_synced_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function normalizeThreshold(value: unknown, fallback = 0.52): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Number(num.toFixed(3)), 0.35), 0.7);
}

function isValidEmbedding(vec: unknown): vec is number[] {
  if (!Array.isArray(vec) || vec.length !== 128) return false;
  for (let i = 0; i < 128; i += 1) {
    const v = vec[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 5) return false;
  }
  return true;
}

function formatVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => n.toFixed(6)).join(',')}]`;
}

function extractFolderId(raw: string): string {
  const trimmed = raw.trim();
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch?.[1]) return folderMatch[1];
  const idMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idMatch?.[1]) return idMatch[1];
  return trimmed;
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const adminClient = createAdminClient();
    const auth = await requireAuthenticatedUser(req, adminClient);
    if ('error' in auth) {
      return errorResponse(auth.error, auth.status);
    }
    const { user } = auth;

    // Binary image proxy for admin-side indexing.
    if (req.method === 'GET') {
      const url = new URL(req.url);
      if (url.searchParams.get('action') !== 'index-image') {
        return errorResponse('Unsupported GET action.', 400);
      }
      const eventId = url.searchParams.get('event_id') ?? '';
      const photoId = url.searchParams.get('photo_id') ?? '';
      if (!eventId || !photoId) {
        return errorResponse('event_id and photo_id are required.', 400);
      }

      const { data: photo, error: photoErr } = await adminClient
        .from('event_photos')
        .select('id, drive_file_id, mime_type, owner_id, event_id')
        .eq('id', photoId)
        .eq('event_id', eventId)
        .eq('owner_id', user.id)
        .maybeSingle();

      if (photoErr || !photo) {
        return errorResponse('Photo not found.', 404);
      }

      const accessToken = await getOwnerAccessToken(adminClient, user.id);
      const driveRes = await fetchDriveImageResponse(accessToken, photo.drive_file_id, 'index');
      if (!driveRes.ok) {
        return errorResponse(`Drive image fetch failed (${driveRes.status}).`, 502);
      }

      const contentType = driveRes.headers.get('Content-Type') ?? photo.mime_type ?? 'image/jpeg';
      return new Response(driveRes.body, {
        status: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': contentType,
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    if (req.method !== 'POST') {
      return errorResponse('Method not allowed.', 405);
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.action !== 'string') {
      return errorResponse('Missing action.', 400);
    }

    const action = body.action;

    switch (action) {
      case 'status': {
        const { data } = await adminClient
          .from('drive_credentials')
          .select('google_email, updated_at')
          .eq('user_id', user.id)
          .maybeSingle();
        return jsonResponse({
          connected: Boolean(data),
          google_email: data?.google_email ?? user.email ?? null,
          updated_at: data?.updated_at ?? null,
        });
      }

      case 'store-credentials': {
        const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token.trim() : '';
        if (refreshToken.length < 16) {
          return errorResponse('Invalid Google refresh token.', 400);
        }
        const { ciphertext, iv } = await encryptText(refreshToken, getTokenEncryptionSecret());
        const googleEmail = typeof body.google_email === 'string' ? body.google_email : user.email ?? null;
        const { error } = await adminClient
          .from('drive_credentials')
          .upsert({
            user_id: user.id,
            google_email: googleEmail,
            encrypted_refresh_token: ciphertext,
            iv,
          });
        if (error) {
          return errorResponse(`Failed to store credentials: ${error.message}`, 500);
        }
        return jsonResponse({ connected: true, google_email: googleEmail });
      }

      case 'disconnect-drive': {
        await adminClient.from('drive_credentials').delete().eq('user_id', user.id);
        return jsonResponse({ connected: false });
      }

      case 'list-folders': {
        const parentId = typeof body.parent_id === 'string' ? body.parent_id : 'root';
        const search = typeof body.search === 'string' ? body.search : undefined;
        const accessToken = await getOwnerAccessToken(adminClient, user.id);
        const folders = await listDriveFolders(accessToken, parentId, search);
        return jsonResponse({ folders });
      }

      case 'resolve-folder': {
        const raw = typeof body.folder_id === 'string' ? body.folder_id : '';
        const folderId = extractFolderId(raw);
        if (!folderId || !/^[a-zA-Z0-9_-]{8,128}$/.test(folderId)) {
          return errorResponse('Enter a valid Google Drive folder link or ID.', 400);
        }
        const accessToken = await getOwnerAccessToken(adminClient, user.id);
        const folder = await getDriveFolderMetadata(accessToken, folderId);
        return jsonResponse({ folder });
      }

      case 'list-events': {
        const { data, error } = await adminClient
          .from('events')
          .select('*')
          .eq('owner_id', user.id)
          .order('created_at', { ascending: false });
        if (error) {
          return errorResponse(error.message, 500);
        }
        return jsonResponse({ events: (data as EventRow[]).map(serializeEvent) });
      }

      case 'create-event': {
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
        const eventDate = typeof body.event_date === 'string' && body.event_date ? body.event_date : null;
        const rawFolderId = typeof body.drive_folder_id === 'string' ? body.drive_folder_id : '';
        const folderId = extractFolderId(rawFolderId);
        const includeSubfolders = Boolean(body.include_subfolders);
        const allowViewAll = false;
        const requireVisitorInfo = body.require_visitor_info === undefined ? true : Boolean(body.require_visitor_info);
        const matchThreshold = normalizeThreshold(body.match_threshold, 0.52);
        const pin = typeof body.pin === 'string' ? body.pin.trim() : '';

        if (!title || title.length > 120) {
          return errorResponse('Event title is required (max 120 characters).', 400);
        }
        if (!SLUG_REGEX.test(slug)) {
          return errorResponse('Event code must be 3-64 lowercase letters, numbers, or hyphens.', 400);
        }
        if (!folderId) {
          return errorResponse('Select a Google Drive folder.', 400);
        }
        if (pin && (pin.length < 4 || pin.length > 16)) {
          return errorResponse('Passcode must be between 4 and 16 characters.', 400);
        }

        const accessToken = await getOwnerAccessToken(adminClient, user.id);
        const verifiedFolder = await getDriveFolderMetadata(accessToken, folderId);
        const pinHash = pin ? await hashPin(pin) : null;

        const { data, error } = await adminClient
          .from('events')
          .insert({
            owner_id: user.id,
            title,
            slug,
            event_date: eventDate,
            drive_folder_id: verifiedFolder.id,
            drive_folder_name: verifiedFolder.name,
            include_subfolders: includeSubfolders,
            allow_view_all: allowViewAll,
            require_visitor_info: requireVisitorInfo,
            pin_hash: pinHash,
            match_threshold: matchThreshold,
            is_active: true,
          })
          .select('*')
          .single();

        if (error) {
          if (error.code === '23505') {
            return errorResponse('That event code is already in use.', 409);
          }
          return errorResponse(error.message, 500);
        }
        return jsonResponse({ event: serializeEvent(data as EventRow) }, 201);
      }

      case 'update-event': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        if (!eventId) return errorResponse('event_id is required.', 400);

        const updates: Record<string, unknown> = {};
        if (typeof body.title === 'string') {
          const title = body.title.trim();
          if (!title || title.length > 120) return errorResponse('Invalid title.', 400);
          updates.title = title;
        }
        if (body.event_date === null || typeof body.event_date === 'string') {
          updates.event_date = body.event_date || null;
        }
        if (typeof body.include_subfolders === 'boolean') {
          updates.include_subfolders = body.include_subfolders;
        }
        if (typeof body.require_visitor_info === 'boolean') {
          updates.require_visitor_info = body.require_visitor_info;
        }
        if (typeof body.is_active === 'boolean') {
          updates.is_active = body.is_active;
        }
        if (body.match_threshold !== undefined) {
          updates.match_threshold = normalizeThreshold(body.match_threshold, 0.52);
        }
        if (body.remove_pin === true) {
          updates.pin_hash = null;
        } else if (typeof body.pin === 'string' && body.pin.trim().length > 0) {
          const pin = body.pin.trim();
          if (pin.length < 4 || pin.length > 16) {
            return errorResponse('Passcode must be between 4 and 16 characters.', 400);
          }
          updates.pin_hash = await hashPin(pin);
        }

        const { data, error } = await adminClient
          .from('events')
          .update(updates)
          .eq('id', eventId)
          .eq('owner_id', user.id)
          .select('*')
          .single();

        if (error || !data) {
          return errorResponse(error?.message ?? 'Event not found.', 404);
        }
        return jsonResponse({ event: serializeEvent(data as EventRow) });
      }

      case 'delete-event': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        if (!eventId) return errorResponse('event_id is required.', 400);

        const { error } = await adminClient
          .from('events')
          .delete()
          .eq('id', eventId)
          .eq('owner_id', user.id);

        if (error) return errorResponse(error.message, 500);
        return jsonResponse({ deleted: true });
      }

      case 'sync-event': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        if (!eventId) return errorResponse('event_id is required.', 400);

        const { data: event, error: evErr } = await adminClient
          .from('events')
          .select('*')
          .eq('id', eventId)
          .eq('owner_id', user.id)
          .single();

        if (evErr || !event) return errorResponse('Event not found.', 404);

        const accessToken = await getOwnerAccessToken(adminClient, user.id);
        const driveImages = await listDriveImages(
          accessToken,
          event.drive_folder_id,
          event.include_subfolders,
        );

        const { data: existingRows, error: exErr } = await adminClient
          .from('event_photos')
          .select('id, drive_file_id, drive_modified_at')
          .eq('event_id', eventId)
          .eq('owner_id', user.id);

        if (exErr) return errorResponse(exErr.message, 500);

        const existingMap = new Map<string, { id: string; drive_modified_at: string | null }>();
        for (const row of existingRows ?? []) {
          existingMap.set(row.drive_file_id, {
            id: row.id,
            drive_modified_at: row.drive_modified_at,
          });
        }

        const driveFileIds = new Set(driveImages.map((i) => i.id));
        const toDeleteIds: string[] = [];
        for (const [fid, row] of existingMap.entries()) {
          if (!driveFileIds.has(fid)) {
            toDeleteIds.push(row.id);
          }
        }

        if (toDeleteIds.length > 0) {
          for (let i = 0; i < toDeleteIds.length; i += 200) {
            const batch = toDeleteIds.slice(i, i + 200);
            await adminClient.from('event_photos').delete().in('id', batch).eq('owner_id', user.id);
          }
        }

        const upsertBatch = driveImages.map((img) => ({
          event_id: eventId,
          owner_id: user.id,
          drive_file_id: img.id,
          filename: img.name,
          mime_type: img.mimeType,
          file_size: img.size,
          width: img.width,
          height: img.height,
          drive_modified_at: img.modifiedTime,
        }));

        let added = 0;
        for (const img of driveImages) {
          if (!existingMap.has(img.id)) added += 1;
        }

        for (let i = 0; i < upsertBatch.length; i += 250) {
          const chunk = upsertBatch.slice(i, i + 250);
          const { error: upErr } = await adminClient
            .from('event_photos')
            .upsert(chunk, { onConflict: 'event_id,drive_file_id' });
          if (upErr) return errorResponse(upErr.message, 500);
        }

        await adminClient
          .from('events')
          .update({ last_synced_at: new Date().toISOString() })
          .eq('id', eventId)
          .eq('owner_id', user.id);

        await adminClient.rpc('refresh_event_counts', { p_event_id: eventId });

        const { data: updatedEvent } = await adminClient
          .from('events')
          .select('*')
          .eq('id', eventId)
          .single();

        return jsonResponse({
          added,
          removed: toDeleteIds.length,
          total_found: driveImages.length,
          event: updatedEvent ? serializeEvent(updatedEvent as EventRow) : null,
        });
      }

      case 'get-pending-photos': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const limit = Math.min(Math.max(Number(body.limit) || 200, 1), 1000);
        const includeFailed = Boolean(body.include_failed);
        if (!eventId) return errorResponse('event_id is required.', 400);

        const statuses = includeFailed ? ['pending', 'failed'] : ['pending'];
        const { data, error } = await adminClient
          .from('event_photos')
          .select('id, filename, mime_type, index_status')
          .eq('event_id', eventId)
          .eq('owner_id', user.id)
          .in('index_status', statuses)
          .order('created_at', { ascending: true })
          .limit(limit);

        if (error) return errorResponse(error.message, 500);
        return jsonResponse({ photos: data ?? [] });
      }

      case 'save-embeddings': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const results = Array.isArray(body.results) ? body.results : [];
        if (!eventId || results.length === 0) {
          return errorResponse('event_id and non-empty results array are required.', 400);
        }
        if (results.length > 50) {
          return errorResponse('Batch size exceeds 50 photos.', 400);
        }

        const { data: event } = await adminClient
          .from('events')
          .select('id')
          .eq('id', eventId)
          .eq('owner_id', user.id)
          .maybeSingle();

        if (!event) return errorResponse('Event not found.', 404);

        const photoIds = results
          .map((r) => (r && typeof r === 'object' ? String((r as Record<string, unknown>).photo_id ?? '') : ''))
          .filter(Boolean);

        const { data: ownedPhotos } = await adminClient
          .from('event_photos')
          .select('id')
          .eq('event_id', eventId)
          .eq('owner_id', user.id)
          .in('id', photoIds);

        const validPhotoSet = new Set((ownedPhotos ?? []).map((p) => p.id));

        for (const rawItem of results) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const item = rawItem as Record<string, unknown>;
          const photoId = typeof item.photo_id === 'string' ? item.photo_id : '';
          if (!validPhotoSet.has(photoId)) continue;

          const status = item.status === 'indexed' || item.status === 'failed' || item.status === 'skipped'
            ? item.status
            : 'failed';

          if (status === 'indexed') {
            const faces = Array.isArray(item.faces) ? item.faces : [];
            const validRows: Array<{
              event_id: string;
              photo_id: string;
              owner_id: string;
              embedding: string;
              box_x: number | null;
              box_y: number | null;
              box_w: number | null;
              box_h: number | null;
              detection_score: number;
            }> = [];

            for (const rawFace of faces) {
              if (!rawFace || typeof rawFace !== 'object') continue;
              const f = rawFace as Record<string, unknown>;
              if (!isValidEmbedding(f.embedding)) continue;
              const score = Number(f.detection_score);
              if (!Number.isFinite(score) || score < 0 || score > 1) continue;

              validRows.push({
                event_id: eventId,
                photo_id: photoId,
                owner_id: user.id,
                embedding: formatVectorLiteral(f.embedding),
                box_x: typeof f.box_x === 'number' && Number.isFinite(f.box_x) ? f.box_x : null,
                box_y: typeof f.box_y === 'number' && Number.isFinite(f.box_y) ? f.box_y : null,
                box_w: typeof f.box_w === 'number' && Number.isFinite(f.box_w) ? f.box_w : null,
                box_h: typeof f.box_h === 'number' && Number.isFinite(f.box_h) ? f.box_h : null,
                detection_score: score,
              });
            }

            await adminClient
              .from('face_embeddings')
              .delete()
              .eq('photo_id', photoId)
              .eq('owner_id', user.id);

            if (validRows.length > 0) {
              const { error: insErr } = await adminClient.from('face_embeddings').insert(validRows);
              if (insErr) {
                return errorResponse(`Failed to save face embeddings: ${insErr.message}`, 500);
              }
            }

            const photoUpdate: Record<string, unknown> = {
              index_status: 'indexed',
              index_error: null,
              face_count: validRows.length,
              indexed_at: new Date().toISOString(),
            };
            if (typeof item.width === 'number' && item.width > 0) {
              photoUpdate.width = Math.round(item.width);
            }
            if (typeof item.height === 'number' && item.height > 0) {
              photoUpdate.height = Math.round(item.height);
            }

            await adminClient
              .from('event_photos')
              .update(photoUpdate)
              .eq('id', photoId)
              .eq('owner_id', user.id);
          } else {
            await adminClient
              .from('event_photos')
              .update({
                index_status: status,
                index_error: typeof item.error === 'string' ? item.error.slice(0, 300) : null,
                indexed_at: new Date().toISOString(),
              })
              .eq('id', photoId)
              .eq('owner_id', user.id);
          }
        }

        await adminClient.rpc('refresh_event_counts', { p_event_id: eventId });
        const { data: updatedEvent } = await adminClient
          .from('events')
          .select('*')
          .eq('id', eventId)
          .single();

        return jsonResponse({
          saved: validPhotoSet.size,
          event: updatedEvent ? serializeEvent(updatedEvent as EventRow) : null,
        });
      }

      case 'reset-event-index': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const failedOnly = Boolean(body.failed_only);
        if (!eventId) return errorResponse('event_id is required.', 400);

        if (failedOnly) {
          await adminClient
            .from('event_photos')
            .update({ index_status: 'pending', index_error: null })
            .eq('event_id', eventId)
            .eq('owner_id', user.id)
            .eq('index_status', 'failed');
        } else {
          await adminClient
            .from('face_embeddings')
            .delete()
            .eq('event_id', eventId)
            .eq('owner_id', user.id);
          await adminClient
            .from('event_photos')
            .update({ index_status: 'pending', index_error: null, face_count: 0, indexed_at: null })
            .eq('event_id', eventId)
            .eq('owner_id', user.id);
        }

        await adminClient.rpc('refresh_event_counts', { p_event_id: eventId });
        const { data: updatedEvent } = await adminClient
          .from('events')
          .select('*')
          .eq('id', eventId)
          .single();

        return jsonResponse({
          event: updatedEvent ? serializeEvent(updatedEvent as EventRow) : null,
        });
      }

      case 'get-access-logs': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const limit = Math.min(Math.max(Number(body.limit) || 500, 1), 1000);
        if (!eventId) return errorResponse('event_id is required.', 400);

        const { data: ev } = await adminClient
          .from('events')
          .select('id')
          .eq('id', eventId)
          .eq('owner_id', user.id)
          .maybeSingle();
        if (!ev) return errorResponse('Event not found.', 404);

        const [{ data: logs, error: logErr }, { data: restrictions, error: restErr }] = await Promise.all([
          adminClient
            .from('event_access_logs')
            .select('id, visitor_name, visitor_email, action, matched_count, email_verified, user_agent, created_at')
            .eq('event_id', eventId)
            .eq('owner_id', user.id)
            .order('created_at', { ascending: false })
            .limit(limit),
          adminClient
            .from('event_visitor_restrictions')
            .select('id, email, restriction_type, expires_at, reason, created_at, updated_at')
            .eq('event_id', eventId)
            .eq('owner_id', user.id)
            .order('updated_at', { ascending: false }),
        ]);

        if (logErr) return errorResponse(logErr.message, 500);
        if (restErr) return errorResponse(restErr.message, 500);

        const nowMs = Date.now();
        const activeRestrictions = (restrictions ?? []).filter(
          (r) => r.restriction_type === 'blocked' || (r.expires_at && new Date(r.expires_at).getTime() > nowMs),
        );
        const rows = logs ?? [];
        const uniqueEmails = new Set(rows.map((r) => String(r.visitor_email).toLowerCase()));
        return jsonResponse({
          unique_visitors: uniqueEmails.size,
          total_entries: rows.length,
          logs: rows,
          restrictions: activeRestrictions,
        });
      }

      case 'restrict-visitor': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const restrictionType = body.restriction_type === 'suspended' ? 'suspended' : 'blocked';
        const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;
        if (!eventId) return errorResponse('event_id is required.', 400);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 160) {
          return errorResponse('Enter a valid email address.', 400);
        }

        const { data: ev } = await adminClient
          .from('events')
          .select('id')
          .eq('id', eventId)
          .eq('owner_id', user.id)
          .maybeSingle();
        if (!ev) return errorResponse('Event not found.', 404);

        let expiresAt: string | null = null;
        if (restrictionType === 'suspended') {
          const durationHours = Number(body.duration_hours);
          if (!Number.isFinite(durationHours) || durationHours < 0.25 || durationHours > 24 * 365) {
            return errorResponse('Choose a valid suspension duration.', 400);
          }
          expiresAt = new Date(Date.now() + durationHours * 60 * 60 * 1000).toISOString();
        }

        const { data: saved, error: upErr } = await adminClient
          .from('event_visitor_restrictions')
          .upsert(
            {
              event_id: eventId,
              owner_id: user.id,
              email,
              restriction_type: restrictionType,
              expires_at: expiresAt,
              reason,
            },
            { onConflict: 'event_id,email' },
          )
          .select('id, email, restriction_type, expires_at, reason, created_at, updated_at')
          .single();
        if (upErr) return errorResponse(upErr.message, 500);

        // Immediately revoke all active sessions and pending OTP challenges for this email on this event.
        await Promise.all([
          adminClient
            .from('visitor_sessions')
            .update({ revoked_at: new Date().toISOString() })
            .eq('event_id', eventId)
            .eq('owner_id', user.id)
            .eq('visitor_email', email)
            .is('revoked_at', null),
          adminClient
            .from('email_otp_challenges')
            .delete()
            .eq('event_id', eventId)
            .eq('email', email),
        ]);

        return jsonResponse({ restriction: saved });
      }

      case 'unrestrict-visitor': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (!eventId || !email) return errorResponse('event_id and email are required.', 400);

        const { error: delErr } = await adminClient
          .from('event_visitor_restrictions')
          .delete()
          .eq('event_id', eventId)
          .eq('owner_id', user.id)
          .eq('email', email);
        if (delErr) return errorResponse(delErr.message, 500);
        return jsonResponse({ restored: true });
      }

      case 'list-event-photos': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
        if (!eventId && !slug) return errorResponse('event_id or slug is required.', 400);

        let evQuery = adminClient
          .from('events')
          .select('id, owner_id, slug, title')
          .eq('owner_id', user.id);
        evQuery = eventId ? evQuery.eq('id', eventId) : evQuery.eq('slug', slug);

        const { data: ev } = await evQuery.maybeSingle();
        if (!ev) return errorResponse('Event not found.', 404);

        const page = Math.max(1, Math.floor(Number(body.page) || 1));
        const pageSize = Math.min(Math.max(Math.floor(Number(body.page_size) || 60), 1), 120);
        const from = (page - 1) * pageSize;
        const to = from + pageSize - 1;

        const { data: rows, error: listErr, count } = await adminClient
          .from('event_photos')
          .select('id, drive_file_id, filename, mime_type, width, height', { count: 'exact' })
          .eq('event_id', ev.id)
          .eq('owner_id', user.id)
          .order('filename', { ascending: true })
          .range(from, to);

        if (listErr) return errorResponse(listErr.message, 500);

        const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
        const proxyBase = `${supabaseUrl}/functions/v1/photo-proxy`;
        const signingSecret = getPhotoSigningSecret();
        const exp = Math.floor(Date.now() / 1000) + 30 * 60;

        const photos = await Promise.all(
          (rows ?? []).map(async (row) => {
            const token = await signPhotoToken(
              {
                eid: ev.id,
                pid: row.id,
                fid: row.drive_file_id,
                oid: ev.owner_id,
                fn: row.filename,
                mt: row.mime_type,
                exp,
              },
              signingSecret,
            );
            const encoded = encodeURIComponent(token);
            return {
              id: row.id,
              filename: row.filename,
              mime_type: row.mime_type,
              width: row.width,
              height: row.height,
              distance: null,
              similarity: null,
              thumb_url: `${proxyBase}?token=${encoded}&size=thumb`,
              full_url: `${proxyBase}?token=${encoded}&size=full`,
              download_url: `${proxyBase}?token=${encoded}&size=download`,
            };
          }),
        );

        const total = count ?? photos.length;
        return jsonResponse({
          event_id: ev.id,
          total_count: total,
          page,
          page_size: pageSize,
          has_more: from + photos.length < total,
          expires_at: new Date(exp * 1000).toISOString(),
          photos,
        });
      }

      case 'clear-access-logs': {
        const eventId = typeof body.event_id === 'string' ? body.event_id : '';
        if (!eventId) return errorResponse('event_id is required.', 400);

        const { error: delErr } = await adminClient
          .from('event_access_logs')
          .delete()
          .eq('event_id', eventId)
          .eq('owner_id', user.id);

        if (delErr) return errorResponse(delErr.message, 500);
        return jsonResponse({ cleared: true });
      }

      default:
        return errorResponse(`Unknown action: ${action}`, 400);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error.';
    return errorResponse(message, 500);
  }
});

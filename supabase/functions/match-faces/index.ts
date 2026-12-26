import { errorResponse, handleCors, jsonResponse } from '../_shared/cors.ts';
import {
  getPhotoSigningSecret,
  sha256Hex,
  signPhotoToken,
  verifyPin,
} from '../_shared/crypto.ts';
import { createAdminClient } from '../_shared/supabase.ts';

const PIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_MAX_ATTEMPTS = 10;
const TOKEN_TTL_SECONDS = 30 * 60; // 30 minutes

function isValidEmbedding(vec: unknown): vec is number[] {
  if (!Array.isArray(vec) || vec.length !== 128) return false;
  for (let i = 0; i < 128; i += 1) {
    const v = vec[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 5) return false;
  }
  return true;
}

function getClientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip') ?? 'unknown';
}

function distanceToSimilarity(distance: number): number {
  // Maps L2 distances on face-api 128-d vectors cleanly to an intuitive 0..99% confidence display.
  const score = Math.max(0, Math.min(99, Math.round((1 - distance / 1.1) * 100)));
  return score;
}

async function checkPinRateLimit(
  adminClient: ReturnType<typeof createAdminClient>,
  eventId: string,
  ipHash: string,
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const { data } = await adminClient
    .from('pin_attempts')
    .select('attempts, window_start')
    .eq('event_id', eventId)
    .eq('ip_hash', ipHash)
    .maybeSingle();

  if (!data) return { allowed: true };

  const elapsed = Date.now() - new Date(data.window_start).getTime();
  if (elapsed > PIN_WINDOW_MS) {
    await adminClient
      .from('pin_attempts')
      .delete()
      .eq('event_id', eventId)
      .eq('ip_hash', ipHash);
    return { allowed: true };
  }

  if (data.attempts >= PIN_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((PIN_WINDOW_MS - elapsed) / 1000) };
  }

  return { allowed: true };
}

async function recordPinFailure(
  adminClient: ReturnType<typeof createAdminClient>,
  eventId: string,
  ipHash: string,
): Promise<void> {
  const { data } = await adminClient
    .from('pin_attempts')
    .select('attempts, window_start')
    .eq('event_id', eventId)
    .eq('ip_hash', ipHash)
    .maybeSingle();

  const nowIso = new Date().toISOString();
  if (!data || Date.now() - new Date(data.window_start).getTime() > PIN_WINDOW_MS) {
    await adminClient.from('pin_attempts').upsert({
      event_id: eventId,
      ip_hash: ipHash,
      attempts: 1,
      window_start: nowIso,
    });
    return;
  }

  await adminClient
    .from('pin_attempts')
    .update({ attempts: data.attempts + 1 })
    .eq('event_id', eventId)
    .eq('ip_hash', ipHash);
}

interface MatchedPhotoRow {
  photo_id: string;
  drive_file_id: string;
  filename: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  best_distance: number;
  box_x: number | null;
  box_y: number | null;
  box_w: number | null;
  box_h: number | null;
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const adminClient = createAdminClient();

    // GET ?slug=<slug> -> public safe metadata only (no owner_id, folder_id, or pin_hash).
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const slug = (url.searchParams.get('slug') ?? '').trim().toLowerCase();
      if (!slug) return errorResponse('Event code is required.', 400);

      const { data: event, error } = await adminClient
        .from('events')
        .select('id, slug, title, event_date, pin_hash, match_threshold, indexed_photos, total_photos, allow_view_all, is_active')
        .eq('slug', slug)
        .maybeSingle();

      if (error || !event || !event.is_active) {
        return errorResponse('Event not found or inactive.', 404);
      }

      return jsonResponse({
        event: {
          slug: event.slug,
          title: event.title,
          event_date: event.event_date,
          requires_pin: Boolean(event.pin_hash),
          match_threshold: event.match_threshold,
          indexed_photos: event.indexed_photos,
          total_photos: event.total_photos,
          allow_view_all: Boolean(event.allow_view_all),
        },
      });
    }

    if (req.method !== 'POST') {
      return errorResponse('Method not allowed.', 405);
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return errorResponse('Invalid JSON payload.', 400);

    const action = typeof body.action === 'string' ? body.action : 'match';
    const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
    if (!slug) return errorResponse('Event code is required.', 400);

    const { data: event, error: evErr } = await adminClient
      .from('events')
      .select('id, owner_id, slug, title, pin_hash, match_threshold, is_active, indexed_photos, total_photos, allow_view_all')
      .eq('slug', slug)
      .maybeSingle();

    if (evErr || !event || !event.is_active) {
      return errorResponse('Event not found or inactive.', 404);
    }

    const ipHash = await sha256Hex(`${getClientIp(req)}:${event.id}`);

    if (event.pin_hash) {
      const rate = await checkPinRateLimit(adminClient, event.id, ipHash);
      if (!rate.allowed) {
        return errorResponse(
          `Too many incorrect passcodes. Try again in ${Math.ceil((rate.retryAfterSec ?? 60) / 60)} min.`,
          429,
        );
      }

      const suppliedPin = typeof body.pin === 'string' ? body.pin.trim() : '';
      const valid = suppliedPin.length > 0 && (await verifyPin(suppliedPin, event.pin_hash));
      if (!valid) {
        await recordPinFailure(adminClient, event.id, ipHash);
        return errorResponse('Invalid event passcode.', 403);
      }

      await adminClient
        .from('pin_attempts')
        .delete()
        .eq('event_id', event.id)
        .eq('ip_hash', ipHash);
    }

    if (action === 'verify-pin') {
      return jsonResponse({ valid: true });
    }

    if (action === 'list-all') {
      if (!event.allow_view_all) {
        return errorResponse('Viewing all photos is disabled for this event.', 403);
      }

      const page = Math.max(1, Math.floor(Number(body.page) || 1));
      const pageSize = Math.min(Math.max(Math.floor(Number(body.page_size) || 60), 1), 120);
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const { data: rows, error: listErr, count } = await adminClient
        .from('event_photos')
        .select('id, drive_file_id, filename, mime_type, width, height', { count: 'exact' })
        .eq('event_id', event.id)
        .order('filename', { ascending: true })
        .range(from, to);

      if (listErr) {
        return errorResponse(`Failed to load event photos: ${listErr.message}`, 500);
      }

      const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
      const proxyBase = `${supabaseUrl}/functions/v1/photo-proxy`;
      const signingSecret = getPhotoSigningSecret();
      const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;

      const photos = await Promise.all(
        (rows ?? []).map(async (row) => {
          const token = await signPhotoToken(
            {
              eid: event.id,
              pid: row.id,
              fid: row.drive_file_id,
              oid: event.owner_id,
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
        total_count: total,
        page,
        page_size: pageSize,
        has_more: from + photos.length < total,
        expires_at: new Date(exp * 1000).toISOString(),
        photos,
      });
    }

    if (action !== 'match') {
      return errorResponse('Unsupported action.', 400);
    }

    if (!isValidEmbedding(body.embedding)) {
      return errorResponse('Invalid face descriptor payload.', 400);
    }

    // Clamp visitor threshold tightly around event policy to prevent dumping unrelated photos.
    const maxAllowed = Math.min(event.match_threshold + 0.08, 0.62);
    const requestedThreshold = Number(body.threshold);
    const effectiveThreshold = Number.isFinite(requestedThreshold)
      ? Math.min(Math.max(requestedThreshold, 0.35), maxAllowed)
      : event.match_threshold;

    const vectorLiteral = `[${body.embedding.map((n) => n.toFixed(6)).join(',')}]`;

    const { data: matches, error: matchErr } = await adminClient.rpc('match_event_faces', {
      p_event_id: event.id,
      p_query_embedding: vectorLiteral,
      p_distance_threshold: effectiveThreshold,
      p_max_results: 300,
    });

    if (matchErr) {
      return errorResponse(`Face matching failed: ${matchErr.message}`, 500);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const proxyBase = `${supabaseUrl}/functions/v1/photo-proxy`;
    const signingSecret = getPhotoSigningSecret();
    const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;

    const rows = (matches ?? []) as MatchedPhotoRow[];
    const photos = await Promise.all(
      rows.map(async (row) => {
        const token = await signPhotoToken(
          {
            eid: event.id,
            pid: row.photo_id,
            fid: row.drive_file_id,
            oid: event.owner_id,
            fn: row.filename,
            mt: row.mime_type,
            exp,
          },
          signingSecret,
        );
        const encoded = encodeURIComponent(token);
        return {
          id: row.photo_id,
          filename: row.filename,
          mime_type: row.mime_type,
          width: row.width,
          height: row.height,
          distance: Number(row.best_distance.toFixed(4)),
          similarity: distanceToSimilarity(row.best_distance),
          thumb_url: `${proxyBase}?token=${encoded}&size=thumb`,
          full_url: `${proxyBase}?token=${encoded}&size=full`,
          download_url: `${proxyBase}?token=${encoded}&size=download`,
        };
      }),
    );

    return jsonResponse({
      matched_count: photos.length,
      threshold_used: effectiveThreshold,
      expires_at: new Date(exp * 1000).toISOString(),
      photos,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error.';
    return errorResponse(message, 500);
  }
});

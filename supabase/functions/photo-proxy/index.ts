import { corsHeaders, errorResponse, handleCors } from '../_shared/cors.ts';
import { getPhotoSigningSecret, verifyPhotoToken } from '../_shared/crypto.ts';
import { fetchDriveImageResponse, getOwnerAccessToken } from '../_shared/google-drive.ts';
import { createAdminClient } from '../_shared/supabase.ts';

// Short-lived per-isolate cache so rendering a gallery of thumbnails reuses the Google OAuth access token.
const tokenCache = new Map<string, { accessToken: string; expiresAt: number }>();
const CACHE_TTL_MS = 40 * 60 * 1000;

async function getCachedOwnerToken(ownerId: string): Promise<string> {
  const cached = tokenCache.get(ownerId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.accessToken;
  }
  const adminClient = createAdminClient();
  const accessToken = await getOwnerAccessToken(adminClient, ownerId);
  tokenCache.set(ownerId, { accessToken, expiresAt: Date.now() + CACHE_TTL_MS });
  return accessToken;
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/["\\\r\n]/g, '_').trim();
  return cleaned || 'photo.jpg';
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'GET') {
    return errorResponse('Method not allowed.', 405);
  }

  try {
    const url = new URL(req.url);
    const token = url.searchParams.get('token') ?? '';
    const sizeParam = url.searchParams.get('size') ?? 'thumb';
    const mode = sizeParam === 'download' ? 'download' : sizeParam === 'full' ? 'full' : 'thumb';

    if (!token) {
      return errorResponse('Missing photo token.', 401);
    }

    const payload = await verifyPhotoToken(token, getPhotoSigningSecret());
    if (!payload) {
      return errorResponse('Photo link is invalid or expired. Scan your selfie again.', 401);
    }

    let accessToken = await getCachedOwnerToken(payload.oid);
    let driveRes = await fetchDriveImageResponse(accessToken, payload.fid, mode);

    // Retry once if Google invalidated the cached access token early.
    if (driveRes.status === 401) {
      tokenCache.delete(payload.oid);
      accessToken = await getCachedOwnerToken(payload.oid);
      driveRes = await fetchDriveImageResponse(accessToken, payload.fid, mode);
    }

    if (!driveRes.ok) {
      return errorResponse('Unable to load photo from Drive.', 502);
    }

    const contentType = driveRes.headers.get('Content-Type') ?? payload.mt ?? 'image/jpeg';
    const headers: Record<string, string> = {
      ...corsHeaders,
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=1800',
    };

    if (mode === 'download') {
      headers['Content-Disposition'] = `attachment; filename="${sanitizeFilename(payload.fn)}"`;
    }

    return new Response(driveRes.body, {
      status: 200,
      headers,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to stream photo.';
    return errorResponse(message, 500);
  }
});

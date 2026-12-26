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
const TOKEN_TTL_SECONDS = 30 * 60;
const OTP_EXPIRY_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_HOUR_WINDOW_MS = 60 * 60 * 1000;
const OTP_MAX_SENDS_PER_HOUR = 5;
const OTP_MAX_VERIFY_ATTEMPTS = 5;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

function sanitizeUserAgent(req: Request): string | null {
  const ua = req.headers.get('user-agent');
  return ua ? ua.slice(0, 250) : null;
}

function distanceToSimilarity(distance: number): number {
  return Math.max(0, Math.min(99, Math.round((1 - distance / 1.1) * 100)));
}

function generateSixDigitOtp(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0] % 1_000_000).padStart(6, '0');
}

function generateRandomHex(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function checkEmailRestriction(
  adminClient: ReturnType<typeof createAdminClient>,
  eventId: string,
  email: string,
): Promise<{ restricted: false } | { restricted: true; message: string }> {
  const { data } = await adminClient
    .from('event_visitor_restrictions')
    .select('id, restriction_type, expires_at')
    .eq('event_id', eventId)
    .eq('email', email)
    .maybeSingle();

  if (!data) return { restricted: false };

  if (data.restriction_type === 'blocked') {
    return {
      restricted: true,
      message: 'Access to this event has been blocked for this email address.',
    };
  }

  if (data.expires_at) {
    const expMs = new Date(data.expires_at).getTime();
    if (expMs > Date.now()) {
      const formatted = new Date(expMs).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
      return {
        restricted: true,
        message: `Access for this email is temporarily suspended until ${formatted}.`,
      };
    }
    // Expired suspension — clean up automatically.
    await adminClient.from('event_visitor_restrictions').delete().eq('id', data.id);
  }

  return { restricted: false };
}

async function sendOtpEmailViaBrevo(params: {
  toEmail: string;
  toName: string;
  eventTitle: string;
  code: string;
}): Promise<void> {
  const apiKey = Deno.env.get('BREVO_API_KEY');
  const senderEmail = Deno.env.get('BREVO_SENDER_EMAIL');
  const senderName = Deno.env.get('BREVO_SENDER_NAME') || 'FrameFind';

  if (!apiKey || !senderEmail) {
    throw new Error('Email verification is not configured on the server.');
  }

  const safeEventTitle = escapeHtml(params.eventTitle);
  const safeName = escapeHtml(params.toName);

  const htmlContent = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#fafafa; padding:32px 16px; color:#111111;">
      <div style="max-width:440px; margin:0 auto; background:#ffffff; border:1px solid #e6e6e6; border-radius:8px; padding:32px;">
        <p style="margin:0 0 8px; font-size:13px; color:#5f5f5f; font-weight:500;">FrameFind</p>
        <h1 style="margin:0 0 12px; font-size:20px; font-weight:600; letter-spacing:-0.02em;">Verification code</h1>
        <p style="margin:0 0 24px; font-size:14px; line-height:1.5; color:#5f5f5f;">
          Hi ${safeName}, use this code to access <strong>${safeEventTitle}</strong>. It expires in 10 minutes.
        </p>
        <div style="background:#fafafa; border:1px solid #e6e6e6; border-radius:6px; padding:18px; text-align:center; font-size:30px; font-weight:600; letter-spacing:8px; font-variant-numeric:tabular-nums; color:#111111;">
          ${params.code}
        </div>
        <p style="margin:24px 0 0; font-size:12px; color:#8c8c8c;">
          If you did not request this code, you can ignore this email.
        </p>
      </div>
    </div>
  `.trim();

  const textContent = `Hi ${params.toName}, your FrameFind verification code for ${params.eventTitle} is ${params.code}. It expires in 10 minutes.`;

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [{ email: params.toEmail, name: params.toName }],
      subject: `${params.code} is your verification code for ${params.eventTitle}`,
      htmlContent,
      textContent,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to send verification email (${res.status}): ${errText.slice(0, 180)}`);
  }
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
    await adminClient.from('pin_attempts').delete().eq('event_id', eventId).eq('ip_hash', ipHash);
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
    await adminClient.from('pin_attempts').upsert({ event_id: eventId, ip_hash: ipHash, attempts: 1, window_start: nowIso });
    return;
  }
  await adminClient.from('pin_attempts').update({ attempts: data.attempts + 1 }).eq('event_id', eventId).eq('ip_hash', ipHash);
}

interface MatchedPhotoRow {
  photo_id: string;
  drive_file_id: string;
  filename: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  best_distance: number;
  total_count: number | string;
}

interface ValidatedSession {
  id: string;
  visitor_name: string;
  visitor_email: string;
}

async function resolveVisitorSession(
  adminClient: ReturnType<typeof createAdminClient>,
  eventId: string,
  rawToken: string,
): Promise<{ session: ValidatedSession | null; restrictionMessage?: string }> {
  if (!rawToken) return { session: null };
  const tokenHash = await sha256Hex(rawToken);
  const { data } = await adminClient
    .from('visitor_sessions')
    .select('id, visitor_name, visitor_email, revoked_at')
    .eq('token_hash', tokenHash)
    .eq('event_id', eventId)
    .maybeSingle();

  if (!data || data.revoked_at) return { session: null };

  const restriction = await checkEmailRestriction(adminClient, eventId, data.visitor_email);
  if (restriction.restricted) {
    await adminClient
      .from('visitor_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', data.id);
    return { session: null, restrictionMessage: restriction.message };
  }

  await adminClient
    .from('visitor_sessions')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', data.id);

  return {
    session: {
      id: data.id,
      visitor_name: data.visitor_name,
      visitor_email: data.visitor_email,
    },
  };
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const adminClient = createAdminClient();

    if (req.method === 'GET') {
      const url = new URL(req.url);
      const slug = (url.searchParams.get('slug') ?? '').trim().toLowerCase();
      if (!slug) return errorResponse('Event code is required.', 400);

      const { data: event, error } = await adminClient
        .from('events')
        .select('id, slug, title, event_date, pin_hash, match_threshold, indexed_photos, total_photos, allow_view_all, require_visitor_info, is_active')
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
          require_visitor_info: Boolean(event.require_visitor_info),
        },
      });
    }

    if (req.method !== 'POST') return errorResponse('Method not allowed.', 405);

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return errorResponse('Invalid JSON payload.', 400);

    const action = typeof body.action === 'string' ? body.action : 'match';
    const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
    if (!slug) return errorResponse('Event code is required.', 400);

    const { data: event, error: evErr } = await adminClient
      .from('events')
      .select('id, owner_id, slug, title, pin_hash, match_threshold, is_active, indexed_photos, total_photos, allow_view_all, require_visitor_info')
      .eq('slug', slug)
      .maybeSingle();

    if (evErr || !event || !event.is_active) {
      return errorResponse('Event not found or inactive.', 404);
    }

    const ipHash = await sha256Hex(`${getClientIp(req)}:${event.id}`);
    const userAgent = sanitizeUserAgent(req);
    const rawVisitorToken = typeof body.visitor_token === 'string' ? body.visitor_token.trim() : '';

    // Logout action revokes the visitor session server-side immediately.
    if (action === 'logout-visitor') {
      if (rawVisitorToken) {
        const tokenHash = await sha256Hex(rawVisitorToken);
        await adminClient
          .from('visitor_sessions')
          .update({ revoked_at: new Date().toISOString() })
          .eq('token_hash', tokenHash)
          .eq('event_id', event.id);
      }
      return jsonResponse({ logged_out: true });
    }

    // Check persistent visitor session across refreshes/reopens.
    if (action === 'check-session') {
      const resolved = await resolveVisitorSession(adminClient, event.id, rawVisitorToken);
      if (resolved.restrictionMessage) {
        return jsonResponse({ valid: false, error: resolved.restrictionMessage }, 403);
      }
      if (!resolved.session) {
        return jsonResponse({ valid: false });
      }
      return jsonResponse({
        valid: true,
        visitor_name: resolved.session.visitor_name,
        visitor_email: resolved.session.visitor_email,
      });
    }

    // Send 6-digit OTP to visitor email via Brevo.
    if (action === 'send-otp') {
      const visitorName = typeof body.name === 'string' ? body.name.trim() : '';
      const visitorEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!visitorName || visitorName.length > 100) {
        return errorResponse('Enter your full name (max 100 characters).', 400);
      }
      if (!EMAIL_REGEX.test(visitorEmail) || visitorEmail.length > 160) {
        return errorResponse('Enter a valid email address.', 400);
      }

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
        await adminClient.from('pin_attempts').delete().eq('event_id', event.id).eq('ip_hash', ipHash);
      }

      const restriction = await checkEmailRestriction(adminClient, event.id, visitorEmail);
      if (restriction.restricted) {
        return errorResponse(restriction.message, 403);
      }

      const nowMs = Date.now();
      const { data: existing } = await adminClient
        .from('email_otp_challenges')
        .select('last_sent_at, send_count, window_start')
        .eq('event_id', event.id)
        .eq('email', visitorEmail)
        .maybeSingle();

      let nextSendCount = 1;
      let nextWindowStart = new Date(nowMs).toISOString();

      if (existing) {
        const sinceLastMs = nowMs - new Date(existing.last_sent_at).getTime();
        if (sinceLastMs < OTP_RESEND_COOLDOWN_MS) {
          const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - sinceLastMs) / 1000);
          return errorResponse(`Please wait ${waitSec}s before requesting another code.`, 429);
        }
        const windowAgeMs = nowMs - new Date(existing.window_start).getTime();
        if (windowAgeMs < OTP_HOUR_WINDOW_MS) {
          if (existing.send_count >= OTP_MAX_SENDS_PER_HOUR) {
            return errorResponse('Too many codes requested for this email. Try again in an hour.', 429);
          }
          nextSendCount = existing.send_count + 1;
          nextWindowStart = existing.window_start;
        }
      }

      const code = generateSixDigitOtp();
      const salt = generateRandomHex(16);
      const codeHash = await sha256Hex(`${salt}:${code}`);
      const expiresAt = new Date(nowMs + OTP_EXPIRY_MS).toISOString();

      const { error: upErr } = await adminClient
        .from('email_otp_challenges')
        .upsert(
          {
            event_id: event.id,
            email: visitorEmail,
            visitor_name: visitorName,
            code_salt: salt,
            code_hash: codeHash,
            attempts: 0,
            send_count: nextSendCount,
            window_start: nextWindowStart,
            last_sent_at: new Date(nowMs).toISOString(),
            expires_at: expiresAt,
          },
          { onConflict: 'event_id,email' },
        );

      if (upErr) return errorResponse(`Could not create verification code: ${upErr.message}`, 500);

      await sendOtpEmailViaBrevo({
        toEmail: visitorEmail,
        toName: visitorName,
        eventTitle: event.title,
        code,
      });

      return jsonResponse({
        sent: true,
        email: visitorEmail,
        cooldown_seconds: 60,
        expires_in_seconds: 600,
      });
    }

    // Verify 6-digit OTP and create a persistent revocable session.
    if (action === 'verify-otp') {
      const visitorEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '').trim() : '';
      if (!EMAIL_REGEX.test(visitorEmail) || code.length !== 6) {
        return errorResponse('Enter the 6-digit code sent to your email.', 400);
      }

      const restriction = await checkEmailRestriction(adminClient, event.id, visitorEmail);
      if (restriction.restricted) {
        return errorResponse(restriction.message, 403);
      }

      const { data: challenge } = await adminClient
        .from('email_otp_challenges')
        .select('*')
        .eq('event_id', event.id)
        .eq('email', visitorEmail)
        .maybeSingle();

      if (!challenge) {
        return errorResponse('No active verification code found. Request a new code.', 400);
      }
      if (new Date(challenge.expires_at).getTime() < Date.now()) {
        await adminClient.from('email_otp_challenges').delete().eq('id', challenge.id);
        return errorResponse('This code has expired. Request a new code.', 400);
      }
      if (challenge.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
        await adminClient.from('email_otp_challenges').delete().eq('id', challenge.id);
        return errorResponse('Too many wrong attempts. Request a new code.', 429);
      }

      const expectedHash = await sha256Hex(`${challenge.code_salt}:${code}`);
      if (!constantTimeStringEqual(expectedHash, challenge.code_hash)) {
        await adminClient
          .from('email_otp_challenges')
          .update({ attempts: challenge.attempts + 1 })
          .eq('id', challenge.id);
        return errorResponse('Incorrect verification code.', 403);
      }

      await adminClient.from('email_otp_challenges').delete().eq('id', challenge.id);

      const sessionToken = generateRandomHex(32);
      const tokenHash = await sha256Hex(sessionToken);

      const { error: sessErr } = await adminClient.from('visitor_sessions').insert({
        event_id: event.id,
        owner_id: event.owner_id,
        visitor_name: challenge.visitor_name,
        visitor_email: visitorEmail,
        token_hash: tokenHash,
        user_agent: userAgent,
      });
      if (sessErr) return errorResponse(`Could not create session: ${sessErr.message}`, 500);

      await adminClient
        .from('event_access_logs')
        .insert({
          event_id: event.id,
          owner_id: event.owner_id,
          visitor_name: challenge.visitor_name,
          visitor_email: visitorEmail,
          action: 'enter',
          email_verified: true,
          user_agent: userAgent,
          ip_hash: ipHash,
        })
        .then(() => undefined, () => undefined);

      return jsonResponse({
        valid: true,
        visitor_token: sessionToken,
        visitor_name: challenge.visitor_name,
        visitor_email: visitorEmail,
      });
    }

    // Resolve persistent visitor session for gallery actions.
    const resolved = await resolveVisitorSession(adminClient, event.id, rawVisitorToken);
    if (resolved.restrictionMessage) {
      return errorResponse(resolved.restrictionMessage, 403);
    }

    if (event.require_visitor_info && !resolved.session) {
      return errorResponse('Please verify your email to continue.', 401);
    }

    // Enforce PIN on PIN-only events (or when no verified session exists).
    if (event.pin_hash && !resolved.session) {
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
      await adminClient.from('pin_attempts').delete().eq('event_id', event.id).eq('ip_hash', ipHash);
    }

    if (action === 'verify-pin') {
      return jsonResponse({ valid: true });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const proxyBase = `${supabaseUrl}/functions/v1/photo-proxy`;
    const signingSecret = getPhotoSigningSecret();
    const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;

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

      if (listErr) return errorResponse(`Failed to load event photos: ${listErr.message}`, 500);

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
      if (resolved.session && page === 1) {
        await adminClient
          .from('event_access_logs')
          .insert({
            event_id: event.id,
            owner_id: event.owner_id,
            visitor_name: resolved.session.visitor_name,
            visitor_email: resolved.session.visitor_email,
            action: 'view_all',
            matched_count: total,
            email_verified: true,
            user_agent: userAgent,
            ip_hash: ipHash,
          })
          .then(() => undefined, () => undefined);
      }

      return jsonResponse({
        total_count: total,
        page,
        page_size: pageSize,
        has_more: from + photos.length < total,
        expires_at: new Date(exp * 1000).toISOString(),
        photos,
      });
    }

    if (action !== 'match') return errorResponse('Unsupported action.', 400);
    if (!isValidEmbedding(body.embedding)) return errorResponse('Invalid face descriptor payload.', 400);

    const page = Math.max(1, Math.floor(Number(body.page) || 1));
    const pageSize = Math.min(Math.max(Math.floor(Number(body.page_size) || 60), 1), 120);
    const offset = (page - 1) * pageSize;

    const maxAllowed = Math.min(event.match_threshold + 0.08, 0.62);
    const requestedThreshold = Number(body.threshold);
    const effectiveThreshold = Number.isFinite(requestedThreshold)
      ? Math.min(Math.max(requestedThreshold, 0.35), maxAllowed)
      : event.match_threshold;

    const vectorLiteral = `[${body.embedding.map((n) => n.toFixed(6)).join(',')}]`;

    const { data: matches, error: matchErr } = await adminClient.rpc('match_event_faces_page', {
      p_event_id: event.id,
      p_query_embedding: vectorLiteral,
      p_distance_threshold: effectiveThreshold,
      p_limit: pageSize,
      p_offset: offset,
    });

    if (matchErr) {
      return errorResponse(`Face matching failed: ${matchErr.message}`, 500);
    }

    const rows = (matches ?? []) as MatchedPhotoRow[];
    const totalCount = rows.length > 0 ? Number(rows[0].total_count) || rows.length : 0;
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

    if (resolved.session && page === 1) {
      await adminClient
        .from('event_access_logs')
        .insert({
          event_id: event.id,
          owner_id: event.owner_id,
          visitor_name: resolved.session.visitor_name,
          visitor_email: resolved.session.visitor_email,
          action: 'selfie_match',
          matched_count: totalCount,
          email_verified: true,
          user_agent: userAgent,
          ip_hash: ipHash,
        })
        .then(() => undefined, () => undefined);
    }

    return jsonResponse({
      matched_count: totalCount,
      page,
      page_size: pageSize,
      has_more: offset + photos.length < totalCount,
      threshold_used: effectiveThreshold,
      expires_at: new Date(exp * 1000).toISOString(),
      photos,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error.';
    return errorResponse(message, 500);
  }
});

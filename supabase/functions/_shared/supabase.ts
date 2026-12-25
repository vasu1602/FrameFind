import { createClient, type SupabaseClient, type User } from 'jsr:@supabase/supabase-js@2';

function getSecretKey(): string {
  const rawDict = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (rawDict) {
    try {
      const parsed = JSON.parse(rawDict) as Record<string, string>;
      if (parsed.default) return parsed.default;
      const first = Object.values(parsed)[0];
      if (first) return first;
    } catch {
      // Fall through to legacy env var
    }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  throw new Error('Missing server secret key configuration.');
}

export function createAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) {
    throw new Error('Missing SUPABASE_URL.');
  }
  return createClient(url, getSecretKey(), {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function requireAuthenticatedUser(
  req: Request,
  adminClient: SupabaseClient,
): Promise<{ user: User } | { error: string; status: number }> {
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: 'Authorization required.', status: 401 };
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return { error: 'Authorization required.', status: 401 };
  }
  const { data, error } = await adminClient.auth.getUser(token);
  if (error || !data.user) {
    return { error: 'Invalid or expired session.', status: 401 };
  }
  return { user: data.user };
}

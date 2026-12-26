-- Adds email OTP challenges, persistent revocable visitor sessions,
-- and per-event visitor block / temporary suspension restrictions.

alter table public.event_access_logs
  add column if not exists email_verified boolean not null default false;

create table if not exists public.email_otp_challenges (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  email text not null,
  visitor_name text not null,
  code_salt text not null,
  code_hash text not null,
  attempts integer not null default 0,
  send_count integer not null default 1,
  window_start timestamptz not null default now(),
  last_sent_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (event_id, email)
);

alter table public.email_otp_challenges enable row level security;
revoke all on table public.email_otp_challenges from public, anon, authenticated;
grant all on table public.email_otp_challenges to service_role;

create table if not exists public.visitor_sessions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  visitor_name text not null,
  visitor_email text not null,
  token_hash text not null unique,
  user_agent text,
  revoked_at timestamptz,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists visitor_sessions_event_email_idx
  on public.visitor_sessions (event_id, visitor_email)
  where revoked_at is null;
create index if not exists visitor_sessions_owner_id_idx
  on public.visitor_sessions (owner_id);

alter table public.visitor_sessions enable row level security;
revoke all on table public.visitor_sessions from public, anon, authenticated;
grant all on table public.visitor_sessions to service_role;

create table if not exists public.event_visitor_restrictions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  restriction_type text not null
    check (restriction_type in ('blocked', 'suspended')),
  expires_at timestamptz,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, email),
  check (
    (restriction_type = 'blocked' and expires_at is null)
    or (restriction_type = 'suspended' and expires_at is not null)
  )
);

create index if not exists event_visitor_restrictions_event_idx
  on public.event_visitor_restrictions (event_id, restriction_type);
create index if not exists event_visitor_restrictions_owner_idx
  on public.event_visitor_restrictions (owner_id);

alter table public.event_visitor_restrictions enable row level security;
revoke all on table public.event_visitor_restrictions from public, anon, authenticated;
grant select on table public.event_visitor_restrictions to authenticated;
grant all on table public.event_visitor_restrictions to service_role;

drop policy if exists event_visitor_restrictions_owner_select on public.event_visitor_restrictions;
create policy event_visitor_restrictions_owner_select on public.event_visitor_restrictions
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

drop trigger if exists event_visitor_restrictions_set_updated_at on public.event_visitor_restrictions;
create trigger event_visitor_restrictions_set_updated_at
  before update on public.event_visitor_restrictions
  for each row execute function public.set_updated_at();

-- Adds per-event visitor name/email entry gate setting and access logs table.

alter table public.events
  add column if not exists require_visitor_info boolean not null default true;

grant select (require_visitor_info) on table public.events to authenticated;

create table if not exists public.event_access_logs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  visitor_name text not null
    check (char_length(trim(visitor_name)) >= 1 and char_length(visitor_name) <= 100),
  visitor_email text not null
    check (char_length(trim(visitor_email)) >= 3 and char_length(visitor_email) <= 160),
  action text not null default 'enter'
    check (action in ('enter', 'selfie_match', 'view_all')),
  matched_count integer,
  user_agent text,
  ip_hash text,
  created_at timestamptz not null default now()
);

create index if not exists event_access_logs_event_created_idx
  on public.event_access_logs (event_id, created_at desc);
create index if not exists event_access_logs_owner_id_idx
  on public.event_access_logs (owner_id);

alter table public.event_access_logs enable row level security;
revoke all on table public.event_access_logs from public, anon, authenticated;
grant select on table public.event_access_logs to authenticated;
grant all on table public.event_access_logs to service_role;

drop policy if exists event_access_logs_owner_select on public.event_access_logs;
create policy event_access_logs_owner_select on public.event_access_logs
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

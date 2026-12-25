-- FrameFind initial schema
-- Enables pgvector for 128-dimensional face descriptors with strict RLS isolation.

create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- Helper trigger function for updated_at columns
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Encrypted Google Drive OAuth refresh tokens (server/Edge Function only)
-- ---------------------------------------------------------------------------
create table public.drive_credentials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  google_email text,
  encrypted_refresh_token text not null,
  iv text not null,
  updated_at timestamptz not null default now()
);

alter table public.drive_credentials enable row level security;
revoke all on table public.drive_credentials from public, anon, authenticated;
grant all on table public.drive_credentials to service_role;

create trigger drive_credentials_set_updated_at
  before update on public.drive_credentials
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Multi-event configuration
-- ---------------------------------------------------------------------------
create table public.events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  slug text not null unique
    check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  title text not null
    check (char_length(trim(title)) >= 1 and char_length(title) <= 120),
  event_date date,
  drive_folder_id text not null,
  drive_folder_name text not null,
  include_subfolders boolean not null default false,
  pin_hash text,
  match_threshold double precision not null default 0.52
    check (match_threshold >= 0.35 and match_threshold <= 0.70),
  is_active boolean not null default true,
  total_photos integer not null default 0,
  indexed_photos integer not null default 0,
  failed_photos integer not null default 0,
  total_faces integer not null default 0,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index events_owner_id_idx on public.events (owner_id);
create index events_active_slug_idx on public.events (slug) where is_active = true;

alter table public.events enable row level security;
revoke all on table public.events from public, anon, authenticated;
grant select (
  id,
  owner_id,
  slug,
  title,
  event_date,
  drive_folder_id,
  drive_folder_name,
  include_subfolders,
  match_threshold,
  is_active,
  total_photos,
  indexed_photos,
  failed_photos,
  total_faces,
  last_synced_at,
  created_at,
  updated_at
) on table public.events to authenticated;
grant all on table public.events to service_role;

create policy events_owner_select on public.events
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

create trigger events_set_updated_at
  before update on public.events
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Synced Google Drive image metadata per event
-- ---------------------------------------------------------------------------
create table public.event_photos (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  drive_file_id text not null,
  filename text not null,
  mime_type text not null,
  file_size bigint,
  width integer,
  height integer,
  drive_modified_at timestamptz,
  index_status text not null default 'pending'
    check (index_status in ('pending', 'indexed', 'failed', 'skipped')),
  index_error text,
  face_count integer not null default 0,
  indexed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id, drive_file_id)
);

create index event_photos_event_status_idx on public.event_photos (event_id, index_status);
create index event_photos_owner_id_idx on public.event_photos (owner_id);

alter table public.event_photos enable row level security;
revoke all on table public.event_photos from public, anon, authenticated;
grant select on table public.event_photos to authenticated;
grant all on table public.event_photos to service_role;

create policy event_photos_owner_select on public.event_photos
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- ---------------------------------------------------------------------------
-- 128-d face embeddings linked to event photos
-- ---------------------------------------------------------------------------
create table public.face_embeddings (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  photo_id uuid not null references public.event_photos(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  embedding extensions.vector(128) not null,
  box_x real,
  box_y real,
  box_w real,
  box_h real,
  detection_score real not null check (detection_score >= 0 and detection_score <= 1),
  created_at timestamptz not null default now()
);

create index face_embeddings_event_id_idx on public.face_embeddings (event_id);
create index face_embeddings_photo_id_idx on public.face_embeddings (photo_id);
create index face_embeddings_owner_id_idx on public.face_embeddings (owner_id);
create index face_embeddings_hnsw_l2_idx
  on public.face_embeddings
  using hnsw (embedding extensions.vector_l2_ops)
  with (m = 16, ef_construction = 64);

alter table public.face_embeddings enable row level security;
revoke all on table public.face_embeddings from public, anon, authenticated;
grant select (id, event_id, photo_id, owner_id, box_x, box_y, box_w, box_h, detection_score, created_at)
  on table public.face_embeddings to authenticated;
grant all on table public.face_embeddings to service_role;

create policy face_embeddings_owner_select on public.face_embeddings
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- ---------------------------------------------------------------------------
-- Server-side PIN attempt rate limiting (service_role only)
-- ---------------------------------------------------------------------------
create table public.pin_attempts (
  event_id uuid not null references public.events(id) on delete cascade,
  ip_hash text not null,
  attempts integer not null default 0,
  window_start timestamptz not null default now(),
  primary key (event_id, ip_hash)
);

alter table public.pin_attempts enable row level security;
revoke all on table public.pin_attempts from public, anon, authenticated;
grant all on table public.pin_attempts to service_role;

-- ---------------------------------------------------------------------------
-- Exact per-event face similarity search (service_role only)
-- Filters strictly by event_id before computing L2 distances so multi-event
-- isolation is guaranteed with 100% recall per event.
-- ---------------------------------------------------------------------------
create or replace function public.match_event_faces(
  p_event_id uuid,
  p_query_embedding extensions.vector(128),
  p_distance_threshold double precision default 0.52,
  p_max_results integer default 300
)
returns table (
  photo_id uuid,
  drive_file_id text,
  filename text,
  mime_type text,
  width integer,
  height integer,
  best_distance double precision,
  box_x real,
  box_y real,
  box_w real,
  box_h real
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with scoped_embeddings as materialized (
    select
      fe.photo_id,
      fe.embedding <-> p_query_embedding as distance,
      fe.box_x,
      fe.box_y,
      fe.box_w,
      fe.box_h
    from public.face_embeddings fe
    where fe.event_id = p_event_id
  ),
  best_per_photo as (
    select distinct on (se.photo_id)
      se.photo_id,
      se.distance as best_distance,
      se.box_x,
      se.box_y,
      se.box_w,
      se.box_h
    from scoped_embeddings se
    where se.distance <= p_distance_threshold
    order by se.photo_id, se.distance asc
  )
  select
    ep.id as photo_id,
    ep.drive_file_id,
    ep.filename,
    ep.mime_type,
    ep.width,
    ep.height,
    bp.best_distance,
    bp.box_x,
    bp.box_y,
    bp.box_w,
    bp.box_h
  from best_per_photo bp
  join public.event_photos ep on ep.id = bp.photo_id
  where ep.event_id = p_event_id
    and ep.index_status = 'indexed'
  order by bp.best_distance asc
  limit least(greatest(p_max_results, 1), 500);
$$;

revoke all on function public.match_event_faces(uuid, extensions.vector, double precision, integer)
  from public, anon, authenticated;
grant execute on function public.match_event_faces(uuid, extensions.vector, double precision, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- Recalculate cached counts on public.events (service_role only)
-- ---------------------------------------------------------------------------
create or replace function public.refresh_event_counts(p_event_id uuid)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.events e
  set
    total_photos = (
      select count(*)::integer
      from public.event_photos ep
      where ep.event_id = p_event_id
    ),
    indexed_photos = (
      select count(*)::integer
      from public.event_photos ep
      where ep.event_id = p_event_id
        and ep.index_status = 'indexed'
    ),
    failed_photos = (
      select count(*)::integer
      from public.event_photos ep
      where ep.event_id = p_event_id
        and ep.index_status = 'failed'
    ),
    total_faces = (
      select count(*)::integer
      from public.face_embeddings fe
      where fe.event_id = p_event_id
    ),
    updated_at = now()
  where e.id = p_event_id;
$$;

revoke all on function public.refresh_event_counts(uuid)
  from public, anon, authenticated;
grant execute on function public.refresh_event_counts(uuid)
  to service_role;

-- Adds paginated per-event face matching RPC with no 500-photo cap
-- and deterministic ordering (best_distance asc, photo_id asc).

create or replace function public.match_event_faces_page(
  p_event_id uuid,
  p_query_embedding extensions.vector(128),
  p_distance_threshold double precision default 0.52,
  p_limit integer default 60,
  p_offset integer default 0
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
  box_h real,
  total_count bigint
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
  ),
  ranked as (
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
      bp.box_h,
      count(*) over () as total_count
    from best_per_photo bp
    join public.event_photos ep on ep.id = bp.photo_id
    where ep.event_id = p_event_id
      and ep.index_status = 'indexed'
  )
  select *
  from ranked
  order by best_distance asc, photo_id asc
  limit least(greatest(p_limit, 1), 120)
  offset greatest(p_offset, 0);
$$;

revoke all on function public.match_event_faces_page(uuid, extensions.vector, double precision, integer, integer)
  from public, anon, authenticated;
grant execute on function public.match_event_faces_page(uuid, extensions.vector, double precision, integer, integer)
  to service_role;

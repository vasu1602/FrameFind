-- Adds per-event toggle controlling whether visitors with the event code
-- (and passcode, when set) may browse all synced photos in the event gallery.

alter table public.events
  add column if not exists allow_view_all boolean not null default true;

grant select (allow_view_all) on table public.events to authenticated;

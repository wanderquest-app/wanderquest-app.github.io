-- WanderQuest semester planner, stage 1 (Dec 2026): one trip model for personal and shared trips.
-- Run after setup.sql, social.sql, social2.sql and push.sql. Additive only: no column, row or rule that exists is
-- removed or changed in meaning, and running it twice changes nothing.
--
-- * A personal trip is a trip with one member (its maker). A shared trip has more. Same tables, same rules.
-- * trips.status is the trip's state: 'idea' (dates optional, reserves nothing) or 'planned'.
-- * "Booked" is per person and private: trip_private.booked_at. booking_source says who recorded it; today only
--   'self' (the person said so). A booking confirmed by a provider would be a new value, added only when real.
-- * trip_private also holds a person's own note and booking reference. Only that person can ever read it.
-- * trips.client_key makes creating a trip safe to retry: the same key from the same person is one trip, ever.
-- * No lifetime cap on trips. Abuse limit: at most 100 new trips per person in any 24 hours.

-- ---------- trips: new columns ----------
alter table public.trips add column if not exists status text not null default 'planned';
alter table public.trips add column if not exists extra_cities text[] not null default '{}';
alter table public.trips add column if not exists client_key text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'trips_status_check') then
    alter table public.trips add constraint trips_status_check check (status in ('idea', 'planned'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'trips_extra_cities_check') then
    alter table public.trips add constraint trips_extra_cities_check check (
      cardinality(extra_cities) <= 4
      and array_to_string(extra_cities, ',') ~ '^([a-z0-9-]{2,40}(,[a-z0-9-]{2,40})*)?$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'trips_client_key_check') then
    alter table public.trips add constraint trips_client_key_check check (client_key is null or client_key ~ '^[A-Za-z0-9:_.-]{1,80}$');
  end if;
end $$;
create unique index if not exists trips_client_key_unique on public.trips (created_by, client_key) where client_key is not null;

-- Members may now also change the status and the extra cities (never the maker, the key or the id).
grant update (title, city, start_date, end_date, places, updated_at, status, extra_cities) on public.trips to authenticated;

-- ---------- Abuse limit: 100 new trips per person per 24 hours ----------
create or replace function private.trips_rate_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.trips where created_by = new.created_by and created_at > now() - interval '24 hours') >= 100 then
    raise exception 'too many new trips today' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists trips_rate_limit on public.trips;
create trigger trips_rate_limit before insert on public.trips for each row execute function private.trips_rate_limit();

-- ---------- trip_private: my own booking status, booking reference and note for a trip ----------
create table if not exists public.trip_private (
  trip_id        uuid not null references public.trips(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  booked_at      timestamptz,
  booking_source text check (booking_source in ('self')),
  booking_ref    text check (booking_ref is null or char_length(booking_ref) <= 100),
  note           text check (note is null or char_length(note) <= 500),
  updated_at     timestamptz not null default now(),
  primary key (trip_id, user_id),
  check ((booked_at is null) = (booking_source is null))
);
alter table public.trip_private enable row level security;

drop policy if exists "trip private own" on public.trip_private;
create policy "trip private own" on public.trip_private for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and private.is_trip_member(trip_id, (select auth.uid())));
grant select, insert, update, delete on public.trip_private to authenticated;
revoke all on public.trip_private from anon;

-- Leaving a trip (or being taken off it) removes your private notes for it.
create or replace function private.trip_private_cleanup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.trip_private where trip_id = old.trip_id and user_id = old.user_id;
  return old;
end $$;
drop trigger if exists trip_private_cleanup on public.trip_members;
create trigger trip_private_cleanup after delete on public.trip_members for each row execute function private.trip_private_cleanup();

-- ---------- create_trip: make a trip and join it in one step, safe to retry ----------
-- Runs with the caller's own rights (security invoker), so every existing rule still applies.
-- Same client_key (or same id) from the same person returns the trip that already exists instead of a new one.
create or replace function public.create_trip(
  p_id uuid, p_client_key text, p_title text, p_city text,
  p_start date default null, p_end date default null, p_status text default 'planned',
  p_extra text[] default '{}', p_places jsonb default '[]'::jsonb
) returns public.trips
language plpgsql security invoker set search_path = '' as $$
declare me uuid := auth.uid(); t public.trips;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_client_key is not null then
    select * into t from public.trips where created_by = me and client_key = p_client_key;
    if found then return t; end if;
  end if;
  select * into t from public.trips where id = p_id and created_by = me;
  if found then return t; end if;
  begin
    insert into public.trips (id, created_by, title, city, start_date, end_date, status, extra_cities, places, client_key)
    values (coalesce(p_id, gen_random_uuid()), me, p_title, p_city, p_start, coalesce(p_end, p_start),
            coalesce(p_status, 'planned'), coalesce(p_extra, '{}'), coalesce(p_places, '[]'::jsonb), p_client_key)
    returning * into t;
  exception when unique_violation then
    select * into t from public.trips where created_by = me and (client_key = p_client_key or id = p_id);
    if found then return t; end if;
    raise;
  end;
  insert into public.trip_members (trip_id, user_id, added_by) values (t.id, me, me);
  return t;
end $$;
revoke all on function public.create_trip(uuid, text, text, text, date, date, text, text[], jsonb) from public, anon;
grant execute on function public.create_trip(uuid, text, text, text, date, date, text, text[], jsonb) to authenticated;

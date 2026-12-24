-- WanderQuest: trips with friends, your own city spots, and deleting your account (Dec 2026).
-- Run once in the Supabase SQL editor, after setup.sql and social.sql. Additions only: nothing existing is
-- removed. The one change to something existing widens shared.section to also allow 'spots' and 'wishlist'.
--
--   * Trips: a trip is seen and edited only by its members. Whoever makes it is the first member; a member can
--     add their own friends. Anyone can leave; the person who made it can remove members or delete the trip.
--     People on the same trip can see each other's name and username, even if they aren't friends.
--   * Spots: your own places in your city (a café, a laundromat) can be shared with friends like other sections.
--   * delete_my_account(): deletes the signed-in person and, through the database's own links, their journal,
--     profile, friendships, blocks, shared sections and trips they made. The app removes their photo files first.

-- ---------- Your own spots and your wishlist, as shared sections ----------
alter table public.shared drop constraint if exists shared_section_check;
alter table public.shared add constraint shared_section_check
  check (section in ('about', 'travel', 'milestones', 'photos', 'spots', 'wishlist'));

-- ---------- Trips with friends ----------
create table if not exists public.trips (
  id         uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id) on delete cascade,
  title      text not null check (char_length(title) between 1 and 80),
  city       text not null check (city ~ '^[a-z0-9-]{2,40}$'),
  start_date date,
  end_date   date,
  places     jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (start_date is null or end_date is null or end_date >= start_date),
  check (jsonb_typeof(places) = 'array' and jsonb_array_length(places) <= 60 and pg_column_size(places) < 20000)
);
alter table public.trips enable row level security;

create table if not exists public.trip_members (
  trip_id   uuid not null references public.trips(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  added_by  uuid references auth.users(id) on delete set null,
  joined_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index if not exists trip_members_user on public.trip_members (user_id);
alter table public.trip_members enable row level security;

create or replace function private.is_trip_member(t uuid, u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select u is not null and exists (select 1 from public.trip_members m where m.trip_id = t and m.user_id = u);
$$;
create or replace function private.trip_creator(t uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select created_by from public.trips where id = t;
$$;
create or replace function private.trip_size(t uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.trip_members where trip_id = t;
$$;
create or replace function private.share_trip(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and exists (
    select 1 from public.trip_members x join public.trip_members y on y.trip_id = x.trip_id
    where x.user_id = a and y.user_id = b
  ) and not private.is_blocked(a, b);
$$;
revoke all on all functions in schema private from public;
grant execute on all functions in schema private to authenticated;

drop policy if exists "trips read" on public.trips;
drop policy if exists "trips create" on public.trips;
drop policy if exists "trips edit" on public.trips;
drop policy if exists "trips delete" on public.trips;
create policy "trips read" on public.trips for select to authenticated
  using (created_by = (select auth.uid()) or private.is_trip_member(id, (select auth.uid())));
create policy "trips create" on public.trips for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy "trips edit" on public.trips for update to authenticated
  using (private.is_trip_member(id, (select auth.uid())))
  with check (private.is_trip_member(id, (select auth.uid())));
create policy "trips delete" on public.trips for delete to authenticated
  using (created_by = (select auth.uid()));

drop policy if exists "trip members read" on public.trip_members;
drop policy if exists "trip members add" on public.trip_members;
drop policy if exists "trip members remove" on public.trip_members;
create policy "trip members read" on public.trip_members for select to authenticated
  using (private.is_trip_member(trip_id, (select auth.uid())));
-- The maker adds themself first; after that, a member can add one of their own friends (up to 12 people).
create policy "trip members add" on public.trip_members for insert to authenticated
  with check (
    added_by = (select auth.uid())
    and private.trip_size(trip_id) < 12
    and (
      (user_id = (select auth.uid()) and private.trip_creator(trip_id) = (select auth.uid()))
      or (private.is_trip_member(trip_id, (select auth.uid())) and private.are_friends((select auth.uid()), user_id))
    )
  );
-- Leave a trip yourself, or (as its maker) take someone off it.
create policy "trip members remove" on public.trip_members for delete to authenticated
  using (user_id = (select auth.uid()) or private.trip_creator(trip_id) = (select auth.uid()));

grant select, insert, delete on public.trips, public.trip_members to authenticated;
grant update (title, city, start_date, end_date, places, updated_at) on public.trips to authenticated;
revoke all on public.trips, public.trip_members from anon;

-- People on the same trip can see each other's name (an extra read rule; the friends rule stays as it is).
drop policy if exists "profiles read trip mates" on public.profiles;
create policy "profiles read trip mates" on public.profiles for select to authenticated
  using (private.share_trip(user_id, (select auth.uid())));

-- ---------- Delete my account ----------
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = me;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

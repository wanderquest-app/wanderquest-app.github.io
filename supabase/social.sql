-- WanderQuest: friends and sharing (Dec 2026). Run once in the Supabase SQL editor, after setup.sql.
-- Adds new tables only; the private journals (user_data) and the private photos bucket are not touched.
--
-- Privacy model (enforced here, not just in the app):
--   * Usernames: a person is found only by typing their exact username (no browsing or listing users).
--   * Friends: a request must be accepted. Either person can remove the friendship. Blocking removes it
--     and stops new requests both ways.
--   * Shared sections: one row per person per section (about, travel, milestones, photos). Each is
--     'me' (only me) or 'friends'. A 'me' row must be empty. Accepted, unblocked friends can read a row only
--     when it is set to 'friends'. Nobody else can ever read it.
--   * Shared photos: a separate private bucket 'shared'. A friend can open a photo only while it is listed in
--     the owner's photos section and that section is set to 'friends'. The 'photos' bucket stays owner-only.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- ---------- Profiles (username + display name) ----------
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  username     text not null unique check (username ~ '^[a-z0-9_.]{3,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 60),
  color        text check (color is null or color ~ '^#[0-9a-fA-F]{6}$'),
  findable     boolean not null default true,
  created_at   timestamptz not null default now()
);
alter table public.profiles enable row level security;

-- ---------- Friendships ----------
create table if not exists public.friendships (
  id           bigint generated always as identity primary key,
  requester    uuid not null references auth.users(id) on delete cascade,
  addressee    uuid not null references auth.users(id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  check (requester <> addressee)
);
create unique index if not exists friendships_pair on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index if not exists friendships_addressee on public.friendships (addressee);
alter table public.friendships enable row level security;

-- ---------- Blocks ----------
create table if not exists public.blocks (
  blocker    uuid not null references auth.users(id) on delete cascade,
  blocked    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
alter table public.blocks enable row level security;

-- ---------- Shared sections ----------
create table if not exists public.shared (
  owner      uuid not null references auth.users(id) on delete cascade,
  section    text not null check (section in ('about', 'travel', 'milestones', 'photos')),
  visibility text not null default 'me' check (visibility in ('me', 'friends')),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (owner, section),
  check (visibility = 'friends' or data = '{}'::jsonb),   -- an "only me" section holds nothing
  check (pg_column_size(data) < 200000)
);
alter table public.shared enable row level security;

-- ---------- Helpers (in a schema the API doesn't expose) ----------
create or replace function private.is_blocked(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blocks
                 where (blocker = a and blocked = b) or (blocker = b and blocked = a));
$$;

create or replace function private.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
  ) and not private.is_blocked(a, b);
$$;

create or replace function private.related(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and exists (
    select 1 from public.friendships f
    where (f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a)
  ) and not private.is_blocked(a, b);
$$;

create or replace function private.has_profile(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where user_id = u);
$$;

create or replace function private.shared_photo_ok(owner_id text, file_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.shared s
    where s.owner::text = owner_id and s.section = 'photos' and s.visibility = 'friends'
      and coalesce(s.data -> 'ids', '[]'::jsonb) ? regexp_replace(file_name, '\.jpg$', '')
  );
$$;

revoke all on all functions in schema private from public;
grant execute on all functions in schema private to authenticated;

-- ---------- Policies: profiles ----------
drop policy if exists "profiles read" on public.profiles;
drop policy if exists "profiles insert own" on public.profiles;
drop policy if exists "profiles update own" on public.profiles;
drop policy if exists "profiles delete own" on public.profiles;
-- You see your own profile, and the profiles of people you have a request or friendship with.
create policy "profiles read" on public.profiles for select to authenticated
  using (user_id = (select auth.uid()) or private.related(user_id, (select auth.uid())));
create policy "profiles insert own" on public.profiles for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "profiles update own" on public.profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "profiles delete own" on public.profiles for delete to authenticated
  using (user_id = (select auth.uid()));

-- Finding someone: exact username only, never a list.
create or replace function public.find_user(q text)
returns table (user_id uuid, username text, display_name text, color text)
language sql stable security definer set search_path = '' as $$
  select p.user_id, p.username, p.display_name, p.color
  from public.profiles p
  where p.username = lower(trim(q))
    and p.findable
    and p.user_id <> (select auth.uid())
    and not private.is_blocked(p.user_id, (select auth.uid()))
  limit 1;
$$;
revoke all on function public.find_user(text) from public, anon;
grant execute on function public.find_user(text) to authenticated;

-- ---------- Policies: friendships ----------
drop policy if exists "friendships read own" on public.friendships;
drop policy if exists "friendships request" on public.friendships;
drop policy if exists "friendships accept" on public.friendships;
drop policy if exists "friendships remove" on public.friendships;
create policy "friendships read own" on public.friendships for select to authenticated
  using ((select auth.uid()) in (requester, addressee));
-- You can only send a request as yourself, only as 'pending', only to someone with a profile, never across a block.
create policy "friendships request" on public.friendships for insert to authenticated
  with check (
    requester = (select auth.uid()) and status = 'pending' and responded_at is null
    and private.has_profile(addressee)
    and not private.is_blocked(requester, addressee)
  );
-- Only the person who received a request can accept it.
create policy "friendships accept" on public.friendships for update to authenticated
  using (addressee = (select auth.uid()) and status = 'pending')
  with check (addressee = (select auth.uid()) and status = 'accepted');
-- Either person can decline, cancel or unfriend (deletes the row).
create policy "friendships remove" on public.friendships for delete to authenticated
  using ((select auth.uid()) in (requester, addressee));

-- ---------- Policies: blocks ----------
drop policy if exists "blocks own" on public.blocks;
create policy "blocks own" on public.blocks for all to authenticated
  using (blocker = (select auth.uid())) with check (blocker = (select auth.uid()));

-- Blocking someone ends any friendship or request between you.
create or replace function private.on_block() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.friendships
  where (requester = new.blocker and addressee = new.blocked) or (requester = new.blocked and addressee = new.blocker);
  return new;
end $$;
drop trigger if exists blocks_end_friendship on public.blocks;
create trigger blocks_end_friendship after insert on public.blocks
  for each row execute function private.on_block();

-- ---------- Policies: shared sections ----------
drop policy if exists "shared read" on public.shared;
drop policy if exists "shared insert own" on public.shared;
drop policy if exists "shared update own" on public.shared;
drop policy if exists "shared delete own" on public.shared;
create policy "shared read" on public.shared for select to authenticated
  using (owner = (select auth.uid()) or (visibility = 'friends' and private.are_friends(owner, (select auth.uid()))));
create policy "shared insert own" on public.shared for insert to authenticated
  with check (owner = (select auth.uid()));
create policy "shared update own" on public.shared for update to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "shared delete own" on public.shared for delete to authenticated
  using (owner = (select auth.uid()));

-- ---------- Grants ----------
grant select, insert, update, delete on public.profiles, public.shared, public.blocks to authenticated;
grant select, insert, delete on public.friendships to authenticated;
grant update (status, responded_at) on public.friendships to authenticated;  -- nothing else can be changed
revoke all on public.profiles, public.friendships, public.blocks, public.shared from anon;

-- ---------- Friends-only photo bucket ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shared', 'shared', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "shared photos read" on storage.objects;
drop policy if exists "shared photos insert own" on storage.objects;
drop policy if exists "shared photos update own" on storage.objects;
drop policy if exists "shared photos delete own" on storage.objects;
create policy "shared photos read" on storage.objects for select to authenticated
  using (bucket_id = 'shared' and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or (private.are_friends(((storage.foldername(name))[1])::uuid, (select auth.uid()))
        and private.shared_photo_ok((storage.foldername(name))[1], storage.filename(name)))
  ));
create policy "shared photos insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'shared' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "shared photos update own" on storage.objects for update to authenticated
  using (bucket_id = 'shared' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "shared photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'shared' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- WanderQuest: phone alerts (Dec 2026). Run once in the Supabase SQL editor, after setup.sql, social.sql and
-- social2.sql. Additions only: new tables and functions, and three triggers that only add rows to the alert queue.
-- Nothing existing is changed or removed.
--
-- Alerts are kept to a minimum (owner, Dec 24 2026). There are only four kinds:
--   * someone sends you a friend request
--   * someone adds you to a trip
--   * a trip's dates change (several changes within 5 minutes become one alert)
--   * your monthly recap is ready (on the 1st, only if you visited or added something last month)
-- At most 2 alerts a day per person, none between 9pm and 9am in the phone's own time zone (held until morning),
-- and nothing at all unless the person turned alerts on. Unsent alerts are dropped after 3 days.
--
-- How it runs: the app saves the phone's push address with push_subscribe(). Triggers put alerts in a private
-- queue. The edge function "push-send" (supabase/functions/push-send) runs every 5 minutes (push_cron.sql), takes
-- what's due with push_claim() and sends it. The function makes its own signing keys the first time it runs and
-- keeps them in private.push_keys, so no secret is ever typed or stored anywhere else.

create schema if not exists private;

-- ---------- The phones that want alerts ----------
create table if not exists public.push_subs (
  endpoint   text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  tz         text not null default 'UTC',
  friends    boolean not null default true,   -- friend requests and trips
  recap      boolean not null default true,   -- monthly recap
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on public.push_subs (user_id);
alter table public.push_subs enable row level security;
drop policy if exists "push subs read own" on public.push_subs;
create policy "push subs read own" on public.push_subs for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.push_subs from anon, authenticated;
grant select on public.push_subs to authenticated;   -- changes only through push_subscribe / push_unsubscribe

-- ---------- The queue and the signing keys (not reachable through the API) ----------
create table if not exists private.push_outbox (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('friend', 'trip_add', 'trip_dates', 'recap')),
  ref        text not null,
  title      text not null,
  body       text not null,
  url        text not null,
  send_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create unique index if not exists push_outbox_waiting on private.push_outbox (user_id, kind, ref) where sent_at is null;
create index if not exists push_outbox_sent on private.push_outbox (user_id, sent_at);
revoke all on private.push_outbox from public, anon, authenticated;

create table if not exists private.push_keys (
  id          int primary key default 1 check (id = 1),
  public_key  text not null,
  private_key text not null,
  created_at  timestamptz not null default now()
);
revoke all on private.push_keys from public, anon, authenticated;
-- Row security on as well (the dashboard asks for it); only the owner (the functions below) touches these tables.
alter table private.push_outbox enable row level security;
alter table private.push_keys enable row level security;

-- ---------- Helpers ----------
create or replace function private.push_wants(u uuid, k text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.push_subs s where s.user_id = u and (case when k = 'recap' then s.recap else s.friends end));
$$;

create or replace function private.push_enqueue(u uuid, k text, r text, t text, b text, l text, after timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if u is null or not private.push_wants(u, k) then return; end if;
  insert into private.push_outbox (user_id, kind, ref, title, body, url, send_after)
  values (u, k, r, left(t, 120), left(b, 200), l, after)
  on conflict (user_id, kind, ref) where sent_at is null
  do update set title = excluded.title, body = excluded.body, url = excluded.url, send_after = excluded.send_after;
end $$;

create or replace function private.push_name(u uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select display_name from public.profiles where user_id = u), 'Someone');
$$;

create or replace function private.push_dates(a date, b date) returns text
language sql immutable set search_path = '' as $$
  select case
    when a is null and b is null then 'no dates yet'
    when b is null or a = b then to_char(coalesce(a, b), 'Dy FMDD Mon')
    when a is null then 'until ' || to_char(b, 'Dy FMDD Mon')
    else to_char(a, 'Dy FMDD Mon') || ' – ' || to_char(b, 'Dy FMDD Mon') end;
$$;

-- ---------- What puts alerts in the queue ----------
create or replace function private.push_on_friend() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'pending' then
    perform private.push_enqueue(new.addressee, 'friend', new.requester::text,
      private.push_name(new.requester) || ' sent you a friend request',
      'Open WanderQuest to accept or decline.', '#/friends', now());
  end if;
  return null;
end $$;
drop trigger if exists push_friend on public.friendships;
create trigger push_friend after insert on public.friendships for each row execute function private.push_on_friend();

create or replace function private.push_on_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare t record;
begin
  if new.added_by is null or new.added_by = new.user_id then return null; end if;
  select title, start_date, end_date into t from public.trips where id = new.trip_id;
  perform private.push_enqueue(new.user_id, 'trip_add', new.trip_id::text,
    private.push_name(new.added_by) || ' added you to a trip',
    t.title || ' · ' || private.push_dates(t.start_date, t.end_date), '#/trip/' || new.trip_id, now());
  return null;
end $$;
drop trigger if exists push_member on public.trip_members;
create trigger push_member after insert on public.trip_members for each row execute function private.push_on_member();

create or replace function private.push_on_trip() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m record; who uuid := auth.uid();
begin
  if new.start_date is not distinct from old.start_date and new.end_date is not distinct from old.end_date then return null; end if;
  for m in select user_id from public.trip_members where trip_id = new.id and user_id is distinct from who loop
    perform private.push_enqueue(m.user_id, 'trip_dates', new.id::text,
      new.title || ': new dates',
      (case when who is null then 'The dates are now ' else private.push_name(who) || ' changed the dates to ' end)
        || private.push_dates(new.start_date, new.end_date) || '.',
      '#/trip/' || new.id, now() + interval '5 minutes');
  end loop;
  return null;
end $$;
drop trigger if exists push_trip on public.trips;
create trigger push_trip after update of start_date, end_date on public.trips for each row execute function private.push_on_trip();

-- Monthly recap: from the 1st to the 3rd of the month (phone's time zone), once per month, only with activity.
create or replace function private.push_had_activity(u uuid, a numeric, b numeric) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_data d where d.user_id = u and (
      exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d.data -> 'memories') = 'array' then d.data -> 'memories' else '[]'::jsonb end) x
              where jsonb_typeof(x -> 'ts') = 'number' and (x ->> 'ts')::numeric >= a and (x ->> 'ts')::numeric < b)
      or exists (select 1 from jsonb_each(case when jsonb_typeof(d.data -> 'visits') = 'object' then d.data -> 'visits' else '{}'::jsonb end) v
              where jsonb_typeof(v.value) = 'object' and jsonb_typeof(v.value -> 'ts') = 'number'
                and (v.value ->> 'ts')::numeric >= a and (v.value ->> 'ts')::numeric < b)));
$$;

create or replace function private.push_enqueue_recaps(p_at timestamptz default now()) returns void
language sql security definer set search_path = '' as $$
  insert into private.push_outbox (user_id, kind, ref, title, body, url)
  select s.user_id, 'recap', to_char(d.lm, 'YYYY-MM'),
         'Your ' || trim(to_char(d.lm, 'FMMonth')) || ' recap is ready',
         'The places, cities and photos from your month.', '#/recap/lastmonth'
  from (select distinct on (user_id) user_id, tz from public.push_subs where recap order by user_id, created_at) s
  cross join lateral (select p_at at time zone s.tz as lt,
                             date_trunc('month', p_at at time zone s.tz) - interval '1 month' as lm) d
  where extract(day from d.lt) <= 3
    and not exists (select 1 from private.push_outbox o where o.user_id = s.user_id and o.kind = 'recap' and o.ref = to_char(d.lm, 'YYYY-MM'))
    and private.push_had_activity(s.user_id,
          (extract(epoch from (d.lm at time zone s.tz)) * 1000)::numeric,
          (extract(epoch from ((d.lm + interval '1 month') at time zone s.tz)) * 1000)::numeric)
  on conflict do nothing;
$$;

-- ---------- For the app (signed-in people) ----------
create or replace function public.push_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select public_key from private.push_keys where id = 1;
$$;

create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_tz text, p_friends boolean, p_recap boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); zone text := coalesce(p_tz, 'UTC');
begin
  if me is null then raise exception 'not signed in'; end if;
  -- Only the real push services of Chrome/Android, Safari/iPhone, Firefox and Edge.
  if p_endpoint is null or char_length(p_endpoint) > 1000 or p_endpoint !~
     '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[^\s]+$'
  then raise exception 'unknown push service'; end if;
  if p_p256dh !~ '^[A-Za-z0-9_-]{80,100}={0,2}$' or p_auth !~ '^[A-Za-z0-9_-]{16,30}={0,2}$' then raise exception 'bad keys'; end if;
  begin perform now() at time zone zone; exception when others then zone := 'UTC'; end;
  if char_length(zone) > 60 then zone := 'UTC'; end if;
  delete from public.push_subs where endpoint = p_endpoint and user_id <> me;   -- same phone, new account
  if not coalesce(p_friends, false) and not coalesce(p_recap, false) then
    delete from public.push_subs where endpoint = p_endpoint; return;
  end if;
  if (select count(*) from public.push_subs where user_id = me and endpoint <> p_endpoint) >= 10 then
    raise exception 'too many phones';
  end if;
  insert into public.push_subs (endpoint, user_id, p256dh, auth, tz, friends, recap)
  values (p_endpoint, me, p_p256dh, p_auth, zone, coalesce(p_friends, false), coalesce(p_recap, false))
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, tz = excluded.tz,
    friends = excluded.friends, recap = excluded.recap;
end $$;

create or replace function public.push_unsubscribe(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subs where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- ---------- For the sender only (service role) ----------
create or replace function public.push_keys_get() returns table (public_key text, private_key text)
language sql stable security definer set search_path = '' as $$
  select public_key, private_key from private.push_keys where id = 1;
$$;

create or replace function public.push_keys_init(pub text, priv text) returns void
language sql security definer set search_path = '' as $$
  insert into private.push_keys (id, public_key, private_key) values (1, pub, priv) on conflict (id) do nothing;
$$;

create or replace function public.push_gone(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subs where endpoint = p_endpoint;
$$;

-- Takes the alerts that are due (respecting quiet hours and the 2-a-day limit), marks them sent, and returns
-- one row per phone to send to.
create or replace function public.push_claim()
returns table (id bigint, endpoint text, p256dh text, auth text, title text, body text, url text)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.push_enqueue_recaps();
  delete from private.push_outbox o where o.sent_at is null and o.created_at < now() - interval '3 days';
  delete from private.push_outbox o where o.sent_at < now() - interval '40 days';
  return query
  with cand as (
    select o.id, o.user_id, o.kind,
           row_number() over (partition by o.user_id order by o.send_after, o.id) as rn,
           (select count(*) from private.push_outbox x where x.user_id = o.user_id and x.sent_at > now() - interval '24 hours') as already
    from private.push_outbox o
    where o.sent_at is null and o.send_after <= now()
      and exists (select 1 from public.push_subs s
                  where s.user_id = o.user_id and (case when o.kind = 'recap' then s.recap else s.friends end)
                    and extract(hour from now() at time zone s.tz) between 9 and 20)
  ), pick as (
    update private.push_outbox o set sent_at = now()
    from cand c where c.id = o.id and c.rn + c.already <= 2
    returning o.id, o.user_id, o.kind, o.title, o.body, o.url
  )
  select p.id, s.endpoint, s.p256dh, s.auth, p.title, p.body, p.url
  from pick p join public.push_subs s on s.user_id = p.user_id
   and (case when p.kind = 'recap' then s.recap else s.friends end);
end $$;

revoke all on function private.push_wants(uuid, text), private.push_enqueue(uuid, text, text, text, text, text, timestamptz),
  private.push_name(uuid), private.push_dates(date, date), private.push_had_activity(uuid, numeric, numeric),
  private.push_enqueue_recaps(timestamptz), private.push_on_friend(), private.push_on_member(), private.push_on_trip() from public, anon, authenticated;
revoke all on function public.push_public_key(), public.push_subscribe(text, text, text, text, boolean, boolean),
  public.push_unsubscribe(text), public.push_keys_get(), public.push_keys_init(text, text), public.push_gone(text),
  public.push_claim() from public, anon, authenticated;
grant execute on function public.push_public_key() to anon, authenticated;
grant execute on function public.push_subscribe(text, text, text, text, boolean, boolean), public.push_unsubscribe(text) to authenticated;
grant execute on function public.push_keys_get(), public.push_keys_init(text, text), public.push_gone(text), public.push_claim() to service_role;

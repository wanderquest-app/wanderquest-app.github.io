"""Tests for supabase/push.sql (phone alerts), run after reset.sh has loaded everything into the local test database.
Checks who can do what, that only the four kinds of alert are queued, the 2-a-day limit, quiet hours, the
5-minute bundling of trip date changes, and the monthly recap."""
import uuid, datetime, psycopg2
import rls_test_base as B
from rls_test_base import run, check, U, DSN

def svc(sql, params=None):
    """Run as the edge function's service role."""
    con = psycopg2.connect(DSN); cur = con.cursor()
    try:
        cur.execute("set local role service_role"); cur.execute(sql, params or {})
        out = cur.fetchall() if cur.description else cur.rowcount
        con.commit(); return out, None
    except Exception as e:
        con.rollback(); B.LAST[0] = str(e).split("\n")[0]; return None, B.LAST[0]
    finally: con.close()

def su(sql, params=None):
    return run(None, sql, params)[0]

su("grant usage on schema public to service_role")
for n, i in U.items(): run(None, "insert into auth.users(id) values (%(i)s)", {"i": i}, fetch=False)
for n in U: run(n, "insert into public.profiles(user_id, username, display_name) values (%(i)s, %(u)s, %(d)s)", {"i": U[n], "u": n, "d": n.title()}, fetch=False)

# A time zone where it's midday right now (so quiet hours don't get in the way) and one where it's 3 in the morning.
h = datetime.datetime.now(datetime.timezone.utc).hour
def zone_at(local_hour):
    off = (local_hour - h) % 24
    if off > 12: off -= 24
    if off > 12 or off < -14: off = 0
    return "UTC" if off == 0 else f"Etc/GMT{'-' if off > 0 else '+'}{abs(off)}"   # Etc/GMT-2 means UTC+2
DAY, NIGHT = zone_at(13), zone_at(3)
KEY = "B" + "x" * 86
AUTH = "a" * 22
def ep(n): return f"https://fcm.googleapis.com/fcm/send/{n}-{uuid.uuid4().hex}"
def sub(who, endpoint, tz=DAY, friends=True, recap=True):
    return run(who, "select public.push_subscribe(%(e)s, %(k)s, %(a)s, %(z)s, %(f)s, %(r)s)",
               {"e": endpoint, "k": KEY, "a": AUTH, "z": tz, "f": friends, "r": recap})
def queued(who, kind=None):
    return su("select kind, title, body, url, sent_at is not null from private.push_outbox where user_id=%(u)s"
              + (" and kind=%(k)s" if kind else "") + " order by id", {"u": U[who], "k": kind})

# --- who can do what ---
r, e = run("anon", "select * from public.push_subs")
check("strangers can't read the phones list", e is not None or r == [])
r, e = run("anon", "select public.push_public_key()")
check("anyone can read the public key (none yet)", e is None and r == [(None,)])
r, e = run("anon", "select public.push_subscribe('https://fcm.googleapis.com/x', %(k)s, %(a)s, 'UTC', true, true)", {"k": KEY, "a": AUTH})
check("must be signed in to turn alerts on", e is not None)
r, e = sub("alice", "https://evil.example.com/collect")
check("only real push services are accepted", e is not None)
r, e = run("alice", "select public.push_subscribe(%(e)s, 'short', %(a)s, 'UTC', true, true)", {"e": ep("a"), "a": AUTH})
check("bad keys are refused", e is not None)
A1 = ep("alice")
r, e = sub("alice", A1)
check("alice turns alerts on", e is None)
r, e = run("alice", "select endpoint, friends, recap from public.push_subs")
check("alice sees her own phone", r == [(A1, True, True)])
r, e = run("bob", "select * from public.push_subs")
check("bob can't see alice's phone", r == [])
r, e = run("alice", "insert into public.push_subs(endpoint, user_id, p256dh, auth) values ('https://fcm.googleapis.com/z', %(a)s, 'k', 'a')", {"a": U["alice"]}, fetch=False)
check("the phones list can't be written to directly", e is not None)
r, e = run("bob", "update public.push_subs set user_id=%(b)s", {"b": U["bob"]}, fetch=False)
check("bob can't take over alice's phone row", e is not None or r == 0)
for fn in ["public.push_claim()", "public.push_keys_get()", "public.push_keys_init('a','b')", "public.push_gone('x')"]:
    r, e = run("bob", "select " + fn)
    check(f"a signed-in person can't call {fn.split('(')[0]}", e is not None)
r, e = run("bob", "select private.push_enqueue(%(a)s, 'friend', 'x', 'spam', 'spam', '#/', now())", {"a": U["alice"]})
check("a signed-in person can't queue alerts for others", e is not None)
r, e = run("bob", "select * from private.push_outbox")
check("a signed-in person can't read the queue", e is not None)
r, e = run("bob", "select * from private.push_keys")
check("a signed-in person can't read the signing keys", e is not None)
r, e = run("anon", "select * from private.push_keys")
check("strangers can't read the signing keys", e is not None)

# --- keys ---
r, e = svc("select public.push_keys_init('PUB1', 'PRIV1')")
check("the sender stores its keys", e is None)
svc("select public.push_keys_init('PUB2', 'PRIV2')")
r, e = svc("select * from public.push_keys_get()")
check("keys are made once and never replaced", r == [("PUB1", "PRIV1")])
r, e = run("anon", "select public.push_public_key()")
check("the app can read the public key", r == [("PUB1",)])

# --- friend requests ---
B1 = ep("bob"); sub("bob", B1)
run("alice", "insert into public.friendships(requester, addressee) values (%(a)s, %(b)s)", {"a": U["alice"], "b": U["bob"]}, fetch=False)
q = queued("bob")
check("bob gets one alert for alice's friend request", len(q) == 1 and q[0][0] == "friend" and q[0][1] == "Alice sent you a friend request" and q[0][3] == "#/friends")
run("bob", "update public.friendships set status='accepted' where requester=%(a)s", {"a": U["alice"]}, fetch=False)
check("accepting a request sends no alert", queued("alice") == [] and len(queued("bob")) == 1)
run("alice", "insert into public.friendships(requester, addressee) values (%(a)s, %(c)s)", {"a": U["alice"], "c": U["carol"]}, fetch=False)
check("no alert is queued for someone with alerts off", queued("carol") == [])

# --- trips ---
run("dave", "insert into public.friendships(requester, addressee) values (%(d)s, %(b)s)", {"d": U["dave"], "b": U["bob"]}, fetch=False)
run("bob", "update public.friendships set status='accepted' where requester=%(d)s", {"d": U["dave"]}, fetch=False)
T = str(uuid.uuid4())
run("alice", "insert into public.trips(id, created_by, title, city, start_date, end_date) values (%(t)s, %(a)s, 'Prague weekend', 'prague', '2027-02-05', '2027-02-07')", {"t": T, "a": U["alice"]}, fetch=False)
run("alice", "insert into public.trip_members(trip_id, user_id, added_by) values (%(t)s, %(a)s, %(a)s)", {"t": T, "a": U["alice"]}, fetch=False)
check("adding yourself to your own trip sends nothing", queued("alice") == [])
run("alice", "insert into public.trip_members(trip_id, user_id, added_by) values (%(t)s, %(b)s, %(a)s)", {"t": T, "a": U["alice"], "b": U["bob"]}, fetch=False)
q = queued("bob", "trip_add")
check("bob gets 'Alice added you to a trip'", len(q) == 1 and q[0][1] == "Alice added you to a trip" and q[0][2] == "Prague weekend · Fri 5 Feb – Sun 7 Feb" and q[0][3] == "#/trip/" + T)
run("alice", "update public.trips set places='[\"prague-castle\"]'::jsonb, title='Prague!' where id=%(t)s", {"t": T}, fetch=False)
run("alice", "update public.trips set title='Prague weekend' where id=%(t)s", {"t": T}, fetch=False)
check("changing places or the title sends nothing", queued("bob", "trip_dates") == [])
run("alice", "update public.trips set start_date='2027-02-12', end_date='2027-02-14' where id=%(t)s", {"t": T}, fetch=False)
run("alice", "update public.trips set start_date='2027-02-13', end_date='2027-02-14' where id=%(t)s", {"t": T}, fetch=False)
q = queued("bob", "trip_dates")
check("two date changes become one alert with the latest dates", len(q) == 1 and q[0][2] == "Alice changed the dates to Sat 13 Feb – Sun 14 Feb." and q[0][1] == "Prague weekend: new dates")
check("the one who changed the dates gets nothing", queued("alice") == [])
r = su("select send_after > now() + interval '4 minutes' from private.push_outbox where kind='trip_dates'")
check("date changes wait 5 minutes in case more changes follow", r == [(True,)])

# --- sending: 2 a day, quiet hours ---
r, e = svc("select endpoint, title from public.push_claim() order by id")
check("the sender gets bob's 2 due alerts (not the waiting date change)", e is None and r is not None and len(r) == 2 and all(x[0] == B1 for x in r))
r, e = svc("select * from public.push_claim()")
check("sending again gives nothing more", r == [])
su("update private.push_outbox set send_after = now() - interval '1 minute' where kind='trip_dates'")
r, e = svc("select * from public.push_claim()")
check("a third alert the same day waits (2 a day at most)", r == [] and len(queued("bob", "trip_dates")) == 1 and queued("bob", "trip_dates")[0][4] is False)
su("update private.push_outbox set sent_at = sent_at - interval '25 hours' where sent_at is not null")
r, e = svc("select title from public.push_claim()")
check("held alerts go out the next day", r is not None and ("Prague weekend: new dates",) in r and len(r) == 2)

C1 = ep("carol"); sub("carol", C1, tz=NIGHT)
run("eve", "insert into public.friendships(requester, addressee) values (%(e)s, %(c)s)", {"e": U["eve"], "c": U["carol"]}, fetch=False)
r, e = svc("select * from public.push_claim()")
check("nothing is sent at night (held until 9am)", r == [] and len(queued("carol")) == 1)
su("update public.push_subs set tz=%(z)s where user_id=%(c)s", {"z": DAY, "c": U["carol"]})
r, e = svc("select endpoint from public.push_claim()")
check("held alert goes out in the morning", r == [(C1,)])

su("insert into private.push_outbox(user_id, kind, ref, title, body, url, created_at) values (%(c)s, 'friend', 'old', 't', 'b', '#/', now() - interval '4 days')", {"c": U["carol"]})
svc("select * from public.push_claim()")
check("alerts more than 3 days old are dropped", su("select count(*) from private.push_outbox where ref='old'") == [(0,)])

# --- choices ---
D1 = ep("dave"); sub("dave", D1, friends=False, recap=True)
run("eve", "insert into public.friendships(requester, addressee) values (%(e)s, %(d)s)", {"e": U["eve"], "d": U["dave"]}, fetch=False)
check("friend alerts switched off: nothing queued", queued("dave") == [])
sub("dave", D1, friends=False, recap=False)
check("switching both off forgets the phone", su("select count(*) from public.push_subs where user_id=%(d)s", {"d": U["dave"]}) == [(0,)])

# --- monthly recap ---
E1 = ep("eve"); sub("eve", E1, recap=True)
jan1 = "2027-01-01 12:00+00"
def ms(s): return int(datetime.datetime.fromisoformat(s).timestamp() * 1000)
su("insert into public.user_data(user_id, data) values (%(u)s, %(d)s::jsonb)", {"u": U["eve"], "d": '{"memories":[{"ts":%d}],"visits":{}}' % ms("2026-12-10T10:00:00+00:00")})
su("insert into public.user_data(user_id, data) values (%(u)s, %(d)s::jsonb)", {"u": U["bob"], "d": '{"memories":[{"ts":%d}],"visits":{}}' % ms("2026-10-10T10:00:00+00:00")})
su("select private.push_enqueue_recaps(%(t)s)", {"t": "2026-12-20 12:00+00"})
check("no recap alert in the middle of the month", queued("eve", "recap") == [])
su("select private.push_enqueue_recaps(%(t)s)", {"t": jan1})
q = queued("eve", "recap")
check("eve, active in December, gets 'Your December recap is ready' on Jan 1", len(q) == 1 and q[0][1] == "Your December recap is ready" and q[0][3] == "#/recap/lastmonth")
check("bob, with nothing in December, gets no recap alert", queued("bob", "recap") == [])
su("select private.push_enqueue_recaps(%(t)s)", {"t": "2027-01-02 12:00+00"})
check("the recap alert is queued only once a month", len(queued("eve", "recap")) == 1)
su("update private.push_outbox set sent_at=now() where kind='recap'")
su("select private.push_enqueue_recaps(%(t)s)", {"t": "2027-01-03 12:00+00"})
check("...also after it was sent", len(queued("eve", "recap")) == 1)
su("insert into public.user_data(user_id, data) values (%(u)s, %(d)s::jsonb) on conflict (user_id) do update set data=excluded.data",
   {"u": U["carol"], "d": '{"memories":"oops","visits":{"x":{"ts":"soon"},"y":{"ts":%d}}}' % ms("2026-12-05T10:00:00+00:00")})
su("select private.push_enqueue_recaps(%(t)s)", {"t": jan1})
check("odd journal data doesn't break the recap check (a visit counts)", len(queued("carol", "recap")) == 1)

# --- same phone, new account; gone phones; deleting an account ---
sub("bob", A1)
check("a phone used by a new account moves to that account", su("select user_id::text from public.push_subs where endpoint=%(e)s", {"e": A1}) == [(U["bob"],)])
run("alice", "select public.push_unsubscribe(%(e)s)", {"e": B1})
check("alice can't turn off bob's phone", su("select count(*) from public.push_subs where endpoint=%(e)s", {"e": B1}) == [(1,)])
run("bob", "select public.push_unsubscribe(%(e)s)", {"e": B1})
check("bob turns alerts off on his phone", su("select count(*) from public.push_subs where endpoint=%(e)s", {"e": B1}) == [(0,)])
svc("select public.push_gone(%(e)s)", {"e": A1})
check("the sender forgets a phone the push service says is gone", su("select count(*) from public.push_subs where endpoint=%(e)s", {"e": A1}) == [(0,)])
run("eve", "select public.delete_my_account()")
check("deleting an account removes its phones and alerts",
      su("select (select count(*) from public.push_subs where user_id=%(u)s) + (select count(*) from private.push_outbox where user_id=%(u)s)", {"u": U["eve"]}) == [(0,)])

B.summary()

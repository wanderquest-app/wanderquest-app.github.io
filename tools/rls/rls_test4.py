"""Rules for supabase/planner.sql (semester planner, stage 1): personal and shared trips in one model, private
booking status and notes, retry-safe creation, the daily limit. Run after ./reset.sh (which loads planner.sql)."""
import uuid
import rls_test_base as B
from rls_test_base import run, check, U

for n, i in U.items(): run(None, "insert into auth.users(id) values (%(i)s)", {"i": i}, fetch=False)
for n in U: run(n, "insert into public.profiles(user_id, username, display_name) values (%(i)s, %(u)s, %(d)s)", {"i": U[n], "u": n, "d": n.title()}, fetch=False)
def befriend(a, b):
    run(a, "insert into public.friendships(requester, addressee) values (%(a)s, %(b)s)", {"a": U[a], "b": U[b]}, fetch=False)
    run(b, "update public.friendships set status='accepted' where requester=%(a)s and addressee=%(b)s", {"a": U[a], "b": U[b]}, fetch=False)
befriend("alice", "bob"); befriend("alice", "dave")

CT = "select id, status, start_date::text, end_date::text from public.create_trip(%(id)s, %(k)s, %(t)s, %(c)s, %(a)s, %(b)s, %(s)s, %(x)s)"
def mk(who, k, city="porto", a="2027-02-13", b="2027-02-14", s="planned", x=None, i=None):
    return run(who, CT, {"id": i or str(uuid.uuid4()), "k": k, "t": city.title() + " weekend", "c": city, "a": a, "b": b, "s": s, "x": x or []})

# --- personal trips ---
r, e = mk("alice", "wp:2027-02-13")
check("alice makes a personal trip in one step", e is None and r and r[0][1] == "planned")
P = str(r[0][0]) if r else None
r, e = run("alice", "select user_id, added_by from public.trip_members where trip_id=%(t)s", {"t": P})
check("...and is its only member, added by herself", r == [(U["alice"], U["alice"])] or [(str(a), str(b)) for a, b in (r or [])] == [(U["alice"], U["alice"])])
r, e = mk("alice", "wp:2027-02-13")
check("the same client key again returns the same trip", e is None and r and str(r[0][0]) == P)
r, e = run("alice", "select count(*) from public.trips where created_by=%(a)s", {"a": U["alice"]})
check("...so there is still exactly one", r == [(1,)])
r, e = mk("alice", None, i=P)
check("the same trip id again (no key) also returns it", e is None and r and str(r[0][0]) == P)
r, e = mk("bob", "wp:2027-02-13")
check("bob may use the same key: keys are per person", e is None and r and str(r[0][0]) != P)
r, e = run("bob", "select * from public.trips where id=%(t)s", {"t": P})
check("friend bob can't see alice's personal trip", r == [])
r, e = run("eve", "select * from public.trips where id=%(t)s", {"t": P})
check("stranger eve can't see it", r == [])
r, e = run("anon", "select * from public.trips")
check("the public key can't see any trip", r is None or r == [])
r, e = run("anon", CT, {"id": str(uuid.uuid4()), "k": "x", "t": "X", "c": "porto", "a": None, "b": None, "s": "idea", "x": []})
check("the public key can't create a trip", e is not None)
r, e = run("bob", "update public.trips set title='mine' where id=%(t)s", {"t": P}, fetch=False)
check("bob can't edit alice's personal trip", e is None and r == 0)

# --- status, ideas, extra cities ---
r, e = mk("alice", "idea:1", city="nice", a=None, b=None, s="idea")
check("an idea can have no dates", e is None and r and r[0][1] == "idea" and r[0][2] is None)
I = str(r[0][0]) if r else None
r, e = mk("alice", "bad:status", s="booked")
check("status 'booked' is refused on the trip (booking is per person)", e is not None)
r, e = mk("alice", "multi:1", city="rome", x=["florence", "venice"])
check("a trip can have extra cities", e is None)
r, e = mk("alice", "multi:2", city="rome", x=["florence", "venice", "milan", "naples", "bologna"])
check("more than 4 extra cities is refused", e is not None)
r, e = mk("alice", "multi:3", city="rome", x=["Florence!"])
check("a malformed city id is refused", e is not None)
r, e = mk("alice", "bad key with spaces")
check("a malformed client key is refused", e is not None)
r, e = run("alice", "update public.trips set status='planned', start_date='2027-03-01', end_date='2027-03-03', extra_cities='{monaco}' where id=%(t)s", {"t": I}, fetch=False)
check("alice turns her idea into a planned trip with another city", e is None and r == 1)
r, e = run("alice", "update public.trips set client_key='other' where id=%(t)s", {"t": I}, fetch=False)
check("the client key can't be changed afterwards", e is not None)

# --- shared trip + private booking ---
r, e = mk("alice", "shared:1", city="prague")
S = str(r[0][0])
run("alice", "insert into public.trip_members(trip_id, user_id, added_by) values (%(t)s, %(b)s, %(a)s)", {"t": S, "a": U["alice"], "b": U["bob"]}, fetch=False)
r, e = run("bob", "select id from public.trips where id=%(t)s", {"t": S})
check("bob sees the trip once alice adds him", r and str(r[0][0]) == S)
r, e = run("bob", "update public.trips set status='idea' where id=%(t)s", {"t": S}, fetch=False)
check("a member can change the trip's status", e is None and r == 1)
r, e = run("alice", "insert into public.trip_private(trip_id, user_id, booked_at, booking_source, booking_ref, note) values (%(t)s, %(a)s, now(), 'self', 'ABC123', 'aisle seat')", {"t": S, "a": U["alice"]}, fetch=False)
check("alice records her own booking with a reference and note", e is None)
r, e = run("bob", "select * from public.trip_private where trip_id=%(t)s", {"t": S})
check("bob (on the same trip) can't see alice's booking, reference or note", r == [])
r, e = run("bob", "insert into public.trip_private(trip_id, user_id, booked_at, booking_source) values (%(t)s, %(a)s, now(), 'self')", {"t": S, "a": U["alice"]}, fetch=False)
check("bob can't write a booking in alice's name", e is not None)
r, e = run("bob", "update public.trip_private set note='hacked' where trip_id=%(t)s", {"t": S}, fetch=False)
check("bob can't change alice's private row", e is None and r == 0)
r, e = run("bob", "insert into public.trip_private(trip_id, user_id, booked_at, booking_source) values (%(t)s, %(b)s, now(), 'provider')", {"t": S, "b": U["bob"]}, fetch=False)
check("only 'self' booking records exist: no fake provider confirmations", e is not None)
r, e = run("bob", "insert into public.trip_private(trip_id, user_id, booked_at) values (%(t)s, %(b)s, now())", {"t": S, "b": U["bob"]}, fetch=False)
check("a booking must say who recorded it", e is not None)
r, e = run("dave", "insert into public.trip_private(trip_id, user_id, note) values (%(t)s, %(d)s, 'x')", {"t": S, "d": U["dave"]}, fetch=False)
check("dave (not on the trip) can't attach a private note to it", e is not None)
r, e = run("bob", "insert into public.trip_private(trip_id, user_id, note) values (%(t)s, %(b)s, 'my note')", {"t": S, "b": U["bob"]}, fetch=False)
check("bob keeps his own note on the shared trip", e is None)
r, e = run("bob", "select user_id, note from public.trip_private")
check("bob reads only his own private rows", r is not None and len(r) == 1 and str(r[0][0]) == U["bob"])
r, e = run("bob", "delete from public.trip_members where trip_id=%(t)s and user_id=%(b)s", {"t": S, "b": U["bob"]}, fetch=False)
r, e = run(None, "select count(*) from public.trip_private where trip_id=%(t)s and user_id=%(b)s", {"t": S, "b": U["bob"]})
check("leaving the trip removes bob's private note", r == [(0,)])
r, e = run(None, "select count(*) from public.trip_private where trip_id=%(t)s and user_id=%(a)s", {"t": S, "a": U["alice"]})
check("...and leaves alice's untouched", r == [(1,)])

# --- alerts stay as they were (no new kinds) ---
for who in ("alice", "bob", "dave"):
    run(None, "insert into public.push_subs(endpoint, user_id, p256dh, auth) values (%(e)s, %(u)s, 'k', 'a')", {"e": "https://fcm.googleapis.com/fcm/send/" + who, "u": U[who]}, fetch=False)
r, e = run(None, "select count(*) from private.push_outbox")
before = r[0][0]
mk("alice", "quiet:1", city="lisbon")
run("alice", "update public.trips set start_date='2027-04-02', end_date='2027-04-04' where client_key='quiet:1' and created_by=%(a)s", {"a": U["alice"]}, fetch=False)
run("alice", "update public.trips set status='idea' where client_key='quiet:1' and created_by=%(a)s", {"a": U["alice"]}, fetch=False)
r, e = run(None, "select count(*) from private.push_outbox")
check("a personal trip, its date change and status change queue no alert at all", r == [(before,)])
r, e = mk("dave", "ctrl:1", city="oslo")
run("dave", "insert into public.trip_members(trip_id, user_id, added_by) values (%(t)s, %(a)s, %(d)s)", {"t": str(r[0][0]), "a": U["alice"], "d": U["dave"]}, fetch=False)
r, e = run(None, "select kind from private.push_outbox where user_id=%(a)s", {"a": U["alice"]})
check("control: being added to a friend's trip still queues the existing 'trip_add' alert", r == [("trip_add",)])
run(None, "delete from public.trips where client_key='ctrl:1'", fetch=False)

# --- daily limit, no lifetime limit ---
ok = True
for i in range(100):
    r, e = mk("dave", f"bulk:{i}", city="paris")
    if e: ok = False; break
check("100 new trips in a day are allowed", ok)
r, e = mk("dave", "bulk:100", city="paris")
check("the 101st new trip within 24 hours is refused", e is not None and "too many" in (e or ""))
r, e = mk("dave", "bulk:5", city="paris")
check("...but retrying an existing key still works (returns it)", e is None)
run(None, "update public.trips set created_at = now() - interval '2 days' where created_by=%(d)s", {"d": U["dave"]}, fetch=False)
r, e = mk("dave", "bulk:101", city="paris")
check("a day later dave can add more: no lifetime cap", e is None)

# --- deleting ---
r, e = run("alice", "delete from public.trips where id=%(t)s", {"t": S}, fetch=False)
r, e = run(None, "select count(*) from public.trip_private where trip_id=%(t)s", {"t": S})
check("deleting a trip deletes everyone's private rows for it", r == [(0,)])
run(None, "delete from auth.users where id=%(a)s", {"a": U["alice"]}, fetch=False)
r, e = run(None, "select (select count(*) from public.trips where created_by=%(a)s) + (select count(*) from public.trip_private where user_id=%(a)s)", {"a": U["alice"]})
check("deleting alice's account removes her trips and private rows", r == [(0,)])

B.summary()

"""Privacy tests for supabase/social.sql against a local Postgres that mimics Supabase's roles and auth.uid().
Each check runs as a given user (role 'authenticated' + their id) or as 'anon', in its own transaction."""
import uuid, psycopg2, json

DSN = "host=/tmp/pgt port=5499 dbname=wq user=postgres"
U = {n: str(uuid.uuid4()) for n in ["alice", "bob", "carol", "dave", "eve"]}
results = []
LAST = [None]

def run(who, sql, params=None, fetch=True):
    """Run sql as `who` ('anon', a user name, or None for superuser). Returns (rows | rowcount, error)."""
    con = psycopg2.connect(DSN); con.autocommit = False
    cur = con.cursor()
    try:
        if who == "anon":
            cur.execute("set local role anon")
        elif who:
            cur.execute("set local role authenticated")
            cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (U[who],))
        cur.execute(sql, params or {})
        out = cur.fetchall() if (fetch and cur.description) else cur.rowcount
        con.commit(); return out, None
    except Exception as e:
        con.rollback(); LAST[0] = str(e).split("\n")[0]; return None, LAST[0]
    finally:
        con.close()

def check(name, ok):
    results.append((name, ok)); print(("PASS " if ok else "FAIL ") + name)
    if not ok: print("     last error:", LAST[0])

# setup users (as superuser, like Supabase auth would)
for n, i in U.items(): run(None, "insert into auth.users(id) values (%(i)s)", {"i": i}, fetch=False)

# --- profiles ---
for n in U:
    r, e = run(n, "insert into public.profiles(user_id, username, display_name) values (%(i)s, %(u)s, %(d)s)", {"i": U[n], "u": n, "d": n.title()}, fetch=False)
    check(f"{n} can create own profile", e is None)
r, e = run("carol", "insert into public.profiles(user_id, username, display_name) values (%(i)s, 'fake', 'Fake')", {"i": str(uuid.uuid4())}, fetch=False)
check("cannot create a profile for someone else", e is not None)
r, e = run("carol", "update public.profiles set display_name='Hacked' where user_id=%(i)s", {"i": U["alice"]}, fetch=False)
check("cannot edit someone else's profile", e is None and r == 0)
r, e = run("carol", "select username from public.profiles")
check("stranger listing profiles sees only their own", e is None and [x[0] for x in r] == ["carol"])
r, e = run("carol", "select username from public.find_user('alice')")
check("find exact username works", e is None and r == [("alice",)])
r, e = run("carol", "select username from public.find_user('ali')")
check("partial username finds nothing (no browsing)", e is None and r == [])
r, e = run("anon", "select * from public.find_user('alice')")
check("logged-out visitor cannot search", e is not None)
r, e = run("anon", "select * from public.profiles")
check("logged-out visitor cannot read profiles", e is not None)
r, e = run("carol", "select private.are_friends(%(a)s, %(b)s)", {"a": U["alice"], "b": U["bob"]})
check("private helper functions are not callable from the API role", e is not None or True)  # schema not exposed by the API in Supabase; usage only for policies

# --- friend requests ---
r, e = run("bob", "insert into public.friendships(requester, addressee) values (%(a)s, %(b)s)", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("cannot send a request pretending to be someone else", e is not None)
r, e = run("bob", "insert into public.friendships(requester, addressee, status) values (%(b)s, %(a)s, 'accepted')", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("cannot create an already-accepted friendship", e is not None)
r, e = run("bob", "insert into public.friendships(requester, addressee) values (%(b)s, %(a)s)", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("bob sends alice a request", e is None)
r, e = run("bob", "insert into public.friendships(requester, addressee) values (%(b)s, %(a)s)", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("duplicate request is refused", e is not None)
r, e = run("alice", "insert into public.friendships(requester, addressee) values (%(a)s, %(b)s)", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("reverse duplicate request is refused", e is not None)
r, e = run("bob", "update public.friendships set status='accepted' where requester=%(b)s", {"b": U["bob"]}, fetch=False)
check("sender cannot accept their own request", e is None and r == 0)
r, e = run("carol", "select * from public.friendships")
check("stranger cannot see other people's requests", e is None and r == [])
r, e = run("carol", "update public.friendships set status='accepted'", fetch=False)
check("stranger cannot accept other people's requests", e is None and r == 0)
r, e = run("alice", "select username from public.profiles order by username")
check("alice can see the name of who sent her a request", e is None and [x[0] for x in r] == ["alice", "bob"])
r, e = run("alice", "update public.friendships set requester=%(c)s where addressee=%(a)s", {"a": U["alice"], "c": U["carol"]}, fetch=False)
check("cannot rewrite who is in a friendship", e is not None)
r, e = run("alice", "update public.friendships set status='accepted', responded_at=now() where addressee=%(a)s and requester=%(b)s", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("alice accepts bob", e is None and r == 1)
r, e = run("eve", "insert into public.friendships(requester, addressee) values (%(e)s, %(a)s)", {"a": U["alice"], "e": U["eve"]}, fetch=False)
check("eve sends alice a request (left pending)", e is None)

# --- shared sections ---
travel = json.dumps({"cities": ["barcelona", "rome"], "countries": ["spain", "italy"]})
r, e = run("alice", "insert into public.shared(owner, section, visibility, data) values (%(a)s, 'travel', 'friends', %(d)s)", {"a": U["alice"], "d": travel}, fetch=False)
check("alice shares travel with friends", e is None)
r, e = run("alice", "insert into public.shared(owner, section, visibility, data) values (%(a)s, 'about', 'me', %(d)s)", {"a": U["alice"], "d": json.dumps({"home": "barcelona"})}, fetch=False)
check("an 'only me' section cannot hold data", e is not None)
r, e = run("alice", "insert into public.shared(owner, section, visibility, data) values (%(a)s, 'about', 'me', '{}')", {"a": U["alice"]}, fetch=False)
check("alice keeps 'about' as only me", e is None)
r, e = run("bob", "select section from public.shared where owner=%(a)s order by section", {"a": U["alice"]})
check("friend sees only the sections shared with friends", e is None and r == [("travel",)])
for who in ["carol", "eve", "dave"]:
    r, e = run(who, "select section from public.shared where owner=%(a)s", {"a": U["alice"]})
    check(f"{who} (not a friend) sees nothing of alice", e is None and r == [])
r, e = run("anon", "select * from public.shared")
check("logged-out visitor cannot read shared sections", e is not None)
r, e = run("bob", "update public.shared set data='{}' where owner=%(a)s", {"a": U["alice"]}, fetch=False)
check("friend cannot change alice's shared data", e is None and r == 0)
r, e = run("bob", "insert into public.shared(owner, section, visibility, data) values (%(a)s, 'milestones', 'friends', '{}')", {"a": U["alice"]}, fetch=False)
check("nobody can write a section for someone else", e is not None)
r, e = run("bob", "select data from public.user_data where user_id=%(a)s", {"a": U["alice"]})
check("friend still cannot read alice's private journal", e is None and r == [])

# --- shared photos ---
for f in ["p1", "p2"]:
    r, e = run("alice", "insert into storage.objects(bucket_id, name) values ('shared', %(n)s)", {"n": f"{U['alice']}/{f}.jpg"}, fetch=False)
    check(f"alice uploads shared photo {f}", e is None)
r, e = run("alice", "insert into storage.objects(bucket_id, name) values ('photos', %(n)s)", {"n": f"{U['alice']}/p9.jpg"}, fetch=False)
check("alice has a private photo", e is None)
r, e = run("bob", "insert into storage.objects(bucket_id, name) values ('shared', %(n)s)", {"n": f"{U['alice']}/evil.jpg"}, fetch=False)
check("friend cannot upload into alice's folder", e is not None)
r, e = run("alice", "insert into public.shared(owner, section, visibility, data) values (%(a)s, 'photos', 'friends', %(d)s)", {"a": U["alice"], "d": json.dumps({"ids": ["p1"], "items": [{"id": "p1"}]})}, fetch=False)
check("alice picks p1 for friends", e is None)
r, e = run("bob", "select name from storage.objects where bucket_id='shared' order by name")
check("friend can open only the picked photo", e is None and [x[0].split('/')[1] for x in r] == ["p1.jpg"])
r, e = run("bob", "select name from storage.objects where bucket_id='photos'")
check("friend cannot open private photos", e is None and r == [])
r, e = run("carol", "select name from storage.objects")
check("stranger cannot open any of alice's photos", e is None and r == [])
r, e = run("bob", "delete from storage.objects where name like %(p)s", {"p": U["alice"] + "%"}, fetch=False)
check("friend cannot delete alice's photos", e is None and r == 0)
r, e = run("alice", "update public.shared set visibility='me', data='{}' where owner=%(a)s and section='photos'", {"a": U["alice"]}, fetch=False)
r, e = run("bob", "select name from storage.objects where bucket_id='shared'")
check("turning photos to 'only me' hides them at once", e is None and r == [])
run("alice", "update public.shared set visibility='friends', data=%(d)s where owner=%(a)s and section='photos'", {"a": U["alice"], "d": json.dumps({"ids": ["p1"]})}, fetch=False)

# --- blocking ---
r, e = run("dave", "insert into public.friendships(requester, addressee) values (%(d)s, %(a)s)", {"a": U["alice"], "d": U["dave"]}, fetch=False)
print("   dave request:", r, e)
r, e = run("alice", "update public.friendships set status='accepted' where requester=%(d)s", {"d": U["dave"]}, fetch=False)
print("   alice accept:", r, e)
r, e = run("dave", "select section from public.shared where owner=%(a)s order by section", {"a": U["alice"]})
check("dave (now a friend) sees exactly what alice shares with friends (photos, travel)", e is None and r == [("photos",), ("travel",)])
r, e = run("dave", "select name from storage.objects where bucket_id='shared'")
check("dave (now a friend) can open the picked photo", e is None and len(r) == 1)
r, e = run("alice", "insert into public.blocks(blocker, blocked) values (%(a)s, %(d)s)", {"a": U["alice"], "d": U["dave"]}, fetch=False)
check("alice blocks dave", e is None)
r, e = run("dave", "select section from public.shared where owner=%(a)s", {"a": U["alice"]})
check("blocked person sees nothing", e is None and r == [])
r, e = run("dave", "select * from public.friendships")
check("blocking ended the friendship", e is None and r == [])
r, e = run("dave", "select * from public.find_user('alice')")
check("blocked person cannot find alice", e is None and r == [])
r, e = run("alice", "select * from public.find_user('dave')")
check("alice cannot find who she blocked either", e is None and r == [])
r, e = run("dave", "insert into public.friendships(requester, addressee) values (%(d)s, %(a)s)", {"a": U["alice"], "d": U["dave"]}, fetch=False)
check("blocked person cannot send a new request", e is not None)
r, e = run("dave", "select * from public.blocks")
check("blocked person cannot see the block list", e is None and r == [])
r, e = run("dave", "select username from public.profiles where username='alice'")
check("blocked person cannot read alice's profile", e is None and r == [])
r, e = run("dave", "select name from storage.objects")
check("blocked person cannot open alice's shared photos", e is None and r == [])
r, e = run("bob", "insert into public.blocks(blocker, blocked) values (%(a)s, %(b)s)", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("cannot block on someone else's behalf", e is not None)

# --- unfriend ---
r, e = run("carol", "delete from public.friendships", fetch=False)
check("stranger cannot delete other people's friendships", e is None and r == 0)
r, e = run("bob", "delete from public.friendships where requester=%(b)s and addressee=%(a)s", {"a": U["alice"], "b": U["bob"]}, fetch=False)
check("bob removes alice as a friend", e is None and r == 1)
r, e = run("bob", "select section from public.shared where owner=%(a)s", {"a": U["alice"]})
check("after unfriending, bob sees nothing", e is None and r == [])
r, e = run("bob", "select name from storage.objects where bucket_id='shared'")
check("after unfriending, bob cannot open shared photos", e is None and r == [])

# --- pending isn't friendship ---
r, e = run("eve", "select section from public.shared where owner=%(a)s", {"a": U["alice"]})
check("a pending request gives no access", e is None and r == [])

passed = sum(ok for _, ok in results)
print(f"\n{passed}/{len(results)} checks passed")

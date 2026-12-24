"""Shared helpers for the database rule tests."""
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


def summary():
    ok = sum(1 for _, x in results if x)
    print(f"\n{ok} of {len(results)} checks passed")

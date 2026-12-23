# Friends end-to-end test (local only)

Runs the real app against a local stand-in for Supabase, with the real `supabase/setup.sql` and
`supabase/social.sql` loaded into Postgres, so the database's own rules decide every access.

- Postgres 16 test cluster on port 5499 (socket /tmp/pgt), loaded with `tools/rls/mock.sql` (see tools/rls).
- PostgREST 12 (`postgrest pgrst.conf`) serves the REST API on port 3001.
- `gateway.js` (Node: pg, busboy, jsonwebtoken) on port 54321 stands in for Supabase auth, REST and storage.
  Storage access is decided by the real `storage.objects` policies. Test-only: never deploy it.
- `run.sh` copies the app to /tmp/wqt with the Supabase URL pointed at the gateway (served on port 8012),
  resets the database and runs `test_friends.py` (Playwright): two people sign in, choose usernames, send and
  accept a request, share sections and photos, unpick and hide them, block and unblock.

Dec 23 2026: all 31 checks passed.

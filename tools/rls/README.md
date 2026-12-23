# Privacy tests for supabase/social.sql

Runs the friends/sharing rules against a throwaway local Postgres that mimics Supabase's roles,
`auth.uid()` and storage tables (`mock.sql`), then tries every kind of access as five pretend users.

    # one-time: start a local Postgres 16 on port 5499 with its socket in /tmp/pgt (see reset.sh)
    ./reset.sh            # fresh database: mock.sql + setup.sql + social.sql
    python3 rls_test.py   # needs psycopg2-binary; prints PASS/FAIL per check

All 63 checks passed on Dec 23 2026 before social.sql was applied to the live project.

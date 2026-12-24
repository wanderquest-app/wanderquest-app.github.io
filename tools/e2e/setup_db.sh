#!/bin/bash
set -e
P="psql -h /tmp/pgt -p 5499 -U postgres -q -v ON_ERROR_STOP=1"
$P -c "drop database if exists wqe" -c "create database wqe" >/dev/null
$P -d wqe -f /tmp/pgt/mock.sql >/dev/null
$P -d wqe <<'SQL'
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid $$;
do $$ begin if not exists (select from pg_roles where rolname='authenticator') then create role authenticator login password 'authpw' noinherit; end if; end $$;
grant anon, authenticated, service_role to authenticator;
grant usage on schema public to service_role;
SQL
cp /home/claude/wanderquest/supabase/setup.sql /home/claude/wanderquest/supabase/social.sql /home/claude/wanderquest/supabase/social2.sql /home/claude/wanderquest/supabase/push.sql /home/claude/wanderquest/supabase/planner.sql /tmp/e2e/
$P -d wqe -f /tmp/e2e/setup.sql 2>&1 | grep -v NOTICE || true
$P -d wqe -f /tmp/e2e/social.sql 2>&1 | grep -v NOTICE || true
$P -d wqe -f /tmp/e2e/social2.sql 2>&1 | grep -v NOTICE || true
$P -d wqe -f /tmp/e2e/push.sql 2>&1 | grep -v NOTICE || true
$P -d wqe -f /tmp/e2e/planner.sql 2>&1 | grep -v NOTICE || true
echo db-ok

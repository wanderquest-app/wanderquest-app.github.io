#!/bin/bash
set -e
P="psql -h /tmp/pgt -p 5499 -U postgres -q -v ON_ERROR_STOP=1"
$P -c "drop database if exists wq" -c "create database wq" >/dev/null
cp /home/claude/wanderquest/supabase/setup.sql /home/claude/wanderquest/supabase/social.sql /home/claude/wanderquest/supabase/social2.sql /home/claude/wanderquest/supabase/push.sql /home/claude/wanderquest/supabase/planner.sql /tmp/pgt/
$P -d wq -f /tmp/pgt/mock.sql >/dev/null
$P -d wq -f /tmp/pgt/setup.sql 2>&1 | grep -v NOTICE || true
$P -d wq -f /tmp/pgt/social.sql 2>&1 | grep -v NOTICE || true
$P -d wq -f /tmp/pgt/social2.sql 2>&1 | grep -v NOTICE || true
$P -d wq -f /tmp/pgt/push.sql 2>&1 | grep -v NOTICE || true
$P -d wq -f /tmp/pgt/planner.sql 2>&1 | grep -v NOTICE || true
echo reset-ok

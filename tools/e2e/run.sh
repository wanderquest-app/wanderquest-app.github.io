#!/bin/bash
cd /home/claude/wanderquest && cp index.html app.js styles.css data.js catalog.js planner.js holidays.js sw.js /tmp/wqt/ && sed -i 's#https://faznmophcukohjnxdwgn.supabase.co#http://localhost:54321#' /tmp/wqt/app.js
cd /tmp/e2e && pkill -f "postgrest pgrst.conf"; sleep 0.5; ./setup_db.sh > setup.log 2>&1 || { cat setup.log; exit 1; }; (/tmp/pgrst/postgrest pgrst.conf > pgrst.log 2>&1 &); sleep 1.5; rm -rf files; pkill -f gateway.js; sleep 0.3; (node gateway.js > gw.log 2>&1 &); sleep 1
timeout 400 python3 ${1:-test_friends.py} 2>&1 | grep -v "agent-proxy\|images.unsplash\|If a host\|Allowed domains\|Use the Read\|^$"

-- WanderQuest: runs the alert sender every 5 minutes. Run once in the Supabase SQL editor after push.sql and after
-- the edge function "push-send" is deployed (with "Verify JWT" off; it only sends what push_claim() says is due).
-- The key below is the public (publishable) key the app already uses; it is not a secret.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule(jobid) from cron.job where jobname = 'wanderquest-push';
select cron.schedule('wanderquest-push', '*/5 * * * *', $job$
  select net.http_post(
    url := 'https://faznmophcukohjnxdwgn.supabase.co/functions/v1/push-send',
    headers := '{"Content-Type": "application/json", "apikey": "sb_publishable_oWewg_Oe25t3hulGGIQItA_WMsyMLMC"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
$job$);

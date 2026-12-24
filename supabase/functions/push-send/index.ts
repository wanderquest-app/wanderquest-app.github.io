// WanderQuest alert sender (Supabase Edge Function "push-send"). Runs every 5 minutes (supabase/push_cron.sql).
// It sends whatever push_claim() says is due; the database decides what is due (only four kinds of alert, at most
// 2 a day per person, none at night). Calling it more often than that sends nothing extra.
// The first time it runs it makes its own signing (VAPID) keys and stores them in the database (private.push_keys),
// so no secret has to be copied anywhere by hand.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL")!;
// The project's secret key (Supabase adds it to every function); the legacy service_role key as a fallback.
const secretKeys = (() => { try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); } catch { return {}; } })();
const key = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

async function keys() {
  let { data, error } = await sb.rpc("push_keys_get");
  if (error) throw error;
  if (!data || !data.length) {
    const k = webpush.generateVAPIDKeys();
    const r = await sb.rpc("push_keys_init", { pub: k.publicKey, priv: k.privateKey });
    if (r.error) throw r.error;
    ({ data, error } = await sb.rpc("push_keys_get"));   // another run may have won the race; use what's stored
    if (error) throw error;
  }
  return data[0] as { public_key: string; private_key: string };
}

Deno.serve(async () => {
  try {
    const k = await keys();
    webpush.setVapidDetails("https://wanderquest-app.github.io/", k.public_key, k.private_key);
    const { data: due, error } = await sb.rpc("push_claim");
    if (error) throw error;
    let sent = 0, gone = 0, failed = 0;
    for (const a of due || []) {
      const payload = JSON.stringify({ title: a.title, body: a.body, url: a.url, tag: "wq-" + a.id });
      try {
        await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, payload,
          { TTL: 60 * 60 * 24, urgency: "normal" });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) { gone++; await sb.rpc("push_gone", { p_endpoint: a.endpoint }); }
        else { failed++; console.error("push failed", code, String((e as Error).message || e).slice(0, 200)); }
      }
    }
    return Response.json({ sent, gone, failed });
  } catch (e) {
    console.error(e);
    return Response.json({ error: "could not run" }, { status: 500 });
  }
});

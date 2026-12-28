"""Install card + alerts, end to end against the local stand-in (run with run.sh test_push.py).
The phone's push service can't be reached from a test browser, so the page's PushManager and Notification are
replaced by small stand-ins; the database rows, the sender (Deno) and the encryption are the real ones."""
import asyncio, json, subprocess, os
from playwright.async_api import async_playwright
from test_friends import seedA, seedB, BASE, mkuser, login
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
def db(sql):
    return subprocess.run(["psql", "-h", "/tmp/pgt", "-p", "5499", "-U", "postgres", "-d", "wqe", "-tAc", sql], capture_output=True, text=True).stdout.strip()

IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"
ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
SUB = json.load(open("/tmp/push/sub.json"))
STUB = """(() => {
  const SUB = %s, standalone = %s;
  if (standalone) Object.defineProperty(navigator, 'standalone', { get: () => true });
  const perm = () => sessionStorage.getItem('perm') || 'default';
  Object.defineProperty(Notification, 'permission', { get: perm });
  Notification.requestPermission = async () => { sessionStorage.setItem('perm', 'granted'); return 'granted'; };
  const mk = () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/test-' + (sessionStorage.getItem('subid') || 'x'),
    toJSON() { return { endpoint: this.endpoint, keys: SUB }; },
    async unsubscribe() { sessionStorage.removeItem('subid'); sessionStorage.setItem('unsubs', +(sessionStorage.getItem('unsubs') || 0) + 1); return true; } });
  PushManager.prototype.getSubscription = async function () { return sessionStorage.getItem('subid') ? mk() : null; };
  PushManager.prototype.subscribe = async function (o) {
    sessionStorage.setItem('appkey', o && o.applicationServerKey ? o.applicationServerKey.length : 0);
    sessionStorage.setItem('subid', Math.random().toString(36).slice(2)); return mk(); };
})();"""

async def card(pg):
    el = await pg.query_selector(".phone-card")
    return (await el.inner_text()) if el else ""

async def main():
    mkuser("anna@t.t"); mkuser("ben@t.t")
    db("insert into private.push_keys(id, public_key, private_key) values (1, 'BOw2782ONBBvuQNA6Sl_y6kImxy8xTtGWnqh9n7-nNfJs2ltOUH0rdie-h-RoWMF1ztFeIPvVeyX-tUj4OsRbzc', 'unused') on conflict do nothing")
    async with async_playwright() as p:
        b = await p.chromium.launch()
        errs = []
        async def ctx(ua=None, w=390, standalone=False):
            c = await b.new_context(viewport={"width": w, "height": 844}, user_agent=ua, timezone_id="Europe/Madrid", is_mobile=bool(ua), has_touch=bool(ua))
            await c.add_init_script(STUB % (json.dumps(SUB), "true" if standalone else "false"))
            pg = await c.new_page()
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
            return pg
        async def seed(pg, s):
            await pg.goto(BASE); await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", s)
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)

        # --- iPhone in Safari: the install card ---
        I = await ctx(IPHONE); await seed(I, seedA())
        t = await card(I)
        check("Put Track My Travel on your home screen" in t and "Add to Home Screen" in t and "Share" in t, "iPhone Safari: Passport shows the home screen steps")
        await I.screenshot(path="/tmp/e2e/P_ios_card.png")
        await I.click("[data-pcno=install]"); await I.wait_for_timeout(300)
        check(await card(I) == "", "'Got it' hides the card")
        await I.reload(); await I.wait_for_timeout(1200)
        check(await card(I) == "", "...and it stays hidden")
        await I.evaluate("()=>{const m=JSON.parse(localStorage.getItem('wanderquest.phone'));m.installNoAt-=8*864e5;localStorage.setItem('wanderquest.phone',JSON.stringify(m))}")
        await I.reload(); await I.wait_for_timeout(1200)
        check("home screen" in await card(I), "it comes back once a week later")
        await I.click("[data-pcno=install]"); await I.wait_for_timeout(200)
        await I.evaluate("()=>{const m=JSON.parse(localStorage.getItem('wanderquest.phone'));m.installNoAt-=30*864e5;localStorage.setItem('wanderquest.phone',JSON.stringify(m))}")
        await I.reload(); await I.wait_for_timeout(1200)
        check(await card(I) == "", "after the second 'Got it' it never comes back")
        await I.evaluate("()=>document.querySelector('#open-settings')?.click()"); await I.wait_for_timeout(500)
        st = await I.inner_text("#sheet-body") if await I.is_visible("#sheet-body") else ""
        check("Alerts" in st and "Add to home screen" in st, "Settings has Alerts and Add to home screen")
        await I.click("#s-alerts"); await I.wait_for_timeout(600)
        st = await I.inner_text("#sheet-body")
        check("once Track My Travel is on your home screen" in st and "never between 9pm and 9am" in st, "iPhone in Safari: Alerts says add it to the home screen first")
        await I.screenshot(path="/tmp/e2e/P_ios_alerts_needinstall.png")

        # --- computer: no card ---
        D = await ctx(None, 1366); await seed(D, seedA())
        check(await card(D) == "", "computer: no install card on the Passport")

        # --- Android Chrome: the real install button ---
        AN = await ctx(ANDROID); await seed(AN, seedA())
        check("menu" in await card(AN), "Android without the install prompt: menu steps")
        await AN.evaluate("""()=>{const e=new Event('beforeinstallprompt');e.prompt=()=>{window.__prompted=1};e.userChoice=Promise.resolve({outcome:'accepted'});window.dispatchEvent(e)}""")
        await AN.wait_for_timeout(500)
        check(await AN.is_visible("#pc-install"), "Android: 'Add to home screen' button when Chrome offers to install")
        await AN.click("#pc-install"); await AN.wait_for_timeout(400)
        check(await AN.evaluate("()=>window.__prompted===1"), "...which opens Chrome's install prompt")

        # --- iPhone, from the home screen, logged in: alerts ---
        H = await ctx(IPHONE, standalone=True)
        await login(H, "anna@t.t", seedA()); await H.goto("about:blank"); await H.goto(BASE + "#/journal"); await H.wait_for_timeout(2500)
        t = await card(H)
        check("Turn on alerts?" in t and "Never more than 2 a day" in t, "on the home screen: the card offers alerts instead")
        await H.screenshot(path="/tmp/e2e/P_alerts_card.png")
        await H.click("#pc-alerts"); await H.wait_for_timeout(2000)
        uid = db("select id from auth.users order by 1").split("\n")
        row = db("select friends, recap, tz, endpoint like 'https://fcm.googleapis.com/fcm/send/test-%' from public.push_subs")
        check(row == "t|t|Europe/Madrid|t", "turning alerts on saves this phone (both kinds, its time zone): " + row)
        check(await H.evaluate("()=>sessionStorage.getItem('appkey')") == "65", "subscribed with the server's public key")
        check(await card(H) == "", "the card is gone once alerts are on")
        await H.evaluate("()=>document.querySelector('#open-settings')?.click()"); await H.wait_for_timeout(800)
        st = await H.inner_text("#sheet-body")
        check("Friends and trips, monthly recap" in st, "Settings shows what's on: " + st.split("Alerts")[1][:40].replace("\n", " ") if "Alerts" in st else "Settings shows alerts")
        check("Add to home screen" not in st, "no 'Add to home screen' row once it's on the home screen")
        await H.click("#s-alerts"); await H.wait_for_timeout(1200)
        check(await H.is_checked("#al-f") and await H.is_checked("#al-r"), "Alerts sheet shows both switched on")
        await H.screenshot(path="/tmp/e2e/P_alerts_sheet.png")
        await H.click("#al-r"); await H.wait_for_timeout(1200)
        check(db("select friends, recap from public.push_subs") == "t|f", "switching off the recap saves it")
        await H.click("#al-f"); await H.wait_for_timeout(1200)
        check(db("select count(*) from public.push_subs") == "0" and await H.evaluate("()=>sessionStorage.getItem('unsubs')") == "1", "switching both off forgets the phone")
        check("Alerts are off" in await H.inner_text("#al-msg"), "...and says so")
        await H.click("#al-f"); await H.wait_for_timeout(1500)
        check(db("select friends, recap from public.push_subs") == "t|f", "switching friends back on subscribes again")
        await H.keyboard.press("Escape"); await H.wait_for_timeout(400)

        # A tapped alert opens the page it's about
        await H.evaluate("()=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{go:'#/friends'}}))"); await H.wait_for_timeout(500)
        check(H.url.endswith("#/friends"), "a tapped alert opens its page")
        await H.evaluate("()=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{go:'javascript:alert(1)'}}))"); await H.wait_for_timeout(300)
        check(H.url.endswith("#/friends"), "...and ignores anything that isn't an app page")

        # Ben sends Anna a friend request -> one real alert, encrypted for Anna's phone
        B = await ctx(None, 1366); await login(B, "ben@t.t", seedB())
        for pg, n in ((H, "anna.r"), (B, "ben_o")):
            await pg.goto(BASE + "#/friends"); await pg.wait_for_timeout(1500)
            await pg.fill("#un-name", n); await pg.click("#un-form button[type=submit]"); await pg.wait_for_timeout(1200)
        await B.fill("#fr-q", "anna.r"); await B.click("#fr-find button"); await B.wait_for_timeout(800); await B.click("#fr-add"); await B.wait_for_timeout(1500)
        q = db("select title, url from private.push_outbox")
        check(q.startswith("Ben") and q.endswith("sent you a friend request|#/friends"), "Ben's request queues one alert for Anna: " + q)
        db("update public.push_subs set endpoint='https://127.0.0.1:8099/ok/anna', tz='UTC'")
        hr = int(subprocess.run(["date", "-u", "+%H"], capture_output=True, text=True).stdout)
        off = (13 - hr) % 24; off = off - 24 if off > 12 else off
        db(f"update public.push_subs set tz='{'UTC' if off == 0 else ('Etc/GMT-' + str(off) if off > 0 else 'Etc/GMT+' + str(-off))}'")
        svc = subprocess.run(["node", "-e", "console.log(require('jsonwebtoken').sign({sub:'00000000-0000-0000-0000-000000000000',role:'service_role'},'local-test-secret-local-test-secret-123456'))"], capture_output=True, text=True, cwd="/tmp/e2e").stdout.strip()
        db("delete from private.push_keys")  # let the sender make its own keys, as it will on the live project
        env = dict(os.environ, SUPABASE_URL="http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY=svc, DENO_CERT="/tmp/push/c.pem", NODE_EXTRA_CA_CERTS="/tmp/push/c.pem")
        fn = subprocess.Popen(["/tmp/push/node_modules/.bin/deno", "run", "-A", "--quiet", "--cert", "/tmp/push/c.pem", "/home/claude/wanderquest/supabase/functions/push-send/index.ts"], env=env, stdout=subprocess.DEVNULL, stderr=open("/tmp/push/fn2.log", "w"))
        await asyncio.sleep(8)
        before = len(json.loads(subprocess.run(["curl", "-sk", "https://127.0.0.1:8099/log"], capture_output=True, text=True).stdout))
        out = subprocess.run(["curl", "-s", "-m", "20", "http://127.0.0.1:8000/"], capture_output=True, text=True).stdout
        log = json.loads(subprocess.run(["curl", "-sk", "https://127.0.0.1:8099/log"], capture_output=True, text=True).stdout)[before:]
        fn.terminate()
        msg = json.loads(log[0]["text"]) if log and log[0].get("text") else {}
        check(out.strip() == '{"sent":1,"gone":0,"failed":0}', "the sender sends one alert: " + out)
        check(msg.get("title", "").endswith("sent you a friend request") and msg.get("url") == "#/friends", "Anna's phone can decrypt it: " + json.dumps(msg))
        pk = db("select public_key from private.push_keys")
        check(len(pk) == 87 and ("k=" + pk) in log[0]["auth"], "the sender made its own keys and signs with them")

        # Logging out turns this phone's alerts off (put back the address the test changed for the pretend service)
        sid = await H.evaluate("()=>sessionStorage.getItem('subid')")
        db(f"update public.push_subs set endpoint='https://fcm.googleapis.com/fcm/send/test-{sid}'")
        await H.goto(BASE + "#/journal"); await H.wait_for_timeout(800)
        await H.evaluate("()=>document.querySelector('#open-settings')?.click()"); await H.wait_for_timeout(800)
        await H.click("#s-out"); await H.wait_for_timeout(2500)
        check(db("select count(*) from public.push_subs") == "0", "logging out removes this phone's alerts")

        # Logged out, on the home screen: alerts need an account
        H2 = await ctx(IPHONE, standalone=True); await seed(H2, seedA())
        check(await card(H2) == "", "logged out on the home screen: no alerts card")
        await H2.evaluate("()=>document.querySelector('#open-settings')?.click()"); await H2.wait_for_timeout(600)
        await H2.click("#s-alerts"); await H2.wait_for_timeout(600)
        check("need an account" in await H2.inner_text("#sheet-body"), "Alerts says they need an account")

        check(not errs, "no page errors: " + "; ".join(errs[:3]))
        await b.close()
    print("FAILS:", fails)
if __name__ == "__main__": asyncio.run(main())

import asyncio, json, sys, urllib.request
from playwright.async_api import async_playwright
BASE = "http://localhost:8012/"
DAY = 86400000
T0 = 1788000000000  # Aug 2026

def mkuser(email):
    req = urllib.request.Request("http://localhost:54321/__users", data=json.dumps({"email": email, "password": "pw123456"}).encode(), method="POST")
    return json.load(urllib.request.urlopen(req))

def seedA():
    return {"plan": [], "visits": {
        "sagrada-familia": {"ts": T0 + 2*DAY, "verified": False},
        "eiffel-tower": {"ts": T0 + 30*DAY, "verified": True, "distance": 40},
        "belem-tower": {"ts": T0 + 60*DAY, "verified": False}},
        "memories": [
          {"id": "m1", "ts": T0 + 30*DAY, "title": "Eiffel Tower", "place": "Eiffel Tower", "cityId": "paris", "spotId": "eiffel-tower", "caption": "private note", "photoId": "p1"},
          {"id": "m2", "ts": T0 + 2*DAY, "title": "Sagrada Família", "place": "Sagrada Família", "cityId": "barcelona", "spotId": "sagrada-familia", "caption": "", "photoId": "p2"},
          {"id": "m3", "ts": T0 + 60*DAY, "title": "Belém Tower", "place": "Belém Tower", "cityId": "lisbon", "spotId": "belem-tower", "caption": "", "photoId": "p3", "fav": True}],
        "travelFrom": "", "profile": {"first": "Anna", "last": "Ruiz", "email": "anna@t.t", "over13": True, "from": "US", "mode": "study", "city": "barcelona", "tripFrom": "", "tripTo": "", "createdAt": 1, "color": "#0b7f86"},
        "wishCities": ["rome"], "visitedCountries": [], "visitedCities": [], "tickedAt": {}, "stamps": {"paris": {"ts": T0 + 29*DAY, "how": "arrived"}}, "todo": {}, "savedAt": T0}

def seedB():
    return {"plan": [], "visits": {"eiffel-tower": {"ts": T0 + 10*DAY, "verified": False}},
        "memories": [], "travelFrom": "", "profile": {"first": "Ben", "last": "Okafor", "email": "ben@t.t", "over13": True, "from": "GB", "mode": "travel", "city": "rome", "tripFrom": "", "tripTo": "", "createdAt": 1},
        "wishCities": [], "visitedCountries": [], "visitedCities": ["lisbon"], "tickedAt": {"lisbon": T0}, "stamps": {}, "todo": {}, "savedAt": T0}

PHOTO_JS = """async ([id, color]) => {
  const c = document.createElement('canvas'); c.width = 800; c.height = 1000;
  const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0,0,800,1000); g.fillStyle='#fff'; g.font='bold 120px sans-serif'; g.fillText(id, 200, 520);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .9));
  const d = await new Promise((res, rej) => { const q = indexedDB.open('wanderquest-photos', 1); q.onupgradeneeded = () => q.result.createObjectStore('photos'); q.onsuccess = () => res(q.result); q.onerror = rej; });
  await new Promise(r => { const tx = d.transaction('photos', 'readwrite'); tx.objectStore('photos').put(blob, id); tx.oncomplete = r; });
}"""

fails = []
def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: fails.append(msg)

async def login(pg, email, seed):
    await pg.goto(BASE)
    await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", seed)
    await pg.goto(BASE + "#/login"); await pg.reload(); await pg.wait_for_timeout(600)
    await pg.fill("#l-email", email); await pg.fill("input[type=password]", "pw123456")
    await pg.click("#l-go"); await pg.wait_for_timeout(1500)

async def main():
    mkuser("anna@t.t"); mkuser("ben@t.t"); mkuser("cara@t.t")
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ca = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
        cb = await b.new_context(viewport={"width": 1366, "height": 900})
        A = await ca.new_page(); B = await cb.new_page()
        errs = []
        for name, pg in (("A", A), ("B", B)):
            pg.on("pageerror", lambda e, n=name: errs.append(n + ": " + str(e)))
            pg.on("console", lambda m, n=name: errs.append(n + " console: " + m.text) if m.type == "error" else None)
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        await A.goto(BASE)
        for pid, col in (("p1", "#2f5bea"), ("p2", "#b0207a"), ("p3", "#0b7f86")):
            await A.evaluate(PHOTO_JS, [pid, col])
        await login(A, "anna@t.t", seedA())
        check("#/journal" in A.url, "Anna logs in and lands on Passport")
        await A.wait_for_timeout(1500)
        txt = await A.inner_text("main")
        check("Special stamps" not in txt, "Passport has no special stamps (removed Dec 24)")

        # Friends tab: choose username
        await A.click(".tabs a[data-tab=friends]"); await A.wait_for_timeout(1200)
        check(await A.is_visible("#un-form"), "Anna is asked to choose a username")
        await A.screenshot(path="/tmp/e2e/a_username.png")
        await A.fill("#un-name", "anna.r"); await A.click("#un-form button[type=submit]"); await A.wait_for_timeout(1200)
        check(await A.is_visible("#fr-invite"), "Friends page appears after choosing a username")
        await A.screenshot(path="/tmp/e2e/a_friends_empty.png", full_page=True)

        # Ben: username clash, then his own; find Anna and add
        await login(B, "ben@t.t", seedB())
        await B.goto(BASE + "#/friends"); await B.wait_for_timeout(1500)
        await B.fill("#un-name", "anna.r"); await B.click("#un-form button[type=submit]"); await B.wait_for_timeout(800)
        check("taken" in (await B.inner_text("#un-err")), "Taken username is refused")
        await B.fill("#un-name", "ben_o"); await B.click("#un-form button[type=submit]"); await B.wait_for_timeout(1200)
        await B.fill("#fr-q", "anna"); await B.click("#fr-find button"); await B.wait_for_timeout(800)
        check("No one has" in await B.inner_text("#fr-result"), "Partial username finds nobody (no browsing)")
        await B.fill("#fr-q", "anna.r"); await B.click("#fr-find button"); await B.wait_for_timeout(800)
        check("Anna Ruiz" in await B.inner_text("#fr-result"), "Exact username finds Anna")
        await B.click("#fr-add"); await B.wait_for_timeout(1200)
        check("Waiting for them" in await B.inner_text("main"), "Ben's sent request shows as waiting")

        # Before accepting, Ben can't open Anna's page
        anna_id = await A.evaluate("JSON.parse(localStorage.getItem('wanderquest.sync')).uid")
        await B.goto(BASE + "#/friend/" + anna_id); await B.wait_for_timeout(1200)
        check("Not on your friends list" in await B.inner_text("main"), "Pending: Ben can't see Anna's page")

        # Anna accepts
        await A.goto(BASE + "#/journal"); await A.reload(); await A.wait_for_timeout(1500)
        await A.goto(BASE + "#/friends"); await A.wait_for_timeout(1500)
        check("Friend requests" in await A.inner_text("main"), "Anna sees Ben's request")
        await A.screenshot(path="/tmp/e2e/a_request.png", full_page=True)
        await A.click("[data-accept]"); await A.wait_for_timeout(1500)
        check("Ben Okafor" in await A.inner_text(".flist"), "Ben is in Anna's friends list")

        # Nothing shared yet: Ben sees only the name
        await B.goto(BASE + "#/friends"); await B.reload(); await B.wait_for_timeout(1500)
        await B.goto(BASE + "#/friend/" + anna_id); await B.wait_for_timeout(1500)
        t = await B.inner_text("main")
        check("hasn't shared anything else" in t and "Where Anna has been" not in t, "Private by default: friend sees only the name")

        # Anna shares travel, about, milestones and 2 photos
        await A.click("#fr-privacy"); await A.wait_for_timeout(800)
        await A.screenshot(path="/tmp/e2e/a_privacy.png", full_page=True)
        for sec in ("about", "travel", "photos"):
            await A.click(f"[data-share={sec}][data-vis=friends]"); await A.wait_for_timeout(150)
        await A.click("#pv-pick"); await A.wait_for_timeout(600)
        await A.screenshot(path="/tmp/e2e/a_picker.png")
        await A.click("[data-fp=m3]"); await A.click("[data-fp=m2]")
        await A.click("#fp-done"); await A.wait_for_timeout(4000)

        await B.reload(); await B.wait_for_timeout(2500)
        t = await B.inner_text("main")
        check("In common" in t and "France" in t and "Portugal" in t, "Ben sees In common (France, Portugal)")
        check("Ideas from Anna" in t and "Barcelona" in t, "Ben sees ideas (Barcelona)")
        check("Special stamps" not in t and "First country abroad" not in t, "No special stamps on a friend's page")
        check("private note" not in t, "Anna's private note is not shown")
        check(await B.query_selector("main .fphoto") is None and "2 photos" in t, "Photos sit behind one card ('2 photos'), not a long grid")
        await B.screenshot(path="/tmp/e2e/b_friend_desktop.png", full_page=True)
        await B.click("#fp-photos"); await B.wait_for_timeout(1200)
        imgs = await B.evaluate("[...document.querySelectorAll('#sheet-body .fphoto img')].map(i => i.complete && i.naturalWidth)")
        check(len(imgs) == 2 and all(imgs), f"Tapping it shows exactly the 2 picked photos, loaded ({imgs})")
        await B.screenshot(path="/tmp/e2e/b_friend_photos.png")
        await B.click("#sheet-body .fphoto"); await B.wait_for_timeout(500)
        check(await B.is_visible("#sheet-body .fbig") and await B.is_visible("#fph-back"), "A photo opens big, with 'All photos' to go back")
        await B.click("#fph-back"); await B.wait_for_timeout(500)
        check(len(await B.query_selector_all("#sheet-body .fphoto")) == 2, "'All photos' goes back to the grid")
        await B.keyboard.press("Escape"); await B.wait_for_timeout(400)
        cos = await B.evaluate("[...document.querySelectorAll('.fco b')].map(b=>b.textContent)")
        check("France" in cos and "Portugal" in cos and await B.query_selector("main a.fchip[href^='#/city/']") is None, f"Where Anna has been: one tile per country, no long city list ({cos})")
        await B.click(".fco[data-fco='been:france']"); await B.wait_for_timeout(500)
        st = await B.inner_text("#sheet-body")
        check("Paris" in st and "Eiffel Tower" in st and "1 city" in st, "Tapping France shows Anna's city there and the places she visited")
        await B.screenshot(path="/tmp/e2e/b_friend_country.png")
        await B.keyboard.press("Escape"); await B.wait_for_timeout(400)
        # Ben cannot open Anna's unpicked photo (p1) in the shared bucket, nor her private bucket
        probe = await B.evaluate("""async (id) => {
          const s = JSON.parse(localStorage.getItem('wanderquest.auth')); const h = { Authorization: 'Bearer ' + s.access_token, apikey: 'x', 'Content-Type': 'application/json' };
          const r1 = await (await fetch('http://localhost:54321/storage/v1/object/sign/shared', { method: 'POST', headers: h, body: JSON.stringify({ expiresIn: 60, paths: [id + '/p1.jpg', id + '/p3.jpg'] }) })).json();
          const r2 = await fetch('http://localhost:54321/storage/v1/object/authenticated/photos/' + id + '/p3.jpg', { headers: h });
          const r3 = await (await fetch('http://localhost:54321/rest/v1/user_data?select=data', { headers: h })).json();
          return { unpicked: !!r1[0].signedURL, picked: !!r1[1].signedURL, privateBucket: r2.status, journals: r3.length };
        }""", anna_id)
        check(probe["unpicked"] is False and probe["picked"] is True, f"Shared bucket: picked photo yes, unpicked no ({probe})")
        check(probe["privateBucket"] != 200 and probe["journals"] == 1, "Ben can't read Anna's private photos; sees only his own journal row")

        # Anna unpicks one photo, then turns photos to Only me
        await A.click("#pv-pick"); await A.wait_for_timeout(500)
        await A.click("[data-fp=m2]"); await A.click("#fp-done"); await A.wait_for_timeout(3500)
        await B.reload(); await B.wait_for_timeout(2500)
        n = await B.evaluate("document.querySelectorAll('.fph-stack img').length")
        check(n == 1 and "1 photo" in await B.inner_text("main"), f"Unpicked photo disappears for Ben ({n} left)")
        await A.click("[data-share=photos][data-vis=me]"); await A.wait_for_timeout(3500)
        await B.reload(); await B.wait_for_timeout(2500)
        check(await B.query_selector("#fp-photos") is None, "Photos set to Only me: Ben sees none")
        files = await A.evaluate("""async () => { const s = JSON.parse(localStorage.getItem('wanderquest.auth')); const r = await fetch('http://localhost:54321/storage/v1/object/list/shared', { method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: s.user.id }) }); return (await r.json()).length; }""")
        check(files == 0, f"Copies in the shared bucket are deleted ({files} left)")

        # Preview as friend
        await A.goto(BASE + "#/friend/me"); await A.wait_for_timeout(1200)
        t = await A.inner_text("main")
        check("This is what your friends see" in t and "Where you've been" in t, "Anna can preview what friends see")
        await A.screenshot(path="/tmp/e2e/a_preview.png", full_page=True)

        # Settings has Privacy & sharing
        await A.goto(BASE + "#/journal"); await A.wait_for_timeout(1000)
        await A.click("#open-settings"); await A.wait_for_timeout(500)
        check(await A.is_visible("#s-priv"), "Settings lists Privacy & sharing")
        await A.keyboard.press("Escape")

        # Ben blocks Anna: friendship ends, she can't find him
        await B.goto(BASE + "#/friend/" + anna_id); await B.wait_for_timeout(1800)
        await B.click("#fp-block"); await B.wait_for_timeout(2000)
        check("#/friends" in B.url and "Anna" not in await B.inner_text("main"), "After blocking, Anna is gone from Ben's list")
        await A.goto(BASE + "#/friends"); await A.reload(); await A.wait_for_timeout(1800)
        check("No friends yet" in await A.inner_text("main"), "Anna's list is empty after the block")
        await A.fill("#fr-q", "ben_o"); await A.click("#fr-find button"); await A.wait_for_timeout(800)
        check("No one has" in await A.inner_text("#fr-result"), "Blocked: Anna can't find Ben")
        # Ben unblocks in Privacy
        await B.click("#fr-privacy"); await B.wait_for_timeout(1000)
        bt = await B.inner_text("#sheet-body")
        check("Anna Ruiz" in bt, "Ben's blocked list names Anna")
        await B.click("[data-unblock]"); await B.wait_for_timeout(1000)

        # Logged-out view and mobile layout of Ben's friends page
        C = await (await b.new_context(viewport={"width": 390, "height": 844})).new_page()
        C.on("pageerror", lambda e: errs.append("C: " + str(e)))
        await C.goto(BASE); await C.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", seedB())
        await C.goto("about:blank"); await C.goto(BASE + "#/friends"); await C.wait_for_timeout(1000)
        check("Friends need a free account" in await C.inner_text("main"), "Without an account the Friends tab explains it")
        await C.screenshot(path="/tmp/e2e/c_loggedout.png")
        # invite link
        await C.goto(BASE + "#/friends/add/anna.r"); await C.wait_for_timeout(500)
        await B.set_viewport_size({"width": 390, "height": 844})
        await B.goto(BASE + "#/friends"); await B.wait_for_timeout(800)
        await B.screenshot(path="/tmp/e2e/b_friends_mobile.png", full_page=True)
        await B.set_viewport_size({"width": 1366, "height": 900}); await B.goto(BASE + "#/friends"); await B.wait_for_timeout(800)
        await B.screenshot(path="/tmp/e2e/b_friends_desktop.png", full_page=True)
        # Regular pages still work
        for h in ("#/journal", "#/home", "#/explore", "#/travel", "#/city/paris"):
            await A.goto(BASE + h); await A.wait_for_timeout(700)
        print("errors:", [e for e in errs if "Failed to load resource" not in e])
        check(not [e for e in errs if "favicon" not in e and "Failed to load resource" not in e], "No page errors")
        await b.close()
    print("FAILS:", fails)
if __name__ == "__main__":
    asyncio.run(main())

import asyncio, json, subprocess, datetime
from playwright.async_api import async_playwright
from test_friends import seedA, seedB, PHOTO_JS, BASE, DAY, mkuser, login
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
def db(sql):
    return subprocess.run(["psql", "-h", "/tmp/pgt", "-p", "5499", "-U", "postgres", "-d", "wqe", "-tAc", sql], capture_output=True, text=True).stdout.strip()

async def username(pg, name):
    await pg.goto(BASE + "#/friends"); await pg.wait_for_timeout(1500)
    await pg.fill("#un-name", name); await pg.click("#un-form button[type=submit]"); await pg.wait_for_timeout(1200)

async def main():
    mkuser("anna@t.t"); mkuser("ben@t.t")
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ca = await b.new_context(viewport={"width": 390, "height": 844}, geolocation={"latitude": 41.40363, "longitude": 2.17436}, permissions=["geolocation"], accept_downloads=True)
        cb = await b.new_context(viewport={"width": 1366, "height": 900}, accept_downloads=True)
        A = await ca.new_page(); B = await cb.new_page()
        errs = []
        for n, pg in (("A", A), ("B", B)):
            pg.on("pageerror", lambda e, n=n: errs.append(n + ": " + str(e)))
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        sa = seedA(); sa["wishCities"] = ["prague", "rome"]; sa["stamps"]["barcelona"] = {"ts": 1788100000000, "how": "arrived"}
        sb = seedB(); sb["wishCities"] = ["prague"]; sb["profile"]["city"] = "barcelona"; sb["profile"]["mode"] = "study"
        await A.goto(BASE)
        for pid, col in (("p1", "#2f5bea"), ("p2", "#b0207a"), ("p3", "#0b7f86")): await A.evaluate(PHOTO_JS, [pid, col])
        await login(A, "anna@t.t", sa); await login(B, "ben@t.t", sb)
        await username(A, "anna.r"); await username(B, "ben_o")
        await B.fill("#fr-q", "anna.r"); await B.click("#fr-find button"); await B.wait_for_timeout(800); await B.click("#fr-add"); await B.wait_for_timeout(1200)
        await A.goto(BASE + "#/journal"); await A.reload(); await A.wait_for_timeout(1200); await A.goto(BASE + "#/friends"); await A.wait_for_timeout(1500)
        await A.click("[data-accept]"); await A.wait_for_timeout(1500)
        # share about + wishlist + spots, both ways
        for pg in (A, B):
            await pg.click("#fr-privacy"); await pg.wait_for_timeout(700)
            for sec in ("about", "wishlist", "spots"): await pg.click(f"[data-share={sec}][data-vis=friends]"); await pg.wait_for_timeout(120)
            await pg.keyboard.press("Escape"); await pg.wait_for_timeout(2500)
        # Anna adds a spot on My city (her home, Barcelona)
        await A.goto(BASE + "#/home"); await A.wait_for_timeout(1500)
        await A.click("#ms-add"); await A.wait_for_timeout(400)
        await A.fill("#ms-name", "Café Cometa"); await A.click("[data-mscat=study]"); await A.fill("#ms-note", "Good wifi, quiet before noon")
        await A.click("#ms-form button[type=submit]"); await A.wait_for_timeout(2500)
        check("Café Cometa" in await A.inner_text("main"), "Anna's spot shows on My city")
        # Friends in my city (Ben is in Barcelona and shares it)
        await A.reload(); await A.wait_for_timeout(3000)
        check("Friends in Barcelona" in await A.inner_text("main"), "My city shows friends who live here")
        await A.screenshot(path="/tmp/e2e/M_mycity.png", full_page=True)
        # transit card
        await A.click("[data-transit=barcelona]"); await A.wait_for_timeout(500)
        t = await A.inner_text("#sheet-body")
        check("T-jove" in t and "Official page" in t, "Transit card sheet for Barcelona")
        await A.screenshot(path="/tmp/e2e/M_transit.png"); await A.keyboard.press("Escape"); await A.wait_for_timeout(400)
        # Ben's Friends tab: overlap Prague -> plan a trip with Anna
        await B.goto(BASE + "#/travel/trips"); await B.reload(); await B.wait_for_timeout(3500)
        t = await B.inner_text("main")
        check("You both want to go" in t and "Prague" in t, "Trips tab shows a shared wish (Prague)")
        await B.goto(BASE + "#/travel/trips"); await B.wait_for_timeout(2500)
        await B.click("[data-overlap=prague]"); await B.wait_for_timeout(500)
        await B.fill("#tc-a", "2027-02-12"); await B.fill("#tc-b", "2027-02-14")
        check(await B.get_attribute("[data-tcf]", "aria-pressed") == "true", "Anna is pre-picked for the trip")
        await B.click("#tc-form button[type=submit]"); await B.wait_for_timeout(2500)
        check("#/trip/" in B.url and "Prague" in await B.inner_text("main"), "Trip page opens after making it")
        tid = B.url.split("#/trip/")[1]
        first_spot = await B.get_attribute("[data-tpp]", "data-tpp")
        await B.click(f"[data-tpp='{first_spot}']"); await B.wait_for_timeout(1200)
        await B.screenshot(path="/tmp/e2e/M_trip_desktop.png", full_page=True)
        # Anna sees it and edits dates
        await A.goto(BASE + "#/trip/" + tid); await A.wait_for_timeout(2500)
        t = await A.inner_text("main")
        check("Who's going" in t and "Ben Okafor" in t, "Anna sees the trip and who's going")
        places = db(f"select places::text from public.trips where id='{tid}'")
        check(first_spot in places, f"Ben's place is saved on the trip ({places})")
        await A.fill("#tp-b", "2027-02-15"); await A.click("#tp-dates button"); await A.wait_for_timeout(1500)
        check(db(f"select end_date from public.trips where id='{tid}'") == "2027-02-15", "Anna (a member) can change the dates")
        await A.screenshot(path="/tmp/e2e/M_trip_phone.png", full_page=True)
        # Semester planner (the old #/weekends redirects): term dates, the trip with friends holds its days
        await A.goto(BASE + "#/weekends"); await A.wait_for_timeout(1500)
        check(A.url.endswith("#/travel"), "Old weekends link opens Trips → Plan")
        await A.fill("#pl-a", "2027-01-10"); await A.fill("#pl-b", "2027-05-30"); await A.click("#pl-first button"); await A.wait_for_timeout(2000)
        await A.goto(BASE + "#/travel/trips"); await A.wait_for_timeout(1200)
        t = await A.inner_text("main")
        check("with 1 friend" in t, "My trips shows the trip with friends")
        await A.goto(BASE + "#/travel/schedule"); await A.wait_for_timeout(1200)
        for _ in range(6):
            if "February" in await A.inner_text("#tp-cal-h"): break
            await A.click(".cal-nav[aria-label='Next month']"); await A.wait_for_timeout(150)
        check("cal-trip" in (await A.get_attribute("[data-plday='2027-02-13']", "class") or ""), "The trip with friends holds its days on the calendar")
        await A.screenshot(path="/tmp/e2e/M_weekends.png", full_page=True)
        await A.goto(BASE + "#/travel"); await A.wait_for_timeout(1200)
        await A.click("#tp-where [data-dest]"); await A.wait_for_timeout(500)
        await A.click("#ds-plan"); await A.wait_for_timeout(400)
        await A.select_option("#tr-city", "rome"); await A.click("#tr-form button[type=submit]"); await A.wait_for_timeout(1500)
        check(db("select count(*) from public.trips t join public.trip_members m on m.trip_id=t.id where t.city='rome' and t.status='planned' and m.user_id=(select user_id from profiles where username='anna.r')") == "1", "Planning a free window makes a personal trip in the database")
        await A.goto(BASE + "#/travel"); await A.wait_for_timeout(1200)
        st = await A.inner_text(".tp-term"); check("weeks left" in st or "starts in" in st, "Trips → Plan leads with where you are in the term")
        # Friend page shows wishlist + spots
        ben_id = db("select user_id from profiles where username='ben_o'"); anna_id = db("select user_id from profiles where username='anna.r'")
        await B.goto(BASE + "#/friend/" + anna_id); await B.reload(); await B.wait_for_timeout(2500)
        t = await B.inner_text("main")
        check("Anna wants to go" in t and "Café Cometa" in t, "Ben sees Anna's wishlist and spots")
        await A.goto(BASE + "#/city/prague"); await A.wait_for_timeout(1000)
        check("Local time" not in await A.inner_text("main"), "No local time card")
        check(db("select count(*) from public.shared where section='milestones' and (visibility<>'me' or data<>'{}'::jsonb)") == "0", "Nothing is shared under the removed special stamps")
        # Day plan + offline (city page)
        await A.goto(BASE + "#/city/barcelona"); await A.wait_for_timeout(1200)
        await A.click("#day-plan"); await A.wait_for_timeout(500)
        for sid in ("sagrada-familia", "parc-guell", "arc-de-triomf"):
            el = await A.query_selector(f"[data-dp='{sid}'][aria-pressed=false]")
            if el: await el.click(); await A.wait_for_timeout(150)
        t = await A.inner_text("#dp-out")
        check("Walk it in Google Maps" in t and "from you" in t, "Day plan orders places from where you are")
        href = await A.get_attribute("#dp-out a", "href")
        check("travelmode=walking" in href and "waypoints" in href, "Maps link walks the stops in order")
        await A.screenshot(path="/tmp/e2e/M_dayplan.png"); await A.keyboard.press("Escape"); await A.wait_for_timeout(400)
        await A.click("#off-btn")
        for _ in range(60):
            await A.wait_for_timeout(1000)
            if not await A.is_disabled("#off-btn"): break
        saved = await A.evaluate("JSON.parse(localStorage.getItem('wanderquest.offline')||'{}').barcelona > 0")
        n = await A.evaluate("caches.open('wanderquest-offline').then(c => c.keys()).then(k => k.length)")
        check(saved and n >= 5, f"City saved for offline ({n} files cached)")
        # Visited nudge: Anna is standing at Sagrada Família (visited) -> nothing; move to Casa Batlló
        await ca.set_geolocation({"latitude": 41.39164, "longitude": 2.16499})
        await A.goto(BASE + "#/home"); await A.reload(); await A.wait_for_timeout(5000)
        nudge = await A.query_selector(".nudge")
        check(nudge is not None, "Near an unvisited place, the Visited nudge appears")
        if nudge:
            await A.screenshot(path="/tmp/e2e/M_nudge.png")
            await A.click("#nudge-yes"); await A.wait_for_timeout(1500)
            check(await A.evaluate("Object.keys(JSON.parse(localStorage.getItem('wanderquest.v3')).visits).length") >= 4, "Tapping Visited in the nudge logs the visit")
        # Recap reminder on the 3rd of the month
        await A.close()
        A = await ca.new_page(); A.on("pageerror", lambda e: errs.append("A2: " + str(e)))
        await A.clock.set_fixed_time(datetime.datetime(2026, 11, 3, 10, 0))
        await A.goto(BASE + "#/journal"); await A.wait_for_timeout(2500)
        rn = await A.query_selector(".recap-nudge")
        check(rn is not None and "October recap" in (await rn.inner_text()), "Early in the month, the Passport offers last month's recap")
        await A.close()
        A = await ca.new_page()
        # Semester book PDF
        await A.goto(BASE + "#/recap/since"); await A.wait_for_timeout(2000)
        async with A.expect_download(timeout=60000) as dl:
            await A.click("#rc-book")
        d = await dl.value
        check(d.suggested_filename.endswith(".pdf"), f"Semester book downloads ({d.suggested_filename})")
        # Delete Ben's account
        await B.goto(BASE + "#/journal"); await B.wait_for_timeout(1500)
        await B.click("#open-settings"); await B.wait_for_timeout(500); await B.click("#s-del"); await B.wait_for_timeout(500)
        check(await B.is_disabled("#del-go"), "Delete stays off until DELETE is typed")
        await B.fill("#del-word", "delete"); await B.click("#del-go"); await B.wait_for_timeout(4000)
        check("#/welcome" in B.url, "After deleting, Ben is back at the start")
        left = db(f"select (select count(*) from auth.users where id='{ben_id}')||','||(select count(*) from profiles where user_id='{ben_id}')||','||(select count(*) from user_data where user_id='{ben_id}')||','||(select count(*) from trips where id='{tid}')||','||(select count(*) from storage.objects where name like '{ben_id}/%')||','||(select count(*) from friendships)")
        check(left == "0,0,0,0,0,0", f"Ben's account, journal, trip, files and friendship are gone ({left})")
        check(db(f"select count(*) from auth.users where id='{anna_id}'") == "1", "Anna's account is untouched")
        st = await B.evaluate("localStorage.getItem('wanderquest.v3')")
        check(st is None or '"profile":null' in st, "Ben's phone no longer holds his journal")
        bad = [e for e in errs if "Failed to load" not in e]
        check(not bad, f"no page errors {bad}")
        await b.close()
    print("FAILS:", fails)
asyncio.run(main())

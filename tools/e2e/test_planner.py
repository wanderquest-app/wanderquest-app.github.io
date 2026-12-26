"""Semester planner, stage 1 (Dec 2026): the real app against the local database (run with ./run.sh test_planner.py).
Signed out: weekend-plan migration on the phone, the schedule editors, holidays, conflicts, trips, keyboard, screen
sizes, reduced motion, offline. Signed in: migration against shared trips (linked / ambiguous / plain), repeats on
two devices, private booking, the offline queue, and moving a signed-out phone's trips to the account."""
import asyncio, json, subprocess, datetime
from playwright.async_api import async_playwright
from test_friends import BASE, mkuser, login
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
def db(sql):
    return subprocess.run(["psql", "-h", "/tmp/pgt", "-p", "5499", "-U", "postgres", "-d", "wqe", "-tAc", sql], capture_output=True, text=True).stdout.strip()

def seed(first, email="", plans=None, term=None):
    return {"plan": [], "visits": {}, "memories": [], "travelFrom": "", "wishCities": ["valencia", "porto"], "visitedCountries": [], "visitedCities": [], "tickedAt": {}, "stamps": {}, "todo": {},
            "profile": {"first": first, "last": "Test", "email": email, "over13": True, "from": "US", "mode": "study", "city": "barcelona", "createdAt": 1, "color": "#0b7f86"},
            "term": term, "weekendPlans": plans or {}, "savedAt": 1}
local = lambda pg: pg.evaluate("JSON.parse(localStorage.getItem('wanderquest.v3'))")
async def go_sched(pg):
    await pg.goto(BASE + "#/travel/schedule"); await pg.wait_for_timeout(700)
async def month(pg, name):
    for lab in ("Next month", "Previous month"):
        for _ in range(8):
            if name in await pg.inner_text("#tp-cal-h"): return
            sel = f".cal-nav[aria-label='{lab}']"
            if await pg.get_attribute(sel, "disabled") is not None: break
            await pg.click(sel); await pg.wait_for_timeout(150)

async def open_fresh(pg, s, route="#/semester", wait=2000):
    await pg.goto(BASE + "404x"); await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", s)
    await pg.goto("about:blank"); await pg.goto(BASE + route); await pg.wait_for_timeout(wait)

async def signed_out(b, errs):
    ctx = await b.new_context(viewport={"width": 390, "height": 844})
    pg = await ctx.new_page(); pg.on("pageerror", lambda e: errs.append("out: " + str(e))); pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    await pg.clock.set_fixed_time(datetime.datetime(2026, 2, 3, 10, 0))
    plans = {"2026-02-14": {"cityId": "nice", "note": "cheap flight"}, "2026-03-07": {"busy": True, "note": "Visa appointment"}, "2026-04-25": {"cityId": "atlantis"}}
    s = seed("Olga", plans=plans, term={"start": "2026-02-02", "end": "2026-06-19"})
    await open_fresh(pg, s)
    st = await local(pg)
    check(len(st["localTrips"]) == 1 and st["localTrips"][0]["clientKey"] == "wp:2026-02-14" and st["localTrips"][0]["start"] == "2026-02-14" and st["localTrips"][0]["end"] == "2026-02-15", "signed out: the city weekend plan became one trip on this phone, Sat–Sun, fixed key")
    check(st["localTrips"][0]["priv"]["note"] == "cheap flight", "...its note kept (private)")
    check(any(bk["id"] == "wp:2026-03-07" and bk["kind"] == "busy" and bk["label"] == "Visa appointment" for bk in st["schedule"]["blocks"]), "the busy weekend became a busy date with its note")
    check(st["weekendPlans"] == plans, "the old weekend plans are kept untouched as a fallback")
    rep = st["migrations"]["weekendPlans"]["report"]
    check(rep["created"] == 1 and rep["busy"] == 1 and len(rep["skipped"]) == 1 and rep["skipped"][0]["cityId"] == "atlantis", "migration report: 1 trip, 1 busy, 1 not moved (unknown city)")
    t = await pg.inner_text("main")
    check("Your weekend plans are now trips" in t and "need a look" in t.replace("needs a look", "need a look"), "the planner tells the student what moved")
    await pg.click("#pl-mig-more"); await pg.wait_for_timeout(300)
    check("Not moved" in await pg.inner_text("#sheet-body"), "...and the report lists what wasn't moved")
    await pg.keyboard.press("Escape"); await pg.wait_for_timeout(400)
    await pg.reload(); await pg.wait_for_timeout(1500)
    st = await local(pg)
    check(len(st["localTrips"]) == 1 and sum(1 for bk in st["schedule"]["blocks"] if bk["id"].startswith("wp:")) == 1, "reloading doesn't migrate again (still 1 trip, 1 busy date)")
    st["migrations"] = {}  # even if the record were lost, keys stop doubles
    await open_fresh(pg, st)
    st2 = await local(pg)
    check(len(st2["localTrips"]) == 1 and sum(1 for bk in st2["schedule"]["blocks"] if bk["id"].startswith("wp:")) == 1, "running the migration a second time from scratch still makes no duplicates")

    # the old address still works, and lands on Plan
    check(pg.url.endswith("#/travel"), f"#/semester now opens Trips → Plan ({pg.url[-16:]})")
    # classes (from the one quiet line on Plan)
    await pg.click("[data-plopen=classes]"); await pg.wait_for_timeout(400)
    await pg.click("#ce-add"); await pg.wait_for_timeout(150)
    for n in ("1", "2", "3", "4"): await pg.click(f"[data-row='0'] [data-n='{n}']")
    await pg.fill("[data-cs='0']", "10:00"); await pg.fill("[data-ce='0']", "16:00")
    await pg.click("#ce-add"); await pg.wait_for_timeout(150)
    await pg.click("[data-row='1'] [data-n='5']"); await pg.fill("[data-cs='1']", "09:00"); await pg.fill("[data-ce='1']", "12:00")
    await pg.click("#ce-form button[type=submit]"); await pg.wait_for_timeout(700)
    hero = await pg.inner_text(".tp-hero")
    check("Fri 6" in hero and "Friday at 12:00" in hero and "days free" in hero and "Explore destinations" in hero, f"Plan: the next free time starts Friday after the 12:00 class, and says so ({hero[:80]!r})")
    await go_sched(pg)
    check("cal-half" in await pg.get_attribute(".cal-d[data-plday='2026-02-06']", "class"), "calendar: a Friday whose class ends at 12:00 is free from the afternoon (half band)")
    lab4 = await pg.get_attribute(".cal-d[data-plday='2026-02-04']", "aria-label")
    check("Class day" in lab4 and "cal-free" not in await pg.get_attribute(".cal-d[data-plday='2026-02-04']", "class"), "a Wednesday with classes until 16:00 is a class day, no band")
    # break + exams (My schedule)
    await pg.click("[data-plgrp=breaks]"); await pg.wait_for_timeout(200)
    await pg.click("[data-plnewblock=break]"); await pg.wait_for_timeout(300)
    await pg.fill("#be-l", "Easter break"); await pg.fill("#be-a", "2026-03-30"); await pg.fill("#be-b", "2026-04-06"); await pg.click("#be-form button[type=submit]"); await pg.wait_for_timeout(600)
    await pg.click("[data-plnewblock=exam]"); await pg.wait_for_timeout(300)
    await pg.fill("#be-l", "Finals"); await pg.fill("#be-a", "2026-06-08"); await pg.fill("#be-b", "2026-06-19"); await pg.click("#be-form button[type=submit]"); await pg.wait_for_timeout(600)
    sl = await pg.inner_text(".tp-setcol")
    check("Easter break" in sl and "Finals" in sl, "breaks and exams are listed in My schedule")
    await month(pg, "April")
    check("cal-free" in await pg.get_attribute(".cal-d[data-plday='2026-04-01']", "class") and "Break" in await pg.get_attribute(".cal-d[data-plday='2026-04-01']", "aria-label"), "calendar: the break shows as a free band")
    check("Easter break" in await pg.inner_text(".cal-ev"), "...and is spelled out under the calendar")
    await month(pg, "June")
    check("cal-off" in await pg.get_attribute(".cal-d[data-plday='2026-06-10']", "class") and "Finals" in await pg.inner_text(".cal-ev"), "calendar: exam days are marked as busy and named")
    await pg.goto(BASE + "#/travel"); await pg.wait_for_timeout(700)
    await pg.click("#pl-allwins"); await pg.wait_for_timeout(400)
    wins = await pg.inner_text(".tp-coming")
    check("Easter break" in wins and "10 days" in wins, "Plan → Coming up: the break shows as one long free stretch with its name and length")
    check("Labour Day" in wins and "probably free" in wins, "Labour Day (public holiday) gives a 'probably free' long weekend")
    # choosing a free stretch changes Where to go; a destination leads into planning
    await pg.click("[data-plwin='2026-03-27']"); await pg.wait_for_timeout(500)
    check("Fri 27 Mar" in await pg.inner_text("#tp-where") and await pg.get_attribute("[data-plwin='2026-03-27']", "aria-pressed") == "true", "tapping a stretch in Coming up shows Where to go for those days")
    check("days suggested" in await pg.inner_text("#tp-where") or "Best with" in await pg.inner_text("#tp-where"), "destination cards show a suggested stay")
    await pg.click("#tp-where [data-dest]"); await pg.wait_for_timeout(400)
    sh = await pg.inner_text("#sheet-body")
    check("Suggested stay:" in sh, "the destination sheet says how long to stay and how these days fit")
    check("Plan this trip" in sh and "How to get there" in sh and "Fri 27 Mar" in sh, "a destination opens with its dates, Plan this trip and How to get there")
    await pg.click("#ds-plan"); await pg.wait_for_timeout(400)
    check(await pg.input_value("#tr-a") == "2026-03-27" and await pg.input_value("#tr-city") != "", "Plan this trip opens the trip editor with the city and dates filled in")
    await pg.keyboard.press("Escape"); await pg.wait_for_timeout(450)
    # holiday confirmation (sheet from My schedule)
    await go_sched(pg)
    check(await pg.get_attribute("[data-plgrp=hols]", "aria-expanded") == "false" and await pg.is_hidden("#tp-g-hols"), "My schedule: the groups start closed, so only their summaries show")
    await pg.click("[data-plgrp=hols]"); await pg.wait_for_timeout(200)
    check(await pg.get_attribute("[data-plgrp=hols]", "aria-expanded") == "true" and await pg.is_visible("#tp-g-hols"), "...and open one at a time when tapped")
    await pg.click("#tp-g-hols [data-plopen=holidays]"); await pg.wait_for_timeout(400)
    await pg.click("[data-plhol='2026-05-01'][data-v=closed]"); await pg.wait_for_timeout(500)
    check(await pg.get_attribute("[data-plhol='2026-05-01'][data-v=closed]", "aria-pressed") == "true", "the holidays sheet records 'closed'")
    await pg.keyboard.press("Escape"); await pg.wait_for_timeout(450)
    await month(pg, "May")
    check("cal-maybe" not in await pg.get_attribute(".cal-d[data-plday='2026-05-01']", "class") and "cal-free" in await pg.get_attribute(".cal-d[data-plday='2026-05-01']", "class"), "confirming the university is closed makes 1 May surely free")
    # conflict: planned trip during exams (My trips)
    await pg.goto(BASE + "#/travel/trips"); await pg.wait_for_timeout(600)
    await pg.click("[data-newtrip]"); await pg.wait_for_timeout(400)
    await pg.select_option("#tr-city", "porto"); await pg.click("[data-st=planned]")
    await pg.fill("#tr-a", "2026-06-12"); await pg.fill("#tr-b", "2026-06-14"); await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(700)
    await pg.goto(BASE + "#/travel"); await pg.wait_for_timeout(700)
    check("Clash" in await pg.inner_text(".tp-note") and "Porto" in await pg.inner_text(".tp-note"), "Plan: a trip during exams shows as one quiet clash line, not hidden")
    await go_sched(pg)
    check("Porto weekend is during Finals" in await pg.inner_text(".tp-next") and "clash" in await pg.inner_text(".tp-next h2"), "My schedule: the next step is the clash, listed once")
    await month(pg, "June")
    check("cal-clash" in await pg.get_attribute(".cal-d[data-plday='2026-06-12']", "class"), "the clash is marked on the calendar")
    await pg.click(".cal-d[data-plday='2026-06-12']"); await pg.wait_for_timeout(400)
    sh = await pg.inner_text("#sheet-body")
    check("Porto" in sh and "Finals" in sh and "Clash" in sh, "the day sheet shows the exam, the trip and the clash together")
    await pg.click("[data-dm=free]"); await pg.wait_for_timeout(500)
    check("cal-clash" in await pg.get_attribute(".cal-d[data-plday='2026-06-12']", "class"), "marking it free still keeps the clash visible")
    # ideas, booked, validation (My trips)
    await pg.goto(BASE + "#/travel/trips"); await pg.wait_for_timeout(600)
    await pg.click("[data-newtrip]"); await pg.wait_for_timeout(400)
    await pg.select_option("#tr-city", "lisbon"); await pg.click("[data-st=planned]"); await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(300)
    check("needs dates" in await pg.inner_text("#tr-err"), "a planned trip without dates asks for dates")
    await pg.click("[data-st=idea]"); await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(600)
    check("Lisbon some time" in await pg.inner_text("section:has(#tp-id-h)"), "an idea without dates is saved under Ideas")
    await pg.click(".tp-trip:has-text('Nice')"); await pg.wait_for_timeout(400)
    await pg.check("#tr-booked"); await pg.fill("#tr-ref", "EZY123"); await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(600)
    await pg.click("[data-tfilter=booked]"); await pg.wait_for_timeout(200)
    vis = await pg.evaluate("[...document.querySelectorAll('#tp-up-list .tp-trip')].filter(e => !e.hidden).map(e => e.querySelector('b').textContent)")
    check(vis == ["Nice weekend"], f"My trips: the Booked filter shows only booked trips ({vis})")
    await pg.click("[data-tfilter=all]"); await pg.wait_for_timeout(200)
    check(await pg.query_selector("#trips .tp-trip.is-booked:has-text('Nice')") is not None and "Booked" in await pg.inner_text("#trips"), "marking a trip booked shows it as Booked in My trips")
    await go_sched(pg); await month(pg, "February")
    check("cal-trip" in await pg.get_attribute(".cal-d[data-plday='2026-02-14']", "class"), "...and its days show as a trip on the calendar")
    # keyboard
    await pg.focus(".cal-d[data-plday='2026-02-20']"); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(400)
    opened = await pg.evaluate("!document.getElementById('sheet').hidden")
    await pg.keyboard.press("Escape"); await pg.wait_for_timeout(450)
    back = await pg.evaluate("document.activeElement && document.activeElement.classList.contains('cal-d') && document.activeElement.dataset.plday")
    check(opened and back == "2026-02-20", "keyboard: Enter on a day opens it, Escape closes and focus returns to that day")
    await pg.focus(".cal-nav[aria-label='Next month']"); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(300)
    check("March" in await pg.inner_text("#tp-cal-h") and await pg.evaluate("document.activeElement.getAttribute('aria-label')") == "Next month", "keyboard: Next month works and keeps focus on the button")
    await month(pg, "May")
    lab = await pg.get_attribute(".cal-d[data-plday='2026-05-01']", "aria-label")
    check("Labour Day" in lab, f"each day has a spoken label ({lab[:60]}…)")
    navs = await pg.evaluate("[...document.querySelectorAll('.tp-nav a')].map(a => a.textContent + (a.getAttribute('aria-current') ? '*' : ''))")
    check(navs == ["Plan", "My trips", "My schedule*"], f"the three sections are links, the current one marked ({navs})")
    # screen sizes: nothing wider than the screen, every button big enough
    for w, h in ((390, 844), (768, 1024), (1366, 900)):
        await pg.set_viewport_size({"width": w, "height": h})
        for r in ("#/travel", "#/travel/trips", "#/travel/schedule"):
            await pg.goto(BASE + "#/journal"); await pg.goto(BASE + r); await pg.wait_for_timeout(700)
            over = await pg.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            small = await pg.evaluate("[...document.querySelectorAll('.tp button, .tp a.btn, .tp-nav a')].filter(b => b.offsetParent && b.getBoundingClientRect().height < 44).map(b => (b.textContent||b.getAttribute('aria-label')).trim().slice(0,30))")
            check(over <= 0 and not small, f"[{w}px {r}] nothing runs off the side ({over}px), every button ≥44px {small[:5]}")
            await pg.screenshot(path=f"/tmp/e2e/PL_{w}_{r.split('/')[-1]}.png", full_page=True)
    await ctx.close()
    # reduced motion + offline
    ctx = await b.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    pg = await ctx.new_page(); pg.on("pageerror", lambda e: errs.append("rm: " + str(e)))
    await pg.clock.set_fixed_time(datetime.datetime(2026, 2, 3, 10, 0))
    await open_fresh(pg, st2, route="#/travel/schedule", wait=2500)
    await pg.wait_for_timeout(1500)  # let the service worker cache the app
    await pg.reload(); await pg.wait_for_timeout(1500)
    await ctx.set_offline(True)
    await pg.reload(); await pg.wait_for_timeout(1500)
    t = await pg.inner_text("main")
    check("My schedule" in t and await pg.query_selector("[data-plday]") is not None, "offline: My schedule still opens with its calendar")
    await pg.goto(BASE + "#/travel/trips"); await pg.wait_for_timeout(600)
    await pg.click("[data-newtrip]"); await pg.wait_for_timeout(300)
    await pg.select_option("#tr-city", "rome"); await pg.click("[data-st=idea]"); await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(500)
    check(any(x["city"] == "rome" for x in (await local(pg))["localTrips"]), "offline (signed out): adding a trip still works")
    await pg.goto(BASE + "#/travel"); await pg.wait_for_timeout(600)
    await pg.click(".tp-hero-btn"); await pg.wait_for_timeout(500)
    check(await pg.evaluate("document.activeElement && document.activeElement.id") == "tp-w-h", "reduced motion: Where to go moves focus to its heading (jump, no animation)")
    await ctx.set_offline(False); await ctx.close()

async def signed_in(b, errs):
    # users + friends, straight in the database
    U = {}
    for e in ("pia@t.t", "ben@t.t", "cy@t.t", "dee@t.t"):
        r = mkuser(e); U[e] = r["id"] if isinstance(r, dict) and "id" in r else r.get("user", {}).get("id")
    for e, n in (("pia@t.t", "pia"), ("ben@t.t", "ben"), ("cy@t.t", "cy"), ("dee@t.t", "dee")):
        db(f"insert into public.profiles(user_id, username, display_name) values ('{U[e]}', '{n}', '{n.title()}') on conflict do nothing")
    db(f"insert into public.friendships(requester, addressee, status) values ('{U['pia@t.t']}', '{U['ben@t.t']}', 'accepted'), ('{U['pia@t.t']}', '{U['cy@t.t']}', 'accepted')")
    def trip(owner, city, a, z, members):
        tid = db(f"insert into public.trips(created_by, title, city, start_date, end_date) values ('{owner}', '{city.title()} trip', '{city}', '{a}', '{z}') returning id").splitlines()[0]
        for m in members: db(f"insert into public.trip_members(trip_id, user_id, added_by) values ('{tid}', '{m}', '{owner}')")
        return tid
    P, B, C = U["pia@t.t"], U["ben@t.t"], U["cy@t.t"]
    S1 = trip(B, "porto", "2027-02-12", "2027-02-14", [B, P])           # unambiguous match for Pia's Porto weekend
    S2 = trip(B, "rome", "2027-03-06", "2027-03-07", [B, P])            # two Rome trips that weekend: ambiguous
    S3 = trip(C, "rome", "2027-03-07", "2027-03-08", [C, P])
    plans = {"2027-02-13": {"cityId": "porto", "note": "Book the Livraria"}, "2027-03-06": {"cityId": "rome"}, "2027-04-10": {"cityId": "lyon", "note": "TGV"}, "2027-04-17": {"busy": True, "note": "Midterms"}}
    s = seed("Pia", "pia@t.t", plans, {"start": "2027-01-11", "end": "2027-05-28"})
    # Pia is an existing account holder: her journal (with weekend plans, no migration yet) is in the account.
    def put_remote(state):
        state = dict(state, savedAt=1798000000000)
        db(f"insert into public.user_data(user_id, data, updated_at) values ('{P}', $j${json.dumps(state)}$j$::jsonb, now()) on conflict (user_id) do update set data=excluded.data")
    put_remote(s)
    cp = await b.new_context(viewport={"width": 1366, "height": 900}); pg = await cp.new_page()
    pg.on("pageerror", lambda e: errs.append("pia: " + str(e))); pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    await login(pg, "pia@t.t", seed("Pia", "pia@t.t")); await pg.goto(BASE + "#/semester"); await pg.wait_for_timeout(4000)
    mine = lambda: db(f"select count(*) from public.trips where created_by='{P}'")
    check(mine() == "2", f"signed in: 2 personal trips made (Rome kept as own, Lyon); Porto linked, not copied ({mine()})")
    check(db(f"select count(*) from public.trips where created_by='{P}' and client_key in ('wp:2027-03-06','wp:2027-04-10')") == "2", "...with the fixed weekend keys")
    check(db(f"select note from public.trip_private where trip_id='{S1}' and user_id='{P}'") == "Book the Livraria", "the Porto note went onto the shared trip, privately for Pia")
    check(db(f"select count(*) from public.trip_private where trip_id='{S1}' and user_id='{B}'") == "0", "...and Ben has no copy of it")
    st = await local(pg); rep = st["migrations"]["weekendPlans"]["report"]
    check(len(rep["linked"]) == 1 and len(rep["ambiguous"]) == 1 and rep["ambiguous"][0]["sat"] == "2027-03-06", "report: 1 linked, 1 ambiguous (two Rome trips) kept separate")
    check(st["weekendPlans"] == plans, "old plans kept")
    await pg.reload(); await pg.wait_for_timeout(3000)
    check(mine() == "2", "signed in: reloading migrates nothing again")
    # second device, old copy of the journal without the migration record
    put_remote(s)  # the account goes back to the old copy, as if another phone saved it without the migration record
    c2 = await b.new_context(viewport={"width": 390, "height": 844}); p2 = await c2.new_page(); p2.on("pageerror", lambda e: errs.append("pia2: " + str(e))); p2.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    await login(p2, "pia@t.t", seed("Pia", "pia@t.t")); await p2.goto(BASE + "#/travel/trips"); await p2.wait_for_timeout(4000)
    check(mine() == "2", f"a second phone with the old journal makes no duplicates ({mine()})")
    t = await p2.inner_text("main")
    check("Porto trip" in t and "Lyon weekend" in t and "Rome weekend" in t, "the trip list shows shared and personal trips together")
    # private booking on a shared trip
    await pg.goto(BASE + "#/trip/" + S1); await pg.wait_for_timeout(2500)
    await pg.click("#tp-status"); await pg.wait_for_timeout(400)
    await pg.check("#tr-booked"); await pg.fill("#tr-ref", "TP-889"); await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(1500)
    check(db(f"select booking_source||','||booking_ref from public.trip_private where trip_id='{S1}' and user_id='{P}'") == "self,TP-889", "Pia's booking is stored as recorded by her ('self') with her reference")
    check("You marked it booked" in await pg.inner_text("main"), "Pia sees Booked on the shared trip")
    cb = await b.new_context(viewport={"width": 390, "height": 844}); pb = await cb.new_page(); pb.on("pageerror", lambda e: errs.append("ben: " + str(e)))
    await login(pb, "ben@t.t", seed("Ben", "ben@t.t")); await pb.goto(BASE + "#/trip/" + S1); await pb.wait_for_timeout(3000)
    t = await pb.inner_text("main")
    check("Porto" in t and "marked it booked" not in t and "TP-889" not in t, "Ben doesn't see Pia's booking or reference on the same trip")
    # offline queue
    await cp.set_offline(True)
    await pg.goto(BASE + "#/travel/trips"); await pg.wait_for_timeout(800)
    await pg.click("[data-newtrip]"); await pg.wait_for_timeout(300)
    await pg.select_option("#tr-city", "nice"); await pg.click("[data-st=planned]"); await pg.fill("#tr-a", "2027-05-01"); await pg.fill("#tr-b", "2027-05-02")
    await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(1000)
    q = await pg.evaluate("JSON.parse(localStorage.getItem('wanderquest.tripOutbox')||'[]').length")
    check(q >= 1 and "waiting for a connection" in await pg.inner_text("main"), f"offline: the new trip waits in the queue ({q}) and says so")
    check("Nice weekend" in await pg.inner_text("#trips"), "...and already shows in the list")
    await cp.set_offline(False); await pg.evaluate("window.dispatchEvent(new Event('online'))"); await pg.wait_for_timeout(3000)
    check(db(f"select count(*) from public.trips where created_by='{P}' and city='nice'") == "1", "back online: sent once")
    await pg.evaluate("window.dispatchEvent(new Event('online'))"); await pg.wait_for_timeout(2000)
    check(db(f"select count(*) from public.trips where created_by='{P}' and city='nice'") == "1" and await pg.evaluate("JSON.parse(localStorage.getItem('wanderquest.tripOutbox')||'[]').length") == 0, "a second 'online' sends nothing more")
    # signed-out phone's trips move up on sign-in
    cd = await b.new_context(viewport={"width": 390, "height": 844}); pd = await cd.new_page(); pd.on("pageerror", lambda e: errs.append("dee: " + str(e))); pd.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    sd = seed("Dee", "dee@t.t", {"2027-02-20": {"cityId": "bologna"}}, {"start": "2027-01-11", "end": "2027-05-28"})
    await open_fresh(pd, sd, route="#/travel/trips", wait=2500)
    await pd.click("[data-newtrip]"); await pd.wait_for_timeout(300)
    await pd.select_option("#tr-city", "vienna"); await pd.click("[data-st=idea]"); await pd.click("#tr-form button[type=submit]"); await pd.wait_for_timeout(400)
    n_local = len((await local(pd))["localTrips"])
    check(n_local == 2, f"signed out: 2 trips on the phone (migrated Bologna + Vienna idea) ({n_local})")
    sd2 = await local(pd)
    await login(pd, "dee@t.t", sd2); await pd.goto(BASE + "#/semester"); await pd.wait_for_timeout(4000)
    D = U["dee@t.t"]
    check(db(f"select count(*) from public.trips where created_by='{D}'") == "2" and len((await local(pd))["localTrips"]) == 0, "after sign-in both trips are in the account and gone from the phone list")
    check(db(f"select status from public.trips where created_by='{D}' and city='vienna'") == "idea", "...with their status kept")
    # the phone's old copy (with both trips still listed locally) comes back while signed in: same keys, nothing doubles
    await pd.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(Object.assign(s,{savedAt:9e12})))", sd2)
    await pd.reload(); await pd.wait_for_timeout(4000)
    check(len((await local(pd))["localTrips"]) == 0, "the old local copy's trips are uploaded again and cleared from the phone")
    check(db(f"select count(*) from public.trips where created_by='{D}'") == "2", "signing in again with the same old phone copy adds nothing")
    # an older database without create_trip (e.g. this branch tried against a database planner.sql isn't on yet):
    # the migration must not record itself as done, and must finish once the database is ready
    E = mkuser("eve@t.t")["user"]["id"]
    db("drop function public.create_trip(uuid, text, text, text, date, date, text, text[], jsonb)")
    se = seed("Eve", "eve@t.t", {"2027-03-13": {"cityId": "seville"}}, {"start": "2027-01-11", "end": "2027-05-28"})
    db(f"insert into public.user_data(user_id, data, updated_at) values ('{E}', $j${json.dumps(dict(se, savedAt=1798000000000))}$j$::jsonb, now())")
    ce = await b.new_context(viewport={"width": 390, "height": 844}); pe = await ce.new_page(); pe.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    await login(pe, "eve@t.t", seed("Eve", "eve@t.t")); await pe.goto(BASE + "#/semester"); await pe.wait_for_timeout(4000)
    st = await local(pe)
    check(not (st.get("migrations") or {}).get("weekendPlans") and st["weekendPlans"] == {"2027-03-13": {"cityId": "seville"}}, "server refuses the trips: migration not marked done, old plans kept")
    subprocess.run("psql -h /tmp/pgt -p 5499 -U postgres -d wqe -q -f /tmp/e2e/planner.sql", shell=True, capture_output=True)
    subprocess.run(["curl", "-s", "-X", "POST", "localhost:3000/rpc/pgrst_reload"], capture_output=True)
    db("notify pgrst, 'reload schema'"); await pe.wait_for_timeout(1500)
    await pe.reload(); await pe.wait_for_timeout(4500)
    check(db(f"select count(*) from public.trips where created_by='{E}' and client_key='wp:2027-03-13'") == "1", "once the database is ready, the next start finishes the migration")
    for c in (cp, c2, cb, cd, ce): await c.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        await signed_out(b, errs)
        await signed_in(b, errs)
        check(not errs, f"no page errors {errs[:4]}")
        await b.close()
    print("FAILS:", fails)
asyncio.run(main())

import asyncio, json, time
from playwright.async_api import async_playwright
from test_friends import seedA, PHOTO_JS, BASE, DAY
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)

async def main():
    now = int(time.time() * 1000)
    s = seedA()
    # this month: a trip to Rome with photos
    s["visits"]["colosseum"] = {"ts": now - 3 * DAY, "verified": True}
    s["memories"].append({"id": "m4", "ts": now - 3 * DAY, "title": "Colosseum", "cityId": "rome", "spotId": "colosseum", "caption": "", "photoId": "p4"})
    s["memories"].append({"id": "m5", "ts": now - 2 * DAY, "title": "Evening walk", "cityId": "rome", "caption": "Gelato by the river", "photoId": ""})
    async with async_playwright() as p:
        b = await p.chromium.launch()
        errs = []
        for vw in (390, 1366):
            ctx = await b.new_context(viewport={"width": vw, "height": 844 if vw == 390 else 900}, accept_downloads=True)
            pg = await ctx.new_page()
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(BASE)
            for pid, col in (("p1", "#2f5bea"), ("p2", "#b0207a"), ("p3", "#0b7f86"), ("p4", "#6b3fc7")):
                await pg.evaluate(PHOTO_JS, [pid, col])
            await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", s)
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            card = await pg.query_selector(".recap-card")
            check(card is not None, f"[{vw}] Passport has the recap card")
            if card:
                t = await card.inner_text(); check("semester so far" in t and "places" in t, f"[{vw}] card text: {t!r}")
            await pg.goto(BASE + "#/recap/since"); await pg.wait_for_timeout(2500)
            t = await pg.inner_text("main")
            check("Your semester so far" in t and "Rome" in t and "Paris" in t and "Day by day" in t, f"[{vw}] since-arrived recap shows cities and the day-by-day list")
            check("Gelato by the river" not in t, f"[{vw}] note text isn't printed on the recap")
            px = await pg.evaluate("(() => { const c = document.getElementById('rc-map'); if (!c) return -1; const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let n=0; for (let i=0;i<d.length;i+=4000) if (d[i]!==223) n++; return n; })()")
            check(px > 10, f"[{vw}] map is drawn ({px})")
            await pg.screenshot(path=f"/tmp/e2e/recap_{vw}.png", full_page=True)
            await pg.click("[data-rper=month]"); await pg.wait_for_timeout(1200)
            t = await pg.inner_text("main")
            check("Rome" in t and "Barcelona" not in t.split("Day by day")[0], f"[{vw}] This month shows only Rome")
            await pg.click("[data-rper=custom]"); await pg.fill("#rc-a", "2026-08-01"); await pg.fill("#rc-b", "2026-09-05"); await pg.click("#rc-dates button"); await pg.wait_for_timeout(1200)
            t = await pg.inner_text("main")
            check("Barcelona" in t and "Rome" not in t, f"[{vw}] custom dates work")
            await pg.goto(BASE + "#/recap/since"); await pg.wait_for_timeout(1200)
            await pg.click("#rc-edit"); await pg.wait_for_timeout(600)
            await pg.screenshot(path=f"/tmp/e2e/recap_edit_{vw}.png", full_page=True)
            await pg.click("[data-rx='c:paris']"); await pg.click("#rc-done"); await pg.wait_for_timeout(1200)
            t = await pg.inner_text("main")
            check("Paris" not in t and "1 left out" in t, f"[{vw}] hiding Paris removes it")
            async with pg.expect_download() as dl:
                await pg.click("#rc-img")
            d = await dl.value
            path = f"/tmp/e2e/recap_img_{vw}.jpg"; await d.save_as(path)
            check(d.suggested_filename.endswith(".jpg"), f"[{vw}] image saved: {d.suggested_filename}")
            # the journal still has Paris
            await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1000)
            check("France" in await pg.inner_text("main"), f"[{vw}] hiding in recap doesn't touch the passport")
            await ctx.close()
        check(not errs, f"no page errors {errs}")
        await b.close()
    print("FAILS:", fails)
asyncio.run(main())

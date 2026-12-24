import asyncio
from playwright.async_api import async_playwright
from test_friends import seedA, BASE
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
async def main():
    s = seedA(); s["visits"] = {}; s["memories"] = []; s["stamps"] = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        for vw in (390, 1366):
            pg = await (await b.new_context(viewport={"width": vw, "height": 844 if vw == 390 else 900})).new_page()
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(BASE); await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", s)
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            await pg.click("#cover-photos"); await pg.wait_for_timeout(400)
            await pg.set_input_files("#many-input", [f"/tmp/e2e/imgs/{n}.jpg" for n in ("belem1", "belem2", "lisbon_nogps", "parcguell")])
            await pg.wait_for_selector("#rp-quick", timeout=20000)
            t = await pg.inner_text("#sheet-body")
            check("4 photos ready" in t and "From 2 days" in t, f"[{vw}] all placed: one-tap summary")
            check("1 photo had no location" in t, f"[{vw}] the photo without a location is placed by its day")
            check("New on your passport" in t and "Lisbon" in t, f"[{vw}] summary names new cities")
            await pg.screenshot(path=f"/tmp/e2e/J_summary_{vw}.png")
            await pg.click("#rp-check"); await pg.wait_for_timeout(500)
            check(await pg.query_selector(".rp-tile.guess") is not None, f"[{vw}] 'Check the places first' shows the guessed photo marked")
            await pg.click("#rp-save"); await pg.wait_for_selector("#rp-see", timeout=20000)
            t = await pg.inner_text("#sheet-body")
            check("4 photos added" in t and "2 days" in t and "Lisbon" in t, f"[{vw}] done sheet: photos, days and new cities")
            await pg.screenshot(path=f"/tmp/e2e/J_done_{vw}.png")
            await pg.click("#rp-see"); await pg.wait_for_timeout(1500)
            days = await pg.evaluate("[...document.querySelectorAll('.jday .jday-t b')].map(x=>x.textContent)")
            check(days == ["Parc Güell", "Belém Tower"], f"[{vw}] journal days titled by place, newest first: {days}")
            mem = await pg.evaluate("JSON.parse(localStorage.getItem('wanderquest.v3')).memories.find(m=>m.located==='day')")
            check(mem and mem["cityId"] == "lisbon", f"[{vw}] guessed photo saved around Lisbon")
            await pg.click(".jday:nth-child(2) [data-daynote]"); await pg.wait_for_timeout(300)
            await pg.fill("#dn-text", "Pastéis de nata by the river"); await pg.click("#dn-form button[type=submit]"); await pg.wait_for_timeout(800)
            check("Pastéis de nata by the river" in await pg.inner_text("#journal"), f"[{vw}] day note saved and shown")
            await pg.evaluate("document.getElementById('journal').scrollIntoView()"); await pg.wait_for_timeout(300)
            await pg.screenshot(path=f"/tmp/e2e/J_days_{vw}.png", full_page=False)
            await pg.click("[data-jview=photos]"); await pg.wait_for_timeout(800)
            check(await pg.query_selector("#journal .collage") is not None, f"[{vw}] All photos view still works")
            await pg.click("[data-jview=days]"); await pg.wait_for_timeout(800)
            # second batch: a photo with no location on a day with no other photos -> needs a place
            await pg.click("#cover-photos"); await pg.wait_for_timeout(400)
            await pg.set_input_files("#many-input", ["/tmp/e2e/imgs/nowhere.jpg"])
            await pg.wait_for_selector("#rp-save", timeout=20000)
            check(await pg.query_selector(".rp-tile.needs") is not None, f"[{vw}] a photo that can't be placed still asks")
            await pg.keyboard.press("Escape")
        check(not errs, f"no page errors {errs}")
        await b.close()
    print("FAILS:", fails)
asyncio.run(main())

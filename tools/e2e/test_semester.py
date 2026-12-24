import asyncio, datetime
from playwright.async_api import async_playwright
from test_friends import seedA, BASE
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        for vw in (390, 1366):
            ctx = await b.new_context(viewport={"width": vw, "height": 844 if vw == 390 else 900})
            pg = await ctx.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.clock.set_fixed_time(datetime.datetime(2026, 12, 24, 14, 0))
            s = seedA(); s["wishCities"] = ["valencia", "rome"]
            await pg.goto(BASE); await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", s)
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            check(await pg.query_selector(".sem-ask") is not None, f"[{vw}] no term dates: the card asks for them")
            await pg.fill(".sem-form input[name=a]", "2026-09-01"); await pg.fill(".sem-form input[name=b]", "2027-01-31")
            await pg.click(".sem-form button"); await pg.wait_for_timeout(800)
            t = await pg.inner_text(".sem")
            check("Week 17 of 22" in t and "38 days left" in t, f"[{vw}] week and days left: {t[:80]!r}")
            check("weeks left" in t and "free windows" in t and "Next free" in t, f"[{vw}] card shows weeks left, free windows and the next free window")
            check("Christmas" in t or "probably" in t, f"[{vw}] Christmas week counts as probably free (public holiday, not confirmed)")
            await pg.screenshot(path=f"/tmp/e2e/S_passport_{vw}.png")
            await pg.click(".sem-next"); await pg.wait_for_timeout(400)
            check("Valencia" in await pg.inner_text("#sheet-body"), f"[{vw}] the window sheet suggests a wishlist city (Valencia)")
            await pg.click("[data-wi=valencia]"); await pg.wait_for_timeout(500)
            await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(800)
            t = await pg.inner_text(".sem")
            check("1\ntrip planned" in t.replace("\r", ""), f"[{vw}] planning the window from the card updates it")
            await pg.goto(BASE + "#/travel"); await pg.wait_for_timeout(1200)
            check(await pg.query_selector(".sem .sem-big") is not None, f"[{vw}] the same card leads the Trips page")
            # after the term
            await pg.clock.set_fixed_time(datetime.datetime(2027, 2, 10, 14, 0))
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            t = await pg.inner_text(".sem")
            check("Finished 10 days ago" in t and "semester recap" in t, f"[{vw}] after the term: finished + recap")
            # before the term
            await pg.clock.set_fixed_time(datetime.datetime(2026, 8, 20, 14, 0))
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            t = await pg.inner_text(".sem")
            check("Starts in 12 days" in t, f"[{vw}] before the term: countdown ({t[:60]!r})")
            await ctx.close()
        check(not errs, f"no page errors {errs}")
        await b.close()
    print("FAILS:", fails)
asyncio.run(main())

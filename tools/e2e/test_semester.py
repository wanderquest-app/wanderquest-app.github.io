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
            check("Week 17 of 22" in t and "6 weeks left" in t, f"[{vw}] week and weeks left: {t[:80]!r}")
            check("Next free time" in t and "free windows" not in t and "trips planned" not in t, f"[{vw}] the card is short: where you are and the next free time, no stat tiles")
            check("Christmas" in t or "probably" in t, f"[{vw}] Christmas week counts as probably free (public holiday, not confirmed)")
            await pg.screenshot(path=f"/tmp/e2e/S_passport_{vw}.png")
            await pg.click(".sem-next"); await pg.wait_for_timeout(900)
            check(pg.url.endswith("#/travel") and "Valencia" in await pg.inner_text("#tp-where"), f"[{vw}] the card's next free time opens Trips → Plan at Where to go, wishlist city (Valencia) first")
            await pg.click("[data-dest=valencia]"); await pg.wait_for_timeout(500)
            await pg.click("#ds-plan"); await pg.wait_for_timeout(500)
            await pg.click("#tr-form button[type=submit]"); await pg.wait_for_timeout(800)
            check("Valencia" in await pg.inner_text(".tp-coming"), f"[{vw}] the planned trip shows in Coming up")
            await pg.screenshot(path=f"/tmp/e2e/S_plan_{vw}.png")
            await pg.goto(BASE + "#/travel/trips"); await pg.wait_for_timeout(800)
            check("Valencia" in await pg.inner_text("#trips"), f"[{vw}] ...and under My trips → Coming up")
            # after the term
            await pg.clock.set_fixed_time(datetime.datetime(2027, 2, 10, 14, 0))
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            t = await pg.inner_text(".sem")
            check("Finished 10 days ago" in t and "semester recap" in t, f"[{vw}] after the term: finished + recap")
            # before the term
            await pg.clock.set_fixed_time(datetime.datetime(2026, 8, 20, 14, 0))
            await pg.goto("about:blank"); await pg.goto(BASE + "#/journal"); await pg.wait_for_timeout(1500)
            t = await pg.inner_text(".sem")
            check("starts in 12 days" in t.lower(), f"[{vw}] before the term: countdown ({t[:60]!r})")
            await ctx.close()
        check(not errs, f"no page errors {errs}")
        await b.close()
    print("FAILS:", fails)
asyncio.run(main())

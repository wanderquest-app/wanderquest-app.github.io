import asyncio, time
from playwright.async_api import async_playwright
from test_friends import seedA, PHOTO_JS, BASE, DAY
async def main():
    s = seedA()
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        for vw, vh in ((390, 844), (820, 1180), (1366, 900)):
            pg = await (await b.new_context(viewport={"width": vw, "height": vh})).new_page()
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(BASE)
            for pid, col in (("p1", "#2f5bea"), ("p2", "#b0207a"), ("p3", "#0b7f86")): await pg.evaluate(PHOTO_JS, [pid, col])
            await pg.evaluate("s=>localStorage.setItem('wanderquest.v3',JSON.stringify(s))", s)
            for h in ("journal", "home", "explore", "friends", "travel", "city/paris", "recap/since", "catalog"):
                await pg.goto("about:blank"); await pg.goto(BASE + "#/" + h); await pg.wait_for_timeout(1500)
                over = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
                if over > 0: print("OVERFLOW", vw, h, over)
                await pg.screenshot(path=f"/tmp/e2e/L_{vw}_{h.replace('/','_')}.png")
        print("errors", errs)
        await b.close()
asyncio.run(main())

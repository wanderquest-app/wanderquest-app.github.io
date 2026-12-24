import json, sys
from playwright.sync_api import sync_playwright
BASE="http://localhost:8012/"
prof={"profile":{"first":"Ana","from":"US","mode":"study","city":"barcelona","over13":True},"wishCities":[],"visitedCountries":[],"todo":[],"plan":[],"visits":[],"memories":[],"savedAt":1}
ok=0; bad=[]
def chk(n,c):
    global ok
    if c: ok+=1
    else: bad.append(n)
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for w in (390,1366):
        pg=b.new_page(viewport={"width":w,"height":900}); pg.on("pageerror",lambda e: errs.append(str(e)))
        pg.goto(BASE); pg.evaluate("s=>localStorage.setItem('wanderquest.v3',s)", json.dumps(prof))
        for cid, head, extra in [("barcelona","Tap on some lines","Student pass: T-jove"),("berlin","Buy a ticket first","Student pass"),("belgrade","Free to ride",None),("vilnius","Tap your bank card or phone",None),("granada",None,None)]:
            pg.goto("about:blank"); pg.goto(BASE+"#/city/"+cid); pg.wait_for_timeout(700)
            card=pg.locator(".gk-transit")
            if head is None:
                chk(cid+" no card", card.count()==0); continue
            chk(cid+" card", card.count()==1 and head in card.inner_text())
            if extra: chk(cid+" pass line", extra in card.inner_text())
            card.click(); pg.wait_for_timeout(400)
            sh=pg.locator(".tr-sheet").inner_text()
            chk(cid+" sheet head", head in sh); chk(cid+" sheet link", "Official page" in sh)
            if extra: chk(cid+" sheet pass", "Who can get it" in sh)
            if cid=="barcelona": pg.screenshot(path=f"/tmp/e2e/PAY_{w}.png")
            pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
        pg.close()
    chk("no errors", not errs)
    b.close()
print(ok, "passed;", "failed:", bad, errs[:3])

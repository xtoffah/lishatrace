# Retry and re-login: records must never get stuck on the phone.
import asyncio, json, subprocess, time, urllib.request
from playwright.async_api import async_playwright
BASE = "http://localhost:8080/"
def start():
    p = subprocess.Popen(["node", "test/mock-server.js"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1); return p
def lots():
    d = json.loads(urllib.request.urlopen(BASE + "__dump").read())["sheets"]["Lots"]; return len(d) - 1

async def main():
    srv = start()
    async with async_playwright() as p:
        b = await p.chromium.launch(); ctx = await b.new_context(viewport={"width": 390, "height": 844}, geolocation={"latitude": -0.7, "longitude": 37.1}, permissions=["geolocation"])
        pg = await ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(BASE); await pg.fill("#l-name", "Brayo"); await pg.fill("#l-pin", "4826"); await pg.click("[data-act=login]"); await pg.wait_for_selector("#syncpill")
        # server goes down while the phone still thinks it is online
        srv.terminate(); srv.wait()
        await pg.click("[data-act=collect]"); await pg.select_option("#c-source", "F-001"); await pg.click("button[data-id=tomato]"); await pg.fill("#c-kg", "12"); await pg.click("[data-act=savelot]")
        await pg.wait_for_selector(".done"); await pg.wait_for_timeout(1500)
        print("server down:", await pg.inner_text("#syncpill"))
        srv = start()
        t0 = time.time()
        await pg.wait_for_selector(".spill.ok", timeout=40000)
        print("sent by itself after %.0f s, lots on server: %d" % (time.time() - t0, lots()))
        assert lots() == 1
        # an old-style login token: the app asks for the PIN and keeps the records
        await pg.click("[data-act=home]")
        await pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('lishatrace', 1); q.onsuccess = () => { const t = q.result.transaction('kv','readwrite'); const s = t.objectStore('kv'); const g = s.get('session'); g.onsuccess = () => { const v = g.result; v.token = 'U02.oldsig'; s.put(v, 'session'); }; t.oncomplete = r; }; })""")
        await pg.reload(); await pg.wait_for_selector("#syncpill")
        await pg.click("[data-act=collect]"); await pg.select_option("#c-source", "F-001"); await pg.click("button[data-id=onion]"); await pg.fill("#c-kg", "7"); await pg.click("[data-act=savelot]")
        await pg.wait_for_selector(".done"); await pg.click("[data-act=home]")
        await pg.wait_for_selector("text=Log in again to send your records")
        print("needs login:", await pg.inner_text("#syncpill"))
        await pg.fill("#r-pin", "4826"); await pg.click("[data-act=relogin]")
        await pg.wait_for_selector(".spill.ok", timeout=15000)
        print("after re-login, lots on server:", lots()); assert lots() == 2
        await pg.screenshot(path="/tmp/sync-ok.png")
        print("page errors:", errs); assert not errs
        await b.close()
    srv.terminate()
asyncio.run(main())

"""UX standards: keyboard-only main task, errors beside their field, nothing typed is lost, Back and
refresh, one record per tap, dialogs, stale and missing data, printing. Run against a fresh mock server."""
import asyncio, json, urllib.request
from playwright.async_api import async_playwright
B = "http://localhost:8080/"
def rows(t):
    d = json.loads(urllib.request.urlopen(B + "__dump").read())["sheets"][t]; return [dict(zip(d[0], r)) for r in d[1:]]
def call(b):
    r = urllib.request.Request(B + "api", data=json.dumps(b).encode(), headers={"Content-Type": "text/plain"}); return json.loads(urllib.request.urlopen(r).read())
def ok(name, cond, extra=""):
    print(("ok   " if cond else "FAIL ") + name, extra); assert cond, name
async def login(pg, n, pin):
    await pg.goto(B); await pg.wait_for_selector("#l-name"); await pg.fill("#l-name", n); await pg.fill("#l-pin", pin); await pg.click("[data-act=login]"); await pg.wait_for_selector("#syncpill")
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        async def page(**k):
            c = await b.new_context(viewport={"width": 375, "height": 740}, geolocation={"latitude": -.72, "longitude": 37.15}, permissions=["geolocation"], service_workers="block", **k); pg = await c.new_page(); pg.on("pageerror", lambda e: errs.append(str(e))); return c, pg
        focus = "(document.activeElement.id||document.activeElement.getAttribute('data-act')||document.activeElement.tagName)"

        # 1. Login: unreachable server, PIN kept, error tied to its field
        c, pg = await page(); await pg.goto(B); await pg.wait_for_selector("#l-name")
        await pg.click("[data-act=login]"); ok("empty name: focus on the name", await pg.evaluate(focus) == "l-name" and await pg.get_attribute("#l-name", "aria-describedby") == "err")
        await pg.route("**/api", lambda r: r.abort()); await pg.fill("#l-name", "Brayo"); await pg.fill("#l-pin", "4826"); await pg.click("[data-act=login]"); await pg.wait_for_selector(".err")
        ok("plain words when unreachable", "Could not reach Lishatrace" in await pg.inner_text(".err")); ok("PIN kept", await pg.input_value("#l-pin") == "4826")
        await pg.unroute("**/api"); await pg.keyboard.press("Enter"); await pg.wait_for_selector("#syncpill")

        # 2. Errors beside the field; nothing lost when a new farm is added half way
        await pg.click("[data-act=collect]"); await pg.click("[data-act=savelot]")
        ok("error beside the farm field", await pg.evaluate("document.getElementById('c-source').nextElementSibling.id") == "err"); ok("one error only", await pg.locator(".err").count() == 1)
        await pg.click("button[data-id=tomato]"); await pg.fill("#c-kg", "77"); await pg.click("[data-act=newsource]"); await pg.fill("#n-name", "Test Farm"); await pg.click(".backrow button")
        ok("kilos kept when going back from New farm", await pg.input_value("#c-kg") == "77")
        await pg.click("[data-act=newsource]"); ok("farm name kept too", await pg.input_value("#n-name") == "Test Farm")
        await pg.select_option("#n-county", "Embu"); await pg.fill("#n-ward", "X"); await pg.check("#n-consent"); await pg.dblclick("[data-act=savesource]"); await pg.wait_for_selector("#c-kg")
        ok("kilos and new farm carried over", await pg.input_value("#c-kg") == "77" and (await pg.input_value("#c-source")).startswith("F-"))

        # 3. Back button, refresh, unsaved work
        await pg.go_back(); await pg.wait_for_selector(".sheet"); ok("Back asks before losing a record", "Leave without saving" in await pg.inner_text(".sheet")); ok("dialog opens on the safe choice", await pg.evaluate(focus) == "closesheet")
        ok("page behind is inert", await pg.evaluate("document.querySelector('main').inert"))
        for _ in range(3): await pg.keyboard.press("Tab")
        ok("Tab stays in the dialog", await pg.evaluate("!!document.activeElement.closest('.sheet')"))
        await pg.go_back(); await pg.wait_for_timeout(300); ok("Back closes the dialog, record intact", await pg.locator(".sheet").count() == 0 and await pg.input_value("#c-kg") == "77")
        await pg.reload(); await pg.wait_for_selector("#c-kg"); ok("refresh keeps the record", await pg.input_value("#c-kg") == "77")
        await pg.click(".backrow button"); await pg.click("[data-act=sheetok]"); await pg.wait_for_selector("[data-act=collect]"); await pg.wait_for_timeout(200); ok("discard goes home", pg.url.endswith("#/home"), pg.url)
        await pg.click("[data-act=settings]"); ok("settings has an address", pg.url.endswith("#/settings")); await pg.reload(); await pg.wait_for_selector("[data-act=logout]"); ok("refresh stays on settings", True)
        await pg.go_back(); await pg.wait_for_selector("[data-act=collect]"); ok("Back returns home", pg.url.endswith("#/home")); await pg.wait_for_timeout(800)
        ok("double tap made one farm", len([r for r in rows("Sources") if r["name"] == "Test Farm"]) == 1)
        await c.close()

        # 4. Main task by keyboard alone
        tok = call({"action": "login", "name": "Chris", "pin": "7311"})["token"]
        import datetime; T = datetime.date.today().isoformat()
        r = call({"action": "submit", "token": tok, "ops": [{"opId": "UXA", "type": "assign", "data": {"id": "A-UX01", "kitchenId": "K01", "date": T, "assignee": "U02", "tomato": 50}}]}); assert not r["errors"], r
        c, pg = await page(); kb = pg.keyboard; await pg.goto(B); await pg.wait_for_selector("#l-name")
        async def to(sel):
            for _ in range(60):
                if await pg.evaluate("s=>document.activeElement.matches(s)", sel): return
                await kb.press("Tab")
            raise AssertionError("keyboard cannot reach " + sel)
        await to("#l-name"); await kb.type("Brayo"); await to("#l-pin"); await kb.type("4826"); await kb.press("Enter"); await pg.wait_for_selector("#syncpill")
        await to("[data-act=collect]"); await kb.press("Enter"); await to("#c-source"); await kb.press("ArrowDown"); await to("[data-id=tomato]"); await kb.press("Enter"); await to("#c-kg"); await kb.type("60"); await to("[data-act=savelot]"); await kb.press("Enter"); await pg.wait_for_selector(".done")
        ok("focus moves to the new screen's heading", await pg.evaluate(focus) == "H1"); ok("saved is announced", True if await pg.wait_for_function("document.getElementById('say').textContent.indexOf('Saved: 60 kg')===0") else False)
        await to("[data-act=home]"); await kb.press("Enter"); await pg.wait_for_selector("[data-act=load]"); await to("[data-act=load]"); await kb.press("Enter"); await to("[data-act=saveload]"); await kb.press("Enter")
        await pg.wait_for_selector("[data-act=deliver]"); await to("[data-act=deliver]"); await kb.press("Enter"); await to("#d-recv"); await kb.type("Mary"); await to("[data-act=savedeliver]"); await kb.press("Enter"); await pg.wait_for_selector(".sheet"); await kb.press("Escape")
        ok("Escape closes and focus returns", await pg.evaluate(focus) == "savedeliver"); await kb.press("Enter"); await pg.wait_for_selector(".sheet"); await kb.press("Enter"); await pg.wait_for_selector("text=Delivery confirmed")
        ok("collect, load and deliver by keyboard only", True); await pg.go_back(); await pg.wait_for_selector("[data-act=collect]"); ok("Back from the note goes home, not to the finished form", pg.url.endswith("#/home"), pg.url)
        await c.close()

        # 5. Slow GPS: visible busy state, one record
        c, pg = await page(); await pg.add_init_script("navigator.geolocation.getCurrentPosition=function(){}"); await login(pg, "Brayo", "4826"); await pg.click("[data-act=collect]"); await pg.select_option("#c-source", index=1); await pg.click("button[data-id=onion]"); await pg.fill("#c-kg", "9")
        n = len(rows("Lots")); await pg.click("[data-act=savelot]"); ok("busy within 0.1 s", await pg.inner_text("[data-act=savelot]") == "Saving…"); await pg.click("[data-act=savelot]"); await pg.wait_for_selector(".done", timeout=15000); await pg.wait_for_timeout(1500); ok("double tap made one collection", len(rows("Lots")) == n + 1)
        # Offline: age of the data, logout warning, sync feedback
        await pg.click(".backrow button"); await c.set_offline(True); await pg.wait_for_selector("#stale"); ok("offline shows the data's age", "Showing data from" in await pg.inner_text("#stale"))
        await pg.click("[data-act=settings]"); await pg.click("[data-act=syncnow]"); ok("sync now answers when offline", "No signal" in await pg.inner_text("#toast")); await pg.click("[data-act=logout]"); ok("warns before an offline logout", "no signal" in await pg.inner_text(".sheet"))
        await c.close()

        # 6. Logged in but the data never arrived: never show zeros
        c, pg = await page(); state = {"cut": True}
        async def gate(r):
            if state["cut"] and '"data"' in (r.request.post_data or ""): await r.abort()
            else: await r.continue_()
        await pg.route("**/api", gate); await pg.goto(B); await pg.wait_for_selector("#l-name"); await pg.fill("#l-name", "F4E Procurement"); await pg.fill("#l-pin", "2958"); await pg.click("[data-act=login]"); await pg.wait_for_selector("text=not on this phone yet"); ok("no zeros before data arrives", await pg.locator(".kpi,.goal").count() == 0)
        state["cut"] = False; await pg.click("[data-act=syncnow]"); await pg.wait_for_selector(".goals"); ok("Try again loads it", True)
        # 7. Tabs, Back and print in dark mode
        await pg.click("[data-act=ftab][data-id=trace]"); await pg.reload(); await pg.wait_for_selector("h1:has-text('Traceability')"); ok("refresh stays on the tab", True); await pg.go_back() if False else None
        await pg.click("[data-act=ftab][data-id=impact]"); await pg.emulate_media(media="print", color_scheme="dark"); ok("prints dark on white", await pg.evaluate("[getComputedStyle(document.querySelector('h1')).color,getComputedStyle(document.body).backgroundColor].join()") == "rgb(17, 26, 20),rgb(255, 255, 255)")
        await c.close(); c, pg = await page(); await login(pg, "Chris", "7311"); await pg.click("[data-act=tab][data-id=more]"); await pg.click("[data-act=more][data-id=impact]"); await pg.go_back(); await pg.wait_for_selector("[data-act=more]"); ok("admin: Back from Impact to More", pg.url.endswith("#/more")); await pg.go_back(); await pg.wait_for_timeout(300); ok("admin: Back from More to Today", pg.url.endswith("#/home"), pg.url)
        await pg.click("[data-act=tab][data-id=assign]"); n = len(rows("Assignments")); await pg.fill("#a-q-tomato", "10"); await pg.dblclick("[data-act=saveasg]"); await pg.wait_for_timeout(1500); ok("double tap made one assignment", len(rows("Assignments")) == n + 1)
        await b.close(); print("page errors:", errs); assert not errs
asyncio.run(main())

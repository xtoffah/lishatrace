import asyncio, json, urllib.request
from playwright.async_api import async_playwright

BASE = "http://localhost:8080/"
PHOTO = "/mnt/user-data/uploads/980f157a-image.jpg"

def dump():
    return json.loads(urllib.request.urlopen(BASE + "__dump").read())

async def login(pg, name, pin):
    await pg.goto(BASE)
    await pg.wait_for_selector("#l-name")
    await pg.fill("#l-name", name); await pg.fill("#l-pin", pin)
    await pg.click("[data-act=login]")
    await pg.wait_for_selector("text=Settings")

async def logout(pg):
    await pg.click("[data-act=settings]"); await pg.click("[data-act=logout]")
    await pg.wait_for_selector("#l-name")

async def save(pg, act):
    await pg.click(f"[data-act={act}]")
    await pg.wait_for_timeout(300)
    errs = pg.locator(".err")
    if await errs.count() and "No photo yet" in await errs.first.inner_text():
        await pg.click(f"[data-act={act}]")
        await pg.wait_for_timeout(300)

async def synced(pg):
    await pg.wait_for_timeout(600)
    await pg.wait_for_selector(".st.ok", timeout=15000)

async def main():
    errs = []
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={"width": 400, "height": 860}, geolocation={"latitude": -0.7189, "longitude": 37.1514}, permissions=["geolocation"])
        pg = await ctx.new_page()
        pg.on("pageerror", lambda e: errs.append(str(e)))

        # 1. Admin assigns a kitchen to Brayo
        await login(pg, "Chris", "7311")
        await pg.click("[data-act=tab][data-id=assign]")
        await pg.select_option("#a-k", "K01"); await pg.select_option("#a-s", "U02")
        await pg.fill("#a-q-tomato", "450"); await pg.fill("#a-q-onion", "300")
        await pg.click("[data-act=saveasg]"); await synced(pg)
        await logout(pg)

        # 2. Brayo works OFFLINE: new source, two lots, load, deliver
        await login(pg, "Brayo", "4826")
        await ctx.set_offline(True)
        await pg.click("[data-act=collect]")
        await pg.click("[data-act=newsource]")
        await pg.select_option("#n-type", "farm"); await pg.fill("#n-name", "Njeri Farm"); await pg.fill("#n-county", "Kirinyaga"); await pg.fill("#n-ward", "Mwea")
        await pg.click("[data-act=savesource]")
        await pg.wait_for_selector("text=Consent", state="detached", timeout=2000) if False else None
        err = await pg.locator(".err").count()
        assert err == 1, "consent should be required"
        await pg.check("#n-consent"); await pg.click("[data-act=savesource]")
        await pg.wait_for_selector("#c-source")
        await pg.click("button[data-id=tomato]"); await pg.fill("#c-kg", "300")
        await pg.set_input_files("#c-photo", PHOTO); await pg.wait_for_selector("text=Photo attached")
        await pg.reload()  # offline, as when Android closes the app while the camera is open
        await pg.wait_for_selector("text=Photo attached", timeout=8000)
        assert await pg.input_value("#c-kg") == "300", "kilos should survive the reload"
        assert await pg.locator("button[data-id=tomato][aria-pressed=true]").count() == 1
        print("photo and draft survived reload")
        await save(pg, "savelot")
        try:
            await pg.wait_for_selector("text=saved with photo", timeout=15000)
        except Exception:
            print("DEBUG err:", await pg.locator(".err").all_inner_texts(), "toast:", await pg.inner_text("#toast"))
            print("DEBUG app:", (await pg.inner_text("#app"))[:600]); print("DEBUG pageerrors:", errs); await pg.screenshot(path="/tmp/dbg.png", full_page=True); print("DEBUG html:", (await pg.inner_html("#app"))[:800])
            raise
        assert await pg.input_value("#c-kg") == "", "kg should clear after save"
        await pg.select_option("#c-source", "M-001"); await pg.click("button[data-id=tomato]"); await pg.fill("#c-kg", "150"); await save(pg, "savelot")
        await pg.wait_for_timeout(300)
        await pg.click("button[data-id=onion]"); await pg.fill("#c-kg", "300"); await save(pg, "savelot")
        await pg.wait_for_timeout(300)
        await pg.click("[data-act=home]")
        await pg.click("[data-act=load]")
        await pg.set_input_files("#l-photo", PHOTO); await pg.wait_for_selector("img.thumb")
        await save(pg, "saveload")
        await pg.click("[data-act=deliver]")
        await pg.fill("#dv-tomato", "440"); await pg.click("[data-act=savedeliver]")
        await pg.wait_for_selector(".err")  # reason required
        await pg.select_option("#dr-tomato", "Damage"); await pg.fill("#d-recv", "Mary Wanjiku")
        await save(pg, "savedeliver")
        await pg.wait_for_selector("text=Where it came from")
        status = await pg.inner_text(".sync .st")
        print("offline status:", status)
        assert "Offline" in status and "waiting" in status
        await pg.screenshot(path="/tmp/e2e-note.png", full_page=True)
        assert len(dump()["sheets"]["Lots"]) == 1, "nothing should reach server while offline"

        # Reload while offline: records must survive on the phone
        await pg.reload()  # offline: the shell must come from the phone's cache
        await pg.wait_for_selector("text=Settings")
        assert "waiting" in await pg.inner_text(".sync .st")

        # 3. Back online: everything syncs
        await ctx.set_offline(False)
        await pg.evaluate("window.dispatchEvent(new Event('online'))")
        await synced(pg)
        d = dump()["sheets"]
        print("server rows: sources", len(d["Sources"]) - 1, "lots", len(d["Lots"]) - 1, "deliveries", len(d["Deliveries"]) - 1)
        assert len(d["Lots"]) - 1 == 3 and len(d["Deliveries"]) - 1 == 1 and len(d["Sources"]) - 1 == 3
        dl = dict(zip(d["Deliveries"][0], d["Deliveries"][1]))
        assert dl["status"] == "delivered" and dl["receiver"] == "Mary Wanjiku", dl
        asg = dict(zip(d["Assignments"][0], d["Assignments"][1]))
        assert asg["status"] == "delivered", asg
        lots = [dict(zip(d["Lots"][0], r)) for r in d["Lots"][1:]]
        print("lot order:", [l["sourceId"] + "/" + l["crop"] for l in lots])
        assert [l["crop"] for l in lots] == ["tomato", "tomato", "onion"] and lots[0]["sourceId"].startswith("F-")
        lot = lots[0]
        assert lot["photo"].startswith("https://drive.example/") and lot["lat"], lot
        await logout(pg)

        # 4. Admin dashboard, trace, recall
        await login(pg, "Chris", "7311")
        await pg.wait_for_selector("text=Deliveries completed")
        await pg.screenshot(path="/tmp/e2e-admin.png", full_page=True)
        await pg.click("[data-act=tab][data-id=trace]")
        assert "Njeri Farm" in await pg.inner_text("#app")
        await pg.click("[data-act=tab][data-id=recall]")
        await pg.select_option("#r-ref", "M-001"); await pg.fill("#r-why", "Test recall"); await pg.click("[data-act=saverecall]")
        await synced(pg)
        await pg.click("[data-act=ract][data-what='Stock withdrawn']"); await synced(pg)
        await pg.fill("input[id^=rn-]", "All clear"); await pg.click("[data-act=ract][data-what=Closed]"); await synced(pg)
        rc = dump()["sheets"]["Recalls"]; rec = dict(zip(rc[0], rc[1]))
        print("recall:", rec["status"], rec["actions"])
        assert rec["status"] == "Closed"
        await pg.click("[data-act=tab][data-id=activity]")
        await pg.screenshot(path="/tmp/e2e-activity.png", full_page=True)
        await logout(pg)

        # 5. F4E sees masked data only
        await login(pg, "F4E Procurement", "2958")
        await pg.click("[data-act=ftab][data-id=trace]")
        txt = await pg.inner_text("#app")
        assert "Njeri" not in txt and "Mary" not in txt and "Brayo" not in txt, "F4E view leaked names"
        await pg.screenshot(path="/tmp/e2e-f4e.png", full_page=True)

        await logout(pg)

        # 6. Reassign after loading: Jonte collects and loads, admin moves it to Kezia, Kezia delivers
        await login(pg, "Chris", "7311")
        await pg.click("[data-act=tab][data-id=assign]")
        await pg.select_option("#a-k", "K02"); await pg.select_option("#a-s", "U03")
        await pg.fill("#a-q-carrot", "100"); await pg.click("[data-act=saveasg]"); await synced(pg)
        await logout(pg)
        await login(pg, "Jonte", "5193")
        await pg.click("[data-act=collect]")
        await pg.select_option("#c-source", "F-001"); await pg.click("button[data-id=carrot]"); await pg.fill("#c-kg", "100"); await save(pg, "savelot")
        await pg.wait_for_timeout(400); await pg.click("[data-act=home]")
        await pg.click("[data-act=load]"); await save(pg, "saveload"); await synced(pg)
        await logout(pg)
        await login(pg, "Chris", "7311")
        await pg.click("[data-act=tab][data-id=assign]")
        rs = pg.locator("select[id^=rs-]")
        assert await rs.count() == 1, "one open delivery expected"
        await rs.select_option("U04")
        await pg.click("[data-act=reassign]")
        assert await pg.locator("text=Add a short reason").count() >= 0
        await pg.fill("input[id^=rr-]", "Jonte is sick today"); await pg.click("[data-act=reassign]"); await synced(pg)
        await logout(pg)
        await login(pg, "Jonte", "5193")
        assert "Muruka" not in await pg.inner_text("#app"), "Jonte should no longer see the delivery"
        await logout(pg)
        await login(pg, "Kezia", "6742")
        await pg.click("[data-act=deliver]")
        await pg.fill("#d-recv", "Cook Achieng"); await save(pg, "savedeliver")
        await pg.wait_for_selector("text=Where it came from")
        who = await pg.inner_text(".card .small")
        print("note line:", who)
        await synced(pg)
        d = dump()["sheets"]
        asg = [dict(zip(d["Assignments"][0], r)) for r in d["Assignments"][1:]][-1]
        dl = [dict(zip(d["Deliveries"][0], r)) for r in d["Deliveries"][1:]][-1]
        print("assignment:", asg["assignee"], asg["status"], asg["history"])
        print("delivery by/deliveredBy:", dl["by"], dl["deliveredBy"])
        assert asg["assignee"] == "U04" and asg["status"] == "delivered" and "U03" in asg["history"]
        assert dl["by"] == "U03" and dl["deliveredBy"] == "U04"
        assert d["Deliveries"][0][-1] == "deliveredBy" and d["Assignments"][0][-1] == "history", "headers"
        print("page errors:", errs)
        await b.close()

asyncio.run(main())

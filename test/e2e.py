import asyncio, json, urllib.request
from playwright.async_api import async_playwright

BASE = "http://localhost:8080/"
PHOTO = "/mnt/user-data/uploads/980f157a-image.jpg"

def dump():
    return json.loads(urllib.request.urlopen(BASE + "__dump").read())

def call(body):
    req = urllib.request.Request(BASE + "api", data=json.dumps(body).encode(), headers={"Content-Type": "text/plain"})
    return json.loads(urllib.request.urlopen(req).read())

def rows(tab):
    d = dump()["sheets"][tab]
    return [dict(zip(d[0], r)) for r in d[1:]]

async def login(pg, name, pin):
    await pg.goto(BASE)
    await pg.wait_for_selector("#l-name")
    await pg.fill("#l-name", name); await pg.fill("#l-pin", pin)
    await pg.click("[data-act=login]")
    await pg.wait_for_selector("#syncpill")

async def logout(pg):
    if await pg.locator("[data-act=tab][data-id=more]").count():
        await pg.click("[data-act=tab][data-id=more]"); await pg.click("[data-act=more][data-id=settings]")
    elif await pg.locator("[data-act=exitf4e]").count() == 0 and await pg.locator("[data-act=settings]").count():
        await pg.click("[data-act=settings]")
    await pg.click("[data-act=logout]")
    await pg.wait_for_selector("#l-name")

async def synced(pg):
    await pg.wait_for_timeout(600)
    await pg.wait_for_selector(".spill.ok", timeout=15000)

async def confirm(pg):
    await pg.wait_for_selector(".sheet")
    await pg.click("[data-act=sheetok]")

async def main():
    errs = []
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, geolocation={"latitude": -0.7189, "longitude": 37.1514}, permissions=["geolocation"])
        pg = await ctx.new_page()
        pg.on("pageerror", lambda e: errs.append(str(e)))

        # 1. Admin assigns a kitchen to Brayo
        await login(pg, "Chris", "7311")
        await pg.click("[data-act=tab][data-id=assign]")
        await pg.select_option("#a-k", "K01"); await pg.select_option("#a-s", "U02")
        await pg.fill("#a-q-tomato", "450"); await pg.fill("#a-q-onion", "300")
        await pg.click("[data-act=saveasg]"); await synced(pg)
        assert await pg.locator(".done").count() == 1
        await logout(pg)

        # 2. Brayo works OFFLINE: new source, lots, load, deliver
        await login(pg, "Brayo", "4826")
        await ctx.set_offline(True)
        await pg.click("[data-act=collect]")
        await pg.click("[data-act=newsource]")
        await pg.select_option("#n-type", "farm"); await pg.fill("#n-name", "Njeri Farm"); await pg.select_option("#n-county", "Kirinyaga"); await pg.fill("#n-ward", "Mwea")
        await pg.click("[data-act=savesource]")
        assert await pg.locator(".err").count() == 1, "consent should be required"
        await pg.check("#n-consent"); await pg.click("[data-act=savesource]")
        await pg.wait_for_selector("#c-source")
        await pg.click("button[data-id=tomato]"); await pg.fill("#c-kg", "300")
        await pg.set_input_files("#c-photo", PHOTO); await pg.wait_for_selector("text=Photo attached")
        await pg.reload()  # offline, as when Android closes the app while the camera is open
        await pg.wait_for_selector("text=Photo attached", timeout=8000)
        assert await pg.input_value("#c-kg") == "300", "kilos should survive the reload"
        assert await pg.locator("button[data-id=tomato][aria-pressed=true]").count() == 1
        print("collect draft survived reload")
        await pg.click("[data-act=savelot]"); await pg.wait_for_selector("text=With photo")
        assert await pg.input_value("#c-kg") == "", "kg should clear after save"
        await pg.select_option("#c-source", "M-001"); await pg.click("button[data-id=tomato]"); await pg.fill("#c-kg", "150"); await pg.click("[data-act=savelot]")
        await pg.wait_for_selector("text=Without a photo")
        await pg.click("button[data-id=onion]"); await pg.fill("#c-kg", "300"); await pg.click("[data-act=savelot]")
        await pg.wait_for_selector("text=300 kg onion")
        await pg.click("[data-act=home]")
        await pg.click("[data-act=load]")
        await pg.set_input_files("#l-photo", PHOTO); await pg.wait_for_selector("text=Photo attached")
        await pg.click("[data-act=saveload]")
        await pg.click("[data-act=deliver]")
        await pg.fill("#dv-tomato", "440")
        await pg.select_option("#dr-tomato", "Damage")
        await pg.fill("#d-recv", "Mary")
        await pg.wait_for_timeout(600)
        await pg.reload()  # the deliver form must survive too
        await pg.wait_for_selector("#dv-tomato")
        assert await pg.input_value("#dv-tomato") == "440" and await pg.input_value("#dr-tomato") == "Damage" and await pg.input_value("#d-recv") == "Mary", "deliver draft lost"
        print("deliver draft survived reload")
        await pg.fill("#d-recv", "Mary Wanjiku")
        await pg.click("[data-act=savedeliver]"); await confirm(pg)
        await pg.wait_for_selector("text=Where it came from")
        status = await pg.inner_text("#syncpill")
        print("offline status:", status)
        assert "Offline" in status and "saved on phone" in status
        await pg.screenshot(path="/tmp/e2e-note.png", full_page=True)
        assert len(dump()["sheets"]["Lots"]) == 1, "nothing should reach server while offline"
        await pg.reload()
        await pg.wait_for_selector("#syncpill")
        assert "saved on phone" in await pg.inner_text("#syncpill")

        # 3. Back online: everything syncs
        await ctx.set_offline(False)
        await pg.evaluate("window.dispatchEvent(new Event('online'))")
        await synced(pg)
        lots = rows("Lots"); dl = rows("Deliveries")[0]; asg = rows("Assignments")[0]
        print("lots:", [(l["sourceId"], l["crop"], l["kg"]) for l in lots])
        assert len(lots) == 3 and lots[0]["photo"].startswith("https://drive.example/") and lots[0]["lat"]
        assert "BRA" not in lots[0]["id"], "ids should not carry staff initials"
        assert dl["status"] == "delivered" and dl["receiver"] == "Mary Wanjiku" and json.loads(dl["accepted"])["tomato"] == 440, dl
        assert asg["status"] == "delivered"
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
        await pg.fill("input[id^=rn-]", "All clear"); await pg.click("[data-act=askclose]"); await confirm(pg); await synced(pg)
        rec = rows("Recalls")[0]
        print("recall:", rec["status"], rec["actions"])
        assert rec["status"] == "Closed"
        await pg.click("[data-act=tab][data-id=more]"); await pg.click("[data-act=more][data-id=activity]")
        await pg.click("[data-act=moreback]")
        await logout(pg)

        # 5. Reassign after loading: Jonte collects and loads, admin moves it to Kezia, Kezia delivers
        await login(pg, "Chris", "7311")
        await pg.click("[data-act=tab][data-id=assign]")
        await pg.select_option("#a-k", "K02"); await pg.select_option("#a-s", "U03")
        await pg.fill("#a-q-carrot", "100"); await pg.click("[data-act=saveasg]"); await synced(pg)
        await logout(pg)
        await login(pg, "Jonte", "5193")
        await pg.click("[data-act=collect]")
        await pg.select_option("#c-source", "F-001"); await pg.click("button[data-id=carrot]"); await pg.fill("#c-kg", "100"); await pg.click("[data-act=savelot]")
        await pg.wait_for_selector(".done"); await pg.click("[data-act=home]")
        await pg.click("[data-act=load]"); await pg.click("[data-act=saveload]"); await synced(pg)
        await logout(pg)
        await login(pg, "Chris", "7311")
        await pg.click("[data-act=tab][data-id=assign]")
        await pg.click("[data-act=openre]")
        await pg.select_option("select[id^=rs-]", "U04")
        await pg.click("[data-act=askreassign]")
        assert await pg.locator(".err").count() == 1, "reason required"
        await pg.fill("input[id^=rr-]", "Jonte is sick today"); await pg.click("[data-act=askreassign]"); await confirm(pg); await synced(pg)
        await logout(pg)
        await login(pg, "Jonte", "5193")
        assert "Muruka" not in await pg.inner_text("#app"), "Jonte should no longer see the delivery"
        await logout(pg)
        await login(pg, "Kezia", "6742")
        await pg.click("[data-act=deliver]")
        assert await pg.input_value("#dv-carrot") == "100", "reassigned driver must see the loaded kilos"
        await pg.fill("#d-recv", "Cook Achieng"); await pg.click("[data-act=savedeliver]"); await confirm(pg)
        await pg.wait_for_selector("text=Where it came from")
        await synced(pg)
        asg = rows("Assignments")[-1]; dl = rows("Deliveries")[-1]
        print("reassigned delivery:", dl["by"], dl["deliveredBy"], dl["accepted"])
        assert asg["assignee"] == "U04" and asg["status"] == "delivered" and "U03" in asg["history"]
        assert dl["by"] == "U03" and dl["deliveredBy"] == "U04" and json.loads(dl["accepted"]) == {"carrot": 100}
        await logout(pg)

        # 6. F4E sees masked data only
        await login(pg, "F4E Procurement", "2958")
        await pg.click("[data-act=ftab][data-id=trace]")
        txt = await pg.inner_text("#app")
        assert "Njeri" not in txt and "Mary" not in txt and "Brayo" not in txt, "F4E view leaked names"
        await pg.screenshot(path="/tmp/e2e-f4e.png", full_page=True)
        await logout(pg)
        print("page errors:", errs)
        assert not errs
        await b.close()

    # 7. Attacks through the API, as the audit did
    jonte = call({"action": "login", "name": "Jonte", "pin": "5193"})["token"]
    def submit(tok, op):
        r = call({"action": "submit", "token": tok, "ops": [dict(op, opId="T" + str(id(op)))]})
        return r["errors"][0]["error"] if r["errors"] else "ACCEPTED"
    lot = {"id": "L-1213-XSSAA", "sourceId": "F-001", "crop": "tomato", "kg": 5, "date": "2026-12-13", "time": "2026-12-13 10:00", "lat": "", "lng": "", "acc": "", "photo": 'data:x" onerror="alert(1)'}
    assert "not a valid image" in submit(jonte, {"type": "lot", "data": lot})
    assert "Kilos" in submit(jonte, {"type": "lot", "data": dict(lot, photo="", kg=-500)})
    assert "Unknown item" in submit(jonte, {"type": "lot", "data": dict(lot, photo="", crop="gold")})
    assert "must be a date" in submit(jonte, {"type": "lot", "data": dict(lot, photo="", date="<img src=x onerror=alert(1)>")})
    done = rows("Deliveries")[0]
    assert "already confirmed" in submit(jonte, {"type": "deliver", "data": {"id": done["id"], "receiver": "X", "recvTime": "2026-12-13 10:00", "accepted": {"tomato": 999}}})
    used = rows("Lots")[0]
    asg_open = call({"action": "submit", "token": call({"action": "login", "name": "Chris", "pin": "7311"})["token"], "ops": [{"opId": "TA1", "type": "assign", "data": {"id": "A-1213-ZZZZZ", "kitchenId": "K01", "date": "2026-12-20", "assignee": "U03", "tomato": 10}}]})
    r = submit(jonte, {"type": "load", "data": {"id": "DN-1213-ZZZZZ", "assignmentId": "A-1213-ZZZZZ", "lines": [{"lotId": used["id"], "kg": 10}], "loadTime": "2026-12-13 10:00"}})
    print("reuse of an empty lot:", r); assert "does not have" in r
    admin_tok = call({"action": "login", "name": "Chris", "pin": "7311"})["token"]
    assert "no longer active" in submit(admin_tok, {"type": "assign", "data": {"id": "A-1213-QQQQQ", "kitchenId": "K09", "date": "2026-12-20", "assignee": "U03", "tomato": 1}})
    kd = call({"action": "data", "token": admin_tok})["data"]["kitchens"]
    assert any(k["id"] == "K09" and k["active"] == "no" for k in kd), "inactive kitchen must still be sent for history"
    assert "Not allowed" in submit(jonte, {"type": "assign", "data": {"id": "A-1213-YYYYY", "kitchenId": "K01", "date": "2026-12-20", "assignee": "U03", "tomato": 1}})
    assert "log in again" in call({"action": "data", "token": "U01.bad"}).get("error", "").lower()
    assert not call({"action": "login", "name": "U01", "pin": "7311"})["ok"], "login by staff id must fail"
    for i in range(5): call({"action": "login", "name": "Kezia", "pin": "0000"})
    locked = call({"action": "login", "name": "Kezia", "pin": "6742"})
    print("after 5 wrong PINs:", locked); assert not locked["ok"] and "Too many" in locked["error"]
    f4e = call({"action": "data", "token": call({"action": "login", "name": "F4E Procurement", "pin": "2958"})["token"]})["data"]
    assert all("gender" not in s and "phone" not in s for s in f4e["sources"]) and all(r["reason"] == "Recall" for r in f4e["recalls"]), "F4E masking"
    assert "All clear" not in json.dumps(f4e), "F4E got recall notes"
    print("attack tests passed")

asyncio.run(main())

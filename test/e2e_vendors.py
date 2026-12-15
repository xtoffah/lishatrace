"""Five-vendor pilot: vendors cannot see or touch each other's records, kitchens confirm
their own deliveries, and F4E sees every vendor side by side without farmer details."""
import asyncio, json, urllib.request
from playwright.async_api import async_playwright

BASE = "http://localhost:8080/"
def call(body):
    req = urllib.request.Request(BASE + "api", data=json.dumps(body).encode(), headers={"Content-Type": "text/plain"})
    return json.loads(urllib.request.urlopen(req).read())
def rows(tab):
    d = json.loads(urllib.request.urlopen(BASE + "__dump").read())["sheets"][tab]
    return [dict(zip(d[0], r)) for r in d[1:]]
def login(name, pin):
    r = call({"action": "login", "name": name, "pin": pin}); assert r["ok"], r; return r["token"]
n = [0]
def op(tok, type_, data):
    n[0] += 1
    r = call({"action": "submit", "token": tok, "ops": [{"opId": "OPV%03d" % n[0], "type": type_, "data": data}]})
    return r["errors"][0]["error"] if r["errors"] else "OK"
def data(tok): return call({"action": "data", "token": tok})["data"]

T = "2026-12-14 09:00"; D = "2026-12-14"
tony, oti, chris, brayo = login("Tony", "8801"), login("Otieno", "8802"), login("Chris", "7311"), login("Brayo", "4826")

# Tony's own chain works end to end
assert op(tony, "source", {"id": "F-T01", "name": "Wanjiru Farm", "type": "farm", "county": "Murang'a", "ward": "Kangari", "consent": "yes"}) == "OK"
assert op(oti, "lot", {"id": "L-T01", "sourceId": "F-T01", "crop": "cabbage", "kg": 120, "date": D, "time": T, "lat": -0.8, "lng": 37.0}) == "OK"
assert op(tony, "assign", {"id": "A-T01", "kitchenId": "K20", "date": D, "assignee": "U11", "cabbage": 120}) == "OK"
assert op(oti, "load", {"id": "DN-T01", "assignmentId": "A-T01", "lines": [{"lotId": "L-T01", "kg": 120}], "loadTime": T}) == "OK"
assert op(oti, "deliver", {"id": "DN-T01", "receiver": "Mama Njeri", "recvTime": T, "accepted": {"cabbage": 120}}) == "OK"

# Isolation: Tony cannot use or see Chris's world, and the reverse
e = op(tony, "assign", {"id": "A-T02", "kitchenId": "K01", "date": D, "assignee": "U11", "cabbage": 5}); print("Tony assigns Chris's kitchen:", e); assert "another vendor" in e
e = op(tony, "assign", {"id": "A-T03", "kitchenId": "K20", "date": D, "assignee": "U02", "cabbage": 5}); print("Tony assigns Chris's staff:", e); assert "your own staff" in e
e = op(oti, "lot", {"id": "L-T02", "sourceId": "F-001", "crop": "onion", "kg": 5, "date": D, "time": T}); print("Tony's staff uses Chris's farm:", e); assert "another vendor" in e
e = op(tony, "recall", {"id": "RC-T01", "scope": "source", "ref": "F-001", "reason": "x"}); print("Tony recalls Chris's farm:", e); assert "not found" in e
td, cd = data(tony), data(chris)
assert {s["id"] for s in td["sources"]} == {"F-T01"}, td["sources"]
assert all(s["name"] in ("Tony", "Otieno") for s in td["staff"]), td["staff"]
assert "F-T01" not in {s["id"] for s in cd["sources"]} and "DN-T01" not in {d["id"] for d in cd["deliveries"]}
assert [v["id"] for v in td["vendors"]] == ["V02"]
print("vendor isolation passed")

# Chris delivers to Kagundu; the kitchen checks it
assert op(brayo, "lot", {"id": "L-C01", "sourceId": "F-001", "crop": "tomato", "kg": 80, "date": D, "time": T}) == "OK"
assert op(chris, "assign", {"id": "A-C01", "kitchenId": "K01", "date": D, "assignee": "U02", "tomato": 80}) == "OK"
assert op(brayo, "load", {"id": "DN-C01", "assignmentId": "A-C01", "lines": [{"lotId": "L-C01", "kg": 80}], "loadTime": T}) == "OK"
kitchen = login("Kagundu Kitchen", "3141")
e = op(kitchen, "kconfirm", {"id": "DN-C01", "accepted": {"tomato": 80}}); print("confirm before hand-over:", e); assert "not marked" in e
assert op(brayo, "deliver", {"id": "DN-C01", "receiver": "Cook Wambui", "recvTime": T, "accepted": {"tomato": 80}}) == "OK"
kd = data(kitchen)
assert [d["id"] for d in kd["deliveries"]] == ["DN-C01"] and kd["deliveries"][0]["crops"] == {"tomato": 80}, kd["deliveries"]
assert not kd["sources"] and not kd["lots"], "kitchens must not see farms"
e = op(kitchen, "kconfirm", {"id": "DN-C01", "accepted": {"tomato": 70}}); print("difference without a note:", e); assert "note" in e
e = op(kitchen, "kconfirm", {"id": "DN-T01", "accepted": {"cabbage": 120}}); print("kitchen confirms another kitchen:", e); assert "another kitchen" in e
assert op(kitchen, "kconfirm", {"id": "DN-C01", "accepted": {"tomato": 70}, "note": "10 kg soft, sent back"}) == "OK"
dv = [r for r in rows("Deliveries") if r["id"] == "DN-C01"][0]
assert dv["kStatus"] == "difference" and json.loads(dv["kAccepted"]) == {"tomato": 70} and json.loads(dv["accepted"]) == {"tomato": 80}, dv
e = op(chris, "kconfirm", {"id": "DN-C01", "accepted": {"tomato": 80}}); assert "Not allowed" in e
print("kitchen check passed")

# F4E sees both vendors, the kitchen's difference, and no farmer details
f = data(login("F4E Procurement", "2958"))
assert {v["id"] for v in f["vendors"]} >= {"V01", "V02"}
ds = {d["id"]: d for d in f["deliveries"]}
assert ds["DN-C01"]["kStatus"] == "difference" and ds["DN-C01"]["kNote"] and ds["DN-T01"]["vendorId"] == "V02"
assert all(s["name"] == s["id"] for s in f["sources"]) and not any("phone" in s for s in f["sources"])
print("F4E data passed")

async def ui():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = await ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        # Tony's test kitchen confirms with one tap
        await pg.goto(BASE); await pg.wait_for_selector("#l-name")
        await pg.fill("#l-name", "Tony Test Kitchen"); await pg.fill("#l-pin", "3142"); await pg.press("#l-pin", "Enter")
        await pg.wait_for_selector("[data-act=kok]")
        await pg.screenshot(path="/tmp/v-kitchen.png", full_page=True)
        await pg.click("[data-act=kok]"); await pg.wait_for_selector(".done")
        for _ in range(40):
            if [r for r in rows("Deliveries") if r["id"] == "DN-T01"][0]["kStatus"] == "confirmed": break
            await pg.wait_for_timeout(250)
        assert [r for r in rows("Deliveries") if r["id"] == "DN-T01"][0]["kStatus"] == "confirmed"
        await pg.screenshot(path="/tmp/v-kitchen-done.png", full_page=True)
        await pg.click("[data-act=settings]"); await pg.click("[data-act=logout]")
        # the name is remembered for next time
        await pg.wait_for_selector("#l-name"); assert await pg.input_value("#l-name") == "Tony Test Kitchen"
        # F4E dashboard
        await pg.fill("#l-name", "F4E Procurement"); await pg.fill("#l-pin", "2958"); await pg.click("[data-act=login]")
        await pg.wait_for_selector(".goals")
        t = await pg.inner_text("main"); assert "Chris" in t and "Tony" in t and "Vendor 3" not in t, t
        await pg.screenshot(path="/tmp/v-f4e-overview.png", full_page=True)
        await pg.click("[data-act=ftab][data-id=deliveries]"); await pg.wait_for_selector(".seg")
        t = await pg.inner_text("main"); assert "Kitchen reported a difference" in t and "10 kg soft" in t, t
        await pg.screenshot(path="/tmp/v-f4e-deliveries.png", full_page=True)
        await pg.click("[data-act=fv][data-id=V02]"); t = await pg.inner_text("main"); assert "Tony test kitchen" in t and "Kagundu" not in t.split("By kitchen")[1], t
        await pg.click("[data-act=ftab][data-id=trace]"); await pg.click("[data-act=fv][data-id='']")
        await pg.screenshot(path="/tmp/v-f4e-trace.png", full_page=True)
        t = await pg.inner_text("main"); assert "Wanjiru" not in t, "farm name leaked to F4E"
        await pg.click("[data-act=ftab][data-id=impact]"); await pg.click("[data-act=fp][data-id=all]"); await pg.wait_for_selector(".hero-impact")
        t = await pg.inner_text("main")
        assert "pupils fed in 2 school kitchens" in t and "3,427" in t, t   # Kagundu 1,927 + Tony test kitchen 1,500
        assert "Wanjiru" not in t and "Kilimobora" not in t and "Share this story" in t, t
        assert await pg.locator("svg.chart rect").count() == 8
        await pg.screenshot(path="/tmp/v-f4e-impact.png", full_page=True)
        # Chris sees the kitchen's difference on his own dashboard
        await pg.click("[data-act=settings]"); await pg.click("[data-act=logout]")
        await pg.fill("#l-name", "Chris"); await pg.fill("#l-pin", "7311"); await pg.click("[data-act=login]")
        await pg.wait_for_selector(".kpis"); t = await pg.inner_text("main"); assert "difference" in t and "Chris" in t, t
        await pg.screenshot(path="/tmp/v-chris.png", full_page=True)
        assert not errs, errs
        print("UI passed; page errors:", errs)
        await b.close()
asyncio.run(ui())

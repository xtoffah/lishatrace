"""Fills a running mock server (started with SEED=test/demo-seed.json) with eight weeks of
realistic activity for Chris and Tony: collections with GPS/photos, deliveries, a late one,
a missed one, kitchen checks with a few differences, and one open recall. Names are invented."""
import json, random, urllib.request, datetime, base64, io
from PIL import Image
BASE = "http://localhost:8080/"
random.seed(7)
def call(b):
    r = urllib.request.Request(BASE + "api", data=json.dumps(b).encode(), headers={"Content-Type": "text/plain"})
    return json.loads(urllib.request.urlopen(r).read())
def login(n, p): r = call({"action": "login", "name": n, "pin": p}); assert r["ok"], (n, r); return r["token"]
k = [0]
def op(tok, t, d):
    k[0] += 1
    r = call({"action": "submit", "token": tok, "ops": [{"opId": "DEMO%05d" % k[0], "type": t, "data": d}]})
    if r["errors"]: raise SystemExit(f"{t} {d.get('id')}: {r['errors'][0]['error']}")
buf = io.BytesIO(); Image.new("RGB", (16, 12), (200, 80, 60)).save(buf, "JPEG"); PHOTO = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
today = datetime.date.today()
V = {
 "V01": {"admin": login("Chris", "7311"), "staff": [("U02", login("Brayo", "4826")), ("U03", login("Jonte", "5193")), ("U04", login("Kezia", "6742"))],
         "kitchens": ["K01", "K02", "K03", "K04", "K05", "K06"], "sources": ["F-001", "F-002", "F-003", "F-004", "F-005", "G-001", "G-002", "M-001"]},
 "V02": {"admin": login("Tony", "8801"), "staff": [("U11", login("Otieno", "8802"))],
         "kitchens": ["K20", "K21", "K22", "K23", "K24", "K25"], "sources": ["F-T01", "F-T02", "F-T03", "G-T01", "M-T01"]},
}
kitchen_logins = {}
seed = json.load(open("test/demo-seed.json"))
for s in seed["Staff"]:
    if s["role"] == "kitchen": kitchen_logins[s["kitchenId"]] = (s["name"], s["pin"])
CROPS = ["tomato", "onion", "cabbage", "carrot", "sukuma"]
n = 0
for wk in range(8, 0, -1):
    for vid, v in V.items():
        for ki, kid in enumerate(v["kitchens"]):
            day = today - datetime.timedelta(days=7 * wk - ki % 5)
            if day > today: continue
            n += 1; ds = day.isoformat(); t = ds + " 07:%02d" % (10 + ki)
            sid, stok = v["staff"][ki % len(v["staff"])]
            q = {c: random.choice([40, 60, 80, 100, 120]) for c in random.sample(CROPS, 3)}
            aid, did = "A-D%04d" % n, "DN-D%04d" % n
            op(v["admin"], "assign", dict({"id": aid, "kitchenId": kid, "date": ds, "assignee": sid}, **q))
            if vid == "V02" and wk == 1 and ki == 5: continue          # missed order
            lines = []
            for c, kgv in q.items():
                src = random.choice(v["sources"]); good = random.random() < (0.85 if vid == "V01" else 0.6)
                lid = "L-D%05d" % (n * 10 + len(lines))
                op(stok, "lot", {"id": lid, "sourceId": src, "crop": c, "kg": kgv, "date": ds, "time": ds + " 05:30",
                                 "lat": -0.8 if good else "", "lng": 37.1 if good else "", "photo": PHOTO if good else ""})
                lines.append({"lotId": lid, "kg": kgv})
            op(stok, "load", {"id": did, "assignmentId": aid, "lines": lines, "loadTime": t, "loadLat": -0.8, "loadLng": 37.1})
            late = vid == "V02" and wk == 3 and ki == 2
            recv = (day + datetime.timedelta(days=1)).isoformat() + " 10:05" if late else ds + " 10:%02d" % (5 + ki)
            acc = {c: (q[c] - 10 if random.random() < 0.08 else q[c]) for c in q}
            rej = {c: {"reason": "Rot"} for c in q if acc[c] < q[c]}
            op(stok, "deliver", {"id": did, "receiver": "Cook " + random.choice(["Wambui", "Njeri", "Atieno", "Mumbi"]), "recvTime": recv,
                                 "recvLat": -0.8, "recvLng": 37.1, "accepted": acc, "rejected": rej, "recvPhoto": PHOTO if random.random() < 0.8 else ""})
            if kid in kitchen_logins and random.random() < 0.85:
                ktok = login(*kitchen_logins[kid])
                diff = random.random() < 0.1
                kacc = {c: (acc[c] - 5 if diff and i == 0 else acc[c]) for i, c in enumerate(acc)}
                op(ktok, "kconfirm", {"id": did, "accepted": kacc, "note": "5 kg short on the scale" if diff else ""})
op(V["V01"]["admin"], "recall", {"id": "RC-D001", "scope": "source", "ref": "F-005", "reason": "Kitchen reported a chemical smell on sukuma"})
print("deliveries created:", n)

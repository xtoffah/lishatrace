"""Writes test/demo-seed.json: the planned pilot shape (Chris 6 kitchens, Tony 11, three vendors switched off).
All names are invented. Run: python3 test/make_demo_seed.py"""
import json, os
here = os.path.dirname(os.path.abspath(__file__))
seed = json.load(open(os.path.join(here, "seed.json")))
seed["Vendors"] = [{"id": "V01", "name": "Chris", "active": "yes"}, {"id": "V02", "name": "Tony", "active": "yes"}] + [{"id": "V0%d" % i, "name": "Vendor %d" % i, "active": "no"} for i in (3, 4, 5)]
seed["Staff"].append({"id": "U06", "name": "Mwangi", "role": "broker", "pin": "7001", "active": "yes"})
chris = [("Kagundu-ini", 1927, 6), ("Muruka", 1410, 4), ("Kenol", 2260, 7), ("Kambiti", 980, 3), ("Makuyu", 1675, 5), ("Ithanga", 1120, 4)]
tony = [("Kangari", 1500, 5), ("Kigumo", 1320, 4), ("Kinyona", 890, 3), ("Gaichanjiru", 1740, 6), ("Kahumbu", 1010, 3), ("Muthithi", 1260, 4), ("Kandara", 2105, 7), ("Ng'araria", 760, 2), ("Ruchu", 930, 3), ("Ithiru", 1180, 4), ("Gaturi", 0, 0)]
ks = []
for i, (w, pop, sch) in enumerate(chris):
    ks.append({"id": "K%02d" % (i + 1), "name": w + " kitchen", "ward": w, "schools": sch, "active": "yes", "population": pop})
ks.append({"id": "K09", "name": "Closed kitchen", "ward": "Old", "schools": "", "active": "no"})
for i, (w, pop, sch) in enumerate(tony):
    ks.append({"id": "K%02d" % (20 + i), "name": w + " kitchen", "ward": w, "schools": sch or "", "active": "yes", "population": pop or "", "vendorId": "V02"})
seed["Kitchens"] = ks
S = []
def src(id, name, type, county, ward, gender="", by="U01", v="", lat="", lng=""):
    S.append({"id": id, "name": name, "phone": "", "type": type, "gender": gender, "county": county, "ward": ward, "lat": lat, "lng": lng, "consent": "yes", "createdBy": by, "vendorId": v})
src("F-001", "Kilimobora Farm", "farm", "Kirinyaga", "Mwea", "F", lat=-0.69, lng=37.35)
src("F-002", "Wanjiru Farm", "farm", "Kirinyaga", "Kutus", "F", lat=-0.57, lng=37.32)
src("F-003", "Kamau Shamba", "farm", "Murang'a", "Makuyu", "M", lat=-0.90, lng=37.18)
src("F-004", "Nyambura Farm", "farm", "Murang'a", "Kenol", "F", lat=-0.93, lng=37.13)
src("F-005", "Gitau Farm", "farm", "Embu", "Mbeere", "", lat=-0.68, lng=37.60)
src("F-006", "Mama Ciku Farm", "farm", "Kirinyaga", "Kagio", "F", by="U06", lat=-0.62, lng=37.25)
src("G-001", "Mwea Growers Group", "group", "Kirinyaga", "Mwea", lat=-0.70, lng=37.36)
src("G-002", "Kambiti Women Group", "group", "Murang'a", "Kambiti", lat=-0.95, lng=37.25)
src("M-001", "Makutano Market", "market", "Kirinyaga", "Makutano")
src("M-002", "Kagio Market: Mama Njeri", "market", "Kirinyaga", "Kagio", by="U06")
src("F-T01", "Njoroge Farm", "farm", "Murang'a", "Kangari", "M", "U10", "V02", -0.78, 36.90)
src("F-T02", "Wairimu Farm", "farm", "Murang'a", "Kigumo", "F", "U10", "V02", -0.80, 36.95)
src("F-T03", "Mugo Farm", "farm", "Nyandarua", "Njabini", "M", "U10", "V02", -0.72, 36.66)
src("G-T01", "Kinyona Farmers Group", "group", "Murang'a", "Kinyona", "", "U10", "V02", -0.75, 36.88)
src("M-T01", "Kangari Market", "market", "Murang'a", "Kangari", "", "U10", "V02")
seed["Sources"] = S
for i, k in enumerate(ks):
    if k["active"] == "yes" and k["id"] not in ("K01", "K20"):
        seed["Staff"].append({"id": "U%d" % (30 + i), "name": k["name"].title().replace(" Kitchen", " Kitchen"), "role": "kitchen", "pin": str(4000 + i), "active": "yes", "kitchenId": k["id"]})
json.dump(seed, open(os.path.join(here, "demo-seed.json"), "w"), indent=1)
print("kitchens", len(ks), "sources", len(S), "staff", len(seed["Staff"]))

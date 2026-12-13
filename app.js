/* Lishatrace pilot app. Offline first: every record is saved on the phone,
   queued, and sent to the Sheet backend when there is signal. */
(function () {
"use strict";
var CFG = window.LISHA_CONFIG || {};
var CROPS = [
  { id: "tomato", name: "Tomato", sw: "Nyanya", c: "#c8402f" },
  { id: "onion", name: "Onion", sw: "Kitunguu", c: "#9a5a8c" },
  { id: "cabbage", name: "Cabbage", sw: "Kabichi", c: "#7fae5a" },
  { id: "carrot", name: "Carrot", sw: "Karoti", c: "#e0852b" },
  { id: "sukuma", name: "Sukuma wiki (kales)", sw: "Sukuma", c: "#2f7d4f" }
];
var REASONS = ["None", "Rot", "Damage", "Wrong size", "Pests", "Wet"];

/* ---------------- storage on the phone (IndexedDB) ---------------- */
var DBP = null;
function db() {
  if (DBP) return DBP;
  DBP = new Promise(function (res, rej) {
    var r = indexedDB.open("lishatrace", 1);
    r.onupgradeneeded = function () {
      var d = r.result;
      if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
      if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "opId" });
    };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
  return DBP;
}
function tx(store, mode, fn) {
  return db().then(function (d) {
    return new Promise(function (res, rej) {
      var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
      t.oncomplete = function () { res(out && typeof IDBRequest !== "undefined" && out instanceof IDBRequest ? out.result : undefined); };
      t.onerror = function () { rej(t.error); };
    });
  });
}
function kvGet(k) { return tx("kv", "readonly", function (s) { return s.get(k); }); }
function kvSet(k, v) { return tx("kv", "readwrite", function (s) { s.put(v, k); }); }
function kvDel(k) { return tx("kv", "readwrite", function (s) { s.delete(k); }); }
function obAll() { return tx("outbox", "readonly", function (s) { return s.getAll(); }); }
function obPut(op) { return tx("outbox", "readwrite", function (s) { s.put(op); }); }
function obDel(id) { return tx("outbox", "readwrite", function (s) { s.delete(id); }); }

/* ---------------- state ---------------- */
function emptyData() { return { staff: [], kitchens: [], sources: [], assignments: [], lots: [], deliveries: [], recalls: [], log: [] }; }
var S = { session: null, server: emptyData(), data: emptyData(), outbox: [], lastSync: "", syncing: false, syncErr: "" };
var ui = { screen: "home", tab: "overview", ftab: "summary", draft: {}, err: "", trace: null, rdraft: { scope: "source" }, asF4E: false, pitch: false, f4eAssign: [] };

/* ---------------- helpers ---------------- */
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1, 2) + "-" + pad(d.getDate(), 2); }
function today() { return iso(new Date()); }
function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return iso(d); }
function nice(ds) { if (!ds) return ""; var p = String(ds).slice(0, 10).split("-"); if (p.length < 3) return ds; return Number(p[2]) + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(p[1]) - 1]; }
function stamp() { var d = new Date(); return iso(d) + " " + pad(d.getHours(), 2) + ":" + pad(d.getMinutes(), 2); }
function num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }
function kg(n) { return Math.round(n).toLocaleString("en-KE") + " kg"; }
function pct(a, b) { return b > 0 ? Math.round(100 * a / b) + "%" : "n/a"; }
function crop(id) { for (var i = 0; i < CROPS.length; i++) if (CROPS[i].id === id) return CROPS[i]; return { id: id, name: id, sw: "", c: "#888" }; }
function by(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
function src(id) { return by(S.data.sources, id) || { id: id, name: id, type: "farm", county: "", ward: "" }; }
function kit(id) { return by(S.data.kitchens, id) || { id: id, name: "Kitchen " + id, schools: "" }; }
function stf(id) { var s = by(S.data.staff, id); return s || { id: id, name: id === (S.session && S.session.me.id) ? S.session.me.name : (id || ""), role: "" }; }
function me() { return S.session ? S.session.me : null; }
function role() { return me() ? me().role : ""; }
function typeLabel(t) { return t === "farm" ? "Farm" : t === "group" ? "Farmer group" : "Market trader"; }
function roleLabel(r) { return r === "broker" ? "Broker" : r === "admin" ? "Supplier admin" : r === "f4e" ? "F4E" : "Staff"; }
function uid(prefix, anonymous) {
  var code = anonymous ? "S" + Math.random().toString(36).slice(2, 4).toUpperCase() : (me() ? me().name : "XXX").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "XXX";
  var d = new Date(), r = Math.random().toString(36).slice(2, 5).toUpperCase();
  return prefix + "-" + code + "-" + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) + "-" + r;
}
function toast(msg) { var t = document.getElementById("toast"); t.textContent = msg; t.className = "on"; clearTimeout(toast.h); toast.h = setTimeout(function () { t.className = ""; }, 2800); }
function val(id) { var e = document.getElementById(id); return e ? String(e.value).trim() : ""; }
function photoTag(p, alt, size) {
  if (!p) return "";
  if (String(p).indexOf("data:") === 0) return '<img class="thumb" style="width:' + (size || 56) + 'px;height:' + (size || 56) + 'px" alt="' + esc(alt) + '" src="' + p + '">';
  return '<a href="' + esc(p) + '" target="_blank" rel="noopener">Photo</a>';
}

/* ---------------- derived figures ---------------- */
function lotUsed(lotId) { var u = 0; S.data.deliveries.forEach(function (d) { (d.lines || []).forEach(function (l) { if (l.lotId === lotId) u += num(l.kg); }); }); return u; }
function lotLeft(lot) { return Math.round((num(lot.kg) - lotUsed(lot.id)) * 10) / 10; }
function loadedKg(d, c) { var t = 0; (d.lines || []).forEach(function (l) { var lot = by(S.data.lots, l.lotId); if (lot && lot.crop === c) t += num(l.kg); }); return t; }
function linesByCrop(d) { var m = {}; (d.lines || []).forEach(function (l) { var lot = by(S.data.lots, l.lotId); if (!lot) return; (m[lot.crop] = m[lot.crop] || []).push({ lot: lot, kg: num(l.kg) }); }); return m; }
function recvDate(d) { return d.recvTime ? String(d.recvTime).slice(0, 10) : ""; }
function isLate(d) { var a = by(S.data.assignments, d.assignmentId); return !!(a && recvDate(d) && recvDate(d) > a.date); }
function qtyOf(a) { var q = {}; CROPS.forEach(function (c) { if (num(a[c.id]) > 0) q[c.id] = num(a[c.id]); }); return q; }

function stats() {
  var o = { n: 0, loaded: 0, accepted: 0, ontime: 0, farmKg: 0, county: {}, crop: {}, srcIds: {}, kitchens: {} };
  S.data.deliveries.forEach(function (d) {
    if (d.status !== "delivered") return;
    o.n++; if (!isLate(d)) o.ontime++;
    o.kitchens[d.kitchenId] = 1;
    (d.lines || []).forEach(function (l) {
      var lot = by(S.data.lots, l.lotId); if (!lot) return; var s = src(lot.sourceId), k = num(l.kg);
      o.loaded += k; if (s.type !== "market") o.farmKg += k;
      var cty = s.county || "Not recorded";
      o.county[cty] = (o.county[cty] || 0) + k; o.crop[lot.crop] = (o.crop[lot.crop] || 0) + k; o.srcIds[s.id] = 1;
    });
    var acc = d.accepted || {}; for (var c in acc) o.accepted += num(acc[c]);
  });
  var farms = 0, groups = 0, women = 0, gend = 0, markets = 0;
  Object.keys(o.srcIds).forEach(function (id) { var s = src(id); if (s.type === "farm") { farms++; if (s.gender) { gend++; if (s.gender === "F") women++; } } else if (s.type === "group") groups++; else markets++; });
  o.farms = farms; o.groups = groups; o.markets = markets; o.women = women; o.gend = gend;
  o.schools = 0; Object.keys(o.kitchens).forEach(function (k) { o.schools += num(kit(k).schools); });
  o.openRecalls = S.data.recalls.filter(function (r) { return r.status !== "Closed"; }).length;
  return o;
}

/* ---------------- server ---------------- */
function api(body) {
  if (!CFG.API_URL) return Promise.reject(new Error("The app is not connected to its data sheet yet."));
  var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 60000);
  return fetch(CFG.API_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined, redirect: "follow" })
    .then(function (r) { return r.json(); })
    .then(function (j) { clearTimeout(timer); if (!j.ok) throw new Error(j.error || "Server error"); return j; },
          function (e) { clearTimeout(timer); throw e; });
}

/* Apply a queued record to the local copy, so the phone shows it before it syncs. */
function applyLocal(op) {
  var d = JSON.parse(JSON.stringify(op.data)), D = S.data, m = op.by;
  if (op.type === "source") { if (!by(D.sources, d.id)) D.sources.push(d); }
  else if (op.type === "lot") { if (!by(D.lots, d.id)) { d.by = m; D.lots.push(d); } }
  else if (op.type === "load") {
    if (!by(D.deliveries, d.id)) { d.by = m; d.status = "loaded"; D.deliveries.push(d); }
    var a = by(D.assignments, d.assignmentId); if (a) { a.status = "loaded"; a.deliveryId = d.id; }
  } else if (op.type === "deliver") {
    var dv = by(D.deliveries, d.id);
    if (dv) { dv.status = "delivered"; dv.deliveredBy = m; dv.receiver = d.receiver; dv.recvTime = d.recvTime; dv.accepted = d.accepted; dv.rejected = d.rejected; dv.recvPhoto = d.recvPhoto; dv.recvLat = d.recvLat; dv.recvLng = d.recvLng; }
    var a2 = by(D.assignments, d.assignmentId); if (a2) a2.status = "delivered";
  } else if (op.type === "assign") { var ex = by(D.assignments, d.id); if (ex) Object.assign(ex, d); else { d.status = "assigned"; D.assignments.push(d); } }
  else if (op.type === "reassign") { var ra = by(D.assignments, d.id); if (ra && ra.status !== "delivered") { ra.history = ra.history || []; if (!ra.history.some(function (h) { return h.opId === op.opId; })) ra.history.push({ opId: op.opId, t: d.t, from: ra.assignee, to: d.to, reason: d.reason, by: m }); ra.assignee = d.to; } }
  else if (op.type === "recall") { if (!by(D.recalls, d.id)) { d.status = "Open"; d.actions = []; d.openedAt = d.openedAt || stamp(); D.recalls.unshift(d); } }
  else if (op.type === "recallAction") { var r = by(D.recalls, d.recallId); if (r && !(r.actions || []).some(function (x) { return x.opId === op.opId; })) { r.actions = r.actions || []; r.actions.push({ opId: op.opId, t: d.t, what: d.what }); if (d.what === "Closed") r.status = "Closed"; } }
}
function rebuild() {
  S.data = JSON.parse(JSON.stringify(S.server));
  S.outbox.forEach(applyLocal);
}

function queue(type, data) {
  var op = { opId: uid("OP"), seq: Date.now() * 1000 + (queue.n = ((queue.n || 0) + 1) % 1000), type: type, data: data, by: me().id, createdAt: stamp() };
  S.outbox.push(op);
  applyLocal(op);
  return obPut(op).then(function () { setTimeout(sync, 50); return op; });
}

function pullData() {
  return api({ action: "data", token: S.session.token }).then(function (j) {
    S.server = j.data; S.session.me = j.me; rebuild();
    S.lastSync = stamp();
    return Promise.all([kvSet("server", S.server), kvSet("session", S.session), kvSet("lastSync", S.lastSync)]);
  });
}

function sync() {
  if (!S.session || S.syncing) return Promise.resolve();
  if (!navigator.onLine) { render(); return Promise.resolve(); }
  S.syncing = true; S.syncErr = ""; render();
  var pending = S.outbox.slice();
  function batches() {
    var out = [], cur = [], size = 0;
    pending.forEach(function (op) { var s = JSON.stringify(op).length; if (cur.length && (cur.length >= 8 || size + s > 1500000)) { out.push(cur); cur = []; size = 0; } cur.push(op); size += s; });
    if (cur.length) out.push(cur);
    return out;
  }
  var chain = Promise.resolve();
  batches().forEach(function (b) {
    chain = chain.then(function () {
      return api({ action: "submit", token: S.session.token, ops: b }).then(function (j) {
        var done = j.done || [];
        (j.errors || []).forEach(function (e) { var op = by(S.outbox.map(function (o) { return { id: o.opId, o: o }; }), e.opId); if (op) op.o.error = e.error; });
        S.outbox = S.outbox.filter(function (o) { return done.indexOf(o.opId) < 0; });
        return Promise.all(done.map(obDel));
      });
    });
  });
  return chain.then(pullData).catch(function (e) {
    S.syncErr = /log in again/i.test(e.message) ? "Your login has expired. Log out and in again." : (navigator.onLine ? "Could not reach the server. Will retry." : "");
  }).then(function () {
    S.syncing = false; render();
    var sent = pending.map(function (o) { return o.opId; });
    if (S.outbox.some(function (o) { return sent.indexOf(o.opId) < 0; })) setTimeout(sync, 100);
  });
}

/* ---------------- GPS and photos ---------------- */
function startFix() {
  ui.fix = { state: "wait" };
  ui.fixP = new Promise(function (res) {
    if (!navigator.geolocation) { ui.fix = { state: "none" }; return res(null); }
    navigator.geolocation.getCurrentPosition(function (p) {
      ui.fix = { state: "ok", lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6, acc: Math.round(p.coords.accuracy) };
      showFix(); res(ui.fix);
    }, function () { ui.fix = { state: "none" }; showFix(); res(null); }, { enableHighAccuracy: true, timeout: 25000, maximumAge: 120000 });
  });
}
function fixText() {
  var f = ui.fix || {};
  if (f.state === "ok") return "Location captured (within " + f.acc + " m)";
  if (f.state === "wait") return "Finding location… stay outdoors if you can";
  return '<span class="flag">No location. Turn on Location in phone settings. The record will be saved and flagged.</span>';
}
function showFix() { var el = document.getElementById("gpsline"); if (el) el.innerHTML = fixText(); }
function gpsLine() { return '<p class="small" id="gpsline">' + fixText() + "</p>"; }
function waitFix() {
  if (!ui.fixP || (ui.fix && ui.fix.state !== "wait")) return Promise.resolve(ui.fix && ui.fix.state === "ok" ? ui.fix : null);
  return Promise.race([ui.fixP, new Promise(function (r) { setTimeout(function () { r(null); }, 10000); })]);
}
function photoField(id, label) {
  var p = ui.draft.photo, h = '<label>' + label + '</label><input type="file" id="' + id + '" accept="image/*" capture="environment" data-photo="1" class="hiddenfile" tabindex="-1" aria-hidden="true">';
  if (ui.photoBusy) h += '<div class="photobox"><b>Preparing photo…</b></div>';
  else if (p) h += '<div class="photobox ok"><img class="thumb" alt="Photo attached" src="' + p + '"><div class="grow"><b>Photo attached</b><br><span class="small">It is saved with this record and uploads when the record syncs.</span><div class="btnrow"><button class="btn sm" data-act="takephoto" data-id="' + id + '">Retake</button><button class="btn sm" data-act="rmphoto">Remove</button></div></div></div>';
  else h += '<button class="btn big" data-act="takephoto" data-id="' + id + '">Take photo</button>';
  if (ui.photoErr) h += '<p class="err">' + esc(ui.photoErr) + "</p>";
  return h;
}
function photoState(p) {
  if (!p) return '<span class="flag">No photo</span>';
  if (String(p).indexOf("data:") === 0) return '<span class="small">Photo waiting to send</span>';
  return '<a href="' + esc(p) + '" target="_blank" rel="noopener">Photo</a>';
}
function compress(file) {
  if (window.createImageBitmap) {
    return createImageBitmap(file).then(function (bmp) {
      var max = 800, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      var cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      if (bmp.close) bmp.close();
      var out = cv.toDataURL("image/jpeg", 0.6);
      if (out.length < 1000) throw new Error("The photo came out empty");
      return out;
    }).catch(function () { return compressOld(file); });
  }
  return compressOld(file);
}
function compressOld(file) {
  return new Promise(function (res, rej) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 800, w = img.width, h = img.height, k = Math.min(1, max / Math.max(w, h));
        var cv = document.createElement("canvas"); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        res(cv.toDataURL("image/jpeg", 0.6));
      };
      img.onerror = rej; img.src = fr.result;
    };
    fr.onerror = rej; fr.readAsDataURL(file);
  });
}

/* ---------------- shared pieces ---------------- */
function qtyChips(q) { return '<div class="chips">' + CROPS.filter(function (c) { return q[c.id] > 0; }).map(function (c) { return '<span class="chip"><span class="dot" style="background:' + c.c + '"></span>' + esc(c.name) + " " + q[c.id] + " kg</span>"; }).join("") + "</div>"; }
function statusPill(s) { return '<span class="pill ' + (s === "delivered" ? "good" : s === "loaded" ? "warn" : "") + '">' + (s === "loaded" ? "On the way" : s === "delivered" ? "Delivered" : "Assigned") + "</span>"; }
function sourceRows(d, masked, onlyCrop) {
  var m = linesByCrop(d), h = "";
  CROPS.forEach(function (c) {
    if (!m[c.id] || (onlyCrop && onlyCrop !== c.id)) return;
    h += '<h3><span class="dot" style="background:' + c.c + '"></span>' + esc(c.name) + " · " + kg(loadedKg(d, c.id)) + '</h3><div class="scroll"><table><tr><th>Source</th><th>Type</th><th>County, ward</th><th class="n">Kg</th><th>Lot</th></tr>';
    m[c.id].forEach(function (x) {
      var s = src(x.lot.sourceId);
      h += "<tr><td>" + esc(masked ? s.id : s.name) + "</td><td>" + typeLabel(s.type) + (s.type === "market" ? '<br><span class="small">farm unknown</span>' : "") + "</td><td>" + esc(s.county) + ", " + esc(s.ward) + '</td><td class="n">' + Math.round(x.kg) + "</td><td>" + esc(x.lot.id) + (!masked ? "<br>" + (x.lot.photo && String(x.lot.photo).indexOf("data:") === 0 ? photoTag(x.lot.photo, "Photo at source", 44) + '<br><span class="small">waiting to send</span>' : photoState(x.lot.photo)) : "") + (!masked && !x.lot.lat && x.lot.time ? '<br><span class="flag">no GPS</span>' : "") + "</td></tr>";
    });
    h += "</table></div>";
  });
  return h || '<p class="small">No lots recorded for this selection.</p>';
}
function whoLine(d, a) {
  var dl = d.deliveredBy || (d.status === "delivered" ? d.by : "");
  var h = "Loaded by " + esc(stf(d.by).name);
  if (dl) h += dl === d.by ? " (also delivered)" : " · delivered by " + esc(stf(dl).name);
  if (a && a.history && a.history.length) { var last = a.history[a.history.length - 1]; h += " · reassigned from " + esc(stf(last.from).name) + " to " + esc(stf(last.to).name) + (last.reason ? " (" + esc(last.reason) + ")" : ""); }
  return h;
}
function noteText(d) {
  var k = kit(d.kitchenId), t = "LISHATRACE DELIVERY NOTE " + d.id + "\n" + k.name + " · " + nice(d.date) + "\nDelivered by: " + stf(d.deliveredBy || d.by).name + (d.receiver ? "\nReceived by: " + d.receiver + " at " + d.recvTime : "") + "\n";
  var m = linesByCrop(d);
  CROPS.forEach(function (c) {
    if (!m[c.id]) return; var L = loadedKg(d, c.id), A = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : L;
    t += "\n" + c.name + ": " + L + " kg loaded" + (d.status === "delivered" ? ", " + A + " kg accepted" : "") + "\n";
    m[c.id].forEach(function (x) { var s = src(x.lot.sourceId); t += "  - " + x.kg + " kg from " + s.name + " (" + typeLabel(s.type) + ", " + s.county + ") lot " + x.lot.id + "\n"; });
  });
  return t;
}
function noteCard(d, masked) {
  var k = kit(d.kitchenId), a = by(S.data.assignments, d.assignmentId);
  var h = '<div class="card"><div class="row"><div class="grow"><h2 style="margin-top:0">Delivery note ' + esc(d.id) + "</h2><p>" + esc(k.name) + " · " + nice(d.date) + "</p>" + (masked ? "" : '<p class="small">' + whoLine(d, a) + "</p>") + "</div>" + statusPill(d.status) + "</div>";
  if (d.status === "delivered") {
    var late = isLate(d);
    h += '<p class="small">Received ' + (masked ? "" : "by " + esc(d.receiver) + " ") + "at " + esc(d.recvTime) + ' <span class="pill ' + (late ? "crit" : "good") + '">' + (late ? "Late" : "On time") + "</span></p>";
    h += '<div class="scroll"><table><tr><th>Item</th><th class="n">Loaded</th><th class="n">Accepted</th><th class="n">Rejected</th><th>Reason</th></tr>';
    CROPS.forEach(function (c) {
      var L = loadedKg(d, c.id); if (!L) return; var A = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : L, R = d.rejected && d.rejected[c.id];
      h += "<tr><td>" + esc(c.name) + '</td><td class="n">' + L + '</td><td class="n">' + A + '</td><td class="n">' + Math.round((L - A) * 10) / 10 + "</td><td>" + (R ? esc(R.reason) : "") + "</td></tr>";
    });
    h += "</table></div>";
    if (!masked) h += '<p class="small">Loading: ' + photoState(d.loadPhoto) + " · At kitchen: " + photoState(d.recvPhoto) + "</p>";
  }
  h += "<h3>Where it came from</h3>" + sourceRows(d, masked);
  if (!masked) h += '<div class="btnrow"><button class="btn primary" data-act="sharenote" data-id="' + esc(d.id) + '">Share note on WhatsApp</button></div><pre class="copy" id="notetext" hidden></pre>';
  return h + "</div>";
}
function tabsBar(list, cur, act) { return '<div class="tabs">' + list.map(function (t) { return '<button data-act="' + act + '" data-id="' + t[0] + '" aria-pressed="' + (cur === t[0]) + '">' + t[1] + "</button>"; }).join("") + "</div>"; }
function bars(obj, labelFn) {
  var keys = Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; }), max = 0; keys.forEach(function (k) { if (obj[k] > max) max = obj[k]; });
  return keys.map(function (k) { return '<div class="bar"><div class="lab"><span>' + esc(labelFn ? labelFn(k) : k) + "</span><span>" + kg(obj[k]) + '</span></div><div class="track"><div class="fill" style="width:' + (max ? Math.max(2, 100 * obj[k] / max) : 0) + '%"></div></div></div>'; }).join("") || '<p class="small">No deliveries yet.</p>';
}

/* ---------------- login ---------------- */
function vLogin() {
  var h = '<div class="login"><h1>Lishatrace</h1><p class="small">Fresh produce traceability, farm to kitchen.</p>';
  if (!CFG.API_URL) h += '<div class="note">This copy of the app is not yet connected to its data sheet. Ask the supplier admin.</div>';
  h += '<label for="l-name">Your name</label><input id="l-name" autocomplete="username" autocapitalize="words">';
  h += '<label for="l-pin">PIN</label><input id="l-pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="8">';
  if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
  h += '<div class="btnrow"><button class="btn primary big" data-act="login">Log in</button></div><p class="small">First login needs a connection. After that the app works without signal.</p></div>';
  return h;
}

/* ---------------- staff and broker screens ---------------- */
function vStaff() {
  if (ui.screen === "collect") return vCollect();
  if (ui.screen === "newsource") return vNewSource();
  if (ui.screen === "load") return vLoad();
  if (ui.screen === "deliver") return vDeliver();
  if (ui.screen === "note") { var d = by(S.data.deliveries, ui.noteId); return '<div class="btnrow"><button class="btn sm" data-act="home">Back</button></div>' + (d ? noteCard(d, false) : ""); }
  var h = '<div class="btnrow"><button class="btn primary big" data-act="collect">Collect at farm or market</button></div>';
  var mine = S.data.assignments.filter(function (a) { return a.assignee === me().id && a.status !== "delivered"; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  h += "<h2>My deliveries</h2>";
  if (!mine.length) h += '<p class="small">No kitchens assigned to you right now.</p>';
  mine.forEach(function (a) {
    var k = kit(a.kitchenId);
    h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(k.name) + '</b><br><span class="small">' + nice(a.date) + (a.date === today() ? " (today)" : "") + (k.ward ? " · " + esc(k.ward) : "") + "</span></div>" + statusPill(a.status) + "</div>" + qtyChips(qtyOf(a)) +
      '<div class="btnrow">' + (a.status === "loaded" && a.deliveryId ? '<button class="btn primary" data-act="deliver" data-id="' + esc(a.deliveryId) + '">Deliver at kitchen</button>' : '<button class="btn primary" data-act="load" data-id="' + esc(a.id) + '">Load truck</button>') + "</div></div>";
  });
  var lots = S.data.lots.filter(function (l) { return l.by === me().id && lotLeft(l) > 0; });
  h += "<h2>Collected, not yet loaded</h2>";
  if (!lots.length) h += '<p class="small">Nothing waiting. Tap Collect when you buy.</p>';
  else { h += '<div class="card scroll"><table><tr><th>Lot</th><th>Item</th><th>Source</th><th class="n">Kg left</th><th>Photo</th></tr>'; lots.forEach(function (l) { h += "<tr><td>" + esc(l.id) + "</td><td>" + esc(crop(l.crop).name) + "</td><td>" + esc(src(l.sourceId).name) + '</td><td class="n">' + lotLeft(l) + "</td><td>" + photoState(l.photo) + "</td></tr>"; }); h += "</table></div>"; }
  var done = S.data.deliveries.filter(function (d) { return d.by === me().id && d.status === "delivered"; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 5);
  if (done.length) { h += "<h2>Recent delivery notes</h2>"; done.forEach(function (d) { h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(kit(d.kitchenId).name) + '</b><br><span class="small">' + nice(d.date) + " · " + esc(d.id) + '</span></div><button class="btn sm" data-act="opennote" data-id="' + esc(d.id) + '">Open</button></div></div>'; }); }
  return h;
}
function vCollect() {
  var d = ui.draft, h = '<div class="btnrow"><button class="btn sm" data-act="home">Back</button></div><h2>Collect</h2>';
  h += '<label for="c-source">Source</label><select id="c-source"><option value="">Choose farm or market</option>' + S.data.sources.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; }).map(function (s) { return '<option value="' + esc(s.id) + '"' + (d.source === s.id ? " selected" : "") + ">" + esc(s.name) + (s.ward ? " · " + esc(s.ward) : "") + "</option>"; }).join("") + '</select><div class="btnrow"><button class="btn sm" data-act="newsource">New farm or market</button></div>';
  h += '<label>Item</label><div class="tiles">' + CROPS.map(function (c) { return '<button class="tile" data-act="pickcrop" data-id="' + c.id + '" aria-pressed="' + (d.crop === c.id) + '"><span class="dot" style="background:' + c.c + '"></span>' + esc(c.name) + "<span>" + esc(c.sw) + "</span></button>"; }).join("") + "</div>";
  h += '<label for="c-kg">Kilos</label><input id="c-kg" type="number" inputmode="decimal" min="0.1" step="any" placeholder="e.g. 80" value="' + esc(d.kg || "") + '">';
  h += '<p class="small">At a market, estimate if there is no scale. The kitchen weight is the final figure.</p>';
  h += photoField("c-photo", "Photo of the produce at source") + gpsLine();
  if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
  h += '<div class="btnrow"><button class="btn primary big" data-act="savelot">Save lot</button></div>';
  return h;
}
function vNewSource() {
  var h = '<div class="btnrow"><button class="btn sm" data-act="collect">Back</button></div><h2>New farm or market</h2>';
  h += '<label for="n-type">Type</label><select id="n-type"><option value="farm">Farm</option><option value="group">Farmer group</option><option value="market">Market trader</option></select>';
  h += '<label for="n-name">Name (for a market: market and trader name)</label><input id="n-name" autocomplete="off">';
  h += '<label for="n-phone">Phone</label><input id="n-phone" type="tel" inputmode="tel" autocomplete="off">';
  h += '<label for="n-county">County</label><input id="n-county" autocomplete="off"><label for="n-ward">Ward or market place</label><input id="n-ward" autocomplete="off">';
  h += '<label for="n-gender">Farmer is (optional, for impact reports)</label><select id="n-gender"><option value="">Not recorded</option><option value="F">Woman</option><option value="M">Man</option></select>';
  h += gpsLine();
  h += '<div class="check"><input type="checkbox" id="n-consent"><label for="n-consent" style="margin:0;font-weight:500">I explained, and the farmer or trader agrees, that their name, phone and location are recorded for food traceability.</label></div>';
  if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
  h += '<div class="btnrow"><button class="btn primary big" data-act="savesource">Save</button></div>';
  return h;
}
function vLoad() {
  var a = by(S.data.assignments, ui.draft.asg); if (!a) return '<p>Assignment not found.</p><button class="btn" data-act="home">Back</button>';
  var k = kit(a.kitchenId), any = false, q = qtyOf(a);
  var h = '<div class="btnrow"><button class="btn sm" data-act="home">Back</button></div><h2>Load for ' + esc(k.name) + '</h2><p class="small">' + nice(a.date) + ". Enter the kilos going on this truck from each lot.</p>";
  CROPS.forEach(function (c) {
    var need = q[c.id] || 0; if (!need) return;
    var lots = S.data.lots.filter(function (l) { return l.crop === c.id && lotLeft(l) > 0; }).sort(function (x, y) { return (x.by === me().id ? 0 : 1) - (y.by === me().id ? 0 : 1) || (x.time < y.time ? -1 : 1); });
    h += '<div class="card"><div class="row"><b><span class="dot" style="background:' + c.c + '"></span>' + esc(c.name) + '</b><span class="pill">Ordered ' + need + " kg</span></div>";
    if (!lots.length) h += '<p class="small">No lots collected yet for this item.</p>';
    var left = need;
    lots.forEach(function (l) {
      any = true; var take = Math.max(0, Math.min(left, lotLeft(l))); left -= take;
      h += '<label for="ld-' + esc(l.id) + '">' + esc(src(l.sourceId).name) + " · " + esc(l.id) + " · " + lotLeft(l) + ' kg available</label><input id="ld-' + esc(l.id) + '" data-lot="' + esc(l.id) + '" type="number" inputmode="decimal" min="0" step="any" value="' + take + '">';
    });
    h += "</div>";
  });
  h += photoField("l-photo", "Photo of the loaded vehicle (clean crates)");
  if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
  h += any ? '<div class="btnrow"><button class="btn primary big" data-act="saveload">Confirm load</button></div>' : '<div class="note">Collect produce first, then come back to load.</div>';
  return h;
}
function vDeliver() {
  var d = by(S.data.deliveries, ui.draft.dn); if (!d) return '<p>Delivery not found.</p><button class="btn" data-act="home">Back</button>';
  var k = kit(d.kitchenId);
  var h = '<div class="btnrow"><button class="btn sm" data-act="home">Back</button></div><h2>Deliver at ' + esc(k.name) + '</h2><p class="small">Enter the kilos the kitchen accepted after weighing.</p>';
  CROPS.forEach(function (c) {
    var L = loadedKg(d, c.id); if (!L) return;
    h += '<div class="card"><div class="row"><b><span class="dot" style="background:' + c.c + '"></span>' + esc(c.name) + '</b><span class="pill">Loaded ' + L + ' kg</span></div><label for="dv-' + c.id + '">Kilos accepted</label><input id="dv-' + c.id + '" type="number" inputmode="decimal" min="0" step="any" value="' + L + '"><label for="dr-' + c.id + '">Reason if any rejected</label><select id="dr-' + c.id + '">' + REASONS.map(function (r) { return "<option>" + r + "</option>"; }).join("") + "</select></div>";
  });
  h += '<label for="d-recv">Received by (F4E kitchen staff name)</label><input id="d-recv" autocomplete="off">';
  h += photoField("d-photo", "Photo of offloaded produce or the signed note") + gpsLine();
  if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
  h += '<div class="btnrow"><button class="btn primary big" data-act="savedeliver">Confirm delivery</button></div>';
  return h;
}

/* ---------------- supplier admin ---------------- */
function kpiTiles(o, full) {
  var h = '<div class="kpis"><div class="kpi"><b>' + o.n + '</b><span>Deliveries completed</span></div><div class="kpi"><b>' + kg(o.accepted) + '</b><span>Accepted by kitchens</span></div><div class="kpi"><b>' + pct(o.ontime, o.n) + '</b><span>Delivered on the assigned day</span></div><div class="kpi"><b>' + pct(o.accepted, o.loaded) + '</b><span>Acceptance rate</span></div><div class="kpi"><b>' + pct(o.farmKg, o.loaded) + '</b><span>Kilos traced to a farm or group</span></div><div class="kpi"><b>' + o.openRecalls + "</b><span>Open recalls</span></div>";
  if (full) h += '<div class="kpi"><b>' + S.data.sources.length + '</b><span>Registered sources</span></div><div class="kpi"><b>' + S.data.assignments.filter(function (a) { return a.status !== "delivered"; }).length + "</b><span>Deliveries pending</span></div>";
  return h + "</div>";
}
function tracePicker(masked) {
  var t = ui.trace || (ui.trace = { k: (S.data.kitchens[0] || {}).id || "", d: "", c: "" });
  var ds = S.data.deliveries.filter(function (d) { return d.kitchenId === t.k; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  if (!by(ds, t.d)) t.d = ds.length ? ds[0].id : "";
  var h = '<label for="t-k">Kitchen</label><select id="t-k" data-change="tk">' + S.data.kitchens.map(function (k) { return '<option value="' + esc(k.id) + '"' + (k.id === t.k ? " selected" : "") + ">" + esc(k.name) + "</option>"; }).join("") + "</select>";
  h += '<label for="t-d">Delivery</label><select id="t-d" data-change="td">' + (ds.map(function (d) { return '<option value="' + esc(d.id) + '"' + (d.id === t.d ? " selected" : "") + ">" + nice(d.date) + " · " + esc(d.id) + "</option>"; }).join("") || "<option>No deliveries yet</option>") + "</select>";
  h += '<label for="t-c">Item</label><select id="t-c" data-change="tc"><option value="">All items</option>' + CROPS.map(function (c) { return '<option value="' + c.id + '"' + (c.id === t.c ? " selected" : "") + ">" + c.name + "</option>"; }).join("") + "</select>";
  var d = by(S.data.deliveries, t.d);
  if (d) h += '<div class="card"><p class="small">' + esc(kit(d.kitchenId).name) + " · " + nice(d.date) + "</p>" + sourceRows(d, masked, t.c) + (masked ? '<p class="small">Farmer names, phone numbers and exact locations open only for a logged recall or audit.</p>' : '<div class="btnrow"><button class="btn sm" data-act="opennote" data-id="' + esc(d.id) + '">Open delivery note</button></div>') + "</div>";
  return h;
}
function affected(r) {
  var out = [];
  S.data.deliveries.forEach(function (d) { var k = 0; (d.lines || []).forEach(function (l) { var lot = by(S.data.lots, l.lotId); if (!lot) return; if ((r.scope === "lot" && lot.id === r.ref) || (r.scope === "source" && lot.sourceId === r.ref)) k += num(l.kg); }); if (k > 0) out.push({ d: d, kg: k }); });
  return out;
}
function vRecall() {
  var rd = ui.rdraft;
  var h = '<h2>Start a recall</h2><div class="card"><label for="r-scope">Recall by</label><select id="r-scope" data-change="rscope"><option value="source"' + (rd.scope === "source" ? " selected" : "") + '>Source (every lot from one farm or trader)</option><option value="lot"' + (rd.scope === "lot" ? " selected" : "") + '>Single lot</option></select><label for="r-ref">' + (rd.scope === "source" ? "Source" : "Lot") + '</label><select id="r-ref">';
  if (rd.scope === "source") h += S.data.sources.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + "</option>"; }).join("");
  else h += S.data.lots.slice().sort(function (a, b) { return a.time < b.time ? 1 : -1; }).slice(0, 80).map(function (l) { return '<option value="' + esc(l.id) + '">' + esc(l.id) + " · " + esc(crop(l.crop).name) + " · " + esc(src(l.sourceId).name) + "</option>"; }).join("");
  h += '</select><label for="r-why">Reason</label><input id="r-why" placeholder="e.g. Suspected spray residue reported by kitchen" autocomplete="off">';
  if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
  h += '<div class="btnrow"><button class="btn primary" data-act="saverecall">Open recall</button></div></div><h2>Recall log</h2>';
  if (!S.data.recalls.length) h += '<p class="small">No recalls recorded.</p>';
  S.data.recalls.forEach(function (r) {
    var aff = affected(r), name = r.scope === "source" ? src(r.ref).name : "Lot " + r.ref;
    h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(r.id) + " · " + esc(name) + '</b><br><span class="small">Opened ' + esc(r.openedAt) + " · " + esc(r.reason) + '</span></div><span class="pill ' + (r.status === "Closed" ? "good" : "crit") + '">' + esc(r.status) + "</span></div>";
    h += '<div class="scroll"><table><tr><th>Kitchen</th><th>Date</th><th>Note</th><th class="n">Kg affected</th></tr>' + (aff.map(function (x) { return "<tr><td>" + esc(kit(x.d.kitchenId).name) + "</td><td>" + nice(x.d.date) + "</td><td>" + esc(x.d.id) + '</td><td class="n">' + Math.round(x.kg) + "</td></tr>"; }).join("") || '<tr><td colspan="4">Not delivered to any kitchen.</td></tr>') + "</table></div>";
    if ((r.actions || []).length) h += "<h3>Actions taken</h3>" + r.actions.map(function (a) { return '<p class="small">' + esc(a.t) + " · " + esc(a.what) + "</p>"; }).join("");
    if (r.status !== "Closed") h += '<label for="rn-' + esc(r.id) + '">Add a note (optional)</label><input id="rn-' + esc(r.id) + '" autocomplete="off" placeholder="e.g. 40 kg withdrawn from Kenol store"><div class="btnrow"><button class="btn sm" data-act="ract" data-id="' + esc(r.id) + '" data-what="Kitchens notified">Kitchens notified</button><button class="btn sm" data-act="ract" data-id="' + esc(r.id) + '" data-what="Stock withdrawn">Stock withdrawn</button><button class="btn sm" data-act="ract" data-id="' + esc(r.id) + '" data-what="Replacement delivered">Replacement delivered</button><button class="btn sm" data-act="ract" data-id="' + esc(r.id) + '" data-what="Closed">Close recall</button></div>';
    h += "</div>";
  });
  return h;
}
function vImpact(o, masked) {
  var h = '<h2>Impact</h2><div class="kpis"><div class="kpi"><b>' + o.farms + '</b><span>Smallholder farms supplying</span></div><div class="kpi"><b>' + o.groups + '</b><span>Farmer groups supplying</span></div><div class="kpi"><b>' + (o.gend ? pct(o.women, o.gend) : "n/a") + '</b><span>Farms led by women (where recorded)</span></div><div class="kpi"><b>' + Object.keys(o.county).length + '</b><span>Counties sourced from</span></div><div class="kpi"><b>' + Object.keys(o.kitchens).length + '</b><span>Kitchens supplied</span></div><div class="kpi"><b>' + (o.schools || "n/a") + "</b><span>Schools served by those kitchens</span></div></div>";
  h += '<div class="card"><h3 style="margin-top:0">Kilos by county of origin</h3>' + bars(o.county) + '</div><div class="card"><h3 style="margin-top:0">Kilos by item</h3>' + bars(o.crop, function (k) { return crop(k).name; }) + "</div>";
  h += '<p class="small">' + (masked ? "Totals only. No farmer names or phone numbers are shown in this view." : "Counts include only sources registered with consent. Gender is optional and shown only as a share.") + "</p>";
  return h;
}
function vAdmin() {
  if (ui.asF4E) return '<div class="note">You are previewing what F4E procurement sees. <button class="btn sm" data-act="exitf4e">Back to my dashboard</button></div>' + vF4E();
  if (ui.screen === "note") { var dn = by(S.data.deliveries, ui.noteId); return '<div class="btnrow"><button class="btn sm" data-act="home">Back</button></div>' + (dn ? noteCard(dn, false) : ""); }
  if (["collect", "newsource", "load", "deliver"].indexOf(ui.screen) >= 0) return vStaff();
  var o = stats(), h = tabsBar([["overview", "Overview"], ["assign", "Assign"], ["trace", "Trace"], ["recall", "Recall"], ["sources", "Sources"], ["impact", "Impact"], ["activity", "Activity"], ["field", "Field app"]], ui.tab, "tab");
  if (ui.tab === "overview") {
    h += '<h2>Supplier dashboard</h2>' + kpiTiles(o, true) + '<div class="btnrow"><button class="btn sm" data-act="asf4e">Preview the F4E view</button></div><h2>Recent deliveries</h2>';
    var ds = S.data.deliveries.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 10);
    if (!ds.length) h += '<p class="small">No deliveries yet. Assign a kitchen in the Assign tab to start.</p>';
    ds.forEach(function (d) { h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(kit(d.kitchenId).name) + '</b><br><span class="small">' + nice(d.date) + " · " + esc(d.id) + " · " + esc(stf(d.by).name) + "</span></div>" + (d.status === "delivered" ? '<span class="pill ' + (isLate(d) ? "crit" : "good") + '">' + (isLate(d) ? "Late" : "On time") + "</span>" : statusPill(d.status)) + '</div><div class="btnrow"><button class="btn sm" data-act="opennote" data-id="' + esc(d.id) + '">Open note and sources</button></div></div>'; });
  }
  if (ui.tab === "assign") {
    var people = S.data.staff.filter(function (s) { return (s.role === "staff" || s.role === "broker") && String(s.active).toLowerCase() !== "no"; });
    h += '<h2>Assign a delivery</h2><div class="card"><label for="a-k">Kitchen</label><select id="a-k">' + S.data.kitchens.map(function (k) { return '<option value="' + esc(k.id) + '">' + esc(k.name) + "</option>"; }).join("") + '</select><label for="a-d">Delivery date</label><input id="a-d" type="date" value="' + addDays(1) + '"><label for="a-s">Assign to</label><select id="a-s">' + people.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + " (" + roleLabel(s.role) + ")</option>"; }).join("") + "</select>";
    CROPS.forEach(function (c) { h += '<label for="a-q-' + c.id + '">' + c.name + ' (kg)</label><input id="a-q-' + c.id + '" type="number" inputmode="decimal" min="0" step="any" placeholder="0">'; });
    if (ui.err) h += '<p class="err">' + esc(ui.err) + "</p>";
    h += '<div class="btnrow"><button class="btn primary" data-act="saveasg">Assign</button></div></div>';
    var open = S.data.assignments.filter(function (a) { return a.status !== "delivered"; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    h += "<h2>Reassign a delivery</h2>";
    if (!open.length) h += '<p class="small">No open deliveries to reassign.</p>';
    else h += '<p class="small">If someone is not available, move their delivery to another person. If the truck is already loaded, the new person delivers it.</p>';
    open.forEach(function (a) {
      h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(kit(a.kitchenId).name) + '</b><br><span class="small">' + nice(a.date) + " · now with " + esc(stf(a.assignee).name) + "</span></div>" + statusPill(a.status) + "</div>";
      (a.history || []).forEach(function (x) { h += '<p class="small">' + esc(x.t) + ": moved from " + esc(stf(x.from).name) + " to " + esc(stf(x.to).name) + (x.reason ? " (" + esc(x.reason) + ")" : "") + "</p>"; });
      h += '<label for="rs-' + esc(a.id) + '">Move to</label><select id="rs-' + esc(a.id) + '">' + people.filter(function (s) { return s.id !== a.assignee; }).map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + " (" + roleLabel(s.role) + ")</option>"; }).join("") + '</select><label for="rr-' + esc(a.id) + '">Reason</label><input id="rr-' + esc(a.id) + '" autocomplete="off" placeholder="e.g. Brayo is sick today"><div class="btnrow"><button class="btn" data-act="reassign" data-id="' + esc(a.id) + '">Reassign</button></div></div>';
    });
    h += '<h2>All assignments</h2><div class="card scroll"><table><tr><th>Date</th><th>Kitchen</th><th>Assigned to</th><th class="n">Kg</th><th>Status</th></tr>';
    S.data.assignments.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (a) { var t = 0, q = qtyOf(a); for (var c in q) t += q[c]; h += "<tr><td>" + nice(a.date) + "</td><td>" + esc(kit(a.kitchenId).name) + "</td><td>" + esc(stf(a.assignee).name) + '</td><td class="n">' + t + "</td><td>" + statusPill(a.status) + "</td></tr>"; });
    h += "</table></div>";
  }
  if (ui.tab === "trace") h += "<h2>Trace a delivery</h2>" + tracePicker(false);
  if (ui.tab === "recall") h += vRecall();
  if (ui.tab === "sources") {
    h += '<h2>Source register</h2><div class="card scroll"><table><tr><th>Code</th><th>Name</th><th>Type</th><th>County, ward</th><th class="n">Kg</th><th>GPS</th></tr>';
    S.data.sources.forEach(function (s) { var t = 0; S.data.lots.forEach(function (l) { if (l.sourceId === s.id) t += num(l.kg); }); h += "<tr><td>" + esc(s.id) + "</td><td>" + esc(s.name) + '<br><span class="small">' + esc(s.phone) + "</span></td><td>" + typeLabel(s.type) + "</td><td>" + esc(s.county) + ", " + esc(s.ward) + '</td><td class="n">' + Math.round(t) + "</td><td>" + (s.lat ? '<a href="https://maps.google.com/?q=' + esc(s.lat) + "," + esc(s.lng) + '" target="_blank" rel="noopener">Map</a>' : "") + "</td></tr>"; });
    h += "</table></div>";
  }
  if (ui.tab === "impact") h += vImpact(o, false);
  if (ui.tab === "activity") h += '<h2>Who recorded what</h2><div class="card scroll"><table><tr><th>Time</th><th>Who</th><th>Action</th></tr>' + (S.data.log || []).map(function (l) { return "<tr><td>" + esc(l.time) + "</td><td>" + esc(l.who) + "</td><td>" + esc(l.action) + "</td></tr>"; }).join("") + "</table></div>";
  if (ui.tab === "field") { ui.screen = "home"; h += '<p class="small">Use the field screens yourself, for example when you collect or deliver.</p>' + vStaff(); }
  return h;
}

/* ---------------- F4E view ---------------- */
function vF4E() {
  var o = stats(), tabs = [["summary", "Summary"], ["trace", "Trace"], ["impact", "Impact"]];
  if (ui.asF4E && ui.pitch) tabs.push(["assign", "Assign suppliers"]);
  if (ui.ftab === "assign" && !(ui.asF4E && ui.pitch)) ui.ftab = "summary";
  var h = tabsBar(tabs, ui.ftab, "ftab");
  if (ui.ftab === "summary") {
    h += '<h2>F4E procurement summary</h2><p class="small">One supplier\'s deliveries. Farmer details are masked.</p>' + kpiTiles(o, false);
    h += '<h2>By kitchen</h2><div class="card scroll"><table><tr><th>Kitchen</th><th class="n">Deliveries</th><th class="n">On time</th><th class="n">Accepted</th></tr>';
    S.data.kitchens.forEach(function (k) {
      var n = 0, ot = 0, L = 0, A = 0;
      S.data.deliveries.forEach(function (d) { if (d.kitchenId !== k.id || d.status !== "delivered") return; n++; if (!isLate(d)) ot++; (d.lines || []).forEach(function (l) { L += num(l.kg); }); var acc = d.accepted || {}; for (var c in acc) A += num(acc[c]); });
      h += "<tr><td>" + esc(k.name) + '</td><td class="n">' + n + '</td><td class="n">' + pct(ot, n) + '</td><td class="n">' + pct(A, L) + "</td></tr>";
    });
    h += "</table></div>";
    var open = S.data.recalls.filter(function (r) { return r.status !== "Closed"; });
    if (open.length) { h += "<h2>Open recalls</h2>"; open.forEach(function (r) { var aff = affected(r), last = (r.actions || []).slice(-1)[0]; h += '<div class="card"><b>' + esc(r.id) + '</b><p class="small">' + esc(r.reason) + " · " + aff.length + " deliveries affected · last action: " + esc(last ? last.what : "none yet") + "</p></div>"; }); }
  }
  if (ui.ftab === "trace") h += "<h2>Trace a delivery</h2>" + tracePicker(true);
  if (ui.ftab === "impact") h += vImpact(o, true);
  if (ui.ftab === "assign") {
    h += '<h2>Assign suppliers to kitchens</h2><div class="note">Preview for discussion with F4E. Not part of the live pilot; nothing here is saved to the server.</div><div class="card preview"><label for="f-s">Supplier</label><select id="f-s"><option>Your company</option><option>Supplier B (example)</option><option>Supplier C (example)</option></select><label for="f-k">Kitchen</label><select id="f-k">' + S.data.kitchens.map(function (k) { return '<option value="' + esc(k.id) + '">' + esc(k.name) + "</option>"; }).join("") + '</select><label for="f-d">Delivery date</label><input id="f-d" type="date" value="' + addDays(2) + '"><label for="f-n">Order details</label><input id="f-n" placeholder="e.g. Tomato 450 kg, onion 300 kg" autocomplete="off"><div class="btnrow"><button class="btn primary" data-act="savef4e">Assign supplier</button></div></div><div class="card scroll"><table><tr><th>Date</th><th>Kitchen</th><th>Supplier</th><th>Order</th></tr>' + ui.f4eAssign.map(function (f) { return "<tr><td>" + nice(f.date) + "</td><td>" + esc(kit(f.kitchenId).name) + "</td><td>" + esc(f.supplier) + "</td><td>" + esc(f.note) + "</td></tr>"; }).join("") + "</table></div>";
  }
  return h;
}

/* ---------------- settings ---------------- */
function vSettings() {
  var h = '<div class="btnrow"><button class="btn sm" data-act="closeset">Back</button></div><h2>Settings</h2><div class="card"><p><b>' + esc(me().name) + "</b> · " + roleLabel(role()) + '</p><p class="small">Last synced: ' + esc(S.lastSync || "never") + " · Waiting to send: " + S.outbox.length + " record(s), " + S.outbox.filter(function (o) { var d = o.data || {}; return [d.photo, d.loadPhoto, d.recvPhoto].some(function (p) { return p && String(p).indexOf("data:") === 0; }); }).length + " with photos</p>";
  var errs = S.outbox.filter(function (o) { return o.error; });
  if (errs.length) h += '<p class="err">' + errs.length + " record(s) were refused by the server: " + esc(errs[0].error) + "</p>";
  h += '<div class="btnrow"><button class="btn" data-act="syncnow">Sync now</button><button class="btn" data-act="logout">Log out</button></div></div>';
  if (role() === "admin") h += '<div class="card"><div class="check"><input type="checkbox" id="s-pitch" data-change="pitch"' + (ui.pitch ? " checked" : "") + '><label for="s-pitch" style="margin:0;font-weight:500">Show the "Assign suppliers" preview inside the F4E preview (for pitching)</label></div></div>';
  h += '<p class="small">Lishatrace ' + esc(CFG.VERSION || "") + ". Records are saved on this phone first and sent when there is signal.</p>";
  return h;
}

/* ---------------- render ---------------- */
function syncBar() {
  var n = S.outbox.length, st, cls;
  if (S.syncing) { st = "Sending…"; cls = "wait"; }
  else if (!navigator.onLine) { st = "Offline" + (n ? " · " + n + " waiting" : ""); cls = "off"; }
  else if (n) { st = n + " waiting to send"; cls = "wait"; }
  else { st = "All synced"; cls = "ok"; }
  return '<div class="sync"><span class="st ' + cls + '">' + st + "</span>" + (S.syncErr ? '<span class="err" style="margin:0">' + esc(S.syncErr) + "</span>" : "") + "</div>";
}
function render() {
  var app = document.getElementById("app");
  if (!S.session) { app.innerHTML = vLogin(); return; }
  var h = '<div class="top"><div class="brand"><b>Lishatrace</b><span><span class="tag">' + esc(me().name) + '</span> <button class="btn sm" data-act="settings">Settings</button></span></div>' + syncBar() + "</div>";
  if (ui.settings) h += vSettings();
  else if (role() === "admin") h += vAdmin();
  else if (role() === "f4e") h += vF4E();
  else h += vStaff();
  // Keep what the user is typing when a background sync redraws the screen.
  var keep = {}; app.querySelectorAll("input:not([type=file]):not([type=checkbox]),select,textarea").forEach(function (i) { if (i.id) keep[i.id] = i.value; });
  var focus = document.activeElement && document.activeElement.id;
  app.innerHTML = h;
  Object.keys(keep).forEach(function (k) { var n = document.getElementById(k); if (n && !n.hasAttribute("data-change")) n.value = keep[k]; });
  if (focus) { var f = document.getElementById(focus); if (f) f.focus(); }
}
var FORM_SCREENS = ["collect", "newsource", "load", "deliver"];
function saveDraft() {
  if (FORM_SCREENS.indexOf(ui.screen) < 0) return;
  kvSet("draft", { screen: ui.screen, draft: ui.draft, t: Date.now(), who: me() ? me().id : "" }).catch(function () {});
}
function clearDraft() { kvDel("draft").catch(function () {}); }
function fresh() { document.getElementById("app").innerHTML = ""; render(); }
function go(screen) { ui.screen = screen; ui.err = ""; ui.photoErr = ""; ui.noPhotoOk = false; if (FORM_SCREENS.indexOf(screen) < 0) clearDraft(); document.getElementById("app").innerHTML = ""; render(); window.scrollTo(0, 0); }
function keepCollect() { if (document.getElementById("c-source")) { ui.draft.source = val("c-source"); ui.draft.kg = val("c-kg"); } }

/* ---------------- actions ---------------- */
var A = {
  login: function () {
    var name = val("l-name"), pin = val("l-pin");
    if (!name || !pin) { ui.err = "Enter your name and PIN."; return render(); }
    ui.err = ""; toast("Logging in…");
    api({ action: "login", name: name, pin: pin }).then(function (j) {
      S.session = { token: j.token, me: j.me };
      return kvSet("session", S.session).then(pullData);
    }).then(function () { ui.screen = "home"; render(); toast("Welcome, " + me().name); })
      .catch(function (e) { ui.err = navigator.onLine ? e.message : "No connection. The first login needs signal."; render(); });
  },
  logout: function () {
    if (S.outbox.length) { toast(S.outbox.length + " records not yet sent. Sync first."); return; }
    Promise.all([kvDel("session"), kvDel("server")]).then(function () { S.session = null; S.server = emptyData(); S.data = emptyData(); ui.settings = false; render(); });
  },
  syncnow: function () { sync(); },
  settings: function () { ui.settings = true; render(); },
  closeset: function () { ui.settings = false; render(); },
  tab: function (id) { ui.tab = id; ui.err = ""; ui.screen = "home"; render(); },
  ftab: function (id) { ui.ftab = id; render(); },
  asf4e: function () { ui.asF4E = true; ui.ftab = "summary"; render(); window.scrollTo(0, 0); },
  exitf4e: function () { ui.asF4E = false; render(); },
  home: function () { ui.draft = {}; go("home"); },
  collect: function () { if (ui.screen !== "newsource") ui.draft = {}; go("collect"); saveDraft(); startFix(); },
  newsource: function () { keepCollect(); go("newsource"); if (!ui.fix || ui.fix.state !== "ok") startFix(); },
  pickcrop: function (id) { keepCollect(); ui.draft.crop = id; saveDraft(); render(); },
  savesource: function () {
    var name = val("n-name"), county = val("n-county"), ward = val("n-ward"), type = val("n-type");
    if (!name || !county || !ward) { ui.err = "Enter the name, county and ward."; return render(); }
    if (!document.getElementById("n-consent").checked) { ui.err = "Explain and ask for agreement, then tick the box."; return render(); }
    var f = ui.fix && ui.fix.state === "ok" ? ui.fix : {};
    var id = uid(type === "market" ? "M" : "F", true);
    queue("source", { id: id, name: name, phone: val("n-phone"), type: type, gender: type === "farm" ? val("n-gender") : "", county: county, ward: ward, lat: f.lat || "", lng: f.lng || "", consent: "yes" }).then(function () {
      ui.draft.source = id; toast("Saved on this phone"); go("collect");
    });
  },
  savelot: function () {
    keepCollect(); var d = ui.draft, k = num(d.kg);
    if (!d.source) { ui.err = "Choose the farm or market."; return render(); }
    if (!d.crop) { ui.err = "Tap the item you collected."; return render(); }
    if (!(k > 0)) { ui.err = "Enter the kilos."; return render(); }
    if (!ui.draft.photo && !ui.noPhotoOk) { ui.noPhotoOk = true; ui.err = "No photo yet. Take one, or tap the button again to save without a photo."; return render(); }
    var btn = document.querySelector('[data-act="savelot"]'); if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    waitFix().then(function (f) {
      f = f || {};
      var id = uid("L");
      return queue("lot", { id: id, sourceId: d.source, crop: d.crop, kg: k, date: today(), time: stamp(), lat: f.lat || "", lng: f.lng || "", acc: f.acc || "", photo: d.photo || "" }).then(function () {
        ui.draft = { source: d.source }; ui.err = ""; ui.noPhotoOk = false; saveDraft(); toast("Lot " + id + " saved" + (d.photo ? " with photo" : "")); fresh(); startFix();
      });
    });
  },
  load: function (id) { ui.draft = { asg: id }; go("load"); saveDraft(); startFix(); },
  saveload: function () {
    var a = by(S.data.assignments, ui.draft.asg), lines = [], bad = "";
    document.querySelectorAll("input[data-lot]").forEach(function (inp) { var v = num(inp.value), lot = by(S.data.lots, inp.getAttribute("data-lot")); if (v > lotLeft(lot) + 0.001) bad = "Lot " + lot.id + " has only " + lotLeft(lot) + " kg left."; if (v > 0) lines.push({ lotId: lot.id, kg: v }); });
    if (bad) { ui.err = bad; return render(); }
    if (!lines.length) { ui.err = "Enter kilos for at least one lot."; return render(); }
    if (!ui.draft.photo && !ui.noPhotoOk) { ui.noPhotoOk = true; ui.err = "No photo yet. Take one, or tap the button again to save without a photo."; return render(); }
    var f = ui.fix && ui.fix.state === "ok" ? ui.fix : {};
    var id = uid("DN");
    queue("load", { id: id, assignmentId: a.id, kitchenId: a.kitchenId, date: a.date, lines: lines, loadTime: stamp(), loadLat: f.lat || "", loadLng: f.lng || "", loadPhoto: ui.draft.photo || "" }).then(function () {
      toast("Loaded. Delivery " + id); ui.draft = {}; go("home");
    });
  },
  deliver: function (id) { ui.draft = { dn: id }; go("deliver"); saveDraft(); startFix(); },
  savedeliver: function () {
    var d = by(S.data.deliveries, ui.draft.dn), acc = {}, rej = {}, bad = "", recv = val("d-recv");
    CROPS.forEach(function (c) { var L = loadedKg(d, c.id); if (!L) return; var a = num(val("dv-" + c.id)); if (a > L + 0.001) bad = "Accepted " + c.name + " cannot be more than the " + L + " kg loaded."; acc[c.id] = a; if (a < L) { var r = val("dr-" + c.id); if (r === "None") bad = bad || "Choose a reason for the rejected " + c.name + "."; rej[c.id] = { kg: Math.round((L - a) * 10) / 10, reason: r }; } });
    if (!recv) bad = bad || "Enter the name of the kitchen staff who received.";
    if (bad) { ui.err = bad; return render(); }
    if (!ui.draft.photo && !ui.noPhotoOk) { ui.noPhotoOk = true; ui.err = "No photo yet. Take one, or tap the button again to save without a photo."; return render(); }
    var btn = document.querySelector('[data-act="savedeliver"]'); if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    waitFix().then(function (f) {
      f = f || {};
      return queue("deliver", { id: d.id, assignmentId: d.assignmentId, receiver: recv, recvTime: stamp(), recvLat: f.lat || "", recvLng: f.lng || "", accepted: acc, rejected: rej, recvPhoto: ui.draft.photo || "" });
    }).then(function () { toast("Delivery confirmed"); ui.draft = {}; ui.noteId = d.id; go("note"); });
  },
  takephoto: function (id) { keepCollect(); saveDraft(); var inp = document.getElementById(id); if (inp) { inp.value = ""; inp.click(); } },
  rmphoto: function () { keepCollect(); ui.draft.photo = ""; saveDraft(); render(); },
  opennote: function (id) { ui.noteId = id; go("note"); },
  sharenote: function (id) {
    var t = noteText(by(S.data.deliveries, id));
    if (navigator.share) { navigator.share({ title: "Delivery note " + id, text: t }).catch(function () {}); return; }
    var p = document.getElementById("notetext"); p.textContent = t; p.hidden = false;
    try { navigator.clipboard.writeText(t).then(function () { toast("Copied. Paste into WhatsApp."); }); } catch (e) { toast("Select the text below and copy it."); }
  },
  saveasg: function () {
    var q = {}, t = 0; CROPS.forEach(function (c) { var v = num(val("a-q-" + c.id)); if (v > 0) { q[c.id] = v; t += v; } });
    if (!val("a-d")) { ui.err = "Choose the delivery date."; return render(); }
    if (!val("a-s")) { ui.err = "Add staff or brokers in the Staff tab of the sheet first."; return render(); }
    if (!t) { ui.err = "Enter kilos for at least one item."; return render(); }
    var rec = { id: uid("A"), kitchenId: val("a-k"), date: val("a-d"), assignee: val("a-s"), status: "assigned", deliveryId: "" };
    CROPS.forEach(function (c) { rec[c.id] = q[c.id] || ""; });
    queue("assign", rec).then(function () { ui.err = ""; toast("Assigned to " + stf(rec.assignee).name); fresh(); });
  },
  reassign: function (id) {
    var a = by(S.data.assignments, id), to = val("rs-" + id), why = val("rr-" + id);
    if (!a) return;
    if (!to) { ui.err = "There is nobody else to move this delivery to."; return render(); }
    if (!why) { toast("Add a short reason first."); var f = document.getElementById("rr-" + id); if (f) f.focus(); return; }
    var from = stf(a.assignee).name;
    queue("reassign", { id: id, to: to, reason: why, t: stamp() }).then(function () { toast("Moved from " + from + " to " + stf(to).name); fresh(); });
  },
  saverecall: function () {
    var why = val("r-why"), ref = val("r-ref");
    if (!why) { ui.err = "Enter the reason for the recall."; return render(); }
    if (!ref) { ui.err = "Choose what is being recalled."; return render(); }
    queue("recall", { id: uid("RC"), scope: ui.rdraft.scope, ref: ref, reason: why, openedAt: stamp() }).then(function () { ui.err = ""; toast("Recall opened"); fresh(); });
  },
  ract: function (id, el) {
    var what = el.getAttribute("data-what"), n = val("rn-" + id);
    var tasks = [];
    if (what === "Closed" && n) tasks.push(queue("recallAction", { recallId: id, t: stamp(), what: "Note: " + n }));
    Promise.all(tasks).then(function () {
      return queue("recallAction", { recallId: id, t: stamp(), what: what === "Closed" ? "Closed" : what + (n ? ": " + n : "") });
    }).then(fresh);
  },
  savef4e: function () { ui.f4eAssign.unshift({ supplier: val("f-s"), kitchenId: val("f-k"), date: val("f-d"), note: val("f-n") || "Fresh produce" }); toast("Supplier assigned (preview only)"); render(); }
};

document.addEventListener("click", function (e) {
  var el = e.target.closest("[data-act]"); if (!el || el.disabled) return;
  var f = A[el.getAttribute("data-act")]; if (f) { e.preventDefault(); f(el.getAttribute("data-id"), el); }
});
document.addEventListener("keydown", function (e) { if (e.key === "Enter" && !S.session && (e.target.id === "l-pin" || e.target.id === "l-name")) A.login(); });
document.addEventListener("change", function (e) {
  var el = e.target, c = el.getAttribute && el.getAttribute("data-change");
  if (c === "tk") { ui.trace.k = el.value; ui.trace.d = ""; render(); }
  else if (c === "td") { ui.trace.d = el.value; render(); }
  else if (c === "tc") { ui.trace.c = el.value; render(); }
  else if (c === "rscope") { ui.rdraft.scope = el.value; render(); }
  else if (c === "pitch") { ui.pitch = el.checked; }
  else if (el.getAttribute && el.getAttribute("data-photo") && el.files && el.files[0]) {
    keepCollect();
    ui.photoBusy = true; ui.photoErr = ""; render();
    compress(el.files[0]).then(function (p) {
      ui.photoBusy = false; ui.draft.photo = p; ui.noPhotoOk = false; saveDraft(); render(); toast("Photo attached");
    }, function (err) {
      ui.photoBusy = false; ui.photoErr = "Could not read that photo (" + ((err && err.message) || "unknown error") + "). Tap Take photo to try again."; render();
    });
  }
});
window.addEventListener("online", function () { sync(); });
window.addEventListener("offline", render);
document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible" && S.session) sync(); });

/* ---------------- start ---------------- */
function boot() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  Promise.all([kvGet("session"), kvGet("server"), kvGet("lastSync"), obAll()]).then(function (r) {
    S.session = r[0] || null; S.server = r[1] || emptyData(); S.lastSync = r[2] || ""; S.outbox = (r[3] || []).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    rebuild();
    return kvGet("draft").then(function (dr) {
      if (S.session && dr && dr.who === S.session.me.id && Date.now() - dr.t < 3 * 3600000 && FORM_SCREENS.indexOf(dr.screen) >= 0) {
        ui.screen = dr.screen; ui.draft = dr.draft || {};
        if (dr.screen === "collect" || dr.screen === "deliver" || dr.screen === "newsource") startFix();
        render(); toast(ui.draft.photo ? "Your unsaved record and photo are back" : "Your unsaved record is back");
      } else render();
      if (S.session) sync();
    });
  }).catch(function (e) {
    if (window.console) console.error("Lishatrace start failed", e);
    document.getElementById("app").innerHTML = '<p style="padding:24px">This browser cannot store data. Open Lishatrace in Chrome.</p>';
  });
}
boot();
})();

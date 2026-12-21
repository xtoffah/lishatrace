/* Lishatrace pilot app. Offline first: every record is saved on the phone,
   queued, and sent to the Sheet backend when there is signal. */
(function () {
"use strict";
var CFG = window.LISHA_CONFIG || {};
var CROPS = [
  { id: "tomato", name: "Tomato", c: "#c8402f" },
  { id: "onion", name: "Onion", c: "#9a5a8c" },
  { id: "cabbage", name: "Cabbage", c: "#6f9e4c" },
  { id: "carrot", name: "Carrot", c: "#e0852b" },
  { id: "sukuma", name: "Sukuma wiki", c: "#2f7d4f" }
];
var REASONS = ["Rot", "Damage", "Wrong size", "Pests", "Wet"];
var MY_COUNTIES = ["Kirinyaga", "Murang'a", "Embu", "Narok"];
var COUNTIES = ["Baringo", "Bomet", "Bungoma", "Busia", "Elgeyo-Marakwet", "Embu", "Garissa", "Homa Bay", "Isiolo", "Kajiado", "Kakamega", "Kericho", "Kiambu", "Kilifi", "Kirinyaga", "Kisii", "Kisumu", "Kitui", "Kwale", "Laikipia", "Lamu", "Machakos", "Makueni", "Mandera", "Marsabit", "Meru", "Migori", "Mombasa", "Murang'a", "Nairobi", "Nakuru", "Nandi", "Narok", "Nyamira", "Nyandarua", "Nyeri", "Samburu", "Siaya", "Taita-Taveta", "Tana River", "Tharaka-Nithi", "Trans Nzoia", "Turkana", "Uasin Gishu", "Vihiga", "Wajir", "West Pokot"];
var CONSENT_TEXT = "Agrees that their name, phone and farm location are recorded so the produce can be traced to the kitchens it feeds.";
var FORM_SCREENS = ["collect", "newsource", "load", "deliver"];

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
function emptyData() { return { vendors: [], staff: [], kitchens: [], sources: [], assignments: [], lots: [], deliveries: [], recalls: [], log: [] }; }
var S = { session: null, server: emptyData(), data: emptyData(), outbox: [], lastSync: "", syncing: false, syncErr: "", needLogin: false, retryMs: 0, prefs: { receivers: {} } };
var ui = { screen: "home", tab: "home", more: "", ftab: "overview", fv: "", fp: "30", kOpen: null, showPin: false, draft: {}, err: "", done: null, sheet: null, trace: null, rdraft: { scope: "source" }, asF4E: false, pitch: false, f4eAssign: [] };

/* ---------------- helpers ---------------- */
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1, 2) + "-" + pad(d.getDate(), 2); }
function today() { return iso(new Date()); }
function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return iso(d); }
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function nice(ds) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ds || ""));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return esc(ds);
  return Number(m[3]) + " " + MONTHS[Number(m[2]) - 1];
}
function niceTime(st) { var m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(String(st || "")); return m ? nice(m[1]) + ", " + m[2] : esc(st); }
function stamp() { var d = new Date(); return iso(d) + " " + pad(d.getHours(), 2) + ":" + pad(d.getMinutes(), 2); }
function num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }
function kg(n) { return Math.round(n).toLocaleString("en-KE") + " kg"; }
function pct(a, b) { return b > 0 ? Math.round(100 * a / b) + "%" : "n/a"; }
function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
function crop(id) { for (var i = 0; i < CROPS.length; i++) if (CROPS[i].id === id) return CROPS[i]; return { id: id, name: String(id), c: "#888" }; }
function by(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
function src(id) { return by(S.data.sources, id) || { id: id, name: String(id || "Unknown source"), type: "farm", county: "", ward: "" }; }
function liveKitchens() { return S.data.kitchens.filter(function (k) { return k.active !== "no"; }); }
function kit(id) { return by(S.data.kitchens, id) || { id: id, name: "Kitchen " + id, schools: "" }; }
function stf(id) { var s = by(S.data.staff, id); return s || { id: id, name: id === (S.session && S.session.me.id) ? S.session.me.name : (id || ""), role: "" }; }
function me() { return S.session ? S.session.me : null; }
function role() { return me() ? me().role : ""; }
function typeLabel(t) { return t === "farm" ? "Farm" : t === "group" ? "Farmer group" : "Market trader"; }
function roleLabel(r) { return r === "broker" ? "Broker" : r === "admin" ? "Supplier admin" : r === "f4e" ? "F4E" : r === "kitchen" ? "Kitchen" : "Staff"; }
function vendorName(id) { var v = by(S.data.vendors || [], id); return v ? v.name : (me() && me().vendorId === id && me().vendorName) || "Supplier"; }
function rnd(n) { var a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", s = ""; var buf = new Uint32Array(n); (window.crypto || window.msCrypto).getRandomValues(buf); for (var i = 0; i < n; i++) s += a.charAt(buf[i] % a.length); return s; }
function uid(prefix) { var d = new Date(); return prefix + "-" + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) + "-" + rnd(5); }
function toast(msg) { var t = document.getElementById("toast"); if (!t) return; t.textContent = msg; t.className = "on"; clearTimeout(toast.h); toast.h = setTimeout(function () { t.className = ""; }, 3000); }
function val(id) { var e = document.getElementById(id); return e ? String(e.value).trim() : ""; }
function isForm() { return FORM_SCREENS.indexOf(ui.screen) >= 0 && !ui.settings; }

/* Photos: only our own JPEG data, or an https link from the server, are ever drawn. */
var DATA_JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/;
function photoKind(p) { p = String(p || ""); if (!p) return "none"; if (DATA_JPEG.test(p)) return "data"; if (/^https:\/\/[^\s"'<>]+$/.test(p)) return "link"; return "none"; }
function photoState(p) {
  var k = photoKind(p);
  if (k === "data") return '<span class="tag wait">Photo waiting to send</span>';
  if (k === "link") return '<a class="linkbtn" href="' + esc(p) + '" target="_blank" rel="noopener">View photo</a>';
  return '<span class="tag warn">No photo</span>';
}
function thumb(p, alt) { return photoKind(p) === "data" ? '<img class="thumb" alt="' + esc(alt) + '" src="' + p + '">' : ""; }

/* ---------------- derived figures ---------------- */
function lotUsed(lotId) { var u = 0; S.data.deliveries.forEach(function (d) { (d.lines || []).forEach(function (l) { if (l.lotId === lotId) u += num(l.kg); }); }); return u; }
function lotLeft(lot) { return Math.round((num(lot.kg) - lotUsed(lot.id)) * 10) / 10; }
function loadedKg(d, c) { var t = 0; (d.lines || []).forEach(function (l) { var lot = by(S.data.lots, l.lotId); if (lot && lot.crop === c) t += num(l.kg); }); return Math.round(t * 10) / 10; }
function linesByCrop(d) { var m = {}; (d.lines || []).forEach(function (l) { var lot = by(S.data.lots, l.lotId); if (!lot) return; (m[lot.crop] = m[lot.crop] || []).push({ lot: lot, kg: num(l.kg) }); }); return m; }
function recvDate(d) { return d.recvTime ? String(d.recvTime).slice(0, 10) : ""; }
function isLate(d) { var a = by(S.data.assignments, d.assignmentId); return !!(a && recvDate(d) && recvDate(d) > a.date); }
function qtyOf(a) { var q = {}; CROPS.forEach(function (c) { if (num(a[c.id]) > 0) q[c.id] = num(a[c.id]); }); return q; }
function isRecalled(lot) {
  var r = S.data.recalled;
  if (r) return r.lots.indexOf(lot.id) >= 0 || r.sources.indexOf(lot.sourceId) >= 0;
  return S.data.recalls.some(function (x) { return x.status !== "Closed" && ((x.scope === "lot" && x.ref === lot.id) || (x.scope === "source" && x.ref === lot.sourceId)); });
}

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
  if (S.data.f4eStats) { women = S.data.f4eStats.women; gend = S.data.f4eStats.gend; }
  o.farms = farms; o.groups = groups; o.markets = markets; o.women = women; o.gend = gend;
  o.schools = 0; o.population = 0; Object.keys(o.kitchens).forEach(function (k) { o.schools += num(kit(k).schools); o.population += num(kit(k).population); });
  o.openRecalls = S.data.recalls.filter(function (r) { return r.status !== "Closed"; }).length;
  return o;
}

/* ---------------- server ---------------- */
function api(body) {
  if (!CFG.API_URL) return Promise.reject(new Error("The app is not connected to its data sheet yet."));
  var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 60000);
  return fetch(CFG.API_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined, redirect: "follow" })
    .then(function (r) { return r.json().catch(function () { throw new Error("The server gave an unexpected answer. Try again in a minute."); }); },
          function () { throw new Error("Could not reach Lishatrace. Check your signal or data bundle, then try again."); })
    .then(function (j) { clearTimeout(timer); if (!j.ok) throw new Error(j.error || "Server error"); return j; },
          function (e) { clearTimeout(timer); throw e; });
}

/* Apply a queued record to the local copy, so the phone shows it before it syncs. */
function applyLocal(op) {
  if (op.refused) return;
  var d = JSON.parse(JSON.stringify(op.data)), D = S.data, m = op.by;
  if (op.type === "source") { if (!by(D.sources, d.id)) { d.createdBy = m; D.sources.push(d); } }
  else if (op.type === "lot") { if (!by(D.lots, d.id)) { d.by = m; D.lots.push(d); } }
  else if (op.type === "load") {
    if (!by(D.deliveries, d.id)) { d.by = m; d.status = "loaded"; D.deliveries.push(d); }
    var a = by(D.assignments, d.assignmentId); if (a) { a.status = "loaded"; a.deliveryId = d.id; }
  } else if (op.type === "deliver") {
    var dv = by(D.deliveries, d.id);
    if (dv) { dv.status = "delivered"; dv.deliveredBy = m; dv.receiver = d.receiver; dv.recvTime = d.recvTime; dv.accepted = d.accepted; dv.rejected = d.rejected; dv.recvPhoto = d.recvPhoto; }
    var a2 = by(D.assignments, d.assignmentId); if (a2) a2.status = "delivered";
  } else if (op.type === "assign") { var ex = by(D.assignments, d.id); if (ex) Object.assign(ex, d); else { d.status = "assigned"; D.assignments.push(d); } }
  else if (op.type === "reassign") { var ra = by(D.assignments, d.id); if (ra && ra.status !== "delivered") { ra.history = ra.history || []; if (!ra.history.some(function (h) { return h.opId === op.opId; })) ra.history.push({ opId: op.opId, t: d.t, from: ra.assignee, to: d.to, reason: d.reason, by: m }); ra.assignee = d.to; } }
  else if (op.type === "recall") { if (!by(D.recalls, d.id)) { d.status = "Open"; d.actions = []; d.openedAt = d.openedAt || stamp(); D.recalls.unshift(d); } }
  else if (op.type === "kconfirm") { var kd = by(D.deliveries, d.id); if (kd && !kd.kStatus) { kd.kAccepted = d.accepted; kd.kNote = d.note; kd.kAt = d.t; kd.kStatus = d.differs ? "difference" : "confirmed"; } }
  else if (op.type === "recallAction") { var r = by(D.recalls, d.recallId); if (r && !(r.actions || []).some(function (x) { return x.opId === op.opId; })) { r.actions = r.actions || []; r.actions.push({ opId: op.opId, t: d.t, what: d.what }); if (d.what === "Closed") r.status = "Closed"; } }
}
function rebuild() { S.data = JSON.parse(JSON.stringify(S.server)); S.outbox.forEach(applyLocal); }
function pending() { return S.outbox.filter(function (o) { return !o.refused; }); }
function refused() { return S.outbox.filter(function (o) { return o.refused; }); }

function queue(type, data) {
  var op = { opId: uid("OP"), seq: Date.now() * 1000 + (queue.n = ((queue.n || 0) + 1) % 1000), type: type, data: data, by: me().id, createdAt: stamp() };
  S.outbox.push(op);
  applyLocal(op);
  return obPut(op).then(function () { S.retryMs = 0; setTimeout(sync, 50); return op; }, function () {
    S.outbox = S.outbox.filter(function (o) { return o.opId !== op.opId; }); rebuild();
    throw new Error("Not saved. This phone is out of space. Delete some photos or apps, then try again.");
  });
}

function pullData() {
  return api({ action: "data", token: S.session.token }).then(function (j) {
    S.server = j.data; S.session.me = j.me; rebuild();
    S.lastSync = stamp();
    return Promise.all([kvSet("server", S.server), kvSet("session", S.session), kvSet("lastSync", S.lastSync)]);
  });
}

var retryTimer = null;
function scheduleRetry() {
  clearTimeout(retryTimer);
  if (!S.session || S.needLogin || !pending().length) return;
  S.retryMs = Math.min(S.retryMs ? S.retryMs * 2 : 20000, 300000);
  retryTimer = setTimeout(function () { if (document.visibilityState !== "hidden") sync(); else scheduleRetry(); }, S.retryMs);
}

function sync() {
  if (!S.session || S.syncing || S.needLogin) return Promise.resolve();
  if (navigator.onLine === false) { softRender(); scheduleRetry(); return Promise.resolve(); }
  S.syncing = true; S.syncErr = ""; softRender();
  var batch = pending().slice().sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
  function batches() {
    var out = [], cur = [], size = 0;
    batch.forEach(function (op) { var s = JSON.stringify(op).length; if (cur.length && (cur.length >= 8 || size + s > 1500000)) { out.push(cur); cur = []; size = 0; } cur.push(op); size += s; });
    if (cur.length) out.push(cur);
    return out;
  }
  var chain = Promise.resolve();
  batches().forEach(function (b) {
    chain = chain.then(function () {
      return api({ action: "submit", token: S.session.token, ops: b.map(function (o) { return { opId: o.opId, type: o.type, data: o.data }; }) }).then(function (j) {
        var done = j.done || [], saves = [];
        (j.errors || []).forEach(function (e) {
          var o = S.outbox.filter(function (x) { return x.opId === e.opId; })[0];
          if (!o) return;
          o.error = e.error;
          if (!e.retry) { o.refused = true; saves.push(obPut(o)); }
        });
        S.outbox = S.outbox.filter(function (o) { return done.indexOf(o.opId) < 0; });
        return Promise.all(done.map(obDel).concat(saves));
      });
    });
  });
  return chain.then(pullData).then(function () { S.retryMs = 0; }).catch(function (e) {
    if (/log in again/i.test(e.message)) { S.needLogin = true; S.syncErr = ""; }
    else S.syncErr = "Could not reach the server. Trying again shortly.";
  }).then(function () {
    S.syncing = false;
    if (pending().some(function (o) { return batch.indexOf(o) < 0; })) setTimeout(sync, 100);
    else scheduleRetry();
    softRender();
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
  if (f.state === "ok") return '<span class="dotok"></span>Location captured' + (f.acc > 100 ? " (rough, within " + f.acc + " m)" : "");
  if (f.state === "wait") return "Finding location…";
  return '<span class="flag">No location. Turn on Location in your phone settings. You can still save.</span> <button class="linkbtn" data-act="retryfix">Try again</button>';
}
function showFix() { var el = document.getElementById("gpsline"); if (el) el.innerHTML = fixText(); }
function gpsLine() { return '<p class="small gps" id="gpsline" role="status">' + fixText() + "</p>"; }
function waitFix() {
  if (!ui.fixP || (ui.fix && ui.fix.state !== "wait")) return Promise.resolve(ui.fix && ui.fix.state === "ok" ? ui.fix : null);
  return Promise.race([ui.fixP, new Promise(function (r) { setTimeout(function () { r(null); }, 10000); })]);
}
function compress(file) {
  if (window.createImageBitmap) {
    var opts = { resizeWidth: 800, resizeQuality: "medium" };
    return createImageBitmap(file).then(function (probe) {
      var w = probe.width, h = probe.height; if (probe.close) probe.close();
      var k = Math.min(1, 800 / Math.max(w, h));
      return createImageBitmap(file, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: "medium" });
    }).then(function (bmp) {
      var cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
      cv.getContext("2d").drawImage(bmp, 0, 0);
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
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      var k = Math.min(1, 800 / Math.max(img.width, img.height));
      var cv = document.createElement("canvas"); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      res(cv.toDataURL("image/jpeg", 0.6));
    };
    img.onerror = function () { URL.revokeObjectURL(url); rej(new Error("That file is not a photo")); };
    img.src = url;
  });
}

/* ---------------- unfinished records survive a reload ---------------- */
var draftTimer = null;
function captureFields() {
  if (!isForm()) return;
  var f = {};
  document.querySelectorAll("#app input, #app select, #app textarea").forEach(function (i) {
    if (!i.id || i.type === "file" || i.getAttribute("data-change")) return;
    f[i.id] = i.type === "checkbox" ? (i.checked ? "1" : "") : i.value;
  });
  ui.draft.f = Object.assign({}, ui.draft.f, f);
}
/* Has the person entered anything on this form that would be lost by leaving? */
function isDirty() {
  if (!isForm()) return false;
  if (ui.draft.photo || (ui.screen === "collect" && ui.draft.crop)) return true;
  return Array.prototype.some.call(document.querySelectorAll("main input:not([type=file]), main select"), function (i) {
    if (i.id === "c-source") return false;
    if (i.tagName === "SELECT") return i.selectedIndex > 0;
    return i.type === "checkbox" ? i.checked : i.value !== i.defaultValue;
  });
}
function saveDraft() {
  if (!isForm()) return;
  kvSet("draft", { screen: ui.screen, draft: ui.draft, t: Date.now(), who: me() ? me().id : "" }).catch(function () {});
}
function saveDraftSoon() { clearTimeout(draftTimer); draftTimer = setTimeout(function () { captureFields(); saveDraft(); }, 400); }
function clearDraft() { clearTimeout(draftTimer); kvDel("draft").catch(function () {}); }
function applyFields() {
  var f = ui.draft.f || {};
  Object.keys(f).forEach(function (id) {
    var el = document.getElementById(id); if (!el) return;
    if (el.type === "checkbox") el.checked = f[id] === "1"; else el.value = f[id];
  });
}

/* ---------------- shared pieces ---------------- */
function cropDot(c) { return '<span class="dot" style="background:' + c.c + '"></span>'; }
function qtyChips(q) { return '<div class="chips">' + CROPS.filter(function (c) { return q[c.id] > 0; }).map(function (c) { return '<span class="chip">' + cropDot(c) + esc(c.name) + " " + q[c.id] + " kg</span>"; }).join("") + "</div>"; }
function statusPill(s) { return '<span class="pill ' + (s === "delivered" ? "good" : s === "loaded" ? "warn" : "") + '">' + (s === "loaded" ? "On the way" : s === "delivered" ? "Delivered" : "To do") + "</span>"; }
function errLine() { return ui.err ? '<p class="err" id="err" role="alert">' + esc(ui.err) + "</p>" : ""; }
/* Show what went wrong next to the field it is about, and take the person there. */
function fail(msg, id) { ui.err = msg; ui.errAt = id || ""; render(); var f = id && document.getElementById(id); if (!f) return; var t = f.matches("input,select,textarea") ? f : f.querySelector("button"); if (t) t.focus({ preventScroll: true }); f.scrollIntoView({ block: "center" }); }
function placeErr() {
  var p = document.getElementById("err"), f = ui.err && ui.errAt && document.getElementById(ui.errAt); if (!p || !f) return;
  (f.closest(".pinrow,.consent") || f).insertAdjacentElement("afterend", p);
  f.setAttribute("aria-invalid", "true"); f.setAttribute("aria-describedby", "err");
}
function clearErr() { ui.err = ""; ui.errAt = ""; var p = document.getElementById("err"); if (p) p.remove(); document.querySelectorAll("[aria-invalid]").forEach(function (f) { f.removeAttribute("aria-invalid"); f.removeAttribute("aria-describedby"); }); }
function backBtn(act) { return '<div class="backrow"><button class="btn ghost" data-act="' + (act || "home") + '">‹ Back</button></div>'; }
function idLine(id) { return '<span class="idl">' + esc(id) + "</span>"; }
function photoField(id, label) {
  var p = ui.draft.photo, h = '<p class="lbl" id="' + id + '-l">' + esc(label) + '</p><input type="file" id="' + id + '" accept="image/*" capture="environment" data-photo="1" class="hiddenfile" tabindex="-1" aria-hidden="true">';
  if (ui.photoBusy) h += '<div class="photobox" role="status"><b>Preparing photo…</b></div>';
  else if (photoKind(p) === "data") h += '<div class="photobox ok"><img class="thumb" alt="Photo attached" src="' + p + '"><div class="grow"><b><span class="dotok"></span>Photo attached</b><p class="small">Saved with this record. It uploads when the record syncs.</p><div class="btnrow"><button class="btn" data-act="takephoto" data-id="' + id + '">Retake</button><button class="btn" data-act="rmphoto">Remove</button></div></div></div>';
  else h += '<button class="btn big photo" data-act="takephoto" data-id="' + id + '" aria-describedby="' + id + '-l"><span class="cam" aria-hidden="true"></span><span class="bl2">Take photo</span></button>';
  if (ui.photoErr) h += '<p class="err" role="alert">' + esc(ui.photoErr) + "</p>";
  return h;
}
function saveButtons(act, label) {
  if (photoKind(ui.draft.photo) === "data") return '<div class="actions"><button class="btn primary big" data-act="' + act + '">' + label + "</button></div>";
  return '<div class="actions"><p class="small center">A photo is the proof of what you handled.</p><button class="btn big" data-act="' + act + '" data-nophoto="1">' + label + " without photo</button></div>";
}
function sourceRows(d, masked, onlyCrop) {
  var m = linesByCrop(d), h = "";
  CROPS.forEach(function (c) {
    if (!m[c.id] || (onlyCrop && onlyCrop !== c.id)) return;
    h += '<div class="group"><div class="ghead">' + cropDot(c) + esc(c.name) + '<span class="right">' + kg(loadedKg(d, c.id)) + "</span></div>";
    m[c.id].forEach(function (x) {
      var s = src(x.lot.sourceId);
      h += '<div class="item"><div class="grow"><b>' + esc(masked ? s.id : s.name) + "</b>" + '<div class="small">' + typeLabel(s.type) + (s.type === "market" ? " · farm not known" : "") + (s.county ? " · " + esc(s.county) : "") + (s.ward ? ", " + esc(s.ward) : "") + "</div>";
      if (!masked) h += '<div class="small">' + idLine(x.lot.id) + (x.lot.time ? " · " + niceTime(x.lot.time) : "") + (x.lot.time && !x.lot.lat ? ' · <span class="flag">no GPS</span>' : "") + "</div><div>" + thumb(x.lot.photo, "Photo at source") + photoState(x.lot.photo) + "</div>";
      h += '</div><div class="kgv">' + kg(x.kg) + "</div></div>";
    });
    h += "</div>";
  });
  return h || '<p class="small">No collections recorded for this selection.</p>';
}
function whoLine(d, a) {
  var dl = d.deliveredBy || (d.status === "delivered" ? d.by : "");
  var h = "Loaded by " + esc(stf(d.by).name);
  if (dl) h += dl === d.by ? ", also delivered" : " · delivered by " + esc(stf(dl).name);
  if (a && a.history && a.history.length) { var last = a.history[a.history.length - 1]; h += " · moved from " + esc(stf(last.from).name) + " to " + esc(stf(last.to).name) + (last.reason ? " (" + esc(last.reason) + ")" : ""); }
  return h;
}
function noteText(d) {
  // Shared outside the app: source codes and counties only, no farmer names.
  var k = kit(d.kitchenId), t = "LISHATRACE DELIVERY NOTE\n" + k.name + ", " + nice(d.date) + " " + String(d.date).slice(0, 4) + "\nNote " + d.id + (d.receiver ? "\nReceived by " + d.receiver + ", " + niceTime(d.recvTime) : "") + "\n";
  var m = linesByCrop(d);
  CROPS.forEach(function (c) {
    if (!m[c.id]) return; var L = loadedKg(d, c.id), A = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : L;
    t += "\n" + c.name + ": " + L + " kg loaded" + (d.status === "delivered" ? ", " + A + " kg accepted" : "") + "\n";
    m[c.id].forEach(function (x) { var s = src(x.lot.sourceId); t += "  " + x.kg + " kg from " + typeLabel(s.type).toLowerCase() + " " + s.id + (s.county ? ", " + s.county : "") + "\n"; });
  });
  return t;
}
function noteCard(d, masked) {
  var k = kit(d.kitchenId), a = by(S.data.assignments, d.assignmentId);
  var h = '<div class="card"><div class="row"><div class="grow"><h2 class="mt0">' + esc(k.name) + "</h2><p class=\"small\">" + nice(d.date) + " · " + idLine(d.id) + "</p>" + (masked ? "" : '<p class="small">' + whoLine(d, a) + "</p>") + "</div>" + statusPill(d.status) + "</div>";
  if (d.status === "delivered") {
    var late = isLate(d);
    h += '<p class="small">Received ' + (masked ? "" : "by " + esc(d.receiver) + " ") + niceTime(d.recvTime) + ' <span class="pill ' + (late ? "crit" : "good") + '">' + (late ? "Late" : "On time") + "</span></p>";
    h += '<div class="group">';
    CROPS.forEach(function (c) {
      var L = loadedKg(d, c.id); if (!L) return; var A = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : L, R = d.rejected && d.rejected[c.id];
      h += '<div class="item"><div class="grow">' + cropDot(c) + "<b>" + esc(c.name) + '</b><div class="small">' + L + " kg loaded" + (L - A > 0.05 ? " · " + (Math.round((L - A) * 10) / 10) + " kg rejected" + (R ? " (" + esc(R.reason) + ")" : "") : "") + '</div></div><div class="kgv">' + A + " kg<br><span class=\"small\">accepted</span></div></div>";
    });
    h += "</div>";
    if (!masked) h += '<p class="small">Loading photo: ' + photoState(d.loadPhoto) + "<br>Kitchen photo: " + photoState(d.recvPhoto) + "</p>";
    h += kitchenCheck(d);
  }
  h += "<h3>Where it came from</h3>" + sourceRows(d, masked);
  if (!masked) h += '<div class="actions"><button class="btn primary big" data-act="sharenote" data-id="' + esc(d.id) + '">Share note on WhatsApp</button><p class="small center">The shared note lists source codes and counties, not farmer names.</p></div><pre class="copy" id="notetext" hidden></pre>';
  return h + "</div>";
}
function kitchenCheck(d) {
  if (!d.kStatus) return '<p class="small"><span class="pill">Kitchen has not confirmed yet</span></p>';
  var h = '<div class="kcheck ' + (d.kStatus === "difference" ? "diff" : "") + '"><b>' + (d.kStatus === "difference" ? "Kitchen reported a difference" : "Kitchen confirmed") + '</b> <span class="small">' + niceTime(d.kAt) + "</span>";
  if (d.kStatus === "difference") {
    h += '<div class="small">' + CROPS.filter(function (c) { return d.kAccepted && d.kAccepted[c.id] != null; }).map(function (c) { var v = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : loadedKg(d, c.id); return esc(c.name) + ": note " + v + " kg, kitchen " + num(d.kAccepted[c.id]) + " kg"; }).join("<br>") + "</div>";
    if (d.kNote) h += '<div class="small">“' + esc(d.kNote) + "”</div>";
  }
  return h + "</div>";
}
function kPill(d) { return d.status !== "delivered" ? "" : d.kStatus === "difference" ? '<span class="pill crit">Kitchen: difference</span>' : d.kStatus ? '<span class="pill good">Kitchen confirmed</span>' : '<span class="pill">Awaiting kitchen</span>'; }
function bars(obj, labelFn) {
  var keys = Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; }), max = 0; keys.forEach(function (k) { if (obj[k] > max) max = obj[k]; });
  return keys.map(function (k) { return '<div class="bar"><div class="lab"><span>' + esc(labelFn ? labelFn(k) : k) + "</span><span>" + kg(obj[k]) + '</span></div><div class="track"><div class="fill" style="width:' + (max ? Math.max(2, 100 * obj[k] / max) : 0) + '%"></div></div></div>'; }).join("") || '<p class="small">No deliveries yet.</p>';
}
function doneBanner() {
  if (!ui.done) return "";
  return '<div class="done" role="status"><span class="tick" aria-hidden="true">✓</span><div class="grow"><b>' + esc(ui.done.title) + "</b>" + (ui.done.detail ? '<div class="small">' + esc(ui.done.detail) + "</div>" : "") + '</div><button class="btn ghost" data-act="hidedone" aria-label="Dismiss">✕</button></div>';
}

/* ---------------- login ---------------- */
function vLogin() {
  var h = '<main class="login"><img class="logo" src="logo.svg" alt="" width="64" height="64"><h1>Lishatrace</h1><p class="lead">Every school meal, traced from farm to&nbsp;child.</p>';
  if (!CFG.API_URL) h += '<div class="note">This copy of the app is not connected to its data sheet yet. Ask the supplier admin.</div>';
  h += '<div class="card"><label for="l-name">Your name</label><input id="l-name" autocomplete="username" autocapitalize="words" value="' + esc(ui.lastName || "") + '">';
  h += '<label for="l-pin">PIN</label><div class="pinrow"><input id="l-pin" type="' + (ui.showPin ? "text" : "password") + '" inputmode="numeric" autocomplete="current-password" maxlength="8"><button type="button" class="btn ghost" data-act="togglepin" aria-pressed="' + (ui.showPin ? "true" : "false") + '">' + (ui.showPin ? "Hide" : "Show") + "</button></div>";
  h += errLine();
  h += '<div class="actions"><button class="btn primary big" data-act="login"' + (ui.busy ? " disabled" : "") + ">" + (ui.busy ? "Logging in…" : '<span class="bl2">Log in</span>') + '</button></div></div><p class="small center">The first login needs signal. After that, the app works without it.</p><p class="small center">Forgot your PIN? Ask your supplier admin. Kitchen staff: ask your F4E kitchen lead.</p></main>';
  return h;
}
function vRelogin() {
  return (pending().length ? '<div class="card warnbox"><b>Log in again to send your records</b><p class="small">' + plural(pending().length, "record is", "records are") + ' safe on this phone and will be sent once you log in.</p>' : '<div class="card warnbox"><b>Please log in again</b><p class="small">The app was updated. Enter your PIN once to carry on.</p>') + '<label for="r-pin">PIN for ' + esc(me().name) + '</label><div class="pinrow"><input id="r-pin" type="' + (ui.showPin ? "text" : "password") + '" inputmode="numeric" autocomplete="current-password" maxlength="8"' + (ui.reErr ? ' aria-invalid="true" aria-describedby="r-err"' : "") + '><button type="button" class="btn ghost" data-act="togglepin" aria-pressed="' + (ui.showPin ? "true" : "false") + '">' + (ui.showPin ? "Hide" : "Show") + "</button></div>" + (ui.reErr ? '<p class="err" id="r-err" role="alert">' + esc(ui.reErr) + "</p>" : "") + '<div class="actions"><button class="btn primary" data-act="relogin">Log in and send</button></div></div>';
}

/* ---------------- staff and broker screens ---------------- */
function vStaffHome() {
  var h = '<h1 class="vh">My work</h1><div class="hero"><button class="btn primary big" data-act="collect"><span class="plus" aria-hidden="true">+</span><span class="bl2">Collect at farm or market</span></button></div>';
  var mine = S.data.assignments.filter(function (a) { return a.assignee === me().id && a.status !== "delivered"; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  h += "<h2>My deliveries</h2>";
  if (!mine.length && !S.lastSync) h += '<div class="empty">Your deliveries are not on this phone yet. They appear once there is signal.</div>';
  else if (!mine.length) h += '<div class="empty">No kitchens assigned to you right now. New assignments appear here.</div>';
  mine.forEach(function (a) {
    var k = kit(a.kitchenId), loaded = a.status === "loaded" && a.deliveryId;
    h += '<div class="card"><div class="row"><div class="grow"><b class="big">' + esc(k.name) + '</b><div class="small">' + nice(a.date) + (a.date === today() ? " · today" : "") + (k.ward ? " · " + esc(k.ward) : "") + "</div></div>" + statusPill(a.status) + "</div>" + qtyChips(qtyOf(a)) +
      '<div class="actions"><button class="btn primary" data-act="' + (loaded ? "deliver" : "load") + '" data-id="' + esc(loaded ? a.deliveryId : a.id) + '">' + (loaded ? '<span class="bl2">Deliver at kitchen</span>' : '<span class="bl2">Load truck</span>') + "</button></div></div>";
  });
  var lots = S.data.lots.filter(function (l) { return l.by === me().id && lotLeft(l) > 0; }).sort(function (a, b) { return a.time < b.time ? 1 : -1; });
  h += "<h2>Collected, not yet loaded</h2>";
  if (!lots.length) h += '<div class="empty">Nothing waiting. Tap Collect when you buy produce.</div>';
  else { h += '<div class="group">'; lots.forEach(function (l) { var c = crop(l.crop); h += '<div class="item"><div class="grow">' + cropDot(c) + "<b>" + esc(c.name) + "</b> from " + esc(src(l.sourceId).name) + '<div class="small">' + niceTime(l.time) + " · " + idLine(l.id) + "</div><div>" + photoState(l.photo) + '</div></div><div class="kgv">' + kg(lotLeft(l)) + "</div></div>"; }); h += "</div>"; }
  var done = S.data.deliveries.filter(function (d) { return (d.by === me().id || d.deliveredBy === me().id) && d.status === "delivered"; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 5);
  if (done.length) { h += '<h2>Recent delivery notes</h2><div class="group">'; done.forEach(function (d) { h += '<button class="item tap" data-act="opennote" data-id="' + esc(d.id) + '"><div class="grow"><b>' + esc(kit(d.kitchenId).name) + '</b><div class="small">' + nice(d.date) + '</div></div><span class="chev" aria-hidden="true">›</span></button>'; }); h += "</div>"; }
  return h;
}
function sourceOptions(sel) {
  var list = S.data.sources.filter(function (s) { return !s.hidden; });
  var recent = [], seen = {};
  S.data.lots.filter(function (l) { return l.by === me().id; }).sort(function (a, b) { return a.time < b.time ? 1 : -1; }).forEach(function (l) { if (!seen[l.sourceId] && recent.length < 5) { var s = by(list, l.sourceId); if (s) { seen[s.id] = 1; recent.push(s); } } });
  var f = ui.fix && ui.fix.state === "ok" ? ui.fix : null;
  function dist(s) { if (!f || !s.lat) return 1e9; var dx = (num(s.lng) - f.lng) * Math.cos(f.lat * Math.PI / 180), dy = num(s.lat) - f.lat; return Math.sqrt(dx * dx + dy * dy) * 111; }
  var rest = list.filter(function (s) { return !seen[s.id]; }).sort(function (a, b) { var d = dist(a) - dist(b); return d || (a.name < b.name ? -1 : 1); });
  function opt(s) { var d = dist(s); return '<option value="' + esc(s.id) + '"' + (sel === s.id ? " selected" : "") + ">" + esc(s.name) + (s.ward ? " · " + esc(s.ward) : "") + (d < 1e8 ? " · " + (d < 1 ? "here" : Math.round(d) + " km") : "") + "</option>"; }
  return '<option value="">Choose farm or market</option>' + (recent.length ? '<optgroup label="Recently used">' + recent.map(opt).join("") + "</optgroup>" : "") + '<optgroup label="' + (f ? "Nearest first" : "All sources") + '">' + rest.map(opt).join("") + "</optgroup>";
}
function vCollect() {
  var d = ui.draft, h = backBtn("home") + doneBanner() + '<h1 class="title">Collect</h1>';
  h += '<label for="c-source">Farm or market</label><select id="c-source">' + sourceOptions(d.source) + '</select><button class="linkbtn" data-act="newsource">+ New farm or market</button>';
  h += '<p class="lbl" id="crop-l">What did you collect?</p><div class="tiles" id="c-crop" role="group" aria-labelledby="crop-l">' + CROPS.map(function (c) { return '<button class="tile" data-act="pickcrop" data-id="' + c.id + '" aria-pressed="' + (d.crop === c.id) + '">' + cropDot(c) + "<b>" + esc(c.name) + "</b></button>"; }).join("") + "</div>";
  h += '<label for="c-kg">Kilos</label><input id="c-kg" class="kgin" type="number" inputmode="decimal" min="0.1" step="any" placeholder="0">';
  h += '<p class="small">At a market without a scale, estimate. The kitchen weight is the final figure.</p>';
  h += photoField("c-photo", "Photo of the produce") + gpsLine() + errLine();
  return h + saveButtons("savelot", "Save collection");
}
function vNewSource() {
  var h = backBtn("collect") + '<h1 class="title">New farm or market</h1>';
  h += '<label for="n-type">Type</label><select id="n-type"><option value="farm">Farm</option><option value="group">Farmer group</option><option value="market">Market trader</option></select>';
  h += '<label for="n-name">Name</label><input id="n-name" autocomplete="off" autocapitalize="words" placeholder="e.g. Wanjiru Farm, or Karatina Market: Mama Njeri">';
  h += '<label for="n-phone">Phone (optional)</label><input id="n-phone" type="tel" inputmode="tel" autocomplete="off">';
  h += '<label for="n-county">County</label><select id="n-county"><option value="">Choose county</option><optgroup label="Your counties">' + MY_COUNTIES.map(function (c) { return "<option>" + esc(c) + "</option>"; }).join("") + '</optgroup><optgroup label="All counties">' + COUNTIES.filter(function (c) { return MY_COUNTIES.indexOf(c) < 0; }).map(function (c) { return "<option>" + esc(c) + "</option>"; }).join("") + "</optgroup></select>";
  h += '<label for="n-ward">Ward or market place</label><input id="n-ward" autocomplete="off" autocapitalize="words">';
  h += '<label for="n-gender">The farmer is (optional, for impact reports)</label><select id="n-gender"><option value="">Not recorded</option><option value="F">A woman</option><option value="M">A man</option></select>';
  h += gpsLine();
  h += '<div class="consent"><input type="checkbox" id="n-consent"><label for="n-consent">I read this to the farmer or trader and they agreed: <i>' + esc(CONSENT_TEXT) + "</i></label></div>" + errLine();
  return h + '<div class="actions"><button class="btn primary big" data-act="savesource">Save farm or market</button></div>';
}
function vLoad() {
  var a = by(S.data.assignments, ui.draft.asg); if (!a) return backBtn("home") + '<div class="empty">This delivery is no longer assigned to you.</div>';
  var k = kit(a.kitchenId), any = false, q = qtyOf(a);
  var h = backBtn("home") + '<h1 class="title">Load for ' + esc(k.name) + '</h1><p class="small">' + nice(a.date) + ". Check the kilos going on this truck from each farm or market.</p>";
  CROPS.forEach(function (c) {
    var need = q[c.id] || 0; if (!need) return;
    var lots = S.data.lots.filter(function (l) { return l.crop === c.id && lotLeft(l) > 0; }).sort(function (x, y) { return (x.by === me().id ? 0 : 1) - (y.by === me().id ? 0 : 1) || (x.time < y.time ? -1 : 1); });
    h += '<div class="card"><div class="row"><b>' + cropDot(c) + esc(c.name) + '</b><span class="pill">Ordered ' + need + " kg</span></div>";
    if (!lots.length) h += '<p class="small">Nothing collected yet for this item.</p>';
    var left = need;
    lots.forEach(function (l) {
      if (isRecalled(l)) { h += '<p class="small flag">' + esc(src(l.sourceId).name) + ": under recall, cannot be loaded.</p>"; return; }
      any = true; var take = Math.max(0, Math.min(left, lotLeft(l))); left -= take;
      h += '<label for="ld-' + esc(l.id) + '">' + esc(src(l.sourceId).name) + ' <span class="small">' + lotLeft(l) + ' kg available</span></label><input id="ld-' + esc(l.id) + '" data-lot="' + esc(l.id) + '" type="number" inputmode="decimal" min="0" step="any" value="' + take + '">';
    });
    h += "</div>";
  });
  if (!any) return h + '<div class="empty">Collect produce first, then come back to load.</div>';
  return h + photoField("l-photo", "Photo of the loaded truck (clean crates)") + errLine() + saveButtons("saveload", "Confirm load");
}
function vDeliver() {
  var d = by(S.data.deliveries, ui.draft.dn); if (!d) return backBtn("home") + '<div class="empty">This delivery is not on this phone yet. Connect to signal and try again.</div>';
  var k = kit(d.kitchenId), any = false;
  var h = backBtn("home") + '<h1 class="title">Deliver at ' + esc(k.name) + '</h1><p class="small">Enter what the kitchen accepted after weighing.</p>';
  CROPS.forEach(function (c) {
    var L = loadedKg(d, c.id); if (!L) return; any = true;
    h += '<div class="card"><div class="row"><b>' + cropDot(c) + esc(c.name) + '</b><span class="pill">Loaded ' + L + ' kg</span></div><label for="dv-' + c.id + '">Kilos accepted</label><input id="dv-' + c.id + '" type="number" inputmode="decimal" min="0" step="any" value="' + L + '"><label for="dr-' + c.id + '">If any was rejected, why?</label><select id="dr-' + c.id + '"><option value="">Nothing rejected</option>' + REASONS.map(function (r) { return "<option>" + r + "</option>"; }).join("") + "</select></div>";
  });
  if (!any) return h + '<div class="empty">The truck load is not on this phone yet. Connect to signal, then open this delivery again.</div>';
  h += '<label for="d-recv">Received by (F4E kitchen staff)</label><input id="d-recv" autocomplete="off" autocapitalize="words" value="' + esc(S.prefs.receivers[d.kitchenId] || "") + '">';
  return h + photoField("d-photo", "Photo of the produce at the kitchen, or the signed note") + gpsLine() + errLine() + saveButtons("savedeliver", "Review delivery");
}
function vNote() { var d = by(S.data.deliveries, ui.noteId); return backBtn(ui.noteBack || "home") + doneBanner() + '<h1 class="title">Delivery note</h1>' + (d ? noteCard(d, false) : '<div class="empty">Note not found.</div>'); }

/* ---------------- supplier admin ---------------- */
function kpiTiles(o, full) {
  var h = '<div class="kpis"><div class="kpi"><b>' + o.n + '</b><span>Deliveries completed</span></div><div class="kpi"><b>' + pct(o.ontime, o.n) + '</b><span>On the assigned day</span></div><div class="kpi"><b>' + pct(o.accepted, o.loaded) + '</b><span>Accepted by kitchens</span></div><div class="kpi"><b>' + pct(o.farmKg, o.loaded) + '</b><span>Kilos traced to a farm</span></div>';
  if (full) h += '<div class="kpi"><b>' + kg(o.accepted) + '</b><span>Accepted in total</span></div><div class="kpi"><b>' + o.openRecalls + "</b><span>Open recalls</span></div>";
  return h + "</div>";
}
function tracePicker(masked) {
  var t = ui.trace || (ui.trace = { k: (S.data.kitchens[0] || {}).id || "", d: "", c: "" });
  var ds = S.data.deliveries.filter(function (d) { return d.kitchenId === t.k; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  if (!by(ds, t.d)) t.d = ds.length ? ds[0].id : "";
  var h = '<div class="card"><label for="t-k">Kitchen</label><select id="t-k" data-change="tk">' + S.data.kitchens.map(function (k) { return '<option value="' + esc(k.id) + '"' + (k.id === t.k ? " selected" : "") + ">" + esc(k.name) + "</option>"; }).join("") + "</select>";
  h += '<label for="t-d">Delivery</label><select id="t-d" data-change="td">' + (ds.map(function (d) { return '<option value="' + esc(d.id) + '"' + (d.id === t.d ? " selected" : "") + ">" + nice(d.date) + "</option>"; }).join("") || "<option>No deliveries yet</option>") + "</select>";
  h += '<label for="t-c">Item</label><select id="t-c" data-change="tc"><option value="">All items</option>' + CROPS.map(function (c) { return '<option value="' + c.id + '"' + (c.id === t.c ? " selected" : "") + ">" + c.name + "</option>"; }).join("") + "</select></div>";
  var d = by(S.data.deliveries, t.d);
  if (d) h += sourceRows(d, masked, t.c) + (masked ? '<p class="small">Farmer names, phone numbers and locations are kept by the supplier and shared with F4E for an agreed recall or audit.</p>' : '<div class="actions"><button class="btn" data-act="opennote" data-id="' + esc(d.id) + '">Open the full delivery note</button></div>');
  return h;
}
function affected(r) {
  var out = [];
  S.data.deliveries.forEach(function (d) { var k = 0; (d.lines || []).forEach(function (l) { var lot = by(S.data.lots, l.lotId); if (!lot) return; if ((r.scope === "lot" && lot.id === r.ref) || (r.scope === "source" && lot.sourceId === r.ref)) k += num(l.kg); }); if (k > 0) out.push({ d: d, kg: k }); });
  return out;
}
function vRecall() {
  var rd = ui.rdraft;
  var h = '<h1 class="title">Recall</h1><div class="card"><b>Start a recall</b><p class="small">A recalled farm or collection can no longer be loaded on any truck.</p><label for="r-scope">Recall</label><select id="r-scope" data-change="rscope"><option value="source"' + (rd.scope === "source" ? " selected" : "") + '>Everything from one farm or trader</option><option value="lot"' + (rd.scope === "lot" ? " selected" : "") + '>One collection</option></select><label for="r-ref">' + (rd.scope === "source" ? "Farm or trader" : "Collection") + '</label><select id="r-ref">';
  if (rd.scope === "source") h += S.data.sources.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + "</option>"; }).join("");
  else h += S.data.lots.slice().sort(function (a, b) { return a.time < b.time ? 1 : -1; }).slice(0, 80).map(function (l) { return '<option value="' + esc(l.id) + '">' + esc(crop(l.crop).name) + " · " + esc(src(l.sourceId).name) + " · " + nice(l.date) + "</option>"; }).join("");
  h += '</select><label for="r-why">Reason</label><input id="r-why" placeholder="e.g. Suspected spray residue reported by kitchen" autocomplete="off">' + errLine() + '<div class="actions"><button class="btn primary" data-act="saverecall">Open recall</button></div></div><h2>Recall log</h2>';
  if (!S.data.recalls.length) h += '<div class="empty">No recalls recorded.</div>';
  S.data.recalls.forEach(function (r) {
    var aff = affected(r), name = r.scope === "source" ? src(r.ref).name : "Collection " + r.ref;
    h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(name) + '</b><div class="small">Opened ' + niceTime(r.openedAt) + " · " + esc(r.reason) + '</div></div><span class="pill ' + (r.status === "Closed" ? "good" : "crit") + '">' + esc(r.status) + "</span></div>";
    h += '<div class="small"><b>' + plural(aff.length, "delivery", "deliveries") + " affected</b></div>" + (aff.length ? '<div class="group">' + aff.map(function (x) { return '<div class="item"><div class="grow">' + esc(kit(x.d.kitchenId).name) + '<div class="small">' + nice(x.d.date) + '</div></div><div class="kgv">' + kg(x.kg) + "</div></div>"; }).join("") + "</div>" : "");
    if ((r.actions || []).length) h += '<div class="small">' + r.actions.map(function (a) { return niceTime(a.t) + " · " + esc(a.what); }).join("<br>") + "</div>";
    if (r.status !== "Closed") h += '<label for="rn-' + esc(r.id) + '">Note (optional)</label><input id="rn-' + esc(r.id) + '" autocomplete="off" placeholder="e.g. 40 kg withdrawn from Kenol store"><div class="btngrid"><button class="btn" data-act="ract" data-id="' + esc(r.id) + '" data-what="Kitchens notified">Kitchens notified</button><button class="btn" data-act="ract" data-id="' + esc(r.id) + '" data-what="Stock withdrawn">Stock withdrawn</button><button class="btn" data-act="ract" data-id="' + esc(r.id) + '" data-what="Replacement delivered">Replaced</button><button class="btn danger" data-act="askclose" data-id="' + esc(r.id) + '">Close recall</button></div>';
    h += "</div>";
  });
  return h;
}
/* Impact: the donor story. Farm -> kitchen -> child, with proof and a trend. Aggregates only. */
function impactData(vid) {
  var D = S.data, o = { kg: 0, deliveries: 0, checked: 0, ontime: 0, due: 0, traced: 0, loaded: 0, lots: {}, ev: 0, lotN: 0, farms: {}, groups: {}, markets: {}, kitchens: {}, county: {}, crop: {}, weeks: [0, 0, 0, 0, 0, 0, 0, 0] };
  var t0 = new Date(today() + "T00:00:00");
  D.deliveries.forEach(function (d) {
    if (d.status !== "delivered" || (vid && d.vendorId && d.vendorId !== vid)) return;
    var acc = d.kStatus ? d.kAccepted : d.accepted, a = 0, c;
    for (c in (acc || {})) a += num(acc[c]);
    var wk = Math.floor((t0 - new Date(d.date + "T00:00:00")) / 604800000);
    if (wk >= 0 && wk < 8) o.weeks[7 - wk] += a;
    if (!inPeriod(d.date)) return;
    o.deliveries++; o.kg += a; o.kitchens[d.kitchenId] = 1; if (d.kStatus) o.checked++; if (!isLate(d)) o.ontime++;
    (d.lines || []).forEach(function (l) {
      var lot = by(D.lots, l.lotId); if (!lot) return; var sr = src(lot.sourceId), k = num(l.kg);
      o.loaded += k; o.traced += k;
      (sr.type === "market" ? o.markets : sr.type === "group" ? o.groups : o.farms)[sr.id] = 1;
      var cty = sr.county || "Not recorded"; o.county[cty] = (o.county[cty] || 0) + k; o.crop[lot.crop] = (o.crop[lot.crop] || 0) + k;
      if (!o.lots[lot.id]) { o.lots[lot.id] = 1; o.lotN++; if ((lot.gps || lot.lat) && (lot.photo === 1 || gotPhoto(lot))) o.ev++; }
    });
  });
  o.pupils = 0; o.schools = 0; Object.keys(o.kitchens).forEach(function (k) { o.pupils += num(kit(k).population); o.schools += num(kit(k).schools); });
  var women = 0, gend = 0;
  if (D.f4eStats) { women = D.f4eStats.women; gend = D.f4eStats.gend; }
  else Object.keys(o.farms).forEach(function (id) { var sr = src(id); if (sr.gender) { gend++; if (sr.gender === "F") women++; } });
  o.women = women; o.gend = gend;
  o.nFarms = Object.keys(o.farms).length; o.nGroups = Object.keys(o.groups).length; o.nMarkets = Object.keys(o.markets).length; o.nKitchens = Object.keys(o.kitchens).length;
  return o;
}
function dataDate() { return S.lastSync ? " Data as of " + niceTime(S.lastSync) + "." : ""; }
function n0(x) { return Math.round(x).toLocaleString("en-KE"); }
function weekChart(w) {
  var max = Math.max.apply(null, w.concat([1])), bw = 30, gap = 10, H = 110, x0 = 6, lab = [];
  var t0 = new Date(today() + "T00:00:00");
  var bars = w.map(function (v, i) {
    var h = Math.round((v / max) * (H - 22)), x = x0 + i * (bw + gap), y = H - h;
    var d = new Date(t0.getTime() - (7 - i) * 604800000 + 86400000); lab.push(d.getDate() + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]);
    return '<rect x="' + x + '" y="' + y + '" width="' + bw + '" height="' + Math.max(h, 1) + '" rx="5" class="' + (i === 7 ? "bar now" : "bar") + '"></rect>' + (i === 7 || v === max ? '<text x="' + (x + bw / 2) + '" y="' + (y - 5) + '" text-anchor="middle" class="bl">' + n0(v) + "</text>" : "");
  }).join("");
  var xl = '<text x="' + x0 + '" y="' + (H + 16) + '" class="xl">' + lab[0] + '</text><text x="' + (x0 + 7 * (bw + gap) + bw) + '" y="' + (H + 16) + '" text-anchor="end" class="xl">This week so far</text>';
  return '<svg class="chart" viewBox="0 0 320 132" role="img" aria-label="Kilos delivered each week, last 8 weeks: ' + w.map(function (v) { return Math.round(v); }).join(", ") + '">' + bars + xl + "</svg>";
}
function impactText(o) {
  var per = ui.fp === "all" ? "Since the pilot started" : "In the last " + ui.fp + " days";
  return per + ", " + n0(o.pupils) + " pupils in " + plural(o.nKitchens, "school kitchen", "school kitchens") + " ate meals made with " + kg(o.kg) + " of fresh produce from " + plural(o.nFarms, "smallholder farm", "smallholder farms") + " and " + plural(o.nGroups, "farmer group", "farmer groups") + (o.gend ? " (" + pct(o.women, o.gend) + " of farms are led by women, where recorded)" : "") + ". " + pct(o.traced, o.loaded) + " of the kilos are traced to a registered farm, group or market, and " + pct(o.checked, o.deliveries) + " of deliveries were checked by the kitchen on arrival. Lishatrace: every school meal, traced from farm to child.";
}
function vImpact(o0, masked) {
  var o = impactData(masked && ui.fv ? ui.fv : null);
  var h = '<h1 class="title">Impact</h1>' + (masked ? vendorBar() : "") + periodBar();
  if (!o.deliveries) return h + '<div class="empty">No deliveries in this period yet. Choose All to see everything.</div>';
  h += '<div class="hero-impact"><b>' + n0(o.pupils) + '</b><span>pupils fed in ' + plural(o.nKitchens, "school kitchen", "school kitchens") + "</span></div>";
  h += '<div class="chain" aria-label="From farm to child">' +
    '<div class="step"><span class="ic farm" aria-hidden="true"></span><div><b>' + (o.nFarms + o.nGroups) + ' farms and groups</b><div class="small">' + (o.gend ? pct(o.women, o.gend) + " led by women · " : "") + plural(o.nMarkets, "market trader", "market traders") + "</div></div></div>" +
    '<div class="step"><span class="ic truck" aria-hidden="true"></span><div><b>' + kg(o.kg) + ' delivered</b><div class="small">' + plural(o.deliveries, "delivery", "deliveries") + " · " + pct(o.ontime, o.deliveries) + " on the day</div></div></div>" +
    '<div class="step"><span class="ic child" aria-hidden="true"></span><div><b>' + n0(o.pupils) + ' pupils</b><div class="small">' + plural(o.nKitchens, "kitchen", "kitchens") + (o.schools ? " · " + plural(o.schools, "school", "schools") : "") + "</div></div></div></div>";
  h += '<h2>Proof</h2><div class="kpis"><div class="kpi"><b>' + pct(o.traced, o.loaded) + '</b><span>of kilos traced to a registered farm, group or market</span></div><div class="kpi"><b>' + pct(o.checked, o.deliveries) + '</b><span>of deliveries checked by the kitchen on arrival</span></div><div class="kpi"><b>' + pct(o.ev, o.lotN) + '</b><span>of collections with GPS and a photo</span></div><div class="kpi"><b>' + pct(o.ontime, o.deliveries) + "</b><span>delivered on the day</span></div></div>";
  h += '<div class="card"><b>Kilos delivered each week</b><p class="small">Last 8 weeks, accepted by kitchens</p>' + weekChart(o.weeks) + "</div>";
  h += '<div class="card"><b>Where the food was grown</b>' + bars(o.county) + '</div><div class="card"><b>What children ate</b>' + bars(o.crop, function (k) { return crop(k).name; }) + "</div>";
  h += '<div class="actions noprint"><button class="btn primary big" data-act="shareimpact">Share this story</button><button class="btn" data-act="printimpact">Print or save as PDF</button></div>';
  h += '<p class="small">Totals only: no farmer names, phone numbers or locations. Pupils are the population of the kitchens actually supplied in this period. Where a kitchen checked a delivery, its own count is used.' + dataDate() + "</p>";
  return h;
}
function vAssign() {
  var people = S.data.staff.filter(function (s) { return (s.role === "staff" || s.role === "broker") && String(s.active).toLowerCase() !== "no"; });
  var h = '<h1 class="title">Assign</h1>' + doneBanner() + '<div class="card"><b>New delivery</b><label for="a-k">Kitchen</label><select id="a-k">' + liveKitchens().map(function (k) { return '<option value="' + esc(k.id) + '">' + esc(k.name) + "</option>"; }).join("") + '</select><label for="a-d">Delivery date</label><input id="a-d" type="date" value="' + addDays(1) + '"><label for="a-s">Who delivers</label><select id="a-s">' + people.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + " (" + roleLabel(s.role) + ")</option>"; }).join("") + '</select><div class="qtygrid">';
  CROPS.forEach(function (c) { h += '<div><label for="a-q-' + c.id + '">' + cropDot(c) + c.name + ' (kg)</label><input id="a-q-' + c.id + '" type="number" inputmode="decimal" min="0" step="any" placeholder="0"></div>'; });
  h += "</div>" + errLine() + '<div class="actions"><button class="btn primary" data-act="saveasg">Assign delivery</button></div></div>';
  var open = S.data.assignments.filter(function (a) { return a.status !== "delivered"; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  h += "<h2>Open deliveries</h2>";
  if (!open.length) h += '<div class="empty">No open deliveries.</div>';
  open.forEach(function (a) {
    h += '<div class="card"><div class="row"><div class="grow"><b>' + esc(kit(a.kitchenId).name) + '</b><div class="small">' + nice(a.date) + " · with " + esc(stf(a.assignee).name) + "</div></div>" + statusPill(a.status) + "</div>" + qtyChips(qtyOf(a));
    (a.history || []).forEach(function (x) { h += '<p class="small">' + niceTime(x.t) + ": moved from " + esc(stf(x.from).name) + " to " + esc(stf(x.to).name) + (x.reason ? " (" + esc(x.reason) + ")" : "") + "</p>"; });
    if (ui.openRe === a.id) {
      h += '<label for="rs-' + esc(a.id) + '">Move to</label><select id="rs-' + esc(a.id) + '">' + people.filter(function (s) { return s.id !== a.assignee; }).map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + " (" + roleLabel(s.role) + ")</option>"; }).join("") + '</select><label for="rr-' + esc(a.id) + '">Reason</label><input id="rr-' + esc(a.id) + '" autocomplete="off" placeholder="e.g. Brayo is sick today">' + (ui.reErrA ? '<p class="err" role="alert">' + esc(ui.reErrA) + "</p>" : "") + '<div class="btngrid"><button class="btn" data-act="cancelre">Cancel</button><button class="btn primary" data-act="askreassign" data-id="' + esc(a.id) + '">Reassign</button></div>';
    } else h += '<div class="actions"><button class="btn" data-act="openre" data-id="' + esc(a.id) + '">Someone else will deliver</button></div>';
    h += "</div>";
  });
  var past = S.data.assignments.filter(function (a) { return a.status === "delivered"; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 15);
  if (past.length) { h += '<h2>Delivered</h2><div class="group">'; past.forEach(function (a) { var t = 0, q = qtyOf(a); for (var c in q) t += q[c]; h += '<button class="item tap" data-act="opennote" data-id="' + esc(a.deliveryId) + '"><div class="grow"><b>' + esc(kit(a.kitchenId).name) + '</b><div class="small">' + nice(a.date) + " · " + esc(stf(a.assignee).name) + '</div></div><div class="kgv">' + kg(t) + '</div><span class="chev" aria-hidden="true">›</span></button>'; }); h += "</div>"; }
  return h;
}
function vAdminHome() {
  var o = stats(), h = '<h1 class="title">Today</h1><p class="small sub">' + esc(vendorName(me().vendorId)) + "</p>" + doneBanner() + kpiTiles(o, true);
  var kc = S.data.deliveries.filter(function (d) { return d.status === "delivered"; }), kd = kc.filter(function (d) { return d.kStatus === "difference"; });
  if (kc.length) h += '<p class="small">' + pct(kc.filter(function (d) { return d.kStatus; }).length, kc.length) + " of deliveries checked by kitchens" + (kd.length ? ' · <b class="flag">' + plural(kd.length, "difference", "differences") + " reported</b>" : "") + "</p>";
  var due = S.data.assignments.filter(function (a) { return a.status !== "delivered" && a.date <= today(); });
  if (due.length) { h += '<h2>Due today or overdue</h2><div class="group">'; due.forEach(function (a) { h += '<div class="item"><div class="grow"><b>' + esc(kit(a.kitchenId).name) + '</b><div class="small">' + nice(a.date) + " · " + esc(stf(a.assignee).name) + "</div></div>" + statusPill(a.status) + "</div>"; }); h += "</div>"; }
  h += "<h2>Recent deliveries</h2>";
  var ds = S.data.deliveries.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 10);
  if (!ds.length) h += '<div class="empty">No deliveries yet. Assign a kitchen to start.</div>';
  else { h += '<div class="group">'; ds.forEach(function (d) { h += '<button class="item tap" data-act="opennote" data-id="' + esc(d.id) + '"><div class="grow"><b>' + esc(kit(d.kitchenId).name) + '</b><div class="small">' + nice(d.date) + " · " + esc(stf(d.deliveredBy || d.by).name) + "</div><div class=\"pills\">" + (d.status === "delivered" ? '<span class="pill ' + (isLate(d) ? "crit" : "good") + '">' + (isLate(d) ? "Late" : "On time") + "</span>" : statusPill(d.status)) + kPill(d) + '</div></div><span class="chev" aria-hidden="true">›</span></button>'; }); h += "</div>"; }
  return h;
}
function vMore() {
  if (ui.more === "sources") {
    var h = backBtn("moreback") + '<h1 class="title">Farms and markets</h1><div class="group">';
    S.data.sources.forEach(function (s) { var t = 0; S.data.lots.forEach(function (l) { if (l.sourceId === s.id) t += num(l.kg); }); h += '<div class="item"><div class="grow"><b>' + esc(s.name) + '</b><div class="small">' + typeLabel(s.type) + (s.county ? " · " + esc(s.county) : "") + (s.ward ? ", " + esc(s.ward) : "") + (s.phone ? " · " + esc(s.phone) : "") + "</div><div class=\"small\">" + idLine(s.id) + (s.createdBy ? " · added by " + esc(stf(s.createdBy).name) : "") + "</div>" + (s.lat ? '<a class="linkbtn" href="https://maps.google.com/?q=' + encodeURIComponent(s.lat + "," + s.lng) + '" target="_blank" rel="noopener">Open map</a>' : "") + '</div><div class="kgv">' + kg(t) + "</div></div>"; });
    return h + "</div>";
  }
  if (ui.more === "impact") return backBtn("moreback") + vImpact(null, false);
  if (ui.more === "activity") return backBtn("moreback") + '<h1 class="title">Who recorded what</h1><div class="group">' + (S.data.log || []).map(function (l) { return '<div class="item"><div class="grow"><b>' + esc(l.who) + '</b> ' + esc(l.action) + '<div class="small">' + niceTime(l.time) + "</div></div></div>"; }).join("") + "</div>";
  if (ui.more === "field") return backBtn("moreback") + '<p class="small">The field screens, for when you collect or deliver yourself.</p>' + vStaffHome();
  var items = [["sources", "Farms and markets", "The source register"], ["impact", "Impact", "Farms, counties and kilos for funders"], ["activity", "Activity", "Who recorded what, and when"], ["field", "Field work", "Collect, load and deliver yourself"], ["f4e", "F4E view", "Preview what F4E procurement sees"], ["settings", "Settings", "Sync, account and version"]];
  return '<h1 class="title">More</h1><div class="group">' + items.map(function (i) { return '<button class="item tap" data-act="more" data-id="' + i[0] + '"><div class="grow"><b>' + i[1] + '</b><div class="small">' + i[2] + '</div></div><span class="chev" aria-hidden="true">›</span></button>'; }).join("") + "</div>";
}

/* ---------------- kitchen (F4E cooks) ---------------- */
function vKitchen() {
  var k = kit(me().kitchenId), D = S.data.deliveries.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  var todo = D.filter(function (d) { return d.status === "delivered" && !d.kStatus; }), way = D.filter(function (d) { return d.status === "loaded"; }), done = D.filter(function (d) { return d.kStatus; }).slice(0, 10);
  var h = '<h1 class="title">' + esc(me().kitchenName || k.name) + '</h1><p class="small sub">Check each delivery against what you weighed. It takes one tap.</p>' + doneBanner();
  h += "<h2>To confirm</h2>";
  if (!todo.length) h += '<div class="empty">Nothing to confirm. Deliveries appear here once the supplier hands them over.</div>';
  todo.forEach(function (d) {
    var crops = d.crops || {}, open = ui.kOpen === d.id;
    h += '<div class="card"><div class="row"><div class="grow"><b class="big">From ' + esc(vendorName(d.vendorId)) + '</b><div class="small">' + nice(d.date) + (d.recvTime ? " · handed over " + niceTime(d.recvTime) : "") + (d.receiver ? " · received by " + esc(d.receiver) : "") + "</div></div></div>";
    h += '<div class="group">' + CROPS.filter(function (c) { return crops[c.id]; }).map(function (c) {
      var v = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : num(crops[c.id]);
      return '<div class="item"><div class="grow">' + cropDot(c) + "<b>" + esc(c.name) + "</b>" + (open ? '<label class="small" for="kq-' + c.id + '">Kilos you received</label><input id="kq-' + c.id + '" type="number" inputmode="decimal" min="0" step="any" value="' + v + '">' : "") + '</div>' + (open ? "" : '<div class="kgv">' + v + ' kg<br><span class="small">on the note</span></div>') + "</div>";
    }).join("") + "</div>";
    if (open) h += '<label for="k-note">What was different?</label><input id="k-note" autocomplete="off" placeholder="e.g. 10 kg of tomato was rotten and sent back">' + errLine() + '<div class="btngrid"><button class="btn" data-act="kcancel">Cancel</button><button class="btn primary" data-act="ksend" data-id="' + esc(d.id) + '">Send</button></div>';
    else h += '<div class="btngrid"><button class="btn" data-act="kdiff" data-id="' + esc(d.id) + '"><span class="bl2">Something is different</span></button><button class="btn primary" data-act="kok" data-id="' + esc(d.id) + '"><span class="bl2">Yes, this is right</span></button></div>';
    h += "</div>";
  });
  if (way.length) { h += '<h2>On the way</h2><div class="group">' + way.map(function (d) { var t = 0, c; for (c in (d.crops || {})) t += num(d.crops[c]); return '<div class="item"><div class="grow"><b>' + esc(vendorName(d.vendorId)) + '</b><div class="small">' + nice(d.date) + '</div></div><div class="kgv">' + kg(t) + "</div></div>"; }).join("") + "</div>"; }
  if (done.length) { h += '<h2>Confirmed</h2><div class="group">' + done.map(function (d) { return '<div class="item"><div class="grow"><b>' + esc(vendorName(d.vendorId)) + '</b><div class="small">' + nice(d.date) + (d.kNote ? " · " + esc(d.kNote) : "") + "</div></div>" + kPill(d) + "</div>"; }).join("") + "</div>"; }
  return h;
}

/* ---------------- F4E dashboard: two goals, one view ---------------- */
function inPeriod(ds) { if (!ds) return false; if (ui.fp === "all") return ds <= today(); return ds >= addDays(-Number(ui.fp)) && ds <= today(); }
function vendorsLive() { var vs = (S.data.vendors || []).filter(function (v) { return v.active !== "no"; }); return vs.length ? vs : [{ id: (me() && me().vendorId) || "V01", name: vendorName(me() && me().vendorId) }]; }
function gotPhoto(x) { return !!(x && x.photo); }
function vm(vid) {
  var D = S.data, m = { due: 0, delivered: 0, ontime: 0, ordered: 0, got: 0, missed: [], kconf: 0, diffs: [], loaded: 0, farm: 0, market: 0, lotN: 0, evid: 0, kitchens: {}, recalls: 0 }, seen = {};
  D.assignments.forEach(function (a) {
    if (vid && a.vendorId && a.vendorId !== vid) return;
    if (!inPeriod(a.date)) return;
    m.due++; m.kitchens[a.kitchenId] = 1;
    var q = qtyOf(a), c; for (c in q) m.ordered += q[c];
    var d = a.deliveryId && by(D.deliveries, a.deliveryId);
    if (!d || d.status !== "delivered") { if (a.date < today()) m.missed.push(a); return; }
    m.delivered++; if (!isLate(d)) m.ontime++;
    var acc = d.kStatus ? d.kAccepted : d.accepted; for (c in (acc || {})) if (q[c]) m.got += Math.min(num(acc[c]), q[c]);
    if (d.kStatus) { m.kconf++; if (d.kStatus === "difference") m.diffs.push(d); }
    (d.lines || []).forEach(function (l) {
      var lot = by(D.lots, l.lotId); if (!lot) return; var s = src(lot.sourceId), k = num(l.kg);
      m.loaded += k; if (s.type === "market") m.market += k; else m.farm += k;
      if (!seen[lot.id]) { seen[lot.id] = 1; m.lotN++; if ((lot.gps || lot.lat) && (lot.photo === 1 || gotPhoto(lot))) m.evid++; }
    });
  });
  D.recalls.forEach(function (r) { if (r.status !== "Closed" && (!vid || !r.vendorId || r.vendorId === vid)) m.recalls++; });
  m.onTime = m.due ? m.ontime / m.due : null; m.fill = m.ordered ? m.got / m.ordered : null;
  m.traced = m.loaded ? (m.farm + m.market) / m.loaded : null; m.evidence = m.lotN ? m.evid / m.lotN : null;
  m.dScore = m.onTime == null ? null : Math.min(m.onTime, m.fill == null ? 1 : m.fill);
  m.tScore = m.traced == null ? null : Math.min(m.traced, m.evidence == null ? 1 : m.evidence);
  return m;
}
function p100(x) { return x == null ? "n/a" : Math.round(100 * x) + "%"; }
function grade(x) { return x == null ? ["mute", "No data yet"] : x >= 0.9 ? ["good", "On track"] : x >= 0.7 ? ["warn", "Watch"] : ["crit", "Act now"]; }
function goalPill(label, x) { var g = grade(x); return '<span class="pill ' + (g[0] === "mute" ? "" : g[0]) + '">' + label + " " + (x == null ? "–" : p100(x)) + "</span>"; }
function segBar(items, cur, act) { return '<div class="seg" role="group" aria-label="' + (act === "fp" ? "Period" : "Vendor") + '">' + items.map(function (i) { return '<button data-act="' + act + '" data-id="' + esc(i[0]) + '" aria-pressed="' + (cur === i[0] ? "true" : "false") + '">' + esc(i[1]) + "</button>"; }).join("") + "</div>"; }
function periodBar() { return segBar([["7", "7 days"], ["30", "30 days"], ["all", "All"]], ui.fp, "fp"); }
function vendorBar() { var vs = vendorsLive(); if (vs.length < 2) return ""; return segBar([[""].concat(["All vendors"])].concat(vs.map(function (v) { return [v.id, v.name]; })), ui.fv, "fv"); }
function goalCard(title, x, lines) { var g = grade(x); return '<div class="goal"><div class="small">' + title + '</div><b>' + (x == null ? "–" : p100(x)) + '</b><span class="pill ' + (g[0] === "mute" ? "" : g[0]) + '">' + g[1] + '</span><div class="small">' + lines + "</div></div>"; }
function vF4E() {
  var h = "", all = vm(ui.fv || null), vs = vendorsLive();
  if (ui.ftab === "overview") {
    var nk = {}; S.data.kitchens.forEach(function (k) { if (k.active !== "no") nk[k.id] = 1; });
    h += '<h1 class="title">Supplier pilot</h1><p class="small sub">' + plural(vs.length, "vendor", "vendors") + " · " + plural(Object.keys(nk).length, "kitchen", "kitchens") + "</p>" + periodBar();
    all = vm(null);
    h += '<div class="goals">' + goalCard("Deliveries", all.dScore, "On time " + p100(all.onTime) + " · Filled " + p100(all.fill)) + goalCard("Traceability", all.tScore, "Traced " + p100(all.traced) + " · Photo and GPS " + p100(all.evidence)) + "</div>";
    h += '<h2>Vendors</h2><div class="group">' + vs.map(function (v) { var m = vm(v.id); return '<button class="item tap" data-act="fvgo" data-id="' + esc(v.id) + '"><div class="grow"><b>' + esc(v.name) + '</b><div class="small">' + plural(Object.keys(m.kitchens).length, "kitchen", "kitchens") + " · " + plural(m.due, "order", "orders") + '</div><div class="pills">' + goalPill("Deliveries", m.dScore) + goalPill("Traceability", m.tScore) + '</div></div><span class="chev" aria-hidden="true">›</span></button>'; }).join("") + "</div>";
    var att = [];
    if (all.missed.length) att.push([plural(all.missed.length, "order", "orders") + " not delivered on the day", "deliveries"]);
    if (all.diffs.length) att.push([plural(all.diffs.length, "kitchen difference", "kitchen differences") + " reported", "deliveries"]);
    if (all.recalls) att.push([plural(all.recalls, "recall", "recalls") + " open", "trace"]);
    h += "<h2>Needs attention</h2>" + (att.length ? '<div class="group">' + att.map(function (t) { return '<button class="item tap" data-act="gotab" data-id="' + t[1] + '"><div class="grow">' + t[0] + '</div><span class="chev" aria-hidden="true">›</span></button>'; }).join("") + "</div>" : '<div class="empty">Nothing needs attention.</div>');
    h += '<p class="small">Each goal shows its weaker number. Deliveries: on time and kilos filled against the order, using the kitchen\'s own count where it has confirmed. Traceability: kilos traced to a registered farm, group or market, and collections with both GPS and a photo.' + dataDate() + "</p>";
  }
  if (ui.ftab === "deliveries") {
    h += '<h1 class="title">Deliveries</h1>' + vendorBar() + periodBar();
    h += '<div class="kpis"><div class="kpi"><b>' + all.due + '</b><span>Orders due</span></div><div class="kpi"><b>' + p100(all.onTime) + '</b><span>Delivered on the day</span></div><div class="kpi"><b>' + p100(all.fill) + '</b><span>Kilos filled</span></div><div class="kpi"><b>' + pct(all.kconf, all.delivered) + "</b><span>Checked by kitchens</span></div></div>";
    if (all.diffs.length) h += '<h2>Kitchen reported a difference</h2><div class="group">' + all.diffs.map(function (d) { return '<div class="item"><div class="grow"><b>' + esc(kit(d.kitchenId).name) + '</b><div class="small">' + esc(vendorName(d.vendorId)) + " · " + nice(d.date) + (d.kNote ? " · “" + esc(d.kNote) + "”" : "") + "</div></div></div>"; }).join("") + "</div>";
    if (all.missed.length) h += '<h2>Not delivered on the day</h2><div class="group">' + all.missed.map(function (a) { return '<div class="item"><div class="grow"><b>' + esc(kit(a.kitchenId).name) + '</b><div class="small">' + esc(vendorName(a.vendorId)) + " · ordered for " + nice(a.date) + "</div></div>" + statusPill(a.status) + "</div>"; }).join("") + "</div>";
    h += '<h2>By kitchen</h2><div class="group">';
    var ks = S.data.kitchens.filter(function (k) { return k.active !== "no" && (!ui.fv || k.vendorId === ui.fv); });
    if (!ks.length) h += '<div class="item"><div class="grow small">No kitchens for this vendor yet.</div></div>';
    ks.forEach(function (k) {
      var due = 0, on = 0, conf = 0, dl = 0, last = "";
      S.data.assignments.forEach(function (a) { if (a.kitchenId !== k.id || !inPeriod(a.date) || (ui.fv && a.vendorId && a.vendorId !== ui.fv)) return; due++; var d = a.deliveryId && by(S.data.deliveries, a.deliveryId); if (d && d.status === "delivered") { dl++; if (!isLate(d)) on++; if (d.kStatus) conf++; if (d.date > last) last = d.date; } });
      h += '<div class="item"><div class="grow"><b>' + esc(k.name) + '</b><div class="small">' + esc(vendorName(k.vendorId)) + (last ? " · last " + nice(last) : "") + '</div><div class="small">' + (due ? pct(on, due) + " on the day · " + pct(conf, dl) + " checked by the kitchen" : "No orders in this period") + "</div></div></div>";
    });
    h += "</div>";
  }
  if (ui.ftab === "trace") {
    h += '<h1 class="title">Traceability</h1>' + vendorBar() + periodBar();
    h += '<div class="kpis"><div class="kpi"><b>' + kg(all.loaded) + '</b><span>Delivered</span></div><div class="kpi"><b>' + p100(all.traced) + '</b><span>Traced to a registered source</span></div><div class="kpi"><b>' + pct(all.farm, all.loaded) + '</b><span>From farms or farmer groups</span></div><div class="kpi"><b>' + p100(all.evidence) + "</b><span>Collections with GPS and photo</span></div></div>";
    if (!ui.fv && vs.length > 1) h += '<h2>By vendor</h2><div class="group">' + vs.map(function (v) { var m = vm(v.id); return '<div class="item"><div class="grow"><b>' + esc(v.name) + '</b><div class="small">' + kg(m.loaded) + " · traced " + p100(m.traced) + " · photo and GPS " + p100(m.evidence) + (m.recalls ? " · " + plural(m.recalls, "open recall", "open recalls") : "") + "</div></div>" + goalPill("", m.tScore) + "</div>"; }).join("") + "</div>";
    var open = S.data.recalls.filter(function (r) { return r.status !== "Closed" && (!ui.fv || !r.vendorId || r.vendorId === ui.fv); });
    if (open.length) { h += "<h2>Open recalls</h2>"; open.forEach(function (r) { var aff = affected(r), last = (r.actions || []).slice(-1)[0]; h += '<div class="card"><b>' + esc(vendorName(r.vendorId)) + ": " + (r.scope === "lot" ? "one collection" : "source " + esc(r.ref)) + '</b><p class="small">Opened ' + niceTime(r.openedAt) + " · " + plural(aff.length, "delivery", "deliveries") + " affected · last step: " + esc(last ? last.what : "none yet") + "</p></div>"; }); }
    h += "<h2>Trace a delivery</h2>" + tracePicker(true);
  }
  if (ui.ftab === "impact") h += vImpact(null, true);
  if (ui.ftab === "assign") {
    h += '<h1 class="title">Assign suppliers</h1><div class="note">Preview for discussion with F4E. Nothing here is saved.</div><div class="card preview"><label for="f-s">Supplier</label><select id="f-s"><option>Your company</option><option>Supplier B (example)</option><option>Supplier C (example)</option></select><label for="f-k">Kitchen</label><select id="f-k">' + liveKitchens().map(function (k) { return '<option value="' + esc(k.id) + '">' + esc(k.name) + "</option>"; }).join("") + '</select><label for="f-d">Delivery date</label><input id="f-d" type="date" value="' + addDays(2) + '"><label for="f-n">Order</label><input id="f-n" placeholder="e.g. Tomato 450 kg, onion 300 kg" autocomplete="off"><div class="actions"><button class="btn primary" data-act="savef4e">Assign supplier</button></div></div><div class="group">' + ui.f4eAssign.map(function (f) { return '<div class="item"><div class="grow"><b>' + esc(f.supplier) + '</b><div class="small">' + esc(kit(f.kitchenId).name) + " · " + nice(f.date) + " · " + esc(f.note) + "</div></div></div>"; }).join("") + "</div>";
  }
  return h;
}
var F4E_TABS = [["overview", "Overview", "summary"], ["deliveries", "Deliveries", "truck"], ["trace", "Traceability", "trace"], ["impact", "Impact", "impact"]];

/* ---------------- settings ---------------- */
var OPNAME = { source: "New farm or market", lot: "Collection", load: "Truck load", deliver: "Delivery", assign: "New assignment", reassign: "Reassignment", recall: "Recall", recallAction: "Recall step", kconfirm: "Kitchen check" };
function vSettings() {
  var p = pending().length, r = refused();
  var h = (role() === "admin" ? backBtn("moreback") : backBtn("closeset")) + '<h1 class="title">Settings</h1><div class="group"><div class="item"><div class="grow"><b>' + esc(me().name) + '</b><div class="small">' + roleLabel(role()) + "</div></div></div>";
  h += '<div class="item"><div class="grow"><b>Sync</b><div class="small">Last synced ' + (S.lastSync ? niceTime(S.lastSync) : "never") + " · " + plural(p, "record", "records") + " waiting</div></div><button class=\"btn\" data-act=\"syncnow\">Sync now</button></div></div>";
  if (r.length) {
    h += '<h2>Records the server refused</h2><p class="small">These were not saved. Check them, then set them aside to clear this list. They stay on this phone.</p><div class="group">';
    r.forEach(function (o) { var d = o.data || {}; h += '<div class="item"><div class="grow"><b>' + esc(OPNAME[o.type] || o.type) + " " + esc(d.id || d.recallId || "") + '</b><div class="small flag">' + esc(o.error) + '</div><div class="small">' + niceTime(o.createdAt) + '</div></div><button class="btn" data-act="setaside" data-id="' + esc(o.opId) + '">Set aside</button></div>'; });
    h += "</div>";
  }
  if (role() === "admin") h += '<div class="group"><label class="item tap switch"><div class="grow"><b>Assign suppliers preview</b><div class="small">Show it in the F4E preview, for pitching</div></div><input type="checkbox" id="s-pitch" data-change="pitch"' + (ui.pitch ? " checked" : "") + "></label></div>";
  h += '<div class="actions"><button class="btn danger" data-act="logout">Log out</button></div><p class="small center">Lishatrace ' + esc(CFG.VERSION || "") + ". Records are saved on this phone first and sent when there is signal.</p>";
  return h;
}

/* ---------------- confirmation sheet ---------------- */
function vSheet() {
  var s = ui.sheet; if (!s) return "";
  return '<div class="scrim" data-act="closesheet"></div><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-t"><h2 id="sheet-t" class="mt0">' + esc(s.title) + "</h2>" + (s.html || "") + '<div class="btngrid"><button class="btn" data-act="closesheet">' + esc(s.cancel || "Cancel") + '</button><button class="btn ' + (s.danger ? "danger" : "primary") + '" data-act="sheetok">' + esc(s.ok) + "</button></div></div>";
}

/* ---------------- render ---------------- */
var ICONS = {
  home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  assign: '<path d="M5 4h14v16H5z M8 9h8 M8 13h8 M8 17h5"/>',
  trace: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
  recall: '<path d="M12 4l9 16H3z M12 10v4 M12 17v.5"/>',
  more: '<circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/>',
  summary: '<path d="M5 19V9 M12 19V5 M19 19v-7"/>',
  impact: '<path d="M12 20c-4-3-7-6-7-10a4 4 0 0 1 7-2 4 4 0 0 1 7 2c0 4-3 7-7 10z"/>',
  truck: '<path d="M3 7h11v9H3z M14 10h4l3 3v3h-7z"/><circle cx="7" cy="17.5" r="1.6"/><circle cx="17" cy="17.5" r="1.6"/>'
};
function tabbar(items, cur, act) {
  return '<nav class="tabbar" aria-label="Sections">' + items.map(function (t) { return '<button data-act="' + act + '" data-id="' + t[0] + '" aria-current="' + (cur === t[0] ? "page" : "false") + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[t[2]] + "</svg><span>" + t[1] + "</span></button>"; }).join("") + "</nav>";
}
function statusPillTop() {
  var n = pending().length, r = refused().length, st, cls;
  if (S.needLogin) { st = "Log in to send"; cls = "crit"; }
  else if (S.syncing) { st = "Sending…"; cls = "wait"; }
  else if (navigator.onLine === false) { st = n ? "Offline · " + n + " saved on phone" : "Offline"; cls = "mute"; }
  else if (n) { st = n + " waiting to send"; cls = "wait"; }
  else { st = "All sent"; cls = "ok"; }
  return '<span id="syncpill" class="spill ' + cls + '" role="status">' + st + (r ? " · " + r + " refused" : "") + "</span>";
}
function staleLine() {
  var off = navigator.onLine === false; if (!off && !S.syncErr) return "";
  return '<p class="small mute" id="stale">' + esc(off ? "" : S.syncErr + " ") + (S.lastSync ? "Showing data from " + niceTime(S.lastSync) + "." : "No data on this phone yet.") + "</p>";
}
function topBar() {
  return '<header class="top"><div class="brand"><b>Lishatrace</b>' + statusPillTop() + (role() === "admin" ? "" : '<button class="btn ghost iconbtn" data-act="settings" aria-label="Settings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg></button>') + "</div>" + staleLine() + "</header>";
}
function notLoaded() { return '<h1 class="title">' + (S.syncing ? "Loading your data…" : "Your data is not on this phone yet") + '</h1><div class="card"><p>' + (S.syncing ? "This can take a minute on a slow connection." : "Lishatrace needs signal once to fetch it. Check your signal or data bundle, then try again.") + '</p><div class="actions"><button class="btn primary" data-act="syncnow">Try again</button></div></div>'; }
function render() {
  var app = document.getElementById("app");
  var keep = {}; app.querySelectorAll("input:not([type=file]),select,textarea").forEach(function (i) { if (i.id && !i.getAttribute("data-change")) keep[i.id] = i.type === "checkbox" ? i.checked : i.value; });
  var ae = document.activeElement, inApp = ae && app.contains(ae), focus = inApp && ae.id, fAct = inApp && ae.getAttribute("data-act"), fId = inApp && ae.getAttribute("data-id");
  var body, bar = "";
  if (!S.session) { app.innerHTML = vLogin(); document.body.className = ""; document.title = "Log in · Lishatrace"; }
  else {
    if (ui.settings) body = vSettings();
    else if (role() !== "staff" && role() !== "broker" && !S.lastSync) body = notLoaded();
    else if (role() === "admin" && !isForm() && ui.screen !== "note") {
      if (ui.asF4E) { body = '<div class="note">This is F4E\'s dashboard, showing only your data. F4E sees every vendor side by side. <button class="linkbtn" data-act="exitf4e">Back to my dashboard</button></div>' + vF4E(); var ft = F4E_TABS.slice(); if (ui.pitch) ft.push(["assign", "Suppliers", "assign"]); bar = tabbar(ft, ui.ftab, "ftab"); }
      else {
        body = ui.tab === "home" ? vAdminHome() : ui.tab === "assign" ? vAssign() : ui.tab === "trace" ? '<h1 class="title">Trace a delivery</h1>' + tracePicker(false) : ui.tab === "recall" ? vRecall() : vMore();
        bar = tabbar([["home", "Today", "home"], ["assign", "Assign", "assign"], ["trace", "Trace", "trace"], ["recall", "Recall", "recall"], ["more", "More", "more"]], ui.tab, "tab");
      }
    }
    else if (role() === "f4e") { body = vF4E(); bar = tabbar(F4E_TABS, ui.ftab, "ftab"); }
    else if (role() === "kitchen") body = vKitchen();
    else if (ui.screen === "collect") body = vCollect();
    else if (ui.screen === "newsource") body = vNewSource();
    else if (ui.screen === "load") body = vLoad();
    else if (ui.screen === "deliver") body = vDeliver();
    else if (ui.screen === "note") body = vNote();
    else body = doneBanner() + vStaffHome();
    if (S.needLogin && !ui.settings) body = vRelogin() + body;
    app.innerHTML = topBar() + '<main class="main">' + body + "</main>" + bar + vSheet();
    document.body.className = (bar ? "hasbar" : "") + (ui.sheet ? " locked" : "");
    if (ui.sheet) app.querySelectorAll(".top,.main,.tabbar").forEach(function (n) { n.inert = true; });
    if (isForm()) applyFields();
    var t = app.querySelector("main h1"); document.title = (t ? t.textContent + " · " : "") + "Lishatrace";
  }
  Object.keys(keep).forEach(function (k) { var n = document.getElementById(k); if (!n) return; if (n.type === "checkbox") n.checked = keep[k]; else n.value = keep[k]; });
  placeErr();
  app.querySelectorAll(".seg").forEach(function (g) { var on = g.querySelector("[aria-pressed=true]"); if (on && on.offsetLeft + on.offsetWidth > g.clientWidth) g.scrollLeft = on.offsetLeft - 16; });
  var f = focus ? document.getElementById(focus) : fAct ? app.querySelector('[data-act="' + fAct + '"]' + (fId ? '[data-id="' + fId + '"]' : "")) : null;
  if (f && !ui.sheet) f.focus({ preventScroll: true });
}
/* Status changes while someone is typing only touch the status pill. */
function softRender() {
  if (!S.session) return;
  var a = document.activeElement;
  if (acting || isForm() || ui.sheet || (a && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) {
    var p = document.getElementById("syncpill"), top = document.querySelector(".top"), st = document.getElementById("stale"); if (p) p.outerHTML = statusPillTop();
    if (st) st.remove(); if (top) top.insertAdjacentHTML("beforeend", staleLine());
    return;
  }
  render();
}
var acting = false;
function say(msg) { var n = document.getElementById("say"); if (n) { n.textContent = ""; setTimeout(function () { n.textContent = msg; }, 60); } }
/* A new screen: start at the top, move focus to its heading, and give it its own address. */
function fresh() {
  document.getElementById("app").innerHTML = ""; render(); window.scrollTo(0, 0); syncUrl();
  var t = document.querySelector("main h1"); if (t && S.session) { t.tabIndex = -1; t.focus({ preventScroll: true }); }
  if (ui.done) say(ui.done.title);
}

/* ---------------- addresses and the phone's Back button ----------------
   Tabs replace each other; screens opened from a tab sit one step deeper, so Back returns to where you were. */
var upTo = null;
function routeOf() {
  if (!S.session) return "#/";
  if (ui.settings) return "#/settings";
  if (isForm()) return "#/" + ui.screen + (ui.screen === "load" ? "/" + ui.draft.asg : ui.screen === "deliver" ? "/" + ui.draft.dn : "");
  if (ui.screen === "note") return "#/note/" + ui.noteId;
  if (role() === "f4e") return "#/f4e/" + ui.ftab;
  if (role() === "admin") return ui.asF4E ? "#/f4e/" + ui.ftab : "#/" + ui.tab + (ui.tab === "more" && ui.more ? "/" + ui.more : "");
  return "#/home";
}
function curDepth() { return (history.state && history.state.d) || 0; }
function depthOf() {
  if (!S.session) return 0;
  var base = role() === "admin" ? (ui.asF4E ? 2 : ui.tab === "home" ? 0 : ui.tab === "more" && ui.more ? 2 : 1) : role() === "f4e" ? (ui.ftab === "overview" ? 0 : 1) : 0;
  if (ui.settings || isForm() || ui.screen === "note") return base + (ui.screen === "newsource" && !ui.settings ? 2 : 1);
  return base;
}
function syncUrl() {
  var r = routeOf(), d = curDepth(), nd = depthOf();
  if (upTo) { upTo = { r: r, d: nd }; return; }
  if (r === location.hash && nd === d) return;
  if (nd > d) history.pushState({ d: d + 1 }, "", r);
  else if (nd === d) history.replaceState({ d: nd }, "", r);
  else { upTo = { r: r, d: nd }; history.go(nd - d); }
}
function openRoute(hash) {
  var p = String(hash || "").replace(/^#\/?/, "").split("/"), a = p[0], id = decodeURIComponent(p[1] || ""), adm = role() === "admin";
  var field = adm || role() === "staff" || role() === "broker";
  ui.settings = false; ui.err = ""; ui.sheet = null; ui.done = null; ui.asF4E = false;
  if (a === "settings") { ui.settings = true; return; }
  if (field && a === "collect") { if (ui.screen !== "newsource") ui.draft = {}; ui.screen = "collect"; return startFix(); }
  if (field && a === "newsource") { ui.screen = "newsource"; return startFix(); }
  if (field && a === "load" && by(S.data.assignments, id)) { if (ui.draft.asg !== id) ui.draft = { asg: id }; ui.screen = "load"; return; }
  if (field && a === "deliver" && by(S.data.deliveries, id)) { if (ui.draft.dn !== id) ui.draft = { dn: id }; ui.screen = "deliver"; return startFix(); }
  if (field && a === "note" && by(S.data.deliveries, id)) { ui.noteId = id; ui.noteBack = adm ? "notebackadmin" : "home"; ui.screen = "note"; return; }
  ui.screen = "home"; ui.draft = {}; clearDraft();
  if (a === "f4e" && (adm || role() === "f4e")) { ui.asF4E = adm; if (adm) { ui.tab = "more"; ui.more = ""; } ui.ftab = F4E_TABS.some(function (t) { return t[0] === id; }) ? id : "overview"; return; }
  if (adm) { ui.tab = ["home", "assign", "trace", "recall", "more"].indexOf(a) >= 0 ? a : "home"; ui.more = ui.tab === "more" && ["sources", "impact", "activity", "field"].indexOf(id) >= 0 ? id : ""; }
}
window.addEventListener("popstate", function (e) {
  if (upTo) { var u = upTo; upTo = null; history.replaceState({ d: u.d }, "", u.r); return; }
  if (!S.session) return;
  if (acting || ui.sheet || (isDirty() && !(ui.screen === "newsource" && location.hash === "#/collect"))) {
    history.pushState({ d: ((e.state && e.state.d) || 0) + 1 }, "", routeOf());
    if (acting) return;
    return ui.sheet ? A.closesheet() : askLeave();
  }
  if (ui.screen === "newsource") captureFields();
  openRoute(location.hash); fresh();
});
function askLeave() { captureFields(); openSheet({ title: "Leave without saving?", html: "<p>What you entered on this screen will be lost.</p>", ok: "Discard and leave", cancel: "Keep editing", danger: true, run: "dohome" }); }
function go(screen) {
  ui.screen = screen; ui.err = ""; ui.photoErr = ""; ui.settings = false;
  if (FORM_SCREENS.indexOf(screen) < 0) clearDraft();
  fresh();
}
function keepCollect() { if (document.getElementById("c-source")) { ui.draft.source = val("c-source"); } captureFields(); }
function openSheet(s) { ui.back = document.activeElement && [document.activeElement.getAttribute("data-act"), document.activeElement.getAttribute("data-id")]; ui.sheet = s; render(); var b = document.querySelector(s.danger ? ".sheet .btn[data-act=closesheet]" : ".sheet .btn.primary"); if (b) b.focus(); }

/* ---------------- actions ---------------- */
var A = {
  login: function () {
    var name = val("l-name"), pin = val("l-pin");
    if (!name) return fail("Enter your name.", "l-name");
    if (!pin) return fail("Enter your PIN.", "l-pin");
    ui.err = ""; ui.busy = true; ui.lastName = name; kvSet("lastName", name).catch(function () {}); render();
    return api({ action: "login", name: name, pin: pin }).then(function (j) {
      S.session = { token: j.token, me: j.me }; S.needLogin = false;
      return kvSet("session", S.session).then(pullData);
    }).then(function () { ui.busy = false; ui.screen = "home"; ui.tab = "home"; fresh(); sync(); })
      .catch(function (e) { ui.busy = false; if (S.session) { fresh(); return sync(); } fail(navigator.onLine === false ? "No signal. The first login needs a connection." : e.message, "l-pin"); });
  },
  relogin: function () {
    var pin = val("r-pin"); if (!pin) { ui.reErr = "Enter your PIN."; return render(); }
    ui.reErr = "";
    return api({ action: "login", name: me().name, pin: pin }).then(function (j) {
      S.session.token = j.token; S.session.me = j.me; S.needLogin = false;
      return kvSet("session", S.session);
    }).then(function () { toast("Logged in. Sending your records…"); render(); sync(); })
      .catch(function (e) { ui.reErr = e.message; render(); });
  },
  logout: function () {
    var p = pending().length;
    if (p) { openSheet({ title: "Records not sent yet", html: '<p>' + plural(p, "record is", "records are") + " still on this phone. Connect to signal and let them send before you log out, or they will be lost.</p>", ok: "Log out anyway", danger: true, run: "dologout" }); return; }
    if (navigator.onLine === false) { openSheet({ title: "Log out with no signal?", html: "<p>You will not be able to log in again until this phone has signal.</p>", ok: "Log out", danger: true, run: "dologout" }); return; }
    A.dologout();
  },
  dologout: function () {
    return Promise.all([kvDel("session"), kvDel("server"), kvDel("draft"), kvDel("lastSync")].concat(S.outbox.map(function (o) { return obDel(o.opId); }))).then(function () { S.session = null; S.server = emptyData(); S.data = emptyData(); S.outbox = []; S.needLogin = false; ui.settings = false; ui.sheet = null; ui.done = null; ui.err = ""; ui.screen = "home"; ui.tab = "home"; ui.more = ""; ui.ftab = "overview"; ui.fv = ""; ui.kOpen = null; ui.asF4E = false; ui.trace = null; S.lastSync = ""; fresh(); });
  },
  setaside: function (id) {
    var o = S.outbox.filter(function (x) { return x.opId === id; })[0]; if (!o) return;
    kvGet("setaside").then(function (list) { list = list || []; list.push(o); return kvSet("setaside", list); }).then(function () { return obDel(id); }).then(function () { S.outbox = S.outbox.filter(function (x) { return x.opId !== id; }); rebuild(); render(); toast("Set aside"); });
  },
  syncnow: function () {
    if (navigator.onLine === false) return toast("No signal. Your records are safe on this phone.");
    S.retryMs = 0; return sync().then(function () { toast(S.needLogin ? "Log in again to send" : S.syncErr ? "Could not reach the server" : "All sent and up to date"); });
  },
  settings: function () { keepCollect(); saveDraft(); ui.settings = true; fresh(); },
  closeset: function () { ui.settings = false; fresh(); },
  tab: function (id) { ui.tab = id; ui.more = ""; ui.err = ""; ui.done = null; ui.screen = "home"; ui.settings = false; fresh(); },
  more: function (id) { if (id === "settings") { ui.settings = true; return fresh(); } if (id === "f4e") { ui.asF4E = true; ui.ftab = "overview"; return fresh(); } ui.more = id; fresh(); },
  fp: function (id) { ui.fp = id; render(); },
  fv: function (id) { ui.fv = id || ""; render(); },
  shareimpact: function () {
    var t = impactText(impactData(role() === "f4e" && ui.fv ? ui.fv : null));
    if (navigator.share) { navigator.share({ title: "Lishatrace impact", text: t }).catch(function () {}); return; }
    try { navigator.clipboard.writeText(t).then(function () { toast("Copied. Paste it into an email or WhatsApp."); }, function () { toast("This phone blocked copying. Use Print or save as PDF."); }); } catch (e) { toast(t); }
  },
  printimpact: function () { window.print(); },
  gotab: function (id) { ui.ftab = id; fresh(); },
  fvgo: function (id) { ui.fv = id; ui.ftab = "deliveries"; fresh(); },
  togglepin: function () { ui.showPin = !ui.showPin; render(); },
  kok: function (id) { var d = by(S.data.deliveries, id); if (!d) return; var acc = {}; CROPS.forEach(function (c) { if (d.crops && d.crops[c.id]) acc[c.id] = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : num(d.crops[c.id]); }); return queue("kconfirm", { id: id, accepted: acc, note: "", differs: false, t: stamp() }).then(function () { ui.done = { title: "Thank you. Delivery confirmed", detail: vendorName(d.vendorId) + ", " + nice(d.date) }; fresh(); }); },
  kdiff: function (id) { ui.kOpen = id; ui.err = ""; render(); },
  kcancel: function () { ui.kOpen = null; ui.err = ""; render(); },
  ksend: function (id) {
    var d = by(S.data.deliveries, id); if (!d) return; var acc = {}, differs = false, bad = "", at = "";
    CROPS.forEach(function (c) { if (!(d.crops && d.crops[c.id])) return; var raw = val("kq-" + c.id); if (raw === "") { if (!bad) { bad = "Enter the kilos you received of " + c.name + "."; at = "kq-" + c.id; } return; } var v = num(raw); acc[c.id] = v; var ref = d.accepted && d.accepted[c.id] != null ? num(d.accepted[c.id]) : num(d.crops[c.id]); if (Math.abs(v - ref) > Math.max(0.5, ref * 0.02)) differs = true; });
    var note = val("k-note");
    if (!bad && differs && !note) { bad = "Add a short note about what was different."; at = "k-note"; }
    if (!bad && /[<>]/.test(note)) { bad = "The note cannot contain < or >."; at = "k-note"; }
    if (bad) return fail(bad, at);
    return queue("kconfirm", { id: id, accepted: acc, note: note, differs: differs, t: stamp() }).then(function () { ui.kOpen = null; ui.err = ""; ui.done = { title: differs ? "Difference sent to F4E and the supplier" : "Thank you. Delivery confirmed", detail: vendorName(d.vendorId) + ", " + nice(d.date) }; fresh(); });
  },
  moreback: function () { ui.more = ""; ui.settings = false; ui.screen = "home"; fresh(); },
  ftab: function (id) { ui.ftab = id; fresh(); },
  exitf4e: function () { ui.asF4E = false; ui.tab = "more"; fresh(); },
  hidedone: function () { ui.done = null; render(); },
  home: function () { if (isDirty()) return askLeave(); A.dohome(); },
  dohome: function () { ui.sheet = null; ui.draft = {}; ui.done = null; go("home"); },
  collect: function () { if (ui.screen === "newsource") captureFields(); else ui.draft = {}; ui.done = null; go("collect"); saveDraft(); startFix(); },
  newsource: function () { keepCollect(); saveDraft(); go("newsource"); if (!ui.fix || ui.fix.state !== "ok") startFix(); },
  pickcrop: function (id) { keepCollect(); ui.draft.crop = id; ui.done = null; saveDraft(); render(); var k = document.getElementById("c-kg"); if (k && !k.value) k.focus(); },
  retryfix: function () { startFix(); showFix(); },
  takephoto: function (id) { keepCollect(); saveDraft(); var inp = document.getElementById(id); if (inp) { inp.value = ""; inp.click(); } },
  rmphoto: function () { keepCollect(); ui.draft.photo = ""; saveDraft(); render(); },
  savesource: function () {
    var name = val("n-name"), county = val("n-county"), ward = val("n-ward"), type = val("n-type");
    if (!name || !county || !ward) return !name ? fail("Enter the name.", "n-name") : !county ? fail("Choose the county.", "n-county") : fail("Enter the ward or market place.", "n-ward");
    if (/[<>]/.test(name + ward + val("n-phone"))) return fail("Names cannot contain < or >.", /[<>]/.test(name) ? "n-name" : /[<>]/.test(ward) ? "n-ward" : "n-phone");
    if (!document.getElementById("n-consent").checked) return fail("Read the consent sentence to them and tick the box.", "n-consent");
    var f = ui.fix && ui.fix.state === "ok" ? ui.fix : {};
    var id = uid(type === "market" ? "M" : "F");
    var keepDraft = { source: id, crop: ui.draft.crop, photo: ui.draft.photo, f: { "c-source": id, "c-kg": (ui.draft.f || {})["c-kg"] || "" } };
    return queue("source", { id: id, name: name, phone: val("n-phone"), type: type, gender: type === "farm" ? val("n-gender") : "", county: county, ward: ward, lat: f.lat || "", lng: f.lng || "", consent: "yes", consentText: CONSENT_TEXT }).then(function () {
      ui.draft = keepDraft; ui.done = { title: name + " added", detail: "Now record what you collected." }; go("collect"); saveDraft();
    });
  },
  savelot: function (_, el) {
    keepCollect(); var d = ui.draft, k = num(val("c-kg"));
    if (!d.source) return fail("Choose the farm or market.", "c-source");
    if (!d.crop) return fail("Tap the item you collected.", "c-crop");
    if (!(k > 0)) return fail("Enter the kilos.", "c-kg");
    if (k > 20000) return fail("That is more than 20,000 kg. Check the kilos.", "c-kg");
    return waitFix().then(function (f) {
      f = f || {};
      var id = uid("L"), photo = photoKind(d.photo) === "data" ? d.photo : "";
      return queue("lot", { id: id, sourceId: d.source, crop: d.crop, kg: k, date: today(), time: stamp(), lat: f.lat || "", lng: f.lng || "", acc: f.acc || "", photo: photo }).then(function () {
        ui.done = { title: "Saved: " + k + " kg " + crop(d.crop).name.toLowerCase() + " from " + src(d.source).name, detail: photo ? "With photo. It sends when there is signal." : "Without a photo." };
        ui.draft = { source: d.source }; ui.err = ""; saveDraft(); fresh(); startFix();
      });
    });
  },
  load: function (id) { ui.draft = { asg: id }; ui.done = null; go("load"); saveDraft(); },
  saveload: function (_, el) {
    var a = by(S.data.assignments, ui.draft.asg), lines = [], bad = "", at = "";
    document.querySelectorAll("input[data-lot]").forEach(function (inp) { var v = num(inp.value), lot = by(S.data.lots, inp.getAttribute("data-lot")); if (v > lotLeft(lot) + 0.001 && !bad) at = inp.id, bad = src(lot.sourceId).name + " has only " + lotLeft(lot) + " kg left."; if (v > 0) lines.push({ lotId: lot.id, kg: v }); });
    if (bad) return fail(bad, at);
    if (!lines.length) return fail("Enter the kilos for at least one farm or market.", (document.querySelector("input[data-lot]") || {}).id);
    var f = ui.fix && ui.fix.state === "ok" ? ui.fix : {};
    var id = uid("DN"), total = lines.reduce(function (t, l) { return t + l.kg; }, 0);
    return queue("load", { id: id, assignmentId: a.id, kitchenId: a.kitchenId, date: a.date, lines: lines, loadTime: stamp(), loadLat: f.lat || "", loadLng: f.lng || "", loadPhoto: photoKind(ui.draft.photo) === "data" ? ui.draft.photo : "" }).then(function () {
      ui.done = { title: "Loaded " + kg(total) + " for " + kit(a.kitchenId).name, detail: "Tap Deliver at kitchen when you arrive." }; ui.draft = {}; go("home");
    });
  },
  deliver: function (id) { ui.draft = { dn: id }; ui.done = null; go("deliver"); saveDraft(); startFix(); },
  savedeliver: function () {
    var d = by(S.data.deliveries, ui.draft.dn), acc = {}, rej = {}, bad = "", at = "", recv = val("d-recv"), lines = [];
    CROPS.forEach(function (c) {
      var L = loadedKg(d, c.id); if (!L) return; var raw = val("dv-" + c.id), a = num(raw);
      if (raw === "" && !bad) at = "dv-" + c.id, bad = "Enter the kilos accepted for " + c.name + ".";
      if (a > L + 0.001 && !bad) at = "dv-" + c.id, bad = "Accepted " + c.name + " cannot be more than the " + L + " kg loaded.";
      acc[c.id] = a;
      if (a < L - 0.001) { var r = val("dr-" + c.id); if (!r && !bad) at = "dr-" + c.id, bad = "Choose why " + c.name + " was rejected."; rej[c.id] = { kg: Math.round((L - a) * 10) / 10, reason: r }; }
      lines.push('<div class="item"><div class="grow">' + cropDot(c) + "<b>" + esc(c.name) + '</b><div class="small">' + L + " kg loaded" + (a < L - 0.001 ? " · " + (Math.round((L - a) * 10) / 10) + " kg rejected (" + esc(rej[c.id].reason || "?") + ")" : "") + '</div></div><div class="kgv">' + a + " kg</div></div>");
    });
    if (!recv && !bad) at = "d-recv", bad = "Enter the name of the kitchen staff who received.";
    if (/[<>]/.test(recv) && !bad) at = "d-recv", bad = "The name cannot contain < or >.";
    if (bad) return fail(bad, at);
    ui.err = ""; captureFields(); saveDraft();
    ui.pendingDeliver = { d: d, acc: acc, rej: rej, recv: recv };
    openSheet({ title: "Confirm delivery to " + kit(d.kitchenId).name, html: '<div class="group">' + lines.join("") + '</div><p class="small">Received by ' + esc(recv) + ". " + (photoKind(ui.draft.photo) === "data" ? "With photo." : "No photo.") + " Once confirmed, this cannot be changed.</p>", ok: "Confirm delivery", run: "dodeliver", cancel: "Edit" });
  },
  dodeliver: function () {
    var p = ui.pendingDeliver; if (!p) return;
    var d = p.d; S.prefs.receivers[d.kitchenId] = p.recv; kvSet("prefs", S.prefs).catch(function () {});
    return waitFix().then(function (f) {
      f = f || {};
      return queue("deliver", { id: d.id, assignmentId: d.assignmentId, receiver: p.recv, recvTime: stamp(), recvLat: f.lat || "", recvLng: f.lng || "", accepted: p.acc, rejected: p.rej, recvPhoto: photoKind(ui.draft.photo) === "data" ? ui.draft.photo : "" });
    }).then(function () { ui.sheet = null; ui.pendingDeliver = null; ui.done = { title: "Delivery confirmed", detail: "Share the note with the kitchen if they want a copy." }; ui.draft = {}; ui.noteId = d.id; ui.noteBack = "home"; go("note"); });
  },
  opennote: function (id) { if (!id) return; ui.noteId = id; ui.noteBack = role() === "admin" ? "notebackadmin" : "home"; ui.done = null; go("note"); },
  notebackadmin: function () { ui.screen = "home"; fresh(); },
  sharenote: function (id) {
    var t = noteText(by(S.data.deliveries, id));
    if (navigator.share) { navigator.share({ title: "Delivery note", text: t }).catch(function () {}); return; }
    var p = document.getElementById("notetext"); p.textContent = t; p.hidden = false;
    try { navigator.clipboard.writeText(t).then(function () { toast("Copied. Paste it into WhatsApp."); }, function () { toast("Select the text below and copy it."); }); } catch (e) { toast("Select the text below and copy it."); }
  },
  saveasg: function () {
    var q = {}, t = 0; CROPS.forEach(function (c) { var v = num(val("a-q-" + c.id)); if (v > 0) { q[c.id] = v; t += v; } });
    if (!val("a-d")) return fail("Choose the delivery date.", "a-d");
    if (!val("a-s")) return fail("Add staff or brokers in the Staff tab of the sheet first.", "a-s");
    if (!t) return fail("Enter kilos for at least one item.", "a-q-" + CROPS[0].id);
    var rec = { id: uid("A"), kitchenId: val("a-k"), date: val("a-d"), assignee: val("a-s") };
    CROPS.forEach(function (c) { rec[c.id] = q[c.id] || ""; });
    return queue("assign", rec).then(function () { ui.err = ""; ui.done = { title: kit(rec.kitchenId).name + " assigned to " + stf(rec.assignee).name, detail: nice(rec.date) + " · " + kg(t) }; fresh(); });
  },
  openre: function (id) { ui.openRe = id; ui.reErrA = ""; render(); },
  cancelre: function () { ui.openRe = null; render(); },
  askreassign: function (id) {
    var a = by(S.data.assignments, id), to = val("rs-" + id), why = val("rr-" + id);
    if (!a) return;
    if (!to) { ui.reErrA = "There is nobody else to move this delivery to."; return render(); }
    if (!why) { ui.reErrA = "Add a short reason."; return render(); }
    ui.pendingRe = { id: id, to: to, why: why };
    openSheet({ title: "Move this delivery?", html: "<p>" + esc(kit(a.kitchenId).name) + ", " + nice(a.date) + ", moves from <b>" + esc(stf(a.assignee).name) + "</b> to <b>" + esc(stf(to).name) + "</b>." + (a.status === "loaded" ? " The truck is already loaded, so " + esc(stf(to).name) + " will deliver it." : "") + "</p>", ok: "Reassign", run: "doreassign" });
  },
  doreassign: function () {
    var p = ui.pendingRe; ui.sheet = null; if (!p) return; var a = by(S.data.assignments, p.id), from = stf(a.assignee).name;
    return queue("reassign", { id: p.id, to: p.to, reason: p.why, t: stamp() }).then(function () { ui.openRe = null; ui.done = { title: "Moved from " + from + " to " + stf(p.to).name, detail: p.why }; fresh(); });
  },
  saverecall: function () {
    var why = val("r-why"), ref = val("r-ref");
    if (!why) return fail("Enter the reason for the recall.", "r-why");
    if (/[<>]/.test(why)) return fail("The reason cannot contain < or >.", "r-why");
    if (!ref) return fail("Choose what is being recalled.", "r-ref");
    return queue("recall", { id: uid("RC"), scope: ui.rdraft.scope, ref: ref, reason: why, openedAt: stamp() }).then(function () { ui.err = ""; toast("Recall opened. This produce can no longer be loaded."); fresh(); });
  },
  ract: function (id, el) {
    var what = el.getAttribute("data-what"), n = val("rn-" + id);
    if (/[<>]/.test(n)) { toast("The note cannot contain < or >."); return; }
    return queue("recallAction", { recallId: id, t: stamp(), what: what + (n ? ": " + n : "") }).then(function () { toast(what); fresh(); });
  },
  askclose: function (id) { ui.pendingClose = { id: id, note: val("rn-" + id) }; openSheet({ title: "Close this recall?", html: "<p>Closing means the problem is resolved. The farm or collection can be loaded again.</p>", ok: "Close recall", danger: true, run: "doclose" }); },
  doclose: function () {
    var p = ui.pendingClose; ui.sheet = null; if (!p) return;
    var chain = p.note ? queue("recallAction", { recallId: p.id, t: stamp(), what: "Note: " + p.note }) : Promise.resolve();
    return chain.then(function () { return queue("recallAction", { recallId: p.id, t: stamp(), what: "Closed" }); }).then(function () { toast("Recall closed"); fresh(); });
  },
  closesheet: function () { ui.sheet = null; render(); var b = ui.back && ui.back[0] && document.querySelector('[data-act="' + ui.back[0] + '"]' + (ui.back[1] ? '[data-id="' + ui.back[1] + '"]' : "")); if (b) b.focus({ preventScroll: true }); },
  sheetok: function () { var s = ui.sheet; if (s && A[s.run]) return A[s.run](); },
  savef4e: function () { ui.f4eAssign.unshift({ supplier: val("f-s"), kitchenId: val("f-k"), date: val("f-d"), note: val("f-n") || "Fresh produce" }); toast("Preview only. Nothing was saved."); render(); }
};

document.addEventListener("click", function (e) {
  var el = e.target.closest("[data-act]"); if (!el || el.disabled) return;
  var f = A[el.getAttribute("data-act")]; if (!f) return; e.preventDefault(); if (acting || el.getAttribute("aria-busy")) return;
  var html = el.innerHTML, p = f(el.getAttribute("data-id"), el); if (!p || !p.then) return;
  // Saving holds the screen; waiting for the network must never stop someone working.
  var act = el.getAttribute("data-act"); acting = act !== "syncnow" && act !== "relogin";
  if (el.isConnected && el.classList.contains("btn")) { el.setAttribute("aria-busy", "true"); el.textContent = el.getAttribute("data-act") === "syncnow" ? "Sending…" : el.getAttribute("data-act") === "relogin" ? "Logging in…" : "Saving…"; }
  function end() { acting = false; if (el.isConnected && el.getAttribute("aria-busy")) { el.removeAttribute("aria-busy"); el.innerHTML = html; } }
  p.then(end, function (err) { end(); ui.sheet = null; ui.err = (err && err.message) || "Not saved. Try again."; ui.errAt = ""; render(); toast(ui.err); });
});
document.addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !S.session && (e.target.id === "l-pin" || e.target.id === "l-name") && !ui.busy) A.login();
  if (e.key === "Enter" && e.target.id === "r-pin") { var rb = document.querySelector("[data-act=relogin]"); if (rb) rb.click(); }
  if (e.key === "Tab" && ui.sheet) { var bs = document.querySelectorAll(".sheet button"), a0 = bs[0], a1 = bs[bs.length - 1]; if (e.shiftKey ? document.activeElement === a0 : document.activeElement === a1) { e.preventDefault(); (e.shiftKey ? a1 : a0).focus(); } }
  if (e.key === "Escape" && ui.sheet && !acting) A.closesheet();
});
document.addEventListener("input", function (e) { if (!(e.target.closest && e.target.closest("#app"))) return; if (ui.err) clearErr(); if (isForm()) saveDraftSoon(); });
document.addEventListener("change", function (e) {
  var el = e.target, c = el.getAttribute && el.getAttribute("data-change");
  if (c === "tk") { ui.trace.k = el.value; ui.trace.d = ""; render(); }
  else if (c === "td") { ui.trace.d = el.value; render(); }
  else if (c === "tc") { ui.trace.c = el.value; render(); }
  else if (c === "rscope") { ui.rdraft.scope = el.value; render(); }
  else if (c === "pitch") { ui.pitch = el.checked; }
  else if (el.getAttribute && el.getAttribute("data-photo") && el.files && el.files[0]) {
    keepCollect();
    ui.photoBusy = true; ui.photoErr = ""; ui.err = ""; render();
    compress(el.files[0]).then(function (p) {
      ui.photoBusy = false; ui.draft.photo = p; saveDraft(); render();
    }, function (err) {
      ui.photoBusy = false; ui.photoErr = "Could not read that photo (" + ((err && err.message) || "unknown error") + "). Tap Take photo to try again."; render();
    });
  } else if (isForm()) saveDraftSoon();
});
window.addEventListener("online", function () { S.retryMs = 0; sync(); });
window.addEventListener("offline", softRender);
window.addEventListener("pagehide", function () { captureFields(); saveDraft(); });
document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible" && S.session) sync(); else if (document.visibilityState === "hidden") { captureFields(); saveDraft(); } });

/* ---------------- start ---------------- */
function boot() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  Promise.all([kvGet("session"), kvGet("server"), kvGet("lastSync"), obAll(), kvGet("prefs"), kvGet("lastName")]).then(function (r) {
    ui.lastName = r[5] || "";
    // A personal link (?u=Name) fills in the name, so people only type their PIN.
    try { var qu = new URLSearchParams(location.search).get("u"); if (qu && !r[0]) ui.lastName = qu.slice(0, 60); } catch (e) {}
    S.session = r[0] || null; S.server = r[1] || emptyData(); S.lastSync = r[2] || ""; S.outbox = (r[3] || []).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    S.prefs = r[4] || { receivers: {} }; if (!S.prefs.receivers) S.prefs.receivers = {};
    if (S.session && String(S.session.token || "").split(".").length !== 3) S.needLogin = true;
    rebuild();
    var from = location.hash, deep = history.state && history.state.d != null;
    if (!deep) history.replaceState({ d: 0 }, "", role() === "f4e" ? "#/f4e/overview" : S.session ? "#/home" : "#/");
    return kvGet("draft").then(function (dr) {
      if (S.session && dr && dr.who === S.session.me.id && Date.now() - dr.t < 3 * 3600000 && FORM_SCREENS.indexOf(dr.screen) >= 0) {
        ui.screen = dr.screen; ui.draft = dr.draft || {};
        if (dr.screen !== "load") startFix();
        render(); toast(ui.draft.photo ? "Your unsaved record and photo are back" : "Your unsaved record is back");
        syncUrl();
      } else { if (S.session) openRoute(from); render(); syncUrl(); }
      if (S.session) sync();
    });
  }).catch(function (e) {
    if (window.console) console.error("Lishatrace start failed", e);
    document.getElementById("app").innerHTML = '<p style="padding:24px">This browser cannot store data. Open Lishatrace in Chrome.</p>';
  });
}
boot();
})();

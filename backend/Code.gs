/**
 * Lishatrace pilot backend. Google Apps Script bound to the "Lishatrace Pilot Data" Sheet.
 *
 * One-time setup:
 *   1. In the Sheet: Extensions > Apps Script. Replace everything with this file. Save.
 *   2. Choose the function "setup" in the toolbar and click Run. Approve the permissions.
 *   3. Deploy > New deployment > type "Web app". Execute as: Me. Who has access: Anyone.
 *      Copy the Web app URL and send it to Claude.
 *
 * The app sends every request as a POST with a JSON body. Records are never deleted;
 * every change is written to the Log tab with who did it and when.
 */

// New columns are only ever added at the end, so older rows stay aligned.
// A blank vendorId means the first vendor (V01), which owned all data before vendors existed.
var TABS = {
  Vendors: ['id', 'name', 'contact', 'active'],
  Staff: ['id', 'name', 'role', 'pin', 'active', 'vendorId', 'kitchenId'],
  Kitchens: ['id', 'name', 'ward', 'schools', 'active', 'population', 'vendorId'],
  Sources: ['id', 'name', 'phone', 'type', 'gender', 'county', 'ward', 'lat', 'lng', 'consent', 'createdBy', 'createdAt', 'consentText', 'vendorId'],
  Assignments: ['id', 'kitchenId', 'date', 'assignee', 'tomato', 'onion', 'cabbage', 'carrot', 'sukuma', 'status', 'deliveryId', 'createdBy', 'createdAt', 'history', 'vendorId'],
  Lots: ['id', 'sourceId', 'crop', 'kg', 'date', 'time', 'by', 'lat', 'lng', 'acc', 'photo', 'receivedAt', 'vendorId'],
  Deliveries: ['id', 'assignmentId', 'kitchenId', 'date', 'by', 'lines', 'loadTime', 'loadLat', 'loadLng', 'loadPhoto', 'status', 'receiver', 'recvTime', 'recvLat', 'recvLng', 'accepted', 'rejected', 'recvPhoto', 'receivedAt', 'deliveredBy', 'recvAt', 'vendorId', 'kStatus', 'kAccepted', 'kNote', 'kBy', 'kAt'],
  Recalls: ['id', 'scope', 'ref', 'reason', 'status', 'openedBy', 'openedAt', 'actions', 'vendorId'],
  Log: ['time', 'who', 'action']
};
var DEFAULT_VENDOR = 'V01';
var VENDOR_ROLES = ['admin', 'staff', 'broker'];
function vOf_(r) { return (r && r.vendorId) || DEFAULT_VENDOR; }
function sameV_(me, r) { return vOf_(r) === vOf_(me); }
var CROPS = ['tomato', 'onion', 'cabbage', 'carrot', 'sukuma'];

/* ---------------- setup ---------------- */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var cols = TABS[name];
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    // Plain text everywhere, so dates, PINs and IDs are never reformatted by Sheets.
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
  });
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  if (!props.getProperty('PHOTO_FOLDER')) {
    var folder = DriveApp.createFolder('Lishatrace photos');
    props.setProperty('PHOTO_FOLDER', folder.getId());
  }
  logRow_('Setup', 'Backend set up');
  return 'Setup complete';
}

/* ---------------- web entry points ---------------- */

function doGet() {
  return json_({ ok: true, app: 'Lishatrace', note: 'Use POST' });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.action === 'login') return json_(login_(req.name, req.pin));
    var me = auth_(req.token);
    if (req.action === 'data') return json_({ ok: true, me: publicMe_(me), data: dataFor_(me) });
    if (req.action === 'submit') return json_(submit_(me, req.ops || []));
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- sheet helpers ---------------- */

function sheet_(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

function rows_(name) {
  var sh = sheet_(name), cols = TABS[name];
  if (!sh) return [];
  var last = sh.getLastRow();
  if (last < 2) return [];
  var vals = sh.getRange(2, 1, last - 1, cols.length).getDisplayValues();
  return vals.filter(function (r) { return r[0] !== ''; }).map(function (r) {
    var o = {};
    cols.forEach(function (c, i) { o[c] = r[i]; });
    return o;
  });
}

function rowIndex_(name, id) {
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2) return -1;
  var ids = sh.getRange(2, 1, last - 1, 1).getDisplayValues();
  for (var i = 0; i < ids.length; i++) if (ids[i][0] === String(id)) return i + 2;
  return -1;
}

function toRow_(name, obj) {
  return TABS[name].map(function (c) {
    var v = obj[c];
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  });
}

function ensureHeaders_(name) {
  var sh = sheet_(name), cols = TABS[name];
  var cur = sh.getRange(1, 1, 1, cols.length).getDisplayValues()[0];
  if (cur.join('|') !== cols.join('|')) sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
}

function append_(name, obj) {
  ensureHeaders_(name);
  var sh = sheet_(name), row = toRow_(name, obj);
  var r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, row.length).setNumberFormat('@').setValues([row]);
}

function update_(name, rowNum, patch) {
  ensureHeaders_(name);
  var sh = sheet_(name), cols = TABS[name];
  var cur = sh.getRange(rowNum, 1, 1, cols.length).getDisplayValues()[0];
  var obj = {};
  cols.forEach(function (c, i) { obj[c] = cur[i]; });
  Object.keys(patch).forEach(function (k) { if (cols.indexOf(k) >= 0) obj[k] = patch[k]; });
  sh.getRange(rowNum, 1, 1, cols.length).setNumberFormat('@').setValues([toRow_(name, obj)]);
}

function logRow_(who, action) {
  var tz = Session.getScriptTimeZone() || 'Africa/Nairobi';
  append_('Log', { time: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'), who: who, action: action });
}

function nowStamp_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Africa/Nairobi', 'yyyy-MM-dd HH:mm');
}

/* ---------------- auth ---------------- */

var MAX_FAILS = 5, LOCK_MINUTES = 15, TOKEN_DAYS = 30;

function sig_(id, pin, issued) {
  var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  var raw = Utilities.computeHmacSha256Signature(id + '|' + pin + '|' + issued, secret);
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '');
}

function staffById_(id) {
  var list = rows_('Staff');
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function lockState_(id) {
  var raw = PropertiesService.getScriptProperties().getProperty('FAILS_' + id);
  return parseJson_(raw, { n: 0, until: 0 });
}
function setLock_(id, st) { PropertiesService.getScriptProperties().setProperty('FAILS_' + id, JSON.stringify(st)); }

function login_(name, pin) {
  name = String(name || '').trim().toLowerCase();
  pin = String(pin || '').trim();
  if (!name || !pin) return { ok: false, error: 'Enter your name and PIN.' };
  var s = null, list = rows_('Staff');
  for (var i = 0; i < list.length; i++) if (list[i].name.trim().toLowerCase() === name) { s = list[i]; break; }
  if (!s || String(s.active).toLowerCase() === 'no') {
    Utilities.sleep(800);
    logRow_('Login', 'Failed login for name "' + name.slice(0, 40) + '"');
    return { ok: false, error: 'Name or PIN not recognised.' };
  }
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var st = lockState_(s.id), now = Date.now();
    if (st.until > now) {
      var mins = Math.ceil((st.until - now) / 60000);
      return { ok: false, error: 'Too many wrong PINs. Try again in ' + mins + ' minute' + (mins === 1 ? '' : 's') + ', or ask the supplier admin.' };
    }
    if (s.pin !== pin) {
      st.n = (st.n || 0) + 1;
      if (st.n >= MAX_FAILS) { st.until = now + LOCK_MINUTES * 60000; st.n = 0; logRow_(s.name, 'Login locked for ' + LOCK_MINUTES + ' minutes after ' + MAX_FAILS + ' wrong PINs'); }
      else logRow_(s.name, 'Wrong PIN (' + st.n + ' of ' + MAX_FAILS + ')');
      setLock_(s.id, st);
      Utilities.sleep(800);
      var left = st.n ? MAX_FAILS - st.n : 0;
      if (st.until > now) return { ok: false, error: 'Too many wrong PINs. Try again in ' + LOCK_MINUTES + ' minutes, or ask the supplier admin.' };
      return { ok: false, error: 'Name or PIN not recognised.' + (left && left <= 2 ? ' ' + left + (left === 1 ? ' try' : ' tries') + ' left before a ' + LOCK_MINUTES + '-minute pause.' : '') };
    }
    setLock_(s.id, { n: 0, until: 0 });
  } finally { lock.releaseLock(); }
  logRow_(s.name, 'Logged in');
  var issued = String(Date.now());
  return { ok: true, token: s.id + '.' + issued + '.' + sig_(s.id, s.pin, issued), me: publicMe_(s) };
}

function auth_(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Please log in again');
  var s = staffById_(parts[0]);
  var issued = Number(parts[1]);
  if (!s || String(s.active).toLowerCase() === 'no' || !issued || parts[2] !== sig_(s.id, s.pin, parts[1])) throw new Error('Please log in again');
  if (Date.now() - issued > TOKEN_DAYS * 86400000) throw new Error('Please log in again');
  return s;
}

function vendorName_(id) { var v = rows_('Vendors').filter(function (x) { return x.id === id; })[0]; return v ? v.name : id; }
function publicMe_(s) {
  var o = { id: s.id, name: s.name, role: s.role };
  if (VENDOR_ROLES.indexOf(s.role) >= 0) { o.vendorId = vOf_(s); o.vendorName = vendorName_(o.vendorId); }
  if (s.role === 'kitchen') { o.kitchenId = s.kitchenId; var k = rows_('Kitchens').filter(function (x) { return x.id === s.kitchenId; })[0]; o.kitchenName = k ? k.name : s.kitchenId; }
  return o;
}

/* ---------------- data for each role ---------------- */

function parseJson_(v, fallback) { try { return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }

function firstWord_(what) { return String(what || '').split(':')[0].slice(0, 40); }

function dataFor_(me) {
  var vendors = rows_('Vendors').map(function (v) { return { id: v.id, name: v.name, active: String(v.active).toLowerCase() === 'no' ? 'no' : 'yes' }; });
  if (!vendors.length) vendors = [{ id: DEFAULT_VENDOR, name: 'Supplier', active: 'yes' }];
  var staffAll = rows_('Staff');
  // Every kitchen is sent so past records keep their names; the app only offers active ones for new work.
  var kitchensAll = rows_('Kitchens').map(function (k) { return { id: k.id, name: k.name, ward: k.ward, schools: k.schools, population: k.population, vendorId: vOf_(k), active: String(k.active).toLowerCase() === 'no' ? 'no' : 'yes' }; });
  var sources = rows_('Sources').map(function (x) { x.vendorId = vOf_(x); return x; });
  var assignments = rows_('Assignments').map(function (a) { a.history = parseJson_(a.history, []); a.vendorId = vOf_(a); return a; });
  var lots = rows_('Lots').map(function (x) { x.vendorId = vOf_(x); return x; });
  var lotById = {}; lots.forEach(function (l) { lotById[l.id] = l; });
  var deliveries = rows_('Deliveries').map(function (d) {
    d.lines = parseJson_(d.lines, []);
    d.accepted = parseJson_(d.accepted, {});
    d.rejected = parseJson_(d.rejected, {});
    d.kAccepted = parseJson_(d.kAccepted, {});
    d.vendorId = vOf_(d);
    return d;
  });
  var recalls = rows_('Recalls').map(function (r) { r.actions = parseJson_(r.actions, []); r.vendorId = vOf_(r); return r; });

  if (me.role === 'kitchen') {
    // A kitchen sees deliveries to itself: which vendor, what was on the note, nothing about farms.
    var mine = deliveries.filter(function (d) { return d.kitchenId === me.kitchenId && (d.status === 'delivered' || d.status === 'loaded'); }).map(function (d) {
      return { id: d.id, vendorId: d.vendorId, kitchenId: d.kitchenId, date: d.date, status: d.status, crops: cropsOf_(d, lotById), receiver: d.receiver, recvTime: d.recvTime, accepted: d.accepted, kStatus: d.kStatus, kAccepted: d.kAccepted, kNote: d.kNote, kAt: d.kAt };
    });
    return { vendors: vendors, staff: [], kitchens: kitchensAll.filter(function (k) { return k.id === me.kitchenId; }), sources: [], assignments: [], lots: [], deliveries: mine, recalls: [], log: [] };
  }

  if (me.role === 'f4e') {
    // Across all vendors, masked: no names, phones, coordinates, photos, staff, gender or free text.
    var women = 0, gend = 0;
    sources.forEach(function (s) { if (s.type === 'farm' && s.gender) { gend++; if (s.gender === 'F') women++; } });
    var mSources = sources.map(function (s) { return { id: s.id, name: s.id, type: s.type, county: s.county, ward: s.ward, vendorId: s.vendorId }; });
    var mLots = lots.map(function (l) { return { id: l.id, sourceId: l.sourceId, crop: l.crop, kg: l.kg, date: l.date, vendorId: l.vendorId, gps: l.lat ? 1 : 0, photo: l.photo ? 1 : 0 }; });
    var mDeliveries = deliveries.filter(function (d) { return d.status === 'delivered'; }).map(function (d) {
      return { id: d.id, assignmentId: d.assignmentId, kitchenId: d.kitchenId, vendorId: d.vendorId, date: d.date, lines: d.lines, status: d.status, recvTime: d.recvTime, accepted: d.accepted, rejected: d.rejected, kStatus: d.kStatus, kAccepted: d.kAccepted, kNote: d.kNote, kAt: d.kAt, recvGps: d.recvLat ? 1 : 0, recvPhoto: d.recvPhoto ? 1 : 0 };
    });
    var mAssign = assignments.map(function (a) { var o = {}; ['id', 'kitchenId', 'vendorId', 'date', 'status', 'deliveryId'].concat(CROPS).forEach(function (k) { o[k] = a[k]; }); return o; });
    var mRecalls = recalls.map(function (r) {
      return { id: r.id, scope: r.scope, ref: r.ref, vendorId: r.vendorId, reason: 'Recall', status: r.status, openedAt: r.openedAt, actions: r.actions.map(function (a) { return { t: a.t, what: firstWord_(a.what) }; }) };
    });
    return { vendors: vendors, staff: [], kitchens: kitchensAll, sources: mSources, assignments: mAssign, lots: mLots, deliveries: mDeliveries, recalls: mRecalls, log: [], f4eStats: { women: women, gend: gend } };
  }

  // Vendor roles: only this vendor's records, ever.
  var v = vOf_(me);
  var vStaff = staffAll.filter(function (s) { return VENDOR_ROLES.indexOf(s.role) >= 0 && vOf_(s) === v; });
  var staff = vStaff.map(function (s) { return { id: s.id, name: s.name, role: s.role, active: s.active }; });
  sources = sources.filter(function (x) { return x.vendorId === v; });
  assignments = assignments.filter(function (x) { return x.vendorId === v; });
  lots = lots.filter(function (x) { return x.vendorId === v; });
  deliveries = deliveries.filter(function (x) { return x.vendorId === v; });
  recalls = recalls.filter(function (x) { return x.vendorId === v; });
  var kUsed = {}; assignments.forEach(function (a) { kUsed[a.kitchenId] = 1; }); deliveries.forEach(function (d) { kUsed[d.kitchenId] = 1; });
  var kitchens = kitchensAll.filter(function (k) { return k.vendorId === v || kUsed[k.id]; });
  var vendorsOut = vendors.filter(function (x) { return x.id === v; });
  var recalledLots = {}, recalledSources = {};
  recalls.forEach(function (r) { if (r.status !== 'Closed') { if (r.scope === 'lot') recalledLots[r.ref] = 1; else recalledSources[r.ref] = 1; } });

  if (me.role === 'admin') {
    var names = {}; vStaff.forEach(function (s) { names[s.name] = 1; });
    var log = rows_('Log').filter(function (l) { return names[l.who]; });
    return { vendors: vendorsOut, staff: staff, kitchens: kitchens, sources: sources, assignments: assignments, lots: lots, deliveries: deliveries, recalls: recalls, log: log.slice(-150).reverse() };
  }

  // Staff and brokers: what they need to work, nothing more.
  var used = {};
  deliveries.forEach(function (d) { d.lines.forEach(function (l) { used[l.lotId] = (used[l.lotId] || 0) + Number(l.kg || 0); }); });
  var myAssign = assignments.filter(function (a) { return a.assignee === me.id; });
  var myAsgIds = myAssign.map(function (a) { return a.id; });
  var myDeliveries = deliveries.filter(function (d) { return d.by === me.id || d.deliveredBy === me.id || myAsgIds.indexOf(d.assignmentId) >= 0; });
  var onMyTrucks = {};
  myDeliveries.forEach(function (d) { d.lines.forEach(function (l) { onMyTrucks[l.lotId] = 1; }); });
  var visibleSources = sources.filter(function (s) {
    if (me.role !== 'broker') return true;
    return s.createdBy === me.id;
  });
  var srcIds = {}; visibleSources.forEach(function (s) { srcIds[s.id] = 1; });
  var myLots = lots.filter(function (l) {
    if (onMyTrucks[l.id]) return true;
    if (l.by === me.id) return true;
    var open = Number(l.kg) - (used[l.id] || 0) > 0.001;
    return open && (me.role !== 'broker' || srcIds[l.sourceId]);
  });
  // a lot on my truck may come from a source I may not browse: send that source's name only
  myLots.forEach(function (l) {
    if (!srcIds[l.sourceId]) { var s = sources.filter(function (x) { return x.id === l.sourceId; })[0]; if (s) { visibleSources.push({ id: s.id, name: s.name, type: s.type, county: s.county, ward: s.ward, hidden: true }); srcIds[s.id] = 1; } }
  });
  var mySources = visibleSources.map(function (s) { return { id: s.id, name: s.name, type: s.type, county: s.county, ward: s.ward, lat: s.lat, lng: s.lng, hidden: s.hidden || false }; });
  var recalled = { lots: Object.keys(recalledLots), sources: Object.keys(recalledSources) };
  return { vendors: vendorsOut, staff: staff, kitchens: kitchens, sources: mySources, assignments: myAssign, lots: myLots, deliveries: myDeliveries, recalls: [], log: [], recalled: recalled };
}

function cropsOf_(d, lotById) {
  var m = {};
  (d.lines || []).forEach(function (l) { var lot = lotById[l.lotId]; if (lot) m[lot.crop] = Math.round(((m[lot.crop] || 0) + Number(l.kg || 0)) * 10) / 10; });
  return m;
}

/* ---------------- validation ---------------- */

var REASONS = ['Rot', 'Damage', 'Wrong size', 'Pests', 'Wet'];
var ACTIONS = ['Kitchens notified', 'Stock withdrawn', 'Replacement delivered', 'Closed', 'Note'];

function fail_(msg) { throw new Error(msg); }
function str_(v, max, label, required) {
  v = v === undefined || v === null ? '' : String(v).trim();
  if (required && !v) fail_(label + ' is missing');
  if (v.length > max) fail_(label + ' is too long');
  if (/[<>]/.test(v)) fail_(label + ' contains < or >');
  return v;
}
function id_(v, label) {
  v = String(v || '');
  if (!/^[A-Za-z0-9-]{3,40}$/.test(v)) fail_(label + ' is not a valid id');
  return v;
}
function num_(v, min, max, label) {
  var n = Number(v);
  if (!isFinite(n) || n < min || n > max) fail_(label + ' must be between ' + min + ' and ' + max);
  return Math.round(n * 10) / 10;
}
function optNum_(v, min, max, label) { return v === '' || v === null || v === undefined ? '' : num_(v, min, max, label); }
function date_(v, label) {
  v = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) fail_(label + ' must be a date');
  return v;
}
function stamp_(v, label) {
  v = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v)) fail_(label + ' must be a date and time');
  return v;
}
function photo_(v) {
  if (!v) return '';
  v = String(v);
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(v)) fail_('Photo is not a valid image');
  if (v.length > 1500000) fail_('Photo is too large');
  return v;
}

/* ---------------- submissions ---------------- */

function savePhoto_(dataUrl, name) {
  dataUrl = photo_(dataUrl);
  if (!dataUrl) return '';
  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('PHOTO_FOLDER'));
  var b64 = dataUrl.split(',')[1];
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'image/jpeg', name + '.jpg');
  return folder.createFile(blob).getUrl();
}

function submit_(me, ops) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var done = [], errors = [];
  try {
    ops.forEach(function (op) {
      try {
        applyOp_(me, op);
        done.push(op.opId);
      } catch (err) {
        var msg = String(err && err.message || err);
        errors.push({ opId: op.opId, error: msg, retry: /not found yet/.test(msg) });
        if (!/not found yet/.test(msg)) logRow_(me.name, 'Refused ' + String(op.type).slice(0, 20) + ': ' + msg.slice(0, 120));
      }
    });
  } finally {
    lock.releaseLock();
  }
  return { ok: true, done: done, errors: errors };
}

function requireRole_(me, roles) {
  if (roles.indexOf(me.role) < 0) throw new Error('Not allowed for role ' + me.role);
}

function find_(name, id) { return rows_(name).filter(function (x) { return x.id === id; })[0] || null; }

function lotUsed_(lotId, exceptDeliveryId) {
  var used = 0;
  rows_('Deliveries').forEach(function (d) {
    if (d.id === exceptDeliveryId) return;
    parseJson_(d.lines, []).forEach(function (l) { if (l.lotId === lotId) used += Number(l.kg || 0); });
  });
  return used;
}

function applyOp_(me, op) {
  var d = op.data || {};
  var stamp = nowStamp_();
  var V = vOf_(me);
  if (op.type === 'source') {
    requireRole_(me, VENDOR_ROLES);
    var sid = id_(d.id, 'Source id');
    if (rowIndex_('Sources', sid) > 0) {
      var ex = find_('Sources', sid);
      if (ex.createdBy === me.id && ex.name === String(d.name || '').trim()) return; // a retry
      fail_('Source id ' + sid + ' is already used');
    }
    if (String(d.consent) !== 'yes') fail_('Source saved without consent');
    var type = String(d.type);
    if (['farm', 'group', 'market'].indexOf(type) < 0) fail_('Unknown source type');
    append_('Sources', {
      id: sid, name: str_(d.name, 80, 'Name', true), phone: str_(d.phone, 20, 'Phone'), type: type,
      gender: ['', 'F', 'M'].indexOf(String(d.gender || '')) >= 0 ? String(d.gender || '') : '',
      county: str_(d.county, 40, 'County', true), ward: str_(d.ward, 60, 'Ward', true),
      lat: optNum_(d.lat, -90, 90, 'Latitude'), lng: optNum_(d.lng, -180, 180, 'Longitude'),
      consent: 'yes', consentText: str_(d.consentText, 200, 'Consent wording'), createdBy: me.id, createdAt: stamp, vendorId: V
    });
    logRow_(me.name, 'Registered source ' + sid + ' ' + String(d.name).slice(0, 60));
    return;
  }
  if (op.type === 'lot') {
    requireRole_(me, VENDOR_ROLES);
    var lid = id_(d.id, 'Lot id');
    if (rowIndex_('Lots', lid) > 0) {
      var exl = find_('Lots', lid);
      if (exl.by === me.id && exl.crop === d.crop && Number(exl.kg) === Number(d.kg)) return; // a retry
      fail_('Lot id ' + lid + ' is already used');
    }
    var src = find_('Sources', String(d.sourceId || ''));
    if (!src) fail_('Source ' + String(d.sourceId).slice(0, 40) + ' not found yet');
    if (!sameV_(me, src)) fail_('That source belongs to another vendor');
    if (me.role === 'broker' && src.createdBy !== me.id) fail_('Brokers can only collect from their own sources');
    if (CROPS.indexOf(d.crop) < 0) fail_('Unknown item');
    append_('Lots', {
      id: lid, sourceId: src.id, crop: d.crop, kg: num_(d.kg, 0.1, 20000, 'Kilos'), date: date_(d.date, 'Date'), time: stamp_(d.time, 'Time'),
      by: me.id, lat: optNum_(d.lat, -90, 90, 'Latitude'), lng: optNum_(d.lng, -180, 180, 'Longitude'), acc: optNum_(d.acc, 0, 100000, 'Accuracy'),
      photo: savePhoto_(d.photo, lid), receivedAt: stamp, vendorId: V
    });
    logRow_(me.name, 'Collected ' + lid + ': ' + d.kg + ' kg ' + d.crop + ' from ' + src.id + (d.lat ? '' : ' (no GPS fix)') + (d.photo ? '' : ' (no photo)'));
    return;
  }
  if (op.type === 'load') {
    requireRole_(me, VENDOR_ROLES);
    var did = id_(d.id, 'Delivery id');
    if (rowIndex_('Deliveries', did) > 0) {
      var exd = find_('Deliveries', did);
      if (exd.by === me.id && exd.assignmentId === d.assignmentId) return; // a retry
      fail_('Delivery id ' + did + ' is already used');
    }
    var asg = find_('Assignments', String(d.assignmentId || ''));
    if (!asg) fail_('Assignment not found yet');
    if (!sameV_(me, asg)) fail_('That delivery belongs to another vendor');
    if (asg.assignee !== me.id && me.role !== 'admin') fail_('This delivery is assigned to someone else');
    if (asg.status !== 'assigned') fail_('This delivery is already ' + asg.status);
    var lines = Array.isArray(d.lines) ? d.lines : [];
    if (!lines.length || lines.length > 60) fail_('A load needs between 1 and 60 lots');
    var recalls = rows_('Recalls').filter(function (r) { return r.status !== 'Closed'; });
    var clean = lines.map(function (l) {
      var lot = find_('Lots', String(l.lotId || ''));
      if (!lot) fail_('Lot ' + String(l.lotId).slice(0, 40) + ' not found yet');
      if (!sameV_(me, lot)) fail_('Lot ' + lot.id + ' belongs to another vendor');
      if (recalls.some(function (r) { return (r.scope === 'lot' && r.ref === lot.id) || (r.scope === 'source' && r.ref === lot.sourceId); })) fail_('Lot ' + lot.id + ' is under recall');
      var kg = num_(l.kg, 0.1, 20000, 'Kilos');
      if (lotUsed_(lot.id) + kg > Number(lot.kg) + 0.05) fail_('Lot ' + lot.id + ' does not have ' + kg + ' kg left');
      return { lotId: lot.id, kg: kg };
    });
    append_('Deliveries', {
      id: did, assignmentId: asg.id, kitchenId: asg.kitchenId, date: asg.date, by: me.id, lines: clean,
      loadTime: stamp_(d.loadTime, 'Load time'), loadLat: optNum_(d.loadLat, -90, 90, 'Latitude'), loadLng: optNum_(d.loadLng, -180, 180, 'Longitude'),
      loadPhoto: savePhoto_(d.loadPhoto, did + '-load'), status: 'loaded', receivedAt: stamp, vendorId: V
    });
    update_('Assignments', rowIndex_('Assignments', asg.id), { status: 'loaded', deliveryId: did });
    logRow_(me.name, 'Loaded ' + did + ' for kitchen ' + asg.kitchenId + (d.loadPhoto ? '' : ' (no photo)'));
    return;
  }
  if (op.type === 'deliver') {
    requireRole_(me, VENDOR_ROLES);
    var dr = rowIndex_('Deliveries', String(d.id || ''));
    if (dr < 0) fail_('Delivery ' + String(d.id).slice(0, 40) + ' not found yet');
    var dv = find_('Deliveries', d.id);
    if (!sameV_(me, dv)) fail_('That delivery belongs to another vendor');
    if (dv.status === 'delivered') {
      if (dv.deliveredBy === me.id) return; // a retry
      fail_('This delivery was already confirmed');
    }
    var asg2 = find_('Assignments', dv.assignmentId);
    var allowed = me.role === 'admin' || (asg2 ? asg2.assignee === me.id : dv.by === me.id);
    if (!allowed) fail_('This delivery is assigned to someone else');
    var loaded = {};
    parseJson_(dv.lines, []).forEach(function (l) { var lot = find_('Lots', l.lotId); if (lot) loaded[lot.crop] = (loaded[lot.crop] || 0) + Number(l.kg); });
    var accepted = {}, rejected = {};
    Object.keys(loaded).forEach(function (c) {
      var a = d.accepted && d.accepted[c] !== undefined ? num_(d.accepted[c], 0, loaded[c] + 0.05, 'Accepted ' + c) : loaded[c];
      accepted[c] = a;
      if (a < loaded[c] - 0.05) {
        var reason = d.rejected && d.rejected[c] ? String(d.rejected[c].reason) : '';
        if (REASONS.indexOf(reason) < 0) fail_('A reason is needed for rejected ' + c);
        rejected[c] = { kg: Math.round((loaded[c] - a) * 10) / 10, reason: reason };
      }
    });
    update_('Deliveries', dr, {
      status: 'delivered', deliveredBy: me.id, receiver: str_(d.receiver, 60, 'Receiver', true), recvTime: stamp_(d.recvTime, 'Delivery time'),
      recvLat: optNum_(d.recvLat, -90, 90, 'Latitude'), recvLng: optNum_(d.recvLng, -180, 180, 'Longitude'),
      accepted: accepted, rejected: rejected, recvPhoto: savePhoto_(d.recvPhoto, dv.id + '-kitchen'), recvAt: stamp
    });
    if (asg2) update_('Assignments', rowIndex_('Assignments', asg2.id), { status: 'delivered', deliveryId: dv.id });
    logRow_(me.name, 'Delivered ' + dv.id + ', received by ' + String(d.receiver).slice(0, 60));
    return;
  }
  if (op.type === 'assign') {
    requireRole_(me, ['admin']);
    var aid = id_(d.id, 'Assignment id');
    var kit = find_('Kitchens', String(d.kitchenId || ''));
    if (!kit) fail_('Unknown kitchen');
    if (String(kit.active).toLowerCase() === 'no') fail_('That kitchen is no longer active');
    if (!sameV_(me, kit)) fail_('That kitchen is supplied by another vendor');
    var who = staffById_(String(d.assignee || ''));
    if (!who || ['staff', 'broker'].indexOf(who.role) < 0 || !sameV_(me, who)) fail_('Can only assign to your own staff or brokers');
    var rec = { id: aid, kitchenId: kit.id, date: date_(d.date, 'Date'), assignee: who.id, vendorId: V };
    var any = false;
    CROPS.forEach(function (c) { rec[c] = optNum_(d[c], 0, 20000, c); if (rec[c]) any = true; });
    if (!any) fail_('An assignment needs at least one item');
    var r = rowIndex_('Assignments', aid);
    if (r > 0) {
      var exa = find_('Assignments', aid);
      if (!sameV_(me, exa)) fail_('Assignment id ' + aid + ' is already used');
      if (exa.status !== 'assigned') fail_('This assignment is already ' + exa.status);
      update_('Assignments', r, rec);
    } else {
      rec.status = 'assigned'; rec.deliveryId = ''; rec.createdBy = me.id; rec.createdAt = stamp;
      append_('Assignments', rec);
    }
    logRow_(me.name, 'Assigned kitchen ' + kit.id + ' on ' + rec.date + ' to ' + who.name);
    return;
  }
  if (op.type === 'reassign') {
    requireRole_(me, ['admin']);
    var ra = rowIndex_('Assignments', String(d.id || ''));
    if (ra < 0) fail_('Assignment not found yet');
    var cur = find_('Assignments', d.id);
    if (!sameV_(me, cur)) fail_('Assignment not found yet');
    if (cur.status === 'delivered') fail_('This delivery is already confirmed');
    var target = staffById_(String(d.to || ''));
    if (!target || ['staff', 'broker'].indexOf(target.role) < 0 || !sameV_(me, target)) fail_('Cannot reassign to that person');
    var hist = parseJson_(cur.history, []);
    if (hist.some(function (h) { return h.opId === op.opId; })) return;
    hist.push({ opId: op.opId, t: stamp, from: cur.assignee, to: target.id, reason: str_(d.reason, 120, 'Reason', true), by: me.id });
    update_('Assignments', ra, { assignee: target.id, history: hist });
    var fromS = staffById_(cur.assignee);
    logRow_(me.name, 'Reassigned ' + cur.id + ' (kitchen ' + cur.kitchenId + ', ' + cur.date + ') from ' + (fromS ? fromS.name : cur.assignee) + ' to ' + target.name + ': ' + String(d.reason).slice(0, 120));
    return;
  }
  if (op.type === 'recall') {
    requireRole_(me, ['admin']);
    var rid = id_(d.id, 'Recall id');
    if (rowIndex_('Recalls', rid) > 0) return;
    var scope = String(d.scope);
    var target2 = scope === 'lot' ? find_('Lots', String(d.ref || '')) : scope === 'source' ? find_('Sources', String(d.ref || '')) : fail_('Unknown recall scope');
    if (!target2 || !sameV_(me, target2)) fail_((scope === 'lot' ? 'Lot' : 'Source') + ' not found');
    append_('Recalls', { id: rid, scope: scope, ref: d.ref, reason: str_(d.reason, 200, 'Reason', true), status: 'Open', openedBy: me.id, openedAt: stamp, actions: [], vendorId: V });
    logRow_(me.name, 'Opened recall ' + rid + ' on ' + d.ref + ': ' + String(d.reason).slice(0, 120));
    return;
  }
  if (op.type === 'recallAction') {
    requireRole_(me, ['admin']);
    var rr = rowIndex_('Recalls', String(d.recallId || ''));
    if (rr < 0) fail_('Recall not found yet');
    var rec2 = find_('Recalls', d.recallId);
    if (!sameV_(me, rec2)) fail_('Recall not found yet');
    if (rec2.status === 'Closed') return;
    var what = str_(d.what, 200, 'Action', true);
    if (ACTIONS.indexOf(firstWord_(what)) < 0) fail_('Unknown recall action');
    var actions = parseJson_(rec2.actions, []);
    if (actions.some(function (a) { return a.opId === op.opId; })) return;
    actions.push({ opId: op.opId, t: stamp, what: what });
    update_('Recalls', rr, { actions: actions, status: what === 'Closed' ? 'Closed' : rec2.status });
    logRow_(me.name, 'Recall ' + rec2.id + ': ' + what.slice(0, 120));
    return;
  }
  if (op.type === 'kconfirm') {
    // The kitchen's own count, kept beside the vendor's delivery note and never overwriting it.
    requireRole_(me, ['kitchen']);
    var kr = rowIndex_('Deliveries', String(d.id || ''));
    if (kr < 0) fail_('Delivery ' + String(d.id).slice(0, 40) + ' not found yet');
    var kd = find_('Deliveries', d.id);
    if (kd.kitchenId !== me.kitchenId) fail_('This delivery went to another kitchen');
    if (kd.status !== 'delivered') fail_('The supplier has not marked this delivery as delivered yet');
    if (kd.kStatus) { if (kd.kBy === me.id && parseJson_(kd.kAccepted, null) !== null) return; fail_('This delivery was already confirmed by the kitchen'); }
    var lotsById = {}; rows_('Lots').forEach(function (l) { lotsById[l.id] = l; });
    var onNote = cropsOf_({ lines: parseJson_(kd.lines, []) }, lotsById);
    var vendorAcc = parseJson_(kd.accepted, {});
    var kAcc = {}, differs = false;
    Object.keys(onNote).forEach(function (c) {
      var got = d.accepted && d.accepted[c] !== undefined && d.accepted[c] !== '' ? num_(d.accepted[c], 0, onNote[c] * 2 + 50, 'Kilos received of ' + c) : Number(vendorAcc[c] !== undefined ? vendorAcc[c] : onNote[c]);
      kAcc[c] = got;
      var ref = Number(vendorAcc[c] !== undefined ? vendorAcc[c] : onNote[c]);
      if (Math.abs(got - ref) > Math.max(0.5, ref * 0.02)) differs = true;
    });
    var note = str_(d.note, 200, 'Note');
    if (differs && !note) fail_('Add a short note about the difference');
    update_('Deliveries', kr, { kStatus: differs ? 'difference' : 'confirmed', kAccepted: kAcc, kNote: note, kBy: me.id, kAt: stamp });
    logRow_(me.name, 'Kitchen ' + (differs ? 'reported a difference on ' : 'confirmed ') + kd.id + (note ? ': ' + note.slice(0, 120) : ''));
    return;
  }
  throw new Error('Unknown record type');
}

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

var TABS = {
  Staff: ['id', 'name', 'role', 'pin', 'active'],
  Kitchens: ['id', 'name', 'ward', 'schools', 'active'],
  Sources: ['id', 'name', 'phone', 'type', 'gender', 'county', 'ward', 'lat', 'lng', 'consent', 'createdBy', 'createdAt'],
  Assignments: ['id', 'kitchenId', 'date', 'assignee', 'tomato', 'onion', 'cabbage', 'carrot', 'sukuma', 'status', 'deliveryId', 'createdBy', 'createdAt', 'history'],
  Lots: ['id', 'sourceId', 'crop', 'kg', 'date', 'time', 'by', 'lat', 'lng', 'acc', 'photo', 'receivedAt'],
  Deliveries: ['id', 'assignmentId', 'kitchenId', 'date', 'by', 'lines', 'loadTime', 'loadLat', 'loadLng', 'loadPhoto', 'status', 'receiver', 'recvTime', 'recvLat', 'recvLng', 'accepted', 'rejected', 'recvPhoto', 'receivedAt', 'deliveredBy'],
  Recalls: ['id', 'scope', 'ref', 'reason', 'status', 'openedBy', 'openedAt', 'actions'],
  Log: ['time', 'who', 'action']
};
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
  var sh = sheet_(name), cols = TABS[name], last = sh.getLastRow();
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

function sig_(id, pin) {
  var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  var raw = Utilities.computeHmacSha256Signature(id + '|' + pin, secret);
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '');
}

function staffById_(id) {
  var list = rows_('Staff');
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function login_(name, pin) {
  name = String(name || '').trim().toLowerCase();
  pin = String(pin || '').trim();
  var list = rows_('Staff');
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    if (String(s.active).toLowerCase() === 'no') continue;
    if ((s.name.toLowerCase() === name || s.id.toLowerCase() === name) && s.pin === pin && pin) {
      logRow_(s.name, 'Logged in');
      return { ok: true, token: s.id + '.' + sig_(s.id, s.pin), me: publicMe_(s) };
    }
  }
  return { ok: false, error: 'Name or PIN not recognised' };
}

function auth_(token) {
  var parts = String(token || '').split('.');
  var s = staffById_(parts[0]);
  if (!s || String(s.active).toLowerCase() === 'no' || parts[1] !== sig_(s.id, s.pin)) throw new Error('Please log in again');
  return s;
}

function publicMe_(s) { return { id: s.id, name: s.name, role: s.role }; }

/* ---------------- data for each role ---------------- */

function parseJson_(v, fallback) { try { return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }

function dataFor_(me) {
  var staff = rows_('Staff').map(function (s) { return { id: s.id, name: s.name, role: s.role, active: s.active }; });
  var kitchens = rows_('Kitchens').filter(function (k) { return String(k.active).toLowerCase() !== 'no'; });
  var sources = rows_('Sources');
  var assignments = rows_('Assignments').map(function (a) { a.history = parseJson_(a.history, []); return a; });
  var lots = rows_('Lots');
  var deliveries = rows_('Deliveries').map(function (d) {
    d.lines = parseJson_(d.lines, []);
    d.accepted = parseJson_(d.accepted, {});
    d.rejected = parseJson_(d.rejected, {});
    return d;
  });
  var recalls = rows_('Recalls').map(function (r) { r.actions = parseJson_(r.actions, []); return r; });

  if (me.role === 'admin') {
    var log = rows_('Log');
    return { staff: staff, kitchens: kitchens, sources: sources, assignments: assignments, lots: lots, deliveries: deliveries, recalls: recalls, log: log.slice(-150).reverse() };
  }

  if (me.role === 'f4e') {
    // Masked: no names, phones, exact pins, photos or staff names.
    var mSources = sources.map(function (s) { return { id: s.id, name: s.id, type: s.type, county: s.county, ward: s.ward, gender: s.gender, consent: s.consent }; });
    var mLots = lots.map(function (l) { return { id: l.id, sourceId: l.sourceId, crop: l.crop, kg: l.kg, date: l.date }; });
    var mDeliveries = deliveries.filter(function (d) { return d.status === 'delivered'; }).map(function (d) {
      return { id: d.id, assignmentId: d.assignmentId, kitchenId: d.kitchenId, date: d.date, lines: d.lines, status: d.status, recvTime: d.recvTime, accepted: d.accepted, rejected: d.rejected };
    });
    var mAssign = assignments.map(function (a) { var o = {}; ['id', 'kitchenId', 'date', 'status', 'deliveryId'].concat(CROPS).forEach(function (k) { o[k] = a[k]; }); return o; });
    var mRecalls = recalls.map(function (r) { return { id: r.id, scope: r.scope, ref: r.scope === 'source' ? r.ref : r.ref, reason: r.reason, status: r.status, openedAt: r.openedAt, actions: r.actions }; });
    return { staff: [], kitchens: kitchens, sources: mSources, assignments: mAssign, lots: mLots, deliveries: mDeliveries, recalls: mRecalls, log: [] };
  }

  // Staff and brokers: what they need to work, nothing more.
  var used = {};
  deliveries.forEach(function (d) { d.lines.forEach(function (l) { used[l.lotId] = (used[l.lotId] || 0) + Number(l.kg || 0); }); });
  var myLots = lots.filter(function (l) { return Number(l.kg) - (used[l.id] || 0) > 0.001 || l.by === me.id; });
  var myAssign = assignments.filter(function (a) { return a.assignee === me.id; });
  var myAsgIds = myAssign.map(function (a) { return a.id; });
  var myDeliveries = deliveries.filter(function (d) { return d.by === me.id || d.deliveredBy === me.id || myAsgIds.indexOf(d.assignmentId) >= 0; });
  var mySources = sources.map(function (s) { return { id: s.id, name: s.name, type: s.type, county: s.county, ward: s.ward, lat: s.lat, lng: s.lng }; });
  return { staff: staff, kitchens: kitchens, sources: mySources, assignments: myAssign, lots: myLots, deliveries: myDeliveries, recalls: [], log: [] };
}

/* ---------------- submissions ---------------- */

function savePhoto_(dataUrl, name) {
  if (!dataUrl || String(dataUrl).indexOf('data:image') !== 0) return dataUrl || '';
  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('PHOTO_FOLDER'));
  var b64 = String(dataUrl).split(',')[1];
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
        errors.push({ opId: op.opId, error: String(err && err.message || err) });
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

function applyOp_(me, op) {
  var d = op.data || {};
  var stamp = nowStamp_();
  if (op.type === 'source') {
    requireRole_(me, ['staff', 'broker', 'admin']);
    if (rowIndex_('Sources', d.id) > 0) return;
    if (String(d.consent) !== 'yes') throw new Error('Source saved without consent');
    d.createdBy = me.id; d.createdAt = d.createdAt || stamp;
    append_('Sources', d);
    logRow_(me.name, 'Registered source ' + d.id + ' ' + d.name);
    return;
  }
  if (op.type === 'lot') {
    requireRole_(me, ['staff', 'broker', 'admin']);
    if (rowIndex_('Lots', d.id) > 0) return;
    d.by = me.id; d.receivedAt = stamp;
    d.photo = savePhoto_(d.photo, d.id);
    append_('Lots', d);
    logRow_(me.name, 'Collected ' + d.id + ': ' + d.kg + ' kg ' + d.crop + ' from ' + d.sourceId + (d.lat ? '' : ' (no GPS fix)'));
    return;
  }
  if (op.type === 'load') {
    requireRole_(me, ['staff', 'broker', 'admin']);
    if (rowIndex_('Deliveries', d.id) > 0) return;
    d.by = me.id; d.status = 'loaded'; d.receivedAt = stamp;
    d.loadPhoto = savePhoto_(d.loadPhoto, d.id + '-load');
    append_('Deliveries', d);
    var ar = rowIndex_('Assignments', d.assignmentId);
    if (ar > 0) update_('Assignments', ar, { status: 'loaded', deliveryId: d.id });
    logRow_(me.name, 'Loaded ' + d.id + ' for kitchen ' + d.kitchenId);
    return;
  }
  if (op.type === 'deliver') {
    requireRole_(me, ['staff', 'broker', 'admin']);
    var dr = rowIndex_('Deliveries', d.id);
    if (dr < 0) throw new Error('Delivery ' + d.id + ' not found yet');
    update_('Deliveries', dr, {
      status: 'delivered', deliveredBy: me.id, receiver: d.receiver, recvTime: d.recvTime, recvLat: d.recvLat, recvLng: d.recvLng,
      accepted: d.accepted, rejected: d.rejected, recvPhoto: savePhoto_(d.recvPhoto, d.id + '-kitchen')
    });
    var ar2 = rowIndex_('Assignments', d.assignmentId);
    if (ar2 > 0) update_('Assignments', ar2, { status: 'delivered', deliveryId: d.id });
    logRow_(me.name, 'Delivered ' + d.id + ', received by ' + d.receiver);
    return;
  }
  if (op.type === 'assign') {
    requireRole_(me, ['admin']);
    var r = rowIndex_('Assignments', d.id);
    d.createdBy = me.id; d.createdAt = d.createdAt || stamp; d.status = d.status || 'assigned';
    if (r > 0) update_('Assignments', r, d); else append_('Assignments', d);
    logRow_(me.name, 'Assigned kitchen ' + d.kitchenId + ' on ' + d.date + ' to ' + d.assignee);
    return;
  }
  if (op.type === 'reassign') {
    requireRole_(me, ['admin']);
    var ra = rowIndex_('Assignments', d.id);
    if (ra < 0) throw new Error('Assignment ' + d.id + ' not found yet');
    var cur = rows_('Assignments').filter(function (x) { return x.id === d.id; })[0];
    if (cur.status === 'delivered') throw new Error('Assignment ' + d.id + ' is already delivered');
    var target = staffById_(d.to);
    if (!target || ['staff', 'broker'].indexOf(target.role) < 0) throw new Error('Cannot reassign to ' + d.to);
    var hist = parseJson_(cur.history, []);
    if (hist.some(function (h) { return h.opId === op.opId; })) return;
    hist.push({ opId: op.opId, t: d.t || stamp, from: cur.assignee, to: d.to, reason: d.reason || '', by: me.id });
    update_('Assignments', ra, { assignee: d.to, history: hist });
    var fromS = staffById_(cur.assignee);
    logRow_(me.name, 'Reassigned ' + d.id + ' (kitchen ' + cur.kitchenId + ', ' + cur.date + ') from ' + (fromS ? fromS.name : cur.assignee) + ' to ' + target.name + (d.reason ? ': ' + d.reason : ''));
    return;
  }
  if (op.type === 'recall') {
    requireRole_(me, ['admin']);
    if (rowIndex_('Recalls', d.id) > 0) return;
    d.openedBy = me.id; d.openedAt = d.openedAt || stamp; d.status = 'Open'; d.actions = d.actions || [];
    append_('Recalls', d);
    logRow_(me.name, 'Opened recall ' + d.id + ' on ' + d.ref + ': ' + d.reason);
    return;
  }
  if (op.type === 'recallAction') {
    requireRole_(me, ['admin']);
    var rr = rowIndex_('Recalls', d.recallId);
    if (rr < 0) throw new Error('Recall ' + d.recallId + ' not found yet');
    var rec = rows_('Recalls').filter(function (x) { return x.id === d.recallId; })[0];
    var actions = parseJson_(rec.actions, []);
    if (actions.some(function (a) { return a.opId === op.opId; })) return;
    actions.push({ opId: op.opId, t: d.t, what: d.what });
    update_('Recalls', rr, { actions: actions, status: d.what === 'Closed' ? 'Closed' : rec.status });
    logRow_(me.name, 'Recall ' + d.recallId + ': ' + d.what);
    return;
  }
  throw new Error('Unknown record type ' + op.type);
}

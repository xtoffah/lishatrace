// Runs the real backend/Code.gs in Node against an in-memory "spreadsheet",
// and serves the app, so the whole loop can be tested without Google.
const fs = require("fs"), path = require("path"), http = require("http"), vm = require("vm"), crypto = require("crypto");
const ROOT = path.join(__dirname, "..");
const sheets = {};
function makeSheet(name) {
  const rows = [];
  const sh = {
    name, rows,
    getLastRow: () => { let n = rows.length; while (n > 0 && rows[n - 1].every(v => v === "")) n--; return n; },
    getMaxRows: () => Math.max(rows.length, 1000),
    setFrozenRows: () => sh,
    getRange: (r, c, nr = 1, nc = 1) => {
      const rg = {
        setValues: (vals) => { vals.forEach((row, i) => { while (rows.length < r + i) rows.push([]); row.forEach((v, j) => { const rr = rows[r + i - 1]; while (rr.length < c + j) rr.push(""); rr[c + j - 1] = String(v); }); }); return rg; },
        getDisplayValues: () => { const out = []; for (let i = 0; i < nr; i++) { const rr = rows[r + i - 1] || []; const o = []; for (let j = 0; j < nc; j++) o.push(rr[c + j - 1] == null ? "" : String(rr[c + j - 1])); out.push(o); } return out; },
        setFontWeight: () => rg, setNumberFormat: () => rg
      };
      return rg;
    }
  };
  return sh;
}
const props = { SECRET: "test-secret-fixed" }; // fixed, so a restarted test server keeps accepting logins
const files = [];
const ctx = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = makeSheet(n)) }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    sleep: () => {},
    computeHmacSha256Signature: (v, k) => Array.from(crypto.createHmac("sha256", k).update(v).digest()),
    base64EncodeWebSafe: b => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
    base64Decode: s => Array.from(Buffer.from(s, "base64")),
    newBlob: (bytes, type, name) => ({ bytes, type, name }),
    formatDate: (d) => { const p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }
  },
  DriveApp: {
    createFolder: () => ({ getId: () => "folder1" }),
    getFolderById: () => ({ createFile: b => { files.push(b); return { getUrl: () => "https://drive.example/" + b.name }; } })
  },
  ContentService: { MimeType: { JSON: "json" }, createTextOutput: s => ({ setMimeType: () => ({ body: s }) }) },
  LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
  Session: { getScriptTimeZone: () => "Africa/Nairobi" },
  console
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "backend/Code.gs"), "utf8"), ctx);
ctx.setup();
// SEED=test/demo-seed.json gives a bigger, realistic pilot for screenshots and manual checks.
const seed = JSON.parse(fs.readFileSync(process.env.SEED ? path.resolve(process.env.SEED) : path.join(__dirname, "seed.json"), "utf8"));
for (const tab of Object.keys(seed)) {
  const cols = ctx.TABS[tab];
  seed[tab].forEach(o => { sheets[tab].rows.push(cols.map(c => String(o[c] ?? ""))); });
}

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/api") {
    let body = ""; req.on("data", d => body += d); req.on("end", () => {
      const out = ctx.doPost({ postData: { contents: body } });
      res.writeHead(200, { "Content-Type": "application/json" }); res.end(out.body);
    });
    return;
  }
  if (req.url === "/__dump") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ sheets: Object.fromEntries(Object.entries(sheets).map(([k, v]) => [k, v.rows])), files: files.map(f => f.name) })); return; }
  let p = req.url.split("?")[0]; if (p === "/") p = "/index.html";
  if (p === "/config.js") { res.writeHead(200, { "Content-Type": "text/javascript" }); res.end('window.LISHA_CONFIG={API_URL:"/api",VERSION:"test"};'); return; }
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end("not found"); return; }
  res.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" }); res.end(fs.readFileSync(f));
}).listen(Number(process.env.PORT) || 8080, () => console.log("mock on " + (Number(process.env.PORT) || 8080)));

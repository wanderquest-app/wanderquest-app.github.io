#!/usr/bin/env node
// Checks data.js before shipping:  node tools/check-data.js
// Fails (exit 1) on errors: a missing capital, missing fields, bad time zones, a city with no
// sight photo, a place far from its city, a country with no map outline or no Explore region.
// Lists major cities from tools/major-cities.json that are not in the app yet ("to add").
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(root, "data.js"), "utf8"), ctx);
const D = ctx.window.WQ_DATA;
const ref = JSON.parse(fs.readFileSync(path.join(__dirname, "major-cities.json"), "utf8")).countries;
const geo = JSON.parse(fs.readFileSync(path.join(root, "countries.geo.json"), "utf8"));
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");

const errors = [], todo = [];
const err = m => errors.push(m);
const fold = s => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").toLowerCase().trim();
const km = (a, b) => { const R = 6371, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLn = r(b.lng - a.lng);
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLn / 2) ** 2)); };

const outlines = new Set(geo.features.map(f => f.properties.id));
const regionBlock = (app.match(/const REGIONS = \[([\s\S]*?)\];/) || [])[1] || "";
const inRegion = new Set([...regionBlock.matchAll(/"([a-z-]+)"/g)].map(m => m[1]));
const spotIds = new Set(), CITY_FIELDS = ["name", "country", "flag", "lat", "lng", "station", "airport", "accent", "tz", "lang", "phrases", "money", "plugs", "sos", "code"];
const TYPES = new Set(["sight", "nightlife", "sports", "food"]);

for (const co of D.countries) {
  const r = ref[co.id];
  if (!r) { err(`${co.name}: not in tools/major-cities.json (add its capital there first)`); continue; }
  const names = new Set(co.cities.map(id => D.cities[id] && fold(D.cities[id].name)));
  if (!names.has(fold(r.capital))) err(`${co.name}: capital ${r.capital} is missing`);
  for (const m of r.major) if (!names.has(fold(m))) todo.push(`${m} (${co.name})`);
  if (!outlines.has(co.id)) err(`${co.name}: no outline in countries.geo.json, so the map can't shade it`);
  if (!inRegion.has(co.id)) err(`${co.name}: not in any Explore region (REGIONS in app.js)`);
  for (const id of co.cities) if (!D.cities[id]) err(`${co.name}: lists unknown city ${id}`);
}
const listed = new Set(D.countries.flatMap(c => c.cities));
for (const [id, c] of Object.entries(D.cities)) {
  const where = `${c.name || id}`;
  if (c.id !== id) err(`${where}: id mismatch`);
  if (!listed.has(id)) err(`${where}: not in any country's cities list`);
  for (const f of CITY_FIELDS) if (c[f] == null || c[f] === "") err(`${where}: missing ${f}`);
  if (!/^#[0-9a-f]{6}$/i.test(c.accent || "")) err(`${where}: accent is not a hex colour`);
  try { new Intl.DateTimeFormat("en", { timeZone: c.tz }); } catch { err(`${where}: unknown time zone ${c.tz}`); }
  if (!Array.isArray(c.phrases) || c.phrases.length !== 3) err(`${where}: needs 3 phrases`);
  if (!/^[A-Z]{3}$/.test(c.airport || "")) err(`${where}: airport must be a 3-letter code`);
  if (!/\d/.test(String(c.sos))) err(`${where}: emergency number has no digits`);
  if (!(c.spots || []).some(s => s.type === "sight" && s.image)) err(`${where}: needs at least one sight with a photo (used for its hero)`);
  for (const s of c.spots || []) {
    if (spotIds.has(s.id)) err(`${where}: duplicate place id ${s.id}`); spotIds.add(s.id);
    if (!/^[a-z0-9-]+$/.test(s.id)) err(`${where}: place id ${s.id} must be plain a-z, 0-9 and -`);
    if (!TYPES.has(s.type)) err(`${where}: ${s.name} has type ${s.type}`);
    if (typeof s.lat !== "number" || typeof s.lng !== "number") { err(`${where}: ${s.name} has no coordinates`); continue; }
    const d = km(c, s); if (d > 40) err(`${where}: ${s.name} is ${Math.round(d)} km from the city centre`);
    // Photos: Unsplash, or Wikimedia Commons with the photographer, licence and file page (shown in the app).
    const commons = s.image && /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(s.image);
    if (s.image && !commons && !/^https:\/\/images\.unsplash\.com\/photo-/.test(s.image)) err(`${where}: ${s.name} photo is not from Unsplash or Wikimedia Commons`);
    if (commons && !(s.credit && s.credit.by && s.credit.lic && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(s.credit.page || ""))) err(`${where}: ${s.name} Commons photo needs credit { by, lic, page }`);
    if (commons && s.credit && /NC|ND/.test(s.credit.lic)) err(`${where}: ${s.name} photo licence ${s.credit.lic} isn't free enough`);
  }
}
const nCities = Object.keys(D.cities).length, nSpots = spotIds.size;
console.log(`${D.countries.length} countries, ${nCities} cities, ${nSpots} places`);
if (todo.length) console.log(`\nMajor cities still to add (${todo.length}):\n  ` + todo.join(", "));

// Public holidays (holidays.js, made by tools/holidays/build.js): every city needs its region's holidays for this
// year and next, or the semester planner can't tell a holiday from a class day.
try {
  const hp = path.join(__dirname, "..", "holidays.js");
  const sandbox = {};
  new Function("window", fs.readFileSync(hp, "utf8"))(sandbox);
  const HD = sandbox.WQ_HOLIDAYS, y = new Date().getFullYear();
  for (const cid of Object.keys(D.cities)) {
    const key = HD.cities[cid];
    if (!key) { errors.push(`holidays.js: no region for ${cid} (rerun tools/holidays/build.js)`); continue; }
    const list = HD.regions[key] || [];
    for (const yr of [y, y + 1]) if (!list.some(h => h[0].startsWith(String(yr)))) errors.push(`holidays.js: no ${yr} holidays for ${cid} (${key}); rerun tools/holidays/build.js`);
  }
} catch (e) { errors.push("holidays.js missing or unreadable: " + e.message); }

if (errors.length) { console.log(`\n${errors.length} problem(s):\n  ` + errors.join("\n  ")); process.exit(1); }
console.log("\nAll checks passed.");

/* WanderQuest: plan landmarks, mark them visited when you're there, keep a journal. */
(function () {
  "use strict";

  const DATA = window.WQ_DATA;
  const CITIES = DATA.cities;
  const SPOTS = {};
  Object.values(CITIES).forEach(c => c.spots.forEach(s => { SPOTS[s.id] = Object.assign({ cityId: c.id }, s); }));

  const CHECKIN_RADIUS_M = 300;
  const STORE_KEY = "wanderquest.v3";
  const cityInk = id => (CITIES[id] && CITIES[id].accent) || "#172033"; // stamps use each city's own color

  /* ---------------- State ---------------- */
  // plan: [spotId], visits: { spotId: { ts, verified, distance, memoryId } },
  // memories: [{ id, ts, title, place, cityId, spotId, caption, photoId, verified }]
  // savedAt: when this copy last changed, used to decide which copy is newer when syncing.
  // stamps: { cityId: { ts, how: "arrived" } } – a city's stamp unlocks when the phone's location shows you've arrived.
  const emptyState = () => ({ plan: [], visits: {}, memories: [], travelFrom: "", profile: null, wishCities: [], visitedCountries: [], visitedCities: [], tickedAt: {}, stamps: {}, todo: {}, sharing: {}, friendPhotos: [], blockedNames: {}, recapHidden: [], mySpots: [], term: null, weekendPlans: {}, recapSeen: "", dayPlan: null, dayNotes: {}, schedule: null, localTrips: [], migrations: {}, savedAt: 0 });
  let state = emptyState();

  let hadBirthday = false; // set when old data still held a birthday, so the account copy is cleaned too
  function normalize(s) {
    s = s || {};
    const profile = s.profile ? Object.assign({}, s.profile) : null;
    if (profile) delete profile.pass; // old on-device password hash: accounts now live in Supabase
    if (profile && ("birthday" in profile || "age" in profile)) {
      // We no longer keep birthdays or ages (Dec 2026). Older profiles were checked for 13+ when made.
      delete profile.birthday; delete profile.age; profile.over13 = true; hadBirthday = true;
    }
    if (profile) { profile.first = String(profile.first || ""); profile.last = String(profile.last || ""); } // edited or partial data
    const visits = s.visits || {};
    Object.values(visits).forEach(v => { if (v && typeof v === "object") delete v.points; }); // the app keeps no points
    return { plan: s.plan || [], visits, memories: s.memories || [], travelFrom: s.travelFrom || "", profile, wishCities: s.wishCities || [], visitedCountries: s.visitedCountries || [], visitedCities: (s.visitedCities || []).filter(id => CITIES[id]), tickedAt: (s.tickedAt && typeof s.tickedAt === "object") ? s.tickedAt : {}, stamps: (s.stamps && typeof s.stamps === "object") ? s.stamps : {}, todo: s.todo || {}, sharing: (s.sharing && typeof s.sharing === "object") ? Object.fromEntries(Object.entries(s.sharing).filter(([k, v]) => ["about", "travel", "milestones", "photos", "wishlist", "spots"].includes(k) && (v === "me" || v === "friends"))) : {}, friendPhotos: Array.isArray(s.friendPhotos) ? s.friendPhotos.filter(id => typeof id === "string").slice(0, 12) : [], blockedNames: (s.blockedNames && typeof s.blockedNames === "object") ? s.blockedNames : {}, recapHidden: Array.isArray(s.recapHidden) ? s.recapHidden.filter(x => typeof x === "string") : [], mySpots: Array.isArray(s.mySpots) ? s.mySpots.filter(x => x && x.id && x.name && CITIES[x.cityId]) : [], term: (s.term && s.term.start && s.term.end) ? { start: String(s.term.start), end: String(s.term.end) } : null, weekendPlans: (s.weekendPlans && typeof s.weekendPlans === "object") ? s.weekendPlans : {}, recapSeen: String(s.recapSeen || ""), dayPlan: (s.dayPlan && CITIES[s.dayPlan.cityId] && Array.isArray(s.dayPlan.ids)) ? s.dayPlan : null, dayNotes: (s.dayNotes && typeof s.dayNotes === "object") ? Object.fromEntries(Object.entries(s.dayNotes).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && typeof v === "string" && v.trim())) : {}, schedule: (s.schedule && typeof s.schedule === "object") ? s.schedule : null, localTrips: Array.isArray(s.localTrips) ? s.localTrips.filter(t => t && typeof t.id === "string" && typeof t.city === "string" && typeof t.title === "string") : [], migrations: (s.migrations && typeof s.migrations === "object") ? s.migrations : {}, savedAt: s.savedAt || 0 };
  }
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) { state = normalize(JSON.parse(raw)); if (hadBirthday) localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    } catch (e) { /* storage unavailable: start empty */ }
  }
  // Saves on this device, then (when logged in) to the account a moment later.
  function save(fromCloud) {
    if (!fromCloud) state.savedAt = Date.now();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { toast("Couldn't save on this device. Storage may be full."); }
    if (!fromCloud) scheduleSync();
  }

  /* ---------------- Photo storage (IndexedDB) ---------------- */
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("wanderquest-photos", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("photos");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function putLocalPhoto(id, blob) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").put(blob, id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
  async function getLocalPhoto(id) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction("photos").objectStore("photos").get(id);
      r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error);
    });
  }
  async function deleteLocalPhoto(id) {
    const d = await db();
    return new Promise(res => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").delete(id);
      tx.oncomplete = res; tx.onerror = res;
    });
  }
  async function clearLocalPhotos() {
    const d = await db();
    return new Promise(res => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").clear();
      tx.oncomplete = res; tx.onerror = res;
    });
  }
  // Photos are kept on the device and, when logged in, copied to the account's private storage.
  async function putPhoto(id, blob) {
    await putLocalPhoto(id, blob);
    uploadPhoto(id, blob);
  }
  async function getPhoto(id) {
    const local = await getLocalPhoto(id).catch(() => null);
    if (local) return local;
    return downloadPhoto(id);
  }
  async function deletePhoto(id) {
    await deleteLocalPhoto(id);
    removeCloudPhoto(id);
  }
  const urlCache = new Map();
  async function photoURL(id) {
    if (!id) return null;
    if (urlCache.has(id)) return urlCache.get(id);
    try {
      const blob = await getPhoto(id);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      urlCache.set(id, url);
      return url;
    } catch (e) { return null; }
  }
  // Fill <img data-photo="id"> elements after rendering.
  function hydratePhotos(root) {
    root.querySelectorAll("img[data-photo]").forEach(async img => {
      const url = await photoURL(img.dataset.photo);
      if (url) img.src = url;
    });
  }

  async function shrinkPhoto(file, maxSide = 1600) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i); i.onerror = rej; i.src = url;
      });
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      return await new Promise(res => c.toBlob(b => res(b || file), "image/jpeg", 0.85));
    } finally { URL.revokeObjectURL(url); }
  }

  /* ---------------- Helpers ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const fmtDate = ts => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const fmtDist = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;

  function distanceM(lat1, lng1, lat2, lng2) {
    const R = 6371000, rad = x => x * Math.PI / 180;
    const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  const ICON = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>',
    camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    video: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.5l5-3v9l-5-3z"/></svg>',
    note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h10l4 4v12H5z"/><path d="M8 12h8M8 16h6"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 002 2h10a2 2 0 002-2v-6"/></svg>',
    bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 004 0"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0112 7.6a4.3 4.3 0 017.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/></svg>'
  };

  function visitStatus(spotId) {
    const v = state.visits[spotId];
    if (v) return v.verified
      ? '<span class="status visited">Visited</span>'
      : '<span class="status unverified">Logged</span>';
    if (state.plan.includes(spotId)) return '<span class="status planned">Planned</span>';
    return "";
  }

  function totals() {
    // Only count visits and memories that point at places and cities that exist (old or edited
    // backups can hold ids we no longer have).
    const visits = Object.keys(state.visits).filter(id => SPOTS[id]).map(id => state.visits[id]);
    const verified = visits.filter(v => v.verified).length;
    const cities = new Set();
    Object.keys(state.visits).forEach(id => SPOTS[id] && cities.add(SPOTS[id].cityId));
    state.memories.forEach(m => m.cityId && CITIES[m.cityId] && cities.add(m.cityId));
    (state.visitedCities || []).forEach(id => CITIES[id] && cities.add(id)); // ticked off by hand ("I've been to X")
    return { verified, cities };
  }
  // Countries count as visited when you tick them off yourself (state.visitedCountries) or when
  // you've visited a city in them. Ticking a country gives no stamps.
  function visitedCountries() {
    const set = new Set(state.visitedCountries);
    totals().cities.forEach(cid => { const co = DATA.countries.find(c => c.cities.includes(cid)); if (co) set.add(co.id); });
    return set;
  }
  // Cities you've visited because of a place, photo or note there (not just a tick).
  function provedCities() {
    const set = new Set();
    Object.keys(state.visits).forEach(id => SPOTS[id] && set.add(SPOTS[id].cityId));
    state.memories.forEach(m => m.cityId && CITIES[m.cityId] && set.add(m.cityId));
    return set;
  }
  // Tick a city off by hand, like a country: no stamp (stamps need the phone's location).
  function toggleCityBeen(id) {
    const c = CITIES[id]; if (!c) return false;
    const on = state.visitedCities.includes(id);
    state.visitedCities = on ? state.visitedCities.filter(x => x !== id) : [...state.visitedCities, id];
    if (on) delete state.tickedAt[id]; else state.tickedAt[id] = Date.now();
    save();
    toast(on ? `${c.name} unticked` : `${c.name} ticked off`);
    if (typeof exploreRefresh === "function") exploreRefresh();
    return !on;
  }
  // Redraw whatever page is behind the sheet so counts and lists match the tick.
  // The pages that list your saved places and wishlist redraw in place (same scroll spot) after a change.
  function redrawListPage() {
    const y = window.scrollY;
    if (onPassport()) viewJournal();
    else if (/^#\/home/.test(location.hash)) viewHome();
    else if (TRIPS_HASH.test(location.hash)) viewTrips();
    else if (/^#\/travel\//.test(location.hash)) { const a = location.hash.split("/")[2]; viewTravel(a === "go" ? "" : a); }
    else return;
    window.scrollTo(0, y);
  }
  function refreshAfterTick() {
    const y = window.scrollY;
    if (onPassport()) viewJournal();
    else if (/^#\/home/.test(location.hash)) viewHome();
    else if (TRIPS_HASH.test(location.hash)) viewTrips();
    else if (/^#\/travel\//.test(location.hash)) { const a = location.hash.split("/")[2]; viewTravel(a === "go" ? "" : a); }
    else { const w = document.getElementById("city-tick"), m = location.hash.match(/^#\/city\/(.+)/); if (w && m && CITIES[m[1]]) w.innerHTML = cityTickHTML(CITIES[m[1]]); return; }
    window.scrollTo(0, y);
  }
  function cityTickHTML(c) {
    if (provedCities().has(c.id)) return `<p class="co-tick is-auto">${ICON.check}<span><b>Visited</b> You've been to places in ${esc(c.name)}.</span></p>`;
    const on = state.visitedCities.includes(c.id);
    return `<button class="co-tick" data-ctick="${c.id}" aria-pressed="${on}">${ICON.check}<span>${on ? `<b>Visited</b> Tap to undo` : `<b>I've been to ${esc(c.name)}</b> Tick it off your map`}</span></button>`;
  }

  /* ---------------- Stamps ----------------
     A city's stamp is unlocked by being there, shown by the phone's location: arriving in the city
     (checked whenever the app is open), a verified "I'm here", or a photo whose stored location is in
     the city. → Map cityId → time it was unlocked. */
  function stampedCities() {
    const out = new Map();
    const add = (cid, ts) => { if (CITIES[cid] && (!out.has(cid) || ts < out.get(cid))) out.set(cid, ts || Date.now()); };
    Object.entries(state.stamps || {}).forEach(([cid, v]) => add(cid, v && v.ts));
    Object.entries(state.visits).forEach(([id, v]) => { if (SPOTS[id] && v && v.verified) add(SPOTS[id].cityId, v.ts); });
    state.memories.forEach(m => { if (m.located === "gps" && m.cityId && m.lat != null) add(m.cityId, m.ts); });
    return out;
  }
  // Every city stamp in the passport: the proven ones above (dated), plus cities you've marked yourself:
  // ticked "I've been to X", a place logged without location, or a photo or note there. Those show the
  // country instead of a date (we don't know when you were there). → Map cityId → { ts, proved }
  function allStamps() {
    const out = new Map();
    stampedCities().forEach((ts, cid) => out.set(cid, { ts, proved: true }));
    const add = (cid, ts) => {
      if (!CITIES[cid] || (out.has(cid) && out.get(cid).proved)) return;
      const t = ts || state.savedAt || Date.now();
      if (!out.has(cid) || t < out.get(cid).ts) out.set(cid, { ts: t, proved: false });
    };
    (state.visitedCities || []).forEach(cid => add(cid, (state.tickedAt || {})[cid]));
    Object.entries(state.visits).forEach(([id, v]) => { if (SPOTS[id]) add(SPOTS[id].cityId, v && v.ts); });
    state.memories.forEach(m => { if (m.cityId) add(m.cityId, m.ts); });
    return out;
  }
  // Every place you've logged, with or without proof (the "places" count on the Passport).
  function visitedPlaces() {
    const set = new Set(Object.keys(state.visits).filter(id => SPOTS[id]));
    state.memories.forEach(m => { if (m.spotId && SPOTS[m.spotId]) set.add(m.spotId); });
    return set;
  }
  // How much of a city you've visited: every place marked Visited (or with a photo or note there) counts.
  function cityProgress(c) {
    const vp = visitedPlaces();
    const n = c.spots.filter(sp => vp.has(sp.id)).length, total = c.spots.length;
    return { n, total, p: total ? Math.round(n * 100 / total) : 0 };
  }
  // The progress bar for a city: "3 of 9 places in Rome visited".
  function cityBar(c, short) {
    const { n, total, p } = cityProgress(c);
    return `<div class="cbar" style="--acc:${c.accent}" role="img" aria-label="${n} of ${total} places in ${esc(c.name)} visited">
      <span class="cbar-track"><i style="width:${p}%"></i></span><small>${n} of ${total} ${short ? "" : `places in ${esc(c.name)} `}visited</small></div>`;
  }
  // Places you've been to with proof: a verified "Visited" (by location) or a photo taken there.
  function provenPlaces() {
    const set = new Set();
    Object.entries(state.visits).forEach(([id, v]) => { if (SPOTS[id] && v && v.verified) set.add(id); });
    state.memories.forEach(m => { if (m.spotId && SPOTS[m.spotId] && m.located === "gps") set.add(m.spotId); });
    return set;
  }

  // How far from a city's centre still counts as being in it: its places, plus a margin.
  const cityRadiusM = c => Math.min(30000, Math.max(8000, Math.max(...c.spots.map(s => distanceM(c.lat, c.lng, s.lat, s.lng))) + 2000));
  function cityAt(lat, lng) {
    let best = null;
    for (const c of Object.values(CITIES)) {
      const d = distanceM(lat, lng, c.lat, c.lng);
      if (d <= cityRadiusM(c) && (!best || d < best.d)) best = { c, d };
    }
    return best && best.c;
  }
  async function geoPermission() {
    try { if (navigator.permissions) return (await navigator.permissions.query({ name: "geolocation" })).state; } catch (e) {}
    return "prompt";
  }
  // Checks where the phone is and unlocks the stamp of a city you've just arrived in. Runs when the
  // app opens or comes back on screen (a web app can't check in the background), only once location
  // has been allowed; ask = true is the "Turn on" button, which may show the browser's prompt.
  let lastArrivalCheck = 0;
  async function checkArrival(ask = false) {
    if (!state.profile || !navigator.geolocation) return;
    if (!ask) {
      if (Date.now() - lastArrivalCheck < 5 * 60 * 1000) return;
      if (await geoPermission() !== "granted") return;
    }
    lastArrivalCheck = Date.now();
    const here = await hereNow();
    if (!here) { if (ask) toast("Location isn't available. Check that it's allowed for this site."); return; }
    const c = notePosition(here) || cityAt(here.lat, here.lng);
    if (!c) { if (ask) { toast("You're not in a WanderQuest city right now. Your next stamp will unlock when you arrive in one."); rerender(); } return; }
    if (stampedCities().has(c.id)) { if (ask) { toast(`You're in ${c.name}. Its stamp is already in your passport.`); rerender(); } return; }
    state.stamps[c.id] = { ts: Date.now(), how: "arrived" };
    save();
    // Redraw the Passport; elsewhere don't reset the page under the person (Explore just recolours).
    if (/^#\/(journal|passport)?$/.test(location.hash || "#/")) rerender();
    else if (exploreRefresh) exploreRefresh();
    showArrival(c);
  }
  function showArrival(c) {
    const html = `
      <div class="stamp-land">${stampSVG(c, true, { date: new Date().toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }).toUpperCase(), rotate: -8 })}</div>
      <div class="done-text">
        <h2 id="sheet-title" tabindex="-1">Welcome to ${esc(c.name)}!</h2>
        <p>Your ${esc(c.name)} stamp is unlocked.</p>
        <p class="done-progress">${c.spots.length} places to explore here. Tap “Visited” as you see them.</p>
      </div>
      <div class="stack" style="margin-top:20px">
        <a class="btn primary block" href="#/home">Explore ${esc(c.name)}</a>
        <a class="btn line block" href="#/journal">See your passport</a>
      </div>`;
    if (!sheet.hidden) { toast(`${c.name} stamp unlocked!`); return; }
    openSheet(html);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkArrival(); });

  /* ---------------- Stamp drawing ---------------- */
  let stampSeq = 0;
  function stampSVG(city, inked, opts = {}) {
    const id = "arc" + (++stampSeq);
    const ink = inked ? cityInk(city.id) : "#8a93a3";
    const rot = opts.rotate != null ? opts.rotate : ((city.name.length * 7) % 17) - 8;
    const label = city.name.toUpperCase();
    const sub = opts.date || (inked ? city.country.toUpperCase() : "NOT YET");
    return `
      <svg viewBox="0 0 120 120" role="img" aria-label="${esc(city.name)} ${inked ? "stamp" : "not visited yet"}">
        <g class="ink" style="color:${ink}" transform="rotate(${rot} 60 60)">
          <circle class="ring" cx="60" cy="60" r="54" stroke-width="3" ${inked ? "" : 'stroke-dasharray="4 5"'}/>
          <circle class="ring" cx="60" cy="60" r="40" stroke-width="1.5"/>
          <path id="${id}" d="M 60 60 m -42.5 0 a 42.5 42.5 0 1 1 85 0 a 42.5 42.5 0 1 1 -85 0" fill="none"/>
          <text font-size="${label.length > 12 ? 7.5 : label.length > 9 ? 8.5 : 10}" letter-spacing="${label.length > 12 ? 0.8 : 1.3}">
            <textPath href="#${id}" startOffset="25%" text-anchor="middle">${esc(label)}</textPath>
          </text>
          <text x="60" y="64" text-anchor="middle" font-size="22">${city.flag}</text>
          <text x="60" y="84" text-anchor="middle" font-size="${sub.length > 12 ? 5.5 : 7}" letter-spacing="${sub.length > 12 ? 0.4 : 1}">${esc(sub)}</text>
        </g>
      </svg>`;
  }

  /* ---------------- Views ---------------- */
  const main = $("#main");

  function setTab(name) {
    document.querySelectorAll(".tabs a").forEach(a => {
      if (a.dataset.tab === name) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  /* Rotating city photos behind the Explore screen */
  let slideTimer = null;
  function stopSlides() { if (slideTimer) { clearInterval(slideTimer); slideTimer = null; } }
  const bigPhoto = url => url.replace(/w=\d+/, "w=1600");

  // Cities and every place in them, for "Where was it?": values "c:<city>" and "s:<place>".
  // Cities in `first` (home, cities you've been to) come first; the rest follow by name.
  function placeOptions(selected, placeholder, first) {
    const lead = (first || []).filter(id => CITIES[id]);
    const order = lead.concat(Object.values(CITIES).filter(c => !lead.includes(c.id)).sort((a, b) => a.name.localeCompare(b.name)).map(c => c.id));
    const opt = (v, label) => `<option value="${v}"${v === selected ? " selected" : ""}>${esc(label)}</option>`;
    return `<option value=""${selected ? "" : " selected"}>${placeholder}</option>`
      + order.map(cid => `<optgroup label="${esc(CITIES[cid].name)}, ${esc(CITIES[cid].country)}">${opt("c:" + cid, "Around " + CITIES[cid].name)}${CITIES[cid].spots.map(sp => opt("s:" + sp.id, sp.name)).join("")}</optgroup>`).join("");
  }

  function cityOptions(selected, placeholder) {
    return `<option value="" ${selected ? "" : "selected"}>${placeholder}</option>` + DATA.countries.map(country => `
      <optgroup label="${country.flag} ${esc(country.name)}">
        ${country.cities.map(cid => `<option value="${cid}" ${cid === selected ? "selected" : ""}>${esc(CITIES[cid].name)}</option>`).join("")}
      </optgroup>`).join("");
  }

  // date: leaving (optional); back: coming back (optional; with a leaving date it makes a round trip).
  function travelLinks(a, b, date, back) {
    const slug = c => c.name.toLowerCase();
    const enc = encodeURIComponent;
    const ymd = d => d.slice(2).replace(/-/g, "");
    const yymmdd = date ? ymd(date) : "";
    const round = !!(date && back && back >= date);
    const onDates = round ? "Opens on your dates." : date ? "Opens on your date." : "";
    // No rail link across the sea: Trainline and Omio don't sell trains to North Africa or the islands.
    const overSea = [a, b].some(c => NO_RAIL.has(c.country)) && a.country !== b.country;
    const links = [
      { title: round ? "Flights, round trip" : "Flights", note: `${onDates ? onDates + " " : ""}Tap “Cheapest” to sort by price.`, site: "Google Flights",
        href: `https://www.google.com/travel/flights?q=${enc(`Flights from ${a.name} to ${b.name}${date ? ` on ${date}` : ""}${round ? ` through ${back}` : " one way"}`)}&curr=EUR`, icon: "plane" },
      { title: round ? "Flights, round trip" : "Flights", note: round ? `${a.airport} to ${b.airport} and back, on your dates` : date ? `${a.airport} to ${b.airport} on your date` : `${a.airport} to ${b.airport}`, site: "Skyscanner",
        href: round
          ? `https://www.skyscanner.net/transport/flights/${a.airport.toLowerCase()}/${b.airport.toLowerCase()}/${yymmdd}/${ymd(back)}/?adultsv2=1&cabinclass=economy&rtn=1`
          : date
          ? `https://www.skyscanner.net/transport/flights/${a.airport.toLowerCase()}/${b.airport.toLowerCase()}/${yymmdd}/?adultsv2=1&cabinclass=economy&rtn=0`
          : `https://www.skyscanner.net/routes/${a.airport.toLowerCase()}/${b.airport.toLowerCase()}/${enc(slug(a))}-to-${enc(slug(b))}.html`, icon: "plane" },
      { title: "Trains and buses", note: "Often the cheapest seats", site: "Omio",
        href: `https://www.omio.com/trains/${enc(slug(a))}/${enc(slug(b))}`, icon: "bus" },
      { title: "Trains", note: "Times and tickets", site: "Trainline",
        href: `https://www.thetrainline.com/en/train-times/${enc(slug(a))}-to-${enc(slug(b))}`, icon: "train" },
      { title: "Every way to go", note: "Trains, buses and flights side by side", site: "Rome2Rio",
        href: `https://www.rome2rio.com/s/${enc(a.name)}/${enc(b.name)}`, icon: "compare" }
    ];
    return overSea ? links.filter(l => l.site !== "Omio" && l.site !== "Trainline") : links;
  }
  const NO_RAIL = new Set(["Morocco", "Tunisia", "Egypt", "Iceland", "Malta", "Cyprus"]);

  const TRAVEL_ICON = {
    compare: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
    train: '<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 11h12M9 17l-2 4M15 17l2 4"/>',
    bus: '<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M4 11h16M7 17v3M17 17v3"/>',
    plane: '<path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/>'
  };

  const isoDay = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  let travelDate = "", travelBack = "";

  function viewTravel(toId) {
    setTab("travel");
    const h = homeCity();
    // Plain #/travel is the suggested trip: from your home city to the closest city on your list.
    // (The app has no prices, so "closest" is what we can honestly rank by; the list below links
    // out to compare real fares.) #/travel/<city> keeps the From you last chose.
    if (!toId) state.travelFrom = "";
    let fromC = CITIES[state.travelFrom] || h || CITIES.paris;
    const byKm = (a, list) => list.slice().sort((x, y) => kmBetween(a, x) - kmBetween(a, y));
    const wish = state.wishCities.map(id => CITIES[id]).filter(c => c && c.id !== fromC.id);
    const pickTo = () => byKm(fromC, wish)[0] || byKm(fromC, Object.values(CITIES).filter(x => x.id !== fromC.id))[0];
    let toC = CITIES[toId] && toId !== fromC.id ? CITIES[toId] : pickTo();
    const suggested = !toId;
    document.title = `Getting to ${toC.name} · WanderQuest`;
    const swapIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h11l-3-3M17 17H6l3 3"/></svg>';
    const chev = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    const near = Object.values(CITIES).filter(x => x.id !== fromC.id && x.id !== toC.id)
      .sort((x, y) => kmBetween(fromC, x) - kmBetween(fromC, y)).slice(0, 8);
    // One half of the postcard pair: the city's photo, its name, and a native select laid over a "Change" label.
    const card = (c, side, id, label) => `
      <div class="pc-half pc-${side}" style="--acc:${c.accent}">
        <img src="${esc(bigPhoto(cityPhoto(c)))}" alt="">
        <div class="pc-text">
          <span class="pc-label">${label}</span>
          <b>${esc(c.name)}</b>
          <span class="pc-sub">${esc(c.station)}</span>
          <span class="pc-change">Change ${chev}<select id="${id}" aria-label="${label}: ${esc(c.name)}. Choose another city" data-search="${label}">${cityOptions(c.id, "Choose a city")}</select></span>
        </div>
      </div>`;

    main.innerHTML = `
      <div class="v2 tpage3">
        <header class="tp-head tp-head-back"><a class="fback" href="#/travel">${ICON.back} Trips</a><h1>How to get to ${esc(toC.name)}</h1>
          <p class="xsub">Compare trains, buses and flights. You book on each site.</p></header>
        <section class="postcards" aria-label="Your trip">
          ${card(fromC, "from", "t-from", "From")}
          ${card(toC, "to", "t-to", "To")}
          <div class="pc-mid">
            <button class="pc-swap" id="t-swap" type="button" aria-label="Swap: go from ${esc(toC.name)} to ${esc(fromC.name)}">${swapIcon}</button>
            <span class="pc-km">${kmBetween(fromC, toC)} km</span>
          </div>
        </section>
        ${suggested ? `<p class="t-suggest"><b>Suggested trip</b> ${wish.length
          ? `${esc(toC.name)} is the closest city on your list to ${esc(fromC.name)}. Compare prices for your whole list below.`
          : `${esc(toC.name)} is the closest city to ${esc(fromC.name)}. Heart cities in Explore and the closest one on your list shows up here instead.`}</p>` : ""}
        <div class="t-wrap3">
          <div class="t-dates">
            <span class="t-dates-h">Travel dates <small>(optional)</small></span>
            <div class="t-dates-row">
              <label><small>Leaving</small><input type="date" id="t-date" value="${travelDate}" min="${isoDay(0)}"></label>
              <label><small>Coming back</small><input type="date" id="t-back" value="${travelBack}" min="${travelDate || isoDay(0)}"></label>
            </div>
            <p class="t-dates-note" id="t-dates-note" aria-live="polite"></p>
          </div>
          <div id="t-list"></div>
          <div id="t-results"></div>
        </div>
        <section class="row">
          <div class="row-h"><h2>More trips from ${esc(fromC.name)}</h2></div>
          <div class="rail">${near.map(x => `
            <div class="cc2" style="--acc:${x.accent}">
              <a class="cc2-link" href="#/travel/${x.id}">
                <img src="${esc(cityPhoto(x))}" alt="" loading="lazy">
                <span class="cc2-text"><b>${esc(x.name)}</b><small>${kmBetween(fromC, x)} km away</small></span>
              </a>
            </div>`).join("")}</div>
        </section>
      </div>`;

    const out = $("#t-results"), dateIn = $("#t-date"), backIn = $("#t-back"), datesNote = $("#t-dates-note");
    const paint = () => {
      const d = dateIn.value, r = backIn.value;
      datesNote.textContent = r && !d ? "Add a leaving date too, so the booking sites can search a round trip."
        : r && d && r < d ? "The coming-back date is before you leave. Pick a later date." : "";
      const L = travelLinks(fromC, toC, d, r);
      out.innerHTML = `
        <h2 class="t-h">Ways to get to ${esc(toC.name)}</h2>
        <div class="ways">${L.map(l => `
          <a class="way" href="${l.href}" target="_blank" rel="noopener">
            <span class="way-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${TRAVEL_ICON[l.icon]}</svg></span>
            <span class="way-mode">${esc(l.title)}</span>
            <b>${esc(l.site)}</b>
            <small>${esc(l.note)}</small>
            <svg class="way-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>
            <span class="visually-hidden">(opens in a new tab)</span>
          </a>`).join("")}</div>
        <p class="t-tip"><b>Not ready to book?</b> Google Flights and Skyscanner can email you when this trip's price changes.</p>`;
    };
    // "Which city on your list is cheapest?" – real fares live on the booking sites, so each row
    // links to a Google Flights search from home, and one button opens Skyscanner's Everywhere
    // search from the home airport (destinations sorted cheapest first).
    const base = h || fromC;
    const listOut = $("#t-list");
    const paintList = () => {
      const mine = byKm(base, state.wishCities.map(id => CITIES[id]).filter(c => c && c.id !== base.id));
      if (!mine.length) {
        listOut.innerHTML = `<a class="t-empty" href="#/explore"><b>Build your list</b><span>Tap the heart on cities in Explore. They'll show up here so you can compare prices from ${esc(base.name)}.</span></a>`;
        return;
      }
      listOut.innerHTML = `
        <h2 class="t-h">Which city on your list is cheapest?</h2>
        <p class="t-lead">Prices change every day, so check them on the booking sites. From ${esc(base.name)}:</p>
        <ul class="t-list">${mine.map(c => `
          <li style="--acc:${c.accent}">
            <a class="t-row" href="#/travel/${c.id}">
              <span class="t-row-img"><img src="${esc(cityPhoto(c))}" alt="" loading="lazy"></span>
              <span class="t-row-t"><b>${esc(c.name)}</b><small>${kmBetween(base, c)} km${c.id === toC.id ? " · shown above" : ""}</small></span>
            </a>
            <a class="t-price" href="${travelLinks(base, c, dateIn.value, backIn.value)[0].href}" target="_blank" rel="noopener">Check price<span class="visually-hidden"> from ${esc(base.name)} to ${esc(c.name)} on Google Flights (opens in a new tab)</span></a>
          </li>`).join("")}
        </ul>
        <a class="t-every" href="https://www.skyscanner.net/transport/flights-from/${base.airport.toLowerCase()}/" target="_blank" rel="noopener">
          <b>See the cheapest flights from ${esc(base.name)}</b>
          <span>Skyscanner lists every destination, cheapest first</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>
        </a>`;
    };
    paintList();
    dateIn.onchange = () => {
      travelDate = dateIn.value; backIn.min = travelDate || isoDay(0);
      if (backIn.value && travelDate && backIn.value < travelDate) { backIn.value = ""; travelBack = ""; }
      paint(); paintList();
    };
    backIn.onchange = () => { travelBack = backIn.value; paint(); paintList(); };
    $("#t-from").onchange = e => { if (!e.target.value) return; state.travelFrom = e.target.value; save(); go(`#/travel/${toC.id === e.target.value ? "go" : toC.id}`); };
    $("#t-to").onchange = e => { if (e.target.value) go(`#/travel/${e.target.value}`); };
    $("#t-swap").onclick = () => { state.travelFrom = toC.id; save(); go(`#/travel/${fromC.id}`); };
    paint();
  }

  /* ---------------- Accounts & sync (Supabase) ---------------- */
  // The publishable key is meant to be public. Row-level security in the database
  // (supabase/setup.sql) lets each person read and write only their own journal and photos.
  const SUPABASE_URL = "https://faznmophcukohjnxdwgn.supabase.co";
  const SUPABASE_KEY = "sb_publishable_oWewg_Oe25t3hulGGIQItA_WMsyMLMC";
  const SYNC_KEY = "wanderquest.sync"; // { uid, pushedAt, uploaded: [photoId] }
  const sbc = window.supabase && window.supabase.createClient
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "wanderquest.auth" } })
    : null;
  let user = null;
  let syncStatus = "idle"; // idle | saving | saved | offline
  let syncMeta = { uid: null, pushedAt: 0, uploaded: [] };
  try { syncMeta = Object.assign(syncMeta, JSON.parse(localStorage.getItem(SYNC_KEY) || "{}")); } catch (e) { /* keep defaults */ }
  const saveSyncMeta = () => { try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncMeta)); } catch (e) { /* ignore */ } };
  const photoPath = id => `${user.id}/${id}.jpg`;
  const unsynced = () => (syncMeta.pushedAt || 0) < (state.savedAt || 0);

  function syncText() {
    if (syncStatus === "saving") return "Saving to your account…";
    if (syncStatus === "offline" || unsynced()) return "Not saved to your account yet. It will save when you're back online.";
    return "Everything is saved to your account.";
  }
  function setSyncStatus(s) {
    syncStatus = s;
    const el = $("#sync-line"); if (el) el.textContent = syncText();
  }

  function authMessage(err) {
    const m = String((err && err.message) || err || "").toLowerCase();
    if (/already registered|already exists/.test(m)) return "There's already an account with this email. Log in instead.";
    if (/invalid login|invalid credentials/.test(m)) return "That email and password don't match. Check them and try again.";
    if (/password/.test(m) && /(weak|short|at least|characters)/.test(m)) return "Choose a longer password, at least 8 characters.";
    if (/email/.test(m) && /invalid/.test(m)) return "Check the email address. It doesn't look right.";
    if (/rate|too many/.test(m)) return "Too many tries. Wait a minute, then try again.";
    if (!navigator.onLine || /fetch|network|failed to/.test(m)) return "Couldn't reach WanderQuest. Check your connection and try again.";
    return "Something went wrong. Try again in a moment.";
  }

  let syncTimer = null, syncing = false, syncAgain = false;
  function scheduleSync() {
    if (!user || !sbc) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushState, 1200);
    scheduleSyncShare();
  }
  // Shared sections follow your journal: redone whenever it changes (only what you've set to Friends is sent).
  const scheduleSyncShare = () => { if (typeof scheduleShare === "function") scheduleShare(); };
  async function pushState() {
    if (!user || !sbc || !state.profile) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true; setSyncStatus("saving");
    const at = state.savedAt;
    try {
      const { error } = await sbc.from("user_data").upsert({ user_id: user.id, data: state, updated_at: new Date().toISOString() });
      if (error) throw error;
      syncMeta.pushedAt = at; saveSyncMeta();
      setSyncStatus("saved");
    } catch (e) { setSyncStatus("offline"); }
    finally {
      syncing = false;
      if (syncAgain) { syncAgain = false; pushState(); }
    }
  }
  async function pullRemote() {
    const { data, error } = await sbc.from("user_data").select("data").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    return data && data.data && data.data.profile ? data.data : null;
  }
  function applyRemote(remote) {
    state = normalize(remote);
    urlCache.clear();
    save(true);
    syncMeta.pushedAt = state.savedAt; saveSyncMeta();
  }
  async function wipeLocal() {
    state = emptyState();
    try { localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
    await clearLocalPhotos().catch(() => {});
    urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear();
    syncMeta = { uid: null, pushedAt: 0, uploaded: [] }; saveSyncMeta();
    resetSocial(); shareMeta = { uid: null, rows: {} }; saveShareMeta(); // friends list and sharing bookkeeping belong to the account
    try { sessionStorage.removeItem("wanderquest.invite"); localStorage.removeItem("wanderquest.trips"); localStorage.removeItem("wanderquest.tripOutbox"); } catch (e) { /* ignore */ }
  }

  async function uploadPhoto(id, blob) {
    if (!user || !sbc || !blob) return false;
    try {
      const { error } = await sbc.storage.from("photos").upload(photoPath(id), blob, { upsert: true, contentType: blob.type || "image/jpeg" });
      if (error) throw error;
      if (!syncMeta.uploaded.includes(id)) { syncMeta.uploaded.push(id); saveSyncMeta(); }
      return true;
    } catch (e) { return false; }
  }
  async function downloadPhoto(id) {
    if (!user || !sbc) return null;
    try {
      const { data, error } = await sbc.storage.from("photos").download(photoPath(id));
      if (error || !data) return null;
      await putLocalPhoto(id, data).catch(() => {});
      if (!syncMeta.uploaded.includes(id)) { syncMeta.uploaded.push(id); saveSyncMeta(); }
      return data;
    } catch (e) { return null; }
  }
  function removeCloudPhoto(id) {
    syncMeta.uploaded = syncMeta.uploaded.filter(x => x !== id); saveSyncMeta();
    if (user && sbc) sbc.storage.from("photos").remove([photoPath(id)]).catch(() => {});
  }
  // Copies any photos that were taken offline or before the account existed.
  let uploadingAll = null;
  function uploadPendingPhotos() {
    if (!user || !sbc) return Promise.resolve();
    if (uploadingAll) return uploadingAll;
    uploadingAll = (async () => {
      for (const m of state.memories) {
        if (!m.photoId || syncMeta.uploaded.includes(m.photoId)) continue;
        const blob = await getLocalPhoto(m.photoId).catch(() => null);
        if (blob) await uploadPhoto(m.photoId, blob);
      }
    })().finally(() => { uploadingAll = null; });
    return uploadingAll;
  }
  const photosPending = () => state.memories.some(m => m.photoId && !syncMeta.uploaded.includes(m.photoId));

  // After logging in or signing up: decide whose journal this device should show.
  // Returns "home" when there's a journal to show, "onboard" when the account has none yet.
  async function adoptAccount() {
    const remote = await pullRemote();
    if (syncMeta.uid && syncMeta.uid !== user.id) {
      await wipeLocal(); // someone else's journal was on this device
    } else if (!syncMeta.uid && state.profile && remote) {
      if (!confirm("This phone has a journal that isn't in your account. Replace it with the journal saved in your account?")) {
        await sbc.auth.signOut({ scope: "local" }).catch(() => {});
        user = null;
        return "cancel";
      }
      await wipeLocal();
    }
    syncMeta.uid = user.id; saveSyncMeta();
    if (remote) { applyRemote(remote); plannerSync(); return "home"; }
    if (state.profile) { await pushState(); uploadPendingPhotos(); plannerSync(); return "home"; }
    return "onboard";
  }

  // Older accounts kept the birthday with the account and in the journal. Remove both.
  async function forgetBirthday() {
    if (!user || !sbc) return;
    const meta = user.user_metadata || {};
    if (meta.birthday != null || meta.age != null) {
      const { data } = await sbc.auth.updateUser({ data: { birthday: null, age: null } }).catch(() => ({}));
      if (data && data.user) user = data.user;
    }
    if (hadBirthday && state.profile) { hadBirthday = false; state.savedAt = Date.now(); save(true); await pushState(); }
  }

  // On start: show this device's copy right away, then bring it up to date with the account.
  // Pages that need to know whether you're logged in (Friends) wait for this first check.
  let cloudChecked = false, cloudCheckedResolve;
  const cloudReady = new Promise(r => { cloudCheckedResolve = r; });
  async function startCloud() {
    try { await startCloudInner(); } finally { cloudChecked = true; cloudCheckedResolve(); }
  }
  async function startCloudInner() {
    if (!sbc) return;
    let session = null;
    try { session = (await sbc.auth.getSession()).data.session; } catch (e) { /* offline */ }
    if (!session) return;
    user = session.user;
    // The page was drawn before we knew you're logged in: drop the "only on this phone" reminder.
    const nudgeCard = $("#nudge-acct"); if (nudgeCard) nudgeCard.remove();
    try {
      if (syncMeta.uid !== user.id) {
        const next = await adoptAccount();
        if (next !== "cancel") { go(next === "home" ? "#/journal" : "#/welcome"); forgetBirthday(); }
        return;
      }
      const remote = await pullRemote();
      if (remote && (remote.savedAt || 0) > (state.savedAt || 0)) {
        const busy = !sheet.hidden || draft;
        applyRemote(remote);
        if (!busy) rerender();
      } else if (state.profile && (unsynced() || !remote)) {
        await pushState();
      } else setSyncStatus("saved");
      uploadPendingPhotos();
      forgetBirthday();
      loadSocial(); // your username and friends; also brings shared sections up to date
      plannerSync(); // trips: send offline changes, move this phone's trips up, move old weekend plans (once)
      alertsRefresh(); // keeps this phone's alert time zone current
      if (onPassport() && !$(".phone-card") && phoneCardHTML()) redrawListPage(); // the page was drawn before the login was found
    } catch (e) { setSyncStatus("offline"); }
  }
  window.addEventListener("online", () => { if (user) { if (unsynced()) pushState(); uploadPendingPhotos(); } });

  async function logOut() {
    if (unsynced()) await pushState();
    if (photosPending()) { toast("Saving photos to your account…"); await uploadPendingPhotos(); }
    const risky = unsynced() || photosPending();
    const msg = risky
      ? "Some changes haven't reached your account yet because you're offline. If you log out now, they'll be lost. Log out anyway?"
      : "Log out? Your journal stays in your account. It will be removed from this phone until you log in again.";
    if (!confirm(msg)) return;
    await alertsForget();
    await sbc.auth.signOut({ scope: "local" }).catch(() => {});
    user = null;
    await wipeLocal();
    go("#/welcome");
    toast("Logged out");
  }

  function passwordField(id, auto) {
    return `<div class="pw-wrap"><input id="${id}" type="password" autocomplete="${auto}" minlength="8"><button type="button" data-show="${id}">Show</button></div>`;
  }
  function bindShowButtons(root) {
    root.querySelectorAll("[data-show]").forEach(b => b.onclick = () => {
      const i = $("#" + b.dataset.show, root); const show = i.type === "password";
      i.type = show ? "text" : "password"; b.textContent = show ? "Hide" : "Show";
    });
  }

  function openChangePassword() {
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Change password</h2>
      <form class="acct-form" id="pw-form">
        <div class="ofield"><label for="np">New password</label>${passwordField("np", "new-password")}<span class="ohint">8+ characters</span></div>
        <p class="form-err" id="np-err" role="alert"></p>
        <button class="btn primary block" type="submit">Save password</button>
      </form>`, body => {
      bindShowButtons(body);
      $("#pw-form", body).onsubmit = async e => {
        e.preventDefault();
        const pw = $("#np", body).value, err = $("#np-err", body), btn = e.target.querySelector("button[type=submit]");
        if (pw.length < 8) { err.textContent = "Use at least 8 characters."; return; }
        btn.disabled = true; err.textContent = "";
        const { error } = await sbc.auth.updateUser({ password: pw }).catch(x => ({ error: x }));
        btn.disabled = false;
        if (error) { err.textContent = /different from the old/i.test(error.message || "") ? "That's your current password. Choose a new one." : authMessage(error); return; }
        closeSheet(); toast("Password changed");
      };
    });
  }

  // For journals made before accounts existed: create an account and copy the journal into it.
  function openCreateAccount() {
    const p = state.profile || {};
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Create account</h2>
      <p class="lede" style="margin-bottom:16px">Your journal and photos will be copied to your account.</p>
      <form class="acct-form" id="ca-form">
        <label class="ofield">Email<input id="ca-email" type="email" inputmode="email" autocomplete="email" value="${esc(p.email || "")}"></label>
        <div class="ofield"><label for="ca-pw">Password</label>${passwordField("ca-pw", "new-password")}<span class="ohint">8+ characters</span></div>
        <p class="form-err" id="ca-err" role="alert"></p>
        <button class="btn primary block" type="submit">Create account</button>
      </form>`, body => {
      bindShowButtons(body);
      $("#ca-form", body).onsubmit = async e => {
        e.preventDefault();
        const email = $("#ca-email", body).value.trim(), pw = $("#ca-pw", body).value;
        const err = $("#ca-err", body), btn = e.target.querySelector("button[type=submit]");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = "Check the email address. It doesn't look right."; return; }
        if (pw.length < 8) { err.textContent = "Use at least 8 characters for the password."; return; }
        btn.disabled = true; btn.textContent = "Creating account…"; err.textContent = "";
        try {
          const { data, error } = await sbc.auth.signUp({ email, password: pw, options: { data: { first: p.first || "", last: p.last || "" } } });
          if (error) throw error;
          if (!data.session) throw new Error("no session");
          user = data.user;
          state.profile.email = email;
          syncMeta.uid = user.id; syncMeta.uploaded = []; saveSyncMeta();
          save();
          await pushState(); uploadPendingPhotos();
          closeSheet(); rerender(); toast("Account created. Your journal is saved.");
        } catch (x) {
          err.textContent = authMessage(x);
          btn.disabled = false; btn.textContent = "Create account";
        }
      };
    });
  }

  /* ---------------- Log in ---------------- */
  function viewLogin() {
    document.body.classList.add("onboarding");
    document.title = "Log in · WanderQuest";
    main.innerHTML = `
      <div class="onb">
        <div class="onb-head"><button class="onb-back" id="l-back" aria-label="Back">${ICON.back}</button></div>
        <form class="onb-form" id="l-form" novalidate>
          <div class="onb-body">
            <h1>Log in</h1>
            <label class="ofield">Email<input id="l-email" type="email" inputmode="email" autocomplete="email"></label>
            <div class="ofield"><label for="l-pw">Password</label>${passwordField("l-pw", "current-password")}</div>
            <p class="form-err" id="l-err" role="alert"></p>
            <p class="onb-note">New to WanderQuest? <a href="#/welcome">Create your passport</a></p>
        <p class="fineprint login-forgot">Forgot your password? Resetting it by email isn't available yet. Ask the person who shared WanderQuest with you.</p>
          </div>
          <div class="onb-foot"><button class="btn primary block" id="l-go" type="submit">Log in</button></div>
        </form>
      </div>`;
    bindShowButtons(main);
    $("#l-back").onclick = () => go(state.profile ? "#/journal" : "#/welcome");
    $("#l-form").onsubmit = async e => {
      e.preventDefault();
      const email = $("#l-email").value.trim(), pw = $("#l-pw").value, err = $("#l-err"), btn = $("#l-go");
      if (!email || !pw) { err.textContent = "Enter your email and password."; return; }
      if (!sbc) { err.textContent = authMessage("network"); return; }
      btn.disabled = true; btn.textContent = "Logging in…"; err.textContent = "";
      try {
        const { data, error } = await sbc.auth.signInWithPassword({ email, password: pw });
        if (error) throw error;
        user = data.user;
        const next = await adoptAccount();
        if (next === "cancel") { btn.disabled = false; btn.textContent = "Log in"; return; }
        if (next === "home") { go("#/journal"); toast(`Welcome back, ${state.profile.first}`); forgetBirthday(); return; }
        // Account exists but setup was never finished: continue from step 2.
        const meta = user.user_metadata || {};
        startOnboarding(false);
        Object.assign(draft, { first: meta.first || "", last: meta.last || "", email: user.email });
        onbStep = draftValid(0) ? 1 : 0;
        go("#/welcome");
      } catch (x) {
        err.textContent = authMessage(x);
        btn.disabled = false; btn.textContent = "Log in";
      }
    };
  }


  /* ---------------- Onboarding ---------------- */
  // Step 1 creates the account in Supabase. The password goes only to Supabase, never into the app's storage.
  const ONB_STEPS = ["signup", "type", "destination", "wishlist"];
  let draft = null;
  let onbStep = 0;
  const CITY_LIST = DATA.countries.flatMap(co => co.cities.map(id => CITIES[id]));
  const CITY_CO = {}; DATA.countries.forEach(co => co.cities.forEach(id => { CITY_CO[id] = co.id; }));
  const coIdOf = c => c && CITY_CO[c.id];
  const countryOf = cityId => DATA.countries.find(co => co.cities.includes(cityId));
  // A new account is made at step 1 unless someone is already logged in or is editing an older on-device journal.
  const needsAccount = () => !user && !draft.editing && !draft.skip;
  const offersAccount = () => !user && !draft.editing; // the email + password fields are shown
  const coreValid = () => { const d = draft; return !!(d.first.trim() && d.over13 && HOME_CUR[d.from]); };

  function startOnboarding(editing) {
    const p = state.profile;
    const meta = (user && user.user_metadata) || {};
    draft = p ? { ...p, over13: true, pw: "", editing: !!editing, wishCities: [...state.wishCities], places: [...state.plan] }
              : { first: meta.first || "", last: meta.last || "", email: user ? user.email : "", pw: "", over13: false, mode: null, city: null, tripFrom: "", tripTo: "", editing: false, wishCities: [], places: [], query: "" };
    draft.query = "";
    ["first", "last", "email", "tripFrom", "tripTo"].forEach(k => { draft[k] = String(draft[k] || ""); }); // older or edited profiles may lack these
    if (!HOME_CUR[draft.from]) draft.from = guessHomeCountry(); // home country: a best guess from the phone's language, which they confirm
    if (draft.city && !CITIES[draft.city]) { draft.city = null; draft.country = null; } // city no longer in the app
    draft.wishCities = draft.wishCities.filter(id => CITIES[id]);
    draft.places = draft.places.filter(id => SPOTS[id]);
    onbStep = 0;
  }

  function draftValid(i) {
    const d = draft;
    if (i === 0) {
      if (!coreValid()) return false;
      if (!needsAccount()) return true;
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim()) && d.pw.length >= 8;
    }
    if (i === 1) return !!d.mode;
    if (i === 2) return !!d.city;
    return true;
  }

  function passportCard() {
    const d = draft;
    const name = [d.first.trim(), d.last.trim()].filter(Boolean).join(" ");
    const initials = ((d.first.trim()[0] || "") + (d.last.trim()[0] || "")).toUpperCase() || "WQ";
    const bits = [];
    if (HOME_CUR[d.from]) bits.push(flagOf(d.from) + " " + regionName(d.from));
    if (d.mode) bits.push(d.mode === "study" ? "Student abroad" : "Traveler");
    if (d.city) bits.push(CITIES[d.city].name);
    return `
      <svg class="pcard-rings" viewBox="0 0 260 260" aria-hidden="true"><circle cx="130" cy="130" r="120"/><circle cx="130" cy="130" r="92"/><circle cx="130" cy="130" r="64"/><path d="M10 130h240M130 10v240M45 45l170 170M215 45L45 215"/></svg>
      <div class="pcard-top">WANDERQUEST PASSPORT</div>
      <div class="pcard-row">
        <div class="pcard-initials">${esc(initials)}</div>
        <div class="pcard-text">
          <div class="pcard-name${name ? "" : " is-empty"}">${esc(name || "Your name")}</div>
          <div class="pcard-meta">${esc(bits.join("  ·  "))}</div>
        </div>
      </div>`;
  }
  function refreshCard() {
    const card = $("#pcard"); if (card) card.innerHTML = passportCard();
    const d = draft, wasSkip = d.skip;
    if (ONB_STEPS[onbStep] === "signup" && offersAccount()) d.skip = false; // "Create account" needs email + password
    const btn = $("#onb-next"); if (btn) btn.disabled = !draftValid(onbStep);
    d.skip = wasSkip;
    const skip = $("#onb-skip"); if (skip) skip.disabled = !coreValid();
  }

  // First screen for someone new: what WanderQuest is, before any form.
  function viewIntro() {
    const pics = ["florence", "paris", "barcelona"].map(id => CITIES[id]).filter(Boolean);
    main.innerHTML = `
      <div class="intro">
        <div class="intro-pics" aria-hidden="true">${pics.map((c, i) => `
          <figure class="intro-pic p${i}" style="--acc:${c.accent}"><img src="${esc(cityPhoto(c))}" alt=""><figcaption>${esc(c.name)}</figcaption></figure>`).join("")}
        </div>
        <div class="intro-body">
          <p class="intro-brand">WanderQuest</p>
          <h1>Your time abroad, one stamp at a time</h1>
          <ul class="intro-points">
            <li><span class="ip-ic">${ICON.pin}</span><span><b>Collect stamps</b>Mark places “Visited” in ${Object.keys(CITIES).length} cities across Europe and North Africa.</span></li>
            <li><span class="ip-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${TRAVEL_ICON.train}</svg></span><span><b>Plan weekend trips</b>Compare trains, buses and flights from your city.</span></li>
            <li><span class="ip-ic">${ICON.camera}</span><span><b>Keep a photo journal</b>Every visit and memory in one passport.</span></li>
          </ul>
        </div>
        <div class="onb-foot intro-foot">
          <button class="btn primary block" id="intro-go">Get started</button>
          <a class="btn line block" href="#/login">I already have an account</a>
        </div>
      </div>`;
    $("#intro-go").onclick = () => { draft.introDone = true; viewOnboarding(); window.scrollTo(0, 0); };
  }

  function viewOnboarding() {
    if (!draft) startOnboarding(false);
    document.body.classList.add("onboarding");
    document.title = "Welcome · WanderQuest";
    if (onbStep === 0 && !draft.editing && !user && !draft.introDone) return viewIntro();
    const d = draft, step = ONB_STEPS[onbStep];
    const bars = ONB_STEPS.map((_, i) => `<span class="${i <= onbStep ? "on" : ""}"></span>`).join("");
    const head = onbStep > 0
      ? `<button class="onb-back" id="onb-back" aria-label="Back">${ICON.back}</button>`
      : (d.editing ? `<button class="onb-back" id="onb-cancel" aria-label="Cancel editing">${ICON.back}</button>`
        : d.introDone ? `<button class="onb-back" id="onb-intro" aria-label="Back">${ICON.back}</button>` : `<span class="onb-brand">WanderQuest</span>`);
    let body = "";

    if (step === "signup") {
      body = `
        <h1>${d.editing ? "Your passport" : "Create your passport"}</h1>
        <div class="onb-grid2">
          <label class="ofield">First name<input id="f-first" autocomplete="given-name" value="${esc(d.first)}"></label>
          <label class="ofield">Last name<input id="f-last" autocomplete="family-name" placeholder="Optional" value="${esc(d.last)}"></label>
        </div>

        <div class="ofield">
          <label for="f-home">Home country</label>
          <div class="select-wrap"><select id="f-home" class="oselect" aria-describedby="f-home-hint" data-search="Home country">${homeCountryOptions(d.from)}</select></div>
          <span class="ohint" id="f-home-hint">Where you're from. We use it to show exchange rates into your own money.</span>
        </div>
        ${d.editing ? "" : `<label class="ocheck"><input type="checkbox" id="f-13" ${d.over13 ? "checked" : ""}><span>I'm 13 or older</span></label>`}
        ${user ? `<p class="onb-note">Logged in as <b>${esc(user.email)}</b></p>` : ""}
        ${offersAccount() ? `
        <div class="acct-box" role="group" aria-labelledby="acct-h">
          <p class="acct-h" id="acct-h">Save your passport to an account <small>Recommended</small></p>
          <p class="onb-note">Keeps your stamps and photos safe if you lose your phone. You can also do this later in Settings. Already have one? <a href="#/login">Log in</a></p>
          <label class="ofield">Email<input id="f-email" type="email" inputmode="email" autocomplete="email" value="${esc(d.email)}"></label>
          <div class="ofield">
            <label for="f-pw">Password</label>
            <div class="pw-wrap">
              <input id="f-pw" type="password" autocomplete="new-password" value="${esc(d.pw)}">
              <button type="button" id="f-pw-show">Show</button>
            </div>
            <span class="ohint${d.pw.length >= 8 ? " ok" : ""}" id="f-pw-hint">${d.pw.length >= 8 ? "Looks good" : "8+ characters"}</span>
          </div>
        </div>` : ""}
        <p class="form-err" id="onb-err" role="alert"></p>`;
    } else if (step === "type") {
      const opt = (id, title, text, icon) => `
        <button class="onb-choice${d.mode === id ? " is-on" : ""}" data-mode="${id}" aria-pressed="${d.mode === id}">
          <span class="oc-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg></span>
          <span class="oc-text"><strong>${title}</strong><span>${text}</span></span>
          <span class="oc-tick">${ICON.check}</span>
        </button>`;
      body = `<h1>Studying or traveling?</h1>
        ${opt("study", "Studying abroad", "A semester or year abroad", "M2 9l10-5 10 5-10 5zM6 11v5c3 2.5 9 2.5 12 0v-5M22 9v6")}
        ${opt("travel", "Traveling", "A trip or getaway", "M4 8h16v11H4zM9 8V5h6v3M4 13h16")}`;
    } else if (step === "destination") {
      const q = (d.query || "").trim().toLowerCase();
      if (!d.country && d.city) d.country = countryOf(d.city).id;
      const country = DATA.countries.find(co => co.id === d.country);
      const list = q ? CITY_LIST.filter(c => (c.name + " " + c.country).toLowerCase().includes(q))
                     : country ? country.cities.map(id => CITIES[id]) : [];
      const listTitle = q ? (list.length ? "Matching cities" : "") : country ? `Cities in ${country.name}` : "";
      body = `<h1>${d.mode === "travel" ? "Where to?" : "Where are you studying?"}</h1>
        <label class="osearch"><span class="visually-hidden">Search cities</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="f-q" type="search" value="${esc(d.query || "")}" placeholder="Search cities" autocomplete="off"></label>
        <div class="ofield">
          <label for="f-country">Or choose a country</label>
          <div class="select-wrap"><select id="f-country" class="oselect" data-search="Choose a country">
            <option value="">Choose a country</option>
            ${DATA.countries.map(co => `<option value="${co.id}" ${d.country === co.id ? "selected" : ""}>${co.flag} ${esc(co.name)}</option>`).join("")}
          </select></div>
        </div>
        ${listTitle ? `<h2>${esc(listTitle)}</h2>` : ""}
        <div class="ocities" id="ocities">
          ${list.map(c => `<button class="ocity${d.city === c.id ? " is-on" : ""}" data-city="${c.id}" aria-pressed="${d.city === c.id}" style="--acc:${c.accent}">
            <span class="ocode">${c.code}</span><span class="otext"><strong>${esc(c.name)}</strong><span>${esc(c.country)}</span></span></button>`).join("")
            || (q ? `<p class="onb-note">No cities match “${esc(d.query.trim())}”. Try another spelling, or choose a country.</p>` : "")}
        </div>
        ${d.city && d.mode === "travel" ? `<div class="onb-grid2"><label class="ofield">Arriving<input id="f-from" type="date" value="${esc(d.tripFrom)}"></label><label class="ofield">Leaving<input id="f-to" type="date" value="${esc(d.tripTo)}"></label></div>` : ""}`;
    } else {
      const c = CITIES[d.city];
      body = `<h1>Your wishlist</h1>
        <label class="osearch"><span class="visually-hidden">Search places in ${esc(c.name)}</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="f-wq" type="search" value="${esc(d.wq || "")}" placeholder="Search places in ${esc(c.name)}" autocomplete="off"></label>
        <h2 id="wq-h1">In ${esc(c.name)}</h2>
        <div class="ochips">${c.spots.map(sp => { const on = d.places.includes(sp.id); return `<button class="ochip${on ? " is-on" : ""}" data-place="${sp.id}" data-find="${esc(sp.name + " " + (sp.subtitle || ""))}" aria-pressed="${on}">${on ? ICON.check : ICON.plus}${esc(sp.name)}</button>`; }).join("")}</div>
        <p class="onb-note" id="wq-none1" hidden>No places in ${esc(c.name)} match.</p>
        <h2 id="wq-h2">Weekend trips from ${esc(c.name)}</h2>
        <p class="onb-note">Closest first. Pick a few you'd like to see.</p>
        <label class="osearch"><span class="visually-hidden">Search cities or countries</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="f-wc" type="search" value="${esc(d.wc || "")}" placeholder="Search cities or countries" autocomplete="off"></label>
        <p class="onb-note" id="wq-none2" hidden>No cities match. Try another spelling or a country.</p>
        <div class="otiles">${CITY_LIST.filter(x => x.id !== c.id).sort((x, y) => kmBetween(c, x) - kmBetween(c, y)).map(x => { const on = d.wishCities.includes(x.id); return `<button class="otile${on ? " is-on" : ""}" data-wish="${x.id}" data-find="${esc(x.name + " " + x.country)}" aria-pressed="${on}" style="--acc:${x.accent}"><span class="ot-ring">${ICON.check}</span><strong>${esc(x.name)}</strong><span>${x.flag} ${kmBetween(c, x)} km</span></button>`; }).join("")}</div>`;
    }

    const nextLabel = step === "signup" ? (offersAccount() ? "Create account" : "Continue") :step === "wishlist" ? (d.wishCities.length || d.places.length ? "Done" : "Skip for now") : "Continue";
    main.innerHTML = `
      <div class="onb">
        <div class="onb-head">${head}<div class="onb-bars" aria-hidden="true">${bars}</div><span class="onb-step">Step ${onbStep + 1} of 4</span></div>
        <div class="pcard" id="pcard">${passportCard()}</div>
        <div class="onb-body">${body}</div>
        <div class="onb-foot">
          <button class="btn primary block" id="onb-next" ${draftValid(onbStep) ? "" : "disabled"}>${nextLabel}</button>
          ${step === "signup" && offersAccount() ? `<button class="btn line block" id="onb-skip" ${coreValid() ? "" : "disabled"}>Continue without an account</button>` : ""}
        </div>
      </div>`;
    bindOnboarding();
  }

  function bindOnboarding() {
    const d = draft;
    const on = (id, ev, fn) => { const el = $("#" + id); if (el) el.addEventListener(ev, fn); };
    on("onb-back", "click", () => { onbStep--; viewOnboarding(); });
    on("onb-cancel", "click", () => { draft = null; go("#/journal"); });
    on("onb-intro", "click", () => { d.introDone = false; viewOnboarding(); });
    on("onb-skip", "click", () => {
      if (!coreValid()) return;
      d.skip = true; d.pw = "";
      onbStep++; viewOnboarding(); window.scrollTo(0, 0);
    });
    on("f-13", "change", e => { d.over13 = e.target.checked; refreshCard(); });
    [["f-first", "first"], ["f-last", "last"], ["f-email", "email"], ["f-home", "from"], ["f-from", "tripFrom"], ["f-to", "tripTo"]]
      .forEach(([id, key]) => ["input", "change"].forEach(ev => on(id, ev, e => { d[key] = e.target.value; refreshCard(); })));
    on("f-pw", "input", e => {
      d.pw = e.target.value; refreshCard();
      const hint = $("#f-pw-hint"); const ok = d.pw.length >= 8;
      hint.textContent = ok ? "Looks good" : "8+ characters"; hint.classList.toggle("ok", ok);
    });
    on("f-pw-show", "click", e => { const i = $("#f-pw"); const show = i.type === "password"; i.type = show ? "text" : "password"; e.target.textContent = show ? "Hide" : "Show"; });
    on("f-q", "input", e => {
      d.query = e.target.value; const pos = e.target.selectionStart;
      viewOnboarding(); const q = $("#f-q"); q.focus(); q.setSelectionRange(pos, pos);
    });
    // Wishlist step: the search box filters both lists in place (keeps what you've typed while you pick).
    const wqFilter = () => {
      const run = (sel, none, text) => { const f = fold((text || "").trim()); let n = 0; main.querySelectorAll(sel).forEach(b => { const hit = !f || fold(b.dataset.find).split(/[\s,()'’.-]+/).some(w => w.startsWith(f)) || (f.length >= 3 && fold(b.dataset.find).includes(f)); b.hidden = !hit; n += hit; }); const p = $(none); if (p) p.hidden = n > 0; };
      run(".ochip", "#wq-none1", d.wq); run(".otile", "#wq-none2", d.wc);
    };
    on("f-wq", "input", e => { d.wq = e.target.value; wqFilter(); });
    on("f-wc", "input", e => { d.wc = e.target.value; wqFilter(); });
    if ($("#f-wq")) wqFilter();
    main.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { d.mode = b.dataset.mode; viewOnboarding(); });
    const pickCity = id => {
      if (d.city !== id) { d.places = d.places.filter(p => SPOTS[p] && SPOTS[p].cityId === id); }
      d.city = id; d.country = countryOf(id).id; d.query = "";
      d.wishCities = d.wishCities.filter(x => x !== d.city);
      viewOnboarding();
    };
    main.querySelectorAll("[data-city]").forEach(b => b.onclick = () => pickCity(b.dataset.city));
    on("f-country", "change", e => {
      d.country = e.target.value || null; d.query = "";
      const co = DATA.countries.find(x => x.id === d.country);
      if (co && co.cities.length === 1) return pickCity(co.cities[0]); // only one city: choose it
      if (d.city && (!co || !co.cities.includes(d.city))) d.city = null;
      viewOnboarding();
      const sel = $("#f-country"); if (sel) sel.focus();
    });
    main.querySelectorAll("[data-place]").forEach(b => b.onclick = () => { const id = b.dataset.place; d.places = d.places.includes(id) ? d.places.filter(x => x !== id) : [...d.places, id]; viewOnboarding(); });
    main.querySelectorAll("[data-wish]").forEach(b => b.onclick = () => { const id = b.dataset.wish; d.wishCities = d.wishCities.includes(id) ? d.wishCities.filter(x => x !== id) : [...d.wishCities, id]; viewOnboarding(); });
    on("onb-next", "click", async e => {
      if (ONB_STEPS[onbStep] === "signup" && offersAccount()) d.skip = false;
      if (!draftValid(onbStep)) {
        const err = $("#onb-err");
        if (err && ONB_STEPS[onbStep] === "signup") err.textContent = !coreValid() ? "Add your first name and your home country, and tick “I'm 13 or older”." : "Add an email and a password of 8+ characters, or continue without an account.";
        return;
      }
      if (ONB_STEPS[onbStep] === "signup" && needsAccount()) {
        const ok = await createAccount(e.currentTarget);
        if (!ok) return;
      }
      if (onbStep < ONB_STEPS.length - 1) { onbStep++; viewOnboarding(); window.scrollTo(0, 0); return; }
      await finishOnboarding();
    });
  }

  async function createAccount(btn) {
    const d = draft, err = $("#onb-err");
    if (!sbc) { err.textContent = authMessage("network"); return false; }
    btn.disabled = true; btn.textContent = "Creating account…"; err.textContent = "";
    try {
      const { data, error } = await sbc.auth.signUp({
        email: d.email.trim(), password: d.pw,
        options: { data: { first: d.first.trim(), last: d.last.trim() } }
      });
      if (error) throw error;
      if (!data.session) throw new Error("no session");
      user = data.user;
      d.pw = "";
      // A fresh account: anything on this device from before is carried into it.
      if (syncMeta.uid && syncMeta.uid !== user.id) await wipeLocal();
      syncMeta.uid = user.id; syncMeta.uploaded = []; saveSyncMeta();
      return true;
    } catch (x) {
      err.textContent = authMessage(x);
      if (/already/.test(err.textContent)) err.innerHTML = `${esc(err.textContent.replace(" Log in instead.", ""))} <a href="#/login">Log in instead</a>`;
      else err.textContent += " You can also continue without an account and add one later in Settings.";
      btn.disabled = false; btn.textContent = "Create account";
      return false;
    }
  }

  async function finishOnboarding() {
    const d = draft;
    const prev = state.profile || {};
    state.profile = {
      first: d.first.trim(), last: d.last.trim(), email: user ? user.email : d.email.trim(),
      over13: true,
      from: d.from,
      mode: d.mode, city: d.city,
      tripFrom: d.mode === "travel" ? d.tripFrom : "", tripTo: d.mode === "travel" ? d.tripTo : "",
      createdAt: prev.createdAt || Date.now(),
      ...(prev.color ? { color: prev.color } : {})
    };
    state.wishCities = d.wishCities;
    // places picked here join the plan; keep anything planned elsewhere
    const otherCityPlans = state.plan.filter(id => SPOTS[id] && SPOTS[id].cityId !== d.city);
    state.plan = [...new Set([...otherCityPlans, ...d.places])];
    if (!state.travelFrom) state.travelFrom = d.city;
    save();
    const editing = d.editing;
    draft = null;
    document.body.classList.remove("onboarding");
    go("#/journal");
    toast(editing ? "Saved" : `Welcome to WanderQuest, ${state.profile.first}`);
  }

  /* ---------------- City hub (Home) ---------------- */
  const shortDay = iso => new Date(iso + "T12:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

  /* ================= Overhaul (v2): photo-first screens ================= */
  // Place types. Every place has one; older data without a type counts as a sight.
  const TYPES = {
    sight:     { label: "Sights", one: "Sight", icon: '<path d="M3 21h18M5 21V10l7-5 7 5v11M9 21v-6h6v6"/>' },
    nightlife: { label: "Nightlife", one: "Nightlife", icon: '<path d="M5 4h14l-7 8zM12 12v7M8 20h8"/>' },
    sports:    { label: "Sports", one: "Sports", icon: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17M6 6c3 3 3 9 0 12M18 6c-3 3-3 9 0 12"/>' },
    food:      { label: "Food & markets", one: "Food", icon: '<path d="M7 3v8M5 3v5a2 2 0 004 0V3M7 11v10M17 3c-2 0-3 2-3 5v5h3v8"/>' }
  };
  Object.values(SPOTS).forEach(sp => { if (!TYPES[sp.type]) sp.type = "sight"; });
  const cityPhoto = (c, nth = 0) => { const withPhoto = c.spots.filter(sp => sp.image).sort((a, b) => !!a.credit - !!b.credit); return (withPhoto[nth] || withPhoto[0] || {}).image || ""; };
  // A photo when we have a checked one; otherwise a clean tile with the place's type icon.
  // Wikimedia Commons photos need their photographer and licence shown (Unsplash ones don't).
  const creditLine = sp => sp.credit ? `<details class="photo-cr"><summary aria-label="Photo credit">©</summary><span>Photo: ${esc(sp.credit.by || "Wikimedia Commons")}, <a href="${esc(sp.credit.page)}" target="_blank" rel="noopener">${esc(sp.credit.lic || "Wikimedia Commons")}</a></span></details>` : "";
  function openCredits() {
    const list = Object.values(SPOTS).filter(sp => sp.credit && sp.image).sort((a, b) => a.name.localeCompare(b.name));
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Photo and data credits</h2>
      <p class="lede">Public holidays in the semester planner come from <a href="https://github.com/commenthol/date-holidays" target="_blank" rel="noopener">date-holidays</a> by commenthol and contributors, mostly based on Wikipedia, under <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA</a>. We kept only public holidays for our cities' regions, in English. Full details are in HOLIDAYS-LICENSE.md in the app's code.</p>
      <p class="lede">Most place photos are from Unsplash. These ${list.length} are from Wikimedia Commons, shared by their photographers under free licences.</p>
      <ul class="credit-list">${list.map(sp => `<li><b>${esc(sp.name)}</b>, ${esc(CITIES[sp.cityId].name)}<br><span>${esc(sp.credit.by || "Unknown")}, <a href="${esc(sp.credit.page)}" target="_blank" rel="noopener">${esc(sp.credit.lic)}</a></span></li>`).join("")}</ul>`);
  }
  const spotImg = sp => sp.image
    ? `<img src="${esc(sp.image)}" alt="" loading="lazy">`
    : `<span class="noimg" aria-hidden="true"><svg viewBox="0 0 24 24">${TYPES[sp.type].icon}</svg></span>`;

  const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.6A4.3 4.3 0 0112 7.3a4.3 4.3 0 017.5 2.6c0 6-7.5 10.6-7.5 10.6z"/></svg>';
  const kmBetween = (a, b) => Math.round(distanceM(a.lat, a.lng, b.lat, b.lng) / 1000);
  const homeCity = () => state.profile && CITIES[state.profile.city] ? CITIES[state.profile.city] : null;

  function heartBtn(c) {
    const on = state.wishCities.includes(c.id);
    return `<button class="heart" data-wish="${c.id}" aria-pressed="${on}" aria-label="Save ${esc(c.name)} to your list">${HEART}</button>`;
  }
  function saveBtn(s) {
    const on = state.plan.includes(s.id), been = !!state.visits[s.id];
    return `<button class="save" data-save="${s.id}" aria-pressed="${on}" aria-label="Save ${esc(s.name)}">${ICON.bookmark}</button>
      <button class="vtick" data-visit="${s.id}" aria-pressed="${been}" aria-label="${been ? `Visited ${esc(s.name)}. Open to add photos or a note` : `Mark ${esc(s.name)} visited`}">${ICON.check}</button>`;
  }
  function cityCard(c, sub, size) {
    const h = homeCity();
    return `<div class="cc2 ${size || ""}" style="--acc:${c.accent}">
        <a class="cc2-link" href="#/city/${c.id}">
          <img src="${esc(cityPhoto(c))}" alt="" loading="lazy">
          <span class="cc2-text"><b>${esc(c.name)}</b><small>${sub}</small></span>
        </a>
        ${h && h.id === c.id ? "" : heartBtn(c)}
      </div>`;
  }
  const onPassport = () => /^#\/(journal|passport)?$/.test(location.hash || "#/");
  function toggleWish(id) {
    const c = CITIES[id]; if (!c) return;
    const on = state.wishCities.includes(id);
    state.wishCities = on ? state.wishCities.filter(x => x !== id) : [...state.wishCities, id];
    save();
    document.querySelectorAll(`[data-wish="${id}"]`).forEach(b => b.setAttribute("aria-pressed", String(!on)));
    toast(on ? `${c.name} removed from your list` : `${c.name} saved to your list`);
    // On the Passport the city moves between "Your wishlist" and "Where next", so redraw in place.
    redrawListPage();
  }
  function toggleSave(id) {
    const s = SPOTS[id]; if (!s) return;
    const on = state.plan.includes(id);
    state.plan = on ? state.plan.filter(x => x !== id) : [...state.plan, id];
    save();
    document.querySelectorAll(`[data-save="${id}"]`).forEach(b => b.setAttribute("aria-pressed", String(!on)));
    toast(on ? `${s.name} removed from saved places` : `${s.name} saved`);
    redrawListPage();
  }

  // Shown instead of an empty stamp list: a photo card pointing at the first stamp to collect.
  function goalCard(c) {
    return `<a class="goal" href="#/city/${c.id}" style="--acc:${c.accent}">
        <img src="${esc(cityPhoto(c, 1))}" alt="" loading="lazy">
        <span class="goal-text"><small>Your first stamp</small><b>${esc(c.name)}</b>
          <span>Its stamp unlocks the moment you arrive.</span></span>
      </a>`;
  }

  // One compact card per city: its best-known photo on top, your saved places listed underneath.
  const SC_SHOW = 4;
  function savedCityCard({ city, list }) {
    const more = list.length - SC_SHOW;
    return `<article class="sc" style="--acc:${city.accent}">
        <a class="sc-top" href="#/city/${city.id}">
          <img src="${esc(cityPhoto(city))}" alt="" loading="lazy">
          <span class="sc-name"><b>${esc(city.name)}</b><small>${list.length} saved</small></span>
        </a>
        <ul class="sc-list">${list.slice(0, SC_SHOW).map(sp => `
          <li><button class="sc-row" data-spot="${sp.id}">
            <span class="sc-thumb">${spotImg(sp)}</span>
            <span class="sc-t"><b>${esc(sp.name)}</b><small>${esc(TYPES[sp.type].one)}</small></span>
            ${state.visits[sp.id] ? `<i class="sc-done">${ICON.check}<b class="visually-hidden">Visited</b></i>` : ""}
          </button></li>`).join("")}
        </ul>
        <a class="sc-more" href="#/city/${city.id}">${more > 0 ? `${more} more saved · ` : ""}See all in ${esc(city.name)}</a>
      </article>`;
  }

  /* ---------------- Home country and money ----------------
     Where you're from (profile.from, an ISO country code) sets your home currency. Exchange rates are
     real: fetched from open.er-api.com (free, daily, no key; credit required) and kept on the device
     for 12 hours so the card still shows the last rate offline. */
  const HOME_CUR = {};
  "AFAFNALALLDZDZDASUSDADEURAOAOAAIXCDAGXCDARARSAMAMDAWAWGAUAUDATEURAZAZNBSBSDBHBHDBDBDTBBBBDBYBYNBEEURBZBZDBJXOFBMBMDBTINRBOBOBBABAMBWBWPBRBRLVGUSDBNBNDBGEURBFXOFBIBIFKHKHRCMXAFCACADCVCVEBQUSDKYKYDCFXAFTDXAFCLCLPCNCNYCXAUDCCAUDCOCOPKMKMFCGXAFCDCDFCKNZDCRCRCHREURCUCUPCWXCGCYEURCZCZKCIXOFDKDKKDJDJFDMXCDDODOPECUSDEGEGPSVUSDGQXAFERERNEEEURSZSZLETETBFKFKPFODKKFJFJDFIEURFREURGFEURPFXPFGAXAFGMGMDGEGELDEEURGHGHSGIGIPGREURGLDKKGDXCDGPEURGUUSDGTGTQGGGBPGNGNFGWXOFGYGYDHTHTGHNHNLHKHKDHUHUFISISKININRIDIDRIRIRRIQIQDIEEURIMGBPILILSITEURJMJMDJPJPYJEGBPJOJODKZKZTKEKESKIAUDXKEURKWKWDKGKGSLALAKLVEURLBLBPLSZARLRLRDLYLYDLICHFLTEURLUEURMOMOPMGMGAMWMWKMYMYRMVMVRMLXOFMTEURMHUSDMQEURMRMRUMUMURYTEURMXMXNFMUSDMDMDLMCEURMNMNTMEEURMSXCDMAMADMZMZNMMMMKNAZARNRAUDNPNPRNLEURNCXPFNZNZDNINIONEXOFNGNGNNUNZDNFAUDKPKPWMKMKDMPUSDNONOKOMOMRPKPKRPWUSDPSILSPAPABPGPGKPYPYGPEPENPHPHPPNNZDPLPLNPTEURPRUSDQAQARRORONRURUBRWRWFREEURWSWSTSMEURSASARSNXOFRSRSDSCSCRSLSLESGSGDSXXCGSKEURSIEURSBSBDSOSOSZAZARGSGBPKRKRWSSSSPESEURLKLKRBLEURSHSHPKNXCDLCXCDMFEURPMEURVCXCDSDSDGSRSRDSJNOKSESEKCHCHFSYSYPSTSTNTWTWDTJTJSTZTZSTHTHBTLUSDTGXOFTKNZDTOTOPTTTTDTNTNDTMTMTTCUSDTVAUDTRTRYVIUSDUGUGXUAUAHAEAEDGBGBPUSUSDUYUYUUZUZSVUVUVVAEURVEVESVNVNDWFXPFEHMADYEYERZMZMWZWUSDAXEUR".match(/.{5}/g).forEach(x => { HOME_CUR[x.slice(0, 2)] = x.slice(2); });
  const dnRegion = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch (e) { return null; } })();
  const dnCur = (() => { try { return new Intl.DisplayNames(["en"], { type: "currency" }); } catch (e) { return null; } })();
  const regionName = code => (dnRegion && dnRegion.of(code)) || code;
  const curName = code => (dnCur && dnCur.of(code)) || code;
  const flagOf = code => String.fromCodePoint(...[...code].map(ch => 0x1F1E6 + ch.charCodeAt(0) - 65));
  const HOME_COUNTRIES = Object.keys(HOME_CUR).map(code => ({ code, name: regionName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  const guessHomeCountry = () => { const r = ((navigator.language || "").split("-")[1] || "").toUpperCase(); return HOME_CUR[r] ? r : ""; };
  const homeCountryOptions = sel => `<option value="">Choose your country</option>` +
    HOME_COUNTRIES.map(x => `<option value="${x.code}"${x.code === sel ? " selected" : ""}>${flagOf(x.code)} ${esc(x.name)}</option>`).join("");
  // Currency of each country in the app; everywhere else uses the euro.
  const CO_CUR = { albania: "ALL", bosnia: "BAM", czechia: "CZK", denmark: "DKK", egypt: "EGP", hungary: "HUF", iceland: "ISK", moldova: "MDL",
    morocco: "MAD", "north-macedonia": "MKD", norway: "NOK", poland: "PLN", romania: "RON", serbia: "RSD", sweden: "SEK",
    switzerland: "CHF", tunisia: "TND", turkey: "TRY", uk: "GBP" };
  const curOfCity = c => CO_CUR[coIdOf(c)] || "EUR";
  const homeCur = () => { const f = state.profile && state.profile.from; return f && HOME_CUR[f] ? HOME_CUR[f] : ""; };
  const RATE_KEY = "wanderquest.rates", RATE_FRESH_MS = 12 * 3600000;
  const cachedRates = base => { try { const r = JSON.parse(localStorage.getItem(RATE_KEY)); return r && r.base === base && r.rates ? r : null; } catch (e) { return null; } };
  let ratesP = null;
  function loadRates(base) {
    const have = cachedRates(base);
    if (!base || (have && Date.now() - have.fetched < RATE_FRESH_MS)) return Promise.resolve(have);
    if (ratesP) return ratesP;
    ratesP = fetch(`https://open.er-api.com/v6/latest/${base}`).then(r => r.json()).then(j => {
      if (j.result !== "success" || !j.rates) throw new Error("rates");
      const v = { base, rates: j.rates, updated: (j.time_last_update_unix || 0) * 1000, fetched: Date.now() };
      try { localStorage.setItem(RATE_KEY, JSON.stringify(v)); } catch (e) {}
      return v;
    }).catch(() => have).finally(() => { ratesP = null; });
    return ratesP;
  }
  const fmtNum = n => new Intl.NumberFormat(undefined, { maximumSignificantDigits: n >= 100 ? 5 : 4 }).format(n);
  // The line on the money card: "1 USD = 0.86 EUR", or why there's no rate.
  function rateLine(c) {
    const from = homeCur(), to = curOfCity(c);
    if (!from) return { text: "Add your home country to see the rate", missing: true };
    if (from === to) return { text: `Same as at home (${to})` };
    const r = cachedRates(from);
    if (r && r.rates[to]) return { text: `1 ${from} = ${fmtNum(r.rates[to])} ${to}` };
    return { text: navigator.onLine === false ? "Rate shows when you're online" : "Getting today's rate…", pending: true };
  }
  // Fill in the rate once it arrives (cards are drawn first, then updated in place).
  function fillRates() {
    const from = homeCur();
    if (!from || !document.querySelector("[data-rate]")) return;
    loadRates(from).then(() => document.querySelectorAll("[data-rate]").forEach(el => {
      const c = CITIES[el.dataset.rate]; if (c) el.textContent = rateLine(c).text;
    }));
  }

  // "Good to know": phrases (one card, tap for all), local time for other cities, money with the
  // exchange rate from your home currency, and the emergency number last. All real data.
  function goodToKnow(c, withTime) {
    const sosNum = (String(c.sos).match(/\d+/) || ["112"])[0];
    const card = (label, big, small, extra = "") => `<div class="gk ${extra}"><small>${label}</small><b>${big}</b>${small ? `<span>${small}</span>` : ""}</div>`;
    const ph = c.phrases || [];
    const to = curOfCity(c), rl = rateLine(c);
    setTimeout(fillRates, 0);
    return `
      <section class="row gk-row" aria-label="Good to know in ${esc(c.name)}">
        <div class="row-h"><h2>Good to know</h2><span>${esc(c.lang)}</span></div>
        <div class="rail">
          ${transitCardHTML(c)}
          ${ph.length ? `<button class="gk gk-say" data-gk="say" data-city="${c.id}"><small>Say it in ${esc(c.lang)}</small><b>${esc(ph[0][1])}</b><span>${esc(ph[0][0])} · ${ph.length} phrases ›</span></button>` : ""}
          <button class="gk gk-money" data-gk="money" data-city="${c.id}"><small>Money</small><b>${esc(curName(to))}</b><span data-rate="${c.id}">${esc(rl.text)}</span></button>
          <a class="gk gk-sos" href="tel:${sosNum}"><small>Emergency</small><b>${esc(c.sos)}</b><span>${esc(c.sosNote || "Police, ambulance, fire.")} Tap to call.</span></a>
        </div>
      </section>`;
  }
  function openPhrases(c) {
    if (!c) return;
    openSheet(`
      <div class="say-sheet" style="--acc:${c.accent}">
        <h2>Say it in ${esc(c.lang)}</h2>
        <p class="sheet-sub">Everyday phrases for ${esc(c.name)}</p>
        <ul class="say-list">${(c.phrases || []).map(([en, local]) => `<li><small>${esc(en)}</small><b>${esc(local)}</b></li>`).join("")}</ul>
      </div>`);
  }
  function openMoney(c) {
    if (!c) return;
    const from = homeCur(), to = curOfCity(c);
    const sym = esc((c.money.match(/\((.*)\)/) || ["", ""])[1]);
    const draw = () => {
      const r = from ? cachedRates(from) : null, rate = r && r.rates[to];
      if (!from) return `<p class="money-note">Tell us where you're from to see the exchange rate.</p><a class="btn go" href="#/welcome/edit">Add your home country</a>`;
      if (from === to) return `<p class="money-note">${esc(curName(to))} is your home currency too, so prices are what you're used to.</p>`;
      if (!rate) return `<p class="money-note">${navigator.onLine === false ? "The rate shows when you're online." : "Getting today's rate…"}</p>`;
      return `
        <p class="money-rate"><b>1 ${from} = ${fmtNum(rate)} ${to}</b><span>1 ${to} = ${fmtNum(1 / rate)} ${from}</span></p>
        <label class="money-conv"><span>${esc(curName(to))} (${to})</span><input id="mc-to" type="number" inputmode="decimal" min="0" value="10"></label>
        <p class="money-out" id="mc-out" aria-live="polite"></p>
        <p class="money-src">Rate from ${esc(new Date(r.updated || r.fetched).toLocaleDateString(undefined, { day: "numeric", month: "long" }))}. Banks and card fees vary. <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates by Exchange Rate API</a></p>`;
    };
    openSheet(`
      <div class="money-sheet" style="--acc:${c.accent}">
        <h2>Money in ${esc(c.name)}</h2>
        <p class="sheet-sub">${esc(curName(to))}${sym ? ` (${sym})` : ""}${from && from !== to ? ` · from your ${esc(curName(from))}` : ""}</p>
        <div id="money-body">${draw()}</div>
      </div>`, body => {
      const wire = () => {
        const inp = body.querySelector("#mc-to"); if (!inp) return;
        const calc = () => { const r = cachedRates(from), v = parseFloat(inp.value); body.querySelector("#mc-out").textContent = r && v >= 0 ? `${fmtNum(v)} ${to} is about ${fmtNum(v / r.rates[to])} ${from}` : ""; };
        inp.addEventListener("input", calc); calc();
      };
      wire();
      if (from && from !== to && !(cachedRates(from) || {}).rates) loadRates(from).then(() => { const m = body.querySelector("#money-body"); if (m) { m.innerHTML = draw(); wire(); } });
    });
  }

  /* ---------------- Searchable lists ----------------
     Any <select data-search="Title"> is shown as a button that opens a full-screen list with a search
     box (long lists are hard to scroll on a phone). The select stays underneath and keeps its value, so
     the code that reads it and its "change" handlers don't change. */
  const selValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  const isPlaceholder = o => o.value === "" && /^(choose|where was this)/i.test(o.text.trim());
  function enhanceSelects(root) {
    root.querySelectorAll("select[data-search]:not([data-enhanced])").forEach(sel => {
      sel.dataset.enhanced = "1";
      const overlay = !!sel.closest(".pc-change, .here-change");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = overlay ? "sel-btn is-overlay" : "sel-btn" + (sel.classList.contains("oselect") ? " is-big" : "");
      btn.setAttribute("aria-haspopup", "dialog");
      const lab = sel.id && document.querySelector(`label[for="${sel.id}"]`);
      const name = sel.getAttribute("aria-label") || (lab && lab.textContent.trim()) || sel.dataset.search;
      const sync = () => {
        const o = sel.options[sel.selectedIndex];
        if (!overlay) btn.textContent = o ? o.text : "";
        btn.setAttribute("aria-label", overlay ? name : `${name}: ${o ? o.text : ""}. Tap to change`);
      };
      // also follow values set from code (sel.value = …)
      Object.defineProperty(sel, "value", { configurable: true, get() { return selValue.get.call(this); }, set(v) { selValue.set.call(this, v); sync(); } });
      sel.addEventListener("change", sync);
      sel.tabIndex = -1; sel.setAttribute("aria-hidden", "true"); sel.classList.add("sel-hidden");
      sel.after(btn); sync();
      btn.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); openPicker(sel, btn); });
    });
  }
  new MutationObserver(() => enhanceSelects(document.body)).observe(document.body, { childList: true, subtree: true });

  function openPicker(sel, btn) {
    const items = [];
    [...sel.children].forEach(ch => {
      if (ch.tagName === "OPTGROUP") [...ch.children].forEach(o => items.push({ o, group: ch.label }));
      else items.push({ o: ch, group: "" });
    });
    const list = items.filter(x => !isPlaceholder(x.o) && !x.o.disabled);
    const title = sel.dataset.search;
    const box = document.createElement("div");
    box.className = "lpick";
    box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", title);
    box.innerHTML = `
      <div class="lpick-in">
        <div class="lpick-head"><h2>${esc(title)}</h2><button type="button" class="lpick-x" aria-label="Close">${ICON.close || "×"}</button></div>
        <label class="osearch lpick-q"><span class="visually-hidden">Search</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input type="search" placeholder="Search" autocomplete="off" enterkeyhint="go"></label>
        <div class="lpick-list"></div>
      </div>`;
    document.body.appendChild(box);
    document.body.classList.add("lpick-open");
    const q = box.querySelector("input"), out = box.querySelector(".lpick-list");
    const close = () => { box.remove(); document.body.classList.remove("lpick-open"); document.removeEventListener("keydown", onKey, true); btn.focus(); };
    const onKey = e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onKey, true);
    const draw = () => {
      const f = fold(q.value.trim());
      const hits = list.map(x => ({ x, r: !f ? 0 : matchRank(x.o.text, f) >= 0 ? matchRank(x.o.text, f) : matchRank(x.group, f) >= 0 ? 3 : -1 }))
        .filter(h => h.r >= 0);
      if (f) hits.sort((a, b) => a.r - b.r);
      let last = null, html = "";
      hits.forEach(({ x }) => {
        if (!f && x.group !== last) { last = x.group; if (x.group) html += `<p class="lpick-group">${esc(x.group)}</p>`; }
        const on = x.o.value === sel.value;
        html += `<button type="button" class="lpick-item${on ? " is-on" : ""}" data-v="${esc(x.o.value)}" aria-pressed="${on}">
          <span>${esc(x.o.text)}${f && x.group ? `<small>${esc(x.group)}</small>` : ""}</span>${on ? ICON.check : ""}</button>`;
      });
      out.innerHTML = html || `<p class="lpick-none">Nothing matches “${esc(q.value.trim())}”. Try another spelling.</p>`;
    };
    draw();
    q.addEventListener("input", draw);
    q.addEventListener("keydown", e => { if (e.key === "Enter") { const b = out.querySelector(".lpick-item"); if (b) { e.preventDefault(); b.click(); } } });
    out.addEventListener("click", e => {
      const b = e.target.closest(".lpick-item"); if (!b) return;
      const v = b.dataset.v, changed = v !== sel.value;
      sel.value = v; close();
      if (changed) { sel.dispatchEvent(new Event("input", { bubbles: true })); sel.dispatchEvent(new Event("change", { bubbles: true })); }
    });
    box.querySelector(".lpick-x").addEventListener("click", close);
    box.addEventListener("click", e => { if (e.target === box) close(); });
    const cur = out.querySelector(".is-on");
    setTimeout(() => { q.focus({ preventScroll: true }); if (cur) cur.scrollIntoView({ block: "center" }); }, 30);
  }

  /* ---------------- Places visited (Passport) ----------------
     Like the stamps: one sideways row of round photo badges, newest first, a green tick when the visit
     was verified by location. Tapping one opens the place (its photos, video, notes, and "add more"). */
  // Places you've visited, newest first, places with a photo first.
  function visitedList() {
    return [...visitedPlaces()].map(id => {
      const v = state.visits[id];
      const mems = state.memories.filter(m => m.spotId === id);
      const ts = v ? v.ts : Math.min(...mems.map(m => m.ts));
      const own = mems.filter(m => m.photoId).sort((a, b) => b.ts - a.ts)[0]; // your own photo first
      return { s: SPOTS[id], ts, own, proved: provenPlaces().has(id), n: mems.filter(m => m.photoId || m.videoId || m.caption).length };
    }).filter(x => x.s).sort((a, b) => (!!(b.own || b.s.image) - !!(a.own || a.s.image)) || b.ts - a.ts);
  }
  const pvImg = x => x.own ? `<img data-photo="${x.own.photoId}" alt="">` : spotImg(x.s);
  // Places visited: a mosaic of YOUR photos from your visits (one big, four small); "See all" lists every
  // place by city, and "Make a catalog" turns your trips into a PDF or photo ZIP.
  function placesVisitedHTML() {
    const list = visitedList();
    if (!list.length) return "";
    const cities = new Set(list.map(x => x.s.cityId)).size;
    const withPhoto = list.filter(x => x.own);
    const placeIds = new Set(list.map(x => x.s.id));
    const photos = state.memories.filter(m => m.photoId && placeIds.has(m.spotId)).sort((a, b) => b.ts - a.ts);
    const firsts = new Set(withPhoto.map(x => x.own.id));
    const byId = new Map(list.map(x => [x.s.id, x]));
    // One photo per place first (newest place first), then your other photos from those places.
    const order = [...withPhoto.map(x => x.own), ...photos.filter(m => !firsts.has(m.id))];
    const tiles = order.slice(0, 5).map(m => Object.assign({}, byId.get(m.spotId), { own: m }));
    const more = order.length > 5 ? order.length - 4 : 0;
    const actions = `<div class="pv-actions">
        <button class="btn line pv-more">See all ${list.length} ${list.length === 1 ? "place" : "places"}</button>
        ${withPhoto.length ? `<a class="btn line" href="#/catalog">${ICON.book || ""}Make a catalog</a>` : ""}
      </div>`;
    return `
      <section class="row">
        <div class="row-h"><h2>Places visited</h2><span>${list.length} in ${cities} ${cities === 1 ? "city" : "cities"}</span></div>
        ${tiles.length ? `<div class="pvm" data-n="${tiles.length}">${tiles.map((x, i) => more && i === 4
          ? `<button class="pvm-t pv-more" aria-label="See all ${list.length} places visited (${order.length} photos)">${pvImg(x)}<span class="pvm-more">+${more}<small>See all</small></span></button>`
          : `<button class="pvm-t${i === 0 ? " big" : ""}" data-spot="${x.s.id}" style="--acc:${CITIES[x.s.cityId].accent}" aria-label="${esc(x.s.name)}, ${esc(CITIES[x.s.cityId].name)}${x.proved ? ", verified" : ""}">
              ${pvImg(x)}
              <span class="pvm-cap"><b>${esc(x.s.name)}</b>${i === 0 ? `<small>${esc(CITIES[x.s.cityId].name)}</small>` : ""}</span>
            </button>`).join("")}</div>`
        : `<button class="pv-addph" id="pv-addph">${ICON.camera}<b>Add your photos from these places</b><span>They'll show here, and you can make a catalog of your trips.</span></button>`}
        ${actions}
      </section>`;
  }
  function openPlacesVisited() {
    const list = visitedList();
    const byCity = new Map();
    list.slice().sort((a, b) => b.ts - a.ts).forEach(x => { if (!byCity.has(x.s.cityId)) byCity.set(x.s.cityId, []); byCity.get(x.s.cityId).push(x); });
    openSheet(`<h2 id="sheet-title" tabindex="-1">Places visited</h2>
      <p class="lede">${list.length} ${list.length === 1 ? "place" : "places"} in ${byCity.size} ${byCity.size === 1 ? "city" : "cities"}</p>
      ${[...byCity].map(([cid, xs]) => `<h3 class="pvl-h" style="--acc:${CITIES[cid].accent}">${esc(CITIES[cid].name)} <small>${xs.length}</small></h3>
        <div class="pvl">${xs.map(x => `<button class="pvl-row" data-sheet-spot="${x.s.id}"><span class="pvl-img">${pvImg(x)}</span><b>${esc(x.s.name)}</b></button>`).join("")}</div>`).join("")}`,
      body => body.querySelectorAll("[data-sheet-spot]").forEach(b => b.addEventListener("click", () => openSpot(b.dataset.sheetSpot))));
  }

  /* "Add places": search every place in the app and save the ones you want to see. Stays open so you
     can add several; the Passport redraws when it closes. */
  function openPlaceAdder() {
    const home = homeCity();
    const all = Object.values(SPOTS);
    const box = document.createElement("div");
    box.className = "lpick";
    box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", "Add places to your list");
    box.innerHTML = `
      <div class="lpick-in">
        <div class="lpick-head"><h2>Add places</h2><button type="button" class="btn primary lpick-done">Done</button></div>
        <label class="osearch lpick-q"><span class="visually-hidden">Search places, cities or countries</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input type="search" placeholder="Search places, cities or countries" autocomplete="off"></label>
        <div class="lpick-list"></div>
      </div>`;
    document.body.appendChild(box); document.body.classList.add("lpick-open");
    const q = box.querySelector("input"), out = box.querySelector(".lpick-list");
    const opener = document.activeElement;
    let changed = false;
    const close = () => { box.remove(); document.body.classList.remove("lpick-open"); document.removeEventListener("keydown", onKey, true); if (changed) rerender(); if (opener && document.body.contains(opener)) opener.focus(); };
    const onKey = e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onKey, true);
    const row = sp => { const on = state.plan.includes(sp.id), c = CITIES[sp.cityId];
      return `<div class="pa-row"><span class="pa-thumb">${spotImg(sp)}</span><span class="pa-t"><b>${esc(sp.name)}</b><small>${esc(c.name)} · ${esc(TYPES[sp.type].one)}${state.visits[sp.id] ? " · Visited" : ""}</small></span>
        <button type="button" class="pa-save${on ? " is-on" : ""}" data-pa="${sp.id}" aria-pressed="${on}" aria-label="${on ? "Saved" : "Save"} ${esc(sp.name)}">${on ? ICON.check + " Saved" : ICON.plus + " Save"}</button></div>`; };
    const draw = () => {
      const f = fold(q.value.trim());
      let html;
      if (!f) {
        const near = home ? Object.values(CITIES).filter(c => c.id !== home.id).sort((a, b) => kmBetween(home, a) - kmBetween(home, b)).slice(0, 3) : [];
        html = (home ? `<p class="lpick-group">In ${esc(home.name)}</p>${home.spots.map(sp => row(SPOTS[sp.id])).join("")}` : "")
          + near.map(c => `<p class="lpick-group">${esc(c.name)} · ${kmBetween(home, c)} km</p>${c.spots.map(sp => row(SPOTS[sp.id])).join("")}`).join("")
          + `<p class="lpick-none">Search to find places in all ${Object.keys(CITIES).length} cities.</p>`;
      } else {
        const hits = all.map(sp => { const c = CITIES[sp.cityId];
          const r = [matchRank(sp.name, f), matchRank(c.name, f) >= 0 ? 2.5 : -1, matchRank(c.country, f) >= 0 ? 3 : -1].filter(x => x >= 0);
          return { sp, r: r.length ? Math.min(...r) : -1 }; })
          .filter(h => h.r >= 0).sort((a, b) => a.r - b.r || a.sp.name.localeCompare(b.sp.name)).slice(0, 80);
        html = hits.map(h => row(h.sp)).join("") || `<p class="lpick-none">Nothing matches “${esc(q.value.trim())}”. Try a city or another spelling.</p>`;
      }
      out.innerHTML = html;
    };
    draw();
    q.addEventListener("input", draw);
    out.addEventListener("click", e => {
      const b = e.target.closest("[data-pa]"); if (!b) return;
      const id = b.dataset.pa, on = state.plan.includes(id);
      state.plan = on ? state.plan.filter(x => x !== id) : [...state.plan, id];
      save(); changed = true;
      b.classList.toggle("is-on", !on); b.setAttribute("aria-pressed", String(!on));
      b.setAttribute("aria-label", `${!on ? "Saved" : "Save"} ${SPOTS[id].name}`);
      b.innerHTML = !on ? ICON.check + " Saved" : ICON.plus + " Save";
    });
    box.querySelector(".lpick-done").addEventListener("click", close);
    box.addEventListener("click", e => { if (e.target === box) close(); });
    setTimeout(() => q.focus({ preventScroll: true }), 30);
  }

  /* ---------- Home ---------- */
  /* ---------------- My city: the city you're in right now ----------------
     Follows the phone's location (once allowed): in a WanderQuest city it shows that city; otherwise
     your home city. You can also pick a city by hand ("Change"). Kept on this device only
     (localStorage "wanderquest.here"), not synced: it's about where this phone is. */
  const HERE_KEY = "wanderquest.here", HERE_FRESH_MS = 3 * 86400000, POS_FRESH_MS = 5 * 60000;
  let lastPos = null; // { lat, lng, ts } from the last location check
  const readHere = () => { try { return JSON.parse(localStorage.getItem(HERE_KEY)) || null; } catch (e) { return null; } };
  const writeHere = v => { try { localStorage.setItem(HERE_KEY, JSON.stringify(v)); } catch (e) {} };
  function notePosition(pos) {
    lastPos = Object.assign({ ts: Date.now() }, pos);
    setTimeout(() => maybeNudge(lastPos), 1500); // "You're near X. Mark it Visited?"
    const c = cityAt(pos.lat, pos.lng);
    const prev = readHere();
    // a city chosen by hand stays until the phone shows you somewhere else
    if (prev && prev.how === "chosen" && Date.now() - prev.ts < HERE_FRESH_MS && (!c || c.id === prev.cityId)) return c;
    writeHere(c ? { cityId: c.id, how: "gps", ts: Date.now() } : { cityId: null, how: "away", ts: Date.now() });
    return c;
  }
  function currentCity() {
    const home = homeCity(), h = readHere();
    if (h && Date.now() - h.ts < HERE_FRESH_MS) {
      if (h.cityId && CITIES[h.cityId]) return { c: CITIES[h.cityId], how: h.how };
      if (h.how === "away") return { c: home, how: "away" };
    }
    return { c: home, how: "home" };
  }
  const fmtM = m => m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`;

  function viewHome() {
    const p = state.profile;
    if (!p) return go("#/welcome");
    if (!CITIES[p.city]) { // saved city isn't in the app (old backup): ask for it again, keep everything else
      startOnboarding(true); onbStep = ONB_STEPS.indexOf("destination");
      return go("#/welcome/edit");
    }
    setTab("home");
    const home = CITIES[p.city];
    const cur = currentCity(), c = cur.c || home, away = c.id !== home.id;
    document.title = `${c.name} · WanderQuest`;
    const initials = (((p.first || "")[0] || "") + ((p.last || "")[0] || "")).toUpperCase();
    const when = p.mode === "study" ? "Studying abroad"
      : (p.tripFrom ? shortDay(p.tripFrom) + (p.tripTo ? " – " + shortDay(p.tripTo) : "") : "Traveling");
    const seenHere = cityProgress(c).n;
    const hs = homeSections(c);
    // Near you: this city's places, closest first when we know where you are in it.
    const posHere = lastPos && Date.now() - lastPos.ts < POS_FRESH_MS && cityAt(lastPos.lat, lastPos.lng) === c ? lastPos : null;
    const places = c.spots.map(s => ({ s, d: posHere ? distanceM(posHere.lat, posHere.lng, s.lat, s.lng) : null }))
      .sort((a, b) => (a.d != null && b.d != null ? a.d - b.d : 0) || (!!state.visits[a.s.id] - !!state.visits[b.s.id]));
    const how = { gps: "From your location", chosen: "You chose this city", home: "Your home city", away: "You're not in a WanderQuest city, so this is home" }[cur.how];
    const opts = `<option value="">Follow my location</option>` + CITY_LIST.slice().sort((a, b) => a.name.localeCompare(b.name))
      .map(x => `<option value="${x.id}"${cur.how === "chosen" && x.id === c.id ? " selected" : ""}>${esc(x.name)}, ${esc(x.country)}</option>`).join("");

    main.innerHTML = `
      <div class="v2" style="--acc:${c.accent}">
        <header class="hero">
          <img class="hero-img" src="${esc(bigPhoto(cityPhoto(c)))}" alt="">
          <button class="hero-me" id="open-settings" ${meStyle()} aria-label="Your account and settings">${esc(initials)}</button>
          <div class="hero-text">
            <p class="hero-kicker">${away ? "You're in" : `Hi ${esc(p.first)}`}</p>
            <h1>${esc(c.name)}</h1>
            <p class="hero-sub">${away ? `${esc(c.country)} · ${kmBetween(home, c).toLocaleString()} km from ${esc(home.name)}` : `${esc(c.country)} · ${esc(when)}`}</p>
            <div class="hero-progress" aria-label="${seenHere} of ${c.spots.length} places in ${esc(c.name)} visited">
              <span class="hp-bar"><i style="width:${Math.round(seenHere / c.spots.length * 100)}%"></i></span>
              <span>${seenHere} of ${c.spots.length} places visited</span>
            </div>
            <div class="here-pill">
              ${ICON.pin}<span>${esc(how)}</span>
              <label class="here-change">Change<select id="here-pick" aria-label="Choose the city you're in" data-search="Which city are you in?">${opts}</select></label>
            </div>
          </div>
        </header>
        <div id="follow-slot"></div>
        ${hs.nextUp}
        <section class="row">
          <div class="row-h"><h2>${posHere ? "Near you" : `Places in ${esc(c.name)}`}</h2><span class="row-btns"><button class="row-add" id="mc-day">Plan a day</button><a href="#/city/${c.id}">See all</a></span></div>
          <div class="rail">${places.map(({ s, d }) => {
            const v = state.visits[s.id];
            return `
            <div class="lm lm-rail" style="--acc:${c.accent}">
              <button class="lm-open" data-spot="${s.id}">
                ${spotImg(s)}
                <span class="lm-tag${v ? " is-done" : ""}">${v ? "Visited" : d != null ? fmtM(d) + " away" : TYPES[s.type].one}</span>
                <span class="lm-text"><b>${esc(s.name)}</b><small>${esc(s.subtitle)}</small></span>
              </button>
              ${saveBtn(s)}
            </div>`; }).join("")}</div>
        </section>
        ${friendsHereHTML(c)}
        ${mySpotsHTML(c)}
        ${away ? `
        <section class="row">
          <a class="back-home" href="#/travel/${home.id}" data-from="${c.id}">
            <span class="back-home-ic">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5L12 5l8 6.5V20h-5.5v-5h-5v5H4z"/></svg>'}</span>
            <span><b>Getting back to ${esc(home.name)}</b><small>${kmBetween(home, c).toLocaleString()} km · trains, buses and flights</small></span>
          </a>
        </section>` : ""}
        ${goodToKnow(c, away)}
        ${hs.whereNext}
      </div>`;
    $("#open-settings").onclick = openSettings;
    $("#mc-day").onclick = () => openDayPlan(c);
    $("#ms-add").onclick = () => openMySpot(null, c.id);
    if (user && !social.loaded) loadSocial().then(() => { if (/^#\/home/.test(location.hash) && friendsHereHTML(c)) { const y = window.scrollY; viewHome(); window.scrollTo(0, y); } });
    $("#here-pick").onchange = e => {
      const id = e.target.value;
      if (id) writeHere({ cityId: id, how: "chosen", ts: Date.now() });
      else { try { localStorage.removeItem(HERE_KEY); } catch (err) {} }
      rerender();
      if (!id) followLocation(true);
    };
    // Keep up with where you are: check now if location is allowed, else offer to turn it on.
    geoPermission().then(st => {
      const slot = $("#follow-slot"); if (!slot || !document.body.contains(slot)) return;
      if (st === "granted") { if (!lastPos || Date.now() - lastPos.ts > POS_FRESH_MS) followLocation(false); return; }
      if (st === "denied") return;
      slot.innerHTML = `<button class="arrive-card" id="follow-on">
          <span class="arrive-ic">${ICON.pin}</span>
          <span><b>Let this page follow you</b><small>Allow your location and My city shows the city you're in, with the places nearest to you first.</small></span>
        </button>`;
      $("#follow-on").onclick = () => followLocation(true);
    });
  }
  // Find where the phone is; redraw My city if the city (or the order of places) changed.
  async function followLocation(ask) {
    const before = currentCity().c, beforeAt = lastPos;
    const pos = await hereNow();
    if (!pos) { if (ask) toast("Couldn't find your location. Check that it's allowed for this site."); return; }
    const c = notePosition(pos);
    if (!/^#\/home/.test(location.hash)) return;
    const now = currentCity().c;
    if (ask || !before || now.id !== before.id || !beforeAt || c) { const y = window.scrollY; viewHome(); window.scrollTo(0, y); }
  }

  // The My city sections, shared by My city and the Passport.
  function homeSections(c) {
    const saved = state.plan.map(id => SPOTS[id]).filter(Boolean).sort((a, b) => !!b.image - !!a.image); // places with a photo first
    // Saved places grouped by city: your city first, then the cities with the most saved places.
    const savedCities = [...new Set(saved.map(x => x.cityId))].map(id => ({ city: CITIES[id], list: saved.filter(x => x.cityId === id) }))
      .sort((x, y) => (y.city.id === c.id) - (x.city.id === c.id) || y.list.length - x.list.length);
    // Next up: the first saved place in your city you haven't visited yet.
    const nextUp = saved.find(s => s.cityId === c.id && !state.visits[s.id]);
    // Your wishlist (hearted cities) gets its own row; Where next is the closest cities not on it.
    const wish = state.wishCities.map(id => CITIES[id]).filter(x => x && x.id !== c.id);
    // Where next: countries, closest first (by their nearest city); tapping one lets you pick the city.
    const beenCo = visitedCountries();
    const nextCo = DATA.countries.map(co => {
      const opts = co.cities.map(id => CITIES[id]).filter(x => x && x.id !== c.id);
      if (!opts.length) return null;
      const near = opts.reduce((a, b) => kmBetween(c, a) <= kmBetween(c, b) ? a : b);
      return { co, near, km: kmBetween(c, near), n: opts.length };
    }).filter(Boolean).sort((a, b) => beenCo.has(a.co.id) - beenCo.has(b.co.id) || a.km - b.km).slice(0, 10); // ones you've been to go last
    return {
      nextUp: nextUp ? `
        <section class="row">
          <div class="row-h"><h2>Next up</h2></div>
          <div class="nextup" style="--acc:${c.accent}">
            <button class="nextup-main" data-spot="${nextUp.id}">
              <span class="nextup-img">${spotImg(nextUp)}</span>
              <span class="nextup-t"><small>On your list in ${esc(c.name)}</small><b>${esc(nextUp.name)}</b><span>${esc(nextUp.subtitle)}</span></span>
            </button>
            <div class="nextup-actions">
              <button class="btn visited-btn" data-here="${nextUp.id}" aria-pressed="false"><i class="vcircle" aria-hidden="true"></i> Visited</button>
              <a class="btn line" href="https://www.google.com/maps/dir/?api=1&destination=${nextUp.lat},${nextUp.lng}" target="_blank" rel="noopener">Directions</a>
            </div>
          </div>
        </section>` : "",
      startList: saved.length ? "" : `
        <section class="row">
          <div class="row-h"><h2>Start your list</h2><button class="row-add" data-addplaces>${ICON.plus} Add places</button></div>
          <p class="row-note">Tap the bookmark on places you want to see in ${esc(c.name)}.</p>
          <div class="rail">${c.spots.map(s => `
            <div class="lm lm-rail">
              <button class="lm-open" data-spot="${s.id}">
                ${spotImg(s)}
                <span class="lm-text"><b>${esc(s.name)}</b><small>${esc(s.subtitle)}</small></span>
              </button>
              ${saveBtn(s)}
            </div>`).join("")}</div>
        </section>`,
      wishlist: wish.length ? `
        <section class="row">
          <div class="row-h"><h2>Your wishlist</h2><a href="#/travel">Plan a trip</a></div>
          <div class="rail">${wish.map(x => cityCard(x, `${kmBetween(c, x)} km away`)).join("")}</div>
        </section>` : "",
      saved: savedCities.length ? `
        <section class="row">
          <div class="row-h"><h2>Saved places</h2><button class="row-add" data-addplaces>${ICON.plus} Add places</button></div>
          <p class="row-note">${saved.length} in ${savedCities.length} ${savedCities.length === 1 ? "city" : "cities"}</p>
          <div class="rail rail-saved">${savedCities.map(savedCityCard).join("")}
            <button class="sc sc-add" data-addplaces>${ICON.plus}<b>Add more places</b><span>Search every city</span></button></div>
        </section>` : "",
      goodToKnow: goodToKnow(c, false),
      whereNext: `
        <section class="row">
          <div class="row-h"><h2>Where next</h2><a href="#/explore">All countries</a></div>
          <div class="rail">${nextCo.map(({ co, near, km, n }) => `
            <button class="co-card wn-card${beenCo.has(co.id) ? " is-been" : ""}" data-wn="${co.id}" data-near="${c.id}" style="--acc:${near.accent}" aria-label="${esc(co.name)}${co.id === coIdOf(c) ? " (more of it)" : ""}, ${km} km away. Choose a city">
              <img src="${esc(cityPhoto(near))}" alt="" loading="lazy">
              <span class="co-flag" aria-hidden="true">${co.flag}</span>
              ${beenCo.has(co.id) ? `<span class="co-been" aria-hidden="true">${ICON.check} Visited</span>` : ""}
              <span class="co-text"><b>${esc(co.name)}</b><small>${km} km · ${n === 1 ? esc(near.name) : `${n} cities, from ${esc(near.name)}`}</small></span>
            </button>`).join("")}</div>
        </section>`
    };
  }

  /* ---------- Explore ---------- */
  // Search suggestions for Explore: countries, cities and places as you type.
  const fold = t => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  function matchRank(text, q) {
    const t = fold(text);
    if (t.startsWith(q)) return 0;
    if (t.split(/[\s\-'’().]+/).some(w => w.startsWith(q))) return 1;
    return q.length >= 3 && t.includes(q) ? 2 : -1;
  }
  function suggestions(raw) {
    const q = fold(raw.trim());
    if (!q) return [];
    const out = [];
    DATA.countries.forEach(co => { const r = matchRank(co.name, q); if (r >= 0) out.push({ kind: "country", r: r + 0.2, co }); });
    CITY_LIST.forEach(c => { const r = matchRank(c.name, q); if (r >= 0) out.push({ kind: "city", r, c }); });
    Object.values(SPOTS).forEach(sp => { const r = matchRank(sp.name, q); if (r >= 0) out.push({ kind: "spot", r: r + 0.4, sp }); });
    return out.sort((x, y) => x.r - y.r).slice(0, 8);
  }
  // Countries grouped into regions for Explore (the map chips and the photo rails below).
  const REGIONS = [
    { id: "british",   name: "British Isles",     countries: ["uk", "ireland"] },
    { id: "western",   name: "Western Europe",    countries: ["france", "netherlands", "belgium", "luxembourg", "switzerland", "monaco"] },
    { id: "southern",  name: "Southern Europe",   countries: ["spain", "italy", "portugal", "greece", "malta", "cyprus"] },
    { id: "central",   name: "Central Europe",    countries: ["germany", "austria", "czechia", "poland", "hungary", "slovakia", "slovenia"] },
    { id: "nordic",    name: "Nordic & Baltic",   countries: ["norway", "sweden", "denmark", "finland", "iceland", "estonia", "latvia", "lithuania"] },
    { id: "southeast", name: "Balkans & Turkey",  countries: ["croatia", "serbia", "bosnia", "montenegro", "albania", "north-macedonia", "kosovo", "romania", "bulgaria", "moldova", "turkey"] },
    { id: "africa",    name: "North Africa",      countries: ["morocco", "tunisia", "egypt"] }
  ];
  (() => { // any country not placed above still shows up
    const placed = new Set(REGIONS.flatMap(r => r.countries));
    const rest = DATA.countries.filter(co => !placed.has(co.id)).map(co => co.id);
    if (rest.length) REGIONS.push({ id: "more", name: "More places", countries: rest });
  })();
  const COUNTRY = Object.fromEntries(DATA.countries.map(co => [co.id, co]));
  const regionCities = r => r.countries.flatMap(id => (COUNTRY[id] ? COUNTRY[id].cities : []).map(cid => CITIES[cid]));

  let leafletP = null, xmap = null, exploreRegion = "all", exploreRegionSet = false;
  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    return leafletP || (leafletP = new Promise((res, rej) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "vendor/leaflet/leaflet.css";
      document.head.appendChild(css);
      const js = document.createElement("script"); js.src = "vendor/leaflet/leaflet.js";
      js.onload = () => res(window.L); js.onerror = () => { leafletP = null; rej(new Error("map")); };
      document.head.appendChild(js);
    }));
  }
  const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  const wishCo = id => COUNTRY[id].cities.some(c => state.wishCities.includes(c)); // a city in it is on your wishlist
  function countryCard(co) {
    const cities = co.cities.map(id => CITIES[id]);
    const wished = wishCo(co.id);
    const lead = cities[0];
    const been = visitedCountries().has(co.id);
    return `<button class="co-card${been ? " is-been" : ""}" data-country="${co.id}" style="--acc:${lead.accent}" aria-label="${esc(co.name)}${wished ? ", on your wishlist" : ""}${been ? ", visited" : ""}">
        <img src="${esc(cityPhoto(lead))}" alt="" loading="lazy">
        <span class="co-flag" aria-hidden="true">${co.flag}</span>
        <span class="co-wish" aria-hidden="true"${wished ? "" : " hidden"}>${ICON.heart}</span>
        ${been ? `<span class="co-been" aria-hidden="true">${ICON.check} Visited</span>` : ""}
        <span class="co-text"><b>${esc(co.name)}</b>
          <small>${cities.length === 1 ? esc(lead.name) : `${cities.length} cities · ${cities.slice(0, 3).map(c => esc(c.name)).join(", ")}${cities.length > 3 ? "…" : ""}`}</small></span>
      </button>`;
  }

  let exploreRefresh = null; // set by Explore so the map and cards update after ticking a country
  function openCountry(id, near) {
    const co = COUNTRY[id]; if (!co) return;
    // From "Where next": closest city first, with its distance, so you can pick where to go.
    const cities = co.cities.map(c => CITIES[c]);
    if (near) cities.sort((a, b) => (a.id === near.id) - (b.id === near.id) || kmBetween(near, a) - kmBetween(near, b));
    const places = cities.reduce((n, c) => n + c.spots.length, 0);
    const h = homeCity();
    const beenCities = totals().cities;
    const tickBtn = () => {
      const fromVisits = cities.filter(c => totals().cities.has(c.id));
      if (fromVisits.length) return `<p class="co-tick is-auto">${ICON.check}<span><b>Visited</b> You've been to ${fromVisits.map(c => esc(c.name)).join(", ")}.</span></p>`;
      const on = state.visitedCountries.includes(id);
      return `<button class="co-tick" id="co-tick" aria-pressed="${on}">${ICON.check}<span>${on ? `<b>Visited</b> Tap to undo` : `<b>I've been to ${esc(co.name)}</b> Tick it off your map`}</span></button>`;
    };
    openSheet(`
      <div class="co-sheet">
        <p class="co-sheet-flag" aria-hidden="true">${co.flag}</p>
        <h2>${esc(co.name)}</h2>
        <p class="sheet-sub">${cities.length} ${cities.length === 1 ? "city" : "cities"} · ${places} places</p>
        <div id="co-tick-wrap">${tickBtn()}</div>
        <ul class="co-cities">${cities.map(c => {
          const seen = cityProgress(c).n;
          const been = beenCities.has(c.id);
          return `<li style="--acc:${c.accent}">
            <a class="co-city" href="#/city/${c.id}">
              <span class="co-city-img"><img src="${esc(cityPhoto(c))}" alt="" loading="lazy">${been ? `<i class="co-city-been" aria-hidden="true">${ICON.check}</i>` : ""}</span>
              <span class="co-city-t"><b>${esc(c.name)}</b><small>${been ? `<span class="been-tag">Visited</span> ` : ""}${near && near.id !== c.id ? `${kmBetween(near, c)} km away · ` : ""}${c.spots.length} places${h && h.id === c.id ? " · Your city" : near && near.id === c.id ? " · You're here" : ""}</small>${seen ? cityBar(c, true) : ""}</span>
            </a>
            ${h && h.id === c.id ? "" : `${provedCities().has(c.id) ? "" : `<button class="ctick" data-ctick-row="${c.id}" aria-pressed="${state.visitedCities.includes(c.id)}" aria-label="I've been to ${esc(c.name)}">${ICON.check}</button>`}${heartBtn(c)}`}
          </li>`; }).join("")}
        </ul>
      </div>`, body => {
      body.querySelectorAll(".co-city").forEach(a => a.addEventListener("click", () => closeSheet()));
      body.querySelectorAll("[data-ctick-row]").forEach(b => b.addEventListener("click", () => {
        const cid = b.dataset.ctickRow, on = toggleCityBeen(cid);
        b.setAttribute("aria-pressed", String(on));
        const li = b.closest("li"), img = li.querySelector(".co-city-img"), tag = li.querySelector(".been-tag");
        const has = on || totals().cities.has(cid);
        if (has && !img.querySelector(".co-city-been")) img.insertAdjacentHTML("beforeend", `<i class="co-city-been" aria-hidden="true">${ICON.check}</i>`);
        if (!has) { const i = img.querySelector(".co-city-been"); if (i) i.remove(); }
        if (has && !tag) li.querySelector(".co-city-t small").insertAdjacentHTML("afterbegin", `<span class="been-tag">Visited</span> `);
        if (!has && tag) tag.remove();
        body.querySelector("#co-tick-wrap").innerHTML = tickBtn(); wire();
        refreshAfterTick();
      }));
      body.querySelectorAll("[data-wish]").forEach(b => b.addEventListener("click", () => { toggleWish(b.dataset.wish); if (exploreRefresh) exploreRefresh(); }));
      const wire = () => {
        const b = body.querySelector("#co-tick"); if (!b) return;
        b.addEventListener("click", () => {
          const on = state.visitedCountries.includes(id);
          state.visitedCountries = on ? state.visitedCountries.filter(x => x !== id) : [...state.visitedCountries, id];
          save();
          toast(on ? `${co.name} unticked` : `${co.name} ticked off`);
          body.querySelector("#co-tick-wrap").innerHTML = tickBtn(); wire();
          body.querySelector("#co-tick").focus();
          if (exploreRefresh) exploreRefresh();
        });
      };
      wire();
    });
  }

  function viewExplore() {
    setTab("explore");
    document.title = "Explore · WanderQuest";
    const h = homeCity();
    // The first time Explore opens, show just your home city's region (the whole world at once is a lot);
    // "Everywhere" is one tap away, and whatever you pick stays while the app is open.
    if (!exploreRegionSet) {
      exploreRegionSet = true;
      const homeRegion = h && REGIONS.find(r => r.countries.includes(coIdOf(h)));
      if (homeRegion) exploreRegion = homeRegion.id;
    }
    const visited = totals().cities;
    const nCities = Object.keys(CITIES).length;
    main.innerHTML = `
      <div class="v2 xpage">
        <header class="xhead">
          <h1>Explore</h1>
          <p class="xsub">${nCities} cities in ${DATA.countries.length} countries. Tap a pin or a country.</p>
          <div class="xsearch">
            <label class="osearch"><span class="visually-hidden">Search cities and places</span>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
              <input id="x-q" type="search" placeholder="Search cities and places" autocomplete="off"
                role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="x-sug"></label>
            <ul id="x-sug" class="xsug" role="listbox" aria-label="Suggestions" hidden></ul>
          </div>
        </header>

        <div class="xchips" role="group" aria-label="Show a region">
          <button class="xchip" data-region="all" aria-pressed="${exploreRegion === "all"}">Everywhere</button>
          ${REGIONS.map(r => `<button class="xchip" data-region="${r.id}" aria-pressed="${exploreRegion === r.id}">${esc(r.name)}</button>`).join("")}
        </div>

        <section class="xmap-wrap" aria-label="Map of cities">
          <div id="xmap" class="xmap"><p class="xmap-msg">Loading map…</p></div>
          <p class="xstats" id="xstats" aria-live="polite"></p>
          <div class="xpeek" id="xpeek" hidden></div>
          <ul class="xlegend" aria-label="Map key">
            <li><i class="mk-key is-been">${ICON.check}</i>Visited city</li>
            <li><i class="mk-key is-country"></i>Visited country</li>
            <li><i class="mk-key is-wish"></i>On your list</li>
            ${h ? `<li><i class="mk-key is-home"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5L12 5l8 6.5V20h-5.5v-5h-5v5H4z"/></svg></i>Home</li>` : ""}
          </ul>
          <p class="xhint">Drag or swipe with two fingers to move, pinch to zoom. Tap a country to tick it off.</p>
        </section>

        <div id="x-regions">${REGIONS.map(r => {
          const cos = r.countries.map(id => COUNTRY[id]).filter(Boolean).sort((a, b) => wishCo(b.id) - wishCo(a.id)); // wishlist first
          const nc = cos.reduce((n, co) => n + co.cities.length, 0);
          return `<section class="row xreg" data-region="${r.id}">
            <div class="row-h"><h2>${esc(r.name)}</h2><span>${cos.length} ${cos.length === 1 ? "country" : "countries"} · ${nc} ${nc === 1 ? "city" : "cities"}</span></div>
            <div class="rail">${cos.map(countryCard).join("")}</div>
          </section>`; }).join("")}
        </div>
      </div>`;

    // --- region chips + country cards ---
    // A chip only moves the map. Every region's countries stay listed below it, in region order (owner, Dec 24 2026).
    let showRegion = () => {};
    main.querySelectorAll(".xchip").forEach(b => b.addEventListener("click", () => {
      exploreRegion = b.dataset.region;
      main.querySelectorAll(".xchip").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
      showRegion(true);
    }));
    { // keep the chosen chip in view in the sideways chip row
      const on = main.querySelector('.xchip[aria-pressed="true"]'), row = on && on.parentElement;
      if (on && row && on.dataset.region !== "all") row.scrollLeft = Math.max(0, on.offsetLeft - row.offsetLeft - 16);
    }
    main.querySelectorAll("[data-country]").forEach(b => b.addEventListener("click", () => openCountry(b.dataset.country)));

    // --- visited counter (also refreshed after ticking a country) ---
    const paintStats = () => {
      const nCo = visitedCountries().size, nCi = totals().cities.size;
      $("#xstats").innerHTML = `<b>${nCo}</b> of ${DATA.countries.length} countries · <b>${nCi}</b> ${nCi === 1 ? "city" : "cities"} visited`;
    };
    paintStats();
    let restyleCountries = () => {};
    exploreRefresh = () => {
      if (!document.body.contains($("#xmap") || document.createElement("i"))) { exploreRefresh = null; return; }
      paintStats(); restyleCountries();
      const been = visitedCountries();
      main.querySelectorAll(".co-card").forEach(card => {
        const on = been.has(card.dataset.country);
        card.classList.toggle("is-been", on);
        const tag = card.querySelector(".co-been");
        if (on && !tag) card.querySelector(".co-flag").insertAdjacentHTML("afterend", `<span class="co-been" aria-hidden="true">${ICON.check} Visited</span>`);
        if (!on && tag) tag.remove();
        const wished = wishCo(card.dataset.country);
        const heart = card.querySelector(".co-wish"); if (heart) heart.hidden = !wished;
        card.setAttribute("aria-label", COUNTRY[card.dataset.country].name + (wished ? ", on your wishlist" : "") + (on ? ", visited" : ""));
      });
      // keep wishlisted countries at the front of each region (moving the cards keeps their tap handlers)
      main.querySelectorAll(".xreg .rail").forEach(rail => {
        const cards = [...rail.children];
        cards.slice().sort((a, b) => wishCo(b.dataset.country) - wishCo(a.dataset.country) || cards.indexOf(a) - cards.indexOf(b))
          .forEach(card => rail.appendChild(card));
      });
    };

    // --- map ---
    const peek = $("#xpeek");
    const showPeek = c => {
      const seen = cityProgress(c).n;
      peek.style.setProperty("--acc", c.accent);
      peek.innerHTML = `
        <a class="xpeek-img" href="#/city/${c.id}" tabindex="-1" aria-hidden="true"><img src="${esc(cityPhoto(c))}" alt=""></a>
        <div class="xpeek-t">
          <b>${esc(c.name)}</b>
          <small>${visited.has(c.id) ? `<span class="been-tag">${ICON.check} Visited</span> ` : ""}${COUNTRY[countryOf(c.id).id].flag} ${esc(c.country)} · ${c.spots.length} places${seen ? ` · ${seen} visited` : ""}</small>
          <small>${h && h.id === c.id ? "Your home" : h ? `${Math.round(distanceM(h.lat, h.lng, c.lat, c.lng) / 1000).toLocaleString()} km from home` : ""}</small>
          ${seen ? cityBar(c, true) : ""}
          <a class="xpeek-go" href="#/city/${c.id}">Open ${esc(c.name)}</a>
        </div>
        ${h && h.id === c.id ? "" : heartBtn(c)}
        <button class="xpeek-x" aria-label="Close">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'}</button>`;
      peek.hidden = false;
      $(".xpeek-x", peek).onclick = () => { peek.hidden = true; };
    };
    if (xmap) { try { xmap.remove(); } catch (e) {} xmap = null; }
    loadLeaflet().then(L => {
      const el = $("#xmap"); if (!el || !document.body.contains(el)) return;
      el.innerHTML = "";
      const still = reduceMotion();
      // Our own map, drawn from Natural Earth country shapes (public domain): no map tiles, so every
      // name is in English, the borders are one clean set, and moving around never waits on downloads.
      const map = L.map(el, {
        minZoom: 1.5, maxZoom: 10, zoomSnap: 0, zoomDelta: 1,
        scrollWheelZoom: false,             // our own wheel handler below: pinch zooms, two-finger swipe pans
        touchZoom: true, doubleClickZoom: true, bounceAtZoomLimits: false,
        inertia: !still, inertiaDeceleration: 2400, easeLinearity: 0.2, worldCopyJump: false,
        zoomAnimation: !still, markerZoomAnimation: !still, fadeAnimation: false,
        maxBounds: [[-62, -200], [84, 200]], maxBoundsViscosity: 0.85, // the whole world (no Antarctica), so new regions just work
        renderer: L.canvas({ padding: 0.8, tolerance: 6 })
      });
      xmap = map;
      map.attributionControl.setPrefix(false).addAttribution('Borders: <a href="https://www.naturalearthdata.com/">Natural Earth</a>');
      map.createPane("labels").style.zIndex = 450;
      map.getPane("labels").style.pointerEvents = "none";

      // Touchpad and mouse: pinch (ctrl + wheel, or Safari's gesture events) zooms around the pointer,
      // a two-finger swipe pans, and a mouse wheel zooms in half steps.
      el.addEventListener("wheel", e => {
        e.preventDefault();
        const pt = map.mouseEventToContainerPoint(e);
        const lineMode = e.deltaMode !== 0;
        const mouseWheel = lineMode || (!e.ctrlKey && e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
        if (e.ctrlKey || mouseWheel) {
          const dz = mouseWheel ? -Math.sign(e.deltaY) * 0.5 : -e.deltaY * 0.012;
          const z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), map.getZoom() + dz));
          map.setZoomAround(pt, z, { animate: mouseWheel && !still });
        } else {
          map.panBy([e.deltaX, e.deltaY], { animate: false });
        }
      }, { passive: false });
      let gz = null;
      el.addEventListener("gesturestart", e => { e.preventDefault(); gz = map.getZoom(); });
      el.addEventListener("gesturechange", e => {
        e.preventDefault(); if (gz == null) return;
        const z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), gz + Math.log2(e.scale)));
        map.setZoomAround(map.mouseEventToContainerPoint(e), z, { animate: false });
      });
      el.addEventListener("gestureend", e => { e.preventDefault(); gz = null; });

      // Countries: ours are white and tappable (green once visited); neighbours are grey.
      const labels = [];
      const addLabel = (lat, lng, text, cls, lz) => {
        const m = L.marker([lat, lng], { pane: "labels", interactive: false, keyboard: false,
          icon: L.divIcon({ className: "map-label " + cls, iconSize: null, html: `<span>${esc(text)}</span>` }) }).addTo(map);
        labels.push({ m, lz });
      };
      [["Atlantic Ocean", 32, -42, 1.5], ["Mediterranean Sea", 35.3, 18.5, 3.3], ["Black Sea", 43.3, 34.2, 3.3], ["North Sea", 56.2, 3.4, 4.3],
       ["Baltic Sea", 57.6, 19.4, 4.3], ["Norwegian Sea", 67.5, 2, 3.3], ["Adriatic Sea", 42.9, 15.6, 5.3], ["Aegean Sea", 38.9, 25, 5.3],
       ["Tyrrhenian Sea", 40, 12.3, 5.3], ["Red Sea", 21.5, 37.8, 4.3], ["Caspian Sea", 42, 50.8, 4.3], ["Bay of Biscay", 45.5, -4.6, 5.3],
       ["Pacific Ocean", 5, -140, 1.5], ["Pacific Ocean", 10, 165, 2.2], ["South Atlantic", -25, -15, 1.5], ["Indian Ocean", -20, 78, 1.5],
       ["Arctic Ocean", 80, -10, 2.2], ["Southern Ocean", -55, 60, 2.2], ["Caribbean Sea", 15, -75, 3.3], ["Arabian Sea", 15, 64, 3.3],
       ["Bay of Bengal", 15, 88, 3.3], ["South China Sea", 14, 114, 3.3], ["Gulf of Mexico", 25, -90, 3.3], ["Sea of Japan", 40, 134, 4.3]]
        .forEach(([t, la, ln, lz]) => addLabel(la, ln, t, "is-sea", lz));
      fetch("countries.geo.json").then(r => r.json()).then(geo => {
        if (xmap !== map) return;
        const mine = f => !!f.properties.id;
        const style = f => !mine(f)
          ? { fillColor: "#e9ecf1", fillOpacity: 1, color: "#c4cbd7", weight: 0.8, opacity: 1 }
          : visitedCountries().has(f.properties.id)
            ? { fillColor: "#cdeadb", fillOpacity: 1, color: "#17845b", weight: 1.4, opacity: 1 }
            : { fillColor: "#ffffff", fillOpacity: 1, color: "#9ea9ba", weight: 1, opacity: 1 };
        L.geoJSON({ type: "FeatureCollection", features: geo.features.filter(f => !mine(f)) }, { style, interactive: false }).addTo(map);
        const layer = L.geoJSON({ type: "FeatureCollection", features: geo.features.filter(mine) }, {
          style,
          onEachFeature: (f, l) => {
            const co = COUNTRY[f.properties.id]; if (!co) return;
            l.bindTooltip(co.name, { sticky: true, direction: "top", className: "co-tip" });
            l.on("click", ev => { L.DomEvent.stopPropagation(ev); peek.hidden = true; openCountry(co.id); });
            l.on("mouseover", () => { l.setStyle({ weight: 2.4, color: "#172033" }); l.bringToFront(); });
            l.on("mouseout", () => layer.resetStyle(l));
          }
        }).addTo(map);
        restyleCountries = () => layer.setStyle(style);
        geo.features.forEach(f => {
          const pr = f.properties; if (pr.lx == null) return;
          const name = pr.id ? (COUNTRY[pr.id] || {}).name : pr.name;
          if (name) addLabel(pr.ly, pr.lx, name, pr.id ? "is-ours" : "is-other", pr.lz || 6);
        });
        showLabels();
      }).catch(() => {});
      const showLabels = () => { const z = map.getZoom(); labels.forEach(l => { const e = l.m.getElement(); if (e) e.style.display = z >= l.lz ? "" : "none"; }); };

      const all = Object.values(CITIES);
      const prio = c => (h && h.id === c.id ? 0 : state.wishCities.includes(c.id) ? 1 : visited.has(c.id) ? 2 : 3);
      const HOUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5L12 5l8 6.5V20h-5.5v-5h-5v5H4z"/></svg>';
      const cityMarker = c => {
        const home = h && h.id === c.id;
        const cls = [home ? "is-home" : "", visited.has(c.id) ? "is-been" : "", state.wishCities.includes(c.id) ? "is-wish" : ""].join(" ");
        return L.marker([c.lat, c.lng], {
          alt: c.name, keyboard: true, riseOnHover: true, zIndexOffset: 1000 - prio(c) * 100,
          title: home ? `${c.name}, your home` : visited.has(c.id) ? `${c.name}, visited` : c.name,
          icon: L.divIcon({ className: "mk-wrap", iconSize: [36, 36], html: `<span class="mk ${cls}${cityProgress(c).n ? " has-p" : ""}" style="--acc:${c.accent};--p:${cityProgress(c).p}"><i>${home ? HOUSE : visited.has(c.id) ? ICON.check : ""}</i><b>${home ? "Home · " : visited.has(c.id) ? `${ICON.check} ` : ""}${esc(c.name)}</b></span>` })
        }).on("click", () => showPeek(c));
      };
      // Cities that would overlap on screen are grouped into one numbered bubble; tapping it zooms in.
      const clusterMarker = list => {
        const lat = list.reduce((n, c) => n + c.lat, 0) / list.length, lng = list.reduce((n, c) => n + c.lng, 0) / list.length;
        const names = list.map(c => c.name).join(", ");
        const nBeen = list.filter(c => visited.has(c.id)).length;
        const hasHome = h && list.some(c => c.id === h.id);
        return L.marker([lat, lng], {
          title: `${list.length} cities: ${names}${nBeen ? ` (${nBeen} visited)` : ""}`, alt: `${list.length} cities`, keyboard: true, zIndexOffset: 500,
          icon: L.divIcon({ className: "mk-wrap", iconSize: [44, 44], html: `<span class="mkc${nBeen ? " has-been" : ""}${hasHome ? " has-home" : ""}">${hasHome ? `<em>${HOUSE}</em>` : ""}<b>${list.length}</b>${nBeen ? `<i>${ICON.check}${nBeen}</i>` : ""}</span>` })
        }).on("click", () => {
          const z = map.getZoom();
          map.flyToBounds(L.latLngBounds(list.map(c => [c.lat, c.lng])), { padding: [70, 70], maxZoom: 9, duration: still ? 0 : 0.6 });
          if (still && map.getZoom() <= z) map.setView([lat, lng], z + 2);
        });
      };
      const pins = L.layerGroup().addTo(map);
      const draw = () => {
        pins.clearLayers();
        const z = map.getZoom();
        // home is always its own house pin; the other cities are grouped when they'd overlap
        const pts = all.filter(c => !(h && h.id === c.id)).map(c => ({ c, p: map.project([c.lat, c.lng], z) })).sort((a, b) => prio(a.c) - prio(b.c));
        if (h) pins.addLayer(cityMarker(h));
        const used = new Set();
        pts.forEach(a => {
          if (used.has(a)) return;
          const g = [a]; used.add(a);
          pts.forEach(b => { if (!used.has(b) && a.p.distanceTo(b.p) < 40) { g.push(b); used.add(b); } });
          pins.addLayer(g.length === 1 ? cityMarker(a.c) : clusterMarker(g.map(x => x.c)));
        });
      };
      const names = () => el.classList.toggle("show-names", map.getZoom() >= 6);
      // Pinch zoom fires many zoom events: regroup the pins once it settles.
      let settle = null;
      map.on("zoomend", () => { showLabels(); names(); clearTimeout(settle); settle = setTimeout(draw, 90); });

      // Extra buttons under + / −: show where you are, and make the map bigger.
      const Tools = L.Control.extend({
        options: { position: "topleft" },
        onAdd() {
          const box = L.DomUtil.create("div", "leaflet-bar xtools");
          box.innerHTML = `
            <a href="#" role="button" class="xt-me" title="Show where I am" aria-label="Show where I am">${ICON.pin}</a>
            <a href="#" role="button" class="xt-big" title="Make the map bigger" aria-label="Make the map bigger" aria-pressed="false">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></a>`;
          L.DomEvent.disableClickPropagation(box);
          return box;
        }
      });
      map.addControl(new Tools());
      let meDot = null;
      $(".xt-me", el).onclick = async e => {
        e.preventDefault();
        const btn = e.currentTarget; btn.classList.add("is-busy");
        const here = await hereNow();
        btn.classList.remove("is-busy");
        if (!here) return toast("Couldn't find your location. Check that it's allowed for this site.");
        if (meDot) meDot.remove();
        meDot = L.layerGroup([
          L.circleMarker([here.lat, here.lng], { radius: 16, stroke: false, fillColor: "#2557d6", fillOpacity: 0.18, interactive: false }),
          L.circleMarker([here.lat, here.lng], { radius: 7, color: "#ffffff", weight: 3, fillColor: "#2557d6", fillOpacity: 1, interactive: false })
        ]).addTo(map);
        map.flyTo([here.lat, here.lng], Math.max(map.getZoom(), 6), { duration: still ? 0 : 0.8 });
        const c = cityAt(here.lat, here.lng);
        toast(c ? `You're in ${c.name}` : "Here you are");
      };
      $(".xt-big", el).onclick = e => {
        e.preventDefault();
        const wrap = el.closest(".xmap-wrap"), big = !wrap.classList.contains("is-big");
        wrap.classList.toggle("is-big", big);
        e.currentTarget.setAttribute("aria-pressed", String(big));
        e.currentTarget.setAttribute("aria-label", big ? "Make the map smaller" : "Make the map bigger");
        e.currentTarget.title = big ? "Make the map smaller" : "Make the map bigger";
        setTimeout(() => { map.invalidateSize({ pan: false }); if (big) wrap.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" }); }, 60);
      };

      const boundsFor = id => L.latLngBounds((id === "all" ? all : regionCities(REGIONS.find(r => r.id === id))).map(c => [c.lat, c.lng]));
      showRegion = animate => {
        const b = boundsFor(exploreRegion), opts = { padding: [36, 36], maxZoom: 7 };
        if (animate && !still) map.flyToBounds(b, Object.assign({ duration: 0.8 }, opts)); else map.fitBounds(b, opts);
      };
      showRegion(false); draw(); names(); showLabels();
      map.on("click", () => { peek.hidden = true; });
    }).catch(() => { const el = $("#xmap"); if (el) el.innerHTML = `<p class="xmap-msg">The map couldn't load. The countries below still work.</p>`; });

    // --- search with suggestions ---
    const input = $("#x-q"), box = $("#x-sug");
    let items = [], active = -1;
    const close = () => { box.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; };
    const mark = q => text => {
      const t = fold(text), i = t.indexOf(fold(q.trim()));
      if (!q.trim() || i < 0) return esc(text);
      const n = q.trim().length;
      return esc(text.slice(0, i)) + "<mark>" + esc(text.slice(i, i + n)) + "</mark>" + esc(text.slice(i + n));
    };
    const paint = () => {
      const q = input.value;
      items = suggestions(q); active = -1;
      if (!q.trim()) return close();
      const hl = mark(q);
      box.innerHTML = items.length ? items.map((it, i) => {
        if (it.kind === "country") return `<li role="option" id="sug-${i}" data-i="${i}">
            <span class="xs-ic xs-flag">${it.co.flag}</span><span class="xs-t"><b>${hl(it.co.name)}</b><small>Country · ${it.co.cities.length} ${it.co.cities.length === 1 ? "city" : "cities"}</small></span></li>`;
        if (it.kind === "city") return `<li role="option" id="sug-${i}" data-i="${i}">
            <span class="xs-ic" style="--acc:${it.c.accent}"><img src="${esc(cityPhoto(it.c))}" alt=""></span><span class="xs-t"><b>${hl(it.c.name)}</b><small>City · ${esc(it.c.country)}</small></span></li>`;
        const c = CITIES[it.sp.cityId];
        return `<li role="option" id="sug-${i}" data-i="${i}">
            <span class="xs-ic" style="--acc:${c.accent}">${spotImg(it.sp)}</span><span class="xs-t"><b>${hl(it.sp.name)}</b><small>${esc(TYPES[it.sp.type].one)} · ${esc(c.name)}</small></span></li>`;
      }).join("") : `<li class="xs-none" role="option" aria-disabled="true">No cities or places match “${esc(q.trim())}”</li>`;
      box.hidden = false; input.setAttribute("aria-expanded", "true");
    };
    const choose = i => {
      const it = items[i]; if (!it) return;
      close(); input.blur();
      if (it.kind === "city") return go("#/city/" + it.c.id);
      if (it.kind === "spot") return openSpot(it.sp.id);
      input.value = "";
      if (xmap && window.L) xmap.fitBounds(L.latLngBounds(it.co.cities.map(id => [CITIES[id].lat, CITIES[id].lng])), { padding: [36, 36], maxZoom: 8 });
      openCountry(it.co.id);
    };
    const setActive = i => {
      const opts = box.querySelectorAll("[data-i]"); if (!opts.length) return;
      active = (i + opts.length) % opts.length;
      opts.forEach((o, k) => o.setAttribute("aria-selected", String(k === active)));
      input.setAttribute("aria-activedescendant", "sug-" + active);
      opts[active].scrollIntoView({ block: "nearest" });
    };
    input.addEventListener("input", paint);
    input.addEventListener("focus", () => { if (input.value.trim()) paint(); });
    input.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { e.preventDefault(); if (box.hidden) paint(); setActive(active + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1); }
      else if (e.key === "Enter") { e.preventDefault(); choose(active >= 0 ? active : 0); }
      else if (e.key === "Escape") close();
    });
    box.addEventListener("mousedown", e => e.preventDefault());
    box.addEventListener("click", e => { const li = e.target.closest("[data-i]"); if (li) choose(+li.dataset.i); });
    input.addEventListener("blur", () => setTimeout(close, 120));
  }

  /* ---------- City ---------- */
  function viewCity(id) {
    const c = CITIES[id];
    if (!c) return go("#/explore");
    setTab("explore");
    document.title = `${c.name} · WanderQuest`;
    const h = homeCity();
    const seen = cityProgress(c).n;
    const types = Object.keys(TYPES).filter(t => c.spots.some(x => x.type === t));
    main.innerHTML = `
      <div class="v2" style="--acc:${c.accent}">
        <header class="hero hero-city">
          <img class="hero-img" src="${esc(bigPhoto(cityPhoto(c)))}" alt="">
          <a class="hero-back" id="city-back" href="${esc(prevRoute && !prevRoute.startsWith("#/city/" + c.id) ? prevRoute : "#/explore")}" aria-label="Back">${ICON.back}</a>
          ${h && h.id === c.id ? "" : heartBtn(c).replace('class="heart"', 'class="heart hero-heart"')}
          <div class="hero-text">
            <p class="hero-kicker">${esc(c.country)}</p>
            <h1>${esc(c.name)}</h1>
            <p class="hero-sub">${seen ? `${seen} of ${c.spots.length} places visited` : `${c.spots.length} places`}</p>
          </div>
        </header>
        ${h && h.id !== c.id ? `<div class="city-tick" id="city-tick">${cityTickHTML(c)}</div>` : ""}
        ${h && h.id !== c.id ? `<a class="cta" href="#/travel/${c.id}" data-from="${h.id}">Getting to ${esc(c.name)}</a>` : ""}
        <div class="city-tools"><button class="btn line" id="day-plan">Plan a day here</button>${offlineBtnHTML(c)}</div>
        ${goodToKnow(c, !h || h.id !== c.id)}
        <div class="row-h city-places-h"><h2>Places in ${esc(c.name)}</h2></div>
        ${types.length > 1 ? `<div class="ftabs" role="group" aria-label="Show">
          <button class="ftab" data-filter="all" aria-pressed="true">All <span>${c.spots.length}</span></button>
          ${types.map(t => `<button class="ftab" data-filter="${t}" aria-pressed="false">${TYPES[t].label} <span>${c.spots.filter(x => x.type === t).length}</span></button>`).join("")}
        </div>` : ""}
        <section class="lm-list" id="lm-list">
          ${c.spots.map(s => {
            const v = state.visits[s.id];
            return `<div class="lm" data-type="${s.type}">
              <button class="lm-open" data-spot="${s.id}">
                ${spotImg(s)}
                <span class="lm-tag${v ? " is-done" : ""}">${v ? "Visited" : TYPES[s.type].one}</span>
                <span class="lm-text"><b>${esc(s.name)}</b><small>${esc(s.subtitle)}</small></span>
              </button>
              ${saveBtn(s)}
            </div>`;
          }).join("")}
        </section>
      </div>`;
    $("#day-plan").onclick = () => openDayPlan(c);
    const offB = $("#off-btn"); if (offB) offB.onclick = () => toggleOffline(c, offB);
    main.querySelectorAll(".ftab").forEach(b => b.onclick = () => {
      main.querySelectorAll(".ftab").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
      main.querySelectorAll("#lm-list .lm").forEach(el => { el.hidden = b.dataset.filter !== "all" && el.dataset.type !== b.dataset.filter; });
    });
  }

  /* ---------- Passport ---------- */
  // The Passport banner fades through these cities (the owner's pick, Dec 2026), whatever your home city.
  const COVER_CITIES = ["budapest", "barcelona", "paris", "london", "rome", "cairo"];
  // Home city first, then the six (without repeating home): 6 slides, or 7 when home isn't one of them.
  const coverCities = home => [home && home.id, ...COVER_CITIES].filter((id, i, a) => id && CITIES[id] && a.indexOf(id) === i);
  function viewJournal() {
    const p = state.profile || {};
    if (!CITIES[p.city]) { // saved city isn't in the app (old backup): ask for it again, keep everything else
      startOnboarding(true); onbStep = ONB_STEPS.indexOf("destination");
      return go("#/welcome/edit");
    }
    setTab("journal");
    document.title = "Passport · WanderQuest";
    const home = CITIES[p.city];
    const seenHere = cityProgress(home).n;
    const when = p.mode === "study" ? "Studying abroad"
      : (p.tripFrom ? shortDay(p.tripFrom) + (p.tripTo ? " – " + shortDay(p.tripTo) : "") : "Traveling");
    const stampInfo = allStamps();
    const stamped = new Map([...stampInfo].map(([cid, v]) => [cid, v.ts]));
    const proven = provenPlaces();
    const placesN = visitedPlaces().size;
    const beenCo = visitedCountries();
    const initials = (((p.first || "?")[0] || "") + ((p.last || "")[0] || "")).toUpperCase();
    const mems = [...state.memories].sort((a, b) => b.ts - a.ts);
    // Journal: only entries with something in them (a photo, video or note), photos first, newest first.
    // Visits logged without anything added stay out; they still show under Places visited.
    const jMems = mems.filter(m => m.photoId || m.videoId || (m.caption || "").trim()).sort((a, b) => !!(b.photoId || b.videoId) - !!(a.photoId || a.videoId) || b.ts - a.ts);
    const photos = mems.filter(m => m.photoId);
    const favs = photos.filter(m => m.fav);

    // Favorites drift across the screen (a still, swipeable row when reduced motion is on).
    // With no favorites yet, show your latest photos and say how to pin them.
    // Few favorites: fill the belt with your latest photos so one photo isn't repeated over and over.
    const beltItems = favs.length >= 4 ? favs : favs.concat(photos.filter(m => !m.fav).slice(0, 8 - favs.length));
    const beltTile = (m, dup) => `<button class="fav-tile" data-memory="${m.id}"${dup ? ' tabindex="-1" aria-hidden="true"' : ""}>
        <img data-photo="${m.photoId}" alt="${dup ? "" : esc(m.title)}">${m.fav ? `<span class="fav-heart" aria-label="Favorite">${ICON.heart || "♥"}</span>` : ""}
        <span class="fav-cap">${esc(m.title)}</span></button>`;
    let reps = 1; while (beltItems.length && beltItems.length * reps < 6) reps++;
    const beltSet = Array.from({ length: reps }, () => beltItems).flat();
    const favSection = beltItems.length ? `
        <section class="row favs">
          <div class="row-h"><h2>${favs.length ? "Favorites" : "Your photos"}</h2>${favs.length ? `<span>${favs.length} ${favs.length === 1 ? "photo" : "photos"}</span>` : ""}</div>
          ${favs.length ? "" : `<p class="row-note">Open a photo and tap ♥ to keep it here.</p>`}
          <div class="fav-track" style="--dur:${Math.max(24, beltSet.length * 5)}s">
            <div class="fav-belt">${beltSet.map(m => beltTile(m, false)).join("")}<span class="fav-dup">${beltSet.map(m => beltTile(m, true)).join("")}</span></div>
          </div>
        </section>` : ""; // no photos yet: the Journal's "Add your first photos" card is the one place to start

    // Countries you've been to, each with the stamps of the cities you've unlocked there.
    const countries = DATA.countries.filter(co => beenCo.has(co.id) || co.cities.some(id => stamped.has(id)))
      .map(co => ({ co, got: co.cities.filter(id => stamped.has(id)).sort((a, b) => stamped.get(a) - stamped.get(b)) }))
      .sort((a, b) => (Math.min(...a.got.map(id => stamped.get(id)), Infinity)) - (Math.min(...b.got.map(id => stamped.get(id)), Infinity)) || a.co.name.localeCompare(b.co.name));
    const stampDate = ts => new Date(ts).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }).toUpperCase();
    // Country stacks: one small pile per country (newest stamp on top, up to two peeking out behind it),
    // newest country first. Tap a pile to fan its stamps out in a sheet. A country ticked without a city
    // stamp shows a dashed "Add a city" pile that opens the country sheet.
    const stampLink = id => { const pr = stampInfo.get(id).proved; const cp = cityProgress(CITIES[id]); return `<a class="stamp-p" href="#/city/${id}" aria-label="${esc(CITIES[id].name)} stamp, ${pr ? esc(stampDate(stamped.get(id))) : "added by you"}. ${cp.n} of ${cp.total} places visited"><span class="stamp has-ring${pr ? "" : " is-added"}" style="--p:${cp.p}">${stampSVG(CITIES[id], true, pr ? { date: stampDate(stamped.get(id)) } : {})}</span><small>${cp.n}/${cp.total} places</small></a>`; };
    const newest = got => got.length ? Math.max(...got.map(id => stamped.get(id))) : 0;
    const stacks = countries.slice().sort((a, b) => newest(b.got) - newest(a.got) || a.co.name.localeCompare(b.co.name));
    const countryList = countries.length ? `
        <div class="cstacks">${stacks.map(({ co, got }) => {
          const top = got.slice().sort((a, b) => stamped.get(b) - stamped.get(a));
          const pile = top.slice(0, 3).reverse(); // drawn back to front, newest last (on top)
          return `
          <button class="cstack" ${got.length ? `data-stack="${co.id}"` : `data-country="${co.id}"`} style="--acc:${co.color || "#172033"}" aria-label="${esc(co.name)}: ${got.length} of ${co.cities.length} ${co.cities.length === 1 ? "city stamp" : "city stamps"}. ${got.length ? "Show stamps" : "Add a city"}">
            <span class="cstack-pile" data-n="${pile.length}" aria-hidden="true">${pile.length ? pile.map((id, k) => `<span class="cstack-s">${stampSVG(CITIES[id], true, stampInfo.get(id).proved ? { date: stampDate(stamped.get(id)) } : {})}</span>`).join("")
              : `<span class="cstack-empty">Add a city</span>`}</span>
            <span class="cstack-name"><span aria-hidden="true">${co.flag}</span> ${esc(co.name)}</span>
            <small>${got.length} of ${co.cities.length} ${co.cities.length === 1 ? "city" : "cities"}</small>
          </button>`; }).join("")}</div>`
      : `<div class="rail">${goalCard(homeCity() || CITIES.paris)}</div>`;
    const openStack = coId => {
      const e = countries.find(x => x.co.id === coId); if (!e) return;
      const { co, got } = e;
      const list = got.slice().sort((a, b) => stamped.get(b) - stamped.get(a));
      openSheet(`<div class="cfan" style="--acc:${co.color || "#172033"}">
          <h2 id="sheet-title" tabindex="-1"><span aria-hidden="true">${co.flag}</span> ${esc(co.name)}</h2>
          <p class="cfan-sub">${got.length} of ${co.cities.length} ${co.cities.length === 1 ? "city" : "cities"} stamped</p>
          <div class="cfan-grid">${list.map((id, k) => `<div class="cfan-i" style="--k:${k}">${stampLink(id)}</div>`).join("")}</div>
          <button class="btn line cfan-open" data-cfan-country="${co.id}">See all of ${esc(co.name)}</button>
        </div>`, body => {
        const b = body.querySelector("[data-cfan-country]"); if (b) b.onclick = () => openCountry(b.dataset.cfanCountry);
      });
    };

    const coverList = coverCities(home);
    main.innerHTML = `
      <div class="v2 ppage" style="--acc:${home.accent}">
        <header class="pcover has-home">
          <div class="pcover-show" data-n="${coverList.length}" aria-hidden="true">${coverList.map((id, i) => `<img class="pcover-slide" style="--i:${i}" src="${esc(bigPhoto(cityPhoto(CITIES[id])))}" alt=""${i ? ' loading="lazy"' : ""}>`).join("")}</div>
          <div class="pcover-who">
            <button class="pcover-av" id="open-settings" ${meStyle()} aria-label="Your account and settings">${esc(initials)}</button>
            <div><span>Passport</span></div>
          </div>
          <div class="pcover-home">
            <h1 class="pcover-name">${esc([p.first, p.last].filter(Boolean).join(" ") || "Traveler")}</h1>
            <p>${home.flag} ${esc(home.name)}, ${esc(home.country)} · ${esc(when)}</p>
            <div class="hero-progress" aria-label="${seenHere} of ${home.spots.length} places in ${esc(home.name)} visited">
              <span class="hp-bar"><i style="width:${Math.round(seenHere / home.spots.length * 100)}%"></i></span>
              <span>${seenHere} of ${home.spots.length} places in ${esc(home.name)} visited</span>
            </div>
          </div>

          <div class="pcover-stats">
            <div><b>${stamped.size}</b><span>${stamped.size === 1 ? "stamp" : "stamps"}</span></div>
            <div><b>${beenCo.size}</b><span>${beenCo.size === 1 ? "country" : "countries"}</span></div>
            <div><b>${placesN}</b><span>${placesN === 1 ? "place" : "places"}</span></div>
          </div>
          <div class="pcover-acts"><button class="pcover-share pcover-add" id="cover-photos">${ICON.camera}Add photos</button>${stamped.size || beenCo.size ? `<button class="pcover-share" id="share-pass">${ICON.share || ""}Share my passport</button>` : ""}</div>
        </header>
        ${semesterCardHTML("passport")}
        ${phoneCardHTML()}
        ${recapNudgeHTML()}
        ${favSection}
        <div id="arrive-slot"></div>
        <section class="row">
          <div class="row-h"><h2>Countries and stamps</h2><span>${beenCo.size} of ${DATA.countries.length}</span></div>
          ${countryList}
        </section>
        ${placesVisitedHTML()}
        ${!user && (Object.keys(state.visits).length || state.memories.length) ? `
        <button class="safe-nudge" id="nudge-acct">
          <b>Your passport is only on this phone</b>
          <span>Create a free account so your stamps and photos are safe if you lose it.</span>
          <em class="safe-go">Create a free account ›</em>
        </button>` : ""}
        ${recapCardHTML()}
        <section class="row" id="journal">
          <div class="row-h"><h2>Journal</h2><button class="pill-btn" id="add-memory">${ICON.plus} Note</button></div>
          ${jMems.length ? `<div id="j-body">${journalBodyHTML(jMems)}</div>`
            : `<button class="first-mem" id="first-memory"><span class="first-mem-ic">${ICON.camera}</span><b>Add your first photos</b><span>Each photo is placed where it was taken. After a trip, make a catalog to download or share.</span></button>`}
        </section>
      </div>`;
    hydratePhotos(main);
    $("#add-memory").onclick = () => openMemoryEditor();
    bindSemester(main);
    bindPhoneCard(main);
    if (user && !social.tripsLoading && !social.tripsTried) { // trips with friends count as planned weekends
      social.tripsLoading = true; social.tripsTried = true;
      loadSocial().then(() => loadTrips()).then(() => { social.tripsLoading = false; if (onPassport() && (social.trips || []).length) redrawListPage(); });
    }
    bindJournalBody(jMems);
    const favEmpty = $("#fav-empty"); if (favEmpty) favEmpty.onclick = openAddPhotos;
    const nudge = $("#nudge-acct"); if (nudge) nudge.onclick = openCreateAccount;
    main.querySelectorAll(".cstack[data-country]").forEach(b => b.addEventListener("click", () => openCountry(b.dataset.country)));
    main.querySelectorAll(".cstack[data-stack]").forEach(b => b.addEventListener("click", () => openStack(b.dataset.stack)));
    main.querySelectorAll(".pv-more").forEach(b => b.addEventListener("click", openPlacesVisited));
    const pvAdd = $("#pv-addph"); if (pvAdd) pvAdd.onclick = openAddPhotos;
    const coverPhotos = $("#cover-photos"); if (coverPhotos) coverPhotos.onclick = openAddPhotos;
    const share = $("#share-pass");
    if (share) share.onclick = async () => {
      const nCo = beenCo.size;
      const text = `My WanderQuest passport: ${stamped.size} ${stamped.size === 1 ? "stamp" : "stamps"} in ${nCo} ${nCo === 1 ? "country" : "countries"}` +
        ". " +
        countries.map(({ co, got }) => `${co.flag} ${got.length ? got.map(id => CITIES[id].name).join(", ") : co.name}`).join("  ");
      const url = location.origin + location.pathname;
      try {
        if (navigator.share) await navigator.share({ title: "My WanderQuest passport", text, url });
        else { await navigator.clipboard.writeText(text + " " + url); toast("Copied. Paste it into a message."); }
      } catch (e) { if (e && e.name !== "AbortError") toast("Couldn't share right now."); }
    };
    if ($("#first-memory")) $("#first-memory").onclick = openAddPhotos;
    $("#open-settings").onclick = openSettings;
    // Offer arrival stamps until location is allowed (or refused: then say where to change it).
    geoPermission().then(st => {
      const slot = $("#arrive-slot"); if (!slot || !document.body.contains(slot)) return;
      if (st === "granted") { checkArrival(); return; }
      slot.innerHTML = st === "denied"
        ? `<p class="arrive-off">Arrival stamps are off because location is blocked for this site. Turn it on in your browser's site settings to collect stamps when you arrive.</p>`
        : `<button class="arrive-card" id="arrive-on">
            <span class="arrive-ic">${ICON.pin}</span>
            <span><b>Unlock stamps when you arrive</b><small>Allow your location and a city's stamp unlocks the moment you get there. It's only checked while WanderQuest is open.</small></span>
          </button>`;
      const on = $("#arrive-on"); if (on) on.onclick = () => checkArrival(true);
    });
  }
  /* The journal as days: each day gets a title from the places in it, its photos, your notes and one note for
     the whole day (state.dayNotes["YYYY-MM-DD"]). Built from the journal each time; nothing extra is stored. */
  /* Journal: the photo collage (owner, Dec 24 2026: no day-by-day list, too much scrolling), narrowed by
     Year / Month / Day. The filter lives for this visit only. Picking a day also shows that day's own note. */
  const jDayKey = ts => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  let jFilter = { y: "", m: "", d: "" };
  const jMatch = k => (!jFilter.y || k.startsWith(jFilter.y)) && (!jFilter.m || k.startsWith(jFilter.m)) && (!jFilter.d || k === jFilter.d);
  function journalBodyHTML(mems) {
    const keys = mems.map(m => jDayKey(m.ts));
    const count = (pre) => keys.filter(k => k.startsWith(pre)).length;
    const uniq = list => [...new Set(list)].sort().reverse();
    const years = uniq(keys.map(k => k.slice(0, 4)));
    if (jFilter.y && !years.includes(jFilter.y)) jFilter = { y: "", m: "", d: "" };
    const months = uniq(keys.filter(k => !jFilter.y || k.startsWith(jFilter.y)).map(k => k.slice(0, 7)));
    if (jFilter.m && !months.includes(jFilter.m)) jFilter.m = jFilter.d = "";
    const days = jFilter.m ? uniq(keys.filter(k => k.startsWith(jFilter.m))) : [];
    if (jFilter.d && !days.includes(jFilter.d)) jFilter.d = "";
    const at = k => new Date(k.length === 7 ? k + "-01T12:00" : k + "T12:00");
    const withYear = years.length > 1 && !jFilter.y;
    const opt = (v, label, cur) => `<option value="${v}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;
    const shown = mems.filter(m => jMatch(jDayKey(m.ts)));
    const any = jFilter.y || jFilter.m || jFilter.d;
    const note = jFilter.d ? (state.dayNotes || {})[jFilter.d] || "" : "";
    return `<div class="jfilter" role="group" aria-label="Show photos from">
        <label class="jf"><span>Year</span><select id="jf-y">${opt("", "All years", jFilter.y)}${years.map(y => opt(y, `${y} (${count(y)})`, jFilter.y)).join("")}</select></label>
        <label class="jf"><span>Month</span><select id="jf-m">${opt("", "All months", jFilter.m)}${months.map(mo => opt(mo, `${at(mo).toLocaleDateString(undefined, withYear ? { month: "long", year: "numeric" } : { month: "long" })} (${count(mo)})`, jFilter.m)).join("")}</select></label>
        <label class="jf"><span>Day</span><select id="jf-d"${jFilter.m ? "" : " disabled"}>${opt("", jFilter.m ? "All days" : "Pick a month", jFilter.d)}${days.map(d => opt(d, `${at(d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} (${count(d)})`, jFilter.d)).join("")}</select></label>
      </div>
      ${any ? `<p class="jf-sum" role="status">${shown.length} of ${mems.length} <button class="link-btn" id="jf-clear">Show everything</button></p>` : ""}
      ${jFilter.d ? (note ? `<button class="jdaynote" data-daynote="${jFilter.d}">${esc(note)}<small>Edit</small></button>` : `<button class="jdaynote-add" data-daynote="${jFilter.d}">${ICON.plus} A few words about this day</button>`) : ""}
      <div class="collage">${journalTiles(shown)}</div>`;
  }
  function bindJournalBody(mems) {
    const box = $("#j-body"); if (!box) return;
    const redraw = focusId => {
      box.innerHTML = journalBodyHTML(mems); hydratePhotos(box); bindJournalBody(mems);
      const f = focusId && $("#" + focusId, box); if (f && !f.disabled) f.focus({ preventScroll: true });
    };
    const y = $("#jf-y", box), m = $("#jf-m", box), d = $("#jf-d", box), c = $("#jf-clear", box);
    y.onchange = () => { jFilter = { y: y.value, m: "", d: "" }; redraw("jf-y"); };
    m.onchange = () => { jFilter.m = m.value; jFilter.d = ""; redraw("jf-m"); };
    d.onchange = () => { jFilter.d = d.value; redraw("jf-d"); };
    if (c) c.onclick = () => { jFilter = { y: "", m: "", d: "" }; redraw("jf-m"); };
    box.querySelectorAll("[data-daynote]").forEach(b => b.onclick = () => openDayNote(b.dataset.daynote));
  }
  function openDayNote(key) {
    const cur = (state.dayNotes || {})[key] || "";
    openSheet(`<h2 id="sheet-title" tabindex="-1">${esc(new Date(key + "T12:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }))}</h2>
      <p class="lede">What happened, who you were with, what you'll remember. Only you see this.</p>
      <form class="acct-form" id="dn-form"><label class="ofield"><span class="visually-hidden">Your note</span><textarea id="dn-text" rows="6" maxlength="2000" placeholder="We got lost in Alfama and found the best pastel de nata…">${esc(cur)}</textarea></label>
      <button class="btn primary block" type="submit">Save</button>${cur ? `<button class="btn danger" type="button" id="dn-del">Delete this note</button>` : ""}</form>`, body => {
      const t = $("#dn-text", body); setTimeout(() => t.focus(), 50);
      const put = v => { state.dayNotes = Object.assign({}, state.dayNotes); if (v) state.dayNotes[key] = v; else delete state.dayNotes[key]; save(); closeSheet(); rerender(); };
      $("#dn-form", body).onsubmit = e => { e.preventDefault(); put(t.value.trim()); toast("Saved"); };
      const d = $("#dn-del", body); if (d) d.onclick = () => put("");
    });
  }
  function journalTiles(mems) {
    return mems.map((m, i) => {
      let size = i % 5 === 0 ? "wide" : i % 3 === 1 ? "tall" : "";
      if (!m.photoId) size = m.caption ? "tall" : "";
      const where = [m.place, m.cityId && CITIES[m.cityId] ? CITIES[m.cityId].name : ""].filter(Boolean).join(", ");
      const cap = `<span class="cap">${esc(m.title)}<small>${esc(fmtDate(m.ts))}${where && where !== m.title ? " — " + esc(where) : ""}</small></span>`;
      const tick = m.verified ? `<span class="tick" aria-label="Verified visit">${ICON.check}</span>` : "";
      const fav = m.fav ? `<span class="tile-fav" aria-label="Favorite">${ICON.heart || "♥"}</span>` : "";
      return m.photoId
        ? `<button class="tile ${size}" data-memory="${m.id}"><img data-photo="${m.photoId}" alt="">${m.videoId ? `<i class="play" aria-label="Video">${ICON.play}</i>` : ""}${tick}${fav}${cap}</button>`
        : `<button class="tile no-photo ${size}" data-memory="${m.id}" style="--acc:${m.cityId && CITIES[m.cityId] ? CITIES[m.cityId].accent : "#172033"}">
            <span class="tile-quote" aria-hidden="true">“</span>
            ${m.caption ? `<span class="tile-note">${esc(m.caption)}</span>` : ""}${tick}${cap}</button>`;
    }).join("");
  }

  /* ---------------- Friends, sharing and special stamps ----------------
     The rules are enforced by the database (supabase/social.sql), not just here:
     - people are found only by their exact username (no browsing or listing users);
     - a friend request has to be accepted; either person can remove it; blocking ends it both ways;
     - each shared section (about, travel, photos, wishlist, spots) is "me" (only me) or "friends", and starts as
       "me". An "only me" section is stored empty. Only accepted, unblocked friends can read a "friends" one;
     - photos for friends are copies in the private "shared" bucket, readable by friends only while they are
       picked and the photos section is set to Friends. The journal (user_data) and "photos" stay owner-only. */
  const SHARE_SECTIONS = [
    { id: "about", name: "Your home city", what: "Where you're studying or traveling" },
    { id: "travel", name: "Where you've been", what: "The countries, cities and places you've visited" },
    { id: "photos", name: "Photos for friends", what: "Only the photos you pick, up to 12" },
    { id: "wishlist", name: "Places you want to go", what: "The cities on your wishlist, so you can plan trips together" },
    { id: "spots", name: "Your own spots", what: "Cafés, study spots and other places you've added in your city, with your notes" }
  ];
  const FRIEND_PHOTOS_MAX = 12;
  const FRIENDS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.3"/><path d="M3 19.5c.6-3.3 3-5.2 6-5.2s5.4 1.9 6 5.2"/><circle cx="17" cy="9.5" r="2.6"/><path d="M15.8 14.6c2.6-.3 4.6 1.3 5.2 4.4"/></svg>';
  const SHARE_META_KEY = "wanderquest.share"; // { uid, rows: { section: "visibility|json" } } on this device
  const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
  const sharingOf = sec => (state.sharing && state.sharing[sec] === "friends") ? "friends" : "me";
  let social = { uid: null, loaded: false, loading: null, profile: null, friends: [], incoming: [], outgoing: [], shared: {}, err: false };
  const resetSocial = () => { social = { uid: null, loaded: false, loading: null, profile: null, friends: [], incoming: [], outgoing: [], shared: {}, err: false }; };
  const netMsg = "Couldn't reach WanderQuest. Check your connection and try again.";

  const initialsOf = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase() || "?";
  const avatarHTML = (name, color, cls) => `<span class="av ${cls || ""}" style="--me:${/^#[0-9a-f]{6}$/i.test(color || "") ? color : "#4a5466"}" aria-hidden="true">${esc(initialsOf(name))}</span>`;
  const isoOfCountry = co => co && co.flag ? [...co.flag].map(ch => String.fromCharCode(ch.codePointAt(0) - 0x1F1E6 + 65)).join("") : "";
  const regionOf = coId => REGIONS.find(r => r.countries.includes(coId));

  /* ----- What friends can see (only sections set to Friends are ever sent) ----- */
  function friendPhotoMems() {
    const ids = state.friendPhotos || [];
    return ids.map(id => state.memories.find(m => m.id === id && m.photoId)).filter(Boolean).slice(0, FRIEND_PHOTOS_MAX);
  }
  function sharedPayload() {
    const p = state.profile || {};
    return {
      about: { city: p.city || null, mode: p.mode || null, from: p.from || null },
      travel: { countries: [...visitedCountries()], cities: [...allStamps().keys()], places: [...visitedPlaces()] },
      wishlist: { cities: state.wishCities.filter(id => CITIES[id]) },
      spots: { list: (state.mySpots || []).map(x => ({ name: x.name, cat: x.cat, note: x.note || "", cityId: x.cityId })) },
      photos: { ids: friendPhotoMems().map(m => m.photoId), items: friendPhotoMems().map(m => ({ id: m.photoId, title: m.title || "", cityId: m.cityId || null, spotId: m.spotId || null, ts: m.ts })) }
    };
  }
  let shareMeta = { uid: null, rows: {} };
  try { shareMeta = Object.assign(shareMeta, JSON.parse(localStorage.getItem(SHARE_META_KEY) || "{}")); } catch (e) { /* keep defaults */ }
  const saveShareMeta = () => { try { localStorage.setItem(SHARE_META_KEY, JSON.stringify(shareMeta)); } catch (e) { /* ignore */ } };

  let shareTimer = null, sharing = false, shareAgain = false;
  function scheduleShare() {
    if (!user || !sbc) return;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(publishShared, 1500);
  }
  // Copies the picked photos into the friends-only bucket (smaller, max 2 MB each).
  async function sharedCopy(photoId) {
    let blob = await getPhoto(photoId).catch(() => null);
    if (!blob) return null;
    if (blob.size > 1900000 || blob.type !== "image/jpeg") blob = await shrinkPhoto(blob, 1280).catch(() => null);
    return blob && blob.size <= 2000000 ? blob : null;
  }
  // Brings the database up to date with what you've chosen to share. Photos are added before the list
  // that lets friends see them, and removed after it, so a friend never gets a broken photo or an extra one.
  async function publishShared() {
    if (!user || !sbc || !state.profile || !social.profile) return;
    if (sharing) { shareAgain = true; return; }
    sharing = true;
    try {
      if (shareMeta.uid !== user.id) { shareMeta = { uid: user.id, rows: {} }; saveShareMeta(); }
      const pay = sharedPayload();
      const want = SHARE_SECTIONS.map(s => {
        const vis = sharingOf(s.id), data = vis === "friends" ? pay[s.id] : {};
        return { section: s.id, visibility: vis, data, key: vis + "|" + JSON.stringify(data) };
      });
      // Special stamps were removed (owner, Dec 24 2026): make sure nothing is left shared under that section.
      if (shareMeta.rows.milestones !== "retired") want.push({ section: "milestones", visibility: "me", data: {}, key: "retired" });
      const changed = want.filter(w => (shareMeta.rows[w.section] || "me|{}") !== w.key);
      const photosRow = want.find(w => w.section === "photos");
      const wantPhotos = photosRow.visibility === "friends" ? photosRow.data.ids : [];
      let existing = null;
      if (changed.some(w => w.section === "photos") || !shareMeta.listed) {
        const { data, error } = await sbc.storage.from("shared").list(user.id, { limit: 100 });
        if (error) throw error;
        existing = (data || []).map(f => f.name.replace(/\.jpg$/, ""));
        for (const pid of wantPhotos) {
          if (existing.includes(pid)) continue;
          const blob = await sharedCopy(pid);
          if (!blob) continue;
          const { error: upErr } = await sbc.storage.from("shared").upload(`${user.id}/${pid}.jpg`, blob, { upsert: true, contentType: "image/jpeg" });
          if (upErr) throw upErr;
        }
      }
      if (changed.length) {
        const { error } = await sbc.from("shared").upsert(changed.map(w => ({ owner: user.id, section: w.section, visibility: w.visibility, data: w.data, updated_at: new Date().toISOString() })));
        if (error) throw error;
        changed.forEach(w => { shareMeta.rows[w.section] = w.key; });
        saveShareMeta();
      }
      if (existing) {
        const extra = existing.filter(pid => !wantPhotos.includes(pid));
        if (extra.length) { const { error } = await sbc.storage.from("shared").remove(extra.map(pid => `${user.id}/${pid}.jpg`)); if (error) throw error; }
        shareMeta.listed = true; saveShareMeta();
      }
      // Your name and colour as friends see them follow your profile.
      const name = [state.profile.first, state.profile.last].filter(Boolean).join(" ").trim().slice(0, 60);
      const color = state.profile.color || null;
      if (name && (name !== social.profile.display_name || color !== (social.profile.color || null))) {
        const { data, error } = await sbc.from("profiles").update({ display_name: name, color }).eq("user_id", user.id).select().maybeSingle();
        if (!error && data) social.profile = data;
      }
    } catch (e) { /* offline: tried again on the next change or start */ }
    finally {
      sharing = false;
      if (shareAgain) { shareAgain = false; publishShared(); }
    }
  }

  /* ----- Loading friends ----- */
  function loadSocial(force) {
    if (!user || !sbc) return Promise.resolve(social);
    if (social.uid !== user.id) resetSocial();
    if (social.loaded && !force) return Promise.resolve(social);
    if (social.loading) return social.loading;
    social.loading = (async () => {
      try {
        const me = user.id;
        const [{ data: prof, error: e1 }, { data: links, error: e2 }] = await Promise.all([
          sbc.from("profiles").select("*").eq("user_id", me).maybeSingle(),
          sbc.from("friendships").select("*")
        ]);
        if (e1 || e2) throw e1 || e2;
        const other = f => f.requester === me ? f.addressee : f.requester;
        const ids = [...new Set((links || []).map(other))];
        let profiles = [], shared = [];
        if (ids.length) {
          const [r1, r2] = await Promise.all([
            sbc.from("profiles").select("user_id,username,display_name,color").in("user_id", ids),
            sbc.from("shared").select("owner,section,data,updated_at").in("owner", ids)
          ]);
          if (r1.error || r2.error) throw r1.error || r2.error;
          profiles = r1.data || []; shared = r2.data || [];
        }
        const byId = Object.fromEntries(profiles.map(p => [p.user_id, p]));
        const row = f => ({ fid: f.id, id: other(f), at: f.responded_at || f.created_at, p: byId[other(f)] || { user_id: other(f), username: "", display_name: "Someone", color: null } });
        const sh = {};
        shared.forEach(s => { (sh[s.owner] = sh[s.owner] || {})[s.section] = s.data || {}; });
        Object.assign(social, {
          uid: me, loaded: true, err: false, profile: prof || null, shared: sh,
          friends: (links || []).filter(f => f.status === "accepted").map(row).sort((a, b) => a.p.display_name.localeCompare(b.p.display_name)),
          incoming: (links || []).filter(f => f.status === "pending" && f.addressee === me).map(row),
          outgoing: (links || []).filter(f => f.status === "pending" && f.requester === me).map(row)
        });
        if (social.profile) scheduleShare();
      } catch (e) { social.err = true; social.loaded = false; }
      finally { social.loading = null; }
      return social;
    })();
    return social.loading;
  }
  const refreshFriendsPage = () => { if (/^#\/friends?(\/|$)/.test(location.hash)) { const y = window.scrollY; route(); window.scrollTo(0, y); } };

  async function sendFriendRequest(p) {
    const inc = social.incoming.find(r => r.id === p.user_id);
    if (inc) return acceptFriend(inc.fid);
    const { error } = await sbc.from("friendships").insert({ requester: user.id, addressee: p.user_id });
    if (error && error.code !== "23505") { toast(netMsg); return; }
    await loadSocial(true);
    toast(error ? "You already have a request with them." : `Request sent to ${p.display_name}`);
    refreshFriendsPage();
  }
  async function acceptFriend(fid) {
    const { error } = await sbc.from("friendships").update({ status: "accepted", responded_at: new Date().toISOString() }).eq("id", fid);
    if (error) { toast(netMsg); return; }
    await loadSocial(true); toast("You're friends now"); refreshFriendsPage();
  }
  async function dropFriendship(fid, msg) {
    const { error } = await sbc.from("friendships").delete().eq("id", fid);
    if (error) { toast(netMsg); return false; }
    await loadSocial(true); toast(msg); refreshFriendsPage(); return true;
  }
  async function blockPerson(p) {
    if (!confirm(`Block ${p.display_name}? You'll stop being friends, they won't see anything you share, and neither of you can find or add the other. You can unblock them later in Privacy & sharing.`)) return false;
    const { error } = await sbc.from("blocks").insert({ blocker: user.id, blocked: p.user_id });
    if (error && error.code !== "23505") { toast(netMsg); return false; }
    state.blockedNames = Object.assign({}, state.blockedNames, { [p.user_id]: p.display_name + (p.username ? " (@" + p.username + ")" : "") });
    save();
    await loadSocial(true); toast(`${p.display_name} is blocked`); return true;
  }

  /* ----- Your username ----- */
  function usernameFormHTML(cur) {
    const p = state.profile || {};
    const suggest = cur ? cur.username : String(p.first || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "").slice(0, 14);
    return `<form class="acct-form un-form" id="un-form" novalidate>
        <div class="ofield"><label for="un-name">Username</label>
          <div class="un-wrap"><span aria-hidden="true">@</span><input id="un-name" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="20" value="${esc(suggest)}" aria-describedby="un-hint"></div>
          <span class="ohint" id="un-hint">3 to 20 letters, numbers, dots or underscores. Friends type it to find you.</span></div>
        <label class="un-check"><input type="checkbox" id="un-find" ${!cur || cur.findable ? "checked" : ""}><span><b>Let people find me by my username</b><small>They still need you to accept before they see anything.</small></span></label>
        <p class="form-err" id="un-err" role="alert"></p>
        <button class="btn primary block" type="submit">${cur ? "Save" : "Choose this username"}</button>
      </form>`;
  }
  function bindUsernameForm(root, done) {
    const f = $("#un-form", root); if (!f) return;
    const inp = $("#un-name", root);
    inp.addEventListener("input", () => { const v = inp.value.toLowerCase().replace(/[^a-z0-9_.]/g, ""); if (v !== inp.value) inp.value = v; });
    f.onsubmit = async e => {
      e.preventDefault();
      const u = inp.value.trim().toLowerCase(), err = $("#un-err", root), btn = f.querySelector("button[type=submit]");
      if (!USERNAME_RE.test(u)) { err.textContent = "Use 3 to 20 letters, numbers, dots or underscores."; inp.focus(); return; }
      const p = state.profile || {};
      const row = { user_id: user.id, username: u, display_name: ([p.first, p.last].filter(Boolean).join(" ").trim() || "Traveler").slice(0, 60), color: p.color || null, findable: $("#un-find", root).checked };
      btn.disabled = true; err.textContent = "";
      const { data, error } = await sbc.from("profiles").upsert(row).select().maybeSingle();
      btn.disabled = false;
      if (error) { err.textContent = error.code === "23505" ? "That username is taken. Try another." : netMsg; return; }
      social.profile = data; scheduleShare();
      if (done) done(data);
    };
  }

  /* ----- Privacy & sharing ----- */
  function segHTML(sec) {
    const v = sharingOf(sec);
    return `<div class="seg2" role="radiogroup" aria-label="Who can see this">
      <button type="button" role="radio" data-share="${sec}" data-vis="me" aria-checked="${v === "me"}">Only me</button>
      <button type="button" role="radio" data-share="${sec}" data-vis="friends" aria-checked="${v === "friends"}">Friends</button></div>`;
  }
  async function openPrivacy() {
    if (!user) {
      openSheet(`<h2 id="sheet-title" tabindex="-1">Privacy & sharing</h2>
        <p class="lede">Sharing with friends needs a free account. Until then, everything stays on this phone and nobody else can see it.</p>
        <div class="stack"><button class="btn primary block" id="pv-make">Create a free account</button><a class="btn line block" href="#/login">Log in</a></div>`,
        body => { $("#pv-make", body).onclick = openCreateAccount; });
      return;
    }
    await loadSocial();
    const blocks = social.profile ? ((await sbc.from("blocks").select("blocked,created_at")).data || []) : [];
    const nFav = friendPhotoMems().length;
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Privacy & sharing</h2>
      <p class="lede">Choose what friends can see. Everything starts as Only me. Your journal, notes and other photos are never shared, and people who aren't your friends see nothing.</p>
      ${social.err ? `<p class="form-err">${netMsg}</p>` : ""}
      ${!social.profile ? `<p class="set-h">First, choose a username</p>${usernameFormHTML(null)}` : `
      <div class="pv-list">${SHARE_SECTIONS.map(s => `
        <div class="pv-row">
          <div class="pv-t"><b>${s.name}</b><small>${s.what}</small></div>
          ${segHTML(s.id)}
          ${s.id === "photos" ? `<button class="btn line block pv-pick" id="pv-pick">${ICON.camera} Choose photos <span>${nFav} of ${FRIEND_PHOTOS_MAX}</span></button>` : ""}
        </div>`).join("")}
      </div>
      <a class="btn line block pv-preview" href="#/friend/me">See what friends see</a>
      <p class="set-h">Your username</p>
      <div class="set-list">
        <button class="set-row" id="pv-un"><b>@${esc(social.profile.username)}</b><small>${social.profile.findable ? "People can find you by it" : "Hidden from search. Share your invite link instead"} · Change</small></button>
      </div>
      <p class="set-h">Blocked</p>
      ${blocks.length ? `<div class="set-list">${blocks.map(b => `
        <div class="set-row pv-block"><b>${esc((state.blockedNames || {})[b.blocked] || "Someone you blocked")}</b>
          <button class="btn line" data-unblock="${b.blocked}">Unblock</button></div>`).join("")}</div>`
        : `<p class="fineprint" style="padding:0">You haven't blocked anyone.</p>`}`}
    `, body => {
      bindUsernameForm(body, () => openPrivacy());
      body.querySelectorAll("[data-share]").forEach(b => b.onclick = () => {
        state.sharing = Object.assign({}, state.sharing, { [b.dataset.share]: b.dataset.vis });
        body.querySelectorAll(`[data-share="${b.dataset.share}"]`).forEach(x => x.setAttribute("aria-checked", String(x === b)));
        save(); scheduleShare();
        const s = SHARE_SECTIONS.find(x => x.id === b.dataset.share);
        toast(b.dataset.vis === "friends" ? `${s.name}: friends can see this` : `${s.name}: only you`);
      });
      const pick = $("#pv-pick", body); if (pick) pick.onclick = () => openFriendPhotoPicker(openPrivacy);
      const un = $("#pv-un", body); if (un) un.onclick = () => openSheet(`<h2 id="sheet-title" tabindex="-1">Your username</h2>${usernameFormHTML(social.profile)}`, b2 => bindUsernameForm(b2, () => { toast("Username saved"); openPrivacy(); }));
      body.querySelectorAll("[data-unblock]").forEach(b => b.onclick = async () => {
        const { error } = await sbc.from("blocks").delete().eq("blocker", user.id).eq("blocked", b.dataset.unblock);
        if (error) { toast(netMsg); return; }
        if (state.blockedNames) { delete state.blockedNames[b.dataset.unblock]; save(); }
        toast("Unblocked. You're not friends again until one of you sends a request.");
        openPrivacy();
      });
    });
  }
  function openFriendPhotoPicker(back) {
    const all = state.memories.filter(m => m.photoId).sort((a, b) => !!b.fav - !!a.fav || b.ts - a.ts);
    let picked = friendPhotoMems().map(m => m.id);
    const count = () => `${picked.length} of ${FRIEND_PHOTOS_MAX} picked`;
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Photos for friends</h2>
      <p class="lede">Pick up to ${FRIEND_PHOTOS_MAX}. Friends see only these, and only while "Photos for friends" is set to Friends. Unpick one and it's removed for them.</p>
      ${all.length ? `<p class="fp-count" id="fp-count" aria-live="polite">${count()}</p>
      <div class="fp-grid">${all.map(m => `<button class="fp" data-fp="${m.id}" aria-pressed="${picked.includes(m.id)}" aria-label="${esc(m.title || "Photo")}"><img data-photo="${m.photoId}" alt="">${m.fav ? `<i class="fp-fav" aria-hidden="true">${ICON.heart}</i>` : ""}<i class="fp-check" aria-hidden="true">${ICON.check}</i></button>`).join("")}</div>
      <button class="btn primary block fp-done" id="fp-done">Done</button>`
      : `<p class="row-note" style="padding:0">You haven't added any photos yet. Add some to your journal first.</p>`}`, body => {
      body.querySelectorAll("[data-fp]").forEach(b => b.onclick = () => {
        const id = b.dataset.fp, on = picked.includes(id);
        if (!on && picked.length >= FRIEND_PHOTOS_MAX) { toast(`You can pick up to ${FRIEND_PHOTOS_MAX}. Unpick one first.`); return; }
        picked = on ? picked.filter(x => x !== id) : [...picked, id];
        b.setAttribute("aria-pressed", String(!on));
        $("#fp-count", body).textContent = count();
      });
      const d = $("#fp-done", body);
      if (d) d.onclick = () => {
        state.friendPhotos = picked; save(); scheduleShare();
        toast(sharingOf("photos") === "friends" ? "Photos for friends updated" : "Saved. Set Photos for friends to Friends to share them.");
        if (back) back(); else closeSheet();
      };
    });
  }

  /* ----- Friends tab ----- */
  function inCommon(t) {
    if (!t || !Array.isArray(t.countries)) return null;
    const myCo = visitedCountries(), myCi = new Set(allStamps().keys()), myPl = visitedPlaces();
    const co = t.countries.filter(id => COUNTRY[id] && myCo.has(id));
    const ci = (t.cities || []).filter(id => CITIES[id] && myCi.has(id));
    const pl = (t.places || []).filter(id => SPOTS[id] && myPl.has(id));
    const newCities = (t.cities || []).filter(id => CITIES[id] && !myCi.has(id));
    const newPlaces = (t.places || []).filter(id => SPOTS[id] && !myPl.has(id));
    return { co, ci, pl, newCities, newPlaces };
  }
  function friendSub(f) {
    const sh = social.shared[f.id] || {}, a = sh.about, bits = [];
    if (a && CITIES[a.city]) bits.push(`${CITIES[a.city].flag} ${a.mode === "study" ? "Studying in" : "Based in"} ${CITIES[a.city].name}`);
    const ic = inCommon(sh.travel);
    if (ic && ic.co.length) bits.push(`You've both been to ${ic.co.length} ${ic.co.length === 1 ? "country" : "countries"}`);
    return bits.join(" · ") || "@" + esc(f.p.username);
  }
  const inviteLink = () => `${location.origin}${location.pathname}#/friends/add/${social.profile.username}`;
  async function shareInvite() {
    const url = inviteLink(), text = `Add me on WanderQuest: my username is @${social.profile.username}`;
    try {
      if (navigator.share) await navigator.share({ title: "Add me on WanderQuest", text, url });
      else { await navigator.clipboard.writeText(text + " " + url); toast("Invite link copied"); }
    } catch (e) { if (e && e.name !== "AbortError") toast("Couldn't share right now."); }
  }
  let friendsAddName = "";
  function viewFriends(arg, arg2) {
    setTab("friends");
    document.title = "Friends · WanderQuest";
    if (arg === "add" && arg2) { friendsAddName = decodeURIComponent(arg2).toLowerCase(); try { sessionStorage.setItem("wanderquest.invite", friendsAddName); } catch (e) {} }
    if (!friendsAddName) { try { friendsAddName = sessionStorage.getItem("wanderquest.invite") || ""; } catch (e) {} }
    const head = sub => `<header class="fhead"><h1>Friends</h1><p>${sub}</p></header>`;
    if (!user && !cloudChecked) { // still finding out whether you're logged in
      main.innerHTML = `<div class="v2 fpage">${head("")}<p class="row-note" role="status">Loading your friends…</p></div>`;
      cloudReady.then(() => { if (/^#\/friends/.test(location.hash)) viewFriends(); });
      return;
    }
    if (!user) {
      main.innerHTML = `<div class="v2 fpage">${head("See where your friends have been and find your next trip together.")}
        <div class="fcard fempty">
          <span class="fempty-ic" aria-hidden="true">${FRIENDS_ICON}</span>
          <b>Friends need a free account</b>
          <span>Your passport stays private. Friends see only what you choose to share, and only after you accept them.</span>
          <button class="btn primary block" id="fr-make">Create a free account</button>
          <a class="btn line block" href="#/login">Log in</a>
        </div></div>`;
      $("#fr-make").onclick = openCreateAccount;
      return;
    }
    if (!social.loaded || social.uid !== user.id) {
      main.innerHTML = `<div class="v2 fpage">${head("")}<p class="row-note" role="status">${social.err ? netMsg : "Loading your friends…"}</p>${social.err ? `<div class="fpad"><button class="btn line" id="fr-retry">Try again</button></div>` : ""}</div>`;
      const r = $("#fr-retry"); if (r) r.onclick = () => { social.err = false; loadSocial(true).then(refreshFriendsPage); viewFriends(); };
      if (!social.err) loadSocial().then(() => { if (/^#\/friends/.test(location.hash)) viewFriends(); });
      return;
    }
    if (!social.profile) {
      main.innerHTML = `<div class="v2 fpage">${head("Choose a username so friends can add you. Nothing about you is shared until you say so.")}
        <div class="fcard">${usernameFormHTML(null)}</div></div>`;
      bindUsernameForm(main, () => { toast("Username saved"); viewFriends(); });
      return;
    }
    const me = social.profile, p = state.profile || {};
    const sharedN = SHARE_SECTIONS.filter(s => sharingOf(s.id) === "friends").length;
    const reqRow = r => `
      <div class="frow frow-req">
        ${avatarHTML(r.p.display_name, r.p.color)}
        <span class="frow-t"><b>${esc(r.p.display_name)}</b><small>@${esc(r.p.username)}</small></span>
        <span class="frow-acts"><button class="btn go" data-accept="${r.fid}">Accept</button><button class="btn line" data-decline="${r.fid}" aria-label="Decline ${esc(r.p.display_name)}">Decline</button></span>
        <button class="linkish frow-block" data-blockreq="${r.id}">Block ${esc(r.p.display_name)}</button>
      </div>`;
    main.innerHTML = `
      <div class="v2 fpage">
        ${head(social.friends.length ? `${social.friends.length} ${social.friends.length === 1 ? "friend" : "friends"}` : "See where your friends have been and find your next trip together.")}
        ${social.incoming.length ? `<div class="fgrid"><section class="fcard freqs"><h2 class="fh2">Friend requests</h2>${social.incoming.map(reqRow).join("")}</section></div>` : ""}
        <div class="fgrid">
          <div class="fcol">
            <section class="fcard fme">
              <div class="fme-top">${avatarHTML([p.first, p.last].join(" "), p.color, "av-lg")}
                <span><b>${esc([p.first, p.last].filter(Boolean).join(" "))}</b><small>@${esc(me.username)}</small></span></div>
              <button class="btn primary block" id="fr-invite">${ICON.share} Share my invite link</button>
              <button class="set-row fme-priv" id="fr-privacy"><b>Privacy & sharing</b><small>${sharedN ? `Friends see ${sharedN} of ${SHARE_SECTIONS.length} sections` : "Nothing shared yet: friends see only your name"}</small></button>
            </section>
            <section class="fcard">
              <h2 class="fh2">Add a friend</h2>
              <form class="fsearch" id="fr-find" role="search">
                <label class="visually-hidden" for="fr-q">Their username</label>
                <div class="un-wrap"><span aria-hidden="true">@</span><input id="fr-q" placeholder="their username" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="20" value="${esc(friendsAddName)}"></div>
                <button class="btn primary" type="submit">Find</button>
              </form>
              <p class="fhint">Ask for their exact username, or send them your invite link.</p>
              <div id="fr-result" aria-live="polite"></div>
            </section>
          </div>
          <div class="fcol">
            <section class="fcard">
              <h2 class="fh2">Your friends</h2>
              ${social.friends.length ? `<div class="flist">${social.friends.map(f => `
                <a class="frow is-link" href="#/friend/${f.id}">
                  ${avatarHTML(f.p.display_name, f.p.color)}
                  <span class="frow-t"><b>${esc(f.p.display_name)}</b><small>${friendSub(f)}</small></span>
                  <svg class="frow-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
                </a>`).join("")}</div>`
              : `<p class="fnone">No friends yet. Share your invite link, or add someone by their username.</p>`}
            </section>
            ${social.outgoing.length ? `<section class="fcard"><h2 class="fh2">Waiting for them</h2>${social.outgoing.map(r => `
              <div class="frow">${avatarHTML(r.p.display_name, r.p.color)}
                <span class="frow-t"><b>${esc(r.p.display_name)}</b><small>Request sent</small></span>
                <span class="frow-acts"><button class="btn line" data-cancel="${r.fid}">Cancel</button></span></div>`).join("")}</section>` : ""}
          </div>
        </div>
      </div>`;
    $("#fr-invite").onclick = shareInvite;

    $("#fr-privacy").onclick = openPrivacy;
    main.querySelectorAll("[data-accept]").forEach(b => b.onclick = () => { b.disabled = true; acceptFriend(+b.dataset.accept); });
    main.querySelectorAll("[data-decline]").forEach(b => b.onclick = () => { b.disabled = true; dropFriendship(+b.dataset.decline, "Request declined"); });
    main.querySelectorAll("[data-blockreq]").forEach(b => b.onclick = async () => { const r = social.incoming.find(x => x.id === b.dataset.blockreq); if (r && await blockPerson(r.p)) viewFriends(); });
    main.querySelectorAll("[data-cancel]").forEach(b => b.onclick = () => { b.disabled = true; dropFriendship(+b.dataset.cancel, "Request cancelled"); });
    const q = $("#fr-q"), out = $("#fr-result");
    q.addEventListener("input", () => { const v = q.value.toLowerCase().replace(/^@/, "").replace(/[^a-z0-9_.]/g, ""); if (v !== q.value) q.value = v; });
    const find = async () => {
      const u = q.value.trim().toLowerCase();
      friendsAddName = ""; try { sessionStorage.removeItem("wanderquest.invite"); } catch (e) {}
      if (!u) return;
      if (u === me.username) { out.innerHTML = `<p class="fnone">That's you.</p>`; return; }
      if (!USERNAME_RE.test(u)) { out.innerHTML = `<p class="fnone">Usernames are 3 to 20 letters, numbers, dots or underscores.</p>`; return; }
      out.innerHTML = `<p class="fnone">Looking…</p>`;
      const { data, error } = await sbc.rpc("find_user", { q: u });
      if (error) { out.innerHTML = `<p class="fnone">${netMsg}</p>`; return; }
      const hit = data && data[0];
      if (!hit) { out.innerHTML = `<p class="fnone">No one has the username @${esc(u)}. Check the spelling with them.</p>`; return; }
      const fr = social.friends.find(f => f.id === hit.user_id), sent = social.outgoing.find(f => f.id === hit.user_id), got = social.incoming.find(f => f.id === hit.user_id);
      out.innerHTML = `<div class="frow">${avatarHTML(hit.display_name, hit.color)}
        <span class="frow-t"><b>${esc(hit.display_name)}</b><small>@${esc(hit.username)}</small></span>
        <span class="frow-acts">${fr ? `<a class="btn line" href="#/friend/${hit.user_id}">Friends</a>` : sent ? `<span class="fstate">Request sent</span>` : got ? `<button class="btn go" id="fr-add">Accept</button>` : `<button class="btn go" id="fr-add">Add friend</button>`}</span></div>`;
      const add = $("#fr-add", out); if (add) add.onclick = () => { add.disabled = true; sendFriendRequest(hit); };
    };
    $("#fr-find").onsubmit = e => { e.preventDefault(); find(); };
    if (friendsAddName) find();
  }

  /* ----- A friend's page (and "See what friends see" for your own) ----- */
  async function viewFriend(id) {
    setTab("friends");
    if (!user && !cloudChecked) { main.innerHTML = `<div class="v2 fpage"><p class="row-note" role="status">Loading…</p></div>`; await cloudReady; if (!location.hash.startsWith("#/friend/")) return; }
    if (!user) return go("#/friends");
    const self = id === "me";
    if (!social.loaded) { main.innerHTML = `<div class="v2 fpage"><p class="row-note" role="status">Loading…</p></div>`; await loadSocial(); if (!location.hash.startsWith("#/friend/")) return; }
    let prof, sh = {}, photoUrls = {}, friend = null;
    if (self) {
      if (!social.profile) return go("#/friends");
      const pay = sharedPayload();
      SHARE_SECTIONS.forEach(s => { if (sharingOf(s.id) === "friends") sh[s.id] = pay[s.id]; });
      prof = social.profile;
      (sh.photos ? friendPhotoMems() : []).forEach(m => { photoUrls[m.photoId] = null; });
    } else {
      friend = social.friends.find(f => f.id === id);
      if (!friend) {
        main.innerHTML = `<div class="v2 fpage"><header class="fhead"><a class="fback" href="#/friends">${ICON.back} Friends</a><h1>Not on your friends list</h1><p>You can only see people who have accepted your friend request.</p></header></div>`;
        return;
      }
      prof = friend.p;
      main.innerHTML = `<div class="v2 fpage"><header class="fhead"><a class="fback" href="#/friends">${ICON.back} Friends</a><h1>${esc(prof.display_name)}</h1></header><p class="row-note" role="status">Loading…</p></div>`;
      const { data, error } = await sbc.from("shared").select("section,data").eq("owner", id);
      if (!location.hash.startsWith("#/friend/" + id)) return;
      if (error) { main.querySelector("[role=status]").textContent = netMsg; return; }
      (data || []).forEach(r => { sh[r.section] = r.data || {}; });
      social.shared[id] = sh;
      const items = (sh.photos && Array.isArray(sh.photos.items)) ? sh.photos.items.slice(0, FRIEND_PHOTOS_MAX) : [];
      if (items.length) {
        const { data: urls } = await sbc.storage.from("shared").createSignedUrls(items.map(x => `${id}/${x.id}.jpg`), 3600);
        (urls || []).forEach((u, i) => { if (u && u.signedUrl) photoUrls[items[i].id] = u.signedUrl; });
      }
    }
    const first = String(prof.display_name || "").split(" ")[0] || "They";
    const a = sh.about, t = sh.travel && Array.isArray(sh.travel.countries) ? sh.travel : null;
    const ic = !self && t ? inCommon(t) : null;
    const items = self ? (sh.photos ? friendPhotoMems().map(m => ({ id: m.photoId, title: m.title, cityId: m.cityId, mem: m.id })) : [])
      : (sh.photos && Array.isArray(sh.photos.items) ? sh.photos.items.filter(x => photoUrls[x.id]) : []);
    const coChips = ids => `<div class="fchips">${ids.filter(i => COUNTRY[i]).map(i => `<button class="fchip" data-country="${i}"><span aria-hidden="true">${COUNTRY[i].flag}</span> ${esc(COUNTRY[i].name)}</button>`).join("")}</div>`;
    const cityChips = ids => `<div class="fchips">${ids.filter(i => CITIES[i]).map(i => `<a class="fchip" href="#/city/${i}"><span aria-hidden="true">${CITIES[i].flag}</span> ${esc(CITIES[i].name)}</a>`).join("")}</div>`;
    // Cities grouped by country: one tile per country; tapping opens that country's cities (and places) in a sheet.
    const byCo = ids => { const g = new Map(); ids.filter(i => CITIES[i]).forEach(i => { const co = countryOf(i); if (!co) return; if (!g.has(co.id)) g.set(co.id, []); g.get(co.id).push(i); }); return g; };
    const coTiles = (key, cityIds, extraCos = []) => {
      const g = byCo(cityIds); extraCos.filter(i => COUNTRY[i] && !g.has(i)).forEach(i => g.set(i, []));
      return `<div class="fco-grid">${[...g.entries()].sort((x, y) => y[1].length - x[1].length || COUNTRY[x[0]].name.localeCompare(COUNTRY[y[0]].name)).map(([co, list]) =>
        `<button class="fco" data-fco="${key}:${co}" style="--acc:${COUNTRY[co].color || "#172033"}"><span class="fco-flag" aria-hidden="true">${COUNTRY[co].flag}</span><b>${esc(COUNTRY[co].name)}</b><small>${list.length ? `${list.length} ${list.length === 1 ? "city" : "cities"}` : "Country"} ›</small></button>`).join("")}</div>`;
    };
    const groups = { been: t ? t.cities || [] : [], wish: sh.wishlist && Array.isArray(sh.wishlist.cities) ? sh.wishlist.cities : [] };
    const nothing = !a && !t && !items.length && !(sh.wishlist && (sh.wishlist.cities || []).length) && !(sh.spots && (sh.spots.list || []).length);
    const homeC = a && CITIES[a.city];
    main.innerHTML = `
      <div class="v2 fpage fprof">
        <header class="fhead fprof-h">
          <a class="fback" href="${self ? "#/friends" : "#/friends"}">${ICON.back} Friends</a>
          ${self ? `<p class="fpreview">This is what your friends see. Change it in <button class="linkish" id="fp-priv">Privacy & sharing</button>.</p>` : ""}
          <div class="fprof-who">${avatarHTML(prof.display_name, prof.color, "av-xl")}
            <div><h1>${esc(prof.display_name)}</h1><p>@${esc(prof.username)}${homeC ? ` · ${homeC.flag} ${a.mode === "study" ? "Studying abroad in" : "Based in"} ${esc(homeC.name)}` : ""}</p></div></div>
          ${t ? `<div class="fstats"><div><b>${t.countries.filter(i => COUNTRY[i]).length}</b><span>countries</span></div><div><b>${(t.cities || []).filter(i => CITIES[i]).length}</b><span>cities</span></div><div><b>${(t.places || []).filter(i => SPOTS[i]).length}</b><span>places</span></div></div>` : ""}
        </header>
        ${nothing ? `<p class="row-note">${self ? "Friends only see your name and username right now." : `${esc(first)} hasn't shared anything else yet.`}</p>` : ""}
        ${ic && (ic.co.length || ic.ci.length) ? `
        <section class="row">
          <div class="row-h"><h2>In common</h2></div>
          <p class="row-note">You've both been to ${ic.co.length} ${ic.co.length === 1 ? "country" : "countries"}${ic.ci.length ? ` and ${ic.ci.length} ${ic.ci.length === 1 ? "city" : "cities"}` : ""}${ic.pl.length ? `, and ${ic.pl.length} of the same ${ic.pl.length === 1 ? "place" : "places"}` : ""}.</p>
          ${coChips(ic.co)}
        </section>` : ""}
        ${ic && ic.newCities.length ? `
        <section class="row">
          <div class="row-h"><h2>Ideas from ${esc(first)}</h2></div>
          <p class="row-note">Cities ${esc(first)} has been to that you haven't yet.</p>
          <div class="rail">${ic.newCities.slice(0, 12).map(cid => { const c = CITIES[cid]; const n = ic.newPlaces.filter(sid => SPOTS[sid].cityId === cid).length; return cityCard(c, n ? `${n} ${n === 1 ? "place" : "places"} ${esc(first)} visited` : esc(c.country)); }).join("")}</div>
        </section>` : ""}
        ${items.length ? `
        <section class="row">
          <div class="row-h"><h2>Photos</h2></div>
          <button class="fph-open" id="fp-photos" aria-label="See all ${items.length} photos">
            <span class="fph-stack n${Math.min(3, items.length)}">${items.slice(0, 3).map(x => self ? `<img data-photo="${esc(x.id)}" alt="">` : `<img src="${esc(photoUrls[x.id])}" alt="">`).join("")}</span>
            <span class="fph-t"><b>${items.length} ${items.length === 1 ? "photo" : "photos"}</b><small>Tap to see ${items.length === 1 ? "it" : "them all"} ›</small></span>
          </button>
        </section>` : ""}
        ${t ? `
        <section class="row">
          <div class="row-h"><h2>Where ${self ? "you've" : esc(first) + " has"} been</h2></div>
          ${coTiles("been", groups.been, t.countries)}
        </section>` : ""}
        ${sh.wishlist && Array.isArray(sh.wishlist.cities) && sh.wishlist.cities.some(i => CITIES[i]) ? `
        <section class="row">
          <div class="row-h"><h2>${self ? "You want" : esc(first) + " wants"} to go</h2></div>
          ${coTiles("wish", groups.wish)}
        </section>` : ""}
        ${sh.spots && Array.isArray(sh.spots.list) && sh.spots.list.length ? `
        <section class="row">
          <div class="row-h"><h2>${self ? "Your" : esc(first) + "'s"} spots</h2></div>
          <div class="ms-list" style="padding:12px var(--edge) 0">${sh.spots.list.filter(x => x && x.name).slice(0, 60).map(x => `<div class="ms"><span class="ms-cat">${esc(spotCat(x.cat))}${CITIES[x.cityId] ? " · " + esc(CITIES[x.cityId].name) : ""}</span><b>${esc(x.name)}</b>${x.note ? `<small>${esc(x.note)}</small>` : ""}</div>`).join("")}</div>
        </section>` : ""}
        ${self ? "" : `
        <div class="fprof-acts">
          <button class="btn line" id="fp-remove">Remove friend</button>
          <button class="btn danger" id="fp-block">Block ${esc(first)}</button>
        </div>`}
      </div>`;
    document.title = `${prof.display_name} · WanderQuest`;
    hydratePhotos(main);
    main.querySelectorAll("[data-country]").forEach(b => b.onclick = () => openCountry(b.dataset.country));
    const img = x => self ? `data-photo="${esc(x.id)}"` : `src="${esc(photoUrls[x.id])}"`;
    const allPhotos = () => openSheet(`<h2 id="sheet-title" tabindex="-1">${self ? "Your" : esc(first) + "'s"} photos</h2><p class="lede">${items.length} ${items.length === 1 ? "photo" : "photos"}</p>
        <div class="fphotos fphotos-sheet">${items.map(x => `<button class="fphoto" data-fphoto="${esc(x.id)}" aria-label="${esc(x.title || "Photo")}"><img ${img(x)} alt="">${x.title ? `<span>${esc(x.title)}</span>` : ""}</button>`).join("")}</div>`, body => {
      body.querySelectorAll("[data-fphoto]").forEach(b => b.onclick = () => {
        const x = items.find(i => i.id === b.dataset.fphoto); if (!x) return;
        const c = CITIES[x.cityId];
        sheetBody.innerHTML = `<button class="linkish fph-back" id="fph-back">${ICON.back} All photos</button><img class="fbig" ${img(x)} alt="">
          <h2 id="sheet-title" tabindex="-1">${esc(x.title || "Photo")}</h2>${c ? `<p class="lede">${c.flag} ${esc(c.name)}</p>` : ""}`;
        hydratePhotos(sheetBody); sheet.scrollTop = 0;
        $("#fph-back", sheetBody).onclick = allPhotos;
        $("#sheet-title", sheetBody).focus({ preventScroll: true });
      });
    });
    const fpp = $("#fp-photos"); if (fpp) fpp.onclick = allPhotos;
    main.querySelectorAll("[data-fco]").forEach(b => b.onclick = () => {
      const [key, co] = b.dataset.fco.split(":"); const C = COUNTRY[co]; if (!C) return;
      const cities = groups[key].filter(i => CITIES[i] && countryOf(i) && countryOf(i).id === co);
      const places = key === "been" && t ? (t.places || []).filter(id => SPOTS[id]) : [];
      const who = self ? "You" : esc(first);
      openSheet(`<h2 id="sheet-title" tabindex="-1">${C.flag} ${esc(C.name)}</h2>
        <p class="lede">${key === "been" ? (cities.length ? `${who} ${self ? "have" : "has"} been to ${cities.length} ${cities.length === 1 ? "city" : "cities"} here.` : `${who} ${self ? "have" : "has"} been to ${esc(C.name)}.`) : `${who} ${self ? "want" : "wants"} to go to ${cities.length === 1 ? "this city" : "these cities"}.`}</p>
        <ul class="fco-list">${cities.map(i => { const c = CITIES[i]; const pl = places.filter(id => SPOTS[id].cityId === i); return `<li><a href="#/city/${i}" class="fco-city"><img src="${esc(cityPhoto(c))}" alt=""><span><b>${esc(c.name)}</b>${pl.length ? `<small>${esc(pl.slice(0, 4).map(id => SPOTS[id].name).join(", "))}${pl.length > 4 ? ` and ${pl.length - 4} more` : ""}</small>` : ""}</span></a></li>`; }).join("")}</ul>
        <button class="btn line block" id="fco-country">About ${esc(C.name)}</button>`, body => {
        body.querySelectorAll(".fco-city").forEach(l => l.addEventListener("click", () => closeSheet()));
        $("#fco-country", body).onclick = () => openCountry(co);
      });
    });
    const pr = $("#fp-priv"); if (pr) pr.onclick = openPrivacy;
    const rm = $("#fp-remove");
    if (rm) rm.onclick = async () => {
      if (!confirm(`Remove ${prof.display_name} from your friends? You'll stop seeing each other's shared things. You can add each other again later.`)) return;
      if (await dropFriendship(friend.fid, `${prof.display_name} removed`)) go("#/friends");
    };
    const bl = $("#fp-block");
    if (bl) bl.onclick = async () => { if (await blockPerson(prof)) go("#/friends"); };
  }

  /* ================= Living abroad (Dec 24 2026) =================
     Weekends, trips with friends, offline cities, a day plan, the Visited nudge, your own spots,
     transit cards, friends in your city, the monthly recap reminder, the semester book, deleting your account. */

  /* ---------- Transit cards for students (researched Dec 2026; each links to the official page) ---------- */
  const TRANSIT = {
    barcelona: { card: "T-jove", who: "Anyone under 30", what: "Unlimited travel on metro, bus, tram and local trains in every zone, for 90 days.", price: "€45.50 for 90 days (2026)", how: "It only goes on a T-mobilitat card or the TMB app. Register with T-mobilitat, then buy it online, in the app or at a metro machine.", link: "https://www.tmb.cat/en/barcelona-fares-metro-bus/t-jove", site: "TMB" },
    madrid: { card: "Abono Joven", who: "Ages 15 to 25", what: "A monthly pass for the whole Madrid region: metro, buses and local trains.", price: "€10 a month (2026)", how: "You need a personal public transport card (TTP) first; book an appointment with the Consorcio, then load the pass in the Tarjeta Transporte app or at a station.", link: "https://www.crtm.es/billetes-y-tarifas/buscador/abono-joven/", site: "Consorcio de Transportes de Madrid" },
    paris: { card: "Navigo imagine R Étudiant", who: "Students under 26 on 1 September who live in Île-de-France", what: "A yearly pass for unlimited travel in all zones, including the metro to Orly airport.", price: "€401.30 a year for 2026–27, including an €8 fee", how: "Apply online with Île-de-France Mobilités; the pass is posted to you.", link: "https://www.iledefrance-mobilites.fr/titres-et-tarifs/detail/forfait-imagine-r-etudiant", site: "Île-de-France Mobilités" },
    london: { card: "18+ Student Oyster photocard", who: "Full-time students 18 and over who live in London in term time, at a university registered with TfL", what: "30% off weekly, monthly and yearly Travelcards and Bus & Tram Passes (not off pay as you go).", price: "", how: "Apply online with TfL once you've enrolled; your university approves it. Tip: add a 16-25 or 26-30 Railcard to it for about a third off off-peak pay-as-you-go fares.", link: "https://tfl.gov.uk/fares/free-and-discounted-travel/18-plus-student-oyster-photocard", site: "TfL" },
    rome: { card: "Metrebus Roma pass", who: "Everyone; the cheapest student passes are for Rome residents", what: "Rome's reduced student and youth passes are only for people living in Rome (most need an ISEE income certificate), so exchange students usually buy the standard monthly or yearly pass.", price: "", how: "Check the ATAC page for young people and students, and ask your university about any deal it has.", link: "https://www.atac.roma.it/en/tickets-and-passes/young-people-and-students", site: "ATAC" },
    berlin: { card: "Deutschlandsemesterticket", who: "Students enrolled at a Berlin university that has a semester-ticket contract", what: "Local and regional transport all over Germany for the semester (not ICE or EC trains).", price: "Paid with your semester fee", how: "Order it through S-Bahn Berlin each semester and carry photo ID. Ask your international office whether exchange students are included.", link: "https://vbb.de/en/tickets/special-tickets/semester-ticket", site: "VBB" },
    lisbon: { card: "Navegante sub23", who: "Anyone up to 23", what: "A free monthly pass for public transport across the Lisbon metropolitan area.", price: "Free (still loaded each month)", how: "Get a personalised Navegante card with your age profile. Foreign students need a Portuguese tax number (NIF) for the card.", link: "https://www.navegante.pt/viajar/descontos", site: "Navegante" },
    milan: { card: "ATM Under 27 pass", who: "Anyone under 27, no income limit", what: "Unlimited travel on ATM metro, trams and buses within Milan.", price: "€22 a month or €200 a year", how: "Get an ATM card with the Under 27 profile online or at an ATM Point, then load the pass.", link: "https://www.atm.it/en/ViaggiaConNoi/Abbonamenti/Pages/PublictransportinMilanhowtosubscribe.aspx", site: "ATM Milano" },
    prague: { card: "Lítačka student pass", who: "Full-time students aged 18 to 26", what: "Discounted monthly, 3-month and yearly passes for Prague.", price: "", how: "Register in PID Lítačka. Prove you're a student with a Czech-issued ISIC or your university's signed confirmation of studies.", link: "https://pid.cz/en/discounts/", site: "PID" },
    vienna: { card: "Jahreskarte Jugend (annual youth pass)", who: "Anyone under 26", what: "A year of unlimited travel in Vienna. It replaced the old semester ticket in February 2026.", price: "€294 a year as a digital pass (one payment)", how: "Buy the digital pass in the WienMobil ticket shop, or a card at a Wiener Linien ticket office with a photo and ID.", link: "https://www.wienerlinien.at/web/wl-en/tickets-for-students", site: "Wiener Linien" }
  };
  // How you pay for a ride, one line per city (owner, Dec 24 2026: "only what's totally necessary").
  // how: tap = tap a contactless bank card or phone everywhere; some = only on some lines;
  // ticket = buy a ticket or card first; free = no ticket needed. Checked Dec 2026 against
  // official or operator pages; cities we couldn't confirm get no card (nothing fake).
  const PAY = {
    london: { how: "tap", text: "Tap the same card or phone in and out on the Tube, buses and trains. Daily fares are capped.", link: "https://tfl.gov.uk/fares/how-to-pay-and-where-to-buy-tickets-and-oyster", site: "TfL" },
    edinburgh: { how: "tap", text: "Tap once on Lothian buses; on trams tap on and off.", link: "https://www.lothianbuses.com", site: "Lothian" },
    manchester: { how: "tap", text: "Tap once on Bee Network buses; on trams tap on and off.", link: "https://tfgm.com", site: "TfGM" },
    liverpool: { how: "tap", text: "Tap on all buses and on Merseyrail trains.", link: "https://www.merseytravel.gov.uk", site: "Merseytravel" },
    oxford: { how: "tap", text: "Tap on and off on Oxford Bus buses.", link: "https://www.oxfordbus.co.uk", site: "Oxford Bus" },
    rome: { how: "tap", text: "Tap at the metro gates and on buses and trams.", link: "https://www.atac.roma.it", site: "ATAC" },
    milan: { how: "tap", text: "Tap in and out on the metro, and once on trams and buses.", link: "https://www.atm.it/en", site: "ATM" },
    florence: { how: "tap", text: "Tap on board buses and trams.", link: "https://www.at-bus.it/en", site: "Autolinee Toscane" },
    venice: { how: "tap", text: "Tap at the readers for water buses, buses and trams.", link: "https://actv.avmspa.it/en", site: "ACTV" },
    bologna: { how: "tap", text: "Tap on the readers on buses.", link: "https://www.tper.it/en", site: "Tper" },
    madrid: { how: "tap", text: "Tap at every metro station (single tickets) and on EMT buses.", link: "https://www.metromadrid.es/en", site: "Metro de Madrid" },
    lisbon: { how: "tap", text: "Tap at the metro gates across the network.", link: "https://www.metrolisboa.pt/en", site: "Metro Lisboa" },
    amsterdam: { how: "tap", text: "Check in and out with the same bank card or phone (OVpay) on trams, metro, buses and trains.", link: "https://www.ovpay.nl/en", site: "OVpay" },
    rotterdam: { how: "tap", text: "Check in and out with the same bank card or phone (OVpay) on trams, metro, buses and trains.", link: "https://www.ovpay.nl/en", site: "OVpay" },
    brussels: { how: "tap", text: "Tap on the metro, trams and buses.", link: "https://www.stib-mivb.be/index.htm?l=en", site: "STIB" },
    stockholm: { how: "tap", text: "Tap at the gates and on buses (single tickets).", link: "https://sl.se/en", site: "SL" },
    helsinki: { how: "tap", text: "Tap on every mode for an adult single ticket.", link: "https://www.hsl.fi/en", site: "HSL" },
    lyon: { how: "tap", text: "Tap on all lines in zones 1 and 2.", link: "https://www.tcl.fr/en", site: "TCL" },
    marseille: { how: "tap", text: "Tap on buses, metro, trams and ferries.", link: "https://www.rtm.fr", site: "RTM" },
    athens: { how: "tap", text: "Tap on metro, buses, trams and trolleys.", link: "https://www.oasa.gr/en", site: "OASA" },
    sofia: { how: "tap", text: "Tap on the metro and all buses, trams and trolleys.", link: "https://www.sofiatraffic.bg/en", site: "Sofia Traffic" },
    prague: { how: "tap", text: "Buy a single ticket with your card at the orange readers on trams and buses or at metro stands.", link: "https://pid.cz/en", site: "PID" },
    tallinn: { how: "tap", text: "Tap on any reader on buses and trams; each tap is a 1-hour ticket.", link: "https://www.visittallinn.ee/eng/visitor/plan/transport/public-transport", site: "Visit Tallinn" },
    vilnius: { how: "tap", text: "Tap on the reader on board for a 60-minute ticket.", link: "https://judu.lt/en/contactless-payment-on-public-transport/", site: "JUDU" },
    bucharest: { how: "tap", text: "Tap at metro gates and on the readers in buses and trams.", link: "https://stbsa.ro/eng/card_contactless_eng", site: "STB" },
    reykjavik: { how: "tap", text: "Tap when you get on the bus; the ticket lasts 75 minutes. No cash.", link: "https://straeto.is/en/user-information/ticketing-information", site: "Strætó" },
    valletta: { how: "tap", text: "Tap on the bus when you get on. A tallinja card is cheaper.", link: "https://www.publictransport.com.mt/fares-and-tickets/", site: "Malta Public Transport" },
    paris: { how: "some", text: "Cards work only on buses. For the metro and RER use a Navigo Easy card or the Île-de-France Mobilités app; paper tickets are gone.", link: "https://www.iledefrance-mobilites.fr/en", site: "Île-de-France Mobilités" },
    barcelona: { how: "some", text: "Tap on TMB buses and at some metro entrances. Otherwise use a T-mobilitat card or the app.", link: "https://www.tmb.cat/en", site: "TMB" },
    porto: { how: "some", text: "You need an Andante card; tapping works only on metro line E (airport) and bus 500.", link: "https://www.metrodoporto.pt/en", site: "Metro do Porto" },
    naples: { how: "some", text: "Tap on Metro Line 1 and the funiculars, not on buses.", link: "https://www.anm.it", site: "ANM" },
    budapest: { how: "some", text: "Tap at metro entrances. Buses and trams need a ticket first, or the BudapestGO app.", link: "https://bkk.hu/en", site: "BKK" },
    vienna: { how: "some", text: "Tapping is a trial at 9 stations. Elsewhere buy in the WienMobil app or at a machine.", link: "https://www.wienerlinien.at/en", site: "Wiener Linien" },
    seville: { how: "some", text: "Tap on the metro; Tussam buses take cards on board.", link: "https://www.tussam.es", site: "Tussam" },
    valencia: { how: "some", text: "EMT buses take your card once you've registered it on the EMT site. The metro needs a ticket.", link: "https://www.emtvalencia.es", site: "EMT" },
    salamanca: { how: "tap", text: "City buses take bank cards on board.", link: "https://salamancadetransportes.com", site: "Salamanca de Transportes" },
    bratislava: { how: "some", text: "Buy at the reader with your card on vehicles with the newest readers; otherwise get a ticket first.", link: "https://dpb.sk/en", site: "DPB" },
    krakow: { how: "some", text: "Machines on board take contactless cards: pick the ticket on screen, then tap.", link: "https://ztp.krakow.pl", site: "ZTP" },
    ljubljana: { how: "some", text: "Buses take bank cards, but only an Urbana card gives free transfers.", link: "https://www.lpp.si/en", site: "LPP" },
    istanbul: { how: "some", text: "Many gates take bank cards, but an Istanbulkart is the norm and cheaper.", link: "https://www.istanbulkart.istanbul", site: "Istanbulkart" },
    chisinau: { how: "some", text: "Card readers are on a few trolleybus and bus routes only; elsewhere pay the conductor.", link: "https://www.maib.md/en/transport-public", site: "maib" },
    berlin: { how: "ticket", text: "Buy a ticket first at a machine or in the BVG app. Bus drivers sell tickets, card only.", link: "https://www.bvg.de/en", site: "BVG" },
    munich: { how: "ticket", text: "Buy before you get on, at a machine (cards OK) or in the MVG app.", link: "https://www.mvg.de/en", site: "MVG" },
    hamburg: { how: "ticket", text: "Buy at a machine or in the hvv app before you ride. No cash on buses.", link: "https://www.hvv.de/en", site: "hvv" },
    cologne: { how: "ticket", text: "Buy at a machine or in the KVB app.", link: "https://www.kvb.koeln/en", site: "KVB" },
    frankfurt: { how: "ticket", text: "Buy at a machine or in the RMV app; buses also sell tickets.", link: "https://www.rmv.de/c/en", site: "RMV" },
    oslo: { how: "ticket", text: "Buy in the Ruter app or on a travel card before you get on. Trams and metro don't sell tickets.", link: "https://ruter.no/en", site: "Ruter" },
    bergen: { how: "ticket", text: "Buy in the Skyss app or at light rail machines before you ride. Buses also sell tickets for a bank card.", link: "https://www.skyss.no/en/tickets-and-prices/buying-tickets/on-board/", site: "Skyss" },
    copenhagen: { how: "ticket", text: "Have a ticket before you ride: the Rejsekort or DSB app, or a machine at the station.", link: "https://www.visitcopenhagen.com/copenhagen/planning/how-get-around/public-transport-copenhagen", site: "Visit Copenhagen" },
    dublin: { how: "ticket", text: "Get a TFI Leap Card. Bank-card tapping isn't planned until 2028.", link: "https://about.leapcard.ie", site: "TFI Leap Card" },
    nice: { how: "ticket", text: "Use a rechargeable Lignes d'Azur card or the app.", link: "https://www.lignesdazur.com", site: "Lignes d'Azur" },
    bordeaux: { how: "ticket", text: "Use a TBM card or ticket, or the app.", link: "https://www.infotbm.com/en", site: "TBM" },
    zagreb: { how: "ticket", text: "Buy a ticket at a kiosk, from the driver or in the app. Tapping is planned for 2027.", link: "https://www.zet.hr/en", site: "ZET" },
    warsaw: { how: "ticket", text: "Buy at a machine (cards OK) or in an app.", link: "https://www.wtp.waw.pl/en", site: "ZTM" },
    riga: { how: "ticket", text: "Buy an e-ticket at a machine or kiosk, or a code ticket in the app. Drivers don't sell tickets.", link: "https://www.rigassatiksme.lv/en", site: "Rīgas satiksme" },
    zurich: { how: "ticket", text: "Buy before you get on, at the machine at the stop (cards OK) or in the ZVV app.", link: "https://www.zvv.ch/en/travelcards-and-tickets/sales-and-support/ticket-machines.html", site: "ZVV" },
    bern: { how: "ticket", text: "Buy before you get on, at the machine at the stop or in the SBB Mobile app.", link: "https://www.sbb.ch/en", site: "SBB" },
    geneva: { how: "ticket", text: "Buy before you get on, at the machine at the stop or in the SBB Mobile app.", link: "https://www.sbb.ch/en", site: "SBB" },
    sarajevo: { how: "ticket", text: "Buy a ticket at a kiosk (cheaper) or from the driver, and stamp it on board.", link: "https://www.visitsarajevo.ba/moving-around-town/", site: "Visit Sarajevo" },
    casablanca: { how: "ticket", text: "Buy a tram ticket at the station machine (cards OK), then pass the gate.", link: "https://www.casatramway.ma", site: "Casatramway" },
    cairo: { how: "ticket", text: "Buy a metro ticket at the counter; lines 1 and 2 take Visa cards.", link: "https://cairo.gov.eg/en/governorate-services/transportation-services/metro/metro-tickets/", site: "Cairo Governorate" },
    belgrade: { how: "free", text: "Buses, trams and trolleys are free for everyone since January 2025.", link: "https://www.tob.rs", site: "TOB" },
    luxembourg: { how: "free", text: "Buses, trams and trains are free nationwide (second class).", link: "https://www.mobiliteit.lu/en/tickets-page/fares/", site: "mobiliteit.lu" },
  };
  const PAY_HEAD = { tap: "Tap your bank card or phone", some: "Tap on some lines", ticket: "Buy a ticket first", free: "Free to ride" };
  function transitCardHTML(c) {
    const p = PAY[c.id], t = TRANSIT[c.id]; if (!p && !t) return "";
    const big = p ? PAY_HEAD[p.how] : t.card;
    const small = p ? (t ? `Student pass: ${t.card}` : "How to pay for a ride") : t.who;
    return `<button class="gk gk-transit${p ? " pay-" + p.how : ""}" data-transit="${c.id}"><small>Getting around</small><b>${esc(big)}</b><span>${esc(small)} ›</span></button>`;
  }
  function openTransit(id) {
    const p = PAY[id], t = TRANSIT[id], c = CITIES[id]; if (!c || (!p && !t)) return;
    const pass = t ? `
      ${p ? `<h3 class="tr-h">Student pass: ${esc(t.card)}</h3>` : `<h2 id="sheet-title" tabindex="-1">${esc(t.card)}</h2>`}
      <dl class="tr-dl">
        <div><dt>Who can get it</dt><dd>${esc(t.who)}</dd></div>
        <div><dt>What it covers</dt><dd>${esc(t.what)}</dd></div>
        ${t.price ? `<div><dt>Price</dt><dd>${esc(t.price)}</dd></div>` : ""}
        <div><dt>How to get it</dt><dd>${esc(t.how)}</dd></div>
      </dl>
      <a class="btn ${p ? "" : "primary "}block" href="${esc(t.link)}" target="_blank" rel="noopener">${p ? "Student pass page" : "Official page"}: ${esc(t.site)}</a>` : "";
    openSheet(`<div class="tr-sheet" style="--acc:${c.accent}">
      <p class="sheet-sub">Getting around ${esc(c.name)}</p>
      ${p ? `<h2 id="sheet-title" tabindex="-1">${esc(PAY_HEAD[p.how])}</h2>
      <p class="tr-pay">${esc(p.text)}</p>
      <a class="btn primary block" href="${esc(p.link)}" target="_blank" rel="noopener">Official page: ${esc(p.site)}</a>` : ""}
      ${pass}
      <p class="fineprint" style="padding:10px 0 0">Checked in December 2026. Rules change, so check the official page before you ride.</p>
    </div>`);
  }

  /* ---------- Your own spots ---------- */
  const SPOT_CATS = [["cafe", "Café"], ["food", "Food"], ["study", "Study spot"], ["shop", "Shop"], ["laundry", "Laundry"], ["health", "Health"], ["night", "Night out"], ["other", "Other"]];
  const spotCat = k => (SPOT_CATS.find(x => x[0] === k) || SPOT_CATS[7])[1];
  function mySpotsHTML(c) {
    const list = (state.mySpots || []).filter(s => s.cityId === c.id);
    return `<section class="row">
        <div class="row-h"><h2>Your spots</h2><button class="row-add" id="ms-add">${ICON.plus} Add a spot</button></div>
        <p class="row-note">${list.length ? `Your own places in ${esc(c.name)}. Only you see them${sharingOf("spots") === "friends" ? ", and your friends" : ""}.` : `The café you study in, a cheap dinner, the laundromat: keep your own places in ${esc(c.name)} here.`}</p>
        ${list.length ? `<div class="ms-list">${list.map(s => `
          <button class="ms" data-myspot="${s.id}"><span class="ms-cat">${esc(spotCat(s.cat))}</span><b>${esc(s.name)}</b>${s.note ? `<small>${esc(s.note)}</small>` : ""}</button>`).join("")}</div>` : ""}
      </section>`;
  }
  function openMySpot(id, cityId) {
    const s = (state.mySpots || []).find(x => x.id === id) || { id: "", name: "", cat: "cafe", note: "", cityId };
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">${s.id ? "Your spot" : "Add a spot"}</h2>
      <p class="lede">In ${esc(CITIES[s.cityId].name)}</p>
      <form class="acct-form" id="ms-form">
        <label class="ofield">Name<input id="ms-name" maxlength="60" value="${esc(s.name)}" placeholder="Café Nero on Carrer de Pau"></label>
        <div class="ofield"><span>Kind of place</span><div class="ms-cats" role="radiogroup" aria-label="Kind of place">${SPOT_CATS.map(([k, n]) => `<button type="button" role="radio" data-mscat="${k}" aria-checked="${s.cat === k}">${n}</button>`).join("")}</div></div>
        <label class="ofield">Your note<textarea id="ms-note" maxlength="300" rows="3" placeholder="Good wifi, quiet before noon">${esc(s.note)}</textarea></label>
        <label class="un-check"><input type="checkbox" id="ms-here" ${s.lat != null ? "checked" : ""}><span><b>${s.lat != null ? "Location saved" : "Save where I am now"}</b><small>So you can get directions back to it later</small></span></label>
        <p class="form-err" id="ms-err" role="alert"></p>
        <button class="btn primary block" type="submit">Save</button>
        ${s.lat != null ? `<a class="btn line block" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=walking" target="_blank" rel="noopener">Directions</a>` : ""}
        ${s.id ? `<button class="btn danger" type="button" id="ms-del">Delete this spot</button>` : ""}
      </form>`, body => {
      let cat = s.cat;
      body.querySelectorAll("[data-mscat]").forEach(b => b.onclick = () => { cat = b.dataset.mscat; body.querySelectorAll("[data-mscat]").forEach(x => x.setAttribute("aria-checked", String(x === b))); });
      $("#ms-form", body).onsubmit = async e => {
        e.preventDefault();
        const name = $("#ms-name", body).value.trim();
        if (!name) { $("#ms-err", body).textContent = "Give it a name."; return; }
        const next = Object.assign({}, s, { id: s.id || "ms" + uid(), name, cat, note: $("#ms-note", body).value.trim(), ts: s.ts || Date.now() });
        if ($("#ms-here", body).checked && s.lat == null) {
          const pos = await hereNow();
          if (pos) { next.lat = +pos.lat.toFixed(5); next.lng = +pos.lng.toFixed(5); }
          else toast("Couldn't find your location, so the spot was saved without it.");
        }
        if (!$("#ms-here", body).checked) { delete next.lat; delete next.lng; }
        state.mySpots = (state.mySpots || []).filter(x => x.id !== next.id).concat(next);
        save(); closeSheet(); refreshAfterTick(); toast("Spot saved");
      };
      const del = $("#ms-del", body);
      if (del) del.onclick = () => { if (!confirm(`Delete ${s.name}?`)) return; state.mySpots = state.mySpots.filter(x => x.id !== s.id); save(); closeSheet(); refreshAfterTick(); toast("Spot deleted"); };
    });
  }

  /* ---------- Friends in your city ---------- */
  function friendsHereHTML(c) {
    if (!user || !social.loaded) return "";
    const here = social.friends.filter(f => { const a = (social.shared[f.id] || {}).about; return a && a.city === c.id; });
    if (!here.length) return "";
    return `<section class="row">
        <div class="row-h"><h2>Friends in ${esc(c.name)}</h2><a href="#/friends">Friends</a></div>
        <div class="fhere">${here.map(f => `<a class="fhere-i" href="#/friend/${f.id}">${avatarHTML(f.p.display_name, f.p.color)}<span>${esc(f.p.display_name.split(" ")[0])}</span></a>`).join("")}</div>
      </section>`;
  }

  /* ---------- Offline cities ---------- */
  const OFFLINE_CACHE = "wanderquest-offline";
  const OFFLINE_KEY = "wanderquest.offline"; // { cityId: savedAt } on this device
  const readOffline = () => { try { return JSON.parse(localStorage.getItem(OFFLINE_KEY) || "{}"); } catch (e) { return {}; } };
  const cityPhotoURLs = c => [...new Set([cityPhoto(c), cityPhoto(c, 1), bigPhoto(cityPhoto(c)), ...c.spots.map(s => s.image)].filter(Boolean))];
  function offlineBtnHTML(c) {
    if (!("caches" in window)) return "";
    const at = readOffline()[c.id];
    return `<button class="off-btn${at ? " is-on" : ""}" id="off-btn" data-offline="${c.id}" aria-pressed="${!!at}">
      ${at ? ICON.check : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>'}
      <span><b>${at ? `${esc(c.name)} is saved for offline` : `Save ${esc(c.name)} for offline`}</b><small>${at ? "Its places, photos and phrases work without a connection. Tap to remove." : "Places, photos and phrases, for trains and old towns with no signal."}</small></span></button>`;
  }
  async function toggleOffline(c, btn) {
    const map = readOffline();
    try {
      const cache = await caches.open(OFFLINE_CACHE);
      const urls = cityPhotoURLs(c);
      if (map[c.id]) {
        const keep = new Set(Object.keys(map).filter(id => id !== c.id).flatMap(id => CITIES[id] ? cityPhotoURLs(CITIES[id]) : []));
        await Promise.all(urls.filter(u => !keep.has(u)).map(u => cache.delete(u)));
        delete map[c.id];
        toast(`${c.name} removed from offline`);
      } else {
        btn.disabled = true;
        let done = 0, got = 0;
        btn.querySelector("small").textContent = `Saving 0 of ${urls.length} photos…`;
        await Promise.all(["./", "index.html", "styles.css", "app.js", "data.js", "countries.geo.json"].map(u => cache.add(u).catch(() => {})));
        for (const u of urls) {
          try {
            const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
            const res = await fetch(u, { mode: "cors", signal: ctl.signal }).catch(() => fetch(u, { mode: "no-cors", signal: ctl.signal }));
            clearTimeout(timer);
            if (res && (res.ok || res.type === "opaque")) { await cache.put(u, res); got++; }
          } catch (e) { /* skip this photo */ }
          done++; btn.querySelector("small").textContent = `Saving ${done} of ${urls.length} photos…`;
        }
        map[c.id] = Date.now();
        toast(got === urls.length ? `${c.name} saved for offline` : `${c.name} saved for offline, but ${urls.length - got} photos couldn't be saved. Try again on a better connection.`);
      }
      localStorage.setItem(OFFLINE_KEY, JSON.stringify(map));
    } catch (e) { toast("Couldn't save for offline. Your phone may be low on space."); }
    btn.outerHTML = offlineBtnHTML(c);
    const nb = $("#off-btn"); if (nb) nb.onclick = () => toggleOffline(c, nb);
  }

  /* ---------- A day plan ---------- */
  // Your picked places in walking order: start from where you are (when we know) or the first pick, then
  // always the nearest place left. Distances are as the crow flies; Google Maps gives the real walk.
  function orderDay(ids, start) {
    const left = ids.map(id => SPOTS[id]).filter(Boolean), out = [];
    let at = start || (left[0] && { lat: left[0].lat, lng: left[0].lng });
    while (left.length) {
      left.sort((a, b) => distanceM(at.lat, at.lng, a.lat, a.lng) - distanceM(at.lat, at.lng, b.lat, b.lng));
      const n = left.shift(); out.push(n); at = n;
    }
    return out;
  }
  function openDayPlan(c, picked) {
    const saved = state.plan.filter(id => SPOTS[id] && SPOTS[id].cityId === c.id && !state.visits[id]);
    let sel = picked || (state.dayPlan && state.dayPlan.cityId === c.id ? state.dayPlan.ids.filter(id => SPOTS[id]) : saved.slice(0, 6));
    const pos = lastPos && Date.now() - lastPos.ts < POS_FRESH_MS && cityAt(lastPos.lat, lastPos.lng) === c ? lastPos : null;
    const draw = () => {
      const order = orderDay(sel, pos);
      let prev = pos, total = 0;
      const rows = order.map((s, i) => { const d = prev ? distanceM(prev.lat, prev.lng, s.lat, s.lng) : 0; total += d; prev = s;
        return `<li><i>${i + 1}</i><span><b>${esc(s.name)}</b><small>${i || pos ? `${fmtM(d)} ${i ? "from the last stop" : "from you"}` : "Start here"}</small></span></li>`; }).join("");
      const pts = order.map(s => `${s.lat},${s.lng}`);
      const maps = order.length ? `https://www.google.com/maps/dir/?api=1${pos ? `&origin=${pos.lat},${pos.lng}` : `&origin=${pts[0]}`}&destination=${pts[pts.length - 1]}${pts.length > 2 || (pos && pts.length > 1) ? `&waypoints=${encodeURIComponent(pts.slice(pos ? 0 : 1, -1).slice(0, 9).join("|"))}` : ""}&travelmode=walking` : "";
      return `${order.length ? `<ol class="dp-list">${rows}</ol>
        <p class="dp-total">About ${fmtM(total)} in all, as the crow flies. Walking routes are a little longer.</p>
        <a class="btn primary block" href="${esc(maps)}" target="_blank" rel="noopener">Walk it in Google Maps</a>` : `<p class="row-note" style="padding:0">Pick some places below.</p>`}`;
    };
    const all = c.spots.slice().sort((a, b) => sel.includes(b.id) - sel.includes(a.id) || state.plan.includes(b.id) - state.plan.includes(a.id));
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Your day in ${esc(c.name)}</h2>
      <p class="lede">Pick the places, and they're put in an order that saves walking${pos ? ", starting from where you are" : ""}.</p>
      <div id="dp-out">${draw()}</div>
      <p class="set-h">Places</p>
      <div class="rx-list">${all.map(s => `<button class="rx" data-dp="${s.id}" aria-pressed="${sel.includes(s.id)}"><i aria-hidden="true">${ICON.check}</i><span><b>${esc(s.name)}</b><small>${state.visits[s.id] ? "Visited" : state.plan.includes(s.id) ? "Saved" : esc(TYPES[s.type].one)}</small></span></button>`).join("")}</div>`, body => {
      body.querySelectorAll("[data-dp]").forEach(b => b.onclick = () => {
        const id = b.dataset.dp; sel = sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id];
        if (sel.length > 10) { sel = sel.filter(x => x !== id); toast("Up to 10 places in a day."); return; }
        b.setAttribute("aria-pressed", String(sel.includes(id)));
        state.dayPlan = { cityId: c.id, ids: sel }; save();
        $("#dp-out", body).innerHTML = draw();
      });
    });
  }

  /* ---------- "You're near X. Mark it Visited?" (only while the app is open) ---------- */
  const NUDGE_KEY = "wanderquest.nudged"; // { spotId: day } so a place is offered once a day
  let nudgeShown = false;
  function maybeNudge(pos) {
    if (!pos || nudgeShown || !state.profile || !sheet.hidden) return;
    const c = cityAt(pos.lat, pos.lng); if (!c) return;
    let seen = {}; try { seen = JSON.parse(localStorage.getItem(NUDGE_KEY) || "{}"); } catch (e) {}
    const today = new Date().toDateString();
    const near = c.spots.filter(s => !state.visits[s.id] && seen[s.id] !== today)
      .map(s => ({ s, d: distanceM(pos.lat, pos.lng, s.lat, s.lng) })).filter(x => x.d <= 150).sort((a, b) => a.d - b.d)[0];
    if (!near) return;
    seen[near.s.id] = today; try { localStorage.setItem(NUDGE_KEY, JSON.stringify(seen)); } catch (e) {}
    nudgeShown = true;
    const el = document.createElement("div");
    el.className = "nudge"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", `You're near ${near.s.name}`);
    el.innerHTML = `<span class="nudge-img">${spotImg(near.s)}</span>
      <span class="nudge-t"><small>You're near</small><b>${esc(near.s.name)}</b></span>
      <button class="btn go" id="nudge-yes">Visited</button><button class="nudge-x" id="nudge-no" aria-label="Not now">×</button>`;
    document.body.appendChild(el);
    const close = () => { el.remove(); nudgeShown = false; };
    $("#nudge-yes", el).onclick = () => { close(); markVisited(near.s.id); };
    $("#nudge-no", el).onclick = close;
    setTimeout(() => { if (document.body.contains(el)) close(); }, 30000);
  }
  // While the app is open and on screen, look again every few minutes (only once location is allowed).
  setInterval(async () => {
    if (document.hidden || !state.profile) return;
    if ((await geoPermission()) !== "granted") return;
    const pos = await hereNow(); if (pos) { notePosition(pos); maybeNudge(pos); }
  }, 180000);

  /* ---------- Semester planner (Dec 2026, stage 1; engine in planner.js, holidays in holidays.js) ----------
     The student's academic schedule (state.schedule, private, in the journal row) + public holidays + their trips
     -> every day of the term, travel windows and conflicts. Trips, personal and shared, live in one place: the
     trips table when signed in, state.localTrips on this phone when not (moved up on sign-in). */
  const isoD = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const dayFromIso = s => new Date(s + "T12:00");
  const PL = window.WQP;
  // The schedule as stored (raw), with the old term dates / a traveller's trip dates as the start and end if unset.
  function scheduleRaw() {
    const p = state.profile || {}, s = Object.assign({}, state.schedule || {});
    if (!s.start || !s.end) {
      const t = state.term || {};
      if (t.start && t.end) { s.start = t.start; s.end = t.end; }
      else if (p.mode === "travel" && p.tripFrom && p.tripTo) { s.start = p.tripFrom; s.end = p.tripTo; }
    }
    if (!s.baseCity) s.baseCity = p.city || "";
    return s;
  }
  const schedule = () => PL.cleanSchedule(scheduleRaw());
  function termRange() { const s = schedule(); return s.start && s.end ? { start: s.start, end: s.end } : null; }
  function setSchedule(patch) {
    const s = Object.assign({}, state.schedule || scheduleRaw(), patch);
    state.schedule = s;
    if (s.start && s.end) state.term = { start: s.start, end: s.end }; // older versions of the app on other phones read this
    save();
  }
  const baseCity = () => CITIES[schedule().baseCity] || homeCity();
  function holidaysFor(cityId) {
    const H = window.WQ_HOLIDAYS; if (!H || !cityId) return [];
    return (H.regions || {})[(H.cities || {})[cityId]] || [];
  }
  const isTraveller = () => (state.profile || {}).mode === "travel";
  const plToday = () => PL.todayIn((baseCity() || {}).tz);
  function plannerData() {
    const s = schedule(), b = baseCity(), today = PL.todayIn(b && b.tz);
    const trips = myTrips().filter(t => t.start).map(t => ({ id: t.id, title: t.title, status: t.status, start: t.start, end: t.end || t.start }));
    const days = PL.buildDays({ schedule: s, holidays: holidaysFor(b && b.id), trips, today, travel: isTraveller() });
    const windows = PL.findWindows(days, { from: today });
    return { s, base: b, today, days, windows, sum: PL.summary(days, windows, { today }) };
  }
  const fmtDay = (iso, o) => dayFromIso(iso).toLocaleDateString(undefined, o || { weekday: "short", day: "numeric", month: "short" });
  function rangeText(a, b) {
    if (!b || a === b) return fmtDay(a);
    const A = dayFromIso(a), B = dayFromIso(b), wd = d => d.toLocaleDateString(undefined, { weekday: "short" }), mo = d => d.toLocaleDateString(undefined, { month: "short" });
    return `${wd(A)} ${A.getDate()}${A.getMonth() !== B.getMonth() ? " " + mo(A) : ""} – ${wd(B)} ${B.getDate()} ${mo(B)}`;
  }
  const wkLabel = w => rangeText(w.sat, w.sun); // kept for older callers
  const WIN_WORD = { weekend: "Weekend", long: "Long weekend", break: "Break" };
  const DAY_WORD = { free: "Free", partial: "Free after class", class: "Class day", unknown: "Not known yet", holiday: "Public holiday", break: "Break", exam: "Exams", busy: "Busy", planned: "Trip planned", booked: "Trip booked" };
  // Ideas for a window: straight-line distance only, within a stated reach (no travel times yet, so we don't invent them).
  const REACH_KM = { weekend: 800, long: 1600, break: Infinity };
  function windowIdeas(win, n = 3) {
    const h = baseCity(); if (!h) return [];
    const reach = REACH_KM[win ? win.kind : "weekend"];
    const planned = new Set(myTrips().filter(t => t.status !== "idea" && (t.end || t.start || "") >= plToday()).flatMap(t => [t.city, ...(t.extra || [])]));
    const been = new Set(allStamps().keys());
    const wish = new Set(state.wishCities);
    const pool = Object.values(CITIES).filter(c => c.id !== h.id && !planned.has(c.id) && (wish.has(c.id) || !been.has(c.id)));
    return pool.map(c => ({ c, km: kmBetween(h, c), wish: wish.has(c.id), newCo: !visitedCountries().has((DATA.countries.find(co => co.cities.includes(c.id)) || {}).id) }))
      .filter(x => x.km <= reach)
      .sort((a, b) => (b.wish - a.wish) || (a.km - b.km)).slice(0, n);
  }
  const weekendIdeas = () => windowIdeas({ kind: "weekend" }); // older callers

  /* ----- Shared pieces: the term line, the next free time ----- */
  const WIN_LEN = w => `${w.fullDays} ${w.fullDays === 1 ? "day" : "days"}${w.leadDay ? ` + ${PL.WD[PL.dow(w.leadDay.date)]} afternoon` : ""}`;
  const winWhy = w => w.reasons.filter(r => r !== "Weekend" && !/^Leave /.test(r));
  function upcomingTrips(today) {
    return myTrips().filter(t => t.status !== "idea" && t.start && (t.end || t.start) >= today).sort((a, b) => a.start.localeCompare(b.start));
  }
  // The whole term as one thin line: what's gone, free stretches ahead (blue), your trips (dark), today.
  // It's a picture of the list beside it, so screen readers get one sentence instead.
  function termStripHTML(d, small) {
    const s = d.s, total = PL.diffDays(s.start, s.end) + 1; if (total < 2) return "";
    const at = iso => Math.max(0, Math.min(100, PL.diffDays(s.start, iso) / total * 100));
    const span = (a, b) => `left:${at(a).toFixed(2)}%;width:${Math.max(0.8, (PL.diffDays(a, b) + 1) / total * 100).toFixed(2)}%`;
    const trips = upcomingTrips(s.start).filter(t => t.start <= s.end);
    const months = [];
    for (let m = dayFromIso(s.start.slice(0, 8) + "01"); isoD(m) <= s.end; m = new Date(m.getFullYear(), m.getMonth() + 1, 1, 12)) {
      const iso = isoD(m); if (at(iso) < 92 && (iso >= s.start || !months.length)) months.push([iso < s.start ? s.start : iso, m.toLocaleDateString(undefined, { month: "short" })]);
    }
    const todayIn = d.today >= s.start && d.today <= s.end;
    const label = `${d.windows.length} free ${d.windows.length === 1 ? "stretch" : "stretches"} and ${trips.length} ${trips.length === 1 ? "trip" : "trips"} between ${fmtDay(s.start, { day: "numeric", month: "long" })} and ${fmtDay(s.end, { day: "numeric", month: "long" })}`;
    return `<div class="tl${small ? " tl-s" : ""}">
      <div class="tl-bar" role="img" aria-label="${esc(label)}">
        ${todayIn ? `<i class="tl-gone" style="width:${at(d.today).toFixed(2)}%"></i>` : d.today > s.end ? `<i class="tl-gone" style="width:100%"></i>` : ""}
        ${d.windows.map(w => `<i class="tl-free${w.sure ? "" : " tl-maybe"}" style="${span(w.firstFree, w.end)}"></i>`).join("")}
        ${trips.map(t => `<i class="tl-trip" style="${span(t.start < s.start ? s.start : t.start, (t.end || t.start) > s.end ? s.end : (t.end || t.start))}"></i>`).join("")}
        ${todayIn ? `<b class="tl-now" style="left:${at(d.today).toFixed(2)}%"></b>` : ""}
      </div>
      ${small ? "" : `<div class="tl-months" aria-hidden="true">${months.map(([iso, m]) => `<span style="left:${at(iso).toFixed(2)}%">${esc(m)}</span>`).join("")}</div>`}
      <p class="tl-key" aria-hidden="true"><span><i class="tl-free"></i>Free to travel</span><span><i class="tl-trip"></i>Your trips</span>${todayIn ? `<span><i class="tl-nowkey"></i>Today</span>` : ""}</p>
    </div>`;
  }
  // "Week 6 of 20 in Barcelona" and how much is left: the one line that says where you are.
  function termLineHTML(d) {
    const sm = d.sum, word = isTraveller() ? "trip" : "semester", base = d.base ? ` in ${esc(d.base.name)}` : "";
    if (sm.state === "before") return `<p class="tp-line"><b>Your ${word} starts in ${sm.startsIn} ${sm.startsIn === 1 ? "day" : "days"}</b><span>${esc(rangeText(d.s.start, d.s.end))}</span></p>`;
    if (sm.state === "after") return `<p class="tp-line"><b>Your ${word} is over</b><span>${esc(rangeText(d.s.start, d.s.end))}</span></p>`;
    const extra = `${d.windows.length} free ${d.windows.length === 1 ? "stretch" : "stretches"} ahead${sm.plannedTrips ? `, ${sm.plannedTrips} ${sm.plannedTrips === 1 ? "trip" : "trips"} planned` : ""}`;
    return `<p class="tp-line"><b>${word === "trip" ? `Day ${sm.dayNo} of ${sm.total}` : `Week ${sm.week} of ${sm.weeks}`}${base}</b><span>${word === "trip" ? `${sm.daysLeft} ${sm.daysLeft === 1 ? "day" : "days"} left` : `${sm.weeksLeft} ${sm.weeksLeft === 1 ? "week" : "weeks"} left, until ${esc(fmtDay(d.s.end, { day: "numeric", month: "short" }))}`}<span class="tp-line-x">${esc(extra)}</span></span></p>`;
  }

  /* ----- The semester card (Passport): where you are, and the next free time. The planning is on Trips. ----- */
  function semesterCardHTML(where) {
    const p = state.profile || {}; if (!p.city) return "";
    const word = isTraveller() ? "trip" : "semester";
    const r = termRange();
    if (!r) return `<section class="sem sem-ask">
        <h2>Your ${word}</h2>
        <p>Add your ${word === "trip" ? "trip" : "term"} dates to see the weeks you have left and when you're free to travel.</p>
        <form class="recap-dates sem-form" data-semform="${where}">
          <label>${word === "trip" ? "Trip starts" : "Term starts"}<input type="date" name="a" required></label>
          <label>${word === "trip" ? "Trip ends" : "Term ends"}<input type="date" name="b" required></label>
          <button class="btn primary" type="submit">Save</button></form>
      </section>`;
    const d = plannerData(), sm = d.sum;
    if (sm.state === "after") return `<section class="sem sem-done"><div class="sem-top"><h2>Your ${word}</h2></div>
        <p class="sem-big">${-PL.diffDays(d.today, r.end) <= 1 ? "Just finished" : `Finished ${-PL.diffDays(d.today, r.end)} days ago`}</p>
        <p class="sem-sub">${esc(rangeText(r.start, r.end))}</p>
        <a class="btn primary block" href="#/recap/c${r.start.replace(/-/g, "")}-${r.end.replace(/-/g, "")}">See your ${word} recap</a></section>`;
    const next = d.windows[0], trip = upcomingTrips(d.today)[0];
    return `<section class="sem sem-now">
        <div class="sem-top"><h2>Your ${word}</h2><a class="sem-edit" href="#/travel">Plan trips</a></div>
        ${termLineHTML(d)}
        ${termStripHTML(d, true)}
        ${next ? `<button class="sem-next" data-semwin="${next.start}"><small>Next free time${next.sure ? "" : ", probably"}</small><b>${esc(rangeText(next.start, next.end))}</b><span>${esc(WIN_LEN(next))}</span></button>`
          : trip ? `<a class="sem-next" href="${tripHref(trip)}"><small>Next trip</small><b>${esc(trip.title)}</b><span>${esc(rangeText(trip.start, trip.end))}</span></a>` : ""}
      </section>`;
  }
  function bindSemester(root) {
    root.querySelectorAll("[data-semform]").forEach(f => f.onsubmit = e => {
      e.preventDefault();
      const a = f.elements.a.value, b = f.elements.b.value;
      if (!a || !b || a > b) { toast("Pick a start date before the end date."); return; }
      setSchedule({ start: a, end: b }); redrawListPage(); toast("Saved. Your free weekends are on Trips.");
    });
    root.querySelectorAll("[data-semwin]").forEach(btn => btn.onclick = () => { plPick = btn.dataset.semwin; go("#/travel"); setTimeout(() => scrollToWhere(), 50); });
  }

  /* ----- Trips: three sections, one tab. #/travel = Plan, #/travel/trips = My trips, #/travel/schedule = My schedule.
     #/travel/<city> is Getting there (viewTravel). #/semester… and #/weekends still work (they redirect). ----- */
  let plPick = "", plShowAll = false, plPastOpen = false, plCalMonth = "", plTripFilter = "all";
  const TRIP_SECTIONS = [["plan", "Plan", "#/travel"], ["trips", "My trips", "#/travel/trips"], ["schedule", "My schedule", "#/travel/schedule"]];
  function tripsSection() { const a = (location.hash.split("/")[2] || "").split(/[?#]/)[0]; return a === "trips" || a === "schedule" ? a : "plan"; }
  function tripsHeadHTML(cur) {
    return `<header class="tp-head"><h1>Trips</h1></header>
      <nav class="tp-nav" aria-label="Trips">${TRIP_SECTIONS.map(([k, l, href]) => `<a href="${href}"${k === cur ? ' aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;
  }
  function viewTrips(section) {
    setTab("travel");
    section = section || tripsSection();
    document.title = `${section === "trips" ? "My trips" : section === "schedule" ? "My schedule" : "Trips"} · WanderQuest`;
    if (user && !social.tripsLoaded && !social.tripsLoading) { social.tripsLoading = true; loadSocial().then(() => loadTrips()).then(() => { social.tripsLoading = false; if (/^#\/travel(\/(trips|schedule))?([?#].*)?$/.test(location.hash)) viewTrips(); }); }
    else if (!user && !cloudChecked) cloudReady.then(() => { if (user && /^#\/travel(\/(trips|schedule))?([?#].*)?$/.test(location.hash)) viewTrips(); });
    if (section === "trips") viewMyTrips(); else if (section === "schedule") viewSchedule(); else viewPlan();
    const tid = (location.hash.match(/[?&]trip=([\w-]+)/) || [])[1];
    if (tid && !viewTrips.opened) { viewTrips.opened = tid; const t = myTrips().find(x => x.id === tid); if (t) setTimeout(() => openTripEditor(t), 0); }
    if (!tid) viewTrips.opened = "";
  }
  const smooth = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  function scrollToWhere() { const el = $("#tp-where"); if (el) { el.scrollIntoView({ behavior: smooth(), block: "start" }); const h = el.querySelector("h2"); if (h) h.focus({ preventScroll: true }); } }

  /* Plan: where you are, the next free time (big, with a photo), what's coming, and where you could go. */
  function viewPlan() {
    const r = termRange(), word = isTraveller() ? "trip" : "semester";
    if (!r) {
      const ideas = windowIdeas(null, 6);
      main.innerHTML = `<div class="v2 tp">${tripsHeadHTML("plan")}
        <section class="tp-ask">
          <h2>When are you free to travel?</h2>
          <p>Add your ${word === "trip" ? "trip" : "term"} dates. WanderQuest finds every free weekend and break, with ideas for each.</p>
          <form class="tp-ask-f" id="pl-first"><label>Starts<input type="date" id="pl-a" required></label><label>Ends<input type="date" id="pl-b" required></label><button class="btn primary" type="submit">Save dates</button></form>
        </section>
        ${whereHTML(null, ideas)}
      </div>`;
      $("#pl-first").onsubmit = e => { e.preventDefault(); const a = $("#pl-a").value, b = $("#pl-b").value; if (!a || !b || a > b) { toast("Pick a start date before the end date."); return; } setSchedule({ start: a, end: b }); viewTrips(); };
      bindPlan(null);
      return;
    }
    const d = plannerData(), sm = d.sum;
    const hero = sm.state !== "after" ? d.windows[0] : null;
    const pick = d.windows.find(w => w.start === plPick) || hero;
    const ideas = windowIdeas(pick || null, 8);
    main.innerHTML = `<div class="v2 tp">${tripsHeadHTML("plan")}
      ${migrationNoteHTML()}
      <section class="tp-term" aria-label="Your ${word}">${termLineHTML(d)}${termStripHTML(d)}</section>
      ${planNoteHTML(d)}
      <div class="tp-top">
        ${hero ? heroHTML(hero, windowIdeas(hero, 1)[0]) : sm.state === "after" ? `<section class="tp-quiet"><h2>That was your ${word}</h2><p>${esc(rangeText(r.start, r.end))}</p><a class="btn primary" href="#/recap/c${r.start.replace(/-/g, "")}-${r.end.replace(/-/g, "")}">See your ${word} recap</a></section>`
          : `<section class="tp-quiet"><h2>No free stretch left</h2><p>There are no two free days in a row before ${esc(fmtDay(r.end, { day: "numeric", month: "long" }))}.${!isTraveller() && !d.s.classesKnown ? " Add your classes: free weekdays could open some up." : ""}</p></section>`}
        ${comingHTML(d, hero)}
      </div>
      ${whereHTML(pick, ideas)}
    </div>`;
    bindPlan(d);
  }
  // One quiet line for the one thing that needs doing, most important first. The details live in My schedule.
  function planNoteHTML(d) {
    const sm = d.sum;
    let msg = "", act = "";
    const cg = clashGroups(d);
    if (cg.length) { msg = cg.length === 1 ? `Clash: ${cg[0].text} (${rangeText(cg[0].from, cg[0].to)}).` : `${cg.length} clashes in your plans. The first: ${cg[0].text} (${rangeText(cg[0].from, cg[0].to)}).`; act = `<a href="#/travel/schedule">Review</a>`; }
    else if (!isTraveller() && !d.s.classesKnown && sm.state !== "after") { msg = "Only weekends and holidays count as free until you add your classes."; act = `<button class="link-btn" data-plopen="classes">Add classes</button>`; }
    else if (sm.unconfirmedHolidays && sm.state !== "after") { msg = `${sm.unconfirmedHolidays} public ${sm.unconfirmedHolidays === 1 ? "holiday" : "holidays"} to confirm with your university.`; act = `<button class="link-btn" data-plopen="holidays">Confirm</button>`; }
    return msg ? `<p class="tp-note${cg.length ? " tp-note-warn" : ""}" role="status"><span>${esc(msg)}</span>${act}</p>` : "";
  }
  /* ----- Trips photography: one way to show a city photo. If the photo can't load, the next photo of the same city is
     tried, and if none load the frame shows the city's name on a quiet tile (never a coloured block). ----- */
  /* Suggested stays (days) per city, from the owner's review sheet "WanderQuest suggested stays: review" (Dec 2026):
     [shortest worthwhile, ideal]. Editorial suggestions by city size, not travel times. */
  const STAYS = {"cairo":[2,3],"paris":[2,4],"berlin":[2,3],"rome":[2,4],"barcelona":[2,4],"madrid":[2,3],"istanbul":[2,4],"london":[2,4],"vienna":[2,3],"brussels":[1,2],"prague":[2,3],"copenhagen":[2,3],"luxor":[2,3],"nice":[2,3],"munich":[2,3],"athens":[2,3],"budapest":[2,3],"dublin":[2,3],"florence":[2,3],"milan":[1,2],"naples":[2,3],"venice":[2,3],"fes":[2,3],"marrakech":[2,3],"amsterdam":[2,3],"oslo":[1,2],"krakow":[2,3],"warsaw":[1,2],"lisbon":[2,3],"porto":[2,3],"seville":[2,3],"valencia":[2,3],"stockholm":[2,3],"edinburgh":[2,3],"tirana":[1,2],"mostar":[1,1],"sarajevo":[1,2],"sofia":[1,2],"zagreb":[1,2],"nicosia":[1,1],"tallinn":[1,2],"helsinki":[1,2],"bordeaux":[1,2],"lyon":[1,2],"marseille":[1,2],"cologne":[1,2],"frankfurt":[1,2],"hamburg":[1,2],"reykjavik":[1,3],"bologna":[1,2],"pristina":[1,1],"riga":[1,2],"vilnius":[1,2],"luxembourg":[1,1],"valletta":[1,2],"chisinau":[1,2],"monaco":[1,1],"kotor":[1,2],"podgorica":[1,1],"casablanca":[1,1],"rabat":[1,1],"rotterdam":[1,2],"ohrid":[1,2],"skopje":[1,2],"bergen":[1,2],"bucharest":[1,2],"belgrade":[1,2],"novi-sad":[1,1],"bratislava":[1,1],"ljubljana":[1,2],"granada":[1,2],"salamanca":[1,1],"bern":[1,1],"geneva":[1,2],"zurich":[1,2],"tunis":[1,2],"ankara":[1,1],"liverpool":[1,2],"manchester":[1,2],"oxford":[1,1]};
  const stayOf = c => STAYS[c.id] || null;
  const stayText = c => { const st = stayOf(c); return !st ? "" : st[0] === st[1] ? `${st[0]} ${st[0] === 1 ? "day" : "days"}` : `${st[0]}–${st[1]} days`; };
  const winDays = w => w ? w.fullDays : 0;
  // How a stretch of free days fits a city: "short" (under the shortest stay), "ok", or "ideal" (the ideal stay or more).
  const stayFit = (c, w) => { const st = stayOf(c), n = winDays(w); return !st || !w ? "" : n < st[0] ? "short" : n >= st[1] ? "ideal" : "ok"; };
  function cityPhotos(c) { return [...new Set([0, 1, 2, 3].map(n => cityPhoto(c, n)).filter(Boolean))]; }
  function photoHTML(c, cls, big) {
    const list = cityPhotos(c).map(u => big ? bigPhoto(u) : u);
    return `<span class="ph ${cls || ""}" data-name="${esc(c.name)}">${list.length ? `<img src="${esc(list[0])}" data-alts="${esc(list.slice(1).join("|"))}" alt="" loading="lazy" decoding="async">` : ""}</span>`;
  }
  if (!window.__wqImgFallback) {
    window.__wqImgFallback = true;
    document.addEventListener("error", e => {
      const im = e.target; if (!(im instanceof HTMLImageElement) || !im.closest(".ph")) return;
      const alts = (im.dataset.alts || "").split("|").filter(Boolean);
      if (alts.length) { im.dataset.alts = alts.slice(1).join("|"); im.src = alts[0]; }
      else im.closest(".ph").classList.add("ph-off");
    }, true);
  }
  function heroHTML(w, idea) {
    const c = idea ? idea.c : baseCity(), why = winWhy(w);
    const sentence = w.leadDay ? `Free from ${PL.WD[PL.dow(w.leadDay.date)]} at ${w.leadDay.freeFrom}, after your last class.` : why.length ? `${why[0]}.` : w.kind === "weekend" ? "A weekend with nothing on your schedule." : "Nothing on your schedule these days.";
    return `<section class="tp-hero" aria-labelledby="tp-hero-h">
      ${photoHTML(c, "tp-hero-ph", true)}
      <div class="tp-hero-t">
        <p class="tp-hero-k">Your next free time${w.sure ? "" : " (probably)"}</p>
        <h2 id="tp-hero-h">${esc(rangeText(w.start, w.end))}</h2>
        <p class="tp-hero-facts"><span class="tp-hero-days"><b>${w.fullDays}</b> ${w.fullDays === 1 ? "day" : "days"} free</span><span>${esc(WIN_WORD[w.kind])}</span></p>
        <p class="tp-hero-why">${esc(sentence)}${w.leadDay && why[0] ? ` ${esc(why[0])}.` : ""}${w.sure ? "" : " Check that your university is closed."}</p>
        <button class="btn tp-hero-btn" data-plwhere="${w.start}">Explore destinations</button>
      </div>
      ${idea ? `<p class="tp-hero-cap">${esc(idea.c.name)}, ${idea.km.toLocaleString()} km away</p>` : ""}
    </section>`;
  }
  // Coming up: the next free stretches and your trips, in date order, as short rows that scan by date.
  function comingHTML(d, hero) {
    const items = [
      ...d.windows.filter(w => w !== hero).map(w => ({ at: w.start, w })),
      ...upcomingTrips(d.today).map(t => ({ at: t.start, t })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    if (!items.length) return `<section class="tp-coming"><h2>Coming up</h2><p class="tp-empty">Nothing else this ${isTraveller() ? "trip" : "term"}. Free stretches and trips you plan show here.</p></section>`;
    const shown = plShowAll ? items : items.slice(0, 4);
    const chip = iso => { const x = dayFromIso(iso); return `<span class="tp-date" aria-hidden="true"><small>${esc(x.toLocaleDateString(undefined, { month: "short" }))}</small><b>${x.getDate()}</b></span>`; };
    return `<section class="tp-coming" aria-labelledby="tp-c-h">
      <h2 id="tp-c-h">Coming up</h2>
      <ul class="tp-list">${shown.map(x => x.w ? `<li><button class="tp-row" data-plwin="${x.w.start}" aria-pressed="${x.w.start === plPick}">
          ${chip(x.w.start)}
          <span class="tp-row-d"><b>${esc(winWhy(x.w)[0] && x.w.kind !== "weekend" ? winWhy(x.w)[0].replace(/^\w+: /, "").replace(/ \(.*$/, "") : WIN_WORD[x.w.kind])}</b><small>${esc(rangeText(x.w.start, x.w.end))}${x.w.sure ? "" : ", probably free"}</small></span>
          <span class="tp-row-n">${x.w.fullDays} ${x.w.fullDays === 1 ? "day" : "days"}</span></button></li>`
        : `<li><button class="tp-row tp-row-trip" data-trip="${esc(x.t.id)}">
          ${photoHTML(CITIES[x.t.city], "tp-thumb")}
          <span class="tp-row-d"><b>${esc(x.t.title)}</b><small>${esc(rangeText(x.t.start, x.t.end))}</small></span>
          <span class="tp-row-n">${x.t.status === "booked" ? "Booked" : "Planned"}</span></button></li>`).join("")}</ul>
      ${items.length > 4 ? `<button class="link-btn tp-more" id="pl-allwins" aria-expanded="${plShowAll}">${plShowAll ? "Show fewer" : `Show all ${items.length}`}</button>` : ""}
    </section>`;
  }
  // One destination card, used for ideas and for the wishlist.
  function destCardHTML(c, meta, wish, w) {
    const st = stayText(c), fit = stayFit(c, w);
    return `<button class="tp-dest" data-dest="${c.id}">
      ${photoHTML(c, "tp-dest-ph")}${wish ? `<span class="tp-dest-heart" aria-hidden="true">${ICON.heart || "♥"}</span>` : ""}
      <span class="tp-dest-t"><b>${esc(c.name)}</b><small>${esc(meta)}</small>${st ? `<small class="tp-stay${fit === "short" ? " is-short" : ""}">${fit === "short" ? `Best with ${esc(st)}` : `${esc(st)} suggested`}</small>` : ""}</span>
    </button>`;
  }
  // Where to go: photo cards for one free stretch. Your wishlist first, then cities you haven't been to, within reach.
  function whereHTML(w, ideas) {
    if (w) ideas = ideas.map((x, i) => ({ x, i })).sort((a, b) => (b.x.wish - a.x.wish) || ((stayFit(a.x.c, w) === "short") - (stayFit(b.x.c, w) === "short")) || a.i - b.i).map(o => o.x);
    const reach = REACH_KM[w ? w.kind : "weekend"], base = baseCity();
    const sub = `${w ? rangeText(w.start, w.end) : "Ideas for a weekend"}${base ? `, ${reach === Infinity ? "any distance" : `within ${reach.toLocaleString()} km`} of ${base.name}` : ""}`;
    return `<section class="tp-where" id="tp-where" aria-labelledby="tp-w-h">
      <div class="tp-where-h"><h2 id="tp-w-h" tabindex="-1">Where to go</h2><p>${esc(sub)}</p></div>
      ${ideas.length ? `<div class="tp-dests">${ideas.slice(0, 6).map(x => destCardHTML(x.c, `${x.wish ? "On your wishlist" : x.newCo ? `New country: ${x.c.country}` : x.c.country}, ${x.km.toLocaleString()} km`, x.wish, w)).join("")}</div>
        <p class="tp-fine">Your wishlist comes first, then cities that suit ${w ? `${winDays(w)} days` : "a weekend"}. Suggested stays are a guide; distances are straight lines, so check journey times under How to get there.</p>`
      : `<p class="tp-empty">No new cities within reach for these days. Heart cities in <a href="#/explore">Explore</a> to see them here.</p>`}
    </section>`;
  }
  function bindPlan(d) {
    main.querySelectorAll("[data-plwhere]").forEach(b => b.onclick = () => { plPick = b.dataset.plwhere; redrawWhere(); scrollToWhere(); });
    main.querySelectorAll("[data-plwin]").forEach(b => b.onclick = () => { plPick = b.dataset.plwin; redrawWhere(); main.querySelectorAll("[data-plwin]").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.plwin === plPick))); scrollToWhere(); });
    const all = $("#pl-allwins"); if (all) all.onclick = () => { plShowAll = !plShowAll; viewTrips("plan"); const a = $("#pl-allwins"); if (a) a.focus(); };
    bindWhere();
    bindPlanOpen();
    bindTripList(main);
    const mn = $("#pl-mig-ok"); if (mn) mn.onclick = () => { const m = state.migrations && state.migrations.weekendPlans; if (m) { m.seen = true; save(); } const n = $("#pl-mig"); if (n) n.remove(); };
    const md = $("#pl-mig-more"); if (md) md.onclick = openMigrationReport;
  }
  function bindPlanOpen() {
    main.querySelectorAll("[data-plopen]").forEach(b => b.onclick = () => {
      const k = b.dataset.plopen;
      if (k === "term") openTermEditor(); else if (k === "classes") openClassesEditor(); else if (k === "holidays") openHolidaysSheet();
    });
  }
  function redrawWhere() {
    const d = plannerData(), w = d.windows.find(x => x.start === plPick) || d.windows[0] || null, el = $("#tp-where");
    if (!el) return;
    el.outerHTML = whereHTML(w, windowIdeas(w, 8));
    bindWhere();
  }
  function bindWhere() {
    main.querySelectorAll("[data-dest]").forEach(b => b.onclick = () => {
      const d = termRange() ? plannerData() : null, w = d ? (d.windows.find(x => x.start === plPick) || (d.sum.state !== "after" ? d.windows[0] : null)) : null;
      openDestSheet(b.dataset.dest, w);
    });
  }
  // One destination for one free stretch: why it fits, then plan it, see how to get there, or read about the city.
  function openDestSheet(cityId, w) {
    const c = CITIES[cityId], base = baseCity(); if (!c) return;
    const wish = state.wishCities.includes(c.id), co = DATA.countries.find(x => x.cities.includes(c.id)) || {};
    const fits = [
      wish ? "It's on your wishlist" : "",
      !visitedCountries().has(co.id) ? `A new country for you: ${c.country}` : "",
      base ? `${kmBetween(base, c).toLocaleString()} km from ${base.name}, as the crow flies` : "",
      w && w.kind === "weekend" && base && kmBetween(base, c) > 500 ? "Far for a weekend: check the journey time first" : "",
    ].filter(Boolean);
    const st = stayText(c), fit = stayFit(c, w), n = winDays(w);
    const stayLine = !st ? "" : !w ? `Suggested stay: ${st}.` : fit === "short" ? `Suggested stay: ${st}. These ${n} days are on the short side for ${c.name}.` : fit === "ideal" ? `Suggested stay: ${st}. Your ${n} free days are enough.` : `Suggested stay: ${st}. Your ${n} free days cover the essentials.`;
    const pre = w ? { start: w.leadDay ? w.leadDay.date : w.firstFree, end: w.end } : {};
    openSheet(`
      ${photoHTML(c, "ds-photo", true)}
      <h2 id="sheet-title" tabindex="-1">${c.flag} ${esc(c.name)}</h2>
      ${w ? `<p class="sheet-sub">${esc(rangeText(w.start, w.end))}, ${esc(WIN_LEN(w))}</p>` : ""}
      ${stayLine ? `<p class="ds-stay">${esc(stayLine)}</p>` : ""}
      <ul class="pl-why">${fits.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
      <div class="stack" style="margin-top:14px">
        <button class="btn primary block" id="ds-plan">${w ? "Plan this trip" : "Save as a trip idea"}</button>
        <a class="btn line block" href="#/travel/${c.id}">How to get there</a>
        ${user ? `<button class="btn line block" id="ds-friends">Plan it with friends</button>` : ""}
        <a class="btn line block" href="#/city/${c.id}">About ${esc(c.name)}</a>
      </div>`, body => {
      $("#ds-plan", body).onclick = () => { closeSheet(); openTripEditor(null, Object.assign({ city: c.id }, pre)); };
      const f = $("#ds-friends", body); if (f) f.onclick = () => { closeSheet(); openTripCreator(Object.assign({ city: c.id }, pre)); };
    });
  }

  /* My trips: what's coming, ideas, and (folded away) what's done. Planning with friends and your wishlist at the end. */
  function viewMyTrips() {
    const today = plToday(), all = myTrips();
    const upcoming = all.filter(t => t.status !== "idea" && (!t.start || (t.end || t.start) >= today)).sort((a, b) => (a.start || "9").localeCompare(b.start || "9"));
    const ideas = all.filter(t => t.status === "idea" && (!t.start || (t.end || t.start) >= today));
    const past = all.filter(t => t.start && (t.end || t.start) < today).sort((a, b) => b.start.localeCompare(a.start));
    const booked = upcoming.filter(t => t.status === "booked").length;
    const hs = homeSections(homeCity() || CITIES.paris), h = baseCity() || homeCity();
    const wish = state.wishCities.map(id => CITIES[id]).filter(Boolean);
    main.innerHTML = `<div class="v2 tp">${tripsHeadHTML("trips")}
      <section class="tp-sec" aria-labelledby="tp-up-h" id="trips">
        <div class="tp-sec-h"><div><h2 id="tp-up-h">Coming up</h2>${upcoming.length ? `<p class="tp-sec-sub">${upcoming.length} ${upcoming.length === 1 ? "trip" : "trips"}${booked ? `, ${booked} booked` : ""}</p>` : ""}</div><button class="btn line tp-new" data-newtrip>${ICON.plus} New trip</button></div>
        ${booked && booked < upcoming.length ? `<div class="tp-chips" role="group" aria-label="Show">${[["all", `All ${upcoming.length}`], ["booked", `Booked ${booked}`], ["planned", `Planned ${upcoming.length - booked}`]].map(([k, l]) => `<button data-tfilter="${k}" aria-pressed="${plTripFilter === k}">${l}</button>`).join("")}</div>` : ""}
        ${upcoming.length ? `<div class="tp-trips" id="tp-up-list">${upcoming.map(tripRowHTML).join("")}</div>`
          : `<div class="tp-empty-card"><p><b>Nothing planned yet.</b> Plan shows when you're free and where you could go.</p><a class="btn primary" href="#/travel">Find your next trip</a></div>`}
      </section>
      <section class="tp-sec" aria-labelledby="tp-id-h">
        <div class="tp-sec-h"><div><h2 id="tp-id-h">Ideas</h2><p class="tp-sec-sub">Ideas don't hold any days.</p></div></div>
        ${ideas.length ? `<div class="tp-trips">${ideas.map(tripRowHTML).join("")}</div>` : `<p class="tp-empty">Save an idea for a place you'd like to go some time.</p>`}
      </section>
      ${past.length ? `<section class="tp-sec">
        <button class="tp-fold" id="tp-past" aria-expanded="${plPastOpen}" aria-controls="tp-past-list"><span>Completed trips</span><small>${past.length}</small><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
        <div class="tp-trips" id="tp-past-list"${plPastOpen ? "" : " hidden"}>${past.map(tripRowHTML).join("")}</div></section>` : ""}
      ${tripSyncNote()}
      ${wish.length ? `<section class="tp-sec" aria-labelledby="tp-wl-h">
        <div class="tp-sec-h"><div><h2 id="tp-wl-h">Your wishlist</h2><p class="tp-sec-sub">Cities you've hearted in Explore.</p></div></div>
        <div class="tp-dests tp-dests-s">${wish.map(c => destCardHTML(c, h && h.id !== c.id ? `${c.country}, ${kmBetween(h, c).toLocaleString()} km` : c.country, false, null)).join("")}</div>
      </section>` : ""}
      ${user ? tripsSectionHTML() : `<a class="tp-friends" href="#/friends"><span class="tp-friends-ic">${FRIENDS_ICON}</span><span><b>Plan trips with friends</b><small>Make a free account, add friends, and plan a weekend together.</small></span>${CHEV}</a>`}
      ${hs.saved}
    </div>`;
    bindTripList(main);
    bindWhere();
    const applyFilter = () => main.querySelectorAll("#tp-up-list .tp-trip").forEach(el => { el.hidden = plTripFilter !== "all" && !el.classList.contains("is-" + plTripFilter); });
    main.querySelectorAll("[data-tfilter]").forEach(b => b.onclick = () => { plTripFilter = b.dataset.tfilter; main.querySelectorAll("[data-tfilter]").forEach(x => x.setAttribute("aria-pressed", String(x === b))); applyFilter(); });
    applyFilter();
    const pb = $("#tp-past"); if (pb) pb.onclick = () => { plPastOpen = !plPastOpen; pb.setAttribute("aria-expanded", String(plPastOpen)); $("#tp-past-list").hidden = !plPastOpen; };
    const trNew = $("#tr-new"); if (trNew) trNew.onclick = () => openTripCreator();
    main.querySelectorAll("[data-overlap]").forEach(b => b.onclick = () => openTripCreator({ city: b.dataset.overlap, friends: wishOverlap().find(x => x.c.id === b.dataset.overlap).fs.map(f => f.id) }));
    if (/#trips$/.test(location.hash)) setTimeout(() => { const el = $("#trips"); if (el) el.scrollIntoView({ block: "start" }); }, 0);
  }

  /* My schedule: the one next step, the month calendar, then the details in groups that open one at a time. */
  const plOpen = new Set();
  function viewSchedule() {
    const r = termRange(), word = isTraveller() ? "trip" : "term";
    if (!r) {
      main.innerHTML = `<div class="v2 tp">${tripsHeadHTML("schedule")}
        <section class="tp-ask"><h2>Start with your ${word} dates</h2><p>Classes, breaks and exams can come later. Only you see your schedule.</p>
        <form class="tp-ask-f" id="pl-first"><label>Starts<input type="date" id="pl-a" required></label><label>Ends<input type="date" id="pl-b" required></label><button class="btn primary" type="submit">Save dates</button></form></section></div>`;
      $("#pl-first").onsubmit = e => { e.preventDefault(); const a = $("#pl-a").value, b = $("#pl-b").value; if (!a || !b || a > b) { toast("Pick a start date before the end date."); return; } setSchedule({ start: a, end: b }); viewTrips("schedule"); };
      return;
    }
    const d = plannerData(), s = d.s, sm = d.sum;
    const months = [];
    for (let m = dayFromIso(s.start.slice(0, 8) + "01"); isoD(m) <= s.end; m = new Date(m.getFullYear(), m.getMonth() + 1, 1, 12)) months.push(isoD(m).slice(0, 7));
    if (!months.includes(plCalMonth)) plCalMonth = months.includes(d.today.slice(0, 7)) ? d.today.slice(0, 7) : d.today < s.start ? months[0] : months[months.length - 1];
    main.innerHTML = `<div class="v2 tp">${tripsHeadHTML("schedule")}
      <div class="tp-sched">
        <div class="tp-sched-main">
          ${nextStepHTML(d)}
          <section class="tp-cal" aria-labelledby="tp-cal-h" id="tp-cal">${calendarHTML(d, months)}</section>
        </div>
        ${scheduleListHTML(d)}
      </div>
    </div>`;
    bindSchedule(d, months);
  }
  // The one thing worth doing next, and why it helps. Clashes first, then classes, then holidays.
  function nextStepHTML(d) {
    const cg = clashGroups(d), sm = d.sum;
    if (cg.length) return `<section class="tp-next" aria-labelledby="tp-n-h"><h2 id="tp-n-h">${cg.length === 1 ? "One clash to sort out" : `${cg.length} clashes to sort out`}</h2>
      <p>These plans overlap with something on your schedule. Open one to move it or keep it as it is.</p>
      <ul class="tp-set">${cg.slice(0, 4).map(g => `<li><button class="tp-set-row" data-plday="${g.from}"><span><b>${esc(g.text)}</b><small>${esc(rangeText(g.from, g.to))}</small></span>${CHEV}</button></li>`).join("")}</ul></section>`;
    if (!isTraveller() && !d.s.classesKnown) return `<section class="tp-next" aria-labelledby="tp-n-h"><h2 id="tp-n-h">Add your weekly classes</h2>
      <p>Right now only weekends and public holidays count as free. With your classes, WanderQuest can find free weekdays and Fridays you can leave early, so you'll see more and longer trips.</p>
      <button class="btn primary" data-plopen="classes">Add classes</button></section>`;
    if (sm.unconfirmedHolidays) return `<section class="tp-next" aria-labelledby="tp-n-h"><h2 id="tp-n-h">Confirm ${sm.unconfirmedHolidays} public ${sm.unconfirmedHolidays === 1 ? "holiday" : "holidays"}</h2>
      <p>Some universities teach on public holidays. Tell WanderQuest which ones yours closes, so long weekends stop saying “probably”.</p>
      <button class="btn primary" data-plopen="holidays">Confirm holidays</button></section>`;
    return "";
  }
  const CHEV = '<svg class="tp-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  function calendarHTML(d, months) {
    const ym = plCalMonth, first = dayFromIso(ym + "-01"), i = months.indexOf(ym);
    const byDate = new Map(d.days.map(x => [x.date, x]));
    const band = new Map(); // date -> "free" | "maybe" | "half"
    d.windows.forEach(w => { for (let x = w.firstFree; x <= w.end; x = PL.addDays(x, 1)) band.set(x, w.sure ? "free" : "maybe"); if (w.leadDay) band.set(w.leadDay.date, "half"); });
    const cells = [], lead = (first.getDay() + 6) % 7, last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    for (let k = 0; k < lead; k++) cells.push(`<span class="cal-d cal-blank" aria-hidden="true"></span>`);
    for (let n = 1; n <= last; n++) {
      const iso = `${ym}-${String(n).padStart(2, "0")}`, x = byDate.get(iso);
      if (!x) { cells.push(`<span class="cal-d cal-out" aria-hidden="true"><span>${n}</span></span>`); continue; }
      const prev = PL.addDays(iso, -1), next = PL.addDays(iso, 1), dw = x.dow;
      const kind = x.reservedBy ? "trip" : band.get(iso) || (x.kind === "exam" || x.kind === "busy" ? "off" : x.kind === "break" ? "brk" : "");
      const same = o => { const y = byDate.get(o); if (!y) return false; return x.reservedBy ? y.reservedBy === x.reservedBy : band.has(o) && !y.reservedBy; };
      const banded = kind === "trip" || kind === "free" || kind === "maybe";
      const sCls = banded ? `${!same(prev) || dw === 1 ? " cal-s" : ""}${!same(next) || dw === 7 ? " cal-e" : ""}` : "";
      cells.push(`<button class="cal-d${kind ? " cal-" + kind : ""}${sCls}${x.past ? " cal-past" : ""}${x.today ? " cal-today" : ""}${x.conflicts.length ? " cal-clash" : ""}" data-plday="${iso}" aria-label="${esc(dayLabel(x))}"><span>${n}</span></button>`);
    }
    const mName = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    return `<div class="cal-head">
        <button class="cal-nav" data-calm="${months[i - 1] || ""}" ${i > 0 ? "" : "disabled"} aria-label="Previous month"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
        <h2 id="tp-cal-h" aria-live="polite">${esc(mName)}</h2>
        <button class="cal-nav" data-calm="${months[i + 1] || ""}" ${i < months.length - 1 ? "" : "disabled"} aria-label="Next month"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
      </div>
      <div class="cal-wd" aria-hidden="true">${["M", "T", "W", "T", "F", "S", "S"].map(x => `<span>${x}</span>`).join("")}</div>
      <div class="cal-grid">${cells.join("")}</div>
      ${monthEventsHTML(d, ym)}`;
  }
  // The month in words: what each band and mark on the calendar is. Tap one to change it.
  function monthEventsHTML(d, ym) {
    const a = ym + "-01", b = ym + "-31", inM = (x, y) => x <= b && (y || x) >= a;
    const ev = [];
    d.windows.filter(w => inM(w.start, w.end)).forEach(w => ev.push([w.start, `<button data-plwinsheet="${w.start}"><i class="ev ev-${w.sure ? "free" : "maybe"}"></i><span><b>${esc(rangeText(w.start, w.end))}</b><small>${w.sure ? "Free" : "Probably free"}: ${esc(WIN_WORD[w.kind].toLowerCase())}${winWhy(w)[0] ? `, ${esc(winWhy(w)[0])}` : ""}</small></span></button>`]));
    myTrips().filter(t => t.status !== "idea" && t.start && inM(t.start, t.end)).forEach(t => ev.push([t.start, `<button data-trip="${esc(t.id)}"><i class="ev ev-trip"></i><span><b>${esc(t.title)}</b><small>${esc(rangeText(t.start, t.end))}, ${t.status === "booked" ? "booked" : "planned"}</small></span></button>`]));
    d.s.blocks.filter(x => inM(x.from, x.to)).forEach(x => ev.push([x.from, `<button data-plblock="${esc(x.id)}"><i class="ev ev-${x.kind === "break" ? "brk" : "off"}"></i><span><b>${esc(x.label || PL.BLOCK_WORD[x.kind])}</b><small>${esc(PL.BLOCK_WORD[x.kind])}, ${esc(rangeText(x.from, x.to))}</small></span></button>`]));
    d.days.filter(x => x.holiday && !x.weekend && inM(x.date)).forEach(x => ev.push([x.date, `<button data-plday="${x.date}"><i class="ev ev-hol"></i><span><b>${esc(x.holiday.name)}</b><small>${esc(fmtDay(x.date))}, public holiday${x.holidayAnswer === "closed" ? ", university closed" : x.holidayAnswer === "classes" ? ", classes as usual" : ", not confirmed yet"}</small></span></button>`]));
    d.days.filter(x => x.conflicts.length && inM(x.date) && x.date >= d.today).forEach(x => ev.push([x.date, `<button data-plday="${x.date}"><i class="ev ev-clash"></i><span><b>Clash on ${esc(fmtDay(x.date))}</b><small>${esc(x.conflicts[0].text)}</small></span></button>`]));
    ev.sort((x, y) => x[0].localeCompare(y[0]));
    return ev.length ? `<ul class="cal-ev">${ev.map(x => `<li>${x[1]}</li>`).join("")}</ul>` : `<p class="tp-empty">Nothing special this month: ${!isTraveller() && !d.s.classesKnown ? "add your classes to see free weekdays." : "classes as usual."}</p>`;
  }
  function scheduleListHTML(d) {
    const s = d.s, wd = n => PL.WD[n].slice(0, 3);
    const blocks = s.blocks.slice().sort((a, b) => a.from.localeCompare(b.from));
    const bx = blocks.filter(b => b.kind !== "busy"), busy = blocks.filter(b => b.kind === "busy");
    const hols = d.days.filter(x => x.holiday && !x.weekend && x.date >= d.today);
    const row = (attrs, title, value) => `<li><button class="tp-set-row" ${attrs}><span><b>${title}</b>${value ? `<small>${value}</small>` : ""}</span>${CHEV}</button></li>`;
    const classText = s.classes.length ? s.classes.map(c => `${c.days.map(wd).join(", ")} ${c.start}–${c.end}${c.label ? `, ${c.label}` : ""}`) : [];
    const group = (k, title, summary, body) => `<li class="tp-grp${plOpen.has(k) ? " is-open" : ""}">
      <button class="tp-grp-h" data-plgrp="${k}" aria-expanded="${plOpen.has(k)}" aria-controls="tp-g-${k}"><span><b>${title}</b><small>${summary}</small></span><svg class="tp-grp-ch" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
      <div class="tp-grp-b" id="tp-g-${k}"${plOpen.has(k) ? "" : " hidden"}>${body}</div></li>`;
    const adds = (...ks) => `<div class="tp-set-adds">${ks.map(([k, l]) => `<button data-plnewblock="${k}">${ICON.plus} ${l}</button>`).join("")}</div>`;
    const holSummary = hols.length ? (d.sum.unconfirmedHolidays ? `${d.sum.unconfirmedHolidays} to confirm` : `${hols.length} this ${isTraveller() ? "trip" : "term"}, all set`) : "None left this term";
    return `<section class="tp-setcol" aria-labelledby="tp-s-h">
      <h2 id="tp-s-h" class="tp-set-h">Your schedule</h2>
      <ul class="tp-groups">
        ${group("term", `${isTraveller() ? "Trip" : "Semester"} details`, esc(`${rangeText(s.start, s.end)}, ${d.base ? d.base.name : ""}`),
          `<ul class="tp-set">${row('data-plopen="term"', "Dates", esc(rangeText(s.start, s.end)))}${row('data-plopen="term"', isTraveller() ? "Base city" : "University city", esc(d.base ? d.base.name : "Not set"))}</ul>`)}
        ${isTraveller() ? "" : group("classes", "Weekly classes", s.classes.length ? `${s.classes.length} ${s.classes.length === 1 ? "class time" : "class times"}` : s.classesKnown ? "No regular classes" : "Not added yet",
          `${classText.length ? `<ul class="tp-plain">${classText.map(t => `<li>${esc(t)}</li>`).join("")}</ul><p class="tp-fine">You can leave for a trip on days your classes end by ${esc(s.leaveAfter)}.</p>` : `<p class="tp-fine">${s.classesKnown ? "You said you have no regular classes." : "Add them to find free weekdays."}</p>`}
           <button class="btn line" data-plopen="classes">${s.classes.length || s.classesKnown ? "Change classes" : "Add classes"}</button>`)}
        ${group("breaks", "Breaks and exams", bx.length ? esc(bx.map(b => b.label || PL.BLOCK_WORD[b.kind]).join(", ")) : "None added",
          `${bx.length ? `<ul class="tp-set">${bx.map(b => row(`data-plblock="${esc(b.id)}"`, esc(b.label || PL.BLOCK_WORD[b.kind]), `${esc(PL.BLOCK_WORD[b.kind])}, ${esc(rangeText(b.from, b.to))}`)).join("")}</ul>` : `<p class="tp-fine">No website knows your university's breaks and exam weeks, so add them here.</p>`}
           ${adds(["break", "Break"], ["exam", "Exams"])}`)}
        ${group("busy", "Busy dates", busy.length ? `${busy.length} ${busy.length === 1 ? "date" : "dates"}` : "None added",
          `${busy.length ? `<ul class="tp-set">${busy.map(b => row(`data-plblock="${esc(b.id)}"`, esc(b.label || "Busy"), esc(rangeText(b.from, b.to)))).join("")}</ul>` : `<p class="tp-fine">Visits, appointments, anything that keeps you in town.</p>`}
           ${adds(["busy", "Busy date"])}`)}
        ${group("hols", `Public holidays${d.base ? ` in ${esc(d.base.name)}` : ""}`, holSummary,
          `${hols.length ? `<ul class="tp-plain">${hols.map(x => `<li><b>${esc(fmtDay(x.date))}</b> ${esc(x.holiday.name)}: ${x.holidayAnswer === "closed" ? "university closed" : x.holidayAnswer === "classes" ? "classes as usual" : "not confirmed"}</li>`).join("")}</ul>` : ""}
           <button class="btn line" data-plopen="holidays">${d.sum.unconfirmedHolidays ? "Confirm holidays" : "Change answers"}</button>`)}
      </ul>
      <p class="tp-fine">Only you see your schedule. It always counts for more than public holidays.</p>
    </section>`;
  }
  function bindSchedule(d, months) {
    main.querySelectorAll("[data-plday]").forEach(b => b.onclick = () => openDaySheet(b.dataset.plday));
    main.querySelectorAll("[data-plwinsheet]").forEach(b => b.onclick = () => { const w = plannerData().windows.find(x => x.start === b.dataset.plwinsheet); if (w) openWindowSheet(w); });
    main.querySelectorAll("[data-calm]").forEach(b => b.onclick = () => {
      if (!b.dataset.calm) return; plCalMonth = b.dataset.calm;
      $("#tp-cal").innerHTML = calendarHTML(plannerData(), months); bindSchedule(plannerData(), months);
      const again = main.querySelector(`.cal-nav[aria-label="${b.getAttribute("aria-label")}"]`); if (again && !again.disabled) again.focus(); else { const h = $("#tp-cal-h"); if (h) { h.tabIndex = -1; h.focus(); } }
    });
    main.querySelectorAll("[data-plgrp]").forEach(b => b.onclick = () => {
      const k = b.dataset.plgrp, open = !plOpen.has(k);
      if (open) plOpen.add(k); else plOpen.delete(k);
      b.setAttribute("aria-expanded", String(open)); b.parentElement.classList.toggle("is-open", open); $("#tp-g-" + k).hidden = !open;
    });
    main.querySelectorAll("[data-plnewblock]").forEach(b => b.onclick = () => openBlockEditor(null, b.dataset.plnewblock));
    main.querySelectorAll("[data-plblock]").forEach(b => b.onclick = () => openBlockEditor(schedule().blocks.find(x => x.id === b.dataset.plblock)));
    bindPlanOpen();
    bindTripList(main);
  }
  // The public holidays, each with "closed" or "classes": in a sheet, so the schedule page stays short.
  function openHolidaysSheet() {
    const d = plannerData(), hols = d.days.filter(x => x.holiday && !x.weekend && x.date >= d.today);
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Public holidays${d.base ? ` in ${esc(d.base.name)}` : ""}</h2>
      <p class="fhint">A public holiday isn't always a day off at university. Until you answer, it counts as “probably free”.</p>
      ${hols.length ? `<ul class="pl-list pl-hols">${hols.map(x => `<li><span><b>${esc(fmtDay(x.date))}</b> ${esc(x.holiday.name)}${x.holiday.lunar ? " <small>(set by the moon, may move by a day)</small>" : ""}</span>
        <span class="pl-seg" role="group" aria-label="Is your university closed on ${esc(fmtDay(x.date))}?">
          <button data-plhol="${x.date}" data-v="closed" aria-pressed="${x.holidayAnswer === "closed"}">Closed</button>
          <button data-plhol="${x.date}" data-v="classes" aria-pressed="${x.holidayAnswer === "classes"}">Classes</button></span></li>`).join("")}</ul>` : `<p>No more weekday holidays this ${isTraveller() ? "trip" : "term"}.</p>`}
      <p class="fhint">Holiday data: date-holidays, CC BY-SA (Settings → Photo and data credits).</p>`, body => {
      body.querySelectorAll("[data-plhol]").forEach(b => b.onclick = () => {
        const raw = Object.assign({}, (state.schedule || {}).holidays || {}), cur = raw[b.dataset.plhol];
        if (cur === b.dataset.v) delete raw[b.dataset.plhol]; else raw[b.dataset.plhol] = b.dataset.v;
        setSchedule({ holidays: raw });
        body.querySelectorAll(`[data-plhol="${b.dataset.plhol}"]`).forEach(x => x.setAttribute("aria-pressed", String(raw[b.dataset.plhol] === x.dataset.v)));
        const y = window.scrollY; afterPlannerChange(); window.scrollTo(0, y);
      });
    });
  }
  // Clashes grouped into runs: a weekend trip in exam week is one clash to fix, not three.
  function clashGroups(d) {
    const out = [];
    d.days.filter(x => x.date >= d.today && x.conflicts.length).forEach(x => {
      const t = x.conflicts[0].text, g = out[out.length - 1];
      if (g && g.text === t && PL.diffDays(g.to, x.date) === 1) g.to = x.date; else out.push({ from: x.date, to: x.date, text: t });
    });
    return out;
  }
  function firstConflictText(days, today) { const x = days.find(dd => dd.date >= today && dd.conflicts.length); return x ? `${fmtDay(x.date)}: ${x.conflicts[0].text}` : ""; }
  function dayLabel(x) {
    const st = x.reservedBy ? DAY_WORD[x.status] : x.kind === "holiday" && !x.sure ? "Public holiday, probably free" : DAY_WORD[x.kind];
    return `${fmtDay(x.date, { weekday: "long", day: "numeric", month: "long" })}: ${st}${x.why[0] ? ". " + x.why[0] : ""}${x.conflicts.length ? `. Clash: ${x.conflicts[0].text}` : ""}`;
  }

  /* ----- Sheets: a day, a window ----- */
  function openDaySheet(date) {
    const d = plannerData(), x = d.days.find(dd => dd.date === date); if (!x) return;
    const raw = (state.schedule || {}).days || {};
    const k = x.reservedBy ? x.status : x.kind;
    openSheet(`
      <p class="sheet-sub">${esc(DAY_WORD[k] || "")}${x.kind === "holiday" && !x.sure ? ", probably free" : ""}</p>
      <h2 id="sheet-title" tabindex="-1">${esc(fmtDay(date, { weekday: "long", day: "numeric", month: "long" }))}</h2>
      ${x.conflicts.length ? `<div class="pl-clashes" role="alert">${x.conflicts.map(c => `<p><b>Clash:</b> ${esc(c.text)}</p>`).join("")}</div>` : ""}
      <ul class="pl-why">${x.why.map(w => `<li>${esc(w)}</li>`).join("")}
        ${x.classes.length ? `<li>Classes: ${x.classes.map(c => `${esc(c.start)}–${esc(c.end)}${c.label ? " " + esc(c.label) : ""}`).join(", ")}</li>` : ""}
        ${x.blocks.map(b => `<li>${esc(PL.BLOCK_WORD[b.kind])}: ${esc(b.label || PL.BLOCK_WORD[b.kind])} (${esc(rangeText(b.from, b.to))})</li>`).join("")}
        ${x.holiday && !x.why.some(w => w.includes(x.holiday.name)) ? `<li>Public holiday: ${esc(x.holiday.name)}</li>` : ""}
        ${x.trips.map(t => `<li>Trip: ${esc(t.title)} (${esc(t.status === "idea" ? "idea, doesn't hold the day" : t.status)})</li>`).join("")}</ul>
      ${x.holiday && !x.weekend ? `<p class="set-h">Is your university closed on ${esc(x.holiday.name)}?</p>
        <div class="pl-seg pl-seg-big" role="group"><button data-dh="closed" aria-pressed="${x.holidayAnswer === "closed"}">Closed</button><button data-dh="classes" aria-pressed="${x.holidayAnswer === "classes"}">Classes as usual</button></div>` : ""}
      <p class="set-h">Your own mark for this day</p>
      <div class="pl-seg pl-seg-big" role="group"><button data-dm="free" aria-pressed="${raw[date] === "free"}">Free</button><button data-dm="busy" aria-pressed="${raw[date] === "busy"}">Busy</button></div>
      <p class="fhint">Your mark counts for more than classes or holidays. Tap it again to remove it.</p>
      <div class="stack" style="margin-top:14px"><button class="btn primary block" id="dy-trip">Plan a trip from this day</button></div>`, body => {
      body.querySelectorAll("[data-dh]").forEach(b => b.onclick = () => { const h = Object.assign({}, (state.schedule || {}).holidays || {}); if (h[date] === b.dataset.dh) delete h[date]; else h[date] = b.dataset.dh; setSchedule({ holidays: h }); closeSheet(); afterPlannerChange(); });
      body.querySelectorAll("[data-dm]").forEach(b => b.onclick = () => { const m = Object.assign({}, (state.schedule || {}).days || {}); if (m[date] === b.dataset.dm) delete m[date]; else m[date] = b.dataset.dm; setSchedule({ days: m }); closeSheet(); afterPlannerChange(); });
      $("#dy-trip", body).onclick = () => { closeSheet(); openTripEditor(null, { start: date, end: date }); };
    });
  }
  function openWindowSheet(w) {
    const ideas = windowIdeas(w), base = baseCity();
    openSheet(`
      <p class="sheet-sub">${esc(WIN_WORD[w.kind])} · ${w.fullDays} free ${w.fullDays === 1 ? "day" : "days"}${w.sure ? "" : " · probably"}</p>
      <h2 id="sheet-title" tabindex="-1">${esc(rangeText(w.start, w.end))}</h2>
      <p class="set-h">Why you're free</p>
      <ul class="pl-why">${w.reasons.map(r => `<li>${esc(r)}</li>`).join("")}</ul>
      ${w.sure ? "" : `<p class="fhint">This depends on a public holiday. Check that your university is closed (My schedule → Public holidays).</p>`}
      ${ideas.length ? `<p class="set-h">Ideas</p><div class="pl-ideas">${ideas.map(x => `<button class="pl-idea" data-wi="${x.c.id}">
          <span class="trip-th" style="--acc:${x.c.accent}"><img src="${esc(cityPhoto(x.c))}" alt=""></span>
          <span><b>${x.c.flag} ${esc(x.c.name)}</b><small>${x.wish ? "On your wishlist · " : ""}${x.km.toLocaleString()} km from ${esc(base.name)}, straight line</small></span></button>`).join("")}</div>
        <p class="fhint">We don't have travel times yet, so ideas are only cities within ${REACH_KM[w.kind] === Infinity ? "any distance" : REACH_KM[w.kind].toLocaleString() + " km"} for a ${esc(WIN_WORD[w.kind].toLowerCase())}. Check real journey times under How to get there.</p>` : ""}
      <div class="stack" style="margin-top:14px">
        <button class="btn primary block" id="ws-plan">Plan a trip these days</button>
        ${user ? `<button class="btn line block" id="ws-friends">Plan it with friends</button>` : ""}
      </div>`, body => {
      const pre = { start: w.leadDay ? w.leadDay.date : w.firstFree, end: w.end };
      body.querySelectorAll("[data-wi]").forEach(b => b.onclick = () => { closeSheet(); openTripEditor(null, Object.assign({ city: b.dataset.wi }, pre)); });
      $("#ws-plan", body).onclick = () => { closeSheet(); openTripEditor(null, pre); };
      const f = $("#ws-friends", body); if (f) f.onclick = () => { closeSheet(); openTripCreator(Object.assign({ city: ideas[0] ? ideas[0].c.id : "" }, pre)); };
    });
  }
  const TRIPS_HASH = /^#\/travel(\/(trips|schedule))?([?#].*)?$/;
  function afterPlannerChange() { const m = location.hash.match(/^#\/trip\/([\w-]+)/); if (TRIPS_HASH.test(location.hash)) { const y = window.scrollY; viewTrips(); window.scrollTo(0, y); } else if (m) viewTrip(m[1]); else redrawListPage(); }

  /* ----- Sheets: editing the schedule ----- */
  // Trip ids are made on the phone (so a retry can never create a second trip); the database wants a UUID.
  const tripUuid = () => crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  function openTermEditor() {
    const s = schedule(), cities = CITY_LIST.slice().sort((a, b) => a.name.localeCompare(b.name));
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Your ${isTraveller() ? "trip" : "term"} dates</h2>
      <form class="acct-form" id="te-form">
        <div class="recap-dates" style="padding:0;background:none"><label>Starts<input type="date" id="te-a" value="${esc(s.start || "")}" required></label><label>Ends<input type="date" id="te-b" value="${esc(s.end || "")}" required></label></div>
        <label class="ofield">Base city (where your university is)<select id="te-city" data-search="Base city">${cities.map(c => `<option value="${c.id}"${c.id === (s.baseCity || (state.profile || {}).city) ? " selected" : ""}>${c.flag} ${esc(c.name)}</option>`).join("")}</select></label>
        <p class="fhint" style="margin:0">Days, holidays and “today” follow this city's time zone, wherever you are.</p>
        <p class="form-err" id="te-err" role="alert"></p>
        <button class="btn primary block" type="submit">Save</button>
      </form>`, body => {
      $("#te-form", body).onsubmit = e => {
        e.preventDefault();
        const a = $("#te-a", body).value, b = $("#te-b", body).value;
        if (!a || !b || a > b) { $("#te-err", body).textContent = "Pick a start date before the end date."; return; }
        if (PL.diffDays(a, b) > 730) { $("#te-err", body).textContent = "That's more than two years. Check the dates."; return; }
        setSchedule({ start: a, end: b, baseCity: $("#te-city", body).value }); closeSheet(); afterPlannerChange(); toast("Dates saved");
      };
    });
  }
  function openClassesEditor() {
    const s = schedule(), rows = s.classes.length ? s.classes : [];
    const dayBtns = (c, i) => [1, 2, 3, 4, 5, 6, 7].map(n => `<button type="button" class="pl-dayb" data-ci="${i}" data-n="${n}" aria-pressed="${(c.days || []).includes(n)}" aria-label="${PL.WD[n]}">${PL.WD[n].slice(0, 2)}</button>`).join("");
    const rowHTML = (c, i) => `<fieldset class="pl-classrow" data-row="${i}"><legend>Class time ${i + 1}</legend>
      <div class="pl-days" role="group" aria-label="Days">${dayBtns(c, i)}</div>
      <div class="recap-dates" style="padding:0;background:none"><label>From<input type="time" data-cs="${i}" value="${esc(c.start || "09:00")}"></label><label>To<input type="time" data-ce="${i}" value="${esc(c.end || "11:00")}"></label></div>
      <label class="ofield">Name (optional, only you see it)<input type="text" maxlength="60" data-cl="${i}" value="${esc(c.label || "")}"></label>
      <button type="button" class="link-btn" data-crm="${i}">Remove this class time</button></fieldset>`;
    let list = rows.map(c => Object.assign({}, c));
    const draw = body => {
      $("#ce-rows", body).innerHTML = list.length ? list.map(rowHTML).join("") : `<p class="fhint">No class times yet.</p>`;
      body.querySelectorAll(".pl-dayb").forEach(b => b.onclick = () => { const c = list[+b.dataset.ci], n = +b.dataset.n; c.days = (c.days || []).includes(n) ? c.days.filter(x => x !== n) : [...(c.days || []), n]; b.setAttribute("aria-pressed", String(c.days.includes(n))); });
      body.querySelectorAll("[data-crm]").forEach(b => b.onclick = () => { read(body); list.splice(+b.dataset.crm, 1); draw(body); });
    };
    const read = body => list.forEach((c, i) => { const a = body.querySelector(`[data-cs="${i}"]`), z = body.querySelector(`[data-ce="${i}"]`), l = body.querySelector(`[data-cl="${i}"]`); if (a) c.start = a.value; if (z) c.end = z.value; if (l) c.label = l.value.trim(); });
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Weekly classes</h2>
      <p class="fhint">Add each regular class time. Days without classes count as free. Only you see this.</p>
      <form class="acct-form" id="ce-form">
        <div id="ce-rows"></div>
        <button type="button" class="btn line block" id="ce-add">${ICON.plus} Add a class time</button>
        <label class="ofield">I can leave for a trip after classes that end by<input type="time" id="ce-leave" value="${esc(s.leaveAfter)}"></label>
        <p class="form-err" id="ce-err" role="alert"></p>
        <button class="btn primary block" type="submit">Save classes</button>
        <button class="btn line block" type="button" id="ce-none">I have no regular classes</button>
      </form>`, body => {
      draw(body);
      $("#ce-add", body).onclick = () => { read(body); list.push({ id: uid(), days: [], start: "09:00", end: "11:00", label: "" }); draw(body); const last = body.querySelector(`[data-row="${list.length - 1}"] .pl-dayb`); if (last) last.focus(); };
      $("#ce-none", body).onclick = () => { setSchedule({ classes: [], classesKnown: true, leaveAfter: $("#ce-leave", body).value || "14:00" }); closeSheet(); afterPlannerChange(); toast("Saved: no regular classes"); };
      $("#ce-form", body).onsubmit = e => {
        e.preventDefault(); read(body);
        const bad = list.findIndex(c => !(c.days || []).length || !c.start || !c.end || c.start >= c.end);
        if (bad >= 0) { $("#ce-err", body).textContent = `Class time ${bad + 1}: pick at least one day, and an end after the start.`; return; }
        setSchedule({ classes: list.map(c => ({ id: c.id || uid(), days: c.days.slice().sort(), start: c.start, end: c.end, label: c.label || "" })), classesKnown: true, leaveAfter: $("#ce-leave", body).value || "14:00" });
        closeSheet(); afterPlannerChange(); toast("Classes saved");
      };
    });
  }
  function openBlockEditor(b, kind) {
    const k = b ? b.kind : kind, word = { break: "break", exam: "exam period", busy: "busy date" }[k];
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">${b ? "Change" : "Add"} ${esc(word)}</h2>
      <form class="acct-form" id="be-form">
        <label class="ofield">Name<input type="text" id="be-l" maxlength="60" value="${esc(b ? b.label : k === "break" ? "Spring break" : k === "exam" ? "Exams" : "")}" placeholder="${k === "busy" ? "e.g. Field trip, family visit" : ""}"></label>
        <div class="recap-dates" style="padding:0;background:none"><label>From<input type="date" id="be-a" value="${esc(b ? b.from : "")}" required></label><label>To<input type="date" id="be-b" value="${esc(b ? b.to : "")}"></label></div>
        <p class="fhint" style="margin:0">${k === "break" ? "Breaks are confirmed free time: they count for more than public holidays." : "These days count as busy. A trip planned on them shows as a clash."}</p>
        <p class="form-err" id="be-err" role="alert"></p>
        <button class="btn primary block" type="submit">Save</button>
        ${b ? `<button class="btn danger block" type="button" id="be-del">Remove</button>` : ""}
      </form>`, body => {
      $("#be-form", body).onsubmit = e => {
        e.preventDefault();
        const a = $("#be-a", body).value, z = $("#be-b", body).value || a;
        if (!a || z < a) { $("#be-err", body).textContent = "Pick a start date, and an end on or after it."; return; }
        const raw = ((state.schedule || {}).blocks || []).filter(x => !b || x.id !== b.id);
        raw.push({ id: b ? b.id : uid(), kind: k, from: a, to: z, label: $("#be-l", body).value.trim() });
        setSchedule({ blocks: raw }); closeSheet(); afterPlannerChange(); toast("Saved");
      };
      const del = $("#be-del", body);
      if (del) del.onclick = () => { setSchedule({ blocks: ((state.schedule || {}).blocks || []).filter(x => x.id !== b.id) }); closeSheet(); afterPlannerChange(); toast("Removed"); };
    });
  }

  /* ----- Trips, personal and shared, in one list ----- */
  const TRIP_CACHE = "wanderquest.trips", TRIP_OUTBOX = "wanderquest.tripOutbox";
  const readLS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } };
  // One shape for every trip the app shows. status is the person's own view: "booked" only if THEY marked it booked.
  function normTrip(t, priv, local) {
    const p = priv || {};
    const members = local ? 1 : (t.trip_members || []).length || 1;
    return { id: t.id, title: t.title, city: t.city, extra: t.extra_cities || t.extra || [], start: t.start_date || t.start || null, end: t.end_date || t.end || null,
      baseStatus: t.status || "planned", status: p.booked_at ? "booked" : (t.status || "planned"), places: t.places || [], members,
      shared: members > 1, mine: local || (user && t.created_by === user.id), local: !!local, clientKey: t.client_key || t.clientKey || null,
      note: p.note || "", ref: p.booking_ref || "", bookedAt: p.booked_at || null, bookingSource: p.booking_source || (p.booked_at ? "self" : null) };
  }
  function myTrips() {
    if (user) {
      let trips = social.trips, priv = social.tripPriv;
      if (!trips) { const c = readLS(TRIP_CACHE, null); if (c && c.uid === user.id) { trips = c.trips; priv = c.priv; } }
      return (trips || []).filter(t => CITIES[t.city]).map(t => normTrip(t, (priv || {})[t.id]));
    }
    return (state.localTrips || []).filter(t => CITIES[t.city]).map(t => normTrip(t, t.priv, true));
  }
  const tripHref = t => t.local || !t.shared ? `#/travel/trips?trip=${t.id}` : `#/trip/${t.id}`;
  // One trip: its photo, name, dates and status. Horizontal on phones, a photo card from tablets up.
  function tripRowHTML(t) {
    const c = CITIES[t.city], cities = [c, ...(t.extra || []).map(id => CITIES[id]).filter(Boolean)];
    const st = t.status === "booked" ? `${ICON.check}Booked` : t.status === "idea" ? "Idea" : "Planned";
    return `<button class="tp-trip is-${t.status}" data-trip="${esc(t.id)}"${t.status === "booked" ? ' aria-description="You marked it booked"' : ""}>
      ${photoHTML(c, "tp-trip-ph")}
      <span class="tp-trip-t"><span class="tp-st">${st}</span><b>${esc(t.title)}</b>
        <small>${t.start ? esc(rangeText(t.start, t.end)) : "No dates yet"}${cities.length > 1 ? `, ${esc(cities.map(x => x.name).join(", "))}` : ""}${t.shared ? `, with ${t.members - 1} ${t.members === 2 ? "friend" : "friends"}` : ""}</small></span>
    </button>`;
  }
  function tripSyncNote() {
    const n = readLS(TRIP_OUTBOX, []).length;
    if (user && n) return `<p class="fhint">${n} ${n === 1 ? "change" : "changes"} waiting for a connection. They'll be sent automatically.</p>`;
    if (!user && (state.localTrips || []).length) return `<p class="fhint">Your trips are on this phone only. Make a free account to keep them and plan with friends.</p>`;
    return "";
  }
  function bindTripList(root) {
    root.querySelectorAll("[data-newtrip]").forEach(b => b.onclick = () => openTripEditor(null, {}));
    root.querySelectorAll("[data-trip]").forEach(b => b.onclick = () => { const t = myTrips().find(x => x.id === b.dataset.trip); if (!t) return; if (t.shared && !t.local) go("#/trip/" + t.id); else openTripEditor(t); });
    root.querySelectorAll("[data-ttab]").forEach(b => b.onclick = () => { plTripTab = b.dataset.ttab; afterPlannerChange(); const again = $(`[data-ttab="${plTripTab}"]`); if (again) again.focus(); });
  }
  // Create or edit a trip (personal, or the status/booking side of a shared one).
  function openTripEditor(t, pre = {}) {
    const editing = !!t, cities = CITY_LIST.slice().sort((a, b) => a.name.localeCompare(b.name));
    const cur = t || { city: pre.city || "", extra: [], start: pre.start || "", end: pre.end || "", baseStatus: pre.start ? "planned" : "idea", status: pre.start ? "planned" : "idea", note: "", ref: "", bookedAt: null, title: "" };
    let extra = (cur.extra || []).slice();
    const opts = sel => `<option value="">Choose a city</option>${cities.map(c => `<option value="${c.id}"${c.id === sel ? " selected" : ""}>${c.flag} ${esc(c.name)}</option>`).join("")}`;
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">${editing ? esc(cur.title) : "New trip"}</h2>
      ${editing && t.shared ? `<p class="fhint">A trip with friends: everyone on it sees the dates and cities. Your booking, reference and note are only yours.</p>` : ""}
      <form class="acct-form" id="tr-form">
        <label class="ofield">Where to?<select id="tr-city" data-search="Where to?">${opts(cur.city)}</select></label>
        <div class="ofield"><span>More cities on this trip (up to 4)</span><div class="fchips" id="tr-extra" style="padding:0"></div>
          ${extra.length < 4 ? `<select id="tr-addcity" data-search="Add a city" aria-label="Add another city">${opts("")}</select>` : ""}</div>
        <div class="ofield"><span>Status</span><div class="pl-seg pl-seg-big" role="group" aria-label="Status">
          <button type="button" data-st="idea" aria-pressed="${cur.baseStatus === "idea"}">Idea</button><button type="button" data-st="planned" aria-pressed="${cur.baseStatus !== "idea"}">Planned</button></div>
          <span class="ohint">An idea doesn't hold any days. A planned trip reserves its dates.</span></div>
        <div class="recap-dates" style="padding:0;background:none"><label>From<input type="date" id="tr-a" value="${esc(cur.start || "")}"></label><label>To<input type="date" id="tr-b" value="${esc(cur.end || "")}"></label></div>
        <label class="pl-check"><input type="checkbox" id="tr-booked"${cur.bookedAt ? " checked" : ""}> I've booked my travel for this trip</label>
        <p class="fhint" style="margin:0">This only records what you tell us. WanderQuest doesn't book anything or check bookings.</p>
        <label class="ofield">Booking reference (optional, only you see it)<input type="text" id="tr-ref" maxlength="100" value="${esc(cur.ref || "")}" autocomplete="off"></label>
        <label class="ofield">Note (optional, only you see it)<textarea id="tr-note" maxlength="500" rows="2">${esc(cur.note || "")}</textarea></label>
        <p class="form-err" id="tr-err" role="alert"></p>
        <button class="btn primary block" type="submit">${editing ? "Save" : "Add trip"}</button>
        ${editing && !t.local && t.shared ? `<a class="btn line block" href="#/trip/${t.id}">Open the trip page</a>` : ""}
        ${editing && !t.shared && user ? `<button class="btn line block" type="button" id="tr-friends">Invite friends to this trip</button>` : ""}
        ${editing && t.mine ? `<button class="btn danger block" type="button" id="tr-del">Delete this trip</button>` : ""}
      </form>`, body => {
      let status = cur.baseStatus === "idea" ? "idea" : "planned";
      const drawExtra = () => { $("#tr-extra", body).innerHTML = extra.map(id => `<button type="button" class="fchip" data-rmx="${id}" aria-label="Remove ${esc(CITIES[id].name)}">${CITIES[id].flag} ${esc(CITIES[id].name)} ✕</button>`).join(""); body.querySelectorAll("[data-rmx]").forEach(b => b.onclick = () => { extra = extra.filter(x => x !== b.dataset.rmx); drawExtra(); }); };
      drawExtra();
      const add = $("#tr-addcity", body); if (add) add.onchange = () => { const v = add.value; if (v && extra.length < 4 && !extra.includes(v) && v !== $("#tr-city", body).value) { extra.push(v); drawExtra(); } add.value = ""; };
      body.querySelectorAll("[data-st]").forEach(b => b.onclick = () => { status = b.dataset.st; body.querySelectorAll("[data-st]").forEach(x => x.setAttribute("aria-pressed", String(x === b))); });
      $("#tr-form", body).onsubmit = async e => {
        e.preventDefault();
        const city = $("#tr-city", body).value, a = $("#tr-a", body).value || null, z = $("#tr-b", body).value || a, err = $("#tr-err", body);
        if (!city) { err.textContent = "Choose a city."; return; }
        if (a && z && z < a) { err.textContent = "The end date is before the start."; return; }
        if (status === "planned" && !a) { err.textContent = "A planned trip needs dates. Save it as an idea if you don't know them yet."; return; }
        const booked = $("#tr-booked", body).checked;
        const fields = { city, extra: extra.filter(x => x !== city), start: a, end: z, status, title: (editing && t.title && t.city === city ? t.title : `${CITIES[city].name}${a ? (PL.diffDays(a, z) <= 3 ? " weekend" : " trip") : " some time"}`).slice(0, 80) };
        const priv = { note: $("#tr-note", body).value.trim().slice(0, 500), ref: $("#tr-ref", body).value.trim().slice(0, 100), booked };
        const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
        try { if (editing) await tripUpdate(t, t.shared ? { status } : fields, priv); else await tripCreate(fields, priv); }
        finally { btn.disabled = false; }
        closeSheet(); afterPlannerChange(); toast(editing ? "Trip saved" : status === "idea" ? "Idea added" : "Trip added");
      };
      const fr = $("#tr-friends", body); if (fr) fr.onclick = () => { closeSheet(); go("#/trip/" + t.id); };
      const del = $("#tr-del", body);
      if (del) del.onclick = async () => { if (!confirm(`Delete ${t.title}?${t.shared ? " It goes for everyone on it." : ""} This can't be undone.`)) return; await tripDelete(t); closeSheet(); afterPlannerChange(); toast("Trip deleted"); };
    });
  }
  // ----- Saving: signed out -> this phone (state.localTrips); signed in -> the trips table, through a small queue that
  // survives being offline. Ids are made on the phone and creation uses a client key, so sending twice is harmless.
  function localSetPriv(lt, priv) { lt.priv = { note: priv.note || "", booking_ref: priv.ref || "", booked_at: priv.booked ? (lt.priv && lt.priv.booked_at) || new Date().toISOString() : null, booking_source: priv.booked ? "self" : null }; }
  async function tripCreate(f, priv, clientKey) {
    const id = tripUuid();
    if (!user) {
      const lt = { id, clientKey: clientKey || "local:" + id, title: f.title, city: f.city, extra: f.extra || [], start: f.start, end: f.end, status: f.status, places: [], createdAt: Date.now() };
      localSetPriv(lt, priv || {});
      state.localTrips = [...(state.localTrips || []), lt]; save(); return id;
    }
    const row = { id, created_by: user.id, title: f.title, city: f.city, extra_cities: f.extra || [], start_date: f.start, end_date: f.end, status: f.status, places: [], client_key: clientKey || "app:" + id, trip_members: [{ user_id: user.id, added_by: user.id }] };
    social.trips = [...(social.trips || []), row]; social.tripsLoaded = true;
    const ops = [{ op: "create", id, args: { p_id: id, p_client_key: row.client_key, p_title: f.title, p_city: f.city, p_start: f.start, p_end: f.end, p_status: f.status, p_extra: f.extra || [] } }];
    if (priv && (priv.note || priv.ref || priv.booked)) ops.push(privOp(id, priv));
    await queueTripOps(ops); return id;
  }
  function privOp(id, priv) {
    const old = (social.tripPriv || {})[id] || {};
    const row = { trip_id: id, user_id: user.id, note: priv.note || null, booking_ref: priv.ref || null, booked_at: priv.booked ? old.booked_at || new Date().toISOString() : null, booking_source: priv.booked ? "self" : null, updated_at: new Date().toISOString() };
    social.tripPriv = Object.assign({}, social.tripPriv, { [id]: row });
    return { op: "private", id, row, empty: !row.note && !row.booking_ref && !row.booked_at };
  }
  async function tripUpdate(t, f, priv) {
    if (t.local) {
      const lt = (state.localTrips || []).find(x => x.id === t.id); if (!lt) return;
      Object.assign(lt, f.title ? { title: f.title } : {}, f.city ? { city: f.city } : {}, f.extra ? { extra: f.extra } : {}, "start" in f ? { start: f.start, end: f.end } : {}, f.status ? { status: f.status } : {});
      if (priv) localSetPriv(lt, priv);
      state.localTrips = [...state.localTrips]; save(); return;
    }
    const fields = {};
    if (f.title) fields.title = f.title; if (f.city) fields.city = f.city; if (f.extra) fields.extra_cities = f.extra;
    if ("start" in f) { fields.start_date = f.start; fields.end_date = f.end; } if (f.status) fields.status = f.status;
    const ops = [];
    if (Object.keys(fields).length) {
      fields.updated_at = new Date().toISOString();
      const row = (social.trips || []).find(x => x.id === t.id); if (row) Object.assign(row, fields);
      ops.push({ op: "update", id: t.id, fields });
    }
    if (priv) ops.push(privOp(t.id, priv));
    await queueTripOps(ops);
  }
  async function tripDelete(t) {
    if (t.local) { state.localTrips = (state.localTrips || []).filter(x => x.id !== t.id); save(); return; }
    social.trips = (social.trips || []).filter(x => x.id !== t.id);
    await queueTripOps([{ op: "delete", id: t.id }]);
  }
  async function queueTripOps(ops) {
    writeLS(TRIP_OUTBOX, [...readLS(TRIP_OUTBOX, []), ...ops.map(o => Object.assign({ at: Date.now(), uid: user.id }, o))]);
    saveTripCache();
    await flushTripOutbox();
  }
  function saveTripCache() { if (user) writeLS(TRIP_CACHE, { uid: user.id, at: Date.now(), trips: social.trips || [], priv: social.tripPriv || {} }); }
  const isNetErr = e => !navigator.onLine || /fetch|network|timeout|load failed/i.test(String((e && (e.message || e.details)) || e || ""));
  let flushing = null;
  function flushTripOutbox() {
    if (flushing) return flushing;
    flushing = (async () => {
      if (!user || !sbc) return;
      let q = readLS(TRIP_OUTBOX, []).filter(o => o.uid === user.id);
      while (q.length) {
        const o = q[0]; let res;
        try {
          if (o.op === "create") res = await sbc.rpc("create_trip", o.args);
          else if (o.op === "update") res = await sbc.from("trips").update(o.fields).eq("id", o.id);
          else if (o.op === "private") res = o.empty ? await sbc.from("trip_private").delete().eq("trip_id", o.id).eq("user_id", user.id) : await sbc.from("trip_private").upsert(o.row, { onConflict: "trip_id,user_id" });
          else if (o.op === "delete") res = await sbc.from("trips").delete().eq("id", o.id);
        } catch (e) { res = { error: e }; }
        if (res && res.error) {
          if (isNetErr(res.error)) break;                 // keep it; try again when back online
          social.tripErrors = (social.tripErrors || 0) + 1; // refused by the database: drop it and say so
          toast(/too many/i.test(res.error.message || "") ? "That's a lot of new trips for one day. Try again tomorrow." : "A trip change couldn't be saved.");
        }
        q.shift(); writeLS(TRIP_OUTBOX, q);
      }
      saveTripCache();
    })().finally(() => { flushing = null; });
    return flushing;
  }
  window.addEventListener("online", () => { if (user) flushTripOutbox().then(() => loadTrips()); });

  // Signed-out trips move to the account after sign-in (same client keys, so nothing doubles). The weekend-plan ones
  // are matched to shared trips first, by the same strict rule as the migration.
  async function uploadLocalTrips() {
    const list = (state.localTrips || []).slice(); if (!user || !list.length) return 0;
    if (!social.tripsLoaded || social.tripsErr) await loadTrips();
    if (social.tripsErr) return 0;
    const shared = (social.trips || []).map(t => ({ id: t.id, city: t.city, extra: t.extra_cities || [], start: t.start_date, end: t.end_date, members: (t.trip_members || []).length }));
    let moved = 0;
    for (const lt of list) {
      const plans = /^wp:/.test(lt.clientKey || "") ? PL.planMigration({ [lt.start]: { cityId: lt.city, note: (lt.priv || {}).note } }, shared, id => !!CITIES[id]) : null;
      const pv = { note: (lt.priv || {}).note, ref: (lt.priv || {}).booking_ref, booked: !!(lt.priv || {}).booked_at };
      if (plans && plans.linked.length) { if (pv.note || pv.ref || pv.booked) await queueTripOps([privOp(plans.linked[0].tripId, pv)]); }
      else {
        let res;
        try { res = await sbc.rpc("create_trip", { p_id: lt.id, p_client_key: lt.clientKey || "local:" + lt.id, p_title: lt.title, p_city: lt.city, p_start: lt.start, p_end: lt.end, p_status: lt.status === "idea" ? "idea" : "planned", p_extra: lt.extra || [] }); }
        catch (e) { res = { error: e }; }
        if (res.error) { if (isNetErr(res.error)) break; continue; }
        const tid = res.data && res.data.id || lt.id;
        if (pv.note || pv.ref || pv.booked) await queueTripOps([privOp(tid, pv)]);
      }
      state.localTrips = (state.localTrips || []).filter(x => x.id !== lt.id); moved++;
    }
    save(); await loadTrips();
    if (moved) toast(`${moved} ${moved === 1 ? "trip" : "trips"} moved to your account`);
    return moved;
  }

  /* ----- Moving old weekend plans into trips (once; the old plans are kept for at least one release) ----- */
  async function migrateWeekendPlans() {
    const plans = state.weekendPlans || {};
    const done = state.migrations && state.migrations.weekendPlans && state.migrations.weekendPlans.done;
    if (done) return;
    const keys = Object.keys(plans);
    const record = report => { state.migrations = Object.assign({}, state.migrations, { weekendPlans: { done: true, at: new Date().toISOString(), seen: !keys.length, report } }); save(); };
    if (!keys.length) { record({ total: 0 }); return; }
    if (user && (!social.tripsLoaded || social.tripsErr)) { await loadTrips(); if (social.tripsErr) return; } // try again next time
    const shared = user ? (social.trips || []).map(t => ({ id: t.id, city: t.city, extra: t.extra_cities || [], start: t.start_date, end: t.end_date, members: (t.trip_members || []).length })) : [];
    const plan = PL.planMigration(plans, shared, id => !!CITIES[id]);
    // Busy weekends -> busy dates in the schedule (same id each time, so never twice).
    const blocks = ((state.schedule || {}).blocks || []).slice();
    plan.busy.forEach(b => { if (!blocks.some(x => x.id === b.id)) blocks.push(b); });
    if (plan.busy.length) setSchedule({ blocks });
    let already = 0, created = 0;
    const errorsBefore = social.tripErrors || 0;
    const have = new Set(myTrips().map(t => t.clientKey).filter(Boolean));
    for (const t of plan.trips) {
      if (have.has(t.clientKey)) { already++; continue; }
      await tripCreate({ title: `${CITIES[t.cityId].name} weekend`, city: t.cityId, extra: [], start: t.start, end: t.end, status: "planned" }, { note: t.note }, t.clientKey);
      created++;
    }
    for (const l of plan.linked) { const p = (social.tripPriv || {})[l.tripId]; if (l.note && !(p && p.note)) await queueTripOps([privOp(l.tripId, { note: l.note, ref: p && p.booking_ref, booked: !!(p && p.booked_at) })]); }
    if (user && readLS(TRIP_OUTBOX, []).some(o => o.uid === user.id)) return; // not all of it reached the server yet: retry later (keys stop doubles)
    if ((social.tripErrors || 0) > errorsBefore) { await loadTrips(); return; } // the server refused some (e.g. an older database): keep the old plans, try again later
    record({ where: user ? "account" : "phone", total: keys.length, created, already, linked: plan.linked.map(l => ({ sat: l.sat, cityId: l.cityId, tripId: l.tripId })), ambiguous: plan.ambiguous, busy: plan.busy.length, skipped: plan.skipped });
  }
  // After sign-in (and on each start while signed in): send queued changes, then move this phone's trips up, then the
  // old weekend plans. Signed out: just the weekend plans, into this phone's trip list.
  let plannerSyncing = null;
  function plannerSync() {
    if (plannerSyncing) return plannerSyncing;
    plannerSyncing = (async () => {
      try {
        if (user) { await loadTrips(); await uploadLocalTrips(); }
        await migrateWeekendPlans();
      } catch (e) { /* offline: try again next time */ }
      if (/^#\/(semester|travel)/.test(location.hash) || onPassport()) afterPlannerChange();
    })().finally(() => { plannerSyncing = null; });
    return plannerSyncing;
  }
  function migrationNoteHTML() {
    const m = state.migrations && state.migrations.weekendPlans;
    if (!m || m.seen || !m.report || !m.report.total) return "";
    const r = m.report, needs = (r.ambiguous || []).length + (r.skipped || []).length;
    return `<div class="pl-mig fcard" id="pl-mig" role="status"><p><b>Your weekend plans are now trips.</b> ${r.created + r.already} ${r.created + r.already === 1 ? "trip" : "trips"}${r.linked.length ? `, ${r.linked.length} matched to a trip with friends` : ""}${r.busy ? `, ${r.busy} busy ${r.busy === 1 ? "weekend" : "weekends"} added to your schedule` : ""}.${needs ? ` ${needs} ${needs === 1 ? "needs" : "need"} a look.` : ""}</p>
      <div class="pl-btns"><button class="btn line" id="pl-mig-more">See what moved</button><button class="btn line" id="pl-mig-ok">Got it</button></div></div>`;
  }
  function openMigrationReport() {
    const m = (state.migrations || {}).weekendPlans || {}, r = m.report || {}, nm = id => CITIES[id] ? CITIES[id].name : id;
    const tripName = id => { const t = myTrips().find(x => x.id === id); return t ? t.title : "a trip with friends"; };
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">What moved</h2>
      <p class="fhint">Moved on ${esc(m.at ? fmtDay(m.at.slice(0, 10), { day: "numeric", month: "long", year: "numeric" }) : "")}. Your old weekend plans are still kept as a backup.</p>
      <ul class="pl-why">
        <li>${r.created || 0} new ${r.created === 1 ? "trip" : "trips"} from your weekend plans${r.already ? `, ${r.already} already there` : ""}</li>
        ${(r.linked || []).map(l => `<li>${esc(fmtDay(l.sat))}: ${esc(nm(l.cityId))} matched to ${esc(tripName(l.tripId))} (your note was added to it, only you see it)</li>`).join("")}
        ${r.busy ? `<li>${r.busy} busy ${r.busy === 1 ? "weekend" : "weekends"} added to your schedule as busy dates</li>` : ""}
        ${(r.ambiguous || []).map(a => `<li><b>Check:</b> ${esc(fmtDay(a.sat))}, ${esc(nm(a.cityId))}: kept as your own trip because there's ${esc(a.why)}. Delete it if it's the same trip.</li>`).join("")}
        ${(r.skipped || []).map(s => `<li><b>Not moved:</b> ${esc(s.sat)}${s.cityId ? ` (${esc(nm(s.cityId))})` : ""}: ${esc(s.why)}. It's still in your backup.</li>`).join("")}
      </ul>`);
  }

  /* ---------- Trips with friends (supabase/social2.sql) ---------- */
  async function loadTrips() {
    if (!user || !sbc) return [];
    await flushTripOutbox(); // send changes made offline first, so the fresh copy includes them
    const { data, error } = await sbc.from("trips").select("*, trip_members(user_id, added_by)").order("start_date", { ascending: true, nullsFirst: false });
    if (error) {
      social.tripsErr = true; social.tripsLoaded = true;
      if (!social.trips) { const c = readLS(TRIP_CACHE, null); if (c && c.uid === user.id) { social.trips = c.trips; social.tripPriv = c.priv; } } // offline: last copy
      return social.trips || [];
    }
    const pr = await sbc.from("trip_private").select("*");
    social.trips = data || []; social.tripsLoaded = true; social.tripsErr = false;
    if (!pr.error) social.tripPriv = Object.fromEntries((pr.data || []).map(r => [r.trip_id, r]));
    saveTripCache();
    const known = new Set([user.id, ...social.friends.map(f => f.id)]);
    const others = [...new Set(social.trips.flatMap(t => (t.trip_members || []).map(m => m.user_id)).filter(id => !known.has(id)))];
    if (others.length) { const r = await sbc.from("profiles").select("user_id,username,display_name,color").in("user_id", others); (r.data || []).forEach(p => { social.mates = Object.assign({}, social.mates, { [p.user_id]: p }); }); }
    return social.trips;
  }
  const personOf = id => id === (user && user.id) ? Object.assign({ user_id: id, display_name: "You" }, { color: state.profile && state.profile.color })
    : ((social.friends.find(f => f.id === id) || {}).p || (social.mates || {})[id] || { user_id: id, display_name: "Someone", color: null });
  function wishOverlap() {
    const mine = new Set(state.wishCities);
    const out = {};
    social.friends.forEach(f => { const w = (social.shared[f.id] || {}).wishlist; (w && Array.isArray(w.cities) ? w.cities : []).forEach(cid => { if (mine.has(cid) && CITIES[cid]) (out[cid] = out[cid] || []).push(f); }); });
    return Object.entries(out).map(([cid, fs]) => ({ c: CITIES[cid], fs }));
  }
  // My trips (signed in): planning with friends. The trips themselves are in the lists above.
  function tripsSectionHTML() {
    const overlap = wishOverlap();
    return `
      <section class="fcard">
        <div class="fh2-row"><h2 class="fh2">Plan with friends</h2><button class="btn primary" id="tr-new">${ICON.plus} Trip with friends</button></div>
        <p class="fnone">Pick a city and dates, add friends, and plan the places together. Trips with friends show in Your trips too.</p>
        ${overlap.length ? `<p class="set-h">You both want to go</p><div class="flist">${overlap.slice(0, 6).map(({ c, fs }) => `
          <button class="frow is-link" data-overlap="${c.id}"><span class="trip-th" style="--acc:${c.accent}"><img src="${esc(cityPhoto(c))}" alt=""></span>
            <span class="frow-t"><b>${c.flag} ${esc(c.name)}</b><small>You and ${fs.map(f => esc(f.p.display_name.split(" ")[0])).join(", ")} have it on your lists. Plan it?</small></span></button>`).join("")}</div>` : ""}
      </section>`;
  }
  const tripDatesText = t => { const a = dayFromIso(t.start_date), b = t.end_date ? dayFromIso(t.end_date) : null; return b && t.end_date !== t.start_date ? `${a.toLocaleDateString(undefined, { day: "numeric", month: "short" })} – ${b.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : a.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); };
  function openTripCreator(pre = {}) {
    if (!user) { openPrivacy(); return; }
    const fr = social.friends;
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Plan a trip with friends</h2>
      <form class="acct-form" id="tc-form">
        <label class="ofield">City<select id="tc-city" data-search="Which city?"><option value="">Choose a city</option>${CITY_LIST.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => `<option value="${c.id}"${pre.city === c.id ? " selected" : ""}>${esc(c.name)}, ${esc(c.country)}</option>`).join("")}</select></label>
        <div class="recap-dates" style="padding:0;background:none"><label>From<input type="date" id="tc-a" value="${esc(pre.start || "")}"></label><label>To<input type="date" id="tc-b" value="${esc(pre.end || "")}"></label></div>
        <div class="ofield"><span>Friends to invite</span>
          ${fr.length ? `<div class="rx-list">${fr.map(f => `<button type="button" class="rx" data-tcf="${f.id}" aria-pressed="${(pre.friends || []).includes(f.id)}"><i aria-hidden="true">${ICON.check}</i><span><b>${esc(f.p.display_name)}</b><small>@${esc(f.p.username)}</small></span></button>`).join("")}</div>`
            : `<p class="fnone">Add friends on the Friends tab first. You can still make the trip and add them later.</p>`}</div>
        <p class="fineprint" style="padding:0">Everyone on the trip can see it, change the dates and add places. Nobody else can.</p>
        <p class="form-err" id="tc-err" role="alert"></p>
        <button class="btn primary block" type="submit">Make the trip</button>
      </form>`, body => {
      body.querySelectorAll("[data-tcf]").forEach(b => b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")));
      $("#tc-form", body).onsubmit = async e => {
        e.preventDefault();
        const city = $("#tc-city", body).value, a = $("#tc-a", body).value || null, b = $("#tc-b", body).value || null, err = $("#tc-err", body);
        if (!city) { err.textContent = "Choose a city."; return; }
        if (a && b && a > b) { err.textContent = "The end date is before the start."; return; }
        const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true; err.textContent = "";
        // One step on the server (trip + you as its first member), safe to retry: the same id is the same trip.
        const id = body.dataset.tripId || (body.dataset.tripId = tripUuid());
        const { data: t, error } = await sbc.rpc("create_trip", { p_id: id, p_client_key: "app:" + id, p_title: `${CITIES[city].name}${a ? " weekend" : " trip"}`.slice(0, 80), p_city: city, p_start: a, p_end: b || a, p_status: a ? "planned" : "idea", p_extra: [] });
        if (error || !t) { btn.disabled = false; err.textContent = /too many/i.test((error && error.message) || "") ? "That's a lot of new trips for one day. Try again tomorrow." : netMsg; return; }
        const invite = [...body.querySelectorAll('[data-tcf][aria-pressed="true"]')].map(x => x.dataset.tcf);
        for (const fid of invite) await sbc.from("trip_members").insert({ trip_id: t.id, user_id: fid, added_by: user.id });
        await loadTrips();
        closeSheet(); go("#/trip/" + t.id); toast("Trip made");
      };
    });
  }
  async function viewTrip(id) {
    setTab("friends");
    if (!user && !cloudChecked) { main.innerHTML = `<div class="v2 fpage"><p class="row-note" role="status">Loading…</p></div>`; await cloudReady; }
    if (!user) return go("#/friends");
    if (!social.loaded) await loadSocial();
    main.innerHTML = `<div class="v2 fpage"><p class="row-note" role="status">Loading the trip…</p></div>`;
    await loadTrips();
    if (!location.hash.startsWith("#/trip/" + id)) return;
    const t = (social.trips || []).find(x => x.id === id);
    if (!t) { main.innerHTML = `<div class="v2 fpage"><header class="fhead"><a class="fback" href="#/friends">${ICON.back} Friends</a><h1>Trip not found</h1><p>It may have been deleted, or you're no longer on it.</p></header></div>`; return; }
    const c = CITIES[t.city] || CITIES.paris, me = user.id, mine = t.created_by === me;
    const members = (t.trip_members || []).map(m => m.user_id);
    const nt = normTrip(t, (social.tripPriv || {})[t.id]), solo = members.length <= 1;
    if (solo) setTab("travel");
    const backTo = solo ? "#/travel/trips" : "#/friends", backWord = solo ? "My trips" : "Friends";
    const places = (Array.isArray(t.places) ? t.places : []).filter(pid => SPOTS[pid] && SPOTS[pid].cityId === c.id);
    const addable = social.friends.filter(f => !members.includes(f.id));
    document.title = `${t.title} · WanderQuest`;
    main.innerHTML = `
      <div class="v2" style="--acc:${c.accent}">
        <header class="hero hero-city">
          <img class="hero-img" src="${esc(bigPhoto(cityPhoto(c)))}" alt="">
          <a class="hero-back" href="${backTo}" aria-label="Back to ${backWord}">${ICON.back}</a>
          <div class="hero-text"><p class="hero-kicker">${solo ? "Your trip" : "Trip with friends"} · ${esc(c.country)}</p><h1>${esc(t.title)}</h1>
            <p class="hero-sub">${t.start_date ? esc(tripDatesText(t)) : "No dates yet"}${nt.extra.length ? ` · then ${esc(nt.extra.map(x => CITIES[x] ? CITIES[x].name : x).join(", "))}` : ""}</p></div>
        </header>
        <div class="fgrid">
          <div class="fcol">
            <section class="fcard">
              <h2 class="fh2">Status</h2>
              <p class="pl-status"><b>${nt.status === "booked" ? "You marked it booked" : nt.status === "idea" ? "Idea" : "Planned"}</b>${nt.status === "idea" ? ". Doesn't hold any days yet." : ""}</p>
              ${nt.ref || nt.note ? `<p class="fhint">${nt.ref ? `Your booking reference: ${esc(nt.ref)}. ` : ""}${nt.note ? `Your note: ${esc(nt.note)}` : ""}</p>` : ""}
              <p class="fhint">${solo ? "" : "Idea or planned is the same for everyone on the trip. "}Booked, your reference and your note are only yours. WanderQuest doesn't book or check bookings.</p>
              <button class="btn line block" id="tp-status">Change status or booking</button>
            </section>
            <section class="fcard">
              <h2 class="fh2">Dates</h2>
              <form class="recap-dates" id="tp-dates" style="padding:0;background:none"><label>From<input type="date" id="tp-a" value="${esc(t.start_date || "")}"></label><label>To<input type="date" id="tp-b" value="${esc(t.end_date || "")}"></label><button class="btn primary" type="submit">Save</button></form>
              <a class="btn line block" style="margin-top:12px" href="#/travel/${c.id}">Getting to ${esc(c.name)}</a>
            </section>
            <section class="fcard">
              <h2 class="fh2">Who's going</h2>
              ${members.map(uid2 => { const p = personOf(uid2), sh = (social.shared[uid2] || {}).about, from = uid2 === me ? homeCity() : sh && CITIES[sh.city];
                return `<div class="frow">${avatarHTML(uid2 === me ? [state.profile.first, state.profile.last].join(" ") : p.display_name, p.color)}
                  <span class="frow-t"><b>${esc(p.display_name)}${uid2 === t.created_by ? " · made the trip" : ""}</b><small>${from ? `From ${esc(from.name)}, ${kmBetween(from, c).toLocaleString()} km` : "&nbsp;"}</small></span>
                  ${mine && uid2 !== me ? `<button class="btn line" data-tprm="${uid2}" aria-label="Take ${esc(p.display_name)} off the trip">Remove</button>` : ""}</div>`; }).join("")}
              ${addable.length && members.length < 12 ? `<label class="ofield" style="margin-top:10px">Add a friend<select id="tp-add" data-search="Add a friend"><option value="">Choose a friend</option>${addable.map(f => `<option value="${f.id}">${esc(f.p.display_name)}</option>`).join("")}</select></label>` : ""}
            </section>
          </div>
          <div class="fcol">
            <section class="fcard">
              <div class="fh2-row"><h2 class="fh2">Places to see</h2><span class="fstate" id="tp-n">${places.length}</span></div>
              <p class="fhint" style="margin:0 0 10px">Anyone on the trip can add or take off places.</p>
              <div class="rx-list">${c.spots.slice().sort((a, b) => places.includes(b.id) - places.includes(a.id)).map(s => `<button class="rx" data-tpp="${s.id}" aria-pressed="${places.includes(s.id)}"><i aria-hidden="true">${ICON.check}</i><span><b>${esc(s.name)}</b><small>${esc(TYPES[s.type].one)}${state.visits[s.id] ? " · you've been" : ""}</small></span></button>`).join("")}</div>
              ${places.length ? `<button class="btn line block" style="margin-top:12px" id="tp-day">Put them in a day plan</button>` : ""}
            </section>
          </div>
        </div>
        <div class="fprof-acts">${mine ? `<button class="btn danger" id="tp-del">Delete this trip</button>` : `<button class="btn line" id="tp-leave">Leave this trip</button>`}</div>
      </div>`;
    const reload = () => viewTrip(id);
    $("#tp-status").onclick = () => openTripEditor(nt);
    $("#tp-dates").onsubmit = async e => {
      e.preventDefault();
      const a = $("#tp-a").value || null, b = $("#tp-b").value || null;
      if (a && b && a > b) { toast("The end date is before the start."); return; }
      const { error } = await sbc.from("trips").update({ start_date: a, end_date: b || a, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) toast(netMsg); else { toast("Dates saved"); reload(); }
    };
    main.querySelectorAll("[data-tpp]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      const { data: fresh } = await sbc.from("trips").select("places").eq("id", id).maybeSingle();
      let list = Array.isArray(fresh && fresh.places) ? fresh.places : [];
      list = list.includes(b.dataset.tpp) ? list.filter(x => x !== b.dataset.tpp) : [...list, b.dataset.tpp].slice(0, 60);
      const { error } = await sbc.from("trips").update({ places: list, updated_at: new Date().toISOString() }).eq("id", id);
      b.disabled = false;
      if (error) { toast(netMsg); return; }
      b.setAttribute("aria-pressed", String(list.includes(b.dataset.tpp)));
      t.places = list;
      const n = $("#tp-n"); if (n) n.textContent = list.filter(pid => SPOTS[pid] && SPOTS[pid].cityId === c.id).length;
    });
    const add = $("#tp-add");
    if (add) add.onchange = async () => {
      if (!add.value) return;
      const { error } = await sbc.from("trip_members").insert({ trip_id: id, user_id: add.value, added_by: me });
      if (error) toast(netMsg); else { toast("Added to the trip"); reload(); }
    };
    main.querySelectorAll("[data-tprm]").forEach(b => b.onclick = async () => {
      if (!confirm("Take them off this trip?")) return;
      const { error } = await sbc.from("trip_members").delete().eq("trip_id", id).eq("user_id", b.dataset.tprm);
      if (error) toast(netMsg); else reload();
    });
    const day = $("#tp-day"); if (day) day.onclick = () => openDayPlan(c, (t.places || []).filter(pid => SPOTS[pid] && SPOTS[pid].cityId === c.id).slice(0, 10));
    const del = $("#tp-del");
    if (del) del.onclick = async () => {
      if (!confirm(`Delete ${t.title} for everyone on it? This can't be undone.`)) return;
      const { error } = await sbc.from("trips").delete().eq("id", id);
      if (error) { toast(netMsg); return; }
      await loadTrips(); go(backTo); toast("Trip deleted");
    };
    const leave = $("#tp-leave");
    if (leave) leave.onclick = async () => {
      if (!confirm(`Leave ${t.title}? You won't see it any more unless someone adds you again.`)) return;
      const { error } = await sbc.from("trip_members").delete().eq("trip_id", id).eq("user_id", me);
      if (error) { toast(netMsg); return; }
      await loadTrips(); go("#/friends"); toast("You left the trip");
    };
  }

  /* ---------- Monthly recap reminder ---------- */
  function recapNudgeHTML() {
    const now = new Date();
    if (now.getDate() > 10) return "";
    const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const key = `${last.getFullYear()}-${last.getMonth() + 1}`;
    if (state.recapSeen === key) return "";
    const d = recapData(recapRange("lastmonth"));
    if (!d.places.size && !d.photos.length && !d.stops.length) return "";
    return `<a class="recap-nudge" href="#/recap/lastmonth" data-recapseen="${key}">
        <span class="recap-nudge-ic">${ICON.camera}</span>
        <span><b>Your ${esc(last.toLocaleDateString(undefined, { month: "long" }))} recap is ready</b>
        <small>${recapStats(d).filter(x => x[0]).map(([n, l]) => `${n} ${l}`).join(" · ")}</small></span></a>`;
  }


  /* ---------- On your phone: install + alerts (Dec 2026, roadmap step 3) ----------
     Alerts are kept to a minimum (owner): friend requests, being added to a trip, a trip's dates changing, and the
     monthly recap. At most 2 a day and none at night; the database decides (supabase/push.sql). Off until turned on. */
  const PHONE_KEY = "wanderquest.phone"; // this device only: { installNo, installNoAt, alertsNo }
  const phoneMem = () => { try { return JSON.parse(localStorage.getItem(PHONE_KEY)) || {}; } catch (e) { return {}; } };
  const phoneSet = o => { try { localStorage.setItem(PHONE_KEY, JSON.stringify(Object.assign(phoneMem(), o))); } catch (e) {} };
  const UA = navigator.userAgent || "";
  const isIOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(UA);
  const isStandalone = () => { try { return matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; } catch (e) { return false; } };
  const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.isSecureContext;
  const alertsPossible = () => pushSupported() && (!isIOS || isStandalone());
  let installEvt = null;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; if (onPassport() && $(".phone-card")) redrawListPage(); });
  window.addEventListener("appinstalled", () => { installEvt = null; if (onPassport()) redrawListPage(); });

  const SHARE_IC = '<svg class="ios-share" viewBox="0 0 24 24" aria-label="Share"><path d="M12 15V3M7 8l5-5 5 5M5 11v8a2 2 0 002 2h10a2 2 0 002-2v-8"/></svg>';
  function installStepsHTML() {
    if (isIOS) return `<ol class="phone-steps">
        <li>Tap ${SHARE_IC} <b>Share</b> (bottom of the screen in Safari, top right in Chrome).</li>
        <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
        <li>Open WanderQuest from your home screen.</li></ol>`;
    return `<ol class="phone-steps">
        <li>Open your browser's menu <b>⋮</b> (top right).</li>
        <li>Tap <b>Add to Home screen</b> or <b>Install app</b>.</li>
        <li>Open WanderQuest from your home screen.</li></ol>`;
  }
  // One card on the Passport at most: "Turn on alerts" once it's on the home screen, otherwise "Add to home screen".
  function phoneCardHTML() {
    const m = phoneMem();
    if (user && alertsPossible() && (isStandalone() || isAndroid) && Notification.permission === "default" && !m.alertsNo) {
      return `<section class="phone-card" aria-labelledby="pc-h">
        <span class="phone-ic">${ICON.bell}</span>
        <div><h2 id="pc-h">Turn on alerts?</h2>
          <p>Only friend requests, trips you're added to or whose dates change, and your monthly recap. Never more than 2 a day, never at night.</p>
          <div class="phone-acts"><button class="btn primary" id="pc-alerts">Turn on alerts</button><button class="btn line" data-pcno="alerts">Not now</button></div></div>
      </section>`;
    }
    if (isStandalone() || !(isIOS || isAndroid)) return "";
    const again = m.installNo === 1 && Date.now() - (m.installNoAt || 0) > 7 * 864e5;
    if (m.installNo && !again) return "";
    return `<section class="phone-card" aria-labelledby="pc-h">
        <img class="phone-app" src="icons/icon-192.png" alt="" width="56" height="56">
        <div><h2 id="pc-h">Put WanderQuest on your home screen</h2>
          <p>It opens full screen like an app, works offline, and can tell you about friend requests and trips.</p>
          ${installEvt ? "" : installStepsHTML()}
          <div class="phone-acts">${installEvt ? `<button class="btn primary" id="pc-install">Add to home screen</button>` : ""}<button class="btn line" data-pcno="install">${installEvt ? "Not now" : "Got it"}</button></div></div>
      </section>`;
  }
  function bindPhoneCard(root) {
    const no = root.querySelector("[data-pcno]");
    if (no) no.onclick = () => {
      if (no.dataset.pcno === "alerts") phoneSet({ alertsNo: Date.now() });
      else { const m = phoneMem(); phoneSet({ installNo: (m.installNo || 0) + 1, installNoAt: Date.now() }); }
      const card = no.closest(".phone-card"); if (card) card.remove();
    };
    const ins = root.querySelector("#pc-install");
    if (ins) ins.onclick = async () => {
      const e = installEvt; if (!e) return;
      installEvt = null;
      try { e.prompt(); const r = await e.userChoice; if (r && r.outcome === "dismissed") { const m = phoneMem(); phoneSet({ installNo: (m.installNo || 0) + 1, installNoAt: Date.now() }); } } catch (x) {}
      redrawListPage();
    };
    const al = root.querySelector("#pc-alerts");
    if (al) al.onclick = async () => {
      al.disabled = true; al.textContent = "Turning on…";
      const ok = await alertsTurnOn(true, true);
      if (ok) toast("Alerts are on. Change them any time in Settings.");
      redrawListPage();
    };
  }

  const b64uBytes = s => { const p = "=".repeat((4 - s.length % 4) % 4); const b = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, c => c.charCodeAt(0)); };
  async function pushSub() {
    if (!pushSupported()) return null;
    try { const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); } catch (e) { return null; }
  }
  const myZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } };
  async function pushSave(s, friends, recap) {
    const j = s.toJSON();
    const { error } = await sbc.rpc("push_subscribe", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_tz: myZone(), p_friends: friends, p_recap: recap });
    if (error) throw error;
  }
  // Asks the phone for permission (must start from a tap), subscribes, and tells the database what to send.
  async function alertsTurnOn(friends, recap) {
    try {
      const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (perm !== "granted") { toast(perm === "denied" ? "Alerts are blocked. You can allow them in your phone's settings." : "Alerts stay off"); return false; }
      const reg = await navigator.serviceWorker.ready;
      let s = await reg.pushManager.getSubscription();
      if (!s) {
        const { data: pk, error } = await sbc.rpc("push_public_key");
        if (error || !pk) throw new Error("no key yet");
        s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(pk) });
      }
      await pushSave(s, friends, recap);
      return true;
    } catch (e) { toast("Couldn't turn alerts on. Check your connection and try again."); return false; }
  }
  // Before logging out or deleting the account: this phone stops getting that account's alerts.
  async function alertsForget() {
    const s = await pushSub(); if (!s) return;
    if (user) await sbc.rpc("push_unsubscribe", { p_endpoint: s.endpoint }).then(() => {}, () => {});
    await s.unsubscribe().catch(() => {});
  }
  async function alertsCurrent() {
    const s = await pushSub();
    if (!s || !user) return null;
    const { data } = await sbc.from("push_subs").select("friends,recap,tz").eq("endpoint", s.endpoint).maybeSingle();
    return data ? { s, ...data } : null;
  }
  // After logging in: keep the phone's time zone current (quiet hours) and its push address fresh.
  async function alertsRefresh() {
    try {
      if (!user || !pushSupported() || Notification.permission !== "granted") return;
      const cur = await alertsCurrent();
      if (cur && cur.tz !== myZone()) await pushSave(cur.s, cur.friends, cur.recap);
    } catch (e) {}
  }

  async function openAlerts() {
    let inner;
    if (!pushSupported()) inner = `<p>This browser can't show alerts. On a phone, open WanderQuest in Safari (iPhone) or Chrome (Android).</p>`;
    else if (isIOS && !isStandalone()) inner = `<p>On iPhone, alerts work once WanderQuest is on your home screen:</p>${installStepsHTML()}<p class="fineprint">Then open it from the home screen and come back here.</p>`;
    else if (!user) inner = `<p>Alerts are about friends and trips, so they need an account.</p><button class="btn primary block" id="al-acct">Create a free account</button>`;
    else if (Notification.permission === "denied") inner = `<p>Alerts are blocked for WanderQuest on this ${isIOS || isAndroid ? "phone" : "browser"}.</p><p class="fineprint">${isIOS ? "To allow them: Settings › Notifications › WanderQuest." : isAndroid ? "To allow them: long-press the WanderQuest icon › App info › Notifications." : "To allow them, use the site settings next to the address bar."}</p>`;
    else inner = `<p class="lede" id="al-load">Checking…</p>`;
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Alerts</h2>
      <p class="fineprint al-promise">WanderQuest only sends what's listed here. Never more than 2 a day, and never between 9pm and 9am.</p>
      ${inner}`, async body => {
      const acct = $("#al-acct", body); if (acct) acct.onclick = () => { closeSheet(); openCreateAccount(); };
      const load = $("#al-load", body); if (!load) return;
      let cur = null; try { cur = await alertsCurrent(); } catch (e) {}
      load.outerHTML = `
        <label class="al-row"><input type="checkbox" id="al-f" ${cur && cur.friends ? "checked" : ""}><span><b>Friends and trips</b><small>A friend request, being added to a trip, or a trip's dates changing</small></span></label>
        <label class="al-row"><input type="checkbox" id="al-r" ${cur && cur.recap ? "checked" : ""}><span><b>Monthly recap</b><small>On the 1st, if you visited or added something that month</small></span></label>
        <p class="fineprint" id="al-msg" role="status"></p>`;
      const f = $("#al-f", body), r = $("#al-r", body), msg = $("#al-msg", body);
      const apply = async () => {
        f.disabled = r.disabled = true; msg.textContent = "Saving…";
        let ok = true;
        if (!f.checked && !r.checked) { await alertsForget(); }
        else {
          const s = await pushSub();
          if (s && Notification.permission === "granted") { try { await pushSave(s, f.checked, r.checked); } catch (e) { ok = false; } }
          else ok = await alertsTurnOn(f.checked, r.checked);
        }
        if (!ok) { const c = await alertsCurrent().catch(() => null); f.checked = !!(c && c.friends); r.checked = !!(c && c.recap); }
        f.disabled = r.disabled = false;
        msg.textContent = ok ? (f.checked || r.checked ? "Saved. Alerts are on for this phone." : "Alerts are off for this phone.") : "Couldn't save. Check your connection.";
      };
      f.onchange = apply; r.onchange = apply;
    });
  }
  async function alertsSummary(el) {
    if (!el) return;
    if (!user || !pushSupported() || Notification.permission !== "granted") { el.textContent = "Off"; return; }
    const c = await alertsCurrent().catch(() => null);
    el.textContent = !c ? "Off" : [c.friends && "friends and trips", c.recap && "monthly recap"].filter(Boolean).join(", ").replace(/^./, x => x.toUpperCase());
  }
  // A tapped alert opens the right page (the service worker passes the address on).
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", e => {
    const u = e.data && e.data.go;
    if (typeof u === "string" && /^#\/[\w\/-]*$/.test(u)) location.hash = u;
  });

  /* ---------- Delete my account ---------- */
  async function removeFolder(bucket) {
    for (let guard = 0; guard < 50; guard++) {
      const { data, error } = await sbc.storage.from(bucket).list(user.id, { limit: 100 });
      if (error) throw error;
      if (!data || !data.length) return;
      const { error: e2 } = await sbc.storage.from(bucket).remove(data.map(f => `${user.id}/${f.name}`));
      if (e2) throw e2;
    }
  }
  function openDeleteAccount() {
    if (!user) return;
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Delete my account</h2>
      <p class="lede">This deletes everything, for good, right away:</p>
      <ul class="del-list"><li>your journal, stamps and places</li><li>every photo saved to your account</li><li>your username, friends and everything you shared with them</li><li>trips you made with friends (trips other people made just lose you)</li></ul>
      <p class="lede">It can't be undone. If you might want your journal later, <button class="linkish" id="del-backup">save a backup file</button> first.</p>
      <label class="ofield">Type DELETE to confirm<input id="del-word" autocomplete="off" autocapitalize="characters"></label>
      <p class="form-err" id="del-err" role="alert"></p>
      <button class="btn block del-go" id="del-go" disabled>Delete my account</button>`, body => {
      const w = $("#del-word", body), go2 = $("#del-go", body);
      w.oninput = () => { go2.disabled = w.value.trim().toUpperCase() !== "DELETE"; };
      $("#del-backup", body).onclick = exportBackup;
      go2.onclick = async () => {
        go2.disabled = true; go2.textContent = "Deleting…"; $("#del-err", body).textContent = "";
        try {
          await removeFolder("shared");
          await removeFolder("photos");
          await alertsForget();
          const { error } = await sbc.rpc("delete_my_account");
          if (error) throw error;
        } catch (e) {
          go2.disabled = false; go2.textContent = "Delete my account";
          $("#del-err", body).textContent = "Couldn't finish deleting. Check your connection and try again; your account is still there.";
          return;
        }
        await sbc.auth.signOut({ scope: "local" }).catch(() => {});
        user = null;
        await wipeLocal();
        try { localStorage.removeItem(OFFLINE_KEY); localStorage.removeItem(NUDGE_KEY); } catch (e) {}
        closeSheet(); go("#/welcome");
        toast("Your account and everything in it is deleted");
      };
    });
  }

  /* ---------- Settings sheet: profile, account, backup ---------- */
  // The colour behind your initials (Passport and My city). Chosen in Settings; none = the see-through default.
  const ME_COLORS = [["Blue", "#1f5fd6"], ["Teal", "#0b7f86"], ["Purple", "#6b3fc7"], ["Fuchsia", "#b0207a"], ["Red", "#c0263b"], ["Pink", "#d6457f"], ["Navy", "#172033"]];
  const meStyle = () => { const c = state.profile && state.profile.color; return ME_COLORS.some(x => x[1] === c) ? `style="--me:${c}" data-me` : ""; };
  function colorPickerHTML() {
    const cur = (state.profile && state.profile.color) || "";
    return `<div class="me-colors" role="group" aria-label="Colour behind your initials">
      <button class="me-sw me-none" data-mecolor="" aria-pressed="${!cur}" aria-label="No colour"></button>
      ${ME_COLORS.map(([n, c]) => `<button class="me-sw" data-mecolor="${c}" style="--sw:${c}" aria-pressed="${cur === c}" aria-label="${n}"></button>`).join("")}
    </div>`;
  }

  function openSettings() {
    const p = state.profile || {};
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">${esc([p.first, p.last].filter(Boolean).join(" ") || "Settings")}</h2>
      <p class="lede">${user ? `Logged in as ${esc(user.email)}` : "Saved on this phone only"}</p>
      ${user ? `<p class="fineprint sync-line" id="sync-line" style="padding:0 0 10px">${syncText()}</p>` : ""}
      <p class="set-h">Colour behind your initials</p>
      ${colorPickerHTML()}
      <div class="set-list">
        <a class="set-row" href="#/welcome/edit"><b>Edit your setup</b><small>Name, home country, city, studying or traveling</small></a>
        <button class="set-row" id="s-priv"><b>Privacy & sharing</b><small>What friends can see. Everything starts as only you</small></button>
        <button class="set-row" id="s-alerts"><b>Alerts</b><small id="s-alerts-now">Off</small></button>
        ${isStandalone() || !(isIOS || isAndroid) ? "" : `<button class="set-row" id="s-install"><b>Add to home screen</b><small>Opens full screen like an app and works offline</small></button>`}
        ${user ? `
          <button class="set-row" id="s-pw"><b>Change password</b></button>
          <button class="set-row" id="s-out"><b>Log out</b><small>Your journal stays in your account</small></button>
          <button class="set-row set-danger" id="s-del"><b>Delete my account</b><small>Deletes your journal, photos and friends for good</small></button>`
        : `
          <button class="set-row" id="s-make"><b>Create an account</b><small>Keep your journal safe and use it on another phone</small></button>
          <a class="set-row" href="#/login"><b>Log in</b></a>`}
        <button class="set-row" id="s-credits"><b>Photo and data credits</b><small>Who took the place photos, where holidays come from</small></button>
        <button class="set-row" id="s-export"><b>Save a backup file</b><small>Your journal, photos and videos in one file</small></button>
        <label class="set-row"><b>Restore from a backup file</b><input type="file" accept="application/json,.json" id="s-import" class="visually-hidden"></label>
      </div>`, body => {
      const on = (id, fn) => { const el = $("#" + id, body); if (el) el.onclick = fn; };
      on("s-pw", openChangePassword);
      on("s-out", logOut);
      on("s-make", openCreateAccount);
      on("s-export", exportBackup);
      on("s-credits", openCredits);
      on("s-priv", openPrivacy);
      on("s-alerts", openAlerts);
      on("s-install", () => { if (installEvt) { const e = installEvt; installEvt = null; e.prompt(); closeSheet(); } else openSheet(`<h2 id="sheet-title" tabindex="-1">Add to home screen</h2>${installStepsHTML()}`); });
      alertsSummary($("#s-alerts-now", body));
      on("s-del", openDeleteAccount);
      body.querySelectorAll("[data-mecolor]").forEach(b => b.addEventListener("click", () => {
        if (!state.profile) return;
        state.profile.color = b.dataset.mecolor || undefined;
        if (!state.profile.color) delete state.profile.color;
        body.querySelectorAll("[data-mecolor]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        save(); rerender();
      }));
      $("#s-import", body).onchange = e => { if (e.target.files[0]) { closeSheet(); importBackup(e.target.files[0]); } };
    });
  }

  /* ---------------- Sheets ---------------- */
  const sheet = $("#sheet"), sheetBody = $("#sheet-body"), backdrop = $("#sheet-backdrop");
  let lastFocus = null;
  let onSheetClose = null;

  let sheetGen = 0; // a sheet opened right after another closed must not be hidden by the old one's close timer
  function openSheet(html, after) {
    sheetGen++;
    if (!sheet.classList.contains("open") || sheet.hidden) lastFocus = document.activeElement;
    sheetBody.innerHTML = html;
    sheet.hidden = false; backdrop.hidden = false; document.body.classList.add("sheet-open");
    requestAnimationFrame(() => { sheet.classList.add("open"); backdrop.classList.add("open"); });
    sheet.scrollTop = 0;
    if (after) after(sheetBody);
    hydratePhotos(sheetBody);
    setTimeout(() => sheet.querySelector(".sheet-close").focus({ preventScroll: true }), 60);
  }
  function closeSheet() {
    if (sheet.hidden) return;
    sheet.classList.remove("open"); backdrop.classList.remove("open"); document.body.classList.remove("sheet-open");
    const gen = sheetGen;
    setTimeout(() => { if (gen !== sheetGen) return; sheet.hidden = true; backdrop.hidden = true; sheetBody.innerHTML = ""; }, 280);
    if (onSheetClose) { const f = onSheetClose; onSheetClose = null; f(); }
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $(".sheet-close").onclick = closeSheet;
  backdrop.onclick = closeSheet;
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });

  function rerender() { route(); }

  function openSpot(spotId) {
    const s = SPOTS[spotId], c = CITIES[s.cityId];
    const planned = state.plan.includes(spotId);
    const v = state.visits[spotId];
    const visitLine = v
      ? `<div class="result ok"><strong>${v.verified ? "Visited · verified by your location" : "Visited"}</strong>${fmtDate(v.ts)}</div>`
      : "";
    openSheet(`
      ${s.image ? `<div class="sheet-photo-wrap"><img class="sheet-photo" src="${esc(s.image)}" alt="">${creditLine(s)}</div>` : ""}
      <h2 id="sheet-title" tabindex="-1">${esc(s.name)}</h2>
      <p class="lede">${esc(s.subtitle)} — ${esc(c.name)}</p>
      <div class="facts"><span>${esc(s.category)}</span></div>
      ${visitLine}
      ${v ? (() => {
        const mems = state.memories.filter(m => m.spotId === spotId && (m.photoId || m.videoId || m.caption)).sort((a, b) => b.ts - a.ts);
        return `${mems.length ? `<div class="spot-mems">${mems.map(m => `<button class="spot-mem${m.photoId ? "" : " is-note"}" data-mem="${m.id}" aria-label="${esc(m.videoId ? "Video" : m.photoId ? "Photo" : "Note")}: ${esc(m.caption || m.title)}">${m.photoId ? `<img data-photo="${m.photoId}" alt="">` : `<span>${esc(m.caption.slice(0, 60))}</span>`}${m.videoId ? `<i class="play">${ICON.play}</i>` : ""}</button>`).join("")}</div>` : ""}
          <p class="add-media-h">Add photos, a video or a note</p>${addMediaButtons()}`;
      })() : ""}
      <div class="stack">
        <button class="btn block visited-btn${v ? " is-on" : ""}" id="checkin" aria-pressed="${!!v}">${v ? ICON.check : '<i class="vcircle" aria-hidden="true"></i>'} Visited</button>
        ${v ? `<p class="fineprint visited-undo">Tap “Visited” again to remove this visit. Your photos and notes stay in your journal.</p>` : ""}
        <div class="btn-row">
          <button class="btn line" id="toggle-plan">${planned ? "Remove from saved" : "Save place"}</button>
          <a class="btn line" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noopener">Directions</a>
        </div>
      </div>`, body => {
      $("#toggle-plan", body).onclick = () => {
        if (planned) state.plan = state.plan.filter(x => x !== spotId);
        else state.plan.push(spotId);
        save(); rerender();
        toast(planned ? "Removed from saved places" : "Saved");
        openSpot(spotId);
      };
      $("#checkin", body).onclick = () => v ? confirmUnvisit(spotId) : markVisited(spotId);
      bindAddMedia(body, spotId);
      body.querySelectorAll("[data-mem]").forEach(b => b.onclick = () => openMemory(b.dataset.mem));
      hydratePhotos(body);
    });
  }

  /* ---------------- "Visited" ----------------
     Works like ticking a city or country: one tap marks the place visited (it counts toward the city's
     progress and stamp straight away) and offers photos, a video or a note. If the phone already lets
     this site use location, the visit is quietly verified when you're within 300 m; otherwise there's a
     "Verify with my location" button. Tapping Visited again removes the visit (memories stay). */
  function markVisited(spotId) {
    const s = SPOTS[spotId]; if (!s) return;
    if (state.visits[spotId]) return openSpot(spotId);
    const hadStamp = allStamps().has(s.cityId);
    const { mem } = recordVisit(spotId, false, null);
    if (sheet.hidden) openSheet("", () => {});
    showStampMoment(CITIES[s.cityId], s, false, mem.id, !hadStamp);
    geoPermission().then(st => { if (st === "granted") verifyVisit(spotId, false); });
  }
  // Checks the phone's location against the place; upgrades the visit to verified when close enough.
  function verifyVisit(spotId, loud) {
    const s = SPOTS[spotId], out = () => document.getElementById("verify-out");
    const say = t => { const o = out(); if (o) o.textContent = t; };
    if (!("geolocation" in navigator)) { if (loud) say("This browser can't share your location."); return; }
    if (loud) say("Finding your location…");
    navigator.geolocation.getCurrentPosition(pos => {
      const d = distanceM(pos.coords.latitude, pos.coords.longitude, s.lat, s.lng);
      const slack = Math.min(pos.coords.accuracy || 0, 100);
      notePosition({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      const v = state.visits[spotId];
      if (!v) return;
      if (d - slack <= CHECKIN_RADIUS_M) {
        v.verified = true; v.distance = Math.round(d);
        const m = state.memories.find(x => x.id === v.memoryId); if (m) m.verified = true;
        save();
        say("Verified by your location ✓");
        const b = document.getElementById("verify-btn"); if (b) b.remove();
        const st = document.getElementById("visit-status"); if (st) st.textContent = `${s.name} · verified visit`;
        if (!loud) toast(`${s.name}: verified by your location`);
        if (onPassport() || /^#\/(home|city)/.test(location.hash)) rerender();
      } else if (loud) say(`You're ${fmtDist(d)} away, so this stays a visit you added. Try again when you're there.`);
    }, err => { if (loud) say(err.code === 1 ? "Location is turned off for this site. You can allow it in your browser settings." : "Couldn't find your location. Try again outside."); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }
  function confirmUnvisit(spotId) {
    const s = SPOTS[spotId];
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Remove your visit to ${esc(s.name)}?</h2>
      <p class="lede">It won't count toward ${esc(CITIES[s.cityId].name)} any more. Photos, videos and notes stay in your journal.</p>
      <div class="stack">
        <button class="btn danger block" id="unvisit-yes">Remove visit</button>
        <button class="btn line block" id="unvisit-no">Keep it</button>
      </div>`, body => {
      $("#unvisit-no", body).onclick = () => openSpot(spotId);
      $("#unvisit-yes", body).onclick = () => {
        const v = state.visits[spotId];
        delete state.visits[spotId];
        // drop the visit's own entry only if nothing was added to it
        if (v && v.memoryId) state.memories = state.memories.filter(m => !(m.id === v.memoryId && emptyMemory(m)));
        // photos/notes at this place would still count it as visited; detach them from the place
        state.memories.forEach(m => { if (m.spotId === spotId) { m.spotId = null; m.place = m.place || s.name; } });
        save(); closeSheet(); rerender();
        toast(`${s.name} is no longer marked visited`);
      };
    });
  }

  function startCheckin(spotId) {
    const s = SPOTS[spotId];
    sheetBody.innerHTML = `
      <h2 id="sheet-title">Confirming you're at ${esc(s.name)}</h2>
      <div class="locating"><div class="spinner" aria-hidden="true"></div><p>Finding your location…</p></div>`;

    if (!("geolocation" in navigator)) return checkinResult(spotId, { error: "This browser can't share your location." });
    navigator.geolocation.getCurrentPosition(
      pos => {
        const d = distanceM(pos.coords.latitude, pos.coords.longitude, s.lat, s.lng);
        const slack = Math.min(pos.coords.accuracy || 0, 100);
        checkinResult(spotId, { distance: d, verified: d - slack <= CHECKIN_RADIUS_M });
      },
      err => checkinResult(spotId, {
        error: err.code === 1
          ? "Location is turned off for this site. To verify visits, allow location in your browser settings."
          : "Couldn't find your location. Try again outside or near a window."
      }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  }

  // Records the visit and its journal entry. A verified visit is saved the moment the location
  // check passes, so closing the sheet can never lose it; the photo and note are added afterwards.
  function recordVisit(spotId, verified, distance) {
    const s = SPOTS[spotId];
    const memoryId = uid();
    const prev = state.visits[spotId];
    const best = prev && prev.verified && !verified ? prev : null;
    state.visits[spotId] = best || { ts: Date.now(), verified, distance: distance != null ? Math.round(distance) : null, memoryId };
    const mem = { id: memoryId, ts: Date.now(), title: s.name, place: "", cityId: s.cityId, spotId, caption: "", photoId: null, verified };
    state.memories.push(mem);
    save(); rerender();
    return { mem };
  }

  function checkinResult(spotId, r) {
    const s = SPOTS[spotId];
    if (r.verified) { // saved straight away
      const hadStamp = stampedCities().has(s.cityId);
      const { mem } = recordVisit(spotId, true, r.distance);
      return showStampMoment(CITIES[s.cityId], s, true, mem.id, !hadStamp);
    }
    const banner = r.error
      ? `<div class="result far"><strong>Location not available</strong>${esc(r.error)} You can still log this visit; it just won't be verified.</div>`
      : `<div class="result far"><strong>You're ${fmtDist(r.distance)} away</strong>Get within ${CHECKIN_RADIUS_M} m to verify your visit, or log it now without your location.</div>`;
    sheetBody.innerHTML = `
      <h2 id="sheet-title" tabindex="-1">${esc(s.name)}</h2>
      ${banner}
      <div class="stack">
        <button class="btn go block" id="retry">${ICON.pin} Try location again</button>
        <button class="btn line block" id="log-anyway">Log it without my location</button>
      </div>`;
    $("#retry", sheetBody).onclick = () => startCheckin(spotId);
    $("#log-anyway", sheetBody).onclick = () => {
      const hadStamp = allStamps().has(s.cityId);
      const { mem } = recordVisit(spotId, false, r.distance);
      showStampMoment(CITIES[s.cityId], s, false, mem.id, !hadStamp);
    };
  }

  function showStampMoment(city, spot, verified, memoryId, newStamp) {
    const firstInCity = verified && newStamp;
    const seen = cityProgress(city).n;
    sheetBody.innerHTML = `
      ${verified ? `<div class="stamp-land">${stampSVG(city, true, { date: new Date().toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }).toUpperCase(), rotate: -8 })}</div>`
        : newStamp ? `<div class="stamp-land">${stampSVG(city, true, { rotate: -8 })}</div>` : ""}
      <div class="done-text">
        <h2 id="sheet-title" tabindex="-1">${verified ? (firstInCity ? `${esc(city.name)} stamp collected!` : "Visit saved") : newStamp ? `Visited! ${esc(city.name)} stamp added` : "Visited!"}</h2>
        <p id="visit-status">${esc(spot.name)}${verified ? " · verified visit" : " · visited"}</p>
        ${cityBar(city)}
        ${verified ? "" : `<button class="btn line verify-btn" id="verify-btn">${ICON.pin} Verify with my location</button>`}
        <p class="fineprint" id="verify-out" aria-live="polite"></p>
      </div>
      <div class="stack" style="margin-top:20px">
        <p class="add-media-h">Add to this visit</p>
        ${addMediaButtons()}
        <div class="btn-row">
          <button class="btn line" id="see-journal">See passport</button>
          <button class="btn line" id="done">Done</button>
        </div>
      </div>`;
    $("#done", sheetBody).onclick = closeSheet;
    $("#see-journal", sheetBody).onclick = () => { closeSheet(); go("#/journal"); };
    bindAddMedia(sheetBody, spot.id);
    const vb = $("#verify-btn", sheetBody); if (vb) vb.onclick = () => verifyVisit(spot.id, true);
    const t = $("#sheet-title", sheetBody); if (t) t.focus({ preventScroll: true });
  }

  /* ---------------- Photos, videos and notes for a visited place ----------------
     Offered right after a visit is saved and on the place's sheet once you've been. Photos are shrunk
     like every other photo; a video is kept as it is, on this phone only (accounts sync photos, not
     videos), with a still frame from it as its picture so it shows up in the journal and favourites. */
  const VIDEO_MAX_MB = 300;
  const addMediaButtons = () => `
    <div class="add-media">
      <label class="am-btn">${ICON.camera}<span>Photos</span><input type="file" accept="image/*" multiple class="visually-hidden" data-am="photos"></label>
      <label class="am-btn">${ICON.video}<span>Video</span><input type="file" accept="video/*" class="visually-hidden" data-am="video"></label>
      <button type="button" class="am-btn" data-am="note">${ICON.note}<span>Note</span></button>
    </div>`;
  function bindAddMedia(root, spotId) {
    const s = SPOTS[spotId]; if (!s) return;
    root.querySelectorAll("[data-am]").forEach(el => {
      const kind = el.dataset.am;
      if (kind === "note") { el.onclick = () => openMemoryEditor(visitMemory(spotId)); return; }
      el.addEventListener("change", async () => {
        const files = [...el.files]; el.value = "";
        if (!files.length) return;
        toast(kind === "video" ? "Saving your video…" : `Saving ${files.length} ${files.length === 1 ? "photo" : "photos"}…`);
        try {
          const added = kind === "video" ? await saveVideoMemory(files[0], spotId) : await savePlacePhotos(files, spotId);
          if (!added) return;
          save(); closeSheet(); rerender();
          toast(kind === "video" ? `Video added to ${s.name}. It's kept on this phone.` : `${added} ${added === 1 ? "photo" : "photos"} added to ${s.name}`);
        } catch (e) { toast(kind === "video" ? "Couldn't save that video on this phone." : "Couldn't save those photos."); }
      });
    });
  }
  // The journal entry of the visit: reused when it's still empty, so the first photo or note fills it.
  function visitMemory(spotId) {
    const s = SPOTS[spotId], v = state.visits[spotId];
    let m = v && v.memoryId && state.memories.find(x => x.id === v.memoryId);
    if (!m) {
      m = { id: uid(), ts: v ? v.ts : Date.now(), title: s.name, place: "", cityId: s.cityId, spotId, caption: "", photoId: null, verified: !!(v && v.verified) };
      state.memories.push(m);
      if (v) v.memoryId = m.id; else state.visits[spotId] = { ts: m.ts, verified: false, distance: null, memoryId: m.id };
      save();
    }
    return m;
  }
  const emptyMemory = m => m && !m.photoId && !m.videoId && !m.caption;
  // Photos chosen for a place belong to that place, whatever their own location says.
  async function savePlacePhotos(files, spotId) {
    const s = SPOTS[spotId]; let n = 0;
    const blank = visitMemory(spotId);
    for (const f of files.slice(0, 60)) {
      const meta = await readPhotoMeta(f);
      const near = meta.lat != null && distanceM(meta.lat, meta.lng, s.lat, s.lng) <= PHOTO_PLACE_M;
      const loc = { how: near ? "gps" : "you", spotId, cityId: s.cityId, lat: near ? meta.lat : null, lng: near ? meta.lng : null };
      const mem = await savePhotoMemory(f, meta, loc);
      if (n === 0 && emptyMemory(blank)) mergeIntoVisit(blank, mem);
      n++;
    }
    return n;
  }
  // The first photo or video takes the place of the visit's empty entry (keeping "verified").
  function mergeIntoVisit(blank, mem) {
    mem.verified = !!blank.verified;
    state.memories = state.memories.filter(x => x.id !== blank.id);
    const v = state.visits[blank.spotId];
    if (v && v.memoryId === blank.id) v.memoryId = mem.id;
  }
  // A still frame from the video (about a second in), as a JPEG, for tiles and favourites.
  function videoPoster(blob) {
    return new Promise(res => {
      const url = URL.createObjectURL(blob), v = document.createElement("video");
      let done = false;
      const finish = out => { if (done) return; done = true; URL.revokeObjectURL(url); res(out); };
      v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
      v.addEventListener("loadeddata", () => { try { v.currentTime = Math.min(1, (v.duration || 2) / 2); } catch (e) { finish(null); } });
      v.addEventListener("seeked", () => {
        try {
          const k = Math.min(1, 1600 / Math.max(v.videoWidth, v.videoHeight));
          const c = document.createElement("canvas"); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
          c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
          c.toBlob(b => finish(b), "image/jpeg", 0.85);
        } catch (e) { finish(null); }
      });
      v.addEventListener("error", () => finish(null));
      setTimeout(() => finish(null), 15000);
    });
  }
  async function saveVideoMemory(file, spotId) {
    const s = SPOTS[spotId];
    if (file.size > VIDEO_MAX_MB * 1024 * 1024) { toast(`That video is over ${VIDEO_MAX_MB} MB. Trim it on your phone first, then add it.`); return 0; }
    const id = uid(), videoId = "v_" + id + "_" + Date.now().toString(36);
    await putLocalPhoto(videoId, file); // videos stay on this phone
    let photoId = null;
    const poster = await videoPoster(file);
    if (poster) { photoId = "p_" + id + "_" + Date.now().toString(36); await putPhoto(photoId, poster); }
    const blank = visitMemory(spotId);
    const mem = { id, ts: file.lastModified || Date.now(), title: s.name, place: "", cityId: s.cityId, spotId, caption: "", photoId, videoId, verified: false, located: "you" };
    state.memories.push(mem);
    if (emptyMemory(blank)) mergeIntoVisit(blank, mem);
    return 1;
  }
  async function videoURL(id) {
    if (urlCache.has(id)) return urlCache.get(id);
    const b = await getLocalPhoto(id).catch(() => null);
    if (!b) return null;
    const u = URL.createObjectURL(b); urlCache.set(id, u); return u;
  }

  function photoFieldHTML(existingId) {
    return `
      <div class="field"><span>Photo (optional)</span>
        <label class="photo-pick${existingId ? " has-photo" : ""}" id="photo-pick">
          <span class="hint">${ICON.camera}<span>Take or choose a photo</span></span>
          <input type="file" accept="image/*" id="photo-input" aria-label="Take or choose a photo">
        </label>
      </div>`;
  }
  function bindPhotoField(root, existingId, onPick) {
    const holder = { blob: null, meta: null };
    const pick = $("#photo-pick", root), input = $("#photo-input", root);
    if (existingId) photoURL(existingId).then(u => { if (u) pick.style.backgroundImage = `url('${u}')`; });
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      try {
        holder.meta = await readPhotoMeta(f); // before shrinking, which drops the location
        holder.file = f;
        holder.blob = await shrinkPhoto(f);
        const u = URL.createObjectURL(holder.blob);
        pick.style.backgroundImage = `url('${u}')`;
        pick.classList.add("has-photo");
        if (onPick) onPick(holder);
      } catch (e) { toast("That file couldn't be opened as a photo."); }
    };
    return holder;
  }

  function openMemoryEditor(existing) {
    const m = existing || null;
    const h = homeCity();
    const sel0 = m ? (m.spotId && SPOTS[m.spotId] ? "s:" + m.spotId : m.cityId ? "c:" + m.cityId : "") : (h ? "c:" + h.id : "");
    const firstCities = [h && h.id, ...[...allStamps().keys()], ...(state.wishCities || [])].filter(Boolean);
    const whereOpts = placeOptions(sel0, "Somewhere not in the app", [...new Set(firstCities)]);
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">${m ? "Edit memory" : "Add a memory"}</h2>
      <p class="lede" style="margin-bottom:18px">A photo and a few words about a moment you want to keep.</p>
      ${photoFieldHTML(m && m.photoId)}
      <label class="field"><span>Title</span><input type="text" id="m-title" maxlength="80" placeholder="Sunset at the harbour" value="${m ? esc(m.title) : ""}"></label>
      <p class="photo-where" id="m-where" hidden></p>
      <label class="field"><span>Where was it?</span><select id="m-city" data-search="Where was it? Search a place or city">${whereOpts}</select></label>
      <label class="field"><span>Place name (optional, for places not in the app)</span><input type="text" id="m-place" maxlength="80" placeholder="Café on Rua Augusta" value="${m ? esc(m.place) : ""}"></label>
      <label class="field"><span>Note (optional)</span><textarea id="m-caption" placeholder="What do you want to remember?">${m ? esc(m.caption) : ""}</textarea></label>
      <button class="btn primary block" id="m-save">${m ? "Save changes" : "Add to journal"}</button>`, body => {
      let loc = null; // where the chosen photo was taken, if we can tell
      const photo = bindPhotoField(body, m && m.photoId, async h => {
        loc = locatePhoto(h.meta);
        if (loc.how === "none" && takenJustNow(h.meta, h.file)) { const here = await hereNow(); if (here) loc = Object.assign(locatePhoto(here), { how: "now" }); }
        if (loc.lat != null && !loc.cityId) loc.placeName = await placeName(loc.lat, loc.lng);
        const where = $("#m-where", body);
        if (loc.how === "none") { where.hidden = true; return; }
        if (m && m.spotId && loc.spotId !== m.spotId) loc.spotId = null; // a visit's photo stays with that visit
        where.hidden = false;
        where.innerHTML = `${ICON.pin}<span><b>${esc(locLabel(loc) || "Location found")}</b>${esc(howLabel(loc))}</span>`;
        if (!(m && m.spotId)) {
          if (loc.spotId) $("#m-city", body).value = "s:" + loc.spotId;
          else if (loc.cityId) $("#m-city", body).value = "c:" + loc.cityId;
          const place = $("#m-place", body), title = $("#m-title", body);
          if (!place.value && !loc.spotId && loc.placeName) place.value = loc.placeName;
          if (!title.value) title.value = loc.spotId ? SPOTS[loc.spotId].name : (loc.placeName || "").split(",")[0];
        }
      });
      // picking a place fills an empty title with its name
      $("#m-city", body).addEventListener("change", () => {
        const v = $("#m-city", body).value, t = $("#m-title", body);
        if (v.startsWith("s:") && SPOTS[v.slice(2)] && !t.value.trim()) t.value = SPOTS[v.slice(2)].name;
      });
      $("#m-save", body).onclick = async e => {
        const title = $("#m-title", body).value.trim();
        if (!title) { toast("Add a title so you can find this later."); $("#m-title", body).focus(); return; }
        e.target.disabled = true;
        const id = m ? m.id : uid();
        let photoId = m ? m.photoId : null;
        if (photo.blob) {
          const newId = "p_" + id + "_" + Date.now().toString(36);
          try {
            await putPhoto(newId, photo.blob);
            if (photoId) { deletePhoto(photoId); urlCache.delete(photoId); }
            photoId = newId;
          } catch (err) { toast("Couldn't save the photo on this device."); }
        }
        const [wk, wid] = ($("#m-city", body).value || "").split(":");
        const pickedSpot = wk === "s" && SPOTS[wid] ? wid : null;
        const pickedCity = pickedSpot ? SPOTS[pickedSpot].cityId : wk === "c" && CITIES[wid] ? wid : null;
        const rec = Object.assign({}, m || {}, {
          id, ts: m ? m.ts : (photo.meta && photo.meta.takenAt) || Date.now(), title,
          place: pickedSpot ? "" : $("#m-place", body).value.trim(),
          cityId: pickedCity,
          spotId: pickedSpot,
          caption: $("#m-caption", body).value.trim(),
          photoId, verified: m ? m.verified : false
        });
        if (photo.blob && loc && loc.how !== "none") {
          if (loc.lat != null) { rec.lat = +loc.lat.toFixed(6); rec.lng = +loc.lng.toFixed(6); }
          rec.located = loc.how;
        }
        if (rec.spotId && (rec.photoId || rec.caption) && !state.visits[rec.spotId]) state.visits[rec.spotId] = { ts: rec.ts, verified: false, distance: null, memoryId: id, fromPhoto: true };
        if (m) state.memories = state.memories.map(x => x.id === id ? rec : x);
        else state.memories.push(rec);
        save(); closeSheet(); rerender();
        toast(m ? "Changes saved" : "Added to your journal");
      };
    });
  }

  function openMemory(id) {
    const m = state.memories.find(x => x.id === id);
    if (!m) return;
    const where = [m.spotId && SPOTS[m.spotId] ? SPOTS[m.spotId].name : m.place, m.cityId && CITIES[m.cityId] ? `${CITIES[m.cityId].flag} ${CITIES[m.cityId].name}` : ""].filter(Boolean).join(" — ");
    openSheet(`
      ${m.videoId ? `<video class="memory-photo memory-video" controls playsinline preload="metadata" id="m-video" aria-label="Video from ${esc(m.title)}"></video>`
        : m.photoId ? `<img class="memory-photo" data-photo="${m.photoId}" alt="">` : ""}
      <h2 id="sheet-title" tabindex="-1">${esc(m.title)}</h2>
      <p class="lede">${esc(fmtDate(m.ts))}${where ? " — " + esc(where) : ""}</p>
      ${m.spotId ? `<div class="facts"><span>${m.verified ? "Verified visit" : "Visited"}</span></div>` : ""}
      ${m.caption ? `<p class="memory-caption">${esc(m.caption)}</p>` : '<div style="height:16px"></div>'}
      ${m.photoId ? `<button class="btn ${m.fav ? "fav-on" : "line"} block fav-btn" id="m-fav" aria-pressed="${!!m.fav}">${ICON.heart} ${m.fav ? "In your favorites" : "Add to favorites"}</button>` : ""}
      <div class="btn-row">
        <button class="btn line" id="m-edit">Edit</button>
        ${m.photoId && !m.videoId ? `<button class="btn line" id="m-share">Share photo</button>` : ""}
      </div>
      <div style="text-align:center;margin-top:14px"><button class="btn danger" id="m-delete">Delete memory</button></div>`, body => {
      $("#m-edit", body).onclick = () => openMemoryEditor(m);
      if (m.videoId) videoURL(m.videoId).then(u => {
        const vid = $("#m-video", body); if (!vid) return;
        if (u) vid.src = u; else vid.outerHTML = `<p class="fineprint">This video is on the phone it was added from.</p>`;
      });
      const fav = $("#m-fav", body);
      if (fav) fav.onclick = () => {
        m.fav = !m.fav; save();
        fav.className = `btn ${m.fav ? "fav-on" : "line"} block fav-btn`;
        fav.setAttribute("aria-pressed", String(m.fav));
        fav.innerHTML = `${ICON.heart} ${m.fav ? "In your favorites" : "Add to favorites"}`;
        toast(m.fav ? "Added to your favorites" : "Removed from favorites");
        rerender();
      };
      const share = $("#m-share", body);
      if (share) share.onclick = () => sharePhoto(m);
      $("#m-delete", body).onclick = async () => {
        if (!confirm(`Delete “${m.title}”? This can't be undone.`)) return;
        state.memories = state.memories.filter(x => x.id !== m.id);
        if (m.spotId && state.visits[m.spotId] && state.visits[m.spotId].memoryId === m.id) {
          const other = state.memories.filter(x => x.spotId === m.spotId).sort((a, b) => b.ts - a.ts)[0];
          if (other) state.visits[m.spotId].memoryId = other.id;
          else delete state.visits[m.spotId];
        }
        if (m.photoId) { await deletePhoto(m.photoId); urlCache.delete(m.photoId); }
        if (m.videoId) { await deleteLocalPhoto(m.videoId).catch(() => {}); urlCache.delete(m.videoId); }
        save(); closeSheet(); rerender();
        toast("Memory deleted");
      };
    });
  }

  async function sharePhoto(m) {
    try {
      const blob = await getPhoto(m.photoId);
      const file = new File([blob], (m.title || "memory").replace(/[^\w\- ]+/g, "") + ".jpg", { type: "image/jpeg" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: m.title, text: m.caption || m.title });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(file); a.download = file.name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    } catch (e) { if (e && e.name !== "AbortError") toast("Couldn't share this photo."); }
  }

  /* ---------------- Photo locations ----------------
     Phones store where and when a photo was taken in its EXIF data. We read that before the photo is
     shrunk (shrinking drops it). Not every photo has it: iPhone only passes the location on when
     "Options → Location" is on in the photo picker, Android's picker often removes it, and a photo
     taken with the camera from a web page has none. So we fall back to the time the photo was taken
     (matched against your "I'm here" visits), then to where you are now for a photo taken just now,
     and otherwise ask. */
  const PHOTO_PLACE_M = 300, PHOTO_CITY_M = 40000, PHOTO_VISIT_GAP_MS = 3 * 3600 * 1000;

  async function readPhotoMeta(file) {
    const out = { lat: null, lng: null, takenAt: null };
    try {
      const v = new DataView(await file.slice(0, 512 * 1024).arrayBuffer());
      if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return out;
      let off = 2;
      while (off + 10 < v.byteLength) {
        const marker = v.getUint16(off), len = v.getUint16(off + 2);
        if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) break;
        if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) { parseExif(v, off + 10, out); break; }
        off += 2 + len;
      }
    } catch (e) { /* unreadable: treat as no data */ }
    return out;
  }
  function parseExif(v, t, out) {
    const le = v.getUint16(t) === 0x4949;
    const u16 = o => v.getUint16(o, le), u32 = o => v.getUint32(o, le);
    const ifd = at => {
      const tags = {}, n = u16(at);
      for (let i = 0; i < n; i++) {
        const e = at + 2 + i * 12, type = u16(e + 2), count = u32(e + 4);
        const size = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] || 1) * count;
        tags[u16(e)] = { type, count, at: size > 4 ? t + u32(e + 8) : e + 8 };
      }
      return tags;
    };
    const ascii = tg => { let s = ""; for (let i = 0; i < tg.count && tg.at + i < v.byteLength; i++) { const ch = v.getUint8(tg.at + i); if (!ch) break; s += String.fromCharCode(ch); } return s; };
    const rationals = tg => Array.from({ length: tg.count }, (_, i) => { const d = u32(tg.at + i * 8 + 4); return d ? u32(tg.at + i * 8) / d : 0; });
    const root = ifd(t + u32(t + 4));
    if (root[0x8825]) {
      const g = ifd(t + u32(root[0x8825].at));
      if (g[2] && g[4]) {
        const dms = a => a[0] + (a[1] || 0) / 60 + (a[2] || 0) / 3600;
        let lat = dms(rationals(g[2])), lng = dms(rationals(g[4]));
        if (g[1] && ascii(g[1]) === "S") lat = -lat;
        if (g[3] && ascii(g[3]) === "W") lng = -lng;
        if (isFinite(lat) && isFinite(lng) && (lat || lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) { out.lat = lat; out.lng = lng; }
      }
    }
    if (root[0x8769]) {
      const x = ifd(t + u32(root[0x8769].at));
      const dt = x[0x9003] ? ascii(x[0x9003]) : root[0x0132] ? ascii(root[0x0132]) : "";
      const m = dt.match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
      if (m) {
        const off = x[0x9011] ? ascii(x[0x9011]) : ""; // e.g. "+01:00"
        const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${/^[+-]\d\d:\d\d$/.test(off) ? off : ""}`;
        const ts = Date.parse(iso); // no offset stored: read as this phone's local time
        if (isFinite(ts) && ts > 946684800000 && ts < Date.now() + 86400000) out.takenAt = ts;
      }
    }
  }

  // Where was this photo? → { how, spotId?, cityId?, lat?, lng?, label }
  function locatePhoto(meta) {
    if (meta.lat != null) {
      let best = null;
      for (const s of Object.values(SPOTS)) {
        const d = distanceM(meta.lat, meta.lng, s.lat, s.lng);
        if (d <= PHOTO_PLACE_M && (!best || d < best.d)) best = { s, d };
      }
      if (best) return { how: "gps", spotId: best.s.id, cityId: best.s.cityId, lat: meta.lat, lng: meta.lng };
      let city = null;
      for (const c of Object.values(CITIES)) {
        const d = distanceM(meta.lat, meta.lng, c.lat, c.lng);
        if (d <= PHOTO_CITY_M && (!city || d < city.d)) city = { c, d };
      }
      return city ? { how: "gps", cityId: city.c.id, lat: meta.lat, lng: meta.lng } : { how: "gps", lat: meta.lat, lng: meta.lng };
    }
    if (meta.takenAt) {
      let best = null;
      for (const [id, v] of Object.entries(state.visits)) {
        if (!SPOTS[id] || !v || !v.ts) continue;
        const gap = Math.abs(v.ts - meta.takenAt);
        if (gap <= PHOTO_VISIT_GAP_MS && (!best || gap < best.gap)) best = { id, gap, ts: v.ts };
      }
      if (best) return { how: "time", spotId: best.id, cityId: SPOTS[best.id].cityId, visitTs: best.ts };
    }
    return { how: "none" };
  }
  const takenJustNow = (meta, file) => {
    const t = meta.takenAt || (file && file.lastModified) || 0;
    return t && Math.abs(Date.now() - t) < 15 * 60 * 1000;
  };
  function hereNow() {
    return new Promise(res => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
    });
  }
  // A readable name for a spot that isn't in the app (OpenStreetMap via Photon). Real data or nothing.
  const placeNameCache = new Map();
  async function placeName(lat, lng) {
    const key = lat.toFixed(3) + "," + lng.toFixed(3);
    if (placeNameCache.has(key)) return placeNameCache.get(key);
    let name = "";
    try {
      const r = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&limit=1&lang=en`);
      const p = ((await r.json()).features || [])[0];
      if (p) {
        const pr = p.properties || {};
        const town = pr.city || pr.town || pr.village || pr.county || "";
        const first = pr.name && pr.name !== town ? pr.name : "";
        name = [first, town, pr.country].filter(Boolean).slice(0, 3).join(", ");
      }
    } catch (e) { name = ""; }
    placeNameCache.set(key, name);
    return name;
  }
  const coordName = (lat, lng) => `Near ${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lng).toFixed(3)}° ${lng >= 0 ? "E" : "W"}`;
  const locLabel = loc => loc.spotId ? `${SPOTS[loc.spotId].name}, ${CITIES[loc.spotId && SPOTS[loc.spotId].cityId].name}`
    : loc.cityId ? `Around ${CITIES[loc.cityId].name}` : loc.placeName || (loc.lat != null ? coordName(loc.lat, loc.lng) : "");
  const howLabel = loc => ({
    gps: "From the photo's location",
    time: loc.visitTs ? `Taken during your visit (${new Date(loc.visitTs).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })})` : "Taken during your visit",
    now: "Where you are now",
    you: "You chose this",
    ai: "Placed by you",
    none: "No location in this photo"
  }[loc.how] || "");

  // Save one photo as a journal entry attached to its place. A photo at a place you haven't
  // logged yet also logs that visit.
  async function savePhotoMemory(file, meta, loc, caption = "") {
    const blob = await shrinkPhoto(file);
    const id = uid(), photoId = "p_" + id + "_" + Date.now().toString(36);
    await putPhoto(photoId, blob);
    const spot = loc.spotId && SPOTS[loc.spotId];
    const ts = meta.takenAt || file.lastModified || Date.now();
    if (!spot && !loc.cityId && loc.lat != null && !loc.placeName) loc = Object.assign({}, loc, { placeName: coordName(loc.lat, loc.lng) });
    const mem = {
      id, ts, title: spot ? spot.name : loc.cityId ? CITIES[loc.cityId].name : /^Near /.test(loc.placeName || "") ? loc.placeName : (loc.placeName || "Photo").split(",")[0],
      place: spot ? "" : (loc.placeName || ""), cityId: loc.cityId || (spot && spot.cityId) || null, spotId: spot ? spot.id : null,
      caption, photoId, verified: false, lat: loc.lat != null ? +loc.lat.toFixed(6) : null, lng: loc.lng != null ? +loc.lng.toFixed(6) : null,
      located: loc.how
    };
    state.memories.push(mem);
    if (spot && !state.visits[spot.id]) state.visits[spot.id] = { ts, verified: false, distance: null, memoryId: id, fromPhoto: true };
    return mem;
  }

  /* "Add photos": choose many photos at once (or drop them on a computer), see them grouped by day,
     set a place for a whole day in one go, tap a photo to change just that one, save them all. */
  function openAddPhotos() {
    openSheet(`<div class="rp-start" id="rp-start">
      <h2 id="sheet-title" tabindex="-1">Add photos</h2>
      <p class="lede">Choose as many as you like at once. Photos are placed where they were taken when they carry a location, and you can set a place for a whole day in one tap.</p>
      <label class="btn primary block photo-many" id="many-label">${ICON.camera} Choose photos
        <input type="file" accept="image/*" multiple id="many-input" class="visually-hidden">
      </label>
      <p class="rp-drop">On a computer, you can also drop photos here.</p>
      <div class="tipbox"><b>On iPhone:</b> in the photo picker, tap <b>Options</b> and turn on <b>Location</b> so your photos keep where they were taken.</div></div>`, body => {
      $("#many-input", body).onchange = e => { const files = [...e.target.files]; if (files.length) reviewPhotos(files); };
      // drag and drop (computers)
      const zone = $("#rp-start", body);
      const over = e => { e.preventDefault(); zone.classList.add("is-drop"); };
      zone.addEventListener("dragover", over); zone.addEventListener("dragenter", over);
      zone.addEventListener("dragleave", e => { if (!zone.contains(e.relatedTarget)) zone.classList.remove("is-drop"); });
      zone.addEventListener("drop", e => {
        e.preventDefault(); zone.classList.remove("is-drop");
        const files = [...(e.dataTransfer && e.dataTransfer.files || [])].filter(f => /^image\//.test(f.type));
        if (files.length) reviewPhotos(files);
      });
    });
  }

  const PHOTO_BATCH_MAX = 200;
  async function reviewPhotos(files) {
    const tooMany = files.length > PHOTO_BATCH_MAX;
    files = files.slice(0, PHOTO_BATCH_MAX);
    sheetBody.innerHTML = `<h2 id="sheet-title" tabindex="-1">Reading your photos…</h2><p class="lede" id="rp-prog">0 of ${files.length}</p><div class="rp-bar"><i id="rp-bar" style="width:0"></i></div>`;
    const rows = [];
    for (const f of files) {
      const meta = await readPhotoMeta(f);
      const loc = locatePhoto(meta);
      rows.push({ f, meta, loc, own: loc.how === "gps" || loc.how === "time", url: URL.createObjectURL(f) });
      const pr = $("#rp-prog", sheetBody); if (pr) pr.textContent = `${rows.length} of ${files.length}`;
      const bar = $("#rp-bar", sheetBody); if (bar) bar.style.width = (rows.length / files.length * 100) + "%";
    }
    // a photo taken in the last few minutes with no location: use where the phone is now (one prompt)
    if (rows.some(r => r.loc.how === "none" && takenJustNow(r.meta, r.f))) {
      const pr = $("#rp-prog", sheetBody); if (pr) pr.textContent = "Finding where you are now…";
      const here = await hereNow();
      if (here) rows.forEach(r => { if (r.loc.how === "none" && takenJustNow(r.meta, r.f)) r.loc = Object.assign(locatePhoto(here), { how: "now" }); });
    }
    // names for spots outside the app's cities
    for (const r of rows) if (r.loc.lat != null && !r.loc.cityId) r.loc.placeName = await placeName(r.loc.lat, r.loc.lng);
    const when = r => r.meta.takenAt || r.f.lastModified || 0;
    rows.sort((a, b) => when(a) - when(b));

    const cityIds = [...new Set(rows.map(r => r.loc.cityId).filter(Boolean).concat(homeCity() ? [homeCity().id] : []))];
    const choices = (loc, forGroup) => {
      const sel = !loc ? "" : loc.spotId ? "s:" + loc.spotId : loc.cityId ? "c:" + loc.cityId : (loc.placeName || loc.lat != null) ? "k:" : "";
      const opt = (v, label) => `<option value="${v}"${v === sel ? " selected" : ""}>${esc(label)}</option>`;
      return (sel === "" ? `<option value="" selected>Where was this? Choose…</option>` : "")
        + (!forGroup && loc && (loc.placeName || loc.lat != null) && !loc.cityId ? opt("k:", loc.placeName || "Where the photo was taken") : "")
        // cities from these photos and your home first, then every other city: all places can be searched
        + cityIds.concat(Object.values(CITIES).filter(c => !cityIds.includes(c.id)).sort((a, b) => a.name.localeCompare(b.name)).map(c => c.id))
          .map(cid => `<optgroup label="${esc(CITIES[cid].name)}, ${esc(CITIES[cid].country)}">${opt("c:" + cid, "Around " + CITIES[cid].name)}${CITIES[cid].spots.map(s => opt("s:" + s.id, s.name)).join("")}</optgroup>`).join("")
        + (forGroup ? "" : opt("x:", "Somewhere else"));
    };
    const applyVal = (r, v) => {
      const [kind, id] = v.split(":");
      const keep = { lat: r.loc.lat, lng: r.loc.lng, placeName: r.loc.placeName };
      r.loc = kind === "s" ? Object.assign(keep, { how: "you", spotId: id, cityId: SPOTS[id].cityId })
        : kind === "c" ? Object.assign(keep, { how: "you", cityId: id })
        : kind === "k" ? Object.assign(keep, { how: "gps" })
        : kind === "x" ? Object.assign(keep, { how: "you", placeName: keep.placeName || "" })
        : { how: "none" };
    };
    const short = loc => loc.spotId ? SPOTS[loc.spotId].name : loc.cityId ? `Around ${CITIES[loc.cityId].name}` : loc.placeName ? loc.placeName.split(",")[0] : loc.lat != null ? "Near where it was taken" : "";
    const needs = r => r.loc.how === "none";

    // Group by day (the day each photo was taken)
    const dayKey = ts => { const d = new Date(ts); return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate(); };
    const days = [];
    rows.forEach((r, i) => { r.i = i; const k = dayKey(when(r)); let g = days[days.length - 1]; if (!g || g.key !== k) { g = { key: k, ts: when(r), rows: [] }; days.push(g); } g.rows.push(r); });
    const dayName = ts => new Date(ts).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    // Photos without a location go where your other photos from that same day were (most of them), marked as a
    // guess so you can check. A day with no located photos at all still needs you to choose.
    let guessed = 0;
    days.forEach(g => {
      const count = {};
      g.rows.forEach(r => { if (r.loc.cityId && r.loc.how !== "none") count[r.loc.cityId] = (count[r.loc.cityId] || 0) + 1; });
      const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
      if (!top) return;
      g.rows.filter(needs).forEach(r => { applyVal(r, "c:" + top[0]); r.loc.how = "day"; r.guess = true; guessed++; });
    });
    const beforeStamps = new Set(allStamps().keys());
    const tile = r => `<button type="button" class="rp-tile${needs(r) ? " needs" : ""}${r.guess ? " guess" : ""}" data-row="${r.i}" aria-label="Photo ${r.i + 1}: ${esc(locLabel(r.loc) || "needs a place")}. Change place">
        <img src="${r.url}" alt="" loading="lazy">${r.own ? `<i class="rp-pin" title="From the photo">${ICON.pin}</i>` : ""}${r.guess ? `<i class="rp-guess" title="Guessed from the day">?</i>` : ""}
        <span class="rp-cap">${esc(short(r.loc) || "Choose a place")}</span></button>`;
    const dayInfo = g => { const n = g.rows.filter(needs).length; return `${g.rows.length} ${g.rows.length === 1 ? "photo" : "photos"}${n ? ` · ${n} without a place` : ""}`; };
    const summary = () => {
      const n = rows.filter(needs).length;
      return n ? `${rows.length - n} placed automatically. ${n} still need a place: set one for a whole day below, or tap a photo.` : "Every photo has a place. Tap any photo to change it.";
    };
    const showGrid = () => {
    sheetBody.innerHTML = `
      <h2 id="sheet-title" tabindex="-1">${rows.length} ${rows.length === 1 ? "photo" : "photos"}</h2>
      <p class="lede" id="rp-sum">${summary()}${tooMany ? ` (The first ${PHOTO_BATCH_MAX}; add the rest after.)` : ""}</p>
      ${days.length > 1 && rows.some(needs) ? `<div class="rp-all"><label for="rp-allsel">All photos without a place</label>
        <select id="rp-allsel" data-search="Where were these photos taken?">${choices(null, true).replace("Where was this? Choose…", "Put them all at…")}</select></div>` : ""}
      ${days.map((g, gi) => `
        <section class="rp-day" data-day="${gi}">
          <div class="rp-day-h"><b>${esc(dayName(g.ts))}</b><span class="rp-day-n">${dayInfo(g)}</span></div>
          <select data-daysel="${gi}" aria-label="Place for the photos from ${esc(dayName(g.ts))}" data-search="Where were this day's photos taken?">${choices(null, true).replace("Where was this? Choose…", g.rows.length === 1 ? "Set the place…" : `Set the place for these ${g.rows.length}…`)}</select>
          <p class="rp-note" aria-live="polite"></p>
          <div class="rp-grid">${g.rows.map(tile).join("")}</div>
        </section>`).join("")}
      <div class="rp-foot"><button class="btn primary block" id="rp-save">Add ${rows.length} ${rows.length === 1 ? "photo" : "photos"} to your journal</button></div>
      <select id="rp-one" data-enhanced="1" hidden></select>`;

    const redraw = () => {
      sheetBody.querySelectorAll(".rp-tile").forEach(t => { const r = rows[+t.dataset.row]; t.outerHTML = tile(r); });
      days.forEach((g, gi) => { const n = sheetBody.querySelector(`[data-day="${gi}"] .rp-day-n`); if (n) n.textContent = dayInfo(g); });
      $("#rp-sum", sheetBody).textContent = summary();
    };
    // a whole day (or every photo) at once: photos that know their place from their own location keep it
    const applyMany = (list, v, note) => {
      let n = 0, kept = 0;
      list.forEach(r => { if (r.own) { kept++; return; } applyVal(r, v); n++; });
      if (v.startsWith("c:") && !cityIds.includes(v.slice(2))) cityIds.push(v.slice(2));
      if (v.startsWith("s:")) { const c = SPOTS[v.slice(2)].cityId; if (!cityIds.includes(c)) cityIds.push(c); }
      redraw();
      if (note) note.textContent = n ? `Set for ${n} ${n === 1 ? "photo" : "photos"}${kept ? `. ${kept} kept the place from their own location` : ""}.` : "These photos already have a place from their own location. Tap one to change it.";
    };
    sheetBody.querySelectorAll("select[data-daysel]").forEach(sel => sel.onchange = () => {
      if (!sel.value) return;
      applyMany(days[+sel.dataset.daysel].rows, sel.value, sel.closest(".rp-day").querySelector(".rp-note"));
    });
    const allSel = $("#rp-allsel", sheetBody);
    if (allSel) allSel.onchange = () => { if (allSel.value) { const v = allSel.value; applyMany(rows.filter(needs), v, null); sheetBody.querySelectorAll("select[data-daysel]").forEach(s => s.value = ""); } };
    // one photo: tap it, pick from the searchable list
    const one = $("#rp-one", sheetBody);
    sheetBody.querySelectorAll(".rp-grid").forEach(grid => grid.addEventListener("click", e => {
      const t = e.target.closest(".rp-tile"); if (!t) return;
      const r = rows[+t.dataset.row];
      one.innerHTML = choices(r.loc); one.dataset.search = "Where was this photo taken?";
      one.onchange = () => { applyVal(r, one.value); if (r.loc.cityId && !cityIds.includes(r.loc.cityId)) cityIds.push(r.loc.cityId); r.own = false; redraw(); const nt = sheetBody.querySelector(`.rp-tile[data-row="${r.i}"]`); if (nt) nt.focus(); };
      openPicker(one, t);
    }));
    $("#rp-save", sheetBody).onclick = e => saveAll(e.target);
    };
    // Save every photo (three at a time), then show what was added.
    const saveAll = async btn => {
      btn.disabled = true;
      let saved = 0, done = 0;
      const queue = rows.slice();
      const work = async () => {
        while (queue.length) {
          const r = queue.shift();
          try { await savePhotoMemory(r.f, r.meta, r.loc); saved++; } catch (err) { /* skip a photo that can't be read */ }
          done++; btn.textContent = `Saving ${done} of ${rows.length}…`;
          URL.revokeObjectURL(r.url);
        }
      };
      btn.textContent = `Saving 0 of ${rows.length}…`;
      await Promise.all([work(), work(), work()]);
      save(); rerender();
      const newCities = [...allStamps().keys()].filter(id => !beforeStamps.has(id) && CITIES[id]);
      const dayCount = new Set(rows.map(r => dayKey(when(r)))).size;
      openSheet(`<div class="rp-done">
        <span class="rp-done-ic" aria-hidden="true">${ICON.check}</span>
        <h2 id="sheet-title" tabindex="-1">${saved} ${saved === 1 ? "photo" : "photos"} added</h2>
        <p class="lede">${dayCount} ${dayCount === 1 ? "day" : "days"} in your journal${saved < rows.length ? `. ${rows.length - saved} couldn't be opened` : ""}.</p>
        ${newCities.length ? `<div class="rp-new"><b>New on your passport</b><div class="fchips" style="padding:6px 0 0">${newCities.map(id => `<a class="fchip" href="#/city/${id}">${CITIES[id].flag} ${esc(CITIES[id].name)}</a>`).join("")}</div></div>` : ""}
        <div class="stack"><button class="btn primary block" id="rp-see">See your journal</button><button class="btn line block" id="rp-more">Add more photos</button></div>
      </div>`, body => {
        $("#rp-see", body).onclick = () => { closeSheet(); go("#/journal"); setTimeout(() => { const j = document.getElementById("journal"); if (j) j.scrollIntoView({ behavior: "smooth", block: "start" }); }, 350); };
        $("#rp-more", body).onclick = openAddPhotos;
      });
    };
    // When every photo has a place (from its location, a visit, or the day it was taken), skip straight to a
    // short summary with one button. "Check the places first" opens the full grid.
    if (rows.some(needs)) { showGrid(); return; }
    const cityNames = [...new Set(rows.map(r => r.loc.cityId).filter(Boolean))].map(id => CITIES[id].name);
    const newHere = [...new Set(rows.map(r => r.loc.cityId).filter(id => id && !beforeStamps.has(id)))];
    const dayPlaces = g => { const names = [...new Set(g.rows.map(r => short(r.loc)).filter(Boolean))]; return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "); };
    sheetBody.innerHTML = `
      <h2 id="sheet-title" tabindex="-1">${rows.length} ${rows.length === 1 ? "photo" : "photos"} ready</h2>
      <p class="lede">From ${days.length} ${days.length === 1 ? "day" : "days"}${cityNames.length ? ` in ${esc(cityNames.slice(0, 4).join(", "))}${cityNames.length > 4 ? " and more" : ""}` : ""}. Every photo has a place.${tooMany ? ` (The first ${PHOTO_BATCH_MAX}; add the rest after.)` : ""}</p>
      ${newHere.length ? `<p class="rp-newline">New on your passport: ${newHere.map(id => `${CITIES[id].flag} ${esc(CITIES[id].name)}`).join(", ")}</p>` : ""}
      ${guessed ? `<p class="rp-guessnote">${guessed} ${guessed === 1 ? "photo had" : "photos had"} no location, so ${guessed === 1 ? "it's" : "they're"} placed where your other photos from that day were.</p>` : ""}
      <ol class="rp-days">${days.map(g => `
        <li><div class="rp-days-h"><b>${esc(dayName(g.ts))}</b><span>${g.rows.length} ${g.rows.length === 1 ? "photo" : "photos"}</span></div>
          <small>${esc(dayPlaces(g))}</small>
          <div class="rp-strip">${g.rows.slice(0, 6).map(r => `<img src="${r.url}" alt="" loading="lazy">`).join("")}${g.rows.length > 6 ? `<span>+${g.rows.length - 6}</span>` : ""}</div></li>`).join("")}</ol>
      <div class="rp-foot"><button class="btn primary block" id="rp-quick">Add to my journal</button><button class="btn line block" id="rp-check">Check the places first</button></div>`;
    $("#rp-quick", sheetBody).onclick = e => saveAll(e.target);
    $("#rp-check", sheetBody).onclick = showGrid;
  }

  /* ---------------- Trips and catalogs ----------------
     Trips are found from your journal: entries away from your home city, with no more than two
     days between them, make one trip. Entries in your home city make "Life in <city>". */
  const DAY = 86400000;
  function tripsList() {
    const home = state.profile && state.profile.city;
    const mems = state.memories.filter(m => m.photoId || m.caption).slice().sort((a, b) => a.ts - b.ts);
    const away = mems.filter(m => m.cityId !== home || (!m.cityId && m.lat != null));
    const trips = [];
    for (const m of away) {
      const last = trips[trips.length - 1];
      if (last && m.ts - last.end <= 2 * DAY + DAY / 2) { last.items.push(m); last.end = m.ts; }
      else trips.push({ items: [m], start: m.ts, end: m.ts });
    }
    const named = trips.map(t => {
      const cities = [...new Set(t.items.map(m => m.cityId).filter(id => id && CITIES[id]))];
      // cities in the app, then named places outside them (e.g. "Český Krumlov" from OpenStreetMap)
      const outside = [...new Set(t.items.filter(m => !m.cityId && m.place && !/^Near /.test(m.place)).map(m => { const parts = m.place.split(",").map(x => x.trim()); return parts.length > 2 ? parts[1] : parts[0]; }))];
      const names = cities.map(id => CITIES[id].name).concat(outside);
      const title = names.length > 2 ? `${names[0]}, ${names[1]} & ${names.length - 2} more` : names.length ? names.join(" & ") : "A trip";
      return { key: "t" + t.start.toString(36), title, start: t.start, end: t.end, items: t.items, cities };
    });
    const homeItems = mems.filter(m => home && m.cityId === home);
    if (homeItems.length && CITIES[home]) named.push({ key: "home", title: `Life in ${CITIES[home].name}`, start: homeItems[0].ts, end: homeItems[homeItems.length - 1].ts, items: homeItems, cities: [home] });
    named.sort((a, b) => b.end - a.end);
    if (mems.length) named.push({ key: "all", title: "Everything so far", start: mems[0].ts, end: mems[mems.length - 1].ts, items: mems, cities: [...new Set(mems.map(m => m.cityId).filter(id => id && CITIES[id]))] });
    return named;
  }
  const dayFmt = (ts, withYear) => new Date(ts).toLocaleDateString(undefined, withYear ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" });
  const tripDates = t => {
    const a = new Date(t.start), b = new Date(t.end);
    if (a.toDateString() === b.toDateString()) return dayFmt(t.start, true);
    return `${dayFmt(t.start, a.getFullYear() !== b.getFullYear())} – ${dayFmt(t.end, true)}`;
  };
  const coverOf = t => { // the most-photographed place's first photo
    const withPhoto = t.items.filter(m => m.photoId);
    if (!withPhoto.length) return null;
    const count = {}; withPhoto.forEach(m => { const k = m.spotId || m.cityId || "x"; count[k] = (count[k] || 0) + 1; });
    const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
    return (withPhoto.find(m => (m.spotId || m.cityId || "x") === top) || withPhoto[0]).photoId;
  };
  const tripStats = t => {
    const places = new Set(t.items.map(m => m.spotId || (m.place && "p:" + m.place)).filter(Boolean));
    return { photos: t.items.filter(m => m.photoId).length, places: places.size, cities: t.cities.length };
  };

  // Group a trip's entries: city sections in the order you reached them, places inside in time order.
  function tripSections(t) {
    const secs = [];
    for (const m of t.items) {
      const key = m.cityId && CITIES[m.cityId] ? m.cityId : "other";
      let sec = secs.find(s => s.key === key);
      if (!sec) { sec = { key, cityId: m.cityId && CITIES[m.cityId] ? m.cityId : null, label: m.cityId && CITIES[m.cityId] ? CITIES[m.cityId].name : "Other places", groups: [], start: m.ts, end: m.ts }; secs.push(sec); }
      sec.end = m.ts;
      const gkey = m.spotId || (m.place ? "p:" + m.place : "around");
      let gr = sec.groups.find(x => x.key === gkey);
      if (!gr) {
        const spot = m.spotId && SPOTS[m.spotId];
        gr = { key: gkey, spotId: spot ? spot.id : null, name: spot ? spot.name : m.place ? (m.place.startsWith("Near ") ? m.place : m.place.split(",").slice(0, 2).join(",")) : sec.cityId ? `Around ${sec.label}` : (m.title || "A place"), items: [], start: m.ts,
               lat: spot ? spot.lat : m.lat, lng: spot ? spot.lng : m.lng };
        sec.groups.push(gr);
      }
      if (gr.lat == null && m.lat != null) { gr.lat = m.lat; gr.lng = m.lng; }
      gr.items.push(m);
    }
    secs.forEach(s => s.groups.forEach(gr => {
      if (gr.lat == null && s.cityId) { gr.lat = CITIES[s.cityId].lat; gr.lng = CITIES[s.cityId].lng; }
      const v = gr.spotId && state.visits[gr.spotId];
      gr.verified = !!(v && v.verified);
    }));
    return secs;
  }

  let catalogLib = null;
  function loadCatalogLib() {
    if (window.WQCatalog) return Promise.resolve(window.WQCatalog);
    if (!catalogLib) catalogLib = new Promise((res, rej) => {
      const s = document.createElement("script"); s.src = "catalog.js?v=" + ASSET_V;
      s.onload = () => res(window.WQCatalog); s.onerror = () => { catalogLib = null; rej(new Error("load")); };
      document.head.appendChild(s);
    });
    return catalogLib;
  }
  const ASSET_V = (document.querySelector('script[src^="app.js"]') || { src: "" }).src.split("v=")[1] || "1";
  let geoCache = null;
  const loadGeo = () => geoCache || (geoCache = fetch("countries.geo.json").then(r => r.json()).catch(() => { geoCache = null; return null; }));
  const fileSafe = s => String(s).normalize("NFC").replace(/[^\p{L}\p{N} ._-]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) || "WanderQuest";

  async function shareOrDownload(blob, name, title) {
    const file = new File([blob], name, { type: blob.type });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title }); return "shared"; }
    } catch (e) { if (e && e.name === "AbortError") return "cancelled"; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return "downloaded";
  }

  async function makeCatalogPDF(t, onProgress) {
    const [lib, geo] = await Promise.all([loadCatalogLib(), loadGeo()]);
    const p = state.profile || {};
    const secs = tripSections(t);
    const st = tripStats(t);
    let n = 0;
    const stops = [];
    secs.forEach(s => s.groups.forEach(gr => stops.push({ n: ++n, name: gr.name, where: s.label, date: dayFmt(gr.start), lat: gr.lat, lng: gr.lng, color: s.cityId ? CITIES[s.cityId].accent : "#2557d6", ts: gr.start })));
    stops.sort((a, b) => a.ts - b.ts).forEach((s, i) => { s.n = i + 1; });
    const stamps = t.cities.filter(id => Object.entries(state.visits).some(([sid, v]) => v.verified && SPOTS[sid] && SPOTS[sid].cityId === id && v.ts >= t.start - DAY && v.ts <= t.end + DAY)).map(id => CITIES[id]);
    const model = {
      title: t.title, subtitle: tripDates(t),
      who: [p.first, p.last].filter(Boolean).join(" ") || "My trip",
      stats: [[st.photos, st.photos === 1 ? "photo" : "photos"], [st.places, st.places === 1 ? "place" : "places"]].concat(st.cities > 1 ? [[st.cities, "cities"]] : []),
      coverPhotoId: coverOf(t),
      stops,
      sections: secs.map(s => ({
        city: s.cityId ? CITIES[s.cityId] : null,
        label: s.cityId ? `${CITIES[s.cityId].flag} ${s.label}` : s.label,
        dates: tripDates({ start: s.start, end: s.end }),
        groups: s.groups.map(gr => ({
          name: gr.name, verified: gr.verified,
          sub: [dayFmt(gr.start, true), gr.spotId ? SPOTS[gr.spotId].category : ""].filter(Boolean).join(" · "),
          items: gr.items.map(m => ({ photoId: m.photoId, title: m.title !== gr.name ? m.title : "", caption: m.caption,
            time: new Date(m.ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) }))
        }))
      })),
      stamps,
      madeOn: "Made on " + dayFmt(Date.now(), true)
    };
    return lib.render(model, getPhoto, geo, onProgress);
  }

  async function makePhotosZip(t) {
    const lib = await loadCatalogLib();
    const files = [], used = new Set();
    const pad = String(t.items.length).length;
    let i = 0;
    for (const m of t.items) {
      if (!m.photoId) continue;
      const blob = await getPhoto(m.photoId).catch(() => null);
      if (!blob) continue;
      i++;
      const d = new Date(m.ts), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const where = m.spotId ? `${SPOTS[m.spotId].name}, ${CITIES[SPOTS[m.spotId].cityId].name}` : m.cityId ? CITIES[m.cityId].name : (m.place || m.title);
      let name = `${String(i).padStart(pad, "0")} ${date} ${fileSafe(where)}.jpg`;
      while (used.has(name)) name = name.replace(/\.jpg$/, " (2).jpg");
      used.add(name);
      files.push({ name, data: new Uint8Array(await blob.arrayBuffer()), date: d });
    }
    return files.length ? lib.zip(files) : null;
  }

  /* ---------------- Recap ----------------
     Made on this device from your own journal each time it's opened: nothing extra is stored except
     what you chose to leave out (state.recapHidden: "c:<city>", "s:<place>", "m:<memory>"). Only you see
     it; it leaves the phone only when you save or share the image. */
  const RECAP_PERIODS = [["since", "Since you arrived"], ["month", "This month"], ["lastmonth", "Last month"], ["custom", "Pick dates"]];
  const fromIsoDay = s => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  function recapStart() {
    const ts = [];
    Object.values(state.visits).forEach(v => v && v.ts && ts.push(v.ts));
    state.memories.forEach(m => m.ts && ts.push(m.ts));
    allStamps().forEach(v => v.ts && ts.push(v.ts));
    const p = state.profile || {};
    if (p.mode === "travel" && p.tripFrom) ts.push(new Date(p.tripFrom + "T00:00").getTime());
    const tr = termRange(); if (tr) ts.push(new Date(tr.start + "T00:00").getTime());
    return ts.length ? Math.min(...ts) : (p.createdAt > 1 ? p.createdAt : Date.now());
  }
  function recapRange(key) {
    const now = new Date(), y = now.getFullYear(), m = now.getMonth();
    const endOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
    const p = state.profile || {};
    if (key === "month") return { key, a: new Date(y, m, 1).getTime(), b: endOfDay(now), title: now.toLocaleDateString(undefined, { month: "long", year: "numeric" }) };
    if (key === "lastmonth") { const a = new Date(y, m - 1, 1); return { key, a: a.getTime(), b: new Date(y, m, 1).getTime() - 1, title: a.toLocaleDateString(undefined, { month: "long", year: "numeric" }) }; }
    const c = /^c(\d{8})-(\d{8})$/.exec(key || "");
    if (c) { const a = fromIsoDay(c[1]), b = fromIsoDay(c[2]); if (a <= b) return { key, a: a.getTime(), b: endOfDay(b), title: "Your recap" }; }
    const a = new Date(recapStart()); a.setHours(0, 0, 0, 0);
    return { key: "since", a: a.getTime(), b: endOfDay(now), title: p.mode === "study" ? "Your semester so far" : "Your trip so far" };
  }
  const recapHid = () => new Set(state.recapHidden || []);
  // Everything in a period, before (all) and after (kept) taking out what you've hidden.
  function recapData(r, ignoreHidden) {
    const hid = ignoreHidden ? new Set() : recapHid();
    const inR = ts => ts >= r.a && ts <= r.b;
    const cityOk = id => CITIES[id] && !hid.has("c:" + id);
    const visits = Object.entries(state.visits).filter(([id, v]) => SPOTS[id] && v && inR(v.ts || 0) && cityOk(SPOTS[id].cityId) && !hid.has("s:" + id))
      .map(([id, v]) => ({ spotId: id, ts: v.ts, verified: !!v.verified }));
    const mems = state.memories.filter(m => inR(m.ts || 0) && !hid.has("m:" + m.id) && (!m.cityId || cityOk(m.cityId)) && (!m.spotId || !hid.has("s:" + m.spotId)) && (m.photoId || m.videoId || (m.caption || "").trim() || m.spotId));
    const firstAt = new Map(); // city → first time in this period
    const seen = (cid, ts) => { if (cityOk(cid) && (!firstAt.has(cid) || ts < firstAt.get(cid))) firstAt.set(cid, ts); };
    allStamps().forEach((v, cid) => { if (inR(v.ts)) seen(cid, v.ts); });
    visits.forEach(v => seen(SPOTS[v.spotId].cityId, v.ts));
    mems.forEach(m => m.cityId && seen(m.cityId, m.ts));
    const stops = [...firstAt].sort((x, y) => x[1] - y[1]).map(([id, ts]) => ({ id, ts }));
    const countries = [...new Set(stops.map(s => coIdOf(CITIES[s.id])).filter(Boolean))];
    const places = new Set(visits.map(v => v.spotId)); mems.forEach(m => m.spotId && SPOTS[m.spotId] && places.add(m.spotId));
    const photos = mems.filter(m => m.photoId).sort((x, y) => !!y.fav - !!x.fav || x.ts - y.ts);
    const notes = mems.filter(m => !m.photoId && (m.caption || "").trim());
    let km = 0;
    for (let i = 1; i < stops.length; i++) { const p0 = CITIES[stops[i - 1].id], p1 = CITIES[stops[i].id]; km += distanceM(p0.lat, p0.lng, p1.lat, p1.lng) / 1000; }
    // timeline: one line per day, with its places, cities and photos
    const days = new Map();
    const dayOf = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); const k = d.getTime(); if (!days.has(k)) days.set(k, { ts: k, cities: new Set(), places: new Set(), photos: 0, notes: 0 }); return days.get(k); };
    visits.forEach(v => { const d = dayOf(v.ts); d.places.add(v.spotId); d.cities.add(SPOTS[v.spotId].cityId); });
    mems.forEach(m => { const d = dayOf(m.ts); if (m.spotId && SPOTS[m.spotId]) d.places.add(m.spotId); if (m.cityId && CITIES[m.cityId]) d.cities.add(m.cityId); if (m.photoId) d.photos++; else if ((m.caption || "").trim()) d.notes++; });
    stops.forEach(s => dayOf(s.ts).cities.add(s.id));
    const timeline = [...days.values()].sort((x, y) => x.ts - y.ts);
    return { visits, mems, stops, countries, places, photos, notes, km: Math.round(km), timeline };
  }
  const recapPeriodText = r => {
    const a = new Date(r.a), b = new Date(Math.min(r.b, Date.now()));
    const sameYear = a.getFullYear() === b.getFullYear();
    return `${a.toLocaleDateString(undefined, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" })} – ${b.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
  };
  const recapStats = d => [[d.places.size, d.places.size === 1 ? "place" : "places"], [d.stops.length, d.stops.length === 1 ? "city" : "cities"], [d.countries.length, d.countries.length === 1 ? "country" : "countries"], [d.photos.length, d.photos.length === 1 ? "photo" : "photos"]];

  // The Passport's way in: a card for "since you arrived".
  function recapCardHTML() {
    const r = recapRange("since"), d = recapData(r);
    if (!d.places.size && !d.stops.length && !d.photos.length) return "";
    const cover = d.photos[0];
    return `<section class="row">
        <div class="row-h"><h2>Your recap</h2><a class="row-link" href="#/catalog">Trip catalogs</a></div>
        <a class="recap-card" href="#/recap/since">
          ${cover ? `<img data-photo="${cover.photoId}" alt="">` : `<img src="${esc(cityPhoto(CITIES[d.stops[0] ? d.stops[0].id : state.profile.city]))}" alt="">`}
          <span class="recap-card-t"><small>${esc(recapPeriodText(r))}</small><b>${esc(r.title)}</b>
            <span>${recapStats(d).filter(x => x[0]).map(([n, l]) => `${n} ${l}`).join(" · ")}</span>
            <em>See your recap ›</em></span>
        </a>
      </section>`;
  }

  let recapEditing = false;
  function viewRecap(key) {
    setTab("journal");
    const r = recapRange(key || "since");
    document.title = "Recap · WanderQuest";
    const d = recapData(r);
    const all = recapData(r, true);
    const hidN = (state.recapHidden || []).length;
    const p = state.profile || {};
    const chips = `<div class="seg-chips" role="radiogroup" aria-label="Which period">${RECAP_PERIODS.map(([k, n]) => {
      const on = k === "custom" ? /^c\d/.test(r.key) : r.key === k;
      return `<button role="radio" aria-checked="${on}" data-rper="${k}">${n}</button>`; }).join("")}</div>`;
    const custom = `<form class="recap-dates" id="rc-dates" ${/^c\d/.test(r.key) ? "" : "hidden"}>
        <label>From<input type="date" id="rc-a" value="${new Date(r.a).toISOString().slice(0, 10)}"></label>
        <label>To<input type="date" id="rc-b" value="${new Date(Math.min(r.b, Date.now()) - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)}"></label>
        <button class="btn primary" type="submit">Show</button></form>`;
    const empty = !d.places.size && !d.stops.length && !d.photos.length && !d.notes.length;
    const monthName = ts => new Date(ts).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    let lastMonth = "";
    const tl = d.timeline.map(day => {
      const mh = monthName(day.ts); const head = mh !== lastMonth ? `<li class="tl-m">${esc(mh)}</li>` : ""; lastMonth = mh;
      const cities = [...day.cities].filter(id => CITIES[id]);
      const places = [...day.places].filter(id => SPOTS[id]);
      return `${head}<li class="tl-d" style="--acc:${cities[0] ? CITIES[cities[0]].accent : "#172033"}">
        <span class="tl-date">${esc(new Date(day.ts).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }))}</span>
        <span class="tl-what"><b>${cities.map(id => `${CITIES[id].flag} ${esc(CITIES[id].name)}`).join(", ") || "Somewhere new"}</b>
        ${places.length ? `<small>${places.map(id => esc(SPOTS[id].name)).join(", ")}</small>` : ""}
        ${day.photos || day.notes ? `<small>${[day.photos ? `${day.photos} ${day.photos === 1 ? "photo" : "photos"}` : "", day.notes ? `${day.notes} ${day.notes === 1 ? "note" : "notes"}` : ""].filter(Boolean).join(" · ")}</small>` : ""}</span></li>`;
    }).join("");
    const trips = tripsList().filter(x => x.key !== "all" && x.items.some(m => m.photoId) && x.end >= r.a && x.start <= r.b && !(x.cities.length && x.cities.every(id => recapHid().has("c:" + id))));

    const editHTML = () => {
      const hid = recapHid();
      const tog = (key, label, sub) => `<button class="rx" data-rx="${key}" aria-pressed="${!hid.has(key)}"><i aria-hidden="true">${ICON.check}</i><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ""}</span></button>`;
      const cityKeys = [...new Set(all.stops.map(s => s.id))];
      return `<div class="recap-edit">
        <p class="row-note">Tap anything to leave it out of your recap and the image. Nothing is deleted from your journal.</p>
        ${cityKeys.length ? `<h3>Cities</h3><div class="rx-list">${cityKeys.map(id => tog("c:" + id, `${CITIES[id].flag} ${esc(CITIES[id].name)}`, esc(CITIES[id].country))).join("")}</div>` : ""}
        ${all.places.size ? `<h3>Places</h3><div class="rx-list">${[...all.places].map(id => tog("s:" + id, esc(SPOTS[id].name), esc(CITIES[SPOTS[id].cityId].name))).join("")}</div>` : ""}
        ${all.photos.length ? `<h3>Photos</h3><div class="fp-grid">${all.photos.map(m => `<button class="fp" data-rx="m:${m.id}" aria-pressed="${!hid.has("m:" + m.id)}" aria-label="${esc(m.title || "Photo")}"><img data-photo="${m.photoId}" alt=""><i class="fp-check" aria-hidden="true">${ICON.check}</i></button>`).join("")}</div>` : ""}
        <button class="btn primary block" id="rc-done">Done</button>
      </div>`;
    };

    main.innerHTML = `
      <div class="v2 rpage">
        <header class="fhead rhead">
          <a class="fback" href="#/journal">${ICON.back} Passport</a>
          <h1>${esc(r.title)}</h1>
          <p>${esc(recapPeriodText(r))}</p>
        </header>
        <div class="rtools">${chips}${custom}</div>
        <p class="recap-private">${ICON.check}<span>Only you can see this. It leaves your phone only if you save or share the image.</span></p>
        ${recapEditing ? editHTML() : empty ? `<div class="fcard fempty rc-empty"><b>Nothing logged in this period yet</b><span>Mark places Visited and add photos, and they'll show up here.</span></div>` : `
        <div class="rgrid">
          <div class="rcol">
            <div class="rstats">${recapStats(d).map(([n, l]) => `<div><b>${n}</b><span>${l}</span></div>`).join("")}${d.km >= 50 ? `<div class="rstat-km"><b>${d.km.toLocaleString()} km</b><span>between cities, as the crow flies</span></div>` : ""}</div>
            <div class="racts">
              <button class="btn primary" id="rc-img">${ICON.share} Save as image</button>
              <button class="btn line" id="rc-book">Make a book (PDF)</button>
              <button class="btn line" id="rc-edit">Choose what's included${hidN ? ` <span class="rc-n">${hidN} left out</span>` : ""}</button>
            </div>
            ${d.stops.length ? `<section class="rsec"><h2>Where you went</h2><canvas class="rmap" id="rc-map" width="1200" height="760" role="img" aria-label="Map of ${d.stops.map(s => CITIES[s.id].name).join(", ")}"></canvas>
              <ol class="rstops">${d.stops.map((s, i) => `<li><a href="#/city/${s.id}" style="--acc:${CITIES[s.id].accent}"><i>${i + 1}</i>${CITIES[s.id].flag} ${esc(CITIES[s.id].name)}<small>${esc(new Date(s.ts).toLocaleDateString(undefined, { day: "numeric", month: "short" }))}</small></a></li>`).join("")}</ol></section>` : ""}
          </div>
          <div class="rcol">
            ${d.photos.length ? `<section class="rsec"><h2>Photos</h2><div class="rphotos">${d.photos.slice(0, 13).map((m, i) => `<button class="rph${i === 0 ? " is-big" : ""}" data-memory="${m.id}"><img data-photo="${m.photoId}" alt="${esc(m.title || "")}"></button>`).join("")}</div>${d.photos.length > 13 ? `<p class="row-note">and ${d.photos.length - 13} more in your journal</p>` : ""}</section>` : ""}
            ${tl ? `<section class="rsec"><h2>Timeline</h2><ol class="tl">${tl}</ol></section>` : ""}
          </div>
        </div>
        ${trips.length ? `<section class="row"><div class="row-h"><h2>Trip catalogs</h2><a class="row-link" href="#/catalog">See all</a></div>
          <p class="row-note">A printable book of each trip, with a map and all its photos.</p>
          <div class="rail">${trips.slice(0, 8).map(x => `<a class="cat-card" href="#/catalog/${x.key}">${coverOf(x) ? `<img data-photo="${coverOf(x)}" alt="">` : ""}<span class="cat-card-t"><b>${esc(x.title)}</b><small>${esc(tripDates(x))}</small></span></a>`).join("")}</div></section>` : ""}`}
      </div>`;
    hydratePhotos(main);
    main.querySelectorAll("[data-rper]").forEach(b => b.onclick = () => {
      if (b.dataset.rper === "custom") { $("#rc-dates").hidden = false; main.querySelectorAll("[data-rper]").forEach(x => x.setAttribute("aria-checked", String(x === b))); $("#rc-a").focus(); return; }
      recapEditing = false; go("#/recap/" + b.dataset.rper);
    });
    $("#rc-dates").onsubmit = e => {
      e.preventDefault();
      const a = $("#rc-a").value, b = $("#rc-b").value;
      if (!a || !b || a > b) { toast("Pick a start date before the end date."); return; }
      go(`#/recap/c${a.replace(/-/g, "")}-${b.replace(/-/g, "")}`);
    };
    const ed = $("#rc-edit"); if (ed) ed.onclick = () => { recapEditing = true; viewRecap(r.key); };
    const done = $("#rc-done"); if (done) done.onclick = () => { recapEditing = false; viewRecap(r.key); window.scrollTo(0, 0); };
    main.querySelectorAll("[data-rx]").forEach(b => b.onclick = () => {
      const k = b.dataset.rx, set = recapHid();
      if (set.has(k)) set.delete(k); else set.add(k);
      state.recapHidden = [...set]; save();
      b.setAttribute("aria-pressed", String(!set.has(k)));
    });
    const mapEl = $("#rc-map");
    if (mapEl) Promise.all([loadCatalogLib(), loadGeo()]).then(([lib, geo]) => {
      if (!document.body.contains(mapEl) || !lib.drawMap) return;
      lib.drawMap(mapEl.getContext("2d"), geo, d.stops.map((s, i) => ({ n: i + 1, lat: CITIES[s.id].lat, lng: CITIES[s.id].lng, color: CITIES[s.id].accent })), { x: 0, y: 0, w: mapEl.width, h: mapEl.height });
    }).catch(() => { mapEl.remove(); });
    const book = $("#rc-book");
    if (book) book.onclick = async () => {
      const items = d.mems.filter(m => m.photoId || (m.caption || "").trim()).sort((a, b) => a.ts - b.ts);
      if (!items.length) { toast("Add photos or notes from this period to make a book."); return; }
      book.disabled = true; const label = book.textContent; book.textContent = "Making your book…";
      try {
        const t = { key: "recap", title: r.title, start: items[0].ts, end: items[items.length - 1].ts, items, cities: [...new Set(items.map(m => m.cityId).filter(id => id && CITIES[id]))] };
        const blob = await makeCatalogPDF(t, (x, n) => { book.textContent = `Laying out photos: ${x} of ${n}`; });
        const how = await shareOrDownload(blob, fileSafe(`WanderQuest ${r.title} ${recapPeriodText(r)}`) + ".pdf", r.title);
        if (how === "downloaded") toast("Book saved to your downloads");
      } catch (e) { toast("Couldn't make the book. Try again."); }
      book.disabled = false; book.textContent = label;
    };
    const img = $("#rc-img");
    if (img) img.onclick = async () => {
      img.disabled = true; const label = img.innerHTML; img.textContent = "Making your image…";
      try {
        const [lib, geo] = await Promise.all([loadCatalogLib(), loadGeo()]);
        const blob = await lib.renderRecap({
          title: r.title, period: recapPeriodText(r), who: [p.first, p.last].filter(Boolean).join(" "),
          stats: recapStats(d).filter(x => x[0]).concat(d.km >= 50 ? [[d.km.toLocaleString(), "km travelled"]] : []).slice(0, 4),
          photoIds: d.photos.slice(0, 4).map(m => m.photoId),
          stops: d.stops.map((s, i) => ({ n: i + 1, lat: CITIES[s.id].lat, lng: CITIES[s.id].lng, color: CITIES[s.id].accent })),
          cities: d.stops.slice(0, 14).map(s => ({ name: CITIES[s.id].name, flag: CITIES[s.id].flag })),
          firsts: []
        }, getPhoto, geo);
        const how = await shareOrDownload(blob, fileSafe(`WanderQuest ${r.title} ${recapPeriodText(r)}`) + ".jpg", r.title);
        if (how === "downloaded") toast("Image saved to your downloads");
      } catch (e) { toast("Couldn't make the image. Try again."); }
      img.disabled = false; img.innerHTML = label;
    };
  }

  function viewCatalog(key) {
    setTab("journal");
    const trips = tripsList();
    const t = trips.find(x => x.key === key) || trips[0];
    document.title = "Trip catalog · WanderQuest";
    if (!t) {
      main.innerHTML = `
        <div class="v2 cat-page">
          <header class="cat-head"><a class="cat-back" href="#/journal" aria-label="Back to Passport">${ICON.back || "‹"}</a><h1>Trip catalogs</h1></header>
          <div class="cat-empty">
            <b>No photos yet</b>
            <p>Add photos from a trip and WanderQuest places each one where it was taken. Then make a catalog of the whole trip to download or share.</p>
            <button class="btn primary" id="cat-add">${ICON.camera} Add trip photos</button>
          </div>
        </div>`;
      $("#cat-add").onclick = openAddPhotos;
      return;
    }
    const secs = tripSections(t), st = tripStats(t), cover = coverOf(t);
    main.innerHTML = `
      <div class="v2 cat-page">
        <header class="cat-head"><a class="cat-back" href="#/journal" aria-label="Back to Passport">${ICON.back || "‹"}</a><h1>Trip catalogs</h1></header>
        <div class="rail cat-trips" role="list">${trips.map(x => `
          <a role="listitem" class="cat-trip${x.key === t.key ? " is-on" : ""}" href="#/catalog/${x.key}" aria-current="${x.key === t.key}">
            ${coverOf(x) ? `<img data-photo="${coverOf(x)}" alt="">` : `<span class="cat-trip-blank"></span>`}
            <b>${esc(x.title)}</b><small>${esc(tripDates(x))}</small>
          </a>`).join("")}</div>
        <section class="cat-hero">
          ${cover ? `<img data-photo="${cover}" alt="">` : ""}
          <div class="cat-hero-text">
            <span>Travel catalog</span>
            <h2>${esc(t.title)}</h2>
            <p>${esc(tripDates(t))} · ${st.photos} ${st.photos === 1 ? "photo" : "photos"} · ${st.places} ${st.places === 1 ? "place" : "places"}</p>
          </div>
        </section>
        <div class="cat-actions">
          <button class="btn primary" id="cat-pdf">${ICON.share || ""} Download the catalog (PDF)</button>
          <button class="btn line" id="cat-zip"${st.photos ? "" : " disabled"}>Download all ${st.photos} photos</button>
          <p class="cat-status" id="cat-status" role="status" aria-live="polite"></p>
        </div>
        ${secs.map(s => `
          <section class="cat-sec" style="--acc:${s.cityId ? CITIES[s.cityId].accent : "#172033"}">
            <div class="cat-sec-h"><h3>${s.cityId ? CITIES[s.cityId].flag + " " : ""}${esc(s.label)}</h3><span>${esc(tripDates({ start: s.start, end: s.end }))}</span></div>
            ${s.groups.map(gr => `
              <div class="cat-group">
                <h4>${esc(gr.name)}${gr.verified ? `<span class="cat-ver">${ICON.check} Verified visit</span>` : ""}</h4>
                <div class="cat-grid">${gr.items.map(m => m.photoId
                  ? `<button class="cat-ph" data-memory="${m.id}"><img data-photo="${m.photoId}" alt="${esc(m.title)}"><span>${esc(new Date(m.ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}${m.caption ? " · " + esc(m.caption) : ""}</span></button>`
                  : `<button class="cat-note" data-memory="${m.id}">${esc(m.caption || m.title)}</button>`).join("")}</div>
              </div>`).join("")}
          </section>`).join("")}
        <button class="btn line block cat-more" id="cat-add">${ICON.camera} Add more photos</button>
      </div>`;
    hydratePhotos(main);
    $("#cat-add").onclick = openAddPhotos;
    const status = $("#cat-status");
    const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.dataset.label = btn.dataset.label || btn.innerHTML; btn.innerHTML = on ? label : btn.dataset.label; };
    $("#cat-pdf").onclick = async e => {
      const btn = e.currentTarget;
      busy(btn, true, "Making your catalog…");
      try {
        const blob = await makeCatalogPDF(t, (d, n) => { status.textContent = `Laying out photos: ${d} of ${n}`; });
        status.textContent = "";
        const r = await shareOrDownload(blob, `${fileSafe(t.title)} catalog.pdf`, `${t.title} – travel catalog`);
        if (r === "downloaded") toast("Catalog downloaded");
      } catch (err) {
        console.error("catalog", err);
        status.textContent = navigator.onLine === false ? "Couldn't make the catalog offline the first time. Try again when you're online." : "Couldn't make the catalog. Try again.";
      }
      busy(btn, false);
    };
    $("#cat-zip").onclick = async e => {
      const btn = e.currentTarget;
      busy(btn, true, "Packing photos…");
      try {
        const blob = await makePhotosZip(t);
        if (!blob) status.textContent = "These photos aren't on this phone yet. Open them once while online, then try again.";
        else { const r = await shareOrDownload(blob, `${fileSafe(t.title)} photos.zip`, `${t.title} – photos`); if (r === "downloaded") toast("Photos downloaded"); }
      } catch (err) { status.textContent = "Couldn't pack the photos. Try again."; }
      busy(btn, false);
    };
  }

  /* ---------------- Backup ---------------- */
  const blobToDataURL = b => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
  async function exportBackup() {
    toast("Preparing backup…");
    const photos = {};
    for (const m of state.memories) {
      if (m.photoId) { const b = await getPhoto(m.photoId).catch(() => null); if (b) photos[m.photoId] = await blobToDataURL(b); }
      if (m.videoId) { const b = await getLocalPhoto(m.videoId).catch(() => null); if (b) photos[m.videoId] = await blobToDataURL(b); }
    }
    const data = JSON.stringify({ app: "wanderquest", version: 3, savedAt: new Date().toISOString(), state, photos });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    a.download = `wanderquest-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("Backup saved");
  }
  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== "wanderquest" || !data.state) throw new Error("not a backup");
      if (!confirm("Replace what's on this device with the backup?")) return;
      for (const [id, url] of Object.entries(data.photos || {})) {
        const blob = await (await fetch(url)).blob();
        if (/^v_/.test(id)) await putLocalPhoto(id, blob); else await putPhoto(id, blob);
      }
      state = normalize(data.state);
      urlCache.clear();
      save(); rerender();
      uploadPendingPhotos();
      toast("Backup restored");
    } catch (e) { toast("That file isn't a WanderQuest backup."); }
  }

  /* ---------------- Toast ---------------- */
  let toastTimer;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  /* ---------------- Routing ---------------- */
  function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
  let lastRoute = "";
  let prevRoute = "";        // the page you came from, for the city page's back button
  const scrollMem = {};      // where you were on each page, so going back lands in the same spot
  let goingBack = false;
  function route() {
    const h = location.hash || (state.profile ? "#/journal" : "#/welcome");
    const [, page, arg] = h.split("/");
    const changed = h !== lastRoute;
    if (changed && lastRoute) { scrollMem[lastRoute] = window.scrollY; prevRoute = lastRoute; }
    lastRoute = h;
    stopSlides();
    document.body.classList.remove("on-photo");
    if (page !== "welcome") { document.body.classList.remove("onboarding"); draft = null; }
    if (page === "login") return state.profile && user ? go("#/journal") : viewLogin();
    if (!state.profile && page !== "welcome") return go("#/welcome");
    if (page === "welcome") {
      if (!draft || (arg === "edit" && !draft.editing)) startOnboarding(arg === "edit" && !!state.profile);
      viewOnboarding();
    }
    else if (page === "home") viewHome();
    else if (page === "explore") viewExplore();
    else if (page === "city") viewCity(arg);
    else if (page === "plan") return go("#/home"); // the Plan tab was folded into Home and city pages
    else if (page === "travel") { const a = (arg || "").split(/[?#]/)[0]; if (!a || a === "trips" || a === "schedule") viewTrips(); else viewTravel(a === "go" ? "" : a); }
    else if (page === "journal" || page === "passport") viewJournal();
    else if (page === "catalog") viewCatalog(arg);
    else if (page === "recap") viewRecap(arg);
    else if (page === "friends") viewFriends(arg, h.split("/")[3]);
    else if (page === "friend") viewFriend(arg);
    else if (page === "trip") viewTrip(arg);
    else if (page === "weekends") return location.replace("#/travel"); // the weekends page grew into the planner, now Trips → Plan
    else if (page.split(/[?#]/)[0] === "semester") { const q = (h.match(/[?&]trip=([\w-]+)/) || [])[1]; return location.replace(q ? `#/travel/trips?trip=${q}` : /#trips$/.test(h) ? "#/travel/trips" : /schedule/.test(h) ? "#/travel/schedule" : "#/travel"); }
    else viewJournal();
    if (changed) {
      const y = goingBack ? scrollMem[h] : null;
      window.scrollTo(0, 0);
      // photos load in after the page is drawn, so set the place again once they have
      if (y) [0, 120, 400].forEach(ms => setTimeout(() => window.scrollTo(0, y), ms));
    }
    goingBack = false;
  }
  window.addEventListener("hashchange", () => { if (!sheet.hidden) closeSheet(); route(); main.focus({ preventScroll: true }); });

  main.addEventListener("click", e => {
    if (e.target.closest(".onb")) return; // setup handles its own taps (its city tiles also use data-wish)
    const back = e.target.closest("#city-back");
    if (back) { // back to where you were (the same spot on that page), not always Explore
      if (prevRoute && back.getAttribute("href") === prevRoute) { e.preventDefault(); goingBack = true; history.back(); }
      else goingBack = true;
      return;
    }
    const ct = e.target.closest("[data-ctick]");
    if (ct) { e.preventDefault(); toggleCityBeen(ct.dataset.ctick); const w = document.getElementById("city-tick"); if (w) { w.innerHTML = cityTickHTML(CITIES[ct.dataset.ctick]); const b = w.querySelector("button"); if (b) b.focus(); } return; }
    const tr = e.target.closest("[data-transit]");
    if (tr) { e.preventDefault(); openTransit(tr.dataset.transit); return; }
    const rs = e.target.closest("[data-recapseen]");
    if (rs) { state.recapSeen = rs.dataset.recapseen; save(); }
    const msp = e.target.closest("[data-myspot]");
    if (msp) { e.preventDefault(); openMySpot(msp.dataset.myspot); return; }
    const ap = e.target.closest("[data-addplaces]");
    if (ap) { e.preventDefault(); openPlaceAdder(); return; }
    const wn = e.target.closest("[data-wn]");
    if (wn) { e.preventDefault(); openCountry(wn.dataset.wn, CITIES[wn.dataset.near]); return; }
    const gk = e.target.closest("[data-gk]");
    if (gk) { e.preventDefault(); (gk.dataset.gk === "say" ? openPhrases : openMoney)(CITIES[gk.dataset.city]); return; }
    const wish = e.target.closest("[data-wish]");
    if (wish) { e.preventDefault(); toggleWish(wish.dataset.wish); return; }
    const sv = e.target.closest("[data-save]");
    if (sv) { e.preventDefault(); toggleSave(sv.dataset.save); return; }
    const from = e.target.closest("[data-from]");
    if (from) { state.travelFrom = from.dataset.from; save(); }
    const here = e.target.closest("[data-here]");
    if (here) { e.preventDefault(); markVisited(here.dataset.here); return; }
    const vt = e.target.closest("[data-visit]");
    if (vt) { e.preventDefault(); state.visits[vt.dataset.visit] ? openSpot(vt.dataset.visit) : markVisited(vt.dataset.visit); return; }
    const spot = e.target.closest("[data-spot]");
    if (spot) { e.preventDefault(); openSpot(spot.dataset.spot); return; }
    const mem = e.target.closest("[data-memory]");
    if (mem) { e.preventDefault(); openMemory(mem.dataset.memory); }
  });

  // Hide images that fail to load (for example when offline) instead of showing a broken icon.
  document.addEventListener("error", e => {
    if (e.target && e.target.tagName === "IMG") e.target.style.visibility = "hidden";
  }, true);

  load();
  route();
  checkArrival(); // unlock the stamp of a city you've just arrived in (only if location is already allowed)
  startCloud().then(() => {
    // Logged in but setup not finished: fill in the name from the account.
    if (user && !state.profile && /^#\/welcome/.test(location.hash) && onbStep === 0) { draft = null; rerender(); }
    if (!user && state.profile) plannerSync(); // signed out: old weekend plans -> this phone's trip list (once)
  });

  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();

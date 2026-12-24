/* WanderQuest semester planner engine (Dec 2026, stage 1). Pure functions, no DOM, no network: the app and the
   Node tests (tools/planner/test_engine.js) load the same file.

   Dates are plain calendar dates ("2027-02-13") and class times are clock times in the semester's base city
   ("10:00"), so time zones and daylight-saving changes can't move them. The only place a time zone is used is
   todayIn(): which calendar day it is right now in the base city.

   Every day collects ALL that applies to it (classes, breaks, exams, busy dates, holidays, trips, the student's own
   answers) and keeps it; nothing is hidden. Its availability is then decided with the student's schedule as the
   authority, and anything that clashes is reported as a conflict on that day. */
(function (root) {
  "use strict";
  const DAY = 864e5;
  const isIso = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));
  const isTime = s => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  const toMs = d => Date.parse(d + "T00:00:00Z");
  const addDays = (d, n) => new Date(toMs(d) + n * DAY).toISOString().slice(0, 10);
  const diffDays = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);     // b - a
  const dow = d => { const w = new Date(toMs(d)).getUTCDay(); return w === 0 ? 7 : w; }; // 1 = Mon … 7 = Sun
  const inRange = (d, a, b) => d >= a && d <= b;
  const WD = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  // Which calendar day it is now in a time zone ("Europe/Madrid"). Falls back to UTC for an unknown zone.
  function todayIn(tz, now) {
    const t = now == null ? Date.now() : now;
    try {
      const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(t));
      const g = k => p.find(x => x.type === k).value;
      return `${g("year")}-${g("month")}-${g("day")}`;
    } catch (e) { return new Date(t).toISOString().slice(0, 10); }
  }

  // A tidy copy of the student's schedule: drops anything malformed so a hand-edited backup can't break the planner.
  function cleanSchedule(s) {
    s = s && typeof s === "object" ? s : {};
    const out = {
      start: isIso(s.start) ? s.start : null,
      end: isIso(s.end) ? s.end : null,
      baseCity: typeof s.baseCity === "string" ? s.baseCity : "",
      classesKnown: !!s.classesKnown,      // the student told us their weekly timetable (even if it's empty)
      leaveAfter: isTime(s.leaveAfter) ? s.leaveAfter : "14:00",
      classes: [], blocks: [], days: {}, holidays: {},
    };
    if (out.start && out.end && out.start > out.end) { const x = out.start; out.start = out.end; out.end = x; }
    (Array.isArray(s.classes) ? s.classes : []).forEach(c => {
      if (!c || !isTime(c.start) || !isTime(c.end) || c.start >= c.end) return;
      const days = (Array.isArray(c.days) ? c.days : []).map(Number).filter(n => n >= 1 && n <= 7);
      if (!days.length) return;
      out.classes.push({ id: String(c.id || ""), label: typeof c.label === "string" ? c.label.slice(0, 60) : "", days: [...new Set(days)].sort(), start: c.start, end: c.end,
        from: isIso(c.from) ? c.from : null, to: isIso(c.to) ? c.to : null, skip: (Array.isArray(c.skip) ? c.skip : []).filter(isIso) });
    });
    (Array.isArray(s.blocks) ? s.blocks : []).forEach(b => {
      if (!b || !["break", "exam", "busy"].includes(b.kind) || !isIso(b.from)) return;
      const to = isIso(b.to) && b.to >= b.from ? b.to : b.from;
      out.blocks.push({ id: String(b.id || ""), kind: b.kind, from: b.from, to, label: typeof b.label === "string" ? b.label.slice(0, 60) : "" });
    });
    Object.entries(s.days && typeof s.days === "object" ? s.days : {}).forEach(([d, v]) => { if (isIso(d) && (v === "free" || v === "busy")) out.days[d] = v; });
    Object.entries(s.holidays && typeof s.holidays === "object" ? s.holidays : {}).forEach(([d, v]) => { if (isIso(d) && (v === "closed" || v === "classes")) out.holidays[d] = v; });
    return out;
  }

  const BLOCK_WORD = { break: "Break", exam: "Exams", busy: "Busy" };

  /* buildDays({ schedule, holidays: [[date, name, flags]], trips: [{id, title, status, start, end}], today, travel })
     -> one entry per day of the term. trips' status is the student's own view: "idea", "planned" or "booked".
     travel: true for someone travelling rather than studying (no classes; every day is theirs). */
  function buildDays(opt) {
    const s = cleanSchedule(opt.schedule);
    if (!s.start || !s.end) return [];
    const hol = {};
    (opt.holidays || []).forEach(h => { if (Array.isArray(h) && isIso(h[0]) && !(h[2] || "").includes("h")) hol[h[0]] = hol[h[0]] || { name: String(h[1] || "Public holiday"), lunar: (h[2] || "").includes("l") }; });
    const trips = (opt.trips || []).filter(t => t && isIso(t.start)).map(t => ({ id: t.id, title: t.title || "Trip", status: t.status, start: t.start, end: isIso(t.end) && t.end >= t.start ? t.end : t.start }));
    const today = isIso(opt.today) ? opt.today : null;
    const out = [];
    const n = Math.min(diffDays(s.start, s.end), 730); // at most two years of days
    for (let i = 0; i <= n; i++) {
      const date = addDays(s.start, i), w = dow(date), weekend = w >= 6;
      const blocks = s.blocks.filter(b => inRange(date, b.from, b.to));
      const brk = blocks.filter(b => b.kind === "break"), exams = blocks.filter(b => b.kind === "exam"), busy = blocks.filter(b => b.kind === "busy");
      const holiday = hol[date] || null, answer = s.holidays[date] || null, mark = s.days[date] || null;
      const dayTrips = trips.filter(t => inRange(date, t.start, t.end));
      const reserving = dayTrips.filter(t => t.status === "planned" || t.status === "booked");
      // Classes that would meet today (a break, or a holiday the student says the university closes, cancels them).
      let classes = [];
      if (!opt.travel && !brk.length && answer !== "closed") {
        classes = s.classes.filter(c => c.days.includes(w) && (!c.from || date >= c.from) && (!c.to || date <= c.to) && !c.skip.includes(date))
          .map(c => ({ id: c.id, label: c.label, start: c.start, end: c.end })).sort((a, b) => a.start.localeCompare(b.start));
      }
      const lastEnd = classes.length ? classes[classes.length - 1].end : null;

      // 1. Availability from the academic schedule alone (the authority).
      let avail, sure = true, kind, freeFrom = null;
      const why = [];
      if (mark) { avail = mark; kind = mark === "free" ? "free" : "busy"; why.push(mark === "free" ? "You marked this day free" : "You marked this day busy"); }
      else if (exams.length) { avail = "busy"; kind = "exam"; why.push(exams[0].label || "Exams"); }
      else if (busy.length) { avail = "busy"; kind = "busy"; why.push(busy[0].label || "Busy"); }
      else if (brk.length) { avail = "free"; kind = "break"; why.push(brk[0].label || "Break"); }
      else if (opt.travel) { avail = "free"; kind = "free"; }
      else if (weekend) { avail = "free"; kind = "free"; why.push(holiday ? `${WD[w]} · ${holiday.name}` : WD[w]); }
      else if (holiday && answer !== "classes") {
        avail = "free"; kind = "holiday";
        if (answer === "closed") why.push(`${holiday.name} (your university is closed)`);
        else { sure = false; why.push(`${holiday.name}, a public holiday: check that your university is closed`); }
      }
      else if (!s.classesKnown) { avail = "unknown"; kind = "unknown"; why.push("Add your classes to see if this day is free"); }
      else if (!classes.length) { avail = "free"; kind = "free"; why.push(`No classes on ${WD[w]}s`); }
      else if (lastEnd <= s.leaveAfter) { avail = "partial"; kind = "partial"; freeFrom = lastEnd; why.push(`Free after your ${lastEnd} class`); }
      else { avail = "busy"; kind = "class"; why.push(`Classes until ${lastEnd}`); }

      // 2. Conflicts: reported, never hidden. Trips still reserve their days.
      const conflicts = [];
      if (brk.length && exams.length) conflicts.push({ kind: "exam-in-break", text: `${exams[0].label || "Exams"} falls inside ${brk[0].label || "your break"}` });
      if (brk.length && busy.length) conflicts.push({ kind: "busy-in-break", text: `${busy[0].label || "A busy date"} falls inside ${brk[0].label || "your break"}` });
      if (mark === "free" && (exams.length || busy.length)) conflicts.push({ kind: "free-over-busy", text: `You marked this day free, but it has ${exams.length ? (exams[0].label || "exams") : (busy[0].label || "a busy date")}` });
      if (reserving.length) {
        const t = reserving[0];
        if (exams.length) conflicts.push({ kind: "trip-exam", text: `${t.title} is during ${exams[0].label || "your exams"}`, trip: t.id });
        else if (busy.length) conflicts.push({ kind: "trip-busy", text: `${t.title} is on a busy date (${busy[0].label || "busy"})`, trip: t.id });
        else if (mark === "busy") conflicts.push({ kind: "trip-busy", text: `${t.title} is on a day you marked busy`, trip: t.id });
        else if (classes.length) conflicts.push({ kind: "trip-class", text: `${t.title} misses class (${classes[0].start}–${lastEnd})`, trip: t.id });
        if (reserving.length > 1) conflicts.push({ kind: "trip-trip", text: `${reserving.length} trips on the same day`, trip: t.id });
      }

      const reservedBy = reserving.length ? reserving[0] : null;
      out.push({
        date, dow: w, weekend, past: today ? date < today : false, today: date === today,
        avail, sure, kind, freeFrom, why,
        status: reservedBy ? (reservedBy.status === "booked" ? "booked" : "planned") : kind,
        trips: dayTrips, reservedBy, classes, holiday, holidayAnswer: answer, mark,
        blocks, conflicts,
      });
    }
    return out;
  }

  /* findWindows(days, { from }) -> travel windows: runs of free days (at least two whole days), which may start on a
     day that's free after class ("leave Friday after your 12:00 class"). Days held by a planned or booked trip
     aren't free, so they end a window. Unknown days end it too: we never assume a weekday is free. */
  function findWindows(days, opt) {
    const from = (opt && opt.from) || null;
    const list = days.filter(d => !from || d.date >= from);
    const wins = [];
    let i = 0;
    const usable = d => !d.reservedBy && d.avail === "free";
    while (i < list.length) {
      let start = i, lead = null;
      if (!list[i].reservedBy && list[i].avail === "partial" && i + 1 < list.length && usable(list[i + 1]) && diffDays(list[i].date, list[i + 1].date) === 1) { lead = list[i]; start = i + 1; }
      if (!usable(list[start])) { i++; continue; }
      let j = start;
      while (j + 1 < list.length && usable(list[j + 1]) && diffDays(list[j].date, list[j + 1].date) === 1) j++;
      const run = list.slice(start, j + 1);
      if (run.length >= 2) {
        const all = lead ? [lead, ...run] : run;
        const breaks = [...new Map(run.flatMap(d => d.blocks.filter(b => b.kind === "break")).map(b => [b.id || b.label, b])).values()];
        const holidays = run.filter(d => d.kind === "holiday").map(d => ({ date: d.date, name: d.holiday.name, sure: d.sure, lunar: d.holiday.lunar }));
        const kind = run.length >= 5 ? "break" : run.length >= 3 ? "long" : "weekend";
        const reasons = [];
        breaks.forEach(b => reasons.push(b.label || "Your break"));
        holidays.forEach(h => reasons.push(`${WD[dow(h.date)]}: ${h.name}${h.sure ? "" : " (public holiday, check your university)"}${h.lunar ? ", date may move by a day" : ""}`));
        const noClass = run.filter(d => d.kind === "free" && !d.weekend && d.why[0] && d.why[0].startsWith("No classes")).map(d => WD[d.dow]);
        [...new Set(noClass)].forEach(wd => reasons.push(`No classes on ${wd}`));
        if (run.some(d => d.mark === "free")) reasons.push("Includes a day you marked free");
        if (run.some(d => d.weekend)) reasons.push(run.filter(d => d.weekend).length >= 2 ? "Weekend" : `${WD[run.find(d => d.weekend).dow]}`);
        if (lead) reasons.unshift(`Leave ${WD[lead.dow]} after your ${lead.freeFrom} class`);
        wins.push({
          start: (lead || run[0]).date, end: run[run.length - 1].date, firstFree: run[0].date,
          leadDay: lead ? { date: lead.date, freeFrom: lead.freeFrom } : null,
          fullDays: run.length, kind, sure: run.every(d => d.sure), breaks, holidays, reasons,
        });
      }
      i = j + 1;
    }
    return wins;
  }

  // Numbers for the overview: where we are in the term, what's left, what's planned, what needs attention.
  function summary(days, windows, opt) {
    const today = (opt && opt.today) || null;
    if (!days.length) return null;
    const start = days[0].date, end = days[days.length - 1].date;
    const total = diffDays(start, end) + 1;
    const state = !today ? "now" : today < start ? "before" : today > end ? "after" : "now";
    const dayNo = state === "now" && today ? diffDays(start, today) + 1 : state === "after" ? total : 0;
    const ahead = days.filter(d => !today || d.date >= today);
    const tripIds = new Set(ahead.flatMap(d => d.trips.filter(t => t.status === "planned" || t.status === "booked").map(t => t.id)));
    const ideaIds = new Set(ahead.flatMap(d => d.trips.filter(t => t.status === "idea").map(t => t.id)));
    const blocksAhead = [...new Map(ahead.flatMap(d => d.blocks).filter(b => b.kind === "break").map(b => [b.id || b.label + b.from, b])).values()];
    return {
      state, start, end, total, dayNo,
      week: dayNo ? Math.ceil(dayNo / 7) : 0, weeks: Math.ceil(total / 7),
      daysLeft: state === "before" ? total : state === "after" ? 0 : diffDays(today || start, end),
      weeksLeft: state === "after" ? 0 : Math.ceil((state === "before" ? total : diffDays(today || start, end) + 1) / 7),
      startsIn: state === "before" ? diffDays(today, start) : 0,
      windows: windows.length,
      plannedTrips: tripIds.size, ideas: ideaIds.size,
      nextBreak: blocksAhead.sort((a, b) => a.from.localeCompare(b.from))[0] || null,
      conflicts: ahead.reduce((n, d) => n + d.conflicts.length, 0),
      unknownDays: ahead.filter(d => d.avail === "unknown").length,
      unconfirmedHolidays: ahead.filter(d => d.kind === "holiday" && !d.sure).length,
    };
  }

  // Group days into Monday–Sunday weeks for the timeline (empty slots before the start and after the end).
  function weeks(days) {
    if (!days.length) return [];
    const out = []; let cur = null;
    days.forEach(d => {
      if (!cur || d.dow === 1) { cur = { monday: addDays(d.date, 1 - d.dow), days: new Array(7).fill(null) }; out.push(cur); }
      cur.days[d.dow - 1] = d;
    });
    return out;
  }

  // Weekend plans (old format) -> what the migration will do with each, without doing it. Pure, so it's testable.
  // plans: { "2027-02-13": { cityId, note } | { busy: true, note } }; shared: the person's shared trips
  // [{id, city, extra, start, end, members}] (members > 1). Matching is deliberately strict.
  function planMigration(plans, shared, cityOk) {
    const out = { trips: [], busy: [], linked: [], ambiguous: [], skipped: [] };
    Object.keys(plans && typeof plans === "object" ? plans : {}).sort().forEach(sat => {
      const p = plans[sat];
      if (!isIso(sat) || !p || typeof p !== "object") { out.skipped.push({ sat, why: "not a weekend plan" }); return; }
      const sun = addDays(sat, 1), note = typeof p.note === "string" ? p.note.slice(0, 500) : "";
      if (p.busy) { out.busy.push({ id: "wp:" + sat, kind: "busy", from: sat, to: sun, label: note || "Busy weekend" }); return; }
      if (!p.cityId || (cityOk && !cityOk(p.cityId))) { out.skipped.push({ sat, why: "city no longer in the app", cityId: p.cityId || "" }); return; }
      const overlapping = (shared || []).filter(t => t.members > 1 && isIso(t.start) && t.start <= sun && (isIso(t.end) ? t.end : t.start) >= sat);
      const same = overlapping.filter(t => t.city === p.cityId || (t.extra || []).includes(p.cityId));
      if (same.length === 1 && overlapping.length === 1) { out.linked.push({ sat, sun, cityId: p.cityId, note, tripId: same[0].id }); return; }
      const trip = { clientKey: "wp:" + sat, cityId: p.cityId, start: sat, end: sun, note, status: "planned" };
      out.trips.push(trip);
      if (same.length || overlapping.length) out.ambiguous.push({ sat, cityId: p.cityId, candidates: overlapping.map(t => t.id), why: same.length > 1 ? "more than one shared trip to this city that weekend" : same.length ? "a shared trip to this city overlaps another shared trip that weekend" : "a shared trip to a different city that weekend" });
    });
    return out;
  }

  const api = { DAY, isIso, isTime, addDays, diffDays, dow, todayIn, cleanSchedule, buildDays, findWindows, summary, weeks, planMigration, WD, BLOCK_WORD };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.WQP = api;
})(typeof window !== "undefined" ? window : globalThis);

// Unit tests for planner.js (the semester planner engine). Run: node tools/planner/test_engine.js
// Also run under other computer time zones to prove nothing depends on it:
//   TZ=America/Chicago node tools/planner/test_engine.js ; TZ=Asia/Tokyo node tools/planner/test_engine.js
"use strict";
const path = require("path");
const P = require(path.join(__dirname, "..", "..", "planner.js"));
global.window = {};
require(path.join(__dirname, "..", "..", "holidays.js"));
const H = window.WQ_HOLIDAYS;
const hol = city => H.regions[H.cities[city]];

let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (detail !== undefined ? "  -> " + JSON.stringify(detail) : "")); } };
const day = (days, d) => days.find(x => x.date === d);
const win = (ws, start) => ws.find(w => w.start === start);

// ---------- Barcelona, spring 2026 (Catalan + Barcelona holidays) ----------
const bcn = {
  start: "2026-02-02", end: "2026-06-19", baseCity: "barcelona", classesKnown: true, leaveAfter: "14:00",
  classes: [{ id: "c1", days: [1, 2, 3, 4], start: "10:00", end: "16:00" }, { id: "c2", days: [5], start: "09:00", end: "12:00" }],
  blocks: [
    { id: "b1", kind: "break", from: "2026-03-30", to: "2026-04-06", label: "Easter break" },
    { id: "e1", kind: "exam", from: "2026-06-08", to: "2026-06-19", label: "Final exams" },
  ],
};
let days = P.buildDays({ schedule: bcn, holidays: hol("barcelona"), today: "2026-02-02" });
let ws = P.findWindows(days, { from: "2026-02-02" });
check("Barcelona: the term has every day from start to end", days.length === P.diffDays("2026-02-02", "2026-06-19") + 1 && days[0].date === "2026-02-02" && days.at(-1).date === "2026-06-19");
check("Barcelona: a Monday with classes until 16:00 is a class day", day(days, "2026-02-02").kind === "class" && day(days, "2026-02-02").avail === "busy");
check("Barcelona: Friday (class ends 12:00, leave after 14:00 allowed) is free after class", day(days, "2026-02-06").avail === "partial" && day(days, "2026-02-06").freeFrom === "12:00");
let w = win(ws, "2026-02-06");
check("Barcelona: first weekend window starts Friday after class", w && w.kind === "weekend" && w.end === "2026-02-08" && w.leadDay && w.leadDay.freeFrom === "12:00" && w.reasons[0] === "Leave Friday after your 12:00 class", w);
w = win(ws, "2026-03-27");
check("Barcelona: Easter break makes one long window Fri 27 Mar after class to Mon 6 Apr", w && w.kind === "break" && w.end === "2026-04-06" && w.fullDays === 10 && w.sure, w);
check("Barcelona: Good Friday inside the break is shown as the break, not 'probably'", day(days, "2026-04-03").kind === "break" && day(days, "2026-04-03").sure && day(days, "2026-04-03").holiday.name === "Good Friday");
w = ws.find(x => x.firstFree === "2026-05-01");
check("Barcelona: Labour Day (Fri 1 May) gives a long weekend marked 'probably'", w && w.kind === "long" && w.fullDays === 3 && !w.sure && w.reasons.some(r => r.includes("Labour Day") && r.includes("check your university")), w);
check("Barcelona: Labour Day is a public holiday, not a confirmed day off", day(days, "2026-05-01").kind === "holiday" && !day(days, "2026-05-01").sure);
w = ws.find(x => x.firstFree === "2026-05-23");
check("Barcelona: Whit Monday (25 May, a Barcelona holiday) extends that weekend", w && w.end === "2026-05-25" && w.leadDay && w.leadDay.date === "2026-05-22", w);
check("Barcelona: no window during exams (8–19 Jun), weekends included", !ws.some(x => x.end >= "2026-06-08"));
check("Barcelona: exam days say which exams", day(days, "2026-06-13").kind === "exam" && day(days, "2026-06-13").why[0] === "Final exams");
check("Barcelona: La Mercè (24 Sep) and Sant Joan are outside this term, so absent", !days.some(d => d.holiday && /Merced|San Juan/.test(d.holiday.name)));

// holiday answers
days = P.buildDays({ schedule: Object.assign({}, bcn, { holidays: { "2026-05-01": "closed" } }), holidays: hol("barcelona"), today: "2026-02-02" });
check("Barcelona: student confirms the university is closed on 1 May -> sure", day(days, "2026-05-01").sure && P.findWindows(days).find(x => x.firstFree === "2026-05-01").sure);
days = P.buildDays({ schedule: Object.assign({}, bcn, { holidays: { "2026-05-01": "classes" } }), holidays: hol("barcelona"), today: "2026-02-02" });
check("Barcelona: student says there are classes on 1 May -> Friday class rules apply", day(days, "2026-05-01").avail === "partial");

// ---------- conflicts (nothing hidden) ----------
const withClash = Object.assign({}, bcn, { blocks: bcn.blocks.concat([{ id: "e2", kind: "exam", from: "2026-04-02", to: "2026-04-02", label: "Make-up exam" }, { id: "x1", kind: "busy", from: "2026-04-04", to: "2026-04-04", label: "Family visit" }]) });
const trips = [
  { id: "T1", title: "Porto", status: "planned", start: "2026-06-12", end: "2026-06-14" },
  { id: "T2", title: "Nice", status: "idea", start: "2026-02-14", end: "2026-02-15" },
  { id: "T3", title: "Rome", status: "booked", start: "2026-02-20", end: "2026-02-22" },
  { id: "T4", title: "Lyon", status: "planned", start: "2026-02-21", end: "2026-02-21" },
];
days = P.buildDays({ schedule: withClash, holidays: hol("barcelona"), trips, today: "2026-02-02" });
ws = P.findWindows(days);
check("conflict: an exam inside a break is reported on that day", day(days, "2026-04-02").conflicts.some(c => c.kind === "exam-in-break"));
check("conflict: ...and the exam still makes the day busy (break doesn't hide it)", day(days, "2026-04-02").avail === "busy" && day(days, "2026-04-02").kind === "exam");
check("conflict: a busy date inside a break is reported", day(days, "2026-04-04").conflicts.some(c => c.kind === "busy-in-break"));
check("conflict: the clash splits the break window instead of hiding it", !ws.some(x => x.start <= "2026-04-02" && x.end >= "2026-04-02"));
check("conflict: a planned trip during exams is reported, not allowed to silently override", day(days, "2026-06-12").conflicts.some(c => c.kind === "trip-exam" && c.trip === "T1"));
check("conflict: ...the day still shows the exam and the trip", day(days, "2026-06-12").kind === "exam" && day(days, "2026-06-12").reservedBy.id === "T1");
check("an idea doesn't reserve its dates (weekend of 14 Feb stays a window)", ws.some(x => x.firstFree === "2026-02-14") && !day(days, "2026-02-14").reservedBy);
check("a booked trip reserves its dates (no window 20–22 Feb)", !ws.some(x => x.firstFree <= "2026-02-22" && x.end >= "2026-02-20") && day(days, "2026-02-21").status === "booked");
check("conflict: a booked trip on Friday misses class", day(days, "2026-02-20").conflicts.some(c => c.kind === "trip-class"));
check("conflict: two trips on the same day are reported", day(days, "2026-02-21").conflicts.some(c => c.kind === "trip-trip"));
days = P.buildDays({ schedule: Object.assign({}, bcn, { days: { "2026-06-13": "free" } }), holidays: hol("barcelona"), today: "2026-02-02" });
check("conflict: marking an exam day free is allowed but reported", day(days, "2026-06-13").avail === "free" && day(days, "2026-06-13").conflicts.some(c => c.kind === "free-over-busy"));

// ---------- Prague, autumn 2026, no timetable entered ----------
const prg = { start: "2026-09-21", end: "2026-12-18", baseCity: "prague", classesKnown: false };
days = P.buildDays({ schedule: prg, holidays: hol("prague"), today: "2026-09-21" });
ws = P.findWindows(days);
check("Prague: with no timetable, weekdays are unknown, never assumed free", day(days, "2026-09-22").avail === "unknown" && day(days, "2026-09-25").avail === "unknown");
check("Prague: windows are only weekends and holidays", ws.every(x => P.dow(x.firstFree) >= 6 || days.find(d => d.date === x.firstFree).kind === "holiday"));
w = ws.find(x => x.firstFree === "2026-09-26");
check("Prague: St Wenceslas (Mon 28 Sep) makes a 3-day weekend, 'probably'", w && w.end === "2026-09-28" && w.kind === "long" && !w.sure, w);
check("Prague: 28 Oct (Wednesday holiday) alone is not a window", !ws.some(x => x.firstFree === "2026-10-28"));
check("Prague: 17 Nov (Tuesday holiday) alone is not a window", !ws.some(x => x.firstFree === "2026-11-17"));
check("Prague: 12 windows: every weekend 26 Sep–13 Dec, one of them a long weekend", ws.length === 12 && ws.filter(x => x.kind === "long").length === 1, ws.length);
days = P.buildDays({ schedule: Object.assign({}, prg, { holidays: { "2026-09-28": "classes" } }), holidays: hol("prague"), today: "2026-09-21" });
check("Prague: if the student says there are classes on 28 Sep, it's back to unknown", day(days, "2026-09-28").avail === "unknown");

// ---------- Rabat, spring 2026 (holidays set by the moon) ----------
const rab = { start: "2026-02-16", end: "2026-06-26", baseCity: "rabat", classesKnown: true, classes: [{ id: "c", days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }] };
days = P.buildDays({ schedule: rab, holidays: hol("rabat"), today: "2026-02-16" });
ws = P.findWindows(days);
w = ws.find(x => x.firstFree === "2026-03-20");
check("Rabat: Eid al-Fitr (Fri 20 Mar) gives a long weekend", w && w.fullDays === 3 && !w.sure, w);
check("Rabat: ...and says the date may move by a day", w && w.reasons.some(r => r.includes("date may move by a day")), w && w.reasons);
check("Rabat: Eid al-Adha (Wed 27 May) is a holiday but not a window on its own", day(days, "2026-05-27").kind === "holiday" && !ws.some(x => x.firstFree === "2026-05-27"));
check("Rabat: Labour Day (Fri 1 May) long weekend", ws.some(x => x.firstFree === "2026-05-01" && x.fullDays === 3));
check("Rabat: a Friday with classes until 17:00 is not free after class", day(days, "2026-02-20").avail === "busy");

// ---------- time zones and daylight saving ----------
check("today in Madrid just after midnight local (23:30 UTC, 28 Mar) is 29 Mar", P.todayIn("Europe/Madrid", Date.UTC(2026, 2, 28, 23, 30)) === "2026-03-29");
check("today in Madrid on 25 Oct 2026 at 22:30 UTC (after the change, UTC+1) is 25 Oct", P.todayIn("Europe/Madrid", Date.UTC(2026, 9, 25, 22, 30)) === "2026-10-25");
check("today in Madrid on 25 Oct 2026 at 23:30 UTC is 26 Oct", P.todayIn("Europe/Madrid", Date.UTC(2026, 9, 25, 23, 30)) === "2026-10-26");
check("Casablanca during Ramadan (UTC+0): 1 Mar 23:30 UTC is still 1 Mar", P.todayIn("Africa/Casablanca", Date.UTC(2026, 2, 1, 23, 30)) === "2026-03-01");
check("Casablanca after Ramadan (UTC+1): 1 Apr 23:30 UTC is already 2 Apr", P.todayIn("Africa/Casablanca", Date.UTC(2026, 3, 1, 23, 30)) === "2026-04-02");
check("a Chicago student checking Barcelona at 18:00 Chicago time on 28 Mar sees Barcelona's 29 Mar", P.todayIn("Europe/Madrid", Date.parse("2026-03-28T18:00:00-05:00")) === "2026-03-29");
check("an unknown time zone falls back to UTC instead of failing", P.todayIn("Not/AZone", Date.UTC(2026, 0, 1, 12)) === "2026-01-01");
const dst = P.buildDays({ schedule: { start: "2026-03-23", end: "2026-04-05", classesKnown: true, classes: [{ days: [1], start: "10:00", end: "12:00" }] } });
check("across the March change: 14 days, Mondays before and after both 10:00–12:00", dst.length === 14 && day(dst, "2026-03-23").classes[0].start === "10:00" && day(dst, "2026-03-30").classes[0].start === "10:00");
const dst2 = P.buildDays({ schedule: { start: "2026-10-19", end: "2026-11-01", classesKnown: true, classes: [{ days: [1], start: "10:00", end: "12:00" }] } });
check("across the October change: 14 days, 26 Oct is a Monday with its class", dst2.length === 14 && day(dst2, "2026-10-26").dow === 1 && day(dst2, "2026-10-26").classes.length === 1);
check("weekday maths is the same in every computer time zone (process TZ=" + (process.env.TZ || "default") + ")", P.dow("2026-03-29") === 7 && P.dow("2026-10-26") === 1 && P.addDays("2026-03-28", 1) === "2026-03-29" && P.addDays("2026-10-24", 2) === "2026-10-26");

// ---------- countdown ----------
days = P.buildDays({ schedule: bcn, holidays: hol("barcelona"), today: "2026-03-11" });
let sm = P.summary(days, P.findWindows(days, { from: "2026-03-11" }), { today: "2026-03-11" });
check("countdown: 11 Mar is day 38, week 6 of 20", sm.state === "now" && sm.dayNo === 38 && sm.week === 6 && sm.weeks === 20, sm);
check("countdown: 100 days and 15 weeks left (counting today's week)", sm.daysLeft === 100 && sm.weeksLeft === 15, sm);
check("countdown: next break is the Easter break", sm.nextBreak && sm.nextBreak.label === "Easter break");
sm = P.summary(days, [], { today: "2026-01-20" });
check("countdown: before the term it counts down to the start (13 days)", sm.state === "before" && sm.startsIn === 13);
sm = P.summary(days, [], { today: "2026-07-01" });
check("countdown: after the term it says so", sm.state === "after" && sm.daysLeft === 0 && sm.weeksLeft === 0);
days = P.buildDays({ schedule: bcn, holidays: hol("barcelona"), trips, today: "2026-02-02" });
sm = P.summary(days, P.findWindows(days), { today: "2026-02-02" });
check("overview counts planned/booked trips ahead (3) and ideas (1) separately", sm.plannedTrips === 3 && sm.ideas === 1, sm);

// ---------- travellers ----------
days = P.buildDays({ schedule: { start: "2026-07-01", end: "2026-07-10" }, travel: true });
check("a traveller's days are all theirs (no classes, none unknown)", days.every(d => d.avail === "free"));

// ---------- bad data never breaks it ----------
check("no dates -> no days, no crash", P.buildDays({ schedule: {} }).length === 0);
const messy = P.cleanSchedule({ start: "2026-05-01", end: "2026-02-01", classes: [{ days: [9], start: "25:00", end: "x" }, { days: [1], start: "12:00", end: "11:00" }], blocks: [{ kind: "party", from: "x" }, { kind: "exam", from: "2026-03-01", to: "2026-02-01" }], days: { "bad": "free", "2026-03-02": "maybe" } });
check("bad data is cleaned: dates swapped, junk classes/blocks/answers dropped", messy.start === "2026-02-01" && messy.end === "2026-05-01" && messy.classes.length === 0 && messy.blocks.length === 1 && messy.blocks[0].to === "2026-03-01" && Object.keys(messy.days).length === 0);

// ---------- migration plan ----------
const shared = [
  { id: "S1", city: "porto", extra: [], start: "2027-02-12", end: "2027-02-14", members: 3 },
  { id: "S2", city: "rome", extra: [], start: "2027-03-06", end: "2027-03-07", members: 2 },
  { id: "S3", city: "rome", extra: [], start: "2027-03-07", end: "2027-03-08", members: 2 },
  { id: "S4", city: "nice", extra: [], start: "2027-04-03", end: "2027-04-04", members: 2 },
  { id: "S5", city: "lyon", extra: [], start: "2027-05-01", end: "2027-05-02", members: 1 },
];
const plans = {
  "2027-02-13": { cityId: "porto", note: "Book the Livraria" },
  "2027-03-06": { cityId: "rome" },
  "2027-04-03": { cityId: "lyon" },
  "2027-05-01": { cityId: "lyon" },
  "2027-05-08": { busy: true, note: "Exams prep" },
  "2027-05-15": { cityId: "atlantis" },
  "garbage": { cityId: "paris" },
};
const mp = P.planMigration(plans, shared, id => id !== "atlantis");
check("migration: an unambiguous match to one shared trip is linked, not copied", mp.linked.length === 1 && mp.linked[0].tripId === "S1" && mp.linked[0].note === "Book the Livraria");
check("migration: two shared Rome trips that weekend -> personal trip kept + flagged, not merged", mp.trips.some(t => t.clientKey === "wp:2027-03-06") && mp.ambiguous.some(a => a.sat === "2027-03-06" && a.candidates.length === 2));
check("migration: a shared trip to another city that weekend -> personal trip kept + flagged", mp.trips.some(t => t.clientKey === "wp:2027-04-03") && mp.ambiguous.some(a => a.sat === "2027-04-03"));
check("migration: a one-person 'shared' trip doesn't count as shared", mp.trips.some(t => t.clientKey === "wp:2027-05-01") && !mp.ambiguous.some(a => a.sat === "2027-05-01"));
check("migration: 'busy' becomes a busy date range Sat–Sun with its note", mp.busy.length === 1 && mp.busy[0].from === "2027-05-08" && mp.busy[0].to === "2027-05-09" && mp.busy[0].label === "Exams prep");
check("migration: a city the app no longer has is reported, not lost silently", mp.skipped.some(s => s.cityId === "atlantis"));
check("migration: a malformed key is reported", mp.skipped.some(s => s.sat === "garbage"));
check("migration: every plan is accounted for exactly once", mp.trips.length + mp.busy.length + mp.linked.length + mp.skipped.length === Object.keys(plans).length);
check("migration: running the plan twice gives the same result", JSON.stringify(P.planMigration(plans, shared, id => id !== "atlantis")) === JSON.stringify(mp));
check("migration: trips keep Sat–Sun dates, the note and a fixed key", mp.trips.every(t => t.clientKey === "wp:" + t.start && t.end === P.addDays(t.start, 1) && t.status === "planned"));

console.log(`\n${pass} of ${pass + fail} checks passed (TZ=${process.env.TZ || "default"})`);
process.exit(fail ? 1 : 0);

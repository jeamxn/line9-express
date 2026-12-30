import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepare, plan, serviceClock, dayTypeOf, fmt } from "../docs/js/planner.js";

const data = JSON.parse(readFileSync(new URL("../docs/data/line9.json", import.meta.url)));
const model = prepare(data);
// station codes: 4101 Gaehwa ... 4138 VHS Medical Center
const idx = (code) => model.stations.findIndex((s) => s.code === code);
const GAEHWA = idx("4101"), JEUNGMI = idx("4108"), GAYANG = idx("4107"), DANGSAN = idx("4113");
const YEOUIDO = idx("4115"), EXPRESS_BUS = idx("4123"), SAPYEONG = idx("4124"), SINNONHYEON = idx("4125");

// Independent check: event-based Dijkstra with unlimited transfers.
function dijkstra(trips, from, to, time, transferSec) {
  const best = new Map([[from, time]]);
  const onTrip = new Map();
  const done = new Set();
  for (;;) {
    let s = null, t = Infinity;
    for (const [st, v] of best) if (!done.has(st) && v < t) { s = st; t = v; }
    if (s == null) break;
    done.add(s);
    if (s === to) return t;
    for (const trip of trips) {
      const i = trip.pos.get(s);
      if (i == null) continue;
      const st = trip.stops[i];
      const ready = t + (s === from ? 0 : transferSec);
      if (st.dep == null || st.dep < ready) continue;
      if ((onTrip.get(trip) ?? Infinity) <= i) continue;
      onTrip.set(trip, i);
      for (let j = i + 1; j < trip.stops.length; j++) {
        const x = trip.stops[j];
        const a = x.arr ?? x.dep;
        if (a < (best.get(x.st) ?? Infinity)) best.set(x.st, a);
      }
    }
  }
  return null;
}

function checkJourney(q, j) {
  assert.ok(j.legs.length >= 1);
  assert.equal(j.legs[0].boardStation, q.from);
  assert.equal(j.legs.at(-1).alightStation, q.to);
  assert.ok(j.legs[0].dep >= q.time);
  for (let i = 0; i < j.legs.length; i++) {
    const l = j.legs[i];
    const b = l.trip.pos.get(l.boardStation), a = l.trip.pos.get(l.alightStation);
    assert.ok(b != null && a != null && b < a, "leg uses the trip's own stops");
    assert.equal(l.trip.stops[b].dep, l.dep);
    if (i > 0) {
      assert.equal(j.legs[i - 1].alightStation, l.boardStation);
      assert.ok(l.dep >= j.legs[i - 1].arr + (q.transferSec ?? 0), "transfer is catchable");
    }
  }
}

let seed = 42;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };

test("best arrival matches an independent Dijkstra (600 random queries)", () => {
  const n = model.stations.length;
  for (let k = 0; k < 600; k++) {
    const from = rnd(n);
    let to = rnd(n);
    if (to === from) to = (to + 1) % n;
    const day = ["DAY", "SAT", "END"][rnd(3)];
    const time = 5 * 3600 + rnd(19 * 3600);
    const transferSec = [0, 30, 60][rnd(3)];
    const q = { from, to, day, time, transferSec, maxRides: 8 };
    const r = plan(model, q);
    const trips = model.days[day][from < to ? "UP" : "DOWN"];
    const ref = dijkstra(trips, from, to, time, transferSec);
    if (ref == null) { assert.ok(r.error, `expected no route ${JSON.stringify(q)}`); continue; }
    assert.equal(r.best.arr, ref, JSON.stringify(q));
    checkJourney(q, r.best);
    for (const d of r.departures) if (d.journey) checkJourney(q, d.journey);
    for (const d of r.departures) if (d.journey) assert.ok(r.best.arr <= d.journey.arr);
  }
});

test("three rides are enough on line 9 (same as unlimited)", () => {
  const n = model.stations.length;
  for (let k = 0; k < 300; k++) {
    const from = rnd(n);
    let to = rnd(n);
    if (to === from) to = (to + 1) % n;
    const q = { from, to, day: "DAY", time: 6 * 3600 + rnd(16 * 3600) };
    const a = plan(model, { ...q, maxRides: 3 });
    const b = plan(model, { ...q, maxRides: 8 });
    if (a.error || b.error) continue;
    assert.equal(a.best.arr, b.best.arr, JSON.stringify(q));
  }
});

test("express station to express station on a weekday morning", () => {
  const r = plan(model, { from: GAYANG, to: SINNONHYEON, day: "DAY", time: 8 * 3600 });
  assert.ok(!r.error);
  assert.ok(r.firstExpress && r.firstLocal);
  const e = r.firstExpress.journey, l = r.firstLocal.journey;
  assert.ok(e.arr - r.firstExpress.dep < l.arr - r.firstLocal.dep);
});

test("local-only stations can still use an express in the middle", () => {
  // somewhere during the day, a local -> express -> local ride beats staying on the local
  let found = null;
  for (let t = 6 * 3600; t < 23 * 3600 && !found; t += 300) {
    const r = plan(model, { from: JEUNGMI, to: SAPYEONG, day: "DAY", time: t });
    if (r.error) continue;
    if (r.best.legs.some((l) => l.express)) found = r;
    if (r.firstLocal) assert.ok(r.best.arr <= r.firstLocal.journey.arr);
  }
  assert.ok(found, "an express leg is used at least once");
  assert.equal(found.best.legs[0].express, false);
  assert.equal(found.best.legs.at(-1).express, false);
});

test("same station and direction", () => {
  assert.equal(plan(model, { from: 3, to: 3, day: "DAY", time: 0 }).error, "same");
  assert.equal(plan(model, { from: GAEHWA, to: DANGSAN, day: "DAY", time: 8 * 3600 }).dir, "UP");
  assert.equal(plan(model, { from: DANGSAN, to: GAEHWA, day: "DAY", time: 8 * 3600 }).dir, "DOWN");
});

test("after midnight uses the previous service day", () => {
  const { sec, day } = serviceClock(new Date(2026, 10, 15, 0, 30)); // Sun 00:30
  assert.equal(sec, 24.5 * 3600);
  assert.equal(dayTypeOf(day), "SAT");
  assert.equal(fmt(sec), "00:30");
  const r = plan(model, { from: YEOUIDO, to: EXPRESS_BUS, day: "SAT", time: 23.5 * 3600 });
  assert.ok(!r.error);
});

test("weekday timetable is the 2026-11-16 revision", () => {
  const { UP, DOWN } = model.days.DAY;
  assert.equal(UP.length + DOWN.length, 500);
  // Gayang towards VHS Medical Center, 06:00-06:59: two expresses for every local
  const at6 = UP.map((t) => [t.express, t.stops[t.pos.get(GAYANG)]?.dep]).filter(([, d]) => d >= 6 * 3600 && d < 7 * 3600);
  assert.equal(at6.filter(([x]) => x).length, 10);
  assert.equal(at6.filter(([x]) => !x).length, 5);
});

test("every train runs forward in time and in space", () => {
  for (const dirs of Object.values(model.days)) {
    for (const [dir, trips] of Object.entries(dirs)) {
      for (const t of trips) {
        const times = t.stops.flatMap((s) => [s.arr, s.dep]).filter((v) => v != null);
        assert.ok(times.every((v, i) => i === 0 || v >= times[i - 1]), t.id);
        assert.ok(t.stops.every((s, i) => i === 0 || (dir === "UP" ? s.st > t.stops[i - 1].st : s.st < t.stops[i - 1].st)), t.id);
      }
    }
  }
});

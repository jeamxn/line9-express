// Line 9 express-vs-local planner.
// Works in the browser and in Node (pure functions, no DOM).

export const DAY_TYPES = ["DAY", "SAT", "END"];

/** Build a model from docs/data/line9.json. */
export function prepare(data) {
  const days = {};
  for (const day of DAY_TYPES) {
    let raw = data.days[day];
    if (typeof raw === "string") raw = data.days[raw];
    if (!raw) continue;
    days[day] = {};
    for (const dir of ["UP", "DOWN"]) {
      days[day][dir] = (raw[dir] || []).map((t) => {
        const stops = [];
        for (let i = 0; i < t.s.length; i += 3) {
          const arr = t.s[i + 1] >= 0 ? t.s[i + 1] : null;
          const dep = t.s[i + 2] >= 0 ? t.s[i + 2] : null;
          stops.push({ st: t.s[i], arr, dep });
        }
        const pos = new Map(stops.map((s, i) => [s.st, i]));
        return { id: t.id, express: t.x === 1, from: t.from, to: t.to, stops, pos };
      });
    }
  }
  return { stations: data.stations, days, source: data.source, sourceUrl: data.sourceUrl };
}

const arrivalOf = (s) => (s.arr ?? s.dep);

/**
 * Round-based earliest-arrival search on one direction of a single line.
 * Returns the best journey for each number of rides (1..maxRides), or null.
 *
 * opts.firstTrip: only allow this trip as the first ride ("what if I board this train?")
 */
function search(trips, from, to, time, { transferSec = 0, maxRides = 3, firstTrip = null } = {}) {
  const INF = Infinity;
  // labels[k][station] = earliest arrival using at most k rides
  const labels = [new Map([[from, time]])];
  const parents = [];
  const results = [];

  for (let k = 1; k <= maxRides; k++) {
    const prev = labels[k - 1];
    const cur = new Map(prev);
    const par = new Map();
    for (const trip of trips) {
      if (k === 1 && firstTrip && trip !== firstTrip) continue;
      let boarded = -1;
      for (let i = 0; i < trip.stops.length; i++) {
        const s = trip.stops[i];
        if (boarded >= 0) {
          const a = arrivalOf(s);
          if (a != null && a < (cur.get(s.st) ?? INF)) {
            cur.set(s.st, a);
            par.set(s.st, { trip, board: boarded, alight: i });
          }
        }
        if (boarded < 0 && s.dep != null && prev.has(s.st)) {
          if (k > 1 && s.st === from) continue; // never "transfer" at the origin
          const ready = prev.get(s.st) + (k > 1 ? transferSec : 0);
          if (s.dep >= ready) boarded = i;
        }
      }
    }
    labels.push(cur);
    parents.push(par);
    if (par.has(to)) results[k] = rebuild(parents, k, from, to);
  }
  return results;
}

function rebuild(parents, k, from, to) {
  const legs = [];
  let st = to;
  for (let r = k; r >= 1; r--) {
    const p = parents[r - 1].get(st);
    if (!p) continue; // this station was already reached with fewer rides
    const b = p.trip.stops[p.board];
    const a = p.trip.stops[p.alight];
    legs.unshift({
      trip: p.trip,
      id: p.trip.id,
      express: p.trip.express,
      boardStation: b.st,
      alightStation: a.st,
      dep: b.dep,
      arr: arrivalOf(a),
      terminus: p.trip.to,
    });
    st = b.st;
    if (st === from) break;
  }
  return toJourney(legs);
}

function toJourney(legs) {
  if (!legs.length) return null;
  return {
    dep: legs[0].dep,
    arr: legs[legs.length - 1].arr,
    rides: legs.length,
    transfers: legs.length - 1,
    legs,
  };
}

function better(a, b) {
  // earlier arrival wins, then fewer transfers, then later departure (less waiting)
  if (!a) return b;
  if (!b) return a;
  if (a.arr !== b.arr) return a.arr < b.arr ? a : b;
  if (a.transfers !== b.transfers) return a.transfers < b.transfers ? a : b;
  return a.dep >= b.dep ? a : b;
}

function bestOf(results) {
  let best = null;
  for (const j of results) if (j) best = better(best, j);
  return best;
}

export function directionOf(from, to) {
  return from < to ? "UP" : "DOWN";
}

/**
 * Plan a trip.
 * @param model   result of prepare()
 * @param q       { from, to, day: "DAY"|"SAT"|"END", time: seconds since service-day 00:00,
 *                  transferSec?, horizonSec?, maxRides? }
 */
export function plan(model, q) {
  const { from, to, day, time } = q;
  const transferSec = q.transferSec ?? 0;
  const horizonSec = q.horizonSec ?? 45 * 60;
  const maxRides = q.maxRides ?? 3;
  if (from === to) return { error: "same" };
  const dir = directionOf(from, to);
  const trips = model.days[day]?.[dir];
  if (!trips) return { error: "noday" };

  const opts = { transferSec, maxRides };
  const overall = search(trips, from, to, time, opts);
  const best = bestOf(overall);
  if (!best) return { error: "none", dir };

  // Trains you can board at the origin, in departure order.
  const boardable = trips
    .filter((t) => {
      const i = t.pos.get(from);
      if (i == null) return false;
      const s = t.stops[i];
      return s.dep != null && s.dep >= time && i < t.stops.length - 1;
    })
    .sort((a, b) => a.stops[a.pos.get(from)].dep - b.stops[b.pos.get(from)].dep);

  const departures = [];
  for (const trip of boardable) {
    const dep = trip.stops[trip.pos.get(from)].dep;
    if (departures.length >= 3 && dep > time + horizonSec) break;
    if (departures.length >= 8) break;
    const j = bestOf(search(trips, from, to, time, { ...opts, firstTrip: trip }));
    const direct = trip.pos.has(to) && trip.pos.get(to) > trip.pos.get(from);
    departures.push({ trip, id: trip.id, express: trip.express, dep, terminus: trip.to, direct, journey: j });
  }

  const firstTrain = departures[0] || null;
  const firstLocal = departures.find((d) => !d.express && d.direct) || null;
  const firstExpress = departures.find((d) => d.express && d.direct) || null;

  // Verdict: take the train that comes first, or wait for a later one?
  let verdict = null;
  if (firstTrain && firstTrain.journey) {
    const gain = firstTrain.journey.arr - best.arr;
    verdict = {
      takeFirst: best.legs[0].trip === firstTrain.trip || gain <= 0,
      gainSec: Math.max(0, gain),
      first: firstTrain,
    };
  }

  return { dir, best, byRides: overall.map((j) => j || null), departures, firstTrain, firstLocal, firstExpress, verdict };
}

// ---- time helpers ----

/** Service day starts at 04:00; before that we are still on yesterday's timetable. */
export const SERVICE_DAY_START = 4 * 3600;

export function serviceClock(date) {
  const d = new Date(date);
  let sec = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  const day = new Date(d);
  if (sec < SERVICE_DAY_START) {
    sec += 86400;
    day.setDate(day.getDate() - 1);
  }
  return { sec, day };
}

export function dayTypeOf(date) {
  const w = new Date(date).getDay();
  return w === 0 ? "END" : w === 6 ? "SAT" : "DAY";
}

export function fmt(sec, withSec = false) {
  if (sec == null) return "-";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600) % 24;
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const hm = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return withSec ? `${hm}:${String(r).padStart(2, "0")}` : hm;
}

export function fmtDur(sec) {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

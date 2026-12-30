"""Fill in seconds for a timetable that is only published to the minute.

Each train gets the run and dwell times of the most similar train in an older timetable that
has seconds, then a small dynamic programme picks 5-second steps so that
  - every arrival and departure stays inside its published minute,
  - run and dwell times stay as close as possible to the older train's,
  - trains in the same direction keep their order and about 50 s between them,
  - times that are known exactly are used as they are.
"""
from collections import defaultdict
from statistics import median

STEP, SLOTS, GAP = 5, 12, 50
INF = float("inf")


def events(stops):
    return [((st, kind), v) for st, a, d in stops for kind, v in (("a", a), ("d", d)) if v is not None]


def closest_shape(trip, evs, shapes):
    """Seconds of the older train whose pattern, shifted in time, fits these minutes best."""
    best = (INF, None)
    for x, old in shapes:
        if x != trip["x"] or any(k not in old for k, _ in evs):
            continue
        off = [m * 60 + 30 - old[k] for k, m in evs]
        shift = median(off)
        miss = sum(max(0, abs(o - shift) - 30) for o in off) + abs(shift) / 180
        if miss < best[0]:
            best = (miss, [old[k] for k, _ in evs])
    if best[1] is None:
        raise SystemExit(f"no older train runs like {trip['id']}")
    return best[1]


def fill_direction(trips, shapes, known, direction):
    evs = {t["id"]: events(t["stops"]) for t in trips}
    minutes = {no: dict(e) for no, e in evs.items()}
    shape = {t["id"]: closest_shape(t, evs[t["id"]], shapes) for t in trips}
    placed = defaultdict(dict)  # event -> {train: seconds}
    ahead_memo = {}
    onward = 1 if direction == "UP" else -1

    def ahead(no, other, key):
        """Does `no` come first at this event? Same minute: see who is first at the next (or previous) one."""
        memo = (no, other, key)
        if memo not in ahead_memo:
            a, b = minutes[no], minutes[other]
            ahead_memo[memo] = a[key] < b[key]
            if a[key] == b[key]:
                st, kind = key
                step, kinds = (onward, "ad") if kind == "d" else (-onward, "da")
                for i in range(1, 38):
                    pair = next(((a[k], b[k]) for k in ((st + step * i, c) for c in kinds)
                                 if k in a and k in b and a[k] != b[k]), None)
                    if pair:
                        ahead_memo[memo] = pair[0] < pair[1]
                        break
        return ahead_memo[memo]

    def penalty(no, key, t, spaced):
        exact = known.get((direction, no, *key))
        cost = 0 if exact in (None, t) else 1e7
        if spaced:
            for other, u in placed[key].items():
                if other != no and abs(u - t) < GAP * 2:
                    gap = u - t if ahead(no, other, key) else t - u
                    if gap < GAP:
                        cost += 3 * (GAP - gap) ** 2 + 500
        return cost

    def place(no, spaced):
        ev, want = evs[no], shape[no]
        costs = [penalty(no, ev[0][0], ev[0][1] * 60 + q * STEP, spaced) for q in range(SLOTS)]
        back = [None]
        for i in range(1, len(ev)):
            (key, m), (pkey, pm) = ev[i], ev[i - 1]
            shortest = 20 if key[0] == pkey[0] else 45
            row, links = [], []
            for q in range(SLOTS):
                t, best = m * 60 + q * STEP, (INF, 0)
                for p in range(SLOTS):
                    dur = t - pm * 60 - p * STEP
                    if dur >= shortest:
                        e = abs(dur - (want[i] - want[i - 1]))
                        best = min(best, (costs[p] + (e * e if e < 60 else 120 * e - 3600), p))
                row.append(best[0] + penalty(no, key, t, spaced))
                links.append(best[1])
            costs = row
            back.append(links)
        low = min(costs)
        if low == INF:
            raise SystemExit(f"cannot place {no}")
        ties = [q for q, c in enumerate(costs) if c == low]
        q = ties[len(ties) // 2]
        for i in range(len(ev) - 1, -1, -1):
            placed[ev[i][0]][no] = ev[i][1] * 60 + q * STEP
            if i:
                q = back[i][q]

    order = [t["id"] for t in sorted(trips, key=lambda t: evs[t["id"]][0][1])]
    for spaced in (False, True, True, True, True, True, True):
        for no in order:
            place(no, spaced)
    return [{**t, "stops": [(st, placed[st, "a"].get(t["id"]), placed[st, "d"].get(t["id"]))
                            for st, _, _ in t["stops"]]} for t in trips]


def fill_seconds(trips, shape_days, known):
    """trips: {direction: [trip with minutes]}; shape_days: older {direction: [trip with seconds]}."""
    return {direction: fill_direction(
        ts, [(t["x"], dict(events(t["stops"]))) for day in shape_days for t in day[direction]], known, direction)
        for direction, ts in trips.items()}

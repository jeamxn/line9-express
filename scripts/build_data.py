#!/usr/bin/env python3
"""Build docs/data/line9.json from the public Line 9 timetables.

Usage:
  python3 scripts/build_data.py            # download (cached in .cache/) + build + check
  python3 scripts/build_data.py path.csv   # build everything from one official CSV instead
                                           # (use this once the open dataset includes the
                                           #  2026-11-16 weekday revision)

Where the numbers come from (see README > Data):
  weekday   Seoul Metro's per-train pages, published to the minute. Seconds are filled in
            by scripts/seconds.py and never leave the published minute.
  weekend   the open-data CSV of 2025-09-30, which is what the operator still runs.
  check     every departure is compared with the operator's own site (metro9.co.kr);
            the build stops if a single one differs.

Only the Python standard library is used.
"""
import csv
import http.cookiejar
import io
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter, OrderedDict, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from seconds import fill_seconds

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data" / "line9.json"
CACHE = ROOT / ".cache"
WEEKDAY_FROM = "2026-11-16"
CODES = [str(c) for c in range(4101, 4139)]  # 4101 개화 ... 4138 중앙보훈병원
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) line9-express-data-builder"}

DATA_GO_PK = "15098251"  # 서울교통공사_서울 도시철도 열차운행시각표
DATA_GO_DETAIL = "uddi:895a541f-19c4-4457-a330-99ae77b0dc4b"
SEOUL_METRO = "http://www.seoulmetro.co.kr/kr/"
METRO9 = "https://www.metro9.co.kr/prog/subwayTm/kor/sub01_02/"
# Stations whose departure lists together contain every train.
LIST_STATIONS = ("4101", "4107", "4113", "4125", "4131", "4138")


# ---- download ----

def cached(name: str, load) -> bytes:
    path = CACHE / name
    if not path.exists() or path.stat().st_size == 0:
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(4):
            try:
                body = load()
                break
            except OSError:
                if attempt == 3:
                    raise
                time.sleep(2 * (attempt + 1))
        path.write_bytes(body)
    return path.read_bytes()


def fetch(url: str, form: dict | None = None) -> bytes:
    data = urllib.parse.urlencode(form).encode() if form is not None else None
    return urllib.request.urlopen(urllib.request.Request(url, data=data, headers=UA), timeout=300).read()


def download_data_go() -> bytes:
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    opener.addheaders = list(UA.items())
    info = json.load(opener.open(
        "https://www.data.go.kr/tcs/dss/selectFileDataDownload.do"
        f"?publicDataPk={DATA_GO_PK}&publicDataDetailPk={DATA_GO_DETAIL}&fileDetailSn=1", timeout=60))
    return opener.open(
        f"https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId={info['atchFileId']}&fileDetailSn=1",
        timeout=300).read()


def download_seoul_open_data() -> bytes:
    return fetch("https://datafile.seoul.go.kr/bigfile/iot/inf/nio_download.do?&useCache=false",
                {"infId": "OA-22522", "seqNo": "1", "seq": "1", "infSeq": "2"})


# ---- open-data CSV ----

def decode(raw: bytes) -> str:
    for enc in ("utf-8-sig", "cp949"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            pass
    raise SystemExit("cannot decode CSV")


def secs(v: str):
    v = (v or "").strip()
    if not v:
        return None
    h, m, s = ([int(x) for x in v.split(":")] + [0])[:3]
    return (h + 24 if h < 4 else h) * 3600 + m * 60 + s  # the service day runs past midnight


def read_csv(raw: bytes) -> list[dict]:
    """Both releases of the dataset (Korean and English headers) as plain rows."""
    names = {
        "line": ("호선", "LINE"), "code": ("역사코드", "SI_ID"), "station": ("역사명", "STATION_NM"),
        "day": ("주중주말", "WEEKTAG"), "dir": ("방향", "INOUTTAG"), "id": ("열차코드", "TRAIN_NO"),
        "arr": ("열차도착시간", "STT"), "dep": ("열차출발시간", "EDT"),
        "from": ("출발역", "ST_STT_NM"), "to": ("도착역", "ED_STT_NM"),
    }
    rows = []
    for r in csv.DictReader(io.StringIO(decode(raw))):
        row = {k: next(r[c] for c in cols if c in r).strip() for k, cols in names.items()}
        if row["line"] == "9" and row["day"] in ("DAY", "SAT", "END"):
            rows.append(row)
    if not rows:
        raise SystemExit("no line 9 rows")
    return rows


def csv_trips(rows: list[dict]) -> dict:
    """{day: {direction: [trip]}}; a trip has id, x (express), from, to and stops [(station, arr, dep)]."""
    grouped = defaultdict(dict)
    for r in rows:
        t = grouped[r["day"], r["dir"]].setdefault(
            r["id"], {"id": r["id"], "x": int(r["id"].startswith("E")), "from": r["from"], "to": r["to"], "at": {}})
        st = CODES.index(r["code"])
        if st in t["at"]:
            raise SystemExit(f"duplicate stop {r}")
        a, d = secs(r["arr"]), secs(r["dep"])
        if a is not None and d is not None and d < a:
            d = a  # the source has a few rows where departure < arrival
        t["at"][st] = (a, d)
    days = {}
    for (day, direction), by_id in grouped.items():
        for t in by_id.values():
            at = t.pop("at")
            t["stops"] = [(st, *at[st]) for st in sorted(at, reverse=direction == "DOWN")]
        days.setdefault(day, {})[direction] = list(by_id.values())
    return days


def repair(trips: list[dict], official: dict, direction: str) -> None:
    """One late train (C9199) jumps back in time halfway in the 2025-09-30 file.

    From the jump on, rerun it with the run and dwell times of the closest train that covers the same stops.
    The times before the jump are rounded to 30 s, so allow that much to land in the operator's minutes.
    """
    for t in trips:
        stops = t["stops"]
        bad = next((i for i in range(1, len(stops)) if stops[i][1] < stops[i - 1][2]), None)
        if bad is None:
            continue
        need = [s[0] for s in stops[bad - 1:]]
        start = stops[bad - 1][2]
        others = [{s[0]: s for s in o["stops"]} for o in trips if o is not t and o["x"] == t["x"]]
        others = [o for o in others if all(st in o for st in need) and o[need[0]][2] is not None]
        like = min(others, key=lambda o: abs(o[need[0]][2] - start))
        shift = start - like[need[0]][2]
        nudge = next((n for n in sorted(range(-30, 31, 5), key=abs) if all(
            ((like[st][2] + shift + n) // 60, t["x"]) in official[direction, st] for st in need[1:-1])), None)
        if nudge is None:
            raise SystemExit(f"cannot repair {t['id']}")
        shift += nudge
        for i in range(bad, len(stops)):
            st, a, d = like[stops[i][0]]
            stops[i] = (st, a + shift, None if i == len(stops) - 1 else d + shift)
        print(f"repaired {t['id']} from {CODES[need[1]]} on")


# ---- weekday timetable, one page per train ----

def minute(v: str):
    if not v:
        return None
    h, m = map(int, v.split(":"))
    return (h + 24 if h < 4 else h) * 60 + m


def plain(html: str) -> str:
    return re.sub(r"<[^>]+>|\s+", "", html)


def weekday_minutes(station_index: dict) -> dict:
    trains = {}
    for code in LIST_STATIONS:
        html = cached(f"seoulmetro/{code}.html", lambda: fetch(
            f"{SEOUL_METRO}getStationInfo.do?action=time&stationId={code}")).decode("utf-8", "replace")
        for attrs in re.findall(r'<a href="/kr/getTrainInfo.do"([^>]*)>', html):
            a = dict(re.findall(r'([\w-]+)="([^"]*)"', attrs))
            if a["line"].startswith("09") and a["week"] == "1":
                trains.setdefault((a["inouttag"], a["train-no"]), (code, a["line"]))

    def page(item):
        (tag, no), (code, line) = item
        return cached(f"seoulmetro/train/{tag}_{no}.html", lambda: fetch(f"{SEOUL_METRO}getTrainInfo.do", {
            "stationId": code, "trainNo": no, "line": line, "inOutTag": tag, "weekTag": "1"})).decode("utf-8", "replace")

    with ThreadPoolExecutor(4) as pool:
        pages = list(pool.map(page, trains.items()))
    out = {"UP": [], "DOWN": []}
    for (tag, no), html in zip(trains, pages):
        stops = []
        for tr in re.findall(r'<tr class="[^"]*">(.*?)</tr>', html, re.S):
            name, arr, dep = [plain(td) for td in re.findall(r"<td>(.*?)</td>", tr, re.S)][:3]
            stops.append([station_index[re.sub(r"\(.*\)", "", name)], minute(arr), minute(dep)])
        if len(stops) < 2:
            raise SystemExit(f"no stops for {no}")
        for i, s in enumerate(stops):  # the page leaves 00:00 blank
            if s[1] is None and i > 0:
                s[1] = 1440
            if s[2] is None and i < len(stops) - 1:
                s[2] = 1440
        flat = [v for s in stops for v in s[1:] if v is not None]
        if flat != sorted(flat):
            raise SystemExit(f"times go backwards on {no}")
        info = [plain(x) for x in re.findall(r"<dd class='accent[^>]*>(.*?)</dd>", html, re.S)]
        out["UP" if tag == "1" else "DOWN"].append(
            {"id": no, "x": int(no.startswith("E")), "from": info[2], "to": info[3], "stops": stops})
    return out


def known_seconds() -> dict:
    """Exact weekday times that Seoul's open API shows without a key (first five rows per station)."""
    known = {}
    for i, code in enumerate(CODES):
        for tag, direction in (("1", "UP"), ("2", "DOWN")):
            body = cached(f"openapi/{code}_{tag}.json", lambda: fetch(
                f"http://openapi.seoul.go.kr:8088/sample/json/SearchSTNTimeTableByIDService/1/5/{code}/1/{tag}/"))
            for r in json.loads(body).get("SearchSTNTimeTableByIDService", {}).get("row", []):
                for kind, v in (("a", r["ARRIVETIME"]), ("d", r["LEFTTIME"])):
                    if v != "00:00:00":
                        known[direction, r["TRAIN_NO"], i, kind] = secs(v)
    return known


# ---- check against the operator's site ----

def operator_departures(tab: str) -> dict:
    """{(direction, station): Counter((minute, express))} from metro9.co.kr. tab: DT weekday, HD weekend."""
    out = {}
    for i, code in enumerate(CODES):
        html = cached(f"metro9/{tab}_{code}.html", lambda: fetch(
            f"{METRO9}subwayTmAjax.do", {"outsdStnCd": code, "tmTabSe": tab})).decode("utf-8", "replace")
        table = re.findall(r"<tbody.*?</tbody>", html, re.S)[0 if tab == "DT" else 1]
        for direction in ("UP", "DOWN"):
            out[direction, i] = Counter()
        for tr in re.findall(r"<tr>(.*?)</tr>", table, re.S):
            hour = int(re.search(r"<th[^>]*>\s*(\d+)", tr)[1])
            hour += 24 if hour < 4 else 0
            for direction, td in zip(("UP", "DOWN"), re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)):
                for star, m in re.findall(r"<span[^>]*>\s*(\*?)(\d\d)", td):
                    out[direction, i][hour * 60 + int(m), int(bool(star))] += 1
    return out


def compare(trips: dict, official: dict) -> tuple[int, int]:
    ours = defaultdict(Counter)
    for direction, ts in trips.items():
        for t in ts:
            for st, _, dep in t["stops"]:
                if dep is not None:
                    ours[direction, st][dep // 60, t["x"]] += 1
    total = sum(sum(c.values()) for c in official.values())
    diff = sum(sum(((ours[k] - c) + (c - ours[k])).values()) for k, c in official.items())
    return total, diff


# ---- output ----

def pack(days: dict, names: list[str], meta: dict) -> dict:
    express = {s[0] for d in days.values() for ts in d.values() for t in ts if t["x"] for s in t["stops"]}
    packed = {}
    for day, dirs in days.items():
        packed[day] = {}
        for direction in ("UP", "DOWN"):
            out = [{
                "id": t["id"], "x": t["x"], "from": t["from"], "to": t["to"],
                "s": [v if v is not None else -1 for s in t["stops"] for v in s],
            } for t in dirs[direction]]
            out.sort(key=lambda t: (next(v for v in (t["s"][2], t["s"][1]) if v >= 0), t["id"]))
            packed[day][direction] = out
    if packed["END"] == packed["SAT"]:  # usually identical; store an alias then
        packed["END"] = "SAT"
    return {
        **meta,
        "stations": [{"code": c, "name": n, "express": i in express} for i, (c, n) in enumerate(zip(CODES, names))],
        "days": packed,
    }


def main():
    if len(sys.argv) > 1:
        rows = read_csv(Path(sys.argv[1]).read_bytes())
        days = csv_trips(rows)
        meta = {"source": Path(sys.argv[1]).stem,
                "sourceUrl": f"https://www.data.go.kr/data/{DATA_GO_PK}/fileData.do"}
    else:
        rows = read_csv(cached("seoul_open_data_20250930.csv", download_seoul_open_data))
        days = csv_trips(rows)
        shapes = [days["DAY"], csv_trips(read_csv(cached("data_go_kr.csv", download_data_go)))["DAY"]]
        index = {r["station"]: CODES.index(r["code"]) for r in rows}
        days["DAY"] = fill_seconds(weekday_minutes(index), shapes, known_seconds())
        meta = {"source": "9호선 열차시각표", "sourceUrl": METRO9 + "list.do", "weekdayFrom": WEEKDAY_FROM}
        for day in ("SAT", "END"):
            for direction, trips in days[day].items():
                repair(trips, operator_departures("HD"), direction)
        for day, tab in (("DAY", "DT"), ("SAT", "HD"), ("END", "HD")):
            total, diff = compare(days[day], operator_departures(tab))
            print(f"{day}: {total:,} departures on metro9.co.kr, {diff} differ")
            if diff:
                raise SystemExit(f"{day} does not match the operator's timetable")
    names = {r["code"]: r["station"] for r in rows}
    data = pack(days, [names[c] for c in CODES], meta)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    n = {d: v if isinstance(v, str) else {k: len(t) for k, t in v.items()} for d, v in data["days"].items()}
    print(f"wrote {OUT} ({OUT.stat().st_size:,} bytes) trips={n}")


if __name__ == "__main__":
    main()

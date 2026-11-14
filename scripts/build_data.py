#!/usr/bin/env python3
"""Download the Seoul Metro timetable CSV from data.go.kr and build docs/data/line9.json.

Usage:
  python3 scripts/build_data.py            # download + build
  python3 scripts/build_data.py path.csv   # build from a local CSV (cp949 or utf-8)

Only the Python standard library is used.
"""
import csv
import io
import json
import sys
import urllib.request
import http.cookiejar
from collections import OrderedDict, defaultdict
from pathlib import Path

PUBLIC_DATA_PK = "15098251"  # 서울교통공사_서울 도시철도 열차운행시각표
DETAIL_PK = "uddi:895a541f-19c4-4457-a330-99ae77b0dc4b"
OUT = Path(__file__).resolve().parent.parent / "docs" / "data" / "line9.json"


def download() -> tuple[bytes, str]:
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    opener.addheaders = [("User-Agent", "Mozilla/5.0 line9-express-data-builder")]
    sel = opener.open(
        "https://www.data.go.kr/tcs/dss/selectFileDataDownload.do"
        f"?publicDataPk={PUBLIC_DATA_PK}&publicDataDetailPk={DETAIL_PK}&fileDetailSn=1",
        timeout=60,
    )
    info = json.load(sel)
    atch = info["atchFileId"]
    name = info["dataSetFileDetailInfo"].get("dataNm") or ""
    raw = opener.open(
        f"https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId={atch}&fileDetailSn=1",
        timeout=300,
    ).read()
    return raw, name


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
    h, m, s = (v.split(":") + ["0"])[:3]
    return int(h) * 3600 + int(m) * 60 + int(s)


def build(text: str, source_name: str) -> dict:
    rows = list(csv.DictReader(io.StringIO(text)))
    rows = [r for r in rows if r["호선"].strip() == "9"]
    if not rows:
        raise SystemExit("no line 9 rows")

    stations = OrderedDict()
    counts = defaultdict(lambda: [0, 0])  # [local stops, express stops]
    for r in rows:
        code = r["역사코드"].strip()
        stations.setdefault(code, r["역사명"].strip())
        counts[code][1 if r["급행여부"].strip() == "1" else 0] += 1
    codes = sorted(stations)  # 4101 개화 ... 4138 중앙보훈병원
    index = {c: i for i, c in enumerate(codes)}

    trips = defaultdict(lambda: defaultdict(dict))
    for r in rows:
        day, direction = r["주중주말"].strip(), r["방향"].strip()
        key = r["열차코드"].strip()
        t = trips[(day, direction)].setdefault(
            key,
            {
                "id": key,
                "x": 1 if r["급행여부"].strip() == "1" else 0,
                "from": r["출발역"].strip(),
                "to": r["도착역"].strip(),
                "stops": {},
            },
        )
        st = index[r["역사코드"].strip()]
        if st in t["stops"]:
            raise SystemExit(f"duplicate stop {day} {direction} {key} {st}")
        t["stops"][st] = (secs(r["열차도착시간"]), secs(r["열차출발시간"]))

    days = {}
    for (day, direction), by_id in trips.items():
        out = []
        for t in by_id.values():
            order = sorted(t["stops"], reverse=(direction == "DOWN"))
            flat = []
            for st in order:
                a, d = t["stops"][st]
                if a is not None and d is not None and d < a:
                    d = a  # the source has a few rows where departure < arrival
                flat += [st, a if a is not None else -1, d if d is not None else -1]
            out.append({"id": t["id"], "x": t["x"], "from": t["from"], "to": t["to"], "s": flat})
        out.sort(key=lambda t: next(v for v in (t["s"][2], t["s"][1]) if v >= 0))
        days.setdefault(day, {})[direction] = out

    # Saturday and Sunday/holiday tables are often identical; store an alias then.
    for alias, base in (("END", "SAT"),):
        if alias in days and base in days and days[alias] == days[base]:
            days[alias] = base

    return {
        "source": source_name or "서울교통공사_서울 도시철도 열차운행시각표",
        "sourceUrl": f"https://www.data.go.kr/data/{PUBLIC_DATA_PK}/fileData.do",
        "stations": [
            {"code": c, "name": stations[c], "express": counts[c][1] > 0} for c in codes
        ],
        "days": days,
    }


def main():
    if len(sys.argv) > 1:
        raw, name = Path(sys.argv[1]).read_bytes(), Path(sys.argv[1]).stem
    else:
        raw, name = download()
    data = build(decode(raw), name)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    n = {d: (dd if isinstance(dd, str) else {k: len(v) for k, v in dd.items()}) for d, dd in data["days"].items()}
    print(f"wrote {OUT} ({OUT.stat().st_size:,} bytes) source={data['source']} trips={n}")


if __name__ == "__main__":
    main()

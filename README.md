# line9-express

**Should I wait for the express?** A tiny web app for Seoul Subway Line 9.
Pick the station you get on and the station you get off, and it tells you whether to take the train that comes first or wait for a later one (usually the express) — using the official timetable.

Live: https://jeamxn.github.io/line9-express/

## What it does

- Searches every train on the timetable, including changing between local and express trains at express stations (up to two changes), and finds the earliest arrival.
- Shows the verdict ("take the first train" or "wait for the 07:07 express, 9 min faster"), the route step by step, and a list of the next trains with the arrival time you get by boarding each one.
- Compares three arrivals: the first train that comes, staying on a local the whole way, and the fastest option.
- Options: when you reach the platform (now, +3/5/10 min, or a time), timetable (weekday / Saturday / Sunday & holidays — picked from the date automatically; choose Sunday & holidays yourself on public holidays), and how much time you need to change trains (0 / 30 s / 1 min).
- After midnight it keeps using the previous day's timetable, the same way the trains run.
- No server, no tracking. The last stations you chose are kept in `localStorage`.

It uses the planned timetable, not live train positions, so delays are not reflected.

## Data

`docs/data/line9.json` holds the weekday timetable in force since **2026-11-16** and the current weekend timetable.

| | Source | Precision |
|---|---|---|
| Weekday | [Seoul Metro](http://www.seoulmetro.co.kr/kr/cyberStation.do) per-train pages (500 trains) | minute; seconds are estimated |
| Weekend, holidays | [Seoul open data OA-22522](https://data.seoul.go.kr/dataList/OA-22522/S/1/datasetView.do), 2025-09-30 file (388 trains) | second |
| Check | [metro9.co.kr timetable](https://www.metro9.co.kr/prog/subwayTm/kor/sub01_02/list.do), the operator's own site | minute |

- The [data.go.kr file](https://www.data.go.kr/data/15098251/fileData.do) (2026-09-01) predates the weekday revision, and its weekend times differ from the operator's by a few minutes, so it is only used as a guide for run and dwell times.
- Weekday seconds are filled in by `scripts/seconds.py` from the run and dwell times of similar older trains. They never leave the published minute, so a time can be off by less than a minute. A very tight change (under a minute) may turn out differently in practice.
- The build compares every departure with the operator's site and stops if one differs.

## Run locally

Requirements: Python 3 (to serve files / rebuild data) and Node.js 18+ (for tests only).

```sh
git clone https://github.com/jeamxn/line9-express.git
cd line9-express
python3 -m http.server 8080 --directory docs   # or: npm start
# open http://localhost:8080
```

The app is plain HTML/CSS/JS modules, so there is nothing to install or build.

## Update the timetable

```sh
python3 scripts/build_data.py              # downloads the sources (cached in .cache/), builds and checks
python3 scripts/build_data.py path/to.csv  # or build everything from one official CSV
```

Once data.go.kr publishes a file that includes the 2026-11-16 revision, use the second form: it has exact seconds. Check its weekend times against the operator's site first. Delete `.cache/` to download again.

The scripts only use the Python standard library.

## Tests

```sh
npm test
```

The tests check the planner against an independent Dijkstra search on hundreds of random trips, check that every suggested change is catchable, and cover the late-night timetable rule.

## Deploy

Pushing to `main` runs the tests and publishes `docs/` to GitHub Pages (`.github/workflows/pages.yml`).

## Layout

```
docs/              the website (published as-is)
  index.html
  style.css
  js/planner.js    route search (pure functions, also used by tests)
  js/app.js        UI
  data/line9.json  timetable
scripts/build_data.py  download, build, check
scripts/seconds.py     fills in weekday seconds
test/planner.test.mjs
```

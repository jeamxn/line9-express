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

`docs/data/line9.json` is built from the open dataset
[서울교통공사_서울 도시철도 열차운행시각표](https://www.data.go.kr/data/15098251/fileData.do) on data.go.kr
(every stop of every Line 9 train, with train codes and the express flag; free to use, no restrictions).
The current file is from the 2026-09-01 release.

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
python3 scripts/build_data.py              # downloads the latest CSV from data.go.kr
python3 scripts/build_data.py path/to.csv  # or build from a CSV you downloaded
```

The script only uses the Python standard library. It keeps Line 9 rows, groups them into trains by train code, and writes `docs/data/line9.json`.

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
scripts/build_data.py
test/planner.test.mjs
```

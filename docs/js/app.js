import { prepare, plan, serviceClock, dayTypeOf, fmt } from "./planner.js";

const $ = (s) => document.querySelector(s);
const KEY = "line9-express:v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();

const state = {
  from: saved.from ?? null,
  to: saved.to ?? null,
  off: 0, // minutes until I reach the platform; null = custom time
  custom: "",
  day: null, // null = follow the calendar
  xfer: saved.xfer ?? 0,
};

let model;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const name = (i) => model.stations[i].name;
const kind = (express) => (express ? "급행" : "일반");
const mins = (sec) => Math.max(0, Math.floor(sec / 60));
const minsText = (a, b = 0) => {
  const m = Math.max(0, Math.floor(a / 60) - Math.floor(b / 60));
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
};
const inText = (dep, now) => (dep - now < 60 ? "곧 출발" : `${Math.floor(dep / 60) - Math.floor(now / 60)}분 후`);
const tag = (express) => `<span class="tag${express ? " x" : ""}">${kind(express)}</span>`;

function save() {
  localStorage.setItem(KEY, JSON.stringify({ from: state.from, to: state.to, xfer: state.xfer }));
}

function fillStations() {
  const opts = model.stations
    .map((s, i) => `<option value="${i}">${esc(s.name)}</option>`)
    .join("");
  $("#from").innerHTML = opts;
  $("#to").innerHTML = opts;
  const byName = (n) => model.stations.findIndex((s) => s.name === n);
  if (state.from == null || !model.stations[state.from]) state.from = byName("김포공항");
  if (state.to == null || !model.stations[state.to]) state.to = byName("신논현");
  $("#from").value = state.from;
  $("#to").value = state.to;
  hints();
}

function hints() {
  const h = (i) => (model.stations[i].express ? "급행·일반 다 서요" : "일반만 서요");
  $("#fromHint").textContent = h(state.from);
  $("#toHint").textContent = h(state.to);
}

function now() {
  if (state.off == null && state.custom) {
    const [h, m] = state.custom.split(":").map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return serviceClock(d);
  }
  return serviceClock(new Date(Date.now() + (state.off || 0) * 60000));
}

function syncControls(day) {
  for (const b of document.querySelectorAll("#offsets [data-off]")) {
    b.setAttribute("aria-checked", String(state.off != null && Number(b.dataset.off) === state.off));
  }
  $(".timechip").classList.toggle("on", state.off == null);
  for (const b of document.querySelectorAll("#days [data-day]")) b.setAttribute("aria-checked", String(b.dataset.day === day));
  for (const b of document.querySelectorAll("#xfer [data-x]")) b.setAttribute("aria-checked", String(Number(b.dataset.x) === state.xfer));
}

function routeText(j) {
  if (!j) return "";
  if (j.legs.length === 1) return "갈아타지 않고 그대로";
  return j.legs
    .slice(1)
    .map((l) => `${name(l.boardStation)}에서 ${kind(l.express)} 환승`)
    .join(" → ");
}

function legsHtml(j) {
  const rows = [];
  j.legs.forEach((l, i) => {
    const prev = j.legs[i - 1];
    const wait = prev ? l.dep - prev.arr : 0;
    const verb = i === 0 ? "에서" : "에서 갈아타기";
    const waitText = prev ? (wait >= 60 ? ` · ${mins(wait)}분 대기` : wait > 0 ? ` · ${wait}초 대기` : " · 바로") : "";
    rows.push(`<li class="leg${l.express ? " x" : ""}">
      <span class="t">${fmt(l.dep)}</span><span class="rail"></span>
      <span class="what"><b>${esc(name(l.boardStation))}</b>${verb} ${tag(l.express)}${esc(l.terminus)}행
        <span class="meta">${esc(l.id)}${waitText}</span></span></li>`);
  });
  const last = j.legs.at(-1);
  rows.push(`<li class="leg end${last.express ? " x" : ""}"><span class="t">${fmt(last.arr)}</span><span class="rail"></span>
    <span class="what"><b>${esc(name(last.alightStation))}</b> 도착</span></li>`);
  return `<ol class="legs">${rows.join("")}</ol>`;
}

function directArrival(d, to) {
  if (!d || !d.direct) return null;
  const s = d.trip.stops[d.trip.pos.get(to)];
  return s.arr ?? s.dep;
}

function render() {
  hints();
  const { sec, day: serviceDay } = now();
  const day = state.day ?? dayTypeOf(serviceDay);
  syncControls(day);
  if (state.off == null && !state.custom) $("#time").value = "";

  const res = $("#result");
  const deps = $("#deps");
  if (state.from === state.to) {
    res.innerHTML = `<div class="card empty">타는 역과 내리는 역이 같아요.</div>`;
    deps.innerHTML = "";
    $("#listsub").textContent = "";
    return;
  }
  const r = plan(model, { from: state.from, to: state.to, day, time: sec, transferSec: state.xfer });
  $("#listsub").textContent = `${name(state.from)} → ${name(state.to)} 방향 · ${fmt(sec)} 기준`;
  if (r.error) {
    res.innerHTML = `<div class="card empty">이 시간엔 탈 수 있는 열차가 없어요. 운행이 끝났거나 아직 시작 전이에요.</div>`;
    deps.innerHTML = "";
    return;
  }

  const best = r.best;
  const first = r.firstTrain;
  const v = r.verdict;
  const bestFirst = best.legs[0];
  let kicker, title, sub;
  if (!v || v.takeFirst) {
    kicker = "기다릴 필요 없음";
    title = best.legs.length === 1
      ? `바로 오는 ${kind(bestFirst.express)} 타요`
      : `바로 오는 ${kind(bestFirst.express)} 타고 ${esc(name(best.legs[1].boardStation))}에서 ${kind(best.legs[1].express)}로`;
    sub = `${fmt(best.arr)} 도착 · 지금부터 ${minsText(best.arr, sec)}`;
  } else if (v.gainSec < 60) {
    kicker = "거의 비슷함";
    title = `바로 오는 거 타도 돼요`;
    sub = `기다리면 ${v.gainSec}초 빨라요 · ${fmt(best.arr)} 도착`;
  } else {
    kicker = "기다리는 게 더 빠름";
    title = `${fmt(bestFirst.dep)} ${kind(bestFirst.express)} 기다려요`;
    sub = `바로 오는 ${kind(first.express)}보다 <span class="gain">${minsText(first.journey.arr, best.arr)} 빨라요</span> · ${fmt(best.arr)} 도착`;
  }

  const firstArr = first?.journey?.arr;
  const localOnly = directArrival(r.firstLocal, state.to);
  const box = (k, arr, isBest) =>
    arr == null
      ? `<div><span class="k">${k}</span><span class="v">-</span><span class="d">해당 열차 없음</span></div>`
      : `<div class="${isBest ? "best" : ""}"><span class="k">${k}</span><span class="v">${fmt(arr)}</span><span class="d">${minsText(arr, sec)}</span></div>`;

  res.innerHTML = `
    <div class="hero">
      <div class="kicker">${kicker}</div>
      <h2>${title}</h2>
      <div class="sub">${sub}</div>
      ${legsHtml(best)}
    </div>
    <div class="cmp">
      ${box("바로 오는 열차", firstArr, firstArr === best.arr)}
      ${box("일반만 쭉", localOnly, localOnly === best.arr)}
      ${box("가장 빠름", best.arr, true)}
    </div>`;

  deps.innerHTML = r.departures
    .map((d) => {
      const j = d.journey;
      const isBest = d.trip === bestFirst.trip;
      return `<li class="dep${isBest ? " best" : ""}">
        <span><span class="when">${fmt(d.dep)}</span><span class="in">${inText(d.dep, sec)}</span></span>
        <span class="how">${tag(d.express)}${esc(d.terminus)}행<span class="r">${j ? esc(routeText(j)) : "목적지까지 못 감"}</span></span>
        <span class="arr">${j ? `<b>${fmt(j.arr)}</b><span>${j.arr === best.arr ? "가장 빠름" : `+${minsText(j.arr, best.arr)}`}</span>` : ""}</span>
      </li>`;
    })
    .join("");
}

function bind() {
  $("#from").addEventListener("change", (e) => { state.from = Number(e.target.value); save(); render(); });
  $("#to").addEventListener("change", (e) => { state.to = Number(e.target.value); save(); render(); });
  $("#swap").addEventListener("click", () => {
    [state.from, state.to] = [state.to, state.from];
    $("#from").value = state.from;
    $("#to").value = state.to;
    save();
    render();
  });
  $("#offsets").addEventListener("click", (e) => {
    const b = e.target.closest("[data-off]");
    if (!b) return;
    state.off = Number(b.dataset.off);
    state.custom = "";
    $("#time").value = "";
    render();
  });
  $("#time").addEventListener("input", (e) => {
    if (!e.target.value) { state.off = 0; state.custom = ""; }
    else { state.off = null; state.custom = e.target.value; }
    render();
  });
  $("#days").addEventListener("click", (e) => {
    const b = e.target.closest("[data-day]");
    if (!b) return;
    state.day = b.dataset.day;
    render();
  });
  $("#xfer").addEventListener("click", (e) => {
    const b = e.target.closest("[data-x]");
    if (!b) return;
    state.xfer = Number(b.dataset.x);
    save();
    render();
  });
  // keep "now" fresh
  setInterval(() => { if (state.off != null && document.visibilityState === "visible") render(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") render(); });
}

async function main() {
  const res = await fetch("data/line9.json");
  const data = await res.json();
  model = prepare(data);
  const since = data.weekdayFrom ? `평일은 ${data.weekdayFrom.replaceAll("-", ".")} 개정판이에요. ` : "";
  $("#source").innerHTML = `시간표: <a href="${esc(data.sourceUrl)}">${esc(data.source)}</a>. ${since}공휴일엔 시간표를 ‘일·공휴일’로 바꿔 주세요.`;
  fillStations();
  bind();
  render();
}

main().catch((e) => {
  $("#result").innerHTML = `<div class="card empty">시간표를 못 불러왔어요. 새로고침 해 주세요.</div>`;
  console.error(e);
});


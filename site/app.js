import { active, empty, passes } from "./filter.js";
import { dcf, defaults, HKD_PER_USD, lastYear, marketValue, peBand, peCeiling, peSeries, scenarios, trend, yearsBefore, BAND_LEVELS } from "./valuation.js";
import { TEXT } from "./text.js";
import { watchlist } from "./watchlist.js";

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const SYMBOL = { HKD: "HK$", USD: "$" };
const money = (value, currency) => {
  if (value === null || value === undefined) return T.na;
  const digits = Math.abs(value) >= 1000 ? 0 : 2;
  return `${value < 0 ? "-" : ""}${SYMBOL[currency]}${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
const billions = (value, currency) => T.big(value, currency);
const signed = (value, digits = 0) => `${value > 0 ? "+" : value < 0 ? "-" : ""}${Math.abs(value * 100).toFixed(digits)}%`;
const percent = (value, digits = 0) => `${(value * 100).toFixed(digits)}%`;
const day = (text) => T.day(text);

// ---------- language ----------

// The address wins, then the last choice, then the phone's own language.
function chosen() {
  const asked = new URLSearchParams(location.search).get("lang");
  if (asked) return asked.toLowerCase().startsWith("zh") ? "zh" : "en";
  try { const saved = localStorage.getItem("lang"); if (TEXT[saved]) return saved; } catch { /* storage is blocked */ }
  return navigator.language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}
let lang = chosen();
let T = TEXT[lang];
const nameOf = (ticker, name) => T.names[ticker] ?? name;

function drawWords() {
  document.documentElement.lang = T.code;
  for (const node of document.querySelectorAll("[data-t]")) node.textContent = T[node.dataset.t];
  for (const node of document.querySelectorAll("[data-label]")) node.setAttribute("aria-label", T[node.dataset.label]);
  $("search").placeholder = T.search;
  fillLimits();
  $("notes").replaceChildren(...T.notes.flatMap(([term, rest]) => [make("b", { textContent: term }), rest]));
  $("lang").textContent = T.other;
  $("lang").lang = lang === "en" ? "zh-Hant-HK" : "en";
}

async function load(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

function press(group, value) {
  for (const button of $(group).querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.v === String(value)));
}

// ---------- list ----------

const watched = watchlist(() => localStorage);

function star(ticker, name) {
  const button = make("button", { type: "button", className: "star" });
  const draw = (on) => {
    button.textContent = on ? "★" : "☆";
    button.setAttribute("aria-pressed", String(on));
  };
  button.setAttribute("aria-label", T.watchLabel(name));
  draw(watched.has(ticker));
  // The row stays put when its star is cleared, so a slip can be undone.
  button.addEventListener("click", () => draw(watched.toggle(ticker)));
  return button;
}

// What one typed unit is worth: a market value in billions (億 in Chinese), a PE as it is, the rest in percent.
const unit = (name) => (name === "cap" ? T.capUnit : name === "pe" ? 1 : 0.01);

function fillLimits() {
  for (const input of document.querySelectorAll("#limits input")) {
    const { f, end } = input.dataset;
    const value = list.filter[f][end];
    input.value = value === null ? "" : String(Number((value / unit(f)).toPrecision(8)));
    input.placeholder = end === "0" ? T.from : T.to;
    input.setAttribute("aria-label", `${T[{ cap: "limitCap", pe: "limitPe", sma: "limitSma", gap: "limitGap" }[f]]}: ${input.placeholder}`);
  }
}

const list = { data: null, filter: empty(), market: "", sort: "sma", down: true, scroll: 0 };

function spark(points) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 30");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const low = Math.min(...points), high = Math.max(...points);
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", points.map((v, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * 100).toFixed(1)} ${(28 - ((v - low) / (high - low || 1)) * 26).toFixed(1)}`).join(""));
  svg.append(path);
  return svg;
}

function row(stock) {
  const cell = (value) => make("span", value === null ? { textContent: T.na, className: "na" } : { textContent: signed(value) });
  const rank = cell(null);
  if (stock.rank !== null) {
    rank.className = "";
    rank.textContent = percent(stock.rank);
    const dot = make("i");
    dot.style.left = percent(stock.rank);
    rank.append(make("span", { className: "rank" }, dot));
  } else if (stock.loss) rank.textContent = T.loss;
  const name = make("div", {}, make("b", { textContent: nameOf(stock.t, stock.n) }), make("small", { textContent: `${stock.t}  ${money(stock.p, stock.c)}` }));
  // Market value and PE have no column, so they show while they are being filtered.
  const limited = active(list.filter);
  if (limited.includes("cap")) name.append(make("small", { textContent: T.cap(stock.cap / (stock.c === "USD" ? HKD_PER_USD : 1), stock.c) }));
  if (limited.includes("pe")) name.append(make("small", { textContent: `PE ${stock.pe.toFixed(1)}` }));
  return make("li", {}, star(stock.t, nameOf(stock.t, stock.n)), make("a", { className: "row", href: `#/${stock.t}` }, name, spark(stock.spark), cell(stock.sma), rank, stock.dcf !== null && stock.dcf <= 0 ? make("span", { textContent: T.below0, className: "na" }) : cell(stock.gap)));
}

function drawList() {
  const words = $("search").value.trim().toLowerCase();
  const key = list.sort;
  const byName = (a, b) => nameOf(a.t, a.n).localeCompare(nameOf(b.t, b.n), T.code);
  const shown = list.data.stocks.filter((s) => (!list.market || (list.market === "watch" ? watched.has(s.t) : s.m === list.market)) && (!words || s.n.toLowerCase().includes(words) || TEXT.zh.names[s.t]?.toLowerCase().includes(words) || s.t.toLowerCase().includes(words)) && passes(s, list.filter));
  shown.sort((a, b) => {
    if (key === "n") return (list.down ? -1 : 1) * byName(a, b);
    if (a[key] === null || b[key] === null) return (a[key] === null) - (b[key] === null) || byName(a, b);
    return (list.down ? -1 : 1) * (a[key] - b[key]);
  });
  $("rows").replaceChildren(...shown.map(row));
  $("none").hidden = shown.length > 0;
  $("none").textContent = shown.length ? "" : list.market === "watch" && !list.data.stocks.some((s) => watched.has(s.t)) ? T.watchEmpty : T.none;
  const limits = active(list.filter).length;
  $("fcount").textContent = limits || "";
  $("found").hidden = !limits;
  $("foundtext").textContent = limits ? T.found(shown.length) : "";
  press("market", list.market);
  for (const button of document.querySelectorAll("[data-sort]")) {
    button.setAttribute("aria-pressed", String(button.dataset.sort === key));
    button.dataset.dir = list.down ? "down" : "up";
  }
}

async function showList() {
  list.data ??= await load("data/index.json");
  const newest = (market) => list.data.stocks.filter((s) => s.m === market).map((s) => s.d).sort().at(-1);
  $("built").textContent = T.built(day(newest("HK")), day(newest("US")));
  document.title = T.title;
  drawList();
}

// ---------- one stock ----------

const view = { stock: null, layers: { sma: true, pe: false, dcf: true, ratio: true, eps: true }, range: 5, window: 10, assume: null, chart: null };
const css = (name) => {
  const probe = make("i");
  probe.style.color = `var(--${name})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
};
const fade = (colour, alpha) => colour.replace(/^rgb\(([^)]+)\)$/, (_, parts) => `rgba(${parts}, ${alpha})`);

// Runs of consecutive figures, so a line stops at a gap instead of crossing it.
function runs(dates, values) {
  const out = [];
  let current = [];
  dates.forEach((time, i) => {
    if (values[i] !== null && values[i] !== undefined) current.push({ time, value: values[i] });
    else if (current.length) { out.push(current); current = []; }
  });
  if (current.length) out.push(current);
  return out;
}

function dcfLevels() {
  const { stock, assume } = view;
  if (!stock.dcf.ok) return null;
  const { low, base, high } = scenarios(stock.dcf, assume);
  return { low: low?.perShare ?? null, base: base?.perShare ?? null, high: high?.perShare ?? null };
}

// Which layers this stock has data for.
function usable() {
  const { stock, band } = view;
  return { sma: true, pe: band.ok, dcf: stock.dcf.ok, ratio: stock.eps.some((v) => v > 0), eps: stock.eps.some((v) => v !== null) };
}

function drawChart() {
  const { stock, layers } = view;
  const has = usable();
  view.chart?.remove();
  for (const id of ["above", "below", "epstag"]) $(id).hidden = true; // the last chart's labels
  const L = window.LightweightCharts;
  const [ink, soft, rule, smaColour, peColour, dcfColour] = ["ink", "soft", "rule", "sma", "pe", "dcf"].map(css);
  const chart = L.createChart($("chart"), {
    autoSize: true,
    layout: { background: { color: "transparent" }, textColor: soft, fontSize: 12, fontFamily: getComputedStyle(document.body).fontFamily, attributionLogo: true },
    grid: { vertLines: { visible: false }, horzLines: { color: rule } },
    leftPriceScale: { visible: layers.ratio && has.ratio, borderVisible: false, textColor: css("ratio"), ensureEdgeTickMarksVisible: true, scaleMargins: { top: 0.06, bottom: 0.06 } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.06, bottom: 0.06 } },
    timeScale: { borderColor: rule, minBarSpacing: 0.02, fixLeftEdge: true, fixRightEdge: true },
    crosshair: { mode: L.CrosshairMode.Magnet, vertLine: { color: soft, labelBackgroundColor: ink }, horzLine: { visible: false, labelVisible: false } },
    handleScroll: { vertTouchDrag: false },
    localization: { locale: T.code, dateFormat: T.chartDate, priceFormatter: (value) => value < 0 ? "" : value.toLocaleString("en-US", { maximumFractionDigits: value >= 100 ? 0 : value >= 10 ? 1 : 2 }) },
  });
  view.chart = chart;
  const add = (values, colour, lineWidth, extra = {}) => runs(stock.dates, values).forEach((data) => {
    chart.addSeries(L.LineSeries, { color: colour, lineWidth, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra }).setData(data);
  });
  if (layers.pe && view.band.ok) {
    const looks = [[0.55, 1], [0.55, 1], [1, 2], [0.55, 1], [0.55, 1]];
    view.band.lines.forEach((line, i) => add(line, fade(peColour, looks[i][0]), looks[i][1], { lineStyle: i === 0 || i === 4 ? L.LineStyle.Dotted : L.LineStyle.Solid }));
  }
  if (layers.sma) add(stock.sma, smaColour, 2);
  // PE reads off the left axis. EPS has a scale of its own, named beside its latest value. The price goes on top.
  view.ratio = view.eps = null;
  for (const name of ["ratio", "eps"]) {
    if (!layers[name] || !has[name]) continue;
    const ceiling = name === "ratio" ? peCeiling(view.band) : Infinity;
    for (const data of runs(stock.dates, name === "eps" ? stock.eps : peSeries(stock.close, stock.eps))) {
      const today = data.at(-1).time === stock.dates.at(-1);
      const series = chart.addSeries(L.LineSeries, {
        color: css(name), lineWidth: name === "eps" ? 2 : 1, priceLineVisible: false, crosshairMarkerRadius: 4, priceScaleId: name === "ratio" ? "left" : name,
        lastValueVisible: today && name === "ratio", title: today && name === "ratio" ? "PE" : "",
        lineType: name === "eps" ? L.LineType.WithSteps : L.LineType.Simple,
        autoscaleInfoProvider: (original) => {
          const info = original();
          if (!info?.priceRange) return info;
          const { minValue, maxValue } = info.priceRange;
          return minValue >= ceiling ? null : { ...info, priceRange: { minValue, maxValue: Math.min(maxValue, ceiling) } };
        },
      });
      series.setData(data);
      series.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.06 } });
      if (name === "ratio") view.ratio = series;
      else if (today) view.eps = series;
    }
  }
  view.price = chart.addSeries(L.LineSeries, {
    color: ink, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerRadius: 4,
    // Keep nearby DCF lines on the scale, but never let a far one squash the price.
    autoscaleInfoProvider: (original) => {
      const info = original();
      const levels = layers.dcf && dcfLevels();
      if (!info?.priceRange || !levels) return info;
      let { minValue, maxValue } = info.priceRange;
      const reach = Math.max((maxValue - minValue) * 0.6, maxValue * 0.15);
      const [bottom, top] = [minValue - reach, maxValue + reach];
      for (const value of Object.values(levels)) if (value !== null && value >= bottom && value <= top) {
        minValue = Math.min(minValue, value);
        maxValue = Math.max(maxValue, value);
      }
      return { ...info, priceRange: { minValue, maxValue } };
    },
  });
  view.price.setData(stock.dates.map((time, i) => ({ time, value: stock.close[i] })));
  view.dcfColour = dcfColour;
  view.dcfLines = [];
  drawDcfLines();
  chart.subscribeCrosshairMove((move) => drawReadout(move.time ? stock.dates.indexOf(String(move.time)) : -1));
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => requestAnimationFrame(drawEdges));
  applyRange();
  drawReadout(-1);
}

// The same dates stay on screen.
function redrawChart() {
  const range = view.chart.timeScale().getVisibleLogicalRange();
  drawChart();
  if (range) view.chart.timeScale().setVisibleLogicalRange(range);
}

function drawDcfLines() {
  const L = window.LightweightCharts;
  view.dcfLines.forEach((line) => view.price.removePriceLine(line));
  view.dcfLines = [];
  const levels = view.layers.dcf && dcfLevels();
  if (levels) {
    for (const [name, value] of Object.entries(levels)) {
      if (value === null || value <= 0) continue;
      view.dcfLines.push(view.price.createPriceLine({
        price: value, color: view.dcfColour, lineWidth: name === "base" ? 2 : 1, title: `DCF ${T.cases[name]}`,
        lineStyle: name === "base" ? L.LineStyle.Solid : L.LineStyle.Dashed, axisLabelVisible: name === "base",
        axisLabelColor: css("ink"), axisLabelTextColor: css("panel"),
      }));
    }
  }
  view.price.applyOptions({}); // rescale
  requestAnimationFrame(drawEdges);
}

// A DCF line off the scale is named at the edge it lies beyond.
function drawEdges() {
  const levels = view.layers.dcf && view.stock && dcfLevels();
  const height = view.chart.panes()[0].getHeight();
  $("below").style.top = `${height}px`;
  drawScaleNote();
  drawEpsTag(height);
  const beyond = { above: [], below: [] };
  if (levels) for (const [name, value] of Object.entries(levels)) {
    const y = value === null ? null : view.price.priceToCoordinate(value);
    if (y === null) continue;
    if (y < 0) beyond.above.push([name, value]);
    else if (y > height) beyond.below.push([name, value]);
  }
  for (const side of ["above", "below"]) {
    $(side).hidden = !beyond[side].length;
    $(side).style.left = `${view.chart.priceScale("left").width() + 8}px`; // clear of the PE axis
    const names = beyond[side].map(([name, value]) => `${T.cases[name]} ${value > 0 ? money(value, view.stock.currency) : T.belowZero}`).join(", ");
    $(side).textContent = `${side === "above" ? "↑" : "↓"} DCF ${names}`;
  }
}

// The chart would repeat this on both axes, over the PE's own value on the left.
function drawEpsTag(height) {
  const value = view.stock.eps.at(-1);
  const y = view.eps ? view.eps.priceToCoordinate(value) : null;
  $("epstag").hidden = y === null || y < 0 || y > height;
  $("epstag").textContent = `EPS ${money(value, view.stock.currency)}`;
  $("epstag").style.top = `${y}px`;
  $("epstag").style.right = `${view.chart.priceScale("right").width()}px`;
}

// Says which axis is which, and that EPS has none.
function drawScaleNote() {
  const { stock, layers, band, chart, ratio } = view;
  const has = usable();
  const seen = chart.timeScale().getVisibleLogicalRange();
  const top = ratio && seen ? peSeries(stock.close, stock.eps).slice(Math.max(0, Math.floor(seen.from)), Math.ceil(seen.to) + 1).reduce((max, v) => Math.max(max, v ?? 0), 0) : 0;
  const drawn = { pe: layers.ratio && has.ratio, eps: layers.eps && has.eps, annual: stock.epsSource === "annual", cut: top > peCeiling(band) && ratio.priceToCoordinate(top) < 0 };
  $("scales").hidden = !drawn.pe && !drawn.eps;
  $("scales").textContent = $("scales").hidden ? "" : T.scales(drawn);
}

function applyRange() {
  const { stock, range } = view;
  press("range", range);
  if (!range) return view.chart.timeScale().fitContent();
  const from = yearsBefore(stock.dates.at(-1), range);
  const first = stock.dates.findIndex((date) => date >= from);
  view.chart.timeScale().setVisibleLogicalRange({ from: first, to: stock.dates.length - 1 });
}

function drawReadout(at) {
  const { stock, layers, band } = view;
  const i = at < 0 ? stock.dates.length - 1 : at;
  const item = (label, value, key) => make("div", {}, ...(key ? [make("i", { className: `key ${key}` })] : []), make("dt", { textContent: label }), make("dd", { textContent: value }));
  const items = [item(day(stock.dates[i]), money(stock.close[i], stock.currency), "price")];
  if (layers.sma) items.push(item(T.sma, money(stock.sma[i], stock.currency), "sma"));
  const has = usable(), eps = stock.eps[i];
  if (layers.pe || (layers.ratio && has.ratio)) {
    items.push(item(T.pe, eps === null ? T.na : eps <= 0 ? T.loss : (stock.close[i] / eps).toFixed(1), layers.ratio ? "ratio" : "pe"));
    if (layers.pe && band.ok && eps > 0) items.push(item(T.medianPrice, money(band.lines[2][i], stock.currency), "pe"));
  }
  if (layers.eps && has.eps) items.push(item(T.eps, money(eps, stock.currency), "eps"));
  const levels = layers.dcf && dcfLevels();
  if (levels) items.push(item(T.dcfBase, levels.base > 0 ? money(levels.base, stock.currency) : T.belowZero, "dcf"));
  $("readout").replaceChildren(...items);
}

const lead = (text) => make("p", { className: "lead", textContent: text });
const text = (content, className = "") => make("p", { textContent: content, className });

function table(head, rows, total) {
  const body = make("tbody", {}, ...rows.map((cells, i) => make("tr", { className: total && i === rows.length - 1 ? "total" : "" }, ...cells.map((c) => make("td", { textContent: c })))));
  return make("table", {}, make("thead", {}, make("tr", {}, ...head.map((h) => make("th", { textContent: h, scope: "col" })))), body);
}

function drawDetails() {
  const { stock, band } = view, c = stock.currency, price = stock.close.at(-1), eps = stock.eps.at(-1);
  const { dividend = null, year = null } = stock.details ?? {};
  const cap = marketValue(stock), line = trend(stock), past = lastYear(stock), base = stock.dcf.ok ? dcf(stock.dcf, defaults(stock))?.perShare ?? null : null;
  const known = (value, show) => (value === null || value === undefined ? T.na : show(value));
  const rows = [
    [T.fact.cap, known(cap, (v) => T.cap(v, c))],
    [T.fact.dividend, known(dividend, (v) => (v === 0 ? T.noDividend : percent(v / price, 2)))],
    [T.pe, eps !== null && eps <= 0 ? T.loss : known(band.now, (v) => v.toFixed(1))],
    [T.eps, money(eps, c)],
    [T.fact.sma, line.ok ? signed(line.gap, 1) : T.na],
    [T.fact.gap, known(base, (v) => (v > 0 ? signed(v / price - 1, 1) : T.belowZero))],
    [T.fact.high, money(past.high, c)],
    [T.fact.low, money(past.low, c)],
    [T.fact.change, known(past.change, (v) => signed(v, 1))],
    [T.fact.revenue, known(year?.revenue, (v) => T.cap(v, c))],
    [T.fact.profit, known(year?.profit, (v) => T.cap(v, c))],
    [T.fact.margin, year?.revenue > 0 ? known(year.profit, (v) => percent(v / year.revenue, 1)) : T.na],
  ];
  $("facts").replaceChildren(...rows.map(([label, value]) => make("div", {}, make("dt", { textContent: label }), make("dd", { textContent: value }))));
  $("factnote").textContent = T.factNote(year && day(year.end), stock.reportsIn !== c);
}

function drawSmaCard() {
  const { stock } = view;
  const line = trend(stock);
  const body = $("cardsma").querySelector(".body");
  if (!line.ok) return body.replaceChildren(text(T.smaShort));
  body.replaceChildren(
    lead(T.smaLead(percent(Math.abs(line.gap), 1), line.gap >= 0)),
    text(T.smaText(money(stock.close.at(-1), stock.currency), money(line.average, stock.currency), line.rising)),
  );
}

function drawPeCard() {
  const { stock, band } = view;
  press("window", view.window);
  const body = $("cardpe").querySelector(".body");
  const parts = [];
  const eps = stock.eps.at(-1);
  if (stock.epsSource === "none") parts.push(text(T.peNone));
  else if (eps === null) parts.push(lead(T.peMissing[0]), text(T.peMissing[1]));
  else if (eps <= 0) parts.push(lead(T.peLoss[0]), text(T.peLoss[1](money(eps, stock.currency))));
  else if (band.ok) parts.push(lead(T.peLead(band.now.toFixed(1))), text(T.peRank(percent(band.rank), day(band.first), money(eps, stock.currency))));
  else parts.push(lead(T.peLead(band.now.toFixed(1))), text(T.peShort));
  if (band.ok) {
    parts.push(table([T.bandHead[0], T.bandHead[1], eps > 0 ? T.bandHead[2] : ""], BAND_LEVELS.map((_, i) => [T.bandNames[i], band.multiples[i].toFixed(1), eps > 0 ? money(band.multiples[i] * eps, stock.currency) : ""])));
  }
  if (stock.epsSource === "annual") parts.push(text(T.annual, "warn"));
  else if (stock.epsSource === "quarterly" && band.now > 0 && stock.yahooPe && Math.abs(band.now / stock.yahooPe - 1) > 0.25) {
    parts.push(text(T.announced(stock.yahooPe.toFixed(1)), "warn"));
  }
  if (stock.epsEstimated) parts.push(text(T.estimated, "warn"));
  if (stock.reportsIn !== stock.currency) parts.push(text(T.converted(stock.reportsIn), "soft"));
  body.replaceChildren(...parts);
}

function drawDcfCard() {
  const { stock, assume } = view;
  const body = $("carddcf").querySelector(".body");
  $("sliders").hidden = !stock.dcf.ok;
  $("working").replaceChildren();
  if (!stock.dcf.ok) return body.replaceChildren(lead(T.dcfNo), text(T.why[stock.dcf.why]));
  const inputs = stock.dcf, c = stock.currency, price = stock.close.at(-1);
  const levels = dcfLevels();
  const value = dcf(inputs, assume);
  const gap = levels.base / price - 1;
  body.replaceChildren(
    lead(levels.base > 0 ? T.dcfLead(money(levels.base, c)) : T.dcfBelow),
    text(levels.base > 0
      ? T.dcfText(percent(Math.abs(gap)), gap >= 0, levels.low > 0 ? money(levels.low, c) : T.belowZero, money(levels.high, c))
      : T.dcfNegative),
  );
  for (const name of ["growth", "discount", "terminal"]) {
    $(name).value = assume[name] * 100;
    $(`${name}out`).textContent = percent(assume[name], name === "terminal" ? 2 : 1);
  }
  const growth = inputs.growth === null ? "" : T.revenue(signed(inputs.growth, 1));
  $("working").replaceChildren(
    table([T.adds, T.bigUnit(c)], [
      [T.explicit, billions(value.explicit, c)],
      [T.later, billions(value.later, c)],
      [T.cash, billions(inputs.cash, c)],
      [T.debt, billions(-inputs.debt, c)],
      [T.minority, billions(-inputs.minority, c)],
      [T.equity(inputs.shares), billions(value.equity, c)],
    ], true),
    text(T.starts(billions(inputs.flow, c), day(inputs.year_end), growth), "soft"),
  );
}

function drawHeading() {
  const { stock } = view;
  const name = nameOf(stock.ticker, stock.name);
  document.title = T.stockTitle(name);
  $("name").textContent = name;
  $("sub").textContent = [stock.ticker, T.industries[stock.industry] ?? stock.industry].filter(Boolean).join(", ");
  $("price").textContent = money(stock.close.at(-1), stock.currency);
  $("date").textContent = T.close(day(stock.updated));
  drawWatch();
}

function drawWatch() {
  const on = watched.has(view.stock.ticker);
  $("watch").setAttribute("aria-pressed", String(on));
  $("watch").textContent = on ? T.watchIn : T.watchAdd;
}

async function showStock(ticker) {
  const stock = await load(`data/stocks/${encodeURIComponent(ticker)}.json`);
  view.stock = stock;
  view.assume = stock.dcf.ok ? defaults(stock) : null;
  view.band = peBand(stock, view.window);
  drawHeading();
  $("stock").hidden = false;
  drawLayers();
  drawDetails();
  drawSmaCard();
  drawPeCard();
  drawDcfCard();
  drawChart();
}

function drawLayers() {
  const has = usable();
  for (const button of document.querySelectorAll("[data-layer]")) {
    const name = button.dataset.layer;
    button.disabled = !has[name];
    button.setAttribute("aria-pressed", String(has[name] && view.layers[name]));
  }
}

// ---------- controls ----------

$("watch").addEventListener("click", () => {
  watched.toggle(view.stock.ticker);
  drawWatch();
});
// The list was changed in another tab.
addEventListener("storage", () => {
  watched.read();
  if (!$("list").hidden) drawList();
  if (!$("stock").hidden) drawWatch();
});

$("search").addEventListener("input", drawList);
$("limits").addEventListener("input", (event) => {
  const { f, end } = event.target.dataset;
  const typed = event.target.valueAsNumber;
  list.filter[f][end] = Number.isFinite(typed) ? typed * unit(f) : null;
  drawList();
});
$("limits").addEventListener("submit", (event) => event.preventDefault());
$("clear").addEventListener("click", () => {
  list.filter = empty();
  fillLimits();
  drawList();
});
$("market").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button) { list.market = button.dataset.v; drawList(); }
});
document.querySelector(".listhead").addEventListener("click", (event) => {
  const key = event.target.closest("button")?.dataset.sort;
  if (!key) return;
  list.down = key === list.sort ? !list.down : key !== "n";
  list.sort = key;
  drawList();
});
document.querySelector(".layers").addEventListener("click", (event) => {
  const name = event.target.closest("button:enabled")?.dataset.layer;
  if (!name) return;
  view.layers[name] = !view.layers[name];
  drawLayers();
  redrawChart();
});
$("lang").addEventListener("click", () => {
  lang = lang === "en" ? "zh" : "en";
  T = TEXT[lang];
  try { localStorage.setItem("lang", lang); } catch { /* storage is blocked */ }
  const address = new URL(location);
  address.searchParams.set("lang", lang);
  history.replaceState(null, "", address);
  drawWords();
  if ($("stock").hidden) return route();
  drawHeading();
  drawDetails();
  drawSmaCard();
  drawPeCard();
  drawDcfCard();
  redrawChart();
});
$("range").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button) { view.range = Number(button.dataset.v); applyRange(); }
});
$("window").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  view.window = Number(button.dataset.v);
  view.band = peBand(view.stock, view.window);
  drawLayers();
  drawPeCard();
  drawChart();
});
$("sliders").addEventListener("input", (event) => {
  view.assume = { ...view.assume, [event.target.id]: Number(event.target.value) / 100 };
  drawDcfCard();
  drawDcfLines();
  drawReadout(-1);
});
$("sliders").addEventListener("reset", (event) => {
  event.preventDefault();
  view.assume = defaults(view.stock);
  drawDcfCard();
  drawDcfLines();
  drawReadout(-1);
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (!$("stock").hidden) drawChart(); });

// The plot settles after the chart resizes, so place the labels again then.
new ResizeObserver(() => { if (view.chart && !$("stock").hidden) requestAnimationFrame(drawEdges); }).observe($("chart"));

let turn = 0;
async function route() {
  const mine = ++turn;
  const ticker = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  if (!$("list").hidden) list.scroll = scrollY;
  $("message").textContent = "";
  $("stock").hidden = true;
  if (ticker) $("list").hidden = true;
  try {
    if (ticker) {
      if (!/^[A-Z0-9.-]{1,12}$/i.test(ticker)) throw new Error("not a ticker");
      scrollTo(0, 0);
      await showStock(ticker.toUpperCase());
      if (mine !== turn) return;
    } else {
      await showList();
      if (mine !== turn) return;
      $("list").hidden = false;
      scrollTo(0, list.scroll);
    }
  } catch (error) {
    console.error(error);
    if (mine === turn) $("message").replaceChildren(ticker ? T.failStock(ticker) : T.failList, ...(ticker ? [make("a", { href: "#/", textContent: T.backLink })] : []));
  }
}
drawWords();
addEventListener("hashchange", route);
if (window.LightweightCharts) route();
else addEventListener("DOMContentLoaded", route);

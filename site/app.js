import { dcf, defaults, peBand, peCeiling, peSeries, scenarios, trend, yearsBefore, BAND_LEVELS } from "./valuation.js";

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const SYMBOL = { HKD: "HK$", USD: "$" };
const money = (value, currency) => {
  if (value === null || value === undefined) return "n/a";
  const digits = Math.abs(value) >= 1000 ? 0 : 2;
  return `${value < 0 ? "-" : ""}${SYMBOL[currency]}${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
const billions = (value, currency) => `${value < 0 ? "-" : ""}${SYMBOL[currency]}${(Math.abs(value) / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}bn`;
const signed = (value, digits = 0) => `${value > 0 ? "+" : value < 0 ? "-" : ""}${Math.abs(value * 100).toFixed(digits)}%`;
const percent = (value, digits = 0) => `${(value * 100).toFixed(digits)}%`;
const day = (text) => new Date(`${text}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const WHY = {
  financial: "A DCF doesn't suit banks, insurers and other financial companies: deposits and client money distort their cash flow.",
  lender: "This group owns a bank or lending arm, and its deposits or loans are mixed into the accounts, so a DCF would be meaningless.",
  history: "Yahoo has fewer than three years of cash flow for this company, too few for a DCF.",
  negative: "Free cash flow has averaged below zero over the last three years, so there is nothing to project.",
};

async function load(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

function press(group, value) {
  for (const button of $(group).querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.v === String(value)));
}

// ---------- list ----------

const list = { data: null, market: "", sort: "sma", down: true, scroll: 0 };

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
  const cell = (value) => make("span", value === null ? { textContent: "n/a", className: "na" } : { textContent: signed(value) });
  const rank = cell(null);
  if (stock.rank !== null) {
    rank.className = "";
    rank.textContent = percent(stock.rank);
    const dot = make("i");
    dot.style.left = percent(stock.rank);
    rank.append(make("span", { className: "rank" }, dot));
  } else if (stock.loss) rank.textContent = "loss";
  const name = make("div", {}, make("b", { textContent: stock.n }), make("small", { textContent: `${stock.t}  ${money(stock.p, stock.c)}` }));
  return make("li", {}, make("a", { className: "row", href: `#/${stock.t}` }, name, spark(stock.spark), cell(stock.sma), rank, stock.dcf !== null && stock.dcf <= 0 ? make("span", { textContent: "below 0", className: "na" }) : cell(stock.gap)));
}

function drawList() {
  const words = $("search").value.trim().toLowerCase();
  const key = list.sort;
  const shown = list.data.stocks.filter((s) => (!list.market || s.m === list.market) && (!words || s.n.toLowerCase().includes(words) || s.t.toLowerCase().includes(words)));
  shown.sort((a, b) => {
    if (key === "n") return (list.down ? -1 : 1) * a.n.localeCompare(b.n);
    if (a[key] === null || b[key] === null) return (a[key] === null) - (b[key] === null) || a.n.localeCompare(b.n);
    return (list.down ? -1 : 1) * (a[key] - b[key]);
  });
  $("rows").replaceChildren(...shown.map(row));
  $("none").hidden = shown.length > 0;
  press("market", list.market);
  for (const button of document.querySelectorAll("[data-sort]")) {
    button.setAttribute("aria-pressed", String(button.dataset.sort === key));
    button.dataset.dir = list.down ? "down" : "up";
  }
}

async function showList() {
  list.data ??= await load("data/index.json");
  const newest = (market) => list.data.stocks.filter((s) => s.m === market).map((s) => s.d).sort().at(-1);
  $("built").textContent = `Closing prices: HK ${day(newest("HK"))}, US ${day(newest("US"))}`;
  document.title = "Stock valuation bands";
  drawList();
}

// ---------- one stock ----------

const view = { stock: null, layers: { sma: true, pe: true, dcf: true, ratio: true, eps: true }, range: 5, window: 10, assume: null, chart: null };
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
  const below = ["ratio", "eps"].filter((name) => layers[name] && has[name]); // panels under the price
  $("chart").style.setProperty("--panes", below.length);
  view.chart?.remove();
  for (const id of ["above", "below", "rationame", "epsname"]) $(id).hidden = true; // the last chart's labels
  const L = window.LightweightCharts;
  const [ink, soft, rule, smaColour, peColour, dcfColour] = ["ink", "soft", "rule", "sma", "pe", "dcf"].map(css);
  const priceHeight = $("chart").clientHeight - below.length * 120;
  const chart = L.createChart($("chart"), {
    autoSize: true,
    layout: { background: { color: "transparent" }, textColor: soft, fontSize: 12, fontFamily: getComputedStyle(document.body).fontFamily, attributionLogo: true, panes: { separatorColor: rule, enableResize: false } },
    grid: { vertLines: { visible: false }, horzLines: { color: rule } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.06, bottom: 0.06 } },
    timeScale: { borderColor: rule, minBarSpacing: 0.02, fixLeftEdge: true, fixRightEdge: true },
    crosshair: { mode: L.CrosshairMode.Magnet, vertLine: { color: soft, labelBackgroundColor: ink }, horzLine: { visible: false, labelVisible: false } },
    handleScroll: { vertTouchDrag: false },
    localization: { priceFormatter: (value) => value.toLocaleString("en-US", { maximumFractionDigits: value >= 100 ? 0 : value >= 10 ? 1 : 2 }) },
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
  view.panes = below;
  view.ratio = null;
  below.forEach((name, i) => {
    const values = name === "eps" ? stock.eps : peSeries(stock.close, stock.eps);
    const ceiling = name === "ratio" ? peCeiling(view.band) : Infinity;
    const parts = runs(stock.dates, values);
    parts.forEach((data) => {
      const today = data.at(-1).time === stock.dates.at(-1);
      const series = chart.addSeries(L.LineSeries, {
        color: name === "eps" ? css("eps") : peColour, lineWidth: 2, priceLineVisible: false, lastValueVisible: today, crosshairMarkerRadius: 4,
        lineType: name === "eps" ? L.LineType.WithSteps : L.LineType.Simple,
        autoscaleInfoProvider: (original) => {
          const info = original();
          if (!info?.priceRange) return info;
          const { minValue, maxValue } = info.priceRange;
          return minValue >= ceiling ? null : { ...info, priceRange: { minValue, maxValue: Math.min(maxValue, ceiling) } };
        },
      }, i + 1);
      series.setData(data);
      series.priceScale().applyOptions({ scaleMargins: { top: 0.26, bottom: 0.08 } });
      if (data !== parts.at(-1)) return;
      if (name === "ratio") view.ratio = series;
      const guide = name === "eps" ? (stock.eps.some((v) => v !== null && v < 0) ? 0 : null) : view.band.ok ? view.band.multiples[2] : null;
      if (guide !== null) series.createPriceLine({ price: guide, color: soft, lineWidth: 1, lineStyle: L.LineStyle.Dashed, axisLabelVisible: false });
    });
  });
  chart.panes().forEach((pane, i) => pane.setStretchFactor(i ? 120 : priceHeight));
  view.dcfColour = dcfColour;
  view.dcfLines = [];
  drawDcfLines();
  chart.subscribeCrosshairMove((move) => drawReadout(move.time ? stock.dates.indexOf(String(move.time)) : -1));
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => requestAnimationFrame(drawEdges));
  applyRange();
  drawReadout(-1);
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
        price: value, color: view.dcfColour, lineWidth: name === "base" ? 2 : 1, title: `DCF ${name}`,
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
  const panes = view.chart.panes().map((pane) => pane.getHeight());
  const height = panes[0];
  $("below").style.top = `${height}px`;
  drawPaneNames(panes);
  const beyond = { above: [], below: [] };
  if (levels) for (const [name, value] of Object.entries(levels)) {
    const y = value === null ? null : view.price.priceToCoordinate(value);
    if (y === null) continue;
    if (y < 0) beyond.above.push([name, value]);
    else if (y > height) beyond.below.push([name, value]);
  }
  for (const side of ["above", "below"]) {
    $(side).hidden = !beyond[side].length;
    const names = beyond[side].map(([name, value]) => `${name} ${value > 0 ? money(value, view.stock.currency) : "below zero"}`).join(", ");
    $(side).textContent = `${side === "above" ? "↑" : "↓"} DCF ${names}`;
  }
}

// Each panel under the price is named in its top corner.
function drawPaneNames(heights) {
  const { stock, band, panes } = view;
  for (const name of ["ratio", "eps"]) {
    const i = panes.indexOf(name);
    const node = $(`${name}name`);
    node.hidden = i < 0;
    if (i < 0) continue;
    node.style.top = `${heights.slice(0, i + 1).reduce((sum, h) => sum + h + 1, 0) + 5}px`; // 1px separators
    if (name === "eps") {
      node.replaceChildren(make("b", { textContent: "EPS" }), ` ${stock.epsSource === "annual" ? "latest annual report" : "last four quarters"}, ${SYMBOL[stock.currency]}`);
      continue;
    }
    const seen = view.chart.timeScale().getVisibleLogicalRange();
    const top = seen && peSeries(stock.close, stock.eps).slice(Math.max(0, Math.floor(seen.from)), Math.ceil(seen.to) + 1).reduce((max, v) => Math.max(max, v ?? 0), 0);
    const cut = top && view.ratio.priceToCoordinate(top) < 0;
    node.replaceChildren(make("b", { textContent: "PE" }), `${band.ok ? ` dashed: median ${band.multiples[2].toFixed(1)}` : ""}${cut ? ", spikes cut off" : ""}`);
  }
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
  if (layers.sma) items.push(item("200-day SMA", money(stock.sma[i], stock.currency), "sma"));
  const has = usable(), eps = stock.eps[i];
  if (layers.pe || (layers.ratio && has.ratio)) {
    items.push(item("PE", eps === null ? "n/a" : eps <= 0 ? "loss" : (stock.close[i] / eps).toFixed(1), "pe"));
    if (layers.pe && band.ok && eps > 0) items.push(item("Median PE price", money(band.lines[2][i], stock.currency), "pe"));
  }
  if (layers.eps && has.eps) items.push(item("EPS", money(eps, stock.currency), "eps"));
  const levels = layers.dcf && dcfLevels();
  if (levels) items.push(item("DCF base", levels.base > 0 ? money(levels.base, stock.currency) : "below zero", "dcf"));
  $("readout").replaceChildren(...items);
}

const lead = (text) => make("p", { className: "lead", textContent: text });
const text = (content, className = "") => make("p", { textContent: content, className });

function table(head, rows, total) {
  const body = make("tbody", {}, ...rows.map((cells, i) => make("tr", { className: total && i === rows.length - 1 ? "total" : "" }, ...cells.map((c) => make("td", { textContent: c })))));
  return make("table", {}, make("thead", {}, make("tr", {}, ...head.map((h) => make("th", { textContent: h, scope: "col" })))), body);
}

function drawSmaCard() {
  const { stock } = view;
  const line = trend(stock);
  const body = $("cardsma").querySelector(".body");
  if (!line.ok) return body.replaceChildren(text("Fewer than 200 days of prices."));
  body.replaceChildren(
    lead(`${percent(Math.abs(line.gap), 1)} ${line.gap >= 0 ? "above" : "below"}`),
    text(`The price is ${money(stock.close.at(-1), stock.currency)} and its simple moving average over the last 200 trading days is ${money(line.average, stock.currency)}. The SMA is ${line.rising ? "rising" : "falling"}, compared with 20 trading days ago.`),
  );
}

function drawPeCard() {
  const { stock, band } = view;
  press("window", view.window);
  const body = $("cardpe").querySelector(".body");
  const parts = [];
  const eps = stock.eps.at(-1);
  if (stock.epsSource === "none") parts.push(text("Yahoo has no usable earnings history for this stock, so there is no PE band."));
  else if (eps === null) parts.push(lead("No PE today"), text("The latest trailing earnings are missing or too small to give a meaningful PE."));
  else if (eps <= 0) parts.push(lead("Loss-making"), text(`Trailing earnings are ${money(eps, stock.currency)} a share, so there is no PE today.`));
  else if (band.ok) parts.push(lead(`PE ${band.now.toFixed(1)}`), text(`Higher than or equal to ${percent(band.rank)} of trading days since ${day(band.first)}. Trailing earnings are ${money(eps, stock.currency)} a share.`));
  else parts.push(lead(`PE ${band.now.toFixed(1)}`), text("There is too little PE history for a band."));
  if (band.ok) {
    const names = ["10th percentile", "25th", "Median", "75th", "90th"];
    parts.push(table(["Band line", "PE", eps > 0 ? "Price today" : ""], BAND_LEVELS.map((_, i) => [names[i], band.multiples[i].toFixed(1), eps > 0 ? money(band.multiples[i] * eps, stock.currency) : ""])));
  }
  if (stock.epsSource === "annual") parts.push(text("Uses annual reports, because Yahoo's quarterly results for this stock have gaps. The band covers only about four years, and earnings can be over a year old.", "warn"));
  else if (stock.epsSource === "quarterly" && band.now > 0 && stock.yahooPe && Math.abs(band.now / stock.yahooPe - 1) > 0.25) {
    parts.push(text(`Uses announced earnings, which usually leave out one-off items. On reported earnings Yahoo's PE is ${stock.yahooPe.toFixed(1)}.`, "warn"));
  }
  if (stock.epsEstimated) parts.push(text("Yahoo is missing one of the last four quarters, so it is estimated from the same quarter a year earlier and the growth since.", "warn"));
  if (stock.reportsIn !== stock.currency) parts.push(text(`Earnings are converted from ${stock.reportsIn} at each day's rate.`, "soft"));
  body.replaceChildren(...parts);
}

function drawDcfCard() {
  const { stock, assume } = view;
  const body = $("carddcf").querySelector(".body");
  $("sliders").hidden = !stock.dcf.ok;
  $("working").replaceChildren();
  if (!stock.dcf.ok) return body.replaceChildren(lead("Not applicable"), text(WHY[stock.dcf.why]));
  const inputs = stock.dcf, c = stock.currency, price = stock.close.at(-1);
  const levels = dcfLevels();
  const value = dcf(inputs, assume);
  const gap = levels.base / price - 1;
  body.replaceChildren(
    lead(levels.base > 0 ? `${money(levels.base, c)} a share` : "Below zero"),
    text(levels.base > 0
      ? `${percent(Math.abs(gap))} ${gap >= 0 ? "above" : "below"} the price. Low case ${levels.low > 0 ? money(levels.low, c) : "below zero"}, high case ${money(levels.high, c)}.`
      : "Debt and minority interests are worth more than the projected cash flow on these assumptions."),
  );
  for (const name of ["growth", "discount", "terminal"]) {
    $(name).value = assume[name] * 100;
    $(`${name}out`).textContent = percent(assume[name], name === "terminal" ? 2 : 1);
  }
  const growth = inputs.growth === null ? "" : ` Revenue grew ${signed(inputs.growth, 1)} a year over the reported years; the default growth limits that to between 0% and 15%.`;
  $("working").replaceChildren(
    table(["How it adds up", billions(1e9, c).replace(/[\d.]+bn/, "bn")], [
      ["Cash flow, years 1 to 10", billions(value.explicit, c)],
      ["Cash flow after year 10", billions(value.later, c)],
      ["Cash and short-term investments", billions(inputs.cash, c)],
      ["Debt", billions(-inputs.debt, c)],
      ["Minority interests", billions(-inputs.minority, c)],
      [`Value of ${(inputs.shares / 1e9).toFixed(2)}bn shares`, billions(value.equity, c)],
    ], true),
    text(`Starts from ${billions(inputs.flow, c)} a year, the average free cash flow before interest for the three years to ${day(inputs.year_end)}.${growth} The low and high cases move growth by 3 points and the discount rate by 1 point.`, "soft"),
  );
}

async function showStock(ticker) {
  const stock = await load(`data/stocks/${encodeURIComponent(ticker)}.json`);
  view.stock = stock;
  view.assume = stock.dcf.ok ? defaults(stock) : null;
  view.band = peBand(stock, view.window);
  document.title = `${stock.name} valuation`;
  $("name").textContent = stock.name;
  $("sub").textContent = [stock.ticker, stock.industry].filter(Boolean).join(", ");
  $("price").textContent = money(stock.close.at(-1), stock.currency);
  $("date").textContent = `Close, ${day(stock.updated)}`;
  $("stock").hidden = false;
  drawLayers();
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

$("search").addEventListener("input", drawList);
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
  const range = view.chart.timeScale().getVisibleLogicalRange();
  drawChart();
  if (range) view.chart.timeScale().setVisibleLogicalRange(range);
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

// Panel heights settle after the chart resizes, so place the labels again then.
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
    if (mine === turn) $("message").replaceChildren(ticker ? `Couldn't load ${ticker}. ` : "Couldn't load the stock list. Check your connection and reload.", ...(ticker ? [make("a", { href: "#/", textContent: "Back to all stocks" })] : []));
  }
}
addEventListener("hashchange", route);
if (window.LightweightCharts) route();
else addEventListener("DOMContentLoaded", route);

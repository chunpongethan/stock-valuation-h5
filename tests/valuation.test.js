import assert from "node:assert/strict";
import test from "node:test";
import { dcf, defaults, growthPath, peBand, peCeiling, quantile, scenarios, summary, trend, yearsBefore } from "../site/valuation.js";

const near = (a, b, within = 1e-9) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);
const days = (n) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10));
const stock = (close, eps, extra = {}) => ({
  ticker: "X", name: "X", market: "US", currency: "USD", updated: "2020-12-31",
  dates: days(close.length), close, eps, sma: close.map(() => 100), dcf: { ok: false, why: "financial" }, ...extra,
});

test("quantiles match numpy's percentiles", () => {
  // numpy.percentile([1, 2, 4, 8, 16], [10, 25, 50, 75, 90])
  const values = [1, 2, 4, 8, 16];
  [[0.1, 1.4], [0.25, 2], [0.5, 4], [0.75, 8], [0.9, 12.8]].forEach(([q, want]) => near(quantile(values, q), want));
  assert.equal(quantile([], 0.5), null);
});

test("a flat, no-growth cash flow is worth flow over the discount rate", () => {
  const value = dcf({ flow: 100, cash: 0, debt: 0, minority: 0, shares: 10 }, { growth: 0, discount: 0.1, terminal: 0 });
  near(value.perShare, 100);
});

test("a DCF worked by hand", () => {
  // Growth 10% for 5 years, then 8.5, 7, 5.5, 4, 2.5%; discounted at 9%. Written out year by year.
  const rates = [1.1, 1.1, 1.1, 1.1, 1.1, 1.085, 1.07, 1.055, 1.04, 1.025];
  let flow = 1000, worth = 0, factor = 1;
  for (const rate of rates) { flow *= rate; factor *= 1.09; worth += flow / factor; }
  worth += (flow * 1.025) / 0.065 / factor;
  const value = dcf({ flow: 1000, cash: 500, debt: 800, minority: 50, shares: 100 }, { growth: 0.1, discount: 0.09, terminal: 0.025 });
  near(value.perShare, (worth + 500 - 800 - 50) / 100, 1e-6);
});

test("growth holds for five years, then fades to the terminal rate", () => {
  const path = growthPath(0.1, 0.025);
  path.slice(0, 5).forEach((rate) => near(rate, 0.1));
  near(path[5], 0.085);
  near(path[9], 0.025);
});

test("the base value sits between low and high", () => {
  const { low, base, high } = scenarios({ flow: 100, cash: 0, debt: 0, minority: 0, shares: 10 }, { growth: 0.05, discount: 0.09, terminal: 0.025 });
  assert.ok(low.perShare < base.perShare && base.perShare < high.perShare);
});

test("no value when the discount rate doesn't exceed terminal growth", () => {
  assert.equal(dcf({ flow: 1, cash: 0, debt: 0, minority: 0, shares: 1 }, { growth: 0, discount: 0.02, terminal: 0.02 }), null);
});

test("the band breaks where EPS is negative or missing", () => {
  const eps = Array(200).fill(5);
  eps[50] = -1; eps[51] = null;
  const band = peBand(stock(Array(200).fill(100), eps), 0);
  assert.equal(band.days, 198);
  band.lines.forEach((line) => { assert.equal(line[50], null); assert.equal(line[51], null); near(line[52], 100); });
  near(band.multiples[2], 20);
});

test("the PE panel cuts brief spikes but never today's PE", () => {
  const eps = Array(400).fill(5);
  for (let i = 100; i < 110; i++) eps[i] = 0.1; // PE 1000 for ten days
  near(peCeiling(peBand(stock(Array(400).fill(100), eps), 0)), 40);
  eps[399] = 0.1;
  near(peCeiling(peBand(stock(Array(400).fill(100), eps), 0)), 1100, 1e-6);
  assert.equal(peCeiling({ ok: false, now: null }), Infinity);
});

test("the window drops older PEs", () => {
  const n = 366 * 2 + 10;
  const close = Array.from({ length: n }, (_, i) => (i < 366 ? 1000 : 100));
  const s = stock(close, Array(n).fill(5));
  near(peBand(s, 1).multiples[4], 20);
  assert.ok(peBand(s, 0).multiples[4] > 100);
});

test("a short PE history gives no band", () => assert.equal(peBand(stock(Array(50).fill(100), Array(50).fill(5)), 0).ok, false));

test("rank is the share of days at or below today's PE", () => {
  const close = Array.from({ length: 200 }, (_, i) => i + 1);
  assert.equal(peBand(stock(close, Array(200).fill(1)), 0).rank, 1);
});

test("defaults cap growth and use a higher HK discount rate", () => {
  const make = (growth, market) => defaults({ market, dcf: { growth } });
  assert.deepEqual(make(0.6, "US"), { growth: 0.15, discount: 0.09, terminal: 0.025 });
  assert.deepEqual(make(-0.2, "HK"), { growth: 0, discount: 0.1, terminal: 0.025 });
  near(make(0.0712, "US").growth, 0.07);
});

test("trend compares with the 200-day average and 20 days ago", () => {
  const s = stock(Array(200).fill(110), Array(200).fill(5));
  s.sma = s.sma.map((_, i) => 80 + i / 10);
  const line = trend(s);
  near(line.gap, 110 / 99.9 - 1);
  assert.equal(line.rising, true);
});

test("leap days step back to the 28th", () => {
  assert.equal(yearsBefore("2024-02-29", 1), "2023-02-28");
  assert.equal(yearsBefore("2026-12-24", 10), "2016-12-24");
});

test("the summary marks a DCF that doesn't apply", () => {
  const row = summary(stock(Array(300).fill(100), Array(300).fill(5)));
  assert.equal(row.dcf, null);
  assert.equal(row.why, "financial");
  assert.equal(row.pe, 20);
  assert.equal(row.spark.at(-1), 100);
});

test("the summary marks a loss-making stock", () => {
  const eps = Array(300).fill(5);
  eps[299] = -1;
  const row = summary(stock(Array(300).fill(100), eps));
  assert.equal(row.loss, true);
  assert.equal(row.rank, null);
});

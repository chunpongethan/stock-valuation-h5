import assert from "node:assert/strict";
import test from "node:test";
import { active, empty, passes } from "../site/filter.js";
import { lastYear, marketValue, summary } from "../site/valuation.js";

const stock = { cap: 3e12, pe: 12, sma: -0.07, gap: 0.3 };
const set = (changes) => ({ ...empty(), ...changes });

test("no limits lets every stock through", () => {
  assert.deepEqual(active(empty()), []);
  assert.ok(passes({ cap: null, pe: null, sma: null, gap: null }, empty()));
});

test("limits include their ends, work alone or together, and may be typed backwards", () => {
  assert.ok(passes(stock, set({ pe: [12, 12] })) && passes(stock, set({ sma: [-7 / 100, null] })));
  assert.ok(!passes(stock, set({ pe: [null, 11.9] })) && !passes(stock, set({ gap: [0.31, null] })));
  assert.ok(passes(stock, set({ pe: [20, 5], cap: [1e12, null], sma: [null, 0], gap: [0, null] })));
  assert.ok(!passes(stock, set({ pe: [5, 20], cap: [4e12, null] })));
  assert.ok(!passes(stock, set({ sma: [0, null] })) && passes({ ...stock, sma: 0 }, set({ sma: [0, 0] })));
});

test("a stock without the figure is left out once that figure is limited", () => {
  assert.ok(!passes({ ...stock, pe: null }, set({ pe: [null, 100] })));
  assert.ok(passes({ ...stock, pe: null }, set({ cap: [1, null] })));
});

test("market value is in the stock's currency, and in Hong Kong dollars for the list", () => {
  const dates = ["2024-06-28", "2025-01-02", "2025-06-27", "2025-06-30", "2025-12-31", "2026-06-29"];
  const made = { ticker: "X", name: "X", market: "US", currency: "USD", updated: dates.at(-1), dates, close: [50, 300, 100, 90, 130, 120],
    eps: Array(6).fill(1), sma: Array(6).fill(100), dcf: { ok: false, why: "financial" }, details: { shares: 1e9 } };
  assert.equal(marketValue(made), 120e9);
  assert.equal(summary(made).cap, 936e9);
  assert.equal(summary({ ...made, currency: "HKD" }).cap, 120e9);
  assert.equal(summary({ ...made, details: undefined }).cap, null);
  const year = lastYear(made); // from the last close on or before 29 June 2025
  assert.deepEqual([year.high, year.low], [130, 90]);
  assert.ok(Math.abs(year.change - 0.2) < 1e-12);
  assert.equal(lastYear({ ...made, dates: dates.slice(3), close: made.close.slice(3) }).change, null);
});

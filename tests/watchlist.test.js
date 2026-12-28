import assert from "node:assert/strict";
import test from "node:test";
import { parse, toggled, watchlist } from "../site/watchlist.js";

const memory = (start = {}) => ({ data: { ...start }, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

test("adding and removing a stock is saved", () => {
  const store = memory();
  const mine = watchlist(() => store);
  assert.equal(mine.toggle("0700.HK"), true);
  assert.equal(mine.toggle("BRK-B"), true);
  assert.equal(store.data.watch, '["0700.HK","BRK-B"]');
  assert.equal(mine.toggle("0700.HK"), false);
  assert.ok(!mine.has("0700.HK") && mine.has("BRK-B") && mine.size === 1);
  assert.ok(watchlist(() => store).has("BRK-B"));
});

test("damaged or odd saved data is ignored", () => {
  for (const bad of [null, "", "{", "5", '{"a":1}']) assert.deepEqual(parse(bad), []);
  assert.deepEqual(parse('["AAPL","AAPL",7,null,"<b>","V"]'), ["AAPL", "V"]);
  assert.deepEqual(toggled(["A", "B"], "A"), ["B"]);
});

test("a change made in another tab isn't lost", () => {
  const store = memory();
  const one = watchlist(() => store), two = watchlist(() => store);
  one.toggle("AAPL");
  two.toggle("MSFT");
  one.read();
  assert.ok(one.has("AAPL") && one.has("MSFT"));
});

test("it still works for the visit when storage is blocked", () => {
  const mine = watchlist(() => { throw new Error("blocked"); });
  mine.toggle("AAPL");
  mine.toggle("MSFT");
  assert.ok(mine.has("AAPL") && mine.has("MSFT"));
});

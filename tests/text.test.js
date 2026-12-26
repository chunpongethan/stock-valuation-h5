import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TEXT } from "../site/text.js";

const { en, zh } = TEXT;
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const shape = (value) => (typeof value === "function" ? `function/${value.length}` : Array.isArray(value) ? value.map(shape) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, shape(value[k])])) : typeof value);

test("both languages have the same text", () => {
  const plain = ({ names, industries, ...rest }) => shape(rest);
  assert.deepEqual(plain(zh), plain(en));
});

test("every stock has a Chinese name", () => {
  const tickers = read("stocks.csv").trim().split(/\r?\n/).slice(1).map((line) => line.split(",")[0]);
  assert.ok(tickers.length > 100);
  assert.deepEqual(tickers.filter((t) => !zh.names[t]), []);
  assert.deepEqual(Object.keys(zh.names).filter((t) => !tickers.includes(t)), []);
});

test("the page and the app only ask for text that exists", () => {
  const page = [...read("site/index.html").matchAll(/data-(?:t|label|hint)="(\w+)"/g)].map((m) => m[1]);
  const app = [...read("site/app.js").matchAll(/\bT\.(\w+)/g)].map((m) => m[1]);
  assert.ok(page.length > 30 && app.length > 40);
  assert.deepEqual([...new Set([...page, ...app])].filter((key) => !(key in en)), []);
});

test("amounts use billions in English and 億 in Chinese", () => {
  assert.equal(en.big(-1234567890123, "HKD"), "-HK$1,234.6bn");
  assert.equal(zh.big(-1234567890123, "HKD"), "-HK$12,345.7億");
  assert.equal(en.day("2026-12-24"), "24 Dec 2026");
  assert.equal(zh.day("2026-12-04"), "2026年12月4日");
});

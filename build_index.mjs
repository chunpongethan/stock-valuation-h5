// Writes site/data/index.json, the list page's summary, from the per-stock files.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { summary } from "./site/valuation.js";

const folder = new URL("./site/data/", import.meta.url);
const files = new Set(readdirSync(new URL("stocks/", folder)));
const tickers = readFileSync(new URL("./stocks.csv", import.meta.url), "utf8").trim().split(/\r?\n/).slice(1).map((row) => row.split(",")[0]);
const stocks = tickers.filter((ticker) => files.has(`${ticker}.json`))
  .map((ticker) => summary(JSON.parse(readFileSync(new URL(`stocks/${ticker}.json`, folder), "utf8"))));
writeFileSync(new URL("index.json", folder), JSON.stringify({ built: new Date().toISOString(), stocks }));
console.log(`index: ${stocks.length} of ${tickers.length} stocks`);

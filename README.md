# Stock valuation bands

A phone-first site showing 242 Hong Kong and US stocks against three yardsticks on one chart: the 200-day SMA, the stock's own PE band, and a DCF value.

- **Filters:** market value (US stocks at HK$7.8 to the dollar), PE, distance from the 200-day SMA, and DCF value against the price.
- **Stock details:** market value is Yahoo's share count, all classes, times the latest close. Dividends and yearly results are refetched weekly.
- **Watchlist:** stars on the list and stock pages. It is saved in the visitor's browser (`localStorage`), never sent anywhere.
- **Languages:** English and Traditional Chinese, switched by the button at the top right or by `?lang=zh` and `?lang=en`. All the words are in `site/text.js`.
- **200-day SMA:** the simple moving average of the last 200 split-adjusted closes.
- **PE and EPS lines:** the daily PE and the trailing EPS behind it, drawn over the price. PE reads off the left axis; EPS has a scale of its own. Short PE spikes from near-zero earnings can run off the top; the note under the chart says when.
- **PE band:** trailing EPS times the 10th, 25th, 50th, 75th and 90th percentiles of the stock's own PE. EPS counts from the day after it was announced. The percentiles use the whole chosen window, so past parts of the band describe history; they weren't known at the time. It is off until switched on with its button.
- **DCF:** ten years of free cash flow to the firm. Growth holds for five years, then fades to the terminal rate. Banks, insurers and other financial companies are left out.

## Run it

```bash
pip install -r requirements.txt
python build_data.py            # or: python build_data.py AAPL 0700.HK, or --saved to recalculate offline
node build_index.mjs
python -m http.server 8600 --directory site
```

Tests: `python -m pytest tests` and `node --test`.

## Limits

- Data comes from Yahoo Finance and can be late or wrong. It is meant for personal use.
- Yahoo has gaps in quarterly EPS for many Hong Kong stocks. Those use annual reports, which cover about four years, and the site says so.
- Where Yahoo lacks a single quarter, it is estimated from the same quarter a year earlier and the growth since.
- Announced EPS usually leaves out one-off items, so its PE can differ from the PE on reported earnings.
- Research only, not investment advice.

Charts use [TradingView Lightweight Charts™](https://www.tradingview.com/) (Apache 2.0; the licence and notice are in `site/vendor/`).

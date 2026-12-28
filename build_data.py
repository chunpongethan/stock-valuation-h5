"""Fetch Yahoo data and write one JSON file per stock for the site.

    python build_data.py                 every stock in stocks.csv
    python build_data.py AAPL 0700.HK    just these
    python build_data.py --saved         recalculate from the last download, without Yahoo's prices

Prices are fetched on every run, and the last download is used if that fails. Company facts (announced EPS, annual reports) are cached in
.cache/facts and refetched weekly, or once an expected results date has passed. A stock that
fails keeps its last good file. build_index.mjs then writes the list page's summary.

EPS is trailing twelve months, in the listing currency, and is only used from the day after it
was announced. Two sources, in order:
    quarterly   the last four announced quarters (Yahoo's earnings dates, as adjusted by analysts)
    annual      net income over shares from annual reports, taken as known 120 days after year end
"""
from __future__ import annotations

import csv
import json
import math
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf
from yfinance.exceptions import YFRateLimitError

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "site" / "data"
FACTS = ROOT / ".cache" / "facts"
CLOSES = ROOT / ".cache" / "closes"

YEARS_SHOWN = 15
SMA_DAYS = 200
WORKERS = 2  # with 4, Yahoo has refused every request for a while
BACKOFF = (10, 30, 60)
FACTS_MAX_AGE_DAYS = 7

REPORT_LAG_DAYS = 120       # HK and US annual reports are out within this long after year end
YEAR_WINDOW = 350           # four quarterly announcements fall in this many days; a fifth doesn't
MISSING_GAP = (140, 230)    # days between announcements when exactly one in between is missing
EPS_EXPIRES_DAYS = 200      # quarterly EPS this old means a results date is missing
ANNUAL_EXPIRES_DAYS = 500   # known-from to the next year's known-from, plus slack
MIN_QUARTERLY_TTM = 0.40    # below this, rounding each quarter to a cent moves the total over 5%
AGREEMENT = (0.6, 1.7)      # HK only: announced EPS over reported EPS, else the units are wrong
ENOUGH_QUARTERLY_DAYS = 375 # with this much, current quarterly EPS beats a longer but older annual history
SPLIT_LOOKBACK_DAYS = 730   # Yahoo can be months late in adjusting announced EPS for a split
SHARE_BASIS = (0.67, 1.5)   # Yahoo's market cap over price times reported shares

MARKETS = {"HK": ("HKD", "Asia/Hong_Kong"), "US": ("USD", "America/New_York")}
CLOSE_CUTOFF_HOUR = 17      # today's bar counts as complete after this local hour
# Groups whose accounts include a bank or lender that Yahoo's industry label doesn't show.
OWNS_LENDER = {"0267.HK", "F", "AXP", "DE", "TM", "SONY"}
# Foreign companies in New York. Ordinary shares behind one US share, where it isn't one:
ADS_RATIO = {"TSM": 5, "SHEL": 2, "BHP": 2, "TM": 10, "HDB": 3, "IBN": 2, "SNY": 0.5, "PDD": 4, "SMFG": 1.2}
# These report in another currency, but Yahoo gives their announced EPS in US dollars. (Checked against
# annual reports: ASML, Novo Nordisk, PDD, Royal Bank, Spotify and TD are in the reporting currency.)
EPS_IN_USD = {"TSM", "TM", "SAP", "MUFG", "SAN", "SONY", "HDB", "SMFG", "IBN", "SNY", "BBVA"}
# AstraZeneca's announced EPS still counts the half shares it traded as before February 2026.
ANNUAL_EPS_ONLY = {"AZN"}
# Yahoo says CNY, but SMIC reports, and Yahoo shows, US dollars.
REPORTING_CURRENCY = {"0981.HK": "USD"}
NO_DCF_INDUSTRIES = ("bank", "insurance", "capital markets", "financial data", "asset management", "financial conglomerates")


# ---------- Yahoo ----------

def retry(call, sleep=time.sleep):
    for delay in (*BACKOFF, None):
        try:
            return call()
        except YFRateLimitError:
            if delay is None:
                raise
            sleep(delay)


def number(value) -> float | None:
    value = pd.to_numeric(value, errors="coerce")
    return float(value) if pd.notna(value) and math.isfinite(value) else None


def line(frame: pd.DataFrame, *names: str) -> pd.Series:
    """The first of these statement lines that has any figures."""
    for name in names:
        if name in frame.index:
            row = pd.to_numeric(frame.loc[name], errors="coerce")
            if row.notna().any():
                return row
    return pd.Series(np.nan, index=frame.columns, dtype=float)


def parse_annual(income: pd.DataFrame, balance: pd.DataFrame, cash: pd.DataFrame) -> list[dict]:
    """One row per fiscal year, in the reporting currency."""
    debt = line(balance, "Total Debt")
    parts = line(balance, "Long Term Debt And Capital Lease Obligation").add(
        line(balance, "Current Debt And Capital Lease Obligation"), fill_value=0)
    table = pd.DataFrame({
        "revenue": line(income, "Total Revenue", "Operating Revenue"),
        "net_income": line(income, "Net Income Common Stockholders", "Net Income"),
        "interest": line(income, "Interest Expense").abs(),
        "tax_rate": line(income, "Tax Rate For Calcs"),
        "shares": line(balance, "Ordinary Shares Number", "Share Issued"),
        "cash": line(balance, "Cash Cash Equivalents And Short Term Investments", "Cash And Cash Equivalents"),
        "debt": debt.fillna(parts) if debt.notna().any() else parts,
        "minority": line(balance, "Minority Interest"),
        "fcf": line(cash, "Free Cash Flow"),
        # Interest paid booked under financing was never deducted from operating cash flow.
        "interest_in_financing": line(cash, "Interest Paid Cff").abs(),
    })
    table = table.dropna(subset=["revenue", "net_income", "fcf"], how="all").sort_index()
    return [{"period_end": str(pd.Timestamp(day).date()), **{k: number(v) for k, v in row.items()}}
            for day, row in table.iterrows()]


def parse_announcements(frame: pd.DataFrame | None, timezone: str) -> tuple[list, str | None]:
    """[(local date, EPS)], oldest first, and the next expected results date."""
    if frame is None or frame.empty:
        return [], None
    frame = frame[~frame.index.duplicated()].sort_index()
    days = frame.index.tz_convert(timezone).tz_localize(None).normalize()
    reported = pd.to_numeric(frame["Reported EPS"], errors="coerce").to_numpy()
    rows: list = []
    for day, eps in zip(days, reported):
        if np.isnan(eps):
            continue
        if rows and (day - pd.Timestamp(rows[-1][0])).days < 30:
            rows.pop()  # the same results listed twice
        rows.append((str(day.date()), float(eps)))
    today = pd.Timestamp.now(tz=timezone).tz_localize(None).normalize()
    ahead = [day for day, eps in zip(days, reported) if np.isnan(eps) and day >= today]
    return rows, str(min(ahead).date()) if ahead else None


def dividend(info: dict) -> float | None:
    """The yearly dividend a share, in the listing currency. Yahoo leaves the rate out for a stock that pays none."""
    rate = number(info.get("dividendRate"))
    return 0.0 if rate is None and number(info.get("dividendYield")) == 0 else rate


def fetch_splits(stock: yf.Ticker) -> list:
    """[(date, new shares per old)], the last few years. EPS usually arrives adjusted, so a failure isn't fatal."""
    try:
        splits = retry(lambda: stock.splits)
        return [(str(day.date()), float(ratio)) for day, ratio in splits.items() if ratio > 0][-5:]
    except Exception:
        return []


def fetch_facts(ticker: str, market: str) -> dict:
    stock = yf.Ticker(ticker)
    info = retry(lambda: stock.info)
    if number(info.get("marketCap")) is None:
        raise ValueError("no market cap returned")
    annual = parse_annual(retry(lambda: stock.income_stmt), retry(lambda: stock.balance_sheet), retry(lambda: stock.cashflow))
    try:
        dates = retry(lambda: stock.get_earnings_dates(limit=100))
    except (KeyError, ValueError, AttributeError):  # yfinance raises these when a stock has none
        dates = None
    announced, upcoming = parse_announcements(dates, MARKETS[market][1])
    return {
        "ticker": ticker, "fetched": str(pd.Timestamp.now().date()), "next_results": upcoming,
        "currency": REPORTING_CURRENCY.get(ticker) or info.get("financialCurrency") or MARKETS[market][0],
        "industry": info.get("industry") or "", "sector": info.get("sector") or "",
        "shares": number(info.get("impliedSharesOutstanding")) or number(info.get("sharesOutstanding")),
        "price": number(info.get("currentPrice")) or number(info.get("regularMarketPrice")),
        "market_cap": number(info.get("marketCap")), "yahoo_pe": number(info.get("trailingPE")), "yahoo_eps": number(info.get("trailingEps")),
        "dividend": dividend(info),
        "announced": announced, "annual": annual, "splits": fetch_splits(stock),
    }


def facts_stale(facts: dict, today: pd.Timestamp) -> bool:
    if "dividend" not in facts:  # saved before dividends were
        return True
    fetched = pd.Timestamp(facts["fetched"])
    if (today - fetched).days >= FACTS_MAX_AGE_DAYS:
        return True
    upcoming = facts.get("next_results")
    return bool(upcoming) and fetched <= pd.Timestamp(upcoming) < today


def load_facts(ticker: str, market: str) -> tuple[dict, str]:
    path = FACTS / f"{ticker}.json"
    old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    if old and not facts_stale(old, pd.Timestamp.now().normalize()):
        return old, ""
    try:
        facts = fetch_facts(ticker, market)
    except Exception as error:
        if old is None:
            raise
        return old, f"facts kept from {old['fetched']}: {error!r}"[:160]
    note = ""
    # Yahoo sometimes answers without a table it had last time. Losing history is never real news.
    for name in ("announced", "annual"):
        if old and old[name] and not facts[name]:
            facts[name], note = old[name], f"{name} missing from Yahoo; kept from {old['fetched']}"
    write_json(path, facts)
    return facts, note


def clean_prices(history: pd.DataFrame, market: str, now: pd.Timestamp | None = None) -> pd.Series:
    """Split-adjusted closes by session date, without gap bars or a session still trading."""
    closes = history["Close"][(history["Volume"] > 0) & history["Close"].notna()].astype(float)
    if closes.index.tz is not None:
        closes.index = closes.index.tz_localize(None)
    closes.index = closes.index.normalize()
    closes = closes[~closes.index.duplicated(keep="last")].sort_index()
    local = (pd.Timestamp.now(tz="UTC") if now is None else now).tz_convert(MARKETS[market][1])
    today = local.tz_localize(None).normalize()
    return closes[closes.index <= (today if local.hour >= CLOSE_CUTOFF_HOUR else today - pd.Timedelta(days=1))]


def fetch_closes(ticker: str, market: str) -> pd.Series:
    start = pd.Timestamp.now().normalize() - pd.DateOffset(years=YEARS_SHOWN + 1)
    history = retry(lambda: yf.Ticker(ticker).history(start=str(start.date()), auto_adjust=False))
    closes = clean_prices(history, market) if not history.empty else pd.Series(dtype=float)
    if closes.empty:
        raise ValueError("no prices returned")
    return closes


def load_closes(ticker: str, market: str, saved_only: bool = False) -> tuple[pd.Series, str]:
    path = CLOSES / f"{ticker}.json"
    note = ""
    if not saved_only:
        try:
            closes = fetch_closes(ticker, market)
            write_json(path, {"dates": [str(day.date()) for day in closes.index], "close": closes.tolist()})
            return closes, ""
        except Exception as error:
            if not path.exists():
                raise
            note = f"prices kept: {error!r}"[:160]
    saved = json.loads(path.read_text(encoding="utf-8"))
    return pd.Series(saved["close"], index=pd.DatetimeIndex(saved["dates"]), dtype=float), note


def fetch_fx(pair: str) -> pd.Series:
    rates = retry(lambda: yf.Ticker(f"{pair}=X").history(period="max", auto_adjust=False))["Close"].dropna()
    rates.index = rates.index.tz_localize(None).normalize()
    rates = rates[~rates.index.duplicated(keep="last")].sort_index()
    if rates.empty:
        raise ValueError(f"no {pair} rates")
    return rates


# ---------- EPS ----------

def hold(index: pd.DatetimeIndex, known: list[tuple], expires: int) -> np.ndarray:
    """Each value from the day after its date until the next one, or until it expires."""
    out = np.full(len(index), np.nan)
    if not known:
        return out
    days = pd.DatetimeIndex([row[0] for row in known])
    at = days.searchsorted(index, side="left") - 1  # strictly before, so never on the day itself
    has = at >= 0
    values = np.array([row[1] for row in known], dtype=float)
    age = (index[has] - days[at[has]]).days
    out[has] = np.where(age <= expires, values[at[has]], np.nan)
    return out


def missing_quarter(rows: list, others: list, before: tuple, after: tuple) -> float:
    """The same quarter a year earlier, scaled by growth in the other three, so a quarter that
    is always weak stays weak. Without that history, the average of the quarters either side."""
    def year_ago(day):
        near = [(abs((day - other).days - 365), eps) for other, eps in rows]
        off, eps = min(near)
        return eps if off <= 40 else None

    # Mainland companies report the year end late in the gap, so look across all of it.
    year, edge = pd.Timedelta(days=365), pd.Timedelta(days=20)
    same = [eps for day, eps in rows if before[0] - year + edge < day < after[0] - year - edge]
    base = same[0] if len(same) == 1 else None
    past = [year_ago(day) for day, _ in others]
    now = sum(eps for _, eps in others)
    if base is not None and None not in past and base > 0 and sum(past) > 0 and now > 0:
        return base * now / sum(past)
    return (before[1] + after[1]) / 2


def quarterly_ttm(announced: list) -> list[tuple[pd.Timestamp, float, bool]]:
    """(day, four-quarter total, whether one quarter is estimated) at each announcement.

    Yahoo sometimes lacks one quarter, which is then estimated from results already announced
    by that day. With more missing, the total is NaN."""
    rows = [(pd.Timestamp(day), eps) for day, eps in announced]
    out = []
    for i in range(3, len(rows)):
        day = rows[i][0]
        last = rows[i - 3:i + 1]
        recent = sum((day - other).days < YEAR_WINDOW for other, _ in last)
        total, estimated = float("nan"), False
        if recent == 4 and (day - last[0][0]).days >= 200:
            total = sum(eps for _, eps in last)
        elif recent == 3:
            gap, before = max(((last[k + 1][0] - last[k][0]).days, k) for k in range(3))
            if MISSING_GAP[0] <= gap <= MISSING_GAP[1]:
                total = sum(eps for _, eps in last[1:]) + missing_quarter(rows[:i + 1], last[1:], last[before], last[before + 1])
                estimated = True
        if 0 <= total < MIN_QUARTERLY_TTM:
            total = float("nan")
        out.append((day, total, estimated))
    return out


def annual_eps(annual: list[dict]) -> list[tuple[pd.Timestamp, float]]:
    return [(pd.Timestamp(row["period_end"]) + pd.Timedelta(days=REPORT_LAG_DAYS), row["net_income"] / row["shares"])
            for row in annual if row["net_income"] is not None and row["shares"]]


def split_adjusted(facts: dict) -> list:
    """Announced EPS, with quarters before a recent split divided by it if Yahoo hasn't done so yet.

    An unadjusted split shows as a drop of about its own size between the quarters either side."""
    announced = [tuple(row) for row in facts["announced"]]
    for day, ratio in facts.get("splits") or []:
        if (pd.Timestamp(facts["fetched"]) - pd.Timestamp(day)).days > SPLIT_LOOKBACK_DAYS or 2 / 3 < ratio < 1.5:
            continue
        before = [eps for date, eps in announced if date < day]
        after = [eps for date, eps in announced if date >= day]
        yahoo = trailing_eps(facts)
        if before and after:
            old, new = before[-1], after[0]
        elif len(before) >= 4 and yahoo:
            old, new = sum(before[-4:]), yahoo
        else:
            continue
        if old > 0 and new > 0 and abs(math.log(old / new) - math.log(ratio)) < abs(math.log(old / new)):
            announced = [(date, eps / ratio if date < day else eps) for date, eps in announced]
    return announced


def trailing_eps(facts: dict) -> float | None:
    """Yahoo's own trailing EPS, in the listing currency."""
    if facts.get("yahoo_eps"):
        return facts["yahoo_eps"]
    return facts["price"] / facts["yahoo_pe"] if facts["price"] and facts["yahoo_pe"] else None


def per_listed_share(facts: dict, rates: pd.Series | None) -> tuple[dict, bool]:
    """Facts with EPS put on the basis of the listed share, and whether that EPS is already in the listing currency."""
    ticker = facts.get("ticker")
    in_usd = ticker in EPS_IN_USD and rates is not None
    annual = []
    for row in facts["annual"]:
        row = dict(row)
        if row["shares"]:
            row["shares"] /= ADS_RATIO.get(ticker, 1)
        if in_usd and row["net_income"] is not None:
            row["net_income"] *= float(rates.asof(max(pd.Timestamp(row["period_end"]), rates.index[0])))
        annual.append(row)
    announced = [] if ticker in ANNUAL_EPS_ONLY else split_adjusted(facts)
    return {**facts, "announced": announced, "annual": annual}, in_usd


def agreement(ttm: list, annual: list[dict]) -> float | None:
    """The median of announced over reported EPS at each year end they share."""
    ratios = []
    for row in annual:
        if row["net_income"] is None or not row["shares"] or row["net_income"] <= 0:
            continue
        end = pd.Timestamp(row["period_end"])
        after = [value for day, value, _ in ttm if 5 <= (day - end).days <= REPORT_LAG_DAYS and not math.isnan(value)]
        if after:
            ratios.append(after[0] / (row["net_income"] / row["shares"]))
    return float(np.median(ratios)) if ratios else None


def shares_usable(facts: dict) -> bool:
    """False where the reports count another class of share, as Berkshire's do."""
    shares = [row["shares"] for row in facts["annual"] if row["shares"]]
    if not shares or not facts["market_cap"] or not facts["price"]:
        return False
    return SHARE_BASIS[0] <= facts["market_cap"] / (facts["price"] * shares[-1]) <= SHARE_BASIS[1]


def eps_series(index: pd.DatetimeIndex, facts: dict, market: str, rate: float = 1.0) -> tuple[np.ndarray, str, float | None]:
    """Daily trailing EPS in the reporting currency, its source, and how announced EPS compares with reports."""
    ttm = quarterly_ttm(facts["announced"])
    ratio = agreement(ttm, facts["annual"])
    quarterly = hold(index, ttm, EPS_EXPIRES_DAYS)
    units_ok = market == "US" or (ratio is not None and AGREEMENT[0] <= ratio <= AGREEMENT[1])
    current = len(index) > 0 and not math.isnan(quarterly[-1]) and units_ok
    yearly = hold(index, annual_eps(facts["annual"]), ANNUAL_EXPIRES_DAYS) if shares_usable(facts) else np.full(len(index), np.nan)
    if current and ttm[-1][2] and trailing_eps(facts):  # a filled-in quarter has to land near Yahoo's own total
        current = AGREEMENT[0] <= quarterly[-1] * rate / trailing_eps(facts) <= AGREEMENT[1]
    # Some HK stocks have only a few recent quarters, so the longer history wins.
    if current and (~np.isnan(quarterly)).sum() >= min((~np.isnan(yearly)).sum(), ENOUGH_QUARTERLY_DAYS):
        return quarterly, "quarterly", ratio
    if not np.isnan(yearly).all():
        return yearly, "annual", ratio
    if current:
        return quarterly, "quarterly", ratio
    return np.full(len(index), np.nan), "none", ratio


# ---------- DCF ----------

def dcf_inputs(facts: dict, rate: float) -> dict:
    """Starting figures in the listing currency, or why a DCF doesn't apply."""
    if facts.get("ticker") in OWNS_LENDER:
        return {"ok": False, "why": "lender"}
    industry = facts["industry"].lower()
    if any(word in industry for word in NO_DCF_INDUSTRIES):
        return {"ok": False, "why": "financial"}
    rows = [row for row in facts["annual"] if row["fcf"] is not None]
    if len(rows) < 3 or not facts["shares"]:
        return {"ok": False, "why": "history"}
    flows = []
    for row in rows[-3:]:
        added = 0.0
        if row["interest"] and not row["interest_in_financing"]:
            tax = min(max(row["tax_rate"] if row["tax_rate"] is not None else 0.21, 0.0), 0.5)
            added = row["interest"] * (1 - tax)
        flows.append(row["fcf"] + added)
    average = sum(flows) / 3
    revenue = [(pd.Timestamp(row["period_end"]), row["revenue"]) for row in facts["annual"] if row["revenue"] and row["revenue"] > 0]
    growth = None
    if len(revenue) >= 2:
        years = (revenue[-1][0] - revenue[0][0]).days / 365.25
        growth = (revenue[-1][1] / revenue[0][1]) ** (1 / years) - 1
    latest = rows[-1]
    out = {
        "ok": average > 0, "flow": average * rate,
        "flows": [[row["period_end"], flow * rate] for row, flow in zip(rows[-3:], flows)],
        "growth": growth, "cash": (latest["cash"] or 0) * rate, "debt": (latest["debt"] or 0) * rate,
        "minority": (latest["minority"] or 0) * rate, "shares": facts["shares"], "year_end": latest["period_end"],
    }
    if average <= 0:
        out["why"] = "negative"
    return out


# ---------- output ----------

def details(facts: dict, rate: float) -> dict:
    """Company figures for the details card, in the listing currency. The site works out market value from the shares."""
    shares = facts["shares"] or (facts["market_cap"] / facts["price"] if facts["market_cap"] and facts["price"] else None)
    latest = facts["annual"][-1] if facts["annual"] else None
    convert = lambda value: None if value is None else value * rate
    return {
        "shares": shares, "dividend": facts.get("dividend"),
        "year": latest and {"end": latest["period_end"], "revenue": convert(latest["revenue"]), "profit": convert(latest["net_income"])},
    }


def rounded(values, digits: int = 5) -> list:
    return [None if v is None or not math.isfinite(v) else float(f"{v:.{digits}g}") for v in values]


def write_json(path: Path, content) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(content, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    os.replace(temporary, path)


def build_stock(row: dict, closes: pd.Series, facts: dict, fx: dict[str, pd.Series]) -> dict:
    """The JSON for one stock. Pure, so tests can feed it made-up data."""
    listing = MARKETS[row["market"]][0]
    sma = closes.rolling(SMA_DAYS).mean()
    shown = closes.index >= closes.index[-1] - pd.DateOffset(years=YEARS_SHOWN)
    closes_shown, sma_shown = closes[shown], sma[shown]
    index = closes_shown.index
    rates = None
    if facts["currency"] == listing:
        rate = pd.Series(1.0, index=index)
    else:
        rates = fx[facts["currency"] + listing]
        rate = rates.reindex(rates.index.union(index)).ffill().reindex(index)
    earnings, converted = per_listed_share(facts, rates)
    eps_rate = np.ones(len(index)) if converted else rate.to_numpy()
    eps, source, ratio = eps_series(index, earnings, row["market"], float(eps_rate[-1]))
    ttm = quarterly_ttm(earnings["announced"])
    return {
        "ticker": row["ticker"], "name": row["name"], "market": row["market"], "currency": listing,
        "industry": facts["industry"], "reportsIn": facts["currency"], "updated": str(index[-1].date()),
        "factsDate": facts["fetched"], "epsSource": source, "epsEstimated": source == "quarterly" and ttm[-1][2], "epsRatio": None if ratio is None else round(ratio, 3),
        "yahooPe": facts["yahoo_pe"], "smaDays": SMA_DAYS,
        "dates": [str(day.date()) for day in index], "close": rounded(closes_shown),
        "sma": rounded(sma_shown), "eps": rounded(eps * eps_rate),
        "dcf": dcf_inputs(facts, float(rate.iloc[-1])), "details": details(facts, float(rate.iloc[-1])),
    }


def main(arguments: list[str]) -> int:
    started = time.time()
    saved_only = "--saved" in arguments
    wanted = [a for a in arguments if a != "--saved"]
    with open(ROOT / "stocks.csv", encoding="utf-8", newline="") as file:
        stocks = [row for row in csv.DictReader(file) if not wanted or row["ticker"] in wanted]

    def gather(row):
        try:
            facts, note = load_facts(row["ticker"], row["market"])
            closes, more = load_closes(row["ticker"], row["market"], saved_only)
            return row, closes, facts, "; ".join(filter(None, (note, more))), not more
        except Exception as error:  # one bad stock must not stop the rest
            return row, None, None, repr(error)[:160], False

    with ThreadPoolExecutor(WORKERS) as pool:
        gathered = list(pool.map(gather, stocks))
    pairs = {f["currency"] + MARKETS[row["market"]][0] for row, _, f, _, _ in gathered if f and f["currency"] != MARKETS[row["market"]][0]}
    fx, notes = {}, []
    for pair in sorted(pairs):
        try:
            fx[pair] = fetch_fx(pair)
        except Exception as error:
            notes.append(f"{pair}: {error!r}")

    built = fresh = 0
    for row, closes, facts, note, current in gathered:
        if note:
            notes.append(f"{row['ticker']}: {note}")
        if closes is None:
            continue
        try:
            write_json(OUT / "stocks" / f"{row['ticker']}.json", build_stock(row, closes, facts, fx))
            built += 1
            fresh += current
        except Exception as error:
            notes.append(f"{row['ticker']}: {error!r}"[:200])
    print(f"built {built} of {len(stocks)}, {fresh} with {'saved' if saved_only else 'new'} prices, in {time.time() - started:.0f}s")
    for text in notes:
        print("  note:", text)
    # Fail the run, so the last site stays up, if Yahoo is refusing most requests.
    if fresh >= 0.8 * len(stocks):
        return 0
    if os.environ.get("GITHUB_ACTIONS"):  # shown on the run's summary page
        print(f"::error::Only {fresh} of {len(stocks)} stocks refreshed. First problems: {' | '.join(notes[:3])}")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

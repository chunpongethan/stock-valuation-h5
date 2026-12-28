import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import build_data as b

ROW = {"ticker": "X", "name": "X", "market": "US"}


def year(end, net=100.0, shares=10.0, **kw):
    base = {"period_end": end, "revenue": 1000.0, "net_income": net, "interest": None, "tax_rate": 0.2, "shares": shares,
            "cash": 0.0, "debt": 0.0, "minority": None, "fcf": 100.0, "interest_in_financing": None}
    return {**base, **kw}


def facts(announced=(), annual=(), currency="USD", industry="Software", **kw):
    base = {"fetched": "2026-01-01", "next_results": None, "currency": currency, "industry": industry, "shares": 10.0,
            "price": 100.0, "market_cap": 1000.0, "yahoo_pe": None, "announced": list(announced), "annual": list(annual)}
    return {**base, **kw}


def quarters(start, n, eps=1.0):
    return [(str((pd.Timestamp(start) + pd.Timedelta(days=91 * i)).date()), eps + i) for i in range(n)]


def test_ttm_is_the_last_four_quarters_from_the_day_after():
    index = pd.date_range("2024-01-01", "2025-06-01")
    announced = quarters("2024-01-10", 5)
    out = pd.Series(b.hold(index, b.quarterly_ttm(announced), 200), index=index)
    fourth, fifth = pd.Timestamp(announced[3][0]), pd.Timestamp(announced[4][0])
    assert math.isnan(out[fourth]) and out[fourth + pd.Timedelta(days=1)] == 1 + 2 + 3 + 4
    assert out[fifth] == 10 and out[fifth + pd.Timedelta(days=1)] == 14


def test_a_missing_quarter_follows_last_year_scaled_by_growth():
    days = [d for d, _ in quarters("2020-01-10", 8)]
    announced = list(zip(days, [1.0, 3.0, 3.0, 3.0, 2.0, 6.0, 6.0, 6.0]))  # always weak in January
    del announced[4]
    ttm = b.quarterly_ttm(announced)
    assert ttm[-1][1] == pytest.approx(6 + 6 + 6 + 2) and ttm[-1][2]


def test_a_missing_year_end_reported_late_in_the_gap_is_still_found():
    # Sinopec's calendar: March (always weak), April, August, October. March 2026 is missing.
    announced = [("2024-10-28", 0.4), ("2025-03-23", 0.1), ("2025-04-28", 0.4), ("2025-08-21", 0.4), ("2025-10-29", 0.4),
                 ("2026-04-28", 0.4), ("2026-08-23", 0.4), ("2026-10-29", 0.4)]
    assert b.quarterly_ttm(announced)[-1][1:] == (pytest.approx(1.3), True)


def test_a_missing_quarter_without_last_year_is_its_neighbours_average():
    announced = quarters("2020-01-10", 6)
    del announced[4]  # 1 2 3 4 _ 6
    assert b.quarterly_ttm(announced)[-1][1:] == (3 + 4 + 5 + 6, True)


def test_two_missing_quarters_leave_a_gap():
    announced = quarters("2020-01-10", 12)
    del announced[4:6]
    ttm = b.quarterly_ttm(announced)
    assert [math.isnan(v) for _, v, _ in ttm] == [False, True, True, True, False, False, False]


def test_half_yearly_results_are_not_read_as_quarters():
    announced = [(str((pd.Timestamp("2015-03-20") + pd.Timedelta(days=182 * i)).date()), 1.0) for i in range(10)]
    assert all(math.isnan(v) for _, v, _ in b.quarterly_ttm(announced))


def test_a_group_that_owns_a_lender_gets_no_dcf():
    f = facts(annual=[year(f"{y}-12-31") for y in (2023, 2024, 2025)], industry="Auto Manufacturers", ticker="F")
    assert b.dcf_inputs(f, 1.0) == {"ok": False, "why": "lender"}


def test_quarterly_eps_expires_when_results_stop():
    index = pd.date_range("2024-01-01", "2026-06-01")
    out = pd.Series(b.hold(index, b.quarterly_ttm(quarters("2024-01-10", 4)), 200), index=index)
    assert math.isnan(out.iloc[-1])


def test_tiny_eps_is_dropped_but_losses_are_kept():
    assert math.isnan(b.quarterly_ttm([(d, 0.05) for d, _ in quarters("2024-01-10", 4)])[0][1])
    assert b.quarterly_ttm([(d, -0.05) for d, _ in quarters("2024-01-10", 4)])[0][1] == pytest.approx(-0.2)


def test_no_lookahead_when_later_prices_and_announcements_are_cut():
    index = pd.bdate_range("2020-01-01", "2025-12-31")
    announced, annual = quarters("2019-01-10", 28), [year(f"{y}-12-31", net=y) for y in range(2019, 2025)]
    for f, source in ((facts(announced, annual), "quarterly"), (facts([], annual), "annual")):
        full, got, _ = b.eps_series(index, f, "US")
        assert got == source
        for cut in (400, 800, 1200):
            day = index[cut - 1]
            early = facts([a for a in f["announced"] if pd.Timestamp(a[0]) <= day],
                          [a for a in annual if pd.Timestamp(a["period_end"]) + pd.Timedelta(days=120) <= day])
            part, again, _ = b.eps_series(index[:cut], early, "US")
            assert again == source
            np.testing.assert_array_equal(part, full[:cut])


def test_hk_eps_in_the_wrong_units_falls_back_to_annual():
    index = pd.bdate_range("2022-01-03", "2025-12-31")
    annual = [year(f"{y}-12-31", net=100.0) for y in range(2020, 2025)]  # 10 a share
    announced = [(d, 20.0) for d, _ in quarters("2020-02-10", 24)]       # 80 a share: per ADR, say
    _, source, ratio = b.eps_series(index, facts(announced, annual), "HK")
    assert source == "annual" and ratio == pytest.approx(8)
    announced = [(d, 2.5) for d, _ in announced]
    assert b.eps_series(index, facts(announced, annual), "HK")[1] == "quarterly"


def test_the_longer_history_wins():
    index = pd.bdate_range("2021-01-04", "2025-12-31")
    annual = [year(f"{y}-12-31", net=100.0) for y in range(2020, 2025)]
    assert b.eps_series(index, facts([(d, 2.5) for d, _ in quarters("2025-01-10", 4)], annual), "HK")[1] == "annual"


def test_annual_eps_is_dropped_when_shares_are_another_class():
    f = facts([], [year("2023-12-31", shares=0.01)])
    assert b.eps_series(pd.bdate_range("2024-06-03", periods=10), f, "US")[1] == "none"


def test_dcf_adds_after_tax_interest_only_where_it_was_deducted():
    years = ["2023-12-31", "2024-12-31", "2025-12-31"]
    assert b.dcf_inputs(facts(annual=[year(y, interest=10.0) for y in years]), 1.0)["flow"] == pytest.approx(108)
    kept = [year(y, interest=10.0, interest_in_financing=9.0) for y in years]
    assert b.dcf_inputs(facts(annual=kept), 1.0)["flow"] == pytest.approx(100)


def test_dcf_converts_currency_and_measures_growth():
    rows = [year("2023-12-31", revenue=100.0), year("2024-12-31", revenue=110.0), year("2025-12-31", revenue=121.0, cash=50.0, debt=20.0, minority=5.0)]
    out = b.dcf_inputs(facts(annual=rows), 2.0)
    assert (out["flow"], out["cash"], out["debt"], out["minority"]) == (200, 100, 40, 10)
    assert out["growth"] == pytest.approx(0.1, abs=1e-3)


@pytest.mark.parametrize("change, why", [
    ({"industry": "Banks - Diversified"}, "financial"), ({"industry": "Insurance - Life"}, "financial"),
    ({"annual": [year("2025-12-31")]}, "history"), ({"annual": [year(f"{y}-12-31", fcf=-5.0) for y in (2023, 2024, 2025)]}, "negative"),
])
def test_dcf_says_why_it_does_not_apply(change, why):
    out = b.dcf_inputs({**facts(annual=[year(f"{y}-12-31") for y in (2023, 2024, 2025)]), **change}, 1.0)
    assert not out["ok"] and out["why"] == why


def test_a_card_network_still_gets_a_dcf():
    assert b.dcf_inputs(facts(annual=[year(f"{y}-12-31") for y in (2023, 2024, 2025)], industry="Credit Services"), 1.0)["ok"]


def test_todays_unfinished_bar_and_gap_bars_are_dropped():
    index = pd.DatetimeIndex(["2025-01-06", "2025-01-07", "2025-01-08"], tz="Asia/Hong_Kong")
    history = pd.DataFrame({"Close": [1.0, 2.0, 3.0], "Volume": [5, 0, 5]}, index=index)
    noon, evening = pd.Timestamp("2025-01-08 04:00", tz="UTC"), pd.Timestamp("2025-01-08 10:00", tz="UTC")
    assert b.clean_prices(history, "HK", noon).tolist() == [1.0]
    assert b.clean_prices(history, "HK", evening).tolist() == [1.0, 3.0]


def test_announcement_dates_are_local_and_duplicates_dropped():
    index = pd.DatetimeIndex(["2025-03-18 20:00", "2025-03-19 06:00", "2025-06-18 06:00"], tz="America/New_York")
    rows, _ = b.parse_announcements(pd.DataFrame({"Reported EPS": [1.0, 2.0, 3.0]}, index=index), "Asia/Hong_Kong")
    assert rows == [("2025-03-19", 2.0), ("2025-06-18", 3.0)]


def test_facts_go_stale_weekly_or_after_results():
    today = pd.Timestamp("2026-01-05")
    assert not b.facts_stale({"fetched": "2026-01-02", "next_results": "2026-01-20", "dividend": None}, today)
    assert b.facts_stale({"fetched": "2026-01-02", "next_results": "2026-01-04", "dividend": None}, today)
    assert b.facts_stale({"fetched": "2025-12-20", "next_results": None, "dividend": None}, today)


def test_a_built_stock_is_valid_json_with_the_right_average_and_fx():
    index = pd.bdate_range("2023-01-02", periods=600)
    closes = pd.Series(np.arange(600.0) + 100, index=index)
    f = facts([(d, 2.5) for d, _ in quarters("2022-01-10", 14)], [year(f"{y}-12-31") for y in (2022, 2023, 2024)], currency="CNY")
    out = b.build_stock({**ROW, "market": "HK"}, closes, f, {"CNYHKD": pd.Series(1.1, index=index[:1])})
    json.dumps(out, allow_nan=False)
    assert out["sma"][198] is None and out["sma"][-1] == pytest.approx(closes.iloc[-200:].mean(), rel=1e-4)
    assert out["eps"][-1] == pytest.approx(11.0) and out["currency"] == "HKD"


def test_an_empty_answer_keeps_the_saved_earnings(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "FACTS", tmp_path)
    old = facts(quarters("2024-01-10", 5), [year("2024-12-31")], fetched="2020-01-01")
    b.write_json(tmp_path / "X.json", old)
    monkeypatch.setattr(b, "fetch_facts", lambda *a: facts([], [year("2025-12-31")], fetched=str(pd.Timestamp.now().date())))
    got, note = b.load_facts("X", "US")
    assert len(got["announced"]) == 5 and got["annual"][0]["period_end"] == "2025-12-31" and "kept" in note


def test_a_failed_fetch_keeps_the_saved_facts(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "FACTS", tmp_path)
    b.write_json(tmp_path / "X.json", facts(fetched="2020-01-01"))

    def fail(*a):
        raise ValueError("down")
    monkeypatch.setattr(b, "fetch_facts", fail)
    got, note = b.load_facts("X", "US")
    assert got["fetched"] == "2020-01-01" and "down" in note


def test_saved_prices_are_used_when_yahoo_sends_none(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "CLOSES", tmp_path)
    prices = pd.Series([1.5, 2.5], index=pd.DatetimeIndex(["2025-01-02", "2025-01-03"]))
    monkeypatch.setattr(b, "fetch_closes", lambda *a: prices)
    assert b.load_closes("X", "US")[1] == ""

    def refuse(*a):
        raise ValueError("no prices returned")
    monkeypatch.setattr(b, "fetch_closes", refuse)
    got, note = b.load_closes("X", "US")
    assert got.tolist() == [1.5, 2.5] and got.index[0] == prices.index[0] and "kept" in note
    with pytest.raises(ValueError):
        b.load_closes("Y", "US")


def test_facts_saved_before_dividends_are_fetched_again():
    assert b.facts_stale({"fetched": "2026-01-02", "next_results": None}, pd.Timestamp("2026-01-03"))


def test_a_stock_without_a_dividend_shows_zero_and_an_unknown_one_nothing():
    assert b.dividend({"dividendRate": 5.3, "dividendYield": 1.48}) == 5.3
    assert b.dividend({"dividendRate": None, "dividendYield": 0.0}) == 0.0
    assert b.dividend({}) is None


def test_details_are_converted_and_survive_missing_figures():
    out = b.details(facts(annual=[year("2024-12-31"), year("2025-12-31", net=None)], shares=None, dividend=2.0), 1.1)
    assert out == {"shares": 10.0, "dividend": 2.0, "year": {"end": "2025-12-31", "revenue": pytest.approx(1100), "profit": None}}
    assert b.details(facts(), 1.0)["year"] is None


def test_quarters_before_a_split_are_divided_only_until_yahoo_does_it():
    old, new = [("2026-01-28", 1.0), ("2026-04-29", 1.1), ("2026-07-29", 1.2)], [("2026-10-28", 0.7)]
    f = facts(old + new, fetched="2026-12-28", splits=[["2026-09-03", 2.0]])
    assert [eps for _, eps in b.split_adjusted(f)] == pytest.approx([0.5, 0.55, 0.6, 0.7])
    done = [(d, e / 2) for d, e in old] + new
    assert b.split_adjusted({**f, "announced": done}) == done
    assert b.split_adjusted({**f, "splits": [["2020-09-03", 2.0]]}) == old + new
    four = [("2025-10-28", 0.9)] + old  # no results since the split, so Yahoo's own total decides
    assert b.split_adjusted({**f, "announced": four, "yahoo_eps": 2.1})[-1][1] == pytest.approx(0.6)
    assert b.split_adjusted({**f, "announced": four, "yahoo_eps": 4.2}) == four


def test_foreign_eps_is_per_us_share_and_converted_once():
    index = pd.bdate_range("2023-01-02", periods=600)
    closes, fx = pd.Series(np.arange(600.0) + 100, index=index), {"TWDUSD": pd.Series([0.03], index=index[:1])}
    reports = [year(f"{y}-12-31", net=1000.0, shares=50.0) for y in (2022, 2023, 2024)]  # 20 TWD a share, five to a US share
    quarterly = facts([(d, 0.75) for d, _ in quarters("2022-01-10", 14)], reports, currency="TWD", ticker="TSM")
    out = b.build_stock({**ROW, "ticker": "TSM"}, closes, quarterly, fx)
    assert out["epsSource"] == "quarterly" and out["eps"][-1] == pytest.approx(3.0) and out["epsRatio"] == pytest.approx(1.0)
    annual = b.build_stock({**ROW, "ticker": "TSM"}, closes, {**quarterly, "announced": []}, fx)
    assert annual["epsSource"] == "annual" and annual["eps"][-1] == pytest.approx(3.0)


def test_an_estimated_quarter_must_land_near_yahoos_total():
    announced = quarters("2023-01-10", 8, eps=1.0)
    del announced[6]
    index = pd.bdate_range("2023-01-02", str((pd.Timestamp(announced[-1][0]) + pd.Timedelta(days=20)).date()))
    total = b.quarterly_ttm(announced)[-1][1]
    assert b.eps_series(index, facts(announced, yahoo_eps=total), "US")[1] == "quarterly"
    assert b.eps_series(index, facts(announced, yahoo_eps=total / 2), "US")[1] == "none"

// The PE band and DCF maths. The list, the chart and the tests all use this one copy.

export const BAND_LEVELS = [0.1, 0.25, 0.5, 0.75, 0.9];
export const FADE_START = 5;
export const DCF_YEARS = 10;
export const SCENARIO = { growth: 0.03, discount: 0.01 };
export const LIMITS = { growth: [0, 0.15] };
export const FALLBACK_GROWTH = 0.03; // used only where revenue history is missing

// Linear interpolation between ranks, the same as numpy's default percentile.
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

export function yearsBefore(day, years) {
  const [y, m, d] = day.split("-").map(Number);
  // 29 February becomes the 28th, as in pandas' DateOffset.
  const last = new Date(Date.UTC(y - years, m, 0)).getUTCDate();
  return `${y - years}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export function peSeries(close, eps) {
  return close.map((price, i) => (eps[i] !== null && eps[i] > 0 && price !== null ? price / eps[i] : null));
}

// The stock's own PE range over the last `years` (0 means all), and the price each multiple implies.
export function peBand(stock, years) {
  const pe = peSeries(stock.close, stock.eps);
  const from = years ? yearsBefore(stock.dates.at(-1), years) : "";
  const used = pe.filter((value, i) => value !== null && stock.dates[i] >= from);
  const first = stock.dates.find((day, i) => pe[i] !== null && day >= from) ?? null;
  if (used.length < 120) return { ok: false, now: pe.at(-1), days: used.length };
  const sorted = [...used].sort((a, b) => a - b);
  const multiples = BAND_LEVELS.map((q) => quantile(sorted, q));
  const now = pe.at(-1);
  return {
    ok: true, now, first, days: used.length, multiples,
    rank: now === null ? null : used.filter((value) => value <= now).length / used.length,
    lines: multiples.map((multiple) => stock.eps.map((eps) => (eps !== null && eps > 0 ? eps * multiple : null))),
  };
}

// The top of the PE line's scale: brief spikes from near-zero earnings may run off it, today's PE never does.
export function peCeiling(band) {
  return band.ok ? Math.max(band.multiples.at(-1) * 2, (band.now ?? 0) * 1.1) : Infinity;
}

export function growthPath(growth, terminal) {
  return Array.from({ length: DCF_YEARS }, (_, i) => {
    const year = i + 1;
    return year <= FADE_START ? growth : growth + ((terminal - growth) * (year - FADE_START)) / (DCF_YEARS - FADE_START);
  });
}

// Value per share from discounting free cash flow to the firm.
export function dcf(inputs, { growth, discount, terminal }) {
  if (!(discount > terminal)) return null;
  let flow = inputs.flow;
  let explicit = 0;
  growthPath(growth, terminal).forEach((rate, i) => {
    flow *= 1 + rate;
    explicit += flow / (1 + discount) ** (i + 1);
  });
  const later = (flow * (1 + terminal)) / (discount - terminal) / (1 + discount) ** DCF_YEARS;
  const equity = explicit + later + inputs.cash - inputs.debt - inputs.minority;
  return { explicit, later, equity, perShare: equity / inputs.shares };
}

export function defaults(stock) {
  const [low, high] = LIMITS.growth;
  const growth = stock.dcf.growth ?? FALLBACK_GROWTH;
  return {
    growth: Math.round(Math.min(Math.max(growth, low), high) * 200) / 200, // to the slider's half-point step
    discount: stock.market === "HK" ? 0.1 : 0.09,
    terminal: 0.025,
  };
}

export function scenarios(inputs, assumptions) {
  const { growth, discount, terminal } = assumptions;
  return {
    low: dcf(inputs, { growth: growth - SCENARIO.growth, discount: discount + SCENARIO.discount, terminal }),
    base: dcf(inputs, assumptions),
    high: dcf(inputs, { growth: growth + SCENARIO.growth, discount: discount - SCENARIO.discount, terminal }),
  };
}

export function trend(stock) {
  const price = stock.close.at(-1);
  const average = stock.sma.at(-1);
  if (average === null) return { ok: false };
  const before = stock.sma.at(-21) ?? null;
  return { ok: true, average, gap: price / average - 1, rising: before === null ? null : average > before };
}

export const HKD_PER_USD = 7.8; // the peg holds it between 7.75 and 7.85

// All share classes at this share's price.
export function marketValue(stock) {
  return stock.details?.shares ? stock.details.shares * stock.close.at(-1) : null;
}

// The price against its own last 12 months, on closing prices.
export function lastYear(stock) {
  const from = yearsBefore(stock.dates.at(-1), 1);
  const start = stock.dates.findLastIndex((day) => day <= from);
  const closes = stock.close.slice(Math.max(start, 0));
  return { high: Math.max(...closes), low: Math.min(...closes), change: start < 0 ? null : stock.close.at(-1) / stock.close[start] - 1 };
}

// One row for the list page.
export function summary(stock, years = 10) {
  const price = stock.close.at(-1);
  const line = trend(stock);
  const band = peBand(stock, years);
  const base = stock.dcf.ok ? dcf(stock.dcf, defaults(stock))?.perShare ?? null : null;
  const round = (value, digits = 4) => (value === null || value === undefined ? null : Number(value.toFixed(digits)));
  const year = stock.close.slice(-252);
  const step = Math.max(1, Math.floor(year.length / 42));
  return {
    t: stock.ticker, n: stock.name, m: stock.market, c: stock.currency, p: price, d: stock.updated,
    sma: line.ok ? round(line.gap) : null, up: line.ok ? line.rising : null,
    pe: round(band.now, 2), rank: band.ok ? round(band.rank) : null, loss: stock.eps.at(-1) !== null && stock.eps.at(-1) <= 0,
    dcf: base === null ? null : round(base, 3), gap: base === null ? null : round(base / price - 1),
    why: stock.dcf.ok ? null : stock.dcf.why,
    cap: marketValue(stock) === null ? null : Number((marketValue(stock) * (stock.currency === "USD" ? HKD_PER_USD : 1)).toPrecision(5)), // in HKD, so both markets compare
    spark: year.filter((_, i) => (year.length - 1 - i) % step === 0),
  };
}

// The list page's number filters. Each is [from, to], and null means no limit.

export const FIELDS = ["cap", "pe", "sma", "gap"];
export const empty = () => Object.fromEntries(FIELDS.map((name) => [name, [null, null]]));
export const active = (filter) => FIELDS.filter((name) => filter[name].some((v) => v !== null));

// A stock without the figure can't meet a limit on it.
export function passes(stock, filter) {
  return active(filter).every((name) => {
    const value = stock[name];
    if (value === null || value === undefined) return false;
    let [from, to] = filter[name];
    if (from !== null && to !== null && from > to) [from, to] = [to, from];
    const slack = 1e-9 * Math.max(1, Math.abs(value)); // so 10% typed as 10 / 100 includes exactly 10%
    return (from === null || value >= from - slack) && (to === null || value <= to + slack);
  });
}

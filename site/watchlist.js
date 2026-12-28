// The visitor's own list of tickers, kept in this browser only.

const KEY = "watch";

export function parse(saved) {
  try {
    const list = JSON.parse(saved);
    return Array.isArray(list) ? [...new Set(list.filter((t) => typeof t === "string" && /^[A-Z0-9.-]{1,12}$/.test(t)))] : [];
  } catch {
    return [];
  }
}

export const toggled = (list, ticker) => (list.includes(ticker) ? list.filter((t) => t !== ticker) : [...list, ticker]);

// `store` is localStorage, or anything like it. If it is blocked, the list lasts until the page closes.
export function watchlist(store) {
  let list = [];
  const read = () => { try { list = parse(store().getItem(KEY)); } catch { /* storage is blocked */ } };
  read();
  return {
    read,
    has: (ticker) => list.includes(ticker),
    get size() { return list.length; },
    toggle(ticker) {
      read(); // another tab may have changed it
      list = toggled(list, ticker);
      try { store().setItem(KEY, JSON.stringify(list)); } catch { /* storage is blocked */ }
      return list.includes(ticker);
    },
  };
}

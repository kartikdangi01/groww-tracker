const indiaOffset = 330 * 60_000;

function numeric(value) {
  return (typeof value === "number" || (typeof value === "string" && value.trim()))
    ? Number(value) : NaN;
}

export function sameDayMove(quote, day) {
  const tradeTime = numeric(quote?.last_trade_time);
  const price = numeric(quote?.last_price);
  const percent = numeric(quote?.day_change_perc);
  if (!Number.isFinite(tradeTime) || tradeTime <= 0 || !Number.isFinite(price) || price <= 0) return null;
  const date = new Date(tradeTime + indiaOffset);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null;
  if (Number.isFinite(percent)) return percent;
  const change = numeric(quote?.day_change);
  const previousClose = price - change;
  return Number.isFinite(change) && previousClose > 0 ? 100 * change / previousClose : null;
}

function quoteOptions(keys, catalog) {
  const wanted = new Set(keys);
  const options = new Map(keys.map(key => [key, []]));
  for (const [exchange, listings] of [["NSE", catalog.nse], ["BSE", catalog.bseSymbol]]) {
    const assigned = new Set();
    for (const [symbol, isin] of Object.entries(listings)) {
      if (wanted.has(isin) && !assigned.has(isin)) {
        options.get(isin).push({ exchange, symbol });
        assigned.add(isin);
      }
    }
  }
  for (const key of keys) {
    if (key.startsWith("NSE:") && key.length > 4) {
      options.get(key).push({ exchange: "NSE", symbol: key.slice(4) });
    }
  }
  return options;
}

export async function digestMoves(groww, keys, catalog, day) {
  const choices = [...quoteOptions(keys, catalog)].filter(([, listings]) => listings.length);
  const prices = new Map();
  for (let index = 0; index < choices.length; index += 5) {
    if (index) await new Promise(resolve => setTimeout(resolve, 1_050));
    await Promise.all(choices.slice(index, index + 5).map(async ([key, listings]) => {
      for (const { exchange, symbol } of listings) {
        try {
          const quote = await groww.get("/v1/live-data/quote", {
            exchange, segment: "CASH", trading_symbol: symbol
          });
          const percent = sameDayMove(quote, day);
          if (percent !== null) {
            prices.set(key, { exchange, symbol, percent });
            return;
          }
        } catch {
          // A quote failure must not stop the email or prevent trying the other listing.
        }
      }
    }));
  }
  return prices;
}

export function digestMoveLabel(keys, moves) {
  const quotes = keys.map(key => moves.get(key)).filter(Boolean);
  if (!quotes.length) return "Day move unavailable";
  const shown = quotes.map(({ exchange, symbol, percent }) => {
    const sign = percent > 0 ? "+" : "";
    return (keys.length > 1 ? symbol + " " : "") + sign + percent.toFixed(2) + "% " + exchange;
  });
  if (quotes.length < keys.length) shown.push("other move unavailable");
  return shown.join(", ");
}


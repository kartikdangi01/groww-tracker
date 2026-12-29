const indiaOffset = 330 * 60_000;

function numeric(value) {
  return (typeof value === "number" || (typeof value === "string" && value.trim()))
    ? Number(value) : NaN;
}

function indiaDay(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$)/.test(value)) {
    return value.slice(0, 10);
  }
  const epoch = numeric(value);
  const milliseconds = Number.isFinite(epoch) ? (epoch < 100_000_000_000 ? epoch * 1_000 : epoch) : Date.parse(value);
  const date = new Date(milliseconds + indiaOffset);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}

export function candleMove(candles, day) {
  if (!Array.isArray(candles)) return null;
  const closes = new Map();
  for (const row of candles) {
    if (!Array.isArray(row)) continue;
    const date = indiaDay(row[0]);
    const close = numeric(row[4]);
    if (date && date <= day && Number.isFinite(close) && close > 0) closes.set(date, close);
  }
  const current = closes.get(day);
  const priorDay = [...closes.keys()].filter(date => date < day).sort().at(-1);
  return current && priorDay ? 100 * (current / closes.get(priorDay) - 1) : null;
}

export function sameDayMove(quote, day) {
  const price = numeric(quote?.last_price);
  const percent = numeric(quote?.day_change_perc);
  if (!Number.isFinite(price) || price <= 0 || indiaDay(quote?.last_trade_time) !== day) return null;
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
  const fromDay = new Date(Date.parse(day) - 14 * 86_400_000).toISOString().slice(0, 10);
  let requestBudget = 38;
  async function priceFor(listing, historical) {
    if (requestBudget <= 0) return null;
    requestBudget--;
    const { exchange, symbol } = listing;
    try {
      if (historical) {
        const payload = await groww.get("/v1/historical/candles", {
          exchange, segment: "CASH", groww_symbol: exchange + "-" + symbol,
          start_time: fromDay + " 00:00:00", end_time: day + " 23:59:59", candle_interval: "1day"
        });
        return candleMove(payload.candles, day);
      }
      const quote = await groww.get("/v1/live-data/quote", {
        exchange, segment: "CASH", trading_symbol: symbol
      });
      return sameDayMove(quote, day);
    } catch {
      return null;
    }
  }

  for (let index = 0; index < choices.length; index += 4) {
    if (index) await new Promise(resolve => setTimeout(resolve, 1_050));
    await Promise.all(choices.slice(index, index + 4).map(async ([key, listings]) => {
      for (const historical of [true, false]) {
        for (const listing of listings) {
          const percent = await priceFor(listing, historical);
          if (percent !== null) {
            prices.set(key, { ...listing, percent });
            return;
          }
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


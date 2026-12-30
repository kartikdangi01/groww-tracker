const probeExpires = 1798644597307;
const probeCron = "*/2 * * * *";

async function diagnoseGroww(env, storage, day) {
  if (await storage.get("adhoc-groww-probe-" + day)) return;
  await storage.put("adhoc-groww-probe-" + day, true);
  const groww = new Groww(env, storage, day);
  const cash = { exchange: "NSE", segment: "CASH" };
  const batch = { segment: "CASH", exchange_symbols: "NSE_SANDUMA,NSE_RELIANCE" };
  const checks = [
    ["holdings", "/v1/holdings/user", {}, data => Array.isArray(data.holdings) ? data.holdings.length : null],
    ["batchLtp", "/v1/live-data/ltp", batch, data => Object.keys(data).length],
    ["batchOhlc", "/v1/live-data/ohlc", batch, data => Object.keys(data).length],
    ["singleQuote", "/v1/live-data/quote", { ...cash, trading_symbol: "SANDUMA" },
      data => ({ price: Number(data.last_price) || null, open: openingPrice(data.ohlc) || null })],
    ["fiveMinuteCandles", "/v1/historical/candles", {
      ...cash, groww_symbol: "NSE-SANDUMA", start_time: day + " 09:15:00",
      end_time: day + " 15:30:00", candle_interval: "5minute"
    }, data => ({ bars: Array.isArray(data.candles) ? data.candles.length : 0,
      first: data.candles?.[0]?.[0] ?? null, last: data.candles?.at(-1)?.[0] ?? null })]
  ];
  const results = await Promise.all(checks.map(async ([name, path, query, summarize]) => {
    try { return [name, { ok: true, data: summarize(await groww.get(path, query)) }]; }
    catch (error) { return [name, { ok: false, detail: error.message }]; }
  }));
  console.log("Groww live probe: " + JSON.stringify({ day, ...Object.fromEntries(results) }));
}

import { Groww } from "./groww-client.mjs";
import { dailyCron, isDigestTime, runDailyDigest } from "./daily-digest.mjs";
import { benchmarkSymbols, marketContext, positionContext, returnFromOpen } from "./market-context.mjs";
import { disclosureContext } from "./disclosures.mjs";
import { describe } from "./analysis.mjs";

const holidays = new Set([
  "2027-01-26", "2027-03-10", "2027-03-22", "2027-03-26", "2027-04-14",
  "2027-04-15", "2027-04-19", "2027-05-17", "2027-06-16", "2027-10-29"
]);
const stateKey = "session";
const marketOpen = 9 * 60 + 15;
const marketClose = 15 * 60 + 30;

export function indiaTime(ms) {
  const shifted = new Date(ms + 330 * 60_000);
  return {
    day: shifted.toISOString().slice(0, 10),
    weekday: shifted.getUTCDay(),
    minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  };
}

export function regularSession(ms) {
  const time = indiaTime(ms);
  return time.weekday >= 1 && time.weekday <= 5 && !holidays.has(time.day)
    && time.minute >= marketOpen && time.minute <= marketClose;
}

export function openingPrice(ohlc) {
  if (typeof ohlc === "string") {
    ohlc = ohlc.match(/[{,]\s*"?open"?\s*:\s*([\d.]+)/i)?.[1];
  } else {
    ohlc = ohlc?.open;
  }
  return Number(ohlc);
}

export function movement(price, open, threshold) {
  if (!(price > 0 && open > 0 && Number.isFinite(price) && Number.isFinite(open))) return null;
  const change = ((price - open) / open) * 100;
  return Math.abs(change) + 1e-9 >= threshold ? change : null;
}

export function freshTrade(time, now, day) {
  if (!(time > 0 && Number.isFinite(time))) return false;
  const trade = indiaTime(time);
  return trade.day === day && trade.minute >= marketOpen && trade.minute <= marketClose
    && time >= now - 20 * 60_000 && time <= now + 60_000;
}

function candidates(holding, overrides) {
  const symbol = holding.trading_symbol;
  const override = overrides[holding.isin];
  if (typeof override === "string" && /^(NSE|BSE)_[^,\s]+$/.test(override)) return [override];
  if (!symbol || /[,\s]/.test(symbol)) return [];
  if (holding.exchange === "BSE") return ["BSE_" + symbol, "NSE_" + symbol];
  return ["NSE_" + symbol, "BSE_" + symbol];
}

async function snapshots(groww, keys) {
  const prices = {};
  const opens = {};
  for (let index = 0; index < keys.length; index += 50) {
    const params = { segment: "CASH", exchange_symbols: keys.slice(index, index + 50).join(",") };
    const [ltp, ohlc] = await Promise.all([
      groww.get("/v1/live-data/ltp", params),
      groww.get("/v1/live-data/ohlc", params)
    ]);
    Object.assign(prices, ltp);
    Object.assign(opens, ohlc);
  }
  return { prices, opens };
}

function instrument(key) {
  const separator = key.indexOf("_");
  return { exchange: key.slice(0, separator), segment: "CASH", trading_symbol: key.slice(separator + 1) };
}

export function growwTimestamp(value) {
  if (value == null || value === "") return NaN;
  const number = Number(value);
  if (Number.isFinite(number)) return number < 100_000_000_000 ? number * 1_000 : number;
  const text = String(value).trim();
  return Date.parse(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text)
    ? text.replace(" ", "T") + "+05:30" : text);
}

async function singleQuote(groww, key, now, day) {
  const quote = await groww.get("/v1/live-data/quote", instrument(key));
  const time = growwTimestamp(quote.last_trade_time);
  const price = Number(quote.last_price);
  const open = openingPrice(quote.ohlc);
  return freshTrade(time, now, day) && open > 0 && price > 0 ? { key, open, price, time } : null;
}

async function candleQuote(groww, key, now, day) {
  const { exchange, segment, trading_symbol } = instrument(key);
  const { candles } = await groww.get("/v1/historical/candles", {
    exchange, segment, groww_symbol: exchange + "-" + trading_symbol,
    start_time: day + " 09:15:00", end_time: String(Math.floor(now / 1_000)), candle_interval: "5minute"
  });
  if (!Array.isArray(candles)) return null;
  const bars = candles.flatMap(row => {
    if (!Array.isArray(row)) return [];
    const start = growwTimestamp(row[0]);
    if (!Number.isFinite(start) || start + 300_000 > now) return [];
    const session = indiaTime(start);
    return session.day === day && session.minute >= marketOpen && session.minute < marketClose
      ? [{ start, open: Number(row[1]), price: Number(row[4]) }] : [];
  }).sort((a, b) => a.start - b.start);
  const last = bars.at(-1);
  const open = bars[0]?.open;
  if (!last || !(open > 0 && last.price > 0) || !freshTrade(last.start + 300_000, now, day)) return null;
  return { key, open, price: last.price, time: last.start + 300_000, fromCandle: true };
}

async function individualPrices(groww, primary, choices, now, day) {
  let source = "single quote";
  let fetchPrice = singleQuote;
  const verified = new Map();
  const budget = 40;
  let requests = 0;
  const attempted = new Set();
  const probe = primary[0];
  let sample;
  let denied;
  if (probe) {
    requests++;
    try {
      sample = await singleQuote(groww, probe, now, day);
      attempted.add(probe);
    } catch (error) {
      if (error.httpStatus === 403) denied = error;
      else attempted.add(probe);
    }
    if (!sample) {
      requests++;
      try {
        const candle = await candleQuote(groww, probe, now, day);
        if (candle || denied) {
          attempted.clear();
          attempted.add(probe);
          fetchPrice = candleQuote;
          source = "5-minute candles";
          sample = candle;
        }
      } catch (error) {
        if (denied) throw new Error(denied.message + "; candle fallback failed: " + error.message);
      }
    }
    if (sample) verified.set(probe, sample);
  }

  let errors = 0;
  async function collect(keys) {
    const remaining = [...new Set(keys)].filter(key => !attempted.has(key)).slice(0, budget - requests);
    for (let index = 0; index < remaining.length; index += 4) {
      await new Promise(resolve => setTimeout(resolve, 1_050));
      const wave = remaining.slice(index, index + 4);
      requests += wave.length;
      for (const key of wave) attempted.add(key);
      const results = await Promise.allSettled(wave.map(key => fetchPrice(groww, key, now, day)));
      for (const result of results) {
        if (result.status === "rejected") errors++;
        else if (result.value) verified.set(result.value.key, result.value);
      }
    }
  }

  await collect(primary);
  await collect(choices.filter(item => !item.keys.some(key => verified.has(key)))
    .flatMap(item => item.keys.slice(1)));
  const snapshot = () => ({
    prices: Object.fromEntries([...verified].map(([key, quote]) => [key, quote.price])),
    opens: Object.fromEntries([...verified].map(([key, quote]) => [key, { open: quote.open }]))
  });
  return {
    ...snapshot(), verified, source,
    get errors() { return errors; },
    get requests() { return requests; },
    async benchmarks(keys) {
      await collect(keys);
      return snapshot();
    }
  };
}

export function followUpDue(change, previousChange, step) {
  return !Number.isFinite(previousChange)
    || (change - previousChange) * Math.sign(change) + 1e-9 >= step;
}

async function flush(send, storage, state) {
  if (!state.pending) return;
  await send(state.pending);
  if (state.pending.moves) {
    state.lastMoves = { ...state.lastMoves, ...state.pending.moves };
  } else if (state.pending.signals) {
    state.alerted = [...new Set([...(state.alerted || []), ...state.pending.signals])];
  }
  state.pending = null;
  await storage.put(stateKey, state);
}

async function run(env, storage, scheduledTime, now, send) {
  const day = indiaTime(scheduledTime).day;
  const threshold = Number(env.MOVE_PERCENT);
  const followUpStep = Number(env.FOLLOW_UP_POINTS ?? "1");
  if (!Number.isFinite(threshold) || threshold <= 0) throw new Error("MOVE_PERCENT must be positive");
  if (!Number.isFinite(followUpStep) || followUpStep <= 0) {
    throw new Error("FOLLOW_UP_POINTS must be positive");
  }
  const overrides = JSON.parse(env.SYMBOL_OVERRIDES || "{}");
  let state = await storage.get(stateKey);
  if (state?.day !== day) state = { day, lastMoves: {}, pending: null, lastSlot: 0 };
  const pendingSignals = Object.keys(state.pending?.moves || {});
  const retriedStocks = new Set([...pendingSignals, ...(state.pending?.signals || [])]
    .map(signal => signal.replace(/:(?:up|down)$/, "")));
  await flush(send, storage, state);
  if (scheduledTime <= state.lastSlot) return;

  const groww = new Groww(env, storage, day);
  const portfolio = await groww.get("/v1/holdings/user", {});
  if (!Array.isArray(portfolio.holdings)) throw new Error("Groww response did not contain holdings");
  const holdings = portfolio.holdings.filter(holding => Number(holding.quantity) > 0);
  const choices = holdings.map(holding => ({ holding, keys: candidates(holding, overrides) }));

  const primary = [...new Set(choices.flatMap(item => item.keys.slice(0, 1)))];
  let market;
  try {
    market = await snapshots(groww, primary);
  } catch (error) {
    if (error.httpStatus !== 403) throw error;
    console.warn("Batch market data denied; trying individual Groww reads: " + error.message);
    market = await individualPrices(groww, primary, choices, now, day);
  }
  const { prices, opens, verified } = market;
  const hasQuote = key => Number(prices[key]) > 0 && openingPrice(opens[key]) > 0;
  let fallbackError = false;
  if (!verified) {
    const fallback = [...new Set(choices.filter(item => !hasQuote(item.keys[0]))
      .flatMap(item => item.keys.slice(1)))];
    try {
      const other = await snapshots(groww, fallback);
      Object.assign(prices, other.prices);
      Object.assign(opens, other.opens);
    } catch (error) {
      fallbackError = true;
      console.warn(error.message);
    }
  }

  const lastMoves = state.lastMoves || {};
  const legacyAlerts = new Set(state.alerted || []);
  const isDue = (id, change) => {
    if (change === null || retriedStocks.has(id)) return false;
    const signal = id + (change > 0 ? ":up" : ":down");
    return !legacyAlerts.has(signal) && followUpDue(change, lastMoves[signal], followUpStep);
  };
  const check = [];
  let covered = 0;
  let pricedValue = 0;
  let advancing = 0;
  let declining = 0;
  const prior = state.priceSnapshots || {};
  const current = {};
  for (const { holding, keys } of choices) {
    const key = keys.find(hasQuote);
    if (!key) continue;
    covered++;
    const quantity = Number(holding.quantity);
    const last = Number(prices[key]);
    const fromOpen = returnFromOpen(last, openingPrice(opens[key]));
    if (fromOpen > 0) advancing++;
    if (fromOpen < 0) declining++;
    const id = holding.isin || key;
    current[id] = { key, price: last, slot: scheduledTime };
    const snapshotValue = last * quantity;
    pricedValue += snapshotValue;
    const change = movement(Number(prices[key]), openingPrice(opens[key]), threshold);
    if (isDue(id, change)) {
      check.push({ key, id, quantity, snapshotValue, isin: holding.isin,
        averagePrice: Number(holding.average_price) });
    }
  }

  const alerts = [];
  const selectedSignals = new Set();
  let confirmationErrors = 0;
  // At most five single-symbol quotes per second, under Groww's live data limit.
  if (check.length && !verified) await new Promise(resolve => setTimeout(resolve, 1_050));
  for (let index = 0; index < check.length; index += 5) {
    if (index && !verified) await new Promise(resolve => setTimeout(resolve, 1_050));
    const batch = await Promise.allSettled(check.slice(index, index + 5).map(async entry => {
      const quote = verified ? verified.get(entry.key) : await singleQuote(groww, entry.key, now, day);
      if (!quote) return null;
      const change = movement(quote.price, quote.open, threshold);
      return change === null ? null : { ...entry, ...quote, change, signal: entry.id + (change > 0 ? ":up" : ":down") };
    }));
    for (const result of batch) {
      if (result.status === "rejected") confirmationErrors++;
      else if (result.value && isDue(result.value.id, result.value.change)
        && !selectedSignals.has(result.value.signal)) {
        alerts.push(result.value);
        selectedSignals.add(result.value.signal);
      }
    }
  }

  if (alerts.length) {
    alerts.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    const context = { env, day, coverage: covered, total: holdings.length, pricedValue };
    const reviews = alerts.map(quote => describe(quote, context));
    const [disclosureNotes, indexes] = await Promise.all([
      disclosureContext(alerts, JSON.parse(env.BSE_SCRIP_CODES || "{}")),
      (verified ? market.benchmarks(benchmarkSymbols(alerts)) : snapshots(groww, benchmarkSymbols(alerts))).catch(error => {
        console.warn("Benchmark quotes unavailable: " + error.message);
        return { prices: {}, opens: {} };
      })
    ]);
    const indexChange = key => returnFromOpen(Number(indexes.prices[key]), openingPrice(indexes.opens[key]));
    const lines = alerts.map((quote, index) => {
      const sign = quote.change > 0 ? "+" : "";
      const previous = lastMoves[quote.signal];
      const followUp = Number.isFinite(previous)
        ? "\nFollow-up: " + Math.abs(quote.change - previous).toFixed(2) + " pp farther "
          + (quote.change > 0 ? "up" : "down") + " since the last alert."
        : "";
      const time = new Date(quote.time + 330 * 60_000).toISOString().slice(11, 19);
      return quote.key + " " + sign + quote.change.toFixed(2) + "% (open INR "
        + quote.open.toFixed(2) + (quote.fromCandle ? ", 5-minute close INR " : ", last INR ")
        + quote.price.toFixed(2) + " at " + time + " IST)"
        + followUp + "\n" + reviews[index] + "\n" + marketContext(quote, indexChange) + "\n"
        + positionContext(quote, prior[quote.id]) + "\n" + disclosureNotes[index];
    });
    state.pending = {
      id: "groww-monitor/" + scheduledTime,
      subject: "Groww alert: " + alerts.length + " holding(s) moved " + threshold + "% or more",
      text: day + " IST — moves from the regular-session open\n\n" + lines.join("\n\n")
        + "\n\nQuoted holdings: " + covered + "/" + holdings.length + " · " + advancing
        + " up, " + declining + " down, " + (covered - advancing - declining) + " flat from open.",
      moves: Object.fromEntries(alerts.map(quote => [quote.signal, quote.change]))
    };
  }
  state.lastSlot = scheduledTime;
  state.priceSnapshots = current;
  await storage.put(stateKey, state);
  await flush(send, storage, state);
  console.log(JSON.stringify({
    day, holdings: holdings.length, quoted: covered, alerts: alerts.length, candidates: check.length,
    confirmationErrors, fallbackError, priceSource: market.source || "batch",
    fallbackRequests: market.requests || 0, fallbackRequestErrors: market.errors || 0
  }));
  if (holdings.length && covered === 0) throw new Error("No held instruments had a usable quote");
}

export class Monitor {
  constructor(ctx, env, send) {
    this.storage = ctx.storage;
    this.env = env;
    this.send = send;
    this.queue = Promise.resolve();
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    if (url.pathname !== "/tick") return new Response(null, { status: 404 });
    const timestamp = url.searchParams.get("scheduledTime");
    const scheduledTime = timestamp === null ? NaN : Number(timestamp);
    if (url.searchParams.get("probe") === "1") {
      const now = Date.now();
      if (now >= probeExpires) return new Response(null, { status: 204 });
      const task = this.queue.then(() => diagnoseGroww(this.env, this.storage, indiaTime(now).day));
      this.queue = task.catch(() => {});
      await task;
      return new Response(null, { status: 204 });
    }
    const digest = url.searchParams.get("digest") === "1";
    const now = Date.now();
    if (!Number.isFinite(scheduledTime) || scheduledTime > now + 60_000
      || indiaTime(scheduledTime).day !== indiaTime(now).day
      || (digest ? !isDigestTime(scheduledTime)
        : !regularSession(scheduledTime) || now - scheduledTime > 10 * 60_000)) {
      return new Response(null, { status: 204 });
    }

    const job = this.queue.then(() => {
      if (!digest) return run(this.env, this.storage, scheduledTime, Date.now(), this.send);
      const day = indiaTime(scheduledTime).day;
      return runDailyDigest({
        storage: this.storage, day, scheduledTime, send: this.send,
        groww: new Groww(this.env, this.storage, day)
      });
    });
    this.queue = job.catch(() => {});
    try {
      await job;
      return new Response(null, { status: 204 });
    } catch (error) {
      console.error(error.message);
      return new Response(null, { status: 502 });
    }
  }
}

export default {
  async scheduled(controller, env) {
    const scheduledTime = controller.scheduledTime;
    if (controller.cron === probeCron) {
      if (Date.now() >= probeExpires) return;
      const id = env.MONITOR.idFromName("portfolio");
      const probe = await env.MONITOR.get(id).fetch("https://monitor.internal/tick?probe=1", { method: "GET" });
      if (!probe.ok) throw new Error("Groww live probe failed");
      return;
    }
    const digest = controller.cron === dailyCron;
    if (digest ? !isDigestTime(scheduledTime) : !regularSession(scheduledTime)) return;
    const id = env.MONITOR.idFromName("portfolio");
    const url = new URL("https://monitor.internal/tick");
    url.searchParams.set("scheduledTime", String(scheduledTime));
    if (digest) url.searchParams.set("digest", "1");
    const response = await env.MONITOR.get(id).fetch(url.href, { method: "GET" });
    if (!response.ok) throw new Error("Portfolio check failed. See Worker logs.");
  }
};


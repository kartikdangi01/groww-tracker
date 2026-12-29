import test from "node:test";
import assert from "node:assert/strict";
import { candleMove, digestMoveLabel, digestMoves, sameDayMove } from "./digest-quotes.mjs";

const day = "2026-12-29";
const close = Date.parse(day + "T15:29:55+05:30");
const isin = "INE149K01016";
const catalog = { nse: { SANDUMA: isin }, bseSymbol: { SANDUMA: isin } };

test("uses only trades from the current Indian date and accepts a flat return", () => {
  assert.equal(sameDayMove({ last_trade_time: close, last_price: 100, day_change_perc: 0 }, day), 0);
  assert.equal(sameDayMove({ last_trade_time: close, last_price: 100, day_change_perc: "-1.25" }, day), -1.25);
  assert.equal(sameDayMove({ last_trade_time: close - 86_400_000, last_price: 100, day_change_perc: 2 }, day), null);
  assert.equal(sameDayMove({ last_trade_time: close, last_price: 102, day_change_perc: null, day_change: 2 }, day), 2);
  assert.equal(sameDayMove({ last_trade_time: close, last_price: 100, day_change_perc: null }, day), null);
});

test("fails over to BSE without substituting stale NSE prices", async () => {
  const requests = [];
  const groww = { async get(path, params) {
    requests.push([path, params.exchange]);
    if (path === "/v1/historical/candles") return { candles: [] };
    return { last_trade_time: params.exchange === "NSE" ? close - 86_400_000 : close,
      last_price: 100, day_change_perc: -2.4 };
  } };
  const moves = await digestMoves(groww, [isin], catalog, day);
  assert.deepEqual(requests.map(([, exchange]) => exchange), ["NSE", "BSE", "NSE", "BSE"]);
  assert.equal(digestMoveLabel([isin], moves), "-2.40% BSE");
  assert.equal(digestMoveLabel(["unknown"], moves), "Day move unavailable");
});


test("uses close-to-close returns, rejecting non-trading days instead of reusing stale closes", () => {
  const rows = [
    ["2026-12-24T00:00:00", 80, 80, 80, 80],
    ["2026-12-28T00:00:00", 100, 100, 100, 100],
    ["2026-12-29T00:00:00", 103, 104, 101, 102]
  ];
  assert.ok(Math.abs(candleMove(rows, day) - 2) < 1e-9);
  assert.equal(candleMove(rows, "2026-12-27"), null);
  assert.equal(sameDayMove({ last_trade_time: close / 1000, last_price: 100, day_change_perc: 3 }, day), 3);
  assert.equal(sameDayMove({ last_trade_time: "2026-12-29T15:29:59+05:30", last_price: 100, day_change_perc: 1.2 }, day), 1.2);
});

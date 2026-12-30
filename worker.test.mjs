import assert from "node:assert/strict";
import test from "node:test";
import { Monitor, followUpDue, freshTrade, growwTimestamp, movement, openingPrice, regularSession } from "./worker.mjs";

test("market hours and day-open movement", () => {
  assert.equal(regularSession(Date.parse("2026-12-29T03:40:00Z")), false);
  assert.equal(regularSession(Date.parse("2026-12-29T03:50:00Z")), true);
  assert.equal(regularSession(Date.parse("2026-12-29T10:00:00Z")), true);
  assert.equal(regularSession(Date.parse("2026-12-29T10:10:00Z")), false);
  assert.equal(regularSession(Date.parse("2027-01-26T03:50:00Z")), false);
  assert.equal(openingPrice("{open: 100.25,high: 102}"), 100.25);
  assert.equal(openingPrice({ open: 100 }), 100);
  assert.equal(movement(102.5, 100, 2.5), 2.5);
  assert.equal(movement(97.5, 100, 2.5), -2.5);
  assert.equal(movement(102.49, 100, 2.5), null);
  assert.equal(movement(97, 100, 3), -3);
  assert.equal(movement(102, 100, 3), null);
  assert.equal(freshTrade(Date.parse("2026-12-28T09:59:00Z"), Date.parse("2026-12-29T10:00:00Z"), "2026-12-29"), false);
});

test("email failure retries the same alert and then deduplicates", async t => {
  let now = Date.parse("2026-12-29T04:00:00Z");
  let stockPrice = 104;
  t.mock.method(Date, "now", () => now);
  const state = new Map();
  const storage = {
    get: async key => structuredClone(state.get(key)),
    put: async (key, value) => state.set(key, structuredClone(value)),
    delete: async key => state.delete(key)
  };
  const deliveries = [];
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname;
    assert.equal(init.method, "GET");
    if (path.endsWith(".xml")) return new Response("<rss><channel /></rss>");
    const payloads = {
      "/v1/holdings/user": { holdings: [{ trading_symbol: "SANDUMA", isin: "INE149K01016", quantity: 300 }] },
      "/v1/live-data/ltp": { NSE_SANDUMA: stockPrice, NSE_NIFTY: 100, NSE_NIFTYMETAL: 101 },
      "/v1/live-data/ohlc": { NSE_SANDUMA: "{open: 100,high: 104}", NSE_NIFTY: { open: 100 }, NSE_NIFTYMETAL: { open: 100 } },
      "/v1/live-data/quote": { ohlc: { open: 100 }, last_price: stockPrice, last_trade_time: now }
    };
    return Response.json({ status: "SUCCESS", payload: payloads[path] });
  });
  const monitor = new Monitor({ storage }, {
    GROWW_ACCESS_TOKEN: "mock", MOVE_PERCENT: "2.5"
  }, async pending => {
    deliveries.push(pending.id);
    messages.push(pending.text);
    if (deliveries.length === 1) throw new Error("Simulated email failure");
  });
  const tick = () => monitor.fetch(new Request("https://monitor.internal/tick?scheduledTime=" + now));
  assert.equal((await tick()).status, 502);
  now += 600_000;
  stockPrice = 105;
  assert.equal((await tick()).status, 204);
  assert.deepEqual(deliveries, [deliveries[0], deliveries[0]]);
  assert.deepEqual(state.get("session").lastMoves, { "INE149K01016:up": 4 });
  assert.match(messages[0], /Nifty Metal \+1.00%/);
  assert.match(messages[0], /outperforming both benchmarks/);
  assert.match(messages[0], /Position impact vs open: \+₹1,200/);
  assert.match(messages[0], /1 up, 0 down, 0 flat/);
  now += 600_000;
  stockPrice = 104.9;
  assert.equal((await tick()).status, 204);
  assert.equal(messages.length, 2);
  now += 600_000;
  stockPrice = 105;
  assert.equal((await tick()).status, 204);
  assert.equal(messages.length, 3);
  assert.match(messages[2], /Follow-up: 1\.00 pp farther up/);
  assert.deepEqual(state.get("session").lastMoves, { "INE149K01016:up": 5 });
  now += 600_000;
  assert.equal((await tick()).status, 204);
  assert.equal(messages.length, 3);
});


test("a follow-up requires an extra move from the last emailed level", () => {
  assert.equal(followUpDue(2.5, undefined, 1), true);
  assert.equal(followUpDue(3.4, 2.5, 1), false);
  assert.equal(followUpDue(3.5, 2.5, 1), true);
  assert.equal(followUpDue(3.1, 3.5, 1), false);
  assert.equal(followUpDue(-3.49, -2.5, 1), false);
  assert.equal(followUpDue(-3.5, -2.5, 1), true);
  assert.equal(followUpDue(-2.8, -3.5, 1), false);
});

test("an expired token stops the run after one read and no email", async t => {
  const now = Date.parse("2026-12-29T04:00:00Z");
  t.mock.method(Date, "now", () => now);
  const calls = [];
  let sent = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ path: new URL(url).pathname, method: options.method });
    return new Response(null, { status: 401 });
  });
  const monitor = new Monitor({ storage: { get: async () => undefined } }, {
    GROWW_ACCESS_TOKEN: "expired-mock", MOVE_PERCENT: "2.5"
  }, async () => { sent = true; });
  const response = await monitor.fetch(new Request("https://monitor.internal/tick?scheduledTime=" + now));
  assert.equal(response.status, 502);
  assert.deepEqual(calls, [{ path: "/v1/holdings/user", method: "GET" }]);
  assert.equal(sent, false);
});

test("normalizes Groww timestamps before checking freshness", () => {
  const trade = Date.parse("2026-12-30T12:29:00+05:30");
  assert.equal(growwTimestamp(trade), trade);
  assert.equal(growwTimestamp(trade / 1_000), trade);
  assert.equal(growwTimestamp("2026-12-30T12:29:00"), trade);
});

test("after Groww denies batch and individual quotes the cron can alert from fresh candles", async t => {
  const now = Date.parse("2026-12-30T12:30:20+05:30");
  t.mock.method(Date, "now", () => now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const address = new URL(url);
    calls.push({ path: address.pathname, method: init.method });
    assert.equal(init.method, "GET");
    if (address.hostname !== "api.groww.in") return new Response("<rss><channel /></rss>");
    if (address.pathname === "/v1/holdings/user") {
      return Response.json({ status: "SUCCESS", payload: { holdings: [
        { quantity: 10, trading_symbol: "SANDUMA", isin: "INE149K01016" }
      ] } });
    }
    if (address.pathname.startsWith("/v1/live-data/")) {
      return Response.json({ error: { code: "GA005", message: "Do not log response messages" } }, { status: 403 });
    }
    assert.equal(address.pathname, "/v1/historical/candles");
    assert.equal(address.searchParams.get("candle_interval"), "5minute");
    const prices = address.searchParams.get("groww_symbol") === "NSE-SANDUMA" ? [100, 97] : [100, 100];
    return Response.json({ status: "SUCCESS", payload: { candles: [
      ["2026-12-30T09:15:00", prices[0], 100, 97, 100],
      ["2026-12-30T12:25:00", 99, 100, 96, prices[1]],
      ["2026-12-30T12:30:00", 99, 100, 50, 50]
    ] } });
  });
  const values = new Map();
  const storage = { get: async key => values.get(key), put: async (key, value) => values.set(key, value) };
  const emails = [];
  const monitor = new Monitor({ storage }, { GROWW_ACCESS_TOKEN: "mock", MOVE_PERCENT: "2.5" },
    async message => emails.push(message));
  const response = await monitor.fetch(new Request("https://monitor.internal/tick?scheduledTime=" + now));
  assert.equal(response.status, 204);
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, /SANDUMA -3\.00%/);
  assert.match(emails[0].text, /5-minute close INR 97\.00/);
  assert.equal(calls.filter(call => call.path === "/v1/live-data/quote").length, 1);
  assert.equal(calls.filter(call => call.path === "/v1/historical/candles").length, 3);
});

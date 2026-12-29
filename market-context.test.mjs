import test from "node:test";
import assert from "node:assert/strict";
import { benchmarkSymbols, compareMove, marketContext, positionContext, returnFromOpen } from "./market-context.mjs";

test("distinguishes broad, sector-led and relatively weak moves", () => {
  assert.match(compareMove(-2.5, -2.1, -2), /tracking/);
  assert.match(compareMove(-2.5, -0.3, -2.2), /closer to the sector/);
  assert.match(compareMove(-2.5, -0.3, 0.1), /underperforming both/);
  assert.match(compareMove(2.8, 0.3, -0.2), /outperforming both/);
  assert.match(compareMove(-2.5, null, -2.3), /needed/);
  assert.equal(returnFromOpen(97.5, 100), -2.5);
  assert.equal(returnFromOpen(0, 100), null);
});

test("shows open-to-now percentage-point gaps and declares unmapped sectors", () => {
  const alert = { isin: "INE149K01016", change: -2.5 };
  assert.deepEqual(benchmarkSymbols([alert, alert]), ["NSE_NIFTY", "NSE_NIFTYMETAL"]);
  const moves = { NSE_NIFTY: -0.3, NSE_NIFTYMETAL: 0.1 };
  const read = key => moves[key] ?? null;
  assert.match(marketContext(alert, read), /Nifty 50 -0.30% \(stock -2.20 pp vs index\)/);
  assert.match(marketContext(alert, read), /Nifty Metal \+0.10% \(stock -2.60 pp vs index\)/);
  assert.match(marketContext({ isin: "unknown", change: -2.5 }, read), /sector index unmapped/);
});

test("reports rupee impact and uses only recent comparable snapshots for trend", () => {
  const alert = { key: "NSE_SANDUMA", price: 97.5, open: 100, quantity: 300, change: -2.5, time: 1_800_000 };
  assert.match(positionContext(alert, { key: alert.key, price: 99, slot: 1_200_000 }), /−₹750.*-1.52%.*extending/);
  assert.match(positionContext(alert, { key: alert.key, price: 96, slot: 1_200_000 }), /\+1.56%.*partly reversing/);
  assert.doesNotMatch(positionContext(alert, { key: alert.key, price: 99, slot: 0 }), /prior/);
  assert.doesNotMatch(positionContext(alert, { key: "BSE_SANDUMA", price: 99, slot: 1_200_000 }), /prior/);
});


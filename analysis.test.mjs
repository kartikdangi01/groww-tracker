import test from "node:test";
import assert from "node:assert/strict";
import { comparableReport, review, describe } from "./analysis.mjs";
import filings from "./filings.json" with { type: "json" };

const sandur = "INE149K01016";
const alert = { isin: sandur, change: -4, price: 100, quantity: 10, averagePrice: 120, snapshotValue: 1000 };
const report = comparableReport(filings[sandur], "2026-12-29");

test("reads filing growth and refuses stale or malformed data", () => {
  assert.equal(report.revenueGrowth.toFixed(1), "22.2");
  assert.equal(report.profitGrowth.toFixed(1), "88.1");
  assert.equal(comparableReport(filings[sandur], "2027-04-01"), null);
  assert.equal(comparableReport({ ...filings[sandur], sourceUrl: "" }, "2026-12-29"), null);
});

test("an earnings-backed dip requires an explicit valuation ceiling before research adding", () => {
  assert.equal(review(alert, 4, false, 10, report).label, "Review the dip");
  assert.equal(review(alert, 4, true, 10, { ...report, entryCeiling: 105 }).label, "Research adding");
  assert.equal(review(alert, 4, true, 10, { ...report, entryCeiling: 95 }).label, "Review the dip");
  assert.equal(review(alert, 12, true, 10, report).label, "Review before acting");
  assert.equal(review({ ...alert, change: 5 }, 12, true, 10, null).label, "Review trimming");
  assert.equal(review({ ...alert, change: 5 }, 12, false, 10, null).label, "Price move only");
});

test("email contains the filing and falls back without external requests", () => {
  const context = { env: {}, day: "2026-12-29", coverage: 34, total: 35, pricedValue: 20_000 };
  const message = describe(alert, context);
  assert.match(message, /^Review the dip/);
  assert.match(message, /revenue \+22.2%, net profit \+88.1%/);
  assert.match(message, /sandurgroup.com/);
  assert.match(describe({ ...alert, isin: "INE123A01016" }, context), /^Price move only/);
});


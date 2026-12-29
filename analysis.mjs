import filings from "./filings.json" with { type: "json" };

const maxFilingAgeMs = 150 * 86_400_000;

export function comparableReport(record, day) {
  if (!record || !/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(record.quarterEnd)
    || typeof record.sourceUrl !== "string" || !record.sourceUrl.startsWith("https://")) return null;
  const age = Date.parse(day) - Date.parse(record.quarterEnd);
  if (!Number.isFinite(age) || age < 0 || age > maxFilingAgeMs) return null;
  const { revenueNow, revenueYearAgo, netProfitNow, netProfitYearAgo } = record;
  if (![revenueNow, revenueYearAgo, netProfitNow, netProfitYearAgo].every(Number.isFinite)
    || revenueNow <= 0 || revenueYearAgo <= 0) return null;
  return { ...record,
    revenueGrowth: 100 * (revenueNow / revenueYearAgo - 1),
    profitGrowth: netProfitYearAgo > 0 ? 100 * (netProfitNow / netProfitYearAgo - 1) : null
  };
}

export function review(alert, weight, complete, limit, report) {
  const equity = /^INE[A-Z0-9]{4}01[A-Z0-9]{3}$/.test(alert.isin || "");
  if (!equity) return { label: "Price move only", reason: "Company earnings screen applies to equity holdings" };
  if (alert.change > 0 && complete && weight !== null && weight >= limit) {
    return { label: "Review trimming", reason: "Position reached the allocation review threshold" };
  }
  if (!report) return { label: "Price move only", reason: "Comparable current earnings are unavailable" };
  const stronger = report.revenueGrowth > 0 && report.netProfitNow > report.netProfitYearAgo
    && report.netProfitYearAgo > 0;
  const weaker = report.revenueGrowth < 0 || report.netProfitNow < report.netProfitYearAgo;
  if (alert.change > 0 && weaker) {
    return { label: "Review position", reason: "Price rose while reported revenue or profit fell year over year" };
  }
  if (alert.change < 0 && stronger && weight !== null && weight < limit) {
    const ceiling = report.entryCeiling;
    if (Number.isFinite(ceiling) && ceiling > 0 && alert.price <= ceiling) {
      return { label: "Research adding", reason: "Earnings grew and price is within your configured entry ceiling" };
    }
    return { label: "Review the dip", reason: "Earnings grew. Check valuation and the reason for the decline" };
  }
  return { label: "Review before acting", reason: "The move does not meet an add or trim review condition" };
}

function signed(value) {
  return (value > 0 ? "+" : "") + value.toFixed(1) + "%";
}

export function describe(alert, { env, day, coverage, total, pricedValue }) {
  const value = alert.price * alert.quantity;
  const otherValue = pricedValue - alert.snapshotValue;
  const weight = value > 0 && otherValue >= 0 ? value / (otherValue + value) * 100 : null;
  const limit = Number(env.POSITION_REVIEW_PERCENT || "10");
  const record = filings[alert.isin];
  const report = comparableReport(record, day);
  const result = review(alert, weight, coverage === total, limit, report);
  const details = [result.reason];
  if (weight !== null) details.push(weight.toFixed(1) + "% of priced Groww holdings");
  if (alert.averagePrice > 0) details.push(signed((alert.price / alert.averagePrice - 1) * 100)
    + " vs average buy price");
  if (report) {
    const profit = report.profitGrowth === null
      ? "prior quarter a year earlier was break-even or loss-making"
      : "net profit " + signed(report.profitGrowth);
    details.push("Quarter ending " + report.quarterEnd + " YoY: revenue " + signed(report.revenueGrowth) + ", " + profit);
    details.push(report.sourceUrl);
  }
  return result.label + " — " + details.join(" · ");
}


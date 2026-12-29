import benchmarks from "./benchmarks.json" with { type: "json" };

export function returnFromOpen(last, open) {
  return Number.isFinite(last) && Number.isFinite(open) && last > 0 && open > 0
    ? 100 * (last - open) / open : null;
}

export function benchmarkSymbols(alerts) {
  const sectors = alerts.map(alert => benchmarks.byIsin[alert.isin]).filter(Boolean);
  return [...new Set([benchmarks.market.symbol, ...sectors])];
}

function signed(value, digits = 2) {
  return (value > 0 ? "+" : "") + value.toFixed(digits);
}

export function compareMove(move, market, sector) {
  if (market === null || sector === null) return "Both benchmarks are needed to judge whether the move is broad or concentrated.";
  const sameDirection = benchmark => Math.sign(benchmark) === Math.sign(move);
  if (sameDirection(market) && sameDirection(sector)
    && Math.abs(move - market) <= 1 && Math.abs(move - sector) <= 1) {
    return "The stock is broadly tracking the market and sector.";
  }
  if (sameDirection(sector) && Math.abs(move - sector) <= 1 && Math.abs(move - market) >= 1.5) {
    return "The move is closer to the sector than to the wider market.";
  }
  if (Math.abs(move - sector) >= 1.5 && Math.abs(move - market) >= 1.5
    && Math.sign(move - sector) === Math.sign(move) && Math.sign(move - market) === Math.sign(move)) {
    return move > 0 ? "The stock is outperforming both benchmarks." : "The stock is underperforming both benchmarks.";
  }
  return "The benchmarks give a mixed picture.";
}

export function marketContext(alert, getReturn) {
  const market = getReturn(benchmarks.market.symbol);
  const sectorKey = benchmarks.byIsin[alert.isin];
  const sector = sectorKey ? getReturn(sectorKey) : null;
  const index = (label, value) => value === null ? label + " unavailable"
    : label + " " + signed(value) + "% (stock " + signed(alert.change - value) + " pp vs index)";
  const comparisons = [index(benchmarks.market.label, market),
    sectorKey ? index(benchmarks.sectors[sectorKey], sector) : "sector index unmapped"];
  return "Since open: " + comparisons.join(" · ") + ". " + compareMove(alert.change, market, sector);
}

export function positionContext(alert, previous) {
  const impact = (alert.price - alert.open) * alert.quantity;
  const amount = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(Math.abs(impact));
  let output = "Position impact vs open: " + (impact < 0 ? "−" : "+") + "₹" + amount;
  if (!previous || previous.key !== alert.key) return output;
  const elapsed = alert.time - previous.slot;
  if (elapsed < 0 || elapsed > 20 * 60_000) return output;
  const shortMove = returnFromOpen(alert.price, previous.price);
  if (shortMove === null) return output;
  output += " · " + signed(shortMove) + "% since the prior scheduled snapshot";
  if (Math.abs(shortMove) >= 0.5) {
    output += Math.sign(shortMove) === Math.sign(alert.change)
      ? " (extending the move)" : " (partly reversing the move)";
  }
  return output;
}


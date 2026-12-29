import { digestAttachment, filingBrief } from "./digest-brief.mjs";
import { digestMoveLabel, digestMoves } from "./digest-quotes.mjs";
import { newsTone } from "./news-tone.mjs";
import { fetchPublisherNews, mediaForDigests } from "./media-news.mjs";
import { readDigestFeed } from "./disclosures.mjs";

export const dailyCron = "30 15 * * *";
const cutoff = 21 * 60;
const indiaOffset = 330 * 60_000;
const equityIsin = /^INE[A-Z0-9]{4}01[A-Z0-9]{3}$/;
const exchanges = ["NSE", "BSE"];
const dailyStateKey = "daily-disclosure-digest";

export function isDigestTime(ms) {
  return Number.isFinite(ms) && new Date(ms + indiaOffset).toISOString().slice(11, 16)
    === String(cutoff / 60).padStart(2, "0") + ":00";
}

function eventType(description) {
  if (/\b(?:earnings|investor|analyst|conference|con)\s*[-–]?\s*call\b|\b(?:earnings|results)\s+conference\b/i.test(description)) {
    return "Earnings or investor call";
  }
  if (/\b(?:newspaper publication|trading window|board meeting (?:intimation|scheduled)|meeting of the board.*(?:scheduled|intimation)|to consider|will be held|forthcoming meeting)\b/i.test(description)) return null;
  if (/\b(?:financial results|quarterly results|audited results|unaudited results|integrated filing.{0,6}financial)\b/i.test(description)) return "Results";
  if (/\b(?:order (?:win|received)|bagged|letter of award|work order|contract award|award of contract|supply agreement|manufacturing agreement)\b/i.test(description)) return "Order or contract";
  if (/\b(?:credit rating|rating upgrade|rating downgrade)\b/i.test(description)) return "Credit rating";
  if (/\b(?:merger|demerger|acquisition|joint venture|strategic partnership|stake sale)\b/i.test(description)) return "Business transaction";
  if (/\b(?:dividend|buyback|bonus issue|stock split|rights issue|preferential allotment)\b/i.test(description)) return "Capital or shareholder action";
  if (/\b(?:regulatory approval|regulatory order|tax demand|penalty|litigation|insolvency|default|production update|fraud)\b/i.test(description)) return "Regulatory, legal or operational update";
  if (/\b(?:resignation|appointment)\b.*\b(?:chief executive|chief financial|managing director|statutory auditor|whole[- ]time director)\b/i.test(description)) return "Senior management or auditor change";
  return null;
}

function resolveHolding(holding, catalog) {
  if (typeof holding.isin === "string" && /^IN[A-Z0-9]{10}$/.test(holding.isin)) return holding.isin;
  const symbol = holding.trading_symbol?.toUpperCase();
  if (!symbol) return null;
  if (holding.exchange === "NSE") return catalog.nse[symbol] || null;
  if (holding.exchange === "BSE") return catalog.bse[symbol] || catalog.bseSymbol[symbol] || null;
  const nse = catalog.nse[symbol];
  const bse = catalog.bse[symbol] || catalog.bseSymbol[symbol];
  return nse && bse && nse !== bse ? null : nse || bse || null;
}

const maxDigestItems = 6;

function priority(item) {
  const filing = item.exchange ? 1 : 0;
  const directional = item.tone !== "Neutral" ? 2 : 0;
  const major = /Results|Regulatory|Business transaction|Credit rating|Order or contract/.test(item.type || "")
    || /results|earnings|regulatory|merger|downgrade|order win/i.test(item.title);
  return filing + directional + (major ? 2 : 0);
}

function shortText(text) {
  const words = text.trim().split(/\s+/);
  return words.length > 16 ? words.slice(0, 16).join(" ") + "…" : text.trim();
}

function rankDigestItems(events, articles) {
  return [
    ...events.map(item => ({ ...item, ...filingBrief(item), tone: newsTone(item.description) })),
    ...articles.map(item => ({ ...item, useful: true, tone: newsTone(item.title) }))
  ].sort((a, b) => Number(b.useful) - Number(a.useful) || priority(b) - priority(a) || b.time - a.time);
}

function digestText(day, { title, events, articles, selected, outside }, sources, unresolved, moves) {
  const lines = selected.filter(item => item.exchange).map(item => {
    const issuer = item.title.replace(/\s+\(\d{6}\)$/, "") || item.key;
    return "[" + item.tone + "] " + issuer + " · " + item.type + " (" + item.exchange + ")"
      + " · " + digestMoveLabel(item.moveKeys || [], moves)
      + "\n" + shortText(item.useful || outside ? item.summary : item.description) + "\n" + item.link;
  });
  const headlineLines = selected.filter(item => item.publisher).map(item => "[" + item.tone + "] "
    + item.publisher + " · " + digestMoveLabel(item.moveKeys || [], moves)
    + "\n" + shortText(item.title) + "\n" + item.link);
  const footer = ["Sources: " + sources.join(", ") + "."];
  if (unresolved) footer.push(unresolved + " unmatched holding(s).");
  const fullList = outside ? "Open the attached HTML for all matches and source links.\n" : "";
  const noDetails = outside && !selected.length ? "The feeds supplied no headlines with enough detail for the highlights.\n" : "";
  return title + " · " + day + " IST\nShowing " + selected.length + " of " + (events.length + articles.length) + " matches ("
    + events.length + " matching disclosure(s), " + articles.length + " media headline(s)).\n" + fullList + noDetails
    + "Day moves are versus the previous trading close.\n\n"
    + (lines.length ? "Official exchange disclosures\n\n" + lines.join("\n\n") + "\n\n" : "")
    + (headlineLines.length ? "Media reports\n\n" + headlineLines.join("\n\n") + "\n\n" : "")
    + footer.join(" ");
}

export function buildDigests({ day, scheduledTime, holdings, sourceResults, catalog, mediaFeeds = [], aliases = {} }) {
  const sources = sourceResults.filter(result => result.events).map(result => result.exchange);
  const mediaSources = mediaFeeds.filter(feed => feed.articles);
  if (!sources.length && !mediaSources.length) throw new Error("Daily exchange and media feeds unavailable");
  const owned = holdings.filter(holding => Number(holding.quantity) > 0);
  const resolved = owned.map(holding => resolveHolding(holding, catalog));
  const ownedIsins = new Set(resolved.filter(Boolean));
  const unresolved = resolved.filter(isin => !isin).length;
  const exactOwned = new Set(owned.map(holding => holding.trading_symbol?.toUpperCase()).filter(Boolean));
  const ownedEvents = new Map();
  const others = new Map();
  const fundOrListing = /\b(?:ETF|mutual fund|scheme|debt fund)\b/i;
  for (const event of sourceResults.flatMap(result => result.events || [])) {
    if (event.time > scheduledTime || new Date(event.time + indiaOffset).toISOString().slice(0, 10) !== day) continue;
    const type = eventType(event.description);
    if (!type) continue;
    const isin = event.exchange === "NSE" ? catalog.nse[event.key] : catalog.bse[event.key];
    const directlyHeld = !isin && event.exchange === "NSE" && exactOwned.has(event.key);
    const held = directlyHeld || Boolean(isin && ownedIsins.has(isin));
    if (!held && (unresolved || !equityIsin.test(isin || "") || fundOrListing.test(event.title)
      || type === "Earnings or investor call")) continue;
    const target = held ? ownedEvents : others;
    const issuer = isin || event.exchange + ":" + event.key;
    const fingerprint = event.description.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const key = issuer + "/" + type + (type === "Results" ? "" : "/" + fingerprint);
    const previous = target.get(key);
    const moveKeys = isin ? [isin] : directlyHeld ? ["NSE:" + event.key] : [];
    if (!previous || previous.time < event.time) target.set(key, { ...event, type, moveKeys });
  }
  const scope = sources.map(source => {
    const result = sourceResults.find(item => item.exchange === source);
    return source + (result.truncated ? " (feed capped)" : "");
  });
  for (const source of mediaSources) scope.push(source.publisher + (source.truncated ? " (feed capped)" : ""));
  const unavailable = [
    ...sourceResults.filter(source => !source.events).map(source => source.exchange),
    ...mediaFeeds.filter(source => !source.articles).map(source => source.publisher)
  ];
  if (unavailable.length) scope.push("Unavailable: " + unavailable.join(", "));
  const media = mediaForDigests({
    feeds: mediaFeeds, aliases, ownedIsins, unresolved, day, cutoff: scheduledTime
  });
  const plans = [];
  for (const [kind, title, events, articles] of [
    ["holdings", "Groww holdings briefing", [...ownedEvents.values()], media.held],
    ["outside", "Other companies: results and major news", [...others.values()], media.outside]
  ]) {
    if (!events.length && !articles.length) continue;
    const outside = kind === "outside";
    const items = rankDigestItems(events, articles);
    const selected = (outside ? items.filter(item => item.useful) : items).slice(0, maxDigestItems);
    plans.push({ id: "groww-digest/" + day + "/" + kind, title, events, articles, outside, items, selected });
  }
  const moveKeys = [...new Set(plans.flatMap(plan => plan.selected.flatMap(item => item.moveKeys || [])))];
  function render(moves = new Map()) {
    return plans.map(plan => ({
      id: plan.id,
      subject: plan.title + " - " + day,
      text: digestText(day, plan, scope, unresolved, moves),
      ...(plan.outside ? { attachment: digestAttachment(day, plan.items, item => {
        const keys = item.moveKeys || [];
        return keys.some(key => moves.has(key)) ? digestMoveLabel(keys, moves) : "";
      }) } : {})
    }));
  }
  return {
    get messages() { return render(); },
    render, moveKeys, sources, mediaSources: mediaSources.map(source => source.publisher), unresolved
  };
}

export async function deliverDigests(storage, send, state, messages) {
  const failures = [];
  for (const message of messages) {
    if (state.sent.includes(message.id)) continue;
    try {
      await send(message);
      state.sent.push(message.id);
      await storage.put(dailyStateKey, state);
    } catch {
      failures.push(message.id);
    }
  }
  if (failures.length) throw new Error("Daily digest delivery failed for " + failures.length + " email(s)");
}

export async function runDailyDigest({ storage, groww, day, scheduledTime, send }) {
  let state = await storage.get(dailyStateKey);
  if (state?.day !== day) state = { day, sent: [] };
  if (state.expected?.every(id => state.sent.includes(id))) return;
  const [{ default: catalog }, { default: aliases }, portfolio, mediaFeeds, ...feedResults] = await Promise.all([
    import("./instrument-identities.json", { with: { type: "json" } }),
    import("./news-aliases.json", { with: { type: "json" } }),
    groww.get("/v1/holdings/user", {}),
    fetchPublisherNews(),
    ...exchanges.map(async exchange => {
      try {
        return { exchange, ...await readDigestFeed(exchange) };
      } catch {
        return { exchange };
      }
    })
  ]);
  if (!Array.isArray(portfolio.holdings)) throw new Error("Groww response did not contain holdings");
  const result = buildDigests({
    day, scheduledTime, holdings: portfolio.holdings, sourceResults: feedResults, catalog, mediaFeeds, aliases
  });
  const moves = await digestMoves(groww, result.moveKeys, catalog, day);
  const messages = result.render(moves);
  console.log(JSON.stringify({ day, digestEmails: messages.length, sources: result.sources,
    mediaSources: result.mediaSources, unresolved: result.unresolved,
    digestQuotes: moves.size, digestQuoteRequests: result.moveKeys.length }));
  // Persist only delivery IDs. The full listing can exceed the storage value limit.
  state = { day, sent: state.sent, expected: messages.map(message => message.id) };
  await storage.put(dailyStateKey, state);
  await deliverDigests(storage, send, state, messages);
}

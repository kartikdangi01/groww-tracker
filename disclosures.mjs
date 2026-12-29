const feeds = {
  NSE: "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml",
  BSE: "https://www.bseindia.com/data/xml/announcements.xml"
};
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const maxAge = 72 * 60 * 60_000;
const maxBytes = 768 * 1024;

export function rssField(item, key) {
  const raw = new RegExp("<" + key + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + key + ">", "i").exec(item)?.[1] || "";
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(?:amp|lt|gt|quot|apos|#39);/g, entity => ({
      "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'"
    })[entity])
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export function rssTime(value) {
  const local = /^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!local) return /(?:GMT|UTC|[+-]\d{4})$/i.test(value) ? Date.parse(value) : NaN;
  const month = months.indexOf(local[2]);
  if (month < 0) return NaN;
  return Date.UTC(+local[3], month, +local[1], +local[4], +local[5], +local[6]) - 330 * 60_000;
}

function classify(text) {
  if (/closure of trading window|trading window closure|meeting.*(?:will be held|scheduled)|newspaper publication|transcript|audio recording|investor meet/i.test(text)) return null;
  if (/\b(?:financial results|quarterly results|financial performance|earnings)\b/i.test(text)) return "Earnings or financial results";
  if (/\b(?:order (?:win|received)|bagged|letter of award|work order|contract award|award of contract|purchase order|supply agreement)\b/i.test(text)) return "Order or contract announcement";
  if (/\b(?:dividend|buyback|bonus issue|stock split|rights issue)\b/i.test(text)) return "Corporate action";
  if (/\b(?:credit rating|rating upgrade|rating downgrade)\b/i.test(text)) return "Credit rating update";
  if (/\b(?:acquisition|merger|demerger|joint venture|strategic partnership|manufacturing agreement)\b/i.test(text)) return "Business transaction or agreement";
  if (/\b(?:regulatory approval|regulatory order|tax demand|penalty|litigation|default|production update)\b/i.test(text)) return "Regulatory, legal or operational update";
  return null;
}

export function readExchangeItems(xml, exchange, accept = () => true) {
  const events = [];
  const publishedBy = new URL(feeds[exchange]).hostname;
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const item = match[1];
    let link;
    try {
      link = new URL(rssField(item, "link"));
    } catch {
      continue;
    }
    if (link.protocol !== "https:" || link.hostname !== publishedBy) continue;
    const file = link.pathname.split("/").at(-1).toUpperCase();
    const key = exchange === "BSE" ? rssField(item, "scripcode")
      : /^(.+?)_\d{14}(?:[_.A-Z]|$)/.exec(file)?.[1];
    if (!key || !accept(key)) continue;
    const time = rssTime(rssField(item, "pubDate"));
    if (Number.isFinite(time)) events.push({
      key, time, link: link.href, exchange, description: rssField(item, "description"), title: rssField(item, "title")
    });
  }
  return events;
}

export function parseAnnouncements(xml, exchange, wanted) {
  return readExchangeItems(xml, exchange, key => wanted.has(key)).flatMap(event => {
    const topic = classify(event.description);
    return topic ? [{ ...event, topic, text: event.description.split(" ").slice(0, 18).join(" ") }] : [];
  });
}

function codes(alert, bseCodes) {
  const [exchange, symbol] = alert.key.split(/_(.*)/s, 2);
  const bse = bseCodes[alert.isin] || (exchange === "BSE" && /^\d{6}$/.test(symbol) ? symbol : "");
  return { NSE: exchange === "NSE" ? symbol.toUpperCase() : "", BSE: /^\d{6}$/.test(bse) ? bse : "" };
}

export async function readPublicRss(url, fetcher, limit, timeout) {
  const response = await fetcher(url, {
    method: "GET", headers: { Accept: "application/rss+xml, application/xml, text/xml" },
    signal: AbortSignal.timeout(timeout), redirect: "error"
  });
  if (!response.ok || !response.body) throw new Error("Exchange feed unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let xml = "";
  try {
    while (bytes < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, limit - bytes);
      bytes += part.byteLength;
      xml += decoder.decode(part, { stream: true });
    }
    xml += decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (!/<rss\b|<channel\b/i.test(xml)) throw new Error("Exchange feed returned an unexpected format");
  return { xml, truncated: bytes >= limit };
}

async function readFeed(exchange, wanted, fetcher) {
  const { xml } = await readPublicRss(feeds[exchange], fetcher, maxBytes, 5_000);
  return parseAnnouncements(xml, exchange, wanted);
}

export async function readDigestFeed(exchange, fetcher = fetch) {
  const { xml, truncated } = await readPublicRss(feeds[exchange], fetcher, 4 * 1024 * 1024, 10_000);
  return { events: readExchangeItems(xml, exchange), truncated };
}

export async function disclosureContext(alerts, bseCodes, fetcher = fetch) {
  const identifiers = alerts.map(alert => codes(alert, bseCodes));
  const wanted = { NSE: new Set(), BSE: new Set() };
  for (const entry of identifiers) {
    if (entry.NSE) wanted.NSE.add(entry.NSE);
    if (entry.BSE) wanted.BSE.add(entry.BSE);
  }
  const exchanges = Object.keys(feeds).filter(exchange => wanted[exchange].size > 0);
  const results = await Promise.allSettled(exchanges.map(exchange => readFeed(exchange, wanted[exchange], fetcher)));
  return alerts.map((alert, index) => {
    const eligible = results.flatMap((result, i) => {
      const key = identifiers[index][exchanges[i]];
      return key && result.status === "fulfilled" ? [result.value] : [];
    });
    const candidates = eligible.flat().filter(event => identifiers[index][event.exchange] === event.key
      && event.time <= alert.time && event.time >= alert.time - maxAge);
    candidates.sort((a, b) => b.time - a.time);
    if (candidates.length === 0) return eligible.length
      ? "Move context: no relevant exchange disclosure found in the available feed."
      : "Move context: exchange disclosure lookup unavailable for this holding.";
    const event = candidates[0];
    const at = new Date(event.time + 330 * 60_000).toISOString().slice(0, 16).replace("T", " ");
    return "Possible catalyst: " + event.topic + " (" + event.exchange + ", " + at + " IST). "
      + event.text + "\n" + event.link + "\nThe filing may be related to the move.";
  });
}


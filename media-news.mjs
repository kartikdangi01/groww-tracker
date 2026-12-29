import { rssField, rssTime, readPublicRss } from "./disclosures.mjs";

const publishers = [
  { name: "The Economic Times", url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms" },
  { name: "Mint", url: "https://www.livemint.com/rss/markets" }
];
const mediaLimit = 256 * 1024;
const knownNames = {
  "sandur manganese": "INE149K01016",
  "hindustan copper": "INE531E01026",
  "reliance industries": "INE002A01018",
  "apollo micro systems": "INE713T01028",
  "tata motors passenger vehicles": "INE155A01022",
  "hdb financial services": "INE756I01012",
  "niva bupa": "INE995S01015",
  "suzlon energy": "INE040H01021",
  "waaree energies": "INE377N01017"
};

export function namesInHeadline(title, aliases) {
  const words = title.toLowerCase().match(/[a-z0-9]+/g) || [];
  const matches = new Set();
  for (let start = 0; start < words.length; start++) {
    let phrase = words[start];
    for (let end = start + 1; end < Math.min(words.length, start + 8); end++) {
      phrase += " " + words[end];
      const isin = Object.hasOwn(knownNames, phrase) ? knownNames[phrase]
        : Object.hasOwn(aliases, phrase) ? aliases[phrase] : null;
      if (isin) matches.add(isin);
    }
  }
  return [...matches];
}

function majorHeadline(title) {
  return /\b(?:merger|demerger|acquisition|joint venture|buyback|bonus issue|stock split|rights issue|insolvency|fraud|tax demand|credit downgrade|regulatory approval|large order|order win|credit rating|earnings results)\b/i.test(title)
    || /\b(?:q[1-4]|quarterly|annual|annualised)\b.{0,26}\b(?:results|earnings|profit|revenue)\b/i.test(title)
    || /\b(?:wins|bags|awarded|secures)\b.{0,60}\b(?:order|contract)\b/i.test(title);
}

export async function fetchPublisherNews(fetcher = fetch) {
  return Promise.all(publishers.map(async publisher => {
    try {
      const hostname = new URL(publisher.url).hostname;
      const { xml, truncated } = await readPublicRss(publisher.url, fetcher, mediaLimit, 7_000);
      const articles = [];
      for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
        const title = rssField(match[1], "title");
        const time = rssTime(rssField(match[1], "pubDate"));
        let link;
        try {
          link = new URL(rssField(match[1], "link"));
        } catch {
          continue;
        }
        if (title && Number.isFinite(time) && link.protocol === "https:" && link.hostname === hostname) {
          articles.push({ title, link: link.href, time, publisher: publisher.name });
        }
      }
      return { publisher: publisher.name, articles, truncated };
    } catch {
      return { publisher: publisher.name };
    }
  }));
}

export function mediaForDigests({ feeds, aliases, ownedIsins, unresolved, day, cutoff }) {
  const held = [];
  const outside = [];
  const seen = new Set();
  const articles = feeds.flatMap(feed => feed.articles || []).sort((a, b) => b.time - a.time);
  for (const article of articles) {
    const indianDay = new Date(article.time + 330 * 60_000).toISOString().slice(0, 10);
    if (indianDay !== day || article.time > cutoff) continue;
    const names = namesInHeadline(article.title, aliases);
    const owned = names.some(isin => ownedIsins.has(isin));
    if (!owned && (unresolved || names.length !== 1 || !majorHeadline(article.title))) continue;
    const fingerprint = article.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const relevant = owned ? names.filter(isin => ownedIsins.has(isin)) : names;
    (owned ? held : outside).push({ ...article, moveKeys: relevant.slice(0, 2) });
  }
  return { held, outside };
}


import test from "node:test";
import assert from "node:assert/strict";
import { fetchPublisherNews, mediaForDigests, namesInHeadline } from "./media-news.mjs";

const held = "INE149K01016";
const other = "INE002A01018";
const day = "2026-12-29";
const cutoff = Date.parse(day + "T21:00:00+05:30");
const aliases = { "sandur manganese": held, "reliance industries": other };

test("matches whole company phrases, not partial names or generic sector headlines", () => {
  assert.deepEqual(namesInHeadline("Sandur Manganese gains after update", aliases), [held]);
  assert.deepEqual(namesInHeadline("Reliance Industries reports Q3 results", aliases), [other]);
  assert.deepEqual(namesInHeadline("Reliance on imported manganese raises costs", aliases), []);
});

test("adds selected linked coverage to the right digest, filtering ambiguous and future articles", () => {
  const article = (title, time = cutoff - 60_000) => ({
    time, title, publisher: "Mint", link: "https://www.livemint.com/markets/news/story.html"
  });
  const result = mediaForDigests({
    feeds: [{ articles: [
      article("Sandur Manganese gains after order win"),
      article("Sandur Manganese gains after order win"),
      article("Reliance Industries reports Q3 results"),
      article("Reliance Industries in market watch"),
      article("Reliance Industries stock split", cutoff + 60_000),
      article("Metals stocks rally"),
      article("Reliance Industries merger with Hindustan Copper")
    ] }],
    aliases, ownedIsins: new Set([held]), unresolved: 0, day, cutoff
  });
  assert.equal(result.held.length, 1);
  assert.equal(result.outside.length, 1);
  assert.match(result.outside[0].title, /Q3 results/);
});

test("parses a publisher RSS item and tolerates the other publisher being unavailable", async () => {
  const xml = "<rss><channel><item><title>Sandur Manganese gains</title>"
    + "<link>https://www.livemint.com/markets/news/example.html</link>"
    + "<pubDate>Tue, 29 Dec 2026 15:24:23 +0530</pubDate>"
    + "<description>Body content is not needed</description></item></channel></rss>";
  const reports = await fetchPublisherNews(async url => url.includes("livemint")
    ? new Response(xml) : new Response(null, { status: 403 }));
  assert.equal(reports[0].articles, undefined);
  assert.equal(reports[1].articles.length, 1);
  assert.equal(reports[1].articles[0].title, "Sandur Manganese gains");
  assert.equal(reports[1].articles[0].description, undefined);
});


import worker, { Monitor } from "./worker.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { buildDigests, deliverDigests, isDigestTime } from "./daily-digest.mjs";

const day = "2026-12-29";
const when = Date.parse(day + "T21:00:00+05:30");
const held = "INE149K01016";
const other = "INE999A01019";
const catalog = { nse: { SANDUMA: held, OTHER: other }, bse: { 504918: held }, bseSymbol: {} };
const event = (exchange, key, description, time = when - 600_000) => ({
  exchange, key, description, time, title: key, link: "https://example.org/" + key
});

test("daily time is independent from market days", () => {
  assert.equal(isDigestTime(when), true);
  assert.equal(isDigestTime(when - 60_000), false);
  assert.equal(isDigestTime(Date.parse("2027-01-02T15:30:00Z")), true);
});

test("separates held calls and external results, dedupes cross-listings, and filters timing", () => {
  const result = buildDigests({
    day, scheduledTime: when, catalog, holdings: [{ isin: held, quantity: 300, trading_symbol: "SANDUMA" }],
    sourceResults: [
      { exchange: "NSE", events: [
        event("NSE", "SANDUMA", "Transcript of the earnings call"),
        event("NSE", "SANDUMA", "Unaudited financial results"),
        event("NSE", "OTHER", "Audited financial results"),
        event("NSE", "OTHER", "Board meeting scheduled to consider financial results"),
        event("NSE", "OTHER", "Credit rating update", when + 60_000),
        event("NSE", "OTHER", "Tax demand", when - 86_400_000)
      ] },
      { exchange: "BSE", events: [event("BSE", "504918", "Audited financial results", when - 60_000)] }
    ]
  });
  assert.equal(result.messages.length, 2);
  assert.match(result.messages[0].text, /2 matching disclosure/);
  assert.match(result.messages[0].text, /Transcript of the earnings call/);
  assert.match(result.messages[1].text, /1 matching disclosure/);
  assert.doesNotMatch(result.messages[1].text, /SANDUMA|504918|Tax demand|rating|Board meeting/);
});

test("withholds outside items when a holding cannot be identified and skips empty emails", () => {
  const result = buildDigests({
    day, scheduledTime: when, catalog, holdings: [{ quantity: 1, trading_symbol: "UNKNOWN" }],
    sourceResults: [{ exchange: "NSE", events: [event("NSE", "OTHER", "Unaudited financial results")] }]
  });
  assert.deepEqual(result.messages, []);
  assert.equal(result.unresolved, 1);
});

test("both emails are attempted and retries skip the email already sent", async () => {
  const sent = [];
  const messages = [{ id: "holdings" }, { id: "outside" }];
  const state = { day, sent: [] };
  const storage = { put: async () => {} };
  let fail = true;
  const send = async ({ id }) => {
    sent.push(id);
    if (fail && id === "holdings") throw new Error("SMTP error");
  };
  await assert.rejects(deliverDigests(storage, send, state, messages));
  assert.deepEqual(state.sent, ["outside"]);
  fail = false;
  await deliverDigests(storage, send, state, messages);
  assert.deepEqual(sent, ["holdings", "outside", "holdings"]);
});


test("the evening Cron Trigger sends two scoped email drafts through the private Worker", async t => {
  t.mock.method(Date, "now", () => when);
  const bseItem = (code, title, description) => "<item><title>" + title + "</title>"
    + "<link>https://www.bseindia.com/xml-data/corpfiling/AttachLive/" + code + ".pdf</link>"
    + "<scripcode>" + code + "</scripcode><description>" + description
    + "</description><pubDate>29-Dec-2026 19:12:00</pubDate></item>";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "GET");
    const address = new URL(url);
    if (address.hostname === "api.groww.in") {
      if (address.pathname === "/v1/historical/candles") {
        const symbol = address.searchParams.get("groww_symbol");
        assert.equal(address.searchParams.get("candle_interval"), "1day");
        return Response.json({ status: "SUCCESS", payload: { candles: [
          ["2026-12-28T00:00:00", 100, 100, 100, 100],
          ["2026-12-29T00:00:00", 100, 102, 97, symbol === "NSE-SANDUMA" ? 97.9 : 101.5]
        ] } });
      }
      assert.equal(address.pathname, "/v1/holdings/user");
      return Response.json({ status: "SUCCESS", payload: {
        holdings: [{ isin: held, trading_symbol: "SANDUMA", quantity: 300 }]
      } });
    }
    if (address.hostname === "nsearchives.nseindia.com") return new Response(null, { status: 503 });
    const xml = "<rss><channel>" + bseItem("504918", "Sandur Manganese", "Earnings conference call")
      + bseItem("500325", "Reliance Industries", "Audited financial results: net profit rises 12%") + "</channel></rss>";
    return new Response(xml);
  });
  const cache = new Map();
  const storage = {
    get: async key => structuredClone(cache.get(key)),
    put: async (key, value) => { cache.set(key, structuredClone(value)); }
  };
  const messages = [];
  const monitor = new Monitor({ storage }, { GROWW_ACCESS_TOKEN: "mock" }, async entry => {
    messages.push(entry);
  });
  const env = {
    MONITOR: {
      idFromName: name => name,
      get: () => ({ fetch: (url, init) => {
        assert.equal(init.method, "GET");
        return monitor.fetch(new Request(url, init));
      } })
    }
  };
  await worker.scheduled({ cron: "30 15 * * *", scheduledTime: when }, env);
  await worker.scheduled({ cron: "30 15 * * *", scheduledTime: when }, env);
  assert.equal(messages.length, 2);
  assert.match(messages[0].text, /Sandur Manganese/);
  assert.doesNotMatch(messages[0].text, /Reliance/);
  assert.match(messages[1].text, /Reliance Industries/);
  assert.match(messages[0].text, /-2\.10% NSE/);
  assert.match(messages[1].text, /\+1\.50% NSE/);
  assert.match(messages[0].text, /versus the previous trading close/);
  assert.doesNotMatch(messages[1].text, /Sandur/);
  assert.match(messages[1].attachment.text, /Reliance Industries/);
  assert.match(messages[1].attachment.text, /500325\.pdf/);
  assert.ok(!messages[0].attachment);
});

test("media alone can trigger a holdings email with a separate attribution section", () => {
  const result = buildDigests({
    day, scheduledTime: when, catalog, holdings: [{ isin: held, quantity: 300 }],
    sourceResults: [{ exchange: "NSE" }, { exchange: "BSE" }], aliases: {},
    mediaFeeds: [{ publisher: "Mint", articles: [{
      publisher: "Mint", title: "Sandur Manganese rises after orders update", time: when - 600_000,
      link: "https://www.livemint.com/markets/news/example.html"
    }] }]
  });
  assert.equal(result.messages.length, 1);
  assert.match(result.messages[0].text, /Media reports/);
  assert.match(result.messages[0].text, /Mint · Day move unavailable\nSandur Manganese/);
  const enriched = result.render(new Map([[held, { exchange: "NSE", symbol: "SANDUMA", percent: 2.5 }]]));
  assert.match(enriched[0].text, /Mint · \+2\.50% NSE\nSandur Manganese/);
  assert.doesNotMatch(result.messages[0].text, /Official exchange disclosures/);
  assert.match(result.messages[0].text, /Unavailable: NSE, BSE/);
});

test("limits each digest to six labeled items and prioritizes directional developments", () => {
  const calls = Array.from({ length: 8 }, (_, index) =>
    event("NSE", "SANDUMA", "Earnings call session " + index, when - 60_000));
  const result = buildDigests({
    day, scheduledTime: when, catalog, holdings: [{ isin: held, quantity: 300 }],
    sourceResults: [{ exchange: "NSE", events: [
      ...calls, event("NSE", "SANDUMA", "Credit rating upgraded", when - 2 * 60_000),
      event("NSE", "SANDUMA", "Credit rating downgraded", when - 3 * 60_000)
    ] }]
  });
  const email = result.messages[0].text;
  assert.match(email, /Showing 6 of 10 matches/);
  assert.equal((email.match(/^\[(Positive|Negative|Mixed|Neutral)\]/gm) || []).length, 6);
  assert.match(email, /\[Positive\].*Credit rating/);
  assert.match(email, /\[Negative\].*Credit rating/);
});

test("outside highlights omit boilerplate and the attachment still links every match", () => {
  const result = buildDigests({ day, scheduledTime: when, catalog, holdings: [],
    sourceResults: [{ exchange: "NSE", events: [
      ...Array.from({ length: 7 }, (_, i) => ({
        ...event("NSE", "OTHER", "Intimation of receipt of credit rating. Attached below the mail " + i),
        link: "https://example.org/notice-" + i
      })),
      { ...event("NSE", "OTHER", "Intimation of receipt of a work order worth INR 170 crore"),
        link: "https://example.org/material" }
    ] }]
  });
  const [message] = result.messages;
  assert.match(message.text, /Showing 1 of 8 matches/);
  assert.match(message.text, /work order worth INR 170 crore/);
  assert.doesNotMatch(message.text, /attached below the mail|notice-0/i);
  assert.match(message.attachment.text, /notice-0/);
  assert.match(message.attachment.text, /notice-6/);
  assert.match(message.attachment.text, /original filing for details|Open the filing for details/);
});

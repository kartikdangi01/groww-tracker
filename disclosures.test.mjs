import test from "node:test";
import assert from "node:assert/strict";
import { disclosureContext, parseAnnouncements } from "./disclosures.mjs";

const nse = "https://nsearchives.nseindia.com/corporate/";
const bse = "https://www.bseindia.com/xml-data/corpfiling/AttachLive/";
const time = Date.parse("2026-12-29T12:00:00+05:30");
const alerts = [{ key: "NSE_SANDUMA", isin: "INE149K01016", time }];
const codes = { INE149K01016: "504918" };
const wrap = (...items) => "<rss><channel>" + items.join("") + "</channel></rss>";
function item(link, body, date, code = "") {
  return "<item><link>" + link + "</link><description>" + body + "</description><pubDate>"
    + date + "</pubDate><scripcode>" + code + "</scripcode></item>";
}

test("uses a material same-symbol filing posted before the trade", async () => {
  const nseXml = wrap(
    item(nse + "SANDUMA_29122026120500_Results.pdf", "Financial results", "29-Dec-2026 12:05:00"),
    item(nse + "SANDUMA_29122026114500_Window.pdf", "Intimation of Closure of Trading Window", "29-Dec-2026 11:45:00"),
    item(nse + "OTHER_29122026115500_Results.pdf", "Financial results", "29-Dec-2026 11:55:00"),
    item(nse + "SANDUMA_29122026113500_Order.pdf", "Receipt of work order", "29-Dec-2026 11:35:00")
  );
  const output = await disclosureContext(alerts, codes,
    async url => new Response(url.includes("nsearchives") ? nseXml : wrap()));
  assert.match(output[0], /Possible catalyst: Order or contract announcement/);
  assert.match(output[0], /11:35 IST/);
  assert.doesNotMatch(output[0], /Financial results/);
});

test("handles an NSE outage with BSE fallback and checks exact scrip code", async () => {
  const bseXml = wrap(
    item(bse + "unrelated.pdf", "Dividend", "29-Dec-2026 11:59:00", "500000"),
    item(bse + "valid.pdf", "Credit rating upgrade", "29-Dec-2026 11:01:00", "504918")
  );
  const msgs = await disclosureContext(alerts, codes, async url => url.includes("nsearchives")
    ? new Response(null, { status: 502 }) : new Response(bseXml));
  assert.match(msgs[0], /Credit rating update \(BSE/);
  assert.doesNotMatch(msgs[0], /unrelated/);
  assert.equal(parseAnnouncements(bseXml, "BSE", new Set(["504918"])).length, 1);
  const offline = await disclosureContext(alerts, codes, async () => { throw new Error("Network"); });
  assert.match(offline[0], /lookup unavailable/);
});


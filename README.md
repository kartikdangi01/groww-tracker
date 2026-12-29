# Groww portfolio alerts

Cloudflare Workers checks your current Groww holdings every 10 minutes during the regular market session, from 09:20 through 15:30 IST. The default alert is a move of at least 2.5% above or below the exchange's opening price. Email groups qualifying holdings together and sends a follow-up only when the move extends by at least another percentage point in the same direction since the last delivered alert. Change MOVE_PERCENT for the first alert and FOLLOW_UP_POINTS for repeat alerts. For example, +2.5% can trigger the first email and +3.5% can trigger a follow-up. Smaller moves can accumulate across checks. A pullback does not trigger a repeat in that direction. Alerts in the opposite direction use the normal first-alert threshold. The reference resets each trading day.

The Worker checks the last-trade timestamp before alerting. An NSE quote is preferred when the holding has no exchange specified. Missing or illiquid instruments may have no eligible quote. The logs show coverage counts. To resolve a symbol mismatch, map its ISIN to the correct Groww exchange symbol in SYMBOL_OVERRIDES, for example {"INE149K01016":"NSE_SANDUMA"}. Include exchange holidays in the list in worker.mjs when the exchange publishes the next calendar. The included dates cover the remaining regular sessions of 2026 and the published 2027 NSE calendar. Special sessions are outside this schedule.

## Review using company filings

This edition uses Groww, Cloudflare, and your existing SMTP mailbox. No additional brokerage account or data token is needed.

The included filings.json contains the September 2026 consolidated result for Sandur Manganese & Iron Ores, with both periods in INR lakh and a link to the company filing. Add a new record for each equity by ISIN and replace it when a newer consolidated result is published. Use consistent units across the two matching quarters, compare revenue from operations and consolidated net profit after tax, and include the issuer's or exchange's filing URL. Redeploy with npx wrangler deploy after changing the file. The worker reads these snapshots locally and does not retrieve new filings automatically.

- **Review the dip.** A price decline, growing revenue and positive net profit year over year, and a position under the review threshold.
- **Research adding.** The same conditions, plus a price at or below an optional entryCeiling (rupees per share) that you set after a valuation review. The package does not supply price targets.
- **Review trimming.** A price rise and a position at or above the 10% review threshold with complete quote coverage.
- **Review position.** A price rise while revenue or net profit fell year over year.
- **Price move only.** Filings are missing or over 150 days old and the position does not qualify for a concentration review.

Tune the threshold using POSITION_REVIEW_PERCENT. Price and allocation are recalculated by the cron. The earnings snapshot is manually maintained. No order placement is implemented.

## Connect accounts

1. Create or sign in to a Cloudflare Workers account. The Workers Free plan supports scheduled jobs and the SQLite storage used here.
2. In Groww's Trading APIs settings, choose **Generate TOTP token**. Use that token and its Base32 secret, separately from a standard API key/secret. Add them directly as Worker secrets in step 4. Groww's cURL and Python guides give different guidance on daily approval for TOTP. Confirm a successful run on the next trading day, and follow any approval prompt in Groww.
3. Use your existing SMTP mailbox. For Gmail, enable 2-Step Verification and create a Google app password if your account offers that option. Use the full Gmail address as SMTP_USER and enter the app password without its display spaces as SMTP_PASSWORD. The default is smtp.gmail.com:465 with implicit TLS and AUTH PLAIN. For another provider that supports those connection and authentication modes, update SMTP_HOST and SMTP_PORT in wrangler.jsonc. Email goes back to SMTP_USER by default. Set ALERT_TO only if it should go to a different address.
4. With Node.js installed, open a terminal in this folder and run:
   ~~~powershell
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put GROWW_TOTP_TOKEN
   npx wrangler secret put GROWW_TOTP_SECRET
   npx wrangler secret put SMTP_USER
   npx wrangler secret put SMTP_PASSWORD
   ~~~
   Enter the values at the interactive prompts. The deployed Worker is private, with no public route. Scheduled checks will fail visibly in the Worker logs until secrets are configured.
5. Run npx wrangler tail during a market check. A successful check logs the number of holdings found, the number quoted, the alert count, and any quote confirmation failures. Receiving a qualifying alert verifies end-to-end delivery. To verify Groww authentication independently, check for a successful run on a second trading day.

The only HTTP POST in the running monitor is Groww's fixed token renewal endpoint. The Groww client permits GET requests only to holdings, last-price, OHLC, individual quote, and historical candle endpoints. It does not expose order routes. The access token is cached in private Durable Object storage for the Indian calendar day and is renewed once if Groww rejects it. News feeds and private scheduled dispatch use HTTP GET. Set GROWW_ACCESS_TOKEN only if you intentionally want to override automatic renewal with a manually supplied token. Email is sent via SMTP using an encrypted connection. If the server accepts an email but the connection closes before the Worker receives the acknowledgment, a retry can produce a duplicate. SMTP does not offer an idempotency key. The project includes no credentials or portfolio holdings.

Run the local tests with node --test worker.test.mjs smtp.test.mjs analysis.test.mjs disclosures.test.mjs market-context.test.mjs daily-digest.test.mjs media-news.test.mjs news-tone.test.mjs digest-quotes.test.mjs groww-client.test.mjs. The tests exercise the scheduler and retry state with simulated Groww responses and an email transport stub, plus the SMTP protocol with a simulated TLS socket.

## References

- [Groww authentication and limits](https://groww.in/trade-api/docs/curl)
- [Groww holdings](https://groww.in/trade-api/docs/curl/portfolio)
- [Groww market quotes](https://groww.in/trade-api/docs/curl/live-data)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Google app passwords](https://support.google.com/accounts/answer/185833)
- [Cloudflare TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/)
- [NSE 2027 holiday circular](https://archives.nseindia.com/content/circulars/CMTR78111.pdf)

- [NSE corporate RSS feeds](https://www.nseindia.com/static/rss-feed)
- [BSE announcements RSS](https://www.bseindia.com/data/xml/announcements.xml)
- [Groww public instrument master](https://growwapi-assets.groww.in/instruments/instrument.csv)
- [The Economic Times personal-use RSS feeds](https://economictimes.indiatimes.com/rss.cms)
- [Mint personal-use RSS feeds](https://www.livemint.com/static/rss)

# Price Watcher

[![CI](https://github.com/robertandrewbaker20-lang/price-watcher/actions/workflows/ci.yml/badge.svg)](https://github.com/robertandrewbaker20-lang/price-watcher/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

I wanted to know when things I buy drop in price, without opening the product page myself.

Runs locally. There is no hosted demo. Playwright needs a process that can stay up, and the price history is a SQLite file. A serverless host stops the scrape at a time limit. It also has nowhere durable to keep that file.

## What I built

Price Watcher watches a product URL. It reads the page, stores each new price, and shows the history on a chart.

An alert fires when the price falls by 20 percent from the previous reading, or when it hits a target price you set. If you set a size and that size is out of stock, it does not alert. The same price does not add another history row, and it does not alert again.

Each card says how the current price compares with that item's own history: the 30-day low, the 90-day low, and the usual price (the median of the last 90 days). The words are things like "Lowest in 90 days", "About the usual price", and "Higher than usual". The same words go in the alert email. If the page lists a was, list, or strikethrough price, that price is stored. After 30 days of history, a was price the item never sold near is marked "Was-price looks inflated". With less history, the card says "Not enough history yet".

`npm run watch` repeats the check on a timer (every 6 hours unless you change it). It waits between requests to the same site, retries a network error with exponential backoff, and skips a pass when one is already running. After 3 failed reads in a row, the card says "This page is failing" and shows the last error.

Duluth Trading and Bambu Lab have their own scrapers. Any other product page is read from its JSON-LD and meta tags. If those find no price and you set `AI_EXTRACT_MODEL`, a local model reads the page text. The card then says "Read by AI". Leave the model unset and that step is skipped.

![Dashboard with a 90-day low, a failing page, and a price read by AI](docs/dashboard-deals.png)

![Dashboard after the price fell from $48 to $36](docs/dashboard-alert.png)

A short recording of that run is in [docs/check.gif](docs/check.gif). The empty list, the first price, and a narrow view are in `docs/dashboard-empty.png`, `docs/dashboard-first-price.png`, and `docs/dashboard-mobile.png`.

## How it works

```mermaid
flowchart TD
  add[Add a product URL] --> db[(SQLite)]
  watch[npm run watch every 6h] --> check[Check active products]
  manual[Check now] --> check
  check --> polite[One request per site, then the next]
  polite --> scrape[Playwright opens the page]
  scrape --> parse[JSON-LD, then meta tags, then the site scraper]
  parse --> priced{Price found?}
  priced -->|No, and a model is set| ai[Local model reads the page text]
  priced -->|Yes| deal[Compare with this item's history]
  ai --> deal
  deal --> changed{Reading changed?}
  changed -->|No| skip[Leave the history as it is]
  changed -->|Yes| save[Store one observation and which reader made it]
  save --> rule{20 percent drop or target, and the size is not known to be out}
  rule -->|Yes, and this price was not already sent| alert[Email includes the deal words]
  rule -->|No| db
  alert --> db
  db --> chart[Dashboard chart and deal words]
```

`npm run check` walks every active product once. `npm run watch` keeps doing that. One failed page is recorded on that product and the rest of the run continues. `--dry-run` records the alert and does not call Resend. That record counts for the price, so a later check does not email the same price again.

## Tech stack

- TypeScript
- Next.js and React
- Tailwind CSS
- SQLite through better-sqlite3 and Drizzle
- Playwright
- Zod, for the add-product form and environment values
- Recharts, for the price chart
- Resend, for email when you set a key

## Runs locally

You need Node 24. No environment variables are required. Copy `.env.example` to `.env.local` only when you want email or a login password.

```bash
npm ci
npx playwright install chromium
npm run dev
```

Open http://localhost:3000 and paste a product URL.

```bash
npm test
npm run lint
npm run typecheck
npm run build
npm run check -- --dry-run
```

GitHub Actions runs lint, typecheck, test, and build on Node 24.

`npm run check` only checks products you have already added.

Docker uses the Playwright image and listens on port 3000. The container starts the dashboard. It does not start the watcher.

```bash
docker build -t price-watcher .
docker run --rm -p 3000:3000 \
  -e PW_CHANNEL=chromium \
  -e DATA_DIR=/tmp/price-watcher-data \
  price-watcher
```

The SQLite file inside that container lives under `DATA_DIR`. It is gone when the container is removed, unless you mount a directory there. To check prices on a schedule, run `npm run watch` in another process with the same `DATA_DIR`.

### Mac mini at login

`npm run watch` stays running and checks on the interval. launchd can start it when you log in.

1. Copy `deploy/launchd/com.pricewatcher.watch.plist` to `~/Library/LaunchAgents/`.
2. Replace both `REPLACE_WITH_REPO_PATH` values with the absolute path of this repo.
3. Load it:

```bash
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.pricewatcher.watch.plist
```

Logs go to `/tmp/price-watcher.watch.log` and `/tmp/price-watcher.watch.err.log`. The dashboard is separate. Run `npm run start` or the Docker command above, and point both at the same `DATA_DIR` if you want them to share the SQLite file.

`launchctl bootout gui/$UID/com.pricewatcher.watch` stops it.

## Configuration

Copy [.env.example](.env.example) to `.env.local`.

| Variable | What it does |
| --- | --- |
| `RESEND_API_KEY` | Sends alert email when set. Leave it empty and the alert is only logged. |
| `ALERT_EMAIL` | Inbox for alerts. Required when `RESEND_API_KEY` is set. |
| `ALERT_FROM` | From address. The default is Resend's onboarding sender, and that sender only delivers to the Resend account address. |
| `ALERT_DRY_RUN` | Set to `1` to record the alert and skip Resend. |
| `APP_PASSWORD` | Optional password for the web UI. Leave it empty for no login. |
| `SESSION_SECRET` | Signs the login cookie when `APP_PASSWORD` is set. At least 16 characters. The cookie stores that signature and an expiry, not the password. It is httpOnly, SameSite lax, and Secure in production. |
| `DATA_DIR` | Directory for `price-watcher.db`. The default is `./data`. |
| `PW_CHANNEL` | `chromium` or `chrome`. Docker should use `chromium`. |
| `AI_EXTRACT_MODEL` | Turns on the backup reader. Leave it empty to skip that step. |
| `AI_EXTRACT_BASE_URL` | OpenAI-compatible base URL. The default is `http://localhost:11434/v1` (Ollama, no key). |
| `AI_EXTRACT_API_KEY` | Key for a hosted API. Ollama does not need one. |
| `SITE_INTERVAL_SECONDS` | Wait between requests to the same site. The default is 15. `0` turns the wait off. |
| `WATCH_EVERY` | Interval for `npm run watch` when you do not pass `--every`. The default is `6h`. |
| `CHECK_BACKOFF_MS` | First wait after a network error. Each retry doubles it. The default is 2000. |
| `CHECK_MAX_ATTEMPTS` | Tries per product, including the first. The default is 3. |

A bad email, an unknown `PW_CHANNEL`, a password without a long enough `SESSION_SECRET`, or an AI base URL without a model stops the check with an error before any page is opened.

## Tests

`npm test` needs no environment variables and does not use the network.

- Prices, titles, and stock parsed from fixture HTML, including a page that also shows a shipping price and a page that is out of stock.
- A stored price history alerts on a 20 percent drop or a target price, and stays quiet on a smaller drop or a rise.
- An out-of-stock preferred size does not alert. A repeated reading does not add a row or a second alert, and a failed send can be retried once.
- A correct password sets a signed cookie that the gate accepts. A wrong password, a tampered cookie, and an expired cookie do not.
- Deal words come from a stored price history with fixed dates. A was price is inflated only after 30 days, and only when no stored price came near it.
- A check spaces requests to one site, retries a network error with a doubling wait, and skips a second pass while the first is still running. The failing badge appears on the third straight failure.
- The AI reader is scored from saved pages and saved model replies. A non-positive price, a price more than 5 times the last one, or the wrong currency is stored as an error.

The tests do not launch a browser and do not call a model. The browser run is the one written up in [docs/check-run.txt](docs/check-run.txt).

`npm run eval:extract` prints how many of those saved replies the reader accepted. It does not call Ollama. To try a live read, run Ollama, pull a model (`ollama pull llama3.2`), set `AI_EXTRACT_MODEL=llama3.2` in `.env.local`, and run `npm run check`. The reader calls `http://localhost:11434/v1` and sends no key. Set `AI_EXTRACT_BASE_URL` and `AI_EXTRACT_API_KEY` only when you want a different OpenAI-compatible host.

## Results

`npm test` passes 60 tests with no environment variables and no network. `npm run eval:extract` scores 8/8 (100%) on the saved pages.

## What I learned

A scheduled check has to finish the list. If one page throws, that product gets an error and the next product still runs.

Re-running a check used to append the same price and could alert on every run while a target stayed hit. The check now compares the new reading with the latest stored one. It writes a row only when the price, stock, size, error, or was-price changed. It sends an alert once per price, and retries that send only when the previous attempt failed.

The first dollar amount on a page is often shipping or a related item. The parser uses JSON-LD and the product meta tags before that. A bare `$12` with no cents is ignored.

Headless Chromium can open a public page and still have nothing to store. books.toscrape.com loaded, and the title came back, but the price is in pounds and the page has no product JSON-LD. The screenshots use a local product page on this machine so the history and the alert are real. See [docs/check-run.txt](docs/check-run.txt).

Duluth Trading often blocks a bare browser. That scraper uses the store's product API and rejects a weak name match. I left that matcher as it was.

Returning to a price you were already emailed about does not send a second email. A drop that happens while the preferred size is out of stock is not replayed later as a percentage drop, because the stored price has already moved. A later reading can still alert if it hits the target.

## Decisions

- The page parser takes the price from JSON-LD, then from product meta tags, and only then from a dollar amount with cents in the text. A bare `$12` is ignored, so a shipping line does not become the product price.
- A check writes a history row when the price, stock, size, error, or was-price changed. It sends one alert per price. A failed send is retried. Coming back to a price that already alerted does not send again.
- A 20 percent drop or a target price fires the alert. If you set a size and that size is out of stock, the alert does not fire.
- The deal words use only that item's stored prices. The usual price is the median of the last 90 days. "Lowest in 90 days" needs 90 days of history and a higher price in that window. A flat price says "About the usual price". A was price is "Was-price looks inflated" only after 30 days, and only when every stored price is more than 5 percent under it.
- The watcher is one long-running process, `npm run watch`, started by launchd on the Mac mini. A lock file stops a second pass from overlapping the first. Requests to one site are at least `SITE_INTERVAL_SECONDS` apart. A network error waits, then waits twice as long, and then gives up. Docker still only serves the dashboard.
- The AI reader runs only when the other parsers return no price and `AI_EXTRACT_MODEL` is set. The free default is Ollama on localhost with no key. The model must return JSON. A price that is not positive, more than 5 times the last stored price, or in another currency is saved as an error, not as a price. The fixture eval never calls a model.

## Built with AI

Built with AI coding tools (Cursor cloud agents), reviewed by Robert. The alert rules, the scrapers, and the tests were checked against the local run. The optional price reader is a separate switch. It stays off unless `AI_EXTRACT_MODEL` is set, and the tests use saved replies instead of a live model.

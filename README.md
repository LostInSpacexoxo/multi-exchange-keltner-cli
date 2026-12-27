# multi-exchange-keltner-cli

Compare hourly BTC Keltner channels on ten venues from the terminal or a typed ESM application. Scanning and planning require no credentials.

**Hyperliquid disclosure** — On a signed order or cancellation, the SDK may set referral code `SIEBLY`. It can attempt builder approval in the background when given a main wallet. An approved builder can charge **up to 0.1%**. Use an API wallet and review approvals before live use. Hyperliquid trades here are perpetual contracts and can open or increase a leveraged position.

This project uses the Siebly SDKs because they are easy to use: their TypeScript clients provide typed public candles, handle exchange-specific authentication and request signing, and serialize orders. The clients retain their native broker headers, client ID prefixes, tags and referral behavior.

## Install from GitHub

This package is not yet published to npm. Install it from GitHub with Node.js 24.14 or newer:

```sh
git clone https://github.com/LostInSpacexoxo/multi-exchange-keltner-cli.git
cd multi-exchange-keltner-cli
npm ci
```

`npm ci` installs the dependencies and builds the CLI through `prepare`. To use the installed executable, run `npm link` in the checkout. You can also install directly with:

```sh
npm install -g github:LostInSpacexoxo/multi-exchange-keltner-cli
```

## Quick start

Run these commands from the checkout. For an installed package, replace `node dist/cli.js` with `multi-exchange-keltner-cli`.

```sh
node dist/cli.js venues
node dist/cli.js scan
node dist/cli.js channels --venue kraken
node dist/cli.js consensus --json
```

All commands print a table by default and accept `--json`. Scan, channels and consensus accept an optional `--venue`. Scan and channels share full JSON rows. Scan highlights breakouts and volatility in the table, while channels shows band prices. A failed venue has an error row and no vote. Consensus includes failure details. Commands exit nonzero on invalid input, order errors or a scan with no successes.

### Example output

Actual output from 27 December 2026. Market data changes, so later runs will differ.

```sh
node dist/cli.js consensus --json
```

```json
{"venues":10,"above":0,"below":0,"inside":10,"squeeze":0,"normal":10,"expansion":0,"direction":"inside","errors":[]}
```

| Venue | SDK | Market |
| --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) ([GitHub](https://github.com/sieblyio/gateio-api)) | BTC_USDT spot |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) ([GitHub](https://github.com/sieblyio/kucoin-api)) | BTC-USDT spot |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) ([GitHub](https://github.com/sieblyio/coinbase-api)) | BTC-USD Advanced Trade |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) ([GitHub](https://github.com/sieblyio/hyperliquid-api)) | BTC perpetual |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) ([GitHub](https://github.com/sieblyio/kraken-api)) | XBTUSD spot |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) ([GitHub](https://github.com/sieblyio/htx-api)) | btcusdt spot |
| binance | [binance](https://www.npmjs.com/package/binance) ([GitHub](https://github.com/sieblyio/binance)) | BTCUSDT spot |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) ([GitHub](https://github.com/sieblyio/bybit-api)) | BTCUSDT spot |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) ([GitHub](https://github.com/sieblyio/okx-api)) | BTC-USDT spot |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) ([GitHub](https://github.com/sieblyio/bitget-api)) | BTCUSDT spot |

## Reading a signal

Each scan takes a single UTC cutoff and requires the last 100 consecutive closed one-hour candles. Timestamps are opening times in Unix milliseconds. Volume is in BTC. Keep the system clock synchronized. Price differences between spot, perpetual, USD and USDT markets can affect comparisons.

- The midline is a 20-close EMA. True range includes the previous close, with high minus low for the first bar. A 14-bar Wilder average gives ATR. Both smoothers start with arithmetic means.
- Bands are the EMA plus and minus two ATRs. Position is `(close - lower) / (upper - lower)`. A flat channel reports 0.5. A close strictly above or below the band is a breakout, even if the previous close was already outside.
- Bandwidth is `(upper - lower) / mid`. Below 90% of the mean of the preceding 20 bandwidths indicates squeeze. Above 110% indicates expansion. The remainder is normal.
- Each successful venue contributes one vote. A strict majority determines above, below or inside. Otherwise the direction is mixed. Review the vote count before interpreting a partial scan.

## Guarded limit orders

```sh
node dist/cli.js plan-order --venue binance --usd 25 --json
node dist/cli.js place-order --id <plan-id>
node dist/cli.js cancel-owned --id <plan-id>
```

Replace angle-bracket placeholders with the local plan UUID. The last command previews cancellation of an existing journaled open order. Neither preview sends a signed request.

1. Planning fetches a fresh signal for the selected venue. A close above the upper band selects buy, below the lower band selects sell, and inside rejects the plan. Consensus never triggers orders.
2. The limit price rounds the close down for buys and up for sells to whole quote units. Size rounds down to 0.00001 BTC lots. The budget accepts up to five decimal places. Check the venue's current minimum sizes, balances and permissions. A marketable limit can fill immediately.
3. Review the exact price, size, side and notional. A plan expires after five minutes or at the next UTC hour, whichever comes first. The live form of `place-order` additionally requires **both** `--live` and `--confirm PLACE-<plan-id>`. Reusing a submitted plan is blocked. Live requests use real accounts. The disclosure goes to stderr.
4. Cancellation only accepts the local ID of a journaled open order and checks the account fingerprint. Live cancellation requires `--live` and `--confirm CANCEL-<plan-id>`. There is no bulk cancellation.

The SQLite journal at `~/.multi-exchange-keltner-cli/orders.sqlite` reserves each submission under a write lock. Limits across all venues sharing the journal are **$100 per order, $250 per rolling hour, $500 per rolling 24 hours and three open or reserved orders**. These limits apply to price times size, excluding fees, treating one USDT as one USD. They cannot cover other applications, other journals, existing positions or currency movements.

Cancelled and filled orders still count toward rolling totals. A crash, rejection or ambiguous response can leave a reservation. When a live cancellation fails or is only acknowledged, the CLI checks the same order for a terminal state, including a late fill. An unconfirmed result keeps the slot occupied. There is no background reconciliation. Stop and check the account and journal before any retry. Protect and retain the journal, which is the authority for ownership and caps.

### Credentials

Only live operations read account credentials. Set environment variables in the invoking process. Never pass credentials as flags. Use trading-only access with withdrawals disabled and keep SDK HTTP tracing off.

- For spot, uppercase the venue name and append `_API_KEY` and `_API_SECRET`, for example `KRAKEN_API_KEY` and `KRAKEN_API_SECRET`. Coinbase uses a CDP key name and its private signing key.
- KuCoin, OKX and Bitget also need `KUCOIN_PASSPHRASE`, `OKX_PASSPHRASE` or `BITGET_PASSPHRASE`, respectively. HTX also needs `HTX_ACCOUNT_ID`.
- Hyperliquid uses `HYPERLIQUID_PRIVATE_KEY` and `HYPERLIQUID_ACCOUNT_ADDRESS`. The latter identifies the trading account.

## ESM library

```ts
import { candles, channel, consensus, scan, type Venue } from "multi-exchange-keltner-cli";

const selected: Venue[] = ["kraken", "coinbase"];
const rows = await scan(selected);
console.table(rows);
console.log(consensus(rows.filter(row => row.ok)));
const bars = await candles("kraken");
console.log(channel(bars, { ema: 20, atr: 14, multiplier: 2, lookback: 20 }));
```

The root also exports `venues`, `markets`, `disclosure`, `planOrder(venue, usdString)`, `placeOrder(id, options?)` and `cancelOwned(id, options?)`. The same journal, expiry and confirmation rules apply to library callers. Omitting options previews the action. The live options are `{ live: true, confirm: string }` with the action-specific phrase above.

## Development

Run `npm run typecheck`, `npm run build`, `npm run lint` and `npm test`. Offline tests block sockets and intercept the real SDKs below signing. `npm run verify:package` requires tar and npm registry access. It checks the archive for unexpected files, common secrets and local paths, installs it in a temporary directory, and checks the executable, ESM exports and strict TypeScript declarations.

`npm run test:live` refuses to run unless `RUN_LIVE_TESTS=1`. When explicitly enabled it contacts ten public exchange APIs without keys and prints PASS or FAIL per venue. Any failure sets a nonzero exit status. It never submits orders.

MIT licensed.

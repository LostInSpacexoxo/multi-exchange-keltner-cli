import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as Htx } from "@siebly/htx-api";
import { MainClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 as Bitget } from "bitget-api";
import {
  channel,
  validateCandle,
  type Candle,
  type Channel,
} from "./channel.js";

export const markets = Object.freeze({
  gateio: "BTC_USDT",
  kucoin: "BTC-USDT",
  coinbase: "BTC-USD",
  hyperliquid: "BTC",
  kraken: "XBTUSD",
  htx: "btcusdt",
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  okx: "BTC-USDT",
  bitget: "BTCUSDT",
});
export type Venue = keyof typeof markets;
export const venues = Object.freeze(Object.keys(markets) as Venue[]);
export const HOUR = 3600000;
export const network = { timeout: 12000, maxRedirects: 0 };
const history = 100;
const limit = history + 2;

type Row = readonly unknown[];
// Common wire order is milliseconds, open, high, low, close, base volume.
async function request(venue: Venue, end: number): Promise<Row[]> {
  const symbol = markets[venue],
    start = end - limit * HOUR;
  switch (venue) {
    case "gateio": {
      const rows = await new Gate({}, network).getSpotCandles({
        currency_pair: symbol,
        interval: "1h",
        limit,
      });
      return rows
        .filter((r) => String(r[7]) === "true")
        .map(([t, , c, h, l, o, v]) => [Number(t) * 1000, o, h, l, c, v]);
    }
    case "kucoin": {
      const { data } = await new Kucoin({}, network).getKlines({
        symbol,
        type: "1hour",
        startAt: start / 1000,
        endAt: end / 1000,
      });
      return data.map(([t, o, c, h, l, v]) => [
        Number(t) * 1000,
        o,
        h,
        l,
        c,
        v,
      ]);
    }
    case "coinbase": {
      const { candles } = await new Coinbase(
        {},
        network,
      ).getPublicProductCandles({
        product_id: symbol,
        start: String(start / 1000),
        end: String(end / 1000),
        granularity: "ONE_HOUR",
        limit,
      });
      return candles.map((c) => [
        Number(c.start) * 1000,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
      ]);
    }
    case "hyperliquid": {
      const rows = await new Hyperliquid({}, network).getCandles({
        coin: symbol,
        interval: "1h",
        startTime: start,
        endTime: end - 1,
      });
      return rows.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]);
    }
    case "kraken": {
      const { result } = await new Kraken({}, network).getCandles({
        pair: symbol,
        interval: 60,
        since: start / 1000,
      });
      const rows = Object.values(result).find((r) => typeof r !== "number");
      if (!rows) throw new Error("Missing OHLC");
      return rows.map(([t, o, h, l, c, , v]) => [t * 1000, o, h, l, c, v]);
    }
    case "htx": {
      const { data } = await new Htx({}, network).getKlines({
        symbol,
        period: "60min",
        size: limit,
      });
      return data.map((c) => [
        c.id * 1000,
        c.open,
        c.high,
        c.low,
        c.close,
        c.amount,
      ]);
    }
    case "binance":
      return new Binance({}, network).getKlines({
        symbol,
        interval: "1h",
        limit,
      });
    case "bybit": {
      const response = await new Bybit({}, network).getKline({
        symbol,
        category: "spot",
        interval: "60",
        limit,
      });
      if (response.retCode !== 0) throw new Error("Kline error");
      return response.result.list;
    }
    case "okx": {
      const rows = await new Okx({}, network).getCandles({
        instId: symbol,
        bar: "1H",
        limit: String(limit),
      });
      return rows.filter((row) => row[8] === "1");
    }
    case "bitget":
      return (
        await new Bitget({}, network).getSpotCandles({
          symbol,
          granularity: "1h",
          limit: String(limit),
        })
      ).data;
  }
}

function numeric(field: unknown): number {
  if (
    typeof field === "number" ||
    (typeof field === "string" && /^\d+(\.\d+)?([Ee][+-]?\d+)?$/.test(field))
  )
    return Number(field);
  throw new Error("Invalid candle value");
}

export async function candles(
  venue: Venue,
  now = Date.now(),
): Promise<Candle[]> {
  const end = Math.floor(now / HOUR) * HOUR;
  let rows: Row[];
  try {
    rows = await request(venue, end);
  } catch {
    throw new Error("Public candle request failed");
  }
  const byTime = new Map<number, Candle>();
  for (const [t, o, h, l, c, v] of rows) {
    const time = numeric(t);
    if (time >= end || time < end - history * HOUR) continue;
    const bar = {
      time,
      open: numeric(o),
      high: numeric(h),
      low: numeric(l),
      close: numeric(c),
      volume: numeric(v),
    };
    validateCandle(bar);
    if (time % HOUR !== 0) throw new Error("Misaligned candle");
    byTime.set(time, bar);
  }
  if (byTime.size !== history)
    throw new Error("Incomplete or stale hourly history");
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
export type ScanRow = { venue: Venue; symbol: string } & (
  ({ ok: true } & Channel) | { ok: false; error: string }
);
export async function scan(
  selected: readonly Venue[] = venues,
  now = Date.now(),
): Promise<ScanRow[]> {
  return Promise.all(
    [...new Set(selected)].map(async (venue): Promise<ScanRow> => {
      const market = { venue, symbol: markets[venue] };
      try {
        return { ...market, ok: true, ...channel(await candles(venue, now)) };
      } catch (error) {
        return {
          ...market,
          ok: false,
          error: error instanceof Error ? error.message : "Scan failed",
        };
      }
    }),
  );
}

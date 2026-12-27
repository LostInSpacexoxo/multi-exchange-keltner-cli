import { test } from "node:test";
import assert from "node:assert/strict";
import {
  candles,
  HOUR,
  markets,
  scan,
  venues,
  type Venue,
} from "../src/markets.js";
import { intercept, metadata } from "./transport.js";

const end = 480000 * HOUR;
function fixture(venue: Venue) {
  const rows = Array.from({ length: 101 }, (_, i) => {
    const t = end - i * HOUR,
      s = t / 1000,
      o = 100,
      h = 125,
      l = 90,
      c = i === 1 ? 110 : 102,
      v = 5;
    switch (venue) {
      case "gateio":
        return [s, 550, c, h, l, o, v, true].map(String);
      case "kucoin":
        return [s, o, c, h, l, v, 550].map(String);
      case "coinbase":
        return {
          start: String(s),
          open: o,
          high: h,
          low: l,
          close: c,
          volume: v,
        };
      case "hyperliquid":
        return { t, o, h, l, c, v, T: t + HOUR - 1 };
      case "kraken":
        return [s, o, h, l, c, 101, v, 99];
      case "htx":
        return {
          id: s,
          open: o,
          high: h,
          low: l,
          close: c,
          amount: v,
          vol: 550,
        };
      default:
        return [t, o, h, l, c, v, 550, 550, 1].map(String);
    }
  });
  switch (venue) {
    case "coinbase":
      return { candles: rows };
    case "kucoin":
      return { code: "200000", data: rows };
    case "bybit":
      return { retCode: 0, result: { list: rows } };
    case "okx":
      return { code: "0", msg: "", data: rows };
    case "bitget":
      return { code: "00000", data: rows };
    case "kraken":
      return { error: [], result: { last: end / 1000, XXBTZUSD: rows } };
    case "htx":
      return { status: "ok", data: rows };
    default:
      return rows;
  }
}
for (const venue of venues)
  test(venue + " keyless closed candles", async () => {
    let request = "";
    intercept((req) => {
      assert.doesNotMatch(
        Object.keys(req.headers).join(","),
        /authorization|signature|api[-_]?key|access-key/i,
      );
      request = [req.url, JSON.stringify(req.params), req.data].join(" ");
      assert.doesNotMatch(request, /signature|accesskeyid/i);
      return (
        (venue === "hyperliquid"
          ? metadata(JSON.parse(req.data).type)
          : undefined) ?? fixture(venue)
      );
    });
    const bars = await candles(venue, end + 300);
    assert.match(request, /candle|kline|OHLC/i);
    assert.ok(request.includes(markets[venue]));
    assert.equal(bars.length, 100);
    assert.deepEqual(bars.at(-1), {
      time: end - HOUR,
      open: 100,
      high: 125,
      low: 90,
      close: 110,
      volume: 5,
    });
  });
test("isolates failures, rejects incomplete history and deduplicates venues", async () => {
  intercept(() => fixture("binance"));
  const rows = await scan(["binance", "okx", "binance"], end);
  assert.deepEqual(
    rows.map((r) => r.ok),
    [true, false],
  );
  await assert.rejects(candles("binance", end + 2 * HOUR), /stale/);
});
test("venue flags override elapsed wall time and malformed OHLC fails closed", async () => {
  const gate = fixture("gateio");
  assert.ok(Array.isArray(gate));
  const latest = gate[1];
  assert.ok(Array.isArray(latest));
  latest[7] = "false";
  intercept(() => gate);
  await assert.rejects(candles("gateio", end), /Incomplete/);
  latest[7] = "true";
  latest[3] = "5";
  await assert.rejects(candles("gateio", end), /Invalid/);
});

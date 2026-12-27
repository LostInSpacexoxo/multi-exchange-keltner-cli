import { test } from "node:test";
import assert from "node:assert/strict";
import { channel, consensus, type Candle } from "../src/channel.js";

function candle(close: number, time: number): Candle {
  return {
    time,
    open: close,
    close,
    high: close + 1,
    low: close - 1,
    volume: 0,
  };
}
const settings = { ema: 2, atr: 2, multiplier: 0.5, lookback: 1 };

test("EMA, gap-aware Wilder ATR, unclamped position and strict breakout", () => {
  const result = channel([10, 10, 16].map(candle), settings);
  assert.equal(result.mid, 14);
  assert.equal(result.atr, 4.5);
  assert.equal(result.upper, 16.25);
  assert.equal(result.lower, 11.75);
  assert.equal(result.position, (16 - 11.75) / 4.5);
  assert.equal(result.state, "expansion");
  assert.equal(result.breakout, "inside");
  const up = channel([10, 10, 16].map(candle), {
    ...settings,
    multiplier: 0.25,
  });
  assert.ok(up.position > 1);
  assert.equal(up.breakout, "above");
  const down = channel([16, 16, 10].map(candle), {
    ...settings,
    multiplier: 0.25,
  });
  assert.equal(down.breakout, "below");
  assert.equal(consensus([up, down, result]).direction, "mixed");
  assert.equal(consensus([down, down, result]).direction, "below");
});
test("squeeze, neutral zero range, insufficient history and bad inputs", () => {
  assert.equal(
    channel([10, 20, 20, 20].map(candle), settings).state,
    "squeeze",
  );
  const flat = [10, 10, 10]
    .map(candle)
    .map((c) => ({ ...c, high: 10, low: 10 }));
  assert.equal(channel(flat, settings).position, 0.5);
  assert.equal(channel(flat, settings).breakout, "inside");
  assert.throws(() => channel(flat));
  assert.throws(() => channel(flat, { ...settings, atr: 0 }));
  assert.throws(() => channel(flat.reverse(), settings));
  assert.throws(() => channel([10, 10, NaN].map(candle), settings));
});

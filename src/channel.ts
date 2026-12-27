export interface Candle {
  /** Opening time in Unix milliseconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Base asset units */
  volume: number;
}
export interface Settings {
  ema: number;
  atr: number;
  multiplier: number;
  lookback: number;
}
export interface Channel {
  time: number;
  close: number;
  mid: number;
  atr: number;
  upper: number;
  lower: number;
  position: number;
  bandwidth: number;
  baseline: number;
  state: "squeeze" | "expansion" | "normal";
  breakout: "above" | "below" | "inside";
}

export function validateCandle(c: Candle, previous = -1) {
  if (
    !Number.isSafeInteger(c.time) ||
    c.time <= previous ||
    ![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
    c.low <= 0 ||
    c.volume < 0 ||
    c.high < Math.max(c.open, c.close) ||
    c.low > Math.min(c.open, c.close)
  )
    throw new Error("Invalid or unordered candle");
}

const mean = (values: number[]) =>
  values.reduce((sum, n) => sum + n, 0) / values.length;

/** Latest channel on an ascending series of closed candles. Bandwidth is a fraction of EMA. */
export function channel(
  candles: readonly Candle[],
  options: Partial<Settings> = {},
): Channel {
  const { ema = 20, atr = 14, multiplier = 2, lookback = 20 } = options;
  if (
    ![ema, atr, lookback].every((n) => Number.isSafeInteger(n) && n > 0) ||
    !Number.isFinite(multiplier) ||
    multiplier <= 0
  )
    throw new Error("Invalid channel settings");
  if (candles.length < Math.max(ema, atr) + lookback)
    throw new Error("Insufficient history");
  let mid = 0,
    range = 0;
  const widths: number[] = [];
  for (const [i, c] of candles.entries()) {
    const prev = candles[i - 1];
    validateCandle(c, prev?.time);
    const last = prev?.close ?? c.open;
    const tr = Math.max(c.high, last) - Math.min(c.low, last);
    // Cumulative means seed the two smoothers independently.
    mid += (c.close - mid) * (i < ema ? 1 / (i + 1) : 2 / (ema + 1));
    range += (tr - range) / Math.min(i + 1, atr);
    if (i + 1 >= Math.max(ema, atr))
      widths.push((2 * multiplier * range) / mid);
  }
  const { close, time } = candles.at(-1)!;
  const upper = mid + multiplier * range,
    lower = mid - multiplier * range;
  const bandwidth = widths.pop()!,
    baseline = mean(widths.slice(-lookback));
  const position = upper === lower ? 0.5 : (close - lower) / (upper - lower);
  if (![upper, lower, position, bandwidth, baseline].every(Number.isFinite))
    throw new Error("Invalid channel");
  return {
    time,
    close,
    mid,
    atr: range,
    upper,
    lower,
    position,
    bandwidth,
    baseline,
    state:
      bandwidth < baseline * 0.9
        ? "squeeze"
        : bandwidth > baseline * 1.1
          ? "expansion"
          : "normal",
    breakout: close > upper ? "above" : close < lower ? "below" : "inside",
  };
}

export function consensus(rows: readonly Channel[]) {
  const counts = {
    above: 0,
    below: 0,
    inside: 0,
    squeeze: 0,
    normal: 0,
    expansion: 0,
  };
  for (const row of rows) {
    counts[row.breakout]++;
    counts[row.state]++;
  }
  const direction =
    (["above", "below", "inside"] as const).find(
      (k) => counts[k] > rows.length / 2,
    ) ?? "mixed";
  return { venues: rows.length, ...counts, direction };
}

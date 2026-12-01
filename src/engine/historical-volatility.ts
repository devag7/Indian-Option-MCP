/**
 * @module engine/historical-volatility
 * @description Realised (historical) volatility estimators on daily bars.
 * All results are annualised decimals (0.15 = 15 %) using 252 sessions/year.
 */

export interface OhlcBar {
  open: number;
  high: number;
  low: number;
  close: number;
  /** Set when sessions are missing before this bar; its return is skipped. */
  gapBefore?: boolean;
}

const TRADING_DAYS = 252;

/**
 * Close-to-close volatility over the last `window` one-day returns. Returns
 * across a data gap (`gapBefore`) are skipped, since a multi-day move would
 * inflate the estimate; null if fewer than `window` clean returns exist.
 */
export function closeToCloseVol(bars: readonly OhlcBar[], window: number): number | null {
  if (window < 2) return null;
  const rets: number[] = [];
  for (let i = bars.length - 1; i >= 1 && rets.length < window; i--) {
    const cur = bars[i]!;
    if (cur.gapBefore) continue;
    const prev = bars[i - 1]!.close;
    if (prev <= 0 || cur.close <= 0) return null;
    rets.push(Math.log(cur.close / prev));
  }
  if (rets.length < window) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance * TRADING_DAYS);
}

/** Parkinson (high–low range) volatility over the last `window` bars. */
export function parkinsonVol(bars: readonly OhlcBar[], window: number): number | null {
  if (window < 1 || bars.length < window) return null;
  const slice = bars.slice(-window);
  let sum = 0;
  for (const b of slice) {
    if (b.high <= 0 || b.low <= 0 || b.high < b.low) return null;
    sum += Math.log(b.high / b.low) ** 2;
  }
  return Math.sqrt((sum / (4 * Math.LN2 * slice.length)) * TRADING_DAYS);
}

/** Where `value` sits within `series` (0 = lowest, 100 = highest). */
export function percentileRank(series: readonly number[], value: number): number | null {
  if (!series.length) return null;
  const below = series.filter((v) => v < value).length;
  const equal = series.filter((v) => v === value).length;
  return ((below + equal / 2) / series.length) * 100;
}

/** Rolling close-to-close vol series (one value per bar once `window` is filled). */
export function rollingVol(bars: readonly OhlcBar[], window: number): number[] {
  const out: number[] = [];
  for (let end = window + 1; end <= bars.length; end++) {
    if (bars[end - 1]!.gapBefore) continue;
    const v = closeToCloseVol(bars.slice(0, end), window);
    if (v !== null) out.push(v);
  }
  return out;
}

/** Plain-language reading of implied vs realised volatility. */
export function interpretIvHv(iv: number, hv: number): string {
  const ratio = iv / hv;
  if (ratio >= 1.3) return `Options look expensive: IV is ${ratio.toFixed(2)}× realised volatility. Premium-selling strategies have an edge if moves stay near recent norms.`;
  if (ratio >= 1.05) return `IV is modestly above realised volatility (${ratio.toFixed(2)}×) — the usual volatility risk premium.`;
  if (ratio >= 0.85) return `IV is roughly in line with realised volatility (${ratio.toFixed(2)}×) — options are fairly priced.`;
  return `Options look cheap: IV is only ${ratio.toFixed(2)}× realised volatility. Long-premium strategies (straddles, debit spreads) are relatively favourable.`;
}

/**
 * @module engine/forward
 * Options-implied forward from put-call parity, and IVs solved against it.
 *
 * NSE quotes option IV against the spot index. Index options price off the
 * forward (spot plus carry, minus dividends), so against spot the call IV
 * reads too high and the put IV too low at the same strike (about 3 points
 * apart on NIFTY weeklies). Solving every option against the parity-implied
 * underlying S* = C − P + K·e^(−rT) makes calls and puts agree.
 *
 * Weekly expiries have no future of the same date, so this is the forward
 * the options themselves imply, not a futures quote.
 */

import { calculateIV } from './implied-volatility.js';
import { yearsUntil } from './position.js';
import type { OptionChainData, OptionData } from '../data/providers/base.provider.js';

export interface ParityQuote {
  strike: number;
  /** Call price, 0 when missing. */
  ce: number;
  /** Put price, 0 when missing. */
  pe: number;
}

/**
 * Parity-implied underlying (forward discounted to today): median of
 * C − P + K·e^(−rT) over the (up to) five priced strikes nearest `underlying`.
 * Null when fewer than two strikes have both prices, or the result is more
 * than 5 % from `underlying` (bad data).
 */
export function parityImpliedUnderlying(
  quotes: readonly ParityQuote[],
  underlying: number,
  t: number,
  r: number,
): number | null {
  if (underlying <= 0 || t <= 0) return null;
  const disc = Math.exp(-r * t);
  const est = quotes
    .filter((q) => q.ce > 0 && q.pe > 0)
    .sort((a, b) => Math.abs(a.strike - underlying) - Math.abs(b.strike - underlying))
    .slice(0, 5)
    .map((q) => q.ce - q.pe + q.strike * disc)
    .sort((a, b) => a - b);
  if (est.length < 2) return null;
  const median = est[Math.floor(est.length / 2)]!;
  return Math.abs(median / underlying - 1) < 0.05 ? median : null;
}

/** Bid/ask mid when both sides are quoted and the spread is under 25 % of it; else the last price. */
export function legMarkPrice(o: Pick<OptionData, 'bidPrice' | 'askPrice' | 'lastPrice'>): number {
  if (o.bidPrice > 0 && o.askPrice >= o.bidPrice) {
    const mid = (o.bidPrice + o.askPrice) / 2;
    if ((o.askPrice - o.bidPrice) / mid <= 0.25) return mid;
  }
  return o.lastPrice > 0 ? o.lastPrice : 0;
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * When the chain's prices were taken, in ms. Reads ISO times and NSE's
 * "03-Dec-2026 12:13:38" (IST); falls back to `fallbackMs`.
 */
export function chainAsOfMs(timestamp: string | undefined, fallbackMs: number): number {
  if (!timestamp) return fallbackMs;
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(timestamp.trim());
  if (m) {
    const mon = MONTHS[m[2]!.toLowerCase()];
    if (mon) {
      const iso = `${m[3]}-${mon}-${m[1]!.padStart(2, '0')}T${(m[4] ?? '15').padStart(2, '0')}:${m[5] ?? '30'}:${m[6] ?? '00'}+05:30`;
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) return ms;
    }
  }
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

/**
 * Re-solve every option's IV against the parity-implied underlying and record
 * the forward on the chain. End-of-day chains are already solved this way and
 * are returned unchanged. When parity cannot be measured the IVs are solved
 * against spot instead, so one chain never mixes the two bases.
 */
export function applyForwardIV(chain: OptionChainData, r: number, nowMs = Date.now()): OptionChainData {
  if (chain.source === 'eod' || !chain.rows.length || chain.underlyingValue <= 0) return chain;
  const t = yearsUntil(chain.expiryDate, chainAsOfMs(chain.timestamp, nowMs));
  const quotes = chain.rows.map((row) => ({
    strike: row.strikePrice,
    ce: row.CE ? legMarkPrice(row.CE) : 0,
    pe: row.PE ? legMarkPrice(row.PE) : 0,
  }));
  const implied = parityImpliedUnderlying(quotes, chain.underlyingValue, t, r);
  const base = implied ?? chain.underlyingValue;
  const solve = (o: OptionData | undefined) => {
    if (!o) return;
    const price = legMarkPrice(o);
    const iv = price > 0 ? calculateIV(price, base, o.strikePrice, t, r, o.optionType) : null;
    o.impliedVolatility = iv && iv > 0.005 && iv < 5 ? Number((iv * 100).toFixed(2)) : 0;
  };
  for (const row of chain.rows) {
    solve(row.CE);
    solve(row.PE);
  }
  chain.ivUnderlying = base;
  chain.forward = base * Math.exp(r * t);
  chain.ivBasis = implied ? 'forward' : 'spot';
  return chain;
}

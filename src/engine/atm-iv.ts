/**
 * @module engine/atm-iv
 * At-the-money implied volatility, measured the same way for history (NSE
 * bhavcopies) and for today (live chain), so IV rank compares like with like.
 *
 * Method:
 *  - expiry: the nearest one at least MIN_DAYS calendar days away (expiry-week
 *    contracts swing wildly in IV and would distort the range);
 *  - spot: the put-call-parity level of the five strikes nearest the
 *    underlying (option prices and the underlying close are not in sync);
 *  - IV: mean of the call and put IV at the strike nearest that level.
 */

import { calculateIV } from './implied-volatility.js';
import type { FoBhavcopy } from '../data/providers/nse-archives.js';
import { RISK_FREE_RATE, legPrice, yearsToExpiry } from '../data/providers/eod-option-chain.js';

export const MIN_DAYS = 7;

export interface StrikeQuote {
  strike: number;
  ce: number; // option price, 0 when missing
  pe: number;
}

export interface AtmIv {
  /** Annualised IV in percent. */
  iv: number;
  expiry: string;
  strike: number;
}

/** Pick the expiry the method uses: nearest with >= MIN_DAYS to go, else the last available. */
export function pickExpiry(expiries: readonly string[], sessionDate: string): string | undefined {
  const sorted = [...expiries].filter((e) => e >= sessionDate).sort();
  const minDate = new Date(Date.parse(`${sessionDate}T00:00:00Z`) + MIN_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return sorted.find((e) => e >= minDate) ?? sorted[sorted.length - 1];
}

/** ATM IV (decimal) and the strike used, or null when it cannot be solved. */
export function atmIvFromQuotes(
  quotes: readonly StrikeQuote[],
  underlying: number,
  t: number,
): { iv: number; strike: number } | null {
  if (underlying <= 0 || t <= 0) return null;
  const paired = quotes.filter((q) => q.ce > 0 && q.pe > 0);
  if (!paired.length) return null;
  const disc = Math.exp(-RISK_FREE_RATE * t);
  const near = [...paired].sort((a, b) => Math.abs(a.strike - underlying) - Math.abs(b.strike - underlying)).slice(0, 5);
  let spot = underlying;
  if (near.length >= 2) {
    const est = near.map((q) => q.ce - q.pe + q.strike * disc).sort((a, b) => a - b);
    const median = est[Math.floor(est.length / 2)]!;
    if (Math.abs(median / underlying - 1) < 0.05) spot = median;
  }
  const atm = [...paired].sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0]!;
  const ivs = [
    calculateIV(atm.ce, spot, atm.strike, t, RISK_FREE_RATE, 'CE'),
    calculateIV(atm.pe, spot, atm.strike, t, RISK_FREE_RATE, 'PE'),
  ].filter((v): v is number => v !== null && v > 0.005 && v < 3);
  if (!ivs.length) return null;
  return { iv: ivs.reduce((a, b) => a + b, 0) / ivs.length, strike: atm.strike };
}

/** ATM IV for every underlying with options in a bhavcopy. */
export function atmIvsFromBhavcopy(bhav: FoBhavcopy): Record<string, AtmIv> {
  const bySymbol = new Map<string, FoBhavcopy['rows']>();
  for (const r of bhav.rows) {
    if ((r.instrument !== 'IDO' && r.instrument !== 'STO') || !r.optionType) continue;
    const list = bySymbol.get(r.symbol);
    if (list) list.push(r);
    else bySymbol.set(r.symbol, [r]);
  }
  const out: Record<string, AtmIv> = {};
  for (const [symbol, rows] of bySymbol) {
    const expiry = pickExpiry([...new Set(rows.map((r) => r.expiry))], bhav.date);
    if (!expiry) continue;
    const legs = rows.filter((r) => r.expiry === expiry);
    const underlying = legs.find((r) => r.underlying > 0)?.underlying ?? 0;
    const byStrike = new Map<number, StrikeQuote>();
    for (const r of legs) {
      // Untraded strikes carry stale settlement prices.
      if (r.volume <= 0) continue;
      const q = byStrike.get(r.strike) ?? { strike: r.strike, ce: 0, pe: 0 };
      q[r.optionType === 'CE' ? 'ce' : 'pe'] = legPrice(r);
      byStrike.set(r.strike, q);
    }
    const res = atmIvFromQuotes([...byStrike.values()], underlying, yearsToExpiry(bhav.date, expiry));
    if (res) out[symbol] = { iv: Number((res.iv * 100).toFixed(2)), expiry, strike: res.strike };
  }
  return out;
}

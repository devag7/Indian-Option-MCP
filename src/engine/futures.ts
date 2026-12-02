/**
 * @module engine/futures
 * Futures basis, cost of carry, rollover and OI build-up from one F&O
 * bhavcopy (end of day).
 */

import type { FoBhavRow } from '../data/providers/nse-archives.js';

export type Buildup = 'Long build-up' | 'Short build-up' | 'Short covering' | 'Long unwinding' | 'Neutral';

/**
 * Classic price/OI reading: price up + OI up = longs added, price down + OI up
 * = shorts added, price up + OI down = shorts covering, price down + OI down =
 * longs exiting.
 */
export function classifyBuildup(priceChange: number, oiChange: number): Buildup {
  if (priceChange === 0 || oiChange === 0) return 'Neutral';
  if (priceChange > 0) return oiChange > 0 ? 'Long build-up' : 'Short covering';
  return oiChange > 0 ? 'Short build-up' : 'Long unwinding';
}

export interface FuturesContract {
  expiry: string;
  daysToExpiry: number;
  close: number;
  prevClose: number;
  change: number;
  changePct: number;
  /** Futures minus spot, in points. */
  basis: number;
  basisPct: number;
  /** Basis annualised over the days to expiry, in percent. */
  annualisedCarry: number;
  /** In contracts (lots). */
  openInterest: number;
  oiChange: number;
  volume: number;
  buildup: Buildup;
}

export interface FuturesAnalysis {
  symbol: string;
  date: string;
  spot: number;
  lotSize: number;
  contracts: FuturesContract[];
  /** Share of total futures OI held beyond the near month, in percent. */
  rolloverPct: number;
  totalOI: number;
  totalOIChange: number;
}

const round = (n: number, d = 2) => Number(n.toFixed(d));

export function analyzeFutures(rows: readonly FoBhavRow[], symbol: string, date: string): FuturesAnalysis {
  const sym = symbol.toUpperCase().trim() === 'NIFTY 50' ? 'NIFTY' : symbol.toUpperCase().trim();
  const futs = rows
    .filter((r) => r.symbol === sym && (r.instrument === 'IDF' || r.instrument === 'STF') && r.expiry > date) // contracts expiring on `date` are settled
    .sort((a, b) => a.expiry.localeCompare(b.expiry));
  if (!futs.length) throw new Error(`${sym} has no futures in the ${date} F&O bhavcopy — is it an F&O underlying?`);

  const spot = futs.find((r) => r.underlying > 0)?.underlying ?? 0;
  const lotSize = futs.find((r) => r.lotSize > 0)?.lotSize ?? 1;
  const contracts: FuturesContract[] = futs.map((r) => {
    const price = r.close > 0 ? r.close : r.settle;
    const lot = r.lotSize > 0 ? r.lotSize : lotSize;
    const days = Math.max(0, Math.round((Date.parse(`${r.expiry}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000));
    const change = r.prevClose > 0 ? price - r.prevClose : 0;
    const basis = spot > 0 ? price - spot : 0;
    const oi = Math.round(r.openInterest / lot);
    const oiChange = Math.round(r.changeInOI / lot);
    return {
      expiry: r.expiry,
      daysToExpiry: days,
      close: price,
      prevClose: r.prevClose,
      change: round(change),
      changePct: r.prevClose > 0 ? round((change / r.prevClose) * 100) : 0,
      basis: round(basis),
      basisPct: spot > 0 ? round((basis / spot) * 100, 3) : 0,
      annualisedCarry: spot > 0 && days > 0 ? round((basis / spot) * (365 / days) * 100) : 0,
      openInterest: oi,
      oiChange,
      volume: r.volume,
      buildup: classifyBuildup(change, oiChange),
    };
  });

  const totalOI = contracts.reduce((a, c) => a + c.openInterest, 0);
  const near = contracts[0]!.openInterest;
  return {
    symbol: sym,
    date,
    spot,
    lotSize,
    contracts,
    rolloverPct: totalOI > 0 ? round(((totalOI - near) / totalOI) * 100) : 0,
    totalOI,
    totalOIChange: contracts.reduce((a, c) => a + c.oiChange, 0),
  };
}

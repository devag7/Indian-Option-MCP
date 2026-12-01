// ────────────────────────────────────────────────────────────────────────────
// End-of-day option chain built from the NSE F&O bhavcopy.
//
// Used when the live NSE API is unreachable (blocked IP, maintenance). The
// bhavcopy has no IV, so IV is solved from each option's closing price with
// Black-Scholes and reported in percent, matching NSE's live convention.
// ────────────────────────────────────────────────────────────────────────────

import { calculateIV } from '../../engine/implied-volatility.js';
import type { OptionChainData, OptionChainRow, OptionData } from './base.provider.js';
import type { FoBhavcopy, FoBhavRow } from './nse-archives.js';

const RISK_FREE_RATE = 0.07;
const MS_PER_YEAR = 365 * 86_400_000;

/** Years from the bhavcopy session close (15:30 IST) to expiry close. */
function yearsToExpiry(sessionDate: string, expiry: string): number {
  const ms = Date.parse(`${expiry}T10:00:00Z`) - Date.parse(`${sessionDate}T10:00:00Z`);
  return Math.max(ms, 6 * 3_600_000) / MS_PER_YEAR; // floor at 6h for expiry-day contracts
}

function toLeg(r: FoBhavRow, spot: number, t: number): OptionData {
  const price = r.close > 0 ? r.close : r.settle;
  const iv = price > 0 && spot > 0 ? calculateIV(price, spot, r.strike, t, RISK_FREE_RATE, r.optionType as 'CE' | 'PE') : null;
  return {
    strikePrice: r.strike,
    expiryDate: r.expiry,
    optionType: r.optionType as 'CE' | 'PE',
    lastPrice: price,
    change: 0,
    pChange: 0,
    openInterest: r.openInterest,
    changeinOpenInterest: r.changeInOI,
    totalTradedVolume: r.volume,
    impliedVolatility: iv ? Number((iv * 100).toFixed(2)) : 0,
    bidQty: 0,
    bidPrice: 0,
    askQty: 0,
    askPrice: 0,
    underlyingValue: spot,
  };
}

/**
 * Build an option chain for `symbol` from a bhavcopy. `expiry` (YYYY-MM-DD)
 * defaults to the nearest expiry on or after the session date.
 */
export function buildEodOptionChain(bhav: FoBhavcopy, symbol: string, expiry?: string): OptionChainData {
  const sym = symbol.toUpperCase().trim();
  const options = bhav.rows.filter(
    (r) => r.symbol === sym && (r.instrument === 'IDO' || r.instrument === 'STO') && r.optionType,
  );
  if (!options.length) throw new Error(`${sym} has no options in the ${bhav.date} F&O bhavcopy`);

  const expiryDates = [...new Set(options.map((r) => r.expiry))].filter((e) => e >= bhav.date).sort();
  const target = expiry ?? expiryDates[0];
  if (!target || !expiryDates.includes(target)) {
    throw new Error(`expiry ${expiry} not found for ${sym}; available: ${expiryDates.slice(0, 8).join(', ')}`);
  }

  const legs = options.filter((r) => r.expiry === target);
  const spot = legs.find((r) => r.underlying > 0)?.underlying ?? 0;
  const t = yearsToExpiry(bhav.date, target);

  const byStrike = new Map<number, OptionChainRow>();
  for (const r of legs) {
    // Skip far strikes nobody traded or holds: they bloat the chain.
    if (r.openInterest === 0 && r.volume === 0) continue;
    const row = byStrike.get(r.strike) ?? { strikePrice: r.strike, expiryDate: target };
    row[r.optionType as 'CE' | 'PE'] = toLeg(r, spot, t);
    byStrike.set(r.strike, row);
  }
  const rows = [...byStrike.values()].sort((a, b) => a.strikePrice - b.strikePrice);

  let totalCEOpenInterest = 0, totalPEOpenInterest = 0, totalCEVolume = 0, totalPEVolume = 0;
  for (const r of rows) {
    totalCEOpenInterest += r.CE?.openInterest ?? 0;
    totalPEOpenInterest += r.PE?.openInterest ?? 0;
    totalCEVolume += r.CE?.totalTradedVolume ?? 0;
    totalPEVolume += r.PE?.totalTradedVolume ?? 0;
  }

  return {
    symbol: sym,
    underlyingValue: spot,
    expiryDate: target,
    expiryDates,
    strikePrices: rows.map((r) => r.strikePrice),
    rows,
    timestamp: `${bhav.date}T15:30:00+05:30`,
    totalCEOpenInterest,
    totalPEOpenInterest,
    totalCEVolume,
    totalPEVolume,
    source: 'eod',
    dataNote:
      `End-of-day data for the ${bhav.date} session from the official NSE F&O bhavcopy ` +
      '(live NSE API unavailable from this network). Prices are closing prices; IV is computed from them.',
  };
}

// ────────────────────────────────────────────────────────────────────────────
// End-of-day option chain built from the NSE F&O bhavcopy.
//
// Used when the live NSE API is unreachable (blocked IP, maintenance). The
// bhavcopy has no IV, so IV is solved from each option's closing price with
// Black-Scholes and reported in percent, matching NSE's live convention.
// ────────────────────────────────────────────────────────────────────────────

import { DEFAULT_RISK_FREE_RATE } from '../../utils/rate.js';
import { calculateIV } from '../../engine/implied-volatility.js';
import type { OptionChainData, OptionChainRow, OptionData } from './base.provider.js';
import type { FoBhavcopy, FoBhavRow } from './nse-archives.js';

export const RISK_FREE_RATE = DEFAULT_RISK_FREE_RATE;
const MS_PER_YEAR = 365 * 86_400_000;

/** Years from the bhavcopy session close (15:30 IST) to expiry close. */
export function yearsToExpiry(sessionDate: string, expiry: string): number {
  const ms = Date.parse(`${expiry}T10:00:00Z`) - Date.parse(`${sessionDate}T10:00:00Z`);
  return Math.max(ms, 6 * 3_600_000) / MS_PER_YEAR; // floor at 6h for expiry-day contracts
}

export const legPrice = (r: FoBhavRow) => (r.close > 0 ? r.close : r.settle);

/**
 * Underlying level implied by put-call parity, S* = K + C − P·… (median over
 * the traded strikes nearest the index close).
 *
 * NSE's option closing prices are 30-minute averages, while the index close
 * is the final value; on a day that rallies or sells off into the close they
 * disagree, and solving IV against the index close gives nonsense (call IV ≈ 0,
 * put IV ≈ 35 % at the same strike). Solving against the parity-implied level
 * keeps calls and puts consistent with each other.
 */
export function parityImpliedSpot(legs: readonly FoBhavRow[], indexClose: number, t: number): number {
  const byStrike = new Map<number, { CE?: FoBhavRow; PE?: FoBhavRow }>();
  for (const r of legs) {
    const e = byStrike.get(r.strike) ?? {};
    e[r.optionType as 'CE' | 'PE'] = r;
    byStrike.set(r.strike, e);
  }
  const disc = Math.exp(-RISK_FREE_RATE * t);
  const estimates = [...byStrike.entries()]
    .filter(([, e]) => e.CE && e.PE && e.CE.volume > 0 && e.PE.volume > 0 && legPrice(e.CE) > 0 && legPrice(e.PE) > 0)
    .sort(([a], [b]) => Math.abs(a - indexClose) - Math.abs(b - indexClose))
    .slice(0, 5)
    .map(([k, e]) => legPrice(e.CE!) - legPrice(e.PE!) + k * disc);
  if (estimates.length < 2) return indexClose;
  estimates.sort((a, b) => a - b);
  const median = estimates[Math.floor(estimates.length / 2)]!;
  // Guard against bad data: ignore implausible estimates (> 5 % away).
  return Math.abs(median / indexClose - 1) < 0.05 ? median : indexClose;
}

function toLeg(r: FoBhavRow, spot: number, ivSpot: number, t: number): OptionData {
  const price = legPrice(r);
  // The bhavcopy reports OI and change in OI in shares but volume in contracts.
  // Every provider reports contracts, like NSE's own option chain.
  const lot = r.lotSize > 0 ? r.lotSize : 1;
  const iv = price > 0 && ivSpot > 0 ? calculateIV(price, ivSpot, r.strike, t, RISK_FREE_RATE, r.optionType as 'CE' | 'PE') : null;
  return {
    strikePrice: r.strike,
    expiryDate: r.expiry,
    optionType: r.optionType as 'CE' | 'PE',
    lastPrice: price,
    change: 0,
    pChange: 0,
    openInterest: Math.round(r.openInterest / lot),
    changeinOpenInterest: Math.round(r.changeInOI / lot),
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
export function buildEodOptionChain(
  bhav: FoBhavcopy,
  symbol: string,
  expiry?: string,
  exchange: 'NSE' | 'BSE' = 'NSE',
): OptionChainData {
  const sym = symbol.toUpperCase().trim();
  const options = bhav.rows.filter(
    (r) => r.symbol === sym && (r.instrument === 'IDO' || r.instrument === 'STO') && r.optionType,
  );
  if (!options.length) throw new Error(`${sym} has no options in the ${bhav.date} F&O bhavcopy`);

  const expiryDates = [...new Set(options.map((r) => r.expiry))].filter((e) => e > bhav.date).sort(); // expiring that day = already settled
  const target = expiry ?? expiryDates[0];
  if (!target || !expiryDates.includes(target)) {
    throw new Error(`expiry ${expiry} not found for ${sym}; available: ${expiryDates.slice(0, 8).join(', ')}`);
  }

  const legs = options.filter((r) => r.expiry === target);
  const spot = legs.find((r) => r.underlying > 0)?.underlying ?? 0;
  const t = yearsToExpiry(bhav.date, target);
  const ivSpot = parityImpliedSpot(legs, spot, t);

  const byStrike = new Map<number, OptionChainRow>();
  for (const r of legs) {
    // Skip far strikes nobody traded or holds: they bloat the chain.
    if (r.openInterest === 0 && r.volume === 0) continue;
    const row = byStrike.get(r.strike) ?? { strikePrice: r.strike, expiryDate: target };
    row[r.optionType as 'CE' | 'PE'] = toLeg(r, spot, ivSpot, t);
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
    ivUnderlying: ivSpot,
    forward: ivSpot * Math.exp(RISK_FREE_RATE * t),
    ivBasis: ivSpot !== spot ? 'forward' : 'spot',
    dataNote:
      `End-of-day data for the ${bhav.date} session from the official ${exchange} F&O bhavcopy ` +
      (exchange === 'BSE'
        ? '(BSE has no free live option-chain feed). '
        : '(live NSE API unavailable from this network). ') +
      `Prices are ${exchange} closing prices; IV is computed from them` +
      (Math.abs(ivSpot - spot) > spot * 0.001
        ? `, against the put-call-parity level ${ivSpot.toFixed(2)} (option closes lag the underlying close of ${spot.toFixed(2)}).`
        : '.'),
  };
}

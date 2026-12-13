/**
 * @module engine/gex
 * Gamma exposure (GEX) by strike from one option chain, plus the gamma flip
 * level and the call / put walls.
 *
 * ASSUMPTION (stated in every tool output): open interest does not say who
 * holds which side. The common convention, used here, assumes dealers are long
 * the calls and short the puts, so call gamma counts as positive and put gamma
 * as negative. That is a model of dealer positioning, not an observation of it.
 *
 * Units: GEX is the change in a dealer's rupee delta (in the underlying) for a
 * 1 % move in spot, = gamma x open interest (contracts x lot size) x S^2 x 0.01.
 */

import { calculateGreeks } from './black-scholes.js';
import type { OptionChainData } from '../data/providers/base.provider.js';

export interface StrikeGex {
  strike: number;
  callGex: number;
  /** Negative (put gamma counts against). */
  putGex: number;
  netGex: number;
  callOI: number;
  putOI: number;
}

export interface GexResult {
  strikes: StrikeGex[];
  /** Sum of net GEX over all strikes, at the current spot. */
  netGex: number;
  /** Spot at which net GEX crosses zero, nearest to spot. Null when it never does in the scanned range. */
  flipLevel: number | null;
  /** Strike at or above spot with the largest call GEX. */
  callWall: StrikeGex | null;
  /** Strike at or below spot with the largest put GEX (by size). */
  putWall: StrikeGex | null;
  /** Strikes dropped because the chain had no IV for either side. */
  skippedStrikes: number;
  /** Underlying level used for gamma (the parity level when the chain has one). */
  level: number;
  years: number;
}

export interface GexInput {
  chain: OptionChainData;
  lotSize: number;
  /** Years to expiry. */
  years: number;
  r: number;
}

/** GEX of one chain at a hypothetical spot, IVs held fixed. */
function netAt(chain: OptionChainData, lot: number, t: number, r: number, spot: number, ratio: number): number {
  let net = 0;
  for (const row of chain.rows) {
    for (const side of ['CE', 'PE'] as const) {
      const o = row[side];
      if (!o || o.openInterest <= 0 || o.impliedVolatility <= 0) continue;
      const g = calculateGreeks(spot * ratio, row.strikePrice, t, r, o.impliedVolatility / 100, 0, side).gamma;
      net += (side === 'CE' ? 1 : -1) * g * o.openInterest * lot * spot * spot * 0.01;
    }
  }
  return net;
}

export function computeGex({ chain, lotSize, years, r }: GexInput): GexResult {
  const spot = chain.underlyingValue;
  const level = chain.ivUnderlying && chain.ivUnderlying > 0 ? chain.ivUnderlying : spot;
  const ratio = level / spot;
  const strikes: StrikeGex[] = [];
  let skipped = 0;

  for (const row of [...chain.rows].sort((a, b) => a.strikePrice - b.strikePrice)) {
    const one = (side: 'CE' | 'PE') => {
      const o = row[side];
      if (!o || o.openInterest <= 0 || o.impliedVolatility <= 0) return { gex: 0, oi: o?.openInterest ?? 0, ok: false };
      const g = calculateGreeks(level, row.strikePrice, years, r, o.impliedVolatility / 100, 0, side).gamma;
      return { gex: g * o.openInterest * lotSize * spot * spot * 0.01, oi: o.openInterest, ok: true };
    };
    const c = one('CE');
    const p = one('PE');
    if (!c.ok && !p.ok) {
      if (c.oi > 0 || p.oi > 0) skipped += 1;
      continue;
    }
    strikes.push({
      strike: row.strikePrice,
      callGex: c.gex,
      putGex: -p.gex,
      netGex: c.gex - p.gex,
      callOI: c.oi,
      putOI: p.oi,
    });
  }

  const netGex = strikes.reduce((s, k) => s + k.netGex, 0);

  // Flip: scan spot ±8 % in 0.25 % steps; take the sign change nearest to spot, linearly interpolated.
  let flipLevel: number | null = null;
  if (strikes.length) {
    const steps = 64;
    const grid: { s: number; v: number }[] = [];
    for (let i = -steps; i <= steps; i++) {
      const s = spot * (1 + (i * 0.08) / steps);
      grid.push({ s, v: netAt(chain, lotSize, years, r, s, ratio) });
    }
    let best: number | null = null;
    for (let i = 1; i < grid.length; i++) {
      const a = grid[i - 1]!;
      const b = grid[i]!;
      if (a.v === 0 || (a.v < 0) !== (b.v < 0)) {
        const x = a.v === b.v ? a.s : a.s + ((0 - a.v) * (b.s - a.s)) / (b.v - a.v);
        if (best === null || Math.abs(x - spot) < Math.abs(best - spot)) best = x;
      }
    }
    flipLevel = best;
  }

  const above = strikes.filter((k) => k.strike >= spot && k.callGex > 0);
  const below = strikes.filter((k) => k.strike <= spot && k.putGex < 0);
  const callWall = above.length ? above.reduce((a, b) => (b.callGex > a.callGex ? b : a)) : null;
  const putWall = below.length ? below.reduce((a, b) => (b.putGex < a.putGex ? b : a)) : null;

  return { strikes, netGex, flipLevel, callWall, putWall, skippedStrikes: skipped, level, years };
}

export interface PinResult {
  /** Strikes within ±2 % of spot ranked by total OI, largest first. */
  candidates: { strike: number; callOI: number; putOI: number; totalOI: number; sharePct: number }[];
  /** Largest strike's share of all OI in the ±2 % band, 0-100. */
  concentrationPct: number;
  hoursToExpiry: number;
}

/** Where open interest clusters near spot. Descriptive only. */
export function pinCandidates(chain: OptionChainData, years: number, top = 3): PinResult {
  const spot = chain.underlyingValue;
  const band = chain.rows.filter((r) => Math.abs(r.strikePrice / spot - 1) <= 0.02 + 1e-9);
  const rows = band
    .map((r) => {
      const callOI = r.CE?.openInterest ?? 0;
      const putOI = r.PE?.openInterest ?? 0;
      return { strike: r.strikePrice, callOI, putOI, totalOI: callOI + putOI };
    })
    .filter((r) => r.totalOI > 0)
    .sort((a, b) => b.totalOI - a.totalOI);
  const total = rows.reduce((s, r) => s + r.totalOI, 0);
  const candidates = rows.slice(0, top).map((r) => ({ ...r, sharePct: total ? (r.totalOI / total) * 100 : 0 }));
  return { candidates, concentrationPct: candidates[0]?.sharePct ?? 0, hoursToExpiry: years * 365 * 24 };
}

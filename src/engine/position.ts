/**
 * @module engine/position
 * Mark-to-market, net Greeks and spot scenarios for an open multi-leg
 * position (options and futures, any mix of expiries).
 */

import { DEFAULT_RISK_FREE_RATE } from '../utils/rate.js';
import { calculateGreeks, optionPrice } from './black-scholes.js';

const YEAR_MS = 365 * 86_400_000;
const MIN_T = 1 / (365 * 24);

export interface PositionLeg {
  type: 'CE' | 'PE' | 'FUT';
  /** 0 for futures. */
  strike: number;
  /** YYYY-MM-DD */
  expiry: string;
  action: 'BUY' | 'SELL';
  /** Quantity in units (lots × lot size). */
  units: number;
  entryPrice: number;
  /** Current market price per unit. */
  currentPrice: number;
  /** IV as a decimal used for Greeks and scenarios. */
  iv: number;
  /** True when `iv` is not the leg's own (e.g. it could not be solved and the ATM IV was used). */
  ivAssumed?: boolean;
  /**
   * Level this leg's expiry is priced off (its put-call-parity level, i.e. the
   * forward discounted to today) divided by spot, now. Turned into a carry rate
   * c = ln(ratio) / t, the leg is valued at spot × e^(c·t) with t years left:
   * market prices match today and the premium is gone at expiry, where options
   * settle on spot. Omit (or 1) to price off spot.
   */
  underlyingRatio?: number;
}

export interface LegReport {
  leg: PositionLeg;
  pnl: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export interface Scenario {
  movePct: number;
  spot: number;
  pnlNow: number;
  pnlAtExpiry: number;
}

export interface PositionReport {
  spot: number;
  nearestExpiry: string;
  sameExpiry: boolean;
  legs: LegReport[];
  pnl: number;
  /** Net delta in underlying units (shares / index units). */
  delta: number;
  /** Change in delta per 1-point move. */
  gamma: number;
  /** Rupees per calendar day. */
  theta: number;
  /** Rupees per 1 volatility point. */
  vega: number;
  scenarios: Scenario[];
  breakevens: number[];
  /** Over spot ±30 %, at the nearest expiry. Null = keeps growing past the range. */
  maxProfit: number | null;
  maxLoss: number | null;
}

/** Years from `nowMs` to the 15:30 IST close of `expiry`. */
export function yearsUntil(expiry: string, nowMs: number): number {
  return Math.max((Date.parse(`${expiry}T10:00:00Z`) - nowMs) / YEAR_MS, MIN_T);
}

const sign = (l: PositionLeg) => (l.action === 'BUY' ? 1 : -1);

/** Model value per unit of a leg at spot `S` with `t` years left (t <= 0: settled). */
function legValue(l: PositionLeg, S: number, t: number, r: number): number {
  if (l.type === 'FUT') return t > 0 ? S * Math.exp(r * t) : S;
  if (t <= MIN_T / 2) return l.type === 'CE' ? Math.max(S - l.strike, 0) : Math.max(l.strike - S, 0);
  return optionPrice(S, l.strike, t, r, l.iv, 0, l.type);
}

export function analyzePosition(
  legs: readonly PositionLeg[],
  spot: number,
  nowMs: number,
  r = DEFAULT_RISK_FREE_RATE,
  moves: readonly number[] = [-5, -3, -2, -1, 0, 1, 2, 3, 5],
): PositionReport {
  if (!legs.length) throw new Error('position has no legs');
  const nearestExpiry = [...legs].map((l) => l.expiry).sort()[0]!;
  const sameExpiry = legs.every((l) => l.expiry === nearestExpiry);
  const tNear = yearsUntil(nearestExpiry, nowMs);
  const carryOf = (l: PositionLeg) => {
    const ratio = l.underlyingRatio;
    return ratio && ratio > 0 && ratio !== 1 ? Math.log(ratio) / yearsUntil(l.expiry, nowMs) : 0;
  };
  const lift = (l: PositionLeg, t: number) => (t > 0 ? Math.exp(carryOf(l) * t) : 1);

  const reports: LegReport[] = legs.map((l) => {
    const t = yearsUntil(l.expiry, nowMs);
    const s = sign(l) * l.units;
    const pnl = (l.currentPrice - l.entryPrice) * s;
    if (l.type === 'FUT') {
      return { leg: l, pnl, delta: s * lift(l, t) * Math.exp(r * t), gamma: 0, theta: 0, vega: 0 };
    }
    const k = lift(l, t);
    const g = calculateGreeks(spot * k, l.strike, t, r, l.iv, 0, l.type);
    return { leg: l, pnl, delta: g.delta * s * k, gamma: g.gamma * s * k * k, theta: g.theta * s, vega: g.vega * s };
  });

  // Scenario P&L is model value minus entry, so "now" at 0 % may differ a little
  // from the market mark (bid/ask, stale LTPs).
  const pnlAt = (S: number, atNearExpiry: boolean) =>
    legs.reduce((sum, l) => {
      const t = atNearExpiry ? yearsUntil(l.expiry, nowMs) - tNear : yearsUntil(l.expiry, nowMs);
      return sum + (legValue(l, S * lift(l, t), t, r) - l.entryPrice) * sign(l) * l.units;
    }, 0);

  const scenarios = moves.map((m) => {
    const S = spot * (1 + m / 100);
    return { movePct: m, spot: S, pnlNow: pnlAt(S, false), pnlAtExpiry: pnlAt(S, true) };
  });

  // Breakevens and extremes on a fine grid at the nearest expiry.
  const steps = 600;
  const lo = spot * 0.7;
  const hi = spot * 1.3;
  const grid = Array.from({ length: steps + 1 }, (_, i) => {
    const S = lo + ((hi - lo) * i) / steps;
    return { S, p: pnlAt(S, true) };
  });
  const breakevens: number[] = [];
  for (let i = 1; i < grid.length; i++) {
    const a = grid[i - 1]!;
    const b = grid[i]!;
    if (a.p === 0) breakevens.push(a.S);
    else if (Math.sign(a.p) !== Math.sign(b.p) && b.p !== 0) {
      breakevens.push(a.S + ((b.S - a.S) * -a.p) / (b.p - a.p));
    }
  }
  const values = grid.map((g) => g.p);
  const maxP = Math.max(...values);
  const minP = Math.min(...values);
  // Open-ended if P&L still moves at an edge by more than 2 % of the largest
  // leg's units per point (ignores the slight slope of futures carry).
  const dS = (hi - lo) / steps;
  const slopeHi = (values[steps]! - values[steps - 1]!) / dS;
  const slopeLo = (values[0]! - values[1]!) / dS; // P&L change per point moving down
  const tol = 0.02 * Math.max(...legs.map((l) => l.units));
  const openTop = slopeHi > tol || slopeLo > tol;
  const openBottom = slopeHi < -tol || slopeLo < -tol;

  return {
    spot,
    nearestExpiry,
    sameExpiry,
    legs: reports,
    pnl: reports.reduce((a, x) => a + x.pnl, 0),
    delta: reports.reduce((a, x) => a + x.delta, 0),
    gamma: reports.reduce((a, x) => a + x.gamma, 0),
    theta: reports.reduce((a, x) => a + x.theta, 0),
    vega: reports.reduce((a, x) => a + x.vega, 0),
    scenarios,
    breakevens: breakevens.map((b) => Number(b.toFixed(2))),
    maxProfit: openTop ? null : maxP,
    maxLoss: openBottom ? null : minP,
  };
}

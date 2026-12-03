import { describe, it, expect } from 'vitest';
import { optionPrice } from '../engine/black-scholes.js';
import { applyForwardIV, chainAsOfMs, legMarkPrice, parityImpliedUnderlying } from '../engine/forward.js';
import { yearsUntil } from '../engine/position.js';
import { analyzePosition } from '../engine/position.js';
import type { OptionChainData, OptionData } from '../data/providers/base.provider.js';

const r = 0.07;
const spot = 25_527;
const sigma = 0.15;
const expiry = '2026-12-08';
const asOf = Date.parse('2026-12-03T12:14:00+05:30');
const t = yearsUntil(expiry, asOf);
// Options price off a level 60 points above spot (carry the index does not show).
const implied = spot + 60;

function leg(strike: number, type: 'CE' | 'PE'): OptionData {
  const p = optionPrice(implied, strike, t, r, sigma, 0, type);
  return {
    strikePrice: strike, expiryDate: expiry, optionType: type, lastPrice: Number(p.toFixed(2)),
    change: 0, pChange: 0, openInterest: 1, changeinOpenInterest: 0, totalTradedVolume: 1,
    impliedVolatility: type === 'CE' ? 17 : 13, // NSE-style spot-based IVs, 4 points apart
    bidQty: 1, bidPrice: Number((p - 0.2).toFixed(2)), askQty: 1, askPrice: Number((p + 0.2).toFixed(2)),
    underlyingValue: spot,
  };
}

function chain(): OptionChainData {
  const strikes = Array.from({ length: 21 }, (_, i) => 25_000 + i * 50);
  return {
    symbol: 'NIFTY', underlyingValue: spot, expiryDate: expiry, expiryDates: [expiry],
    strikePrices: strikes,
    rows: strikes.map((k) => ({ strikePrice: k, expiryDate: expiry, CE: leg(k, 'CE'), PE: leg(k, 'PE') })),
    timestamp: '03-Dec-2026 12:14:00', totalCEOpenInterest: 0, totalPEOpenInterest: 0,
    totalCEVolume: 0, totalPEVolume: 0, source: 'live',
  } as OptionChainData;
}

describe('options-implied forward IV', () => {
  it('recovers the pricing level and one IV for calls and puts', () => {
    const c = applyForwardIV(chain(), r, asOf);
    expect(c.ivBasis).toBe('forward');
    expect(c.ivUnderlying!).toBeCloseTo(implied, 0);
    expect(c.forward!).toBeCloseTo(implied * Math.exp(r * t), 0);
    for (const k of [25_400, 25_500, 25_550, 25_600, 25_700]) {
      const row = c.rows.find((x) => x.strikePrice === k)!;
      expect(row.CE!.impliedVolatility).toBeCloseTo(15, 0);
      expect(row.PE!.impliedVolatility).toBeCloseTo(15, 0);
      expect(Math.abs(row.CE!.impliedVolatility - row.PE!.impliedVolatility)).toBeLessThan(0.3);
    }
  });

  it('leaves end-of-day chains alone and falls back to spot without parity', () => {
    const eod = { ...chain(), source: 'eod' as const };
    expect(applyForwardIV(eod, r, asOf).ivBasis).toBeUndefined();
    const lonely = chain();
    for (const row of lonely.rows) delete row.PE;
    const c = applyForwardIV(lonely, r, asOf);
    expect(c.ivBasis).toBe('spot');
    expect(c.ivUnderlying).toBe(spot);
  });

  it('parity helper rejects too few strikes and implausible levels', () => {
    expect(parityImpliedUnderlying([{ strike: 100, ce: 5, pe: 5 }], 100, 0.1, r)).toBeNull();
    expect(parityImpliedUnderlying([{ strike: 100, ce: 50, pe: 0.1 }, { strike: 105, ce: 50, pe: 0.1 }], 100, 0.1, r)).toBeNull();
  });

  it('marks at the mid only when the spread is tight', () => {
    expect(legMarkPrice({ bidPrice: 99, askPrice: 101, lastPrice: 90 })).toBe(100);
    expect(legMarkPrice({ bidPrice: 50, askPrice: 150, lastPrice: 90 })).toBe(90);
    expect(legMarkPrice({ bidPrice: 0, askPrice: 0, lastPrice: 90 })).toBe(90);
  });

  it('reads NSE and ISO chain timestamps', () => {
    expect(chainAsOfMs('03-Dec-2026 12:14:00', 0)).toBe(asOf);
    expect(chainAsOfMs('2026-12-03T12:14:00+05:30', 0)).toBe(asOf);
    expect(chainAsOfMs('garbage', 42)).toBe(42);
  });

  it('position scenarios match the market mark at 0 % when scaled', () => {
    const c = applyForwardIV(chain(), r, asOf);
    const row = c.rows.find((x) => x.strikePrice === 25_550)!;
    const leg = { type: 'CE' as const, strike: 25_550, expiry, action: 'BUY' as const, units: 65,
      entryPrice: row.CE!.lastPrice, currentPrice: row.CE!.lastPrice, iv: row.CE!.impliedVolatility / 100 };
    const scaled = analyzePosition([{ ...leg, underlyingRatio: c.ivUnderlying! / spot }], spot, asOf, r, [0]);
    const unscaled = analyzePosition([leg], spot, asOf, r, [0]);
    expect(Math.abs(scaled.scenarios[0]!.pnlNow)).toBeLessThan(65); // within ₹1 per unit
    expect(Math.abs(unscaled.scenarios[0]!.pnlNow)).toBeGreaterThan(Math.abs(scaled.scenarios[0]!.pnlNow));
  });
});

describe('forward premium in position scenarios', () => {
  it('vanishes at expiry: a long call breaks even at strike + premium in spot terms', () => {
    const legs = [{ type: 'CE' as const, strike: 25_550, expiry, action: 'BUY' as const, units: 65,
      entryPrice: 200, currentPrice: 200, iv: 0.15, underlyingRatio: (spot + 60) / spot }];
    const rep = analyzePosition(legs, spot, asOf, r, [0]);
    expect(rep.breakevens).toHaveLength(1);
    expect(rep.breakevens[0]!).toBeCloseTo(25_750, -1);
  });
});

import { describe, it, expect } from 'vitest';
import { optionPrice } from '../engine/black-scholes.js';
import { computeGex, pinCandidates } from '../engine/gex.js';
import type { OptionChainData, OptionData } from '../data/providers/base.provider.js';

const spot = 25_000;
const expiry = '2026-12-31';
const t = 14 / 365;
const r = 0.07;
const lot = 75;

// Fixed fixture: strikes 24 000-26 000 step 100, flat 15 % IV. Calls carry more OI above spot,
// puts more OI below spot, with a big put strike at 24 500 and a big call strike at 25 500.
function side(strike: number, type: 'CE' | 'PE', oi: number, iv = 15): OptionData {
  return {
    strikePrice: strike, expiryDate: expiry, optionType: type,
    lastPrice: Number(optionPrice(spot, strike, t, r, iv / 100, 0, type).toFixed(2)),
    change: 0, pChange: 0, openInterest: oi, changeinOpenInterest: 0, totalTradedVolume: 10,
    impliedVolatility: iv, bidQty: 0, bidPrice: 0, askQty: 0, askPrice: 0, underlyingValue: spot,
  };
}

function oiFor(strike: number, type: 'CE' | 'PE', scale = 1): number {
  const base = 1_000 * scale;
  if (type === 'CE') return strike >= spot ? (strike === 25_500 ? 8 : 3) * base : base / 2;
  return strike <= spot ? (strike === 24_500 ? 8 : 3) * base : base / 2;
}

function chain(scale = 1, overrides: Partial<Record<string, OptionData | undefined>> = {}): OptionChainData {
  const strikes = Array.from({ length: 21 }, (_, i) => 24_000 + i * 100);
  return {
    symbol: 'NIFTY', underlyingValue: spot, expiryDate: expiry, expiryDates: [expiry], strikePrices: strikes,
    rows: strikes.map((k) => ({
      strikePrice: k, expiryDate: expiry,
      CE: overrides[`CE${k}`] ?? side(k, 'CE', oiFor(k, 'CE', scale)),
      PE: overrides[`PE${k}`] ?? side(k, 'PE', oiFor(k, 'PE', scale)),
    })),
    timestamp: '2026-12-17T12:00:00+05:30', totalCEOpenInterest: 0, totalPEOpenInterest: 0, totalCEVolume: 0, totalPEVolume: 0, source: 'live',
  } as OptionChainData;
}

const run = (c: OptionChainData) => computeGex({ chain: c, lotSize: lot, years: t, r });

describe('computeGex', () => {
  it('puts the walls at the big strikes on each side of spot', () => {
    const g = run(chain());
    expect(g.callWall?.strike).toBe(25_500);
    expect(g.putWall?.strike).toBe(24_500);
    expect(g.callWall!.strike).toBeGreaterThanOrEqual(spot);
    expect(g.putWall!.strike).toBeLessThanOrEqual(spot);
  });

  it('counts call gamma positive and put gamma negative', () => {
    const g = run(chain());
    for (const k of g.strikes) {
      expect(k.callGex).toBeGreaterThanOrEqual(0);
      expect(k.putGex).toBeLessThanOrEqual(0);
      expect(k.netGex).toBeCloseTo(k.callGex + k.putGex, 6);
    }
    expect(g.netGex).toBeCloseTo(g.strikes.reduce((s, k) => s + k.netGex, 0), 6);
  });

  it('scales with open interest: doubling OI doubles GEX and leaves the flip level and walls unchanged', () => {
    const a = run(chain(1));
    const b = run(chain(2));
    expect(b.netGex).toBeCloseTo(a.netGex * 2, 4);
    expect(b.callWall!.callGex).toBeCloseTo(a.callWall!.callGex * 2, 4);
    expect(b.callWall!.strike).toBe(a.callWall!.strike);
    expect(b.putWall!.strike).toBe(a.putWall!.strike);
    expect(a.flipLevel).not.toBeNull();
    expect(b.flipLevel!).toBeCloseTo(a.flipLevel!, 4);
  });

  it('finds a flip level where net GEX changes sign, and it lies within the ±8% scan', () => {
    const g = run(chain());
    expect(g.flipLevel).not.toBeNull();
    expect(Math.abs(g.flipLevel! / spot - 1)).toBeLessThanOrEqual(0.08);
  });

  it('a call-only chain has no flip level', () => {
    const c = chain();
    for (const row of c.rows) row.PE = undefined;
    const g = run(c);
    expect(g.flipLevel).toBeNull();
    expect(g.netGex).toBeGreaterThan(0);
    expect(g.putWall).toBeNull();
  });

  it('zero open interest and missing IV never produce NaN', () => {
    const c = chain();
    for (const row of c.rows) {
      row.CE!.openInterest = 0;
      row.PE!.openInterest = 0;
    }
    const empty = run(c);
    expect(empty.strikes).toHaveLength(0);
    expect(empty.netGex).toBe(0);
    expect(empty.flipLevel).toBeNull();

    const d = chain();
    d.rows[10]!.CE!.impliedVolatility = 0;
    d.rows[10]!.PE!.impliedVolatility = 0;
    const g = run(d);
    expect(g.skippedStrikes).toBe(1);
    expect(g.strikes.every((k) => Number.isFinite(k.netGex))).toBe(true);
    expect(Number.isFinite(g.netGex)).toBe(true);
  });

  it('uses the forward-solved level for gamma when the chain has one', () => {
    const base = run(chain());
    const c = chain();
    c.ivUnderlying = spot + 300;
    const shifted = run(c);
    expect(shifted.level).toBe(spot + 300);
    expect(shifted.netGex).not.toBeCloseTo(base.netGex, 0);
  });
});

describe('pinCandidates', () => {
  it('ranks the heaviest OI strikes inside ±2% of spot and reports their share', () => {
    const p = pinCandidates(chain(), t);
    expect(p.candidates).toHaveLength(3);
    // 24 500 is exactly -2 %: included; 25 500 is +2 %: included. Both carry 8x the base OI.
    expect(new Set(p.candidates.slice(0, 2).map((c) => c.strike))).toEqual(new Set([24_500, 25_500]));
    expect(p.candidates[0]!.totalOI).toBeGreaterThanOrEqual(p.candidates[1]!.totalOI);
    expect(p.concentrationPct).toBeGreaterThan(0);
    expect(p.concentrationPct).toBeLessThanOrEqual(100);
    expect(p.hoursToExpiry).toBeCloseTo(14 * 24, 5);
  });

  it('returns no candidates when there is no OI near spot', () => {
    const c = chain();
    for (const row of c.rows) { row.CE!.openInterest = 0; row.PE!.openInterest = 0; }
    const p = pinCandidates(c, t);
    expect(p.candidates).toEqual([]);
    expect(p.concentrationPct).toBe(0);
  });
});

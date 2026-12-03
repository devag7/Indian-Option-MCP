/**
 * Regression tests for the December 2026 audit: each test pins a defect that
 * the end-to-end smoke run (scripts/smoke.mjs) found.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculatePayoffAtExpiry } from '../engine/payoff.js';
import { daysToExpiry, expiryDateKey, todayKeyIST } from '../utils/date.js';
import { NseArchives, type NseArchives as Archives } from '../data/providers/nse-archives.js';
import { IvHistory } from '../data/iv-history.js';
import { createServer } from '../server.js';
import { TOOL_METADATA } from '../tools/tool-metadata.js';

const leg = (type: 'CE' | 'PE', strike: number, action: 'BUY' | 'SELL', premium: number, qty = 1) =>
  ({ type, strike, action, premium, qty, expiry: '' });
const range = { min: 21000, max: 27000, steps: 100 };

describe('payoff max profit / max loss', () => {
  it('caps a bull call spread (used to say "Unlimited" from float noise at the grid edge)', () => {
    const p = calculatePayoffAtExpiry([leg('CE', 25650, 'BUY', 198.15), leg('CE', 25750, 'SELL', 152.05)], range, 65);
    expect(p.maxProfit).toBeCloseTo((100 - 46.1) * 65, 6);
    expect(p.maxLoss).toBeCloseTo(-46.1 * 65, 6);
    expect(Number.isFinite(p.riskRewardRatio)).toBe(true);
  });

  it('flags unlimited loss above the range for a naked short call', () => {
    const p = calculatePayoffAtExpiry([leg('CE', 24000, 'SELL', 100)], range, 75);
    expect(p.maxLoss).toBe(-Infinity);
    expect(p.maxProfit).toBeCloseTo(7500, 6);
    expect(p.riskRewardRatio).toBe(0);
  });

  it('values a short put at spot 0 instead of calling the downside unlimited', () => {
    const p = calculatePayoffAtExpiry([leg('PE', 24000, 'SELL', 100)], range, 75);
    expect(p.maxLoss).toBeCloseTo(-(24000 - 100) * 75, 6);
  });

  it('long call profit is unlimited', () => {
    expect(calculatePayoffAtExpiry([leg('CE', 24000, 'BUY', 100)], range, 75).maxProfit).toBe(Infinity);
  });
});

describe('dates do not depend on the host time zone', () => {
  it('normalises both expiry formats and rejects bad dates', () => {
    expect(expiryDateKey('29-Dec-2026')).toBe('2026-12-29');
    expect(expiryDateKey('2026-12-29')).toBe('2026-12-29');
    expect(() => expiryDateKey('2026-02-30')).toThrow();
    expect(() => expiryDateKey('next week')).toThrow();
  });

  it('counts calendar days from the IST date', () => {
    // 20:00 UTC on 1 Dec is already 2 Dec in India.
    const now = new Date('2026-12-01T20:00:00Z');
    expect(todayKeyIST(now)).toBe('2026-12-02');
    expect(daysToExpiry('2026-12-08', now)).toBe(6);
    expect(daysToExpiry('08-Dec-2026', now)).toBe(6);
    expect(daysToExpiry('2026-12-01', now)).toBe(0);
  });
});

describe('NSE archive outages are not cached as holidays', () => {
  it('strict transient download throws after retries on 403 instead of returning null', async () => {
    const a = new NseArchives(async () => new Response('', { status: 403 }), null);
    a.retryDelayMs = 0;
    await expect(a.fetchFoBhavcopyTransient('2026-11-27')).rejects.toThrow(/403/);
  });

  it('a 404 still means "no file"', async () => {
    const a = new NseArchives(async () => new Response('', { status: 404 }), null);
    expect(await a.fetchFoBhavcopyTransient('2026-11-27')).toBeNull();
  });

  it('IvHistory reports partial coverage and writes nothing for failed days, and ignores old "missing" files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ivh-'));
    writeFileSync(join(dir, '2026-11-30.json'), JSON.stringify({ date: '2026-11-30', missing: true, iv: {} }));
    let calls = 0;
    const fake = {
      fetchFoBhavcopyTransient: async () => {
        calls++;
        throw new Error('NSE archives HTTP 403');
      },
    } as unknown as Archives;
    const h = new IvHistory(fake, dir);
    const s = await h.getSeries('NIFTY', 3, 60_000, new Date('2026-12-01T12:00:00Z'));
    expect(s.partial).toBe(true);
    expect(s.points).toHaveLength(0);
    expect(calls).toBeGreaterThanOrEqual(3); // the stale "missing" day was retried too
    expect(existsSync(join(dir, '2026-11-27.json'))).toBe(false);
  });
});

describe('tool metadata', () => {
  it('every registered tool has a title and read-only annotations', () => {
    const server = createServer() as unknown as { _registeredTools: Record<string, { title?: string; annotations?: Record<string, unknown> }> };
    const tools = Object.entries(server._registeredTools);
    expect(tools.length).toBe(Object.keys(TOOL_METADATA).length);
    for (const [name, t] of tools) {
      expect(t.title, name).toBeTruthy();
      expect(t.annotations?.readOnlyHint, name).toBe(true);
      expect(t.annotations?.destructiveHint, name).toBe(false);
    }
  });

  it('glama.json lists exactly the registered tools', async () => {
    const { readFileSync } = await import('node:fs');
    const glama = JSON.parse(readFileSync(new URL('../../glama.json', import.meta.url), 'utf8'));
    expect([...glama.tools].sort()).toEqual(Object.keys(TOOL_METADATA).sort());
  });
});

import { normCDF } from '../utils/math.js';
import { probabilityOfProfit } from '../engine/risk-metrics.js';
import { calculateIV } from '../engine/implied-volatility.js';
import { optionPrice } from '../engine/black-scholes.js';
import { buildEodOptionChain } from '../data/providers/eod-option-chain.js';
import { analyzeFutures } from '../engine/futures.js';
import type { FoBhavRow } from '../data/providers/nse-archives.js';

describe('independent review findings', () => {
  it('normCDF is the standard normal CDF', () => {
    expect(normCDF(0)).toBeCloseTo(0.5, 6);
    expect(normCDF(1)).toBeCloseTo(0.841345, 5);
    expect(normCDF(-1.96)).toBeCloseTo(0.025, 3);
  });

  it('probability of profit uses N(−d2)', () => {
    // Short strangle 23000/25000, spot 24000, IV 15%, 30 DTE, r = 7%.
    const pop = probabilityOfProfit([23000, 25000], 24000, 0.15, 30, 'CREDIT');
    const T = 30 / 365, s = 0.15 * Math.sqrt(T);
    const below = (k: number) => normCDF((Math.log(k / 24000) - 0.07 * T + (s * s) / 2) / s);
    expect(pop).toBeCloseTo(below(25000) - below(23000), 6);
    expect(pop).toBeGreaterThan(0.6);
    expect(pop).toBeLessThan(0.7);
  });

  it('solves IV for a deep ITM European put priced below K − S', () => {
    const t = 30 / 365;
    const price = optionPrice(24000, 26000, t, 0.07, 0.12, 0, 'PE');
    expect(price).toBeLessThan(2000);
    expect(calculateIV(price, 24000, 26000, t, 0.07, 'PE')).toBeCloseTo(0.12, 3);
  });

  const r = (p: Partial<FoBhavRow>): FoBhavRow => ({
    symbol: 'NIFTY', instrument: 'IDO', expiry: '2026-12-01', strike: 26000, optionType: 'CE',
    open: 0, high: 0, low: 0, close: 100, prevClose: 90, settle: 100, underlying: 26000,
    openInterest: 6500, changeInOI: 650, volume: 10, lotSize: 65, ...p,
  });

  it('end-of-day chain on an expiry day defaults to the next live expiry', () => {
    const rows = ['2026-12-01', '2026-12-08'].flatMap((e) => [
      r({ expiry: e, optionType: 'CE' }), r({ expiry: e, optionType: 'PE' }),
    ]);
    const chain = buildEodOptionChain({ date: '2026-12-01', rows }, 'NIFTY');
    expect(chain.expiryDate).toBe('2026-12-08');
  });

  it('futures analysis skips the contract that expired on the bhavcopy date', () => {
    const rows = ['2026-12-01', '2026-12-29'].map((e) => r({ instrument: 'IDF', optionType: '', strike: 0, expiry: e }));
    expect(analyzeFutures(rows, 'NIFTY', '2026-12-01').contracts.map((c) => c.expiry)).toEqual(['2026-12-29']);
  });
});

describe('RISK_FREE_RATE parsing', async () => {
  const { parseRiskFreeRate } = await import('../utils/rate.js');
  it('defaults to 7 % and reads percent values', () => {
    expect(parseRiskFreeRate(undefined)).toBe(0.07);
    expect(parseRiskFreeRate('')).toBe(0.07);
    expect(parseRiskFreeRate('6.5')).toBeCloseTo(0.065);
    expect(parseRiskFreeRate('0')).toBe(0);
    expect(parseRiskFreeRate('5%')).toBeCloseTo(0.05);
  });
  it('ignores bad values', () => {
    expect(parseRiskFreeRate('abc')).toBe(0.07);
    expect(parseRiskFreeRate('90')).toBe(0.07);
  });
});

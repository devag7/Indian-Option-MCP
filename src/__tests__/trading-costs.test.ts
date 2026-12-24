import { describe, it, expect } from 'vitest';
import { buildCostModel, netOfCosts, exchangeFor, todayIST, type CostLeg } from '../engine/trading-costs.js';
import { rateOn, STT_OPTION_SALE, NSE_OPTIONS_TXN_CHARGE } from '../data/constants/trading-costs.js';
import { calculatePayoffAtExpiry, findBreakevens } from '../engine/payoff.js';
import { costLines } from '../tools/cost-format.js';

// Bull call spread, 1 lot of 65: buy 24500 CE at 200, sell 24700 CE at 100.
const legs: CostLeg[] = [
  { type: 'CE', strike: 24500, premium: 200, qty: 1, action: 'BUY' },
  { type: 'CE', strike: 24700, premium: 100, qty: 1, action: 'SELL' },
];
const LOT = 65;

describe('rate table', () => {
  it('picks the rate in force on the trade date', () => {
    expect(rateOn(STT_OPTION_SALE, '2026-12-24')?.rate).toBe(0.0015);
    expect(rateOn(STT_OPTION_SALE, '2026-03-31')).toBeUndefined();
    expect(rateOn(NSE_OPTIONS_TXN_CHARGE, '2026-03-01')?.rate).toBeCloseTo(0.0003553, 10);
  });
});

describe('buildCostModel', () => {
  it('computes opening costs from the dated rates', () => {
    const m = buildCostModel(legs, LOT, { exchange: 'NSE', tradeDate: '2026-12-24', brokeragePerOrder: 20 });
    // premium turnover 19,500; sold 6,500; bought 13,000
    expect(m.opening.stt).toBeCloseTo(9.75, 6);
    expect(m.opening.exchangeCharges).toBeCloseTo(6.92835, 6);
    expect(m.opening.sebiFee).toBeCloseTo(0.0195, 6);
    expect(m.opening.stampDuty).toBeCloseTo(0.39, 6);
    expect(m.opening.brokerage).toBe(40);
    expect(m.opening.gst).toBeCloseTo((40 + 6.92835 + 0.0195) * 0.18, 6);
    expect(m.opening.total).toBeCloseTo(65.538463, 5);
    expect(m.omitted).toEqual([]);
  });

  it('charges STT on exercise and the SEBI fee on notional only for in-the-money legs', () => {
    const m = buildCostModel(legs, LOT, { exchange: 'NSE', tradeDate: '2026-12-24' });
    expect(m.expiryCostsAt(24400)).toBe(0);
    // At 25,000 the long 24500 CE pays STT on 500 x 65; both legs pay the SEBI fee plus GST.
    expect(m.expiryCostsAt(25000)).toBeCloseTo(500 * 65 * 0.0015 + 2 * 25000 * 65 * 1e-6 * 1.18, 6);
  });

  it('leaves out and names rates it does not have', () => {
    const bse = buildCostModel(legs, LOT, { exchange: 'BSE', tradeDate: '2026-12-24' });
    expect(bse.opening.exchangeCharges).toBe(0);
    expect(bse.omitted).toEqual(['BSE transaction charges (each side, premium)']);

    const early = buildCostModel(legs, LOT, { exchange: 'NSE', tradeDate: '2026-02-15' });
    expect(early.opening.stt).toBe(0);
    expect(early.omitted).toContain('STT on option sale (seller, premium)');
    expect(early.omitted).toContain('NSE transaction charges (each side, premium)');
  });
});

describe('netOfCosts', () => {
  it('lowers profit, deepens loss and moves the breakeven up for a debit spread', () => {
    const gross = calculatePayoffAtExpiry(legs.map((l) => ({ ...l, expiry: '' })), { min: 24000, max: 25200, steps: 120 }, LOT);
    const m = buildCostModel(legs, LOT, { exchange: 'NSE', tradeDate: '2026-12-24' });
    const net = netOfCosts(gross, legs, LOT, m, findBreakevens);

    expect(gross.maxLoss).toBeCloseTo(-6500, 6);
    // Just above a strike a long leg is exercised and the SEBI fee on its
    // notional (about ₹1.2 with GST) applies, so the worst case is a touch
    // below gross loss minus opening costs.
    expect(net.maxLoss).toBeLessThanOrEqual(-6500 - m.opening.total);
    expect(net.maxLoss).toBeGreaterThan(-6500 - m.opening.total - 2);
    expect(net.maxProfit).toBeLessThan(gross.maxProfit);
    // Exercise STT grows with intrinsic value, so the best case after costs is at the short strike.
    expect(net.maxProfit).toBeCloseTo(gross.maxProfit - m.opening.total - m.expiryCostsAt(24700), 4);
    expect(gross.breakevens).toEqual([24600]);
    expect(net.breakevens[0]).toBeGreaterThan(24600);
    expect(net.breakevens[0]).toBeLessThan(24602);
  });

  it('keeps an unlimited side unlimited', () => {
    const longCall: CostLeg[] = [{ type: 'CE', strike: 24500, premium: 200, qty: 1, action: 'BUY' }];
    const gross = calculatePayoffAtExpiry(longCall.map((l) => ({ ...l, expiry: '' })), { min: 24000, max: 25200, steps: 60 }, LOT);
    const m = buildCostModel(longCall, LOT, { exchange: 'NSE', tradeDate: '2026-12-24' });
    const net = netOfCosts(gross, longCall, LOT, m, findBreakevens);
    expect(net.maxProfit).toBe(Infinity);
    expect(net.maxLoss).toBeLessThanOrEqual(-13000 - m.opening.total);
    expect(net.maxLoss).toBeGreaterThan(-13000 - m.opening.total - 2);
  });
});

describe('costLines', () => {
  it('reports the breakdown, the after-costs figures, what is left out and each source', () => {
    const gross = calculatePayoffAtExpiry(legs.map((l) => ({ ...l, expiry: '' })), { min: 24000, max: 25200, steps: 60 }, LOT);
    const m = buildCostModel(legs, LOT, { exchange: 'BSE', tradeDate: '2026-12-24' });
    const text = costLines(m, netOfCosts(gross, legs, LOT, m, findBreakevens), '2026-12-24', false).join('\n');
    expect(text).toContain('Opening costs:');
    expect(text).toContain('After costs: Max Profit');
    expect(text).toContain('Not included: BSE transaction charges');
    expect(text).toContain('brokerage (pass brokerage_per_order to add it)');
    expect(text).toContain('FATAX73524');
    expect(text).toContain('Art. 56A(c)(ii)');
  });
});

describe('helpers', () => {
  it('maps SENSEX and BANKEX to BSE and everything else to NSE', () => {
    expect(exchangeFor('sensex')).toBe('BSE');
    expect(exchangeFor('BANKEX')).toBe('BSE');
    expect(exchangeFor('NIFTY')).toBe('NSE');
  });
  it('gives the IST date', () => {
    expect(todayIST(new Date('2026-12-24T19:00:00Z'))).toBe('2026-12-25');
    expect(todayIST(new Date('2026-12-24T18:00:00Z'))).toBe('2026-12-24');
  });
});

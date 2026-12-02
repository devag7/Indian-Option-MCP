import { describe, it, expect } from 'vitest';
import { optionPrice } from '../engine/black-scholes.js';
import { atmIvFromQuotes, atmIvsFromBhavcopy, pickExpiry } from '../engine/atm-iv.js';
import { analyzeFutures, classifyBuildup } from '../engine/futures.js';
import { summarizeParticipants } from '../engine/participants.js';
import { analyzePosition, yearsUntil, type PositionLeg } from '../engine/position.js';
import { parseParticipantOI, type FoBhavRow, type NseArchives } from '../data/providers/nse-archives.js';
import { IvHistory } from '../data/iv-history.js';

const row = (p: Partial<FoBhavRow>): FoBhavRow => ({
  symbol: 'NIFTY', instrument: 'IDO', expiry: '2026-12-29', strike: 0, optionType: '',
  open: 0, high: 0, low: 0, close: 0, prevClose: 0, settle: 0, underlying: 26000,
  openInterest: 0, changeInOI: 0, volume: 10, lotSize: 65, ...p,
});

describe('atm-iv', () => {
  it('picks the nearest expiry at least 7 days out', () => {
    expect(pickExpiry(['2026-12-02', '2026-12-08', '2026-12-29'], '2026-12-01')).toBe('2026-12-08');
    expect(pickExpiry(['2026-12-02', '2026-12-05'], '2026-12-01')).toBe('2026-12-05');
  });

  it('recovers the IV that priced the options', () => {
    const t = 28 / 365;
    const quotes = [25800, 25900, 26000, 26100, 26200].map((k) => ({
      strike: k,
      ce: optionPrice(26000, k, t, 0.07, 0.15, 0, 'CE'),
      pe: optionPrice(26000, k, t, 0.07, 0.15, 0, 'PE'),
    }));
    const res = atmIvFromQuotes(quotes, 26000, t)!;
    expect(res.strike).toBe(26000);
    expect(res.iv).toBeCloseTo(0.15, 3);
  });

  it('computes per-underlying ATM IV from a bhavcopy and skips untraded strikes', () => {
    const t = (Date.parse('2026-12-29T10:00:00Z') - Date.parse('2026-12-01T10:00:00Z')) / (365 * 86_400_000);
    const rows: FoBhavRow[] = [];
    for (const k of [25900, 26000, 26100]) {
      rows.push(row({ strike: k, optionType: 'CE', close: optionPrice(26000, k, t, 0.07, 0.2, 0, 'CE') }));
      rows.push(row({ strike: k, optionType: 'PE', close: optionPrice(26000, k, t, 0.07, 0.2, 0, 'PE') }));
    }
    rows.push(row({ strike: 26050, optionType: 'CE', close: 1, volume: 0 })); // stale, ignored
    const out = atmIvsFromBhavcopy({ date: '2026-12-01', rows });
    expect(out['NIFTY']!.iv).toBeCloseTo(20, 0);
    expect(out['NIFTY']!.strike).toBe(26000);
  });
});

describe('futures', () => {
  it('classifies build-up from price and OI change', () => {
    expect(classifyBuildup(1, 1)).toBe('Long build-up');
    expect(classifyBuildup(-1, 1)).toBe('Short build-up');
    expect(classifyBuildup(1, -1)).toBe('Short covering');
    expect(classifyBuildup(-1, -1)).toBe('Long unwinding');
  });

  it('reports basis, carry, OI in contracts and rollover', () => {
    const rows = [
      row({ instrument: 'IDF', expiry: '2026-12-29', close: 26100, prevClose: 26000, openInterest: 65 * 900, changeInOI: 65 * 10 }),
      row({ instrument: 'IDF', expiry: '2027-01-25', close: 26250, prevClose: 26300, openInterest: 65 * 100, changeInOI: 65 * 5 }),
      row({ instrument: 'IDO', expiry: '2026-12-29', strike: 26000, optionType: 'CE', close: 200 }),
    ];
    const a = analyzeFutures(rows, 'NIFTY', '2026-12-01');
    expect(a.contracts).toHaveLength(2);
    expect(a.contracts[0]!.basis).toBe(100);
    expect(a.contracts[0]!.openInterest).toBe(900);
    expect(a.contracts[0]!.buildup).toBe('Long build-up');
    expect(a.contracts[1]!.buildup).toBe('Short build-up');
    expect(a.contracts[0]!.annualisedCarry).toBeCloseTo((100 / 26000) * (365 / 28) * 100, 1);
    expect(a.rolloverPct).toBe(10);
  });

  it('rejects symbols without futures', () => {
    expect(() => analyzeFutures([], 'XYZ', '2026-12-01')).toThrow(/no futures/);
  });
});

describe('participant OI', () => {
  const csv = (fiiLong: number) => [
    '""Participant wise Open Interest (no. of contracts) in Equity Derivatives as on Dec 01, 2026"",,,,,,,,,,,,,,',
    'Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short       ,Option Index Call Long,Option Index Put Long,Option Index Call Short,Option Index Put Short,Option Stock Call Long,Option Stock Put Long,Option Stock Call Short,Option Stock Put Short,Total Long Contracts      ,Total Short Contracts',
    'Client,153379,81334,3087169,243110,2217099,1928561,2187213,2329371,1640330,672649,924675,803709,9699187,6569412',
    `FII,${fiiLong},124195,3442841,2550372,436149,662702,500292,395362,192562,220958,241262,185089,4994290,3996572`,
    'TOTAL,277725,277725,7520049,7520049,3349171,3367746,3349171,3367746,2649779,1729586,2649779,1729586,18894057,18894057',
  ].join('\r\n');

  it('parses past the title line and drops the TOTAL row', () => {
    const p = parseParticipantOI(csv(39078), '2026-12-01');
    expect(p.rows.map((r) => r.category)).toEqual(['Client', 'FII']);
    expect(p.rows[1]!.futIndexShort).toBe(124195);
    expect(p.rows[0]!.totalShort).toBe(6569412);
  });

  it('summarises nets and day-over-day change', () => {
    const today = parseParticipantOI(csv(39078), '2026-12-01');
    const prev = parseParticipantOI(csv(29078), '2026-11-30');
    const fii = summarizeParticipants(today, prev).find((r) => r.category === 'FII')!;
    expect(fii.indexFutNet).toBe(39078 - 124195);
    expect(fii.indexFutNetChange).toBe(10000);
    expect(fii.indexFutLongPct).toBeCloseTo(23.9, 1);
    expect(fii.indexPutNet).toBe(662702 - 395362);
    expect(summarizeParticipants(today)[0]!.indexFutNetChange).toBeNull();
  });
});

describe('analyze_position engine', () => {
  const now = Date.parse('2026-12-01T05:00:00Z');
  const leg = (p: Partial<PositionLeg>): PositionLeg => ({
    type: 'CE', strike: 26000, expiry: '2026-12-08', action: 'BUY', units: 65,
    entryPrice: 100, currentPrice: 100, iv: 0.15, ...p,
  });

  it('long call: breakeven strike + premium, capped loss, open upside', () => {
    const r = analyzePosition([leg({})], 26000, now);
    expect(r.breakevens).toHaveLength(1);
    expect(r.breakevens[0]).toBeCloseTo(26100, 0);
    expect(r.maxLoss).toBeCloseTo(-6500, 0);
    expect(r.maxProfit).toBeNull();
    expect(r.delta).toBeGreaterThan(0);
    expect(r.theta).toBeLessThan(0);
  });

  it('short straddle: two breakevens, capped profit, short vega', () => {
    const r = analyzePosition(
      [leg({ action: 'SELL', entryPrice: 200 }), leg({ type: 'PE', action: 'SELL', entryPrice: 180 })],
      26000, now,
    );
    expect(r.breakevens).toHaveLength(2);
    expect(r.breakevens[0]).toBeCloseTo(25620, 0);
    expect(r.breakevens[1]).toBeCloseTo(26380, 0);
    expect(r.maxProfit).toBeCloseTo(380 * 65, 0);
    expect(r.maxLoss).toBeNull();
    expect(r.vega).toBeLessThan(0);
    expect(r.sameExpiry).toBe(true);
  });

  it('covered call with a later future is not reported as unlimited upside', () => {
    const r = analyzePosition(
      [leg({ action: 'SELL' }), leg({ type: 'FUT', strike: 0, expiry: '2026-12-29', entryPrice: 26100, currentPrice: 26100, iv: 0 })],
      26000, now,
    );
    expect(r.sameExpiry).toBe(false);
    expect(r.maxProfit).not.toBeNull();
    expect(r.legs[1]!.delta).toBeCloseTo(65, 0);
  });

  it('years until expiry floors at an hour', () => {
    expect(yearsUntil('2026-11-01', now)).toBeCloseTo(1 / (365 * 24), 8);
  });
});

describe('IvHistory', () => {
  it('builds a series from bhavcopies, keeps only ATM IVs, and reports partial coverage', async () => {
    const t = (d: string) => (Date.parse('2026-12-29T10:00:00Z') - Date.parse(`${d}T10:00:00Z`)) / (365 * 86_400_000);
    let fetches = 0;
    const fake = {
      fetchFoBhavcopyTransient: async (day: string) => {
        fetches++;
        const rows: FoBhavRow[] = [];
        for (const k of [25900, 26000, 26100]) {
          rows.push(row({ strike: k, optionType: 'CE', close: optionPrice(26000, k, t(day), 0.07, 0.18, 0, 'CE') }));
          rows.push(row({ strike: k, optionType: 'PE', close: optionPrice(26000, k, t(day), 0.07, 0.18, 0, 'PE') }));
        }
        return { date: day, rows };
      },
    } as unknown as NseArchives;
    const h = new IvHistory(fake, null);
    const from = new Date('2026-12-01T12:00:00Z');
    const full = await h.getSeries('NIFTY', 10, 60_000, from);
    expect(full.partial).toBe(false);
    expect(full.points).toHaveLength(10);
    expect(full.points[0]!.iv).toBeCloseTo(18, 0);
    expect(full.points[0]!.date < full.points[9]!.date).toBe(true);

    const before = fetches;
    const again = await h.getSeries('NIFTY', 10, 60_000, from);
    expect(fetches).toBe(before); // served from memory
    expect(again.points).toHaveLength(10);

    const cold = new IvHistory(fake, null);
    const partial = await cold.getSeries('NIFTY', 30, -1, from);
    expect(partial.partial).toBe(true);
    expect(partial.sessionsLoaded).toBeLessThan(30);
  });
});

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { OptionChainData, OptionData } from '../data/providers/base.provider.js';

// No network: SENSEX lots come from a stub that follows the BSE file (20 now, 25 from the 7 Jan 2027 series).
vi.mock('../data/providers/bse-archives.js', async (orig) => ({
  ...(await orig<typeof import('../data/providers/bse-archives.js')>()),
  bseArchives: {
    getLotSize: async (_s: string, expiry?: string) => ({ lotSize: expiry && expiry >= '2027-01-07' ? 25 : 20, asOf: '2026-12-14' }),
  },
}));

const { registerAnalyticsTools } = await import('../tools/analytics-tools.js');
const { registerGexTools } = await import('../tools/gex-tools.js');

const spot = 84_600;
const expiries = ['2026-12-17', '2027-01-07'];

const side = (strike: number, type: 'CE' | 'PE', expiry: string): OptionData => ({
  strikePrice: strike, expiryDate: expiry, optionType: type, lastPrice: 500,
  change: 0, pChange: 0, openInterest: 1_000, changeinOpenInterest: 0, totalTradedVolume: 10,
  impliedVolatility: 15, bidQty: 0, bidPrice: 0, askQty: 0, askPrice: 0, underlyingValue: spot,
});

async function getChain(_symbol: string, expiry?: string): Promise<OptionChainData> {
  const e = expiry ?? expiries[0]!;
  return {
    symbol: 'SENSEX', underlyingValue: spot, expiryDate: e, expiryDates: expiries, strikePrices: [84_500, 84_600],
    rows: [84_500, 84_600].map((k) => ({ strikePrice: k, expiryDate: e, CE: side(k, 'CE', e), PE: side(k, 'PE', e) })),
    timestamp: '2026-12-14T15:30:00+05:30', totalCEOpenInterest: 0, totalPEOpenInterest: 0, totalCEVolume: 0, totalPEVolume: 0, source: 'eod',
  } as OptionChainData;
}

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
const handlers = new Map<string, Handler>();
const fakeServer = { tool: (name: string, _d: string, _s: unknown, h: Handler) => { handlers.set(name, h); } };
registerAnalyticsTools(fakeServer as never, getChain);
registerGexTools(fakeServer as never, getChain);

describe('analyze_position: lot size per leg expiry', () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-15T06:30:00Z')); });
  afterAll(() => { vi.useRealTimers(); });

  const pnl = (out: string, leg: number): number => {
    const m = out.split('\n').find((l) => l.trimStart().startsWith(`${leg}.`))!.match(/P&L (-?)₹([\d,.]+)/)!;
    return (m[1] ? -1 : 1) * Number(m[2]!.replace(/,/g, ''));
  };

  it('a Jan 2027 leg uses lot 25, a Dec 2026 leg lot 20', async () => {
    const out = (await handlers.get('analyze_position')!({
      symbol: 'SENSEX',
      legs: [
        { type: 'CE', strike: 84_600, expiry: '2026-12-17', action: 'BUY', lots: 1, entry_price: 400 },
        { type: 'CE', strike: 84_600, expiry: '2027-01-07', action: 'BUY', lots: 1, entry_price: 400 },
      ],
    })).content[0]!.text;
    expect(pnl(out, 1)).toBe(100 * 20); // mark 500 - entry 400, 1 lot of 20
    expect(pnl(out, 2)).toBe(100 * 25); // the same 1 lot is 25 units in the new series
    expect(out).toContain('lot 20 / 25 by expiry');
    expect(out).toMatch(/BUY\s+1 lot CE 84,?600 2027-01-07/);
  });

  it('a position in one series shows that series lot in the header', async () => {
    const out = (await handlers.get('analyze_position')!({
      symbol: 'SENSEX',
      legs: [{ type: 'PE', strike: 84_500, expiry: '2027-01-07', action: 'SELL', lots: 2, entry_price: 600 }],
    })).content[0]!.text;
    expect(out).toContain('| lot 25');
    expect(pnl(out, 1)).toBe(100 * 2 * 25);
  });
});

describe('gex_levels and pin_risk refuse BSE underlyings with their own reason', () => {
  for (const tool of ['gex_levels', 'pin_risk']) {
    for (const sym of ['SENSEX', 'BANKEX']) {
      it(`${tool} ${sym}`, async () => {
        const r = await handlers.get(tool)!({ symbol: sym });
        expect(r.isError).toBe(true);
        expect(r.content[0]!.text).toMatch(/end-of-day only \(BSE has no free live feed\)/);
        expect(r.content[0]!.text).not.toMatch(/Single-stock/);
      });
    }
  }
  it('a single stock still gets the single-stock reason', async () => {
    const r = await handlers.get('gex_levels')!({ symbol: 'RELIANCE' });
    expect(r.content[0]!.text).toMatch(/Single-stock/);
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { OptionChainData, OptionData } from '../data/providers/base.provider.js';

// No network: lot size comes from a stub, and the chain from a fixture.
vi.mock('../data/providers/nse-archives.js', () => ({
  nseArchives: {
    getLotSize: async () => ({ lotSize: 75 }),
    latestFoBhavcopy: async () => { throw new Error('offline'); },
  },
}));

const { registerAnalyticsTools } = await import('../tools/analytics-tools.js');

const spot = 25_000;
const expiries = ['2026-12-24', '2026-12-31'];

function side(strike: number, type: 'CE' | 'PE', expiry: string): OptionData {
  const intrinsic = Math.max(0, type === 'CE' ? spot - strike : strike - spot);
  return {
    strikePrice: strike, expiryDate: expiry, optionType: type, lastPrice: intrinsic + 100,
    change: 0, pChange: 0, openInterest: 1_000, changeinOpenInterest: 0, totalTradedVolume: 10,
    impliedVolatility: 15, bidQty: 0, bidPrice: 0, askQty: 0, askPrice: 0, underlyingValue: spot,
  };
}

async function getChain(_symbol: string, expiry?: string): Promise<OptionChainData> {
  const e = expiry ?? expiries[0]!;
  const strikes = [24_800, 24_900, 25_000, 25_100, 25_200];
  return {
    symbol: 'NIFTY', underlyingValue: spot, expiryDate: e, expiryDates: expiries, strikePrices: strikes,
    rows: strikes.map((k) => ({ strikePrice: k, expiryDate: e, CE: side(k, 'CE', e), PE: side(k, 'PE', e) })),
    timestamp: '2026-12-17T12:00:00+05:30', totalCEOpenInterest: 0, totalPEOpenInterest: 0, totalCEVolume: 0, totalPEVolume: 0, source: 'live',
  } as OptionChainData;
}

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
const handlers = new Map<string, Handler>();
const fakeServer = { tool: (name: string, _d: string, _s: unknown, h: Handler) => { handlers.set(name, h); } };
registerAnalyticsTools(fakeServer as never, getChain);

describe('analyze_broker_positions tool', () => {
  it('turns broker rows into legs: sign to BUY/SELL, units to lots, monthly symbol to the last expiry of the month', async () => {
    const positions = JSON.stringify({ data: { net: [
      { tradingsymbol: 'NIFTY26DEC25100CE', quantity: -150, average_price: 120 },
      { tradingsymbol: 'NIFTY26D2424900PE', quantity: 75, average_price: 90 },
      { tradingsymbol: 'INFY', quantity: 5, average_price: 1500 },
    ] } });
    const out = (await handlers.get('analyze_broker_positions')!({ positions })).content[0]!.text;
    expect(out).toContain('2 open F&O rows across 1 underlying');
    expect(out).toMatch(/SELL 2 lot CE 25,?100 2026-12-31/);
    expect(out).toMatch(/BUY\s+1 lot PE 24,?900 2026-12-24/);
    expect(out).toContain('Skipped 1 row');
    expect(out).toContain('Mark-to-market P&L');
  });

  it('lists a weekly contract whose date is not listed instead of guessing', async () => {
    const positions = JSON.stringify([{ tradingsymbol: 'NIFTY26D1724900PE', quantity: 75, average_price: 90 }]);
    const out = (await handlers.get('analyze_broker_positions')!({ positions })).content[0]!.text;
    expect(out).toContain('Not analysed');
    expect(out).toContain('NIFTY26D1724900PE');
  });

  it('errors clearly when nothing is an open F&O position', async () => {
    const positions = JSON.stringify([{ tradingsymbol: 'INFY', quantity: 5, average_price: 1500 }]);
    await expect(handlers.get('analyze_broker_positions')!({ positions })).rejects.toThrow(/No open NSE F&O positions/);
  });
});

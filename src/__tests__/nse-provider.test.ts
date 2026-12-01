import { describe, it, expect, vi, afterEach } from 'vitest';
import { NSEProvider } from '../data/providers/nse.provider.js';
import { NseArchives } from '../data/providers/nse-archives.js';

class FastNSE extends NSEProvider {
  constructor() {
    // Isolated archives: global fetch (stubbed per test), no disk cache.
    const archives = new NseArchives((url) => fetch(url), null);
    archives.retryDelayMs = 0;
    super(archives);
    this.minRequestGapMs = 0;
    this.backoffMs = 0;
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const page = () =>
  new Response('<html></html>', { status: 200, headers: { 'set-cookie': 'nsit=abc; Path=/' } });

const V3 = {
  records: {
    underlyingValue: 26150.5,
    timestamp: '30-Nov-2026 15:30:00',
    data: [
      { strikePrice: 26100, expiryDates: '01-Dec-2026',
        CE: { lastPrice: 120, openInterest: 5000, impliedVolatility: 11.2, changeinOpenInterest: 300 },
        PE: { lastPrice: 70, openInterest: 9000, impliedVolatility: 12.1 } },
      { strikePrice: 26200, expiryDates: '01-Dec-2026',
        CE: { lastPrice: 60, openInterest: 8000 }, PE: { lastPrice: 110, openInterest: 4000 } },
    ],
  },
};

function mockFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (!url.includes('/api/')) return page();
    const hit = Object.keys(routes).find((k) => url.includes(k));
    return hit ? routes[hit]!() : json({}, 404);
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('NSEProvider', () => {
  it('uses contract-info + option-chain-v3 and maps rows', async () => {
    const calls = mockFetch({
      'option-chain-contract-info': () => json({ expiryDates: ['01-Dec-2026', '08-Dec-2026'] }),
      'option-chain-v3': () => json(V3),
    });
    const p = new FastNSE();
    await p.initialize();
    const chain = await p.getOptionChain('nifty');

    expect(calls.some((u) => u.includes('/option-chain-v3?type=Indices&symbol=NIFTY&expiry=01-Dec-2026'))).toBe(true);
    expect(calls.some((u) => u.endsWith('/option-chain'))).toBe(true); // warm-up page
    expect(chain.expiryDate).toBe('2026-12-01');
    expect(chain.expiryDates).toEqual(['2026-12-01', '2026-12-08']);
    expect(chain.underlyingValue).toBe(26150.5);
    expect(chain.rows).toHaveLength(2);
    expect(chain.rows[0]!.CE!.impliedVolatility).toBe(11.2);
    expect(chain.totalPEOpenInterest).toBe(13000);
  });

  it('requests the asked expiry in NSE format and rejects unlisted ones', async () => {
    const calls = mockFetch({
      'option-chain-contract-info': () => json({ expiryDates: ['01-Dec-2026', '08-Dec-2026'] }),
      'option-chain-v3': () => json({ records: { ...V3.records, data: V3.records.data.map((r) => ({ ...r, expiryDates: '08-Dec-2026' })) } }),
      'liveEquity-derivatives': () => json({ data: [] }),
    });
    const p = new FastNSE();
    await p.initialize();
    const chain = await p.getOptionChain('NIFTY', '2026-12-08');
    expect(calls.some((u) => u.includes('expiry=08-Dec-2026'))).toBe(true);
    expect(chain.expiryDate).toBe('2026-12-08');
    await expect(p.getOptionChain('NIFTY', '2026-12-09')).rejects.toThrow(/not listed/);
  });

  it('getExpiryDates uses contract-info directly', async () => {
    mockFetch({ 'option-chain-contract-info': () => json({ records: { expiryDates: ['23-Nov-2026'] } }) });
    const p = new FastNSE();
    await p.initialize();
    expect(await p.getExpiryDates('NIFTY')).toEqual(['2026-11-23']);
  });

  it('falls back to the derivatives feed when v3 and legacy fail', async () => {
    mockFetch({
      'liveEquity-derivatives': () => json({
        timestamp: 'now',
        data: [
          { underlying: 'NIFTY', instrumentType: 'OPTIDX', expiryDate: '01-Dec-2026', optionType: 'Call', strikePrice: 26100, lastPrice: 120, openInterest: 10, underlyingValue: 26150 },
          { underlying: 'NIFTY', instrumentType: 'OPTIDX', expiryDate: '01-Dec-2026', optionType: 'Put', strikePrice: 26100, lastPrice: 70, openInterest: 20, underlyingValue: 26150 },
        ],
      }),
    });
    const p = new FastNSE();
    await p.initialize();
    const chain = await p.getOptionChain('NIFTY');
    expect(chain.rows).toHaveLength(1);
    expect(chain.rows[0]!.PE!.openInterest).toBe(20);
  });

  it('explains IP blocking instead of blaming maintenance', async () => {
    mockFetch({
      'option-chain': () => json({}, 403),
      'liveEquity-derivatives': () => json({}, 403),
    });
    const p = new FastNSE();
    await p.initialize();
    await expect(p.getOptionChain('NIFTY')).rejects.toThrow(/refusing this connection.*DATA_PROVIDER=zerodha/s);
  });

  it('retries without session cookies when requests carrying them fail, and keeps that mode', async () => {
    const sent: Array<{ url: string; cookie: string | undefined }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const cookie = (init?.headers as Record<string, string> | undefined)?.Cookie;
      sent.push({ url, cookie });
      if (!url.includes('/api/')) return page();
      // Edge node resets any request that carries the session cookies.
      if (cookie) throw new TypeError('fetch failed');
      if (url.includes('option-chain-contract-info')) return json({ expiryDates: ['01-Dec-2026'] });
      if (url.includes('option-chain-v3')) return json(V3);
      return json({}, 404);
    }));
    const p = new FastNSE();
    await p.initialize();
    const chain = await p.getOptionChain('NIFTY');
    expect(chain.rows).toHaveLength(2);
    expect(chain.dataNote).toBeUndefined();
    const api = sent.filter((c) => c.url.includes('/api/'));
    expect(api[0]!.cookie).toBe('nsit=abc'); // first try uses the session
    expect(api.slice(1).every((c) => c.cookie === undefined)).toBe(true); // then cookieless, sticky
    expect(api).toHaveLength(3); // contract-info (cookie), contract-info, v3
  });

  it('does not treat a 403 on the home page as a block when the API answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('nseindia.com/')) return new Response('denied', { status: 403 });
      if (!url.includes('/api/')) return page();
      if (url.includes('option-chain-contract-info')) return json({ expiryDates: ['01-Dec-2026'] });
      if (url.includes('option-chain-v3')) return json(V3);
      return json({}, 404);
    }));
    const p = new FastNSE();
    await p.initialize();
    const chain = await p.getOptionChain('NIFTY');
    expect(chain.rows).toHaveLength(2);
  });

  it('short-circuits the live API after a block so fallbacks answer fast', async () => {
    const calls = mockFetch({ 'option-chain': () => json({}, 403), 'liveEquity-derivatives': () => json({}, 403) });
    const p = new FastNSE();
    await p.initialize();
    await p.getOptionChain('NIFTY').catch(() => undefined);
    const apiCallsAfterFirst = calls.filter((u) => u.includes('/api/')).length;
    await p.getOptionChain('NIFTY').catch(() => undefined);
    expect(calls.filter((u) => u.includes('/api/')).length).toBe(apiCallsAfterFirst);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { BseArchives, bseArchives, isBseSymbol, parseBseFoBhavcopy } from '../data/providers/bse-archives.js';
import { buildEodOptionChain } from '../data/providers/eod-option-chain.js';
import { NSEProvider } from '../data/providers/nse.provider.js';
import { resolveLotSize } from '../data/lot-size.js';

const HEADER =
  'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4';
/** One row in the layout of BSE's BhavCopy_BSE_FO file (values from the 14 Dec 2026 file, trimmed). */
const row = (sym: string, tp: string, exp: string, k: number, ot: string, close: number, oi: number, vol: number, lot: number, und = 84602.55) =>
  `2026-12-14,2026-12-14,FO,BSE,${tp},1,,${sym},,${exp},${exp},${k.toFixed(2)},${ot},${sym}X,0,0,0,${close},${close},0,${und},${close},${oi},${oi / 2},${vol},1000,10,F1,${lot},,,,,`;

const CSV = [
  HEADER,
  row('SENSEX', 'IDO', '2026-12-17', 84500, 'CE', 420, 200_000, 4_000_000, 20),
  row('SENSEX', 'IDO', '2026-12-17', 84500, 'PE', 560, 565_880, 14_053_880, 20),
  row('SENSEX', 'IDO', '2026-12-17', 84600, 'CE', 360, 100_000, 2_000_000, 20),
  row('SENSEX', 'IDO', '2026-12-17', 84600, 'PE', 610, 80_000, 1_000_000, 20),
  row('SENSEX', 'IDO', '2026-12-17', 99000, 'CE', 0.05, 0, 0, 20), // dead strike
  row('SENSEX', 'IDO', '2026-12-14', 84600, 'CE', 5, 100, 100, 20), // settled today
  row('SENSEX', 'IDO', '2027-01-07', 84600, 'CE', 900, 250_000, 500_000, 25),
  row('SENSEX', 'IDF', '2026-12-31', 0, '', 84740.9, 100, 100, 20),
  row('BANKEX', 'IDO', '2026-12-31', 62000, 'CE', 800, 3_000, 60_000, 30, 61500),
  row('RELIANCE', 'STO', '2026-12-29', 1380, 'CE', 30, 100, 100, 500, 1382.6),
].join('\n');

describe('BSE F&O bhavcopy', () => {
  const bhav = parseBseFoBhavcopy(CSV, '2026-12-14');

  it('reads rows and converts volume from units to contracts', () => {
    const pe = bhav.rows.find((r) => r.symbol === 'SENSEX' && r.strike === 84500 && r.optionType === 'PE')!;
    expect(pe.volume).toBe(702_694); // 14,053,880 units / lot 20
    expect(pe.openInterest).toBe(565_880); // OI stays in units, like NSE's
    expect(pe.lotSize).toBe(20);
    expect(pe.underlying).toBe(84602.55);
  });

  it('builds a SENSEX chain: OI in lots, settled and dead rows dropped, IV solved, BSE named in the note', () => {
    const chain = buildEodOptionChain(bhav, 'SENSEX', undefined, 'BSE');
    expect(chain.expiryDate).toBe('2026-12-17');
    expect(chain.expiryDates).toEqual(['2026-12-17', '2027-01-07']);
    expect(chain.underlyingValue).toBe(84602.55);
    expect(chain.strikePrices).toEqual([84500, 84600]);
    const k = chain.rows.find((r) => r.strikePrice === 84500)!;
    expect(k.PE!.openInterest).toBe(28_294); // 565,880 / 20
    expect(k.PE!.impliedVolatility).toBeGreaterThan(5);
    expect(k.CE!.impliedVolatility).toBeGreaterThan(5);
    expect(chain.source).toBe('eod');
    expect(chain.dataNote).toMatch(/official BSE F&O bhavcopy/);
    expect(chain.dataNote).not.toMatch(/NSE/);
  });

  it('keeps NSE wording by default', () => {
    const nse = buildEodOptionChain({ date: '2026-12-14', rows: bhav.rows.map((r) => ({ ...r, symbol: r.symbol === 'SENSEX' ? 'NIFTY' : r.symbol })) }, 'NIFTY');
    expect(nse.dataNote).toMatch(/official NSE F&O bhavcopy/);
  });

  it('knows which symbols are BSE-only', () => {
    expect(isBseSymbol('sensex')).toBe(true);
    expect(isBseSymbol('BANKEX')).toBe(true);
    expect(isBseSymbol('NIFTY')).toBe(false);
  });
});

describe('BseArchives download', () => {
  const ok = (body: string) => new Response(body, { status: 200 });
  const make = (f: () => Response) => {
    const a = new BseArchives(async () => f());
    a.retryDelayMs = 1;
    return a;
  };

  it('parses a published file', async () => {
    const a = make(() => ok(CSV));
    const b = await a.getFoBhavcopy('2026-12-14');
    expect(b?.rows.length).toBe(10);
  });
  it('treats 404 and an HTML page served with 200 as "no file"', async () => {
    expect(await make(() => new Response('nope', { status: 404 })).getFoBhavcopy('2026-12-13')).toBeNull();
    expect(await make(() => ok('<html>error</html>')).getFoBhavcopy('2026-12-13')).toBeNull();
  });
  it('throws (and does not cache) a throttled past day instead of calling it missing', async () => {
    let calls = 0;
    let status = 403;
    const a = make(() => (calls++, status === 403 ? new Response('denied', { status }) : ok(CSV)));
    await expect(a.getFoBhavcopy('2026-12-10')).rejects.toThrow(/HTTP 403/);
    expect(calls).toBe(3);
    status = 200;
    expect((await a.getFoBhavcopy('2026-12-10'))?.rows.length).toBe(10);
  });
  it('gives the lot of the requested expiry, nearest otherwise', async () => {
    const a = make(() => ok(CSV));
    vi.spyOn(a, 'latestFoBhavcopy').mockResolvedValue(parseBseFoBhavcopy(CSV, '2026-12-14'));
    expect((await a.getLotSize('SENSEX'))?.lotSize).toBe(20);
    expect((await a.getLotSize('SENSEX', '2027-01-07'))?.lotSize).toBe(25);
    expect((await a.getLotSize('SENSEX', '2030-01-01'))?.lotSize).toBe(20);
  });
});

describe('SENSEX through the provider', () => {
  it('serves the chain from BSE without calling NSE, and answers expiries and spot from it', async () => {
    vi.spyOn(bseArchives, 'latestFoBhavcopy').mockResolvedValue(parseBseFoBhavcopy(CSV, '2026-12-14'));
    const p = new NSEProvider();
    const nse = vi.spyOn(p as never, 'nseFetch' as never);
    const chain = await p.getOptionChain('sensex', '2027-01-07');
    expect(chain.symbol).toBe('SENSEX');
    expect(chain.expiryDate).toBe('2027-01-07');
    expect(await p.getExpiryDates('SENSEX')).toEqual(['2026-12-17', '2027-01-07']);
    expect(await p.getSpotPrice('SENSEX')).toBe(84602.55);
    expect(nse).not.toHaveBeenCalled();
  });
  it('lot size follows the chain expiry', async () => {
    vi.spyOn(bseArchives, 'latestFoBhavcopy').mockResolvedValue(parseBseFoBhavcopy(CSV, '2026-12-14'));
    expect(await resolveLotSize('SENSEX')).toBe(20);
    expect(await resolveLotSize('SENSEX', '2027-01-07')).toBe(25);
  });
});

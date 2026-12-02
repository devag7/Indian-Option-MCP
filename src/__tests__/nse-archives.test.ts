import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { NseArchives, unzipFirstEntry, parseCsv } from '../data/providers/nse-archives.js';
import { buildEodOptionChain } from '../data/providers/eod-option-chain.js';
import { closeToCloseVol, parkinsonVol, percentileRank, interpretIvHv } from '../engine/historical-volatility.js';

/** Build a single-entry ZIP (deflate) like NSE's bhavcopy files. */
function zip(name: string, content: string): Buffer {
  const data = Buffer.from(content);
  const comp = deflateRawSync(data);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(comp.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, Buffer.from(name), comp]);
}

const FO_HEADER =
  'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4';
const fo = (sym: string, tp: string, exp: string, k: number, ot: string, close: number, oi: number, und: number, lot: number) =>
  `2026-11-27,2026-11-27,FO,NSE,${tp},1,,${sym},,${exp},${exp},${k},${ot},X,0,0,0,${close},0,0,${und},${close},${oi},10,${oi ? 100 : 0},0,0,F1,${lot},,,,,`;

const FO_CSV = [
  FO_HEADER,
  fo('NIFTY', 'IDO', '2026-12-01', 25600, 'CE', 120, 5000, 25607.2, 65),
  fo('NIFTY', 'IDO', '2026-12-01', 25600, 'PE', 105, 7000, 25607.2, 65),
  fo('NIFTY', 'IDO', '2026-12-01', 25700, 'CE', 70, 9000, 25607.2, 65),
  fo('NIFTY', 'IDO', '2026-12-01', 25700, 'PE', 160, 3000, 25607.2, 65),
  fo('NIFTY', 'IDO', '2026-12-01', 30000, 'CE', 0.05, 0, 25607.2, 65), // dead strike
  fo('NIFTY', 'IDO', '2026-12-29', 25600, 'CE', 300, 100, 25607.2, 65),
  fo('NIFTY', 'IDF', '2026-12-29', 0, '', 25700, 100, 25607.2, 65),
  fo('RELIANCE', 'STO', '2026-12-29', 1380, 'CE', 30, 100, 1382.6, 500),
].join('\n');

const IDX_CSV = (day: string, close: number) =>
  'Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value,Points Change,Change(%),Volume,Turnover (Rs. Cr.),P/E,P/B,Div Yield\n' +
  `Nifty 50,${day},${close - 50},${close + 80},${close - 90},${close},10,0.1,1,1,20,3,1\n` +
  `India VIX,${day},16,17,15,16.55,-0.29,-1.72,-,-,-,-,-\n`;

function archivesWith(files: Record<string, () => Response>) {
  const seen: string[] = [];
  const a = new NseArchives(async (url) => {
    seen.push(url);
    const key = Object.keys(files).find((k) => url.endsWith(k));
    return key ? files[key]!() : new Response('missing', { status: 403 });
  }, null);
  a.retryDelayMs = 0;
  return { a, seen };
}

describe('archive parsing', () => {
  it('unzips a deflate entry and parses CSV', () => {
    const csv = unzipFirstEntry(zip('x.csv', 'A,B\n1,2\n')).toString();
    expect(parseCsv(csv)).toEqual([{ A: '1', B: '2' }]);
  });
});

describe('NseArchives', () => {
  const now = new Date('2026-11-30T05:00:00Z'); // Mon 10:30 IST, today's files not out

  it('finds the latest published F&O bhavcopy, skipping 403s, and reads live lot sizes', async () => {
    const { a } = archivesWith({ 'BhavCopy_NSE_FO_0_0_0_20261127_F_0000.csv.zip': () => new Response(zip('fo.csv', FO_CSV)) });
    const bhav = await a.latestFoBhavcopy(now);
    expect(bhav.date).toBe('2026-11-27');
    expect(bhav.rows).toHaveLength(8);
  });

  it('retries a throttled (403) past-day file before giving up', async () => {
    let hits = 0;
    const a = new NseArchives(async (url) => {
      if (!url.includes('ind_close_all_27112026')) return new Response('', { status: 404 });
      hits++;
      return hits < 2 ? new Response('', { status: 403 }) : new Response(IDX_CSV('27-11-2026', 25607.2));
    }, null);
    a.retryDelayMs = 0;
    const bars = await a.getDailyBars('NIFTY', 1, now);
    expect(hits).toBe(2);
    expect(bars[0]).toMatchObject({ date: '2026-11-27', close: 25607.2 });
  });

  it('marks gaps so volatility skips multi-day returns', async () => {
    const { a } = archivesWith({
      'ind_close_all_27112026.csv': () => new Response(IDX_CSV('27-11-2026', 103)),
      'ind_close_all_25112026.csv': () => new Response(IDX_CSV('25-11-2026', 101)),
      'ind_close_all_23112026.csv': () => new Response(IDX_CSV('23-11-2026', 100)),
      // 26 Nov missing (403 every time) → gap before the 27th
    });
    const { bars, gaps } = await a.getDailyBarsWithGaps('NIFTY', 3, now);
    expect(bars.map((b) => b.date)).toEqual(['2026-11-23', '2026-11-25', '2026-11-27']);
    expect(gaps).toEqual(['2026-11-26']);
    expect(bars[2]!.gapBefore).toBe(true);
  });
});

describe('EOD option chain', () => {
  const bhav = { date: '2026-11-27', rows: [] as never[] };
  it('builds the nearest-expiry chain with solved IV in percent and drops dead strikes', async () => {
    const { a } = archivesWith({ 'BhavCopy_NSE_FO_0_0_0_20261127_F_0000.csv.zip': () => new Response(zip('fo.csv', FO_CSV)) });
    const real = await a.latestFoBhavcopy(new Date('2026-11-30T05:00:00Z'));
    const chain = buildEodOptionChain(real, 'NIFTY');
    expect(chain.source).toBe('eod');
    expect(chain.expiryDate).toBe('2026-12-01');
    expect(chain.expiryDates).toEqual(['2026-12-01', '2026-12-29']);
    expect(chain.rows.map((r) => r.strikePrice)).toEqual([25600, 25700]);
    const iv = chain.rows[0]!.CE!.impliedVolatility;
    expect(iv).toBeGreaterThan(5);
    expect(iv).toBeLessThan(60);
    expect(chain.totalPEOpenInterest).toBe(154); // 10,000 shares / lot 65, in contracts
    expect(() => buildEodOptionChain(real, 'NIFTY', '2026-12-08')).toThrow(/not found/);
    expect(() => buildEodOptionChain(bhav as never, 'TCS')).toThrow(/no options/);
  });
});

describe('EOD option chain units', () => {
  it('reports OI and change in OI in contracts, like the live NSE chain', async () => {
    const { buildEodOptionChain: build } = await import('../data/providers/eod-option-chain.js');
    // Real 1-Dec-2026 bhavcopy values for NIFTY 8 Dec 26000 CE: OI and change in
    // shares, volume in contracts. Live next day: OI 1.81 L, change +97.9 K
    // contracts, so the prior close was about 83.1 K contracts.
    const row = (optionType: 'CE' | 'PE', openInterest: number, changeInOI: number, volume: number) => ({
      symbol: 'NIFTY', instrument: 'IDO', expiry: '2026-12-08', strike: 26000, optionType,
      open: 0, high: 0, low: 0, close: 80, settle: 80, underlying: 25900,
      openInterest, changeInOI, volume, lotSize: 65,
    });
    const chain = build({ date: '2026-12-01', rows: [row('CE', 5_406_830, 2_150_265, 726_996), row('PE', 650_000, -65_000, 1_000)] } as never, 'NIFTY');
    const ce = chain.rows[0]!.CE!;
    expect(ce.openInterest).toBe(83_182);
    expect(ce.changeinOpenInterest).toBe(33_081);
    expect(ce.totalTradedVolume).toBe(726_996);
    expect(chain.rows[0]!.PE!.changeinOpenInterest).toBe(-1_000);
    expect(chain.totalPEOpenInterest).toBe(10_000);
  });
});

describe('historical volatility engine', () => {
  const flat = Array.from({ length: 30 }, (_, i) => ({ open: 100, high: 101, low: 99, close: 100 * Math.exp(0.01 * (i % 2 ? 1 : -1)) }));
  it('close-to-close and Parkinson are in a sensible range', () => {
    const hv = closeToCloseVol(flat, 20)!;
    expect(hv).toBeGreaterThan(0.25);
    expect(hv).toBeLessThan(0.4);
    expect(parkinsonVol(flat, 20)).toBeGreaterThan(0);
    expect(closeToCloseVol(flat.slice(0, 5), 20)).toBeNull();
  });
  it('skips returns across gaps', () => {
    const jumpy = flat.map((b, i) => (i === 29 ? { ...b, close: 200, gapBefore: true } : b));
    expect(closeToCloseVol(jumpy, 20)).toBeCloseTo(closeToCloseVol(flat.slice(0, 29), 20)!, 6);
  });
  it('percentile and interpretation', () => {
    expect(percentileRank([1, 2, 3, 4], 4)).toBe(87.5);
    expect(interpretIvHv(0.2, 0.1)).toMatch(/expensive/);
    expect(interpretIvHv(0.08, 0.1)).toMatch(/cheap/);
  });
});

describe('parity-implied spot', () => {
  it('recovers the level option prices imply when the index closed elsewhere', async () => {
    const { parityImpliedSpot } = await import('../data/providers/eod-option-chain.js');
    const mk = (strike: number, optionType: 'CE' | 'PE', close: number) =>
      ({ symbol: 'NIFTY', instrument: 'IDO', expiry: '2026-12-01', strike, optionType, open: 0, high: 0, low: 0, close, settle: close, underlying: 26150.55, openInterest: 1, changeInOI: 0, volume: 10, lotSize: 65 });
    // Real 30-Nov-2026 closes: index 26150.55, options consistent with ~26,042.
    const legs = [mk(26100, 'CE', 70.1), mk(26100, 'PE', 136.9), mk(26150, 'CE', 55.85), mk(26150, 'PE', 164.25), mk(26200, 'CE', 41.85), mk(26200, 'PE', 201.7)];
    const s = parityImpliedSpot(legs, 26150.55, 1 / 365);
    expect(s).toBeGreaterThan(26030);
    expect(s).toBeLessThan(26050);
    expect(parityImpliedSpot(legs.slice(0, 2), 26150.55, 1 / 365)).toBe(26150.55); // too few strikes → index close
  });
});

describe('NseArchives participant OI and transient bhavcopy', () => {
  const poi = (fiiLong: number) =>
    '""Participant wise Open Interest"",,,,,,,,,,,,,,\n' +
    'Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short,Option Index Call Long,Option Index Put Long,Option Index Call Short,Option Index Put Short,Option Stock Call Long,Option Stock Put Long,Option Stock Call Short,Option Stock Put Short,Total Long Contracts,Total Short Contracts\n' +
    `FII,${fiiLong},100,0,0,0,0,0,0,0,0,0,0,0,0\nTOTAL,1,1,1,1,1,1,1,1,1,1,1,1,1,1\n`;

  it('skips an unpublished day and returns the two latest files, newest first', async () => {
    const urls: string[] = [];
    const a = new NseArchives(async (url) => {
      urls.push(url);
      if (url.endsWith('fao_participant_oi_01122026.csv')) return new Response('nope', { status: 403 }); // today, not out yet
      if (url.endsWith('fao_participant_oi_30112026.csv')) return new Response(poi(300));
      if (url.endsWith('fao_participant_oi_27112026.csv')) return new Response(poi(270));
      return new Response('', { status: 404 });
    }, null);
    a.retryDelayMs = 0;
    const [latest, prev] = await a.latestParticipantOI(2, new Date('2026-12-01T12:00:00Z'));
    expect(latest!.date).toBe('2026-11-30');
    expect(latest!.rows[0]!.futIndexLong).toBe(300);
    expect(prev!.date).toBe('2026-11-27');
  });

  it('reads previous close and does not keep transient bhavcopies in memory', async () => {
    let calls = 0;
    const a = new NseArchives(async () => {
      calls++;
      return new Response(zip('fo.csv', FO_CSV));
    }, null);
    const b1 = await a.fetchFoBhavcopyTransient('2026-11-27');
    await a.fetchFoBhavcopyTransient('2026-11-27');
    expect(calls).toBe(2);
    expect(b1!.rows[0]!.prevClose).toBe(0);
    expect(b1!.rows.find((r) => r.instrument === 'IDF')!.close).toBe(25700);
  });
});

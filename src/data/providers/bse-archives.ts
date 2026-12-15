// ────────────────────────────────────────────────────────────────────────────
// BSE Archives — the official end-of-day derivatives file from www.bseindia.com
//
// SENSEX and BANKEX options trade only on BSE. BSE's live option-chain API
// (api.bseindia.com) answers scripted requests with 403 Access Denied, but the
// daily derivatives bhavcopy is a plain download and uses the same UDiFF layout
// as NSE's, so it feeds the same end-of-day chain builder.
//
//   F&O  /download/Bhavcopy/Derivative/BhavCopy_BSE_FO_0_0_0_YYYYMMDD_F_0000.CSV
//
// One difference from NSE: BSE reports volume in units, not contracts, so it is
// divided by the lot size here (open interest is in units on both exchanges and
// is divided in the chain builder).
// ────────────────────────────────────────────────────────────────────────────

import { toDateKey, todayIST } from '../constants/expiry-calendar.js';
import { NseArchives, parseCsv, type FoBhavcopy, type FoBhavRow } from './nse-archives.js';

const BSE_BASE = 'https://www.bseindia.com/download/Bhavcopy/Derivative';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 20_000;
const PAST_DAY_ATTEMPTS = 3;
const MAX_LOOKBACK_DAYS = 10;

/** Underlyings that trade only on BSE. */
export const BSE_OPTION_SYMBOLS: ReadonlySet<string> = new Set(['SENSEX', 'BANKEX']);

export function isBseSymbol(symbol: string): boolean {
  return BSE_OPTION_SYMBOLS.has(symbol.toUpperCase().trim());
}

const num = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const bseFoUrl = (day: string): string =>
  `${BSE_BASE}/BhavCopy_BSE_FO_0_0_0_${day.replace(/-/g, '')}_F_0000.CSV`;

/** Parse BSE's UDiFF derivatives bhavcopy (same columns as NSE's). */
export function parseBseFoBhavcopy(csv: string, day: string): FoBhavcopy {
  const rows: FoBhavRow[] = parseCsv(csv)
    .filter((r) => r['TckrSymb'])
    .map((r) => {
      const lot = num(r['NewBrdLotQty']);
      return {
        symbol: (r['TckrSymb'] ?? '').toUpperCase(),
        instrument: r['FinInstrmTp'] ?? '',
        expiry: r['XpryDt'] ?? '',
        strike: num(r['StrkPric']),
        optionType: (r['OptnTp'] === 'CE' || r['OptnTp'] === 'PE' ? r['OptnTp'] : '') as FoBhavRow['optionType'],
        open: num(r['OpnPric']),
        high: num(r['HghPric']),
        low: num(r['LwPric']),
        close: num(r['ClsPric']),
        prevClose: num(r['PrvsClsgPric']),
        settle: num(r['SttlmPric']),
        underlying: num(r['UndrlygPric']),
        openInterest: num(r['OpnIntrst']),
        changeInOI: num(r['ChngInOpnIntrst']),
        volume: lot > 0 ? Math.round(num(r['TtlTradgVol']) / lot) : num(r['TtlTradgVol']),
        lotSize: lot,
      };
    });
  return { date: day, rows };
}

export class BseArchives {
  private cache = new Map<string, Promise<FoBhavcopy | null>>();
  /** Back-off base (ms) between throttled retries; overridable for tests. */
  retryDelayMs = 700;

  constructor(
    private fetcher: (url: string) => Promise<Response> = (url) =>
      fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', Referer: 'https://www.bseindia.com/' },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }),
  ) {}

  /** Null when BSE has no file for the day (404 or its HTML error page, or today's before it is published). */
  getFoBhavcopy(day: string): Promise<FoBhavcopy | null> {
    const hit = this.cache.get(day);
    if (hit) return hit;
    const isToday = day === toDateKey(todayIST());
    const p = this.load(day, isToday).catch((err) => {
      this.cache.delete(day); // an outage is not "no file"
      throw err;
    });
    this.cache.set(day, p);
    if (isToday) p.then((v) => v === null && this.cache.delete(day)).catch(() => {});
    if (this.cache.size > 30) this.cache.delete(this.cache.keys().next().value!);
    return p;
  }

  private async load(day: string, isToday: boolean): Promise<FoBhavcopy | null> {
    const url = bseFoUrl(day);
    const attempts = isToday ? 1 : PAST_DAY_ATTEMPTS;
    let res: Response | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      res = await this.fetcher(url);
      if (res.ok) break;
      await res.arrayBuffer().catch(() => undefined);
      if (res.status === 404) return null;
      if (res.status !== 403 && res.status !== 429 && res.status < 500) {
        throw new Error(`BSE archives HTTP ${res.status} for ${url}`);
      }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
    }
    if (!res?.ok) {
      if (!isToday) throw new Error(`BSE archives HTTP ${res?.status ?? 'error'} for ${url} after ${attempts} attempt(s)`);
      return null;
    }
    const text = await res.text();
    if (text.trimStart().startsWith('<')) return null; // HTML error page served with 200
    const bhav = parseBseFoBhavcopy(text, day);
    return bhav.rows.length ? bhav : null;
  }

  /** The newest published file within the last few trading days. */
  async latestFoBhavcopy(from: Date = new Date()): Promise<FoBhavcopy> {
    let lastError: unknown;
    for (const day of NseArchives.recentTradingDays(MAX_LOOKBACK_DAYS, from)) {
      const bhav = await this.getFoBhavcopy(day).catch((err) => { lastError = err; return null; });
      if (bhav?.rows.length) return bhav;
    }
    throw new Error(
      'no F&O bhavcopy found in the BSE archives for the last few trading days' +
        (lastError instanceof Error ? ` (last error: ${lastError.message})` : ''),
    );
  }

  /** Lot size of the nearest live contract of a BSE underlying. */
  async getLotSize(symbol: string, expiry?: string): Promise<{ lotSize: number; asOf: string } | undefined> {
    const sym = symbol.toUpperCase().trim();
    const bhav = await this.latestFoBhavcopy();
    const live = bhav.rows
      .filter((r) => r.symbol === sym && r.lotSize > 0 && r.expiry > bhav.date)
      .sort((a, b) => a.expiry.localeCompare(b.expiry));
    // A given expiry uses its own lot (SENSEX moves from 20 to 25 with the Jan 2027 series).
    const row = (expiry ? live.find((r) => r.expiry === expiry) : undefined) ?? live[0];
    return row ? { lotSize: row.lotSize, asOf: bhav.date } : undefined;
  }
}

/** Process-wide shared instance (keeps one cache). */
export const bseArchives = new BseArchives();

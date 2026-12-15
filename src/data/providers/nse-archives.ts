// ────────────────────────────────────────────────────────────────────────────
// NSE Archives — official end-of-day files from nsearchives.nseindia.com
//
// ■ Free, no session cookies, and unlike www.nseindia.com/api it is NOT
//   blocked for cloud/VPN IPs — so it works wherever the server runs.
// ■ Past files never change, so they are cached for the process lifetime.
// ■ Sources:
//     indices  /content/indices/ind_close_all_DDMMYYYY.csv          (all NSE indices + India VIX)
//     equity   /content/cm/BhavCopy_NSE_CM_0_0_0_YYYYMMDD_F_0000.csv.zip   (UDiFF)
//     F&O      /content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip   (UDiFF, incl. lot sizes)
//     clients  /content/nsccl/fao_participant_oi_DDMMYYYY.csv            (participant-wise OI)
// ────────────────────────────────────────────────────────────────────────────

import { inflateRawSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isTradingDay, todayIST, toDateKey } from '../constants/expiry-calendar.js';
import type { CandleData } from './base.provider.js';

const ARCHIVE_BASE = 'https://nsearchives.nseindia.com/content';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 20_000;
const MAX_PARALLEL = 3;
/** Attempts for a past day's file: the CDN throttles bursts with 403. */
const PAST_DAY_ATTEMPTS = 3;

/**
 * Past archive files never change, so they are kept on disk and downloaded
 * once. Override with INDIAN_OPTION_MCP_CACHE_DIR; set it to "off" to disable.
 */
function defaultCacheDir(): string | null {
  const env = process.env['INDIAN_OPTION_MCP_CACHE_DIR'];
  if (env === 'off') return null;
  return env || join(homedir(), '.cache', 'indian-option-mcp', 'nse-archives');
}
/** Calendar days scanned back when looking for the latest published file. */
const MAX_LOOKBACK_DAYS = 10;

/** Trading symbol → name used in ind_close_all. */
const INDEX_NAMES: Readonly<Record<string, string>> = {
  NIFTY: 'Nifty 50',
  'NIFTY 50': 'Nifty 50',
  BANKNIFTY: 'Nifty Bank',
  'NIFTY BANK': 'Nifty Bank',
  FINNIFTY: 'Nifty Financial Services',
  MIDCPNIFTY: 'Nifty Midcap Select',
  NIFTYNXT50: 'Nifty Next 50',
  INDIAVIX: 'India VIX',
  'INDIA VIX': 'India VIX',
  NIFTYIT: 'Nifty IT',
};

export function archiveIndexName(symbol: string): string | undefined {
  return INDEX_NAMES[symbol.toUpperCase().trim()];
}

// ── Row types ────────────────────────────────────────────────────────────

export interface EodBar {
  date: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose?: number;
  volume: number;
  /** True when a trading session before this bar could not be downloaded. */
  gapBefore?: boolean;
}

export interface FoBhavRow {
  symbol: string;
  instrument: 'IDO' | 'STO' | 'IDF' | 'STF' | string; // index/stock option/future
  expiry: string; // YYYY-MM-DD
  strike: number;
  optionType: 'CE' | 'PE' | '';
  open: number;
  high: number;
  low: number;
  close: number;
  /** Previous session's close of this contract (0 when new). */
  prevClose: number;
  settle: number;
  underlying: number;
  openInterest: number;
  changeInOI: number;
  volume: number;
  lotSize: number;
}

export interface FoBhavcopy {
  date: string;
  rows: FoBhavRow[];
}

// ── Low-level helpers ────────────────────────────────────────────────────

/** Extract the first file of a ZIP archive (stored or deflate). */
export function unzipFirstEntry(buf: Buffer): Buffer {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a ZIP file');
  const method = buf.readUInt16LE(8);
  const flags = buf.readUInt16LE(6);
  let compSize = buf.readUInt32LE(18);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  if (flags & 0x08 || compSize === 0) {
    // Sizes live in the central directory: find it via the end record.
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error('ZIP end record not found');
    const cdOffset = buf.readUInt32LE(eocd + 16);
    compSize = buf.readUInt32LE(cdOffset + 20);
  }
  const data = buf.subarray(start, start + compSize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`unsupported ZIP compression method ${method}`);
}

/** Minimal CSV parser (NSE archive files contain no quoted commas). */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const header = lines[0]!.split(',').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(',');
    const row: Record<string, string> = {};
    header.forEach((h, i) => (row[h] = (cells[i] ?? '').trim()));
    return row;
  });
}

const num = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const isToday = (day: string) => day === toDateKey(todayIST());
const ddmmyyyy = (key: string) => `${key.slice(8, 10)}${key.slice(5, 7)}${key.slice(0, 4)}`;
const yyyymmdd = (key: string) => key.replace(/-/g, '');

const foUrl = (day: string) => `${ARCHIVE_BASE}/fo/BhavCopy_NSE_FO_0_0_0_${yyyymmdd(day)}_F_0000.csv.zip`;

/** Parse a zipped UDiFF F&O bhavcopy. */
export function parseFoBhavcopy(zip: Buffer, day: string): FoBhavcopy {
  const rows: FoBhavRow[] = parseCsv(unzipFirstEntry(zip).toString('utf8')).map((r) => ({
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
    volume: num(r['TtlTradgVol']),
    lotSize: num(r['NewBrdLotQty']),
  }));
  return { date: day, rows };
}

/** One participant category (Client, DII, FII, Pro) — all values in contracts. */
export interface ParticipantRow {
  category: string;
  futIndexLong: number;
  futIndexShort: number;
  futStockLong: number;
  futStockShort: number;
  idxCallLong: number;
  idxPutLong: number;
  idxCallShort: number;
  idxPutShort: number;
  stkCallLong: number;
  stkPutLong: number;
  stkCallShort: number;
  stkPutShort: number;
  totalLong: number;
  totalShort: number;
}

export interface ParticipantOI {
  date: string;
  rows: ParticipantRow[];
}

/** Parse NSE's fao_participant_oi CSV (a title line precedes the header). */
export function parseParticipantOI(text: string, day: string): ParticipantOI {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const headerAt = lines.findIndex((l) => /^\s*Client Type\s*,/i.test(l));
  if (headerAt < 0) return { date: day, rows: [] };
  const rows: ParticipantRow[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    const c = line.split(',').map((x) => x.trim());
    const category = c[0] ?? '';
    if (!category || category.toUpperCase() === 'TOTAL') continue;
    const n = (i: number) => num(c[i]);
    rows.push({
      category,
      futIndexLong: n(1), futIndexShort: n(2), futStockLong: n(3), futStockShort: n(4),
      idxCallLong: n(5), idxPutLong: n(6), idxCallShort: n(7), idxPutShort: n(8),
      stkCallLong: n(9), stkPutLong: n(10), stkCallShort: n(11), stkPutShort: n(12),
      totalLong: n(13), totalShort: n(14),
    });
  }
  return { date: day, rows };
}

// ── Archive client ───────────────────────────────────────────────────────

type Fetcher = (url: string) => Promise<Response>;

export class NseArchives {
  /** Past days are immutable; `null` = no file that day (holiday / not yet published). */
  private readonly cache = new Map<string, Promise<unknown>>();

  constructor(
    private readonly fetcher: Fetcher = (url) => fetch(url, defaultInit()),
    private readonly cacheDir: string | null = defaultCacheDir(),
  ) {}

  private diskPath(url: string): string | null {
    return this.cacheDir ? join(this.cacheDir, url.slice(url.lastIndexOf('/') + 1)) : null;
  }

  private readDisk(url: string): Buffer | null {
    const path = this.diskPath(url);
    if (!path) return null;
    try {
      return readFileSync(path);
    } catch {
      return null;
    }
  }

  private writeDisk(url: string, buf: Buffer): void {
    const path = this.diskPath(url);
    if (!path) return;
    try {
      mkdirSync(this.cacheDir!, { recursive: true });
      writeFileSync(path, buf);
    } catch {
      /* cache is best-effort */
    }
  }

  /** Back-off base (ms) between throttled retries; overridable for tests. */
  retryDelayMs = 700;

  /**
   * NSE's archive CDN answers 403 both for files that do not exist (today's
   * before ~6 pm IST, holidays) and when it throttles a burst. Today's file is
   * tried once; a past trading day is retried with back-off before it is
   * treated as missing.
   */
  /**
   * Download an archive file. Returns null when NSE says it does not exist
   * (404, or its HTML error page). A past-day file that stays blocked or
   * throttled (403/429/5xx after retries) throws instead, so the outage is not
   * cached as "no file" and the next call tries again. Today's file returns
   * null: NSE answers 403 until it is published.
   */
  private async download(url: string, isToday: boolean, persist = true): Promise<Buffer | null> {
    const cached = this.readDisk(url);
    if (cached) return cached;
    const attempts = isToday ? 1 : PAST_DAY_ATTEMPTS;
    let res: Response | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      res = await this.fetcher(url);
      if (res.ok) break;
      await res.arrayBuffer().catch(() => undefined);
      if (res.status === 404) return null;
      if (res.status !== 403 && res.status !== 429 && res.status < 500) {
        throw new Error(`NSE archives HTTP ${res.status} for ${url}`);
      }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
    }
    if (!res?.ok) {
      if (!isToday) throw new Error(`NSE archives HTTP ${res?.status ?? 'error'} for ${url} after ${attempts} attempt(s)`);
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    // NSE serves an HTML error page with 200 for some missing files.
    if (buf.subarray(0, 64).toString('utf8').trimStart().startsWith('<')) return null;
    // Today's files can be re-issued intraday (provisional); only persist past days.
    if (!isToday && persist) this.writeDisk(url, buf);
    return buf;
  }

  private cached<T>(key: string, load: () => Promise<T>, isToday: boolean): Promise<T> {
    const hit = this.cache.get(key) as Promise<T> | undefined;
    if (hit) return hit;
    const p = load().catch((err) => {
      this.cache.delete(key);
      throw err;
    });
    this.cache.set(key, p);
    // Today's file may appear later in the evening — don't cache a miss.
    if (isToday) p.then((v) => v === null && this.cache.delete(key)).catch(() => {});
    if (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value!);
    return p;
  }

  /** Closing values for every NSE index on `day` (key = index name, lower-case). */
  getIndexCloses(day: string): Promise<Map<string, EodBar> | null> {
    return this.cached(`idx:${day}`, async () => {
      const buf = await this.download(`${ARCHIVE_BASE}/indices/ind_close_all_${ddmmyyyy(day)}.csv`, isToday(day));
      if (!buf) return null;
      const map = new Map<string, EodBar>();
      for (const r of parseCsv(buf.toString('utf8'))) {
        const name = r['Index Name'];
        if (!name) continue;
        const close = num(r['Closing Index Value']);
        map.set(name.toLowerCase(), {
          date: day,
          open: num(r['Open Index Value']) || close,
          high: num(r['High Index Value']) || close,
          low: num(r['Low Index Value']) || close,
          close,
          prevClose: close - num(r['Points Change']),
          volume: num(r['Volume']),
        });
      }
      return map;
    }, isToday(day));
  }

  /** Equity (CM) bhavcopy for `day`: symbol → bar (EQ/BE series). */
  getEquityBhavcopy(day: string): Promise<Map<string, EodBar> | null> {
    return this.cached(`cm:${day}`, async () => {
      const buf = await this.download(`${ARCHIVE_BASE}/cm/BhavCopy_NSE_CM_0_0_0_${yyyymmdd(day)}_F_0000.csv.zip`, isToday(day));
      if (!buf) return null;
      const map = new Map<string, EodBar>();
      for (const r of parseCsv(unzipFirstEntry(buf).toString('utf8'))) {
        const series = r['SctySrs'];
        if (series !== 'EQ' && series !== 'BE') continue;
        map.set(r['TckrSymb']!.toUpperCase(), {
          date: day,
          open: num(r['OpnPric']),
          high: num(r['HghPric']),
          low: num(r['LwPric']),
          close: num(r['ClsPric']),
          prevClose: num(r['PrvsClsgPric']),
          volume: num(r['TtlTradgVol']),
        });
      }
      return map;
    }, isToday(day));
  }

  /** Full F&O bhavcopy for `day` (options + futures, every underlying). */
  getFoBhavcopy(day: string): Promise<FoBhavcopy | null> {
    return this.cached(`fo:${day}`, async () => {
      const buf = await this.download(foUrl(day), isToday(day));
      return buf ? parseFoBhavcopy(buf, day) : null;
    }, isToday(day));
  }

  /**
   * Like `getFoBhavcopy` but keeps nothing: no in-memory copy and no zip on
   * disk (a zip already on disk is still read). For bulk scans over many
   * sessions whose results are stored in a smaller form by the caller.
   */
  async fetchFoBhavcopyTransient(day: string): Promise<FoBhavcopy | null> {
    const buf = await this.download(foUrl(day), isToday(day), false);
    return buf ? parseFoBhavcopy(buf, day) : null;
  }

  /** Participant-wise open interest (contracts) for `day`, or null if not published. */
  getParticipantOI(day: string): Promise<ParticipantOI | null> {
    return this.cached(`poi:${day}`, async () => {
      const buf = await this.download(`${ARCHIVE_BASE}/nsccl/fao_participant_oi_${ddmmyyyy(day)}.csv`, isToday(day));
      return buf ? parseParticipantOI(buf.toString('utf8'), day) : null;
    }, isToday(day));
  }

  /** The latest `count` published participant-OI files, newest first. */
  async latestParticipantOI(count = 2, from: Date = new Date()): Promise<ParticipantOI[]> {
    const out: ParticipantOI[] = [];
    for (const day of NseArchives.recentTradingDays(MAX_LOOKBACK_DAYS + count, from)) {
      const file = await this.getParticipantOI(day).catch(() => null);
      if (file?.rows.length) out.push(file);
      if (out.length >= count) break;
    }
    if (!out.length) throw new Error('no participant-wise OI file found in NSE archives for the last few trading days');
    return out;
  }

  // ── Higher-level queries ───────────────────────────────────────────────

  /** Trading days (YYYY-MM-DD), newest first, starting at `from` (default today IST). */
  static recentTradingDays(count: number, from: Date = new Date()): string[] {
    const days: string[] = [];
    const cursor = todayIST(from);
    while (days.length < count) {
      if (isTradingDay(cursor)) days.push(toDateKey(cursor));
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return days;
  }

  /** The most recent F&O bhavcopy that has been published. */
  async latestFoBhavcopy(from: Date = new Date()): Promise<FoBhavcopy> {
    let lastError: unknown;
    for (const day of NseArchives.recentTradingDays(MAX_LOOKBACK_DAYS, from)) {
      // A throttled day is skipped for this call only; it is not cached.
      const bhav = await this.getFoBhavcopy(day).catch((err) => { lastError = err; return null; });
      if (bhav?.rows.length) return bhav;
    }
    throw new Error(
      'no F&O bhavcopy found in NSE archives for the last few trading days' +
        (lastError instanceof Error ? ` (last error: ${lastError.message})` : ''),
    );
  }

  /**
   * Daily OHLCV for an index (NIFTY, BANKNIFTY, INDIAVIX, …) or an NSE equity,
   * oldest first. `days` counts trading sessions.
   */
  async getDailyBars(symbol: string, days: number, from: Date = new Date()): Promise<EodBar[]> {
    return (await this.getDailyBarsWithGaps(symbol, days, from)).bars;
  }

  /**
   * Like `getDailyBars`, plus the past trading days whose file could not be
   * fetched (`gaps`). Volatility maths over gappy data is misleading, so
   * callers should surface them.
   */
  async getDailyBarsWithGaps(
    symbol: string,
    days: number,
    from: Date = new Date(),
  ): Promise<{ bars: EodBar[]; gaps: string[] }> {
    const indexName = archiveIndexName(symbol)?.toLowerCase();
    const sym = symbol.toUpperCase().trim();
    // Scan a few extra sessions: today's file may not be published yet.
    const calendar = NseArchives.recentTradingDays(days + 3, from);
    const bars: EodBar[] = [];
    const gaps: string[] = [];

    for (let i = 0; i < calendar.length && bars.length < days; i += MAX_PARALLEL) {
      const batch = calendar.slice(i, i + MAX_PARALLEL);
      const results = await Promise.all(
        batch.map(async (day) => {
          // A blocked or throttled day counts as a gap (and is retried next call).
          const file = await (indexName ? this.getIndexCloses(day) : this.getEquityBhavcopy(day)).catch(() => null);
          return { day, file, bar: file?.get(indexName ?? sym) };
        }),
      );
      for (const { day, file, bar } of results) {
        if (bars.length >= days) break;
        if (bar) bars.push({ ...bar });
        // A missing file on a past day (not merely the stock absent that day) is a gap.
        else if (!file && !isToday(day) && bars.length > 0) {
          gaps.push(day);
          bars[bars.length - 1]!.gapBefore = true; // the newer bar follows a hole
        }
      }
    }

    if (!bars.length) {
      throw new Error(
        indexName
          ? `no archive data found for index ${symbol}`
          : `no archive data found for ${sym} — is it an NSE-listed equity (EQ series)?`,
      );
    }
    return { bars: bars.reverse(), gaps: gaps.reverse() };
  }

  async getCandles(symbol: string, from: Date, to: Date): Promise<CandleData[]> {
    const span = Math.ceil((to.getTime() - from.getTime()) / 86_400_000);
    const sessions = Math.max(1, Math.min(400, Math.ceil(span * 0.72) + 2));
    const fromKey = toDateKey(from);
    const bars = await this.getDailyBars(symbol, sessions, to);
    return bars
      .filter((b) => b.date >= fromKey)
      .map((b) => ({ timestamp: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
  }

  /** Lot size from the latest F&O bhavcopy, or undefined if not an F&O underlying. */
  async getLotSize(symbol: string, expiry?: string): Promise<{ lotSize: number; asOf: string } | undefined> {
    const sym = symbol.toUpperCase().trim() === 'NIFTY 50' ? 'NIFTY' : symbol.toUpperCase().trim();
    const bhav = await this.latestFoBhavcopy();
    const today = bhav.date;
    // Prefer the nearest live contract: later series can carry a revised lot.
    const live = bhav.rows
      .filter((r) => r.symbol === sym && r.lotSize > 0 && r.expiry > today)
      .sort((a, b) => a.expiry.localeCompare(b.expiry));
    // A given expiry uses its own lot (SENSEX moves from 20 to 25 with the Jan 2027 series).
    const row = (expiry ? live.find((r) => r.expiry === expiry) : undefined) ?? live[0];
    return row ? { lotSize: row.lotSize, asOf: bhav.date } : undefined;
  }
}

function defaultInit(): RequestInit {
  return {
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*', 'Accept-Encoding': 'gzip, deflate, br' },
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  };
}

/** Process-wide shared instance (keeps one cache). */
export const nseArchives = new NseArchives();

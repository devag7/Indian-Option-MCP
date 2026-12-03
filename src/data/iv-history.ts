/**
 * @module data/iv-history
 * Daily ATM IV history for every NSE F&O underlying, built from the official
 * F&O bhavcopies. Each session's bhavcopy (~1.2 MB) is read once, reduced to
 * one small JSON file of ATM IVs per underlying, and thrown away; the JSON is
 * kept on disk so later calls are instant.
 *
 * A cold year takes a few hundred downloads, so `getSeries` works within a
 * time budget and reports coverage; the next call continues the backfill.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NseArchives, nseArchives } from './providers/nse-archives.js';
import { atmIvsFromBhavcopy, type AtmIv } from '../engine/atm-iv.js';
import { todayIST, toDateKey } from './constants/expiry-calendar.js';

/** One session's ATM IVs; `missing` = NSE has no bhavcopy for that day (kept in memory only). */
interface DayFile {
  date: string;
  missing?: boolean;
  iv: Record<string, AtmIv>;
}

export interface IvPoint extends AtmIv {
  date: string;
}

export interface IvSeries {
  symbol: string;
  /** Oldest first. */
  points: IvPoint[];
  /** Sessions asked for, and sessions whose file is now known (with or without this symbol). */
  sessionsWanted: number;
  sessionsLoaded: number;
  /** True when the time budget ran out or some sessions failed to download; a later call continues. */
  partial: boolean;
}

function defaultDir(): string | null {
  const env = process.env['INDIAN_OPTION_MCP_CACHE_DIR'];
  if (env === 'off') return null;
  return join(env || join(homedir(), '.cache', 'indian-option-mcp'), 'atm-iv');
}

const PARALLEL = 3;

export class IvHistory {
  private readonly days = new Map<string, DayFile>();
  private readonly inflight = new Map<string, Promise<DayFile | null>>();

  constructor(
    private readonly archives: NseArchives = nseArchives,
    private readonly dir: string | null = defaultDir(),
  ) {}

  private readDisk(day: string): DayFile | null {
    if (!this.dir) return null;
    try {
      const file = JSON.parse(readFileSync(join(this.dir, `${day}.json`), 'utf8')) as DayFile;
      // Older versions wrote "missing" for days that were only blocked or
      // throttled. The calendar already skips holidays, so re-check those.
      return file.missing ? null : file;
    } catch {
      return null;
    }
  }

  private writeDisk(file: DayFile): void {
    if (!this.dir) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(join(this.dir, `${file.date}.json`), JSON.stringify(file));
    } catch {
      /* best effort */
    }
  }

  /** ATM IVs for one session; null when today's file is not published yet. */
  loadDay(day: string): Promise<DayFile | null> {
    const hit = this.days.get(day) ?? this.readDisk(day);
    if (hit) {
      this.days.set(day, hit);
      return Promise.resolve(hit);
    }
    const running = this.inflight.get(day);
    if (running) return running;
    const p = (async () => {
      const isToday = day === toDateKey(todayIST());
      const bhav = await this.archives.fetchFoBhavcopyTransient(day);
      if (!bhav?.rows.length) {
        if (isToday) return null;
        // NSE answered "no such file" (404 / error page). Remember it for this
        // process only; a download that failed outright throws instead.
        const missing: DayFile = { date: day, missing: true, iv: {} };
        this.days.set(day, missing);
        return missing;
      }
      const file: DayFile = { date: day, iv: atmIvsFromBhavcopy(bhav) };
      this.days.set(day, file);
      // Today's file can be re-issued during the evening; keep it in memory only.
      if (!isToday) this.writeDisk(file);
      return file;
    })().finally(() => this.inflight.delete(day));
    this.inflight.set(day, p);
    return p;
  }

  /**
   * ATM IV series for `symbol` over the last `sessions` trading sessions,
   * newest sessions loaded first, stopping when `budgetMs` runs out.
   */
  async getSeries(symbol: string, sessions: number, budgetMs: number, from: Date = new Date()): Promise<IvSeries> {
    const sym = symbol.toUpperCase().trim() === 'NIFTY 50' ? 'NIFTY' : symbol.toUpperCase().trim();
    const calendar = NseArchives.recentTradingDays(sessions + 1, from); // +1: today may be unpublished
    const deadline = Date.now() + budgetMs;
    const files: DayFile[] = [];
    let loaded = 0;
    let partial = false;
    let failed = 0;
    for (let i = 0; i < calendar.length; i += PARALLEL) {
      if (Date.now() > deadline) {
        partial = calendar.slice(i).some((d) => !this.days.has(d) && !this.readDisk(d));
        if (partial) {
          // Load whatever is already cached without new downloads.
          for (const d of calendar.slice(i)) {
            const f = this.days.get(d) ?? this.readDisk(d);
            if (f) { files.push(f); loaded++; }
          }
          break;
        }
      }
      const batch = await Promise.all(
        calendar.slice(i, i + PARALLEL).map((d) =>
          this.loadDay(d).catch(() => {
            failed++; // blocked or throttled: not cached, retried on the next call
            return null;
          }),
        ),
      );
      for (const f of batch) if (f) { files.push(f); loaded++; }
    }
    const points = files
      .filter((f) => f.iv[sym])
      .map((f) => ({ date: f.date, ...f.iv[sym]! }))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-sessions);
    return { symbol: sym, points, sessionsWanted: sessions, sessionsLoaded: Math.min(loaded, sessions), partial: partial || failed > 0 };
  }
}

export const ivHistory = new IvHistory();

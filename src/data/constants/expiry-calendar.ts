/**
 * @module data/constants/expiry-calendar
 * @description Rule-based expiry computation for Indian F&O contracts.
 *
 * **Rules in force since 1 Sep 2025** (SEBI/NSE/BSE circulars, June 2025):
 *
 * | Exchange | Weekly (one benchmark only) | Monthly (all contracts)   |
 * | -------- | --------------------------- | ------------------------- |
 * | NSE      | NIFTY — every Tuesday        | Last Tuesday of the month |
 * | BSE      | SENSEX — every Thursday      | Last Thursday of the month|
 *
 * BANKNIFTY, FINNIFTY and MIDCPNIFTY lost their weeklies in Nov 2024 (SEBI's
 * one-weekly-per-exchange rule) and are monthly only.
 *
 * If the computed day is a holiday or weekend the contract expires on the
 * **previous trading day** (e.g. 24 Nov 2026, Guru Nanak Jayanti → Mon 23 Nov).
 *
 * The live expiry list from the exchange is always preferable; these rules
 * are the offline fallback and the source for `next_expiry`.
 */

import { isNseHolidayKey } from './nse-holidays.js';

// ---------------------------------------------------------------------------
// Day helpers (all dates are UTC-midnight calendar days)
// ---------------------------------------------------------------------------

const TUESDAY = 2;
const THURSDAY = 4;

/** Format a Date as `YYYY-MM-DD` in UTC. */
export function toDateKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Today's calendar date in India (IST), as UTC midnight. */
export function todayIST(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}

function utcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** Check whether a given date is an NSE trading holiday. */
export function isNseHoliday(date: Date): boolean {
  return isNseHolidayKey(toDateKey(date));
}

function isWeekend(date: Date): boolean {
  const day = date.getUTCDay();
  return day === 0 || day === 6;
}

/** Valid trading day = not a weekend and not a listed holiday. */
export function isTradingDay(date: Date): boolean {
  return !isWeekend(date) && !isNseHoliday(date);
}

function shiftToPreviousTradingDay(date: Date): Date {
  const result = new Date(date);
  while (!isTradingDay(result)) {
    result.setUTCDate(result.getUTCDate() - 1);
  }
  return result;
}

function nextDayOfWeek(from: Date, dow: number): Date {
  const result = new Date(from);
  result.setUTCDate(result.getUTCDate() + ((dow - result.getUTCDay() + 7) % 7));
  return result;
}

function lastDayOfWeekInMonth(year: number, month: number, dow: number): Date {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  lastDay.setUTCDate(lastDay.getUTCDate() - ((lastDay.getUTCDay() - dow + 7) % 7));
  return lastDay;
}

// ---------------------------------------------------------------------------
// Contract rules
// ---------------------------------------------------------------------------

/** BSE-listed index derivatives; everything else is treated as NSE. */
const BSE_SYMBOLS = new Set(['SENSEX', 'BANKEX', 'SENSEX50']);

/** Indices that still have weekly contracts, with their weekday. */
const WEEKLY_EXPIRY_DAY: Readonly<Record<string, number>> = {
  NIFTY: TUESDAY,
  SENSEX: THURSDAY,
};

function normalise(symbol: string): string {
  const s = symbol.toUpperCase().trim();
  if (s === 'NIFTY 50' || s === 'NIFTY50') return 'NIFTY';
  if (s === 'NIFTY BANK') return 'BANKNIFTY';
  return s;
}

function monthlyDow(symbol: string): number {
  return BSE_SYMBOLS.has(symbol) ? THURSDAY : TUESDAY;
}

/** `true` if the symbol currently has weekly contracts. */
export function hasWeeklyExpiry(symbol: string): boolean {
  return normalise(symbol) in WEEKLY_EXPIRY_DAY;
}

function monthlyExpiry(symbol: string, year: number, month: number): Date {
  return shiftToPreviousTradingDay(lastDayOfWeekInMonth(year, month, monthlyDow(symbol)));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Next expiry on or after `from` (IST calendar day).
 *
 * @param weekly - Return the next weekly expiry. Ignored (monthly returned)
 *                 for symbols without weeklies — check `hasWeeklyExpiry`.
 */
export function getNextExpiry(symbol: string, weekly = false, from: Date = new Date()): Date {
  const sym = normalise(symbol);
  const today = todayIST(from);

  if (weekly && sym in WEEKLY_EXPIRY_DAY) {
    const dow = WEEKLY_EXPIRY_DAY[sym]!;
    const cursor = nextDayOfWeek(today, dow);
    let candidate = shiftToPreviousTradingDay(cursor);
    while (candidate < today) {
      cursor.setUTCDate(cursor.getUTCDate() + 7);
      candidate = shiftToPreviousTradingDay(cursor);
    }
    return candidate;
  }

  let year = today.getUTCFullYear();
  let month = today.getUTCMonth();
  let candidate = monthlyExpiry(sym, year, month);
  if (candidate < today) {
    month += 1;
    if (month > 11) { month = 0; year += 1; }
    candidate = monthlyExpiry(sym, year, month);
  }
  return candidate;
}

/** Monthly expiry for a month (0-indexed) and year. Defaults to NIFTY / current month. */
export function getCurrentMonthExpiry(month?: number, year?: number, symbol = 'NIFTY'): Date {
  const now = todayIST();
  return monthlyExpiry(normalise(symbol), year ?? now.getUTCFullYear(), month ?? now.getUTCMonth());
}

/** All upcoming expiries (weekly + monthly) over the next `months` months, sorted. */
export function getAllExpiries(symbol: string, months = 3, from: Date = new Date()): Date[] {
  const sym = normalise(symbol);
  const today = todayIST(from);
  const end = new Date(today);
  end.setUTCMonth(end.getUTCMonth() + months);

  const seen = new Map<string, Date>();
  const add = (d: Date) => {
    if (d >= today && d <= end) seen.set(toDateKey(d), d);
  };

  if (sym in WEEKLY_EXPIRY_DAY) {
    const cursor = nextDayOfWeek(today, WEEKLY_EXPIRY_DAY[sym]!);
    while (cursor <= end) {
      add(shiftToPreviousTradingDay(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 7);
    }
  }

  let y = today.getUTCFullYear();
  let m = today.getUTCMonth();
  for (let i = 0; i <= months; i++) {
    add(monthlyExpiry(sym, y, m));
    if (++m > 11) { m = 0; y += 1; }
  }

  return [...seen.values()].sort((a, b) => a.getTime() - b.getTime());
}

/** `true` if `date` is an expiry day for `symbol` (default: any NSE/BSE contract). */
export function isExpiryDay(date: Date = new Date(), symbol?: string): boolean {
  const d = utcDay(date);
  if (!isTradingDay(d)) return false;
  const symbols = symbol ? [normalise(symbol)] : ['NIFTY', 'SENSEX'];
  return symbols.some((s) => {
    const weeklyOrMonthly = getNextExpiry(s, s in WEEKLY_EXPIRY_DAY, d);
    return toDateKey(weeklyOrMonthly) === toDateKey(d);
  });
}

export { holidaysForYear as getNseHolidays } from './nse-holidays.js';

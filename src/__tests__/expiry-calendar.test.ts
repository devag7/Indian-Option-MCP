import { describe, it, expect } from 'vitest';
import {
  getNextExpiry,
  getAllExpiries,
  hasWeeklyExpiry,
  isExpiryDay,
  isTradingDay,
  toDateKey,
} from '../data/constants/expiry-calendar.js';
import { holidaysForYear } from '../data/constants/nse-holidays.js';
import { isTradingDay as isTradingDayLocal } from '../utils/date.js';

const d = (iso: string) => new Date(`${iso}T06:00:00Z`); // 11:30 IST
const key = (date: Date) => toDateKey(date);

describe('NSE holiday calendar', () => {
  it('lists the 16 weekday closures of 2026, including Guru Nanak Jayanti on 24 Nov', () => {
    const h = holidaysForYear(2026);
    expect(h).toHaveLength(16);
    expect(h).toContain('2026-01-15'); // ad-hoc civic-election closure
    expect(h).toContain('2026-11-24');
    expect(h).not.toContain('2026-11-30'); // old list wrongly closed this Monday
    expect(h).not.toContain('2026-11-27');
  });

  it('agrees between the expiry calendar and utils/date', () => {
    expect(isTradingDay(d('2026-11-24'))).toBe(false);
    expect(isTradingDay(d('2026-11-30'))).toBe(true);
    expect(isTradingDayLocal(new Date(2026, 10, 24))).toBe(false);
    expect(isTradingDayLocal(new Date(2026, 10, 30))).toBe(true);
  });
});

describe('expiry rules (Sep 2025 onward)', () => {
  it('NIFTY weekly is Tuesday', () => {
    expect(key(getNextExpiry('NIFTY', true, d('2026-11-30')))).toBe('2026-12-01');
    expect(key(getNextExpiry('NIFTY', true, d('2026-12-01')))).toBe('2026-12-01');
  });

  it('shifts to the previous trading day when Tuesday is a holiday (issue #2)', () => {
    expect(key(getNextExpiry('NIFTY', true, d('2026-11-18')))).toBe('2026-11-23');
    expect(key(getNextExpiry('NIFTY', false, d('2026-11-18')))).toBe('2026-11-23');
    expect(key(getNextExpiry('RELIANCE', false, d('2026-11-01')))).toBe('2026-11-23');
  });

  it('monthly NSE expiry is the last Tuesday', () => {
    expect(key(getNextExpiry('BANKNIFTY', false, d('2026-11-30')))).toBe('2026-12-29');
    // Republic Day (Tue 26 Jan 2027) moves the January monthly to Monday
    expect(key(getNextExpiry('NIFTY', false, d('2027-01-02')))).toBe('2027-01-25');
  });

  it('lists the 10 weekday closures of 2027 from NSE circular 179/2026', () => {
    const h = holidaysForYear(2027);
    expect(h).toHaveLength(10);
    expect(h[0]).toBe('2027-01-26');
    expect(h).toContain('2027-04-15'); // Shri Ram Navami
    expect(h).toContain('2027-10-29'); // Diwali Laxmi Pujan (Muhurat only)
    expect(h).not.toContain('2027-03-06'); // Mahashivratri falls on a Saturday
    expect(isTradingDay(d('2027-03-22'))).toBe(false); // Holi
    expect(isTradingDay(d('2027-03-23'))).toBe(true);
  });

  it('moves 2027 expiries that land on a holiday to the previous trading day', () => {
    // Thu 15 Apr (Ram Navami) and Wed 14 Apr (Ambedkar Jayanti) are both shut
    expect(key(getNextExpiry('SENSEX', true, d('2027-04-12')))).toBe('2027-04-13');
    // Holi on Mon 22 Mar does not move that week's Tuesday NIFTY expiry
    expect(key(getNextExpiry('NIFTY', true, d('2027-03-22')))).toBe('2027-03-23');
  });

  it('BANKNIFTY/FINNIFTY have no weeklies; weekly request falls back to monthly', () => {
    expect(hasWeeklyExpiry('BANKNIFTY')).toBe(false);
    expect(hasWeeklyExpiry('FINNIFTY')).toBe(false);
    expect(hasWeeklyExpiry('NIFTY 50')).toBe(true);
    expect(key(getNextExpiry('BANKNIFTY', true, d('2026-12-02')))).toBe('2026-12-29');
  });

  it('SENSEX (BSE) weekly is Thursday, monthly last Thursday', () => {
    expect(key(getNextExpiry('SENSEX', true, d('2026-11-30')))).toBe('2026-12-03');
    expect(key(getNextExpiry('SENSEX', false, d('2026-11-30')))).toBe('2026-12-31');
  });

  it('getAllExpiries returns sorted unique dates including the shifted one', () => {
    const list = getAllExpiries('NIFTY', 1, d('2026-11-16')).map(key);
    expect(list).toEqual(['2026-11-17', '2026-11-23', '2026-12-01', '2026-12-08', '2026-12-15']);
    expect(getAllExpiries('RELIANCE', 2, d('2026-11-30')).map(key)).toEqual(['2026-12-29', '2027-01-25']);
  });

  it('isExpiryDay', () => {
    expect(isExpiryDay(d('2026-11-23'))).toBe(true);
    expect(isExpiryDay(d('2026-11-24'))).toBe(false);
    expect(isExpiryDay(d('2026-12-01'), 'NIFTY')).toBe(true);
    expect(isExpiryDay(d('2026-12-01'), 'RELIANCE')).toBe(false);
  });
});

describe('lot sizes', () => {
  it('INDICES metadata agrees with the lot-size table', async () => {
    const { INDICES } = await import('../data/constants/indices.js');
    const { getLotSize } = await import('../data/constants/lot-sizes.js');
    for (const idx of INDICES) {
      if (!idx.lotSize) continue;
      expect([idx.tradingSymbol, getLotSize(idx.tradingSymbol)]).toEqual([idx.tradingSymbol, idx.lotSize]);
    }
    expect(getLotSize('NIFTY')).toBe(65);
  });
});

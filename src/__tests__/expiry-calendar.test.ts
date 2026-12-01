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
    // 2027 list not bundled yet: fixed national holidays still apply (Republic Day)
    expect(key(getNextExpiry('NIFTY', false, d('2027-01-02')))).toBe('2027-01-25');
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

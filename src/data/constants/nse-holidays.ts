/**
 * @module data/constants/nse-holidays
 * @description Single source of truth for NSE equity / F&O trading holidays.
 *
 * Only weekday closures are listed (weekend holidays cost no trading day).
 * Update this file when NSE publishes its annual holiday circular, or when it
 * adds an ad-hoc closure. `src/__tests__/expiry-calendar.test.ts` pins key
 * dates so a wrong edit is caught.
 *
 * @see https://www.nseindia.com/resources/exchange-communication-holidays
 */

/** 2025 — NSE circular for calendar year 2025 (weekday closures). */
const HOLIDAYS_2025 = [
  '2025-02-26', // Mahashivratri
  '2025-03-14', // Holi
  '2025-03-31', // Id-Ul-Fitr (Ramadan Eid)
  '2025-04-10', // Shri Mahavir Jayanti
  '2025-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2025-04-18', // Good Friday
  '2025-05-01', // Maharashtra Day
  '2025-08-15', // Independence Day
  '2025-08-27', // Ganesh Chaturthi
  '2025-10-02', // Mahatma Gandhi Jayanti / Dussehra
  '2025-10-21', // Diwali Laxmi Pujan (Muhurat trading only)
  '2025-10-22', // Diwali Balipratipada
  '2025-11-05', // Prakash Gurpurb Sri Guru Nanak Dev
  '2025-12-25', // Christmas
] as const;

/** 2026 — NSE annual circular (15 weekday closures) plus ad-hoc closures. */
const HOLIDAYS_2026 = [
  '2026-01-15', // Maharashtra municipal elections (ad-hoc, circular CD72233)
  '2026-01-26', // Republic Day
  '2026-03-03', // Holi
  '2026-03-26', // Shri Ram Navami
  '2026-03-31', // Shri Mahavir Jayanti
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-05-28', // Bakri Id
  '2026-06-26', // Muharram
  '2026-09-14', // Ganesh Chaturthi
  '2026-10-02', // Mahatma Gandhi Jayanti
  '2026-10-20', // Dussehra
  '2026-11-10', // Diwali Balipratipada
  '2026-11-24', // Prakash Gurpurb Sri Guru Nanak Dev
  '2026-12-25', // Christmas
] as const;

const HOLIDAYS_BY_YEAR: Readonly<Record<number, readonly string[]>> = {
  2025: HOLIDAYS_2025,
  2026: HOLIDAYS_2026,
};

const ALL_HOLIDAYS: ReadonlySet<string> = new Set(
  Object.values(HOLIDAYS_BY_YEAR).flat(),
);

/** Years for which a holiday list is bundled. */
export const HOLIDAY_YEARS_COVERED: readonly number[] = Object.keys(HOLIDAYS_BY_YEAR)
  .map(Number)
  .sort();

/**
 * Fixed-date national holidays NSE always observes. Used for years whose
 * circular is not bundled yet, so forward expiry maths is not obviously wrong.
 */
const FIXED_NATIONAL_HOLIDAYS = ['01-26', '08-15', '10-02', '12-25'];

/** `true` if `key` (YYYY-MM-DD) is a listed NSE trading holiday. */
export function isNseHolidayKey(key: string): boolean {
  if (ALL_HOLIDAYS.has(key)) return true;
  const year = Number(key.slice(0, 4));
  return !hasHolidayData(year) && FIXED_NATIONAL_HOLIDAYS.includes(key.slice(5));
}

/** `true` if a holiday list is bundled for `year` (otherwise only weekends are known). */
export function hasHolidayData(year: number): boolean {
  return year in HOLIDAYS_BY_YEAR;
}

/** Sorted holiday keys for `year`, or `[]` if none are bundled. */
export function holidaysForYear(year: number): string[] {
  return [...(HOLIDAYS_BY_YEAR[year] ?? [])].sort();
}

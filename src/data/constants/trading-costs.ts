/**
 * @fileoverview Statutory and exchange costs on Indian equity options.
 *
 * Every rate here was checked against its official source on the date in
 * RATES_CHECKED_ON. A rate that could not be confirmed from an official source
 * is not in this table: the cost engine leaves it out and says so.
 *
 * Rates are fractions of the value they apply to (0.0015 = 0.15%).
 *
 * @module data/constants/trading-costs
 */

/** Date these rates were last checked against their sources (IST). */
export const RATES_CHECKED_ON = '2026-12-24';

/** One dated rate with where it comes from. */
export interface DatedRate {
  /** First trade date (YYYY-MM-DD, IST) the rate applies to. */
  effectiveFrom: string;
  /** Rate as a fraction of the base value. */
  rate: number;
  /** Official document the rate was read from. */
  source: string;
}

/**
 * Securities Transaction Tax on equity options (Finance Act 2026).
 * Source: NSE circular 02/2026 (FATAX73524), 31 Mar 2026.
 * - sale of an option: 0.15% of premium, paid by the seller
 * - sale of an option where the option is exercised: 0.15%, paid by the
 *   purchaser, on the settlement (intrinsic) value of the exercised contract
 */
export const STT_OPTION_SALE: DatedRate[] = [
  {
    effectiveFrom: '2026-04-01',
    rate: 0.0015,
    source: 'NSE circular 02/2026 (FATAX73524), 31 Mar 2026: STT on sale of an option 0.15% of premium, paid by seller',
  },
];

export const STT_OPTION_EXERCISED: DatedRate[] = [
  {
    effectiveFrom: '2026-04-01',
    rate: 0.0015,
    source: 'NSE circular 02/2026 (FATAX73524), 31 Mar 2026: STT on an exercised option 0.15%, paid by purchaser',
  },
];

/**
 * NSE transaction charges on equity options, each side, on premium turnover:
 * Rs 3,553 per crore (Rs 3,552.99 transaction charge + Rs 0.01 IPFT).
 * Source: NSE circular NSE/FA/73061, 27 Feb 2026, effective 1 Mar 2026.
 */
export const NSE_OPTIONS_TXN_CHARGE: DatedRate[] = [
  {
    effectiveFrom: '2026-03-01',
    rate: 3553 / 1e7,
    source: 'NSE circular NSE/FA/73061, 27 Feb 2026: equity options Rs 3,553 per crore of premium, each side',
  },
];

/**
 * BSE transaction charges (SENSEX, BANKEX options) are NOT in this table.
 * BSE notices 20261217-21 and 20261217-22 (17 Dec 2026) revise them from
 * 1 Jan 2027, but BSE's own notices could not be read when these rates were
 * checked, and secondary reports are not used here. Add them once confirmed.
 */
export const BSE_OPTIONS_TXN_CHARGE: DatedRate[] = [];

/**
 * SEBI turnover fee for stock brokers: 0.0001% (Rs 10 per crore) of turnover
 * in equity derivatives. For options, turnover is premium traded, plus the
 * notional value of contracts exercised or assigned.
 * Source: SEBI (Payment of Fees) (Amendment) Regulations, 2019, as notified in
 * NSE circular 6/2019 (NSE/FA/40632), 2 Apr 2019, effective 1 Apr 2019.
 */
export const SEBI_TURNOVER_FEE: DatedRate[] = [
  {
    effectiveFrom: '2019-04-01',
    rate: 10 / 1e7,
    source: 'SEBI (Payment of Fees) (Amendment) Regulations 2019, NSE circular NSE/FA/40632: Rs 10 per crore of turnover',
  },
];

/**
 * Stamp duty on options (equity and commodity): 0.003%, one side only, on
 * premium. Source: Indian Stamp Act 1899, Schedule I, Article 56A(c)(ii), as
 * amended by the Finance Act 2019; PIB release of 21 Feb 2019 says the rates
 * apply on one side and that for options the base is the premium. Charged on
 * the buyer's side, which is how the exchanges collect it. The 1 Jul 2020
 * start date was not checked against the Gazette; it only matters for trades
 * before then.
 */
export const STAMP_DUTY_OPTIONS: DatedRate[] = [
  {
    effectiveFrom: '2020-07-01',
    rate: 0.00003,
    source: 'Indian Stamp Act 1899, Schedule I, Art. 56A(c)(ii): options 0.003% of premium, one side (buyer)',
  },
];

/**
 * GST on brokerage, exchange transaction charges and the SEBI fee: 18%
 * (9% CGST + 9% SGST, or 18% IGST) under heading 9971, financial and related
 * services. Source: Notification 11/2017-Central Tax (Rate), 28 Jun 2017.
 */
export const GST_ON_CHARGES: DatedRate[] = [
  {
    effectiveFrom: '2017-07-01',
    rate: 0.18,
    source: 'Notification 11/2017-Central Tax (Rate), 28 Jun 2017, heading 9971: 9% CGST + 9% SGST/UTGST',
  },
];

/**
 * The rate in force on a trade date, or undefined if the table has none
 * for that date.
 */
export function rateOn(table: DatedRate[], tradeDate: string): DatedRate | undefined {
  let found: DatedRate | undefined;
  for (const r of table) {
    if (r.effectiveFrom <= tradeDate && (!found || r.effectiveFrom > found.effectiveFrom)) found = r;
  }
  return found;
}

/**
 * @fileoverview Trading costs on an options position held to expiry.
 *
 * Estimates what statutory and exchange charges take out of a payoff:
 * STT, exchange transaction charges, the SEBI turnover fee, stamp duty and
 * GST, plus a flat brokerage per order if the caller gives one. Rates come
 * from the dated table in data/constants/trading-costs.ts; any rate missing
 * there is left out and listed in `omitted`.
 *
 * Model: each leg is opened at its premium and held to expiry, where index
 * and stock options settle at intrinsic value. Opening costs are fixed;
 * expiry costs depend on where the underlying settles:
 * - a long option that ends in the money is exercised, and its holder pays
 *   STT on the settlement (intrinsic) value
 * - the SEBI fee also applies to the notional value of exercised and
 *   assigned contracts, which we take as settlement price x quantity
 * No brokerage or exchange charge is applied at expiry. Real contract notes
 * round per trade, so treat the result as an estimate.
 *
 * @module engine/trading-costs
 */

import type { OptionType } from './black-scholes.js';
import {
  BSE_OPTIONS_TXN_CHARGE,
  GST_ON_CHARGES,
  NSE_OPTIONS_TXN_CHARGE,
  SEBI_TURNOVER_FEE,
  STAMP_DUTY_OPTIONS,
  STT_OPTION_EXERCISED,
  STT_OPTION_SALE,
  rateOn,
  type DatedRate,
} from '../data/constants/trading-costs.js';

export type Exchange = 'NSE' | 'BSE';

/** A leg as the cost engine needs it. */
export interface CostLeg {
  type: OptionType;
  strike: number;
  /** Premium per unit in rupees */
  premium: number;
  /** Lots */
  qty: number;
  action: 'BUY' | 'SELL';
}

export interface CostOptions {
  exchange: Exchange;
  /** Trade date, YYYY-MM-DD (IST); picks the rates in force that day */
  tradeDate: string;
  /** Flat brokerage per executed order in rupees (default 0) */
  brokeragePerOrder?: number;
}

/** Opening costs broken down by charge, in rupees. */
export interface OpeningCosts {
  brokerage: number;
  stt: number;
  exchangeCharges: number;
  sebiFee: number;
  stampDuty: number;
  gst: number;
  total: number;
}

export interface CostModel {
  opening: OpeningCosts;
  /** Expiry costs (STT on exercise, SEBI fee on notional, GST on that fee) if the underlying settles at `spot`. */
  expiryCostsAt: (spot: number) => number;
  /** Rates used, with their sources */
  ratesUsed: { name: string; rate: DatedRate }[];
  /** Charges left out because the table has no confirmed rate for them */
  omitted: string[];
}

function intrinsic(type: OptionType, strike: number, spot: number): number {
  return type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
}

/** Today's date in IST as YYYY-MM-DD. */
export function todayIST(now: Date = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Build the cost model for a set of legs.
 * @param legs - Legs with premiums per unit and quantity in lots
 * @param lotSize - Units per lot
 */
export function buildCostModel(legs: CostLeg[], lotSize: number, opts: CostOptions): CostModel {
  const { exchange, tradeDate } = opts;
  const brokeragePerOrder = Math.max(opts.brokeragePerOrder ?? 0, 0);
  const ratesUsed: { name: string; rate: DatedRate }[] = [];
  const omitted: string[] = [];

  const pick = (name: string, table: DatedRate[]): number => {
    const r = rateOn(table, tradeDate);
    if (!r) {
      omitted.push(name);
      return 0;
    }
    ratesUsed.push({ name, rate: r });
    return r.rate;
  };

  const sttSale = pick('STT on option sale (seller, premium)', STT_OPTION_SALE);
  const sttExercise = pick('STT on exercised option (holder, intrinsic value)', STT_OPTION_EXERCISED);
  const txn = pick(
    `${exchange} transaction charges (each side, premium)`,
    exchange === 'NSE' ? NSE_OPTIONS_TXN_CHARGE : BSE_OPTIONS_TXN_CHARGE,
  );
  const sebi = pick('SEBI turnover fee', SEBI_TURNOVER_FEE);
  const stamp = pick('Stamp duty (buyer, premium)', STAMP_DUTY_OPTIONS);
  const gst = pick('GST on brokerage, exchange charges and SEBI fee', GST_ON_CHARGES);

  let premiumTurnover = 0;
  let sellPremium = 0;
  let buyPremium = 0;
  for (const l of legs) {
    const value = l.premium * l.qty * lotSize;
    premiumTurnover += value;
    if (l.action === 'SELL') sellPremium += value;
    else buyPremium += value;
  }

  const brokerage = brokeragePerOrder * legs.length;
  const stt = sellPremium * sttSale;
  const exchangeCharges = premiumTurnover * txn;
  const sebiFee = premiumTurnover * sebi;
  const stampDuty = buyPremium * stamp;
  const gstAmt = (brokerage + exchangeCharges + sebiFee) * gst;
  const opening: OpeningCosts = {
    brokerage,
    stt,
    exchangeCharges,
    sebiFee,
    stampDuty,
    gst: gstAmt,
    total: brokerage + stt + exchangeCharges + sebiFee + stampDuty + gstAmt,
  };

  const expiryCostsAt = (spot: number): number => {
    let cost = 0;
    for (const l of legs) {
      const iv = intrinsic(l.type, l.strike, spot);
      if (iv <= 0) continue;
      const units = l.qty * lotSize;
      if (l.action === 'BUY') cost += iv * units * sttExercise;
      const fee = spot * units * sebi;
      cost += fee * (1 + gst);
    }
    return cost;
  };

  return { opening, expiryCostsAt, ratesUsed, omitted };
}

/** Infer the exchange from the underlying: SENSEX and BANKEX options trade on BSE. */
export function exchangeFor(symbol: string): Exchange {
  const s = symbol.toUpperCase();
  return s === 'SENSEX' || s === 'BANKEX' || s === 'SENSEX50' ? 'BSE' : 'NSE';
}

/** A payoff after costs, alongside the gross figures. */
export interface NetPayoff {
  data: { underlyingPrice: number; gross: number; net: number }[];
  maxProfit: number;
  maxLoss: number;
  breakevens: number[];
}

/**
 * Subtract costs from an expiry payoff.
 * @param gross - Expiry payoff points and extremes from calculatePayoffAtExpiry
 * @param legs - The same legs, for the kink points
 * @param lotSize - Units per lot
 * @param findBreakevens - Breakeven finder from the payoff engine
 */
export function netOfCosts(
  gross: { data: { underlyingPrice: number; pnl: number }[]; maxProfit: number; maxLoss: number },
  legs: CostLeg[],
  lotSize: number,
  model: CostModel,
  findBreakevens: (pts: { underlyingPrice: number; pnl: number }[]) => number[],
): NetPayoff {
  const grossAt = (s: number) =>
    legs.reduce(
      (sum, l) => sum + (l.action === 'BUY' ? 1 : -1) * (intrinsic(l.type, l.strike, s) - l.premium) * l.qty * lotSize,
      0,
    );
  const netAt = (s: number, pnl: number) => pnl - model.opening.total - model.expiryCostsAt(s);
  const data = gross.data.map((p) => ({
    underlyingPrice: p.underlyingPrice,
    gross: p.pnl,
    net: netAt(p.underlyingPrice, p.pnl),
  }));

  // Gross P&L and expiry costs are both piecewise linear with kinks at the
  // strikes, so the extremes sit on the grid, at a strike or at 0. An
  // unlimited side stays unlimited: costs grow far slower than the payoff.
  let maxNet = -Infinity;
  let minNet = Infinity;
  const consider = (v: number) => {
    maxNet = Math.max(maxNet, v);
    minNet = Math.min(minNet, v);
  };
  for (const p of data) consider(p.net);
  for (const s of [0, ...legs.map((l) => l.strike)]) consider(netAt(s, grossAt(s)));

  return {
    data,
    maxProfit: gross.maxProfit === Infinity ? Infinity : maxNet,
    maxLoss: gross.maxLoss === -Infinity ? -Infinity : minNet,
    breakevens: findBreakevens(data.map((p) => ({ underlyingPrice: p.underlyingPrice, pnl: p.net }))),
  };
}

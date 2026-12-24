/**
 * @fileoverview Text block that reports trading costs next to a payoff.
 * @module tools/cost-format
 */

import { RATES_CHECKED_ON } from '../data/constants/trading-costs.js';
import type { CostModel, NetPayoff } from '../engine/trading-costs.js';
import { formatCurrency, formatNumber } from '../utils/format.js';

const pct = (r: number) => `${Number((r * 100).toPrecision(6))}%`;
const money = (v: number) => formatCurrency(Math.round(v * 100) / 100);

/**
 * Lines describing costs and the payoff after them.
 * @param brokerageGiven - Whether the caller passed a brokerage figure
 */
export function costLines(model: CostModel, net: NetPayoff, tradeDate: string, brokerageGiven: boolean): string[] {
  const o = model.opening;
  const parts = [
    `STT ${money(o.stt)}`,
    `exchange ${money(o.exchangeCharges)}`,
    `SEBI fee ${money(o.sebiFee)}`,
    `stamp duty ${money(o.stampDuty)}`,
    `GST ${money(o.gst)}`,
  ];
  if (brokerageGiven) parts.push(`brokerage ${money(o.brokerage)}`);

  const notIncluded = [...model.omitted];
  if (!brokerageGiven) notIncluded.push('brokerage (pass brokerage_per_order to add it)');

  return [
    '',
    `💸 Trading costs (estimate, trade date ${tradeDate}, held to expiry)`,
    `Opening costs: ${money(o.total)} (${parts.join(', ')})`,
    'At expiry: STT on long options that finish in the money and the SEBI fee on settled contracts, included in the after-costs figures',
    `After costs: Max Profit ${net.maxProfit === Infinity ? 'Unlimited' : money(net.maxProfit)} | Max Loss ${net.maxLoss === -Infinity ? 'Unlimited' : money(net.maxLoss)} | Breakevens ${net.breakevens.map((b) => '₹' + formatNumber(b, 0)).join(', ') || 'N/A'}`,
    ...(notIncluded.length ? [`Not included: ${notIncluded.join('; ')}`] : []),
    `Rates (checked ${RATES_CHECKED_ON}):`,
    ...model.ratesUsed.map((r) => `  ${r.name}: ${pct(r.rate.rate)} (${r.rate.source})`),
  ];
}

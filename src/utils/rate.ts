/**
 * @module utils/rate
 * Default annual risk-free rate (decimal) for Black-Scholes, IV and POP.
 * Set RISK_FREE_RATE in percent (e.g. "6.5", or "0" to match brokers that
 * quote IV with no interest rate). Defaults to 7 %.
 */

export function parseRiskFreeRate(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0.07;
  const pct = Number(raw.trim().replace(/%$/, ''));
  if (!Number.isFinite(pct) || pct < -5 || pct > 50) {
    console.error(`[config] Ignoring RISK_FREE_RATE="${raw}" (expected a percent between -5 and 50); using 7.`);
    return 0.07;
  }
  return pct / 100;
}

export const DEFAULT_RISK_FREE_RATE = parseRiskFreeRate(process.env['RISK_FREE_RATE']);
export const DEFAULT_RATE_PCT = Number((DEFAULT_RISK_FREE_RATE * 100).toFixed(4));

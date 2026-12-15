/**
 * @module tools/gex-tools
 * gex_levels (gamma exposure by strike, flip level, call/put walls) and
 * pin_risk (where open interest clusters near spot into expiry).
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OptionChainData } from '../data/providers/base.provider.js';
import { resolveLotSize } from '../data/lot-size.js';
import { isBseSymbol } from '../data/providers/bse-archives.js';
import { calculateMaxPain } from '../engine/max-pain.js';
import { chainAsOfMs } from '../engine/forward.js';
import { computeGex, pinCandidates } from '../engine/gex.js';
import { yearsUntil } from '../engine/position.js';
import { DEFAULT_RISK_FREE_RATE } from '../utils/rate.js';
import { formatLargeNumber, formatNumber } from '../utils/format.js';

type GetChain = (symbol: string, expiry?: string) => Promise<OptionChainData>;

const R = DEFAULT_RISK_FREE_RATE;
const SUPPORTED = ['NIFTY', 'BANKNIFTY'];

export const GEX_ASSUMPTION =
  'Assumption: open interest does not show who holds which side. This model assumes dealers are long the calls and short the puts, so call gamma counts positive and put gamma negative. Dealer positioning is assumed, not observed; treat the levels as a model output, not a fact about the market.';

const text = (lines: string[]) => ({ content: [{ type: 'text' as const, text: lines.join('\n') }] });
const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true as const });

function normalise(symbol: string): string | null {
  const s = symbol.toUpperCase().trim();
  const sym = s === 'NIFTY 50' ? 'NIFTY' : s === 'NIFTY BANK' ? 'BANKNIFTY' : s;
  return SUPPORTED.includes(sym) ? sym : null;
}

const unsupported = (symbol: string) =>
  fail(
    `${symbol.toUpperCase()} is not supported: gex_levels and pin_risk cover ${SUPPORTED.join(' and ')}. ` +
      (isBseSymbol(symbol) ? 'SENSEX and BANKEX chains are end-of-day only (BSE has no free live feed), and these figures need live open interest.' : 'Single-stock chains are too thin for these figures to mean much.'),
  );

export function registerGexTools(server: McpServer, getChain: GetChain): void {
  const args = {
    symbol: z.string().trim().min(1).max(30).describe('NIFTY or BANKNIFTY'),
    expiry: z.string().trim().min(1).optional().describe('Expiry as DD-Mon-YYYY or YYYY-MM-DD; defaults to the nearest listed expiry'),
  };

  server.tool(
    'gex_levels',
    'Gamma exposure (GEX) for NIFTY or BANKNIFTY at one expiry, from the option chain: GEX by strike (rupee delta change per 1% move in spot), net GEX, the gamma flip level (where net GEX changes sign), and the call wall and put wall (largest call / put gamma at or beyond spot). Black-Scholes gamma at the chain\'s forward-solved IVs, times open interest x lot size. Dealer positioning is ASSUMED (dealers long calls, short puts), not observed. A calculator of model levels, not a signal or advice. For open-interest levels without gamma use highest_oi_strikes; for expiry pinning use pin_risk.',
    args,
    async ({ symbol, expiry }) => {
      const sym = normalise(symbol);
      if (!sym) return unsupported(symbol);
      const chain = await getChain(sym, expiry);
      const lot = await resolveLotSize(sym, chain.expiryDate);
      const years = yearsUntil(chain.expiryDate, chainAsOfMs(chain.timestamp, Date.now()));
      const g = computeGex({ chain, lotSize: lot, years, r: R });
      const spot = chain.underlyingValue;
      if (!g.strikes.length) return fail(`${sym} ${chain.expiryDate}: no strikes with both open interest and an implied volatility, so GEX cannot be computed.`);

      const pct = (v: number) => `${v >= 0 ? '+' : ''}${(((v - spot) / spot) * 100).toFixed(2)}% vs spot`;
      const sgn = (v: number) => `${v >= 0 ? '+' : '-'}₹${formatLargeNumber(Math.abs(v))}`;
      const regime = g.netGex >= 0 ? 'net GEX positive at spot (model: dealer hedging dampens moves)' : 'net GEX negative at spot (model: dealer hedging amplifies moves)';
      const top = [...g.strikes].sort((a, b) => Math.abs(b.netGex) - Math.abs(a.netGex)).slice(0, 10).sort((a, b) => a.strike - b.strike);

      const lines = [
        `🧲 GEX levels — ${sym} | spot ₹${formatNumber(spot)} | expiry ${chain.expiryDate}${chain.source === 'eod' ? ' | end-of-day data' : ''}`,
        '',
        `Net GEX: ${sgn(g.netGex)} per 1% move — ${regime}`,
        `Gamma flip level: ${g.flipLevel === null ? 'none within ±8% of spot' : `₹${formatNumber(g.flipLevel)} (${pct(g.flipLevel)})`}`,
        `Call wall: ${g.callWall ? `₹${g.callWall.strike} (${sgn(g.callWall.callGex)}, call OI ${formatNumber(g.callWall.callOI, 0)} contracts)` : 'none at or above spot'}`,
        `Put wall: ${g.putWall ? `₹${g.putWall.strike} (${sgn(g.putWall.putGex)}, put OI ${formatNumber(g.putWall.putOI, 0)} contracts)` : 'none at or below spot'}`,
        '',
        'Largest strikes by |net GEX|:',
        '  Strike      Call GEX       Put GEX        Net GEX',
        ...top.map((k) => `  ${String(k.strike).padEnd(8)} ${sgn(k.callGex).padStart(12)} ${sgn(k.putGex).padStart(13)} ${sgn(k.netGex).padStart(14)}`),
        '',
        GEX_ASSUMPTION,
        `Method: gamma at IV from the chain (solved against ${chain.ivBasis === 'forward' ? 'the options-implied forward' : 'spot'}), ${years < 2 / 365 ? 'under 2 days left so gamma is very sensitive to the clock, ' : ''}open interest in contracts x lot ${lot}. GEX = gamma x OI x lot x spot² x 1%. The flip level re-computes net GEX with spot moved ±8% and IVs held fixed, taking the sign change nearest spot.`,
      ];
      if (g.skippedStrikes) lines.push(`Note: ${g.skippedStrikes} strike(s) with open interest had no IV and were left out.`);
      if (chain.source === 'eod' && chain.dataNote) lines.push(`Note: ${chain.dataNote}`);
      return text(lines);
    },
  );

  server.tool(
    'pin_risk',
    'Expiry pin-risk picture for NIFTY or BANKNIFTY at one expiry: time left, the max pain strike, where open interest clusters within ±2% of spot (top three strikes, each one\'s share of that band), and the gamma flip and walls from gex_levels. Descriptive: it shows where positions are concentrated, with dealer positioning ASSUMED, not observed. No prediction and no trade suggestion. For the full strike table use gex_levels.',
    args,
    async ({ symbol, expiry }) => {
      const sym = normalise(symbol);
      if (!sym) return unsupported(symbol);
      const chain = await getChain(sym, expiry);
      const lot = await resolveLotSize(sym, chain.expiryDate);
      const years = yearsUntil(chain.expiryDate, chainAsOfMs(chain.timestamp, Date.now()));
      const spot = chain.underlyingValue;
      const pin = pinCandidates(chain, years);
      const g = computeGex({ chain, lotSize: lot, years, r: R });
      const mp = calculateMaxPain(
        chain.rows.filter((r) => r.CE || r.PE).map((r) => ({ strike: r.strikePrice, callOI: r.CE?.openInterest ?? 0, putOI: r.PE?.openInterest ?? 0 })),
        lot,
      );
      const dist = (v: number) => `${v >= spot ? '+' : ''}${(((v - spot) / spot) * 100).toFixed(2)}%`;
      const days = years * 365;
      const timeLeft = days < 1 ? `${formatNumber(pin.hoursToExpiry, 1)} hours to the 15:30 IST close` : `${formatNumber(days, 1)} days`;

      const lines = [
        `📌 Pin risk — ${sym} | spot ₹${formatNumber(spot)} | expiry ${chain.expiryDate}${chain.source === 'eod' ? ' | end-of-day data' : ''}`,
        `Time left: ${timeLeft}`,
        `Max pain strike: ${mp.maxPainStrike ? `₹${mp.maxPainStrike} (${dist(mp.maxPainStrike)} from spot)` : 'not available'}`,
        '',
        'Open interest clusters within ±2% of spot:',
        ...(pin.candidates.length
          ? pin.candidates.map((c, i) => `  ${i + 1}. ₹${c.strike} (${dist(c.strike)}): call OI ${formatNumber(c.callOI, 0)} + put OI ${formatNumber(c.putOI, 0)} contracts, ${c.sharePct.toFixed(0)}% of the band`)
          : ['  none: no open interest within ±2% of spot']),
        '',
        `Gamma flip: ${g.flipLevel === null ? 'none within ±8% of spot' : `₹${formatNumber(g.flipLevel)} (${dist(g.flipLevel)})`} | Call wall: ${g.callWall ? `₹${g.callWall.strike}` : 'none'} | Put wall: ${g.putWall ? `₹${g.putWall.strike}` : 'none'} | Net GEX ${g.netGex >= 0 ? 'positive' : 'negative'}`,
        '',
        GEX_ASSUMPTION,
        'Open interest and max pain describe positions, not intent: a strike with large OI is not a forecast that price will settle there.',
      ];
      if (chain.source === 'eod' && chain.dataNote) lines.push(`Note: ${chain.dataNote}`);
      return text(lines);
    },
  );
}

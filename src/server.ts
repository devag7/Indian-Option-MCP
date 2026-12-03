/**
 * @module server
 * MCP Server setup — creates the McpServer instance and registers all tools,
 * resources, and prompts for the Indian Options analytics platform.
 */

import { applyForwardIV } from './engine/forward.js';
import { DEFAULT_RISK_FREE_RATE, DEFAULT_RATE_PCT } from './utils/rate.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { createDataProvider } from './data/provider-factory.js';
import { MemoryCache } from './data/cache/memory-cache.js';

// Engine imports
import { optionPrice, calculateGreeks } from './engine/black-scholes.js';
import { calculateIV } from './engine/implied-volatility.js';
import { calculatePayoffAtExpiry, findBreakevens } from './engine/payoff.js';
import { calculateMaxPain } from './engine/max-pain.js';
import { calculatePCR } from './engine/pcr.js';
import { analyzeOIDistribution, detectOIActivity } from './engine/oi-analysis.js';
import {
  calculateIVSmile, calculateIVSkew, calculateIVRank, calculateIVPercentile,
  calculateHistoricalVolatility, hvVsIvAnalysis, expectedMove,
} from './engine/iv-surface.js';
import { STRATEGIES, buildStrategy, suggestStrategies, listStrategies } from './engine/strategy-builder.js';
import { estimateMargin } from './engine/margin-calculator.js';
import { analyzePosition, yearsUntil } from './engine/position.js';
import { probabilityOfProfit, kellyFraction, optimalPositionSize } from './engine/risk-metrics.js';

// Constants
import { getLotSize } from './data/constants/lot-sizes.js';
import { resolveLotSize, assertFnOSymbol } from './data/lot-size.js';
import { nseArchives, archiveIndexName } from './data/providers/nse-archives.js';
import {
  closeToCloseVol,
  parkinsonVol,
  rollingVol,
  percentileRank,
  interpretIvHv,
} from './engine/historical-volatility.js';
import { getNextExpiry, getAllExpiries, hasWeeklyExpiry, isExpiryDay as checkExpiryDay } from './data/constants/expiry-calendar.js';
import { INDICES, getIndexByTradingSymbol } from './data/constants/indices.js';

// Utils
import { daysToExpiry, isMarketOpen, getMarketStatusInfo, expiryDateKey, todayKeyIST } from './utils/date.js';
import { formatCurrency, formatNumber, formatPercent, formatLargeNumber, formatOI, nearestStrike } from './utils/format.js';

// Types — use the provider's own interface, not the model
import type { OptionChainData, OptionData } from './data/providers/base.provider.js';
import { registerAnalyticsTools } from './tools/analytics-tools.js';
import { withToolMetadata } from './tools/tool-metadata.js';

const provider = createDataProvider();
const chainCache = new MemoryCache<OptionChainData>({ maxSize: 50, ttlMs: 10000 });

// ── Lazy provider initialization ─────────────────────────────────────────
// Claude Desktop has a strict timeout on MCP server startup.
// NSE cookie fetch can take 10-15s → we MUST NOT block createServer().
// Instead, the provider initializes lazily on the first tool call.
let providerReady = false;
let providerInitPromise: Promise<void> | null = null;

async function ensureProvider(): Promise<void> {
  if (providerReady) return;
  if (!providerInitPromise) {
    providerInitPromise = provider.initialize().then(() => {
      providerReady = true;
      console.error('Data provider initialized: ' + (provider as { name: string }).name);
    }).catch((err) => {
      providerInitPromise = null; // allow retry
      throw err;
    });
  }
  await providerInitPromise;
}

/** A tool result the client should treat as a failed call (MCP `isError`). */
function fail(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true as const };
}

/** Reward/risk for display: never prints "Infinity". */
function formatRewardRisk(maxProfit: number, maxLoss: number): string {
  if (maxProfit === Infinity) return 'Unlimited reward';
  if (maxLoss === -Infinity) return 'Unlimited risk';
  if (maxLoss >= 0) return 'No risk at expiry';
  if (maxProfit <= 0) return 'No reward at expiry';
  return (maxProfit / Math.abs(maxLoss)).toFixed(2);
}

/** Average of the call and put IV (percent) that are actually quoted, or 0. */
function atmIvPercent(row: OptionChainRowLike): number {
  const ivs = [row.CE?.impliedVolatility, row.PE?.impliedVolatility].filter((v): v is number => !!v && v > 0);
  return ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : 0;
}
type OptionChainRowLike = { CE?: { impliedVolatility?: number }; PE?: { impliedVolatility?: number } };

/** Standard normal two-sided coverage for a sigma multiple, e.g. 1 → 68.3 %. */
function sigmaCoverage(k: number): number {
  // Abramowitz–Stegun erf approximation, |error| < 1.5e-7.
  const x = k / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return y * 100;
}

/** Server version; keep in step with package.json and server.json. */
export const SERVER_VERSION = '1.4.0';

export function createServer(): McpServer {
  const server = withToolMetadata(new McpServer(
    { name: 'indian-option-mcp', version: SERVER_VERSION },
    {
      instructions:
        'Indian NSE F&O options analytics. Market data comes from NSE: live when NSE allows the connection, ' +
        'otherwise the previous session from the official end-of-day archives (tool output says which). ' +
        'Strikes and premiums are in rupees; OI and volume in contracts (lots). Option-chain IVs are solved against the ' +
        'options-implied forward (put-call parity), so call and put IVs agree. Calculators use Black-Scholes ' +
        `with r = ${DEFAULT_RATE_PCT}% unless a rate is given (set RISK_FREE_RATE to change the default). ` + 'Results are analytics, not investment advice, and no tool places orders.',
    },
  ));

  // Fire-and-forget: start init in background (but don't block server startup)
  ensureProvider().catch(() => {});

  // Helper to get cached option chain (ensures provider is ready)
  async function getChain(symbol: string, expiryInput?: string): Promise<OptionChainData> {
    // Normalise "29-dec-2026" / "29-Dec-2026" / "2026-12-29" to one form.
    const expiry = expiryInput ? expiryDateKey(expiryInput) : undefined; // throws on a malformed date
    if (expiry && expiry < todayKeyIST()) {
      throw new Error(`Expiry ${expiryInput} is in the past. Use get_expiry_dates for the listed expiries.`);
    }
    await assertFnOSymbol(symbol);
    await ensureProvider();
    const key = `${symbol}:${expiry || 'nearest'}`;
    const chain = await chainCache.getOrFetch(key, () =>
      provider.getOptionChain(symbol, expiry).then((c) => applyForwardIV(c, DEFAULT_RISK_FREE_RATE)),
    );
    if (!chain.rows.length) {
      chainCache.delete(key);
      throw new Error(
        `No strikes for ${symbol}${expiry ? ` expiry ${expiry}` : ''}. Listed expiries: ${chain.expiryDates.join(', ') || 'none'}.`,
      );
    }
    return chain;
  }

  registerAnalyticsTools(server, getChain);

  // Helper: get index info (strike interval etc)
  function getStrikeInterval(symbol: string, chain?: OptionChainData): number {
    const info = getIndexByTradingSymbol(symbol);
    if (info?.strikeInterval) return info.strikeInterval;
    // Stocks: read the listed strike gap around the money (the most common
    // step among the ~20 strikes nearest spot) instead of assuming 50.
    if (chain?.rows.length) {
      const near = chain.rows
        .map((r) => r.strikePrice)
        .sort((a, b) => Math.abs(a - chain.underlyingValue) - Math.abs(b - chain.underlyingValue))
        .slice(0, 20)
        .sort((a, b) => a - b);
      const counts = new Map<number, number>();
      for (let i = 1; i < near.length; i++) {
        const d = Number((near[i]! - near[i - 1]!).toFixed(4));
        if (d > 0) counts.set(d, (counts.get(d) ?? 0) + 1);
      }
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      if (best) return best[0];
    }
    return 50;
  }

  // ════════════════════════════════════════════════════════════
  // OPTION CHAIN TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'get_option_chain',
    'Get the complete option chain for an Indian F&O symbol (NIFTY, BANKNIFTY, RELIANCE, etc.) with strike prices, LTP, Open Interest, IV, volume, bid/ask for both calls and puts.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Underlying symbol, e.g. NIFTY, BANKNIFTY, RELIANCE'),
      expiry: z.string().trim().min(1).optional().describe('Expiry date (DD-Mon-YYYY or YYYY-MM-DD). Defaults to nearest expiry.'),
      strike_range: z.number().int().min(0).max(200).optional().describe('Number of strikes around ATM to include (default: 10)'),
    },
    async ({ symbol, expiry, strike_range }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      if (!chain.rows.length) {
        return fail(`No strikes found for ${symbol.toUpperCase()}${expiry ? ` expiry ${expiry}` : ''}. Listed expiries: ${chain.expiryDates.join(', ') || 'none'}.`);
      }
      const range = strike_range ?? 10;
      const spotPrice = chain.underlyingValue;

      // Filter to strikes near ATM
      let filteredData = chain.rows;
      if (range > 0) {
        const sorted = [...chain.rows].sort((a, b) =>
          Math.abs(a.strikePrice - spotPrice) - Math.abs(b.strikePrice - spotPrice)
        );
        const nearbyStrikes = new Set(sorted.slice(0, range * 2).map(d => d.strikePrice));
        filteredData = chain.rows.filter(d => nearbyStrikes.has(d.strikePrice));
      }

      // Format as a readable table
      const lines = [
        `📊 Option Chain: ${symbol} | Spot: ₹${formatNumber(spotPrice)}`,
        `📅 Expiry: ${filteredData[0]?.expiryDate || expiry || 'nearest'}`,
        `⏰ Last Updated: ${chain.timestamp}`,
        ...(chain.dataNote ? [`ℹ️ ${chain.dataNote}`] : []),
        ...(chain.ivBasis === 'forward' && chain.forward
          ? [`📐 Options-implied forward: ₹${formatNumber(chain.forward)} (put-call parity). IV% is solved against it, so call and put IVs agree.`]
          : []),
        '',
        'OI, change in OI and volume are in contracts (lots).',
        '',
        'CALLS                                    |  Strike  |                                    PUTS',
        'OI        Chg OI    Volume   IV%     LTP  |          |  LTP     IV%    Volume   Chg OI      OI',
        '-'.repeat(105),
      ];

      // Mark exactly one strike: the listed strike nearest to spot.
      const atmStrike = nearestStrike(filteredData.map((r) => r.strikePrice), spotPrice);
      for (const row of filteredData.sort((a, b) => a.strikePrice - b.strikePrice)) {
        const isATM = row.strikePrice === atmStrike;
        const marker = isATM ? '→' : ' ';

        const ce = row.CE;
        const pe = row.PE;

        const ceStr = ce
          ? `${formatOI(ce.openInterest).padStart(8)} ${((ce.changeinOpenInterest > 0 ? '+' : '') + formatOI(ce.changeinOpenInterest)).padStart(8)} ${formatOI(ce.totalTradedVolume).padStart(8)} ${(ce.impliedVolatility?.toFixed(1) || '-').padStart(6)} ${ce.lastPrice.toFixed(2).padStart(8)}`
          : ' '.repeat(45);
        const peStr = pe
          ? `${pe.lastPrice.toFixed(2).padEnd(8)} ${(pe.impliedVolatility?.toFixed(1) || '-').padEnd(6)} ${formatOI(pe.totalTradedVolume).padEnd(8)} ${((pe.changeinOpenInterest > 0 ? '+' : '') + formatOI(pe.changeinOpenInterest)).padEnd(8)} ${formatOI(pe.openInterest).padEnd(8)}`
          : '';

        lines.push(`${ceStr} |${marker}${row.strikePrice.toString().padStart(7)} | ${peStr}`);
      }

      lines.push('', `Available Expiries: ${chain.expiryDates.slice(0, 8).join(', ')}${chain.expiryDates.length > 8 ? '...' : ''}`);

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'get_expiry_dates',
    'Get all available F&O expiry dates for an Indian stock or index. Use to find weekly/monthly expiries before building strategies. Returns a numbered list of expiry dates sorted chronologically.',
    {
      symbol: z.string().trim().min(1).max(30).describe('NSE underlying symbol, e.g. NIFTY, BANKNIFTY, RELIANCE, TATASTEEL'),
    },
    async ({ symbol }) => {
      const chain = await getChain(symbol.toUpperCase());
      const expiries = chain.expiryDates;
      const text = [
        `📅 Expiry Dates for ${symbol.toUpperCase()}:`,
        ...expiries.map((e, i) => `  ${i + 1}. ${e}`),
      ].join('\n');
      return { content: [{ type: 'text' as const, text }] };
    }
  );

  server.tool(
    'get_spot_price',
    'Get the current spot/underlying price of an Indian stock or index from NSE. Use this to check the latest price before calculating Greeks or building strategies. Returns spot price with timestamp.',
    {
      symbol: z.string().trim().min(1).max(30).describe('NSE underlying symbol, e.g. NIFTY, BANKNIFTY, RELIANCE, INFY'),
    },
    async ({ symbol }) => {
      const chain = await getChain(symbol.toUpperCase());
      return {
        content: [{ type: 'text' as const, text: `${symbol.toUpperCase()} Spot Price: ₹${formatNumber(chain.underlyingValue)}` }],
      };
    }
  );

  // ════════════════════════════════════════════════════════════
  // GREEKS TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'calculate_greeks',
    'Calculate all Option Greeks (Delta, Gamma, Theta, Vega, Rho) for a given option using Black-Scholes model.',
    {
      spot: z.number().positive().describe('Current underlying price'),
      strike: z.number().positive().describe('Option strike price'),
      expiry_days: z.number().min(0).max(3650).describe('Days to expiry'),
      iv: z.number().positive().max(500).describe('Implied Volatility as percentage, e.g. 15 for 15%'),
      type: z.enum(['CE', 'PE']).describe('Option type: CE (Call) or PE (Put)'),
      rate: z.number().min(-5).max(50).optional().describe(`Risk-free rate in % (default: ${DEFAULT_RATE_PCT})`),
    },
    async ({ spot, strike, expiry_days, iv, type, rate }) => {
      const T = Math.max(expiry_days / 365, 1 / (365 * 24));
      const r = (rate ?? DEFAULT_RATE_PCT) / 100;
      const sigma = iv / 100;

      const greeks = calculateGreeks(spot, strike, T, r, sigma, 0, type);
      const price = optionPrice(spot, strike, T, r, sigma, 0, type);

      const text = [
        `🔢 Greeks for ${type} ${strike} (Spot: ₹${spot}, IV: ${iv}%, DTE: ${expiry_days})`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `  Theoretical Price: ₹${price.toFixed(2)}`,
        `  Delta (Δ):  ${greeks.delta.toFixed(4)}    — Price changes ₹${(greeks.delta * 1).toFixed(2)} per ₹1 move`,
        `  Gamma (Γ):  ${greeks.gamma.toFixed(6)}    — Delta changes ${greeks.gamma.toFixed(4)} per ₹1 move`,
        `  Theta (Θ):  ${greeks.theta.toFixed(2)}     — Loses ₹${Math.abs(greeks.theta).toFixed(2)} per day`,
        `  Vega  (ν):  ${greeks.vega.toFixed(2)}     — Changes ₹${greeks.vega.toFixed(2)} per 1% IV change`,
        `  Rho   (ρ):  ${greeks.rho.toFixed(2)}     — Changes ₹${greeks.rho.toFixed(2)} per 1% rate change`,
      ].join('\n');

      return { content: [{ type: 'text' as const, text }] };
    }
  );

  server.tool(
    'calculate_iv',
    'Calculate Implied Volatility from the market price of an option using Newton-Raphson method.',
    {
      market_price: z.number().positive().describe('Current market premium of the option'),
      spot: z.number().positive().describe('Underlying spot price'),
      strike: z.number().positive().describe('Strike price'),
      expiry_days: z.number().min(0).max(3650).describe('Days to expiry'),
      type: z.enum(['CE', 'PE']).describe('Option type'),
      rate: z.number().min(-5).max(50).optional().describe(`Risk-free rate % (default: ${DEFAULT_RATE_PCT})`),
    },
    async ({ market_price, spot, strike, expiry_days, type, rate }) => {
      const T = Math.max(expiry_days / 365, 1 / (365 * 24));
      const r = (rate ?? DEFAULT_RATE_PCT) / 100;
      const iv = calculateIV(market_price, spot, strike, T, r, type);

      if (iv === null) {
        return fail('Could not solve for IV: the price is outside what any volatility can produce (below intrinsic value or above the no-arbitrage bound), or expiry is too close. Check market_price, spot and strike.');
      }

      return {
        content: [{ type: 'text' as const, text: `Implied Volatility for ${type} ${strike}: ${(iv * 100).toFixed(2)}% (annualized)` }],
      };
    }
  );

  server.tool(
    'calculate_option_price',
    'Calculate theoretical option price using Black-Scholes model.',
    {
      spot: z.number().positive().describe('Underlying price'),
      strike: z.number().positive().describe('Strike price'),
      expiry_days: z.number().min(0).max(3650).describe('Days to expiry'),
      iv: z.number().positive().max(500).describe('IV as percentage'),
      type: z.enum(['CE', 'PE']).describe('Option type'),
      rate: z.number().min(-5).max(50).optional().describe(`Risk-free rate % (default: ${DEFAULT_RATE_PCT})`),
    },
    async ({ spot, strike, expiry_days, iv, type, rate }) => {
      const T = Math.max(expiry_days / 365, 1 / (365 * 24));
      const price = optionPrice(spot, strike, T, (rate ?? DEFAULT_RATE_PCT) / 100, iv / 100, 0, type);
      return {
        content: [{ type: 'text' as const, text: `Theoretical ${type} ${strike} price: ₹${price.toFixed(2)} (Spot: ₹${spot}, IV: ${iv}%, DTE: ${expiry_days})` }],
      };
    }
  );

  server.tool(
    'what_if_greeks',
    'What-if scenario: Show how Greeks change under hypothetical spot price, IV, or time conditions.',
    {
      spot: z.number().positive().describe('Hypothetical spot price'),
      strike: z.number().positive().describe('Strike price'),
      iv: z.number().positive().max(500).describe('Hypothetical IV %'),
      days_to_expiry: z.number().min(0).max(3650).describe('Hypothetical days to expiry'),
      type: z.enum(['CE', 'PE']).describe('Option type'),
    },
    async ({ spot, strike, iv, days_to_expiry, type }) => {
      const T = Math.max(days_to_expiry / 365, 1 / (365 * 24));
      const greeks = calculateGreeks(spot, strike, T, DEFAULT_RISK_FREE_RATE, iv / 100, 0, type);
      const price = optionPrice(spot, strike, T, DEFAULT_RISK_FREE_RATE, iv / 100, 0, type);

      const text = [
        `🔮 What-If: ${type} ${strike} @ Spot ₹${spot}, IV ${iv}%, DTE ${days_to_expiry}`,
        `  Price: ₹${price.toFixed(2)} | Δ ${greeks.delta.toFixed(4)} | Γ ${greeks.gamma.toFixed(6)} | Θ ${greeks.theta.toFixed(2)} | ν ${greeks.vega.toFixed(2)}`,
      ].join('\n');
      return { content: [{ type: 'text' as const, text }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // STRATEGY TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'build_strategy',
    'Build a pre-defined options strategy (Iron Condor, Bull Call Spread, Straddle, etc.) with real market prices for an Indian F&O symbol.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Underlying symbol'),
      expiry: z.string().trim().min(1).optional().describe('Expiry date'),
      strategy_name: z.string().describe('Strategy name: iron_condor, bull_call_spread, short_straddle, long_straddle, bear_put_spread, etc. Use list_strategies to see all.'),
      otm_offset: z.number().int().min(0).max(50).optional().describe('Number of strikes away from ATM for OTM legs (default: varies by strategy)'),
    },
    async ({ symbol, expiry, strategy_name, otm_offset }) => {
      const template = STRATEGIES[strategy_name.trim().toLowerCase()];
      if (!template) {
        return fail(`Unknown strategy "${strategy_name}". Available: ${Object.keys(STRATEGIES).join(', ')}.`);
      }
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const spot = chain.underlyingValue;
      const strikeInterval = getStrikeInterval(symbol.toUpperCase(), chain);
      const lotSize = await resolveLotSize(symbol.toUpperCase());

      // Find ATM strike
      const atmStrike = chain.rows.reduce((closest, row) =>
        Math.abs(row.strikePrice - spot) < Math.abs(closest.strikePrice - spot) ? row : closest
      ).strikePrice;

      // Build premium map from actual market prices
      const premiums = new Map<string, number>();
      for (const row of chain.rows) {
        if (row.CE) premiums.set(`${row.strikePrice}-CE`, row.CE.lastPrice);
        if (row.PE) premiums.set(`${row.strikePrice}-PE`, row.PE.lastPrice);
      }

      const params = {
        spotPrice: spot,
        atmStrike,
        strikeInterval,
        expiry: chain.expiryDate || chain.expiryDates[0] || '',
        premiums,
        otmOffset: otm_offset,
      };

      const legs = buildStrategy(template.name, params);

      // Calendar spreads: the long leg is the same strike in the next expiry.
      if (template.name.startsWith('calendar_')) {
        const nearExpiry = chain.expiryDate;
        const farExpiry = chain.expiryDates.find((e) => e > nearExpiry);
        if (!farExpiry) return fail(`${symbol.toUpperCase()} has no expiry after ${nearExpiry}, so a calendar spread cannot be built.`);
        const far = await getChain(symbol.toUpperCase(), farExpiry);
        const [short, long] = legs as [typeof legs[0], typeof legs[0]];
        const farRow = far.rows.find((r) => r.strikePrice === long.strike)?.[long.type];
        const nearRow = chain.rows.find((r) => r.strikePrice === short.strike)?.[short.type];
        if (!farRow || !(farRow.lastPrice > 0) || !nearRow || !(nearRow.lastPrice > 0)) {
          return fail(`No traded price for ${short.type} ${short.strike} in both ${nearExpiry} and ${farExpiry}.`);
        }
        const now = Date.now();
        const ivOf = (q: { impliedVolatility: number; lastPrice: number }, exp: string) =>
          q.impliedVolatility > 0
            ? q.impliedVolatility / 100
            : calculateIV(q.lastPrice, (exp === nearExpiry ? chain : far).ivUnderlying ?? spot, short.strike, yearsUntil(exp, now), DEFAULT_RISK_FREE_RATE, short.type) ?? 0.15;
        const rep = analyzePosition([
          { type: short.type, strike: short.strike, expiry: nearExpiry, action: 'SELL', units: lotSize, entryPrice: nearRow.lastPrice, currentPrice: nearRow.lastPrice, iv: ivOf(nearRow, nearExpiry), underlyingRatio: chain.ivUnderlying ? chain.ivUnderlying / spot : undefined },
          { type: long.type, strike: long.strike, expiry: farExpiry, action: 'BUY', units: lotSize, entryPrice: farRow.lastPrice, currentPrice: farRow.lastPrice, iv: ivOf(farRow, farExpiry), underlyingRatio: far.ivUnderlying ? far.ivUnderlying / spot : undefined },
        ], spot, now);
        const debit = farRow.lastPrice - nearRow.lastPrice;
        const lines = [
          `📋 ${template.displayName} — ${symbol.toUpperCase()}`,
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
          `📊 Spot: ₹${formatNumber(spot)} | Strike: ${short.strike} | Lot: ${lotSize}`,
          `📅 Sell ${nearExpiry}, buy ${farExpiry}`,
          `🎯 Outlook: ${template.outlook}`,
          '',
          '📐 Legs:',
          `  🔴 SELL 1x ${short.type} ${short.strike} ${nearExpiry} @ ₹${nearRow.lastPrice.toFixed(2)}`,
          `  🟢 BUY 1x ${long.type} ${long.strike} ${farExpiry} @ ₹${farRow.lastPrice.toFixed(2)}`,
          '',
          `💰 Net ${debit >= 0 ? 'Debit' : 'Credit'}: ₹${Math.abs(debit).toFixed(2)} per share (${formatCurrency(Math.abs(debit) * lotSize)} per lot)`,
          '',
          `At the ${nearExpiry} expiry (far leg valued with Black-Scholes at its current IV — an estimate):`,
          `📈 Max Profit: ${rep.maxProfit === null ? 'Unlimited' : formatCurrency(rep.maxProfit)}`,
          `📉 Max Loss:   ${rep.maxLoss === null ? 'Unlimited' : formatCurrency(rep.maxLoss)}`,
          `📍 Breakevens: ${rep.breakevens.length ? rep.breakevens.map((b) => '₹' + formatNumber(b, 0)).join(', ') : 'none within ±30%'}`,
          '',
          `ℹ️ ${template.description}`,
        ];
        return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
      }

      const unpriced = legs.filter((l) => !(premiums.get(`${l.strike}-${l.type}`)! > 0));
      if (unpriced.length) {
        return fail(
          `${template.displayName} needs ${unpriced.map((l) => `${l.type} ${l.strike}`).join(', ')}, which ${unpriced.length > 1 ? 'have' : 'has'} no traded price in the ${chain.expiryDate} chain. Try a smaller otm_offset or another expiry.`,
        );
      }

      // Calculate payoff — map strategy legs to payoff legs (add expiry field)
      const payoffLegs = legs.map(l => ({
        type: l.type,
        strike: l.strike,
        premium: l.premium,
        qty: l.qty,
        action: l.action,
        expiry: l.expiry,
      }));
      // These strategies protect or monetise underlying you already hold:
      // model one lot bought at spot (a zero-strike call pays S − spot).
      const holdsUnderlying = ['covered_call', 'collar', 'protective_put'].includes(template.name);
      if (holdsUnderlying) {
        payoffLegs.push({ type: 'CE', strike: 0, premium: spot, qty: 1, action: 'BUY', expiry: chain.expiryDate });
      }

      const payoff = calculatePayoffAtExpiry(
        payoffLegs,
        { min: spot * 0.85, max: spot * 1.15, steps: 100 },
        lotSize
      );

      // Net premium
      let netPremium = 0;
      for (const l of legs) {
        if (l.action === 'SELL') netPremium += l.premium * l.qty;
        else netPremium -= l.premium * l.qty;
      }

      const isCredit = netPremium > 0;

      const lines = [
        `📋 ${template.displayName} — ${symbol.toUpperCase()}`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        `📊 Spot: ₹${formatNumber(spot)} | ATM: ${atmStrike} | Lot: ${lotSize}`,
        `📅 Expiry: ${chain.expiryDate}`,
        `🎯 Outlook: ${template.outlook}`,
        `⚠️ Risk Level: ${template.riskLevel}`,
        '',
        '📐 Legs:',
        ...legs.map(l => `  ${l.action === 'BUY' ? '🟢 BUY' : '🔴 SELL'} ${l.qty}x ${l.type} ${l.strike} @ ₹${l.premium.toFixed(2)}`),
        ...(holdsUnderlying ? [`  📦 HOLD 1 lot of ${symbol.toUpperCase()} bought at spot ₹${formatNumber(spot)} (assumed; P&L below includes it)`] : []),
        '',
        `💰 Net Premium: ${isCredit ? '🟢 Credit' : '🔴 Debit'} ₹${Math.abs(netPremium).toFixed(2)} per share`,
        `   Per Lot: ${formatCurrency(Math.abs(netPremium) * lotSize)}`,
        '',
        `📈 Max Profit: ${payoff.maxProfit === Infinity ? 'Unlimited' : formatCurrency(payoff.maxProfit)}`,
        `📉 Max Loss:   ${payoff.maxLoss === -Infinity ? 'Unlimited' : formatCurrency(payoff.maxLoss)}`,
        `⚖️ Reward/Risk: ${formatRewardRisk(payoff.maxProfit, payoff.maxLoss)}`,
        `📍 Breakevens:  ${payoff.breakevens.map(b => '₹' + formatNumber(b, 0)).join(', ') || 'N/A'}`,
        '',
        `ℹ️ ${template.description}`,
        `📖 Max Profit: ${template.maxProfit}`,
        `📖 Max Loss: ${template.maxLoss}`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'custom_strategy',
    'Build a custom multi-leg options strategy with specific strikes and actions.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Underlying symbol'),
      legs: z.array(z.object({
        type: z.enum(['CE', 'PE']),
        strike: z.number().positive(),
        action: z.enum(['BUY', 'SELL']),
        qty: z.number().int().positive().max(1000).default(1),
      })).min(1).max(20).describe('Array of strategy legs'),
      expiry: z.string().trim().min(1).optional(),
    },
    async ({ symbol, legs, expiry }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const spot = chain.underlyingValue;
      const lotSize = await resolveLotSize(symbol.toUpperCase());

      // Get real premiums from market data; refuse legs the chain cannot price.
      const missing: string[] = [];
      const fullLegs = legs.map(l => {
        const row = chain.rows.find(r => r.strikePrice === l.strike);
        const premium = (l.type === 'CE' ? row?.CE?.lastPrice : row?.PE?.lastPrice) ?? 0;
        if (!(premium > 0)) missing.push(`${l.type} ${l.strike}`);
        return { ...l, premium, expiry: chain.expiryDate };
      });
      if (missing.length) {
        const strikes = chain.rows.map(r => r.strikePrice).sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot)).slice(0, 7).sort((a, b) => a - b);
        return fail(`No traded price for ${missing.join(', ')} in the ${symbol.toUpperCase()} ${chain.expiryDate} chain. Strikes near spot: ${strikes.join(', ')}.`);
      }

      const payoff = calculatePayoffAtExpiry(
        fullLegs,
        { min: spot * 0.85, max: spot * 1.15, steps: 100 },
        lotSize
      );

      let netPremium = 0;
      for (const l of fullLegs) {
        netPremium += (l.action === 'SELL' ? 1 : -1) * l.premium * l.qty;
      }

      const lines = [
        `📋 Custom Strategy — ${symbol.toUpperCase()}`,
        `Spot: ₹${formatNumber(spot)} | Lot: ${lotSize} | Expiry: ${chain.expiryDate}`,
        '',
        ...fullLegs.map(l => `  ${l.action === 'BUY' ? '🟢 BUY' : '🔴 SELL'} ${l.qty}x ${l.type} ${l.strike} @ ₹${l.premium.toFixed(2)}`),
        '',
        `Net: ${netPremium > 0 ? 'Credit' : 'Debit'} ₹${Math.abs(netPremium).toFixed(2)}/share (₹${formatNumber(Math.abs(netPremium) * lotSize)} per lot)`,
        `Max Profit: ${payoff.maxProfit === Infinity ? 'Unlimited' : formatCurrency(payoff.maxProfit)}`,
        `Max Loss: ${payoff.maxLoss === -Infinity ? 'Unlimited' : formatCurrency(payoff.maxLoss)}`,
        `Breakevens: ${payoff.breakevens.map(b => '₹' + formatNumber(b, 0)).join(', ') || 'N/A'}`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'suggest_strategy',
    'Get AI-friendly strategy suggestions based on your market outlook, risk preference, and capital.',
    {
      outlook: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL', 'VOLATILE']).describe('Your market view'),
      risk_level: z.enum(['LOW', 'MODERATE', 'HIGH', 'VERY_HIGH']).optional().describe('Maximum acceptable risk level'),
    },
    async ({ outlook, risk_level }) => {
      const suggestions = suggestStrategies(outlook, risk_level);

      const lines = [
        `💡 Strategy Suggestions for ${outlook} outlook${risk_level ? ` (max risk: ${risk_level})` : ''}:`,
        '',
        ...suggestions.map((s, i) => [
          `${i + 1}. ${s.displayName} [${s.riskLevel}]`,
          `   ${s.description}`,
          `   📊 ${s.outlook}`,
          `   Max Profit: ${s.maxProfit} | Max Loss: ${s.maxLoss}`,
          `   Use: build_strategy with strategy_name="${s.name}"`,
          '',
        ].join('\n')),
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'list_strategies',
    'List all available pre-built options strategies, optionally filtered by category.',
    {
      category: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL', 'VOLATILITY']).optional(),
    },
    async ({ category }) => {
      const strategies = listStrategies(category);

      const lines = [
        `📚 Available Strategies${category ? ` (${category})` : ''}:`,
        '',
        ...strategies.map(s =>
          `  • ${s.name.padEnd(28)} ${s.displayName.padEnd(28)} [${s.riskLevel.padEnd(9)}] ${s.legCount} legs`
        ),
        '',
        'Use build_strategy with the strategy name to build it with real market prices.',
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'calculate_payoff',
    'Calculate the payoff/P&L at expiry for given option legs at various underlying prices.',
    {
      legs: z.array(z.object({
        type: z.enum(['CE', 'PE']),
        strike: z.number().positive(),
        premium: z.number().min(0),
        qty: z.number().int().positive().max(1000).default(1),
        action: z.enum(['BUY', 'SELL']),
      })).min(1).max(20),
      spot_price: z.number().positive().describe('Current spot price for range calculation'),
      lot_size: z.number().int().positive().describe('Lot size'),
    },
    async ({ legs, spot_price, lot_size }) => {
      // Add expiry field required by the payoff engine
      const legsWithExpiry = legs.map(l => ({ ...l, expiry: '' }));
      const payoff = calculatePayoffAtExpiry(
        legsWithExpiry,
        { min: spot_price * 0.85, max: spot_price * 1.15, steps: 50 },
        lot_size
      );

      const lines = [
        `📊 Payoff Analysis (per lot of ${lot_size})`,
        `Max Profit: ${payoff.maxProfit === Infinity ? 'Unlimited' : formatCurrency(payoff.maxProfit)}`,
        `Max Loss: ${payoff.maxLoss === -Infinity ? 'Unlimited' : formatCurrency(payoff.maxLoss)}`,
        `Breakevens: ${payoff.breakevens.map(b => '₹' + formatNumber(b, 0)).join(', ')}`,
        '',
        'Price     │ P&L',
        '──────────┼──────────',
        ...payoff.data
          .filter((_, i) => i % 3 === 0) // show every 3rd point
          .map(p => `₹${formatNumber(p.underlyingPrice, 0).padStart(8)} │ ${p.pnl >= 0 ? '+' : ''}${formatCurrency(p.pnl)}`),
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // OI ANALYSIS TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'calculate_max_pain',
    'Calculate the Max Pain strike price — the price at which option buyers lose the most money.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Symbol, e.g. NIFTY'),
      expiry: z.string().trim().min(1).optional(),
    },
    async ({ symbol, expiry }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const lotSize = await resolveLotSize(symbol.toUpperCase());

      const oiData = chain.rows
        .filter(r => r.CE || r.PE)
        .map(r => ({
          strike: r.strikePrice,
          callOI: r.CE?.openInterest ?? 0,
          putOI: r.PE?.openInterest ?? 0,
        }));

      const result = calculateMaxPain(oiData, lotSize);

      const lines = [
        `🎯 Max Pain Analysis — ${symbol.toUpperCase()}`,
        `Spot: ₹${formatNumber(chain.underlyingValue)} | Expiry: ${chain.expiryDate}`,
        '',
        `🎯 Max Pain Strike: ₹${result.maxPainStrike}`,
        `   Distance from Spot: ${formatPercent(((result.maxPainStrike - chain.underlyingValue) / chain.underlyingValue) * 100)}`,
        '',
        'Top 5 pain levels:',
        ...result.painByStrike
          .sort((a, b) => a.totalPain - b.totalPain)
          .slice(0, 5)
          .map((p, i) => `  ${i + 1}. ₹${p.strike} — Total Pain: ${formatLargeNumber(p.totalPain)}`),
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'get_pcr',
    'Calculate Put-Call Ratio (PCR) based on Open Interest, Volume, and OI Change.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Symbol'),
      expiry: z.string().trim().min(1).optional(),
    },
    async ({ symbol, expiry }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);

      const oiData = chain.rows
        .filter(r => r.CE || r.PE)
        .map(r => ({
          strike: r.strikePrice,
          callOI: r.CE?.openInterest ?? 0,
          putOI: r.PE?.openInterest ?? 0,
          callVolume: r.CE?.totalTradedVolume ?? 0,
          putVolume: r.PE?.totalTradedVolume ?? 0,
          callOIChange: r.CE?.changeinOpenInterest ?? 0,
          putOIChange: r.PE?.changeinOpenInterest ?? 0,
        }));

      const pcr = calculatePCR(oiData);

      const lines = [
        `📊 Put-Call Ratio — ${symbol.toUpperCase()}`,
        `Expiry: ${chain.expiryDate}`,
        '',
        `  OI PCR:     ${pcr.oiPCR.toFixed(3)}`,
        `  Volume PCR: ${pcr.volumePCR.toFixed(3)}`,
        `  Change PCR: ${pcr.changePCR?.toFixed(3) ?? 'N/A'}`,
        '',
        `  📍 Interpretation: ${pcr.interpretation}`,
        '',
        `  OI PCR > 1.2 → heavy put writing → read as BULLISH`,
        `  OI PCR < 0.8 → heavy call writing → read as BEARISH`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'highest_oi_strikes',
    'Find strikes with highest Open Interest — these act as support (Put OI) and resistance (Call OI) levels.',
    {
      symbol: z.string().trim().min(1).max(30),
      expiry: z.string().trim().min(1).optional(),
      top_n: z.number().int().min(1).max(50).optional().describe('Number of top strikes to show (default: 5)'),
    },
    async ({ symbol, expiry, top_n }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const n = top_n ?? 5;

      const oiData = chain.rows.map(r => ({
        strike: r.strikePrice,
        callOI: r.CE?.openInterest ?? 0,
        putOI: r.PE?.openInterest ?? 0,
        callOIChange: r.CE?.changeinOpenInterest,
        putOIChange: r.PE?.changeinOpenInterest,
      }));

      const analysis = analyzeOIDistribution(oiData);

      const lines = [
        `🏔️ OI-Based Support & Resistance — ${symbol.toUpperCase()}`,
        `Spot: ₹${formatNumber(chain.underlyingValue)}`,
        '',
        `🔴 RESISTANCE (Highest Call OI — Sellers defending):`,
        ...analysis.topCallOIStrikes.slice(0, n).map((s, i) =>
          `  ${i + 1}. ₹${s.strike} — OI: ${formatOI(s.oi)}`
        ),
        '',
        `🟢 SUPPORT (Highest Put OI — Sellers defending):`,
        ...analysis.topPutOIStrikes.slice(0, n).map((s, i) =>
          `  ${i + 1}. ₹${s.strike} — OI: ${formatOI(s.oi)}`
        ),
        '',
        `📊 ${analysis.summary}`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'oi_change_analysis',
    'Analyze Change in Open Interest across strikes to identify emerging support/resistance and market sentiment.',
    {
      symbol: z.string().trim().min(1).max(30),
      expiry: z.string().trim().min(1).optional(),
    },
    async ({ symbol, expiry }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);

      const oiData = chain.rows
        .filter(r => (r.CE?.changeinOpenInterest ?? 0) !== 0 || (r.PE?.changeinOpenInterest ?? 0) !== 0)
        .map(r => ({
          strike: r.strikePrice,
          callOI: r.CE?.openInterest ?? 0,
          putOI: r.PE?.openInterest ?? 0,
          callOIChange: r.CE?.changeinOpenInterest ?? 0,
          putOIChange: r.PE?.changeinOpenInterest ?? 0,
        }));

      const analysis = analyzeOIDistribution(oiData);

      const lines = [
        `📈 OI Change Analysis — ${symbol.toUpperCase()}`,
        '',
        `🔴 Highest Call OI Increase (Emerging Resistance): ₹${analysis.highestCallOIChange.strike} (${analysis.highestCallOIChange.change > 0 ? '+' : ''}${formatOI(analysis.highestCallOIChange.change)})`,
        `🟢 Highest Put OI Increase (Emerging Support): ₹${analysis.highestPutOIChange.strike} (${analysis.highestPutOIChange.change > 0 ? '+' : ''}${formatOI(analysis.highestPutOIChange.change)})`,
        '',
        `📊 ${analysis.summary}`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // IV ANALYTICS TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'iv_smile',
    'Get the IV Smile — Implied Volatility across different strike prices for a single expiry.',
    {
      symbol: z.string().trim().min(1).max(30),
      expiry: z.string().trim().min(1).optional(),
    },
    async ({ symbol, expiry }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const spot = chain.underlyingValue;

      const smileData = chain.rows
        .filter(r => (r.CE?.impliedVolatility && r.CE.impliedVolatility > 0) || (r.PE?.impliedVolatility && r.PE.impliedVolatility > 0))
        .map(r => ({
          strike: r.strikePrice,
          callIV: r.CE?.impliedVolatility ? r.CE.impliedVolatility : null,
          putIV: r.PE?.impliedVolatility ? r.PE.impliedVolatility : null,
        }));

      const smile = calculateIVSmile(smileData, spot);
      const skew = calculateIVSkew(smileData, spot);

      const lines = [
        `📈 IV Smile — ${symbol.toUpperCase()} (Spot: ₹${formatNumber(spot)})`,
        '',
        'Strike    │ Moneyness │ Call IV │ Put IV │ Avg IV',
        '──────────┼───────────┼─────────┼────────┼────────',
        ...smile
          .filter(p => Math.abs(p.moneyness - 1) < 0.1) // Show strikes within 10% of ATM
          .map(p =>
            `${('₹' + p.strike).padStart(9)} │ ${p.moneyness.toFixed(3).padStart(9)} │ ${(p.callIV?.toFixed(1) ?? '-').padStart(7)} │ ${(p.putIV?.toFixed(1) ?? '-').padStart(6)} │ ${(p.avgIV?.toFixed(1) ?? '-').padStart(6)}`
          ),
        '',
        `📐 IV Skew: ${skew.skew.toFixed(4)}`,
        `   ${skew.description}`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'expected_move',
    'Calculate the Expected Move — the price range the market expects the underlying to stay within by expiry.',
    {
      symbol: z.string().trim().min(1).max(30),
      expiry: z.string().trim().min(1).optional(),
      confidence: z.number().positive().max(5).optional().describe('Sigma multiplier: 1=68%, 1.645=90%, 1.96=95% (default: 1)'),
    },
    async ({ symbol, expiry: expiryInput, confidence }) => {
      const chain = await getChain(symbol.toUpperCase(), expiryInput);
      const spot = chain.underlyingValue;

      // Get ATM IV
      const atmRow = chain.rows.reduce((closest, r) =>
        Math.abs(r.strikePrice - spot) < Math.abs(closest.strikePrice - spot) ? r : closest
      );
      const atmIV = atmIvPercent(atmRow) / 100; // convert % to decimal
      if (!(atmIV > 0)) {
        return fail(`No implied volatility is quoted at the ${symbol.toUpperCase()} ATM strike ${atmRow.strikePrice} for ${chain.expiryDate}; cannot size the expected move.`);
      }
      const dte = daysToExpiry(chain.expiryDate);
      // On expiry day use the rest of the session (~a quarter day) rather than zero.
      const move = expectedMove(spot, atmIV, Math.max(dte, 0.25), confidence ?? 1);

      const confLabel = `${sigmaCoverage(confidence ?? 1).toFixed(1)}%`;

      const lines = [
        `📏 Expected Move — ${symbol.toUpperCase()}`,
        `Spot: ₹${formatNumber(spot)} | ATM IV: ${(atmIV * 100).toFixed(1)}% | Expiry: ${chain.expiryDate} (${dte} day${dte === 1 ? '' : 's'})`,
        '',
        `At ${confidence ?? 1}σ (${confLabel} probability):`,
        `  📈 Upper Range: ₹${formatNumber(move.upper)}`,
        `  📉 Lower Range: ₹${formatNumber(move.lower)}`,
        `  📏 Total Range:  ₹${formatNumber(move.range)} (${formatPercent(move.movePercent)})`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // MARKET DATA TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'market_overview',
    'Get a comprehensive overview of Indian market indices — NIFTY, BANKNIFTY with current values and key options data.',
    {},
    async () => {
      const results: string[] = ['📊 Indian Market Overview', ''];

      for (const idx of ['NIFTY', 'BANKNIFTY']) {
        try {
          const chain = await getChain(idx);
          const spot = chain.underlyingValue;
          const lotSize = await resolveLotSize(idx);

          // ATM data
          const atmRow = chain.rows.reduce((closest, r) =>
            Math.abs(r.strikePrice - spot) < Math.abs(closest.strikePrice - spot) ? r : closest
          );
          // NSE reports IV in percent; average only the legs that have one.
          const ivs = [atmRow.CE?.impliedVolatility, atmRow.PE?.impliedVolatility].filter((v): v is number => !!v && v > 0);
          const atmIV = ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : 0;

          // PCR
          const totalCallOI = chain.rows.reduce((s, r) => s + (r.CE?.openInterest ?? 0), 0);
          const totalPutOI = chain.rows.reduce((s, r) => s + (r.PE?.openInterest ?? 0), 0);
          const pcr = totalCallOI > 0 ? totalPutOI / totalCallOI : 0;

          results.push(
            `${idx}: ₹${formatNumber(spot)} | ATM IV: ${atmIV ? atmIV.toFixed(1) + '%' : 'n/a'} | PCR: ${pcr.toFixed(3)} | Lot: ${lotSize}`,
          );
        } catch {
          results.push(`${idx}: Data unavailable`);
        }
      }

      const status = getMarketStatusInfo();
      results.push('', `🕐 ${status.message}`);

      return { content: [{ type: 'text' as const, text: results.join('\n') }] };
    }
  );

  server.tool(
    'market_status',
    'Check if the Indian stock market (NSE) is currently open or closed. Returns market status with trading hours info. Use before placing trades or to explain why data may be stale. Accounts for weekends and Indian market holidays.',
    {},
    async () => {
      const status = getMarketStatusInfo();
      return {
        content: [{ type: 'text' as const, text: `${status.isOpen ? '🟢' : '🔴'} ${status.message}` }],
      };
    }
  );

  server.tool(
    'lot_size',
    'Get the F&O lot size (number of shares per contract) for any NSE stock or index. Essential for calculating strategy costs, margin, and position sizing. Returns the current lot size as defined by NSE.',
    {
      symbol: z.string().trim().min(1).max(30).describe('NSE F&O symbol, e.g. NIFTY (65), BANKNIFTY (30), RELIANCE, TATASTEEL'),
    },
    async ({ symbol }) => {
      const sym = symbol.toUpperCase();
      try {
        const live = await nseArchives.getLotSize(sym);
        if (live) {
          return {
            content: [{ type: 'text' as const, text: `Lot size for ${sym}: ${live.lotSize} shares per lot (NSE F&O bhavcopy, ${live.asOf})` }],
          };
        }
      } catch (err) {
        console.error(`[lot_size] archive lookup failed: ${err instanceof Error ? err.message : err}`);
      }
      const size = getLotSize(sym);
      return {
        content: [{ type: 'text' as const, text: `Lot size for ${sym}: ${size} shares per lot (bundled table — could not confirm against today's NSE contract file)` }],
      };
    }
  );

  server.tool(
    'next_expiry',
    'Get the next upcoming F&O expiry date for an Indian stock or index. Weekly expiries exist only for NIFTY (Tuesday) and SENSEX (Thursday); all other contracts are monthly (NSE: last Tuesday, BSE: last Thursday), moved to the previous trading day on holidays. Use to determine time-to-expiry for Greeks calculations or strategy timing.',
    {
      symbol: z.string().trim().min(1).max(30).describe('NSE F&O symbol, e.g. NIFTY, BANKNIFTY, RELIANCE'),
      weekly: z.boolean().optional().describe('If true, get the weekly expiry (NIFTY and SENSEX only)'),
    },
    async ({ symbol, weekly }) => {
      const sym = symbol.toUpperCase();
      const wantWeekly = weekly ?? false;
      const weeklyAvailable = hasWeeklyExpiry(sym);
      const expiry = getNextExpiry(sym, wantWeekly);
      const kind = wantWeekly && weeklyAvailable ? 'weekly' : 'monthly';
      const iso = expiry.toISOString().slice(0, 10);
      const day = expiry.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
      const lines = [`Next ${kind} expiry for ${sym}: ${iso} (${day})`];
      if (wantWeekly && !weeklyAvailable) {
        lines.push(`Note: ${sym} has no weekly contracts (only NIFTY on NSE and SENSEX on BSE do), so the monthly expiry is shown.`);
      }
      lines.push('Computed from exchange rules and the bundled holiday calendar; get_expiry_dates returns the live NSE list.');
      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // NSE MARKET DATA (official end-of-day archives — work from any network)
  // ════════════════════════════════════════════════════════════

  server.tool(
    'get_price_history',
    'Get daily OHLCV price history for an NSE index (NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, NIFTYNXT50, INDIAVIX) or any NSE-listed stock, from the official NSE end-of-day archives (bhavcopy). Use for trend context, support/resistance, recent range, or to feed volatility analysis. Works after hours and from networks where the live NSE API is blocked.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Index (NIFTY, BANKNIFTY, INDIAVIX …) or NSE equity symbol (RELIANCE, TCS …)'),
      days: z.number().int().min(1).max(250).optional().describe('Number of trading sessions to return (default 20, max 250)'),
    },
    async ({ symbol, days }) => {
      const n = days ?? 20;
      const { bars, gaps } = await nseArchives.getDailyBarsWithGaps(symbol, n);
      const first = bars[0]!;
      const last = bars[bars.length - 1]!;
      const hi = Math.max(...bars.map((b) => b.high));
      const lo = Math.min(...bars.map((b) => b.low));
      const chg = ((last.close - first.open) / first.open) * 100;
      const lines = [
        `📈 ${symbol.toUpperCase()} — last ${bars.length} sessions (NSE end-of-day archives)`,
        `Range: ${formatNumber(lo)} – ${formatNumber(hi)} | Change over period: ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% | Last close ${formatNumber(last.close)} on ${last.date}`,
        '',
        'Date         Open        High        Low         Close       Volume',
        '-'.repeat(72),
        ...(gaps.length ? [`⚠️ Could not download ${gaps.length} session(s): ${gaps.join(', ')} (NSE archive throttling — retry later).`, ''] : []),
        ...bars.map((b) =>
          `${b.date}  ${b.open.toFixed(2).padStart(10)}  ${b.high.toFixed(2).padStart(10)}  ${b.low.toFixed(2).padStart(10)}  ${b.close.toFixed(2).padStart(10)}  ${b.volume ? formatLargeNumber(b.volume).padStart(10) : '         -'}`,
        ),
      ];
      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'historical_volatility',
    'Compare implied volatility with realised (historical) volatility for an Indian index or F&O stock — the key test for whether options are cheap or expensive. Returns close-to-close HV (10/20/60-day), Parkinson HV, where current HV sits in its 1-year range, current ATM IV, the IV/HV ratio with interpretation, and India VIX for indices. Use before choosing between premium-selling and premium-buying strategies.',
    {
      symbol: z.string().trim().min(1).max(30).describe('NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY or an F&O stock like RELIANCE'),
      window: z.number().int().min(5).max(120).optional().describe('Main HV look-back in trading days (default 20)'),
    },
    async ({ symbol, window }) => {
      const sym = symbol.toUpperCase();
      const w = window ?? 20;
      // Indices: ~1 year (small files). Stocks: ~3 months, since each equity
      // bhavcopy is ~200 KB and covers every listed stock.
      const sessions = archiveIndexName(sym) ? 252 : 70;
      const { bars, gaps } = await nseArchives.getDailyBarsWithGaps(sym, sessions);
      const pct = (v: number | null) => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);

      const hvMain = closeToCloseVol(bars, w);
      const series = rollingVol(bars, w);
      const rank = hvMain !== null ? percentileRank(series, hvMain) : null;

      const lines = [
        `📉 Volatility check: ${sym} (as of ${bars[bars.length - 1]!.date}, ${bars.length} sessions of history)`,
        '',
        `Realised volatility (annualised):`,
        `  HV 10-day:            ${pct(closeToCloseVol(bars, 10))}`,
        `  HV ${String(w).padEnd(2)}-day:            ${pct(hvMain)}${rank !== null ? `  (${rank.toFixed(0)}th percentile of the last ${bars.length} sessions)` : ''}`,
        `  HV 60-day:            ${pct(closeToCloseVol(bars, 60))}`,
        `  Parkinson ${w}-day:     ${pct(parkinsonVol(bars, w))}  (uses intraday range)`,
        ...(gaps.length
          ? [`  ⚠️ ${gaps.length} session(s) could not be downloaded (${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? ' …' : ''}); figures spanning them are less reliable.`]
          : []),
      ];

      if (archiveIndexName(sym) && sym !== 'INDIAVIX') {
        try {
          const vix = await nseArchives.getDailyBars('INDIAVIX', 1);
          lines.push(`  India VIX:            ${vix[0]!.close.toFixed(2)} (30-day implied vol of NIFTY)`);
        } catch { /* optional */ }
      }

      try {
        const chain = await getChain(sym);
        const spot = chain.underlyingValue;
        const atm = chain.rows.reduce((best, r) =>
          Math.abs(r.strikePrice - spot) < Math.abs(best.strikePrice - spot) ? r : best);
        const ivs = [atm.CE?.impliedVolatility, atm.PE?.impliedVolatility].filter((v): v is number => !!v && v > 0);
        if (ivs.length && hvMain) {
          const iv = ivs.reduce((a, b) => a + b, 0) / ivs.length / 100;
          lines.push(
            '',
            `Implied volatility (ATM ${atm.strikePrice}, expiry ${chain.expiryDate}${chain.source === 'eod' ? ', end-of-day' : ''}): ${pct(iv)}`,
            `IV / HV${w}: ${(iv / hvMain).toFixed(2)}`,
            interpretIvHv(iv, hvMain),
          );
        }
      } catch (err) {
        lines.push('', `ATM IV unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // RISK MANAGEMENT TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'estimate_margin',
    'Estimate the margin required for an options strategy (SPAN + Exposure margin).',
    {
      symbol: z.string().trim().min(1).max(30),
      legs: z.array(z.object({
        type: z.enum(['CE', 'PE']),
        strike: z.number().positive(),
        premium: z.number().min(0),
        qty: z.number().int().positive().max(1000).default(1),
        action: z.enum(['BUY', 'SELL']),
      })).min(1).max(20),
    },
    async ({ symbol, legs }) => {
      const chain = await getChain(symbol.toUpperCase());
      const spot = chain.underlyingValue;
      const lotSize = await resolveLotSize(symbol.toUpperCase());

      const margin = estimateMargin(legs, spot, lotSize);

      const lines = [
        `💰 Margin Estimate — ${symbol.toUpperCase()}`,
        `Spot: ₹${formatNumber(spot)} | Lot: ${lotSize}`,
        '',
        `  SPAN Margin:     ${formatCurrency(margin.spanMargin)}`,
        `  Exposure Margin: ${formatCurrency(margin.exposureMargin)}`,
        `  Total Margin:    ${formatCurrency(margin.totalMargin)}`,
        margin.premiumReceived > 0 ? `  Premium Received: ${formatCurrency(margin.premiumReceived)}` : '',
        margin.marginBenefit > 0 ? `  Hedge Benefit:    ${formatCurrency(margin.marginBenefit)}` : '',
        '',
        '⚠️ Note: This is an estimate. Actual margins are calculated by the exchange using SPAN.',
      ].filter(Boolean);

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'probability_of_profit',
    'Calculate the Probability of Profit (POP) for an options strategy using log-normal distribution.',
    {
      breakevens: z.array(z.number().positive()).min(1).max(10).describe('Breakeven price(s) of the strategy'),
      spot_price: z.number(),
      iv: z.number().positive().max(500).describe('IV as percentage'),
      days_to_expiry: z.number().min(0).max(3650),
      strategy_type: z.enum(['CREDIT', 'DEBIT']),
    },
    async ({ breakevens, spot_price, iv, days_to_expiry, strategy_type }) => {
      const pop = probabilityOfProfit(breakevens, spot_price, iv / 100, days_to_expiry, strategy_type);

      return {
        content: [{ type: 'text' as const, text: `Probability of Profit: ${(pop * 100).toFixed(1)}%\n(${strategy_type} strategy, ${days_to_expiry} DTE, IV: ${iv}%)` }],
      };
    }
  );

  server.tool(
    'position_sizing',
    'Calculate optimal position size based on capital and risk tolerance.',
    {
      capital: z.number().positive().describe('Total trading capital in ₹'),
      risk_percent: z.number().positive().max(100).describe('Max % of capital to risk per trade (e.g. 2)'),
      max_loss_per_lot: z.number().positive().describe('Maximum loss per lot for the strategy in ₹'),
      lot_size: z.number().int().positive().describe('Lot size of the instrument'),
    },
    async ({ capital, risk_percent, max_loss_per_lot, lot_size }) => {
      // max_loss_per_lot is rupees per lot; the engine works per share.
      const result = optimalPositionSize(capital, risk_percent, max_loss_per_lot / lot_size, lot_size);

      const lines = [
        `📐 Position Sizing (${risk_percent}% risk rule)`,
        `  Capital: ${formatCurrency(capital)}`,
        `  Max Risk: ${formatCurrency(capital * risk_percent / 100)}`,
        `  Max Loss/Lot: ${formatCurrency(max_loss_per_lot)} (lot of ${lot_size})`,
        '',
        result.lots > 0
          ? `  ✅ Recommended: ${result.lots} lot(s)`
          : `  ⛔ 0 lots: one lot risks ${formatCurrency(max_loss_per_lot)}, more than the ${formatCurrency(capital * risk_percent / 100)} risk budget.`,
        `  Total Risk: ${formatCurrency(result.totalRisk)} (${result.capitalUsedPercent.toFixed(1)}% of capital)`,
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // SCANNER TOOLS
  // ════════════════════════════════════════════════════════════

  server.tool(
    'scan_high_oi',
    'Find strikes with the highest Open Interest buildup — indicates significant institutional positioning.',
    {
      symbol: z.string().trim().min(1).max(30),
      expiry: z.string().trim().min(1).optional(),
      min_oi: z.number().min(0).optional().describe('Minimum OI threshold'),
    },
    async ({ symbol, expiry, min_oi }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const threshold = min_oi ?? 0;

      const callOI = chain.rows
        .filter(r => (r.CE?.openInterest ?? 0) > threshold)
        .sort((a, b) => (b.CE?.openInterest ?? 0) - (a.CE?.openInterest ?? 0))
        .slice(0, 10);

      const putOI = chain.rows
        .filter(r => (r.PE?.openInterest ?? 0) > threshold)
        .sort((a, b) => (b.PE?.openInterest ?? 0) - (a.PE?.openInterest ?? 0))
        .slice(0, 10);

      const lines = [
        `🔍 High OI Scanner — ${symbol.toUpperCase()}`,
        '',
        '📞 Top Call OI:',
        ...callOI.map(r => `  ₹${r.strikePrice} — OI: ${formatOI(r.CE!.openInterest)} | LTP: ₹${r.CE!.lastPrice.toFixed(2)}`),
        '',
        '📱 Top Put OI:',
        ...putOI.map(r => `  ₹${r.strikePrice} — OI: ${formatOI(r.PE!.openInterest)} | LTP: ₹${r.PE!.lastPrice.toFixed(2)}`),
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  server.tool(
    'unusual_activity',
    'Detect unusual options activity — strikes with abnormally high volume relative to open interest.',
    {
      symbol: z.string().trim().min(1).max(30),
      expiry: z.string().trim().min(1).optional(),
      threshold: z.number().positive().optional().describe('Volume/OI ratio threshold (default: 0.5)'),
    },
    async ({ symbol, expiry, threshold: thresh }) => {
      const chain = await getChain(symbol.toUpperCase(), expiry);
      const threshold = thresh ?? 0.5;

      const unusual: { ratio: number; line: string }[] = [];

      for (const row of chain.rows) {
        if (row.CE && row.CE.openInterest > 0) {
          const ratio = row.CE.totalTradedVolume / row.CE.openInterest;
          if (ratio > threshold) {
            unusual.push({ ratio, line: `🟡 CE ${row.strikePrice}: Vol/OI = ${ratio.toFixed(2)} (Vol: ${formatOI(row.CE.totalTradedVolume)}, OI: ${formatOI(row.CE.openInterest)})` });
          }
        }
        if (row.PE && row.PE.openInterest > 0) {
          const ratio = row.PE.totalTradedVolume / row.PE.openInterest;
          if (ratio > threshold) {
            unusual.push({ ratio, line: `🟡 PE ${row.strikePrice}: Vol/OI = ${ratio.toFixed(2)} (Vol: ${formatOI(row.PE.totalTradedVolume)}, OI: ${formatOI(row.PE.openInterest)})` });
          }
        }
      }

      unusual.sort((a, b) => b.ratio - a.ratio);

      const lines = [
        `⚡ Unusual Activity Scanner — ${symbol.toUpperCase()} (threshold: ${threshold})`,
        '',
        unusual.length > 0
          ? unusual.slice(0, 20).map((u) => u.line).join('\n')
          : 'No unusual activity detected at current threshold.',
      ];

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    }
  );

  // ════════════════════════════════════════════════════════════
  // MCP RESOURCES
  // ════════════════════════════════════════════════════════════

  server.resource(
    'market-status',
    'market://status',
    async () => {
      const status = getMarketStatusInfo();
      return {
        contents: [{
          uri: 'market://status',
          mimeType: 'application/json',
          text: JSON.stringify({ ...status, timestamp: new Date().toISOString() }),
        }],
      };
    }
  );

  // ════════════════════════════════════════════════════════════
  // MCP PROMPTS
  // ════════════════════════════════════════════════════════════

  server.prompt(
    'strategy_advisor',
    'Get a personalized options strategy recommendation based on market data and your outlook.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Symbol to analyze'),
      outlook: z.enum(['bullish', 'bearish', 'neutral', 'volatile']).describe('Your market view'),
      capital: z.string().optional().describe('Available capital in ₹'),
    },
    ({ symbol, outlook, capital }) => ({
      messages: [{
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: [
            `I need an options strategy recommendation for ${symbol.toUpperCase()}.`,
            `My outlook is ${outlook}.`,
            capital ? `My available capital is ₹${capital}.` : '',
            '',
            'Please:',
            '1. First get the option chain and spot price using get_option_chain',
            '2. Check PCR and Max Pain using get_pcr and calculate_max_pain',
            '3. Look at the expected move using expected_move',
            '4. Suggest strategies using suggest_strategy',
            '5. Build the best strategy using build_strategy',
            '6. Show the payoff analysis and risk metrics',
            '7. Recommend position sizing if capital is provided',
          ].filter(Boolean).join('\n'),
        },
      }],
    })
  );

  server.prompt(
    'market_analysis',
    'Get a comprehensive market analysis for an Indian F&O symbol.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Symbol to analyze'),
    },
    ({ symbol }) => ({
      messages: [{
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: [
            `Give me a comprehensive options analysis for ${symbol.toUpperCase()}.`,
            '',
            'Please analyze:',
            '1. Current spot price and market status (market_overview)',
            '2. Option chain with OI and IV (get_option_chain)',
            '3. Support and resistance from OI (highest_oi_strikes)',
            '4. Put-Call Ratio sentiment (get_pcr)',
            '5. Max Pain level (calculate_max_pain)',
            '6. Expected move range (expected_move)',
            '7. IV Smile and skew (iv_smile)',
            '8. OI change patterns (oi_change_analysis)',
            '',
            'Synthesize all data into a clear market view with actionable insights.',
          ].join('\n'),
        },
      }],
    })
  );

  return server;
}

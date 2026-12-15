/**
 * @module tools/analytics-tools
 * IV rank, participant (FII/DII/Pro/Client) positioning, futures analysis and
 * open-position analysis.
 */

import { DEFAULT_RISK_FREE_RATE } from '../utils/rate.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { OptionChainData } from '../data/providers/base.provider.js';
import { nseArchives } from '../data/providers/nse-archives.js';
import { ivHistory } from '../data/iv-history.js';
import { resolveLotSize, assertFnOSymbol } from '../data/lot-size.js';
import { toDateKey, todayIST } from '../data/constants/expiry-calendar.js';
import { atmIvFromQuotes, pickExpiry, MIN_DAYS } from '../engine/atm-iv.js';
import { calculateIVRank, calculateIVPercentile } from '../engine/iv-surface.js';
import { calculateIV } from '../engine/implied-volatility.js';
import { analyzeFutures } from '../engine/futures.js';
import { summarizeParticipants } from '../engine/participants.js';
import { analyzePosition, yearsUntil, type PositionLeg } from '../engine/position.js';
import { formatCurrency, formatNumber } from '../utils/format.js';
import { expiryDateKey } from '../utils/date.js';
import { parseBrokerPositions, groupByUnderlying, resolveExpiry, type BrokerPosition } from '../engine/broker-positions.js';

const R = DEFAULT_RISK_FREE_RATE;
const IV_BUDGET_MS = 30_000;

type GetChain = (symbol: string, expiry?: string) => Promise<OptionChainData>;

const text = (lines: string[]) => ({ content: [{ type: 'text' as const, text: lines.join('\n') }] });
const signed = (n: number, d = 0) => `${n > 0 ? '+' : ''}${formatNumber(n, d)}`;
const normSymbol = (s: string) => (s.toUpperCase().trim() === 'NIFTY 50' ? 'NIFTY' : s.toUpperCase().trim());

/** Today's ATM IV from the live chain, by the same method as the history. */
async function liveAtmIv(getChain: GetChain, symbol: string): Promise<{ iv: number; expiry: string; strike: number } | null> {
  const first = await getChain(symbol);
  if (first.source === 'eod') return null;
  const expiry = pickExpiry(first.expiryDates, toDateKey(todayIST()));
  if (!expiry) return null;
  const chain = expiry === first.expiryDate ? first : await getChain(symbol, expiry);
  if (chain.source === 'eod') return null;
  const quotes = chain.rows.map((r) => ({
    strike: r.strikePrice,
    ce: r.CE && r.CE.totalTradedVolume > 0 ? r.CE.lastPrice : 0,
    pe: r.PE && r.PE.totalTradedVolume > 0 ? r.PE.lastPrice : 0,
  }));
  const res = atmIvFromQuotes(quotes, chain.underlyingValue, yearsUntil(chain.expiryDate, Date.now()));
  return res ? { iv: Number((res.iv * 100).toFixed(2)), expiry: chain.expiryDate, strike: res.strike } : null;
}

export function registerAnalyticsTools(server: McpServer, getChain: GetChain): void {
  // ── IV rank / percentile ─────────────────────────────────────────────
  server.tool(
    'iv_rank',
    'IV rank and IV percentile for an Indian F&O underlying: where today\'s at-the-money implied volatility sits against its own history (default one year). Rank = position between the period low and high (0-100); percentile = share of sessions with lower IV. History comes from official NSE F&O bhavcopies, measured the same way every day (nearest expiry at least 7 days out, ATM call/put average). For NIFTY it also ranks India VIX. The first call for a long lookback downloads many files and may return partial coverage; calling again continues. Use it to judge whether options are cheap or expensive against their own past; to compare IV with realised volatility, use historical_volatility.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Underlying, e.g. NIFTY, BANKNIFTY, RELIANCE'),
      lookback_days: z.number().int().min(20).max(400).optional().describe('Trading sessions of history (default 252 ≈ 1 year)'),
    },
    async ({ symbol, lookback_days }) => {
      const sym = normSymbol(symbol);
      await assertFnOSymbol(sym);
      const sessions = lookback_days ?? 252;
      const [series, live] = await Promise.all([
        ivHistory.getSeries(sym, sessions, IV_BUDGET_MS),
        liveAtmIv(getChain, sym).catch(() => null),
      ]);
      const today = toDateKey(todayIST());
      const history = series.points.filter((p) => p.date !== today);
      const lines = [`📊 IV Rank — ${sym}`];
      if (history.length < 20) {
        lines.push(
          `Not enough IV history yet: ${history.length} sessions with ${sym} options found ` +
            `(${series.sessionsLoaded} of ${sessions} sessions loaded${series.partial ? ', download still in progress — call again to continue' : ''}).`,
        );
        if (!series.partial && series.sessionsLoaded > 0) {
          if (!history.length) {
            return { ...text([...lines, `${sym} has no options in the NSE F&O bhavcopies for this period — check the symbol (e.g. NIFTY, BANKNIFTY, RELIANCE).`]), isError: true as const };
          }
          lines.push(`${sym} may not have traded options over this period.`);
        }
        return text(lines);
      }
      const last = series.points[series.points.length - 1]!;
      const current = live ?? last;
      const currentLabel = live
        ? `live, ${live.expiry} expiry, ATM ${live.strike}`
        : `close of ${last.date}, ${last.expiry} expiry, ATM ${last.strike}`;
      const ivs = history.map((p) => p.iv);
      const low = history.reduce((a, b) => (b.iv < a.iv ? b : a));
      const high = history.reduce((a, b) => (b.iv > a.iv ? b : a));
      const rank = calculateIVRank(current.iv, ivs);
      const pct = calculateIVPercentile(current.iv, ivs);
      const mean = ivs.reduce((a, b) => a + b, 0) / ivs.length;
      lines.push(
        `ATM IV now: ${current.iv.toFixed(2)}% (${currentLabel})`,
        `IV Rank: ${rank.toFixed(0)} | IV Percentile: ${pct.toFixed(0)}`,
        `Range: low ${low.iv.toFixed(2)}% (${low.date}) – high ${high.iv.toFixed(2)}% (${high.date}), mean ${mean.toFixed(2)}%`,
        `History: ${history.length} sessions, ${history[0]!.date} to ${history[history.length - 1]!.date}` +
          (series.partial ? ` (partial: ${series.sessionsLoaded} of ${sessions} sessions loaded so far — call again to extend)` : ''),
      );
      const reading =
        rank >= 70 ? 'IV is near the top of its range: options are expensive relative to this period.'
          : rank <= 30 ? 'IV is near the bottom of its range: options are cheap relative to this period.'
          : 'IV is mid-range relative to this period.';
      lines.push('', reading);

      if (sym === 'NIFTY') {
        const vix = await nseArchives.getDailyBarsWithGaps('INDIAVIX', Math.min(sessions, 400)).catch(() => null);
        if (vix && vix.bars.length >= 20) {
          const closes = vix.bars.map((b) => b.close);
          const now = closes[closes.length - 1]!;
          lines.push(
            '',
            `India VIX ${now.toFixed(2)} (close ${vix.bars[vix.bars.length - 1]!.date}): rank ${calculateIVRank(now, closes.slice(0, -1)).toFixed(0)}, ` +
              `percentile ${calculateIVPercentile(now, closes.slice(0, -1)).toFixed(0)} over ${closes.length} sessions ` +
              `(range ${Math.min(...closes).toFixed(2)}–${Math.max(...closes).toFixed(2)}).`,
          );
        }
      }
      lines.push(
        '',
        `Method: ATM IV solved from NSE closing prices (Black-Scholes, r = 7%), nearest expiry ≥ ${MIN_DAYS} days out, call and put averaged at the put-call-parity level. Expiries roll, so values mix 7–35 day maturities.`,
      );
      return text(lines);
    },
  );

  // ── FII / DII / Pro / Client derivatives positioning ────────────────
  server.tool(
    'fii_dii_positioning',
    'FII, DII, Pro (proprietary) and Client positioning in NSE equity derivatives from the official participant-wise open interest file: index futures long/short/net, index call and put net positions, stock futures net, with change since the previous session. Contracts held in F&O, not cash-market buying/selling. Published after market close. Takes no arguments. Use it for market-wide institutional positioning; for futures data on one underlying, use futures_analysis.',
    {},
    async () => {
      const [today, prev] = await nseArchives.latestParticipantOI(2);
      const rows = summarizeParticipants(today!, prev);
      const lines = [
        `🏦 Participant positioning in F&O — ${today!.date}${prev ? ` (changes vs ${prev.date})` : ''}`,
        'All figures in contracts. Net = long − short.',
        '',
        'Index futures:',
        ...rows.map((r) =>
          `  ${r.category.padEnd(7)} long ${formatNumber(r.indexFutLong, 0).padStart(10)} | short ${formatNumber(r.indexFutShort, 0).padStart(10)} | net ${signed(r.indexFutNet).padStart(10)}` +
            `${r.indexFutNetChange !== null ? ` (${signed(r.indexFutNetChange)})` : ''} | long ${r.indexFutLongPct}%`,
        ),
        '',
        'Index options (net):',
        ...rows.map((r) =>
          `  ${r.category.padEnd(7)} calls ${signed(r.indexCallNet).padStart(10)}${r.indexCallNetChange !== null ? ` (${signed(r.indexCallNetChange)})` : ''}` +
            ` | puts ${signed(r.indexPutNet).padStart(10)}${r.indexPutNetChange !== null ? ` (${signed(r.indexPutNetChange)})` : ''}`,
        ),
        '',
        'Stock futures (net):',
        ...rows.map((r) =>
          `  ${r.category.padEnd(7)} ${signed(r.stockFutNet).padStart(10)}${r.stockFutNetChange !== null ? ` (${signed(r.stockFutNetChange)})` : ''}`,
        ),
      ];
      const fii = rows.find((r) => r.category.toUpperCase() === 'FII');
      if (fii) {
        lines.push(
          '',
          `FII index futures: ${fii.indexFutLongPct}% long / ${(100 - fii.indexFutLongPct).toFixed(1)}% short ` +
            `(long-short ratio ${fii.indexFutShort > 0 ? (fii.indexFutLong / fii.indexFutShort).toFixed(2) : 'n/a'}).`,
        );
      }
      lines.push('Source: NSE participant-wise open interest (nsearchives, fao_participant_oi).');
      return text(lines);
    },
  );

  // ── Futures: basis, carry, rollover, build-up ───────────────────────
  server.tool(
    'futures_analysis',
    'Futures analysis for an Indian F&O underlying from the latest NSE F&O bhavcopy (end of day): price and change per expiry, basis (premium/discount to spot), annualised cost of carry, open interest and its change in contracts, OI build-up (long build-up, short build-up, short covering, long unwinding) and rollover (share of OI beyond the near month). Use it for futures positioning in one underlying; for option open interest, use highest_oi_strikes or oi_change_analysis.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Underlying, e.g. NIFTY, BANKNIFTY, RELIANCE'),
    },
    async ({ symbol }) => {
      const bhav = await nseArchives.latestFoBhavcopy();
      const a = analyzeFutures(bhav.rows, symbol, bhav.date);
      const lines = [
        `📈 Futures — ${a.symbol} (close of ${a.date})`,
        `Spot ₹${formatNumber(a.spot)} | Lot ${a.lotSize}`,
        '',
        ...a.contracts.flatMap((c) => [
          `${c.expiry} (${c.daysToExpiry}d): ₹${formatNumber(c.close)} ${signed(c.change, 2)} (${signed(c.changePct, 2)}%)`,
          `  Basis ${signed(c.basis, 2)} pts (${signed(c.basisPct, 3)}%) | carry ${signed(c.annualisedCarry, 2)}% a year`,
          `  OI ${formatNumber(c.openInterest, 0)} (${signed(c.oiChange)}) | volume ${formatNumber(c.volume, 0)} | ${c.buildup}`,
        ]),
        '',
        `Total OI ${formatNumber(a.totalOI, 0)} contracts (${signed(a.totalOIChange)}) | rollover ${a.rolloverPct.toFixed(1)}% beyond the near month`,
        'Build-up reads price change against OI change for the session. A negative basis (discount) often reflects a dividend or short interest.',
        'End-of-day data from the official NSE F&O bhavcopy; OI and change in OI are in contracts.',
      ];
      return text(lines);
    },
  );

  // ── Open position analysis ──────────────────────────────────────────
  const legSchema = z.object({
    type: z.enum(['CE', 'PE', 'FUT']).describe('CE = call, PE = put, FUT = futures'),
    strike: z.number().optional().describe('Strike price (options only)'),
    expiry: z.string().optional().describe('Expiry (YYYY-MM-DD or DD-Mon-YYYY). Default: nearest'),
    action: z.enum(['BUY', 'SELL']).describe('BUY if you are long this leg, SELL if short'),
    lots: z.number().positive().describe('Number of lots'),
    entry_price: z.number().nonnegative().describe('Your average entry price per unit'),
  });

  server.tool(
    'analyze_position',
    'Analyse an open position you hold (options and/or futures, any expiries): live mark-to-market P&L per leg, net delta, gamma, theta (₹/day) and vega (₹ per IV point), P&L if spot moves ±1–5% now and at expiry, breakevens and max profit/loss at the nearest expiry. Read-only: nothing is stored and no orders are placed. Use it for a position you already hold, with your entry prices; to price a new trade at live prices, use custom_strategy.',
    {
      symbol: z.string().trim().min(1).max(30).describe('Underlying, e.g. NIFTY, BANKNIFTY, RELIANCE'),
      legs: z.array(legSchema).min(1).max(12).describe('Position legs with your entry prices'),
    },
    async ({ symbol, legs }) => text(await positionReport(normSymbol(symbol), legs)),
  );

  /** A leg as analyze_position takes it; `units` (broker rows) wins over `lots`. */
  type ReportLeg = z.infer<typeof legSchema> & { units?: number };

  /** Value one underlying's legs: the body of analyze_position, shared with analyze_broker_positions. */
  async function positionReport(sym: string, legs: ReportLeg[]): Promise<string[]> {
    const lotSize = await resolveLotSize(sym);
    // Each leg uses the lot of its own expiry: a revised lot (SENSEX 20, then 25 from Jan 2027) applies per series.
    const lotCache = new Map<string, number>();
    const lotAt = async (expiry: string): Promise<number> => {
      if (!lotCache.has(expiry)) lotCache.set(expiry, await resolveLotSize(sym, expiry));
      return lotCache.get(expiry)!;
    };
    const legLots: number[] = [];
    const base = await getChain(sym);
    const spot = base.underlyingValue;
    const now = Date.now();
    const notes: string[] = [];
    if (base.source === 'eod' && base.dataNote) notes.push(base.dataNote);

    const chains = new Map<string, OptionChainData>([[base.expiryDate, base]]);
    const chainFor = async (expiry?: string): Promise<OptionChainData> => {
      if (!expiry) return base;
      const hit = [...chains.values()].find((c) => c.expiryDate === expiry);
      if (hit) return hit;
      const c = await getChain(sym, expiry);
      chains.set(c.expiryDate, c);
      return c;
    };

    const priced: PositionLeg[] = [];
    let futFromForward = false;
    for (const [i, l] of legs.entries()) {
      const label = `Leg ${i + 1}`;
      if (l.type === 'FUT') {
        const bhav = await nseArchives.latestFoBhavcopy();
        const futs = analyzeFutures(bhav.rows, sym, bhav.date).contracts.map((c) => c.expiry);
        // Futures expire monthly: match on the month (YYYY-MM), default the near month.
        const month = l.expiry ? expiryDateKey(l.expiry).slice(0, 7) : undefined;
        const expiry = month ? futs.find((e) => e.startsWith(month)) : futs[0];
        if (!expiry) throw new Error(`${label}: no ${sym} future for ${l.expiry}; available: ${futs.join(', ')}`);
        // Monthly futures expire with that month's options: mark at their options-implied
        // forward when the chain has one (within ~0.05 % of the futures price in tests),
        // else at spot × e^(rT).
        const optChain = await chainFor(expiry).catch(() => undefined);
        const ratio = optChain?.expiryDate === expiry && optChain.ivUnderlying ? optChain.ivUnderlying / spot : undefined;
        const fair = (ratio ? spot * ratio : spot) * Math.exp(R * yearsUntil(expiry, now));
        if (ratio) futFromForward = true;
        const legLot = await lotAt(expiry);
        legLots.push(legLot);
        priced.push({ type: 'FUT', strike: 0, expiry, action: l.action, units: l.units ?? l.lots * legLot, entryPrice: l.entry_price, currentPrice: fair, iv: 0, underlyingRatio: ratio });
        continue;
      }
      if (l.strike === undefined) throw new Error(`${label}: options need a strike`);
      const chain = await chainFor(l.expiry);
      const row = chain.rows.find((r) => r.strikePrice === l.strike);
      const q = row?.[l.type];
      if (!q) {
        const near = [...chain.strikePrices].sort((a, b) => Math.abs(a - l.strike!) - Math.abs(b - l.strike!)).slice(0, 5).sort((a, b) => a - b);
        throw new Error(`${label}: no ${l.type} ${l.strike} in the ${chain.expiryDate} chain. Nearby strikes: ${near.join(', ')}`);
      }
      const mid = q.bidPrice > 0 && q.askPrice > 0 ? (q.bidPrice + q.askPrice) / 2 : 0;
      const price = q.lastPrice > 0 ? q.lastPrice : mid;
      const t = yearsUntil(chain.expiryDate, now);
      let iv = q.impliedVolatility > 0 ? q.impliedVolatility / 100 : price > 0 ? calculateIV(price, chain.ivUnderlying ?? spot, l.strike, t, R, l.type) : null;
      let ivAssumed = false;
      if (!iv) {
        const atm = atmIvFromQuotes(
          chain.rows.map((r) => ({ strike: r.strikePrice, ce: r.CE?.lastPrice ?? 0, pe: r.PE?.lastPrice ?? 0 })),
          spot, t,
        );
        iv = atm?.iv ?? 0.15;
        ivAssumed = true;
        notes.push(`${label} (${l.type} ${l.strike}): IV could not be solved from its price; used ${(iv * 100).toFixed(1)}% (${atm ? 'ATM IV' : 'default'}) for Greeks and scenarios.`);
      }
      if (price <= 0) notes.push(`${label} (${l.type} ${l.strike}): no traded price; marked at 0.`);
      const legLot = await lotAt(chain.expiryDate);
      legLots.push(legLot);
      priced.push({ type: l.type, strike: l.strike, expiry: chain.expiryDate, action: l.action, units: l.units ?? l.lots * legLot, entryPrice: l.entry_price, currentPrice: price, iv, ivAssumed, underlyingRatio: chain.ivUnderlying ? chain.ivUnderlying / spot : undefined });
    }

    const rep = analyzePosition(priced, spot, now, R);
    const mixedLots = new Set(legLots).size > 1;
    const deltaLot = mixedLots ? 0 : (legLots[0] ?? lotSize);
    const legLine = (x: (typeof rep.legs)[number], i: number) => {
      const l = x.leg;
      const name = l.type === 'FUT' ? `FUT ${l.expiry}` : `${l.type} ${l.strike} ${l.expiry}`;
      const iv = l.type === 'FUT' ? '' : ` | IV ${(l.iv * 100).toFixed(1)}%${l.ivAssumed ? '*' : ''}`;
      const legLot = legLots[i] ?? lotSize;
      return `  ${i + 1}. ${l.action === 'BUY' ? '🟢 BUY ' : '🔴 SELL'} ${formatNumber(l.units / legLot, l.units % legLot ? 2 : 0)} lot ${name}: entry ₹${formatNumber(l.entryPrice)} → now ₹${formatNumber(l.currentPrice)}${iv} | P&L ${formatCurrency(x.pnl)}`;
    };
    const lines = [
      `🧮 Position — ${sym} | spot ₹${formatNumber(spot)} | lot ${mixedLots ? `${[...new Set(legLots)].sort((a, b) => a - b).join(' / ')} by expiry` : (legLots[0] ?? lotSize)}${base.source === 'eod' ? ' | end-of-day prices' : ''}`,
      '',
      ...rep.legs.map(legLine),
      '',
      `Mark-to-market P&L: ${formatCurrency(rep.pnl)}`,
      `Net delta ${signed(rep.delta, 1)} units${deltaLot ? ` (≈ ${signed(rep.delta / deltaLot, 2)} lots of the underlying)` : ''} | gamma ${signed(rep.gamma, 3)} per point`,
      `Theta ${formatCurrency(rep.theta)} per day | Vega ${formatCurrency(rep.vega)} per IV point`,
      '',
      `Spot move     Spot          P&L now          P&L at ${rep.nearestExpiry} expiry`,
      ...rep.scenarios.map((s) =>
        `  ${`${s.movePct > 0 ? '+' : ''}${s.movePct}%`.padEnd(8)} ${formatNumber(s.spot).padStart(12)} ${formatCurrency(s.pnlNow).padStart(16)} ${formatCurrency(s.pnlAtExpiry).padStart(18)}`,
      ),
      '',
      `At ${rep.nearestExpiry} expiry${rep.sameExpiry ? '' : ' (later-expiry legs valued at current IV — an estimate)'}:`,
      `  Breakevens: ${rep.breakevens.length ? rep.breakevens.map((b) => formatNumber(b)).join(', ') : 'none within ±30% of spot'}`,
      `  Max profit: ${rep.maxProfit === null ? 'unlimited (still rising beyond ±30%)' : formatCurrency(rep.maxProfit)} | Max loss: ${rep.maxLoss === null ? 'unlimited (still falling beyond ±30%)' : formatCurrency(rep.maxLoss)}`,
    ];
    if (priced.some((l) => l.type === 'FUT')) {
      notes.push(`Futures legs are marked at fair value (${futFromForward ? 'the forward implied by the same-expiry options' : 'spot × e^(rT)'}, r = ${(R * 100).toFixed(2).replace(/\.?0+$/, '')}%), not a live futures quote.`);
    }
    if (notes.length) lines.push('', ...notes.map((n) => `Note: ${n}`));
    lines.push('Scenario P&L uses Black-Scholes with each leg\'s IV held constant; "now" at 0% can differ slightly from the market mark.');
    return lines;
  }

  // ── Broker positions bridge ─────────────────────────────────────────
  server.tool(
    'analyze_broker_positions',
    'Analyse F&O positions exactly as a broker returns them: paste the positions JSON from the Zerodha Kite, Upstox, Dhan or Angel One MCP or API (or a CSV export with a header row) and get, per underlying, live mark-to-market P&L, net delta/gamma/theta/vega, P&L if spot moves ±1–5% now and at expiry, breakevens and max profit/loss. Reads trading symbols such as NIFTY25DEC24600CE, NIFTY25D1624600CE (weekly), BANKNIFTY26JANFUT, NIFTY-Dec2026-24600-CE (Dhan), NIFTY 24600 CE 29 DEC 26 (Upstox) and NIFTY29DEC2624600CE (Angel One); an expiry date field in the row wins over the symbol. When a list holds net and day rows, only the net rows are counted. Closed rows, equity and non-NSE contracts are listed as skipped. Read-only: nothing is stored, sent to a broker or traded. Use analyze_position instead when you want to type the legs yourself.',
    {
      positions: z.string().trim().min(2).max(200_000).describe('Positions as JSON (array, or the broker response holding it) or CSV/TSV with a header row. Needs a trading symbol (or underlying + strike + option type + expiry), net quantity in units (negative = short) and average price.'),
      underlying: z.string().trim().max(30).optional().describe('Only analyse this underlying, e.g. NIFTY'),
    },
    async ({ positions, underlying }) => {
      const { positions: all, skipped, notes: parseNotes } = parseBrokerPositions(positions);
      const only = underlying ? normSymbol(underlying) : undefined;
      const parsed = only ? all.filter((p) => p.underlying === only) : all;
      const groups = groupByUnderlying(parsed);
      if (!groups.size) {
        const why = skipped.length ? skipped.map((s) => `  • ${s.row}: ${s.reason}`) : [];
        throw new Error([only ? `No open F&O positions for ${only} in the input.` : 'No open NSE F&O positions found in the input.', ...why].join('\n'));
      }
      const out: string[] = [`📥 Broker positions: ${parsed.length} open F&O row${parsed.length === 1 ? '' : 's'} across ${groups.size} underlying${groups.size === 1 ? '' : 's'}`];
      for (const [sym, rows] of groups) {
        out.push('', '━'.repeat(40));
        try {
          await assertFnOSymbol(sym);
          const lotSize = await resolveLotSize(sym);
          const base = await getChain(sym);
          const listed = base.expiryDates.map((e) => { try { return expiryDateKey(e); } catch { return e; } });
          const legs: ReportLeg[] = [];
          const unresolved: string[] = [];
          const oddLots: string[] = [];
          // A compact symbol with two readings (NSE "YY MMM strike" or Angel One "DD MMM YY strike"):
          // take the first whose expiry is listed and whose strike is in that expiry's chain.
          const pickReading = async (pos: BrokerPosition): Promise<BrokerPosition> => {
            if (!pos.alt || pos.type === 'FUT') return pos;
            for (const r of [pos, pos.alt]) {
              const e = resolveExpiry(r, listed);
              if (!e) continue;
              const chain = e === expiryDateKey(base.expiryDate) ? base : await getChain(sym, e).catch(() => undefined);
              if (chain?.rows.some((row) => row.strikePrice === r.strike && row[r.type as 'CE' | 'PE'])) return { ...pos, ...r, alt: undefined };
            }
            return pos;
          };
          for (const raw of rows) {
            const p = await pickReading(raw);
            let expiry: string | undefined;
            if (p.type === 'FUT') {
              expiry = `${p.year}-${String(p.month).padStart(2, '0')}-01`; // futures match on the month
            } else {
              const hit = resolveExpiry(p, listed);
              if (!hit) { unresolved.push(`${p.source}: expiry ${p.day ? `${p.day}-` : ''}${p.month}-${p.year} is not in the listed ${sym} expiries (${listed.slice(0, 6).join(', ')})`); continue; }
              expiry = hit;
            }
            // The lot of this leg's own series (futures: the nearest lot; the report applies the future's own).
            const legLot = p.type === 'FUT' ? lotSize : await resolveLotSize(sym, expiry);
            if (Math.abs(p.quantity) % legLot !== 0) oddLots.push(`${p.source}: quantity ${p.quantity} is not a multiple of the lot size ${legLot}. It is read as units; if your broker shows lots, multiply by ${legLot} first.`);
            legs.push({
              type: p.type,
              strike: p.type === 'FUT' ? undefined : p.strike,
              expiry,
              action: p.quantity > 0 ? 'BUY' : 'SELL',
              lots: Math.abs(p.quantity) / legLot,
              units: Math.abs(p.quantity),
              entry_price: p.averagePrice,
            });
          }
          if (legs.length) out.push(...(await positionReport(sym, legs)));
          if (unresolved.length) out.push('', 'Not analysed:', ...unresolved.map((u) => `  • ${u}`));
          if (oddLots.length) out.push('', ...oddLots.map((u) => `Check: ${u}`));
        } catch (err) {
          out.push(`${sym}: could not analyse (${err instanceof Error ? err.message : String(err)})`);
        }
      }
      if (skipped.length) out.push('', `Skipped ${skipped.length} row${skipped.length === 1 ? '' : 's'}:`, ...skipped.slice(0, 20).map((s) => `  • ${s.row}: ${s.reason}`));
      if (parseNotes.length) out.push('', ...parseNotes.map((n) => `Note: ${n}`));
      out.push('', 'Quantities are read as units (Kite, Upstox and Dhan report units, not lots); lots = units ÷ lot size.');
      return text(out);
    },
  );
}

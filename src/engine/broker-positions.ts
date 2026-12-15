/**
 * @module engine/broker-positions
 * Turn positions pasted from a broker (Zerodha Kite, Upstox, Angel One, Dhan,
 * or any CSV export) into option/futures legs that `analyze_position` can
 * value. Pure parsing: no network, nothing stored.
 *
 * Accepted input:
 *   - JSON: an array of position objects, or an object holding one under
 *     `net`, `positions`, `data`, `day` or `holdings` (nested one level, e.g.
 *     Kite's `{ data: { net: [...] } }`).
 *   - CSV / TSV with a header row.
 *
 * Accepted trading symbols:
 *   - NSE compact, monthly:  NIFTY25DEC24600CE, BANKNIFTY26JANFUT
 *   - NSE compact, weekly:   NIFTY25D1624600CE  (YY, month 1-9/O/N/D, DD)
 *   - Dash form:             NIFTY-Dec2026-24600-CE, NIFTY-Dec2026-FUT
 *   - Spaced form:           NIFTY 26 DEC 24600 CE, NIFTY 16 DEC 2025 24600 PE
 *   - Upstox:                NIFTY 24600 CE 29 DEC 26, RELIANCE FUT 30 MAR 26
 *   - Angel One:             NIFTY29DEC2624600CE, BANKNIFTY29DEC26FUT (DD MMM YY)
 *   - Exchange prefixes such as "NFO:" or "NSE:" are ignored.
 * Rows can instead give the parts directly (underlying/name, strike,
 * option_type/instrument_type, expiry).
 */

export type LegType = 'CE' | 'PE' | 'FUT';

export interface ParsedSymbol {
  underlying: string;
  type: LegType;
  /** 0 for futures. */
  strike: number;
  year: number;
  /** 1-12 */
  month: number;
  /** Day of month when the symbol carries one (weekly or full date); else undefined. */
  day?: number;
  /**
   * Second possible reading of a compact symbol. `NIFTY26DEC27500CE` is Dec 2026 strike 27500
   * (NSE/Kite, YY MMM) but could also be 26 Dec 2027 strike 500 (Angel One, DD MMM YY). The
   * symbol alone cannot tell; the caller checks both against the listed expiries and strikes.
   */
  alt?: ParsedSymbol;
}

export interface BrokerPosition extends ParsedSymbol {
  /** Net quantity in units (shares / index units): positive long, negative short. */
  quantity: number;
  /** Average price per unit of the open quantity. */
  averagePrice: number;
  /** The row's symbol as given, for messages. */
  source: string;
}

export interface SkippedRow {
  row: string;
  reason: string;
}

export interface ParseResult {
  positions: BrokerPosition[];
  skipped: SkippedRow[];
  /** Things the reader should know about how the input was read (e.g. day rows ignored). */
  notes: string[];
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKLY_MONTH: Record<string, number> = { O: 10, N: 11, D: 12 };

const monthOf = (s: string): number => MONTHS.indexOf(s.slice(0, 3).toUpperCase()) + 1;
const fullYear = (y: number): number => (y < 100 ? 2000 + y : y);

/** Parse one trading symbol. Returns null when it is not an F&O contract we understand. */
export function parseTradingSymbol(raw: string): ParsedSymbol | null {
  let s = raw.trim().toUpperCase();
  s = s.replace(/^[A-Z_]+:/, ''); // NFO:, NSE:, NSE_FO:
  if (!s) return null;

  // Upstox: <underlying> <strike> <CE/PE> <dd MMM yy> | <underlying> FUT <dd MMM yy>
  const upstox = /^(.+?)\s+(?:(\d+(?:\.\d+)?)\s+(CE|PE)|(FUT))\s+(\d{1,2})\s+([A-Z]{3})\s+(\d{4}|\d{2})$/.exec(s);
  if (upstox) {
    const month = monthOf(upstox[6]!);
    const day = Number(upstox[5]);
    const underlying = upstox[1]!.replace(/\s+/g, '');
    if (month < 1 || day < 1 || day > 31 || !/^[A-Z&\-]+$/.test(underlying)) return null;
    const isFut = Boolean(upstox[4]);
    return { underlying, type: isFut ? 'FUT' : (upstox[3] as LegType), strike: isFut ? 0 : Number(upstox[2]), year: fullYear(Number(upstox[7])), month, day };
  }

  // Spaced form: NIFTY 26 DEC 24600 CE | NIFTY 16 DEC 2025 24600 PE | NIFTY DEC FUT
  if (/\s/.test(s)) {
    const t = s.split(/\s+/);
    const type = t[t.length - 1];
    const kind: LegType | null = type === 'CE' || type === 'CALL' ? 'CE' : type === 'PE' || type === 'PUT' ? 'PE' : type === 'FUT' ? 'FUT' : null;
    if (!kind) return null;
    const mIdx = t.findIndex((x) => monthOf(x) > 0 && /^[A-Z]{3,9}$/.test(x));
    if (mIdx < 1) return null;
    const underlying = t.slice(0, mIdx).filter((x) => !/^\d+$/.test(x)).join('');
    const before = t.slice(0, mIdx).filter((x) => /^\d{1,2}$/.test(x));
    const after = t.slice(mIdx + 1, -1);
    const nums = after.map(Number).filter((n) => Number.isFinite(n));
    const now = new Date();
    // No year given: the contract is the next one with that month (Jan seen in Dec is next year's).
    let year = now.getUTCFullYear() + (monthOf(t[mIdx]!) < now.getUTCMonth() + 1 ? 1 : 0);
    let strike = 0;
    if (kind === 'FUT') {
      if (nums.length) year = fullYear(nums[0]!);
    } else {
      if (!nums.length) return null;
      strike = nums[nums.length - 1]!;
      if (nums.length > 1) year = fullYear(nums[0]!);
    }
    const day = before.length ? Number(before[before.length - 1]) : undefined;
    const month = monthOf(t[mIdx]!);
    if (!underlying || month < 1) return null;
    // "26 DEC" with no year: a day if it can be one; Upstox-style "NIFTY 24600 CE 26 DEC 24" is not handled here.
    if (day !== undefined && (day < 1 || day > 31)) return null;
    return { underlying, type: kind, strike, year, month, day };
  }

  // Dash form: NIFTY-Dec2026-24600-CE | NIFTY-Dec2026-FUT
  const dash = /^([A-Z&\-]+?)-([A-Z]{3})(\d{4})-(?:(\d+(?:\.\d+)?)-)?(CE|PE|FUT)$/.exec(s);
  if (dash) {
    const month = monthOf(dash[2]!);
    if (month < 1) return null;
    const type = dash[5] as LegType;
    if (type !== 'FUT' && !dash[4]) return null;
    return { underlying: dash[1]!, type, strike: type === 'FUT' ? 0 : Number(dash[4]), year: Number(dash[3]), month };
  }

  // Compact with a month name. Two layouts share this shape:
  //   NSE / Kite  YY MMM strike      NIFTY25DEC24600CE, NIFTY25DECFUT
  //   Angel One   DD MMM YY strike   NIFTY29DEC2624600CE, BANKNIFTY29DEC26FUT
  const MON = '(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
  const nowYear = new Date().getUTCFullYear();
  const m1 = new RegExp(`^([A-Z&\\-]+?)(\\d{2})${MON}(?:(\\d+(?:\\.\\d+)?)(CE|PE)|(FUT))$`).exec(s);
  const monthly: ParsedSymbol | null = m1
    ? {
        underlying: m1[1]!,
        type: m1[6] ? 'FUT' : (m1[5] as LegType),
        strike: m1[6] ? 0 : Number(m1[4]),
        year: fullYear(Number(m1[2])),
        month: monthOf(m1[3]!),
      }
    : null;
  const m2 = new RegExp(`^([A-Z&\\-]+?)(\\d{2})${MON}(\\d{2})(?:([1-9]\\d*(?:\\.\\d+)?)(CE|PE)|(FUT))$`).exec(s);
  let angel: ParsedSymbol | null = null;
  if (m2) {
    const day = Number(m2[2]);
    const year = fullYear(Number(m2[4]));
    // A contract that can still be open: this year up to the longest listed index expiry.
    if (day >= 1 && day <= 31 && year >= nowYear && year <= nowYear + 6) {
      angel = { underlying: m2[1]!, type: m2[7] ? 'FUT' : (m2[6] as LegType), strike: m2[7] ? 0 : Number(m2[5]), year, month: monthOf(m2[3]!), day };
    }
  }
  if (monthly && angel) return monthly.year < nowYear ? angel : { ...monthly, alt: angel };
  if (monthly ?? angel) return monthly ?? angel;

  // Compact weekly: NIFTY25D1624600CE (YY, M = 1-9 or O/N/D, DD, strike)
  const weekly = /^([A-Z&\-]+?)(\d{2})([1-9OND])(\d{2})(\d+(?:\.\d+)?)(CE|PE)$/.exec(s);
  if (weekly) {
    const m = WEEKLY_MONTH[weekly[3]!] ?? Number(weekly[3]);
    const day = Number(weekly[4]);
    if (m < 1 || m > 12 || day < 1 || day > 31) return null;
    return { underlying: weekly[1]!, type: weekly[6] as LegType, strike: Number(weekly[5]), year: fullYear(Number(weekly[2])), month: m, day };
  }
  return null;
}

// ── Row extraction ─────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

const SYMBOL_KEYS = ['tradingsymbol', 'trading_symbol', 'tradingSymbol', 'symbol', 'instrument', 'scrip', 'contract'];
const QTY_KEYS = ['quantity', 'net_quantity', 'netQty', 'net_qty', 'netquantity', 'qty', 'net'];
const AVG_KEYS = ['average_price', 'averagePrice', 'avg_price', 'avgPrice', 'avg', 'costPrice', 'cost_price', 'avgnetprice', 'netprice', 'buy_price', 'price'];
const UNDERLYING_KEYS = ['underlying', 'name', 'underlying_symbol', 'underlyingSymbol', 'symbolname'];
const EXCHANGE_KEYS = ['exchange', 'exchangeSegment', 'exchange_segment', 'segment'];
const VIEW_KEYS = ['view'];
const STRIKE_KEYS = ['strike', 'strike_price', 'strikePrice', 'drvStrikePrice'];
const TYPE_KEYS = ['option_type', 'optionType', 'instrument_type', 'instrumentType', 'drvOptionType', 'type'];
const EXPIRY_KEYS = ['expiry', 'expiry_date', 'expiryDate', 'drvExpiryDate'];

function pick(row: Row, keys: string[]): unknown {
  const lower = new Map(Object.keys(row).map((k) => [k.toLowerCase().replace(/[\s_.-]/g, ''), k]));
  for (const k of keys) {
    const hit = lower.get(k.toLowerCase().replace(/[\s_.-]/g, ''));
    if (hit !== undefined && row[hit] !== undefined && row[hit] !== null && row[hit] !== '') return row[hit];
  }
  return undefined;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[,₹\s]/g, '')) : NaN);

/** A full expiry date from a row field: 2026-12-29, 29-Dec-2026, 29 DEC 26, 29DEC2026. Placeholder dates (year < 2000) are ignored. */
function parseDate(v: unknown): { year: number; month: number; day: number } | null {
  const e = String(v ?? '').trim();
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(e);
  const n = /^(\d{1,2})[-\s\/]?([A-Za-z]{3})[A-Za-z]*[-\s\/]?(\d{4}|\d{2})\b/.exec(e);
  const out = d
    ? { year: Number(d[1]), month: Number(d[2]), day: Number(d[3]) }
    : n
      ? { year: fullYear(Number(n[3])), month: monthOf(n[2]!), day: Number(n[1]) }
      : null;
  if (!out || out.year < 2000 || out.month < 1 || out.month > 12 || out.day < 1 || out.day > 31) return null;
  return out;
}

function legFromParts(row: Row): ParsedSymbol | null {
  const u = pick(row, UNDERLYING_KEYS);
  const t = String(pick(row, TYPE_KEYS) ?? '').toUpperCase();
  const e = pick(row, EXPIRY_KEYS);
  if (typeof u !== 'string' || !e) return null;
  const type: LegType | null = t.includes('CE') || t === 'CALL' ? 'CE' : t.includes('PE') || t === 'PUT' ? 'PE' : t.includes('FUT') ? 'FUT' : null;
  if (!type) return null;
  const date = parseDate(e);
  if (!date) return null;
  const { year, month, day } = date;
  const strike = type === 'FUT' ? 0 : num(pick(row, STRIKE_KEYS));
  if (type !== 'FUT' && !(strike > 0)) return null;
  return { underlying: u.toUpperCase().replace(/\s+/g, ''), type, strike, year, month, day };
}

function rowsFromJson(value: unknown, depth = 0): Row[] | null {
  if (Array.isArray(value)) return value.filter((r): r is Row => typeof r === 'object' && r !== null && !Array.isArray(r));
  if (value && typeof value === 'object' && depth < 2) {
    const obj = value as Row;
    for (const k of ['net', 'positions', 'data', 'day', 'holdings', 'result']) {
      if (k in obj) {
        const inner = rowsFromJson(obj[k], depth + 1);
        if (inner) return inner;
      }
    }
    return [obj];
  }
  return null;
}

function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (c === sep && !quoted) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function rowsFromCsv(text: string): Row[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const sep = lines[0]!.includes('\t') ? '\t' : lines[0]!.includes(';') && !lines[0]!.includes(',') ? ';' : ',';
  const header = splitCsvLine(lines[0]!, sep);
  return lines.slice(1).map((l) => {
    const cells = splitCsvLine(l, sep);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

/** Parse pasted broker positions (JSON or CSV). Never throws on a bad row; it is listed in `skipped`. */
export function parseBrokerPositions(input: string): ParseResult {
  const text = input.trim();
  let rows: Row[] = [];
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('The positions look like JSON but could not be parsed. Paste the JSON exactly as the broker returned it, or a CSV with a header row.');
    }
    rows = rowsFromJson(parsed) ?? [];
  } else {
    rows = rowsFromCsv(text);
  }
  if (!rows.length) throw new Error('No position rows found. Paste a JSON array of positions or a CSV with a header row.');

  const positions: BrokerPosition[] = [];
  const skipped: SkippedRow[] = [];
  const notes: string[] = [];

  // Some sources (the Kite MCP, for one) return one flat list holding a `net` row and a `day`
  // row for the same contract. The net row is the open quantity; counting both doubles it.
  const viewOf = (r: Row) => String(pick(r, VIEW_KEYS) ?? '').toLowerCase();
  if (rows.some((r) => viewOf(r) === 'net')) {
    const before = rows.length;
    rows = rows.filter((r) => viewOf(r) !== 'day');
    const dropped = before - rows.length;
    if (dropped) notes.push(`Ignored ${dropped} day-view row${dropped === 1 ? '' : 's'}: the net rows already hold the open quantity.`);
  }

  for (const row of rows) {
    const symRaw = pick(row, SYMBOL_KEYS);
    const label = typeof symRaw === 'string' ? symRaw : JSON.stringify(row).slice(0, 60);
    const exchange = String(pick(row, EXCHANGE_KEYS) ?? '').toUpperCase();
    if (/^(BFO|BSE|MCX|BCD|CDS|NCD|NCO|NSE_COM)/.test(exchange)) {
      skipped.push({ row: label, reason: `${exchange} contract: only NSE F&O (NFO) is analysed` });
      continue;
    }
    const fromSymbol = typeof symRaw === 'string' ? parseTradingSymbol(symRaw) : null;
    let parsed: ParsedSymbol | null = fromSymbol ?? legFromParts(row);
    if (!parsed) {
      skipped.push({ row: label, reason: 'not an NSE option or future this tool can read (equity, MCX, BSE or an unknown symbol format)' });
      continue;
    }
    if (fromSymbol) {
      // The row's own expiry date outranks what the symbol implies: it picks between two
      // readings of a compact symbol and turns a month-only symbol into the exact contract.
      const rowDate = parseDate(pick(row, EXPIRY_KEYS));
      if (rowDate) {
        const fits = [fromSymbol, fromSymbol.alt].filter(
          (r): r is ParsedSymbol => !!r && r.year === rowDate.year && r.month === rowDate.month && (r.day === undefined || r.day === rowDate.day),
        );
        if (!fits.length) {
          const ym = (r: { year: number; month: number; day?: number }) => `${r.day ? `${r.day} ` : ''}${MONTHS[r.month - 1]} ${r.year}`;
          skipped.push({ row: label, reason: `the symbol reads as ${ym(fromSymbol)} but the row's expiry field says ${ym(rowDate)}; not analysed` });
          continue;
        }
        // Both readings can fit the date (NIFTY27APR2726000CE on 27 Apr 2027: Apr 2027 strike
        // 27,26,000 or 27 Apr 2027 strike 26,000). The row's strike settles it when it equals
        // exactly one; otherwise both are kept and the listed strikes decide.
        const rowStrike = num(pick(row, STRIKE_KEYS));
        const byStrike = fits.filter((r) => r.strike === rowStrike);
        const order = byStrike.length === 1 ? byStrike : fits;
        const strip = (r: ParsedSymbol): ParsedSymbol => {
          const { alt: _alt, ...rest } = r;
          return rest.type === 'FUT' ? rest : { ...rest, day: rowDate.day };
        };
        parsed = order.length > 1 ? { ...strip(order[0]!), alt: strip(order[1]!) } : strip(order[0]!);
      } else if (fromSymbol.day === undefined && fromSymbol.type !== 'FUT' && /-[A-Z]{3}\d{4}-/i.test(String(symRaw))) {
        notes.push(`${label}: the symbol names only the month and the row has no expiry date, so it is read as the monthly contract.`);
      }
    }
    const qty = num(pick(row, QTY_KEYS));
    if (!Number.isFinite(qty)) {
      skipped.push({ row: label, reason: 'no quantity column' });
      continue;
    }
    if (qty === 0) {
      skipped.push({ row: label, reason: 'closed (net quantity 0)' });
      continue;
    }
    const avg = num(pick(row, AVG_KEYS));
    if (!Number.isFinite(avg) || avg < 0) {
      skipped.push({ row: label, reason: 'no average price' });
      continue;
    }
    positions.push({ ...parsed, quantity: qty, averagePrice: avg, source: label });
  }
  return { positions, skipped, notes };
}

/** Group positions by underlying, keeping input order. */
export function groupByUnderlying(positions: BrokerPosition[]): Map<string, BrokerPosition[]> {
  const out = new Map<string, BrokerPosition[]>();
  for (const p of positions) {
    const list = out.get(p.underlying) ?? [];
    list.push(p);
    out.set(p.underlying, list);
  }
  return out;
}

/**
 * Resolve a position's expiry against the expiries the exchange lists.
 * Full dates match exactly; month-only symbols (NSE monthly contracts) take the
 * last listed expiry in that month. Returns null when none matches.
 */
export function resolveExpiry(p: ParsedSymbol, listed: string[]): string | null {
  const ym = `${p.year}-${String(p.month).padStart(2, '0')}`;
  if (p.day !== undefined) {
    const key = `${ym}-${String(p.day).padStart(2, '0')}`;
    return listed.includes(key) ? key : null;
  }
  const inMonth = listed.filter((e) => e.startsWith(ym)).sort();
  return inMonth.length ? inMonth[inMonth.length - 1]! : null;
}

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

  // Compact monthly: NIFTY25DEC24600CE, NIFTY25DECFUT
  const monthly = /^([A-Z&\-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:(\d+(?:\.\d+)?)(CE|PE)|(FUT))$/.exec(s);
  if (monthly) {
    const isFut = Boolean(monthly[6]);
    return {
      underlying: monthly[1]!,
      type: isFut ? 'FUT' : (monthly[5] as LegType),
      strike: isFut ? 0 : Number(monthly[4]),
      year: fullYear(Number(monthly[2])),
      month: monthOf(monthly[3]!),
    };
  }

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
const AVG_KEYS = ['average_price', 'averagePrice', 'avg_price', 'avgPrice', 'avg', 'costPrice', 'cost_price', 'buy_price', 'price'];
const UNDERLYING_KEYS = ['underlying', 'name', 'underlying_symbol', 'underlyingSymbol'];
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

function legFromParts(row: Row): ParsedSymbol | null {
  const u = pick(row, UNDERLYING_KEYS);
  const t = String(pick(row, TYPE_KEYS) ?? '').toUpperCase();
  const e = pick(row, EXPIRY_KEYS);
  if (typeof u !== 'string' || !e) return null;
  const type: LegType | null = t.includes('CE') || t === 'CALL' ? 'CE' : t.includes('PE') || t === 'PUT' ? 'PE' : t.includes('FUT') ? 'FUT' : null;
  if (!type) return null;
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(e)) ?? null;
  const n = /^(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{4})/.exec(String(e)) ?? null;
  let year: number, month: number, day: number;
  if (d) [year, month, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  else if (n) [year, month, day] = [Number(n[3]), monthOf(n[2]!), Number(n[1])];
  else return null;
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
  for (const row of rows) {
    const symRaw = pick(row, SYMBOL_KEYS);
    const label = typeof symRaw === 'string' ? symRaw : JSON.stringify(row).slice(0, 60);
    const parsed = (typeof symRaw === 'string' ? parseTradingSymbol(symRaw) : null) ?? legFromParts(row);
    if (!parsed) {
      skipped.push({ row: label, reason: 'not an NSE option or future this tool can read (equity, MCX, BSE or an unknown symbol format)' });
      continue;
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
  return { positions, skipped };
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

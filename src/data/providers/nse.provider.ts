// ────────────────────────────────────────────────────────────────────────────
// NSE India Data Provider
//
// ■ FREE — no API key required.
// ■ Session cookies are scraped from the home page and refreshed every 5 min.
// ■ User-Agent strings are rotated on every request.
// ■ A minimum 3-second gap is enforced between consecutive requests.
// ■ Retries use exponential back-off (up to 3 attempts).
// ■ HTML responses (= IP blocked) are caught and reported gracefully.
// ────────────────────────────────────────────────────────────────────────────

import {
  BaseProvider,
  OptionChainData,
  OptionChainRow,
  OptionData,
  QuoteData,
  MarketStatus,
  CandleData,
  Instrument,
} from './base.provider.js';
import { NseArchives, nseArchives } from './nse-archives.js';
import { buildEodOptionChain } from './eod-option-chain.js';
import { bseArchives, isBseSymbol } from './bse-archives.js';

// ── Constants ──────────────────────────────────────────────────────────────

const NSE_BASE = 'https://www.nseindia.com';

/** Known index symbols that need the *indices* option-chain endpoint. */
const INDEX_SYMBOLS = new Set([
  'NIFTY',
  'BANKNIFTY',
  'NIFTY BANK',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTY NEXT 50',
  'NIFTY IT',
  'NIFTY 50',
  'NIFTYNXT50',
]);

/** Map common aliases to NSE's option-chain symbol. */
function normaliseSymbol(symbol: string): string {
  const s = symbol.toUpperCase().trim();
  if (s === 'NIFTY 50' || s === 'NIFTY50') return 'NIFTY';
  if (s === 'NIFTY BANK') return 'BANKNIFTY';
  return s;
}

/** Minimum gap between two consecutive HTTP calls (ms). */
const MIN_REQUEST_GAP_MS = 3_000;

/** How often to refresh session cookies (ms). */
const SESSION_REFRESH_MS = 5 * 60 * 1_000; // 5 minutes

/** Maximum retry attempts per request. */
const MAX_RETRIES = 3;

/** Base delay for exponential back-off (ms). */
const BASE_BACKOFF_MS = 2_000;

/** Fetch timeout per request (ms). */
const FETCH_TIMEOUT_MS = 15_000;

// ── User-Agent pool (12 realistic strings) ────────────────────────────────

const USER_AGENTS: string[] = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0',
  'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 OPR/109.0.0.0',
  'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Vivaldi/6.7',
];

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Parse an NSE-style date string like "29-May-2026" into ISO "2026-05-29".
 * Returns the original string untouched if parsing fails.
 */
function parseNSEDate(raw: string): string {
  const months: Record<string, string> = {
    Jan: '01', Feb: '02', Mar: '03', Apr: '04',
    May: '05', Jun: '06', Jul: '07', Aug: '08',
    Sep: '09', Oct: '10', Nov: '11', Dec: '12',
  };
  const m = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return raw;
  const day = m[1].padStart(2, '0');
  const mon = months[m[2]];
  if (!mon) return raw;
  return `${m[3]}-${mon}-${day}`;
}

/** Convert ISO `YYYY-MM-DD` (or NSE `DD-Mon-YYYY`) to NSE `DD-Mon-YYYY`. */
function toNSEDate(raw: string): string {
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return raw;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${m[3]}-${names[Number(m[2]) - 1]}-${m[1]}`;
}

/** Sleep helper. */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Pick a random element from an array. */
function randomItem<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

// ── Session manager ───────────────────────────────────────────────────────

interface NseSession {
  cookies: string;
  userAgent: string;
  refreshedAt: number;   // epoch ms
}

function serialiseJar(jar: Map<string, string>): string {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

// ── Provider ──────────────────────────────────────────────────────────────


/** The requested expiry is not in NSE's live contract list for the symbol. */
export class ExpiryNotListedError extends Error {
  override name = 'ExpiryNotListedError';
}

export class NSEProvider extends BaseProvider {
  readonly name = 'nse';

  private session: NseSession | null = null;

  /** Minimum gap between requests (ms); overridable for tests. */
  protected minRequestGapMs = MIN_REQUEST_GAP_MS;
  /** Base back-off delay (ms); overridable for tests. */
  protected backoffMs = BASE_BACKOFF_MS;

  /**
   * Circuit breaker: once NSE refuses this IP (403 / HTML block page), skip the
   * live API until this time so tools fall through to archives in milliseconds
   * instead of ~45 s of retries.
   */
  private liveBlockedUntil = 0;
  private static readonly BLOCK_COOLDOWN_MS = 10 * 60 * 1_000;

  private markBlocked(reason: string): void {
    if (Date.now() >= this.liveBlockedUntil) {
      console.error(`[NSE] Live API refused this connection (${reason}); using archives for 10 min.`);
    }
    this.liveBlockedUntil = Date.now() + NSEProvider.BLOCK_COOLDOWN_MS;
  }
  private lastRequestAt = 0;

  /**
   * Whether API calls carry the warm-up session cookies. Some NSE edge nodes
   * reset every request that carries them (Node reports "fetch failed",
   * ERR_HTTP2_STREAM_ERROR) while answering the same request without cookies,
   * so the first failure with cookies retries without them and the working
   * mode is kept. A refusal without cookies switches them back on.
   */
  private sendCookies = true;

  private disableCookies(reason: string): void {
    this.sendCookies = false;
    console.error(`[NSE] Request with session cookies failed (${reason}); retrying without cookies.`);
  }

  /** Queue that serialises requests so the rate-limit is enforced. */
  private requestQueue: Promise<unknown> = Promise.resolve();

  // ── Lifecycle ──────────────────────────────────────────────────────────

  constructor(private readonly archives: NseArchives = nseArchives) {
    super();
  }

  async initialize(): Promise<void> {
    console.error('[NSE] Initialising provider …');
    try {
      await this.refreshSession();
    } catch (err: unknown) {
      // Not fatal: NSE archives (EOD data) still work, and the live API is
      // retried with a fresh session on every request.
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[NSE] Live session unavailable (${msg}); end-of-day archive data will be used as fallback.`);
    }
    this._ready = true;
    console.error('[NSE] Provider ready.');
  }

  // ── Session management ─────────────────────────────────────────────────

  /**
   * Warm a session the way a browser does: load the home page, then the
   * option-chain page (Akamai sets additional cookies there), and keep the
   * merged cookie jar. The User-Agent is pinned for the session's lifetime
   * because Akamai ties its cookies to the browser fingerprint.
   */
  private async refreshSession(): Promise<void> {
    console.error('[NSE] Refreshing session cookies …');
    const userAgent = randomItem(USER_AGENTS);
    const jar = new Map<string, string>();
    let lastStatus = 0;

    for (const page of ['/', '/option-chain']) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(`${NSE_BASE}${page}`, {
          headers: {
            'User-Agent': userAgent,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Accept-Encoding': 'gzip, deflate, br',
            'Sec-Fetch-Site': page === '/' ? 'none' : 'same-origin',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-User': '?1',
            ...(jar.size ? { Cookie: serialiseJar(jar) } : {}),
          },
          redirect: 'follow',
          signal: controller.signal,
        });
        lastStatus = res.status;
        // A 403 on the home page alone is not a block: NSE refuses some
        // User-Agents there while its JSON API still answers them.
        await res.arrayBuffer().catch(() => undefined); // drain body
        const setCookies = res.headers.getSetCookie?.() ?? [];
        const list = setCookies.length
          ? setCookies
          : (res.headers.get('set-cookie') ?? '').split(/,(?=\s*\w+=)/);
        for (const c of list) {
          const pair = c.split(';')[0].trim();
          const eq = pair.indexOf('=');
          if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[NSE] Warm-up request to ${page} failed: ${msg}`);
        if (page === '/') throw new Error(`NSE session refresh failed: ${msg}`);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    const cookies = serialiseJar(jar);
    if (!cookies) {
      console.error(
        `[NSE] WARNING — no cookies received (last HTTP ${lastStatus}). ` +
          'NSE blocks most cloud/VPN IPs; run the server from a residential connection.',
      );
    }
    this.session = { cookies, userAgent, refreshedAt: Date.now() };
    console.error(`[NSE] Session ready (${jar.size} cookies).`);
  }

  private isSessionStale(): boolean {
    if (!this.session) return true;
    return Date.now() - this.session.refreshedAt > SESSION_REFRESH_MS;
  }

  private async ensureSession(): Promise<void> {
    if (!this.isSessionStale()) return;
    try {
      await this.refreshSession();
    } catch (err: unknown) {
      // The JSON API often answers without a session; try it anyway.
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[NSE] ${msg}; calling the API without a session.`);
    }
  }

  // ── Rate-limited fetch ─────────────────────────────────────────────────

  /**
   * All HTTP calls to NSE are funnelled through this method.  It:
   * 1. Serialises via a promise queue (rate limiting)
   * 2. Waits for the minimum gap between requests
   * 3. Retries with exponential back-off on transient failures
   * 4. Detects HTML-instead-of-JSON responses (IP blocked)
   */
  private async nseFetch<T>(path: string): Promise<T> {
    if (Date.now() < this.liveBlockedUntil) {
      throw new Error('HTTP 403 — NSE live API is blocking this IP (cached)');
    }
    // Wrap in queue so concurrent callers are serialised.
    return new Promise<T>((resolve, reject) => {
      this.requestQueue = this.requestQueue
        .then(() => this.nseFetchInner<T>(path))
        .then(resolve)
        .catch(reject);
    });
  }

  private async nseFetchInner<T>(path: string): Promise<T> {
    await this.ensureSession();

    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      // Enforce minimum gap.
      const elapsed = Date.now() - this.lastRequestAt;
      if (elapsed < this.minRequestGapMs) {
        await sleep(this.minRequestGapMs - elapsed);
      }

      const url = `${NSE_BASE}${path}`;
      const withCookies = this.sendCookies && !!this.session?.cookies;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

      try {
        this.lastRequestAt = Date.now();

        const res = await fetch(url, {
          headers: {
            'User-Agent': this.session?.userAgent ?? randomItem(USER_AGENTS),
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'Accept-Language': 'en-US,en;q=0.9',
            'Accept-Encoding': 'gzip, deflate, br',
            Referer: `${NSE_BASE}/option-chain`,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'X-Requested-With': 'XMLHttpRequest',
            ...(withCookies ? { Cookie: this.session!.cookies } : {}),
          },
          redirect: 'follow',
          signal: controller.signal,
        });

        // 401/403 ⇒ session expired — refresh and retry.
        if (res.status === 401 || res.status === 403) {
          if (withCookies) {
            lastError = new Error(`HTTP ${res.status}`);
            this.disableCookies(lastError.message);
            continue;
          }
          if (attempt >= 2) {
            lastError = new Error(`HTTP ${res.status}`);
            break;
          }
          this.sendCookies = true;
          console.error(
            `[NSE] ${res.status} on ${path} – refreshing session (attempt ${attempt}/${MAX_RETRIES}).`,
          );
          await this.refreshSession();
          lastError = new Error(`HTTP ${res.status}`);
          await sleep(this.backoffMs * attempt);
          continue;
        }

        // 429 rate-limited.
        if (res.status === 429) {
          console.error(
            `[NSE] 429 rate-limited on ${path} (attempt ${attempt}/${MAX_RETRIES}).`,
          );
          lastError = new Error('HTTP 429 – rate limited');
          await sleep(this.backoffMs * attempt * 2);
          continue;
        }

        if (!res.ok) {
          lastError = new Error(`HTTP ${res.status} ${res.statusText}`);
          console.error(
            `[NSE] ${lastError.message} on ${path} (attempt ${attempt}/${MAX_RETRIES}).`,
          );
          await sleep(this.backoffMs * attempt);
          continue;
        }

        const text = await res.text();

        // Detect HTML response (NSE returns the home page when it blocks).
        if (
          text.trimStart().startsWith('<!') ||
          text.trimStart().startsWith('<html')
        ) {
          if (withCookies) {
            lastError = new Error('NSE returned HTML instead of JSON (blocked)');
            this.disableCookies('HTML instead of JSON');
            continue;
          }
          this.sendCookies = true;
          console.error(
            `[NSE] Got HTML instead of JSON on ${path} — likely blocked. Refreshing session (attempt ${attempt}/${MAX_RETRIES}).`,
          );
          await this.refreshSession();
          lastError = new Error('NSE returned HTML instead of JSON (blocked)');
          await sleep(this.backoffMs * attempt);
          continue;
        }

        try {
          return JSON.parse(text) as T;
        } catch {
          lastError = new Error('Invalid JSON from NSE');
          console.error(
            `[NSE] JSON parse error on ${path} (attempt ${attempt}/${MAX_RETRIES}).`,
          );
          await sleep(this.backoffMs * attempt);
          continue;
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = new Error(msg);
        if (withCookies && !controller.signal.aborted) {
          this.disableCookies(msg);
          continue;
        }
        console.error(
          `[NSE] Fetch error on ${path}: ${msg} (attempt ${attempt}/${MAX_RETRIES}).`,
        );
        if (msg.includes('abort')) {
          console.error('[NSE] Request timed out.');
        }
        await sleep(this.backoffMs * attempt);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (lastError && /HTTP 40[13]|HTML instead of JSON/.test(lastError.message)) {
      this.markBlocked(lastError.message);
    }
    throw lastError ?? new Error(`NSE request failed after ${MAX_RETRIES} retries`);
  }

  // ── Utility: is this an index? ─────────────────────────────────────────

  private isIndex(symbol: string): boolean {
    return INDEX_SYMBOLS.has(symbol.toUpperCase());
  }

  // ── Public API ─────────────────────────────────────────────────────────

  async getOptionChain(
    symbol: string,
    expiryDate?: string,
  ): Promise<OptionChainData> {
    const upperSymbol = normaliseSymbol(symbol);
    const failures: string[] = [];

    // SENSEX / BANKEX trade only on BSE: NSE has no chain for them, and BSE's live API refuses
    // scripted requests (403), so the official BSE end-of-day file is the source.
    if (isBseSymbol(upperSymbol)) {
      const bhav = await bseArchives.latestFoBhavcopy();
      const iso = expiryDate ? parseNSEDate(toNSEDate(expiryDate)) : undefined;
      return buildEodOptionChain(bhav, upperSymbol, iso, 'BSE');
    }

    // ── Primary: option-chain-v3 (current NSE API since 2025) ──
    try {
      const chain = await this.getOptionChainV3(upperSymbol, expiryDate);
      if (chain.rows.length) return chain;
      failures.push('v3: empty response');
    } catch (err: unknown) {
      // NSE answered and the expiry does not exist: the fallbacks would
      // silently serve a different expiry, so stop here.
      if (err instanceof ExpiryNotListedError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`v3: ${msg}`);
      console.error(`[NSE] option-chain-v3 failed: ${msg} — trying legacy endpoint.`);
    }

    // ── Legacy endpoint (retired by NSE for most symbols; kept as a fallback) ──
    try {
      const endpoint = this.isIndex(upperSymbol)
        ? `/api/option-chain-indices?symbol=${encodeURIComponent(upperSymbol)}`
        : `/api/option-chain-equities?symbol=${encodeURIComponent(upperSymbol)}`;

      const raw = await this.nseFetch<NseOptionChainResponse>(endpoint);
      // Validate we got actual data (NSE sometimes returns empty JSON)
      if (raw?.records?.data?.length) {
        return this.mapOptionChain(upperSymbol, raw, expiryDate);
      }
      failures.push('legacy: empty response');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`legacy: ${msg}`);
      console.error(`[NSE] Legacy option chain failed: ${msg} — trying derivatives feed.`);
    }

    // ── Fallback: /api/liveEquity-derivatives (available even after hours) ──
    try {
      return await this.getOptionChainFromDerivatives(upperSymbol, expiryDate);
    } catch (fallbackErr: unknown) {
      const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      failures.push(`derivatives feed: ${msg}`);
      console.error(`[NSE] Derivatives feed also failed: ${msg} — using end-of-day archives.`);
    }

    // ── Last resort: previous session's official F&O bhavcopy (never IP-blocked) ──
    try {
      const bhav = await this.archives.latestFoBhavcopy();
      const iso = expiryDate ? parseNSEDate(toNSEDate(expiryDate)) : undefined;
      return buildEodOptionChain(bhav, upperSymbol, iso);
    } catch (eodErr: unknown) {
      const msg = eodErr instanceof Error ? eodErr.message : String(eodErr);
      failures.push(`EOD archives: ${msg}`);
      const blocked = failures.some((f) => /HTTP 40[13]|HTML instead of JSON|session refresh/.test(f));
      throw new Error(
        `NSE option chain unavailable for ${upperSymbol}. Attempts: ${failures.join(' | ')}. ` +
          (blocked
            ? 'NSE is refusing this connection (it blocks most cloud servers, VPNs and some ISPs). ' +
              'Run the server on a home/office network, or set DATA_PROVIDER=zerodha with Kite credentials.'
            : 'NSE may be under maintenance; try again in a few minutes.'),
      );
    }
  }

  // ── option-chain-v3 ────────────────────────────────────────────────────

  /** Live expiry list from `/api/option-chain-contract-info` (NSE `DD-Mon-YYYY`). */
  private async getContractExpiries(symbol: string): Promise<string[]> {
    const raw = await this.nseFetch<NseContractInfoResponse>(
      `/api/option-chain-contract-info?symbol=${encodeURIComponent(symbol)}`,
    );
    const list = raw?.expiryDates ?? raw?.records?.expiryDates ?? [];
    if (!list.length) throw new Error('contract-info returned no expiry dates');
    return list;
  }

  private async getOptionChainV3(symbol: string, expiryDate?: string): Promise<OptionChainData> {
    const expiries = await this.getContractExpiries(symbol);
    const target = expiryDate ? toNSEDate(expiryDate) : expiries[0]!;
    if (expiryDate && !expiries.some((e) => parseNSEDate(e) === parseNSEDate(target))) {
      throw new ExpiryNotListedError(
        `expiry ${expiryDate} is not listed for ${symbol}; available: ${expiries.map(parseNSEDate).join(', ')}`,
      );
    }
    const type = this.isIndex(symbol) ? 'Indices' : 'Equity';
    const raw = await this.nseFetch<NseOptionChainResponse>(
      `/api/option-chain-v3?type=${type}&symbol=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(target)}`,
    );
    if (!raw?.records?.data?.length) throw new Error('option-chain-v3 returned no rows');
    raw.records.expiryDates = expiries;
    return this.mapOptionChain(symbol, raw, parseNSEDate(target));
  }

  // ── Fallback option chain from live derivatives endpoint ─────────────

  /** Map symbol to the NSE derivatives index filter value */
  private getDerivativesIndex(symbol: string): string {
    const map: Record<string, string> = {
      NIFTY: 'nse50_opt',
      'NIFTY 50': 'nse50_opt',
      BANKNIFTY: 'nsebank_opt',
      'NIFTY BANK': 'nsebank_opt',
      FINNIFTY: 'nse_fo',
      MIDCPNIFTY: 'nse_fo',
    };
    return map[symbol] ?? 'nse_fo';
  }

  private async getOptionChainFromDerivatives(
    symbol: string,
    filterExpiry?: string,
  ): Promise<OptionChainData> {
    const indexParam = this.getDerivativesIndex(symbol);
    const raw = await this.nseFetch<NseLiveDerivativesResponse>(
      `/api/liveEquity-derivatives?index=${indexParam}`,
    );

    if (!raw?.data?.length) {
      throw new Error('No derivatives data returned from NSE');
    }

    // Filter rows for this symbol
    const symbolRows = raw.data.filter(
      (r) => r.underlying?.toUpperCase() === symbol &&
             (r.instrumentType === 'OPTIDX' || r.instrumentType === 'OPTSTK'),
    );

    if (!symbolRows.length) {
      throw new Error(`No option data found for ${symbol} in derivatives feed`);
    }

    // Collect unique expiry dates and strike prices
    const expirySet = new Set<string>();
    const strikeSet = new Set<number>();
    let underlyingValue = 0;

    for (const row of symbolRows) {
      expirySet.add(parseNSEDate(row.expiryDate ?? ''));
      strikeSet.add(row.strikePrice ?? 0);
      if (row.underlyingValue && row.underlyingValue > 0) {
        underlyingValue = row.underlyingValue;
      }
    }

    const allExpiryDates = Array.from(expirySet).sort();
    const allStrikePrices = Array.from(strikeSet).sort((a, b) => a - b);

    // Determine target expiry
    let targetExpiry: string | undefined;
    if (filterExpiry) {
      targetExpiry = filterExpiry.includes('-') && filterExpiry.length === 10
        ? filterExpiry
        : parseNSEDate(filterExpiry);
    } else {
      // Use nearest expiry
      targetExpiry = allExpiryDates[0];
    }

    // Build option chain rows
    const rowMap = new Map<string, OptionChainRow>();

    for (const entry of symbolRows) {
      const iso = parseNSEDate(entry.expiryDate ?? '');
      if (targetExpiry && iso !== targetExpiry) continue;

      const strike = entry.strikePrice ?? 0;
      const key = `${iso}|${strike}`;
      let row = rowMap.get(key);
      if (!row) {
        row = { strikePrice: strike, expiryDate: iso };
        rowMap.set(key, row);
      }

      const optType = entry.optionType?.toUpperCase().startsWith('C') ? 'CE' : 'PE';
      const leg: OptionData = {
        strikePrice: strike,
        expiryDate: iso,
        optionType: optType,
        lastPrice: entry.lastPrice ?? 0,
        change: entry.change ?? 0,
        pChange: entry.pChange ?? 0,
        openInterest: entry.openInterest ?? 0,
        changeinOpenInterest: 0, // not available in this endpoint
        totalTradedVolume: entry.volume ?? 0,
        impliedVolatility: 0, // not available in this endpoint
        bidQty: 0,
        bidPrice: 0,
        askQty: 0,
        askPrice: 0,
        underlyingValue: entry.underlyingValue ?? underlyingValue,
      };

      if (optType === 'CE') row.CE = leg;
      else row.PE = leg;
    }

    const rows = Array.from(rowMap.values()).sort(
      (a, b) => a.strikePrice - b.strikePrice,
    );

    // Compute totals
    let totalCEOI = 0, totalPEOI = 0, totalCEVol = 0, totalPEVol = 0;
    for (const r of rows) {
      totalCEOI += r.CE?.openInterest ?? 0;
      totalPEOI += r.PE?.openInterest ?? 0;
      totalCEVol += r.CE?.totalTradedVolume ?? 0;
      totalPEVol += r.PE?.totalTradedVolume ?? 0;
    }

    console.error(
      `[NSE] Fallback chain: ${rows.length} strikes, expiry=${targetExpiry}, ` +
      `underlying=${underlyingValue} (IV not available in this endpoint)`,
    );

    return {
      symbol,
      underlyingValue,
      expiryDate: targetExpiry ?? allExpiryDates[0] ?? '',
      expiryDates: allExpiryDates,
      strikePrices: allStrikePrices,
      rows,
      timestamp: raw.timestamp ?? new Date().toISOString(),
      totalCEOpenInterest: totalCEOI,
      totalPEOpenInterest: totalPEOI,
      totalCEVolume: totalCEVol,
      totalPEVolume: totalPEVol,
    };
  }

  async getQuote(symbol: string): Promise<QuoteData> {
    try {
      return await this.getLiveQuote(symbol);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[NSE] Live quote for ${symbol} failed (${msg}) — using last close from archives.`);
      const bars = await this.archives.getDailyBars(symbol, 1);
      const b = bars[bars.length - 1]!;
      const prev = b.prevClose ?? b.close;
      return {
        symbol,
        lastPrice: b.close,
        change: b.close - prev,
        pChange: prev ? ((b.close - prev) / prev) * 100 : 0,
        open: b.open,
        high: b.high,
        low: b.low,
        close: prev,
        volume: b.volume,
        timestamp: `${b.date}T15:30:00+05:30 (end of day)`,
      };
    }
  }

  private async getLiveQuote(symbol: string): Promise<QuoteData> {
    if (this.isIndex(symbol)) {
      return this.getIndexQuote(symbol);
    }
    const raw = await this.nseFetch<NseEquityQuoteResponse>(
      `/api/quote-equity?symbol=${encodeURIComponent(symbol)}`,
    );
    const p = raw.priceInfo ?? {};
    return {
      symbol,
      lastPrice: p.lastPrice ?? 0,
      change: p.change ?? 0,
      pChange: p.pChange ?? 0,
      open: p.open ?? 0,
      high: p.intraDayHighLow?.max ?? p.weekHighLow?.max ?? 0,
      low: p.intraDayHighLow?.min ?? p.weekHighLow?.min ?? 0,
      close: p.previousClose ?? p.close ?? 0,
      volume: raw.securityWiseDP?.quantityTraded ?? 0,
      timestamp: raw.metadata?.lastUpdateTime ?? new Date().toISOString(),
    };
  }

  async getQuotes(symbols: string[]): Promise<Map<string, QuoteData>> {
    const map = new Map<string, QuoteData>();
    // NSE has no batch quote endpoint – fetch sequentially to honour rate limit.
    for (const sym of symbols) {
      try {
        const q = await this.getQuote(sym);
        map.set(sym, q);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[NSE] Failed to fetch quote for ${sym}: ${msg}`);
      }
    }
    return map;
  }

  async getExpiryDates(symbol: string): Promise<string[]> {
    if (isBseSymbol(symbol)) return (await this.getOptionChain(symbol)).expiryDates;
    try {
      return (await this.getContractExpiries(normaliseSymbol(symbol))).map(parseNSEDate);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[NSE] contract-info failed: ${msg} — deriving expiries from the option chain.`);
    }
    const chain = await this.getOptionChain(symbol);
    return chain.expiryDates;
  }

  async getSpotPrice(symbol: string): Promise<number> {
    if (isBseSymbol(symbol)) return (await this.getOptionChain(symbol)).underlyingValue;
    if (this.isIndex(symbol)) {
      return (await this.getQuote(symbol)).lastPrice;
    }
    // Use option chain's underlyingValue for F&O underlyings, fallback to equity quote.
    try {
      const uv = (await this.getOptionChain(symbol)).underlyingValue;
      if (uv > 0) return uv;
    } catch {
      // fallback below
    }
    const q = await this.getQuote(symbol);
    return q.lastPrice;
  }

  /** Daily candles from the official NSE end-of-day archives (interval is always 1 day). */
  async getHistoricalData(
    symbol: string,
    from: Date,
    to: Date,
    _interval?: string,
  ): Promise<CandleData[]> {
    return this.archives.getCandles(symbol, from, to);
  }

  async getInstruments(_exchange?: string): Promise<Instrument[]> {
    console.error(
      '[NSE] getInstruments is not natively supported. ' +
        'Use the Zerodha provider for full instrument master data.',
    );
    return [];
  }

  async getMarketStatus(): Promise<MarketStatus> {
    const raw = await this.nseFetch<NseMarketStatusResponse>(
      '/api/marketStatus',
    );

    // The response contains an array of market segments.
    // We look for "Capital Market" or the first entry.
    const segment =
      raw.marketState?.find(
        (s) =>
          s.market?.toLowerCase().includes('capital') ||
          s.market?.toLowerCase().includes('equity'),
      ) ?? raw.marketState?.[0];

    const statusRaw = (segment?.marketStatus ?? 'Closed').toLowerCase();
    let status: MarketStatus['status'] = 'Closed';
    if (statusRaw.includes('open') && !statusRaw.includes('pre') && !statusRaw.includes('post')) {
      status = 'Open';
    } else if (statusRaw.includes('pre')) {
      status = 'Pre-open';
    } else if (statusRaw.includes('post')) {
      status = 'Post-close';
    }

    return {
      market: segment?.market ?? 'Capital Market',
      status,
      timestamp: segment?.tradeDate ?? new Date().toISOString(),
    };
  }

  // ── Private helpers ────────────────────────────────────────────────────

  private async getIndexQuote(symbol: string): Promise<QuoteData> {
    const raw = await this.nseFetch<NseAllIndicesResponse>('/api/allIndices');
    const idx = raw.data?.find(
      (d) => d.index?.toUpperCase() === symbol.toUpperCase() ||
             d.indexSymbol?.toUpperCase() === symbol.toUpperCase(),
    );

    if (!idx) {
      throw new Error(`Index "${symbol}" not found in /api/allIndices`);
    }

    return {
      symbol,
      lastPrice: idx.last ?? 0,
      change: idx.variation ?? 0,
      pChange: idx.percentChange ?? 0,
      open: idx.open ?? 0,
      high: idx.high ?? 0,
      low: idx.low ?? 0,
      close: idx.previousClose ?? 0,
      volume: 0, // indices don't have volume in this endpoint
      timestamp: idx.timeVal ?? new Date().toISOString(),
    };
  }

  /**
   * Map the raw NSE option-chain JSON into our normalised OptionChainData.
   * If `filterExpiry` is supplied only rows matching that expiry are included.
   */
  private mapOptionChain(
    symbol: string,
    raw: NseOptionChainResponse,
    filterExpiry?: string,
  ): OptionChainData {
    const records = raw.records ?? {};
    const filtered = raw.filtered ?? {};

    const allExpiryDates = (records.expiryDates ?? []).map(parseNSEDate);
    const allStrikePrices = (records.strikePrices ?? []) as number[];
    const underlyingValue =
      typeof records.underlyingValue === 'number'
        ? records.underlyingValue
        : 0;

    // Determine the effective expiry to use.
    let targetExpiry: string | undefined;
    if (filterExpiry) {
      // Normalise: the caller might pass ISO or NSE format.
      targetExpiry = filterExpiry.includes('-') && filterExpiry.length === 10
        ? filterExpiry
        : parseNSEDate(filterExpiry);
    }

    // Choose between records.data (all) and filtered.data (near-money).
    const dataArray: NseOptionChainRow[] =
      records.data ?? filtered.data ?? [];

    const rowMap = new Map<string, OptionChainRow>();

    for (const entry of dataArray) {
      // v3 rows may carry `expiryDates` (singular value) or no expiry at all
      // (the response is already scoped to one expiry).
      const rawExpiry = entry.expiryDate ?? entry.expiryDates;
      const iso = rawExpiry ? parseNSEDate(rawExpiry) : (targetExpiry ?? '');
      if (targetExpiry && iso !== targetExpiry) continue;

      const key = `${iso}|${entry.strikePrice}`;
      let row = rowMap.get(key);
      if (!row) {
        row = { strikePrice: entry.strikePrice, expiryDate: iso };
        rowMap.set(key, row);
      }

      if (entry.CE) row.CE = this.mapOptionLeg(entry.CE, 'CE', iso);
      if (entry.PE) row.PE = this.mapOptionLeg(entry.PE, 'PE', iso);
    }

    const rows = Array.from(rowMap.values()).sort(
      (a, b) => a.strikePrice - b.strikePrice,
    );

    const effectiveExpiry = targetExpiry ?? allExpiryDates[0] ?? '';

    // Totals – prefer the filtered aggregates when available.
    let totalCEOI = 0;
    let totalPEOI = 0;
    let totalCEVol = 0;
    let totalPEVol = 0;

    if (filtered.CE) {
      totalCEOI = filtered.CE.totOI ?? 0;
      totalCEVol = filtered.CE.totVol ?? 0;
    }
    if (filtered.PE) {
      totalPEOI = filtered.PE.totOI ?? 0;
      totalPEVol = filtered.PE.totVol ?? 0;
    }

    // If totals are zero (e.g. we filtered to a specific expiry), compute from rows.
    if (totalCEOI === 0 && totalPEOI === 0) {
      for (const r of rows) {
        totalCEOI += r.CE?.openInterest ?? 0;
        totalPEOI += r.PE?.openInterest ?? 0;
        totalCEVol += r.CE?.totalTradedVolume ?? 0;
        totalPEVol += r.PE?.totalTradedVolume ?? 0;
      }
    }

    return {
      symbol,
      underlyingValue,
      expiryDate: effectiveExpiry,
      expiryDates: allExpiryDates,
      strikePrices: allStrikePrices,
      rows,
      timestamp: records.timestamp ?? new Date().toISOString(),
      totalCEOpenInterest: totalCEOI,
      totalPEOpenInterest: totalPEOI,
      totalCEVolume: totalCEVol,
      totalPEVolume: totalPEVol,
    };
  }

  private mapOptionLeg(
    leg: NseOptionLeg,
    type: 'CE' | 'PE',
    expiryIso: string,
  ): OptionData {
    return {
      strikePrice: leg.strikePrice ?? 0,
      expiryDate: expiryIso,
      optionType: type,
      lastPrice: leg.lastPrice ?? 0,
      change: leg.change ?? 0,
      pChange: leg.pChange ?? 0,
      openInterest: leg.openInterest ?? 0,
      changeinOpenInterest: leg.changeinOpenInterest ?? 0,
      totalTradedVolume: leg.totalTradedVolume ?? 0,
      impliedVolatility: leg.impliedVolatility ?? 0,
      bidQty: leg.bidQty ?? 0,
      bidPrice: leg.bidprice ?? leg.bidPrice ?? 0,
      askQty: leg.askQty ?? 0,
      askPrice: leg.askPrice ?? 0,
      underlyingValue: leg.underlyingValue ?? 0,
    };
  }
}

// ── NSE raw JSON shapes (internal) ───────────────────────────────────────

interface NseOptionLeg {
  strikePrice?: number;
  expiryDate?: string;
  openInterest?: number;
  changeinOpenInterest?: number;
  totalTradedVolume?: number;
  impliedVolatility?: number;
  lastPrice?: number;
  change?: number;
  pChange?: number;
  bidQty?: number;
  bidprice?: number;
  bidPrice?: number;
  askQty?: number;
  askPrice?: number;
  underlyingValue?: number;
}

interface NseOptionChainRow {
  strikePrice: number;
  expiryDate?: string;
  expiryDates?: string;
  CE?: NseOptionLeg;
  PE?: NseOptionLeg;
}

interface NseOptionChainResponse {
  records?: {
    expiryDates?: string[];
    strikePrices?: number[];
    data?: NseOptionChainRow[];
    timestamp?: string;
    underlyingValue?: number;
  };
  filtered?: {
    data?: NseOptionChainRow[];
    CE?: { totOI?: number; totVol?: number };
    PE?: { totOI?: number; totVol?: number };
  };
}

interface NseContractInfoResponse {
  expiryDates?: string[];
  records?: { expiryDates?: string[] };
}

interface NseEquityQuoteResponse {
  priceInfo?: {
    lastPrice?: number;
    change?: number;
    pChange?: number;
    open?: number;
    close?: number;
    previousClose?: number;
    intraDayHighLow?: { min?: number; max?: number };
    weekHighLow?: { min?: number; max?: number };
  };
  securityWiseDP?: {
    quantityTraded?: number;
  };
  metadata?: {
    lastUpdateTime?: string;
  };
}

interface NseAllIndicesResponse {
  data?: Array<{
    index?: string;
    indexSymbol?: string;
    last?: number;
    variation?: number;
    percentChange?: number;
    open?: number;
    high?: number;
    low?: number;
    previousClose?: number;
    timeVal?: string;
  }>;
}

interface NseMarketStatusResponse {
  marketState?: Array<{
    market?: string;
    marketStatus?: string;
    tradeDate?: string;
  }>;
}

interface NseLiveDerivativesRow {
  underlying?: string;
  identifier?: string;
  instrumentType?: string;
  instrument?: string;
  contract?: string;
  expiryDate?: string;
  optionType?: string;
  strikePrice?: number;
  lastPrice?: number;
  change?: number;
  pChange?: number;
  openPrice?: number;
  highPrice?: number;
  lowPrice?: number;
  closePrice?: number;
  volume?: number;
  totalTurnover?: number;
  value?: number;
  premiumTurnOver?: number;
  underlyingValue?: number;
  openInterest?: number;
  noOfTrades?: number;
}

interface NseLiveDerivativesResponse {
  data?: NseLiveDerivativesRow[];
  timestamp?: string;
  marketStatus?: {
    market?: string;
    marketOpenOrClose?: string;
    marketStatusMessage?: string;
  };
}

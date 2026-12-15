/**
 * @module data/lot-size
 * Lot size lookup: the nearest live contract in the latest NSE F&O bhavcopy
 * first (NSE revises lots every few months), the bundled table as fallback.
 */

import { nseArchives } from './providers/nse-archives.js';
import { bseArchives, isBseSymbol } from './providers/bse-archives.js';
import { getLotSize as bundledLotSize, isFnOSymbol } from './constants/lot-sizes.js';

const normalise = (s: string) => (s.toUpperCase().trim() === 'NIFTY 50' ? 'NIFTY' : s.toUpperCase().trim());

export async function resolveLotSize(symbol: string, expiry?: string): Promise<number> {
  const sym = normalise(symbol);
  const live = await (isBseSymbol(sym) ? bseArchives : nseArchives).getLotSize(sym, expiry).catch(() => undefined);
  return live?.lotSize ?? bundledLotSize(sym);
}

/**
 * Throw early for a symbol that is neither in the bundled F&O list nor in the
 * latest F&O bhavcopy, instead of letting every live endpoint time out.
 * If the archives cannot be reached, the symbol is given the benefit of the doubt.
 */
export async function assertFnOSymbol(symbol: string): Promise<void> {
  const sym = normalise(symbol);
  if (isFnOSymbol(sym) || isBseSymbol(sym)) return;
  let live: { lotSize: number } | undefined;
  try {
    live = await nseArchives.getLotSize(sym);
  } catch {
    return;
  }
  if (!live) {
    throw new Error(`${sym} is not an NSE F&O underlying (not in the latest F&O contract file). Use symbols like NIFTY, BANKNIFTY, RELIANCE.`);
  }
}

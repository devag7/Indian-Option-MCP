import { describe, it, expect } from 'vitest';
import { parseTradingSymbol, parseBrokerPositions, groupByUnderlying, resolveExpiry } from '../engine/broker-positions.js';

describe('parseTradingSymbol', () => {
  it('reads NSE monthly options and futures', () => {
    expect(parseTradingSymbol('NIFTY25DEC24600CE')).toEqual({ underlying: 'NIFTY', type: 'CE', strike: 24600, year: 2025, month: 12 });
    expect(parseTradingSymbol('NFO:BANKNIFTY26JAN52000PE')).toEqual({ underlying: 'BANKNIFTY', type: 'PE', strike: 52000, year: 2026, month: 1 });
    expect(parseTradingSymbol('RELIANCE26JANFUT')).toEqual({ underlying: 'RELIANCE', type: 'FUT', strike: 0, year: 2026, month: 1 });
    expect(parseTradingSymbol('M&M25DEC3200CE')).toMatchObject({ underlying: 'M&M', strike: 3200 });
    expect(parseTradingSymbol('BAJAJ-AUTO25DEC9000PE')).toMatchObject({ underlying: 'BAJAJ-AUTO', strike: 9000, type: 'PE' });
  });

  it('reads NSE weekly options (YY, month 1-9/O/N/D, DD)', () => {
    expect(parseTradingSymbol('NIFTY25D1624600CE')).toEqual({ underlying: 'NIFTY', type: 'CE', strike: 24600, year: 2025, month: 12, day: 16 });
    expect(parseTradingSymbol('NIFTY2610624000PE')).toEqual({ underlying: 'NIFTY', type: 'PE', strike: 24000, year: 2026, month: 1, day: 6 });
  });

  it('reads dash and spaced forms', () => {
    expect(parseTradingSymbol('NIFTY-Dec2026-24600-CE')).toEqual({ underlying: 'NIFTY', type: 'CE', strike: 24600, year: 2026, month: 12 });
    expect(parseTradingSymbol('NIFTY-Dec2026-FUT')).toEqual({ underlying: 'NIFTY', type: 'FUT', strike: 0, year: 2026, month: 12 });
    expect(parseTradingSymbol('NIFTY 16 DEC 2025 24600 PE')).toEqual({ underlying: 'NIFTY', type: 'PE', strike: 24600, year: 2025, month: 12, day: 16 });
    expect(parseTradingSymbol('NIFTY 16 DEC 24600 CALL')).toMatchObject({ underlying: 'NIFTY', type: 'CE', strike: 24600, month: 12, day: 16 });
  });

  it('rejects equity and unknown symbols', () => {
    expect(parseTradingSymbol('INFY')).toBeNull();
    expect(parseTradingSymbol('NSE:RELIANCE-EQ')).toBeNull();
    expect(parseTradingSymbol('GOLDM25DECFUTX')).toBeNull();
    expect(parseTradingSymbol('')).toBeNull();
  });
});

describe('parseBrokerPositions', () => {
  it('reads a Kite positions response and skips closed and equity rows', () => {
    const kite = JSON.stringify({
      status: 'success',
      data: {
        net: [
          { tradingsymbol: 'NIFTY25DEC24600CE', exchange: 'NFO', quantity: -75, average_price: 120.5 },
          { tradingsymbol: 'NIFTY25DEC24400PE', exchange: 'NFO', quantity: 75, average_price: 88 },
          { tradingsymbol: 'NIFTY25DEC25000CE', exchange: 'NFO', quantity: 0, average_price: 10 },
          { tradingsymbol: 'INFY', exchange: 'NSE', quantity: 10, average_price: 1500 },
        ],
      },
    });
    const { positions, skipped } = parseBrokerPositions(kite);
    expect(positions).toHaveLength(2);
    expect(positions[0]).toMatchObject({ underlying: 'NIFTY', type: 'CE', strike: 24600, quantity: -75, averagePrice: 120.5 });
    expect(skipped.map((s) => s.reason)).toEqual([expect.stringContaining('closed'), expect.stringContaining('not an NSE option')]);
  });

  it('reads Dhan-style fields and a plain array', () => {
    const dhan = JSON.stringify([{ tradingSymbol: 'BANKNIFTY-Jan2026-52000-PE', netQty: 30, costPrice: '310.25' }]);
    const { positions } = parseBrokerPositions(dhan);
    expect(positions[0]).toMatchObject({ underlying: 'BANKNIFTY', type: 'PE', strike: 52000, quantity: 30, averagePrice: 310.25 });
  });

  it('reads rows that give the contract parts instead of a symbol', () => {
    const rows = JSON.stringify([{ name: 'NIFTY', strike: 24500, instrument_type: 'CE', expiry: '2026-12-29', quantity: 150, average_price: 95 }]);
    expect(parseBrokerPositions(rows).positions[0]).toMatchObject({ underlying: 'NIFTY', strike: 24500, type: 'CE', year: 2026, month: 12, day: 29 });
  });

  it('reads CSV with quoted cells and thousands separators', () => {
    const csv = 'Instrument,Qty.,Avg.\n"NIFTY25DEC24600CE",-75,"1,020.50"\nRELIANCE,5,2900';
    const { positions, skipped } = parseBrokerPositions(csv);
    expect(positions).toEqual([expect.objectContaining({ strike: 24600, quantity: -75, averagePrice: 1020.5 })]);
    expect(skipped).toHaveLength(1);
  });

  it('explains bad input', () => {
    expect(() => parseBrokerPositions('{not json')).toThrow(/could not be parsed/);
    expect(() => parseBrokerPositions('just one line')).toThrow(/No position rows/);
  });

  it('groups by underlying in input order', () => {
    const { positions } = parseBrokerPositions(JSON.stringify([
      { tradingsymbol: 'NIFTY25DEC24600CE', quantity: 75, average_price: 1 },
      { tradingsymbol: 'BANKNIFTY25DEC52000PE', quantity: 30, average_price: 1 },
      { tradingsymbol: 'NIFTY25DECFUT', quantity: -75, average_price: 1 },
    ]));
    expect([...groupByUnderlying(positions).entries()].map(([k, v]) => [k, v.length])).toEqual([['NIFTY', 2], ['BANKNIFTY', 1]]);
  });
});

describe('resolveExpiry', () => {
  const listed = ['2025-12-16', '2025-12-23', '2025-12-30', '2026-01-27'];
  it('takes the last listed expiry of the month for monthly symbols', () => {
    expect(resolveExpiry({ underlying: 'NIFTY', type: 'CE', strike: 1, year: 2025, month: 12 }, listed)).toBe('2025-12-30');
  });
  it('matches a weekly date exactly or returns null', () => {
    expect(resolveExpiry({ underlying: 'NIFTY', type: 'CE', strike: 1, year: 2025, month: 12, day: 16 }, listed)).toBe('2025-12-16');
    expect(resolveExpiry({ underlying: 'NIFTY', type: 'CE', strike: 1, year: 2025, month: 12, day: 17 }, listed)).toBeNull();
    expect(resolveExpiry({ underlying: 'NIFTY', type: 'CE', strike: 1, year: 2026, month: 3 }, listed)).toBeNull();
  });
});

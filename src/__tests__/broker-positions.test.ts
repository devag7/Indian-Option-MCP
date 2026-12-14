import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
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

describe('other brokers and duplicate rows', () => {
  // The Angel One reading is only offered for years that can still be open, so pin the clock.
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-15T06:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });

  it('reads Upstox symbols (samples from the Upstox instrument docs)', () => {
    expect(parseTradingSymbol('RELIANCE 1380 CE 30 MAR 26')).toEqual({ underlying: 'RELIANCE', type: 'CE', strike: 1380, year: 2026, month: 3, day: 30 });
    expect(parseTradingSymbol('NIFTY 20400 PE 17 APR 25')).toEqual({ underlying: 'NIFTY', type: 'PE', strike: 20400, year: 2025, month: 4, day: 17 });
    expect(parseTradingSymbol('RELIANCE FUT 30 MAR 26')).toEqual({ underlying: 'RELIANCE', type: 'FUT', strike: 0, year: 2026, month: 3, day: 30 });
  });

  it('keeps both readings of a compact symbol that fits NSE (YY MMM) and Angel One (DD MMM YY)', () => {
    expect(parseTradingSymbol('NIFTY29DEC2626000CE')).toEqual({
      underlying: 'NIFTY', type: 'CE', strike: 2626000, year: 2029, month: 12,
      alt: { underlying: 'NIFTY', type: 'CE', strike: 26000, year: 2026, month: 12, day: 29 },
    });
    // Real Kite symbols that also fit the Angel layout: the NSE reading stays first.
    expect(parseTradingSymbol('NIFTY26DEC27500CE')).toMatchObject({ strike: 27500, year: 2026, month: 12, alt: { strike: 500, year: 2027, day: 26 } });
    expect(parseTradingSymbol('NIFTY28DEC27500CE')).toMatchObject({ strike: 27500, year: 2028, month: 12 });
    // Only one reading possible.
    expect(parseTradingSymbol('BANKNIFTY29DEC26FUT')).toEqual({ underlying: 'BANKNIFTY', type: 'FUT', strike: 0, year: 2026, month: 12, day: 29 });
    expect(parseTradingSymbol('NIFTY22DEC2626000CE')).toEqual({ underlying: 'NIFTY', type: 'CE', strike: 26000, year: 2026, month: 12, day: 22 });
    expect(parseTradingSymbol('NIFTY26D2226000CE')).toEqual({ underlying: 'NIFTY', type: 'CE', strike: 26000, year: 2026, month: 12, day: 22 });
    expect(parseTradingSymbol('NIFTY2710526000PE')).toEqual({ underlying: 'NIFTY', type: 'PE', strike: 26000, year: 2027, month: 1, day: 5 });
    expect(parseTradingSymbol('NIFTY26DEC26000CE')).toEqual({ underlying: 'NIFTY', type: 'CE', strike: 26000, year: 2026, month: 12 });
  });

  it('reads an Angel One row: avgnetprice, netqty, and expirydate settles the symbol', () => {
    const angel = JSON.stringify({ status: true, data: [{
      exchange: 'NFO', tradingsymbol: 'NIFTY29DEC2626000CE', symbolname: 'NIFTY', instrumenttype: 'OPTIDX', strikeprice: '26000',
      optiontype: 'CE', expirydate: '29DEC2026', lotsize: '65', netqty: '-65', avgnetprice: '200.50', netprice: '200.50',
    }] });
    const { positions, skipped } = parseBrokerPositions(angel);
    expect(skipped).toEqual([]);
    expect(positions).toEqual([{ underlying: 'NIFTY', type: 'CE', strike: 26000, year: 2026, month: 12, day: 29, quantity: -65, averagePrice: 200.5, source: 'NIFTY29DEC2626000CE' }]);
  });

  it('picks the right reading when the Angel day equals the year digits', () => {
    const base = { tradingsymbol: 'NIFTY27APR2726000CE', expirydate: '27APR2027', netqty: '65', avgnetprice: '200' };
    // Row strike given: settled in the parser.
    expect(parseBrokerPositions(JSON.stringify([{ ...base, strikeprice: '26000' }])).positions[0]).toEqual(
      { underlying: 'NIFTY', type: 'CE', strike: 26000, year: 2027, month: 4, day: 27, quantity: 65, averagePrice: 200, source: 'NIFTY27APR2726000CE' });
    // No usable strike: both readings kept, each with the row's date, for the chain to decide.
    expect(parseBrokerPositions(JSON.stringify([base])).positions[0]).toMatchObject({ strike: 2726000, day: 27, alt: { strike: 26000, year: 2027, month: 4, day: 27 } });
    // A Kite-style row with an expiry field keeps the NSE reading.
    expect(parseBrokerPositions(JSON.stringify([{ tradingsymbol: 'NIFTY26DEC27500CE', expiry: '2026-12-29', quantity: 65, average_price: 90 }])).positions[0])
      .toEqual({ underlying: 'NIFTY', type: 'CE', strike: 27500, year: 2026, month: 12, day: 29, quantity: 65, averagePrice: 90, source: 'NIFTY26DEC27500CE' });
  });

  it("lets a Dhan row's drvExpiryDate set the contract for a month-only symbol", () => {
    const row = (drvExpiryDate: string) => JSON.stringify([{ tradingSymbol: 'NIFTY-Dec2026-26000-CE', netQty: 65, costPrice: 150, drvExpiryDate, drvOptionType: 'CALL', drvStrikePrice: 26000 }]);
    expect(parseBrokerPositions(row('2026-12-22')).positions[0]).toMatchObject({ year: 2026, month: 12, day: 22, strike: 26000 });
    const clash = parseBrokerPositions(row('2027-01-05'));
    expect(clash.positions).toEqual([]);
    expect(clash.skipped[0]!.reason).toMatch(/DEC 2026 but the row's expiry field says 5 JAN 2027/);
    const placeholder = parseBrokerPositions(row('0001-01-01'));
    expect(placeholder.positions[0]!.day).toBeUndefined();
    expect(placeholder.notes[0]).toMatch(/read as the monthly contract/);
  });

  it('counts the net row once when a flat list also holds its day row', () => {
    const r = (view: string, product = 'NRML') => ({ view, tradingsymbol: 'NIFTY26DEC26000CE', exchange: 'NFO', product, quantity: 65, average_price: 200 });
    const both = parseBrokerPositions(JSON.stringify({ data: [r('net'), r('day')], pagination: { total: 2 } }));
    expect(both.positions).toHaveLength(1);
    expect(both.notes[0]).toMatch(/Ignored 1 day-view row/);
    // Same contract under two products is two real positions.
    expect(parseBrokerPositions(JSON.stringify([r('net', 'MIS'), r('net', 'NRML')])).positions).toHaveLength(2);
    // A list with only day rows is all there is to read.
    const dayOnly = parseBrokerPositions(JSON.stringify([r('day')]));
    expect(dayOnly.positions).toHaveLength(1);
    expect(dayOnly.notes).toEqual([]);
  });

  it('skips BSE and MCX rows by their exchange field', () => {
    const { positions, skipped } = parseBrokerPositions(JSON.stringify([
      { tradingsymbol: 'SENSEX26DEC85000CE', exchange: 'BFO', quantity: 20, average_price: 400 },
      { tradingSymbol: 'CRUDEOIL-Dec2026-FUT', exchangeSegment: 'MCX_COMM', netQty: 100, costPrice: 5200 },
      { tradingsymbol: 'NIFTY26DEC26000CE', exchange: 'NFO', quantity: 65, average_price: 200 },
    ]));
    expect(positions).toHaveLength(1);
    expect(skipped.map((x) => x.reason)).toEqual([expect.stringContaining('BFO'), expect.stringContaining('MCX_COMM')]);
  });
});

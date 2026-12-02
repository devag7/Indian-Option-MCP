import { describe, it, expect } from 'vitest';
import { formatOI, nearestStrike } from '../utils/format.js';

describe('formatOI', () => {
  it('abbreviates negative changes like positive ones', () => {
    expect(formatOI(5_997_160)).toBe('59.97 L');
    expect(formatOI(-5_997_160)).toBe('-59.97 L');
    expect(formatOI(-174_330)).toBe('-1.74 L');
    expect(formatOI(-2_405)).toBe('-2.4 K');
    expect(formatOI(-48)).toBe('-48');
  });
});

describe('nearestStrike', () => {
  it('marks exactly one strike for stocks with 10-point strikes', () => {
    // RELIANCE, spot 1383.40: a fixed 50-point band used to mark 1360-1400.
    expect(nearestStrike([1340, 1350, 1360, 1370, 1380, 1390, 1400, 1410], 1383.4)).toBe(1380);
  });
  it('handles index strikes and empty input', () => {
    expect(nearestStrike([25550, 25600, 25650], 25606.95)).toBe(25600);
    expect(nearestStrike([], 100)).toBeUndefined();
  });
});

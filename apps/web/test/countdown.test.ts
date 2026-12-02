import { describe, expect, it } from 'vitest';
import { formatRemaining } from '../src/useCountdown';

describe('formatRemaining', () => {
  it.each([
    [300_400, '5:00'],
    [61_000, '1:01'],
    [999, '0:00'],
    [0, '0:00'],
    [-5000, '0:00'],
  ])('formats %d ms as %s', (ms, text) => {
    expect(formatRemaining(ms)).toBe(text);
  });
});

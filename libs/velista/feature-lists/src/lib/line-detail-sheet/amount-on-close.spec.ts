import type { Line } from '@portfolio/velista/models';
import { amountOnClose, type AmountOnCloseInput } from './amount-on-close';

const LINE = { id: 'ln-1', quantity: 2 } as Line;

const input = (
  overrides: Partial<AmountOnCloseInput> = {}
): AmountOnCloseInput => ({
  line: LINE,
  scope: 'full',
  busy: false,
  leaving: false,
  bought: false,
  amount: 2,
  shown: 2,
  typed: undefined,
  ...overrides,
});

describe('amountOnClose (velista 0219)', () => {
  it('answers a changed amount', () => {
    expect(amountOnClose(input({ amount: 5 }))).toBe(5);
    expect(amountOnClose(input({ amount: 0 }))).toBe(0);
  });

  it('answers null for an amount the reader did not move, though the line moved', () => {
    expect(amountOnClose(input({ line: { ...LINE, quantity: 0 } }))).toBeNull();
    expect(amountOnClose(input({ shown: null, amount: 5 }))).toBeNull();
    expect(
      amountOnClose(input({ line: { ...LINE, quantity: 0 }, amount: 5 }))
    ).toBe(5);
  });

  it("answers null for the line's own amount", () => {
    expect(amountOnClose(input())).toBeNull();
  });

  it('prefers typed text that parses, and ignores text that does not', () => {
    expect(amountOnClose(input({ typed: 7 }))).toBe(7);
    expect(amountOnClose(input({ amount: 5, typed: 2 }))).toBeNull();
    expect(amountOnClose(input({ amount: 5, typed: null }))).toBe(5);
    expect(amountOnClose(input({ typed: null }))).toBeNull();
  });

  it.each<[string, Partial<AmountOnCloseInput>]>([
    ['the line is gone', { line: undefined }],
    ['the scope is content', { scope: 'content' }],
    ['there is no scope', { scope: null }],
    ['a write is out', { busy: true }],
    ['the sheet follows a merge', { leaving: true }],
    ['a purchase was recorded', { bought: true }],
  ])('answers null when %s', (_why, overrides) => {
    expect(amountOnClose(input({ amount: 5, ...overrides }))).toBeNull();
  });
});

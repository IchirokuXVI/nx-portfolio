import { LINE_QUANTITY_MAX } from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';
import {
  applyPieceEstimate,
  pieceEstimateOf,
  validatePieceEstimate,
} from './piece-estimate';

describe('pieceEstimateOf (plan 0299, section 1)', () => {
  it('reads the two columns as one value', () => {
    expect(
      pieceEstimateOf({ pieceEstimate: 125, pieceEstimateUnit: 'GRAM' })
    ).toEqual({ amount: 125, unit: 'GRAM' });
  });

  it('is null for a line that says nothing', () => {
    expect(
      pieceEstimateOf({ pieceEstimate: null, pieceEstimateUnit: null })
    ).toBeNull();
    expect(pieceEstimateOf({})).toBeNull();
  });
});

describe('validatePieceEstimate (plan 0299, section 3.2)', () => {
  it.each([1, LINE_QUANTITY_MAX])('takes %s', (amount) => {
    expect(validatePieceEstimate({ amount, unit: 'GRAM' })).toEqual({
      amount,
      unit: 'GRAM',
    });
  });

  it.each([
    { amount: 0, unit: 'GRAM' },
    { amount: -5, unit: 'GRAM' },
    { amount: 1.5, unit: 'GRAM' },
    { amount: LINE_QUANTITY_MAX + 1, unit: 'GRAM' },
    { amount: 2, unit: 'UNIT' },
    { amount: 2 },
  ])('refuses %j', (estimate) => {
    expect(() => validatePieceEstimate(estimate as never)).toThrow(
      ValidationException
    );
  });
});

describe('applyPieceEstimate', () => {
  it('sets, clears with null, and leaves alone with undefined', () => {
    const line: Parameters<typeof applyPieceEstimate>[0] = {
      pieceEstimate: null,
      pieceEstimateUnit: null,
    };
    applyPieceEstimate(line, { amount: 250, unit: 'MILLILITER' });
    expect(line).toEqual({
      pieceEstimate: 250,
      pieceEstimateUnit: 'MILLILITER',
    });
    applyPieceEstimate(line, undefined);
    expect(line.pieceEstimate).toBe(250);
    applyPieceEstimate(line, null);
    expect(line).toEqual({ pieceEstimate: null, pieceEstimateUnit: null });
  });
});

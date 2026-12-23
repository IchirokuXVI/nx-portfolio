// The normative table of plan 0299 section 5.1. Velista reads the same function
// through the `line-units` entry, so there is no second copy of it.
import { UnitOfMeasure } from '../enums/catalog.enums';
import { LINE_QUANTITY_MAX } from '../messages/list.messages';
import type { PieceEstimate } from './line-amount';
import { convertLineQuantity } from './line-convert';
import type { ProductSizing } from './line-unit';

const sized = (
  defaultUnit: UnitOfMeasure,
  unitSize: number | null = null,
  approxWeight: number | null = null
): ProductSizing => ({ defaultUnit, unitSize, approxWeight });

const RICE_500_G = sized(UnitOfMeasure.GRAM, 500);
const OIL_LEGACY_1_5_L = sized(UnitOfMeasure.LITER, 1.5);
const MELON_PIECE = sized(UnitOfMeasure.UNIT, null, 1800);
const BANANA_BUNCH = sized(UnitOfMeasure.KILOGRAM, null, 700);
const LOOSE_ONIONS = sized(UnitOfMeasure.KILOGRAM);
const LOOSE_OLIVE_OIL = sized(UnitOfMeasure.LITER);
const EGGS_6 = sized(UnitOfMeasure.UNIT, 6);

const grams = (amount: number): PieceEstimate => ({ amount, unit: 'GRAM' });
const millis = (amount: number): PieceEstimate => ({
  amount,
  unit: 'MILLILITER',
});

describe('convertLineQuantity, the table of plan 0299 section 5.1', () => {
  it.each(['UNIT', 'GRAM', 'MILLILITER'] as const)(
    'the same unit, %s: the quantity, exact',
    (unit) => {
      expect(convertLineQuantity(7, unit, unit, LOOSE_ONIONS, null)).toEqual({
        quantity: 7,
        estimated: false,
      });
    }
  );

  it('UNIT to a weight or a volume, a pack with a stated size: q × w, exact', () => {
    expect(convertLineQuantity(2, 'UNIT', 'GRAM', RICE_500_G, null)).toEqual({
      quantity: 1000,
      estimated: false,
    });
    expect(
      convertLineQuantity(3, 'UNIT', 'MILLILITER', OIL_LEGACY_1_5_L, null)
    ).toEqual({ quantity: 4500, estimated: false });
  });

  it('UNIT to a weight, by a weight that is approximate: q × w, estimated', () => {
    expect(convertLineQuantity(2, 'UNIT', 'GRAM', BANANA_BUNCH, null)).toEqual({
      quantity: 1400,
      estimated: true,
    });
    expect(convertLineQuantity(1, 'UNIT', 'GRAM', MELON_PIECE, null)).toEqual({
      quantity: 1800,
      estimated: true,
    });
  });

  it('a weight or a volume to UNIT: ⌈q / w⌉, estimated', () => {
    expect(convertLineQuantity(750, 'GRAM', 'UNIT', RICE_500_G, null)).toEqual({
      quantity: 2,
      estimated: true,
    });
    expect(convertLineQuantity(1000, 'GRAM', 'UNIT', RICE_500_G, null)).toEqual(
      { quantity: 2, estimated: true }
    );
    expect(
      convertLineQuantity(701, 'GRAM', 'UNIT', BANANA_BUNCH, null)
    ).toEqual({ quantity: 2, estimated: true });
    expect(
      convertLineQuantity(1500, 'MILLILITER', 'UNIT', OIL_LEGACY_1_5_L, null)
    ).toEqual({ quantity: 1, estimated: true });
  });

  it('a product sold by the kilo converts only with an estimate in grams', () => {
    expect(
      convertLineQuantity(500, 'GRAM', 'UNIT', LOOSE_ONIONS, grams(125))
    ).toEqual({ quantity: 4, estimated: true });
    expect(
      convertLineQuantity(3, 'UNIT', 'GRAM', LOOSE_ONIONS, grams(125))
    ).toEqual({ quantity: 375, estimated: true });
    expect(
      convertLineQuantity(500, 'GRAM', 'UNIT', LOOSE_ONIONS, null)
    ).toBeNull();
    expect(
      convertLineQuantity(500, 'GRAM', 'UNIT', LOOSE_ONIONS, millis(125))
    ).toBeNull();
  });

  it('a product sold by the litre converts with an estimate in millilitres', () => {
    expect(
      convertLineQuantity(2, 'UNIT', 'MILLILITER', LOOSE_OLIVE_OIL, millis(250))
    ).toEqual({ quantity: 500, estimated: true });
  });

  it('a pack that states no weight converts with the estimate', () => {
    expect(convertLineQuantity(2, 'UNIT', 'GRAM', EGGS_6, grams(330))).toEqual({
      quantity: 660,
      estimated: true,
    });
    expect(convertLineQuantity(2, 'UNIT', 'GRAM', EGGS_6, null)).toBeNull();
  });

  it('the catalog wins over the estimate (F4)', () => {
    expect(
      convertLineQuantity(2, 'UNIT', 'GRAM', RICE_500_G, grams(90))
    ).toEqual({ quantity: 1000, estimated: false });
    expect(
      convertLineQuantity(1400, 'GRAM', 'UNIT', BANANA_BUNCH, grams(90))
    ).toEqual({ quantity: 2, estimated: true });
  });

  it('grams and millilitres never convert', () => {
    expect(
      convertLineQuantity(500, 'GRAM', 'MILLILITER', RICE_500_G, grams(1))
    ).toBeNull();
    expect(
      convertLineQuantity(500, 'MILLILITER', 'GRAM', RICE_500_G, millis(1))
    ).toBeNull();
  });

  it('caps the result at what a line can hold', () => {
    expect(
      convertLineQuantity(99999, 'UNIT', 'GRAM', RICE_500_G, null)?.quantity
    ).toBe(LINE_QUANTITY_MAX);
  });

  it('zero is zero, and no quantity is null', () => {
    expect(
      convertLineQuantity(0, 'GRAM', 'UNIT', RICE_500_G, null)?.quantity
    ).toBe(0);
    expect(
      convertLineQuantity(-1, 'GRAM', 'UNIT', RICE_500_G, null)
    ).toBeNull();
    expect(
      convertLineQuantity(Number.NaN, 'GRAM', 'UNIT', RICE_500_G, null)
    ).toBeNull();
  });
});

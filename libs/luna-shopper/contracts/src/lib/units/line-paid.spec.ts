// The table of what a settle records as paid: plan 0259 section 2.1, and the
// rows plan 0299 section 4 added to it or changed in it.
import { UnitOfMeasure } from '../enums/catalog.enums';
import type { PieceEstimate } from './line-amount';
import { linePaidOf, type PaidOne } from './line-paid';
import type { LineUnit, ProductSizing } from './line-unit';

const sized = (
  defaultUnit: UnitOfMeasure,
  unitSize: number | null = null,
  approxWeight: number | null = null
): ProductSizing => ({ defaultUnit, unitSize, approxWeight });

const BY_THE_KILO = sized(UnitOfMeasure.KILOGRAM);
const BY_THE_LITRE = sized(UnitOfMeasure.LITER);
const KILO_PIECE = sized(UnitOfMeasure.KILOGRAM, null, 700);
const RICE_750_G = sized(UnitOfMeasure.GRAM, 750);
const MILK_1000_ML = sized(UnitOfMeasure.MILLILITER, 1000);
const OIL_1_5_L = sized(UnitOfMeasure.LITER, 1.5);
const MELON_PIECE = sized(UnitOfMeasure.UNIT, null, 1800);
const EGGS_6 = sized(UnitOfMeasure.UNIT, 6);
const SPONGE = sized(UnitOfMeasure.UNIT);

const priced = (price: number | null, piecePrice: number | null = null) => ({
  price,
  piecePrice,
});
const grams = (amount: number): PieceEstimate => ({ amount, unit: 'GRAM' });
const millilitres = (amount: number): PieceEstimate => ({
  amount,
  unit: 'MILLILITER',
});
const paid = (
  price: number,
  paidFor: number,
  whole: boolean,
  estimated: boolean
): PaidOne => ({ price, paidFor, whole, estimated });

type Row = [
  what: string,
  product: ProductSizing,
  offer: ReturnType<typeof priced>,
  unit: LineUnit,
  expected: PaidOne | null,
];

describe('linePaidOf: what the catalog alone gives (plan 0259, section 2.1)', () => {
  it.each<Row>([
    [
      'a count of kilo pieces: the piece price',
      KILO_PIECE,
      priced(1.99, 1.39),
      'UNIT',
      paid(1.39, 1, false, true),
    ],
    [
      'a count of kilo pieces with no piece price: nothing, never the kilo',
      KILO_PIECE,
      priced(1.99),
      'UNIT',
      null,
    ],
    [
      'a count of sized packs',
      RICE_750_G,
      priced(1.39),
      'UNIT',
      paid(1.39, 1, false, false),
    ],
    [
      'a count of packs with no size',
      SPONGE,
      priced(0.8),
      'UNIT',
      paid(0.8, 1, false, false),
    ],
    [
      'a count of pieces priced as one',
      MELON_PIECE,
      priced(3.5),
      'UNIT',
      paid(3.5, 1, false, false),
    ],
    [
      'grams of kilo pieces: whole pieces',
      KILO_PIECE,
      priced(1.99, 1.39),
      'GRAM',
      paid(1.39, 700, true, true),
    ],
    [
      'grams of kilo pieces with no piece price: loose, by the kilo',
      KILO_PIECE,
      priced(1.99),
      'GRAM',
      paid(1.99, 1000, false, true),
    ],
    [
      'grams of a product by the kilo',
      BY_THE_KILO,
      priced(9.95),
      'GRAM',
      paid(9.95, 1000, false, true),
    ],
    [
      'millilitres of a product by the litre',
      BY_THE_LITRE,
      priced(4.2),
      'MILLILITER',
      paid(4.2, 1000, false, true),
    ],
    [
      'grams of sized packs: whole packs, exact',
      RICE_750_G,
      priced(1.39),
      'GRAM',
      paid(1.39, 750, true, false),
    ],
    [
      'millilitres of sized packs: whole packs, exact',
      MILK_1000_ML,
      priced(0.95),
      'MILLILITER',
      paid(0.95, 1000, true, false),
    ],
    [
      'millilitres of a pack whose size is in litres',
      OIL_1_5_L,
      priced(8.7),
      'MILLILITER',
      paid(8.7, 1500, true, false),
    ],
    [
      'grams of pieces priced as one: whole pieces, estimated',
      MELON_PIECE,
      priced(3.5),
      'GRAM',
      paid(3.5, 1800, true, true),
    ],
    [
      'millilitres of kilo pieces',
      KILO_PIECE,
      priced(1.99, 1.39),
      'MILLILITER',
      null,
    ],
    ['millilitres by the kilo', BY_THE_KILO, priced(9.95), 'MILLILITER', null],
    ['grams by the litre', BY_THE_LITRE, priced(4.2), 'GRAM', null],
    [
      'millilitres of a pack in grams',
      RICE_750_G,
      priced(1.39),
      'MILLILITER',
      null,
    ],
    [
      'grams of a pack in millilitres',
      MILK_1000_ML,
      priced(0.95),
      'GRAM',
      null,
    ],
    ['an offer with no price', RICE_750_G, priced(null), 'UNIT', null],
  ])('%s', (_what, product, offer, unit, expected) => {
    expect(linePaidOf(product, offer, unit)).toEqual(expected);
  });

  it('records nothing with no offer', () => {
    expect(linePaidOf(RICE_750_G, null, 'UNIT')).toBeNull();
    expect(linePaidOf(RICE_750_G, undefined, 'UNIT')).toBeNull();
  });

  it('reads the catalog’s own size or weight before the estimate (plan 0299 F4)', () => {
    expect(linePaidOf(RICE_750_G, priced(1.39), 'GRAM', grams(500))).toEqual(
      paid(1.39, 750, true, false)
    );
    expect(
      linePaidOf(KILO_PIECE, priced(1.99, 1.39), 'GRAM', grams(500))
    ).toEqual(paid(1.39, 700, true, true));
    expect(linePaidOf(KILO_PIECE, priced(1.99), 'UNIT', grams(500))).toBeNull();
  });
});

describe('linePaidOf: what the line says one piece is (plan 0299, section 4)', () => {
  type EstimatedRow = [...Row, estimate: PieceEstimate | null];

  it.each<EstimatedRow>([
    // Row 1: a count by the kilo or the litre, estimated in its unit.
    [
      'one piece of 125 g at 9,95 € the kilo is 124 cents',
      BY_THE_KILO,
      priced(9.95),
      'UNIT',
      paid(1.24, 1, false, true),
      grams(125),
    ],
    [
      'one glass of 250 ml at 4,20 € the litre',
      BY_THE_LITRE,
      priced(4.2),
      'UNIT',
      paid(1.05, 1, false, true),
      millilitres(250),
    ],
    // Row 2: the same with no estimate, or one in the other unit.
    [
      'a count by the kilo, none',
      BY_THE_KILO,
      priced(9.95),
      'UNIT',
      null,
      null,
    ],
    [
      'a count by the kilo, in millilitres',
      BY_THE_KILO,
      priced(9.95),
      'UNIT',
      null,
      millilitres(125),
    ],
    [
      'a count by the litre, none',
      BY_THE_LITRE,
      priced(4.2),
      'UNIT',
      null,
      null,
    ],
    [
      'a count by the litre, in grams',
      BY_THE_LITRE,
      priced(4.2),
      'UNIT',
      null,
      grams(250),
    ],
    // Row 3: a weight or a volume of a pack with no bridge, in the line's unit.
    [
      'grams of a counted pack of 400 g',
      EGGS_6,
      priced(2.1),
      'GRAM',
      paid(2.1, 400, true, true),
      grams(400),
    ],
    [
      'millilitres of a pack with no size, of 330 ml',
      SPONGE,
      priced(0.8),
      'MILLILITER',
      paid(0.8, 330, true, true),
      millilitres(330),
    ],
    // Row 4: the same with no estimate, or one in the other unit.
    ['grams of a counted pack, none', EGGS_6, priced(2.1), 'GRAM', null, null],
    [
      'grams of a counted pack, in millilitres',
      EGGS_6,
      priced(2.1),
      'GRAM',
      null,
      millilitres(400),
    ],
    [
      'millilitres of a pack with no size, in grams',
      SPONGE,
      priced(0.8),
      'MILLILITER',
      null,
      grams(330),
    ],
    [
      'an estimate beside an offer with no price',
      BY_THE_KILO,
      priced(null),
      'UNIT',
      null,
      grams(125),
    ],
  ])('%s', (_what, product, offer, unit, expected, estimate) => {
    expect(linePaidOf(product, offer, unit, estimate)).toEqual(expected);
  });
});

describe('linePaidOf: a size that is missing or zero is no size', () => {
  it.each<Row>([
    ['a pack with no size', SPONGE, priced(0.8), 'GRAM', null],
    ['a pack of 0 g', sized(UnitOfMeasure.GRAM, 0), priced(1.39), 'GRAM', null],
    [
      'a pack of 0 ml',
      sized(UnitOfMeasure.MILLILITER, 0),
      priced(0.95),
      'MILLILITER',
      null,
    ],
    [
      'a piece priced as one that weighs 0 g',
      sized(UnitOfMeasure.UNIT, null, 0),
      priced(3.5),
      'GRAM',
      null,
    ],
    [
      'a count of kilo pieces that weigh 0 g',
      sized(UnitOfMeasure.KILOGRAM, null, 0),
      priced(1.99, 1.39),
      'UNIT',
      null,
    ],
  ])('%s', (_what, product, offer, unit, expected) => {
    expect(linePaidOf(product, offer, unit)).toEqual(expected);
  });
});

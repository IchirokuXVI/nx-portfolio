import {
  SettlementOutcome,
  UnitOfMeasure,
} from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';
import {
  buyInUnit,
  buyOnLine,
  estimatedFor,
  itemSnapshotColumn,
  paidColumns,
  paidColumnsByLine,
  paidColumnsFor,
} from './settlement-paid';

/**
 * The chain a settle records beside its shop (plan 0163, section 5).
 *
 * The chain travels with the shop and never without it, and a settle made in
 * "any shop" mode records neither. `ck_line_settlements_location_scope` holds
 * the same rule in the database; this is the refusal a caller meets first.
 */

const SCOPE = 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73';
const SHOP = '9a1d73b4-e2c6-4a81-b37d-95f80b2c6e4f';
const CHAIN = '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13';

const paid = {
  priceScopeId: SCOPE,
  supermarketLocationId: SHOP,
  supermarketId: CHAIN,
  pricePaidCents: 129,
  paidFor: 1,
  pricePaidCurrency: 'EUR',
};

describe('paidColumns: the shop and its chain (plan 0163)', () => {
  it('writes the shop and its chain together', () => {
    expect(paidColumns(paid, SettlementOutcome.BOUGHT, 'UNIT')).toEqual({
      priceScopeId: SCOPE,
      supermarketLocationId: SHOP,
      supermarketId: CHAIN,
      pricePaidCents: 129,
      paidFor: 1,
      pricePaidCurrency: 'EUR',
      estimated: false,
    });
  });

  it('keeps the shop and its chain on a close, which drops the price', () => {
    expect(
      paidColumns(paid, SettlementOutcome.NOT_AVAILABLE, 'UNIT')
    ).toMatchObject({
      supermarketLocationId: SHOP,
      supermarketId: CHAIN,
      pricePaidCents: null,
    });
  });

  it('writes neither in any shop mode, and keeps the scope', () => {
    expect(
      paidColumns(
        { ...paid, supermarketLocationId: null, supermarketId: null },
        SettlementOutcome.BOUGHT,
        'UNIT'
      )
    ).toMatchObject({
      priceScopeId: SCOPE,
      supermarketLocationId: null,
      supermarketId: null,
    });
  });

  it('reads an absent chain as none, for a message from an older gateway', () => {
    const { supermarketId: _dropped, ...older } = paid;

    expect(
      paidColumns(older, SettlementOutcome.BOUGHT, 'UNIT').supermarketId
    ).toBe(null);
  });

  it('refuses a chain with no shop', () => {
    expect(() =>
      paidColumns(
        { ...paid, supermarketLocationId: null },
        SettlementOutcome.BOUGHT,
        'UNIT'
      )
    ).toThrow(ValidationException);
  });

  it('refuses a chain that is not an id', () => {
    expect(() =>
      paidColumns(
        { ...paid, supermarketId: 'mercadona' },
        SettlementOutcome.BOUGHT,
        'UNIT'
      )
    ).toThrow(ValidationException);
  });

  it('writes all five as null when nothing was paid', () => {
    expect(paidColumns(undefined, SettlementOutcome.BOUGHT, 'UNIT')).toEqual({
      priceScopeId: null,
      supermarketLocationId: null,
      supermarketId: null,
      pricePaidCents: null,
      // The unit's default, with no price (plan 0259).
      paidFor: 1,
      pricePaidCurrency: null,
      // No price, so nothing to estimate (plan 0246 M7).
      estimated: false,
    });
  });
});

describe('paidColumns: the estimate flag (plan 0246 M7)', () => {
  const paid = {
    priceScopeId: SCOPE,
    supermarketLocationId: null,
    pricePaidCents: 995,
    paidFor: 1000,
    pricePaidCurrency: 'EUR',
  };

  it('keeps the flag beside a price', () => {
    expect(
      paidColumns(
        { ...paid, estimated: true },
        SettlementOutcome.BOUGHT,
        'UNIT'
      )
    ).toMatchObject({ pricePaidCents: 995, estimated: true });
  });

  it('reads an absent flag as exact', () => {
    expect(paidColumns(paid, SettlementOutcome.BOUGHT, 'UNIT').estimated).toBe(
      false
    );
  });

  it('drops the flag with the price on NOT_AVAILABLE, and when no price was known', () => {
    expect(
      paidColumns(
        { ...paid, estimated: true },
        SettlementOutcome.NOT_AVAILABLE,
        'UNIT'
      ).estimated
    ).toBe(false);
    expect(
      paidColumns(
        {
          ...paid,
          pricePaidCents: null,
          pricePaidCurrency: null,
          estimated: true,
        },
        SettlementOutcome.BOUGHT,
        'UNIT'
      ).estimated
    ).toBe(false);
  });

  it('refuses a flag that is not a boolean', () => {
    expect(() =>
      paidColumns(
        { ...paid, estimated: 'yes' as never },
        SettlementOutcome.BOUGHT,
        'UNIT'
      )
    ).toThrow(ValidationException);
  });
});

describe('paidColumns: what one price buys (plan 0259, section 3.1)', () => {
  const pack = {
    priceScopeId: SCOPE,
    supermarketLocationId: null,
    pricePaidCents: 139,
    paidFor: 750,
    pricePaidCurrency: 'EUR',
  };

  it('writes paidFor beside a price', () => {
    expect(paidColumns(pack, SettlementOutcome.BOUGHT, 'GRAM')).toMatchObject({
      pricePaidCents: 139,
      paidFor: 750,
      estimated: false,
    });
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ['zero', 0],
    ['negative', -750],
    ['a fraction', 750.5],
  ])('refuses a price whose paidFor is %s', (_name, paidFor) => {
    expect(() =>
      paidColumns(
        { ...pack, paidFor: paidFor as never },
        SettlementOutcome.BOUGHT,
        'GRAM'
      )
    ).toThrow(ValidationException);
  });

  it.each([
    ['UNIT' as const, 1],
    ['GRAM' as const, 1000],
    ['MILLILITER' as const, 1000],
  ])('writes the default of %s with no price', (unit, expected) => {
    expect(paidColumns(undefined, SettlementOutcome.BOUGHT, unit).paidFor).toBe(
      expected
    );
    expect(
      paidColumns(
        { ...pack, pricePaidCents: null, pricePaidCurrency: null },
        SettlementOutcome.BOUGHT,
        unit
      ).paidFor
    ).toBe(expected);
  });

  it('drops paidFor to the default with the price on a close', () => {
    expect(
      paidColumns(pack, SettlementOutcome.NOT_AVAILABLE, 'GRAM')
    ).toMatchObject({ pricePaidCents: null, paidFor: 1000 });
  });
});

describe('estimatedFor: the second half of M3 (plan 0259)', () => {
  const at = (paidFor: number, estimated = false) => ({
    pricePaidCents: 139,
    paidFor,
    estimated,
  });

  it('is exact for whole packs', () => {
    expect(estimatedFor(at(750), 1500)).toBe(false);
    expect(estimatedFor(at(500), 1000)).toBe(false);
  });

  it('is an estimate for a weighed quantity that is not whole packs', () => {
    expect(estimatedFor(at(750), 1250)).toBe(true);
    expect(estimatedFor(at(750), 800)).toBe(true);
  });

  it('is an estimate when the price of one is, whole or not', () => {
    expect(estimatedFor(at(700, true), 1400)).toBe(true);
    expect(estimatedFor(at(1000, true), 1000)).toBe(true);
  });

  it('never marks a UNIT row by the second half, since paidFor is 1', () => {
    for (const quantity of [1, 2, 3, 7]) {
      expect(estimatedFor(at(1), quantity)).toBe(false);
    }
  });

  it('is never an estimate with no price', () => {
    expect(
      estimatedFor({ pricePaidCents: null, paidFor: 1000, estimated: true }, 7)
    ).toBe(false);
  });

  it('folds into the columns a row writes', () => {
    const columns = paidColumns(
      {
        priceScopeId: SCOPE,
        supermarketLocationId: null,
        pricePaidCents: 139,
        paidFor: 750,
        pricePaidCurrency: 'EUR',
      },
      SettlementOutcome.BOUGHT,
      'GRAM'
    );
    expect(paidColumnsFor(columns, 1500).estimated).toBe(false);
    expect(paidColumnsFor(columns, 1000).estimated).toBe(true);
  });
});

describe('paidColumnsByLine: one price per line of a row (plan 0299 F7)', () => {
  const BOUGHT = SettlementOutcome.BOUGHT;

  it('gives every line the price of the row when none is named apart', () => {
    const paidOn = paidColumnsByLine({ paid }, BOUGHT, 'UNIT');
    expect(paidOn('l-1')).toEqual(paidColumns(paid, BOUGHT, 'UNIT'));
    expect(paidOn('l-2')).toEqual(paidOn('l-1'));
  });

  it('gives each named line its own, and none to one with no price or not named', () => {
    const paidOn = paidColumnsByLine(
      {
        paid,
        paidByLine: [
          { lineId: 'l-1', paid: { ...paid, pricePaidCents: 124 } },
          { lineId: 'l-2', paid: null },
        ],
      },
      BOUGHT,
      'UNIT'
    );
    expect(paidOn('l-1').pricePaidCents).toBe(124);
    expect(paidOn('l-2')).toEqual(paidColumns(undefined, BOUGHT, 'UNIT'));
    expect(paidOn('l-3').pricePaidCents).toBeNull();
  });
});

describe('buyInUnit: a buy on a line that counts in another unit (plan 0299, section 5.2)', () => {
  const RICE = {
    defaultUnit: UnitOfMeasure.GRAM,
    unitSize: 500,
    approxWeight: null,
  };
  const ONIONS = {
    defaultUnit: UnitOfMeasure.KILOGRAM,
    unitSize: null,
    approxWeight: null,
  };
  const priced = (
    pricePaidCents: number | null,
    paidFor: number,
    estimated = false
  ) => ({
    ...paidColumns(paid, SettlementOutcome.BOUGHT, 'UNIT'),
    pricePaidCents,
    paidFor,
    estimated,
  });

  it('two packs at 1,29 on a line of grams are 1000 g at 1,29 for 500', () => {
    expect(
      buyInUnit(
        { quantity: 2, unit: 'UNIT', paid: priced(129, 1) },
        'GRAM',
        RICE,
        null
      )
    ).toMatchObject({
      quantity: 1000,
      paid: { pricePaidCents: 129, paidFor: 500, estimated: false },
    });
  });

  it('500 g at 9,95 the kilo on a line of 125 g pieces are 4 at 1,24', () => {
    expect(
      buyInUnit(
        { quantity: 500, unit: 'GRAM', paid: priced(995, 1000, true) },
        'UNIT',
        ONIONS,
        { amount: 125, unit: 'GRAM' }
      )
    ).toMatchObject({
      quantity: 4,
      paid: { pricePaidCents: 124, paidFor: 1, estimated: true },
    });
  });

  it('500 g at 9,95 the kilo on a line of 300 g pieces are 2 that cost what the till charged', () => {
    // 4,98 in all, and not two whole pieces of 300 g at 2,99.
    expect(
      buyInUnit(
        { quantity: 500, unit: 'GRAM', paid: priced(995, 1000, true) },
        'UNIT',
        ONIONS,
        { amount: 300, unit: 'GRAM' }
      )
    ).toMatchObject({
      quantity: 2,
      paid: { pricePaidCents: 249, paidFor: 1, estimated: true },
    });
  });

  it('whole packs bought by weight keep the price of a pack', () => {
    expect(
      buyInUnit(
        { quantity: 1000, unit: 'GRAM', paid: priced(129, 500) },
        'UNIT',
        RICE,
        null
      )
    ).toMatchObject({
      quantity: 2,
      paid: { pricePaidCents: 129, paidFor: 1 },
    });
  });

  it('keeps no price as no price, and never an estimate of it', () => {
    expect(
      buyInUnit(
        { quantity: 2, unit: 'UNIT', paid: priced(null, 1) },
        'GRAM',
        RICE,
        null
      )?.paid
    ).toMatchObject({ pricePaidCents: null, estimated: false });
  });

  it('is null when nothing converts', () => {
    expect(
      buyInUnit(
        { quantity: 2, unit: 'UNIT', paid: priced(129, 1) },
        'GRAM',
        ONIONS,
        null
      )
    ).toBeNull();
  });
});

describe('buyOnLine: a price the row could not give comes from the line (plan 0299, section 4)', () => {
  const EGGS = {
    defaultUnit: 'UNIT' as never,
    unitSize: 6,
    approxWeight: null,
  };
  const KILO = {
    defaultUnit: 'KILOGRAM' as never,
    unitSize: null,
    approxWeight: null,
  };
  const offer = (price: number | null) => ({
    priceScopeId: SCOPE,
    supermarketLocationId: null,
    supermarketId: null,
    pricePaidCurrency: 'EUR',
    price,
    piecePrice: null,
    sizing: KILO,
  });
  const unpriced = paidColumns(undefined, SettlementOutcome.BOUGHT, 'UNIT');
  const grams = (amount: number) => ({ amount, unit: 'GRAM' as const });

  it.each([
    [
      '2 pieces on a line of grams are priced by the kilo',
      { quantity: 2, unit: 'UNIT' as const },
      { unit: 'GRAM' as const, estimate: grams(125) },
      KILO,
      { quantity: 250, cents: 995, paidFor: 1000, estimated: true },
    ],
    [
      '700 g of a box with no weight are 2 boxes on a line of pieces',
      { quantity: 700, unit: 'GRAM' as const },
      { unit: 'UNIT' as const, estimate: grams(400) },
      EGGS,
      { quantity: 2, cents: 995, paidFor: 1, estimated: true },
    ],
    [
      '2 pieces on a line of pieces read its estimate',
      { quantity: 2, unit: 'UNIT' as const },
      { unit: 'UNIT' as const, estimate: grams(125) },
      KILO,
      { quantity: 2, cents: 124, paidFor: 1, estimated: true },
    ],
    [
      '700 g of a box on a line of grams round up to whole boxes',
      { quantity: 700, unit: 'GRAM' as const },
      { unit: 'GRAM' as const, estimate: grams(400) },
      EGGS,
      { quantity: 800, cents: 995, paidFor: 400, estimated: true },
    ],
  ])('%s', (_what, said, line, product, expected) => {
    const { quantity, cents, ...rest } = expected;
    expect(
      buyOnLine({ ...said, paid: unpriced }, line, product, offer(9.95))
    ).toMatchObject({
      quantity,
      paid: {
        ...rest,
        pricePaidCents: cents,
        pricePaidCurrency: 'EUR',
        priceScopeId: SCOPE,
      },
    });
  });

  it.each([
    ['no offer', undefined, grams(125)],
    ['an offer with no price', offer(null), grams(125)],
    ['a line with no estimate', offer(9.95), null],
  ])('records no price with %s', (_what, sent, estimate) => {
    expect(
      buyOnLine(
        { quantity: 2, unit: 'UNIT', paid: unpriced },
        { unit: 'UNIT', estimate },
        KILO,
        sent
      )
    ).toMatchObject({ quantity: 2, paid: { pricePaidCents: null } });
  });
});

describe('itemSnapshotColumn: what a product was called (plan 0202)', () => {
  const snapshot = {
    name: { en: 'Whole milk', es: 'Leche entera' },
    brand: 'Hacendado',
    unitSize: 1,
    packCount: 6,
    defaultUnit: 'LITER' as never,
    approxWeight: null,
  };

  it('copies the six fields, and nothing else of the product', () => {
    expect(
      itemSnapshotColumn({ ...snapshot, sku: 'smuggled' } as never)
    ).toEqual(snapshot);
  });

  it('copies the name and does not keep the object it was given', () => {
    const copied = itemSnapshotColumn(snapshot);
    expect(copied?.name).toEqual(snapshot.name);
    expect(copied?.name).not.toBe(snapshot.name);
  });

  it('keeps the nulls of a product with no brand and no size', () => {
    const bare = { ...snapshot, brand: null, unitSize: null, packCount: null };
    expect(itemSnapshotColumn(bare)).toEqual(bare);
  });

  it('keeps the weight of a piece (plan 0244, section 4)', () => {
    const piece = {
      ...snapshot,
      unitSize: null,
      packCount: null,
      defaultUnit: 'KILOGRAM' as never,
      approxWeight: 1560,
    };
    expect(itemSnapshotColumn(piece)).toEqual(piece);
  });

  it('stores a null weight when a gateway older than plan 0244 sent none', () => {
    const { approxWeight: _none, ...older } = snapshot;
    expect(itemSnapshotColumn(older)?.approxWeight).toBeNull();
  });

  it('answers null when the gateway sent none', () => {
    expect(itemSnapshotColumn(undefined)).toBeNull();
    expect(itemSnapshotColumn(null)).toBeNull();
  });

  it.each([
    ['a name that is a string', { ...snapshot, name: 'Milk' }],
    ['a name with a value that is not text', { ...snapshot, name: { en: 1 } }],
    ['no name', { ...snapshot, name: null }],
    ['a brand that is a number', { ...snapshot, brand: 7 }],
    ['a size that is text', { ...snapshot, unitSize: '1' }],
    ['a pack count that is not whole', { ...snapshot, packCount: 1.5 }],
    ['no unit', { ...snapshot, defaultUnit: undefined }],
    ['a weight that is text', { ...snapshot, approxWeight: '1560' }],
    ['an array', [snapshot]],
  ])('refuses %s', (_what, malformed) => {
    expect(() => itemSnapshotColumn(malformed as never)).toThrow(
      ValidationException
    );
  });
});

import type { LineAsk, LineMember } from './line-products';
import { pricedBy } from './priced-by';

/** Why a line has no price with a product (velista `0227`, criterion 5). */
describe('pricedBy', () => {
  const member = (
    unit: string | null,
    size: number | null = null,
    approxWeight: number | null = null,
    price: number | null = 9.95,
    piecePrice: number | null = null
  ): LineMember => ({
    product: { unit, size, approxWeight },
    offer: { price, piecePrice },
  });
  const ask = (
    unit: LineAsk['unit'],
    pieceEstimate: LineAsk['pieceEstimate'] = null,
    quantity = 2
  ): LineAsk => ({ quantity, unit, pieceEstimate });

  const HAM = member('KILOGRAM');
  const OIL = member('LITER');
  const EGGS = member('UNIT', 6);

  it('has an amount when the catalog converts, or the line says one piece', () => {
    expect(pricedBy(ask('GRAM', null, 500), HAM)).toBe('amount');
    expect(pricedBy(ask('UNIT'), EGGS)).toBe('amount');
    expect(pricedBy(ask('UNIT', { amount: 125, unit: 'GRAM' }), HAM)).toBe(
      'amount'
    );
    // A line at nothing converts too.
    expect(pricedBy(ask('UNIT', null, 0), EGGS)).toBe('amount');
  });

  it('needs an estimate when the line says nothing, or says it in the other unit', () => {
    expect(pricedBy(ask('UNIT'), HAM)).toBe('needsEstimate');
    expect(pricedBy(ask('UNIT'), OIL)).toBe('needsEstimate');
    expect(pricedBy(ask('GRAM', null, 500), EGGS)).toBe('needsEstimate');
    expect(
      pricedBy(ask('UNIT', { amount: 125, unit: 'MILLILITER' }), HAM)
    ).toBe('needsEstimate');
    expect(
      pricedBy(ask('MILLILITER', { amount: 125, unit: 'GRAM' }, 500), EGGS)
    ).toBe('needsEstimate');
  });

  it('never has one for a weight against a volume', () => {
    expect(pricedBy(ask('GRAM', null, 500), OIL)).toBe('never');
    expect(pricedBy(ask('MILLILITER', null, 500), HAM)).toBe('never');
    expect(pricedBy(ask('GRAM', { amount: 125, unit: 'GRAM' }, 500), OIL)).toBe(
      'never'
    );
  });

  it('never has one for a product with no price', () => {
    expect(pricedBy(ask('UNIT'), member('KILOGRAM', null, null, null))).toBe(
      'never'
    );
    // A kilo piece with a price and no piece price: no estimate helps.
    expect(pricedBy(ask('UNIT'), member('KILOGRAM', null, 700))).toBe('never');
    expect(pricedBy(ask('UNIT'), { ...HAM, offer: null })).toBe('never');
    expect(pricedBy(ask('UNIT'), { ...HAM, product: null })).toBe('never');
  });

  it('needs an estimate while one of several lines says none', () => {
    const row = (
      ...estimates: readonly LineAsk['pieceEstimate'][]
    ): LineAsk => ({
      ...ask('UNIT'),
      lines: estimates.map((pieceEstimate) => ({ quantity: 1, pieceEstimate })),
    });
    const grams = { amount: 125, unit: 'GRAM' } as const;
    expect(pricedBy(row(grams, null), HAM)).toBe('needsEstimate');
    expect(pricedBy(row(grams, grams), HAM)).toBe('amount');
  });
});

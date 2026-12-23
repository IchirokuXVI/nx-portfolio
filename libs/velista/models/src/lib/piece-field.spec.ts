import type { LineAsk, LineMember } from './line-products';
import {
  drawnPieceField,
  estimatedPiecePrice,
  pieceFieldOf,
  pieceQuestionOf,
  pricedByEstimate,
} from './piece-field';

/** What a line asks its shopper about one piece (velista `0227`, section 4). */
describe('what one piece weighs or holds', () => {
  const member = (
    unit: string,
    size: number | null = null,
    price: number | null = 9.95
  ): LineMember => ({
    product: { unit, size, approxWeight: null },
    offer: { price, piecePrice: null },
  });
  const HAM = member('KILOGRAM');
  const OIL = member('LITER');
  const EGGS = member('UNIT', 12, 2.95);
  const grams = (amount: number) => ({ amount, unit: 'GRAM' as const });
  const ask = (
    unit: LineAsk['unit'],
    quantity = 3,
    pieceEstimate: LineAsk['pieceEstimate'] = null
  ): LineAsk => ({ quantity, unit, pieceEstimate });

  describe('pieceQuestionOf', () => {
    it('asks the weight of a piece, the content of a piece, and the weight of a pack', () => {
      expect(pieceQuestionOf(ask('UNIT'), HAM)).toEqual({
        unit: 'GRAM',
        of: 'piece',
      });
      expect(pieceQuestionOf(ask('UNIT'), OIL)).toEqual({
        unit: 'MILLILITER',
        of: 'piece',
      });
      expect(pieceQuestionOf(ask('GRAM', 1500), EGGS)).toEqual({
        unit: 'GRAM',
        of: 'pack',
      });
    });

    it('asks nothing where the line has its amount or no answer would help', () => {
      expect(pieceQuestionOf(ask('UNIT', 3, grams(125)), HAM)).toBeNull();
      expect(pieceQuestionOf(ask('UNIT'), EGGS)).toBeNull();
      expect(pieceQuestionOf(ask('MILLILITER', 500), HAM)).toBeNull();
      expect(
        pieceQuestionOf(ask('UNIT'), member('KILOGRAM', null, null))
      ).toBeNull();
      expect(
        pieceQuestionOf(ask('UNIT'), { product: null, offer: null })
      ).toBeNull();
    });
  });

  describe('estimatedPiecePrice', () => {
    it('is one piece at the estimate, whatever the line counts', () => {
      expect(estimatedPiecePrice(ask('UNIT', 3, grams(125)), HAM)).toBe(124);
      expect(estimatedPiecePrice(ask('UNIT', 0, grams(125)), HAM)).toBe(124);
    });

    it('is null for a pack, for a weight, and with no estimate', () => {
      expect(estimatedPiecePrice(ask('UNIT', 3, grams(125)), EGGS)).toBeNull();
      expect(estimatedPiecePrice(ask('GRAM', 500, grams(125)), HAM)).toBeNull();
      expect(estimatedPiecePrice(ask('UNIT'), HAM)).toBeNull();
    });

    it('averages the lines of a row that say different weights', () => {
      const row: LineAsk = {
        ...ask('UNIT', 2),
        lines: [
          { quantity: 1, pieceEstimate: grams(100) },
          { quantity: 1, pieceEstimate: grams(300) },
        ],
      };

      // 1,00 € and 2,99 €.
      expect(estimatedPiecePrice(row, HAM)).toBe(200);
      expect(pricedByEstimate(row, HAM.product as never)).toBeNull();
    });
  });

  describe('pieceFieldOf', () => {
    const products = new Map([
      ['ham', HAM],
      ['oil', OIL],
      ['eggs', EGGS],
    ]);
    const card = (itemId: string, amount: number | null = null) => ({
      itemId,
      offer: {
        price: products.get(itemId)?.offer?.price ?? null,
        piecePrice: null,
        currency: 'EUR',
      },
      amount:
        amount === null
          ? null
          : { cents: amount, estimated: true, pieces: null },
    });
    const productOf = (id: string) => products.get(id)?.product;

    it('is drawn while a product needs it, at 0, with no price', () => {
      expect(pieceFieldOf(ask('UNIT'), [card('ham')], productOf)).toEqual({
        unit: 'GRAM',
        of: 'piece',
        value: 0,
        amount: null,
        currency: 'EUR',
        noPrice: true,
      });
    });

    it('stays once the line holds one, with what the line then costs', () => {
      expect(
        pieceFieldOf(ask('UNIT', 3, grams(125)), [card('ham', 373)], productOf)
      ).toMatchObject({ value: 125, noPrice: false, amount: { cents: 373 } });
    });

    it('is not drawn on a line that needs none and holds none', () => {
      expect(pieceFieldOf(ask('UNIT'), [card('eggs')], productOf)).toBeNull();
      expect(pieceFieldOf(ask('UNIT'), [], productOf)).toBeNull();
    });

    it('takes grams when one product needs grams and another millilitres', () => {
      expect(
        pieceFieldOf(ask('UNIT'), [card('oil'), card('ham')], productOf)
      ).toMatchObject({ unit: 'GRAM' });
    });

    it('stays, so it can be cleared, on a line no product reads it for', () => {
      expect(
        pieceFieldOf(
          ask('GRAM', 500, grams(125)),
          [card('ham', 498)],
          productOf
        )
      ).toMatchObject({ unit: 'GRAM', value: 125 });
    });

    describe('as its stepper draws it (drawnPieceField)', () => {
      const drawn = (
        unit: LineAsk['unit'],
        held: LineAsk['pieceEstimate'],
        value: number | null
      ) => {
        const fieldOf = (estimate: LineAsk['pieceEstimate']) =>
          pieceFieldOf(ask(unit, 3, estimate), [card('ham')], productOf);
        return drawnPieceField(
          fieldOf(held ?? null),
          held ?? null,
          value,
          fieldOf
        );
      };

      it('keeps an estimate no product reads at 0, with nothing to say', () => {
        expect(drawn('GRAM', grams(125), 0)).toMatchObject({
          unit: 'GRAM',
          value: 0,
          amount: null,
          noPrice: false,
        });
        // The line holds none any more, so the field is gone.
        expect(drawn('GRAM', null, 0)).toBeNull();
      });

      it('moves the number over the stored one, and draws the stored one without', () => {
        expect(drawn('UNIT', null, 125)).toMatchObject({
          unit: 'GRAM',
          value: 125,
          noPrice: false,
        });
        expect(drawn('UNIT', grams(125), null)).toMatchObject({ value: 125 });
      });
    });
  });
});

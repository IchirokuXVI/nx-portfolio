import { toSettlementRow } from './line-detail-view';
import type { LineUnit } from './line-unit';

/**
 * A settled row draws what the till charged (velista `0184`, criterion 3): the
 * spend with no per kilo words, the per kilo price as the reminder under it, and
 * what was bought above the ask.
 */
describe('toSettlementRow, what the till charged (velista 0184)', () => {
  const INPUT = {
    nameOf: () => null,
    callerUserId: 'me',
    locale: 'es',
    formatAmount: (quantity: number, unit: LineUnit): string =>
      unit === 'UNIT'
        ? String(quantity)
        : quantity >= 1000
          ? `${String(quantity / 1000).replace('.', ',')} kg`
          : `${quantity} g`,
  };

  const BASE = {
    id: 'st-1',
    outcome: 'BOUGHT' as const,
    settledByUserId: 'me',
    settledAt: new Date(2026, 11, 2, 10),
    currency: 'EUR',
  };

  /** Intl puts a narrow no-break space before the euro sign; compare words. */
  const plain = (text: string | null): string | null =>
    text === null ? null : text.replace(/\s/gu, ' ');

  it('a 750 g pack: 2,78 € with no mark, 1,85 € / kg under it, 500 g over', () => {
    const row = toSettlementRow(
      {
        ...BASE,
        quantity: 1500,
        unit: 'GRAM',
        estimated: false,
        unitPriceCents: 139,
        paidFor: 750,
        applied: 1000,
      },
      INPUT,
      null
    );

    expect(plain(row.price)).toBe('2,78 €');
    expect(row.estimated).toBe(false);
    expect(plain(row.unitPrice)).toBe('1,85 €');
    expect(row.unitPricePer).toBe('KILOGRAM');
    expect(row.amount).toBe('1,5 kg');
    expect(row.over).toBe(500);
    expect(row.overAmount).toBe('500 g');
  });

  it('a loose product: ≈ 1,49 € and 1,99 € / kg, nothing over', () => {
    const row = toSettlementRow(
      {
        ...BASE,
        quantity: 750,
        unit: 'GRAM',
        estimated: true,
        unitPriceCents: 199,
        paidFor: 1000,
        applied: 750,
      },
      INPUT,
      null
    );

    expect(plain(row.price)).toBe('1,49 €');
    expect(row.estimated).toBe(true);
    expect(plain(row.unitPrice)).toBe('1,99 €');
    expect(row.over).toBe(0);
    expect(row.overAmount).toBeNull();
  });

  it('a count is unchanged: 3 at 1,15 € each is 3,45 €', () => {
    const row = toSettlementRow(
      {
        ...BASE,
        quantity: 3,
        unit: 'UNIT',
        estimated: false,
        unitPriceCents: 115,
        paidFor: 1,
        applied: 3,
      },
      INPUT,
      null
    );

    expect(plain(row.price)).toBe('3,45 €');
    expect(plain(row.unitPrice)).toBe('1,15 €');
    expect(row.unitPricePer).toBeNull();
    expect(row.overAmount).toBeNull();
  });

  it('a count bought above the ask says how many over', () => {
    const row = toSettlementRow(
      { ...BASE, quantity: 4, unit: 'UNIT', applied: 3 },
      INPUT,
      null
    );

    expect(row.over).toBe(1);
    expect(row.overAmount).toBe('1');
  });

  it('a row from before the plan reads as it did: a kilo at its price, all asked', () => {
    // No paidFor and no applied on the wire: 750 g at 1,99 a kilo.
    const row = toSettlementRow(
      {
        ...BASE,
        quantity: 750,
        unit: 'GRAM',
        estimated: true,
        unitPriceCents: 199,
      },
      INPUT,
      null
    );

    expect(plain(row.price)).toBe('1,49 €');
    expect(plain(row.unitPrice)).toBe('1,99 €');
    expect(row.over).toBe(0);
  });

  it('a "found none" has no price and nothing over', () => {
    const row = toSettlementRow(
      {
        ...BASE,
        outcome: 'NOT_AVAILABLE',
        quantity: 0,
        unit: 'GRAM',
        unitPriceCents: null,
        currency: null,
        applied: 0,
      },
      INPUT,
      null
    );

    expect(row.price).toBeNull();
    expect(row.overAmount).toBeNull();
  });
});

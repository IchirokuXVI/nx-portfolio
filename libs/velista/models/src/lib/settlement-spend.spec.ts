import {
  boughtOver,
  defaultPaidFor,
  rowBoughtOver,
  settlementOver,
  settlementPerKilo,
  settlementSpend,
} from './settlement-spend';

/**
 * Backend `0259`, section 1: the five examples on a 1000 g `GRAM` line settled for
 * 1000, as the server writes them, read back by velista (`0184`, criterion 2).
 */
describe('what a settlement cost (backend 0259, section 1)', () => {
  const EXAMPLES = [
    // [product, written quantity, price of one, paidFor, spent, per kilo, over]
    ['loose bananas, 1,99 a kilo', 1000, 199, 1000, 199, 199, 0],
    ['a 750 g pack at 1,39', 1500, 139, 750, 278, 185, 500],
    ['a 500 g pack at 1,39', 1000, 139, 500, 278, 278, 0],
    ['a kilo piece of about 700 g at 1,39', 1400, 139, 700, 278, 199, 400],
    [
      'a piece priced as one, about 1,8 kg, at 2,50',
      1800,
      250,
      1800,
      250,
      139,
      800,
    ],
  ] as const;

  for (const [
    name,
    quantity,
    cents,
    paidFor,
    spent,
    perKilo,
    over,
  ] of EXAMPLES) {
    it(`${name}: spent ${spent}, ${perKilo} a kilo, ${over} g over`, () => {
      expect(settlementSpend(cents, quantity, paidFor)).toBe(spent);
      expect(settlementPerKilo(cents, paidFor)).toBe(perKilo);
      expect(settlementOver(quantity, 1000)).toBe(over);
    });
  }

  it('never prices whole packs with the old rule of a kilo', () => {
    // 139 × 1500 / 1000 is 209: 1,5 kilos at the price of one pack.
    expect(settlementSpend(139, 1500, 750)).not.toBe(209);
  });

  it('rounds half up once, on the product and never on a part', () => {
    // 125 × 3 / 2 = 187.5, up to 188. Rounding the price of a unit first would
    // give 63 × 3 = 189.
    expect(settlementSpend(125, 3, 2)).toBe(188);
    // 0.1 + 0.2 style noise does not tip a figure: 115 × 3 / 1 is 345 exactly.
    expect(settlementSpend(115, 3, 1)).toBe(345);
    // 199 × 750 / 1000 = 149.25, down to 149.
    expect(settlementSpend(199, 750, 1000)).toBe(149);
  });

  it('a count costs its price times how many', () => {
    expect(settlementSpend(115, 3, defaultPaidFor('UNIT'))).toBe(345);
  });

  it("reads the unit's default when the wire names nothing", () => {
    expect(defaultPaidFor('UNIT')).toBe(1);
    expect(defaultPaidFor('GRAM')).toBe(1000);
    expect(defaultPaidFor('MILLILITER')).toBe(1000);
  });

  it('never divides by a paidFor below one', () => {
    expect(settlementSpend(115, 3, 0)).toBe(345);
    expect(settlementPerKilo(139, -1)).toBe(139000);
  });
});

describe('what was bought above the ask (backend 0274)', () => {
  it('a settlement: quantity less applied, never below zero', () => {
    expect(settlementOver(1500, 1000)).toBe(500);
    expect(settlementOver(750, 1000)).toBe(0);
  });

  it('an entry: bought less asked, never below zero', () => {
    expect(boughtOver({ bought: 1500, asked: 1000 })).toBe(500);
    expect(boughtOver({ bought: 0, asked: 1000 })).toBe(0);
  });

  it('a row sums its entries, so a list that still asks cancels nothing', () => {
    expect(
      rowBoughtOver({
        entries: [
          { bought: 1500, asked: 1000 },
          { bought: 0, asked: 750 },
        ],
      })
    ).toBe(500);
  });
});

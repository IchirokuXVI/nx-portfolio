import type {
  TripAskChange,
  TripBuy,
  TripLine,
  TripStoryVm,
} from '@portfolio/velista/models';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  selectTripBuySheet,
  tripBuyStartAmount,
  type TripBuySheetInput,
  type TripBuyTranslate,
} from './select-trip-buy';

type Lang = 'en' | 'es';

const FILES: Record<Lang, unknown> = {
  en: JSON.parse(
    readFileSync(join(__dirname, '../../../../ui/assets/i18n/en.json'), 'utf8')
  ),
  es: JSON.parse(
    readFileSync(join(__dirname, '../../../../ui/assets/i18n/es.json'), 'utf8')
  ),
};

/** The shipped string, filled and pluralized as i18next does it. */
function translator(lang: Lang): TripBuyTranslate {
  const at = (key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>(
        (node, part) =>
          typeof node === 'object' && node !== null
            ? (node as Record<string, unknown>)[part]
            : undefined,
        FILES[lang]
      );
  return (key, args = {}) => {
    let found = at(key);
    if (found === undefined && typeof args['count'] === 'number') {
      const form = new Intl.PluralRules(lang).select(args['count']);
      found = at(`${key}_${form}`);
    }
    if (typeof found !== 'string') {
      throw new Error(`${lang} has no string at ${key}`);
    }
    return found.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
      String(args[name])
    );
  };
}

/** Intl's spaces, as plain ones, so an expectation reads as the screen does. */
function plain(text: string | null | undefined): string | null {
  return text === null || text === undefined
    ? null
    : text.replace(/[\u00a0\u202f]/g, ' ');
}

const TRIP_DAY = new Date(2026, 11, 10, 17, 0);

function at(day: number, hour: number, minute = 0): Date {
  return new Date(2026, 11, day, hour, minute);
}

function buy(overrides: Partial<TripBuy> = {}): TripBuy {
  return {
    id: 'settle-1',
    outcome: 'BOUGHT',
    quantity: 3,
    unit: 'UNIT',
    settledAt: at(10, 18, 42),
    buyerUserId: 'user-ana',
    itemId: 'item-milk',
    item: {
      name: { es: 'Leche entera', en: 'Whole milk' },
      brand: 'Hacendado',
      size: 1,
      unit: 'LITER',
      packCount: null,
      approxWeight: null,
    },
    imageUrl: 'https://img.example/milk.jpg',
    unitPriceCents: 95,
    currency: 'EUR',
    paidFor: 1,
    estimated: false,
    shop: {
      id: 'shop-1',
      name: { es: 'Calle Real', en: 'Calle Real' },
      address: 'Calle Real 12',
      chainName: { es: 'Mercadona', en: 'Mercadona' },
      logoUrl: 'https://img.example/merc.svg',
    },
    ...overrides,
  };
}

function change(overrides: Partial<TripAskChange> = {}): TripAskChange {
  return {
    at: at(8, 9),
    byUserId: 'user-luis',
    before: null,
    unitBefore: null,
    after: 4,
    unit: 'UNIT',
    merged: false,
    absorbed: false,
    ...overrides,
  };
}

function line(overrides: Partial<TripLine> = {}): TripLine {
  return {
    tripId: 'set-1',
    kind: 'SESSION',
    startedAt: TRIP_DAY,
    live: false,
    row: {
      lineId: 'line-milk',
      asked: 3,
      bought: 3,
      left: 0,
      outcome: 'BOUGHT',
      settledByUserId: 'user-ana',
    },
    unit: 'UNIT',
    buys: [buy()],
    askChanges: [],
    askChangesTruncated: false,
    ...overrides,
  };
}

const NAMES: Record<string, string> = {
  'user-ana': 'Ana',
  'user-luis': 'Luis',
  'user-me': 'Dani',
};

function input(
  read: TripLine | 'loading' | 'failed',
  lang: Lang = 'es',
  overrides: Partial<TripBuySheetInput> = {}
): TripBuySheetInput {
  return {
    name: 'Leche',
    startedAt: null,
    read:
      typeof read === 'string'
        ? { state: read }
        : { state: 'loaded', line: read },
    me: 'user-me',
    nameOf: (userId) => NAMES[userId] ?? null,
    locale: lang,
    now: new Date(2026, 11, 18, 12),
    t: translator(lang),
    ...overrides,
  };
}

function story(
  value: TripLine,
  lang: Lang = 'es',
  overrides: Partial<TripBuySheetInput> = {}
): TripStoryVm {
  const vm = selectTripBuySheet(input(value, lang, overrides));
  if (vm.story === null) {
    throw new Error('no story');
  }
  return vm.story;
}

function words(value: TripLine, lang: Lang = 'es'): (string | null)[] {
  return story(value, lang).steps.map((step) => plain(step.words));
}

describe('selectTripBuySheet (velista 0222)', () => {
  describe('the top line (target 2)', () => {
    it('draws the date in full, with a capital, and the year only when it is not this one', () => {
      expect(selectTripBuySheet(input(line())).date).toBe(
        'Jueves, 10 de diciembre'
      );
      expect(selectTripBuySheet(input(line(), 'en')).date).toBe(
        'Thursday, December 10'
      );
      expect(
        selectTripBuySheet(
          input(line({ startedAt: new Date(2025, 11, 10, 17) }))
        ).date
      ).toBe('Miércoles, 10 de diciembre de 2025');
    });

    it('draws the date and the name before the read answers, from what the page holds', () => {
      const vm = selectTripBuySheet(
        input('loading', 'es', { startedAt: TRIP_DAY })
      );

      expect(vm).toEqual({
        date: 'Jueves, 10 de diciembre',
        name: 'Leche',
        head: null,
        story: null,
        state: 'loading',
      });
    });

    it('says the read failed, with the name still there', () => {
      const vm = selectTripBuySheet(input('failed'));

      expect(vm.state).toBe('failed');
      expect(vm.name).toBe('Leche');
      expect(vm.date).toBeNull();
    });
  });

  // Test 1: every step of the table, present and absent, and a mixed order.
  describe('the story (test 1)', () => {
    it('draws one buy and the change that asked for it, oldest first', () => {
      const value = line({ askChanges: [change({ after: 3 })] });

      expect(words(value)).toEqual(['Luis pidió 3', 'Ana compró 3']);
      expect(words(value, 'en')).toEqual(['Luis asked for 3', 'Ana bought 3']);
    });

    it('draws a raise, a lower and a merge with what it asks for now', () => {
      const value = line({
        askChanges: [
          change({ at: at(7, 9), before: null, after: 4 }),
          change({ at: at(8, 9), byUserId: 'user-ana', before: 4, after: 6 }),
          change({ at: at(9, 9), byUserId: 'user-ana', before: 6, after: 3 }),
        ],
      });
      const merged = line({
        askChanges: [
          change({ byUserId: 'user-ana', before: 3, after: 5, merged: true }),
        ],
      });

      expect(words(value)).toEqual([
        'Luis pidió 4',
        'Ana lo subió de 4 a 6',
        'Ana lo bajó a 3',
        'Ana compró 3',
      ]);
      expect(story(merged).steps[0]).toMatchObject({
        words: 'Ana juntó otra línea',
        under: 'ahora pide 5',
      });
      expect(story(merged, 'en').steps[0]).toMatchObject({
        words: 'Ana merged another line',
        under: 'now asks for 5',
      });
    });

    it('reads a first change from an amount as a raise, and one from 0 as asked', () => {
      expect(
        words(line({ buys: [], askChanges: [change({ before: 2, after: 4 })] }))
      ).toEqual(['Luis lo subió de 2 a 4', 'Nadie lo compró']);
      expect(
        words(line({ buys: [], askChanges: [change({ before: 0, after: 4 })] }))
      ).toEqual(['Luis pidió 4', 'Nadie lo compró']);
      expect(
        words(
          line({ buys: [], askChanges: [change({ before: 2, after: 4 })] }),
          'en'
        )
      ).toEqual(['Luis raised it from 2 to 4', 'Nobody bought it']);
    });

    // The owner's ruling of 2026-12-18: a raise says where it started, so the amount
    // a buy left is not lost between "pidió 6" and the raise.
    describe('a raise after a partial buy says from and to', () => {
      const partial = (byUserId: string | null) =>
        line({
          row: {
            ...line().row,
            asked: 7,
            bought: 2,
            left: 5,
            outcome: 'PARTLY',
          },
          askChanges: [
            change({ at: at(10, 17), after: 6 }),
            change({ at: at(10, 19), byUserId, before: 4, after: 5 }),
          ],
          buys: [buy({ quantity: 2, settledAt: at(10, 18) })],
        });

      it('names the person in Spanish and English', () => {
        expect(words(partial('user-ana'))).toEqual([
          'Luis pidió 6',
          'Ana compró 2',
          'Ana lo subió de 4 a 5',
        ]);
        expect(words(partial('user-ana'), 'en')).toEqual([
          'Luis asked for 6',
          'Ana bought 2',
          'Ana raised it from 4 to 5',
        ]);
      });

      it('names the reader "Tú" and an unknown person "Alguien"', () => {
        expect(words(partial('user-me')).at(-1)).toBe('Tú lo subiste de 4 a 5');
        expect(words(partial('user-me'), 'en').at(-1)).toBe(
          'You raised it from 4 to 5'
        );
        expect(words(partial(null)).at(-1)).toBe('Alguien lo subió de 4 a 5');
        expect(words(partial(null), 'en').at(-1)).toBe(
          'Someone raised it from 4 to 5'
        );
      });

      it('draws both amounts in the unit of the change, not the line', () => {
        // The line counts units now, so a version that formats with the line's
        // unit draws "de 500 a 1000".
        const grams = line({
          unit: 'UNIT',
          buys: [],
          askChanges: [
            change({
              unit: 'GRAM',
              unitBefore: 'GRAM',
              byUserId: 'user-ana',
              before: 500,
              after: 1000,
            }),
          ],
        });

        expect(words(grams)[0]).toBe('Ana lo subió de 500 g a 1 kg');
        expect(words(grams, 'en')[0]).toBe('Ana raised it from 500 g to 1 kg');
      });

      it('leaves a lowering as it was', () => {
        expect(
          words(
            line({
              buys: [],
              askChanges: [
                change({ byUserId: 'user-ana', before: 6, after: 3 }),
              ],
            }),
            'en'
          )[0]
        ).toBe('Ana lowered it to 3');
      });

      it('draws a raise in one unit the same with unitBefore said or not', () => {
        for (const unitBefore of [null, 'UNIT'] as const) {
          expect(
            words(
              line({
                buys: [],
                askChanges: [
                  change({
                    byUserId: 'user-ana',
                    before: 4,
                    unitBefore,
                    after: 5,
                  }),
                ],
              })
            )[0]
          ).toBe('Ana lo subió de 4 a 5');
        }
      });
    });

    // Backend 0295 D7: a change that moved the unit counts `before` in another unit
    // than `after`, so the two cannot be compared, and the step asks for the new one.
    describe('a change that moved the unit asks for the new amount', () => {
      const moved = (
        byUserId: string | null,
        before: number,
        after: number,
        unit: 'GRAM' | 'MILLILITER'
      ) =>
        line({
          unit,
          buys: [],
          askChanges: [
            change({ byUserId, before, unitBefore: 'UNIT', after, unit }),
          ],
        });

      it('says "pidió" for 2 units to 500 g, in Spanish and English', () => {
        expect(words(moved('user-ana', 2, 500, 'GRAM'))[0]).toBe(
          'Ana pidió 500 g'
        );
        expect(words(moved('user-ana', 2, 500, 'GRAM'), 'en')[0]).toBe(
          'Ana asked for 500 g'
        );
      });

      it('says "pidió" for a number lower than before in another unit', () => {
        expect(words(moved('user-ana', 3, 2, 'MILLILITER'))[0]).toBe(
          'Ana pidió 2 ml'
        );
        expect(words(moved('user-ana', 3, 2, 'MILLILITER'), 'en')[0]).toBe(
          'Ana asked for 2 mL'
        );
      });

      it('names the reader "Tú" and an unknown person "Alguien"', () => {
        expect(words(moved('user-me', 2, 500, 'GRAM'))[0]).toBe(
          'Tú pediste 500 g'
        );
        expect(words(moved('user-me', 2, 500, 'GRAM'), 'en')[0]).toBe(
          'You asked for 500 g'
        );
        expect(words(moved(null, 2, 500, 'GRAM'))[0]).toBe(
          'Alguien pidió 500 g'
        );
      });
    });

    it('draws a shop that had none with its shop and a mark that is not only colour', () => {
      const step = story(
        line({ buys: [buy({ outcome: 'NOT_AVAILABLE', quantity: 0 })] })
      ).steps[0];

      expect(step).toMatchObject({
        words: 'Ana no lo encontró',
        mark: 'none',
        shop: {
          text: 'Mercadona, Calle Real 12',
          chain: 'Mercadona',
          logoUrl: 'https://img.example/merc.svg',
        },
      });
    });

    it('ends with "Nadie lo compró" and no person when nobody bought it', () => {
      const steps = story(line({ buys: [], askChanges: [change()] })).steps;

      expect(steps.at(-1)).toMatchObject({
        words: 'Nadie lo compró',
        person: null,
        mark: null,
        when: null,
      });
    });

    it('draws no closing step for a trip still going', () => {
      expect(
        words(line({ live: true, buys: [], askChanges: [change()] }))
      ).toEqual(['Luis pidió 4']);
    });

    it('draws no step for what is not known', () => {
      expect(words(line({ buys: [buy()], askChanges: [] }))).toEqual([
        'Ana compró 3',
      ]);
    });

    it('orders changes and buys by time, a change first at the same instant', () => {
      const value = line({
        askChanges: [
          change({ at: at(10, 17, 0), after: 2 }),
          change({
            at: at(10, 19, 0),
            byUserId: 'user-ana',
            before: 2,
            after: 5,
          }),
        ],
        buys: [
          buy({
            id: 'late',
            settledAt: at(10, 19, 0),
            buyerUserId: 'user-luis',
            quantity: 3,
          }),
          buy({ id: 'early', settledAt: at(10, 18, 0), quantity: 2 }),
        ],
      });

      expect(words(value)).toEqual([
        'Luis pidió 2',
        'Ana compró 2',
        'Ana lo subió de 2 a 5',
        'Luis compró 3',
      ]);
    });

    it('draws the three newest changes, and counts the rest above them', () => {
      const changes = [1, 2, 3, 4, 5].map((n) =>
        change({ at: at(n, 9), before: n === 1 ? null : n - 1, after: n })
      );

      const vm = story(line({ buys: [], askChanges: changes }));
      expect(vm.more).toBe('y 2 cambios más');
      expect(vm.steps.map((step) => step.words)).toEqual([
        'Luis lo subió de 2 a 3',
        'Luis lo subió de 3 a 4',
        'Luis lo subió de 4 a 5',
        'Nadie lo compró',
      ]);
      expect(story(line({ buys: [], askChanges: changes }), 'en').more).toBe(
        'and 2 more changes'
      );
      expect(story(line({ buys: [], askChanges: changes.slice(1) })).more).toBe(
        'y 1 cambio más'
      );
      expect(
        story(line({ buys: [], askChanges: changes.slice(2) })).more
      ).toBeNull();
    });

    it('gives no number when the server cut the list of changes', () => {
      const changes = [1, 2, 3, 4, 5].map((n) =>
        change({ at: at(n, 9), before: n === 1 ? null : n - 1, after: n })
      );
      const cut = line({
        buys: [],
        askChanges: changes,
        askChangesTruncated: true,
      });

      expect(story(cut).more).toBe('y más cambios');
      expect(story(cut, 'en').more).toBe('and more changes');
      expect(story(cut).steps).toHaveLength(4);
    });

    // Decision 1 of the build: a change made on a line this one absorbed is not a step.
    it('draws no step for a change made on another line, and the merge stands for it', () => {
      const value = line({
        buys: [],
        askChanges: [
          change({ at: at(7, 9), after: 4 }),
          change({
            at: at(8, 9),
            byUserId: 'user-ana',
            before: 1,
            after: 2,
            absorbed: true,
          }),
          change({
            at: at(9, 9),
            byUserId: 'user-ana',
            before: 4,
            after: 6,
            merged: true,
          }),
        ],
      });

      expect(words(value)).toEqual([
        'Luis pidió 4',
        'Ana juntó otra línea',
        'Nadie lo compró',
      ]);
      expect(story(value).more).toBeNull();
    });

    it('names the reader "Tú" with agreeing verbs, and an unknown person "Alguien"', () => {
      const value = line({
        askChanges: [change({ byUserId: 'user-me', after: 3 })],
        buys: [buy({ buyerUserId: null })],
      });

      const steps = story(value).steps;
      expect(steps.map((step) => step.words)).toEqual([
        'Tú pediste 3',
        'Alguien compró 3',
      ]);
      expect(steps.map((step) => step.person)).toEqual([
        { initial: 'T' },
        { initial: null },
      ]);
      expect(story(value, 'en').steps.map((step) => step.words)).toEqual([
        'You asked for 3',
        'Someone bought 3',
      ]);
      expect(
        story(
          line({
            buys: [
              buy({
                buyerUserId: 'user-me',
                outcome: 'NOT_AVAILABLE',
                quantity: 0,
              }),
            ],
          })
        ).steps[0].words
      ).toBe('Tú no lo encontraste');
    });

    it('names a member who left "Alguien", and a member by the first letter of the name', () => {
      const steps = story(
        line({ askChanges: [change({ byUserId: 'user-gone' })] })
      ).steps;

      expect(steps[0]).toMatchObject({
        words: 'Alguien pidió 4',
        person: { initial: null },
      });
      expect(steps[1].person).toEqual({ initial: 'A' });
    });

    it('draws the time on the day of the trip, and the day on another', () => {
      const steps = story(
        line({ askChanges: [change({ at: at(8, 9) })] })
      ).steps;

      expect(steps.map((step) => step.when)).toEqual(['mar 8', '18:42']);
      expect(
        story(line({ askChanges: [change({ at: new Date(2026, 10, 28, 9) })] }))
          .steps[0].when
      ).toBe('sáb, 28 nov');
    });

    it('draws amounts in the line unit, a weight in grams and kilos', () => {
      const value = line({
        unit: 'GRAM',
        askChanges: [change({ unit: 'GRAM', after: 1000 })],
        buys: [
          buy({
            unit: 'GRAM',
            quantity: 850,
            unitPriceCents: 199,
            paidFor: 1000,
          }),
        ],
      });

      expect(words(value).map((text) => plain(text))).toEqual([
        'Luis pidió 1 kg',
        'Ana compró 850 g',
      ]);
    });
  });

  // Test 2: price for one, per kilo, no shop, estimated, several buys, none.
  describe('the price (test 2)', () => {
    function price(value: TripLine, lang: Lang = 'es') {
      const head = selectTripBuySheet(input(value, lang)).head;
      return head?.price === null || head?.price === undefined
        ? null
        : {
            total: plain(head.price.total),
            note: plain(head.price.note),
            spokenNote: plain(head.price.spokenNote),
          };
    }

    it('draws one buy as its total and how it is made', () => {
      expect(price(line())).toEqual({
        total: '2,85 €',
        note: '3 x 0,95 €',
        spokenNote: null,
      });
      expect(price(line(), 'en')).toEqual({
        total: '€2.85',
        note: '3 x €0.95',
        spokenNote: null,
      });
    });

    it('draws a weight at its price per kilo', () => {
      const value = line({
        unit: 'GRAM',
        buys: [
          buy({
            unit: 'GRAM',
            quantity: 850,
            unitPriceCents: 199,
            paidFor: 1000,
          }),
        ],
      });

      expect(price(value)).toEqual({
        total: '1,69 €',
        note: '850 g a 1,99 €/kg',
        spokenNote: null,
      });
      expect(price(value, 'en')?.note).toBe('850 g at €1.99/kg');
    });

    it('says "precio aproximado" with no shop, and for an estimated weight', () => {
      expect(price(line({ buys: [buy({ shop: null })] }))?.note).toBe(
        'precio aproximado'
      );
      expect(
        price(line({ buys: [buy({ estimated: true })] }), 'en')?.note
      ).toBe('approximate price');
    });

    it('draws several buys as their sum and the tally of the row, with a price on each step', () => {
      const value = line({
        row: { ...line().row, asked: 6, bought: 4, left: 2, outcome: 'PARTLY' },
        buys: [
          buy({
            id: 'b',
            quantity: 1,
            unitPriceCents: 105,
            buyerUserId: 'user-luis',
            settledAt: at(10, 19),
          }),
          buy({ id: 'a', quantity: 3, unitPriceCents: 110 }),
        ],
      });

      expect(price(value)).toEqual({
        total: '4,35 €',
        note: '4 / 6',
        spokenNote: '4 comprados, 6 pedidos',
      });
      const steps = story(value).steps;
      expect(steps.map((step) => plain(step.under))).toEqual([
        'Hacendado, Leche entera, 1 L, 3 x 1,10 €',
        'Hacendado, Leche entera, 1 L, 1 x 1,05 €',
      ]);
      // The head names no single product when two were bought.
      expect(selectTripBuySheet(input(value)).head?.product).toBeNull();
    });

    it('draws no price for a line nobody bought, and no price for a buy with none', () => {
      expect(price(line({ buys: [] }))).toBeNull();
      expect(
        price(line({ buys: [buy({ unitPriceCents: null, currency: null })] }))
      ).toBeNull();
    });

    // Test 3: two buys, one with no price, has no total.
    it('draws no total when one of two buys has no price, or two currencies meet', () => {
      const unpriced = line({
        buys: [
          buy({ id: 'b', unitPriceCents: null, currency: null }),
          buy({ id: 'a' }),
        ],
      });
      const mixed = line({
        buys: [buy({ id: 'b', currency: 'GBP' }), buy({ id: 'a' })],
      });

      expect(price(unpriced)?.total).toBeNull();
      expect(price(unpriced)?.note).toBe('3 / 3');
      expect(price(mixed)?.total).toBeNull();
    });
  });

  describe('the head', () => {
    it('names the product as it was that day, and shows its photo', () => {
      const head = selectTripBuySheet(input(line())).head;

      expect(plain(head?.product)).toBe('Hacendado, Leche entera, 1 L');
      expect(head?.imageUrl).toBe('https://img.example/milk.jpg');
      expect(plain(selectTripBuySheet(input(line(), 'en')).head?.product)).toBe(
        'Hacendado, Whole milk, 1 L'
      );
    });

    it('draws the icon with no photo, and no product with no snapshot', () => {
      const head = selectTripBuySheet(
        input(line({ buys: [buy({ imageUrl: null, item: null })] }))
      ).head;

      expect(head).toMatchObject({ imageUrl: null, product: null });
    });
  });
});

// Test 5: where the stepper starts.
describe('tripBuyStartAmount (velista 0222, test 5)', () => {
  it('starts at what was bought', () => {
    expect(tripBuyStartAmount({ bought: 3, asked: 6 }, 1)).toBe(3);
  });

  it('starts at what was asked when nothing was bought', () => {
    expect(tripBuyStartAmount({ bought: 0, asked: 2 }, 1)).toBe(2);
  });

  it('starts at one step with neither, and with no row', () => {
    expect(tripBuyStartAmount({ bought: 0, asked: null }, 1)).toBe(1);
    expect(tripBuyStartAmount(null, 1)).toBe(1);
  });

  it('starts at the grams bought, and never under the step of a weight', () => {
    expect(tripBuyStartAmount({ bought: 850, asked: 1000 }, 100)).toBe(850);
    expect(tripBuyStartAmount({ bought: 0, asked: null }, 100)).toBe(100);
    expect(tripBuyStartAmount({ bought: 50, asked: null }, 100)).toBe(100);
  });
});

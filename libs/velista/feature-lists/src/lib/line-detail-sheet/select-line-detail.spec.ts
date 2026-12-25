import type {
  CatalogItem,
  Line,
  LineDetailVm,
  LineSettlement,
  ProductOffer,
} from '@portfolio/velista/models';
import {
  selectLinePage,
  type LinePageInput,
} from '../line-page/select-line-page';
import { selectLineDetail, type LineDetailInput } from './select-line-detail';

/**
 * What the detail sheet says, asserted against the function that decides it.
 *
 * `0043` built this selector pure and exported and then left it untested, which velista
 * plan `0047` section 7 calls out: between this and the line page's it holds
 * the preselect rule, which is the kind of thing that breaks silently. It needs no
 * component, no fixture and no clock to state.
 */

const ME = 'user-me';
const DAY = 86_400_000;

/** A fixed "now", so a purchase is a property of the gaps and not of the wall clock. */
const NOW = new Date('2026-09-01T10:00:00.000Z').getTime();

function line(overrides: Partial<Line> = {}): Line {
  return {
    id: 'ln-1',
    listId: 'list-1',
    content: 'Milk',
    quantity: 2,
    itemIds: [],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    named: true,
    preferredSupermarketId: null,
    position: 1,
    // One minute older per position, so a spec that orders by position reads
    // the same in the list order (velista `0223`).
    joinedAt: new Date(
      Date.UTC(2026, 0, 1) - (overrides.position ?? 1) * 60_000
    ),
    approvalStatus: 'APPROVED',
    boughtCount: 0,
    lastSettlementOutcome: null,
    createdByUserId: ME,
    approvedByUserId: ME,
    version: 1,
    ...overrides,
  };
}

/**
 * One purchase, `daysAgo` before {@link NOW}.
 *
 * Days rather than dates, because every rule under test is about the **gaps** and
 * writing them as intervals is writing down what the test is actually about.
 */
function bought(
  daysAgo: number,
  overrides: Partial<LineSettlement> = {}
): LineSettlement {
  return {
    id: `st-${daysAgo}`,
    lineId: 'ln-1',
    listId: 'list-1',
    outcome: 'BOUGHT',
    quantity: 1,
    itemId: null,
    settledByUserId: ME,
    settledAt: new Date(NOW - daysAgo * DAY),
    ...overrides,
  };
}

function item(
  id: string,
  en: string,
  brand: string | null = null
): CatalogItem {
  return {
    id,
    pieceCount: null,
    quantityStep: null,
    name: { es: en, en },
    brand,
    size: 1,
    unit: 'LITER',
    productGroupId: null,
    categories: [],
    offer: null,
    chainPrices: [],
    imageUrl: null,
    packCount: null,
    unitBasis: null,
    approxWeight: null,
  };
}

function offer(price: number, priceScopeId: string): ProductOffer {
  return {
    price,
    currency: 'EUR',
    unitPrice: price,
    unitPriceLabel: null,
    comparablePrice: null,
    comparableBasis: null,
    observedAt: null,
    sourceKind: 'OFFICIAL_WEB',
    stale: false,
    priceScopeId,
    piecePrice: null,
  };
}

/** The size as words, so the detail line can be read in an assertion. */
const translate = (key: string, args?: Record<string, unknown>): string =>
  key === 'list.add.size.LITER' ? `${String(args?.['size'])} L` : key;

const CATALOG: readonly CatalogItem[] = [
  item('item-milk-a', 'Whole milk', 'Hacendado'),
  item('item-milk-b', 'Semi-skimmed milk', 'Pascual'),
  item('item-oat', 'Oat drink', 'Oatly'),
];

function select(overrides: Partial<LineDetailInput> = {}): LineDetailVm | null {
  const itemNameOf =
    overrides.itemNameOf ??
    ((itemId: string) => CATALOG.find((row) => row.id === itemId) ?? null);
  return selectLineDetail({
    line: line(),
    settlements: [],
    itemNameOf,
    // Every record of these fixtures is settled: a product it cannot name is gone.
    productOf: itemNameOf,
    namesUnavailable: false,
    nameOf: () => null,
    claimedBy: null,
    callerUserId: ME,
    locale: 'en',
    translate,
    canSettle: true,
    indicators: [],
    busy: false,
    ...overrides,
  });
}

describe('selectLineDetail', () => {
  it('is null for a line the store does not hold', () => {
    expect(select({ line: undefined })).toBeNull();
  });

  it("gives both steppers the product's step (velista 0186)", () => {
    const saffron: CatalogItem = {
      ...item('item-saffron', 'Saffron'),
      size: null,
      unit: 'KILOGRAM',
      quantityStep: 5,
    };
    const detail = select({
      line: {
        ...line(),
        unit: 'GRAM',
        quantity: 20,
        itemIds: ['item-saffron'],
      },
      itemNameOf: (itemId) => (itemId === 'item-saffron' ? saffron : null),
    });

    expect(detail?.step).toBe(5);
    expect(select()?.step).toBeNull();
  });

  it('says every how long the line is remembered, from both reads (velista 0231)', () => {
    const calculated = {
      calculatedDays: 10,
      calculatedAmount: 2,
      purchases: 4,
      daysSinceBought: 3,
      stopped: false,
    };

    expect(select({ calculated })?.reminder).toEqual({
      value: { key: 'list.reminder.days', args: { count: 10 } },
      amount: '2',
      detail: null,
    });
    // Nothing answered yet: the line itself has nothing to say.
    expect(select()?.reminder.value).toBeNull();
  });

  describe('the preselected product', () => {
    it('is null on a line with no products', () => {
      expect(select()?.preselectedItemId).toBeNull();
    });

    it('is the last one bought', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
        settlements: [
          bought(2, { id: 'st-recent', itemId: 'item-milk-b' }),
          bought(30, { id: 'st-old', itemId: 'item-milk-a' }),
        ],
      });

      expect(detail?.preselectedItemId).toBe('item-milk-b');
    });

    it('falls back to the first when the last one bought has left the line', () => {
      // The rule most likely to break silently (plan 0047, section 7): a settlement
      // keeps the product it recorded even after the set it came from has changed, so
      // the preselect is filtered against the line's **current** products. Without the
      // filter this would preselect a product the sheet is not offering.
      const detail = select({
        line: line({ itemIds: ['item-milk-a'] }),
        settlements: [bought(2, { id: 'st-gone', itemId: 'item-oat' })],
      });

      expect(detail?.preselectedItemId).toBe('item-milk-a');
    });
  });

  describe('the choices', () => {
    it('are empty on a free text line and on a line with one product', () => {
      expect(select()?.choices).toEqual([]);
      expect(
        select({ line: line({ itemIds: ['item-milk-a'] }) })?.choices
      ).toEqual([]);
    });

    it('name every product once there is something to ask', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
      });

      expect(detail?.choices).toEqual([
        {
          itemId: 'item-milk-a',
          name: 'Whole milk',
          brand: 'Hacendado',
          removable: true,
          imageUrl: null,
          detail: 'Hacendado · 1 L',
          price: null,
          chain: null,
        },
        {
          itemId: 'item-milk-b',
          name: 'Semi-skimmed milk',
          brand: 'Pascual',
          removable: true,
          imageUrl: null,
          detail: 'Pascual · 1 L',
          price: null,
          chain: null,
        },
      ]);
    });

    it('carry the photo and the best known price with the chain that has it (velista 0163)', () => {
      const cheap = offer(0.92, 'scope-mercadona');
      const photographed: CatalogItem = {
        ...item('item-milk-a', 'Whole milk', 'Hacendado'),
        imageUrl: 'https://img.test/milk.png',
        offer: cheap,
        chainPrices: [
          {
            chain: {
              id: 'chain-mercadona',
              name: { en: 'Mercadona', es: 'Mercadona' },
            },
            offer: cheap,
          },
        ],
      };
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
        itemNameOf: (itemId) =>
          itemId === 'item-milk-a'
            ? photographed
            : (CATALOG.find((row) => row.id === itemId) ?? null),
      });

      expect(detail?.choices[0]).toMatchObject({
        imageUrl: 'https://img.test/milk.png',
        price: { amount: '€0.92', per: null },
        chain: 'Mercadona',
      });
    });

    it('read the price near the reader only for a product whose record has none', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
        pricesOf: (itemId) =>
          itemId === 'item-milk-b'
            ? [
                {
                  supermarketId: 'chain-lidl',
                  chain: { en: 'Lidl', es: 'Lidl' },
                  logoUrl: null,
                  kind: 'priced',
                  offer: offer(1.15, 'scope-lidl'),
                  cheapest: true,
                },
              ]
            : [],
      });

      expect(detail?.choices[1]).toMatchObject({
        price: { amount: '€1.15', per: null },
        chain: 'Lidl',
      });
      expect(detail?.choices[0]).toMatchObject({ price: null, chain: null });
    });

    it("take the record's own priced offer over the price near the reader", () => {
      const own = offer(0.92, 'scope-mercadona');
      const priced: CatalogItem = {
        ...item('item-milk-a', 'Whole milk', 'Hacendado'),
        offer: own,
        chainPrices: [
          {
            chain: {
              id: 'chain-mercadona',
              name: { en: 'Mercadona', es: 'Mercadona' },
            },
            offer: own,
          },
        ],
      };
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
        itemNameOf: (itemId) =>
          itemId === 'item-milk-a'
            ? priced
            : (CATALOG.find((row) => row.id === itemId) ?? null),
        pricesOf: () => [
          {
            supermarketId: 'chain-lidl',
            chain: { en: 'Lidl', es: 'Lidl' },
            logoUrl: null,
            kind: 'priced',
            offer: offer(0.5, 'scope-lidl'),
            cheapest: true,
          },
        ],
      });

      expect(detail?.choices[0]).toMatchObject({
        price: { amount: '€0.92', per: null },
        chain: 'Mercadona',
      });
    });

    it('draw the piece price of a kilo piece the catalog has not named yet (velista 0179)', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-unknown'] }),
        pricesOf: (itemId) =>
          itemId === 'item-unknown'
            ? [
                {
                  supermarketId: 'chain-mercadona',
                  chain: { en: 'Mercadona', es: 'Mercadona' },
                  logoUrl: null,
                  kind: 'priced',
                  offer: {
                    ...offer(13.42, 'scope-mercadona'),
                    piecePrice: 20.94,
                  },
                  cheapest: true,
                },
              ]
            : [],
      });

      expect(detail?.choices[1]).toMatchObject({
        name: null,
        price: { amount: '€20.94', per: null },
        chain: 'Mercadona',
      });
    });

    it('name no chain for an offer whose scope no chain price carries', () => {
      const priced: CatalogItem = {
        ...item('item-milk-a', 'Whole milk', 'Hacendado'),
        offer: offer(0.92, 'scope-unknown'),
        chainPrices: [
          {
            chain: {
              id: 'chain-mercadona',
              name: { en: 'Mercadona', es: 'Mercadona' },
            },
            offer: offer(0.95, 'scope-mercadona'),
          },
        ],
      };
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
        itemNameOf: (itemId) =>
          itemId === 'item-milk-a'
            ? priced
            : (CATALOG.find((row) => row.id === itemId) ?? null),
      });

      expect(detail?.choices[0]).toMatchObject({
        price: { amount: '€0.92', per: null },
        chain: null,
      });
    });

    it('keep an unnamed product unnamed, with no detail', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-gone'] }),
      });

      expect(detail?.choices[1]).toMatchObject({
        name: null,
        detail: null,
        imageUrl: null,
      });
    });
  });

  describe('the products phrase', () => {
    it('says the line is linked to nothing when it carries no products', () => {
      expect(select()?.productsKey).toBe('list.detail.products.none');
    });

    it('names the only product', () => {
      const detail = select({ line: line({ itemIds: ['item-milk-a'] }) });

      expect(detail?.productsKey).toBe('list.detail.products.one');
      expect(detail?.productsArgs).toEqual({ name: 'Whole milk' });
    });

    it('gives the count, not an empty name, when the only product cannot be named', () => {
      // The half of the defect that lives in the phrase (section 1.2): a name that did
      // not resolve used to render `products.one` with an empty string, which is a
      // sentence about a product with no product in it.
      const detail = select({
        line: line({ itemIds: ['item-withdrawn'] }),
        itemNameOf: () => null,
      });

      expect(detail?.productsKey).toBe('list.detail.products.unnamed');
      expect(detail?.productsArgs).toEqual({ count: 1 });
    });

    it('counts several, and names the one last bought', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a', 'item-milk-b'] }),
        settlements: [bought(2, { itemId: 'item-milk-b' })],
      });

      expect(detail?.productsKey).toBe('list.detail.products.lastBought');
      expect(detail?.productsArgs).toEqual({
        count: 2,
        name: 'Semi-skimmed milk',
      });
    });
  });

  describe('names that could not be read', () => {
    it('is reported, and is not the line being empty', () => {
      const detail = select({
        line: line({ itemIds: ['item-milk-a'] }),
        itemNameOf: () => null,
        namesUnavailable: true,
      });

      expect(detail?.namesUnavailable).toBe(true);
      // And never the "no products" phrase, which is the claim about the line that
      // this whole plan exists to stop being made about a failed request.
      expect(detail?.productsKey).not.toBe('list.detail.products.none');
    });

    it('is never reported on a line that genuinely has no products', () => {
      // Nothing was asked for, so nothing failed. A free text line must not grow a
      // failure line because some other line's lookup went wrong.
      const detail = select({ namesUnavailable: true });

      expect(detail?.namesUnavailable).toBe(false);
      expect(detail?.productsKey).toBe('list.detail.products.none');
    });
  });

  describe('what the header carries through', () => {
    it('draws the indicators the row carries, and who is buying', () => {
      const detail = select({
        indicators: ['bought', 'claimed'],
        claimedBy: 'Ana',
      });

      expect(detail?.indicators).toEqual(['bought', 'claimed']);
      expect(detail?.claimedBy).toBe('Ana');
    });
  });

  describe('the history rows', () => {
    it('marks a settlement the reader made, and does not name them to themselves', () => {
      const detail = select({
        settlements: [
          bought(1),
          bought(3, { id: 'st-theirs', settledByUserId: 'user-ana' }),
        ],
        nameOf: (userId) => (userId === 'user-ana' ? 'Ana' : null),
      });

      expect(detail?.lastPurchase?.mine).toBe(true);
      expect(detail?.lastPurchase?.who).toBeNull();
    });

    it('has no last purchase when nothing has ever been bought', () => {
      const detail = select({
        settlements: [
          bought(1, { id: 'st-miss', outcome: 'NOT_AVAILABLE', quantity: 0 }),
        ],
      });

      expect(detail?.lastPurchase).toBeNull();
    });
  });

  describe('a record the catalog no longer has (velista 0183)', () => {
    // Loose bananas, a kilo piece, and a third product whose record is gone.
    const LOOSE: CatalogItem = {
      ...item('item-loose', 'Loose bananas'),
      size: null,
      unit: 'KILOGRAM',
    };
    const PIECE: CatalogItem = {
      ...item('item-piece', 'Banana bunch'),
      size: null,
      unit: 'KILOGRAM',
      approxWeight: 700,
    };
    const held = (itemId: string) =>
      [LOOSE, PIECE].find((row) => row.id === itemId) ?? null;
    const bananas = line({
      content: '',
      named: false,
      unit: 'UNIT',
      itemIds: ['item-gone', LOOSE.id, PIECE.id],
    });

    it('still draws the chip, as the line page does', () => {
      const detail = select({
        line: bananas,
        itemNameOf: held,
        // Settled: the lookup answered nothing for the gone record.
        productOf: held,
      });

      expect(detail?.units).toEqual(['UNIT', 'GRAM', 'MILLILITER']);
    });

    it('names the product the line page names', () => {
      const pricesOf = () => [];
      const detail = select({
        line: bananas,
        itemNameOf: held,
        productOf: held,
        pricesOf,
      });
      const page = selectLinePage({
        line: bananas,
        list: undefined,
        zoneName: null,
        itemNameOf: held,
        namesUnavailable: false,
        nameOf: () => null,
        callerUserId: ME,
        locale: 'en',
        priceOf: pricesOf,
        productOf: held,
        supermarketNameOf: () => null,
        categoryLabelOf: () => ({ kind: 'none' }),
        alsoOn: null,
        commentCount: null,
        canEdit: true,
        canSetCategory: true,
        canStep: true,
        canRename: true,
        translate: (key) => key,
      } satisfies LinePageInput);

      expect(detail?.content).toBe(page?.content);
      expect(detail?.units).toEqual(page?.units);
    });
  });
});

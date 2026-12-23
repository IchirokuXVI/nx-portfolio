import { GatewayError, NetworkError } from '@portfolio/velista/data-access';
import {
  composeListView,
  DEFAULT_LIST_VIEW_STATE,
  lineRowFacts,
  priceWordsText,
  type CatalogItem,
  type Line,
  type ListPageState,
  type ListPermission,
  type ProductOffer,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import { formatMoney } from '@portfolio/velista/platform';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  actionsFor,
  editScopeFor,
  selectAbilities,
  selectListState,
  type ListStateCatalog,
  type ListStateInput,
} from './select-list-state';

/**
 * Plan 0012 section 8, the half that is a property of the data rather than of the DOM,
 * and plan 0030's whole permission matrix on top of it.
 *
 * Every one of these would otherwise need a component, a fixture and a query. They are
 * assertions about what the page **is**, so they are made against the function that
 * decides it, which is the entire reason that function is pure and exported. That is
 * doubly true of the matrix: acceptance items 1 to 3, 5 and 6 each describe a caller
 * holding one combination of four permissions, and four accounts and a share sheet is
 * exactly what section 10 says not to need for them.
 */

const ME = 'user-me';
const LIST_ID = 'list-1';

/** The four callers plan 0030 section 4 tabulates, named the way the plan names them. */
const READ_ONLY: readonly ListPermission[] = ['READ'];
const WRITER: readonly ListPermission[] = ['READ', 'WRITE'];
const DECIDER: readonly ListPermission[] = ['READ', 'DECIDE'];
const BOTH: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE'];
/** Group staff, and a list admin who was granted the rest beside it, look the same. */
const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];

function line(overrides: Partial<Line> = {}): Line {
  return {
    id: 'ln-1',
    listId: LIST_ID,
    content: 'Sourdough loaf',
    quantity: 1,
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

function list(
  overrides: Partial<ShoppingListSummary> = {}
): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: 'zone-1',
    name: 'Weekly shop',
    createdByUserId: ME,
    autoApproveLines: false,
    lineCount: 12,
    wantedCount: 7,
    myPermissions: ADMIN,
    ...overrides,
  };
}

/**
 * The default caller holds everything, which keeps every spec that is not about
 * permissions reading as it did before plan 0030. A spec that **is** about them says so
 * by naming one of the five sets above.
 */
function select(overrides: Partial<ListStateInput> = {}): ListPageState {
  return selectListState({
    list: list(),
    zoneName: 'Flat 3B',
    lines: [line()],
    linesState: 'loaded',
    writes: new Map(),
    commentCounts: new Map(),
    claims: new Map(),
    caller: { permissions: ADMIN },
    nameOf: () => null,
    viewers: [],
    editorOf: () => null,
    live: true,
    errorKey: null,
    correlationId: null,
    gone: false,
    ...overrides,
  });
}

/** Narrows to the loaded branch, failing loudly rather than silently skipping. */
function loaded(state: ListPageState) {
  if (state.kind !== 'loaded') {
    throw new Error(`expected a loaded page, got ${state.kind}`);
  }
  return state;
}

describe('selectListState', () => {
  // Velista `0230`, target 17: two lines of one name and no product say their category.
  describe('the category that tells two lines of one name apart', () => {
    const soup = (id: string, overrides: Partial<Line> = {}) =>
      line({ id, content: 'Soup', categoryId: null, ...overrides });
    const categoriesOf = (
      lines: readonly Line[],
      overrides: Partial<ListStateInput> = {}
    ) =>
      new Map(
        loaded(
          select({
            lines,
            categoryNameOf: (id) => id ?? 'No category',
            ...overrides,
          })
        ).lines.map((row) => [row.id, row.category])
      );

    it('says it on both, "No category" too, whatever the case and the unit', () => {
      const said = categoriesOf([
        soup('a'),
        soup('b', { content: 'SOUP', categoryId: 'dish', unit: 'GRAM' }),
        soup('c', { content: 'Bread', categoryId: 'bakery' }),
      ]);
      expect(said.get('a')).toBe('No category');
      expect(said.get('b')).toBe('dish');
      expect(said.get('c')).toBeNull();
    });

    it('counts no line with a product, and says none on one', () => {
      const said = categoriesOf([
        soup('a', { categoryId: 'dish' }),
        soup('b', { itemIds: ['item-1'] }),
      ]);
      expect([...said.values()]).toEqual([null, null]);
    });

    it('says nothing while the tree is not read', () => {
      const said = categoriesOf(
        [soup('a'), soup('b', { categoryId: 'dish' })],
        {
          categoryNameOf: undefined,
        }
      );
      expect([...said.values()]).toEqual([null, null]);
    });
  });

  // Plan 0022, section 3.4. The two indicators this screen earns, and the rule that
  // neither of them is allowed to decide anything.
  describe('presence', () => {
    it('puts who else is shopping into the header', () => {
      const state = select({ viewers: ['Ana', 'Marc'] });

      expect(loaded(state).header.viewers).toEqual(['Ana', 'Marc']);
    });

    it('says nobody rather than zero when the caller is alone', () => {
      expect(loaded(select()).header.viewers).toEqual([]);
    });

    it('names whoever is editing a line, on that line', () => {
      const state = select({
        lines: [line({ id: 'line-1' }), line({ id: 'line-2', position: 2 })],
        editorOf: (lineId) => (lineId === 'line-1' ? 'Ana' : null),
      });

      expect(loaded(state).lines.map((row) => row.editor)).toEqual([
        'Ana',
        null,
      ]);
    });

    // Section 3: advisory and only advisory. Somebody else editing changes nothing
    // about what the row is or what a tap on it does, and a guard built on presence
    // would refuse an edit nobody is making.
    it('changes nothing else about a line somebody else is editing', () => {
      const withEditor = loaded(select({ editorOf: () => 'Ana' })).lines[0];
      const without = loaded(select()).lines[0];

      expect(withEditor).toEqual({ ...without, editor: 'Ana' });
    });
  });

  describe('the header, and rule L2', () => {
    it('names the list from the cache while the lines are still loading', () => {
      // The common path: the caller arrived from the group page, so the list is
      // cached and the title is there on the first frame. Only the lines skeleton.
      const state = select({ linesState: 'loading' });

      expect(state.kind).toBe('loading');
      expect(state.kind === 'loading' && state.header.listName).toBe(
        'Weekly shop'
      );
    });

    it('skeletons the title on a cold arrival and still loads the lines', () => {
      const state = select({ list: undefined, linesState: 'loading' });

      expect(state.kind).toBe('loading');
      expect(state.kind === 'loading' && state.header.listName).toBeNull();
    });

    it('counts from the cached summary before the lines arrive', () => {
      const state = select({ linesState: 'loading' });

      expect(state.kind === 'loading' && state.header).toMatchObject({
        wantedCount: 7,
        lineCount: 12,
      });
    });

    it('counts what is still wanted, from the lines themselves once they are here', () => {
      // The lines are optimistic, so the counter has to move with the thumb rather
      // than lag a drag behind it. It counts `quantity > 0` (backend plan 0047,
      // section 2.3): "two things needed" is the figure a header should show.
      const state = select({
        lines: [
          line({ id: 'a', quantity: 0, boughtCount: 1 }),
          line({ id: 'b', quantity: 2, position: 2 }),
          line({ id: 'c', quantity: 1, position: 3 }),
        ],
      });

      expect(loaded(state).header).toMatchObject({
        wantedCount: 2,
        lineCount: 3,
      });
    });
  });

  /**
   * A list can hold two lines of one name that differ in brand or in format, so a
   * line that names exactly one product states both under its name.
   */
  describe('what tells two lines of one name apart', () => {
    const detailOf = (itemId: string) =>
      itemId === 'item-oat' ? '1 L · Oatly' : null;

    it('states the format and the brand of a line that names one product', () => {
      const state = select({
        lines: [line({ itemIds: ['item-oat'] })],
        detailOf,
      });

      expect(loaded(state).lines[0].detail).toBe('1 L · Oatly');
    });

    it('states none for a line of several products, which has no single one', () => {
      const state = select({
        lines: [line({ itemIds: ['item-oat', 'item-whole'] })],
        detailOf,
      });

      expect(loaded(state).lines[0].detail).toBeNull();
    });

    it('states none for free text, and none for a product nothing is known of', () => {
      const state = select({
        lines: [
          line({ id: 'ln-text', itemIds: [], position: 1 }),
          line({ id: 'ln-gone', itemIds: ['item-gone'], position: 2 }),
        ],
        detailOf,
      });

      expect(loaded(state).lines.map((row) => row.detail)).toEqual([
        null,
        null,
      ]);
    });

    it('draws no detail at all for a page that resolves none', () => {
      const state = select({ lines: [line({ itemIds: ['item-oat'] })] });

      expect(loaded(state).lines[0].detail).toBeNull();
    });
  });

  /**
   * Velista 0145: each state of `States.dc.html` as a view model, and the cost in
   * the header.
   */
  describe('the picture and the two lines (velista 0145)', () => {
    const MERCADONA = {
      id: 'mercadona',
      name: { en: 'Mercadona', es: 'Mercadona' },
    };

    function offer(price: number | null, unitPrice: number | null = price) {
      return {
        price,
        unitPrice,
        currency: 'EUR',
        unitPriceLabel: null,
        comparablePrice: null,
        comparableBasis: null,
        observedAt: null,
        sourceKind: 'CATALOG',
        stale: false,
        priceScopeId: 'scope-1',
        piecePrice: null,
      } as unknown as ProductOffer;
    }

    /** A price as the row draws it: the reader's money, with its own spaces. */
    const money = (amount: number): string => formatMoney(amount, 'EUR', 'es');

    /** The basis of a price of one (velista 0198), as the key translator answers it. */
    const PER_UNIT = 'list.row.perUnit';

    function item(
      id: string,
      es: string,
      price: number | null,
      overrides: Partial<CatalogItem> = {}
    ): CatalogItem {
      return {
        id,
        name: { en: es, es },
        brand: 'Hacendado',
        size: 1,
        unit: 'LITER',
        productGroupId: null,
        categories: [],
        offer: null,
        unitBasis: null,
        chainPrices: [{ chain: MERCADONA, offer: offer(price) }],
        imageUrl: null,
        packCount: null,
        ...overrides,
      } as CatalogItem;
    }

    const ITEMS = new Map<string, CatalogItem>([
      ['milk', item('milk', 'Leche semidesnatada', 0.92)],
      ['milk-2', item('milk-2', 'Leche entera', 1.1)],
      ['milk-3', item('milk-3', 'Leche sin lactosa', 1.4)],
      ['oat', item('oat', 'Bebida de avena', 2.15)],
      [
        'battery',
        item('battery', 'Pilas alcalinas AA', null, { chainPrices: [] }),
      ],
      // A kilo piece (velista 0179): priced per kilo, 20,94 € a piece.
      [
        'cheese',
        item('cheese', 'Queso curado', 13.42, {
          size: null,
          unit: 'KILOGRAM',
          approxWeight: 1560,
          chainPrices: [
            {
              chain: MERCADONA,
              offer: { ...offer(13.42), piecePrice: 20.94 },
            },
          ],
        }),
      ],
      // Sold by the kilo, with no weight: loose apples.
      [
        'apples',
        item('apples', 'Manzana golden', 2.49, {
          size: null,
          unit: 'KILOGRAM',
          approxWeight: null,
        }),
      ],
      // A pack weighed in grams: a 500 g pack of rice at 1,20 €.
      ['rice', item('rice', 'Arroz redondo', 1.2, { size: 500, unit: 'GRAM' })],
      // Sold by the litre, with no size (velista 0182): loose olive oil.
      [
        'oil',
        item('oil', 'Aceite de oliva a granel', 5.38, {
          size: null,
          unit: 'LITER',
          approxWeight: null,
        }),
      ],
    ]);

    function catalog(
      overrides: Partial<ListStateCatalog> = {}
    ): ListStateCatalog {
      return {
        itemOf: (itemId) => ITEMS.get(itemId) ?? null,
        settled: () => true,
        failed: () => false,
        pricesOf: (itemId) => {
          const known = ITEMS.get(itemId);
          return known === undefined
            ? []
            : known.chainPrices.map((price) => ({
                supermarketId: price.chain.id,
                chain: price.chain.name,
                logoUrl: null,
                kind:
                  price.offer.price === null
                    ? ('unpriced' as const)
                    : ('priced' as const),
                offer: price.offer,
                cheapest: false,
              }));
        },
        locale: 'es',
        brandSizeOf: (known) => `${known.brand} · 1 L`,
        // What `productSizeText` answers for these records (velista 0191).
        sizeOf: (known) =>
          typeof known.approxWeight === 'number'
            ? '~1,56 kg'
            : known.size === null
              ? null
              : '1 L',
        formatMoney: (amount) => `${amount.toFixed(2).replace('.', ',')} €`,
        translate: (key) => key,
        ...overrides,
      };
    }

    function rowOf(
      lineOverrides: Partial<Line>,
      input: Partial<ListStateInput> = {}
    ) {
      return loaded(
        select({
          lines: [line(lineOverrides)],
          catalog: catalog(),
          nameOfLine: (current) => ({
            text: current.content,
            own: current.named,
          }),
          ...input,
        })
      ).lines[0];
    }

    it("gives a weight line its product's step, and the default without a record (velista 0186)", () => {
      const stepped = catalog({
        itemOf: (itemId) => {
          const known = ITEMS.get(itemId) ?? null;
          return known === null ? null : { ...known, quantityStep: 100 };
        },
      });

      expect(
        rowOf(
          { content: 'Manzana', itemIds: ['apples'], unit: 'GRAM' },
          { catalog: stepped }
        ).step
      ).toBe(100);
      expect(
        rowOf({ content: 'Manzana', itemIds: ['apples'], unit: 'GRAM' }).step
      ).toBeNull();
      expect(
        rowOf(
          { content: 'Manzana', itemIds: ['apples'], unit: 'GRAM' },
          { catalog: catalog({ itemOf: () => null }) }
        ).step
      ).toBeNull();
    });

    it('draws a name and one product', () => {
      const row = rowOf({ content: 'Leche', itemIds: ['milk'] });

      expect(row.named).toBe(true);
      expect(row.product).toEqual({
        kind: 'shown',
        itemId: 'milk',
        name: 'Leche semidesnatada',
        brandSize: 'Hacendado · 1 L',
        imageUrl: null,
        favorite: false,
        others: 0,
        price: { amount: money(0.92), per: PER_UNIT },
        pieceEstimatePrice: null,
        question: null,
        brand: 'Hacendado',
        size: '1 L',
        // Formatted by the catalog the spec hands in, which spaces with a plain space.
        total: { amount: '0,92 €', estimated: false },
      });
    });

    describe("the compact row's facts (velista 0191)", () => {
      it('gives a pack of two its brand, its size, its pack price and the total of two, exact', () => {
        const row = rowOf({ content: 'Leche', itemIds: ['milk'], quantity: 2 });

        expect(row.product).toEqual(
          expect.objectContaining({
            brand: 'Hacendado',
            size: '1 L',
            price: { amount: money(0.92), per: PER_UNIT },
            total: { amount: '1,84 €', estimated: false },
          })
        );
      });

      it('totals 750 g of a loose product, as an estimate', () => {
        const row = rowOf({
          content: 'Manzanas',
          itemIds: ['apples'],
          quantity: 750,
          unit: 'GRAM',
        });

        expect(row.product).toEqual(
          expect.objectContaining({
            size: null,
            price: { amount: money(2.49), per: 'catalog.per.KILOGRAM' },
            // Formatted by the catalog the spec hands in, which spaces with a plain space.
            total: { amount: '1,87 €', estimated: true },
          })
        );
      });

      it('totals nothing at zero, for a loose product and a pack alike', () => {
        const loose = rowOf({
          content: 'Manzanas',
          itemIds: ['apples'],
          quantity: 0,
          unit: 'GRAM',
        });
        const pack = rowOf({
          content: 'Leche',
          itemIds: ['milk'],
          quantity: 0,
        });

        expect(loose.product).toEqual(expect.objectContaining({ total: null }));
        expect(pack.product).toEqual(expect.objectContaining({ total: null }));
      });

      it('gives three kilo pieces their weight, the piece price and three times it, as an estimate', () => {
        const row = rowOf({
          content: 'Queso',
          itemIds: ['cheese'],
          quantity: 3,
          unit: 'UNIT',
        });

        expect(row.product).toEqual(
          expect.objectContaining({
            size: '~1,56 kg',
            price: { amount: money(20.94), per: PER_UNIT },
            total: { amount: '62,82 €', estimated: true },
          })
        );
      });

      it('counts the total the list header counts', () => {
        const state = loaded(
          select({
            lines: [
              line({ id: 'a', itemIds: ['milk'], quantity: 2 }),
              line({
                id: 'b',
                itemIds: ['apples'],
                quantity: 750,
                unit: 'GRAM',
                position: 2,
              }),
            ],
            catalog: catalog(),
          })
        );

        // 1,84 € and 1,87 €, so the header's 3,71 € is the sum of the rows.
        expect(
          state.lines.map((row) =>
            row.product?.kind === 'shown' ? row.product.total?.amount : null
          )
        ).toEqual(['1,84 €', '1,87 €']);
        expect(state.header.cost).toBe('3,71 €');
      });

      it('reads an empty brand as none', () => {
        const row = rowOf(
          { content: 'Leche', itemIds: ['milk'] },
          {
            catalog: catalog({
              itemOf: (itemId) =>
                itemId === 'milk'
                  ? ({ ...ITEMS.get('milk'), brand: '  ' } as CatalogItem)
                  : null,
            }),
          }
        );

        expect(row.product).toEqual(expect.objectContaining({ brand: null }));
      });

      it('has no brand or size for a product the catalog has not named, and totals it by its offer', () => {
        const unnamed = { catalog: catalog({ itemOf: () => null }) };
        const weighed = rowOf(
          {
            content: 'Manzanas',
            itemIds: ['apples'],
            quantity: 750,
            unit: 'GRAM',
          },
          unnamed
        );
        const counted = rowOf(
          { content: 'Leche', itemIds: ['milk'], quantity: 2 },
          unnamed
        );

        expect(weighed.product).toEqual(
          expect.objectContaining({
            name: null,
            brand: null,
            size: null,
            // Read as a pack by its offer, which cannot serve a weight.
            total: null,
          })
        );
        expect(counted.product).toEqual(
          expect.objectContaining({
            total: { amount: '1,84 €', estimated: false },
          })
        );
      });
    });

    describe('a product sold by the kilo (velista 0179)', () => {
      it('draws the piece price of a kilo piece, and says it in the row', () => {
        const row = rowOf({ content: 'Queso', itemIds: ['cheese'] });

        expect(row.product).toEqual(
          expect.objectContaining({
            itemId: 'cheese',
            price: { amount: money(20.94), per: PER_UNIT },
          })
        );
      });

      it('draws a kilo piece with no piece price as no price', () => {
        const row = rowOf(
          { content: 'Queso', itemIds: ['cheese'] },
          {
            catalog: catalog({
              pricesOf: () => [
                {
                  supermarketId: MERCADONA.id,
                  chain: MERCADONA.name,
                  logoUrl: null,
                  kind: 'priced' as const,
                  offer: offer(13.42),
                  cheapest: false,
                },
              ],
            }),
          }
        );

        expect(row.product).toEqual(
          expect.objectContaining({ itemId: 'cheese', price: null })
        );
      });

      it('draws the price of a loose product with what it is per', () => {
        const row = rowOf({
          content: 'Manzanas',
          itemIds: ['apples'],
          quantity: 750,
          unit: 'GRAM',
        });

        expect(row.product).toEqual(
          expect.objectContaining({
            itemId: 'apples',
            price: { amount: money(2.49), per: 'catalog.per.KILOGRAM' },
          })
        );
      });

      it('draws the piece price of a kilo piece the catalog has not named', () => {
        const row = rowOf(
          { content: 'Queso', itemIds: ['cheese'] },
          { catalog: catalog({ itemOf: () => null }) }
        );

        expect(row.product).toEqual(
          expect.objectContaining({
            itemId: 'cheese',
            name: null,
            price: { amount: money(20.94), per: PER_UNIT },
          })
        );
      });
    });

    describe('a line nothing converts (velista 0227, section 3)', () => {
      const apples = (over: Partial<Line> = {}) =>
        rowOf({
          content: 'Manzanas',
          itemIds: ['apples'],
          quantity: 3,
          unit: 'UNIT',
          ...over,
        }).product;

      it('draws no price and no total, and asks what one weighs', () => {
        expect(apples()).toEqual(
          expect.objectContaining({
            price: null,
            total: null,
            pieceEstimatePrice: null,
            question: { unit: 'GRAM', of: 'piece' },
          })
        );
        // At nothing too: the row still has no price of its own.
        expect(apples({ quantity: 0 })).toEqual(
          expect.objectContaining({ price: null })
        );
      });

      it.each([
        ['DECIDE alone, approved', DECIDER, 'APPROVED', true],
        ['DECIDE alone, pending', DECIDER, 'PENDING', false],
        ['WRITE alone, approved', WRITER, 'APPROVED', false],
        ['WRITE alone, pending', WRITER, 'PENDING', true],
        ['WRITE and DECIDE, approved', BOTH, 'APPROVED', true],
        ['MANAGE, approved', ADMIN, 'APPROVED', true],
        ['READ alone', READ_ONLY, 'APPROVED', false],
      ] as const)(
        'asks whoever the server lets answer (backend 0299 F6): %s',
        (_who, permissions, approvalStatus, asked) => {
          const { product } = rowOf(
            {
              content: 'Manzanas',
              itemIds: ['apples'],
              quantity: 3,
              unit: 'UNIT',
              approvalStatus,
            },
            { caller: { permissions } }
          );

          expect(product).toEqual(
            expect.objectContaining({
              question: asked ? { unit: 'GRAM', of: 'piece' } : null,
            })
          );
        }
      );

      it('draws no price and asks nothing for a weight against a volume', () => {
        expect(apples({ unit: 'MILLILITER', quantity: 500 })).toEqual(
          expect.objectContaining({ price: null, total: null, question: null })
        );
      });

      it('prices the line at the estimate, marked, with the size it was given', () => {
        const row = rowOf(
          {
            content: 'Manzanas',
            itemIds: ['apples'],
            quantity: 3,
            unit: 'UNIT',
            pieceEstimate: { amount: 125, unit: 'GRAM' },
          },
          { catalog: catalog({ sizeOf: () => null }) }
        );

        expect(row.product).toEqual(
          expect.objectContaining({
            price: { amount: money(2.49), per: 'catalog.per.KILOGRAM' },
            total: expect.objectContaining({ estimated: true }),
            pieceEstimatePrice: expect.objectContaining({ per: PER_UNIT }),
            question: null,
            // The testing catalog answers a unit with its key.
            size: expect.stringContaining('about'),
          })
        );
      });
    });

    describe('a price of one reads "/ u" (velista 0198)', () => {
      function priceOf(lineOverrides: Partial<Line>) {
        const row = rowOf(lineOverrides);
        return row.product?.kind === 'shown' ? row.product.price : undefined;
      }

      it('gives a pack "/ u", a product by the kilo "/ kg" and a kilo piece "/ u"', () => {
        expect(priceOf({ content: 'Leche', itemIds: ['milk'] })).toEqual({
          amount: money(0.92),
          per: PER_UNIT,
        });
        expect(
          priceOf({
            content: 'Manzanas',
            itemIds: ['apples'],
            quantity: 750,
            unit: 'GRAM',
          })
        ).toEqual({ amount: money(2.49), per: 'catalog.per.KILOGRAM' });
        expect(
          priceOf({ content: 'Queso', itemIds: ['cheese'], unit: 'UNIT' })
        ).toEqual({ amount: money(20.94), per: PER_UNIT });
      });

      it('gives a product with no price no basis either', () => {
        expect(priceOf({ content: 'Pilas', itemIds: ['battery'] })).toBeNull();
      });

      it('reads "/ u" on a line that counts grams, since the price drawn is one pack or piece (ruling of 2026-11-23)', () => {
        // A pack counted in grams: 1200 g of a 500 g pack still draws one pack.
        expect(
          priceOf({
            content: 'Arroz',
            itemIds: ['rice'],
            quantity: 1200,
            unit: 'GRAM',
          })
        ).toEqual({ amount: money(1.2), per: PER_UNIT });
        // A kilo piece counted in grams draws its piece price.
        expect(
          priceOf({
            content: 'Queso',
            itemIds: ['cheese'],
            quantity: 1500,
            unit: 'GRAM',
          })
        ).toEqual({ amount: money(20.94), per: PER_UNIT });
      });

      it('keeps "/ L" on a product sold by the litre', () => {
        expect(
          priceOf({
            content: 'Aceite',
            itemIds: ['oil'],
            quantity: 2000,
            unit: 'MILLILITER',
          })
        ).toEqual({ amount: money(5.38), per: 'catalog.per.LITER' });
      });

      it('reads "/ u" after the price in both layouts and in the accessible name', () => {
        const row = rowOf(
          { content: 'Leche', itemIds: ['milk'], quantity: 2 },
          {
            catalog: catalog({
              translate: (key) => (key === PER_UNIT ? '/ u' : key),
            }),
          }
        );
        if (row.product?.kind !== 'shown' || row.product.price === null) {
          throw new Error('expected a priced product');
        }
        const facts = lineRowFacts(row.product);

        // The row of today draws `price.per` after the amount; the compact row's
        // second fact is the same words; both names join them with a space.
        expect(row.product.price).toEqual({ amount: money(0.92), per: '/ u' });
        expect(facts.unitPrice).toEqual(row.product.price);
        expect(priceWordsText(row.product.price)).toBe(`${money(0.92)} / u`);
      });

      for (const locale of ['en', 'es']) {
        it(`reads "/ u" in ${locale}.json`, () => {
          const json = JSON.parse(
            readFileSync(
              join(__dirname, '../../../ui/assets/i18n', `${locale}.json`),
              'utf8'
            )
          ) as { list: { row: { perUnit: string } } };

          expect(json.list.row.perUnit).toBe('/ u');
        });
      }
    });

    it('shows the cheapest of several products, and counts the others', () => {
      const row = rowOf({
        content: 'Leche',
        itemIds: ['milk-2', 'milk', 'milk-3'],
      });

      expect(row.product).toEqual(
        expect.objectContaining({
          itemId: 'milk',
          others: 2,
          price: { amount: money(0.92), per: PER_UNIT },
        })
      );
    });

    it('shows the favourite instead, starred', () => {
      const row = rowOf({
        content: 'Para el café de Marta',
        itemIds: ['milk', 'oat'],
        favoriteItemId: 'oat',
      });

      expect(row.product).toEqual(
        expect.objectContaining({
          itemId: 'oat',
          favorite: true,
          others: 1,
          price: { amount: money(2.15), per: PER_UNIT },
        })
      );
    });

    it('draws a line that is not named by its product', () => {
      const row = rowOf(
        { content: 'Tomate frito', named: false, itemIds: ['milk'] },
        { nameOfLine: () => ({ text: 'Leche semidesnatada', own: false }) }
      );

      expect(row.content).toBe('Leche semidesnatada');
      expect(row.named).toBe(false);
    });

    it('asks for a product on a line with none, when the reader may change it', () => {
      expect(rowOf({ content: 'Pan de molde', itemIds: [] }).product).toEqual({
        kind: 'none',
        canChoose: true,
      });
      expect(
        rowOf(
          { itemIds: [], approvalStatus: 'APPROVED' },
          { caller: { permissions: WRITER } }
        ).product
      ).toEqual({ kind: 'none', canChoose: true });
      expect(
        rowOf(
          { itemIds: [], approvalStatus: 'PENDING' },
          { caller: { permissions: WRITER } }
        ).product
      ).toEqual({ kind: 'none', canChoose: true });
      expect(
        rowOf({ itemIds: [] }, { caller: { permissions: READ_ONLY } }).product
      ).toEqual({ kind: 'none', canChoose: false });
    });

    it('says no price where nobody prices it', () => {
      const row = rowOf({ content: 'Pilas', itemIds: ['battery'] });

      expect(row.product).toEqual(
        expect.objectContaining({ itemId: 'battery', price: null })
      );
    });

    it('draws a bought line at zero with its product and its word', () => {
      const row = rowOf({
        content: 'Yogur natural',
        itemIds: ['milk'],
        quantity: 0,
        boughtCount: 1,
      });

      expect(row.settled).toBe(true);
      expect(row.indicators).toEqual(['bought']);
      expect(row.product?.kind).toBe('shown');
    });

    it('draws a line waiting for approval with its product', () => {
      const row = rowOf({
        content: 'Chocolate',
        itemIds: ['milk'],
        approvalStatus: 'PENDING',
      });

      expect(row.captionKey).toBe('list.line.awaitingApproval');
      expect(row.product?.kind).toBe('shown');
    });

    it('draws bones while the product has not loaded, and no product when the read failed', () => {
      expect(
        rowOf(
          { itemIds: ['milk'] },
          { catalog: catalog({ settled: () => false }) }
        ).product
      ).toEqual({ kind: 'loading' });
      expect(
        rowOf(
          { itemIds: ['gone'] },
          { catalog: catalog({ failed: () => true }) }
        ).product
      ).toEqual({ kind: 'unread' });
    });

    it('counts only the prices at the supermarket of the line', () => {
      const row = rowOf({
        itemIds: ['milk'],
        preferredSupermarketId: 'carrefour',
      });

      expect(row.product).toEqual(
        expect.objectContaining({ itemId: 'milk', price: null })
      );
    });

    it('orders A to Z on the name the row draws, a product name included (section 8)', () => {
      const state = loaded(
        select({
          catalog: catalog(),
          lines: [
            line({ id: 'zz', content: 'Zumo', position: 1 }),
            // Stored as "Tomate frito" and drawn by its product's name.
            line({
              id: 'unnamed',
              content: 'Tomate frito',
              named: false,
              itemIds: ['milk'],
              position: 2,
            }),
            line({ id: 'aa', content: 'Aceite', position: 3 }),
          ],
          nameOfLine: (current) =>
            current.named
              ? { text: current.content, own: true }
              : { text: 'Leche semidesnatada', own: false },
        })
      );

      const ordered = composeListView(
        state.lines,
        { ...DEFAULT_LIST_VIEW_STATE, order: 'alpha' },
        {
          query: '',
          locale: 'es',
          categoriesOf: () => [],
          productNamesOf: () => [],
          categoryNameOf: () => '',
        } as unknown as Parameters<typeof composeListView>[2]
      ).lines.map((row) => row.id);

      expect(ordered).toEqual(['aa', 'unnamed', 'zz']);
    });

    describe('what the list costs', () => {
      it('adds the quantity times the price of the lines still wanted', () => {
        const state = select({
          catalog: catalog(),
          lines: [
            line({ id: 'a', itemIds: ['milk'], quantity: 6, position: 1 }),
            line({ id: 'b', itemIds: ['oat'], quantity: 1, position: 2 }),
            line({ id: 'c', itemIds: ['milk'], quantity: 0, position: 3 }),
            line({ id: 'd', itemIds: ['battery'], quantity: 2, position: 4 }),
            line({ id: 'e', itemIds: [], quantity: 3, position: 5 }),
          ],
        });

        // 6 x 0,92 + 1 x 2,15.
        expect(loaded(state).header.cost).toBe('7,67 €');
      });

      it('adds the piece price of a kilo piece (velista 0179)', () => {
        const lines = [line({ itemIds: ['cheese'], quantity: 2 })];

        // 2 x 20,94, and never 2 x 13,42.
        expect(loaded(select({ catalog: catalog(), lines })).header.cost).toBe(
          '41,88 €'
        );
        // Also while the catalog has not named it: the piece price says what it is.
        expect(
          loaded(select({ catalog: catalog({ itemOf: () => null }), lines }))
            .header.cost
        ).toBe('41,88 €');
      });

      it('draws nothing with no priced line, and nothing without a catalog', () => {
        expect(
          loaded(
            select({
              catalog: catalog(),
              lines: [line({ itemIds: ['battery'], quantity: 2 })],
            })
          ).header.cost
        ).toBeNull();
        expect(loaded(select()).header.cost).toBeNull();
      });
    });
  });

  /**
   * The quantity and the history, which replaced the two state machines `0012` had
   * (velista plan 0043, section 3.2).
   *
   * The distinction this whole block exists for is between a line at zero that has
   * been bought and a line at zero that never has. They are the same quantity and they
   * are drawn differently, and `boughtCount` is the only thing that separates them,
   * which is why backend plan 0047 section 5 says "at least once" rather than testing
   * the quantity alone.
   */
  describe('what a quantity and a history say about a row (section 3.2)', () => {
    it('draws an ordinary wanted line with no indicator and no caption', () => {
      const row = loaded(select()).lines[0];

      expect(row).toMatchObject({
        settled: false,
        indicators: [],
        captionKey: null,
      });
    });

    it('marks a line at zero that has been bought, and never strikes it through', () => {
      const state = select({
        lines: [
          line({
            quantity: 0,
            boughtCount: 2,
            lastSettlementOutcome: 'BOUGHT',
          }),
        ],
      });

      expect(loaded(state).lines[0]).toMatchObject({
        settled: true,
        indicators: ['bought'],
        captionKey: null,
      });
    });

    it('says nothing at all about a line at zero that has never been bought', () => {
      // The never wanted case: somebody typed it and it has not been needed yet. It is
      // the same quantity as the row above and it reports nothing, which is the whole
      // reason the count is on the wire.
      const state = select({ lines: [line({ quantity: 0, boughtCount: 0 })] });

      expect(loaded(state).lines[0]).toMatchObject({
        settled: false,
        indicators: [],
      });
    });

    it('marks a line the shop did not have, and leaves it wanted', () => {
      const state = select({
        lines: [line({ quantity: 2, lastSettlementOutcome: 'NOT_AVAILABLE' })],
      });

      // Not having found something is not the same as no longer needing it, so the
      // quantity is untouched and the indicator is not a caption.
      expect(loaded(state).lines[0]).toMatchObject({
        quantity: 2,
        settled: false,
        indicators: ['notAvailable'],
        captionKey: null,
      });
    });

    it('carries two indicators at once, which is the case a single value could not', () => {
      // Missing last trip, wanted again, and somebody is out getting it now. This is
      // the ordinary combined row rather than a corner (section 3.3).
      const state = select({
        lines: [line({ quantity: 1, lastSettlementOutcome: 'NOT_AVAILABLE' })],
        claims: new Map([['ln-1', 'user-ana']]),
        nameOf: () => 'Ana',
      });

      expect(loaded(state).lines[0]).toMatchObject({
        indicators: ['notAvailable', 'claimed'],
        claimedBy: 'Ana',
      });
    });

    it('says somebody is buying it without naming a stranger', () => {
      const state = select({
        lines: [line()],
        claims: new Map([['ln-1', 'user-ana']]),
        nameOf: () => null,
      });

      expect(loaded(state).lines[0]).toMatchObject({
        indicators: ['claimed'],
        claimedBy: null,
      });
    });

    it('captions a line waiting for approval, whatever its history says', () => {
      const state = select({
        lines: [
          line({
            approvalStatus: 'PENDING',
            quantity: 0,
            boughtCount: 1,
            lastSettlementOutcome: 'BOUGHT',
          }),
        ],
      });

      // Approval wins the caption, and the indicator is drawn beside it rather than
      // instead of it: they are two different things now, which is what lets a row say
      // both (section 3.3).
      expect(loaded(state).lines[0]).toMatchObject({
        captionKey: 'list.line.awaitingApproval',
        indicators: ['bought'],
      });
    });

    it('keeps a turned down line on the list, quiet and last', () => {
      const state = select({
        lines: [
          line({ id: 'rejected', approvalStatus: 'REJECTED', position: 1 }),
          line({ id: 'ordinary', position: 2 }),
        ],
      });

      const ids = loaded(state).lines.map((row) => row.id);
      expect(ids).toEqual(['ordinary', 'rejected']);
      expect(loaded(state).lines[1]).toMatchObject({
        captionKey: 'list.line.rejected',
      });
    });

    it('orders everything else by position', () => {
      const state = select({
        lines: [
          line({ id: 'c', position: 9 }),
          line({ id: 'a', position: 1 }),
          line({ id: 'b', position: 5 }),
        ],
      });

      expect(loaded(state).lines.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    });
  });

  // Plan 0030, section 3. Four membership tests on the set the server sent, and nothing
  // inferred from a zone role or from a refusal.
  describe('the abilities, from the permission set', () => {
    function abilities(permissions: readonly ListPermission[]) {
      return loaded(select({ caller: { permissions } })).abilities;
    }

    it('reads an empty set as read only, and says so once', () => {
      // The deliberate inversion of the old optimism (section 3.2). An absent or
      // unreadable `myPermissions` arrives here as the empty set for this reason.
      expect(abilities([])).toEqual({
        canWrite: false,
        canDecide: false,
        canComment: false,
        canManage: false,
        readOnly: true,
      });
    });

    it('reads READ alone the same way', () => {
      expect(abilities(READ_ONLY).readOnly).toBe(true);
    });

    it('gives a writer the composer and not the tick', () => {
      expect(abilities(WRITER)).toMatchObject({
        canWrite: true,
        canDecide: false,
        readOnly: false,
      });
    });

    it('gives a decider the tick and not the composer', () => {
      expect(abilities(DECIDER)).toMatchObject({
        canWrite: false,
        canDecide: true,
      });
    });

    it('lets both of them comment, and a reader not', () => {
      // The new restriction, and a visible removal for anybody holding READER today
      // (section 3.1). `comment.add` follows WRITE or DECIDE now.
      expect(abilities(WRITER).canComment).toBe(true);
      expect(abilities(DECIDER).canComment).toBe(true);
      expect(abilities(READ_ONLY).canComment).toBe(false);
    });

    it('does not read MANAGE as any of the other three', () => {
      // Backend plan 0036's call site table is what the server enforces: `line.add`
      // asks for WRITE and `comment.add` for WRITE or DECIDE. Widening these would draw
      // a composer the server refuses every use of, which is what rule G2 forbids.
      // What MANAGE really buys is per row, and the edit and delete specs below have it.
      expect(abilities(['READ', 'MANAGE'])).toMatchObject({
        canWrite: false,
        canDecide: false,
        canComment: false,
        canManage: true,
        readOnly: false,
      });
    });

    it('takes no notice of who created the list', () => {
      // The creator's power is an ordinary access row now (backend plan 0036, section
      // 2.5), so their id decides nothing here and a group admin can revoke it.
      const state = select({
        list: list({ createdByUserId: ME, myPermissions: READ_ONLY }),
        caller: { permissions: READ_ONLY },
      });

      expect(loaded(state).abilities.canManage).toBe(false);
    });

    it('drops an unrecognised permission rather than defaulting it', () => {
      // The mapper owns that (rule D4), and this is the half of it this function has to
      // agree with: a set it did not fully understand still answers for what it did.
      const state = select({
        caller: {
          permissions: ['READ', 'WRITE', 'TELEPORT'] as ListPermission[],
        },
      });

      expect(loaded(state).abilities).toMatchObject({
        canWrite: true,
        canDecide: false,
        canManage: false,
      });
    });
  });

  // Acceptance items 1, 2, 3, 5 and 6. One caller per description, and the whole row
  // asserted rather than one field of it, because the failure these guard against is a
  // control left on screen beside the ones that were correctly removed.
  describe('what a row offers, per permission (section 4)', () => {
    const pending = line({ approvalStatus: 'PENDING' });
    const rejected = line({ approvalStatus: 'REJECTED' });
    const missing = line({ lastSettlementOutcome: 'NOT_AVAILABLE' });

    function row(
      permissions: readonly ListPermission[],
      lines: readonly Line[] = [line()]
    ) {
      return loaded(select({ caller: { permissions }, lines })).lines[0];
    }

    /** What the detail sheet offers this caller for one line (velista plan 0083). */
    function offered(
      permissions: readonly ListPermission[],
      candidate: Line = line()
    ) {
      const abilities = selectAbilities(permissions);
      return {
        actions: actionsFor(candidate, abilities),
        editScope: editScopeFor(candidate, abilities),
      };
    }

    it('leaves a read-only caller the conversation and nothing else', () => {
      // Section 3.1: a reader keeps reading the comments. What they lose is the
      // composer inside them, which is the comments sheet's business.
      expect(row(READ_ONLY)).toMatchObject({
        // **A reader's row opens**, which is the change (velista plan 0043, section
        // 5.1). The tap used to be the tick, so it followed `DECIDE` and a reader's
        // rows sat there not answering; it opens what the app knows about the thing
        // now, and knowing is not a permission.
        interactive: true,
        // What they still may not do is move the number.
        adjustable: false,
        decidable: false,
        restorable: false,
      });
      expect(offered(READ_ONLY)).toEqual({
        actions: ['comments'],
        editScope: null,
      });
    });

    it('gives a writer a pending line to edit and delete, and no reel', () => {
      // The two halves come apart here for the first time: the row opens, and the
      // number does not move. That is the caller the page's one notice is for.
      expect(row(WRITER, [pending])).toMatchObject({
        interactive: true,
        adjustable: false,
        decidable: false,
      });
      expect(offered(WRITER, pending)).toEqual({
        actions: ['edit', 'comments', 'delete'],
        editScope: 'full',
      });
    });

    it('lets a writer edit and delete a turned down line too', () => {
      expect(offered(WRITER, rejected)).toEqual({
        actions: ['edit', 'comments', 'delete'],
        editScope: 'full',
      });
    });

    it('lets a writer fix an approved line, without giving them its number', () => {
      // Plan 0066, section 2. It used to be nothing at all, which landed on the person
      // who typed "Mile" on a list that approves lines by itself and could not fix it.
      // The number is still not theirs: that is what the group agreed to.
      expect(offered(WRITER)).toEqual({
        actions: ['edit', 'comments'],
        editScope: 'content',
      });
    });

    it('gives a decider the reel, the decisions, and no edit on a pending row', () => {
      expect(row(DECIDER, [pending])).toMatchObject({
        interactive: true,
        adjustable: true,
        decidable: true,
      });
      // No marking control of any kind, which is section 1.1: saying the shop did not
      // have something is a thing you say afterwards, from the detail sheet.
      expect(offered(DECIDER, pending)).toEqual({
        actions: ['comments'],
        editScope: null,
      });
    });

    it('gives a decider no fields on an approved row either, and keeps the reel', () => {
      // `DECIDE` is a separate permission from `WRITE` rather than a larger one, and
      // the server refuses this caller an approved line's content exactly as it
      // refuses them a pending one's (backend plan 0076, section 4.1). Offering the
      // fields here would draw a save that is a 403. What they keep is the reel,
      // which asks `canDecide` on its own.
      expect(offered(DECIDER)).toEqual({
        actions: ['comments'],
        editScope: null,
      });
      expect(row(DECIDER).adjustable).toBe(true);
    });

    it('gives a caller holding both every field on an approved row', () => {
      // Plan 0066, section 2, and the reason the reversion is exempted for them: they
      // reach the same end state anyway by un-approving, editing and approving again,
      // which needs the `WRITE` that makes the edit possible in the first place.
      expect(offered(BOTH)).toEqual({
        actions: ['edit', 'comments'],
        editScope: 'full',
      });
    });

    it('offers a read only caller no edit on any approval state', () => {
      for (const candidate of [line(), pending, rejected]) {
        expect(offered(READ_ONLY, candidate).editScope).toBeNull();
      }
    });

    it('never lets a decider delete an approved line', () => {
      expect(offered(DECIDER).actions).not.toContain('delete');
      expect(offered(BOTH).actions).not.toContain('delete');
    });

    it('gives a list admin every field of every line, and the delete', () => {
      expect(row(ADMIN)).toMatchObject({ interactive: true, adjustable: true });
      expect(offered(ADMIN)).toEqual({
        actions: ['edit', 'comments', 'delete'],
        editScope: 'full',
      });
      expect(offered(ADMIN, pending).editScope).toBe('full');
    });

    it('keeps the edit scope and the edit entry in step, on every combination', () => {
      // The detail sheet draws its fields from one and nothing else reads the other,
      // so the two answers must agree rather than be trusted to.
      for (const permissions of [READ_ONLY, WRITER, DECIDER, BOTH, ADMIN]) {
        for (const candidate of [line(), pending, rejected, missing]) {
          const one = offered(permissions, candidate);
          expect(one.actions.includes('edit')).toBe(one.editScope !== null);
        }
      }
    });

    it('carries no menu on any row, for anybody (velista plan 0083)', () => {
      for (const permissions of [READ_ONLY, WRITER, DECIDER, BOTH, ADMIN]) {
        for (const candidate of [line(), pending, rejected, missing]) {
          const one = row(permissions, [candidate]);
          expect('actions' in one).toBe(false);
          expect('editScope' in one).toBe(false);
        }
      }
    });
  });

  describe('deciding a suggested line', () => {
    const awaiting = line({ approvalStatus: 'PENDING' });

    it('offers the two decisions on a waiting line, to DECIDE', () => {
      const state = select({
        lines: [awaiting],
        caller: { permissions: DECIDER },
      });

      expect(loaded(state).lines[0].decidable).toBe(true);
    });

    it('offers them to a writer, who is not the one deciding', () => {
      const state = select({
        lines: [awaiting],
        caller: { permissions: WRITER },
      });

      expect(loaded(state).lines[0].decidable).toBe(false);
    });

    it('offers a way to put a turned down line back', () => {
      const state = select({
        lines: [line({ approvalStatus: 'REJECTED' })],
        caller: { permissions: DECIDER },
      });

      expect(loaded(state).lines[0]).toMatchObject({
        decidable: false,
        restorable: true,
      });
    });

    it('does not offer a decision on a line that is already settled', () => {
      expect(loaded(select()).lines[0]).toMatchObject({
        decidable: false,
        restorable: false,
      });
    });
  });

  describe('a write in flight (section 3.3)', () => {
    it('marks the row pending and leaves it interactive', () => {
      // A second tap supersedes the first. Blocking it would make the app feel slow
      // on exactly the connection it was designed for.
      const state = select({
        writes: new Map([
          ['ln-1', { outcome: 'pending', error: null, byUserId: null }],
        ]),
      });

      expect(loaded(state).lines[0]).toMatchObject({
        write: 'pending',
        interactive: true,
      });
    });

    it('says the role changed under a refused approval, not that the list is read only (plan 0228)', () => {
      const error = new GatewayError({
        code: 'forbidden',
        status: 403,
        correlationId: 'c1',
      });
      const state = select({
        writes: new Map([
          [
            'ln-1',
            {
              outcome: 'failed',
              error,
              operation: 'lines.decide',
              byUserId: null,
            },
          ],
        ]),
      });

      expect(loaded(state).lines[0].failure).toEqual({
        key: 'list.error.roleChanged',
        text: null,
        kind: 'refused',
      });
    });

    it('says why a write failed, and to open the line when it can pass later (plan 0228)', () => {
      const failed = (error: unknown) =>
        loaded(
          select({
            writes: new Map([
              ['ln-1', { outcome: 'failed', error, byUserId: null }],
            ]),
          })
        ).lines[0].failure;

      expect(failed(new NetworkError('c1', 'lines.quantity'))).toEqual({
        key: 'list.line.failed',
        text: null,
        kind: 'retry',
      });
      expect(
        failed(
          new GatewayError({
            code: 'forbidden',
            status: 403,
            correlationId: 'c1',
          })
        )
      ).toEqual({ key: 'list.error.readOnly', text: null, kind: 'refused' });
      expect(loaded(select()).lines[0].failure).toBeNull();
    });

    it('names whoever overwrote a row, when the name resolves', () => {
      const state = select({
        writes: new Map([
          [
            'ln-1',
            { outcome: 'overwritten', error: null, byUserId: 'user-toni' },
          ],
        ]),
        nameOf: (userId) => (userId === 'user-toni' ? 'Toni' : null),
      });

      expect(loaded(state).lines[0]).toMatchObject({
        write: 'overwritten',
        overwrittenBy: 'Toni',
      });
    });

    it('leaves the name null rather than showing an id', () => {
      const state = select({
        writes: new Map([
          [
            'ln-1',
            { outcome: 'overwritten', error: null, byUserId: 'user-gone' },
          ],
        ]),
      });

      expect(loaded(state).lines[0].overwrittenBy).toBeNull();
    });

    it('reports no write state at all for an untouched row', () => {
      expect(loaded(select()).lines[0].write).toBe('none');
    });
  });

  // Acceptance item 7, and plan 0030 section 5. The page passes `autoApproveLines` to
  // `LineStore.addLine`, which builds the placeholder with the approval the server is
  // about to give it, so it has to reach the loaded state at all.
  describe('the list configuration the page has to hand down', () => {
    it('carries the list auto-approve setting through', () => {
      const state = select({ list: list({ autoApproveLines: true }) });

      expect(loaded(state).autoApproveLines).toBe(true);
    });

    it('answers false while the list itself has not landed', () => {
      // The safe direction: a placeholder drawn PENDING and corrected to APPROVED is a
      // row settling down, and the reverse is an approve button flashing.
      expect(loaded(select({ list: undefined })).autoApproveLines).toBe(false);
    });
  });

  describe('the comment count', () => {
    it('is undefined when the client has never seen the comments', () => {
      // Nothing on the wire carries one: `LineView` has no such field. A confident
      // zero on a line with nine comments would be worse than nothing.
      expect(loaded(select()).lines[0].commentCount).toBeUndefined();
    });

    it('is the number the client actually counted', () => {
      const state = select({ commentCounts: new Map([['ln-1', 3]]) });

      expect(loaded(state).lines[0].commentCount).toBe(3);
    });
  });

  describe('the states that are not the list', () => {
    it('reports an empty list as loaded rather than as its own state', () => {
      const state = select({ lines: [] });

      expect(loaded(state).empty).toBe(true);
    });

    it('reports the page gone before anything else', () => {
      // Ahead of the error branch: a caller whose access was withdrawn should read
      // the sentence about that rather than a generic failure.
      const state = select({ gone: true, errorKey: 'list.error.failed' });

      expect(state).toEqual({ kind: 'gone' });
    });

    it('carries the correlation id through an error', () => {
      const state = select({
        errorKey: 'list.error.notAvailable',
        correlationId: 'ref-1',
      });

      expect(state).toEqual({
        kind: 'error',
        messageKey: 'list.error.notAvailable',
        correlationId: 'ref-1',
      });
    });

    it('says the list is not live when the room was refused', () => {
      const state = select({ live: false });

      expect(loaded(state).header.live).toBe(false);
    });
  });
});

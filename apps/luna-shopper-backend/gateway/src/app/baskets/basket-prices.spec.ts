import {
  BASKET_PATTERNS,
  BasketKind,
  BasketRowState,
  BasketRowUsualState,
  BasketStatus,
  ITEM_PATTERNS,
  LineApprovalStatus,
  ParticipantKind,
  PriceSourceKind,
  SECTION_PATTERNS,
  SUPERMARKET_LOCATION_PATTERNS,
  SUPERMARKET_PATTERNS,
  UnitOfMeasure,
  type BasketLinePick,
  type BasketParticipantContext,
  type BasketParticipantView,
  type BasketPriceChoice,
  type BasketRowView,
  type BasketView,
  type CatalogScopeView,
  type ItemSectionsAtLocationView,
  type ItemView,
  type ShopAvailabilityView,
} from '@portfolio/luna-shopper/contracts';
import { CatalogSuggestService } from '../catalog/catalog-suggest.service';
import type { ShopperSelection } from '../catalog/scope-resolution.service';
import { BasketCatalogService } from './basket-catalog.service';
import { BasketController, BasketLiveController } from './basket.controller';
import { SettlePriceService } from './settle-price.service';

/**
 * What a basket row costs, and where (plan 0066, sections 3 to 5).
 *
 * The composition these tests drive is {@link BasketCatalogService}, which plan
 * 0136 moved out of the participant controller with nothing about it changed
 * except where it reads the rows from, and it is reached here through
 * `BasketController.get`, the `GET /v1/baskets/:id` that replaced
 * `GET /v1/baskets/:id/basket`. The spec moved with the composition it
 * proves; the rules it proves are the same ones.
 *
 * The basket read carries two things a client may ignore entirely: a `bestOffer`
 * on every product, and a description of every scope those offers name. Every
 * test here is about the rules that make that safe rather than about the
 * numbers, which are catalog's and are proven there:
 *
 * - **the scope is the basket's, never the reader's**, and failing to price is
 *   never failing to read (section 3);
 * - **the price reaches everybody and the shop reaches only a reader the basket
 *   says may have it** (section 5, and plan 0136 section 2 for who that is).
 */

const BASKET_ID = 'b4b1f0e2-1f5a-4c2e-9a4d-6f0e2b7c1d33';
const OWNER = 'u-owner';
const PROFILE = 'prof-home';
const SCOPE_A = 'scope-a';
const SCOPE_B = 'scope-b';

const participant = (
  overrides: Partial<BasketParticipantContext> = {}
): BasketParticipantContext => ({
  participantId: 'p-1',
  basketId: BASKET_ID,
  kind: ParticipantKind.GUEST,
  userId: null,
  ...overrides,
});

/** The reader's own participant row, as core hands it back on the view. */
const me: BasketParticipantView = {
  id: 'p-1',
  kind: ParticipantKind.GUEST,
  displayName: null,
  username: null,
  guestNumber: 1,
  userId: null,
  shareLinkId: null,
};

/**
 * One row of one line, counting as one product, or as none (plan 0201).
 *
 * `productId` is the one product a row names, which is where `optionIds` went:
 * the composition reads exactly this field, so a row is all the fixture needs
 * to be.
 */
const row = (
  lineId: string,
  productId: string | null,
  itemIds: string[] = productId ? [productId] : []
): BasketRowView => ({
  rowKey: lineId,
  content: 'Milk',
  productId,
  left: 2,
  bought: 0,
  asked: 2,
  boughtElsewhere: 0,
  state: BasketRowState.WANTED,
  note: null,
  noteAt: null,
  mark: null,
  awaitingApproval: false,
  touchedBy: null,
  touchedAt: null,
  entries: [
    {
      lineId,
      content: 'Milk',
      itemIds,
      favoriteItemId: null,
      canWrite: false,
      left: 2,
      bought: 0,
      asked: 2,
      boughtElsewhere: 0,
      state: BasketRowState.WANTED,
      approvalStatus: LineApprovalStatus.APPROVED,
      version: 1,
      skipped: false,
      closed: false,
      act: null,
      tripItemId: null,
      demandEditable: true,
      commentCount: null,
      preferredSupermarketId: null,
      canChooseSupermarket: false,
    },
  ],
  usual: null,
});

/**
 * The basket core answers with: three rows, one product each.
 *
 * `servesLocations` is the flag **core** decides and the gateway obeys: it is a
 * fact about the reader that arrives on the view, not something the gateway can
 * work out from the participant it was handed.
 */
const basketView = (
  servesLocations: boolean,
  rows: BasketRowView[] = [
    row('l1', 'i-hacendado'),
    row('l2', 'i-pascual'),
    row('l3', 'i-unpriced'),
  ]
): BasketView => ({
  id: BASKET_ID,
  kind: BasketKind.GENERATED,
  name: null,
  status: BasketStatus.OPEN,
  createdAt: '2026-09-01T08:00:00.000Z',
  rows,
  categories: [],
  lists: [],
  commentLists: [],
  participants: [],
  me,
  progress: {
    done: 0,
    unavailable: 0,
    total: rows.length,
    pending: rows.length,
  },
  truncated: false,
  servesLocations,
  unseenChangeCount: 0,
  newestUnseenChangeId: null,
  supermarketLocationId: null,
});

const item = (id: string, offer: ItemView['bestOffer']): ItemView => ({
  id,
  name: { en: id, es: id },
  brand: null,
  imageUrl: null,
  imageSource: null,
  imageSupermarketId: null,
  ownImageUrl: null,
  images: [],
  sku: null,
  ean: null,
  eans: [],
  unitSize: 1,
  categories: [
    {
      id: 'c-milk',
      parentId: 'c-dairy-and-eggs',
      slug: 'milk',
      name: { en: 'Milk', es: 'Leche' },
    },
  ],
  defaultUnit: UnitOfMeasure.LITER,
  productGroupId: null,
  bestOffer: offer,
});

const offer = (itemId: string, priceScopeId: string, price: number) => ({
  itemId,
  priceScopeId,
  price,
  currency: 'EUR',
  unitPrice: price,
  unitPriceLabel: 'EUR/L',
  observedAt: '2026-09-01T06:00:00.000Z',
  sourceKind: PriceSourceKind.OFFICIAL_WEB,
  stale: false,
});

/** A Mercadona shop in the scope every offer below comes from. */
const location = (id: string, address: string) => ({
  id,
  supermarketId: 'mercadona',
  priceScopeId: SCOPE_A,
  priceScopeIds: [SCOPE_A],
  label: null,
  address,
  city: 'Córdoba',
  country: 'ES',
  postalCode: '14008',
  latitude: null,
  longitude: null,
  externalRef: null,
  externalProvider: null,
});

/** The shop of that scope, as the basket names it. */
const named = (id: string, address: string) => ({
  supermarketLocationId: id,
  label: null,
  address,
  city: 'Córdoba',
  postalCode: '14008',
});

/** The resolution the basket's profile reaches: two scopes, one chain each. */
const resolution = (): CatalogScopeView => ({
  priceScopeIds: [SCOPE_A, SCOPE_B],
  scopes: [
    {
      priceScopeId: SCOPE_A,
      supermarketId: 'mercadona',
      postalCode: '14008',
      origin: 'POSTAL_CODE',
      approximate: false,
    },
    {
      priceScopeId: SCOPE_B,
      supermarketId: 'carrefour',
      postalCode: '14008',
      origin: 'POSTAL_CODE',
      approximate: false,
    },
  ],
  coverage: [{ postalCode: '14008', served: true }],
  approximate: false,
  profileId: PROFILE,
  explicit: false,
});

interface World {
  /** What the basket says about this reader (plan 0136, section 2). */
  readonly servesLocations?: boolean;
  /** What catalog answers the priced lookup with, or a throw. */
  readonly items?: ItemView[] | 'throws';
  /** What the resolver answers with. */
  readonly resolves?: CatalogScopeView;
  /**
   * The profile core answers with, null for a basket composed before plan 0078.
   *
   * A run scoped by hand used to answer null here, which is why no basket
   * velista created ever showed a price. Since plan 0078 core answers the
   * snapshot's `pricingProfileId`, so only a basket older than that plan is
   * unpriced.
   */
  readonly profileId?: string | null;
  /** What the basket's profile refuses (plan 0064), or a throw. */
  readonly refuses?: ShopperSelection | 'throws';
  /** The shop the basket was started at (plan 0163), null for none. */
  readonly basketShop?: string | null;
  /** What catalog answers about a shop (plan 0163), or a throw. */
  readonly shop?: ShopAvailabilityView | 'throws';
  /** What catalog answers the sections rule with (plan 0167), or a throw. */
  readonly sections?: ItemSectionsAtLocationView | 'throws';
  /**
   * The lines core says need a price to know their product (plan 0201), or a
   * throw. None by default, which is a basket whose every line has one
   * product, a favourite or a buy in this trip.
   */
  readonly choices?: BasketPriceChoice[] | 'throws';
  /** The rows core answers, given the picks it was sent. */
  readonly rows?: (picks: BasketLinePick[]) => BasketRowView[];
}

/** Refusing nothing, which is the default every test but two runs with. */
const refusesNothing = (): ShopperSelection => ({
  profileId: PROFILE,
  postalCodes: ['14008'],
  excludedSupermarketIds: [],
  excludedSupermarketLocationIds: [],
});

function build(world: World = {}) {
  const calls: { subject: string; payload: unknown }[] = [];
  const send = jest.fn(async (subject: string, payload: unknown) => {
    calls.push({ subject, payload });
    switch (subject) {
      case BASKET_PATTERNS.get:
      case BASKET_PATTERNS.live:
        return {
          ...basketView(
            world.servesLocations ?? false,
            world.rows?.((payload as { picks?: BasketLinePick[] }).picks ?? [])
          ),
          supermarketLocationId: world.basketShop ?? null,
        };
      case BASKET_PATTERNS.priceChoices:
      case BASKET_PATTERNS.livePriceChoices:
        if (world.choices === 'throws') {
          throw new Error('core slow');
        }
        return {
          basketId: BASKET_ID,
          participantId: 'p-1',
          lines: world.choices ?? [],
        };
      case BASKET_PATTERNS.searchScope:
        return {
          ownerUserId: OWNER,
          profileId: world.profileId === undefined ? PROFILE : world.profileId,
          // The actor's flag, carried on the same answer since plan 0143 so
          // that a settle can decide whether it may record a shop without
          // reading a whole basket for one boolean.
          servesLocations: world.servesLocations ?? false,
          supermarketLocationId: world.basketShop ?? null,
        };
      case SUPERMARKET_LOCATION_PATTERNS.shopAvailability:
        if (world.shop === 'throws' || world.shop === undefined) {
          throw new Error('catalog does not know that shop');
        }
        return world.shop;
      case SECTION_PATTERNS.itemsAtLocation:
        if (world.sections === 'throws' || world.sections === undefined) {
          throw new Error('catalog cannot answer the sections rule');
        }
        return world.sections;
      case ITEM_PATTERNS.getMany:
        if (world.items === 'throws') {
          throw new Error('catalog unreachable');
        }
        return {
          // Only the products that were asked for, as catalog answers.
          items: (
            world.items ?? [
              item('i-hacendado', offer('i-hacendado', SCOPE_A, 0.95)),
              item('i-pascual', offer('i-pascual', SCOPE_A, 1.15)),
              item('i-unpriced', null),
            ]
          ).filter((found) =>
            (payload as { ids: string[] }).ids.includes(found.id)
          ),
        };
      case SUPERMARKET_PATTERNS.list:
        return {
          items: [
            { id: 'mercadona', name: { en: 'Mercadona', es: 'Mercadona' } },
            { id: 'carrefour', name: { en: 'Carrefour', es: 'Carrefour' } },
          ],
          nextCursor: null,
        };
      case SUPERMARKET_LOCATION_PATTERNS.search:
        // Plan 0213: every chain's shops in the profile's codes, at once.
        return {
          items: [
            location('loc-tejares', 'Ronda de los Tejares 32'),
            location('loc-lagartijo', 'Avenida del Gran Capitán 5'),
          ].map((found) => ({
            location: found,
            supermarket: { id: 'mercadona' },
            excluded: false,
            excludedChain: false,
          })),
          nextCursor: null,
        };
      default:
        throw new Error(`unexpected subject ${subject}`);
    }
  });

  const describe = jest.fn(async () => world.resolves ?? resolution());
  const forShops = jest.fn(async (): Promise<ShopperSelection> => {
    if (world.refuses === 'throws') {
      throw new Error('core slow');
    }
    return world.refuses ?? refusesNothing();
  });

  // One NATS fake behind both: the controller reads the basket with it and the
  // composition reads catalog with it, which is the whole of the wiring under
  // test here.
  const catalog = new BasketCatalogService(
    { send } as never,
    {
      describe,
      forShops,
    } as never,
    // The real helper over the same fake: naming a scope's chain is part of
    // what this file proves, and plan 0161 moved it there.
    new CatalogSuggestService({ send } as never)
  );
  // The settle price service is not what this file proves (plan 0143 has its
  // own spec), and the controller needs one to be constructed.
  const controller = new BasketController(
    { send } as never,
    catalog,
    new SettlePriceService({ send } as never, { describe } as never)
  );

  const lookups = () =>
    calls
      .filter((call) => call.subject === ITEM_PATTERNS.getMany)
      .map(
        (call) =>
          call.payload as {
            ids: string[];
            priceScopeIds?: string[];
            offers?: string;
          }
      );
  const locationReads = () =>
    calls
      .filter((call) => call.subject === SUPERMARKET_LOCATION_PATTERNS.search)
      .map((call) => call.payload as { postalCodes: string[]; userId: string });

  const live = new BasketLiveController({ send } as never, catalog);

  return {
    controller,
    live,
    send,
    calls,
    describe,
    forShops,
    lookups,
    locationReads,
  };
}

describe('GET /v1/baskets/:id: prices (plan 0066)', () => {
  it("prices against the basket's profile, never the reader's (section 3)", async () => {
    const { controller, describe, lookups } = build();

    // A registered participant with an account and, presumably, a profile of
    // their own. Nothing about them reaches the resolver.
    await controller.get(
      participant({ kind: ParticipantKind.REGISTERED, userId: 'u-stranger' }),
      BASKET_ID
    );

    expect(describe).toHaveBeenCalledTimes(1);
    expect(describe).toHaveBeenCalledWith(OWNER, { profileId: PROFILE });
    expect(lookups()).toEqual([
      {
        ids: ['i-hacendado', 'i-pascual', 'i-unpriced'],
        priceScopeIds: [SCOPE_A, SCOPE_B],
        // Plan 0109, section 3: every scope's offer, so the screen can answer
        // "what does this shop charge" as well as "what will this cost".
        offers: 'all',
      },
    ]);
  });

  it('answers the basket unpriced when the profile resolves to nothing (section 3.1)', async () => {
    const { controller, lookups } = build({
      // The ordinary path, not the `catch`: since plan 0069 an empty profile
      // resolves to no scopes rather than raising, so this arrives as a view
      // with nothing in it and the read carries on.
      resolves: {
        priceScopeIds: [],
        scopes: [],
        coverage: [],
        approximate: false,
        profileId: PROFILE,
        explicit: false,
      },
    });

    const result = await controller.get(participant(), BASKET_ID);

    // No scopes on the lookup, so catalog answers names with no `bestOffer`
    // key, exactly as before; and no scope descriptions, because there is
    // nothing to describe. The read itself is untouched.
    expect(lookups()).toEqual([
      { ids: ['i-hacendado', 'i-pascual', 'i-unpriced'] },
    ]);
    expect(result.id).toBe(BASKET_ID);
    expect(result.scopes).toEqual([]);
  });

  it('answers the basket unpriced for a basket composed before plan 0078', async () => {
    const { controller, describe, lookups } = build({ profileId: null });

    const result = await controller.get(participant(), BASKET_ID);

    expect(describe).not.toHaveBeenCalled();
    expect(lookups()[0]).not.toHaveProperty('priceScopeIds');
    expect(result.scopes).toEqual([]);
  });

  it('answers the basket with no products, and the chains quoting nothing, when the products cannot be read', async () => {
    const { controller } = build({ items: 'throws' });

    const result = await controller.get(participant(), BASKET_ID);

    // Failing to price, or to name, is never failing to read: the rows are the
    // basket and a shopper in an aisle keeps them. The profile's chains are
    // still named (plan 0213), and none quotes a product that was not read.
    expect(result.id).toBe(BASKET_ID);
    expect(result.products).toEqual([]);
    expect(
      result.scopes.map((scope) => [scope.priceScopeId, scope.quotesBasket])
    ).toEqual([
      [SCOPE_A, false],
      [SCOPE_B, false],
    ]);
    expect(result.scopesIncomplete).toBe(false);
  });

  it('gives a guest the chain and no shops (section 5)', async () => {
    const { controller, locationReads } = build({ servesLocations: false });

    const result = await controller.get(
      participant({ kind: ParticipantKind.GUEST }),
      BASKET_ID
    );

    expect(result.scopes).toEqual([
      {
        priceScopeId: SCOPE_A,
        supermarketId: 'mercadona',
        supermarketName: { en: 'Mercadona', es: 'Mercadona' },
        locations: [],
        quotesBasket: true,
      },
      {
        priceScopeId: SCOPE_B,
        supermarketId: 'carrefour',
        supermarketName: { en: 'Carrefour', es: 'Carrefour' },
        locations: [],
        quotesBasket: false,
      },
    ]);
    // Not fetched and then dropped: never asked for. The address is the
    // owner's geography and a guest's read has no business reaching it.
    expect(locationReads()).toEqual([]);
  });

  it('gives a reader the basket serves locations to the chain and its shops', async () => {
    const { controller, locationReads } = build({ servesLocations: true });

    // Plan 0136, section 2: what decides is `BasketView.servesLocations`, which
    // core answers for the owner and for every person the owner **named**. It
    // is not a fact the gateway can derive from the participant it holds, and
    // being `REGISTERED` and writing every covered list is not enough on its
    // own. So this reader has an account and still gets shops only because the
    // view says so.
    const result = await controller.get(
      participant({ kind: ParticipantKind.REGISTERED, userId: 'u-named' }),
      BASKET_ID
    );

    expect(result.scopes).toHaveLength(2);
    expect(result.scopes[0].supermarketName.en).toBe('Mercadona');
    expect(result.scopes[0].locations).toEqual([
      named('loc-tejares', 'Ronda de los Tejares 32'),
      named('loc-lagartijo', 'Avenida del Gran Capitán 5'),
    ]);
    // Carrefour has no shop in the profile's codes, so it lists none.
    expect(result.scopes[1].locations).toEqual([]);
    // The shops in the profile's codes, read once as the owner: the profile
    // behind them is the owner's, whoever is looking (plan 0213).
    expect(locationReads()).toEqual([
      expect.objectContaining({ postalCodes: ['14008'], userId: OWNER }),
    ]);
  });

  it('answers the same scope JSON since the chain naming moved (plan 0161)', async () => {
    const { controller } = build({ servesLocations: true });

    const result = await controller.get(
      participant({ kind: ParticipantKind.OWNER, userId: OWNER }),
      BASKET_ID
    );

    // Serialized, so the key order is checked as well as the keys: the chain
    // half now comes from the helper the dropdown shares, and the wire must not
    // tell.
    expect(JSON.stringify(result.scopes)).toBe(
      JSON.stringify([
        {
          priceScopeId: SCOPE_A,
          supermarketId: 'mercadona',
          supermarketName: { en: 'Mercadona', es: 'Mercadona' },
          locations: [
            named('loc-tejares', 'Ronda de los Tejares 32'),
            named('loc-lagartijo', 'Avenida del Gran Capitán 5'),
          ],
          // Plan 0213: after the shops, so the keys before it did not move.
          quotesBasket: true,
        },
        {
          priceScopeId: SCOPE_B,
          supermarketId: 'carrefour',
          supermarketName: { en: 'Carrefour', es: 'Carrefour' },
          locations: [],
          quotesBasket: false,
        },
      ])
    );
  });

  it('describes every scope of the profile, the quoted ones first (plan 0213)', async () => {
    // The profile resolves to two scopes; every offer came from the first.
    const { controller } = build({ servesLocations: true });

    const result = await controller.get(
      participant({ kind: ParticipantKind.OWNER, userId: OWNER }),
      BASKET_ID
    );

    expect(
      result.scopes.map((scope) => [scope.priceScopeId, scope.quotesBasket])
    ).toEqual([
      [SCOPE_A, true],
      [SCOPE_B, false],
    ]);
  });

  it("never names a shop the basket's profile switched off (section 4)", async () => {
    const { controller, forShops } = build({
      servesLocations: true,
      refuses: {
        ...refusesNothing(),
        excludedSupermarketLocationIds: ['loc-tejares'],
      },
    });

    const result = await controller.get(
      participant({ kind: ParticipantKind.OWNER, userId: OWNER }),
      BASKET_ID
    );

    // The refusals are the basket's, asked for by the basket's profile, exactly
    // as the prices are.
    expect(forShops).toHaveBeenCalledWith(OWNER, { profileId: PROFILE });
    expect(result.scopes[0].locations).toEqual([
      named('loc-lagartijo', 'Avenida del Gran Capitán 5'),
    ]);
  });

  it('hides every shop of a chain refused whole (plan 0064, section 2.1)', async () => {
    const { controller, locationReads } = build({
      servesLocations: true,
      refuses: {
        ...refusesNothing(),
        excludedSupermarketIds: ['mercadona'],
      },
    });

    const result = await controller.get(
      participant({ kind: ParticipantKind.OWNER, userId: OWNER }),
      BASKET_ID
    );

    // The chain still names the price, because the price is real and came from
    // a resolution made before the chain was refused. Its shops are refused
    // to catalog on the one read of the profile's shops, and dropped here too.
    expect(result.scopes[0].supermarketName.en).toBe('Mercadona');
    expect(result.scopes[0].locations).toEqual([]);
    expect(locationReads()).toEqual([
      expect.objectContaining({ excludedSupermarketIds: ['mercadona'] }),
    ]);
  });

  it('does not ask what a reader who sees no shops has refused', async () => {
    const { controller, forShops, locationReads } = build({
      servesLocations: false,
    });

    // A registered participant who arrived by a link. Plan 0136, section 2 is
    // explicit that a link visitor is served the chain and the price scope and
    // never a street address, guest **or** registered, so the refusals that
    // only ever trim a shop list are a round trip nobody will read.
    await controller.get(
      participant({ kind: ParticipantKind.REGISTERED, userId: 'u-visitor' }),
      BASKET_ID
    );

    expect(forShops).not.toHaveBeenCalled();
    expect(locationReads()).toEqual([]);
  });

  it('keeps the shops when the refusals cannot be read', async () => {
    const { controller } = build({
      servesLocations: true,
      refuses: 'throws',
    });

    const result = await controller.get(
      participant({ kind: ParticipantKind.OWNER, userId: OWNER }),
      BASKET_ID
    );

    // A preference that cannot be applied is not a disclosure: `servesLocations`
    // already decided this reader may see the shops, so core being slow costs
    // an excluded shop staying on the list rather than costing the address.
    expect(result.scopes[0].locations).toHaveLength(2);
  });

  it('asks for no refusals for a basket composed before plan 0078', async () => {
    const { controller, forShops } = build({
      servesLocations: true,
      profileId: null,
    });

    const result = await controller.get(
      participant({ kind: ParticipantKind.OWNER, userId: OWNER }),
      BASKET_ID
    );

    // Naming none would resolve the owner's default profile, whose opinions
    // about shops are not the ones this basket was composed against.
    expect(forShops).not.toHaveBeenCalled();
    expect(result.scopes).toEqual([]);
  });

  it('keeps the prices when the scopes cannot be named', async () => {
    const { controller, send } = build();
    send.mockImplementation(async (subject: string) => {
      if (subject === SUPERMARKET_PATTERNS.list) {
        throw new Error('catalog slow');
      }
      if (subject === BASKET_PATTERNS.get) {
        return basketView(false);
      }
      if (subject === BASKET_PATTERNS.searchScope) {
        return { ownerUserId: OWNER, profileId: PROFILE };
      }
      return {
        items: [item('i-hacendado', offer('i-hacendado', SCOPE_A, 0.95))],
      };
    });

    const result = await controller.get(participant(), BASKET_ID);

    // A price with no place is a smaller answer and still the answer to "how
    // much". The client is written to resolve a scope id to nothing.
    expect(result.products[0].bestOffer?.price).toBe(0.95);
    expect(result.scopes).toEqual([]);
    // Plan 0213: and it says so, rather than reading as a profile with no
    // chains.
    expect(result.scopesIncomplete).toBe(true);
  });
});

/**
 * Every scope's price, on the read the whole screen is built on (plan 0109,
 * section 3).
 *
 * The cheapest offer answers "what will this cost" and cannot answer "what does
 * this shop charge", so a shop filter built on it drops every product a chain
 * stocks but is dearer at. The read asks catalog for all of them, and the two
 * things that have to hold are that nothing else about the read moved, and that
 * a scope reaching the client on `offers` alone is still named.
 */
describe('GET /v1/baskets/:id: every shop (plan 0109)', () => {
  /** A product quoted by both scopes, cheaper at the first. */
  const quotedTwice = (): ItemView => ({
    ...item('i-hacendado', offer('i-hacendado', SCOPE_A, 0.95)),
    offers: [
      offer('i-hacendado', SCOPE_A, 0.95),
      offer('i-hacendado', SCOPE_B, 1.15),
    ],
  });

  it('carries every scope on every product, cheapest first and still on bestOffer', async () => {
    const { controller } = build({
      items: [quotedTwice(), { ...item('i-unpriced', null), offers: [] }],
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(result.products[0].offers?.map((row) => row.priceScopeId)).toEqual([
      SCOPE_A,
      SCOPE_B,
    ]);
    expect(result.products[0].bestOffer?.priceScopeId).toBe(SCOPE_A);
    // A product nothing quotes says so with an empty list rather than by being
    // absent: the row still has a name to draw.
    expect(result.products[1].offers).toEqual([]);
  });

  it('names a chain that quotes a product without ever being the cheapest', async () => {
    // The whole reason the read was widened. `i-pascual` is dearer at Carrefour
    // than the Mercadona product beside it, so no `bestOffer` on this basket
    // names Carrefour at all, and a scopes array read off `bestOffer` would
    // leave the client a price with no shop behind it.
    const { controller } = build({
      servesLocations: false,
      items: [
        quotedTwice(),
        {
          ...item('i-pascual', offer('i-pascual', SCOPE_A, 1.15)),
          offers: [
            offer('i-pascual', SCOPE_A, 1.15),
            offer('i-pascual', SCOPE_B, 1.35),
          ],
        },
      ],
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(result.scopes.map((scope) => scope.priceScopeId)).toEqual([
      SCOPE_A,
      SCOPE_B,
    ]);
    expect(result.scopes.map((scope) => scope.supermarketName.en)).toEqual([
      'Mercadona',
      'Carrefour',
    ]);
  });

  it('describes every scope of the profile, quoting nothing, when no scope quoted anything (plan 0213)', async () => {
    const { controller } = build({
      items: [{ ...item('i-unpriced', null), offers: [] }],
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(
      result.scopes.map((scope) => [scope.priceScopeId, scope.quotesBasket])
    ).toEqual([
      [SCOPE_A, false],
      [SCOPE_B, false],
    ]);
  });

  it('asks for the cheapest alone when the basket resolves to no scopes', async () => {
    const { controller, lookups } = build({
      resolves: {
        priceScopeIds: [],
        scopes: [],
        coverage: [],
        approximate: false,
        profileId: PROFILE,
        explicit: false,
      },
    });

    await controller.get(participant(), BASKET_ID);

    // A lookup that prices nothing has no offers to list, so the unpriced
    // request is exactly the one it always was.
    expect(lookups()[0]).not.toHaveProperty('offers');
  });
});

/**
 * The read at a shop (plan 0163, sections 2 and 3).
 *
 * A shop is named by the basket, else by `locationId`. With one, catalog is
 * asked once for the shop's stack and the stored availability of the basket's
 * products, the shop's quoted scope joins the scopes the read prices at, and
 * every product carries `atShop`. The owner's profile is not consulted for
 * any of it: a shop outside the owner's postal codes is priced like one inside.
 */
describe('GET /v1/baskets/:id at a shop (plan 0163)', () => {
  /** A LIDL shop in Madrid, which the Córdoba profile never resolves. */
  const FAR_SHOP = '5c7e9a1b-3d5f-4a7b-9c1d-3e5f7a9b1c3d';
  const FAR_STORE = 'scope-far-store';
  const FAR_REGION = 'scope-far-region';
  const OTHER_SHOP = '9b1c3d5c-7e9a-4a7b-9c1d-3e5f7a9b1c3d';

  const farShop = (
    availability: ShopAvailabilityView['availability'] = [],
    postalCode = '28013'
  ): ShopAvailabilityView => ({
    location: {
      id: FAR_SHOP,
      supermarketId: 'lidl',
      priceScopeId: FAR_STORE,
      priceScopeIds: [FAR_STORE, FAR_REGION],
      label: { en: 'Lidl Gran Vía', es: 'Lidl Gran Vía' },
      address: 'Gran Vía 1',
      city: 'Madrid',
      country: 'ES',
      postalCode,
      postalCodeSource: null,
      latitude: null,
      longitude: null,
      externalRef: null,
      externalProvider: null,
      footprintM2: null,
      sections: [],
    },
    supermarket: {
      id: 'lidl',
      name: { en: 'Lidl', es: 'Lidl' },
      logoUrl: null,
    } as ShopAvailabilityView['supermarket'],
    availability,
  });

  /** Every product priced at the profile, and two of them at the far shop. */
  const pricedEverywhere = (): ItemView[] => [
    {
      ...item('i-hacendado', offer('i-hacendado', SCOPE_A, 0.95)),
      offers: [
        offer('i-hacendado', SCOPE_A, 0.95),
        offer('i-hacendado', FAR_STORE, 1.05),
      ],
    },
    {
      ...item('i-pascual', offer('i-pascual', SCOPE_A, 1.15)),
      offers: [
        offer('i-pascual', SCOPE_A, 1.15),
        offer('i-pascual', FAR_STORE, 1.25),
      ],
    },
    { ...item('i-unpriced', null), offers: [] },
  ];

  it('prices a shop outside the owner’s profile at that shop’s scope stack', async () => {
    const { controller, lookups } = build({
      servesLocations: true,
      shop: farShop(),
      items: pricedEverywhere(),
    });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: FAR_SHOP,
    });

    // The shop's quoted scope joins the owner's, so catalog prices it too.
    expect(lookups()[0].priceScopeIds).toEqual([SCOPE_A, SCOPE_B, FAR_STORE]);
    const [hacendado, pascual, unpriced] = result.products;
    expect(hacendado.atShop).toEqual({
      priceScopeId: FAR_STORE,
      price: 1.05,
      currency: 'EUR',
      available: null,
    });
    expect(pascual.atShop?.price).toBe(1.25);
    // No price at the shop is a null price and no scope, never a guess.
    expect(unpriced.atShop).toEqual({
      priceScopeId: null,
      price: null,
      currency: null,
      available: null,
    });
    // The shop is named in `scopes`, so a client can draw it even though no
    // scope of the owner's profile lists it.
    const far = result.scopes.find((scope) => scope.priceScopeId === FAR_STORE);
    expect(far).toEqual({
      priceScopeId: FAR_STORE,
      supermarketId: 'lidl',
      supermarketName: { en: 'Lidl', es: 'Lidl' },
      supermarketLogoUrl: null,
      locations: [
        {
          supermarketLocationId: FAR_SHOP,
          label: { en: 'Lidl Gran Vía', es: 'Lidl Gran Vía' },
          address: 'Gran Vía 1',
          city: 'Madrid',
          postalCode: '28013',
          sections: [],
        },
      ],
      // The shop's quoted scope quotes the product priced there.
      quotesBasket: true,
    });
    // A `LIVE` or unlocked basket has no shop of its own to name.
    expect(result.shop).toBeNull();
  });

  it('asks catalog for the shop alone before the rows, then for the shop and every product the rows name', async () => {
    const { controller, send } = build({ shop: farShop() });

    await controller.get(participant(), BASKET_ID, { locationId: FAR_SHOP });

    const asked = send.mock.calls.filter(
      ([subject]) => subject === SUPERMARKET_LOCATION_PATTERNS.shopAvailability
    );
    expect(asked).toEqual([
      // The chain, which core needs on the row read (plan 0165).
      [
        SUPERMARKET_LOCATION_PATTERNS.shopAvailability,
        { supermarketLocationId: FAR_SHOP, itemIds: [] },
      ],
      [
        SUPERMARKET_LOCATION_PATTERNS.shopAvailability,
        {
          supermarketLocationId: FAR_SHOP,
          itemIds: ['i-hacendado', 'i-pascual', 'i-unpriced'],
        },
      ],
    ]);
  });

  it('answers atShop.available as stored: true, false, and null with no row', async () => {
    const { controller } = build({
      shop: farShop([
        { itemId: 'i-hacendado', available: true },
        { itemId: 'i-pascual', available: false },
      ]),
      items: pricedEverywhere(),
    });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: FAR_SHOP,
    });

    expect(
      result.products.map((product) => [product.id, product.atShop?.available])
    ).toEqual([
      ['i-hacendado', true],
      ['i-pascual', false],
      // No row for this shop: unknown, and never read off the chain.
      ['i-unpriced', null],
    ]);
  });

  it('answers a row the shop holds with a null value as null', async () => {
    const { controller } = build({
      shop: farShop([{ itemId: 'i-hacendado', available: null }]),
      items: pricedEverywhere(),
    });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: FAR_SHOP,
    });

    expect(result.products[0].atShop?.available).toBeNull();
  });

  it('carries atShop null on every product, and no shop, when the read has none', async () => {
    const { controller, send } = build({ items: pricedEverywhere() });

    const result = await controller.get(participant(), BASKET_ID);

    expect(result.products.every((product) => product.atShop === null)).toBe(
      true
    );
    expect(result.shop).toBeNull();
    expect(send.mock.calls.map(([subject]) => subject)).not.toContain(
      SUPERMARKET_LOCATION_PATTERNS.shopAvailability
    );
  });

  it('reads a basket started at a shop at that shop, and names it', async () => {
    const { controller } = build({
      basketShop: FAR_SHOP,
      shop: farShop([], '14008'),
      items: pricedEverywhere(),
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(result.supermarketLocationId).toBe(FAR_SHOP);
    expect(result.products[0].atShop?.priceScopeId).toBe(FAR_STORE);
    expect(result.shop).toEqual({
      id: FAR_SHOP,
      supermarketId: 'lidl',
      supermarketName: { en: 'Lidl', es: 'Lidl' },
      supermarketLogoUrl: null,
      label: { en: 'Lidl Gran Vía', es: 'Lidl Gran Vía' },
      address: 'Gran Vía 1',
      city: 'Madrid',
      postalCode: '14008',
      // The profile's codes are 14008, so this shop is in it (section 3).
      inProfile: true,
      sections: [],
    });
  });

  it('says a basket’s shop is outside the profile when its postal code is', async () => {
    const { controller } = build({
      basketShop: FAR_SHOP,
      shop: farShop(),
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(result.shop?.inProfile).toBe(false);
  });

  it('accepts the basket’s own shop named again', async () => {
    const { controller } = build({ basketShop: FAR_SHOP, shop: farShop() });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: FAR_SHOP,
    });

    expect(result.shop?.id).toBe(FAR_SHOP);
  });

  it('refuses another shop on a basket started at one, with 409 basket_shop_locked', async () => {
    const { controller, lookups } = build({
      basketShop: FAR_SHOP,
      shop: farShop(),
    });

    await expect(
      controller.get(participant(), BASKET_ID, { locationId: OTHER_SHOP })
    ).rejects.toMatchObject({ code: 'basket_shop_locked' });
    // Refused before catalog is asked anything.
    expect(lookups()).toEqual([]);
  });

  it('keeps the read when catalog cannot name the shop, and draws no shop half', async () => {
    const { controller } = build({ shop: 'throws' });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: FAR_SHOP,
    });

    expect(result.id).toBe(BASKET_ID);
    expect(result.products.every((product) => product.atShop === null)).toBe(
      true
    );
  });

  describe('the read names its chain to core (plan 0165)', () => {
    const coreReads = (calls: { subject: string; payload: unknown }[]) =>
      calls
        .filter(
          (call) =>
            call.subject === BASKET_PATTERNS.get ||
            call.subject === BASKET_PATTERNS.live
        )
        .map((call) => call.payload);

    it('sends the chain of the shop the read names', async () => {
      const { controller, calls } = build({ shop: farShop() });

      await controller.get(participant(), BASKET_ID, { locationId: FAR_SHOP });

      expect(coreReads(calls)).toEqual([
        { basketId: BASKET_ID, participantId: 'p-1', supermarketId: 'lidl' },
      ]);
      // The chain is learned before the rows are read, not after.
      const subjects = calls.map((call) => call.subject);
      expect(
        subjects.indexOf(SUPERMARKET_LOCATION_PATTERNS.shopAvailability)
      ).toBeLessThan(subjects.indexOf(BASKET_PATTERNS.get));
    });

    it('sends the chain of the basket’s own shop when the read names none', async () => {
      const { controller, calls } = build({
        basketShop: FAR_SHOP,
        shop: farShop(),
      });

      await controller.get(participant(), BASKET_ID);

      expect(coreReads(calls)).toEqual([
        { basketId: BASKET_ID, participantId: 'p-1', supermarketId: 'lidl' },
      ]);
    });

    it('sends no chain when the read has no shop, and asks catalog nothing about one', async () => {
      const { controller, calls } = build();

      await controller.get(participant(), BASKET_ID);

      expect(coreReads(calls)).toEqual([
        { basketId: BASKET_ID, participantId: 'p-1' },
      ]);
      expect(calls.map((call) => call.subject)).not.toContain(
        SUPERMARKET_LOCATION_PATTERNS.shopAvailability
      );
    });

    it('sends no chain when catalog cannot name the shop, and still reads', async () => {
      const { controller, calls } = build({ shop: 'throws' });

      const result = await controller.get(participant(), BASKET_ID, {
        locationId: FAR_SHOP,
      });

      expect(coreReads(calls)).toEqual([
        { basketId: BASKET_ID, participantId: 'p-1' },
      ]);
      expect(result.id).toBe(BASKET_ID);
    });

    it('asks core whose basket it is once per read, not twice', async () => {
      const { controller, calls } = build({ shop: farShop() });

      await controller.get(participant(), BASKET_ID, { locationId: FAR_SHOP });

      expect(
        calls.filter((call) => call.subject === BASKET_PATTERNS.searchScope)
      ).toHaveLength(1);
    });

    it('refuses another shop before reading the rows', async () => {
      const { controller, calls } = build({
        basketShop: FAR_SHOP,
        shop: farShop(),
      });

      await expect(
        controller.get(participant(), BASKET_ID, { locationId: OTHER_SHOP })
      ).rejects.toMatchObject({ code: 'basket_shop_locked' });
      expect(coreReads(calls)).toEqual([]);
    });

    it('sends the chain of the device’s shop on the permanent basket', async () => {
      const { live, calls } = build({ shop: farShop() });

      await live.live({ userId: OWNER } as never, { locationId: FAR_SHOP });

      expect(coreReads(calls)).toEqual([
        { userId: OWNER, supermarketId: 'lidl' },
      ]);
    });

    it('sends no chain on the permanent basket read with no shop', async () => {
      const { live, calls } = build();

      await live.live({ userId: OWNER } as never);

      expect(coreReads(calls)).toEqual([{ userId: OWNER }]);
    });

    it('passes core’s `usual` through untouched', async () => {
      const { controller, send } = build({ shop: farShop() });
      const usual = { state: BasketRowUsualState.HERE, bought: 2, of: 6 };
      const inner = send.getMockImplementation();
      send.mockImplementation(async (subject: string, payload: unknown) => {
        const answer = await inner?.(subject, payload);
        if (subject !== BASKET_PATTERNS.get) {
          return answer;
        }
        const view = answer as BasketView;
        return {
          ...view,
          rows: view.rows.map((row) => ({ ...row, usual })),
        } as never;
      });

      const result = await controller.get(participant(), BASKET_ID, {
        locationId: FAR_SHOP,
      });

      expect(result.rows[0].usual).toEqual(usual);
    });
  });
});

describe('GET /v1/baskets/:id at a shop: its sections (plan 0167)', () => {
  const SHOP = '5c7e9a1b-3d5f-4a7b-9c1d-3e5f7a9b1c3d';
  const PIZZAS = 's-pizzas';
  const FROZEN = 's-frozen';

  const shop = (): ShopAvailabilityView => ({
    location: {
      id: SHOP,
      supermarketId: 'mercadona',
      priceScopeId: SCOPE_A,
      priceScopeIds: [SCOPE_A],
      label: null,
      address: 'Ronda de los Tejares 32',
      city: 'Córdoba',
      country: 'ES',
      postalCode: '14008',
      postalCodeSource: null,
      latitude: null,
      longitude: null,
      externalRef: null,
      externalProvider: null,
      footprintM2: null,
      sections: [],
    },
    supermarket: {
      id: 'mercadona',
      name: { en: 'Mercadona', es: 'Mercadona' },
    } as ShopAvailabilityView['supermarket'],
    availability: [],
  });

  // No `source` and no `PINNED` step: the sections are the shop's own, and a
  // product is in one only through a category (plan 0200).
  const rule = (): ItemSectionsAtLocationView => ({
    items: [
      { itemId: 'i-hacendado', sectionIds: [PIZZAS], step: 'COVERED' },
      { itemId: 'i-pascual', sectionIds: [PIZZAS, FROZEN], step: 'COVERED' },
      { itemId: 'i-unpriced', sectionIds: [], step: 'NONE' },
    ],
  });

  it('carries sectionIds on every product, from one call for the whole read', async () => {
    const { controller, calls } = build({ shop: shop(), sections: rule() });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: SHOP,
    });

    expect(
      result.products.map((product) => [product.id, product.sectionIds])
    ).toEqual([
      ['i-hacendado', [PIZZAS]],
      ['i-pascual', [PIZZAS, FROZEN]],
      // Catalog answered and nothing holds it: an answer, drawn under its
      // own categories.
      ['i-unpriced', []],
    ]);
    const asked = calls.filter(
      (call) => call.subject === SECTION_PATTERNS.itemsAtLocation
    );
    expect(asked).toEqual([
      {
        subject: SECTION_PATTERNS.itemsAtLocation,
        payload: {
          supermarketLocationId: SHOP,
          itemIds: ['i-hacendado', 'i-pascual', 'i-unpriced'],
        },
      },
    ]);
  });

  it('reads the sections of the basket’s own shop when the read names none', async () => {
    const { controller, calls } = build({
      basketShop: SHOP,
      shop: shop(),
      sections: rule(),
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(result.products[0].sectionIds).toEqual([PIZZAS]);
    expect(
      calls.filter((call) => call.subject === SECTION_PATTERNS.itemsAtLocation)
    ).toHaveLength(1);
  });

  it('leaves sectionIds absent, not empty, when catalog cannot answer the rule', async () => {
    const { controller } = build({ shop: shop(), sections: 'throws' });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: SHOP,
    });

    // The read still answers, shop half included.
    expect(result.products).toHaveLength(3);
    expect(result.products[0].atShop).not.toBeNull();
    for (const product of result.products) {
      expect(product).not.toHaveProperty('sectionIds');
    }
  });

  it('leaves sectionIds absent on a read with no shop, and asks nothing about sections', async () => {
    const { controller, calls } = build({ sections: rule() });

    const result = await controller.get(participant(), BASKET_ID);

    for (const product of result.products) {
      expect(product).not.toHaveProperty('sectionIds');
    }
    expect(calls.map((call) => call.subject)).not.toContain(
      SECTION_PATTERNS.itemsAtLocation
    );
  });

  it('carries sectionIds on the permanent basket read at the device’s shop', async () => {
    const { live } = build({ shop: shop(), sections: rule() });

    const result = await live.live({ userId: OWNER } as never, {
      locationId: SHOP,
    });

    expect(result.products[1].sectionIds).toEqual([PIZZAS, FROZEN]);
  });
});

/**
 * The cheapest product of a line, chosen before the rows are read (plan 0201,
 * section 1).
 *
 * A row is a product, and a line with several products and no favourite counts
 * as the cheapest of them. Core holds no price, so the read asks core which
 * lines need one, prices them here and hands core a pick for each. What is
 * proven here is the sequence and the rules around it. The choice itself is
 * `basket-picks.spec.ts`, and the comparison is the basket rules'.
 */
describe('GET /v1/baskets/:id: the product of a line (plan 0201)', () => {
  const SHOP = '5c7e9a1b-3d5f-4a7b-9c1d-3e5f7a9b1c3d';
  const SHOP_SCOPE = 'scope-shop';

  /** A line with two products and no favourite: the dearer one comes first. */
  const MILK: BasketPriceChoice = {
    lineId: 'l1',
    itemIds: ['i-pascual', 'i-hacendado'],
  };

  /** A shop on a scope of its own, which the profile does not resolve. */
  const shop = (): ShopAvailabilityView =>
    ({
      location: {
        id: SHOP,
        supermarketId: 'lidl',
        priceScopeId: SHOP_SCOPE,
        priceScopeIds: [SHOP_SCOPE],
        label: null,
        address: 'Gran Vía 1',
        city: 'Madrid',
        postalCode: '28013',
        sections: [],
      },
      supermarket: { id: 'lidl', name: { en: 'Lidl', es: 'Lidl' } },
      availability: [],
    }) as unknown as ShopAvailabilityView;

  /**
   * Hacendado is the cheaper one at home and the dearer one at the shop, and
   * the cheapest of all has no price at the shop.
   */
  const priced = (): ItemView[] => [
    {
      ...item('i-hacendado', offer('i-hacendado', SCOPE_A, 0.95)),
      offers: [
        offer('i-hacendado', SCOPE_A, 0.95),
        offer('i-hacendado', SHOP_SCOPE, 1.3),
      ],
    },
    {
      ...item('i-pascual', offer('i-pascual', SCOPE_A, 1.15)),
      offers: [
        offer('i-pascual', SCOPE_A, 1.15),
        offer('i-pascual', SHOP_SCOPE, 1.05),
      ],
    },
    {
      ...item('i-bargain', offer('i-bargain', SCOPE_A, 0.2)),
      offers: [offer('i-bargain', SCOPE_A, 0.2)],
    },
    { ...item('i-unpriced', null), offers: [] },
  ];

  /**
   * Core's rows for the picks it was sent: the milk line counts as its pick,
   * or as its first product with none, and a second line has one product.
   */
  const rows = (picks: BasketLinePick[]): BasketRowView[] => [
    row(
      'l1',
      picks.find((pick) => pick.lineId === 'l1')?.itemId ?? MILK.itemIds[0],
      MILK.itemIds
    ),
    row('l3', 'i-unpriced'),
  ];

  const coreRead = (calls: { subject: string; payload: unknown }[]) =>
    calls.find(
      (call) =>
        call.subject === BASKET_PATTERNS.get ||
        call.subject === BASKET_PATTERNS.live
    )?.payload as { picks?: BasketLinePick[] };

  it('asks core which lines need a price, prices them, and sends the picks with the read', async () => {
    const { controller, calls } = build({
      choices: [MILK],
      items: priced(),
      rows,
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(
      calls.find((call) => call.subject === BASKET_PATTERNS.priceChoices)
        ?.payload
    ).toEqual({ basketId: BASKET_ID, participantId: 'p-1' });
    expect(coreRead(calls)).toEqual({
      basketId: BASKET_ID,
      participantId: 'p-1',
      picks: [{ lineId: 'l1', itemId: 'i-hacendado' }],
    });
    // Asked, priced, then read: core needs the picks to build the rows.
    const subjects = calls.map((call) => call.subject);
    expect(subjects.indexOf(BASKET_PATTERNS.priceChoices)).toBeLessThan(
      subjects.indexOf(ITEM_PATTERNS.getMany)
    );
    expect(subjects.indexOf(ITEM_PATTERNS.getMany)).toBeLessThan(
      subjects.indexOf(BASKET_PATTERNS.get)
    );
    // The product of every row, and nothing else: the dearer milk is a
    // product of the line and not of any row.
    expect(result.products.map((product) => product.id)).toEqual([
      'i-hacendado',
      'i-unpriced',
    ]);
  });

  it('prices nothing and sends no picks when no line needs a price', async () => {
    const { controller, calls, lookups } = build();

    await controller.get(participant(), BASKET_ID);

    expect(coreRead(calls)).toEqual({
      basketId: BASKET_ID,
      participantId: 'p-1',
    });
    // The one lookup of the composition, after the rows.
    expect(lookups()).toHaveLength(1);
    const subjects = calls.map((call) => call.subject);
    expect(subjects.indexOf(BASKET_PATTERNS.get)).toBeLessThan(
      subjects.indexOf(ITEM_PATTERNS.getMany)
    );
  });

  it('reuses the products it priced, and asks catalog only for the others', async () => {
    const { controller, lookups, describe, calls } = build({
      choices: [MILK],
      items: priced(),
      rows,
    });

    await controller.get(participant(), BASKET_ID);

    expect(lookups()).toEqual([
      {
        ids: ['i-pascual', 'i-hacendado'],
        priceScopeIds: [SCOPE_A, SCOPE_B],
        offers: 'all',
      },
      // The milk was read already. Only the other row's product is asked for.
      { ids: ['i-unpriced'], priceScopeIds: [SCOPE_A, SCOPE_B], offers: 'all' },
    ]);
    // Nothing else is asked a second time either.
    expect(describe).toHaveBeenCalledTimes(1);
    expect(
      calls.filter((call) => call.subject === BASKET_PATTERNS.searchScope)
    ).toHaveLength(1);
  });

  it('asks catalog once when the priced lines hold every product of the rows', async () => {
    const { controller, lookups } = build({
      choices: [MILK],
      items: priced(),
      rows: (picks) => rows(picks).slice(0, 1),
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(lookups()).toHaveLength(1);
    expect(result.products.map((product) => product.id)).toEqual([
      'i-hacendado',
    ]);
    expect(result.products[0].offers).toHaveLength(2);
  });

  it('counts only the prices of the shop when the read has one', async () => {
    const { controller, calls, lookups } = build({
      choices: [
        { lineId: 'l1', itemIds: ['i-hacendado', 'i-bargain', 'i-pascual'] },
      ],
      items: priced(),
      shop: shop(),
      rows,
    });

    await controller.get(participant(), BASKET_ID, { locationId: SHOP });

    // Hacendado is cheaper at home and the bargain is cheapest anywhere. At
    // the shop pascual is the cheapest, and the bargain has no price there.
    expect(coreRead(calls).picks).toEqual([
      { lineId: 'l1', itemId: 'i-pascual' },
    ]);
    // Read at the scopes the composition prices at, so its products are
    // reused.
    expect(lookups()[0].priceScopeIds).toEqual([SCOPE_A, SCOPE_B, SHOP_SCOPE]);
  });

  it('counts the prices of the basket’s own shop, with no locationId', async () => {
    const { controller, calls } = build({
      choices: [MILK],
      items: priced(),
      basketShop: SHOP,
      shop: shop(),
      rows,
    });

    await controller.get(participant(), BASKET_ID);

    expect(coreRead(calls).picks).toEqual([
      { lineId: 'l1', itemId: 'i-pascual' },
    ]);
  });

  it('sends no pick for a line no product of which has a price at the shop', async () => {
    const { controller, calls } = build({
      choices: [{ lineId: 'l1', itemIds: ['i-bargain', 'i-unpriced'] }],
      items: priced(),
      shop: shop(),
      rows,
    });

    await controller.get(participant(), BASKET_ID, { locationId: SHOP });

    // Core then counts the line as its first product.
    expect(coreRead(calls)).not.toHaveProperty('picks');
  });

  it('sends no picks at a shop catalog cannot name, and never the prices of home', async () => {
    const { controller, calls } = build({
      choices: [MILK],
      items: priced(),
      shop: 'throws',
      rows,
    });

    const result = await controller.get(participant(), BASKET_ID, {
      locationId: SHOP,
    });

    expect(coreRead(calls)).not.toHaveProperty('picks');
    expect(result.id).toBe(BASKET_ID);
  });

  it.each([
    ['catalog cannot answer the prices', { items: 'throws' as const }],
    ['core cannot say which lines need one', { choices: 'throws' as const }],
    ['the basket has no profile to price with', { profileId: null }],
    [
      'the profile resolves to no scopes',
      {
        resolves: {
          priceScopeIds: [],
          scopes: [],
          coverage: [],
          approximate: false,
          profileId: PROFILE,
          explicit: false,
        },
      },
    ],
  ])(
    'sends no picks and reads the basket anyway when %s',
    async (_n, world) => {
      const { controller, calls } = build({
        choices: [MILK],
        items: priced(),
        rows,
        ...world,
      });

      const result = await controller.get(participant(), BASKET_ID);

      expect(coreRead(calls)).not.toHaveProperty('picks');
      // Failing to price is never failing to read.
      expect(result.id).toBe(BASKET_ID);
      expect(result.rows.map((found) => found.productId)).toEqual([
        'i-pascual',
        'i-unpriced',
      ]);
    }
  );

  it('sends no picks when core cannot say whose basket it is', async () => {
    const { controller, calls, send } = build({
      choices: [MILK],
      items: priced(),
      rows,
    });
    const inner = send.getMockImplementation();
    send.mockImplementation(async (subject: string, payload: unknown) => {
      if (subject === BASKET_PATTERNS.searchScope) {
        throw new Error('core slow');
      }
      return inner?.(subject, payload) as never;
    });

    const result = await controller.get(participant(), BASKET_ID);

    expect(coreRead(calls)).not.toHaveProperty('picks');
    expect(result.id).toBe(BASKET_ID);
  });

  it('asks for the prices in batches under the limit of the lookup', async () => {
    const many = Array.from({ length: 501 }, (_, at) => `i-${at}`);
    const { controller, lookups, calls } = build({
      choices: [{ lineId: 'l1', itemIds: many }],
      items: [
        // The last product, alone in the second batch, is the cheapest.
        {
          ...item('i-0', offer('i-0', SCOPE_A, 2)),
          offers: [offer('i-0', SCOPE_A, 2)],
        },
        {
          ...item('i-500', offer('i-500', SCOPE_A, 1)),
          offers: [offer('i-500', SCOPE_A, 1)],
        },
      ],
      rows: (picks) => [row('l1', picks[0]?.itemId ?? 'i-0', many)],
    });

    await controller.get(participant(), BASKET_ID);

    expect(lookups().map((lookup) => lookup.ids.length)).toEqual([500, 1]);
    expect(coreRead(calls).picks).toEqual([{ lineId: 'l1', itemId: 'i-500' }]);
  });

  describe('on the permanent basket', () => {
    it('learns the basket and the reader from core, then prices and sends the picks', async () => {
      const { live, calls } = build({
        choices: [MILK],
        items: priced(),
        rows,
      });

      const result = await live.live({ userId: OWNER } as never);

      // The first question creates the basket and names it.
      expect(calls[0]).toEqual({
        subject: BASKET_PATTERNS.livePriceChoices,
        payload: { userId: OWNER },
      });
      // The scopes are the owner's, asked for the basket core named, and
      // asked once: the composition reuses the answer.
      expect(
        calls.filter((call) => call.subject === BASKET_PATTERNS.searchScope)
      ).toEqual([
        {
          subject: BASKET_PATTERNS.searchScope,
          payload: { basketId: BASKET_ID, participantId: 'p-1' },
        },
      ]);
      expect(coreRead(calls)).toEqual({
        userId: OWNER,
        picks: [{ lineId: 'l1', itemId: 'i-hacendado' }],
      });
      expect(result.products.map((product) => product.id)).toEqual([
        'i-hacendado',
        'i-unpriced',
      ]);
    });

    it('counts only the prices of the shop the device chose', async () => {
      const { live, calls } = build({
        choices: [MILK],
        items: priced(),
        shop: shop(),
        rows,
      });

      await live.live({ userId: OWNER } as never, { locationId: SHOP });

      expect(coreRead(calls)).toEqual({
        userId: OWNER,
        supermarketId: 'lidl',
        picks: [{ lineId: 'l1', itemId: 'i-pascual' }],
      });
    });

    it('prices nothing when no line needs a price, and still asks the scopes once', async () => {
      const { live, calls, lookups } = build();

      await live.live({ userId: OWNER } as never);

      expect(coreRead(calls)).toEqual({ userId: OWNER });
      expect(lookups()).toHaveLength(1);
      expect(
        calls.filter((call) => call.subject === BASKET_PATTERNS.searchScope)
      ).toHaveLength(1);
    });

    it('reads the basket with no picks when core cannot say which lines need one', async () => {
      const { live, calls } = build({ choices: 'throws', rows });

      const result = await live.live({ userId: OWNER } as never);

      expect(coreRead(calls)).toEqual({ userId: OWNER });
      expect(result.id).toBe(BASKET_ID);
    });
  });
});

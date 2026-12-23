import { basketTotal } from './basket-total';
import {
  basketSettleShop,
  rowPreferredChain,
  rowPrice,
  shownOffer,
  type BasketPriceScope,
  type BasketProduct,
  type BasketProductAtShop,
  type BasketRow,
} from './basket-view';
import type { ProductOffer } from './domain';

/**
 * The one price rule (velista `0211`, target state 2): the shop, else the
 * preferred chain when the lines agree, else the cheapest. The row, the total and
 * the scope a buy records all read it.
 */

function offer(
  scope: string,
  price: number | null,
  piecePrice: number | null = null
): ProductOffer {
  return {
    price,
    currency: 'EUR',
    unitPrice: null,
    unitPriceLabel: null,
    comparablePrice: null,
    comparableBasis: null,
    piecePrice,
    observedAt: null,
    sourceKind: 'OFFICIAL_WEB',
    stale: false,
    priceScopeId: scope,
  };
}

function scope(id: string, chain: string): BasketPriceScope {
  return {
    priceScopeId: id,
    supermarketId: chain,
    logoUrl: null,
    supermarketName: { en: chain, es: chain },
    locations: [],
    quotesBasket: true,
  };
}

const SCOPES = new Map<string, BasketPriceScope>([
  ['s-merca', scope('s-merca', 'chain-merca')],
  ['s-jamon-a', scope('s-jamon-a', 'chain-jamon')],
  ['s-jamon-b', scope('s-jamon-b', 'chain-jamon')],
  ['s-deza', scope('s-deza', 'chain-deza')],
]);

/** Nocilla: cheapest at Mercadona, two scopes at El Jamón, Deza without a price. */
function nocilla(atShop: BasketProductAtShop | null = null): BasketProduct {
  const offers = [
    offer('s-merca', 2.95),
    offer('s-jamon-b', 3.99),
    offer('s-jamon-a', 4.2),
    offer('s-deza', null),
  ];
  return {
    id: 'p-nocilla',
    packCount: null,
    pieceCount: null,
    quantityStep: null,
    name: { en: 'Nocilla', es: 'Nocilla' },
    brand: null,
    imageUrl: null,
    productGroupId: null,
    size: null,
    unit: null,
    approxWeight: null,
    offer: offers[0],
    offers,
    atShop,
    categories: [],
    sectionIds: null,
  };
}

const prefer = (...chains: (string | null)[]) =>
  chains.map((preferredSupermarketId) => ({ preferredSupermarketId }));

describe('rowPreferredChain', () => {
  it('names the chain every line names, and null when they disagree or none does', () => {
    expect(rowPreferredChain(prefer('chain-jamon', 'chain-jamon'))).toBe(
      'chain-jamon'
    );
    expect(rowPreferredChain(prefer('chain-jamon', 'chain-merca'))).toBeNull();
    expect(rowPreferredChain(prefer('chain-jamon', null))).toBeNull();
    expect(rowPreferredChain(prefer(null, null))).toBeNull();
    expect(rowPreferredChain([])).toBeNull();
  });
});

describe('rowPrice', () => {
  it('takes the shop the basket is read at, whatever the lines prefer', () => {
    const atShop = {
      priceScopeId: 's-merca',
      price: 3.1,
      currency: 'EUR',
      available: null,
    };
    const answer = rowPrice(
      nocilla(atShop),
      prefer('chain-jamon'),
      SCOPES,
      true,
      true
    );

    expect(answer.source).toBe('shop');
    expect(answer.shown?.price).toBe(3.1);
    expect(answer.supermarketId).toBe('chain-merca');
  });

  it('draws no price at a shop that has none, and never falls to another chain', () => {
    const answer = rowPrice(
      nocilla(null),
      prefer('chain-jamon'),
      SCOPES,
      true,
      true
    );

    expect(answer).toEqual({
      shown: null,
      source: 'shop',
      supermarketId: null,
    });
  });

  it('takes the lowest price of the preferred chain when every line names it', () => {
    const answer = rowPrice(
      nocilla(),
      prefer('chain-jamon', 'chain-jamon'),
      SCOPES,
      false,
      false
    );

    expect(answer.source).toBe('preferred');
    expect(answer.supermarketId).toBe('chain-jamon');
    expect(answer.shown?.price).toBe(3.99);
    expect(answer.shown?.priceScopeId).toBe('s-jamon-b');
  });

  it('says no price at a preferred chain that lists it without one', () => {
    const answer = rowPrice(
      nocilla(),
      prefer('chain-deza'),
      SCOPES,
      false,
      false
    );

    expect(answer).toEqual({
      shown: null,
      source: 'preferred',
      supermarketId: 'chain-deza',
    });
  });

  it('takes the cheapest when the lines disagree, name none, or prefer a chain that does not list it', () => {
    for (const entries of [
      prefer('chain-jamon', 'chain-merca'),
      prefer(null),
      prefer('chain-elsewhere'),
    ]) {
      const answer = rowPrice(nocilla(), entries, SCOPES, false, false);
      expect(answer.source).toBe('cheapest');
      expect(answer.shown?.price).toBe(2.95);
      expect(answer.supermarketId).toBe('chain-merca');
    }
  });

  it('takes the cheapest without the scopes, which cannot name a chain', () => {
    expect(
      rowPrice(nocilla(), prefer('chain-jamon'), undefined, false, false).shown
        ?.price
    ).toBe(2.95);
  });

  it('takes the cheapest with a shop chosen whose read has not answered, whatever the lines prefer', () => {
    // Loading after a pick, a remembered shop on open, a failed read, a shop the
    // read cannot name: `atShop` is false and a shop is chosen, as on `origin/dev`.
    for (const entries of [
      prefer('chain-jamon'),
      prefer('chain-jamon', 'chain-jamon'),
      prefer('chain-deza'),
    ]) {
      const answer = rowPrice(nocilla(), entries, SCOPES, false, true);
      expect(answer.source).toBe('cheapest');
      expect(answer.shown?.price).toBe(2.95);
      expect(answer.shown?.priceScopeId).toBe('s-merca');
      expect(answer.supermarketId).toBe('chain-merca');
    }
  });

  it('carries the piece price of a kilo piece at the preferred chain', () => {
    const product: BasketProduct = {
      ...nocilla(),
      unit: 'KILOGRAM',
      approxWeight: 900,
      offers: [offer('s-merca', 8, 7.2), offer('s-jamon-a', 9, 8.1)],
    };
    const answer = rowPrice(
      product,
      prefer('chain-jamon'),
      SCOPES,
      false,
      false
    );

    expect(answer.shown).toEqual(
      expect.objectContaining({ price: 9, piecePrice: 8.1 })
    );
  });

  it('is what shownOffer answers, with and without the chain', () => {
    expect(shownOffer(nocilla(), false)?.price).toBe(2.95);
    expect(
      shownOffer(nocilla(), false, {
        entries: prefer('chain-jamon'),
        scopes: SCOPES,
        shopChosen: false,
      })?.price
    ).toBe(3.99);
  });
});

describe('what a buy records and the total follow the row (velista 0211, D4)', () => {
  it('records the preferred chain’s scope with no shop chosen', () => {
    expect(
      basketSettleShop(nocilla(), null, false, {
        entries: prefer('chain-jamon'),
        scopes: SCOPES,
        shopChosen: false,
      })
    ).toEqual({ priceScopeId: 's-jamon-b' });
    expect(basketSettleShop(nocilla(), null, false)).toEqual({
      priceScopeId: 's-merca',
    });
  });

  it('records the preferred chain’s scope with no shop chosen when every line agrees, and the cheapest when they disagree', () => {
    expect(
      basketSettleShop(nocilla(), null, false, {
        entries: prefer('chain-jamon', 'chain-jamon'),
        scopes: SCOPES,
        shopChosen: false,
      })
    ).toEqual({ priceScopeId: 's-jamon-b' });
    expect(
      basketSettleShop(nocilla(), null, false, {
        entries: prefer('chain-jamon', 'chain-merca'),
        scopes: SCOPES,
        shopChosen: false,
      })
    ).toEqual({ priceScopeId: 's-merca' });
  });

  it('records what it recorded before with a shop chosen and its read still out, whatever the lines prefer', () => {
    // What `origin/dev` recorded: the cheapest scope and the shop, with no chain read.
    const before = basketSettleShop(nocilla(), 'loc-merca', false);
    expect(before).toEqual({
      priceScopeId: 's-merca',
      supermarketLocationId: 'loc-merca',
    });
    expect(
      basketSettleShop(nocilla(), 'loc-merca', false, {
        entries: prefer('chain-jamon'),
        scopes: SCOPES,
        shopChosen: true,
      })
    ).toEqual(before);
  });

  it('records the scope the row shows in that window, the cheapest', () => {
    const chain = {
      entries: prefer('chain-jamon'),
      scopes: SCOPES,
      shopChosen: true,
    };
    const shown = rowPrice(
      nocilla(),
      chain.entries,
      chain.scopes,
      false,
      chain.shopChosen
    ).shown;
    expect(
      basketSettleShop(nocilla(), 'loc-merca', false, chain).priceScopeId
    ).toBe(shown?.priceScopeId);
    expect(shown?.priceScopeId).toBe('s-merca');
  });

  it('records the shop’s scope with a shop chosen and read, whatever the lines prefer', () => {
    const atShop = {
      priceScopeId: 's-jamon-a',
      price: 4.2,
      currency: 'EUR',
      available: null,
    };
    expect(
      basketSettleShop(nocilla(atShop), 'loc-jamon', true, {
        entries: prefer('chain-merca'),
        scopes: SCOPES,
        shopChosen: true,
      })
    ).toEqual({
      priceScopeId: 's-jamon-a',
      supermarketLocationId: 'loc-jamon',
    });
  });

  it('sums the preferred chain’s price for a row whose lines agree', () => {
    const row = {
      rowKey: 'r-1',
      productId: 'p-nocilla',
      content: 'Nocilla',
      unit: 'UNIT',
      left: 2,
      bought: 0,
      asked: 2,
      boughtElsewhere: 0,
      state: 'WANTED',
      note: null,
      noteAt: null,
      mark: null,
      awaitingApproval: false,
      touchedBy: null,
      touchedAt: null,
      entries: prefer('chain-jamon').map((one) => ({
        ...one,
        left: 2,
        bought: 0,
        asked: 2,
      })),
      usual: null,
      categoryId: null,
    } as unknown as BasketRow;
    const products = new Map([['p-nocilla', nocilla()]]);

    expect(
      basketTotal([row], { products, readAtShop: false, scopes: SCOPES })
        .totalCents
    ).toBe(798);
    expect(basketTotal([row], { products, readAtShop: false }).totalCents).toBe(
      590
    );
  });

  it('sums the cheapest with a shop chosen whose read has not answered, as the row shows it', () => {
    const row = {
      rowKey: 'r-1',
      productId: 'p-nocilla',
      content: 'Nocilla',
      unit: 'UNIT',
      left: 2,
      bought: 0,
      asked: 2,
      boughtElsewhere: 0,
      state: 'WANTED',
      note: null,
      noteAt: null,
      mark: null,
      awaitingApproval: false,
      touchedBy: null,
      touchedAt: null,
      entries: prefer('chain-jamon').map((one) => ({
        ...one,
        left: 2,
        bought: 0,
        asked: 2,
      })),
      usual: null,
      categoryId: null,
    } as unknown as BasketRow;
    const products = new Map([['p-nocilla', nocilla()]]);

    expect(
      basketTotal([row], {
        products,
        readAtShop: false,
        scopes: SCOPES,
        shopChosen: true,
      }).totalCents
    ).toBe(590);
  });
});

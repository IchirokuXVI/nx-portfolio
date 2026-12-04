import productShortCode from './__fixtures__/product-short-code.json';
import productTwoRegions from './__fixtures__/product-two-region-prices.json';
import searchPage from './__fixtures__/search-page.json';
import storePage from './__fixtures__/store-page.json';
import {
  LIDL_PROBE_NO_GROCERY_NOTE,
  probeLidl,
  type LidlKnownProduct,
} from './probe';

/**
 * The LIDL probe against the committed fixtures and a fake fetch (plan 0219,
 * Tests). Nothing here touches the network.
 *
 * The index fixture and the product fixtures were captured on different
 * days, so no row of the one names a product of the other. The index here is
 * the fixture with the first row's id pointed at the two region product, and
 * nothing else changed.
 */

const PRODUCT_ID = 11096990;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type Item = { gridbox: { data: Record<string, unknown> } };

function index(edit: (items: Item[]) => void = () => undefined): unknown {
  const page = clone(searchPage) as unknown as { items: Item[] };
  page.items[0].gridbox.data['productId'] = PRODUCT_ID;
  page.items[0].gridbox.data['canonicalPath'] = `/p/producto/p${PRODUCT_ID}`;
  edit(page.items);
  return page;
}

const productHtml = (payload: unknown): string =>
  `<!DOCTYPE html><html><body><script type="application/json" id="__NUXT_DATA__">${JSON.stringify(
    payload
  )}</script></body></html>`;

/**
 * The bazar rows of the fixture only, in their captured order. The index of a
 * day whose window opens with non food is built here from captured rows rather
 * than captured on a day that happens to have that shape.
 */
function bazarOnly(): unknown {
  const page = clone(searchPage) as unknown as { items: Item[] };
  page.items = page.items.filter(
    (item) => item.gridbox.data['category'] === 'NonFood'
  );
  return page;
}

/**
 * A first page of 60 bazar items, as the live site caps a page asked for 100
 * (plan 0256), each a captured bazar row under its own id, stating `total`.
 */
function cappedBazar(total: number): unknown {
  const page = bazarOnly() as {
    items: Item[];
    numFound: number;
    fetchsize: number;
  };
  const [first] = page.items;
  page.items = Array.from({ length: 60 }, (_, index) => {
    const item = clone(first);
    item.gridbox.data['productId'] = 9_000_000 + index;
    return item;
  });
  page.numFound = total;
  page.fetchsize = 60;
  return page;
}

/** The index answered by offset, for the probe's second page. */
const byOffset =
  (pages: Record<string, unknown>) =>
  (url: string): Response => {
    const offset = new URL(url).searchParams.get('offset') ?? '';
    if (!(offset in pages)) {
      throw new Error(`Unexpected index offset ${offset}`);
    }
    return json(pages[offset])();
  };

interface Routes {
  search?: (url: string) => Response;
  product?: (url: string) => Response;
  stores?: () => Response;
}

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

function fakeFetch(routes: Routes = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/q/api/search')) {
      return (routes.search ?? json(index()))(url);
    }
    if (url.includes('/p/')) {
      return (
        routes.product ??
        (() => new Response(productHtml(productTwoRegions), { status: 200 }))
      )(url);
    }
    if (url.includes('stores.example')) {
      return (routes.stores ?? json(storePage))();
    }
    throw new Error(`Unexpected request to ${url}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const run = (
  fetchImpl: typeof fetch,
  knownProducts?: readonly LidlKnownProduct[]
) =>
  probeLidl({
    userAgent: 'LunaShopperTest/1.0',
    storesUrl: 'https://stores.example/v2/stores',
    fetchImpl,
    sleepImpl: async () => undefined,
    knownProducts,
  });

/** The two region product: an EAN-13 and two region prices, so it passes. */
const PASSING_ID = '11096990';
/** A product with only LIDL's eight digit code in `eans`, and so no ean. */
const SHORT_CODE_ID = '11029954';

/** A remembered product, its path named after its id. */
const known = (id: string, slug = 'producto'): LidlKnownProduct => ({
  externalId: id,
  path: `/p/${slug}/p${id}`,
});

/**
 * Product pages by path: a fixture payload, or a status the page answers.
 * A path not named here is a failure of the spec, not a 404.
 */
const productPages =
  (pages: Record<string, unknown>) =>
  (url: string): Response => {
    const path = new URL(url).pathname;
    if (!(path in pages)) {
      throw new Error(`Unexpected product page ${path}`);
    }
    const page = pages[path];
    return typeof page === 'number'
      ? new Response('', { status: page })
      : new Response(productHtml(page), { status: 200 });
  };

const productCalls = (calls: string[]) =>
  calls
    .filter((url) => url.includes('/p/'))
    .map((url) => new URL(url).pathname);

describe('probeLidl', () => {
  it('passes every step over the fixtures, in three requests', async () => {
    // The fixture's first row is grocery, so no second page is asked for.
    const { fetchImpl, calls } = fakeFetch();

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['product', true],
      ['shops', true],
    ]);
    expect(result.requests).toBe(3);
    expect(calls).toHaveLength(3);
    expect(result.steps[0].sample['total']).toBe(494);
    // The echo, beside the rows (plan 0256, decision D2).
    expect(result.steps[0].sample['items']).toBe(5);
    expect(result.steps[0].sample['fetchsize']).toBe(5);
    expect(result.steps[1].sample['prices']).toBe(2);
    expect(new URL(calls[2]).searchParams.get('limit')).toBe('5');
  });

  it('names a renamed path field and makes no later request', async () => {
    const renamed = index((items) => {
      for (const item of items) {
        item.gridbox.data['url'] = item.gridbox.data['canonicalPath'];
        delete item.gridbox.data['canonicalPath'];
      }
    });
    const { fetchImpl, calls } = fakeFetch({ search: json(renamed) });

    const result = await run(fetchImpl);

    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].ok).toBe(false);
    expect(result.steps[0].problems).toEqual(['0 of 5 rows carried path']);
    expect(calls).toHaveLength(1);
  });

  it('reads a page whose rows all lost their category as a change of shape', async () => {
    const uncategorized = index((items) => {
      for (const item of items) {
        delete item.gridbox.data['category'];
      }
    });
    const { fetchImpl, calls } = fakeFetch({ search: json(uncategorized) });

    const result = await run(fetchImpl);

    // Problems with no status and no exception: the harvester's verdict
    // reads this as SHAPE_CHANGED, as it reads a lost path.
    expect(result.steps).toEqual([
      expect.objectContaining({
        name: 'listing',
        ok: false,
        httpStatus: null,
        error: null,
        problems: ['0 of 5 rows carried siteCategory'],
      }),
    ]);
    expect(result.failure).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('stops at a 403 on the first step with no second request', async () => {
    const { fetchImpl, calls } = fakeFetch({
      search: () => new Response('denied', { status: 403 }),
    });

    const result = await run(fetchImpl);

    expect(result.steps).toEqual([
      expect.objectContaining({ name: 'listing', ok: false, httpStatus: 403 }),
    ]);
    expect(calls).toHaveLength(1);
  });

  it('fails the 80 per cent rule when most rows lost their path, and passes when one did', async () => {
    const losing = (lost: number) =>
      index((items) => {
        items.slice(1, 1 + lost).forEach((item) => {
          delete item.gridbox.data['canonicalPath'];
        });
      });
    const most = fakeFetch({ search: json(losing(3)) });
    const few = fakeFetch({ search: json(losing(1)) });

    const failed = await run(most.fetchImpl);
    const passed = await run(few.fetchImpl);

    expect(failed.steps[0].problems).toEqual(['2 of 5 rows carried path']);
    expect(passed.steps.every((step) => step.ok)).toBe(true);
  });

  it('reads the first grocery row when a bazar row comes first', async () => {
    const bazarFirst = index((items) => {
      // The two bazar rows, both priced, ahead of the grocery rows; the two
      // region product moves to the third grocery row.
      const [food, bazar1, bazar2, salmon, cheese] = items.splice(0);
      delete food.gridbox.data['price'];
      cheese.gridbox.data['productId'] = PRODUCT_ID;
      cheese.gridbox.data['canonicalPath'] = `/p/queso/p${PRODUCT_ID}`;
      salmon.gridbox.data['category'] = 'NonFood';
      items.push(bazar1, bazar2, salmon, food, cheese);
    });
    const { fetchImpl, calls } = fakeFetch({ search: json(bazarFirst) });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['product', true],
      ['shops', true],
    ]);
    // The unpriced grocery row is passed over for the priced one after it.
    expect(new URL(calls[1]).pathname).toBe(`/p/queso/p${PRODUCT_ID}`);
    expect(result.steps[0].sample['groceryRows']).toBe(2);
    expect(calls).toHaveLength(3);
  });

  it('falls back to an unpriced grocery row before a priced bazar row', async () => {
    const unpriced = index((items) => {
      for (const item of items) {
        if (item.gridbox.data['category'] === 'Food') {
          delete item.gridbox.data['price'];
        }
      }
    });
    const { fetchImpl, calls } = fakeFetch({ search: json(unpriced) });

    await run(fetchImpl);

    expect(new URL(calls[1]).pathname).toBe(`/p/producto/p${PRODUCT_ID}`);
  });

  it('asks for the next page once when the first holds no grocery row', async () => {
    const { fetchImpl, calls } = fakeFetch({
      search: byOffset({ '0': bazarOnly(), '2': index() }),
    });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['listing page 2', true],
      ['product', true],
      ['shops', true],
    ]);
    expect(result.requests).toBe(4);
    expect(calls).toHaveLength(4);
    // Where the first page's two items ended, not where 100 asked would.
    expect(new URL(calls[1]).searchParams.get('offset')).toBe('2');
    expect(new URL(calls[2]).pathname).toBe(`/p/producto/p${PRODUCT_ID}`);
    expect(result.steps[0].sample['groceryRows']).toBe(0);
    expect(result.steps[0].sample['note']).toBeUndefined();
  });

  it('passes with no product step when neither page holds a grocery row', async () => {
    const { fetchImpl, calls } = fakeFetch({
      search: byOffset({ '0': bazarOnly(), '2': bazarOnly() }),
    });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['listing page 2', true],
      ['shops', true],
    ]);
    expect(result.steps[1].sample['note']).toBe(LIDL_PROBE_NO_GROCERY_NOTE);
    expect(calls).toHaveLength(3);
    expect(calls.some((url) => url.includes('/p/'))).toBe(false);
  });

  it('asks for no second page when the total says the first was all', async () => {
    const whole = bazarOnly() as { numFound: number };
    whole.numFound = 2;
    const { fetchImpl, calls } = fakeFetch({ search: json(whole) });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['shops', true],
    ]);
    expect(result.steps[0].sample['note']).toBe(LIDL_PROBE_NO_GROCERY_NOTE);
    expect(calls).toHaveLength(2);
  });

  it('asks for no second page when the total equals the items the page served', async () => {
    const { fetchImpl, calls } = fakeFetch({ search: json(cappedBazar(60)) });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => step.name)).toEqual(['listing', 'shops']);
    expect(result.steps[0].sample['items']).toBe(60);
    expect(result.steps[0].sample['fetchsize']).toBe(60);
    expect(calls.filter((url) => url.includes('/q/api/search'))).toHaveLength(
      1
    );
  });

  it('asks the second page where a capped first page ended', async () => {
    // 100 asked, 60 served: page 2 starts at 60, never at 100 (plan 0256).
    const { fetchImpl, calls } = fakeFetch({
      search: byOffset({ '0': cappedBazar(61), '60': index() }),
    });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['listing page 2', true],
      ['product', true],
      ['shops', true],
    ]);
    const search = calls.filter((url) => url.includes('/q/api/search'));
    expect(
      search.map((url) => new URL(url).searchParams.get('offset'))
    ).toEqual(['0', '60']);
    expect(
      search.every(
        (url) => new URL(url).searchParams.get('fetchsize') === '100'
      )
    ).toBe(true);
  });

  it('stops at a 403 on the second page with no later request', async () => {
    const { fetchImpl, calls } = fakeFetch({
      search: (url) =>
        new URL(url).searchParams.get('offset') === '0'
          ? json(bazarOnly())()
          : new Response('denied', { status: 403 }),
    });

    const result = await run(fetchImpl);

    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ['listing', true],
      ['listing page 2', false],
    ]);
    expect(result.steps[1].httpStatus).toBe(403);
    expect(calls).toHaveLength(2);
  });

  it('reads a shop with no offer region as a change of shape', async () => {
    const stores = clone(storePage) as unknown as {
      items: Array<{ marketingData?: Record<string, unknown> }>;
    };
    delete stores.items[0].marketingData;
    const { fetchImpl } = fakeFetch({ stores: json(stores) });

    const result = await run(fetchImpl);

    expect(result.steps[2].ok).toBe(false);
    expect(result.steps[2].problems).toEqual([
      '1 of 5 shops named no offer region',
    ]);
  });
  describe('the product stage', () => {
    const names = (result: { steps: { name: string; ok: boolean }[] }) =>
      result.steps.map((step) => [step.name, step.ok]);

    it('reads one remembered product when it passes, in three requests', async () => {
      const { fetchImpl, calls } = fakeFetch({
        product: productPages({
          [known(PASSING_ID).path]: productTwoRegions,
        }),
      });

      const result = await run(fetchImpl, [
        known(PASSING_ID),
        known(SHORT_CODE_ID),
      ]);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['shops', true],
      ]);
      expect(result.requests).toBe(3);
      expect(productCalls(calls)).toEqual([known(PASSING_ID).path]);
      expect(result.steps[1].sample).toEqual(
        expect.objectContaining({
          from: 'remembered',
          id: PASSING_ID,
          prices: 2,
        })
      );
    });

    it('reads a second remembered product when the first carried no ean', async () => {
      const { fetchImpl, calls } = fakeFetch({
        product: productPages({
          [known(SHORT_CODE_ID).path]: productShortCode,
          [known(PASSING_ID).path]: productTwoRegions,
        }),
      });

      const result = await run(fetchImpl, [
        known(SHORT_CODE_ID),
        known(PASSING_ID),
        known('11671605'),
      ]);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['product 2', true],
        ['shops', true],
      ]);
      // A person reading the history sees why the first did not pass.
      expect(result.steps[1].sample).toEqual(
        expect.objectContaining({
          id: SHORT_CODE_ID,
          ean: null,
          shortCode: '40881959',
        })
      );
      expect(productCalls(calls)).toEqual([
        known(SHORT_CODE_ID).path,
        known(PASSING_ID).path,
      ]);
    });

    it('passes over a remembered product that is gone', async () => {
      const { fetchImpl } = fakeFetch({
        product: productPages({
          '/p/gone/p1': 404,
          '/p/gone/p2': 410,
          // A page that answers, with no payload for the id asked for.
          '/p/gone/p3': productTwoRegions,
          [known(PASSING_ID).path]: productTwoRegions,
        }),
      });

      const result = await run(fetchImpl, [
        known('1', 'gone'),
        known('2', 'gone'),
        known('3', 'gone'),
        known(PASSING_ID),
      ]);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['product 2', true],
        ['product 3', true],
        ['product 4', true],
        ['shops', true],
      ]);
      expect(result.steps[1].sample['note']).toBe(
        'gone: answered 404, not checked'
      );
      expect(result.steps[2].sample['note']).toBe(
        'gone: answered 410, not checked'
      );
      expect(result.steps[3].sample['note']).toBe(
        'gone: no payload for this id, not checked'
      );
    });

    it('fails when every remembered product that answered lacked an ean, and reads no shop', async () => {
      const remembered = Array.from({ length: 9 }, () => known(SHORT_CODE_ID));
      const { fetchImpl, calls } = fakeFetch({
        product: productPages({
          [known(SHORT_CODE_ID).path]: productShortCode,
        }),
      });

      const result = await run(fetchImpl, remembered);

      // Seven at most, each an ok step, then the one that judges them.
      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['product 2', true],
        ['product 3', true],
        ['product 4', true],
        ['product 5', true],
        ['product 6', true],
        ['product 7', true],
        ['products', false],
      ]);
      // No status and no exception: the harvester reads it as SHAPE_CHANGED.
      expect(result.steps[8]).toEqual(
        expect.objectContaining({
          httpStatus: null,
          error: null,
          problems: ['none of 7 products read carried an ean'],
        })
      );
      expect(result.failure).toBeUndefined();
      expect(productCalls(calls)).toHaveLength(7);
      expect(calls.some((url) => url.includes('stores.example'))).toBe(false);
      // Products answered, so the listing is not read as a fallback.
      expect(calls.filter((url) => url.includes('/q/api/search'))).toHaveLength(
        1
      );
    });

    it('falls back to the listing when every remembered product is gone', async () => {
      const { fetchImpl, calls } = fakeFetch({
        product: productPages({
          '/p/gone/p1': 404,
          '/p/gone/p2': 404,
          [`/p/producto/p${PRODUCT_ID}`]: productTwoRegions,
        }),
      });

      const result = await run(fetchImpl, [
        known('1', 'gone'),
        known('2', 'gone'),
      ]);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['product 2', true],
        ['product 3', true],
        ['shops', true],
      ]);
      expect(result.steps[3].sample['from']).toBe('listing');
      expect(productCalls(calls)[2]).toBe(`/p/producto/p${PRODUCT_ID}`);
    });

    it('reads the listing when no product is remembered', async () => {
      const { fetchImpl, calls } = fakeFetch();

      const result = await run(fetchImpl, []);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['shops', true],
      ]);
      expect(result.steps[1].sample['from']).toBe('listing');
      expect(calls).toHaveLength(3);
    });

    it('stops at a 403 on a product with no later request', async () => {
      const { fetchImpl, calls } = fakeFetch({
        product: productPages({ [known(PASSING_ID).path]: 403 }),
      });

      const result = await run(fetchImpl, [
        known(PASSING_ID),
        known(SHORT_CODE_ID),
      ]);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', false],
      ]);
      expect(result.steps[1].httpStatus).toBe(403);
      expect(calls).toHaveLength(2);
    });

    it('passes on the second grocery row when the first carries only a short code', async () => {
      // The favorina case: the first priced grocery row names only LIDL's
      // eight digit codes, and the next one carries an EAN-13.
      const listing = index((items) => {
        items[0].gridbox.data['productId'] = Number(SHORT_CODE_ID);
        items[0].gridbox.data['canonicalPath'] =
          `/p/favorina/p${SHORT_CODE_ID}`;
        items[3].gridbox.data['productId'] = PRODUCT_ID;
        items[3].gridbox.data['canonicalPath'] = `/p/producto/p${PRODUCT_ID}`;
      });
      const { fetchImpl, calls } = fakeFetch({
        search: json(listing),
        product: productPages({
          [`/p/favorina/p${SHORT_CODE_ID}`]: productShortCode,
          [`/p/producto/p${PRODUCT_ID}`]: productTwoRegions,
        }),
      });

      const result = await run(fetchImpl);

      expect(names(result)).toEqual([
        ['listing', true],
        ['product', true],
        ['product 2', true],
        ['shops', true],
      ]);
      expect(result.steps[1].sample['ean']).toBeNull();
      expect(productCalls(calls)).toEqual([
        `/p/favorina/p${SHORT_CODE_ID}`,
        `/p/producto/p${PRODUCT_ID}`,
      ]);
    });

    it('fails when every listing row read answered no payload', async () => {
      const { fetchImpl } = fakeFetch({
        product: () => new Response(productHtml([]), { status: 200 }),
      });

      const result = await run(fetchImpl);

      expect(names(result).at(-1)).toEqual(['products', false]);
      expect(result.steps.at(-1)?.problems).toEqual([
        'none of 3 products read carried a payload',
      ]);
    });
  });
});

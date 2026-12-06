import {
  SourceProbeRecorder,
  hasText,
  isPositive,
  mostRowsCarry,
  pacedAcquire,
  type SourceProbeResult,
  type SourceProbeSample,
} from '@portfolio/luna-shopper/contracts';
import { isGroceryCategory } from './categories';
import type { Json } from './json';
import { LidlClient, LidlHttpError } from './lidl.client';
import {
  nextListOffset,
  normalizeListPage,
  normalizeStorePage,
  type LidlListPage,
} from './normalize';
import {
  LIDL_BASE_URL,
  LIDL_STORES_URL,
  type LidlListRow,
  type LidlProduct,
} from './types';

/** The shops the store step reads: one page of five, as the live spec read. */
const STORE_PAGE = 5;

/**
 * The rows one listing step asks for: one page of the walk. The site serves
 * fewer, and page 2 starts where page 1 ended (plan 0256).
 */
const LISTING_PAGE = 100;

/** What a listing step says when no page it read held a grocery row. */
export const LIDL_PROBE_NO_GROCERY_NOTE = 'no grocery product was read';

/** The most remembered products the product stage reads. */
export const LIDL_PROBE_REMEMBERED_LIMIT = 7;

/** The most listing rows the product stage reads when it falls back. */
export const LIDL_PROBE_LISTING_LIMIT = 5;

/**
 * A product an earlier walk stored with an EAN-13, which the harvester hands
 * the probe to read first.
 */
export interface LidlKnownProduct {
  /** The `productId` the product page's payload is keyed by. */
  externalId: string;
  /** Relative to the base URL, as a listing row's path is: `/p/x/p123`. */
  path: string;
}

/** What {@link probeLidl} takes: the seams its client takes. */
export interface LidlProbeOptions {
  userAgent: string;
  /**
   * Products to read before the listing's, in the order given. The probe
   * reads at most {@link LIDL_PROBE_REMEMBERED_LIMIT} of them. None, or none
   * that answered, and it reads the listing's grocery rows instead.
   */
  knownProducts?: readonly LidlKnownProduct[];
  /** From the source row's `config.baseUrl`, as a run reads it. */
  baseUrl?: string;
  storesUrl?: string;
  storesApiKey?: string;
  /** The run's token bucket at the row's rate. */
  acquire?: () => Promise<void>;
  /** The least time between two requests. Default 1000 ms. */
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** The clock a step's duration is read from. */
  now?: () => number;
}

/**
 * Three steps or more against LIDL (plan 0219, section 3.2): the in store
 * index at offset 0, one product page or a few, and one store page of five.
 *
 * **One product is no verdict.** About one LIDL product in seven carries only
 * the chain's eight digit codes and no EAN, and a week's window holds
 * products with no price. A product passes when it carries an ean and a
 * region price. The probe reads products until one passes, each as an ok
 * step whatever it carried, and adds a `products` step that is not ok only
 * when every product that answered failed. On a normal day the first passes,
 * and the probe makes one product request, as it always did.
 *
 * **Remembered products first.** The harvester hands over up to seven
 * products an earlier walk stored with an EAN-13 (`knownProducts`). One that
 * is gone (404, 410, no payload for its id) is not checked and is never a
 * failure. With none, or none that answered, the probe reads up to five
 * grocery rows of the listing, priced rows first.
 *
 * **A listing product is a grocery row, as the walk reads** (plan 0252). The
 * window opens with the weekly bazar on some days, and a bazar product carries
 * no region price. When the first page holds no grocery row and the probe
 * falls back to the listing, it asks for the next page once, starting where
 * the first page's items ended (plan 0256). With none there either it reads
 * no product, says so in the listing step, and still reads the shops.
 *
 * **No category step.** The walk pages the in store index and has no tree
 * (plan 0089). The index is a rolling window of the week's offers, so a count
 * is a floor of one and never a total.
 *
 * Never throws for a source failure. `retries` is 0, so a 403 or a 429 throws
 * at once and the probe makes no request after it.
 */
export async function probeLidl(
  options: LidlProbeOptions
): Promise<SourceProbeResult> {
  const client = new LidlClient({
    userAgent: options.userAgent,
    baseUrl: options.baseUrl,
    storesUrl: options.storesUrl,
    storesApiKey: options.storesApiKey,
    pageSize: LISTING_PAGE,
    acquire: pacedAcquire({
      acquire: options.acquire,
      minIntervalMs: options.minIntervalMs ?? 1000,
      sleep: options.sleepImpl,
      now: options.now,
    }),
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    signal: options.signal,
    retries: 0,
  });
  const base = (options.baseUrl ?? LIDL_BASE_URL).replace(/\/+$/, '');
  const probe = new SourceProbeRecorder(options.now);

  /** One page of the index. `last` is true when no page follows it. */
  const listing = (name: string, offset: number, last: boolean) =>
    probe.step(
      name,
      client.searchUrl(offset),
      async () =>
        normalizeListPage((await client.captureSearchPage(offset)) as Json),
      (value) => {
        const problems = isPositive(value.total)
          ? []
          : ['the index stated no total above zero'];
        problems.push(
          ...mostRowsCarry(value.rows, {
            externalId: (row) => hasText(row.externalId),
            path: (row) => hasText(row.path),
            // A bazar row carries a category too, just not a grocery one. A
            // page with none lost the field grocery is told from bazar by.
            siteCategory: (row) => hasText(row.siteCategory),
          })
        );
        const sample: SourceProbeSample = {
          total: value.total,
          rows: value.rows.length,
          // What the site served and said it served, so a page cap that
          // changes shows here (plan 0256, decision D2). They took the place
          // of the first row's name: a sample holds six values, and the note
          // below must still fit.
          items: value.itemCount,
          fetchsize: value.fetchsize,
          groceryRows: value.rows.filter((row) =>
            isGroceryCategory(row.siteCategory)
          ).length,
        };
        if (groceryRows(value).length === 0 && (last || !hasNextPage(value))) {
          sample['note'] = LIDL_PROBE_NO_GROCERY_NOTE;
        }
        return { problems, sample };
      }
    );

  const page = await listing('listing', 0, false);
  if (page === undefined) {
    return probe.result(client.requests);
  }
  // The product stage: remembered products first, and the listing's grocery
  // rows only when none of them answered.
  const stage = new ProductStage();
  let productSteps = 0;
  const remembered = (options.knownProducts ?? []).slice(
    0,
    LIDL_PROBE_REMEMBERED_LIMIT
  );
  for (const known of remembered) {
    const outcome = await productStep('remembered', rowOf(known));
    if (outcome === undefined) {
      return probe.result(client.requests);
    }
    if (stage.add(outcome)) {
      break;
    }
  }

  if (stage.answered === 0) {
    const rows = groceryRows(page);
    // The second page only when the first holds no grocery row, starting
    // where the first page's items ended (plan 0256).
    if (rows.length === 0 && hasNextPage(page)) {
      const next = await listing(
        'listing page 2',
        nextListOffset(page, 0, LISTING_PAGE),
        true
      );
      if (next === undefined) {
        return probe.result(client.requests);
      }
      rows.push(...groceryRows(next));
    }
    for (const row of byPriceFirst(rows).slice(0, LIDL_PROBE_LISTING_LIMIT)) {
      const outcome = await productStep('listing', row);
      if (outcome === undefined) {
        return probe.result(client.requests);
      }
      if (stage.add(outcome)) {
        break;
      }
    }
  }

  // No product that answered is no product to read, not a change of shape:
  // the listing step said so when no page held a grocery row, and the shop
  // step still runs. Products that answered and all failed are the change.
  if (!stage.passed && stage.answered > 0) {
    await probe.step(
      'products',
      null,
      async () => stage,
      (value) => ({ problems: value.problems(), sample: value.sample() })
    );
    return probe.result(client.requests);
  }

  await probe.step(
    'shops',
    options.storesUrl ?? LIDL_STORES_URL,
    async () =>
      normalizeStorePage((await client.captureStorePage(STORE_PAGE)) as Json),
    (value) => {
      const unnamed = value.stores.filter((shop) => !hasText(shop.regionId));
      const problems =
        value.stores.length === 0 ? ['the store page named no shop'] : [];
      if (unnamed.length > 0) {
        problems.push(
          `${unnamed.length} of ${value.stores.length} shops named no offer region`
        );
      }
      return {
        problems,
        sample: {
          total: value.total,
          shops: value.stores.length,
          firstRegion: value.stores[0]?.regionId ?? null,
        },
      };
    }
  );
  return probe.result(client.requests);

  /**
   * One product read, recorded as an ok step whatever it carried: a product
   * with no ean or no price is a real answer, and only the products step
   * judges the stage as a whole. Undefined when the read failed (a 403, a 429,
   * a 5xx, no answer), which ends the probe as it did before.
   */
  function productStep(
    from: ProductFrom,
    row: LidlListRow
  ): Promise<ProductOutcome | undefined> {
    productSteps += 1;
    const id = row.externalId;
    return probe.step(
      productSteps === 1 ? 'product' : `product ${productSteps}`,
      `${base}${row.path}`,
      async (): Promise<ProductOutcome> => {
        try {
          const product = await client.readProductPage(row);
          if (product === undefined) {
            return { kind: 'gone', from, id, status: 404 };
          }
          // A remembered page with no payload for its id no longer shows that
          // product there. A listing row's page is this week's, so the same
          // answer there is counted, and every one of them is a change.
          if (product === null && from === 'remembered') {
            return { kind: 'gone', from, id, status: null };
          }
          return { kind: 'answered', from, id, product };
        } catch (error) {
          if (error instanceof LidlHttpError && error.status === 410) {
            return { kind: 'gone', from, id, status: 410 };
          }
          throw error;
        }
      },
      (outcome) => ({ problems: [], sample: sampleOf(outcome) })
    );
  }
}

/**
 * The rows the listing fallback may read (plan 0252, section 1): the grocery
 * rows with a path, in page order. A row {@link isGroceryCategory} refuses is
 * never read, because the walk never reads one.
 */
function groceryRows(page: LidlListPage): LidlListRow[] {
  return page.rows.filter(
    (row) => hasText(row.path) && isGroceryCategory(row.siteCategory)
  );
}

/**
 * The priced rows first, then the rest, each in page order. A week's window
 * holds products with no price at all, and they are real answers, not a
 * change, but a priced one is likelier to pass.
 */
function byPriceFirst(rows: readonly LidlListRow[]): LidlListRow[] {
  return [
    ...rows.filter((row) => row.listPrice !== null),
    ...rows.filter((row) => row.listPrice === null),
  ];
}

/** A remembered product as the row the client reads its page from. */
function rowOf(known: LidlKnownProduct): LidlListRow {
  return {
    externalId: known.externalId,
    name: '',
    brand: null,
    siteCategory: '',
    categoryPath: [],
    categoryBreadcrumbs: null,
    path: known.path,
    sizeFormat: null,
    listPrice: null,
    ian: null,
    image: null,
    imageList: [],
  };
}

type ProductFrom = 'remembered' | 'listing';

/**
 * What one product read gave. `gone` is a product the probe could not check
 * (404, 410, or a remembered page with no payload): never a pass and never a
 * failure.
 */
type ProductOutcome =
  | { kind: 'gone'; from: ProductFrom; id: string; status: number | null }
  | {
      kind: 'answered';
      from: ProductFrom;
      id: string;
      product: LidlProduct | null;
    };

/** What a person reads on one product step: six values at most. */
function sampleOf(outcome: ProductOutcome): SourceProbeSample {
  const { from, id } = outcome;
  if (outcome.kind === 'gone') {
    return {
      from,
      id,
      note:
        outcome.status === null
          ? 'gone: no payload for this id, not checked'
          : `gone: answered ${outcome.status}, not checked`,
    };
  }
  const { product } = outcome;
  if (product === null) {
    return { from, id, note: 'the page carried no payload for this id' };
  }
  // `ean` null beside a `shortCode` is LIDL's own eight digit number: a
  // real product, which is why one such product is not a change.
  return {
    from,
    id: product.externalId,
    ean: product.ean,
    shortCode: product.shortCode,
    prices: product.prices.length,
    firstPriceCents: cents(product.prices[0]?.price),
  };
}

/**
 * The products the stage read, and whether one passed: an ean and at least
 * one region price. A field can be missing on one product for its own
 * reasons. A stage where every product that answered failed is the change.
 */
class ProductStage {
  passed = false;
  answered = 0;
  private gone = 0;
  private payload = 0;
  private withEan = 0;
  private withPrice = 0;

  /** Counts one outcome. True when it passed, so the stage can end. */
  add(outcome: ProductOutcome): boolean {
    if (outcome.kind === 'gone') {
      this.gone += 1;
      return false;
    }
    this.answered += 1;
    const { product } = outcome;
    if (product === null) {
      return false;
    }
    this.payload += 1;
    const ean = hasText(product.ean);
    const price = product.prices.length > 0;
    this.withEan += ean ? 1 : 0;
    this.withPrice += price ? 1 : 0;
    this.passed = ean && price;
    return this.passed;
  }

  /** What the products that answered lacked, all of them. */
  problems(): string[] {
    const read = `${this.answered} ${
      this.answered === 1 ? 'product' : 'products'
    } read`;
    if (this.payload === 0) {
      return [`none of ${read} carried a payload`];
    }
    const problems: string[] = [];
    if (this.withEan === 0) {
      problems.push(`none of ${read} carried an ean`);
    }
    if (this.withPrice === 0) {
      problems.push(`none of ${read} carried a region price`);
    }
    if (problems.length === 0) {
      problems.push(`none of ${read} carried both an ean and a region price`);
    }
    return problems;
  }

  sample(): SourceProbeSample {
    return {
      read: this.answered,
      gone: this.gone,
      payload: this.payload,
      withEan: this.withEan,
      withPrice: this.withPrice,
    };
  }
}

/**
 * False only when the total says the first page was the whole index: when it
 * reaches no further than the items the page carried (plan 0256, section 2).
 */
function hasNextPage(page: LidlListPage): boolean {
  return (
    page.total === null || page.total > nextListOffset(page, 0, LISTING_PAGE)
  );
}

function cents(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 100)
    : null;
}

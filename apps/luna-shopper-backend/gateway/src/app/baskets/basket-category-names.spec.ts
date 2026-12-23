import {
  CATEGORY_PATTERNS,
  type BasketView,
} from '@portfolio/luna-shopper/contracts';
import type { CatalogSuggestService } from '../catalog/catalog-suggest.service';
import type { ScopeResolutionService } from '../catalog/scope-resolution.service';
import type { NatsClient } from '../messaging/nats-client';
import { BasketCatalogService } from './basket-catalog.service';

/**
 * How long the names of the categories are kept (plan 0298). The tree costs
 * catalog an aggregate over every product, and a basket is read often.
 */
describe('the kept names of the categories (plan 0298)', () => {
  const DAIRY = 'c-dairy';
  const basket = {
    id: 'b-1',
    me: { id: 'p-1', userId: null },
    rows: [{ categoryId: DAIRY }],
  } as unknown as BasketView;

  let send: jest.Mock;
  let service: BasketCatalogService;
  const namesOf = async () => (await service.withCategories(basket)).categories;

  beforeEach(() => {
    jest.useFakeTimers();
    send = jest.fn(async () => ({
      categories: [
        { id: DAIRY, parentId: null, name: { en: 'Dairy', es: 'Lácteos' } },
      ],
    }));
    service = new BasketCatalogService(
      { send } as unknown as NatsClient,
      {} as ScopeResolutionService,
      {} as CatalogSuggestService
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('asks catalog once for two reads inside 30 seconds, and again after them', async () => {
    expect(await namesOf()).toEqual([{ id: DAIRY, name: 'Dairy' }]);
    jest.advanceTimersByTime(29_999);
    expect(await namesOf()).toEqual([{ id: DAIRY, name: 'Dairy' }]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(CATEGORY_PATTERNS.tree, {
      userId: 'p-1',
    });

    jest.advanceTimersByTime(1);
    await namesOf();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('asks catalog again after a read that failed', async () => {
    send.mockRejectedValueOnce(new Error('timeout'));

    expect(await namesOf()).toEqual([]);
    expect(await namesOf()).toEqual([{ id: DAIRY, name: 'Dairy' }]);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

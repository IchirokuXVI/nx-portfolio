import {
  ITEM_PATTERNS,
  SettlementOutcome,
  SUPERMARKET_LOCATION_PATTERNS,
  TripKind,
  TripRowOutcome,
  type TripLineView,
} from '@portfolio/luna-shopper/contracts';
import type { NatsClient } from '../messaging/nats-client';
import { TripLineCatalog } from './trip-line-catalog';

/** The catalog half of one old buy of a line (plan 0295, target 6). */
describe('TripLineCatalog', () => {
  const view: TripLineView = {
    tripId: 't1',
    kind: TripKind.SESSION,
    startedAt: '2026-03-01T09:00:00.000Z',
    live: false,
    row: {
      lineId: 'l1',
      asked: 2,
      bought: 2,
      left: 0,
      outcome: TripRowOutcome.BOUGHT,
      settledByUserId: null,
    },
    unit: 'UNIT',
    buys: [
      {
        id: 's1',
        outcome: SettlementOutcome.BOUGHT,
        quantity: 2,
        unit: 'UNIT',
        settledAt: '2026-03-01T09:10:00.000Z',
        buyerUserId: null,
        itemId: 'i1',
        itemSnapshot: null,
        imageUrl: null,
        pricePaidCents: 95,
        paidFor: 1,
        pricePaidCurrency: 'EUR',
        priceScopeId: 'p1',
        estimated: false,
        shop: {
          id: 'shop1',
          name: null,
          address: null,
          supermarketName: null,
          supermarketLogoUrl: null,
        },
      },
      {
        id: 's2',
        outcome: SettlementOutcome.NOT_AVAILABLE,
        quantity: 0,
        unit: 'UNIT',
        settledAt: '2026-03-01T09:05:00.000Z',
        buyerUserId: null,
        itemId: null,
        itemSnapshot: null,
        imageUrl: null,
        pricePaidCents: null,
        paidFor: 1,
        pricePaidCurrency: null,
        priceScopeId: null,
        estimated: false,
        shop: null,
      },
    ],
    askChanges: [],
    askChangesTruncated: false,
  };

  function natsAnswering(answer: (pattern: string, req: unknown) => unknown): {
    nats: NatsClient;
    asked: string[];
  } {
    const asked: string[] = [];
    const nats = {
      send: async (pattern: string, req: unknown) => {
        asked.push(pattern);
        return answer(pattern, req);
      },
    } as unknown as NatsClient;
    return { nats, asked };
  }

  it('names the shops and puts today’s photo on each product', async () => {
    const { nats, asked } = natsAnswering((pattern) =>
      pattern === SUPERMARKET_LOCATION_PATTERNS.shopsById
        ? {
            shops: [
              {
                id: 'shop1',
                supermarketId: 'm1',
                supermarketName: { es: 'Mercadona' },
                supermarketLogoUrl: 'https://logo',
                label: { es: 'Tejares' },
                address: 'Calle 1',
                city: null,
                postalCode: null,
                inProfile: false,
                sections: [],
              },
            ],
          }
        : { items: [{ id: 'i1', imageUrl: 'https://photo' }] }
    );

    const composed = await new TripLineCatalog(nats).compose(view);

    expect(asked).toEqual([
      SUPERMARKET_LOCATION_PATTERNS.shopsById,
      ITEM_PATTERNS.getMany,
    ]);
    expect(composed.buys[0]).toMatchObject({
      imageUrl: 'https://photo',
      shop: {
        id: 'shop1',
        name: { es: 'Tejares' },
        address: 'Calle 1',
        supermarketName: { es: 'Mercadona' },
        supermarketLogoUrl: 'https://logo',
      },
    });
    expect(composed.buys[1]).toMatchObject({ imageUrl: null, shop: null });
  });

  it('serves the body with no names and no photo when catalog is silent (11)', async () => {
    const { nats } = natsAnswering(() => {
      throw new Error('timeout');
    });

    const composed = await new TripLineCatalog(nats).compose(view);

    expect(composed).toEqual(view);
  });
});

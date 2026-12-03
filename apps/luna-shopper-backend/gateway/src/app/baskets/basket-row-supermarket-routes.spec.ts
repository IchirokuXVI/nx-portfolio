import {
  BASKET_PATTERNS,
  ParticipantKind,
  SUPERMARKET_PATTERNS,
  type BasketParticipantContext,
} from '@portfolio/luna-shopper/contracts';
import {
  CatalogUnavailableException,
  ERROR_CODES,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { NatsClient } from '../messaging/nats-client';
import { BasketCatalogService } from './basket-catalog.service';
import { BasketController } from './basket.controller';
import {
  ClearBasketRowSupermarketQueryDto,
  SetBasketRowSupermarketDto,
} from './basket.dto';
import { PARTICIPANT_THROTTLE } from './participant-throttler.guard';

/**
 * The preferred supermarket of a row, set and cleared (plan 0283).
 *
 * The routes are read by reflection, as the skip routes are, because what is
 * asserted is what Nest was told. The chain check is called for real, against
 * a catalog that answers, that does not know the chain, and that fails.
 */

const BASKET = '6f1d2c1e-0000-4000-8000-000000000001';
const CHAIN = '6f1d2c1e-0000-4000-8000-0000000000c1';
const LINE = '6f1d2c1e-0000-4000-8000-0000000000a1';
const OTHER_LINE = '6f1d2c1e-0000-4000-8000-0000000000a2';
const ACCOUNT: BasketParticipantContext = {
  participantId: 'p-owner',
  basketId: BASKET,
  kind: ParticipantKind.OWNER,
  userId: 'u-owner',
};
const GUEST: BasketParticipantContext = {
  participantId: 'p-guest',
  basketId: BASKET,
  kind: ParticipantKind.GUEST,
  userId: null,
};

/** A NATS client whose catalog answers as told, and that records every send. */
function harness(catalog: 'known' | 'unknown' | 'down') {
  const sent: { pattern: string; payload: unknown }[] = [];
  const nats = {
    send: jest.fn(async (pattern: string, payload: unknown) => {
      sent.push({ pattern, payload });
      if (pattern === SUPERMARKET_PATTERNS.get) {
        if (catalog === 'unknown') {
          throw { code: ERROR_CODES.NOT_FOUND, message: 'not found' };
        }
        if (catalog === 'down') {
          throw new Error('timeout');
        }
        return { id: CHAIN };
      }
      return { row: null };
    }),
  } as unknown as NatsClient;
  const service = new BasketCatalogService(nats, {} as never, {} as never);
  const controller = new BasketController(nats, service);
  return { controller, sent };
}

describe('the row supermarket routes (plan 0283)', () => {
  const proto = BasketController.prototype;

  it.each([
    ['setSupermarket', 'put'],
    ['clearSupermarket', 'delete'],
  ])('routes %s as a %s on the row', (name, verb) => {
    const handler = proto[name as keyof typeof proto] as object;
    expect(Reflect.getMetadata('path', handler)).toBe(
      ':id/rows/:rowKey/supermarket'
    );
    const ordinal = Reflect.getMetadata('method', handler) as number;
    expect(['get', 'post', 'put', 'delete', 'patch'][ordinal]).toBe(verb);
  });

  it.each(['setSupermarket', 'clearSupermarket'])(
    'counts %s in the write bucket',
    (name) => {
      const handler = proto[name as keyof typeof proto] as object;
      expect(Reflect.getMetadata(PARTICIPANT_THROTTLE, handler)).toBeDefined();
    }
  );

  // A body on a `DELETE` is not delivered reliably, so the clear reads its
  // lines from the query: 3 is a body and 4 is a query.
  it.each([
    ['setSupermarket', 3],
    ['clearSupermarket', 4],
  ])('reads the lines of %s from the right place', (name, source) => {
    const args = Reflect.getMetadata(
      '__routeArguments__',
      BasketController,
      name
    ) as Record<string, { index: number }>;
    const sources = Object.keys(args).map((key) => Number(key.split(':')[0]));
    expect(sources).toContain(source);
    expect(sources).not.toContain(source === 3 ? 4 : 3);
  });

  it('checks the chain with catalog, then sends the write to core', async () => {
    const { controller, sent } = harness('known');

    await controller.setSupermarket(ACCOUNT, BASKET, 'l-1', {
      lineIds: ['l-1', 'l-2'],
      supermarketId: CHAIN,
    });

    expect(sent.map((call) => call.pattern)).toEqual([
      SUPERMARKET_PATTERNS.get,
      BASKET_PATTERNS.rowSupermarketSet,
    ]);
    expect(sent[0].payload).toEqual({
      userId: 'u-owner',
      supermarketId: CHAIN,
    });
    expect(sent[1].payload).toEqual({
      basketId: BASKET,
      participantId: 'p-owner',
      rowKey: 'l-1',
      lineIds: ['l-1', 'l-2'],
      supermarketId: CHAIN,
    });
  });

  it('refuses a chain catalog does not know as validation_failed naming the field, and writes nothing', async () => {
    const { controller, sent } = harness('unknown');

    const refused = controller.setSupermarket(ACCOUNT, BASKET, 'l-1', {
      lineIds: ['l-1'],
      supermarketId: CHAIN,
    });

    await expect(refused).rejects.toBeInstanceOf(ValidationException);
    await refused.catch((error: ValidationException) => {
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.messageArgs).toEqual({ field: 'supermarketId' });
    });
    expect(sent.map((call) => call.pattern)).not.toContain(
      BASKET_PATTERNS.rowSupermarketSet
    );
  });

  it('answers a catalog that does not answer as catalog_unavailable, and writes nothing', async () => {
    const { controller, sent } = harness('down');

    await expect(
      controller.setSupermarket(ACCOUNT, BASKET, 'l-1', {
        lineIds: ['l-1'],
        supermarketId: CHAIN,
      })
    ).rejects.toBeInstanceOf(CatalogUnavailableException);
    expect(sent.map((call) => call.pattern)).not.toContain(
      BASKET_PATTERNS.rowSupermarketSet
    );
  });

  it('leaves a guest to core, which refuses them, without asking catalog', async () => {
    const { controller, sent } = harness('known');

    await controller.setSupermarket(GUEST, BASKET, 'l-1', {
      lineIds: ['l-1'],
      supermarketId: CHAIN,
    });

    expect(sent.map((call) => call.pattern)).toEqual([
      BASKET_PATTERNS.rowSupermarketSet,
    ]);
  });

  it('clears with no catalog check', async () => {
    const { controller, sent } = harness('down');

    await controller.clearSupermarket(ACCOUNT, BASKET, 'l-1', {
      lineIds: ['l-1', 'l-2'],
    });

    expect(sent).toEqual([
      {
        pattern: BASKET_PATTERNS.rowSupermarketClear,
        payload: {
          basketId: BASKET,
          participantId: 'p-owner',
          rowKey: 'l-1',
          lineIds: ['l-1', 'l-2'],
        },
      },
    ]);
  });
});

/**
 * The two request shapes, validated as the global pipe validates them, as the
 * skip and unskip shapes are in `settle-price-routes.spec.ts`. The bounds of
 * `lineIds` are in that file's table with the others.
 */
describe('the row supermarket DTOs (plan 0283)', () => {
  const options = { whitelist: true, forbidNonWhitelisted: true };

  it('accepts a chain named by a uuid', async () => {
    const dto = plainToInstance(SetBasketRowSupermarketDto, {
      lineIds: [LINE],
      supermarketId: CHAIN,
    });

    expect(await validate(dto, options)).toEqual([]);
  });

  it.each([
    ['a name', 'mercadona'],
    ['a number', 7],
    ['nothing', undefined],
  ])('refuses a supermarketId that is %s', async (_case, supermarketId) => {
    const errors = await validate(
      plainToInstance(SetBasketRowSupermarketDto, {
        lineIds: [LINE],
        supermarketId,
      }),
      options
    );

    expect(errors.map((error) => error.property)).toEqual(['supermarketId']);
  });

  it('reads ?lineIds=a,b on the clear as two lines, and core receives both', async () => {
    const dto = plainToInstance(ClearBasketRowSupermarketQueryDto, {
      lineIds: `${LINE},${OTHER_LINE}`,
    });
    expect(await validate(dto, options)).toEqual([]);
    expect(dto.lineIds).toEqual([LINE, OTHER_LINE]);

    const { controller, sent } = harness('known');
    await controller.clearSupermarket(ACCOUNT, BASKET, LINE, dto);

    expect(sent).toEqual([
      {
        pattern: BASKET_PATTERNS.rowSupermarketClear,
        payload: {
          basketId: BASKET,
          participantId: 'p-owner',
          rowKey: LINE,
          lineIds: [LINE, OTHER_LINE],
        },
      },
    ]);
  });
});

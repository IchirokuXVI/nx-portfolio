import { HttpErrorResponse } from '@angular/common/http';
import type { Trip, TripLine, TripRow } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import type { TripMemory } from './trip-memory';
import type { TripServiceI } from './trip-service';

/**
 * What both trip implementations must do with the read of one line (velista `0222`,
 * backend `0295`). The fake is held to it directly, the API class through a gateway
 * stand in that answers what the real route answers. A spec of either calls this.
 */
export interface TripContract {
  readonly service: TripServiceI;
  /** The fake the answers come from, seeded by the contract. */
  readonly memory: TripMemory;
}

export const LIST = 'list-1';

export const SESSION: Trip = {
  id: 'set-1',
  kind: 'SESSION',
  name: null,
  live: false,
  startedAt: new Date('2026-12-10T17:00:00.000Z'),
  lineCount: 2,
  boughtLineCount: 1,
};

export const ROW: TripRow = {
  lineId: 'line-milk',
  asked: 6,
  bought: 4,
  left: 2,
  outcome: 'PARTLY',
  settledByUserId: 'user-ana',
};

/** Two buys at two shops, newest first, and two changes, oldest first. */
export const STORY: TripLine = {
  tripId: SESSION.id,
  kind: 'SESSION',
  startedAt: SESSION.startedAt,
  live: false,
  row: ROW,
  unit: 'UNIT',
  buys: [
    {
      id: 'settle-2',
      outcome: 'BOUGHT',
      quantity: 1,
      unit: 'UNIT',
      settledAt: new Date('2026-12-10T19:05:00.000Z'),
      buyerUserId: 'user-luis',
      itemId: 'item-yog-dia',
      item: {
        name: { es: 'Yogur natural', en: 'Plain yoghurt' },
        brand: 'Dia',
        size: 500,
        unit: 'GRAM',
        packCount: 4,
        approxWeight: null,
      },
      imageUrl: 'https://img.example/dia.jpg',
      unitPriceCents: 105,
      currency: 'EUR',
      paidFor: 1,
      estimated: false,
      shop: {
        id: 'shop-dia',
        name: null,
        address: 'Avenida del Mar 3',
        chainName: { es: 'Dia', en: 'Dia' },
        logoUrl: null,
      },
    },
    {
      id: 'settle-1',
      outcome: 'BOUGHT',
      quantity: 3,
      unit: 'UNIT',
      settledAt: new Date('2026-12-10T17:42:00.000Z'),
      buyerUserId: 'user-ana',
      itemId: 'item-yog-hac',
      item: {
        name: { es: 'Yogur natural', en: 'Plain yoghurt' },
        brand: 'Hacendado',
        size: 500,
        unit: 'GRAM',
        packCount: 4,
        approxWeight: null,
      },
      imageUrl: 'https://img.example/hac.jpg',
      unitPriceCents: 110,
      currency: 'EUR',
      paidFor: 1,
      estimated: false,
      shop: {
        id: 'shop-merc',
        name: { es: 'Calle Real', en: 'Calle Real' },
        address: 'Calle Real 12',
        chainName: { es: 'Mercadona', en: 'Mercadona' },
        logoUrl: 'https://img.example/merc.svg',
      },
    },
  ],
  askChanges: [
    {
      at: new Date('2026-12-07T09:00:00.000Z'),
      byUserId: 'user-luis',
      before: null,
      unitBefore: null,
      after: 4,
      unit: 'UNIT',
      merged: false,
      absorbed: false,
    },
    {
      at: new Date('2026-12-09T09:00:00.000Z'),
      byUserId: 'user-ana',
      before: 4,
      unitBefore: 'UNIT',
      after: 6,
      unit: 'UNIT',
      merged: false,
      absorbed: false,
    },
  ],
  askChangesTruncated: false,
};

/** The code of a refusal, whichever transport raised it. */
export function codeOf(error: unknown): string | null {
  if (error instanceof GatewayError) {
    return error.code;
  }
  if (error instanceof HttpErrorResponse) {
    const body: unknown = error.error;
    return typeof body === 'object' && body !== null && 'code' in body
      ? String((body as { code: unknown }).code)
      : null;
  }
  return null;
}

async function refusal(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;
  } catch (error) {
    return codeOf(error);
  }
  return 'no refusal';
}

export function describeTripContract(
  name: string,
  make: () => TripContract
): void {
  describe(`${name}: one line of one trip (velista 0222)`, () => {
    let service: TripServiceI;
    let memory: TripMemory;

    beforeEach(() => {
      const harness = make();
      service = harness.service;
      memory = harness.memory;
      memory.seedTrip(LIST, SESSION, [
        ROW,
        {
          lineId: 'line-bread',
          asked: 1,
          bought: 1,
          left: 0,
          outcome: 'BOUGHT',
          settledByUserId: null,
        },
      ]);
      memory.seedTripLine(LIST, STORY);
    });

    it('answers the story whole: buys newest first, changes oldest first', async () => {
      const line = await service.getTripLine(
        LIST,
        'SESSION',
        SESSION.id,
        'line-milk'
      );

      expect(line).toEqual(STORY);
      expect(line?.buys.map((buy) => buy.id)).toEqual(['settle-2', 'settle-1']);
      expect(line?.askChanges.map((change) => change.after)).toEqual([4, 6]);
    });

    it('answers the row with no buys and no changes for a line nobody touched', async () => {
      const line = await service.getTripLine(
        LIST,
        'SESSION',
        SESSION.id,
        'line-bread'
      );

      expect(line?.row.lineId).toBe('line-bread');
      expect(line?.buys).toEqual([]);
      expect(line?.askChanges).toEqual([]);
    });

    it('answers not found for a trip that is gone, and for a line not on it', async () => {
      expect(
        await refusal(
          service.getTripLine(LIST, 'SESSION', 'set-gone', 'line-milk')
        )
      ).toBe('not_found');
      expect(
        await refusal(
          service.getTripLine(LIST, 'BASKET', SESSION.id, 'line-milk')
        )
      ).toBe('not_found');
      expect(
        await refusal(
          service.getTripLine(LIST, 'SESSION', SESSION.id, 'line-gone')
        )
      ).toBe('not_found');
    });

    it('still reads the rows of the trip, which tells an old server apart', async () => {
      const page = await service.listTripRows(LIST, 'SESSION', SESSION.id);

      expect(page.items.map((row) => row.lineId)).toEqual([
        'line-milk',
        'line-bread',
      ]);
    });
  });
}

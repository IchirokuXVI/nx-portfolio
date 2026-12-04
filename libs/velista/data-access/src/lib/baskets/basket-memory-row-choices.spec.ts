import type { BasketRow, BasketRowTarget } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import { BasketMemory } from './basket-memory';

/**
 * The fake answers the writes and fields of backends `0281`, `0282` and `0283`
 * as the server does (velista `0211`, spec 17): the comment counts, the chain of
 * a row's lines and who may choose it, and not today or they had none over a
 * buy, whoever made it.
 */

const BASKET = 'basket-saturday';

async function rowOf(
  memory: BasketMemory,
  content: string
): Promise<BasketRow> {
  const found = (await memory.getBasket(BASKET)).rows.find(
    (row) => row.content === content
  );
  if (found === undefined) {
    throw new Error(`no row for ${content}`);
  }
  return found;
}

async function targetOf(
  memory: BasketMemory,
  content: string
): Promise<BasketRowTarget> {
  const row = await rowOf(memory, content);
  return {
    rowKey: row.rowKey,
    lineIds: row.entries.map((entry) => entry.lineId),
  };
}

async function codeOf(act: Promise<unknown>): Promise<string> {
  try {
    await act;
  } catch (error) {
    return error instanceof GatewayError ? error.code : 'not-a-gateway-error';
  }
  return 'no-error';
}

/** Buy everything the row has left, as the row's Bought does. */
async function buyAll(memory: BasketMemory, content: string): Promise<void> {
  const row = await rowOf(memory, content);
  await memory.settle(BASKET, await targetOf(memory, content), {
    outcome: 'BOUGHT',
    quantity: row.left,
    from: row.left,
    unit: row.unit,
  });
}

describe('BasketMemory: comments (backend 0281)', () => {
  it('counts a served line’s comments and names no read only list', async () => {
    const milk = await rowOf(new BasketMemory(), 'Milk');

    expect(milk.entries.map((entry) => entry.commentCount)).toEqual([2, 0]);
    expect(milk.entries.every((entry) => entry.commentListId === null)).toBe(
      true
    );
  });

  it('counts nothing for a guest, and lists no comment list', async () => {
    const memory = new BasketMemory();
    memory.me = { ...memory.me, kind: 'GUEST', userId: null };
    const basket = await memory.getBasket(BASKET);

    expect(
      basket.rows.flatMap((row) => row.entries).map((e) => e.commentCount)
    ).not.toContain(2);
    expect(basket.commentLists).toEqual([]);
  });

  it('names a list read and not written, with its count', async () => {
    const memory = new BasketMemory();
    memory.readsUnservedList = true;
    const basket = await memory.getBasket(BASKET);
    const office = basket.rows
      .flatMap((row) => row.entries)
      .find((entry) => entry.lineId === 'zl-5');

    expect(basket.commentLists.map((list) => list.listId)).toEqual([
      'list-office',
    ]);
    expect(office?.commentListId).toBe('list-office');
    expect(office?.commentCount).toBe(0);
    expect(office?.listId).toBeNull();
  });
});

describe('BasketMemory: the chain of a row (backend 0283)', () => {
  it('reads no chain, and lets the owner choose on every served line', async () => {
    const milk = await rowOf(new BasketMemory(), 'Milk');

    expect(milk.entries.map((entry) => entry.preferredSupermarketId)).toEqual([
      null,
      null,
    ]);
    expect(milk.entries.every((entry) => entry.canChooseSupermarket)).toBe(
      true
    );
  });

  it('sets the chain on every line of the row, and clears it', async () => {
    const memory = new BasketMemory();
    const target = await targetOf(memory, 'Milk');

    const set = await memory.setRowSupermarket(BASKET, target, 'chain-dia');
    expect(set.entries.map((entry) => entry.preferredSupermarketId)).toEqual([
      'chain-dia',
      'chain-dia',
    ]);

    await memory.setRowSupermarket(BASKET, target, null);
    const cleared = await rowOf(memory, 'Milk');
    expect(
      cleared.entries.map((entry) => entry.preferredSupermarketId)
    ).toEqual([null, null]);
  });

  it('announces the changed lines by id alone, and nothing for the same value', async () => {
    const memory = new BasketMemory();
    const target = await targetOf(memory, 'Milk');
    const heard: unknown[] = [];
    memory.events.subscribe((event) => heard.push(event));

    await memory.setRowSupermarket(BASKET, target, 'chain-dia');
    await memory.setRowSupermarket(BASKET, target, 'chain-dia');

    expect(heard).toEqual([
      expect.objectContaining({ lineIds: ['zl-1', 'zl-2'], entries: null }),
    ]);
  });

  it('refuses a plain writer on an approved line, and writes nothing', async () => {
    const memory = new BasketMemory();
    memory.managesLists = false;
    const milk = await rowOf(memory, 'Milk');

    // The approved line reads the flag false; the pending one stays choosable.
    expect(milk.entries.map((entry) => entry.canChooseSupermarket)).toEqual([
      false,
      true,
    ]);
    expect(
      await codeOf(
        memory.setRowSupermarket(
          BASKET,
          await targetOf(memory, 'Milk'),
          'chain-dia'
        )
      )
    ).toBe('basket_row_supermarket_locked');
    expect(
      (await rowOf(memory, 'Milk')).entries.map(
        (entry) => entry.preferredSupermarketId
      )
    ).toEqual([null, null]);
  });

  it('refuses a guest, a line on a list not written, an unknown chain and a finished basket', async () => {
    const guest = new BasketMemory();
    guest.me = { ...guest.me, kind: 'GUEST', userId: null };
    expect(
      (await rowOf(guest, 'Milk')).entries.some((e) => e.canChooseSupermarket)
    ).toBe(false);
    expect(
      await codeOf(
        guest.setRowSupermarket(
          BASKET,
          await targetOf(guest, 'Milk'),
          'chain-dia'
        )
      )
    ).toBe('forbidden');

    const memory = new BasketMemory();
    expect(
      await codeOf(
        memory.setRowSupermarket(
          BASKET,
          await targetOf(memory, 'Eggs'),
          'chain-dia'
        )
      )
    ).toBe('forbidden');
    expect(
      await codeOf(
        memory.setRowSupermarket(
          BASKET,
          await targetOf(memory, 'Milk'),
          'chain-nowhere'
        )
      )
    ).toBe('validation_failed');

    memory.status = 'FINISHED';
    expect(
      await codeOf(
        memory.setRowSupermarket(
          BASKET,
          await targetOf(memory, 'Milk'),
          'chain-dia'
        )
      )
    ).toBe('basket_finished');
  });
});

describe('BasketMemory: not today and they had none over a buy (backend 0282)', () => {
  it('not today takes my buy back and skips the row', async () => {
    const memory = new BasketMemory();
    await buyAll(memory, 'Milk');
    const bought = await rowOf(memory, 'Milk');
    expect(bought.state).toBe('DONE');

    await memory.skip(BASKET, await targetOf(memory, 'Milk'), bought.bought);

    const after = await rowOf(memory, 'Milk');
    expect(after.state).toBe('SKIPPED');
    expect(after.bought).toBe(0);
    expect(after.left).toBe(3);
  });

  it('they had none takes my buy back and closes the row', async () => {
    const memory = new BasketMemory();
    await buyAll(memory, 'Milk');
    const bought = await rowOf(memory, 'Milk');

    await memory.settle(BASKET, await targetOf(memory, 'Milk'), {
      outcome: 'NOT_AVAILABLE',
      from: 0,
      bought: bought.bought,
      unit: bought.unit,
    });

    const after = await rowOf(memory, 'Milk');
    expect(after.state).toBe('NOT_AVAILABLE');
    expect(after.bought).toBe(0);
  });

  it('refuses a number that moved, or a row with units left, as stale', async () => {
    const memory = new BasketMemory();
    await buyAll(memory, 'Milk');
    const target = await targetOf(memory, 'Milk');

    expect(await codeOf(memory.skip(BASKET, target, 1))).toBe('stale_quantity');
    expect(
      await codeOf(memory.skip(BASKET, await targetOf(memory, 'Eggs'), 1))
    ).toBe('stale_quantity');
    expect((await rowOf(memory, 'Milk')).state).toBe('DONE');
  });

  /**
   * The owner's change of 2026-12-03: anyone on the basket takes back anyone's
   * buy, guests included.
   */
  it.each([
    ['another member', { id: 'p-somebody-else' }],
    ['a guest', { id: 'p-guest', kind: 'GUEST' as const }],
  ])(
    'not today takes back a buy somebody else made, for %s',
    async (_who, reader) => {
      const memory = new BasketMemory();
      await buyAll(memory, 'Milk');
      const bought = await rowOf(memory, 'Milk');
      memory.me = { ...memory.me, ...reader };

      await memory.skip(BASKET, await targetOf(memory, 'Milk'), bought.bought);

      const after = await rowOf(memory, 'Milk');
      expect(after.state).toBe('SKIPPED');
      expect(after.bought).toBe(0);
    }
  );

  it.each([
    ['another member', { id: 'p-somebody-else' }],
    ['a guest', { id: 'p-guest', kind: 'GUEST' as const }],
  ])(
    'they had none takes back a buy somebody else made, for %s',
    async (_who, reader) => {
      const memory = new BasketMemory();
      await buyAll(memory, 'Milk');
      const bought = await rowOf(memory, 'Milk');
      memory.me = { ...memory.me, ...reader };

      await memory.settle(BASKET, await targetOf(memory, 'Milk'), {
        outcome: 'NOT_AVAILABLE',
        from: 0,
        bought: bought.bought,
        unit: bought.unit,
      });

      const after = await rowOf(memory, 'Milk');
      expect(after.state).toBe('NOT_AVAILABLE');
      expect(after.bought).toBe(0);
    }
  );
});

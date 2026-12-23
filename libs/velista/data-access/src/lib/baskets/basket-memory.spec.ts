import type { BasketRow, BasketRowTarget } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import { BasketMemory } from './basket-memory';
import { describeBasketCategories } from './basket-service.shared-spec';

/**
 * The fake that stands in for the server (velista `0090`, section 5.4).
 *
 * It exists to be **no kinder than the server**, so a screen developed against it
 * meets the refusals the real one makes. What that means since backend `0136` is
 * mostly one thing: it stores no rows. It holds lists with lines and the
 * settlements this basket wrote, and derives the rows on every read by the table of
 * backend `0130` section 4.
 *
 * So the assertions here are about that derivation, in the table's own order, and
 * about the two guards every write on a row goes through: the `from` it names, and
 * whether the trip is over.
 */

const BASKET = 'basket-saturday';

function rowOf(rows: readonly BasketRow[], content: string): BasketRow {
  const found = rows.find((row) => row.content === content);
  if (found === undefined) {
    throw new Error(`no row for ${content}`);
  }
  return found;
}

async function rowsOf(memory: BasketMemory): Promise<readonly BasketRow[]> {
  return (await memory.getBasket(BASKET)).rows;
}

/**
 * What the store sends for a row: its key and every line it gathers (backend
 * `0201`, section 4). Read off the twin's own rows, as the store reads its own.
 */
async function targetOf(
  memory: BasketMemory,
  key: string
): Promise<BasketRowTarget> {
  const rows = await rowsOf(memory);
  const row =
    rows.find((held) => held.rowKey === key) ??
    rows.find((held) => held.entries.some((entry) => entry.lineId === key));
  return {
    rowKey: row?.rowKey ?? key,
    lineIds: row?.entries.map((entry) => entry.lineId) ?? [key],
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

describe('BasketMemory: a row is read, never stored', () => {
  /**
   * The whole shape of the rewrite in one assertion. Two households both asking
   * for milk are one thing to pick off one shelf, so they are one row with two
   * entries, and the row's numbers are the sum of theirs.
   */
  it('groups the lines that share a name into one row with an entry each', async () => {
    const rows = await rowsOf(new BasketMemory());

    const milk = rowOf(rows, 'Milk');
    expect(milk.entries).toHaveLength(2);
    expect(milk.left).toBe(3);
    expect(milk.asked).toBe(3);
  });

  /** The anchor is the oldest line of the group, and its id keys the row. */
  it('keys a row by its oldest line', async () => {
    const rows = await rowsOf(new BasketMemory());

    expect(rowOf(rows, 'Milk').rowKey).toBe('zl-1');
  });

  it('sums a row out of its entries and never out of a stored number', async () => {
    const memory = new BasketMemory();
    const before = rowOf(await rowsOf(memory), 'Eggs');

    await memory.settle(BASKET, await targetOf(memory, before.rowKey), {
      outcome: 'BOUGHT',
      quantity: 2,
      from: before.left,
    });

    const after = rowOf(await rowsOf(memory), 'Eggs');
    expect(after.bought).toBe(before.bought + 2);
    expect(after.left).toBe(before.left - 2);
    // `bought + left`, by backend `0130` section 4, on every read.
    expect(after.asked).toBe(after.bought + after.left);
  });
});

/**
 * The state table of backend `0130` section 4, in the order it is tested.
 *
 * `SKIPPED` is absent because backend `0137` produces it and this fake models no
 * skip. Its place in the order is kept by the class, so the day it arrives it goes
 * where the table says rather than wherever it fits.
 */
describe('BasketMemory: the state of a row', () => {
  it('is WANTED while nothing has been said about it', async () => {
    expect(rowOf(await rowsOf(new BasketMemory()), 'Milk').state).toBe(
      'WANTED'
    );
  });

  it('is PARTLY when some units were bought and some are left', async () => {
    // Two of the eggs are bought in the fixture, and ten are still wanted.
    const eggs = rowOf(await rowsOf(new BasketMemory()), 'Eggs');

    expect(eggs.state).toBe('PARTLY');
    expect(eggs.bought).toBe(2);
    expect(eggs.left).toBeGreaterThan(0);
  });

  it('is DONE when nothing is left and something was bought', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    await memory.settle(BASKET, await targetOf(memory, eggs.rowKey), {
      outcome: 'BOUGHT',
      quantity: eggs.left,
      from: eggs.left,
    });

    expect(rowOf(await rowsOf(memory), 'Eggs').state).toBe('DONE');
  });

  /**
   * It beats `DONE` in the order, and it has to: a close buys nothing, so a row
   * whose shop had none would otherwise read as a purchase the moment its units
   * went. The glyph and the caption both rest on the two being told apart.
   */
  it('is NOT_AVAILABLE when the newest act says the shop had none', async () => {
    const bread = rowOf(await rowsOf(new BasketMemory()), 'Sourdough loaf');

    expect(bread.state).toBe('NOT_AVAILABLE');
    expect(bread.bought).toBe(0);
  });

  it('is NOT_AVAILABLE again after a close over a purchase', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    await memory.settle(BASKET, await targetOf(memory, eggs.rowKey), {
      outcome: 'NOT_AVAILABLE',
      from: eggs.left,
    });

    const after = rowOf(await rowsOf(memory), 'Eggs');
    expect(after.state).toBe('NOT_AVAILABLE');
    // The units somebody did buy are still bought: a close says the shop had no
    // more, not that the trolley was emptied.
    expect(after.bought).toBe(2);
  });
});

describe('BasketMemory: the counts', () => {
  /** Over rows that are not `REMOVED` and not `BOUGHT_ELSEWHERE`, the server's rule. */
  it('counts done, unavailable and the total', async () => {
    const basket = await new BasketMemory().getBasket(BASKET);

    // The butter another basket bought counts for nothing in this one (backend
    // `0203`, section 4), so nothing is done yet.
    expect(basket.progress).toEqual({ done: 0, unavailable: 1, total: 3 });
  });

  /** `total - done - unavailable`. The client never works it out. */
  it('answers pending beside the progress', async () => {
    const basket = await new BasketMemory().getBasket(BASKET);

    expect(basket.pending).toBe(2);
  });

  it('moves the counts as a row finishes', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    await memory.settle(BASKET, await targetOf(memory, eggs.rowKey), {
      outcome: 'BOUGHT',
      quantity: eggs.left,
      from: eggs.left,
    });

    const basket = await memory.getBasket(BASKET);
    // The eggs, and not the butter another basket bought.
    expect(basket.progress.done).toBe(1);
    expect(basket.pending).toBe(1);
  });
});

describe('BasketMemory: settling a row', () => {
  /**
   * Two phones in one shop moving one row is the ordinary case, and a gesture
   * whose meaning depends on where it started must be refused rather than
   * reinterpreted (velista `0054`).
   */
  it('refuses a `from` that is not where the row stands', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    expect(
      await codeOf(
        memory.settle(BASKET, await targetOf(memory, milk.rowKey), {
          outcome: 'BOUGHT',
          quantity: 1,
          from: milk.left + 1,
        })
      )
    ).toBe('stale_quantity');
  });

  /** Oldest entry first, up to what it still asks for, which is the server's rule. */
  it('divides the units oldest entry first when the caller names none', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    await memory.settle(BASKET, await targetOf(memory, milk.rowKey), {
      outcome: 'BOUGHT',
      quantity: 2,
      from: milk.left,
    });

    const after = rowOf(await rowsOf(memory), 'Milk');
    // The anchor asked for two and got both; the second household got none yet.
    expect(after.entries[0].bought).toBe(2);
    expect(after.entries[1].bought).toBe(0);
  });

  it('charges one named entry when the caller allocates by hand', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');
    const second = milk.entries[1];

    await memory.settle(BASKET, await targetOf(memory, milk.rowKey), {
      outcome: 'BOUGHT',
      quantity: 1,
      from: milk.left,
      allocations: [{ lineId: second.lineId, quantity: 1 }],
    });

    const after = rowOf(await rowsOf(memory), 'Milk');
    expect(after.entries[0].bought).toBe(0);
    expect(
      after.entries.find((entry) => entry.lineId === second.lineId)?.bought
    ).toBe(1);
  });

  /**
   * The server does not cap an absent quantity at what the row asks for any more:
   * buying three of a row that says two records three, because the extra unit is
   * real and belongs in the consumption history.
   */
  it('records more than the row asked for rather than capping it', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    await memory.settle(BASKET, await targetOf(memory, milk.rowKey), {
      outcome: 'BOUGHT',
      quantity: milk.left + 2,
      from: milk.left,
    });

    const after = rowOf(await rowsOf(memory), 'Milk');
    expect(after.bought).toBe(milk.left + 2);
    expect(after.left).toBe(0);
  });

  /**
   * A row whose anchor was just bought to zero must not turn the next tap on the
   * same row into a not found, which is why any entry's id addresses it.
   */
  it('answers a write addressed by any entry’s line id', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    const result = await memory.settle(
      BASKET,
      await targetOf(memory, milk.entries[1].lineId),
      {
        outcome: 'BOUGHT',
        quantity: 1,
        from: milk.left,
      }
    );

    expect(result.entries.map((entry) => entry.lineId)).toEqual(
      milk.entries.map((entry) => entry.lineId)
    );
  });

  it('answers the named lines as they now stand, and no row', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    const result = await memory.settle(
      BASKET,
      await targetOf(memory, eggs.rowKey),
      {
        outcome: 'BOUGHT',
        quantity: 1,
        from: eggs.left,
      }
    );

    expect(result.entries.map((entry) => entry.lineId)).toEqual([
      'zl-3',
      'zl-5',
    ]);
    expect(result.entries[0].bought).toBe(eggs.entries[0].bought + 1);
    expect(result.entries[0].tripItemId).toBe('item-eggs');
    expect(result).not.toHaveProperty('row');
    expect(result.skippedCount).toBe(0);
  });

  it('refuses a basket whose trip is over, with a code of its own', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');
    memory.status = 'FINISHED';

    expect(
      await codeOf(
        memory.settle(BASKET, await targetOf(memory, eggs.rowKey), {
          outcome: 'BOUGHT',
          quantity: 1,
          from: eggs.left,
        })
      )
    ).toBe('basket_finished');
  });
});

describe('BasketMemory: taking a row back', () => {
  it('gives units back, newest purchase first', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    await memory.revert(BASKET, await targetOf(memory, eggs.rowKey), {
      target: 'UNITS',
      units: 1,
      from: eggs.bought,
    });

    const after = rowOf(await rowsOf(memory), 'Eggs');
    expect(after.bought).toBe(1);
  });

  it('refuses a `from` that is not what the row has bought', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    expect(
      await codeOf(
        memory.revert(BASKET, await targetOf(memory, eggs.rowKey), {
          target: 'UNITS',
          units: 1,
          from: eggs.bought + 5,
        })
      )
    ).toBe('stale_quantity');
  });

  /**
   * A close holds no units, so that branch has no number to take back and no
   * `from` to check it against: the two targets are one gesture aimed twice.
   */
  it('takes a close back, which restores the row to what it asks for', async () => {
    const memory = new BasketMemory();
    const bread = rowOf(await rowsOf(memory), 'Sourdough loaf');

    await memory.revert(BASKET, await targetOf(memory, bread.rowKey), {
      target: 'CLOSE',
    });

    const after = rowOf(await rowsOf(memory), 'Sourdough loaf');
    expect(after.state).toBe('WANTED');
    expect(after.left).toBe(bread.left);
  });

  it('refuses a close on a row that has none', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    expect(
      await codeOf(
        memory.revert(BASKET, await targetOf(memory, milk.rowKey), {
          target: 'CLOSE',
        })
      )
    ).toBe('validation_failed');
  });
});

describe('BasketMemory: renaming a row', () => {
  it('renames every line inside a row with no product', async () => {
    const memory = new BasketMemory();
    const loaf = rowOf(await rowsOf(memory), 'Sourdough loaf');

    const result = await memory.renameRow(
      BASKET,
      await targetOf(memory, loaf.rowKey),
      { content: 'Bread' }
    );

    expect(result.entries.map((entry) => entry.content)).toEqual(['Bread']);
    expect(rowOf(await rowsOf(memory), 'Bread').entries).toHaveLength(1);
  });

  /** A row with a product is named by the catalog (backend `0201`, section 4). */
  it('refuses a row whose lines hold a product', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    expect(
      await codeOf(
        memory.renameRow(BASKET, await targetOf(memory, milk.rowKey), {
          content: 'Whole milk',
        })
      )
    ).toBe('validation_failed');
  });

  /**
   * A name already on the basket is refused until the same request carries the
   * confirmation, which is backend `0113`'s rule and what the sheet's merge
   * question exists to ask.
   */
  it('refuses a name another row already holds, until the merge is confirmed', async () => {
    const memory = new BasketMemory();
    const loaf = rowOf(await rowsOf(memory), 'Sourdough loaf');

    expect(
      await codeOf(
        memory.renameRow(BASKET, await targetOf(memory, loaf.rowKey), {
          content: 'Butter',
        })
      )
    ).toBe('line_merge_required');

    const result = await memory.renameRow(
      BASKET,
      await targetOf(memory, loaf.rowKey),
      { content: 'Butter', confirmMerge: true }
    );
    expect(result.entries[0].content).toBe('Butter');
  });

  it('refuses a blank name', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');

    expect(
      await codeOf(
        memory.renameRow(BASKET, await targetOf(memory, milk.rowKey), {
          content: '   ',
        })
      )
    ).toBe('validation_failed');
  });
});

/**
 * Redaction, which is one collection since backend `0136`: the covered lists this
 * reader holds `WRITE` on, and no others.
 */
describe('BasketMemory: what a reader is served', () => {
  it('serves the covered lists to a reader who writes them', async () => {
    const basket = await new BasketMemory().getBasket(BASKET);

    expect(basket.lists.map((ref) => ref.listId)).toEqual([
      'list-weekly',
      'list-groceries',
    ]);
  });

  /**
   * A guest is served no ref at all, so every entry they hold names no list: they
   * know how much and never where.
   */
  it('serves a guest no list, and no entry they can place', async () => {
    const memory = new BasketMemory();
    memory.servesLists = false;

    const basket = await memory.getBasket(BASKET);

    expect(basket.lists).toEqual([]);
    expect(
      basket.rows.flatMap((row) => row.entries.map((entry) => entry.listId))
    ).toEqual(basket.rows.flatMap((row) => row.entries.map(() => null)));
  });

  /**
   * A list the basket covers but the reader does not write. It is in the fixture
   * so the "Other lists" heading and the unplaceable entry are reachable without a
   * second fake.
   */
  it('leaves an entry on a covered list it served no ref for unplaceable', async () => {
    const basket = await new BasketMemory().getBasket(BASKET);

    const eggs = rowOf(basket.rows, 'Eggs');
    expect(eggs.entries.some((entry) => entry.listId === null)).toBe(true);
  });

  /**
   * Since backend `0163` section 4 a guest picks the shop they are standing in
   * from the same list the owner sees (velista `0102`), so the shops reach them.
   */
  it('serves a guest the same shops the owner sees', async () => {
    const memory = new BasketMemory();
    const owner = await memory.getBasket(BASKET);
    memory.servesLists = false;

    const guest = await memory.getBasket(BASKET);

    expect([...guest.scopes.values()]).toEqual([...owner.scopes.values()]);
    expect(
      [...guest.scopes.values()].some((scope) => scope.locations.length > 0)
    ).toBe(true);
  });

  /** A read at a shop carries what that shop says about every product. */
  it('answers atShop for a read at one of its shops, and none without one', async () => {
    const memory = new BasketMemory();

    const anywhere = await memory.getBasket(BASKET);
    const atShop = await memory.getBasket(BASKET, 'loc-dia-victoria');

    expect([...anywhere.products.values()].map((item) => item.atShop)).toEqual(
      [...anywhere.products.values()].map(() => null)
    );
    const milk = atShop.products.get('item-milk-hacendado');
    expect(milk?.atShop).toEqual({
      priceScopeId: milk?.offers.find((item) => item.price === 1.05)
        ?.priceScopeId,
      price: 1.05,
      currency: 'EUR',
      available: null,
    });
  });
});

describe('BasketMemory: what a row says about approval', () => {
  /**
   * A line raised onto a list that vets its lines is waiting, and the row is the
   * only thing standing there to say so. It stays buyable either way (backend
   * `0130`, section 3).
   */
  it('says a row is awaiting approval while any entry is', async () => {
    const rows = await rowsOf(new BasketMemory());

    const milk = rowOf(rows, 'Milk');
    expect(milk.awaitingApproval).toBe(true);
    expect(milk.entries.some((entry) => entry.awaitingApproval)).toBe(true);
    // And still a thing to buy.
    expect(milk.state).toBe('WANTED');
  });

  it('says nothing about approval on a row every household agreed to', async () => {
    expect(
      rowOf(await rowsOf(new BasketMemory()), 'Sourdough loaf').awaitingApproval
    ).toBe(false);
  });

  /**
   * No client can compute it: a reader never learns the owner's permissions, and a
   * guest has none of their own to ask about. So the server answers, per entry.
   */
  it('serves demandEditable per entry', async () => {
    const eggs = rowOf(await rowsOf(new BasketMemory()), 'Eggs');

    expect(eggs.entries.map((entry) => entry.demandEditable)).toEqual([
      true,
      false,
    ]);
  });
});

/**
 * A skip, its window, and what ends it (velista `0092`, section 3; backend
 * `0137`).
 *
 * The clock is the point of these. A skip is the one write on this screen whose
 * effect **expires**: twelve hours later the row is ordinary again and carries a
 * note saying when it was put off. `BasketMemory.now` is what lets a spec walk
 * past that edge, and without it only the half that happens immediately could be
 * tested at all.
 */
describe('BasketMemory: putting a row off for now', () => {
  const NOON = new Date('2026-09-01T12:00:00.000Z');

  function at(when: Date): BasketMemory {
    const memory = new BasketMemory();
    memory.now = () => when;
    return memory;
  }

  it('makes the row SKIPPED, with nothing bought and nothing closed', async () => {
    const memory = at(NOON);
    await memory.skip(BASKET, await targetOf(memory, 'zl-3'));

    const eggs = rowOf(await rowsOf(memory), 'Eggs');
    expect(eggs.state).toBe('SKIPPED');
    // The list did not move and nothing was bought: a skip is a state of the row
    // on this trip and never an outcome of a settle. Two households ask for the
    // eggs, ten and two, and one purchase of two stands against the first.
    expect(eggs.left).toBe(12);
    expect(eggs.bought).toBe(2);
  });

  it('leaves a skipped row pending, which is what the counts say', async () => {
    const memory = at(NOON);
    const before = (await memory.getLiveSummary()).pending;
    await memory.skip(BASKET, await targetOf(memory, 'zl-3'));

    // It counts toward no `done` and toward no `unavailable`, so the number of
    // things still to buy does not move. Somebody walking past the bread has not
    // finished with the bread.
    expect((await memory.getLiveSummary()).pending).toBe(before);
  });

  it('takes the skip back on the same row', async () => {
    const memory = at(NOON);
    await memory.skip(BASKET, await targetOf(memory, 'zl-3'));
    await memory.unskip(BASKET, await targetOf(memory, 'zl-3'));

    expect(rowOf(await rowsOf(memory), 'Eggs').state).toBe('PARTLY');
  });

  it('refuses a skip on a row with nothing left to get', async () => {
    // What stands in for the `from` every other row write carries: a row already
    // bought out is not one anybody is walking past.
    const memory = at(NOON);
    await memory.settle(BASKET, await targetOf(memory, 'zl-1'), {
      outcome: 'BOUGHT',
      quantity: 3,
      from: 3,
    });

    expect(
      await codeOf(memory.skip(BASKET, await targetOf(memory, 'zl-1')))
    ).toBe('conflict');
  });

  it('is ordinary again once the window has passed, and says when', async () => {
    const memory = at(NOON);
    await memory.skip(BASKET, await targetOf(memory, 'zl-1'));

    // Thirteen hours later, by the server\u2019s clock and never the browser\u2019s.
    memory.now = () => new Date(NOON.getTime() + 13 * 60 * 60 * 1000);

    const milk = rowOf(await rowsOf(memory), 'Milk');
    expect(milk.state).toBe('WANTED');
    expect(milk.note).toBe('SKIPPED_EARLIER');
    expect(milk.noteAt?.toISOString()).toBe(NOON.toISOString());
  });

  it('holds the state right up to the edge of the window', async () => {
    const memory = at(NOON);
    await memory.skip(BASKET, await targetOf(memory, 'zl-1'));

    memory.now = () => new Date(NOON.getTime() + 12 * 60 * 60 * 1000 - 1000);

    expect(rowOf(await rowsOf(memory), 'Milk').state).toBe('SKIPPED');
  });

  it('ends a skip with the first purchase, note and all', async () => {
    const memory = at(NOON);
    await memory.skip(BASKET, await targetOf(memory, 'zl-1'));
    memory.now = () => new Date(NOON.getTime() + 13 * 60 * 60 * 1000);

    // The purchase is what ends it, so the note goes with it: a person who
    // skipped the bread and then found it buys it, and the row has nothing left
    // to say about having been walked past.
    await memory.settle(BASKET, await targetOf(memory, 'zl-1'), {
      outcome: 'BOUGHT',
      quantity: 3,
      from: 3,
    });

    const milk = rowOf(await rowsOf(memory), 'Milk');
    expect(milk.state).toBe('DONE');
    expect(milk.note).toBeNull();
    expect(milk.noteAt).toBeNull();
  });
});

/**
 * Changing what a list asks for (velista `0092`, section 6).
 *
 * Three refusals and one disappearance, and each of the four is a rule the
 * screen rests on rather than a branch of this fake.
 */
/** Velista `0140` and backend `0202`, section 3. */
describe('BasketMemory: a change of product', () => {
  it('rewrites the buys of the trip, so the line follows the new product', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');
    await memory.settle(
      BASKET,
      { rowKey: milk.rowKey, lineIds: ['zl-1'] },
      {
        outcome: 'BOUGHT',
        quantity: 1,
        from: milk.entries[0].left,
        itemId: milk.productId ?? undefined,
        allocations: [{ lineId: 'zl-1', quantity: 1 }],
      }
    );

    const result = await memory.changeProduct(BASKET, {
      lineIds: ['zl-1'],
      itemId: 'item-milk-pascual',
      keep: false,
    });

    expect(result.entries[0]).toMatchObject({
      lineId: 'zl-1',
      tripItemId: 'item-milk-pascual',
      bought: 1,
    });
  });

  it('makes the product the favourite of each line with keep', async () => {
    const memory = new BasketMemory();

    const result = await memory.changeProduct(BASKET, {
      lineIds: ['zl-1'],
      itemId: 'item-new',
      keep: true,
    });

    expect(result.entries[0].favoriteItemId).toBe('item-new');
    expect(result.entries[0].itemIds).toContain('item-new');
  });

  it('refuses a line the basket does not cover', async () => {
    const memory = new BasketMemory();
    expect(
      await codeOf(
        memory.changeProduct(BASKET, {
          lineIds: ['zl-nope'],
          itemId: 'item-milk-pascual',
          keep: false,
        })
      )
    ).toBe('not_found');
  });
});

describe('BasketMemory: what a list asks for', () => {
  it('moves one household\u2019s ask and leaves the other alone', async () => {
    const memory = new BasketMemory();
    await memory.setDemand(BASKET, {
      lineId: 'zl-1',
      quantity: 5,
      from: 2,
    });

    const milk = rowOf(await rowsOf(memory), 'Milk');
    expect(milk.entries[0].left).toBe(5);
    // The other household asked for one and still asks for one: a row is two
    // lists, and this write names one of them.
    expect(milk.entries[1].left).toBe(1);
  });

  it('reads `quantity` as the whole ask, leaving what was bought (backend 0274)', async () => {
    const memory = new BasketMemory();
    const before = rowOf(await rowsOf(memory), 'Milk');
    await memory.settle(BASKET, await targetOf(memory, before.rowKey), {
      outcome: 'BOUGHT',
      quantity: 1,
      from: before.left,
    });
    const bought = rowOf(await rowsOf(memory), 'Milk').entries[0];
    expect([bought.bought, bought.left, bought.asked]).toEqual([1, 1, 2]);

    await memory.setDemand(BASKET, {
      lineId: bought.lineId,
      quantity: 4,
      from: bought.left,
    });

    const after = rowOf(await rowsOf(memory), 'Milk').entries[0];
    expect(after.asked).toBe(4);
    expect(after.bought).toBe(1);
    expect(after.left).toBe(3);
  });

  it('refuses a `from` that is not where the entry stands', async () => {
    const memory = new BasketMemory();
    expect(
      await codeOf(
        memory.setDemand(BASKET, {
          lineId: 'zl-1',
          quantity: 5,
          from: 9,
        })
      )
    ).toBe('stale_quantity');
  });

  it('refuses an entry the owner may not change', async () => {
    // The one field no client can compute: the rule is asked of the basket\u2019s
    // owner on the entry\u2019s list, and a reader never learns those permissions.
    const memory = new BasketMemory();
    expect(
      await codeOf(
        memory.setDemand(BASKET, {
          lineId: 'zl-5',
          quantity: 1,
          from: 2,
        })
      )
    ).toBe('forbidden');
  });

  it('allows zero, which is the line asking for nothing', async () => {
    const memory = new BasketMemory();
    // Zero is not a removal: the line stays on its list asking for nothing,
    // which is backend `0047`\u2019s "stocked". The row stays too, because the other
    // household on it still asks for two.
    await memory.setDemand(BASKET, {
      lineId: 'zl-3',
      quantity: 0,
      from: 10,
    });

    const eggs = rowOf(await rowsOf(memory), 'Eggs');
    expect(eggs.entries[0].left).toBe(0);
    expect(eggs.left).toBe(2);
  });

  it('answers no line when nothing is left of it and nothing was bought', async () => {
    const memory = new BasketMemory();
    // The loaf: one household, one unit, and this basket bought none of it.
    // Taking the ask to zero leaves nothing to buy, so the row is not a thing to
    // buy any more and it leaves the view.
    const result = await memory.setDemand(BASKET, {
      lineId: 'zl-4',
      quantity: 0,
      from: 1,
    });

    expect(result.entries).toEqual([]);
    expect(
      (await rowsOf(memory)).some((row) => row.content === 'Sourdough loaf')
    ).toBe(false);
  });
});

/** Adding a line, which names a list and goes through that list\u2019s own rules. */
describe('BasketMemory: adding a line', () => {
  it('puts a new line on the named list and answers it, in a row of its own', async () => {
    const memory = new BasketMemory();
    const result = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Batteries',
      quantity: 1,
    });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      content: 'Batteries',
      listId: 'list-weekly',
      itemIds: [],
      canWrite: true,
    });
    expect(rowOf(await rowsOf(memory), 'Batteries').productId).toBeNull();
  });

  it('answers the line the list already asks for, and changes nothing (backend 0260)', async () => {
    // The list\u2019s own add meets by the same key (backend `0091`), so the answer
    // is a row that was already on the screen under a key nobody named. It is
    // shown, not raised (velista `0185`).
    const memory = new BasketMemory();
    const result = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: '  milk ',
      quantity: 1,
      // The products the list's Milk holds, in another order. The name alone
      // is not a match.
      itemIds: [
        'item-milk-central',
        'item-milk-hacendado',
        'item-milk-pascual',
      ],
    });

    expect(result.entries.map((entry) => entry.lineId)).toEqual(['zl-1']);
    expect(result.entries[0].left).toBe(2);
    expect(result.addOutcome).toBe('alreadyOnList');
  });

  it('meets a line of several products that holds the product (backend 0260, R5)', async () => {
    const memory = new BasketMemory();
    const result = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-pascual'],
    });

    expect(result.entries.map((entry) => entry.lineId)).toEqual(['zl-1']);
    expect(result.addOutcome).toBe('alreadyOnList');
    expect(rowOf(await rowsOf(memory), 'Milk').entries[0].left).toBe(2);
  });

  it('makes a product on no line at one step of its unit when no amount is given', async () => {
    const memory = new BasketMemory();
    const result = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Plátanos',
      unit: 'GRAM',
      itemIds: ['item-bananas'],
    });

    expect(result.addOutcome).toBe('created');
    expect(result.entries[0]).toMatchObject({ left: 25 });
  });

  it('draws a free text line in grams as a row in grams (the owner, 2026-11-17)', async () => {
    const memory = new BasketMemory();
    const result = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Queso de la feria',
      quantity: 500,
      unit: 'GRAM',
    });

    expect(result.addOutcome).toBe('created');
    expect(result.entries[0]).toMatchObject({ left: 500, unit: 'GRAM' });
    const row = rowOf(await rowsOf(memory), 'Queso de la feria');
    expect(row.unit).toBe('GRAM');
    expect(row.entries[0]).toMatchObject({ left: 500, unit: 'GRAM' });
  });

  it('refuses a product the list counts in another unit, naming the line', async () => {
    const memory = new BasketMemory();
    let refusal: unknown = null;
    try {
      await memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Milk',
        quantity: 25,
        unit: 'MILLILITER',
        itemIds: ['item-milk-pascual'],
      });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toMatchObject({
      code: 'line_unit_differs',
      status: 409,
      details: {
        line: { lineId: 'zl-1', content: 'Milk', unit: 'UNIT' },
        unit: 'MILLILITER',
        index: null,
      },
    });
    expect(rowOf(await rowsOf(memory), 'Milk').entries[0].left).toBe(2);
  });

  it('lands on a later line in its own unit before refusing for an earlier one of another unit', async () => {
    const memory = new BasketMemory();
    const breakfast = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Desayuno',
      quantity: 500,
      unit: 'MILLILITER',
      itemIds: ['item-milk-pascual', 'item-bread'],
    });
    expect(breakfast.addOutcome).toBe('created');
    const breakfastId = breakfast.entries[0].lineId;

    const met = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 25,
      unit: 'MILLILITER',
      itemIds: ['item-milk-pascual'],
    });

    expect(met.addOutcome).toBe('alreadyOnList');
    expect(met.entries.map((entry) => entry.lineId)).toEqual([breakfastId]);
    expect(rowOf(await rowsOf(memory), 'Milk').entries[0].left).toBe(2);
  });

  it('refuses a list this reader was not served', async () => {
    const memory = new BasketMemory();
    expect(
      await codeOf(
        memory.addLine(BASKET, {
          targetListId: 'list-office',
          content: 'Paper',
          quantity: 1,
        })
      )
    ).toBe('forbidden');
  });

  it('shows the one line that holds a product under a typed name, and raises it from zero (backend 0260)', async () => {
    const memory = new BasketMemory();
    const met = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'milk',
      askIfAmbiguous: true,
    });
    expect(met.entries.map((entry) => entry.lineId)).toEqual(['zl-1']);
    expect(met.entries[0].left).toBe(2);
    expect(met.addOutcome).toBe('alreadyOnList');

    await memory.setDemand(BASKET, { lineId: 'zl-1', quantity: 0, from: 2 });
    const raised = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'milk',
      askIfAmbiguous: true,
    });
    expect(raised.entries[0]).toMatchObject({ lineId: 'zl-1', left: 1 });
    expect(raised.addOutcome).toBe('raised');
  });

  it('makes a typed name a line of one piece when it states no amount', async () => {
    const memory = new BasketMemory();
    const result = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Batteries',
    });

    expect(result.addOutcome).toBe('created');
    expect(result.entries[0]).toMatchObject({ left: 1 });
  });

  it('asks which line when two lines at zero hold a product under the name, and takes the answer', async () => {
    const memory = new BasketMemory();
    const second = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-oat'],
    });
    const secondId = second.entries[0].lineId;
    expect(second.addOutcome).toBe('created');
    await memory.setDemand(BASKET, { lineId: 'zl-1', quantity: 0, from: 2 });
    await memory.setDemand(BASKET, { lineId: secondId, quantity: 0, from: 1 });

    let refusal: unknown = null;
    try {
      await memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Milk',
        askIfAmbiguous: true,
      });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: 'line_add_needs_choice',
      status: 409,
    });
    expect(
      (
        refusal as { details: { lines: { lineId: string; unit: string }[] } }
      ).details.lines.map(({ lineId, unit }) => ({ lineId, unit }))
    ).toEqual([
      { lineId: secondId, unit: 'UNIT' },
      { lineId: 'zl-1', unit: 'UNIT' },
    ]);

    const into = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      intoLineId: secondId,
    });
    expect(into.entries[0]).toMatchObject({ lineId: secondId, left: 1 });

    const fresh = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      newLine: true,
    });
    expect(['zl-1', secondId]).not.toContain(fresh.entries[0].lineId);
  });

  it('names every match that is a basket row when the add cannot ask, a line at zero that was bought included (backend 0300, rule 9)', async () => {
    const memory = new BasketMemory();
    // Milk is bought down to zero here, so its line stays a row of this basket.
    const milk = rowOf(await rowsOf(memory), 'Milk');
    await memory.settle(BASKET, await targetOf(memory, milk.rowKey), {
      outcome: 'BOUGHT',
      quantity: 2,
      allocations: [{ lineId: 'zl-1', quantity: 2 }],
      from: milk.left,
    });
    const second = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-oat'],
    });
    const secondId = second.entries[0].lineId;
    // The wanted line is first on the list, so the add lands on it.
    const stored = (
      memory as unknown as { _lines: { id: string; position?: number }[] }
    )._lines;
    for (const held of stored) {
      held.position = held.id === secondId ? 0 : 10;
    }

    const shown = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
    });

    // Nothing is written; both lines are rows, the one at zero too.
    expect(shown.addOutcome).toBe('alreadyOnList');
    expect(shown.entries.map((entry) => entry.lineId).sort()).toEqual(
      ['zl-1', secondId].sort()
    );

    // A line at zero with no buy is no row, so it has no entry.
    await memory.setDemand(BASKET, { lineId: secondId, quantity: 0, from: 1 });
    const third = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-goat'],
    });
    for (const held of stored) {
      held.position = held.id === third.entries[0].lineId ? 0 : 10;
    }
    const after = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
    });
    expect(after.entries.map((entry) => entry.lineId)).not.toContain(secondId);
    expect(after.entries.map((entry) => entry.lineId)).toContain(
      third.entries[0].lineId
    );
  });

  it('asks about the lines of a typed name in the order the list draws them (backend 0296)', async () => {
    const memory = new BasketMemory();
    const second = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-oat'],
    });
    const secondId = second.entries[0].lineId;
    const asked = async () => {
      let refusal: unknown = null;
      try {
        await memory.addLine(BASKET, {
          targetListId: 'list-weekly',
          content: 'Milk',
          askIfAmbiguous: true,
        });
      } catch (error) {
        refusal = error;
      }
      return (
        refusal as { details: { lines: { lineId: string }[] } }
      ).details.lines.map(({ lineId }) => lineId);
    };

    // The newest join first, as core and `LineMemory` order them (backend 0296).
    expect(await asked()).toEqual([secondId, 'zl-1']);

    // A line that was at 0 joins again when it is asked for, and is first then.
    const first = (await memory.getBasket(BASKET)).rows
      .flatMap((row) => row.entries)
      .find((entry) => entry.lineId === 'zl-1');
    await memory.setDemand(BASKET, {
      lineId: 'zl-1',
      quantity: 0,
      from: first?.left ?? 0,
    });
    await memory.setDemand(BASKET, { lineId: 'zl-1', quantity: 1, from: 0 });
    expect(await asked()).toEqual(['zl-1', secondId]);
  });

  it('asks about a chosen product two lines hold, above zero too, and refuses a new line beside it (the ruling of 2026-11-16)', async () => {
    const memory = new BasketMemory();
    const second = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Oat milk',
      quantity: 1,
      itemIds: ['item-milk-hacendado', 'item-milk-oat'],
    });
    const secondId = second.entries[0].lineId;
    await memory.setDemand(BASKET, { lineId: secondId, quantity: 0, from: 1 });

    let refusal: unknown = null;
    try {
      await memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Milk',
        quantity: 1,
        itemIds: ['item-milk-hacendado'],
        askIfAmbiguous: true,
      });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({ code: 'line_add_needs_choice' });
    const lines = (
      refusal as {
        details: {
          lines: {
            lineId: string;
            outcome: string;
            resultingQuantity: number;
          }[];
        };
      }
    ).details.lines;
    expect(lines).toEqual([
      expect.objectContaining({
        lineId: secondId,
        outcome: 'RAISED',
        resultingQuantity: 1,
      }),
      expect.objectContaining({
        lineId: 'zl-1',
        outcome: 'RAISED',
        resultingQuantity: 3,
      }),
    ]);

    expect(
      await codeOf(
        memory.addLine(BASKET, {
          targetListId: 'list-weekly',
          content: 'Milk',
          quantity: 1,
          itemIds: ['item-milk-hacendado'],
          newLine: true,
        })
      )
    ).toBe('validation_failed');

    const shown = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-milk-hacendado'],
      intoLineId: 'zl-1',
    });
    expect(shown.addOutcome).toBe('raised');
    expect(shown.entries[0]).toMatchObject({ lineId: 'zl-1', left: 3 });
  });

  it('refuses an add on a finished trip', async () => {
    const memory = new BasketMemory();
    memory.status = 'FINISHED';
    expect(
      await codeOf(
        memory.addLine(BASKET, {
          targetListId: 'list-weekly',
          content: 'Batteries',
          quantity: 1,
        })
      )
    ).toBe('basket_finished');
  });
});

/**
 * Velista `0131`: what another basket bought (backend `0188`).
 *
 * The fake keeps the server's rules here too, so the app in its memory mode
 * shows the row and a spec meets the refusals the real server makes.
 */
describe('BasketMemory: a line bought through another basket (velista 0131, 0142)', () => {
  const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

  it('keeps the row as BOUGHT_ELSEWHERE, with the count and the note, and no purchase of its own', async () => {
    const butter = rowOf(await rowsOf(new BasketMemory()), 'Butter');

    // Backend `0203`: nothing left, none of it bought here, somebody bought it.
    expect(butter.state).toBe('BOUGHT_ELSEWHERE');
    expect(butter.left).toBe(0);
    expect(butter.bought).toBe(0);
    expect(butter.boughtElsewhere).toBe(1);
    expect(butter.note).toBe('BOUGHT_ON_ANOTHER_BASKET');
    expect(butter.noteAt).not.toBeNull();
    expect(butter.entries[0].boughtElsewhere).toBe(1);
    expect(butter.entries[0].state).toBe('BOUGHT_ELSEWHERE');
    // Nobody is named: the purchase is not an act of this basket.
    expect(butter.touchedBy).toBeNull();
  });

  /** The row leaves when a read no longer holds it. There is no event. */
  it('drops the row once the six hours have passed, by its own clock', async () => {
    const memory = new BasketMemory();
    memory.now = () => new Date(Date.now() + SIX_HOURS_MS + 60_000);

    const rows = await rowsOf(memory);

    expect(rows.some((row) => row.content === 'Butter')).toBe(false);
  });

  it('keeps a row with something left as it was, with the count and the note', async () => {
    const memory = new BasketMemory();
    memory.buyElsewhere('zl-1', 1);

    const milk = rowOf(await rowsOf(memory), 'Milk');

    expect(milk.left).toBe(2);
    expect(milk.state).toBe('WANTED');
    expect(milk.boughtElsewhere).toBe(1);
    expect(milk.note).toBe('BOUGHT_ON_ANOTHER_BASKET');
  });

  /** One basket never takes back a purchase of another (backend `0188`). */
  it('refuses a revert on a row this basket bought none of', async () => {
    const memory = new BasketMemory();
    const butter = rowOf(await rowsOf(memory), 'Butter');

    expect(
      await codeOf(
        memory.revert(BASKET, await targetOf(memory, butter.rowKey), {
          target: 'UNITS',
          units: 1,
          from: 0,
        })
      )
    ).toBe('validation_failed');
    expect(rowOf(await rowsOf(memory), 'Butter').boughtElsewhere).toBe(1);
  });

  it('makes the row wanted again when the list asks for more', async () => {
    const memory = new BasketMemory();
    const butter = rowOf(await rowsOf(memory), 'Butter');

    const result = await memory.setDemand(BASKET, {
      lineId: butter.entries[0].lineId,
      quantity: 1,
      from: 0,
    });

    expect(result.entries[0]).toMatchObject({
      state: 'WANTED',
      left: 1,
      boughtElsewhere: 1,
    });
    expect(rowOf(await rowsOf(memory), 'Butter').state).toBe('WANTED');
  });
});

/**
 * Velista `0142`: a buy made outside this basket is a change (backend `0203`).
 *
 * The twin writes the change the server writes, with the origin the changes
 * sheet draws, so the sheet is reachable with no backend.
 */
describe('BasketMemory: a buy made outside this basket is a change', () => {
  const CONTEXT = {
    nameFor: () => null,
    listFor: () => null,
    contentFor: (rowKey: string) => (rowKey === 'zl-1' ? 'Milk' : null),
  };

  async function newest(memory: BasketMemory) {
    return (await memory.changes(BASKET, CONTEXT)).items[0];
  }

  it('writes a BOUGHT change through another basket, and marks the row', async () => {
    const memory = new BasketMemory();
    memory.buyElsewhere('zl-1', 1, {
      kind: 'ANOTHER_BASKET',
      ownerUserId: 'u-lucia',
      buyerUserId: 'u-lucia',
    });

    expect(await newest(memory)).toMatchObject({
      kind: 'BOUGHT',
      quantityBefore: 2,
      quantityAfter: 1,
      unseen: true,
      actor: { participantId: null, userId: 'u-lucia' },
      origin: {
        kind: 'ANOTHER_BASKET',
        owner: { participantId: null, userId: 'u-lucia' },
      },
    });
    const milk = rowOf(await rowsOf(memory), 'Milk');
    expect(milk.mark).toBe('CHANGED');
    expect((await memory.getBasket(BASKET)).unseenChangeCount).toBe(7);
  });

  it('closes a line bought on the list page with its own note and origin', async () => {
    const memory = new BasketMemory();
    memory.buyElsewhere('zl-1', 2, { kind: 'LIST', buyerUserId: 'u-ana' });

    const entry = rowOf(await rowsOf(memory), 'Milk').entries.find(
      (held) => held.lineId === 'zl-1'
    );
    expect(entry?.state).toBe('BOUGHT_ELSEWHERE');
    expect(rowOf(await rowsOf(memory), 'Milk').note).toBe('BOUGHT_ON_THE_LIST');
    expect(await newest(memory)).toMatchObject({
      kind: 'BOUGHT',
      quantityAfter: 0,
      origin: { kind: 'LIST' },
    });
  });

  it('makes a whole row BOUGHT_ELSEWHERE once every line of it is bought outside', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');
    for (const entry of milk.entries) {
      memory.buyElsewhere(entry.lineId, entry.left);
    }

    const bought = rowOf(await rowsOf(memory), 'Milk');
    expect(bought.state).toBe('BOUGHT_ELSEWHERE');
    expect(bought.note).toBe('BOUGHT_ON_ANOTHER_BASKET');
    expect((await memory.getBasket(BASKET)).progress.total).toBe(
      (await new BasketMemory().getBasket(BASKET)).progress.total - 1
    );
  });

  it('writes a BUY_REVERTED change when the other basket takes its buy back', async () => {
    const memory = new BasketMemory();
    memory.buyElsewhere('zl-1', 2);
    memory.revertElsewhere('zl-1', 2);

    expect(await newest(memory)).toMatchObject({
      kind: 'BUY_REVERTED',
      quantityBefore: 0,
      quantityAfter: 2,
      origin: { kind: 'ANOTHER_BASKET' },
    });
    expect(rowOf(await rowsOf(memory), 'Milk').left).toBe(3);
  });

  it('writes no change for a buy that moved no quantity', async () => {
    const memory = new BasketMemory();
    const before = (await memory.changes(BASKET, CONTEXT)).items.length;
    memory.buyElsewhere('zl-7', 1);

    expect((await memory.changes(BASKET, CONTEXT)).items).toHaveLength(before);
  });

  it('tells a reader served no list nobody, which is a guest’s view', async () => {
    const memory = new BasketMemory();
    memory.servesLists = false;
    memory.buyElsewhere('zl-1', 1);

    expect(await newest(memory)).toMatchObject({
      actor: null,
      origin: { kind: 'ANOTHER_BASKET', owner: null },
    });
  });
});

/**
 * A rename on a list page (backend `0297`; the owner, 2026-12-23).
 *
 * `zl-4` is the Sourdough loaf, which holds no product. The viewer has seen the
 * seeded changes, so every mark here is of the rename under test.
 */
describe('BasketMemory: a rename on a list page is a change', () => {
  function seen(): BasketMemory {
    const memory = new BasketMemory();
    memory.seenThrough = 'chg-5';
    return memory;
  }

  /** The Sourdough loaf and a line of the groceries under one name, seen. */
  async function twoOfOneName(): Promise<{ memory: BasketMemory; id: string }> {
    const memory = seen();
    const added = await memory.addLine(BASKET, {
      targetListId: 'list-groceries',
      content: 'Sourdough loaf',
      quantity: 1,
    });
    return { memory, id: added.entries[0].lineId };
  }

  const markOf = async (memory: BasketMemory, content: string) =>
    rowOf(await rowsOf(memory), content).mark;

  it('says nothing when the line is outside the basket on both sides', async () => {
    const { memory, id } = await twoOfOneName();
    memory.renameOnList(id, 'Rye loaf', 0);
    memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
    memory.renameOnList(id, 'Sourdough loaf');

    const basket = await memory.getBasket(BASKET);
    expect(basket.rows.every((row) => row.mark === null)).toBe(true);
    expect(basket.unseenChangeCount).toBe(0);
    expect(basket.newestUnseenChangeId).toBeNull();
    expect(await memory.getMarks()).toEqual({
      unseenChangeCount: 0,
      newestUnseenChangeId: null,
      lines: new Map(),
    });
    // The changes page still lists it.
    const page = await memory.changes(BASKET, {
      nameFor: () => null,
      listFor: () => null,
      contentFor: () => null,
    });
    expect(page.items[0]).toMatchObject({ kind: 'RENAMED', unseen: true });
  });

  it('marks the row the line went to and the row it left', async () => {
    const { memory, id } = await twoOfOneName();
    memory.renameOnList(id, 'Rye loaf');

    expect(await markOf(memory, 'Rye loaf')).toBe('CHANGED');
    expect(await markOf(memory, 'Sourdough loaf')).toBe('CHANGED');
    expect((await memory.getBasket(BASKET)).unseenChangeCount).toBe(1);
    expect((await memory.getMarks()).lines).toEqual(
      new Map([
        [id, 'CHANGED'],
        ['zl-4', 'CHANGED'],
      ])
    );
  });

  it('marks no old row when no line is left in it', async () => {
    const memory = seen();
    memory.renameOnList('zl-4', 'Rye loaf');

    const marked = (await rowsOf(memory)).filter((row) => row.mark !== null);
    expect(marked.map((row) => row.content)).toEqual(['Rye loaf']);
  });

  it('marks both rows when the line left the basket in the same edit', async () => {
    const memory = seen();
    const other = await memory.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Rye loaf',
      quantity: 1,
    });
    const third = await memory.addLine(BASKET, {
      targetListId: 'list-groceries',
      content: 'Sourdough loaf',
      quantity: 1,
    });
    memory.renameOnList(third.entries[0].lineId, 'Rye loaf', 0);

    expect((await memory.getMarks()).lines).toEqual(
      new Map([
        ['zl-4', 'CHANGED'],
        [other.entries[0].lineId, 'CHANGED'],
      ])
    );
    expect((await memory.getBasket(BASKET)).unseenChangeCount).toBe(1);
  });

  it('reads a value a later change moved from that change', async () => {
    const { memory, id } = await twoOfOneName();
    memory.renameOnList(id, 'Rye loaf');
    // The second edit takes it off the basket, so the first is judged by the
    // amount the line had then and not by the zero it has now.
    memory.renameOnList(id, 'Brown loaf', 0);

    expect((await memory.getBasket(BASKET)).unseenChangeCount).toBe(2);
    expect(await markOf(memory, 'Sourdough loaf')).toBe('CHANGED');
  });

  it('leaves ADDED on a row that also lost a line', async () => {
    const { memory, id } = await twoOfOneName();
    // Before the add of the Sourdough loaf in the log.
    memory.seenThrough = 'chg-4';
    memory.renameOnList(id, 'Rye loaf');

    expect(await markOf(memory, 'Sourdough loaf')).toBe('ADDED');
  });

  describe('onto the name of another line of its list', () => {
    /** Two lines of the groceries, and the Sourdough loaf of the other list. */
    async function twoOnOneList() {
      const memory = seen();
      const add = async (content: string) =>
        (
          await memory.addLine(BASKET, {
            targetListId: 'list-groceries',
            content,
            quantity: 1,
          })
        ).entries.find((entry) => entry.listId === 'list-groceries')
          ?.lineId as string;
      return {
        memory,
        loaf: await add('Sourdough loaf'),
        rye: await add('Rye loaf'),
      };
    }

    it('marks the row of the line that stays and the row the other left', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      memory.renameOnList(loaf, 'rye  LOAF');

      const row = rowOf(await rowsOf(memory), 'Rye loaf');
      expect(row.entries.map((entry) => entry.lineId)).toEqual([rye]);
      expect(row.left).toBe(2);
      const marks = await memory.getMarks();
      expect(marks.lines).toEqual(
        new Map([
          [rye, 'CHANGED'],
          ['zl-4', 'CHANGED'],
        ])
      );
      expect(marks.unseenChangeCount).toBe(1);
      // The changes page names the row of the line that stayed.
      const page = await memory.changes(BASKET, {
        nameFor: () => null,
        listFor: () => null,
        contentFor: () => null,
      });
      expect(page.items[0]).toMatchObject({
        kind: 'MERGED',
        rowKey: row.rowKey,
        contentBefore: 'Sourdough loaf',
        contentAfter: 'Rye loaf',
        quantityBefore: 1,
        quantityAfter: 2,
      });
    });

    it('says nothing when the line that went was outside the basket', async () => {
      const { memory, loaf } = await twoOnOneList();
      memory.renameOnList(loaf, 'Brown loaf', 0);
      memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
      memory.renameOnList(loaf, 'Rye loaf');

      expect(await memory.getMarks()).toEqual({
        unseenChangeCount: 0,
        newestUnseenChangeId: null,
        lines: new Map(),
      });
    });

    it('counts nothing for two lines at zero when the renamed one stays', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      memory.renameOnList(loaf, 'Brown loaf', 0);
      memory.renameOnList(rye, 'Oat loaf', 0);
      memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
      memory.renameOnList(rye, 'Brown loaf');

      expect(await memory.getMarks()).toEqual({
        unseenChangeCount: 0,
        newestUnseenChangeId: null,
        lines: new Map(),
      });
    });

    it('marks two lines at zero when a buy keeps the one that stays in the basket', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      memory.renameOnList(loaf, 'Brown loaf', 0);
      memory.buyElsewhere(rye, 1);
      memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
      memory.renameOnList(rye, 'Brown loaf');

      const marks = await memory.getMarks();
      expect(marks.lines).toEqual(new Map([[rye, 'CHANGED']]));
      expect(marks.unseenChangeCount).toBe(1);
    });

    it('marks both rows for a line at zero that was bought in the last hours', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      memory.buyElsewhere(loaf, 1);
      memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
      memory.renameOnList(loaf, 'Rye loaf');

      expect((await memory.getMarks()).lines).toEqual(
        new Map([
          [rye, 'CHANGED'],
          ['zl-4', 'CHANGED'],
        ])
      );
      // The buy went to the line that stayed.
      expect(rowOf(await rowsOf(memory), 'Rye loaf').boughtElsewhere).toBe(1);
    });

    it('marks the row it left when the renamed line is the one that stays', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      const newest = await memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Rye loaf',
        quantity: 1,
      });
      const kept = newest.entries.find((entry) => entry.lineId !== rye)
        ?.lineId as string;
      memory.renameOnList(rye, 'Sourdough loaf');

      const marks = await memory.getMarks();
      expect(marks.lines.get(rye)).toBe('CHANGED');
      expect(marks.lines.has(loaf)).toBe(false);
      expect(marks.lines.get(kept)).toBe('CHANGED');
      expect(marks.unseenChangeCount).toBe(1);
    });

    it('marks the row of the name when the renamed line that stays got its product from the other', async () => {
      const memory = seen();
      const lineOf = async (content: string, itemIds: string[]) =>
        (
          await memory.addLine(BASKET, {
            targetListId: 'list-groceries',
            content,
            itemIds,
            quantity: 1,
          })
        ).entries.find((entry) => entry.listId === 'list-groceries')
          ?.lineId as string;
      const oat = await lineOf('Oat loaf', ['item-oat-loaf']);
      const loaf = await lineOf('Sourdough loaf', []);
      memory.renameOnList(loaf, 'Oat loaf');

      const marks = await memory.getMarks();
      expect(marks.lines.has(oat)).toBe(false);
      expect(marks.lines).toEqual(
        new Map([
          [loaf, 'CHANGED'],
          ['zl-4', 'CHANGED'],
        ])
      );
      expect(marks.unseenChangeCount).toBe(1);
    });

    it('counts a renamed line that stays at zero only when the row it left is still there', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      memory.renameOnList(loaf, 'Brown loaf', 0);
      memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
      memory.renameOnList(rye, 'Brown loaf', 0);

      expect(await memory.getMarks()).toEqual({
        unseenChangeCount: 0,
        newestUnseenChangeId: null,
        lines: new Map(),
      });

      const other = await memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Rye loaf',
        quantity: 1,
      });
      const marks = await memory.getMarks();
      expect(marks.lines).toEqual(
        new Map([[other.entries[0].lineId, 'CHANGED']])
      );
      expect(marks.unseenChangeCount).toBe(1);
    });

    it('marks no row it left when the renamed line that stays was at zero', async () => {
      const { memory, rye } = await twoOnOneList();
      memory.renameOnList(rye, 'Oat loaf', 0);
      const newest = await memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Oat loaf',
        quantity: 1,
      });
      memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
      memory.renameOnList(rye, 'Sourdough loaf', 1);

      const marks = await memory.getMarks();
      expect(marks.lines.get(rye)).toBe('CHANGED');
      expect(marks.lines.has(newest.entries[0].lineId)).toBe(false);
    });

    it('marks the row the line left when the line that stayed is off the basket since', async () => {
      const { memory, loaf, rye } = await twoOnOneList();
      memory.renameOnList(loaf, 'Rye loaf');
      memory.renameOnList(rye, 'Brown loaf', 0);

      expect((await memory.getMarks()).lines).toEqual(
        new Map([['zl-4', 'CHANGED']])
      );
    });

    it('still counts a rename of a line a later merge took away', async () => {
      const { memory, loaf } = await twoOnOneList();
      memory.renameOnList(loaf, 'Brown loaf');
      memory.renameOnList(loaf, 'Rye loaf');

      const marks = await memory.getMarks();
      expect(marks.unseenChangeCount).toBe(2);
      // Nothing says if that line held a product, so its first row is not marked.
      expect(marks.lines.has('zl-4')).toBe(false);
    });
  });
});

/** A category edit on a line page (backend `0298`; the owner, 2026-12-23). */
describe('BasketMemory: a category edit on a line page is a change', () => {
  /** Two lines "Soup" with no category, on two lists: one row, seen. */
  function twoSoups() {
    const memory = new BasketMemory();
    const kept = memory.holdTyped('list-weekly', 'Soup', null);
    const moved = memory.holdTyped('list-groceries', 'Soup', null);
    memory.seenThrough = 'chg-5';
    return { memory, kept, moved };
  }

  it('marks the row the line went to and the row it left', async () => {
    const { memory, kept, moved } = twoSoups();
    memory.categorize(moved, 'c-dish');

    const soups = (await rowsOf(memory)).filter(
      (row) => row.content === 'Soup'
    );
    expect(soups.map((row) => [row.categoryId, row.mark])).toEqual([
      [null, 'CHANGED'],
      ['c-dish', 'CHANGED'],
    ]);
    const marks = await memory.getMarks();
    expect(marks.lines).toEqual(
      new Map([
        [kept, 'CHANGED'],
        [moved, 'CHANGED'],
      ])
    );
    expect(marks.unseenChangeCount).toBe(1);
  });

  it('says nothing when the line is outside the basket on both sides', async () => {
    const { memory, kept, moved } = twoSoups();
    memory.categorize(kept, 'c-dish');
    memory.renameOnList(moved, 'Broth', 0);
    memory.renameOnList(moved, 'Soup');
    memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
    memory.categorize(moved, 'c-dish');

    // The rename to "Soup" was of a line at zero, so it is not the newest one.
    expect((await memory.getMarks()).unseenChangeCount).toBe(0);
    expect((await rowsOf(memory)).every((row) => row.mark === null)).toBe(true);
  });

  it('counts nothing for a merge at zero when the old name is left under another category alone', async () => {
    const { memory, kept, moved } = twoSoups();
    memory.categorize(kept, 'c-dish');
    const broth = memory.holdTyped('list-groceries', 'Broth', null);
    memory.renameOnList(broth, 'Stock', 0);
    const last = memory.holdTyped('list-groceries', 'Soup', null);
    memory.renameOnList(moved, 'Bread soup');
    memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
    memory.renameOnList(last, 'Stock', 0);

    // "Soup" is still a row, and it is the one under the dish category.
    expect((await memory.getMarks()).unseenChangeCount).toBe(0);
    memory.categorize(kept, null);
    expect((await memory.getMarks()).lines.get(kept)).toBe('CHANGED');
    expect((await memory.getMarks()).unseenChangeCount).toBe(2);
  });

  it('judges a rename by the category the line had then', async () => {
    const { memory, kept, moved } = twoSoups();
    memory.renameOnList(moved, 'Broth');
    memory.categorize(moved, 'c-dish');

    // It left the "Soup" with no category, whatever it was put in after.
    const marked = (await memory.getMarks()).lines;
    expect(marked.get(kept)).toBe('CHANGED');
    expect(marked.get(moved)).toBe('CHANGED');
  });

  it('marks the row the line left when the same edit moved the amount', async () => {
    const { memory, kept, moved } = twoSoups();
    memory.categorize(moved, 'c-dish', 3);

    const marks = await memory.getMarks();
    expect(marks.lines).toEqual(
      new Map([
        [kept, 'CHANGED'],
        [moved, 'CHANGED'],
      ])
    );
    expect(marks.unseenChangeCount).toBe(1);
  });

  it('marks the row the line left when the same edit took it off the basket', async () => {
    const { memory, kept, moved } = twoSoups();
    memory.categorize(moved, 'c-dish', 0);

    const marks = await memory.getMarks();
    expect(marks.lines).toEqual(new Map([[kept, 'CHANGED']]));
    expect(marks.unseenChangeCount).toBe(1);
  });

  it('merges a rename only onto a line of its own category, and keys by it', async () => {
    const memory = new BasketMemory();
    const soup = memory.holdTyped('list-weekly', 'Soup', 'c-dish');
    const bare = memory.holdTyped('list-weekly', 'Soup', null);
    const broth = memory.holdTyped('list-groceries', 'Broth', 'c-dish');
    const stays = memory.holdTyped('list-groceries', 'Soup', 'c-dish');
    memory.seenThrough = 'chg-5';
    memory.renameOnList(bare, 'Broth');
    memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;

    // The "Broth" with no category is another row, so nothing is left to mark there.
    memory.renameOnList(broth, 'Soup');
    expect((await memory.getMarks()).lines).toEqual(
      new Map([
        [soup, 'CHANGED'],
        [stays, 'CHANGED'],
      ])
    );
  });

  it('keys the row a line that stays left by its category', async () => {
    const memory = new BasketMemory();
    const dish = memory.holdTyped('list-weekly', 'Soup', 'c-dish');
    memory.holdTyped('list-weekly', 'Soup', null);
    memory.holdTyped('list-groceries', 'Broth', 'c-dish');
    const renamed = memory.holdTyped('list-groceries', 'Soup', 'c-dish');
    memory.seenThrough = (await memory.getMarks()).newestUnseenChangeId;
    memory.renameOnList(renamed, 'Broth');

    // The "Soup" with no category lost nothing.
    expect((await memory.getMarks()).lines).toEqual(
      new Map([
        [dish, 'CHANGED'],
        [renamed, 'CHANGED'],
      ])
    );
  });
});

/** Velista `0139`: the shapes of backend `0201`, served with no backend. */
describe('BasketMemory: a row is a product (backend 0201)', () => {
  it('names the product of a row, and none for a row of free text', async () => {
    const rows = await rowsOf(new BasketMemory());

    expect(rowOf(rows, 'Milk').productId).toBe('item-milk-hacendado');
    expect(rowOf(rows, 'Eggs').productId).toBe('item-eggs');
    expect(rowOf(rows, 'Sourdough loaf').productId).toBeNull();
  });

  it('carries the line, its products and whether the reader writes it on every entry', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    expect(
      eggs.entries.map((entry) => [entry.content, entry.canWrite])
    ).toEqual([
      ['Eggs', true],
      ['Eggs', false],
    ]);
    expect(eggs.entries[0].itemIds).toEqual(['item-eggs']);
    expect(eggs.entries[0].tripItemId).toBeNull();
  });

  it('leaves a line at zero with no buy out of every row', async () => {
    const rows = await rowsOf(new BasketMemory());

    expect(
      rows.some((row) => row.entries.some((entry) => entry.lineId === 'zl-8'))
    ).toBe(false);
  });

  it('refuses a write naming a line the basket does not draw', async () => {
    const memory = new BasketMemory();

    expect(
      await codeOf(
        memory.settle(
          BASKET,
          { rowKey: 'zl-3', lineIds: ['zl-3', 'zl-8'] },
          { outcome: 'BOUGHT', quantity: 1, from: 10 }
        )
      )
    ).toBe('not_found');
  });

  it('checks from against the named lines only', async () => {
    const memory = new BasketMemory();

    await memory.settle(
      BASKET,
      { rowKey: 'zl-3', lineIds: ['zl-3'] },
      { outcome: 'BOUGHT', quantity: 1, from: 10 }
    );

    expect(rowOf(await rowsOf(memory), 'Eggs').entries[1].bought).toBe(0);
  });

  /** "Add it to another list" (velista `0139`, section 3). */
  it('raises a line at zero through the demand route, into the row of its product', async () => {
    const memory = new BasketMemory();

    const result = await memory.setDemand(BASKET, {
      lineId: 'zl-8',
      quantity: 2,
      from: 0,
    });

    expect(result.entries.map((entry) => entry.lineId)).toEqual(['zl-8']);
    expect(
      rowOf(await rowsOf(memory), 'Eggs').entries.map((entry) => entry.lineId)
    ).toEqual(['zl-3', 'zl-5', 'zl-8']);
  });

  it('answers the lists that can take a product, with the line a list holds at zero', async () => {
    const { lists } = await new BasketMemory().productLists(
      BASKET,
      'item-eggs'
    );

    expect(lists).toEqual([
      expect.objectContaining({
        listId: 'list-groceries',
        lineId: 'zl-8',
        lineName: 'Huevos',
        quantity: 0,
      }),
    ]);
  });

  it('answers a list that holds no line of the product with three nulls', async () => {
    const { lists } = await new BasketMemory().productLists(
      BASKET,
      'item-unknown'
    );

    expect(
      lists.map((list) => [
        list.listId,
        list.lineId,
        list.lineName,
        list.quantity,
      ])
    ).toEqual([
      ['list-weekly', null, null, null],
      ['list-groceries', null, null, null],
    ]);
  });

  it('refuses a guest', async () => {
    const memory = new BasketMemory();
    memory.me = { ...memory.me, kind: 'GUEST', userId: null };

    expect(await codeOf(memory.productLists(BASKET, 'item-eggs'))).toBe(
      'forbidden'
    );
  });

  it('says why when the reader is served no list (backend 0280)', async () => {
    const memory = new BasketMemory();
    memory.servesLists = false;

    expect(await memory.productLists(BASKET, 'item-eggs')).toEqual({
      lists: [],
      reason: 'NO_WRITABLE_LIST',
    });
  });
});

describe('BasketMemory: a row with no product (backend 0280, velista 0210)', () => {
  /** Sourdough loaf: a typed row on the weekly shop alone. */
  const LOAF = 'Sourdough loaf';

  it('names a list with no line of the row name, with three nulls', async () => {
    const memory = new BasketMemory();
    const loaf = rowOf(await rowsOf(memory), LOAF);

    expect(await memory.rowLists(BASKET, loaf.rowKey)).toEqual({
      lists: [
        expect.objectContaining({
          listId: 'list-groceries',
          lineId: null,
          lineName: null,
          quantity: null,
        }),
      ],
    });
  });

  it('names the line a list holds at 0 in the row unit, and leaves out one in another unit', async () => {
    const memory = new BasketMemory();
    const loaf = rowOf(await rowsOf(memory), LOAF);
    const added = await memory.addLine(BASKET, {
      targetListId: 'list-groceries',
      content: 'sourdough loaf',
      quantity: 1,
    });
    const lineId = added.entries.find(
      (entry) => entry.listId === 'list-groceries'
    )?.lineId;
    await memory.setDemand(BASKET, {
      lineId: lineId ?? '',
      quantity: 0,
      from: 1,
    });

    const [named] = (await memory.rowLists(BASKET, loaf.rowKey)).lists;
    expect(named).toMatchObject({ lineId, quantity: 0 });

    const grams = new BasketMemory();
    const gramLine = await grams.addLine(BASKET, {
      targetListId: 'list-groceries',
      content: LOAF,
      quantity: 500,
      unit: 'GRAM',
    });
    const gramId = gramLine.entries.find(
      (entry) => entry.listId === 'list-groceries'
    )?.lineId;
    await grams.setDemand(BASKET, {
      lineId: gramId ?? '',
      quantity: 0,
      from: 500,
      unit: 'GRAM',
    });
    const gramLoaf = rowOf(await rowsOf(grams), LOAF);

    expect(await grams.rowLists(BASKET, gramLoaf.rowKey)).toEqual({
      lists: [],
      reason: 'ON_EVERY_LIST',
    });
  });

  it('answers NO_OTHER_LIST when every covered list is one of the row lists', async () => {
    const memory = new BasketMemory();
    await memory.addLine(BASKET, {
      targetListId: 'list-groceries',
      content: LOAF,
      quantity: 1,
    });
    const loaf = rowOf(await rowsOf(memory), LOAF);

    expect(await memory.rowLists(BASKET, loaf.rowKey)).toEqual({
      lists: [],
      reason: 'NO_OTHER_LIST',
    });
  });

  it('answers NO_WRITABLE_LIST to a reader served no list', async () => {
    const memory = new BasketMemory();
    memory.servesLists = false;
    const loaf = rowOf(await rowsOf(memory), LOAF);

    expect(await memory.rowLists(BASKET, loaf.rowKey)).toEqual({
      lists: [],
      reason: 'NO_WRITABLE_LIST',
    });
  });

  it('refuses a guest, and answers conflict for a row that holds a product', async () => {
    const memory = new BasketMemory();
    const rows = await rowsOf(memory);

    expect(
      await codeOf(memory.rowLists(BASKET, rowOf(rows, 'Eggs').rowKey))
    ).toBe('conflict');
    memory.me = { ...memory.me, kind: 'GUEST', userId: null };
    expect(
      await codeOf(memory.rowLists(BASKET, rowOf(rows, LOAF).rowKey))
    ).toBe('forbidden');
  });

  it('buys for another list by making a line of the row name with no product, asking 0', async () => {
    const memory = new BasketMemory();
    const loaf = rowOf(await rowsOf(memory), LOAF);

    const answer = await memory.buyForList(BASKET, loaf.rowKey, {
      targetListId: 'list-groceries',
      lineId: null,
      quantity: 2,
      unit: loaf.unit,
    });

    const joined = answer.entries.find(
      (entry) => entry.listId === 'list-groceries'
    );
    expect(joined).toMatchObject({ bought: 2, asked: 0, content: LOAF });
    const after = rowOf(await rowsOf(memory), LOAF);
    expect(after.productId).toBeNull();
    expect(after.entries.map((entry) => entry.listId)).toContain(
      'list-groceries'
    );
  });

  it('answers conflict when the list holds the name in another unit since the read', async () => {
    const memory = new BasketMemory();
    const gramLine = await memory.addLine(BASKET, {
      targetListId: 'list-groceries',
      content: LOAF,
      quantity: 500,
      unit: 'GRAM',
    });
    const gramId = gramLine.entries.find(
      (entry) => entry.listId === 'list-groceries'
    )?.lineId;
    await memory.setDemand(BASKET, {
      lineId: gramId ?? '',
      quantity: 0,
      from: 500,
      unit: 'GRAM',
    });
    const loaf = rowOf(await rowsOf(memory), LOAF);

    expect(
      await codeOf(
        memory.buyForList(BASKET, loaf.rowKey, {
          targetListId: 'list-groceries',
          lineId: null,
          quantity: 1,
          unit: loaf.unit,
        })
      )
    ).toBe('conflict');
  });
});

describe('BasketMemory: a buy keeps the ask it met (backend 0274, velista 0201)', () => {
  const one = (lineId: string): BasketRowTarget => ({
    rowKey: lineId,
    lineIds: [lineId],
  });

  it('answers the original ask after a buy above it, and a revert of the extra gives nothing back', async () => {
    const memory = new BasketMemory();
    const line = rowOf(await rowsOf(memory), 'Milk').entries[0];

    await memory.settle(BASKET, one(line.lineId), {
      outcome: 'BOUGHT',
      quantity: line.left + 1,
      from: line.left,
      unit: 'UNIT',
    });
    const over = rowOf(await rowsOf(memory), 'Milk').entries[0];
    expect(over).toMatchObject({ left: 0, asked: line.asked });

    await memory.revert(BASKET, one(line.lineId), {
      target: 'UNITS',
      units: 1,
      from: over.bought,
    });
    const back = rowOf(await rowsOf(memory), 'Milk').entries[0];
    expect(back).toMatchObject({
      left: 0,
      bought: over.bought - 1,
      asked: line.asked,
    });

    await memory.revert(BASKET, one(line.lineId), {
      target: 'UNITS',
      units: 1,
      from: back.bought,
    });
    // An applied unit goes back onto the line.
    expect(rowOf(await rowsOf(memory), 'Milk').entries[0]).toMatchObject({
      left: 1,
      asked: line.asked,
    });
  });

  it('buys for a list that did not ask, which joins the row at an ask of 0', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');
    const {
      lists: [other],
    } = await memory.productLists(BASKET, eggs.productId ?? '');

    const answer = await memory.buyForList(BASKET, eggs.rowKey, {
      targetListId: other.listId,
      lineId: other.lineId,
      quantity: 1,
      unit: 'UNIT',
    });

    const joined = answer.entries.find(
      (entry) => entry.listId === other.listId
    );
    expect(joined).toMatchObject({ bought: 1, left: 0, asked: 0 });
    expect(
      rowOf(await rowsOf(memory), 'Eggs').entries.map((entry) => entry.listId)
    ).toContain(other.listId);
  });

  it('refuses a line that is already an entry of the row', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');
    const entry = milk.entries[0];

    expect(
      await codeOf(
        memory.buyForList(BASKET, milk.rowKey, {
          targetListId: entry.listId ?? '',
          lineId: entry.lineId,
          quantity: 1,
          unit: 'UNIT',
        })
      )
    ).toBe('basket_line_already_in_row');
  });

  it('answers not found for a list the basket does not cover, as the server does', async () => {
    const memory = new BasketMemory();
    const eggs = rowOf(await rowsOf(memory), 'Eggs');

    expect(
      await codeOf(
        memory.buyForList(BASKET, eggs.rowKey, {
          targetListId: 'list-nobody-covers',
          lineId: null,
          quantity: 1,
          unit: 'UNIT',
        })
      )
    ).toBe('not_found');
  });
});

describe('BasketMemory: a raise takes the extra into the ask (backend 0276, velista 0208)', () => {
  const one = (lineId: string): BasketRowTarget => ({
    rowKey: lineId,
    lineIds: [lineId],
  });

  /** Milk, bought 2 above its ask through this basket. */
  async function overBought() {
    const memory = new BasketMemory();
    const line = rowOf(await rowsOf(memory), 'Milk').entries[0];
    await memory.settle(BASKET, one(line.lineId), {
      outcome: 'BOUGHT',
      quantity: line.left + 2,
      from: line.left,
      unit: 'UNIT',
    });
    const over = rowOf(await rowsOf(memory), 'Milk').entries[0];
    return { memory, over };
  }

  it('raises the ask by the extra and the raise, keeps the amount set as left, and reports it', async () => {
    const { memory, over } = await overBought();

    const result = await memory.setDemand(BASKET, {
      lineId: over.lineId,
      quantity: over.asked + 2,
      from: over.left,
      unit: 'UNIT',
      reportExtra: true,
    });

    expect(result.entries[0]).toMatchObject({
      left: 2,
      asked: over.asked + 4,
      bought: over.bought,
    });
    expect(result.extra).toMatchObject({ above: 2, countable: 2 });
    expect(result.extra?.buyers).toHaveLength(1);
  });

  it('takes the extra in without the flag too, and reports nothing', async () => {
    const { memory, over } = await overBought();

    const result = await memory.setDemand(BASKET, {
      lineId: over.lineId,
      quantity: over.asked + 1,
      from: over.left,
      unit: 'UNIT',
    });

    expect(result).not.toHaveProperty('extra');
    expect(result.entries[0]).toMatchObject({ left: 1, asked: over.asked + 3 });
  });

  it('counts the extra off the ask, and refuses a line that moved', async () => {
    const { memory, over } = await overBought();
    await memory.setDemand(BASKET, {
      lineId: over.lineId,
      quantity: over.asked + 2,
      from: over.left,
      unit: 'UNIT',
      reportExtra: true,
    });

    expect(
      await codeOf(
        memory.countExtra(BASKET, {
          lineId: over.lineId,
          unit: 'UNIT',
          amount: 1,
          expect: 1,
        })
      )
    ).toBe('stale_quantity');

    const counted = await memory.countExtra(BASKET, {
      lineId: over.lineId,
      unit: 'UNIT',
      amount: 2,
      expect: 2,
    });

    expect(counted.counted).toBe(2);
    expect(counted.entries[0]).toMatchObject({
      left: 0,
      asked: over.asked + 2,
    });
    // The extra is inside the ask now: the next raise reports nothing to count.
    const again = await memory.setDemand(BASKET, {
      lineId: over.lineId,
      quantity: over.asked + 3,
      from: 0,
      unit: 'UNIT',
      reportExtra: true,
    });
    expect(again).not.toHaveProperty('extra');
  });

  it('refuses a count above what the line holds', async () => {
    const { memory, over } = await overBought();

    expect(
      await codeOf(
        memory.countExtra(BASKET, {
          lineId: over.lineId,
          unit: 'UNIT',
          amount: 3,
          expect: 0,
        })
      )
    ).toBe('validation_failed');
  });
});

describe('BasketMemory: the category of a row (velista 0226)', () => {
  const soupsOf = async (memory: BasketMemory) =>
    (await memory.getBasket()).rows
      .filter((row) => row.content === 'Soup')
      .map((row) => [row.categoryId, row.entries.map((entry) => entry.lineId)]);

  const buy = (memory: BasketMemory, rowKey: string, lineId: string | null) =>
    memory.buyForList(BASKET, rowKey, {
      targetListId: 'list-groceries',
      lineId,
      quantity: 1,
      unit: 'UNIT',
    });

  it.each([
    ['a category', 'none', 'c-dish', null],
    ['a category', 'another one', 'c-dish', 'c-ingredient'],
    ['none', 'a category', null, 'c-dish'],
  ])(
    'buys a row with %s for a list that has the name with %s on a new line (backend 0298)',
    async (_row, _list, bought, held) => {
      const memory = new BasketMemory();
      const row = memory.holdTyped('list-weekly', 'Soup', bought);
      const other = memory.holdTyped('list-groceries', 'Soup', held);

      expect((await memory.rowLists(BASKET, row)).lists).toContainEqual(
        expect.objectContaining({
          listId: 'list-groceries',
          lineId: null,
          lineName: null,
          quantity: null,
        })
      );
      await buy(memory, row, null);

      expect(await soupsOf(memory)).toEqual([
        [bought, [row, expect.any(String)]],
        [held, [other]],
      ]);
    }
  );

  it.each([
    ['c-dish', null],
    ['c-dish', 'c-ingredient'],
    [null, 'c-dish'],
  ])(
    'refuses a buy of a row in %s on a line in %s as a conflict (backend 0298)',
    async (bought, held) => {
      const memory = new BasketMemory();
      const row = memory.holdTyped('list-weekly', 'Soup', bought);
      const other = memory.holdTyped('list-groceries', 'Soup', held);

      expect(await codeOf(buy(memory, row, other))).toBe('conflict');
      expect(await soupsOf(memory)).toEqual([
        [bought, [row]],
        [held, [other]],
      ]);
    }
  );

  it('buys on the line of the list that has the category', async () => {
    const memory = new BasketMemory();
    const row = memory.holdTyped('list-weekly', 'Soup', 'c-dish');
    // In the basket through another basket's row alone: at zero it is in no row.
    const zero = memory.holdTyped('list-groceries', 'Soup', 'c-dish');
    await memory.setDemand(BASKET, {
      lineId: zero,
      quantity: 0,
      from: 1,
      unit: 'UNIT',
    });

    expect((await memory.rowLists(BASKET, row)).lists).toContainEqual(
      expect.objectContaining({ listId: 'list-groceries', lineId: zero })
    );
    await buy(memory, row, zero);
    expect(await soupsOf(memory)).toEqual([['c-dish', [row, zero]]]);
  });

  describe('a typed add of a name the list holds (backend 0300)', () => {
    const add = (memory: BasketMemory, over: object = {}) =>
      memory.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Soup',
        ...over,
      });

    it.each([null, 'c-dish'])(
      'asks about the one line of the name, stored in %s, and a choice adds to it',
      async (stored) => {
        const memory = new BasketMemory();
        const held = memory.holdTyped('list-weekly', 'Soup', stored);
        const before = await soupsOf(memory);

        await expect(
          add(memory, { askIfAmbiguous: true })
        ).rejects.toMatchObject({
          code: 'line_add_needs_choice',
          details: {
            newLineOffered: true,
            lines: [
              {
                lineId: held,
                categoryId: stored,
                outcome: 'RAISED',
                quantity: 1,
                resultingQuantity: 2,
              },
            ],
          },
        });
        expect(await soupsOf(memory)).toEqual(before);

        const into = await add(memory, { intoLineId: held });
        expect(into.addOutcome).toBe('raised');
        expect(into.entries[0]).toMatchObject({ lineId: held, left: 2 });
      }
    );

    it('adds nothing to an approved line a plain writer chooses, and the question says so', async () => {
      const memory = new BasketMemory();
      const held = memory.holdTyped('list-weekly', 'Soup', null);
      const before = await soupsOf(memory);
      const candidate = () =>
        add(memory, { askIfAmbiguous: true }).catch(
          (error: GatewayError) =>
            (error.details as { lines: unknown[] }).lines[0]
        );
      expect(await candidate()).toMatchObject({ outcome: 'RAISED' });

      memory.managesLists = false;
      expect(await candidate()).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        quantity: 1,
        resultingQuantity: 1,
      });
      const chose = await add(memory, { intoLineId: held });
      expect(chose.addOutcome).toBe('alreadyOnList');
      expect(chose.entries[0]).toMatchObject({ lineId: held, left: 1 });
      expect(await soupsOf(memory)).toEqual(before);
    });

    // The case of `describeLineTypedAddContract`, on this memory.
    it('names ten of more than ten lines, newest first, and always the one with no category', async () => {
      const memory = new BasketMemory();
      const none = memory.holdTyped('list-weekly', 'Soup', null);
      const made = Array.from({ length: 11 }, (_, each) =>
        memory.holdTyped('list-weekly', 'Soup', `c-${each}`)
      );

      await expect(add(memory, { askIfAmbiguous: true })).rejects.toMatchObject(
        {
          details: {
            lines: [...made.reverse().slice(0, 9), none].map((lineId) => ({
              lineId,
            })),
          },
        }
      );
    });

    it('makes a new line in a free category, and refuses a taken one', async () => {
      const memory = new BasketMemory();
      const dish = memory.holdTyped('list-weekly', 'Soup', 'c-dish');

      const made = await add(memory, { newLine: true, categoryId: null });
      expect(made.addOutcome).toBe('created');
      await expect(
        add(memory, { newLine: true, categoryId: 'c-dish' })
      ).rejects.toMatchObject({
        code: 'line_category_taken',
        status: 409,
        details: { lineId: dish, categoryId: 'c-dish' },
      });
      const other = await add(memory, {
        newLine: true,
        categoryId: 'c-ingredient',
      });
      expect(await soupsOf(memory)).toEqual(
        expect.arrayContaining([
          ['c-dish', [dish]],
          [null, [made.entries[0].lineId]],
          ['c-ingredient', [other.entries[0].lineId]],
        ])
      );
    });

    it('lands an add nobody can be asked about on the line with no category', async () => {
      const memory = new BasketMemory();
      memory.holdTyped('list-weekly', 'Soup', 'c-dish');
      const none = memory.holdTyped('list-weekly', 'Soup', null);
      const before = await soupsOf(memory);

      const met = await add(memory);
      expect(met.addOutcome).toBe('alreadyOnList');
      expect(met.entries.map((entry) => entry.lineId)).toContain(none);
      expect(await soupsOf(memory)).toEqual(before);
    });
  });

  // The owner, 2026-12-22 (backend `0297`, D7).
  it.each([
    [null, 'c-dish'],
    ['c-dish', null],
    ['c-dish', 'c-ingredient'],
  ])(
    'renames a row in %s onto a name its own list holds in %s with no question, and two rows stay',
    async (mine, theirs) => {
      const memory = new BasketMemory();
      const other = memory.holdTyped('list-weekly', 'Soup', theirs);
      const soups = memory.holdTyped('list-weekly', 'Soups', mine);

      await memory.renameRow(BASKET, await targetOf(memory, soups), {
        content: 'Soup',
      });
      expect(await soupsOf(memory)).toEqual([
        [theirs, [other]],
        [mine, [soups]],
      ]);

      // The confirmation changes nothing where there is nothing to merge.
      const third = memory.holdTyped('list-weekly', 'Broth', mine);
      memory.categorize(soups, theirs);
      await memory.renameRow(BASKET, await targetOf(memory, third), {
        content: 'Soup',
        confirmMerge: true,
      });
      expect(
        (await soupsOf(memory)).find(([categoryId]) => categoryId === mine)
      ).toEqual([mine, [third]]);
    }
  );

  it.each([[null], ['c-dish']])(
    'asks before a rename onto a name its own list holds in the same category, %s, and makes one row of the two',
    async (categoryId) => {
      const memory = new BasketMemory();
      const other = memory.holdTyped('list-weekly', 'Soup', categoryId);
      const soups = memory.holdTyped('list-weekly', 'Soups', categoryId);
      const target = await targetOf(memory, soups);

      expect(
        await codeOf(memory.renameRow(BASKET, target, { content: 'Soup' }))
      ).toBe('line_merge_required');
      await memory.renameRow(BASKET, target, {
        content: 'Soup',
        confirmMerge: true,
      });
      expect(await soupsOf(memory)).toEqual([[categoryId, [other, soups]]]);
    }
  );

  it('asks nothing for the name on another list, where the two are one row with nothing to merge', async () => {
    const memory = new BasketMemory();
    const other = memory.holdTyped('list-groceries', 'Soup', 'c-dish');
    const soups = memory.holdTyped('list-weekly', 'Soups', 'c-dish');

    await memory.renameRow(BASKET, await targetOf(memory, soups), {
      content: 'Soup',
    });
    expect(await soupsOf(memory)).toEqual([['c-dish', [other, soups]]]);
  });

  it('asks before a rename onto the name of a line with a product, whatever category it stores', async () => {
    const memory = new BasketMemory();
    const milk = rowOf(await rowsOf(memory), 'Milk');
    memory.categorize(milk.entries[0].lineId, 'c-ingredient');
    const soups = memory.holdTyped('list-weekly', 'Soups', 'c-dish');
    const target = await targetOf(memory, soups);

    expect(
      await codeOf(memory.renameRow(BASKET, target, { content: 'Milk' }))
    ).toBe('line_merge_required');
    await memory.renameRow(BASKET, target, {
      content: 'Milk',
      confirmMerge: true,
    });
    expect(
      rowOf(await rowsOf(memory), 'Milk').entries.map((entry) => entry.lineId)
    ).toContain(soups);
  });

  describeBasketCategories(() => {
    const memory = new BasketMemory();
    return { memory, read: () => memory.getBasket() };
  });
});

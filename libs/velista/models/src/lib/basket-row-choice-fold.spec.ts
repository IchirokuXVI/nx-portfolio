import {
  applyBasketPatch,
  BASKET_PATCH_READ,
  basketEntryPatchOf,
} from './basket-patch';
import { basketProgressOf, foldBasketEntries } from './basket-row-fold';
import type { Basket, BasketRow, BasketRowEntry } from './basket-view';

/**
 * Both fold paths keep the per reader fields of backends `0281` and `0283`
 * (velista `0211`, target state 11 and spec 17): a room patch carries none of
 * them, so the last value stays; a write's answer carries them, so they are
 * taken; an entry the answer leaves out keeps its own.
 */

function entry(
  lineId: string,
  overrides: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  return {
    lineId,
    listId: 'l-weekly',
    content: 'Leche',
    itemIds: ['p-milk'],
    favoriteItemId: null,
    canWrite: true,
    tripItemId: null,
    skipped: false,
    closed: false,
    act: null,
    version: 3,
    unit: 'UNIT',
    left: 2,
    bought: 0,
    asked: 2,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    commentCount: 4,
    commentListId: null,
    preferredSupermarketId: 'chain-1',
    canChooseSupermarket: true,
    ...overrides,
  };
}

function row(rowKey: string, entries: readonly BasketRowEntry[]): BasketRow {
  return {
    rowKey,
    content: 'Leche',
    productId: 'p-milk',
    unit: 'UNIT',
    left: entries.reduce((sum, held) => sum + held.left, 0),
    bought: 0,
    asked: entries.reduce((sum, held) => sum + held.asked, 0),
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    touchedBy: null,
    touchedAt: null,
    entries,
    usual: null,
    categoryId: null,
  };
}

function basket(rows: readonly BasketRow[]): Basket {
  const { progress, pending } = basketProgressOf(rows);
  return {
    id: 'b-1',
    kind: 'GENERATED',
    name: null,
    status: 'OPEN',
    createdAt: null,
    rows,
    lists: [],
    commentLists: [],
    categories: new Map(),
    participants: [],
    me: { id: 'p-me' } as Basket['me'],
    products: new Map(),
    scopes: new Map(),
    scopesIncomplete: false,
    categories: new Map(),
    shop: null,
    lockedShopId: null,
    readAt: null,
    progress,
    pending,
    unseenChangeCount: 0,
    newestUnseenChangeId: null,
  };
}

const SERVED = new Set(['l-weekly']);

describe('the per reader fields through both fold paths (velista 0211)', () => {
  const a = entry('a');
  const b = entry('b', { commentCount: null, preferredSupermarketId: null });
  const held = basket([row('a', [a, b])]);

  it('a room patch keeps the last count, chain and flag of every entry', () => {
    const patched = applyBasketPatch(
      held,
      ['a'],
      [{ ...basketEntryPatchOf(a), version: 4, left: 1, asked: 2, bought: 1 }]
    );

    expect(patched).not.toBe(BASKET_PATCH_READ);
    const [next] = (patched as Basket).rows;
    expect(next.entries[0]).toEqual(
      expect.objectContaining({
        left: 1,
        commentCount: 4,
        preferredSupermarketId: 'chain-1',
        canChooseSupermarket: true,
      })
    );
    expect(next.entries[1].commentCount).toBeNull();
  });

  it('a patch carries none of the per reader fields', () => {
    const fields = Object.keys(basketEntryPatchOf(a));

    for (const field of [
      'commentCount',
      'commentListId',
      'preferredSupermarketId',
      'canChooseSupermarket',
    ]) {
      expect(fields).not.toContain(field);
    }
  });

  it('a write answer gives its values, and an entry it leaves out keeps its own', () => {
    const answered = entry('a', {
      commentCount: 5,
      preferredSupermarketId: 'chain-2',
      canChooseSupermarket: false,
    });

    const [next] = foldBasketEntries(held.rows, [answered], ['a'], SERVED);

    expect(next.entries[0]).toEqual(
      expect.objectContaining({
        commentCount: 5,
        preferredSupermarketId: 'chain-2',
        canChooseSupermarket: false,
      })
    );
    expect(next.entries[1]).toBe(b);
  });
});

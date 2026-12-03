import { toBasket, toBasketRow, toBasketRowResult } from './basket-mappers';

/**
 * The fields of backends `0281` and `0283` at the boundary (velista `0211`, spec
 * 17): each line's comment count and read only list, its preferred chain, and
 * whether the reader may choose the chain from the basket.
 */

const ENTRY = {
  lineId: 'zl-1',
  listId: 'l-1',
  left: 2,
  bought: 1,
  state: 'PARTLY',
  approvalStatus: 'APPROVED',
  demandEditable: true,
};

const ROW = {
  rowKey: 'zl-1',
  content: 'Milk',
  left: 2,
  bought: 1,
  asked: 3,
  state: 'PARTLY',
  productId: 'i-milk',
  entries: [ENTRY],
};

const BASKET = {
  id: 'b-1',
  kind: 'GENERATED',
  status: 'OPEN',
  rows: [ROW],
  lists: [
    { listId: 'l-1', name: 'Weekly shop', zoneId: 'z-1', zoneName: 'Flat 3B' },
  ],
  participants: [],
  me: { id: 'p-1', kind: 'OWNER' },
  products: [],
  progress: { done: 0, unavailable: 0, total: 1, pending: 1 },
};

describe('the comment count and the preferred supermarket (velista 0211)', () => {
  it('reads the count, the read only list, the chain and the flag', () => {
    const row = toBasketRow({
      ...ROW,
      entries: [
        {
          ...ENTRY,
          commentCount: 3,
          commentListId: 'l-read',
          preferredSupermarketId: 'chain-1',
          canChooseSupermarket: true,
        },
      ],
    });

    expect(row?.entries[0]).toEqual(
      expect.objectContaining({
        commentCount: 3,
        commentListId: 'l-read',
        preferredSupermarketId: 'chain-1',
        canChooseSupermarket: true,
      })
    );
  });

  it('defaults each field when absent, which is an older server', () => {
    const entry = toBasketRow(ROW)?.entries[0];

    expect(entry?.commentCount).toBeNull();
    expect(entry?.commentListId).toBeNull();
    expect(entry?.preferredSupermarketId).toBeNull();
    expect(entry?.canChooseSupermarket).toBe(false);
    expect(toBasket(BASKET)?.commentLists).toEqual([]);
  });

  it('reads a count that is not a whole number from zero as null', () => {
    for (const commentCount of [-1, 1.5, '2', null]) {
      expect(
        toBasketRow({ ...ROW, entries: [{ ...ENTRY, commentCount }] })
          ?.entries[0].commentCount
      ).toBeNull();
    }
    expect(
      toBasketRow({ ...ROW, entries: [{ ...ENTRY, commentCount: 0 }] })
        ?.entries[0].commentCount
    ).toBe(0);
  });

  it('reads the flag as false on anything but an explicit true', () => {
    expect(
      toBasketRow({
        ...ROW,
        entries: [{ ...ENTRY, canChooseSupermarket: 'yes' }],
      })?.entries[0].canChooseSupermarket
    ).toBe(false);
  });

  it('reads the comment lists, and drops a read only id they do not name', () => {
    const { listId: _listId, ...unserved } = ENTRY;
    const basket = toBasket({
      ...BASKET,
      rows: [
        {
          ...ROW,
          entries: [
            { ...unserved, lineId: 'zl-1', commentListId: 'l-read' },
            { ...unserved, lineId: 'zl-2', commentListId: 'l-gone' },
          ],
        },
      ],
      commentLists: [
        {
          listId: 'l-read',
          name: 'Office',
          zoneId: 'z-2',
          zoneName: 'Work',
          canComment: true,
        },
        { listId: 'l-half', name: 'Half' },
      ],
    });

    expect(basket?.commentLists).toEqual([
      {
        listId: 'l-read',
        name: 'Office',
        zoneId: 'z-2',
        zoneName: 'Work',
        canComment: true,
      },
    ]);
    expect(basket?.rows[0].entries.map((entry) => entry.commentListId)).toEqual(
      ['l-read', null]
    );
  });

  it('reads the fields on a write answer, as the read does', () => {
    const result = toBasketRowResult({
      entries: [
        { ...ENTRY, commentCount: 1, preferredSupermarketId: 'chain-2' },
      ],
      skippedCount: 0,
    });

    expect(result?.entries[0].commentCount).toBe(1);
    expect(result?.entries[0].preferredSupermarketId).toBe('chain-2');
  });
});

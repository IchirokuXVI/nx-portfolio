import {
  LineApprovalStatus,
  NO_LINE_CLAIM,
  NO_LINE_SETTLEMENTS,
} from '@portfolio/luna-shopper/contracts';
import type { ListLine } from '../entities';
import { lineItemSetOf } from './line-item-set';
import { movesCategoryAlone, movesQuantityAlone } from './line.service';
import { toLineView } from './list.mappers';

/**
 * The pure half of the category of a line (backend plan 0297). What Postgres
 * stores and who may write it is in `line-category.integration.spec.ts`, and the
 * decision of a merge is in `line-merge.service.spec.ts`.
 */

const CATEGORY = '02970297-1111-4000-a000-000000000001';
const ITEM = '02970297-2222-4000-a000-000000000001';

describe('the mapper answers the category (backend plan 0297, target 3)', () => {
  const view = (line: Partial<ListLine>) =>
    toLineView(
      {
        id: 'li1',
        listId: 'l1',
        content: 'Bread',
        quantity: 1,
        itemSetHash: null,
        productGroupId: null,
        position: 1,
        approvalStatus: LineApprovalStatus.PENDING,
        createdByUserId: 'u1',
        approvedByUserId: null,
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        ...line,
      } as ListLine,
      lineItemSetOf([ITEM]),
      NO_LINE_SETTLEMENTS,
      NO_LINE_CLAIM
    );

  it('as the row holds it, also on a line with a product', () => {
    expect(view({ categoryId: CATEGORY }).categoryId).toBe(CATEGORY);
  });

  it('as null and never absent, also for a row with no such property', () => {
    expect(view({ categoryId: null }).categoryId).toBeNull();
    expect(view({}).categoryId).toBeNull();
  });
});

describe('an edit that names the category', () => {
  it('is not a quantity only edit, also when it clears it (target 9)', () => {
    expect(movesQuantityAlone({ quantity: 2 })).toBe(true);
    expect(movesQuantityAlone({ quantity: 2, categoryId: CATEGORY })).toBe(
      false
    );
    expect(movesQuantityAlone({ quantity: 2, categoryId: null })).toBe(false);
    expect(movesQuantityAlone({ quantity: 2, pieceEstimate: null })).toBe(
      false
    );
  });

  it('moves the category alone only when it names no other field of the line (target 8)', () => {
    expect(movesCategoryAlone({ categoryId: CATEGORY })).toBe(true);
    expect(movesCategoryAlone({ categoryId: null })).toBe(true);
    // Neither says anything about the line itself.
    expect(
      movesCategoryAlone({ categoryId: null, from: 1, reportExtra: true })
    ).toBe(true);
    expect(movesCategoryAlone({})).toBe(false);
    for (const other of [
      { content: 'Rye bread' },
      { quantity: 2 },
      { unit: 'GRAM' as const },
      // The estimate of one piece asks the approver again (plan 0299 F6).
      { pieceEstimate: { amount: 125, unit: 'GRAM' as const } },
      { pieceEstimate: null },
      { itemIds: [] },
      { adoptItemIds: [] },
      { favoriteItemId: null },
      { preferredSupermarketId: null },
      { named: true },
    ]) {
      expect(movesCategoryAlone({ categoryId: CATEGORY, ...other })).toBe(
        false
      );
    }
  });
});

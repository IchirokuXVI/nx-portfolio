import {
  BasketRowMark,
  BasketRowState,
  SettlementOutcome,
  type BasketRowView,
} from '@portfolio/luna-shopper/contracts';
import type { BasketSettlementRow } from '../basket-read.sql';
import type { RemovedGroup } from './basket-marks.reader';

/**
 * A row for something that was taken off the basket (plan 0138, section 7).
 *
 * The redesign asks that a removed line stays visible, disabled, for a while,
 * rather than vanishing under a thumb that was about to tap it. This is that row.
 * "A while" is six hours from the change that removed it (plan 0203, section
 * 6), where it was the life of its mark before.
 *
 * ## It is not a thing to buy, and says so in three ways
 *
 * `left` is zero, it holds **no entries**, its state is `REMOVED`, and
 * `progressOf` counts neither it nor its absence. Its mark is `REMOVED` while
 * the removal is still marked for the viewer, and null after that. Every write
 * addressed to it is refused by the resolver of plan 0136 as it stands, because
 * its anchor is outside the coverage: the row is a fact about the past, and the
 * client draws it disabled.
 *
 * ## What it keeps is the purchases
 *
 * `bought` is what this basket bought of the lines that went, which survives the
 * deletion on `line_settlements` (plan 0132). Somebody who bought two of a thing
 * and then had it taken off their list is still owed the record of buying it, and
 * a row showing zero would read as "nothing happened here".
 *
 * A free function rather than a method, for the reason the rest of `basket-rows`
 * is: it is a rule, and a spec can state it against two arrays.
 */
export function removedRows(
  removed: readonly RemovedGroup[],
  settlements: readonly BasketSettlementRow[],
  /** The category a gone line is keyed by (plan 0298), by its id. */
  categoryOf: (lineId: string) => string | null
): BasketRowView[] {
  if (removed.length === 0) {
    return [];
  }
  const byLine = new Map<string, BasketSettlementRow[]>();
  for (const row of settlements) {
    const held = byLine.get(row.lineId);
    if (held) {
      held.push(row);
    } else {
      byLine.set(row.lineId, [row]);
    }
  }

  return removed.map((group) => {
    const rows = group.lineIds.flatMap((lineId) => byLine.get(lineId) ?? []);
    // In the row's unit (plan 0246, section 3.5): never grams added to pieces.
    const buys = rows.filter(
      (row) =>
        row.outcome === SettlementOutcome.BOUGHT &&
        (row.unit ?? group.unit) === group.unit
    );
    const bought = buys.reduce((sum, row) => sum + row.quantity, 0);
    // Nothing is left of a removed row, so it asked what its buys met (plan
    // 0274, section 3), the rule every other row follows.
    const applied = buys.reduce((sum, row) => sum + row.applied, 0);
    // The newest act on the row, which is the same answer an ordinary row gives
    // to the same question (plan 0137, section 4): a removed row that was bought
    // still says who bought it and when.
    const newest = rows.reduce<BasketSettlementRow | null>((held, row) => {
      if (!held) {
        return row;
      }
      const a = at(row);
      const b = at(held);
      return a > b || (a === b && row.id > held.id) ? row : held;
    }, null);

    return {
      rowKey: group.rowKey,
      content: group.content,
      // A removed row holds no entries, so it counts as no product (plan
      // 0201). It is drawn under the name it had.
      productId: null,
      // Every line of the group shares it, so two removed rows of one name can
      // be told apart (plan 0298).
      categoryId: categoryOf(group.rowKey),
      unit: group.unit,
      left: 0,
      bought,
      asked: applied,
      // A line that left the coverage is not read for other baskets' purchases
      // (plan 0188): the row is a fact about the past and counts toward nothing.
      boughtElsewhere: 0,
      state: BasketRowState.REMOVED,
      note: null,
      noteAt: null,
      // The row stays for six hours, and the mark for as long as the removal is
      // marked for this viewer (plan 0203, section 6). The state says it left
      // either way.
      mark: group.marked ? BasketRowMark.REMOVED : null,
      awaitingApproval: false,
      touchedBy: newest?.settledByParticipantId ?? null,
      touchedAt: newest ? new Date(newest.settledAt).toISOString() : null,
      entries: [],
      // Filled by the read when it has a chain (plan 0165), from the lines
      // that went, and null otherwise.
      usual: null,
    };
  });
}

/** `pg` hands a `timestamptz` back as a `Date`; a driver that hands a string would throw. */
function at(row: BasketSettlementRow): number {
  return row.settledAt instanceof Date
    ? row.settledAt.getTime()
    : new Date(row.settledAt).getTime();
}

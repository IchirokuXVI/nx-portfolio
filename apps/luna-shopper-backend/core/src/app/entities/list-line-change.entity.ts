import {
  LINE_UNITS,
  LineApprovalStatus,
  LineChangeKind,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ShoppingList } from './shopping-list.entity';

/**
 * One change to what a list asks for (plan 0138, section 2).
 *
 * Nothing in core remembered a change before this table. `list_lines.version`
 * said that a line moved and not how, a delete left nothing to read, and a merge
 * told the list room that one line went and another changed, which a basket read
 * as a removal beside a change. This is the record those three needed, and it is
 * what a basket's marks and its change log are both computed from.
 *
 * ## It is keyed by the list, never by a basket
 *
 * A basket follows its lists (plan 0136), so one write to a list is a change in
 * every basket that covers it. Keying the record by list means one row serves all
 * of them, and it is why {@link basketId} below is attribution rather than a
 * scope: it says where the write came **from**, not who it is **for**.
 *
 * ## One row per line per write
 *
 * A write that moves several things is one row, and {@link kind} names the most
 * significant of them in the order `MERGED`, `DELETED`, `RENAMED`,
 * `QUANTITY_CHANGED`, `APPROVAL_CHANGED`, `CATEGORY_CHANGED`. The column pairs
 * carry everything that moved and a pair is null when that thing did not, so an
 * edit that renames a line, sets its quantity and sends it back to `PENDING` is
 * one `RENAMED` row with those three pairs filled.
 *
 * ## Why it is not `core_audit` (plan 0077)
 *
 * They answer different people. The audit trail is written by an operator's edit
 * alone, holds the whole row before as a document, lives for ever and is read by
 * the back office. This is written by every change of demand by anybody, holds
 * three typed pairs because a screen draws them, and is read by a shopper, a
 * guest included. An operator's edit writes both.
 *
 * ## A row that set an amount is kept (plan 0294)
 *
 * The sweep deletes a row past the retention only when its
 * {@link quantityAfter} is null: a `DELETED`, an `APPROVAL_CHANGED`, a
 * `CATEGORY_CHANGED` and a `RENAMED` that moved no amount. Every row that set or moved an amount stays
 * for as long as its list does, because it is the one record of who asked for
 * an amount, and when. The basket reads still show nothing past the retention.
 *
 * It does not extend `BaseEntity`, for {@link LineSettlement}'s reason: a change
 * is written once and never edited, so an `updatedAt` here would be a column that
 * can never move.
 */
@Entity({ name: 'list_line_changes' })
/** Every read is "the changes of these lists since a moment", in this order. */
@Index('ix_list_line_changes_list', ['listId', 'createdAt', 'id'])
/**
 * The retention sweep, which walks the oldest rows of the whole table that it
 * may delete. Partial on the sweep's own condition (plan 0294), so the batch
 * never walks past a kept row.
 */
@Index('ix_list_line_changes_sweep', ['createdAt'], {
  where: '"quantityAfter" IS NULL',
})
/** The changes of one line in order, for the read of plan 0295. */
@Index('ix_list_line_changes_line', ['lineId', 'createdAt', 'id'])
/** The lines merged into a line, which name it in no other column. */
@Index('ix_list_line_changes_merged_into', ['mergedIntoLineId'], {
  where: '"mergedIntoLineId" IS NOT NULL',
})
export class ListLineChange {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * The transaction's start, written by the database and never by an application
   * server (`DEFAULT now()`, and the insert leaves the column out).
   *
   * Every row one act writes therefore shares one value, which is what the
   * acknowledgement relies on: acknowledging one row of a basket rename over
   * three lists acknowledges all three.
   */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  /**
   * A copy, as it is on a provenance row, so the list ref of a change can be
   * redacted without a join.
   */
  @Column({ type: 'uuid' })
  zoneId!: string;

  /**
   * The list, which **cascades**: a list that is deleted leaves every coverage,
   * so nothing can read its changes again.
   */
  @Column({ type: 'uuid' })
  listId!: string;

  @ManyToOne(() => ShoppingList, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'listId' })
  list!: ShoppingList;

  /**
   * The line it happened to, with **no foreign key**.
   *
   * A merge removes the absorbed row for real (plan 0112), and the change that
   * says so has to outlive it. {@link mergedIntoLineId} has none for the same
   * reason: a survivor can be absorbed by a later merge.
   */
  @Column({ type: 'uuid' })
  lineId!: string;

  /**
   * **A `varchar` with a check constraint, not a Postgres enum.**
   *
   * `core/src/migrate.ts` commits every pending migration in one transaction,
   * where a newly created enum value cannot be used, so a migration that added a
   * kind and wrote it would fail. `basket_participants.endedReason` set
   * this precedent.
   */
  @Column({ type: 'varchar' })
  kind!: LineChangeKind;

  @Column({ type: 'varchar', nullable: true })
  contentBefore!: string | null;

  @Column({ type: 'varchar', nullable: true })
  contentAfter!: string | null;

  @Column({ type: 'int', nullable: true })
  quantityBefore!: number | null;

  @Column({ type: 'int', nullable: true })
  quantityAfter!: number | null;

  /**
   * What {@link quantityBefore} and {@link quantityAfter} count (plan 0246,
   * section 3.4). A unit change is an edit with both set and different. Null
   * on every row written before plan 0246, and on a row with no quantity.
   */
  @Column({
    type: 'enum',
    enum: LINE_UNITS,
    enumName: 'line_unit',
    nullable: true,
  })
  unitBefore!: LineUnit | null;

  @Column({
    type: 'enum',
    enum: LINE_UNITS,
    enumName: 'line_unit',
    nullable: true,
  })
  unitAfter!: LineUnit | null;

  @Column({ type: 'varchar', nullable: true })
  approvalBefore!: LineApprovalStatus | null;

  @Column({ type: 'varchar', nullable: true })
  approvalAfter!: LineApprovalStatus | null;

  /**
   * The category the line stored before and after (backend plan 0297, D3), as
   * opaque catalog ids with no foreign key.
   *
   * Null is also "no category", so one side alone can be null on a move: a
   * category set for the first time has no before, and a cleared one no after.
   * Both are null when the write moved no category.
   */
  @Column({ type: 'uuid', nullable: true })
  categoryIdBefore!: string | null;

  @Column({ type: 'uuid', nullable: true })
  categoryIdAfter!: string | null;

  /** The surviving line, set exactly when {@link kind} is `MERGED`. */
  @Column({ type: 'uuid', nullable: true })
  mergedIntoLineId!: string | null;

  /**
   * What the surviving line was just before the merge (backend plan 0297, D9).
   *
   * The `before` values above are those of the line that went and the `after`
   * values are the survivor's, so these six are the only record of the row the
   * survivor stood in. The amount and the approval say whether it was in the
   * basket at all: neither can be worked out, because an amount set by the same
   * write and the ceiling of a sum both hide it.
   *
   * All are null on every other kind and on a merge written before the columns
   * existed. {@link survivorContentBefore} tells the two apart from a survivor
   * with no category, because a line always has a name.
   */
  @Column({ type: 'varchar', nullable: true })
  survivorContentBefore!: string | null;

  @Column({ type: 'int', nullable: true })
  survivorQuantityBefore!: number | null;

  @Column({
    type: 'enum',
    enum: LINE_UNITS,
    enumName: 'line_unit',
    nullable: true,
  })
  survivorUnitBefore!: LineUnit | null;

  @Column({ type: 'varchar', nullable: true })
  survivorApprovalBefore!: LineApprovalStatus | null;

  /** Null is also "no category", as in {@link categoryIdBefore}. */
  @Column({ type: 'uuid', nullable: true })
  survivorCategoryIdBefore!: string | null;

  /**
   * Whether it held a product. A line that held none stood in the row of its
   * name, also when the merge then gave it the products of the other line.
   */
  @Column({ type: 'boolean', nullable: true })
  survivorHeldProductBefore!: boolean | null;

  /**
   * The account behind the change, the operator included, and null for a guest.
   *
   * It is the **actor's** own account rather than the one the write was
   * authorized against. Those differ on a delegated write: changing what a
   * household asks for from a basket is checked against the basket's owner (plan
   * 0131) while the person doing it may be a guest.
   */
  @Column({ type: 'uuid', nullable: true })
  actorUserId!: string | null;

  /** The participant, when the write came through a basket (plan 0136). */
  @Column({ type: 'uuid', nullable: true })
  actorParticipantId!: string | null;

  /**
   * The basket the write came through, set whenever
   * {@link actorParticipantId} is (`ck_list_line_changes_basket_actor`).
   *
   * None of the three carries a foreign key: a change is a fact about a list, and
   * it outlives the basket it was made from and the account that made it.
   */
  @Column({ type: 'uuid', nullable: true })
  basketId!: string | null;
}

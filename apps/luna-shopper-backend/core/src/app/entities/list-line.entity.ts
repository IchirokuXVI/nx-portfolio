import {
  LINE_UNITS,
  LineApprovalStatus,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import {
  Column,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
} from 'typeorm';
import { BaseEntity } from './base.entity';
import { ShoppingList } from './shopping-list.entity';

/**
 * A line in a shopping list (plan 0007, section 1). `approvalStatus` says whether
 * it belongs on the list, and `version` bumps on each edit to support the
 * last-write-wins reconciliation in 0009.
 *
 * It used to carry a second state machine, `status`, saying where it had got to
 * on a shopping trip. Plan 0047 dropped it: that is a fact about one trip written
 * onto a record that outlives every trip, and it is what made a shared list
 * accumulate ticked lines until people stopped opening it. **{@link quantity} is
 * the state now.** Buying decrements it, zero means the household is stocked, and
 * the line stays exactly where it is until somebody deletes it on purpose. What
 * happened on a trip is a `line_settlements` row.
 *
 * Since plan 0048 the products it stands for are a **set**, in `list_line_items`,
 * summarised here by `itemSetHash`. The single nullable `itemId` it used to carry
 * is gone; it was null on every line ever created.
 *
 * Since plan 0070 the set **remembers where it came from**. Picking a group in
 * the composer used to be a one time copy, and the line forgot the group the
 * moment it was written, so a catalog that later learned about three more milks
 * had no way to tell a line that said eleven. It keeps a reference to its group
 * now, in {@link productGroupId}, and a record of how it differs from it: a
 * `source` per membership row and a tombstone per product a person took off. The
 * divergence still wins, and every edit that was possible before still is.
 *
 * Since plan 0132 deleting it is a **soft** delete. The row stays, marked by
 * {@link deletedAt}, and it keeps its `line_settlements` rows; everything else it
 * owned goes in the same transaction. A purchase outlives the line it was made
 * on, because spend, a person's history and a basket's removed row are all drawn
 * from purchases and none of them may shrink because somebody tidied a list.
 */
@Entity({ name: 'list_lines' })
// Serves both line counts, total and wanted (plan 0017, section 4.3; plan 0047,
// section 2.3). It was `(listId, status)` when the second count was "ready".
// Partial on a standing line since plan 0132: neither count reads a deleted one.
@Index('ix_lines_list_quantity', ['listId', 'quantity'], {
  where: '"deletedAt" IS NULL',
})
// `ix_lines_list_joined` on ("listId", "joinedAt" DESC, id DESC) serves the
// list's order (backend plan 0296, target 1). The migration alone declares it,
// because the decorator cannot state a descending key.
export class ListLine extends BaseEntity {
  @Column({ type: 'uuid' })
  listId!: string;

  @ManyToOne(() => ShoppingList, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'listId' })
  list!: ShoppingList;

  @Column({ type: 'varchar' })
  content!: string;

  /**
   * How many of this the household wants right now (plan 0047, section 1).
   *
   * Zero is a real, ordinary value: it means stocked, not deleted. Deleting is a
   * separate confirmed gesture and it is the only thing that discards the
   * history (section 2.2). No write deletes a line because it reached 0: plan
   * 0263 proposed that and the owner withdrew it on 2026-11-12.
   */
  @Column({ type: 'int', default: 1 })
  quantity!: number;

  /**
   * What {@link quantity} counts (plan 0246, section 3.1): pieces or packs,
   * grams or millilitres. Base units only, so every amount is an integer.
   *
   * Any of the three on any line, whatever products it holds (plan 0299 E2).
   * Core stores what it is told, and nothing checks the products.
   */
  @Column({
    type: 'enum',
    enum: LINE_UNITS,
    enumName: 'line_unit',
    default: 'UNIT',
  })
  unit!: LineUnit;

  /**
   * What one piece of the line weighs or holds, as a shopper estimates it, in
   * {@link pieceEstimateUnit}, or null (plan 0299 E4). Read only where the
   * catalog has no conversion between {@link unit} and the product (F4).
   *
   * One number for the line and not for a product. A change of products or of
   * unit leaves it, and only an edit that says null clears it (F5).
   */
  @Column({ type: 'int', nullable: true })
  pieceEstimate!: number | null;

  /**
   * `GRAM` or `MILLILITER`, and null exactly when {@link pieceEstimate} is:
   * `CHK_list_lines_piece_estimate` holds both.
   */
  @Column({
    type: 'enum',
    enum: LINE_UNITS,
    enumName: 'line_unit',
    nullable: true,
  })
  pieceEstimateUnit!: LineUnit | null;

  /**
   * Whether the line may be suggested (plan 0301, section 1). False is "never",
   * and it keeps what the two columns below hold.
   */
  @Column({ type: 'boolean', default: true })
  remindEnabled!: boolean;

  /** The days a person chose, 1 to 365, or null for the calculated ones. */
  @Column({ type: 'int', nullable: true })
  remindDays!: number | null;

  /**
   * The amount a person chose for a suggestion, in {@link unit}, or null for
   * the calculated one. A change of the unit clears it (plan 0301 F6).
   */
  @Column({ type: 'int', nullable: true })
  remindAmount!: number | null;

  /**
   * A digest of the sorted distinct ids in this line's product set, or null while
   * the set is empty (plan 0048, section 1.1).
   *
   * Recomputed by the service on every write to the set, never by the client and
   * never by the database, so the one algorithm lives in `item-set-hash.ts`. It is
   * what makes two hand made sets holding the same products recognisable as the
   * same set, however the products got there.
   */
  @Index('ix_lines_item_set_hash', { where: '"itemSetHash" IS NOT NULL' })
  @Column({ type: 'varchar', nullable: true })
  itemSetHash!: string | null;

  /**
   * The catalog product group this line is subscribed to, or null for a hand made
   * set (plan 0070, section 4).
   *
   * Opaque and carrying no foreign key, exactly as `ListLineItem.itemId` is and
   * for the same reason: it names a row in catalog's database, which core cannot
   * reference. One at most, because per item attribution of which of several
   * groups contributed a product is a different feature and nothing asks for it.
   *
   * The index is partial on `NOT NULL`, which is what makes the fan out bounded
   * by the binding rather than by the catalog (section 6.4): one product joining
   * a group touches only the lines bound to that one group, and almost every line
   * in the product is null here.
   */
  @Index('ix_lines_product_group', { where: '"productGroupId" IS NOT NULL' })
  @Column({ type: 'uuid', nullable: true })
  productGroupId!: string | null;

  /**
   * The one product of the line that the household wants, or null (plan 0199).
   *
   * Always one of the `list_line_items` rows of this line. Nothing in the
   * database says so, because the set is in another table: every write that
   * takes a product off a line asks `keptFavorite` for the value that is left.
   * Opaque and with no foreign key, as every catalog id in core is.
   */
  @Column({ type: 'uuid', nullable: true })
  favoriteItemId!: string | null;

  /**
   * The chain the line is bought at, or null (plan 0199). A supermarket and
   * never a shop. Opaque and with no foreign key. It does not depend on the
   * products, and only an update clears it.
   */
  @Column({ type: 'uuid', nullable: true })
  preferredSupermarketId!: string | null;

  /**
   * The root category of the catalog a person put the line in, or null (backend
   * plan 0297).
   *
   * Opaque and with no foreign key: the gateway checks that it is a root before
   * the write, and core never reads the catalog. It is stored on any line and
   * has an effect only on one with no product. Only an update clears it, so it
   * outlives a product, a rename and the category itself.
   */
  @Column({ type: 'uuid', nullable: true })
  categoryId!: string | null;

  /**
   * Whether a person typed {@link content} (plan 0207, section 1.1).
   *
   * False means the name is the name a product had when the line was made.
   * `content` is present and is read as before in both cases. A line with no
   * product is always true: every write that can move the flag or empty the
   * products asks `line-named.ts` for the value.
   */
  @Column({ type: 'boolean', default: true })
  named!: boolean;

  /**
   * The order of bundles older than velista `0223`, frozen (backend plan 0296,
   * target 9). A new line still takes `MAX(position) + 1` and `reorder` still
   * writes it, but nothing new reads it.
   */
  @Column({ type: 'double precision', default: 0 })
  position!: number;

  /**
   * When the line last joined its list (backend plan 0296, target 1). The
   * list's order is this, newest first, then `id` descending.
   *
   * A line joins when it is created, or when a write that asks for it raises
   * its quantity from 0 or less to above 0 (`joinsList` in `line-joins.ts`).
   * A buy, the undo of a buy, a decrease, a rename and every other edit leave
   * it alone, so an undone buy puts the line back where it was.
   *
   * Three digits of precision, so the stored value is exactly what a JS
   * `Date`, the wire and a page cursor can hold.
   */
  @Column({ type: 'timestamptz', precision: 3, default: () => 'now()' })
  joinedAt!: Date;

  @Column({
    type: 'enum',
    enum: LineApprovalStatus,
    default: LineApprovalStatus.PENDING,
  })
  approvalStatus!: LineApprovalStatus;

  @Column({ type: 'uuid' })
  createdByUserId!: string;

  @Column({ type: 'uuid', nullable: true })
  approvedByUserId!: string | null;

  @Column({ type: 'int', default: 1 })
  version!: number;

  /**
   * When the line was deleted, or null while it stands (plan 0132).
   *
   * TypeORM's own soft delete column: every repository read and every query
   * builder made from this entity skips a row where it is set, and `softDelete`
   * is the only call that writes it. Raw SQL does not skip anything, so every
   * raw read of `list_lines` carries `"deletedAt" IS NULL` by hand.
   *
   * `repo.delete` stays a real delete on this entity, which the rename merge
   * depends on: an absorbed line has moved everything it owned onto the survivor
   * by the time it goes, so a tombstone per rename would be a ghost per rename.
   */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;

  /**
   * The member who deleted it. Null while it stands, and null when an operator
   * deleted it, because the audit trail names an operator and this names a
   * member.
   */
  @Column({ type: 'uuid', nullable: true })
  deletedByUserId!: string | null;
}

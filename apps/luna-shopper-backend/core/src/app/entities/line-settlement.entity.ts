import {
  LINE_UNITS,
  SettlementOutcome,
  type ItemSnapshot,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ListLine } from './list-line.entity';

/**
 * One origin line, touched by one settling act (plan 0047, section 3).
 *
 * It is the record that makes every history, every indicator and every estimate
 * on the line page computable, and none of them are computable without it. A zone
 * line stopped carrying a trip status here, so what happened on a trip has to
 * live somewhere that a trip is the right scope for.
 *
 * Named for what it is. Most rows are purchases and the screen calls the
 * `BOUGHT` subset "buy history", but a row saying "we tried and the shop did not
 * have it" is not a purchase, and naming the table after the happy case would
 * make the other outcome look like a special case of it.
 *
 * It does not extend `BaseEntity`: a settlement is written once and never edited,
 * so an `updatedAt` on it would be a column that never changes, and its own
 * {@link settledAt} is the time that matters rather than the row's creation.
 */
@Entity({ name: 'line_settlements' })
// The line page's own history, newest first (section 6.1).
@Index('ix_settlements_line', ['lineId', 'settledAt'])
// The cross list item history (section 6.2), which is what the copied `itemId`
// below is for: it is answerable from this index rather than from a join through
// lines whose product set may have moved since.
@Index('ix_settlements_item', ['itemId', 'settledAt'])
// A list scoped read needs no join, which is what `listId` is denormalized for.
@Index('ix_settlements_list', ['listId', 'settledAt'])
// One basket and one zone line, which is what every read of a basket's purchases
// asks for (plan 0134, section 6): the `bought` half of the trips, the `EXISTS`
// of the walk order, and the revert walk.
@Index('ix_settlements_basket_live', ['basketId', 'lineId', 'settledAt'], {
  where: '"revertedAt" IS NULL AND "basketId" IS NOT NULL',
})
// One person's purchases, newest first. It has no reader until plan 0142, and it
// is declared here so that the largest table in core is reshaped once.
@Index('ix_settlements_user', ['settledByUserId', 'settledAt'], {
  where: '"settledByUserId" IS NOT NULL',
})
export class LineSettlement {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  /**
   * The zone line this purchase is a fact about (plan 0047, section 3).
   *
   * **Not nullable again since plan 0136.** Plan 0093 made it nullable for the
   * waiting settlement: a purchase made on a basket line before that line
   * reached any list, belonging to the basket line and to no household yet. A
   * basket holds no lines now, so there is nowhere for such a purchase to wait
   * and nothing for it to belong to. The migration deletes the rows that were
   * waiting and says why.
   */
  @Column({ type: 'uuid' })
  lineId!: string;

  @ManyToOne(() => ListLine, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'lineId' })
  line!: ListLine;

  /**
   * The line's list, copied so a list scoped read needs no join (section 3).
   *
   * A line never moves between lists, so this cannot drift from what the join
   * would say. Not nullable again since plan 0136, with {@link lineId}.
   */
  @Column({ type: 'uuid' })
  listId!: string;

  /**
   * **The exact product that was bought**, copied at settle time (section 3.2).
   *
   * Not a join through the line's product set, because a zone line carries a
   * whole set and the set can change afterwards: the settlement does not move
   * with it. Null for a free text line, and for a caller that did not say which
   * of several products it was.
   *
   * Opaque, like every other catalog reference in core: a uuid checked for shape
   * in application code and never a foreign key, since catalog is a separate
   * service with its own database.
   */
  @Column({ type: 'uuid', nullable: true })
  itemId!: string | null;

  @Column({ type: 'enum', enum: SettlementOutcome })
  outcome!: SettlementOutcome;

  /**
   * The units bought, and `0` for `NOT_AVAILABLE`.
   *
   * It is what was bought and not what was owed (section 4.2): buying three of a
   * line that says two records three, because the extra unit is real and belongs
   * in the consumption history even though it had no demand to satisfy.
   */
  @Column({ type: 'int' })
  quantity!: number;

  /**
   * How many of {@link quantity} lowered the line, which is how many of them
   * met what the list asked (plan 0274, section 1). Never more than
   * {@link quantity} and never below zero (`ck_line_settlements_applied`), and
   * `0` for `NOT_AVAILABLE`.
   *
   * A settle lowers the line by at most what it holds, so a buy of four on a
   * line asking three has `applied` 3: three units met the ask and one is above
   * it. That is what lets an open basket's ask survive a buy above it. The ask
   * is the line's `quantity` plus the `applied` of this basket's standing buys,
   * and the units above it are `quantity - applied`, never stored.
   *
   * **No default, on purpose.** Every writer of a settlement has to say how
   * much of it met the ask, and an insert that does not name this column is
   * refused by the `NOT NULL` rather than given a number nobody chose.
   */
  @Column({ type: 'int' })
  applied!: number;

  /**
   * What {@link quantity} counts: the line's unit when it was settled (plan
   * 0246, section 3.5). {@link paidFor} says how much of it one
   * {@link pricePaidCents} buys (plan 0259).
   */
  @Column({
    type: 'enum',
    enum: LINE_UNITS,
    enumName: 'line_unit',
    default: 'UNIT',
  })
  unit!: LineUnit;

  /**
   * Whether what this settlement cost is an estimate (plan 0259 O3 and M3):
   * true when the price of one is itself an estimate (a loose product, a piece
   * the scale weighs) and when a weighed row is not a multiple of
   * {@link paidFor}, because no till charges a fraction of a pack. False for a
   * count and for whole packs.
   */
  @Column({ type: 'boolean', default: false })
  estimated!: boolean;

  /**
   * Who settled it, when an account holder settled it from the list page.
   *
   * Nullable since plan 0051, which introduced people who settle and are not
   * users. Exactly one of this and {@link settledByParticipantId} is set, and
   * that is a check constraint (`ck_line_settlements_actor`) rather than a
   * service rule: a row attributed to both or to neither would be an
   * unattributable purchase in a shared household's history, which is the failure
   * this table exists to prevent.
   */
  @Column({ type: 'uuid', nullable: true })
  settledByUserId!: string | null;

  /**
   * Who settled it, when it was settled from a shared basket (plan 0051,
   * section 6).
   *
   * **Always the participant and never the user on that path**, including when
   * the person settling is the owner with a perfectly good account. Every actor
   * on a basket is a participant (section 3.2), so attributing some basket
   * settles to a user and others to a participant would make "who got the bread"
   * two questions instead of one.
   *
   * No foreign key, and that is not an oversight: a settlement is a **zone fact**
   * and the basket is not, so deleting a basket, or a departing user's account
   * taking their participants with it (plan 0011), must leave the purchase
   * standing with its attribution nulled rather than delete what the household
   * bought.
   */
  @Column({ type: 'uuid', nullable: true })
  settledByParticipantId!: string | null;

  @Column({ type: 'timestamptz' })
  settledAt!: Date;

  /**
   * When somebody took this settlement back, or null while it stands (plan
   * 0054, section 3.3).
   *
   * **A settlement is an append, and a reopen does not delete one.** The row
   * stays, marked, because "somebody said they got this and then took it back"
   * is a truer history than a gap, and because the alternative, a compensating
   * row carrying a negative quantity, would make every existing sum over
   * {@link quantity} wrong until it was taught about signs. A nullable timestamp
   * changes each of those by one `WHERE` clause instead.
   *
   * So a reverted row is excluded from every consumption total and is still
   * served by the settlement history. The partial index the migration adds is
   * what keeps that exclusion off a sequential scan.
   */
  @Column({ type: 'timestamptz', nullable: true })
  revertedAt!: Date | null;

  /**
   * Who took it back, when somebody did (plan 0054, section 3.3).
   *
   * A participant, always, and never a user, for the reason
   * {@link settledByParticipantId} is: a reopen happens on a basket, where every
   * actor is a participant. It carries the same check constraint shape and the
   * same absence of a foreign key, since a settlement is a zone fact that must
   * outlive the basket it came off.
   */
  @Column({ type: 'uuid', nullable: true })
  revertedByParticipantId!: string | null;

  /**
   * The basket this purchase was made through, or null when it was made on the
   * list page (plan 0134).
   *
   * The basket and not a line of it, because an open basket stores no lines
   * (plan 0130, section 2). Stored and **never served**: the purchase is a zone
   * fact and the basket is private, so a reader learns that something was bought
   * and never which basket it came out of (plan 0051, section 3.1).
   *
   * No foreign key, for the reason {@link settledByParticipantId} gives. A
   * settlement outlives the basket it came off, and a basket id that names no row
   * is how a read learns the basket was deleted.
   *
   * Null on every purchase made from the list page, which is what tells the
   * trips read that it belongs to a session rather than to a trip.
   */
  @Column({ type: 'uuid', nullable: true })
  basketId!: string | null;

  /**
   * What **one** cost when this was settled, in the minor unit of
   * {@link pricePaidCurrency} (plan 0143, section 2), where {@link paidFor}
   * says what one is (plan 0259).
   *
   * **Never the row.** One piece or pack on a `UNIT` line, one kilo or litre
   * of a loose product, one pack or piece of a weighed line served by packs or
   * pieces. A row's cost is `round(pricePaidCents × quantity / paidFor)`.
   *
   * It is the price the gateway read at {@link priceScopeId}, as the basket's
   * owner, at the moment of the settle. It is not catalog's `unitPrice`, which
   * is a per kilogram number this product never derives.
   *
   * It is a price per unit and not a total for two reasons the structure gives.
   * A settle writes one row per entry of the row it settled, so a total would
   * have to be divided between them; and a revert smaller than the row it lands
   * in splits that row (plan 0104, section 3.2), which a per unit price survives
   * by being copied and a total does not.
   *
   * Null whenever nobody knew: free text, no scope named, a product that scope
   * does not price, a catalog that did not answer in time, every settlement
   * written before plan 0143, and every `NOT_AVAILABLE`
   * (`ck_line_settlements_price_bought`).
   */
  @Column({ type: 'int', nullable: true })
  pricePaidCents!: number | null;

  /**
   * The base units of {@link unit} that one {@link pricePaidCents} buys (plan
   * 0259, section 1): 1 for `UNIT`, 1000 for a kilo or litre of a loose
   * product, the pack's size for a sized pack, the approximate weight for a
   * piece on a `GRAM` line. Positive (`ck_line_settlements_paid_for`).
   *
   * What was spent is `round(pricePaidCents × quantity / paidFor)`, and the
   * price of a kilo is `pricePaidCents × 1000 / paidFor`. The formula is
   * linear in {@link quantity}, so a split row copies this column and both
   * halves keep their share with nothing divided. With no price it is the
   * unit's default, which every row from before the plan was given.
   */
  @Column({ type: 'int', default: 1 })
  paidFor!: number;

  /**
   * ISO 4217, null exactly when {@link pricePaidCents} is
   * (`ck_line_settlements_price`).
   *
   * An amount of money with no currency is a number, and every sum over it
   * (plan 0142) is only honest while every row happens to be in euros.
   */
  @Column({ type: 'varchar', length: 3, nullable: true })
  pricePaidCurrency!: string | null;

  /**
   * The price scope the shopper was looking at, which is a chain's catchment
   * and not a shop. Opaque: a catalog id with no foreign key, like
   * {@link itemId}.
   *
   * Recorded for `NOT_AVAILABLE` too, because "which chain had none" is the
   * half of that outcome worth keeping.
   */
  @Column({ type: 'uuid', nullable: true })
  priceScopeId!: string | null;

  /**
   * The one shop, when the shopper chose one (plan 0163, section 5). A settle
   * made in "any shop" mode records none, even though it records the scope of
   * the price shown: the scope of the cheapest price is not where the person
   * stood.
   *
   * Never stored without a scope (`ck_line_settlements_location_scope`). It is
   * served back in two places only: a person's own history (plan 0143, section
   * 6) and the item history of plan 0151. Plan 0165 reads it only as counts. A
   * shop and a time say where a named member of the household was standing at
   * 18:40, which is not a fact about the milk.
   */
  @Column({ type: 'uuid', nullable: true })
  supermarketLocationId!: string | null;

  /**
   * The chain of {@link supermarketLocationId}, copied at settle time (plan
   * 0163, section 5).
   *
   * Core cannot join catalog, and plan 0165 counts purchases by chain, so the
   * chain is written onto the row. It is written together with the shop and
   * never without it (`ck_line_settlements_location_scope`). Opaque, with no
   * foreign key. Settlements written before plan 0163 are null and are not
   * backfilled: no client sent a shop before it.
   */
  @Column({ type: 'uuid', nullable: true })
  supermarketId!: string | null;

  /**
   * What the product of {@link itemId} was called when this was settled (plan
   * 0202, section 1).
   *
   * {@link itemId} names a product in another service, and that product can be
   * renamed, merged or removed afterwards. Then the id names something else or
   * nothing. So the gateway, which reads the product for its price, hands over
   * its name, its brand and its size, and they are copied here.
   *
   * Null for a free text buy, for every row written before that plan, and when
   * catalog did not answer inside the budget of the price read. Core never
   * reads a field of it: it is stored and served.
   */
  @Column({ type: 'jsonb', nullable: true })
  itemSnapshot!: ItemSnapshot | null;

  /**
   * The settlement this row stands in for, or null (plan 0202, section 3).
   *
   * A change of product from the basket does not edit a buy. It marks the buy
   * reverted and writes this row beside it, with the same line, quantity,
   * person and {@link settledAt}, and the new product. This column is what
   * tells that correction from a buy somebody took back: a history leaves out a
   * reverted row that another row names here.
   *
   * No foreign key. Both rows are of one line, and they leave with it.
   */
  @Index('ux_settlements_replaces', {
    unique: true,
    where: '"replacesSettlementId" IS NOT NULL',
  })
  @Column({ type: 'uuid', nullable: true })
  replacesSettlementId!: string | null;
}

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  convertLineQuantity,
  defaultQuantityOf,
  LINE_ADD_CHOICE_MAX,
  LINE_BATCH_MAX_ITEMS,
  LINE_ITEM_SET_MAX,
  LINE_QUANTITY_MAX,
  LINE_QUANTITY_MIN,
  LINE_UNITS,
  LineApprovalStatus,
  LineItemSource,
  ListPermission,
  MembershipStatus,
  NO_LINE_CLAIM,
  NO_LINE_SETTLEMENTS,
  ParticipantKind,
  RealtimeEvent,
  SettlementOutcome,
  type AbsorbedExtra,
  type AddLineQuantityRequest,
  type AddLineQuantityResult,
  type AddLineRequest,
  type AddLineResult,
  type AddLinesItem,
  type AddLinesRequest,
  type CountLineExtraRequest,
  type CountLineExtraResult,
  type DeleteLineRequest,
  type ExtraBuyer,
  type LineAddNeedsChoiceDetails,
  type LineCategoryTakenDetails,
  type LineClaim,
  type LineMergeRequiredDetails,
  type LineOrder,
  type LinePage,
  type LineReminder,
  type LineSettlementSummary,
  type LineUnit,
  type LineUnitDiffersDetails,
  type LineView,
  type LineWriteVia,
  type ListLinesRequest,
  type MergeLinesRequest,
  type PieceEstimate,
  type ProductSizing,
  type ReorderLinesRequest,
  type SetLineApprovalRequest,
  type UpdateLineRequest,
  type UpdateLineResult,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketProductHasNoNameException,
  CatalogUnavailableException,
  clampPageSize,
  ConflictException,
  decodeCursor,
  encodeCursor,
  ForbiddenException,
  isUuid,
  LINE_UNIT_DIFFERS_ADD_VARIANT,
  LineAddNeedsChoiceException,
  LineCategoryTakenException,
  LineMergeNeedsApprovalException,
  LineMergeRequiredException,
  LineMergeTooManyProductsException,
  LineUnitDiffersException,
  NotFoundException,
  StaleQuantityException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import {
  DataSource,
  In,
  IsNull,
  Repository,
  type DeepPartial,
  type EntityManager,
  type SelectQueryBuilder,
} from 'typeorm';
import { CoreAuditService } from '../audit/core-audit.service';
import { BasketAnnouncer } from '../baskets/basket-announcer.service';
import {
  absorbAboveAsk,
  buysOf,
  type StandingBuy,
} from '../baskets/basket-applied';
import {
  COVERING_BASKETS_SQL,
  type CoveringBasket,
} from '../baskets/basket-coverage.sql';
import { basketScopeOf, type BasketScope } from '../baskets/basket-line-facts';
import { LineClaimService } from '../baskets/line-claim.service';
import {
  BasketParticipant,
  BasketTripRow,
  LineComment,
  LineSettlement,
  ListLine,
  ListLineGroupRemoval,
  ListLineItem,
  ShoppingList,
  ZoneMembership,
} from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import {
  actorOf,
  LineChangeRecorder,
  operatorActor,
  snapshotOf,
  type LineChangeActor,
  type LineSnapshot,
  type ListRef,
} from './changes/line-change.recorder';
import { itemSetHash } from './item-set-hash';
import { readLineCommentCounts } from './line-comment-counts';
import { lineIdentities, normalizeContent } from './line-content';
import {
  EMPTY_LINE_ITEM_SET,
  keptFavorite,
  toLineItemSet,
  type LineItemSet,
} from './line-item-set';
import { batchJoinedAt, LIST_LINE_ORDER, markJoin } from './line-joins';
import {
  assertMergeFits,
  isAboveLine,
  LineMergeService,
  mergedItemIds,
  mergedJoinedAt,
} from './line-merge.service';
import { namedAfterEdit, namedOnAdd } from './line-named';
import { applyLineReminder } from './line-reminder';
import {
  assertLineUnit,
  requireLineUnit,
  validateLineUnit,
} from './line-unit-rules';
import { ListAccessService } from './list-access.service';
import { canChangeDemand, editReopensApproval } from './list-acts';
import { toLineView } from './list.mappers';
import { applyPieceEstimate, pieceEstimateOf } from './piece-estimate';
import { readLineSettlementSummaries } from './settlement.sql';

/**
 * An open basket that covers the list, as the absorption of a raise reads it
 * (plan 0275, section 3; plan 0276, section 1).
 */
interface CountingBasket {
  basketId: string;
  ownerUserId: string;
  scope: BasketScope;
}

/** A buy above the ask, with the owner of the basket it was made through. */
interface CountedBuy extends StandingBuy {
  ownerUserId: string;
}

/**
 * What a raise took into the ask (plan 0276, section 1), before anything is
 * reported: the units, and the buys that held them, oldest first.
 */
interface Absorbed {
  above: number;
  buys: readonly CountedBuy[];
}

/** A write that raised nothing, or took nothing in. */
const NOTHING_ABSORBED: Absorbed = { above: 0, buys: [] };

/**
 * Who chose a wanted line for an add, on which list (plan 0300, rule 5): what
 * {@link LineService.reopenAfterEdit} reads of a quantity edit.
 */
interface QuantityEditor {
  list: ShoppingList;
  permissions: ReadonlySet<ListPermission>;
}

/** What a raise of {@link LineService.raiseForAdd} wrote and took in. */
interface RaisedLine {
  written: WrittenLine;
  /** The quantity the lock read, before the raise. */
  from: number;
  absorbed: Absorbed;
}

interface LineCursor {
  order: LineOrder;
  value: string;
  id: string;
}

/**
 * A write that has happened but has not been announced.
 *
 * Every path that writes a line inside a transaction hands one of these back so
 * the enclosing method can emit **after the commit**, as everywhere else in this
 * service.
 *
 * It used to carry a **list** of events in a load bearing order, because plan
 * 0037 had a reduction write two rows. Plan 0047 retired that (see
 * {@link update}), so an edit is one row and one event again.
 */
export interface WrittenLine {
  view: LineView;
  line: ListLine;
  items: LineItemSet;
  /** Carried so the announcement says what a read would, not the zero summary. */
  settlements: LineSettlementSummary;
  /** And the third indicator, for the same reason (plan 0052, section 4). */
  claim: LineClaim;
}

/**
 * One step of a basket rename on one list, in the order it is written (plan
 * 0113, section 5).
 *
 * A `merge` names both lines and which one survives, because the plan decides
 * that before anything is written and the write must not decide it again.
 */
export type ListRenameStep =
  | { kind: 'rename'; lineId: string }
  | {
      kind: 'merge';
      renamedId: string;
      survivorId: string;
      absorbedId: string;
    };

/** What renaming some lines of one list will do, decided before any write. */
export interface ListRenamePlan {
  /** The list, locked by the caller's transaction. */
  list: ShoppingList;
  content: string;
  permissions: ReadonlySet<ListPermission>;
  steps: ListRenameStep[];
  /** The first line the new name collided with, or null when nothing merges. */
  collision: { otherContent: string; otherQuantity: number } | null;
  /**
   * Who is renaming, for the change record each step writes (plan 0138, section
   * 4).
   *
   * On the plan rather than on {@link LineService.writeListRename}'s arguments,
   * because one rename covers several lists and the actor is the same for all of
   * them: carried once, by the thing that already carries the list.
   */
  actor: LineChangeActor;
}

/** What a written plan left, for the announcements after the commit. */
export interface ListRenameOutcome {
  list: ShoppingList;
  /** The lines the merges deleted, in the order they went. */
  absorbedLineIds: string[];
  /** Every line the rename wrote that still stands, as a read answers it. */
  written: WrittenLine[];
}

/**
 * The line a basket buy for a list that does not ask for a product stands on
 * (plan 0273): the list, the product and what the line would be called.
 */
export interface LineAtZeroRequest {
  /** The actor's own account, which must hold `WRITE` on the list. */
  userId: string;
  listId: string;
  itemId: string;
  unit: LineUnit;
  /**
   * The product's name in the actor's language, else in any language catalog
   * holds, which a line that is not named carries. Null when catalog named it
   * in no language.
   */
  content: string | null;
  /** The product's size fields, as `AddLineRequest.sizing` (plan 0299). */
  sizing?: Record<string, ProductSizing>;
  /**
   * Catalog did not answer for the name, so a null {@link content} says
   * nothing about the product (plan 0273, amended again on 2026-11-22).
   */
  catalogUnanswered?: boolean;
  /** The basket the buy is made through, for the change row. */
  via: LineWriteVia;
}

/** {@link LineAtZeroRequest} with its access answered, before the transaction. */
export interface PreparedLineAtZero {
  list: ShoppingList;
  userId: string;
  itemId: string;
  unit: LineUnit;
  content: string | null;
  sizing?: Record<string, ProductSizing>;
  catalogUnanswered: boolean;
  approval: { decides: boolean; autoApproves: boolean };
  actor: LineChangeActor;
}

/**
 * The line a basket buy of a row with no product stands on (plan 0280): the
 * list, and the row's name and unit as core read them off the row.
 */
export interface TextLineAtZeroRequest {
  /** The actor's own account, which must hold `WRITE` on the list. */
  userId: string;
  listId: string;
  /** The row's name, as its anchor line holds it. Never a client's text. */
  content: string;
  unit: LineUnit;
  /** The category the row's anchor stores (plan 0298), or null. */
  categoryId: string | null;
  /** The basket the buy is made through, for the change row. */
  via: LineWriteVia;
}

/** {@link TextLineAtZeroRequest} with its access answered, before the transaction. */
export interface PreparedTextLineAtZero {
  list: ShoppingList;
  userId: string;
  content: string;
  unit: LineUnit;
  categoryId: string | null;
  approval: { decides: boolean; autoApproves: boolean };
  actor: LineChangeActor;
}

/**
 * What a list holds of a typed name, as a buy of a row with no product reads
 * it (plan 0280, target 2):
 *
 * - `LINE`: a line with no product, of the name and of the unit, which the buy
 *   records on. The first on the list.
 * - `NONE`: the list's own free text add of the name would meet no line.
 * - `OTHER`: it would meet only lines of another basket row, the name in
 *   another unit or a line holding a product or a group under the name.
 */
export type TextLineFit =
  | { kind: 'LINE'; line: ListLine }
  | { kind: 'NONE' }
  | { kind: 'OTHER' };

/** A line as the fold of a basket rename sees it (plan 0113, section 4). */
interface FoldLine {
  id: string;
  /** Its place on the list (backend plan 0296), which picks the survivor. */
  joinedAt: Date;
  content: string;
  quantity: number;
  /** What the quantity counts (plan 0246): two units never fold into one. */
  unit: LineUnit;
  approvalStatus: LineApprovalStatus;
  /** The stored category and the products, which decide what it meets. */
  categoryId: string | null;
  itemSetHash: string | null;
  productGroupId: string | null;
}

/** What a line is besides its name, as a rename compares two of them. */
type RenameSide = Pick<
  ListLine,
  'categoryId' | 'itemSetHash' | 'productGroupId'
>;

/**
 * What an operator edits with (plan 0077, section 5.2).
 *
 * `MANAGE`, and nothing beside it, because `MANAGE` is the bit both halves of an
 * edit read: {@link LineService.authorizeEdit} returns on it, and
 * {@link LineService.reopenAfterEdit} exempts it. Every other permission in the
 * set would be a permission nothing here asks about, which is a way of saying
 * that widening it later would change nothing and mean something.
 */
const OPERATOR_PERMISSIONS: ReadonlySet<ListPermission> = new Set([
  ListPermission.MANAGE,
]);

/**
 * The fields an edit may name, on either path.
 *
 * Narrower than `UpdateLineRequest`, which also carries the caller. An operator
 * has no `userId` to put there and nothing below the authorization reads one, so
 * stating what an edit is **about** is what lets the two paths share a body
 * (plan 0077, section 5.2).
 */
export interface LineEdit {
  content?: string;
  quantity?: number;
  itemIds?: string[];
  adoptItemIds?: string[];
  /**
   * The favourite product and the chain (plan 0199). Null clears, and absent
   * leaves alone. The operator path names neither.
   */
  favoriteItemId?: string | null;
  preferredSupermarketId?: string | null;
  /**
   * The root category (backend plan 0297). Null clears, and absent leaves
   * alone. The operator path does not name it.
   */
  categoryId?: string | null;
  /**
   * Whether a person typed the name (plan 0207, section 1.3). Absent beside a
   * `content` names the line, and absent alone leaves the flag as it is. The
   * operator path never names it, so the edit of an operator is the first case.
   */
  named?: boolean;
  /**
   * Whether a rename that collides may merge (plan 0112, section 2). Only a
   * member's edit can say so: the operator path names no such field, so an
   * operator's colliding rename is refused rather than merged or duplicated.
   */
  confirmMerge?: boolean;
  /**
   * Keep both lines on a rename onto a taken name (backend plan 0293, target
   * 1). Only `true` counts. The operator path never names it, so an
   * operator's colliding rename is still refused.
   */
  allowSameName?: boolean;
  /**
   * The quantity the client saw (plan 0209, section 2.2). When present, the
   * quantity of the line as the lock reads it must equal it, or the edit is
   * refused with `stale_quantity`. The operator path never names it.
   */
  from?: number;
  /**
   * What {@link quantity} counts from now on (plan 0246, section 3.2). A unit
   * change must name the quantity it starts from, or the edit is refused.
   */
  unit?: LineUnit;
  /**
   * What one piece weighs or holds (plan 0299 E4). Null clears it, and absent
   * leaves it alone. The operator path never names it.
   */
  pieceEstimate?: PieceEstimate | null;
  /**
   * What a person chooses about being reminded of the line (plan 0301). An
   * absent key is left as it is. The operator path never names it.
   */
  reminder?: Partial<LineReminder>;
  /**
   * Answer what a raise of the quantity took into the ask (plan 0276). Only a
   * member's edit can ask; the operator path never names it.
   */
  reportExtra?: boolean;
}

/**
 * How an edit reaches the database.
 *
 * **One method, since plan 0138.** It had two, because {@link LineService.update}
 * opened a transaction only when it was also rewriting the product set, and that
 * decision belonged to the edit rather than to who was making it. Every write that
 * moves what a list asks for now records a change beside it, and the two rows have
 * to commit together, so there is nowhere left for a bare `save` to be correct.
 *
 * The argument the `save` made for itself (an absolute write is last writer wins
 * over a value somebody chose, so there is nothing to lock it against) is still
 * true of the race and is no longer an argument here: the transaction exists to
 * commit two rows together, and it locks nothing the save did not.
 *
 * A member's write records only the change; an operator's records the change and
 * its audit trail, in the same transaction (plan 0077, section 8).
 */
interface LineWriter {
  /**
   * Run the whole edit in one transaction. `record` is the audit trail's, or
   * `undefined` for a member's write.
   */
  transaction<T>(
    work: (manager: EntityManager, record: RecordLine) => Promise<T>
  ): Promise<T>;
}

/**
 * An add identity asked of the lines in one unit (plan 0246 M5), as the key
 * {@link LineService.findAddTarget} answers beside the identity alone. The NUL
 * cannot occur in a name or a digest, so no identity reads as another's.
 */
function inUnit(identity: string, unit: LineUnit): string {
  return `${identity}\0${unit}`;
}

/**
 * What the transaction of {@link LineService.add} did (plan 0260, section 2),
 * before anything is announced.
 */
type AddOutcome =
  | { kind: 'CREATED'; line: ListLine }
  | { kind: 'RAISED'; written: WrittenLine; extra?: AbsorbedExtra }
  | {
      kind: 'ALREADY_ON_LIST';
      /** The line the add landed on, one of {@link views}. */
      line: LineView;
      views: LineView[];
    };

/**
 * A line one item of {@link LineService.addMany} met and left as it was: the
 * view of a line that was already wanted, or a line this batch raises or
 * creates, whose view exists only once it is written (R6).
 */
type BatchMet = { view: LineView } | { raised: string } | { created: number };

/**
 * What one item of {@link LineService.addMany} did: met lines and added
 * nothing (`ALREADY_ON_LIST`), or created or raised the line it names. A typed
 * item lands on one of the lines it met (plan 0300, rule 10), which is not
 * always the first of them.
 */
type BatchSlot =
  | { met: BatchMet[]; landed?: BatchMet }
  | { created: number }
  | { raised: string };

/**
 * A line {@link LineService.addMany} planned to create, by its place among the
 * creations, with what tells it apart from the others of its name.
 */
type PlannedLine = RenameSide & { created: number };

/** The lines of a list that hold a product or a group, with their products. */
interface ProductLines {
  rows: ListLine[];
  sets: Map<string, Set<string>>;
}

/**
 * Whether a line asks for something (plan 0260, section 1). A line at zero is
 * kept: on the list only as a line somebody bought or chose, so an add raises
 * it rather than leaving it at zero (R2).
 */
function isWanted(line: Pick<ListLine, 'quantity'>): boolean {
  return line.quantity > 0;
}

/** Whether a line stands for a product or a group, and not for its name alone. */
function holdsProduct(
  line: Pick<ListLine, 'itemSetHash' | 'productGroupId'>
): boolean {
  return (
    (line.itemSetHash ?? null) !== null ||
    (line.productGroupId ?? null) !== null
  );
}

/**
 * Whether a line stores this category, or none when it is null (plan 0298).
 *
 * What a buy for another list asks. Two lines of one name with no product are
 * one row of a basket only when they do, so none is never read as "the same as
 * the other one" (the owner, 2026-12-22).
 */
function storesCategory(
  line: { categoryId?: string | null },
  categoryId: string | null
): boolean {
  return (line.categoryId ?? null) === categoryId;
}

/**
 * Whether a renamed line meets a line that holds its new name (backend plan
 * 0297, D7; the owner, 2026-12-22).
 *
 * Two lines with no product meet only when they store the same category, and
 * none is the same as none. The stored category of a line with a product is
 * hidden and says nothing, so with a product on either side the name decides
 * alone, as it always did.
 */
function renameMeets(renamed: RenameSide, holder: RenameSide): boolean {
  return (
    holdsProduct(renamed) ||
    holdsProduct(holder) ||
    storesCategory(holder, renamed.categoryId ?? null)
  );
}

/**
 * The line a typed name lands on when nobody can be asked (plan 0300, rule 9),
 * out of the lines of that name in list order: the line with no product that
 * stores the stated category, else the one with no category, else the first
 * with no product, else the first. A line with no product is closer to a typed
 * name than an earlier line that holds one (D13).
 */
function landingOf<T extends RenameSide>(
  lines: readonly T[],
  categoryId: string | null
): T | undefined {
  const plain = lines.filter((line) => !holdsProduct(line));
  return (
    (categoryId === null
      ? undefined
      : plain.find((line) => storesCategory(line, categoryId))) ??
    plain.find((line) => storesCategory(line, null)) ??
    plain[0] ??
    lines[0]
  );
}

/** Whether a line holds as much as a line can, so an add adds nothing to it. */
function isAtCap(line: Pick<ListLine, 'quantity'>): boolean {
  return line.quantity >= LINE_QUANTITY_MAX;
}

/** What a line counts, `UNIT` for a row of before plan 0246. */
function unitOf(line: Pick<ListLine, 'unit'>): LineUnit {
  return line.unit ?? 'UNIT';
}

/** How much an add asks for, and what is known about its products (plan 0299). */
interface AddAmount {
  unit: LineUnit;
  quantity: number;
  /** Whether the request said the quantity, or it is one step of the unit. */
  stated: boolean;
  itemIds: readonly string[];
  sizing: Record<string, ProductSizing> | undefined;
}

/** What {@link convertedOnto} reads of a line. */
type ConvertibleLine = Pick<
  ListLine,
  'unit' | 'pieceEstimate' | 'pieceEstimateUnit'
>;

/**
 * The amount of an add said in the unit of a line of another unit (plan 0299
 * E5), or null when nothing converts it. The first product of the add that
 * converts decides, in the add's own order. A product with no sizing converts
 * nothing: catalog did not answer for it, or the add names no product.
 */
function convertedOnto(line: ConvertibleLine, add: AddAmount): number | null {
  for (const itemId of add.itemIds) {
    const sizing = add.sizing?.[itemId];
    const converted =
      sizing === undefined
        ? null
        : convertLineQuantity(
            add.quantity,
            add.unit,
            unitOf(line),
            sizing,
            pieceEstimateOf(line)
          );
    if (converted !== null) {
      return converted.quantity;
    }
  }
  return null;
}

/**
 * What an add raises a line by (plan 0260, section 1), a line somebody chose
 * included (plan 0300, "The amount of a choice"): its own amount on a line of
 * its unit. On a line of another unit it is the amount converted (plan 0299,
 * section 5.2), where 0 stays 0, and one step of the line's unit for a typed
 * name or an add that stated no amount (R4). A product add that stated one
 * and no longer converts is refused before this ({@link assertStillTakes}).
 */
function amountOnto(line: ConvertibleLine, add: AddAmount): number {
  if (unitOf(line) === add.unit) {
    return add.quantity;
  }
  return (
    (add.stated ? convertedOnto(line, add) : null) ??
    defaultQuantityOf(unitOf(line))
  );
}

/**
 * The refusal of a product add that met only lines of another unit (plan
 * 0260, section 3) and converts to none of them (plan 0299), naming the line it
 * met, what the add counted in and the batch item, or null on a single add.
 */
function lineUnitDiffers(
  line: Pick<ListLine, 'id' | 'content' | 'unit' | 'quantity'>,
  unit: LineUnit,
  index: number | null
): LineUnitDiffersException {
  const details: LineUnitDiffersDetails = {
    line: {
      lineId: line.id,
      content: line.content,
      unit: unitOf(line),
      quantity: line.quantity,
    },
    unit,
    index,
  };
  // `variant: 'add'` picks the add's own sentence (the owner, 2026-11-12):
  // the code's sentence is the merge's.
  return new LineUnitDiffersException(
    `"${line.content}" counts in another unit`,
    {
      details: { ...details },
      messageArgs: {
        content: line.content,
        variant: LINE_UNIT_DIFFERS_ADD_VARIANT,
      },
    }
  );
}

/**
 * Refuse a product add whose match, read again under its lock, no longer takes
 * it (plan 0299 E5). The read that found the line takes no lock, so its
 * estimate can be cleared or its unit changed in between, and a raise by one
 * step of the line's unit is then an amount nobody asked for.
 */
function assertStillTakes(
  line: ListLine,
  add: AddAmount,
  index: number | null
): void {
  if (unitOf(line) !== add.unit && convertedOnto(line, add) === null) {
    throw lineUnitDiffers(line, add.unit, index);
  }
}

/** The first of these lines on the list, or none. */
function firstOnList(
  lines: readonly (ListLine | undefined)[]
): ListLine | undefined {
  return lines
    .filter((line): line is ListLine => line !== undefined)
    .sort((a, b) => (isAboveLine(a, b) ? -1 : 1))[0];
}

/**
 * These lines once each by id, in list order (plan 0260, section 1 step 3;
 * backend plan 0296): the order an answer of `ALREADY_ON_LIST` names them in.
 */
function inListOrder(lines: readonly ListLine[]): ListLine[] {
  const byId = new Map<string, ListLine>();
  for (const line of lines) {
    if (!byId.has(line.id)) {
      byId.set(line.id, line);
    }
  }
  return [...byId.values()].sort((a, b) => (isAboveLine(a, b) ? -1 : 1));
}

/**
 * The lines whose name {@link normalizeContent} folds to the typed name's
 * (plan 0228, target 1.4), in the order they were read.
 */
function namedIn(rows: readonly ListLine[], content: string): ListLine[] {
  const folded = normalizeContent(content);
  return rows.filter((row) => normalizeContent(row.content) === folded);
}

/**
 * The product lines whose set holds every one of these products (plan 0260
 * R5), a line of several products included, in the order they were read.
 */
function holdingIn(
  lines: ProductLines,
  itemIds: readonly string[]
): ListLine[] {
  return lines.rows.filter((row) => {
    const set = lines.sets.get(row.id);
    return set !== undefined && itemIds.every((id) => set.has(id));
  });
}

/**
 * Whether an edit names the quantity of a line and nothing else about it (plan
 * 0204, section 3).
 *
 * An edit that also names the text, the products, the favourite, the chain, the
 * category or the flag of plan 0207 is not one, even when it leaves them as they
 * were: the question is what the request may have moved, and the answer has to
 * be safe without a comparison.
 */
export function movesQuantityAlone(req: LineEdit): boolean {
  return (
    req.quantity !== undefined &&
    req.content === undefined &&
    req.itemIds === undefined &&
    (req.adoptItemIds ?? []).length === 0 &&
    req.favoriteItemId === undefined &&
    req.preferredSupermarketId === undefined &&
    req.categoryId === undefined &&
    req.named === undefined &&
    // A basket room does not carry the estimate, and it moves prices (plan
    // 0299), so the baskets read again.
    req.pieceEstimate === undefined &&
    req.reminder === undefined
  );
}

/**
 * Whether an edit names the category of a line and nothing else about it
 * (backend plan 0297, target 8). Such an edit leaves the approval as it is: the
 * category says where the line is drawn, and an approver agreed to what is asked
 * for and how much.
 *
 * It asks what the request names, as {@link movesQuantityAlone} does. A field
 * that changes nothing about the line (`from`, `reportExtra`, `confirmMerge`,
 * `allowSameName`) does not count as one. The estimate of one piece does (plan
 * 0299 F6).
 */
export function movesCategoryAlone(req: LineEdit): boolean {
  return (
    req.categoryId !== undefined &&
    req.content === undefined &&
    req.quantity === undefined &&
    req.unit === undefined &&
    req.pieceEstimate === undefined &&
    req.itemIds === undefined &&
    req.adoptItemIds === undefined &&
    req.favoriteItemId === undefined &&
    req.preferredSupermarketId === undefined &&
    req.named === undefined
  );
}

/**
 * Whether an edit names the reminder of a line and nothing else about it (plan
 * 0301 F5). Such an edit leaves the approval as it is, because it changes
 * nothing a person approves. Beside another field, the other field decides:
 * {@link movesCategoryAlone} does not count the reminder, so a category and a
 * reminder in one request leave the approval too.
 */
export function movesReminderAlone(req: LineEdit): boolean {
  return (
    req.reminder !== undefined &&
    req.categoryId === undefined &&
    req.content === undefined &&
    req.quantity === undefined &&
    req.unit === undefined &&
    req.pieceEstimate === undefined &&
    req.itemIds === undefined &&
    req.adoptItemIds === undefined &&
    req.favoriteItemId === undefined &&
    req.preferredSupermarketId === undefined &&
    req.named === undefined
  );
}

/**
 * The `from` bargain of an edit (plan 0209, section 2.2), asked of the row the
 * lock read and never of the caller's.
 *
 * The refusal is the one the basket's demand route answers for a stale `from`
 * (`addQuantity` with `expect`), word for word: a client reads both the same
 * way. Absent, the edit writes the value it was given, as it always did.
 */
function assertFrom(req: LineEdit, line: ListLine): void {
  if (req.from !== undefined && line.quantity !== req.from) {
    throw new StaleQuantityException(
      'Somebody else changed this while you were looking at it',
      { messageArgs: { current: line.quantity } }
    );
  }
}

/** What a write inside a transaction leaves in the trail, or nothing. */
type RecordLine = ((saved: ListLine) => Promise<void>) | undefined;

/** An edit applied to the line object and not written yet. */
interface PreparedEdit {
  /** The line as it stood, for the change row. */
  before: LineSnapshot;
  /** The product set to write, or nothing when the edit leaves the set alone. */
  set: { next?: string[]; adopt: string[] } | undefined;
}

/**
 * Who tells the baskets, for one call of the private line event helper (plan
 * 0139, section 3).
 *
 * `'here'` is every ordinary write: one line moved and the helper announces it.
 * `'caller'` is the two writes whose announcement cannot be built from one line
 * — a batch, which is one event for the whole write, and a merge, whose event
 * names the line that went as well as the one that stayed. An edit of the
 * reminder alone passes it too and announces nothing, because no basket shows
 * a reminder (plan 0301).
 *
 * `'moved'` is a write that changed the quantity of one line and nothing else
 * about it (plan 0204, section 3). The helper announces it with what the line
 * reads now in each covering basket, so none of them reads again, and says that
 * the marks moved, because such a write records a change.
 */
type Announcer = 'here' | 'caller' | 'moved';

@Injectable()
export class LineService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ListLine) private readonly lines: Repository<ListLine>,
    @InjectRepository(ListLineItem)
    private readonly lineItems: Repository<ListLineItem>,
    // The tombstones a subscribed line's edits leave behind (plan 0070, section
    // 2). Written here, because this is where a person takes a product off a
    // line, and read by `ProductGroupSyncService` and by nothing else: a deleted
    // product must never be able to leak back onto a screen through this table.
    @InjectRepository(ListLineGroupRemoval)
    private readonly groupRemovals: Repository<ListLineGroupRemoval>,
    // Read only, and never written here: what a shopper found is
    // `SettlementService`'s to record. This service reads it because every line
    // it answers with carries the two indicators derived from it (plan 0047,
    // section 5), and a line read that left them out would make a settled line
    // indistinguishable from one nobody has ever wanted.
    @InjectRepository(LineSettlement)
    private readonly settlements: Repository<LineSettlement>,
    private readonly listAccess: ListAccessService,
    // Read only as well, and for the same shape of reason as the settlements
    // above: every line this service answers with carries the third indicator
    // (plan 0052, section 4), and a read that left it out would take the "Ana is
    // buying this" mark off a line the moment anybody edited it.
    private readonly claims: LineClaimService,
    private readonly events: CoreEventsPublisher,
    // `@Global()`, so the operator writes below reach the trail without any
    // caller having to hand it one (plan 0077, section 8).
    private readonly audit: CoreAuditService,
    // Two lines becoming one, on a rename that collides (plan 0112).
    private readonly merges: LineMergeService,
    // What changed on a list, written in the transaction of the write that
    // changed it (plan 0138). Last, so no positional construction in a spec has
    // to shift an argument to take it.
    private readonly changes: LineChangeRecorder,
    // Every basket that covers the list hears that these lines moved (plan 0139,
    // section 3). Last for the same reason `changes` was, one plan ago.
    private readonly baskets: BasketAnnouncer
  ) {}

  /**
   * The list a change is recorded against.
   *
   * The zone is copied onto the row, so the list ref of a change can be redacted
   * without a join (plan 0138, section 2).
   */
  private listRef(list: ShoppingList): ListRef {
    return { id: list.id, zoneId: list.zoneId };
  }

  /**
   * A transaction with no audit trail, for a member's write.
   *
   * The plain half of {@link auditedWriter}: one transaction, no `record`. It is
   * a method rather than a literal at four call sites so the two writers are
   * obviously the same shape.
   */
  private plainWriter(): LineWriter {
    return {
      transaction: (work) =>
        this.dataSource.transaction((manager) => work(manager, undefined)),
    };
  }

  /**
   * Validate a line's product set (plan 0012, section 4; plan 0048, section 1.1).
   *
   * Each reference is cross service, so only its **shape** is checked here (a
   * UUID); whether the catalog holds it is the client's concern and core never
   * joins to the catalog database. That was true of the single `itemId` this
   * replaced and nothing about a set changes it.
   *
   * Duplicates are dropped rather than refused, keeping the first occurrence.
   * Naming a product twice is not a request that means anything different from
   * naming it once, and the hash would flatten it anyway, so a refusal would only
   * teach a client to de-duplicate before asking.
   *
   * `max` is the bound this particular write is held to (plan 0070, section 7).
   * An add is held to {@link LINE_ITEM_SET_MAX}, because a new line starts empty
   * and `max(100, 0)` is 100; an edit is held to
   * `max(LINE_ITEM_SET_MAX, current.length)`, which is what lets a line a growing
   * group has carried past the cap still shrink. The count is checked **before**
   * duplicates are dropped and before the shapes are looked at, so a request that
   * asks for more than it may have is refused whole rather than trimmed: the wire
   * shape is a set replacement, and a partial fill would be the server choosing
   * which of somebody's products land on their shopping list.
   *
   * The structural ceiling is not restated here and does not need to be: the only
   * thing that grows a line past the cap is the sync, which stops at
   * `LINE_ITEM_SET_CEILING`, so `current.length` can never exceed it and neither
   * can `max`. The schema states the ceiling because a request body has to be
   * bounded before anything reads it.
   */
  private validateItemIds(
    itemIds: readonly string[],
    max: number = LINE_ITEM_SET_MAX
  ): string[] {
    if (itemIds.length > max) {
      throw new ValidationException(
        `a line can hold at most ${max} products`,
        // `details` names all three numbers, because "at most 100" is a puzzle to
        // a person looking at a line of 104 and the client has to be able to say
        // which of the two rules bit (plan 0070, section 7.2).
        {
          details: {
            itemIds: {
              cap: LINE_ITEM_SET_MAX,
              allowed: max,
              offered: itemIds.length,
            },
          },
          messageArgs: { field: 'itemIds' },
        }
      );
    }
    for (const itemId of itemIds) {
      if (typeof itemId !== 'string' || !isUuid(itemId)) {
        throw new ValidationException(
          'itemIds must all be valid item references',
          { messageArgs: { field: 'itemIds' } }
        );
      }
    }
    return [...new Set(itemIds)];
  }

  /**
   * Write the favourite product, the chain and the category of an edit onto the
   * line, in memory (plan 0199, section 2; backend plan 0297).
   *
   * `nextItemIds` is the set this same edit replaces the products with, or
   * `undefined` when the edit leaves the set alone. An adoption leaves it alone:
   * it changes who owns a product and not which products the line holds (rule
   * 3).
   *
   * ## The favourite
   *
   * - **An id** must be one of the products as the set stands after this edit
   *   (rule 1). So the set is `nextItemIds` when the edit names one, and the
   *   stored rows otherwise. One request can thus add a product and make it the
   *   favourite.
   * - **Null** clears it.
   * - **Absent** leaves it alone, unless this edit took that product off the
   *   line. Then it is cleared (rule 2).
   *
   * ## The chain
   *
   * Written when the edit names it and never otherwise (rule 4). It does not
   * depend on the products, so no set, empty or not, clears it.
   *
   * ## The category
   *
   * As the chain: written when the edit names it and never otherwise, on a line
   * with products too (backend plan 0297, target 6).
   *
   * It only assigns. Every refusal here happens before the caller writes a row,
   * and a caller that is refused discards the object.
   */
  private async applyLineChoices(
    line: ListLine,
    req: LineEdit,
    nextItemIds: readonly string[] | undefined,
    manager?: EntityManager
  ): Promise<void> {
    const favorite = this.validateReference(
      req.favoriteItemId,
      'favoriteItemId'
    );
    const supermarket = this.validateReference(
      req.preferredSupermarketId,
      'preferredSupermarketId'
    );
    const category = this.validateReference(req.categoryId, 'categoryId');

    if (supermarket !== undefined) {
      line.preferredSupermarketId = supermarket;
    }
    if (category !== undefined) {
      line.categoryId = category;
    }

    if (favorite === undefined) {
      if (nextItemIds !== undefined) {
        line.favoriteItemId = keptFavorite(line.favoriteItemId, nextItemIds);
      }
      return;
    }
    if (favorite !== null) {
      const held =
        nextItemIds ?? (await this.itemSetOf(line.id, manager)).itemIds;
      if (!held.includes(favorite)) {
        throw new ValidationException(
          'favoriteItemId must be one of the products of the line',
          { messageArgs: { field: 'favoriteItemId' } }
        );
      }
    }
    line.favoriteItemId = favorite;
  }

  /**
   * An optional, nullable id of a write: `undefined`, null or a UUID.
   *
   * The gateway checks the same shape. It is checked here again because core is
   * also reached in process, and because the value is written to a `uuid`
   * column, where a wrong shape is an error of the database and not a refusal.
   */
  private validateReference(
    value: string | null | undefined,
    field:
      | 'favoriteItemId'
      | 'preferredSupermarketId'
      | 'categoryId'
      | 'intoLineId'
      | 'otherLineId'
  ): string | null | undefined {
    if (value === undefined || value === null) {
      return value;
    }
    if (typeof value !== 'string' || !isUuid(value)) {
      throw new ValidationException(`${field} must be a valid reference`, {
        messageArgs: { field },
      });
    }
    return value;
  }

  /**
   * A line's products, in the order they were attached, and which of them the
   * group is still responsible for (plan 0070, section 9).
   *
   * One read for both halves rather than two, because `groupItemIds` is a subset
   * of `itemIds` and both are columns of the same rows.
   */
  private async itemSetOf(
    lineId: string,
    manager?: EntityManager
  ): Promise<LineItemSet> {
    const repo = manager ? manager.getRepository(ListLineItem) : this.lineItems;
    const rows = await repo.find({
      where: { lineId },
      order: { position: 'ASC', id: 'ASC' },
    });
    return toLineItemSet(rows);
  }

  /** The same, for a page of lines, in one query rather than one per line. */
  private async itemSetsOfMany(
    lineIds: string[]
  ): Promise<Map<string, LineItemSet>> {
    const rows =
      lineIds.length === 0
        ? []
        : await this.lineItems.find({
            where: { lineId: In(lineIds) },
            order: { position: 'ASC', id: 'ASC' },
          });
    const byLine = new Map<string, ListLineItem[]>(
      lineIds.map((id) => [id, []])
    );
    for (const row of rows) {
      byLine.get(row.lineId)?.push(row);
    }
    return new Map(
      [...byLine].map(([lineId, lineRows]) => [lineId, toLineItemSet(lineRows)])
    );
  }

  /**
   * The two derived indicators for a whole page of lines, in one query (plan
   * 0047, section 5).
   *
   * One aggregate over `ix_settlements_line` rather than a read per row, which is
   * the same rule {@link itemIdsOfMany} follows: the list page asks this question
   * about every line it draws, so answering it one line at a time would be a
   * request per row of a screen somebody opens in a shop.
   *
   * Raw SQL, because both halves are things a query builder states badly. The
   * count is a `FILTER` over one outcome, and the most recent outcome is the
   * first element of an ordered aggregate, which is how it is read without a
   * correlated subquery per line or a window over the whole table.
   *
   * A line with no settlements has **no row here at all**, and the map's default
   * is what makes that the honest answer rather than an absent one: never bought,
   * nothing to report.
   */
  private async settlementsOfMany(
    lineIds: string[]
  ): Promise<Map<string, LineSettlementSummary>> {
    return readLineSettlementSummaries(
      (sql, parameters) => this.dataSource.query(sql, parameters),
      lineIds
    );
  }

  /**
   * How many comments each line of a page has (plan 0214, section 2), through
   * the reader the basket read counts with too (plan 0281).
   */
  private async commentCountsOfMany(
    lineIds: string[]
  ): Promise<Map<string, number>> {
    return readLineCommentCounts(
      (sql, parameters) => this.dataSource.query(sql, parameters),
      lineIds
    );
  }

  /**
   * One line's summary, for the paths that answer with a single line.
   *
   * Two repository reads rather than the aggregate above, and the difference is
   * deliberate. The aggregate exists because a page asks the question about
   * twenty lines at once; for one line it is two index lookups on
   * `ix_settlements_line`, which is cheaper to read here and needs no raw SQL on
   * a path that is already an edit rather than a report.
   *
   * **A caller inside a transaction must pass its manager**, and this is the trap
   * {@link addQuantity} already documents at length: this service's own repository
   * draws its own connection from the pool, so reading through it from inside a
   * transaction means one request holding two connections at once. Ten concurrent
   * deltas is then ten transactions each waiting on a connection that will never
   * come free, which is a deadlock that only shows up under load and which the
   * integration suite caught rather than any unit test.
   *
   * Reading through the caller's manager is not a compromise either. This service
   * never writes `line_settlements`, so the transaction has nothing uncommitted
   * there and both routes see exactly the same rows.
   */
  private async settlementsOf(
    lineId: string,
    manager?: EntityManager
  ): Promise<LineSettlementSummary> {
    const repo = manager
      ? manager.getRepository(LineSettlement)
      : this.settlements;

    // Sequential rather than `Promise.all`, for the same reason. One manager is one
    // connection, so two queries issued at once on it are serialised by the driver
    // anyway; on the pooled path the pair is two connections briefly held, which is
    // exactly what the paragraph above is about.
    // Both halves skip a settlement somebody took back (plan 0054,
    // section 3.3), matching the bulk query one file over: a reopened line has
    // to stop reporting the purchase and stop reporting the outcome.
    const boughtCount = await repo.count({
      where: {
        lineId,
        outcome: SettlementOutcome.BOUGHT,
        revertedAt: IsNull(),
      },
    });
    const latest = await repo.findOne({
      where: { lineId, revertedAt: IsNull() },
      order: { settledAt: 'DESC', id: 'DESC' },
    });

    return { boughtCount, lastOutcome: latest?.outcome ?? null };
  }

  /**
   * Write a brand new line's product set (plan 0048, section 1.1).
   *
   * One insert, because a line that has just been created has no rows and no
   * tombstones: there is no provenance to preserve and nothing a person can have
   * taken off. Always inside the caller's transaction, so a line's stored hash can
   * never disagree with the rows it summarises.
   *
   * `source` is `GROUP` exactly when the add named a group (plan 0070, section
   * 9), and that is the whole of what subscribing means at creation: the products
   * came from the group, so the group stays responsible for them until somebody
   * adopts one. A set the composer assembled by hand is `USER`, and the sync will
   * never touch it.
   */
  private async writeItemSet(
    manager: EntityManager,
    lineId: string,
    itemIds: readonly string[],
    source: LineItemSource
  ): Promise<void> {
    const repo = manager.getRepository(ListLineItem);
    await repo.delete({ lineId });
    if (itemIds.length > 0) {
      await repo.insert(
        itemIds.map((itemId, position) => ({
          lineId,
          itemId,
          position,
          source,
        }))
      );
    }
  }

  /**
   * Replace an existing line's product set, keeping the provenance (plan 0070,
   * sections 3 and 6).
   *
   * Still delete then insert rather than a diff, for the reason the replacement
   * always was: the request states a whole set, and the insertion order is the
   * only column the rows carried that the new set does not restate. What is
   * carried across now is `source`, read off the rows this is replacing:
   *
   * - a product the group put there and nobody has adopted stays `GROUP`, so the
   *   sync goes on looking after it;
   * - a product named in `adopt` becomes `USER`, and provenance moves one way, so
   *   it never goes back;
   * - a product the line did not hold is `USER`, because a person just put it
   *   there, and the group cannot claim it later.
   *
   * ## The tombstones
   *
   * A group product this write drops leaves a `list_line_group_removals` row, and
   * that record is the whole reason the table exists: with the membership row
   * simply gone, the next sync could not tell a product somebody refused from one
   * that had just joined the group, and it would put the refused one back forever.
   *
   * Only a `GROUP` row leaves one, which is section 2's table said precisely:
   * these are "the group's products a person took off". A product somebody typed
   * by hand was never the group's, and one they adopted stopped being it.
   *
   * Only a **subscribed** line writes them, because nothing else ever reads them:
   * a tombstone on a hand made line is a row that can only become misleading if
   * the line is later bound to a group.
   *
   * And putting a product back by hand **clears** its tombstone. It is the same
   * person answering the same question a second time, and the later answer is the
   * one that stands.
   */
  private async rewriteItemSet(
    manager: EntityManager,
    line: ListLine,
    next: readonly string[],
    adopt: ReadonlySet<string>
  ): Promise<void> {
    const items = manager.getRepository(ListLineItem);
    const removals = manager.getRepository(ListLineGroupRemoval);
    const before = await items.find({
      where: { lineId: line.id },
      order: { position: 'ASC', id: 'ASC' },
    });
    const sourceBefore = new Map(before.map((row) => [row.itemId, row.source]));
    const kept = new Set(next);

    await items.delete({ lineId: line.id });
    if (next.length > 0) {
      await items.insert(
        next.map((itemId, position) => ({
          lineId: line.id,
          itemId,
          position,
          source:
            !adopt.has(itemId) &&
            sourceBefore.get(itemId) === LineItemSource.GROUP
              ? LineItemSource.GROUP
              : LineItemSource.USER,
        }))
      );
    }

    if (line.productGroupId !== null) {
      const refused = before
        .filter(
          (row) => row.source === LineItemSource.GROUP && !kept.has(row.itemId)
        )
        .map((row) => ({ lineId: line.id, itemId: row.itemId }));
      if (refused.length > 0) {
        // `orIgnore`, because two phones dropping the same product at once would
        // otherwise turn a race nobody can see into a 500 for one of them. The
        // row says the same thing whichever of the two wrote it.
        await removals
          .createQueryBuilder()
          .insert()
          .values(refused)
          .orIgnore()
          .execute();
      }
    }
    if (next.length > 0) {
      await removals.delete({ lineId: line.id, itemId: In([...kept]) });
    }
  }

  /**
   * Announce a line, exactly as a read of it would answer.
   *
   * The settlement summary is a parameter with no default here, unlike on the
   * mapper, and that is deliberate: every event carries a **whole** line, and a
   * client reconciles the fields it is not itself writing straight off it. An
   * edit that announced the zero summary would take the bought indicator off a
   * settled line on every other phone in the household, for no reason other than
   * somebody having renamed it. A line that has just been created is the one case
   * where zero is the truth, and it says so at the call site.
   *
   * The claim is carried on exactly the same terms (plan 0052, section 4): it is
   * a whole line on the wire, so an edit that announced an unclaimed one would
   * clear the indicator on every phone in the household over a rename.
   */
  /**
   * Every basket that covers the line hears it too (plan 0139, section 3).
   *
   * Here rather than at each of the five call sites, so that a write that goes
   * through this helper cannot forget: it serves `add`, `addMany`, the plain
   * edit, {@link announce} and {@link applyApproval}, which means an approval
   * change is covered by construction.
   *
   * `announces` is how a caller takes the announcement over. Two do: a batch,
   * which announces once for the whole write rather than once per line, and a
   * merge, whose one event has to name both the absorbed line and the survivor.
   */
  private emit(
    event: RealtimeEvent,
    zoneId: string,
    line: ListLine,
    items: LineItemSet,
    settlements: LineSettlementSummary,
    claim: LineClaim,
    announces: Announcer = 'here'
  ): void {
    this.events.emit(
      event,
      zoneId,
      toLineView(line, items, settlements, claim),
      line.listId
    );
    if (announces === 'here') {
      void this.baskets.linesChanged(line.listId, [line.id]);
    } else if (announces === 'moved') {
      void this.baskets.linesMoved(line.listId, [line.id], true);
    }
  }

  /**
   * Add a line (plan 0007, section 2). `WRITE`.
   *
   * ## The server decides whether it is already approved (plan 0037, section 2)
   *
   * Three rules, in this order:
   *
   * 1. **The adder holds `DECIDE`.** The line is created `APPROVED`, attributed
   *    to them. They are the person the approval was going to be asked of, and
   *    adding the line is them giving it. Group staff hold `DECIDE` on every
   *    list, which is what fixes the defect this plan opens with: a client that
   *    drew the two decision buttons on a line the adder had just typed, because
   *    the server had told it the line was awaiting the adder's own approval.
   * 2. **Otherwise the list has `autoApproveLines` set.** `APPROVED` with a
   *    **null** approver: nobody decided, the list is configured not to ask, and
   *    a null approver is the honest record of that.
   * 3. **Otherwise `PENDING`,** as before.
   *
   * The adder's own permission and not just the list option, because rule 2 alone
   * would not fix rule 1's defect: a group that wants approval, and therefore
   * leaves the option off, still does not want its admins approving their own
   * lines in a second step. Rule 1 is not a shortcut around approval, it is
   * approval, performed by the only person it could have been asked of.
   *
   * None of the three says anything about whether the thing has been bought.
   * That was a second state machine on the line until plan 0047 dropped it, and
   * it is a settlement now: whether the group agreed to buy a thing and whether
   * somebody has been to the shop are different questions, and auto approving the
   * first answers nothing about the second.
   *
   * ## An add that is not a choice adds nothing to a wanted line (plan 0260)
   *
   * An add of a thing the list already asks for, from a caller that was not
   * asked, writes nothing: no row, no change record, no version and no event.
   * It answers `ALREADY_ON_LIST` with the lines it met. A line kept at zero
   * asks for nothing, so an add that lands on one raises it by the add's amount
   * and answers `RAISED` (R2). An add that meets nothing creates a line at its
   * amount, one step of its unit when it states none (A2), and answers
   * `CREATED`. The name is folded by {@link normalizeContent}, shared with the
   * generation run so the two agree, and it is conservative: "milk" and
   * "whole milk" stay two lines.
   *
   * **The name alone is not the thing.** Two products can carry one name and
   * differ in brand or in format, and those are two purchases. So a product add
   * meets a line when {@link lineIdentities} agrees: the same name and the same
   * product group, or the same product set. Failing that, it meets a line whose
   * product set holds every product of the add, a line of several products
   * included (R5, {@link findLinesHolding}).
   *
   * **A line that is not named is met by its products alone** (plan 0214). Its
   * name is a product's name in the adder's locale, so an add of the same set
   * with `named: false` lands on it in any language.
   *
   * Which line an add lands on is {@link findAddTarget}, and a raise is
   * {@link raiseForAdd}. The answer says which of the three happened, because
   * a caller reading it back to a person cannot tell from the line alone.
   *
   * ## A typed name that is on the list asks, and a choice adds (plan 0300)
   *
   * A free text add, with no product and no group, meets every line of its
   * name, of any unit and any category, with or without a product
   * ({@link matchesOfName}). With none it creates. With one or more:
   *
   * - `intoLineId` names one of them, and the add's amount goes onto it,
   *   wanted or not. So it does on a product add, which is refused with
   *   `line_unit_differs` when the amount it states no longer converts to the
   *   line's unit (the owner, 2026-12-23). A choice that adds nothing
   *   ({@link choiceAddsNothing}) writes nothing, and one of those is a wanted
   *   line whose quantity the caller may not edit.
   * - `newLine` makes a line with no product in the category it states, null
   *   for none, and is refused with `line_category_taken` when a line of the
   *   name with no product stores that one. With no `categoryId` field, which
   *   is what a client of before this plan sends, it makes a line with no
   *   category or meets the one there is, and never fails. It wins over
   *   `askIfAmbiguous`.
   * - A caller that can ask is refused with `line_add_needs_choice`, for one
   *   line too. The one exception is a single line that holds a product, which
   *   is met with no question.
   * - Any other caller lands on one line ({@link landingOf}), which is met when
   *   wanted and raised when kept.
   *
   * The category an add states goes on a line it creates and on no other.
   *
   * ## Two or more lines of a product are never guessed between
   *
   * A product add that meets two or more lines is refused with
   * `line_add_needs_choice` naming all of them when the caller set
   * `askIfAmbiguous`, and otherwise answers `ALREADY_ON_LIST` with all of them
   * and writes nothing (the owner, 2026-11-16). `newLine` is refused on an add
   * of a product or a group.
   *
   * ## A unit is never summed, and never a question (plan 0260 U2, R4)
   *
   * A product add meets a line of its own unit first: its identity line, or a
   * line that holds the product. When no line of its unit holds the product
   * and a line of another unit does, that line is a match when the amount
   * converts to its unit (plan 0299 E5), and is met or raised as any match is.
   * When nothing converts, the add is refused with
   * `line_unit_differs` before any write, whatever `newLine` says. A free text
   * add counts pieces (U1) and is never refused for a unit: it meets a line of
   * any unit by name, and a raise of a kept line of another unit is one step
   * of that line's own unit.
   */
  async add(req: AddLineRequest): Promise<AddLineResult> {
    const { list, permissions } = await this.listAccess.requireAccess(
      req.listId,
      req.userId,
      ListPermission.WRITE
    );
    const itemIds = this.validateItemIds(req.itemIds ?? []);
    // Asked before the transaction for the same reason, since an add that meets
    // a line never builds a row to refuse it on (backend plan 0297, target 5).
    this.validateReference(req.categoryId, 'categoryId');
    // Validated out here rather than inside {@link newLine}, because the raise
    // path needs the same number and never builds a row to put it on. The bound
    // is on what the request asked for; what a raise does to a line already near
    // the ceiling is {@link raiseForAdd}'s cap.
    //
    // What the quantity counts comes first (plan 0246, section 3.2), because
    // an add with no quantity starts at one step of its unit (plan 0260 A2).
    // Absent is `UNIT`.
    const unit = this.validateUnit(req.unit) ?? 'UNIT';
    const quantity = this.validateQuantity(
      req.quantity ?? defaultQuantityOf(unit)
    );
    const amount: AddAmount = {
      unit,
      quantity,
      stated: req.quantity !== undefined,
      itemIds,
      sizing: req.sizing,
    };
    const approval = {
      decides: permissions.has(ListPermission.DECIDE),
      autoApproves: list.autoApproveLines,
    };
    // The composer says which group the set came from, and the set is taken as
    // sent (plan 0070, section 9): reading the group again here would let the
    // line be created with different products than the suggestion the person
    // actually tapped said it would add.
    const productGroupId = req.productGroupId ?? null;
    const source =
      productGroupId === null ? LineItemSource.USER : LineItemSource.GROUP;

    // Every add opens a transaction now, and a free text one no longer gets the
    // single insert it used to (velista 0043, section 6). The lock is why: an add
    // reads the list to decide whether the name is already on it, and two phones
    // typing "milk" in the same second would otherwise both read no match and
    // both create (plan 0091, section 3.2). The row lock is on the **list**, so
    // it serializes adds to one list and nothing else.
    // Whoever is adding, as the change record names them (plan 0138, section 4).
    // A basket's add sets `via`, and then the actor is the participant who typed
    // it rather than the account the write was checked against.
    const actor = actorOf(req);
    // `intoLineId` answers the question on every add (the owner, 2026-11-16).
    // `newLine` is an answer for a typed name alone: a second line of one
    // product in one unit is what plan 0260 prevents.
    const freeText = itemIds.length === 0 && productGroupId === null;
    const choice = this.validateAddChoice(req, freeText);
    const outcome = await this.dataSource.transaction(
      async (manager): Promise<AddOutcome> => {
        await this.lockList(manager, req.listId);
        // A line is raised by the add's amount. On a line of another unit that
        // is the amount converted, or one step of the line's own unit for a
        // typed name or an add that states none (plan 0260 R4; plan 0299,
        // section 5.2).
        //
        // The raise takes the units bought above the ask into the ask (plan
        // 0276, section 1). An add learns that it raises only here, under the
        // lock, so the covering baskets are read through this transaction's
        // manager, which holds no second connection.
        const raise = async (
          line: ListLine,
          asEdit?: QuantityEditor
        ): Promise<AddOutcome> => {
          const raised = await this.raiseForAdd(
            manager,
            line,
            amountOnto(line, amount),
            { list: this.listRef(list), actor },
            await this.countersOf(manager, req.listId),
            asEdit
          );
          return {
            kind: 'RAISED',
            written: raised.written,
            ...(req.reportExtra === true
              ? {
                  extra: await this.reportOf(
                    manager,
                    raised.absorbed,
                    list.zoneId,
                    raised.from,
                    raised.written.line.quantity
                  ),
                }
              : {}),
          };
        };
        // Met lines are left as they were (A1): read for the answer, with no
        // save, no change record and no event. A line deleted since the read
        // that found it is left out. The line the add landed on is locked, so
        // it stands, and it is always one of the lines the answer names.
        const met = async (
          landed: ListLine,
          lines: readonly ListLine[] = [landed]
        ): Promise<AddOutcome> => {
          const views = await this.viewsOfMet(manager, lines);
          let line = views.find((view) => view.id === landed.id);
          if (line === undefined) {
            [line] = await this.viewsOfMet(manager, [landed]);
            views.splice(LINE_ADD_CHOICE_MAX - 1, 1, line);
          }
          return { kind: 'ALREADY_ON_LIST', line, views };
        };
        const create = async (): Promise<AddOutcome> => ({
          kind: 'CREATED',
          line: await this.createAddedLine(manager, {
            item: { ...req, quantity, unit },
            list,
            userId: req.userId,
            approval,
            productGroupId,
            itemIds,
            source,
            actor,
          }),
        });

        const matches = await this.matchesOfAdd(manager, {
          listId: req.listId,
          content: req.content,
          named: req.named,
          itemIds,
          productGroupId,
          amount,
          freeText,
          intoLineId: choice.intoLineId,
        });

        // The person chose a line (plan 0228, target 1.1): one of the add's
        // matches, a product add's included (the owner, 2026-11-16), whatever
        // category it stores. The amount goes onto it, wanted or not (plan
        // 0300, rule 4), and the add never falls back to a new line.
        //
        // A choice of a wanted line is a quantity edit (plan 0300, rule 5; the
        // owner, 2026-12-23). Where the quantity route refuses this caller, the
        // line is met and nothing is written.
        if (choice.intoLineId !== undefined) {
          const chosen = await this.lockChosenLine(
            manager,
            req.listId,
            choice.intoLineId
          );
          if (!matches.some((line) => line.id === chosen.id)) {
            throw new NotFoundException('Line not found');
          }
          // The question promised the amount converted. When it no longer
          // converts, the add is refused and never written as one step (the
          // owner, 2026-12-23). An add that stated none was promised a step.
          if (!freeText && amount.stated) {
            assertStillTakes(chosen, amount, null);
          }
          if (this.choiceAddsNothing(chosen, amount, permissions)) {
            return met(chosen);
          }
          return isWanted(chosen)
            ? raise(chosen, { list, permissions })
            : raise(chosen);
        }

        // The person asked for a new line (plan 0300, rules 6 to 8). One name
        // has one line with no product in a category. A client that states no
        // category at all is one of before that plan, and is never refused.
        if (choice.newLine) {
          const holder = await this.lockPlainLineStoring(
            manager,
            req.listId,
            matches,
            req.categoryId ?? null
          );
          if (holder === null) {
            return create();
          }
          if (req.categoryId !== undefined) {
            throw this.categoryTaken(req.content.trim(), holder);
          }
          return isWanted(holder) ? met(holder) : raise(holder);
        }

        // A caller that can ask is asked about a typed name that one line
        // holds (plan 0300, rule 2), and any add about two lines or more. One
        // line that holds a product is met with no question. A single line
        // deleted since the read is no match, and the add creates.
        const [only] = matches;
        if (
          choice.askIfAmbiguous &&
          (matches.length > 1 ||
            (freeText && only !== undefined && !holdsProduct(only)))
        ) {
          const asked =
            matches.length > 1
              ? matches
              : [
                  await this.lockCandidateLine(manager, req.listId, only.id),
                ].filter((line): line is ListLine => line !== null);
          if (asked.length === 0) {
            return create();
          }
          throw await this.needsChoice(
            manager,
            req.content.trim(),
            asked,
            { ...amount, freeText },
            permissions
          );
        }

        // Two or more lines of a product are never guessed between: they are
        // all named and nothing is written. Lines deleted since the read are
        // no matches, so one left over is one match.
        let standing: readonly ListLine[] = matches;
        if (!freeText && matches.length > 1) {
          const views = await this.viewsOfMet(manager, matches);
          if (views.length > 1) {
            return { kind: 'ALREADY_ON_LIST', line: views[0], views };
          }
          standing = matches.filter((line) => line.id === views[0]?.id);
        }
        // The one line the add lands on is met when it is wanted and raised
        // when it is kept (plan 0300, rule 9).
        const landed = await this.lockLanding<never>(
          manager,
          req.listId,
          standing,
          req.categoryId ?? null
        );
        if (landed === null) {
          return create();
        }
        if (!freeText) {
          assertStillTakes(landed, amount, null);
        }
        return isWanted(landed) ? met(landed, standing) : raise(landed);
      }
    );

    if (outcome.kind === 'ALREADY_ON_LIST') {
      // Nothing was written, so nothing is announced: no list event and no
      // basket nudge.
      return {
        line: outcome.line,
        merged: true,
        outcome: 'ALREADY_ON_LIST',
        alreadyOnList: outcome.views,
      };
    }
    if (outcome.kind === 'RAISED') {
      // A raise is an update of a line that was already on the screen, so it
      // announces itself as one. `line.added` would put a second row in front of
      // every client that is drawing the first.
      return {
        line: this.announce(list, outcome.written),
        merged: true,
        outcome: 'RAISED',
        alreadyOnList: [],
        ...(outcome.extra ? { extra: outcome.extra } : {}),
      };
    }

    // Everything on a subscribed line came from the group at this moment, and
    // nothing on a hand made one ever did, so the pair needs no read.
    const items: LineItemSet = {
      itemIds,
      groupItemIds: source === LineItemSource.GROUP ? [...itemIds] : [],
    };
    // **A line is born claimed** (plan 0136, section 7.1). A line cannot have
    // been bought in the same breath as being added, so the settlements really
    // are empty. The claim is not: under coverage a basket holds every covered
    // line, so a line added to a covered list is in somebody's basket the moment
    // it is typed, and announcing `NO_LINE_CLAIM` would take the indicator off a
    // line that is being shopped right now.
    const claim = await this.claims.claimOf(outcome.line.id);
    this.emit(
      RealtimeEvent.LineAdded,
      list.zoneId,
      outcome.line,
      items,
      NO_LINE_SETTLEMENTS,
      claim
    );
    return {
      line: toLineView(outcome.line, items, NO_LINE_SETTLEMENTS, claim),
      merged: false,
      outcome: 'CREATED',
      alreadyOnList: [],
    };
  }

  /**
   * The lines an add could land on (the owner, 2026-11-16): every match,
   * wanted and kept alike, once each and in list order. A product add
   * that meets only lines of another unit answers the ones its amount
   * converts to (plan 0299 E5), and is refused here with `line_unit_differs`
   * when there is none (plan 0260 U2).
   *
   * Read under the list lock the caller already holds. {@link add} asks it,
   * and so does {@link lineAtZeroWithin}, so the two cannot disagree on which
   * line a product already has (plan 0273).
   */
  private async matchesOfAdd(
    manager: EntityManager,
    add: {
      listId: string;
      content: string;
      named: boolean | undefined;
      itemIds: readonly string[];
      productGroupId: string | null;
      amount: AddAmount;
      freeText: boolean;
      /** The line the person chose, when the add answers the question. */
      intoLineId?: string;
    }
  ): Promise<ListLine[]> {
    if (add.freeText) {
      return this.matchesOfName(manager, add.listId, add.content);
    }
    // The flag the new line would carry, so an add that is not named meets
    // a line that is not named by its products alone (plan 0214, section 1).
    const identities = lineIdentities({
      content: add.content,
      named: namedOnAdd(add.named, add.itemIds.length > 0),
      itemSetHash: itemSetHash([...add.itemIds]),
      productGroupId: add.productGroupId,
    });
    const targets = await this.findAddTarget(manager, add.listId, identities);
    const linesUnder = (keys: readonly string[]): ListLine[] =>
      keys
        .map((key) => targets.get(key))
        .filter((line): line is ListLine => line !== undefined);

    // The identity line of the add's unit (plan 0246 M5) and every line
    // of its unit that holds every product of the add (R5). Only when
    // no line of its unit holds the product does a line of another unit
    // answer (plan 0260 U2; the owner, 2026-11-12: "only"): as a match when
    // the amount converts to its unit (plan 0299 E5), else as the refusal.
    const { unit } = add.amount;
    const held = await this.findLinesHolding(manager, add.listId, add.itemIds);
    const matches = inListOrder([
      ...linesUnder(identities.map((identity) => inUnit(identity, unit))),
      ...held.filter((line) => unitOf(line) === unit),
    ]);
    const others = [...linesUnder(identities), ...held];
    // The chosen line can lose its conversion while another line keeps one, or
    // now counts in the unit of the add. The refusal then names the unit, and
    // is not that of a line not found. Beside a line of the add's unit only a
    // stated amount is refused: an add that states none was promised a step.
    const chosen = others.find((line) => line.id === add.intoLineId);
    if (chosen !== undefined && (add.amount.stated || matches.length === 0)) {
      assertStillTakes(chosen, add.amount, null);
    }
    if (matches.length === 0) {
      const converting = others.filter(
        (line) => convertedOnto(line, add.amount) !== null
      );
      if (converting.length > 0) {
        return inListOrder(converting);
      }
      const refused = firstOnList(others);
      if (refused !== undefined) {
        throw lineUnitDiffers(refused, unit, null);
      }
    }
    return matches;
  }

  /**
   * The lines a free text add could land on (plan 0228; plan 0300), in list
   * order: every line of the name, of any unit (plan 0260 R4) and any category,
   * and every line that holds a product or a group under the name. A category
   * the add states leaves none of them out.
   *
   * The name is compared as {@link normalizeContent} folds it, against
   * `content` as the row holds it, whatever `named` says: for a line that is
   * not named that is the product's name in the adder's locale (plan 0228,
   * section 2). Every quantity counts, so a bought line at zero is a match
   * (D2). A `REJECTED` line is not, for the reason {@link findMergeTarget}
   * gives, and a deleted one is kept out by the repository read.
   *
   * Read under the list lock the add already holds, so no other add to this
   * list can change the answer before the add writes. A delete does not take
   * that lock, which is why a match that is written is read again by
   * {@link lockCandidateLine}.
   */
  private async matchesOfName(
    manager: EntityManager,
    listId: string,
    content: string
  ): Promise<ListLine[]> {
    return namedIn(await this.readLineRows(manager, listId), content);
  }

  /**
   * The line {@link landingOf} picks, whole and locked, or null when none of
   * the lines is left.
   *
   * The lines were read with no lock, and neither a delete nor an edit of a
   * category takes the list lock. So the pick is made again over what each lock
   * read, until it is a line this transaction holds. A line the batch planned
   * needs no lock.
   */
  private async lockLanding<P extends PlannedLine = never>(
    manager: EntityManager,
    listId: string,
    lines: readonly (ListLine | P)[],
    categoryId: string | null
  ): Promise<ListLine | P | null> {
    const left = [...lines];
    const locked = new Set<ListLine | P>();
    for (;;) {
      const pick = landingOf(left, categoryId);
      if (pick === undefined) {
        return null;
      }
      if (!('id' in pick) || locked.has(pick)) {
        return pick;
      }
      const at = left.indexOf(pick);
      const line = await this.lockCandidateLine(manager, listId, pick.id);
      if (line === null) {
        left.splice(at, 1);
      } else {
        left.splice(at, 1, line);
        locked.add(line);
      }
    }
  }

  /**
   * The first of these lines with no product that stores this category, null
   * for none, whole and locked, or null when there is none (plan 0300, rules 6
   * and 7). Asked again of the locked row, as {@link lockLanding} does.
   */
  private async lockPlainLineStoring(
    manager: EntityManager,
    listId: string,
    lines: readonly ListLine[],
    categoryId: string | null
  ): Promise<ListLine | null> {
    const stores = (line: ListLine): boolean =>
      !holdsProduct(line) && storesCategory(line, categoryId);
    for (const candidate of lines.filter(stores)) {
      const line = await this.lockCandidateLine(manager, listId, candidate.id);
      if (line !== null && stores(line)) {
        return line;
      }
    }
    return null;
  }

  /** The refusal of a second line of one name in one category (plan 0300). */
  private categoryTaken(
    content: string,
    holder: ListLine
  ): LineCategoryTakenException {
    const details: LineCategoryTakenDetails = {
      lineId: holder.id,
      categoryId: holder.categoryId ?? null,
    };
    return new LineCategoryTakenException(
      `"${content}" is already on the list in that category`,
      { details: { ...details }, messageArgs: { content } }
    );
  }

  /**
   * Write a line an add creates, its products and the record of it arriving,
   * in the caller's transaction (plan 0138). The position is the list's next,
   * and it joins the list now, at its top (backend plan 0296, target 2).
   *
   * {@link add} and {@link lineAtZeroWithin} both create through it, so a line
   * a buy made has the order and the change row of any added line (plan 0273).
   */
  private async createAddedLine(
    manager: EntityManager,
    created: {
      item: AddLinesItem;
      list: ShoppingList;
      userId: string;
      approval: { decides: boolean; autoApproves: boolean };
      productGroupId: string | null;
      itemIds: readonly string[];
      source: LineItemSource;
      actor: LineChangeActor;
    }
  ): Promise<ListLine> {
    const repo = manager.getRepository(ListLine);
    const position = (await this.maxPosition(repo, created.list.id)) + 1;
    const line = await repo.save(
      repo.create(
        this.newLine(
          created.item,
          created.list.id,
          created.userId,
          position,
          new Date(),
          created.approval,
          created.productGroupId
        )
      )
    );
    if (created.itemIds.length > 0) {
      await this.writeItemSet(
        manager,
        line.id,
        [...created.itemIds],
        created.source
      );
    }
    // Inside the add's own transaction, so a line and the record of it
    // arriving cannot exist apart.
    await this.changes.added(
      manager,
      this.listRef(created.list),
      line,
      created.actor
    );
    return line;
  }

  /**
   * What a basket buy for a list that does not ask for the product needs
   * from the list before its transaction opens (plan 0273).
   *
   * `WRITE` on the list, asked of the actor's own account as the list's add
   * asks it, and outside any transaction for the reason
   * {@link ListAccessService} reads draw their own connection. The quantity
   * is zero and is not a question: the line asks for nothing, and the buy is
   * a settlement beside it.
   */
  async prepareLineAtZero(req: LineAtZeroRequest): Promise<PreparedLineAtZero> {
    const { list, permissions } = await this.listAccess.requireAccess(
      req.listId,
      req.userId,
      ListPermission.WRITE
    );
    const [itemId] = this.validateItemIds([req.itemId]);
    if (itemId === undefined) {
      throw new ValidationException('itemId must name one product', {
        messageArgs: { field: 'itemId' },
      });
    }
    return {
      list,
      userId: req.userId,
      itemId,
      unit: this.validateUnit(req.unit) ?? 'UNIT',
      content: req.content?.trim() || null,
      sizing: req.sizing,
      catalogUnanswered: req.catalogUnanswered === true,
      approval: {
        decides: permissions.has(ListPermission.DECIDE),
        autoApproves: list.autoApproveLines,
      },
      actor: actorOf(req),
    };
  }

  /**
   * The line of the product on the list, or a new one at zero, inside the
   * caller's transaction and under the list lock (plan 0273).
   *
   * The list's own add asked as an add of the product at zero with `named:
   * false` would ask it: the same matches, so a list that holds the product
   * already, at zero or not, gets no second line. Where the add would meet
   * one line or ask between several, this takes the first on the list and
   * creates nothing; a line deleted since the read is no match. A line of
   * another unit alone is answered when a piece of the product converts to its
   * unit (plan 0299, section 5.2), and the caller then records the buy in the
   * line's unit. It refuses with `line_unit_differs` otherwise, as the add
   * does.
   *
   * With no match the line is created at zero through the add's own create,
   * so it gets the list's next position, joins the list now (it stays hidden
   * at zero until a person raises it; the owner, 2026-12-18) and an `ADDED`
   * change row. It is
   * announced by {@link announceLineAtZero} once the caller commits.
   */
  async lineAtZeroWithin(
    manager: EntityManager,
    prepared: PreparedLineAtZero
  ): Promise<{ line: ListLine; created: boolean }> {
    await this.lockList(manager, prepared.list.id);
    const matches = await this.matchesOfAdd(manager, {
      listId: prepared.list.id,
      content: prepared.content ?? '',
      named: false,
      itemIds: [prepared.itemId],
      productGroupId: null,
      // Which line the product already has is the same for every amount, so
      // any amount asks it.
      amount: {
        unit: prepared.unit,
        quantity: 1,
        stated: false,
        itemIds: [prepared.itemId],
        sizing: prepared.sizing,
      },
      freeText: false,
    });
    for (const match of matches) {
      const line = await this.lockCandidateLine(
        manager,
        prepared.list.id,
        match.id
      );
      if (line !== null) {
        return { line, created: false };
      }
    }
    if (prepared.content === null && prepared.catalogUnanswered) {
      // No name because catalog did not answer, which a moment later it may
      // (plan 0273, amended again on 2026-11-22). The transaction rolls back.
      throw new CatalogUnavailableException(
        'The catalog did not answer, so no line was made. Try again'
      );
    }
    if (prepared.content === null) {
      // The name of a line that is not named is the product's, which the
      // gateway reads from catalog, and never another list's text. A product
      // with no name in any language leaves nothing to call the line, and a
      // line with no name is not written.
      throw new BasketProductHasNoNameException(
        'This product has no name, so no line was made for it'
      );
    }
    const line = await this.createAddedLine(manager, {
      item: {
        content: prepared.content,
        quantity: 0,
        unit: prepared.unit,
        itemIds: [prepared.itemId],
        named: false,
      },
      list: prepared.list,
      userId: prepared.userId,
      approval: prepared.approval,
      productGroupId: null,
      itemIds: [prepared.itemId],
      source: LineItemSource.USER,
      actor: prepared.actor,
    });
    return { line, created: true };
  }

  /**
   * Announce a line {@link lineAtZeroWithin} created, after the caller's
   * transaction committed: the `line.added` every added line sends, born with
   * no settlements and with its claim, and the nudge to every basket that
   * covers the list (plan 0273).
   */
  async announceLineAtZero(
    prepared: PreparedLineAtZero,
    line: ListLine
  ): Promise<void> {
    const items: LineItemSet = { itemIds: [prepared.itemId], groupItemIds: [] };
    const claim = await this.claims.claimOf(line.id);
    this.emit(
      RealtimeEvent.LineAdded,
      prepared.list.zoneId,
      line,
      items,
      NO_LINE_SETTLEMENTS,
      claim
    );
  }

  /**
   * What each list holds of a typed name in a unit (plan 0280, target 2), read
   * with no lock and in list order.
   *
   * The list's own free text add of a name meets the line of the name with no
   * product **in any unit** (plan 0260 R4), and every line that holds a product
   * or a group under the name (plan 0228). Those are exactly the lines whose
   * name folds to this one, so this reads them all and sorts them:
   *
   * - A line with no product and no group that stores another category than the
   *   row is another thing of the name (plan 0298), and is passed over. A list
   *   that holds no other line of the name has none of the row's.
   * - A line with no product and no group in this unit that stores the row's
   *   category, none for a row with none, is the one the row can take.
   * - Any other line means the list has the name in another shape.
   *
   * A `REJECTED` line is no line, as for the add, and a deleted one is kept out
   * by the repository read.
   *
   * The basket read of a row's lists asks it outside any transaction, and the
   * buy asks it again under the list lock, so both answer by one rule.
   */
  async textLineFits(
    manager: EntityManager,
    listIds: readonly string[],
    content: string,
    unit: LineUnit,
    /** The category the row's lines store (plan 0298), or null. */
    categoryId: string | null
  ): Promise<Map<string, TextLineFit>> {
    const fits = new Map<string, TextLineFit>(
      listIds.map((listId) => [listId, { kind: 'NONE' }])
    );
    if (listIds.length === 0) {
      return fits;
    }
    const folded = normalizeContent(content);
    const rows = await manager.getRepository(ListLine).find({
      where: { listId: In([...listIds]) },
      select: {
        id: true,
        listId: true,
        content: true,
        quantity: true,
        unit: true,
        itemSetHash: true,
        productGroupId: true,
        categoryId: true,
        approvalStatus: true,
        joinedAt: true,
      },
      order: LIST_LINE_ORDER,
    });
    for (const row of rows) {
      if (
        row.approvalStatus === LineApprovalStatus.REJECTED ||
        normalizeContent(row.content) !== folded ||
        (!holdsProduct(row) && !storesCategory(row, categoryId)) ||
        fits.get(row.listId)?.kind === 'LINE'
      ) {
        continue;
      }
      fits.set(
        row.listId,
        !holdsProduct(row) && unitOf(row) === unit
          ? { kind: 'LINE', line: row }
          : { kind: 'OTHER' }
      );
    }
    return fits;
  }

  /**
   * What a basket buy of a row with no product needs from the list before its
   * transaction opens (plan 0280): `WRITE`, asked as
   * {@link prepareLineAtZero} asks it.
   */
  async prepareTextLineAtZero(
    req: TextLineAtZeroRequest
  ): Promise<PreparedTextLineAtZero> {
    const { list, permissions } = await this.listAccess.requireAccess(
      req.listId,
      req.userId,
      ListPermission.WRITE
    );
    return {
      list,
      userId: req.userId,
      content: req.content,
      unit: req.unit,
      categoryId: req.categoryId,
      approval: {
        decides: permissions.has(ListPermission.DECIDE),
        autoApproves: list.autoApproveLines,
      },
      actor: actorOf(req),
    };
  }

  /**
   * The list's line of a row with no product, or a new one at zero, inside the
   * caller's transaction and under the list lock (plan 0280, target 4).
   *
   * {@link textLineFits} again, now under the lock. A line with no product of
   * the name, the unit and the category is used as it is. A list that has the
   * name in another shape answers 409 `conflict`: it changed since the client
   * read it, and the client reads again. With no line of the row, also when the
   * list has the name under another category, the line is made through the
   * add's own create with the row's name and category (plan 0298) and nothing
   * else: quantity 0, the row's unit, no product, no group, `named` as the free
   * text add sets it and the approval the add gives this actor.
   */
  async textLineAtZeroWithin(
    manager: EntityManager,
    prepared: PreparedTextLineAtZero
  ): Promise<{ line: ListLine; created: boolean }> {
    await this.lockList(manager, prepared.list.id);
    const fit = (
      await this.textLineFits(
        manager,
        [prepared.list.id],
        prepared.content,
        prepared.unit,
        prepared.categoryId
      )
    ).get(prepared.list.id);
    if (fit?.kind === 'OTHER') {
      throw new ConflictException(
        'Somebody else changed this while you were looking at it'
      );
    }
    if (fit?.kind === 'LINE') {
      const line = await this.lockCandidateLine(
        manager,
        prepared.list.id,
        fit.line.id
      );
      if (line !== null && !storesCategory(line, prepared.categoryId)) {
        // Edited since the read above into another thing of the name.
        throw new ConflictException(
          'Somebody else changed this while you were looking at it'
        );
      }
      if (line !== null) {
        return { line, created: false };
      }
      // Deleted since the read above, which takes no list lock: the list
      // holds no line of the name now, and one is made.
    }
    const line = await this.createAddedLine(manager, {
      item: {
        content: prepared.content,
        quantity: 0,
        unit: prepared.unit,
        itemIds: [],
        categoryId: prepared.categoryId,
      },
      list: prepared.list,
      userId: prepared.userId,
      approval: prepared.approval,
      productGroupId: null,
      itemIds: [],
      source: LineItemSource.USER,
      actor: prepared.actor,
    });
    return { line, created: true };
  }

  /**
   * Announce a line {@link textLineAtZeroWithin} created, after the caller's
   * transaction committed: the `line.added` of any added line, with an empty
   * item set.
   */
  async announceTextLineAtZero(
    prepared: PreparedTextLineAtZero,
    line: ListLine
  ): Promise<void> {
    const claim = await this.claims.claimOf(line.id);
    this.emit(
      RealtimeEvent.LineAdded,
      prepared.list.zoneId,
      line,
      { itemIds: [], groupItemIds: [] },
      NO_LINE_SETTLEMENTS,
      claim
    );
  }

  /**
   * Add up to {@link LINE_BATCH_MAX_ITEMS} lines in one transaction (plan 0040,
   * section 6). `WRITE`.
   *
   * ## All or nothing, and not a per item result array
   *
   * The instinct is to report per item, so that nine good items are not refused
   * because of one bad one. Worked through, it guards against something that
   * cannot happen: access is a property of the list and the caller, the approval
   * rules are a property of their permissions and the list's `autoApproveLines`,
   * and the per item bounds have already produced a 400 for the whole request at
   * the gateway. What is left is a database failure, which is not per item
   * either, and a product item that meets only a line of another unit, which
   * refuses the whole batch with `details.index` naming it (plan 0260 R7). So
   * one transaction, and one result per item in request order.
   *
   * **It follows the single add per item, and never sums** (plan 0260 R6). An
   * item that meets one wanted line adds nothing and answers `ALREADY_ON_LIST`.
   * One that meets one kept line raises it. A typed item that meets two or more
   * lands on one of them by its category ({@link landingOf}; plan 0300, rule
   * 10), and a product item writes nothing and answers `ALREADY_ON_LIST` with
   * all of them, because a batch cannot ask which (the owner, 2026-11-16). A line
   * an earlier item of this batch created or raised is wanted by then, so a
   * later item that meets it adds nothing either: two items naming one thing
   * make one line at the first item's amount, and both slots of the answer
   * name it. Two items of one name
   * and different products are two things, as they are for a single add
   * ({@link lineIdentities}). A batch item has no `intoLineId`, no question and
   * no group.
   *
   * **The permission set is resolved once** and applies to every item, which is
   * right because it is one adder and one list, and it is most of the point:
   * fifty adds is otherwise fifty resolutions of one unchanging answer.
   */
  async addMany(req: AddLinesRequest): Promise<AddLineResult[]> {
    const items = req.items ?? [];
    if (items.length === 0) {
      throw new ValidationException('at least one line is required', {
        messageArgs: { field: 'items' },
      });
    }
    if (items.length > LINE_BATCH_MAX_ITEMS) {
      throw new ValidationException(
        `at most ${LINE_BATCH_MAX_ITEMS} lines can be added at once`,
        { messageArgs: { field: 'items' } }
      );
    }

    const { list, permissions } = await this.listAccess.requireAccess(
      req.listId,
      req.userId,
      ListPermission.WRITE
    );
    const approval = {
      decides: permissions.has(ListPermission.DECIDE),
      autoApproves: list.autoApproveLines,
    };

    // Validated before the transaction opens, so a bad reference in the tenth
    // item refuses the request rather than rolling back nine good writes. The
    // quantities go the same way, and for the same reason.
    const itemSets = items.map((item) =>
      this.validateItemIds(item.itemIds ?? [])
    );
    for (const item of items) {
      this.validateReference(item.categoryId, 'categoryId');
    }
    // What each quantity counts (plan 0246, section 3.2). Absent is `UNIT`,
    // and an item with no quantity starts at one step of its unit (plan 0260
    // A2).
    const units = items.map((item) => this.validateUnit(item.unit) ?? 'UNIT');
    const quantities = items.map((item, index) =>
      this.validateQuantity(item.quantity ?? defaultQuantityOf(units[index]))
    );
    const amounts = items.map(
      (item, index): AddAmount => ({
        unit: units[index],
        quantity: quantities[index],
        stated: item.quantity !== undefined,
        itemIds: itemSets[index],
        sizing: item.sizing,
      })
    );
    // What each product item is, by the rule a single add follows. A batch item
    // names no group (`AddLinesItem` carries none). A typed item is met by its
    // name and its category, so its key is not asked for.
    const keys = items.map(
      (item, index) =>
        lineIdentities({
          content: item.content,
          named: namedOnAdd(item.named, itemSets[index].length > 0),
          itemSetHash: itemSetHash(itemSets[index]),
          productGroupId: null,
        })[0]
    );
    // Two items of one product in two units are refused in the plan loop
    // below, and only when both would create a line: an item that meets a
    // line of its own unit already on the list stands, as a single add of it
    // would (plan 0260 R7).
    const actor = actorOf(req);

    const written = await this.dataSource.transaction(async (manager) => {
      // The same lock a single add takes, for the same reason and once for the
      // whole batch (plan 0091, section 3.2).
      await this.lockList(manager, req.listId);
      const repo = manager.getRepository(ListLine);
      const targets = await this.findAddTarget(
        manager,
        req.listId,
        keys.filter((_, index) => itemSets[index].length > 0)
      );
      // The lines of the list, read once for every typed item, and the ones
      // that hold a product, read once for every product item (R5).
      let lineRows: ListLine[] | undefined;
      const readLineRows = async () =>
        (lineRows ??= await this.readLineRows(manager, req.listId));
      let productLines: ProductLines | undefined;
      const readProductLines = async () =>
        (productLines ??= await this.readProductLines(manager, req.listId));

      // Planned before anything is written, because a line this batch creates
      // or raises is met by a later item of the same batch, which then adds
      // nothing (R6).
      const creations: { index: number }[] = [];
      const raises = new Map<string, { line: ListLine; delta: number }>();
      const slots: BatchSlot[] = [];
      // A whole, locked line: one this batch raises already is met, a wanted
      // one is met, and a kept one is raised by the item's amount.
      const meet = async (
        line: ListLine,
        index: number
      ): Promise<BatchSlot> => {
        if (raises.has(line.id)) {
          return { met: [{ raised: line.id }] };
        }
        if (itemSets[index].length > 0) {
          assertStillTakes(line, amounts[index], index);
        }
        if (isWanted(line)) {
          const views = await this.viewsOfMet(manager, [line]);
          return { met: views.map((view) => ({ view })) };
        }
        raises.set(line.id, {
          line,
          delta: amountOnto(line, amounts[index]),
        });
        return { raised: line.id };
      };
      // Every line an item met, as the answer names them: lines already on the
      // list, in list order, and the creations this batch planned that the item
      // meets, which come before them, because a created line joins the top of
      // the list (backend plan 0296, target 2).
      //
      // A line this batch raised or creates is always named, because it is the
      // one the caller just made; the lines already on the list fill what the
      // cap leaves. A line deleted since the read is no match.
      const metOf = async (
        lines: readonly ListLine[],
        planned: readonly number[]
      ): Promise<BatchMet[]> => {
        const ownCount =
          lines.filter((line) => raises.has(line.id)).length + planned.length;
        const room = Math.max(LINE_ADD_CHOICE_MAX - ownCount, 0);
        const met: BatchMet[] = planned.map((created) => ({ created }));
        let viewed = 0;
        for (const line of lines) {
          if (raises.has(line.id)) {
            met.push({ raised: line.id });
          } else if (viewed < room) {
            const [view] = await this.viewsOfMet(manager, [line]);
            if (view !== undefined) {
              met.push({ view });
              viewed += 1;
            }
          }
        }
        return met.slice(0, LINE_ADD_CHOICE_MAX);
      };
      // What a product item did (the owner, 2026-11-16). No match is null, and
      // the item creates. One is met, or raised when it is a kept line this
      // batch has not raised. Two or more are answered with all of them and
      // nothing is written for the item: a batch cannot ask.
      const resolve = async (
        lines: readonly ListLine[],
        index: number,
        planned: readonly number[]
      ): Promise<BatchSlot | null> => {
        if (lines.length + planned.length === 1) {
          if (planned.length === 1) {
            return { met: [{ created: planned[0] }] };
          }
          if (raises.has(lines[0].id)) {
            return { met: [{ raised: lines[0].id }] };
          }
          const line = await this.lockCandidateLine(
            manager,
            req.listId,
            lines[0].id
          );
          return line === null ? null : meet(line, index);
        }
        const met = await metOf(lines, planned);
        // The others deleted since the read leave one match.
        const [only] = met;
        if (met.length === 1 && 'view' in only) {
          const line = await this.lockCandidateLine(
            manager,
            req.listId,
            only.view.id
          );
          return line === null ? null : meet(line, index);
        }
        return met.length > 0 ? { met } : null;
      };
      // What a typed item did (plan 0300, rule 10): it lands on one line of its
      // name, those this batch creates included, and creates only when there is
      // none. It never writes its category on a line that is there.
      const land = async (index: number): Promise<BatchSlot | null> => {
        const folded = normalizeContent(items[index].content);
        const lines = namedIn(await readLineRows(), items[index].content);
        const planned = creations.flatMap(
          (creation, created): PlannedLine[] => {
            const item = items[creation.index];
            return normalizeContent(item.content) === folded
              ? [
                  {
                    created,
                    categoryId: item.categoryId ?? null,
                    itemSetHash: itemSetHash(itemSets[creation.index]),
                    productGroupId: null,
                  },
                ]
              : [];
          }
        );
        const landed = await this.lockLanding<PlannedLine>(
          manager,
          req.listId,
          // A line this batch raised joined the top of the list, as one it
          // creates does, so it comes before the lines that were there.
          [
            ...lines.filter((line) => raises.has(line.id)),
            ...planned,
            ...lines.filter((line) => !raises.has(line.id)),
          ],
          items[index].categoryId ?? null
        );
        if (landed === null) {
          return null;
        }
        if ('id' in landed && !raises.has(landed.id) && !isWanted(landed)) {
          return meet(landed, index);
        }
        const met = await metOf(
          lines,
          planned.map((line) => line.created)
        );
        const isLanded = (entry: BatchMet): boolean =>
          'id' in landed
            ? 'view' in entry
              ? entry.view.id === landed.id
              : 'raised' in entry && entry.raised === landed.id
            : 'created' in entry && entry.created === landed.created;
        let at = met.findIndex(isLanded);
        if (at < 0) {
          // Below the lines the cap leaves room for. It is the line the answer
          // is about, so it takes the last place.
          const [own] = await metOf(
            'id' in landed ? [landed] : [],
            'id' in landed ? [] : [landed.created]
          );
          at = Math.min(met.length, LINE_ADD_CHOICE_MAX - 1);
          met.splice(at, 1, own);
        }
        return { met, landed: met[at] };
      };
      // The creations this batch planned that a single add of this item
      // would meet once they were saved: a product line of the item's unit
      // that holds every product of a product item (R5). With `converting`, a
      // product line of another unit the item's amount converts to (plan 0299
      // E5); a planned line states no estimate, so catalog alone converts. Any
      // other planned line of another unit is left alone here, because it has
      // no row the refusal could name: {@link clashOf} refuses an item that
      // would create beside it.
      const plannedFor = (index: number, converting = false): number[] =>
        creations.flatMap((creation, planned) => {
          const set = itemSets[creation.index];
          const unit = units[creation.index];
          const takes = converting
            ? unit !== units[index] &&
              convertedOnto(
                { unit, pieceEstimate: null, pieceEstimateUnit: null },
                amounts[index]
              ) !== null
            : unit === units[index];
          return set.length > 0 &&
            itemSets[index].every((id) => set.includes(id)) &&
            takes
            ? [planned]
            : [];
        });
      // The first creation this batch planned in another unit that holds
      // every product of a product item: a single add of the item after it
      // would be refused for its unit (plan 0260 U2), and that line has no id
      // yet, so the two items cannot both stand (R7).
      const clashOf = (index: number) =>
        creations.find(
          (creation) =>
            itemSets[creation.index].length > 0 &&
            units[creation.index] !== units[index] &&
            itemSets[index].every((id) => itemSets[creation.index].includes(id))
        );

      for (const [index, key] of keys.entries()) {
        const unit = units[index];
        const product = itemSets[index].length > 0;
        let slot: BatchSlot | null = null;
        if (!product) {
          slot = await land(index);
        } else {
          // The identity line of the item's unit (plan 0246 M5) and every
          // line of its unit that holds every product (R5), those already on
          // the list and those this batch creates. Only when no line of its
          // unit holds the product does a line of another unit answer. One the
          // amount converts to is a match (plan 0299 E5). Any other already on
          // the list refuses the batch with `line_unit_differs` (R7; the
          // owner, 2026-11-12), and one this batch creates with the 400 on
          // `items`.
          const target = targets.get(inUnit(key, unit));
          const held = holdingIn(await readProductLines(), itemSets[index]);
          slot = await resolve(
            inListOrder([
              ...(target === undefined ? [] : [target]),
              ...held.filter((line) => unitOf(line) === unit),
            ]),
            index,
            plannedFor(index)
          );
          const others = held.filter((line) => unitOf(line) !== unit);
          const converts = (line: ListLine): boolean =>
            convertedOnto(line, amounts[index]) !== null;
          if (slot === null) {
            slot = await resolve(
              inListOrder(others.filter(converts)),
              index,
              plannedFor(index, true)
            );
          }
          if (slot === null) {
            const refused = firstOnList([
              targets.get(key),
              ...others.filter((line) => !converts(line)),
            ]);
            if (refused !== undefined) {
              throw lineUnitDiffers(refused, unit, index);
            }
            const clash = clashOf(index);
            if (clash !== undefined) {
              throw new ValidationException(
                `items ${clash.index} and ${index} name one product in two units`,
                { messageArgs: { field: 'items' } }
              );
            }
          }
        }
        if (slot === null) {
          slot = { created: creations.length };
          creations.push({ index });
        }
        slots.push(slot);
      }

      // One MAX(position) for the whole batch, then an increment per created
      // line, so the lines land in the order they were given (section 6.2).
      // `position` is frozen for old bundles (backend plan 0296, target 9).
      let position = await this.maxPosition(repo, req.listId);
      // One clock for the batch, and a millisecond less per line given later,
      // so the first given line is the top of the list and the batch reads in
      // the order it was given (backend plan 0296, target 2).
      const now = new Date();
      const created: ListLine[] = [];
      for (const [createdIndex, creation] of creations.entries()) {
        position += 1;
        const line = await repo.save(
          repo.create(
            this.newLine(
              // The **first** item that named this thing supplies the content,
              // the products and the amount; a later one adds nothing (R6).
              {
                ...items[creation.index],
                quantity: quantities[creation.index],
                unit: units[creation.index],
              },
              req.listId,
              req.userId,
              position,
              batchJoinedAt(now, createdIndex, creations.length),
              approval,
              null
            )
          )
        );
        // Always `USER` here: a batch is a paste, an import or the assistant,
        // and none of those is somebody picking a group in the composer (plan
        // 0070, section 9). `AddLinesItem` carries no group for that reason.
        await this.writeItemSet(
          manager,
          line.id,
          itemSets[creation.index],
          LineItemSource.USER
        );
        // One change per written line, which is the same rule a single add
        // follows: a batch is fifty adds in one transaction, so it is fifty
        // changes sharing one `createdAt`.
        await this.changes.added(manager, this.listRef(list), line, actor);
        created.push(line);
      }

      // Every raise takes the units bought above the ask into the ask (plan
      // 0276, section 1), and a batch reports nothing. The covering baskets
      // are read once, through this transaction's manager, and only when the
      // batch raises a line.
      const raised = new Map<string, WrittenLine>();
      const counters =
        raises.size > 0 ? await this.countersOf(manager, req.listId) : [];
      for (const [lineId, raise] of raises) {
        raised.set(
          lineId,
          (
            await this.raiseForAdd(
              manager,
              raise.line,
              raise.delta,
              { list: this.listRef(list), actor },
              counters
            )
          ).written
        );
      }
      return { creations, created, slots, raised };
    });

    // N events after the commit, and deliberately not one batch event: a new
    // event type is a type every client has to learn, and velista, the realtime
    // service and the list rooms all already handle these two correctly, so a
    // client that has never heard of this plan gets a correct list. The burst is
    // exactly the fan out the N separate requests it replaces would have
    // produced anyway. A created line announces `line.added` and a raised one
    // `line.updated`, which is what each of them is. A line only met was not
    // written and announces nothing.
    const views = new Map<string, LineView>();
    for (const [index, row] of written.created.entries()) {
      const items = {
        itemIds: itemSets[written.creations[index].index],
        groupItemIds: [],
      };
      this.emit(
        RealtimeEvent.LineAdded,
        list.zoneId,
        row,
        items,
        NO_LINE_SETTLEMENTS,
        NO_LINE_CLAIM,
        'caller'
      );
      views.set(
        row.id,
        toLineView(row, items, NO_LINE_SETTLEMENTS, NO_LINE_CLAIM)
      );
    }
    for (const [lineId, entry] of written.raised) {
      views.set(lineId, this.announce(list, entry, 'caller'));
    }
    // One basket announcement for the whole batch, naming every line it wrote
    // (plan 0139, section 3). The list rooms take the burst above, because each
    // of those events carries a whole line and a client applies them one by one.
    // A basket reads again whatever it is told, so N nudges would be N reads of
    // the same basket for one write. A batch that wrote nothing tells nobody.
    if (views.size > 0) {
      void this.baskets.linesChanged(list.id, [...views.keys()]);
    }

    // One result per item, in request order. An item that met a line this
    // batch wrote answers with that line, as `ALREADY_ON_LIST`.
    const viewOf = (ref: BatchMet): LineView =>
      'view' in ref
        ? ref.view
        : 'raised' in ref
          ? (views.get(ref.raised) as LineView)
          : (views.get(written.created[ref.created].id) as LineView);
    return written.slots.map((slot): AddLineResult => {
      if ('met' in slot) {
        const met = slot.met.map(viewOf);
        return {
          line: slot.landed === undefined ? met[0] : viewOf(slot.landed),
          merged: true,
          outcome: 'ALREADY_ON_LIST',
          alreadyOnList: met,
        };
      }
      const raised = 'raised' in slot;
      return {
        line: viewOf(slot),
        merged: raised,
        outcome: raised ? 'RAISED' : 'CREATED',
        alreadyOnList: [],
      };
    });
  }

  /**
   * The row a new line starts as, with plan 0037 section 2's three approval rules
   * applied to it.
   *
   * Shared by {@link add} and {@link addMany} so a batch cannot answer the
   * approval question differently from a single add. The two flags are resolved
   * once per request by the caller, because they are properties of the adder and
   * of the list rather than of the item.
   *
   * It also decides the flag of plan 0207 for both: `named: false` is kept only
   * on a line that holds a product. A batch item that folds into a line this
   * batch creates contributes its quantity alone, so the flag of the created
   * line is the flag of the first item that named it.
   */
  private newLine(
    item: AddLinesItem,
    listId: string,
    userId: string,
    position: number,
    joinedAt: Date,
    approval: { decides: boolean; autoApproves: boolean },
    productGroupId: string | null
  ): DeepPartial<ListLine> {
    return {
      listId,
      productGroupId,
      content: item.content,
      named: namedOnAdd(item.named, (item.itemIds ?? []).length > 0),
      // On any line, also one with products (backend plan 0297, target 6). An
      // add that meets a line never gets here, so it changes no category.
      categoryId: this.validateReference(item.categoryId, 'categoryId') ?? null,
      quantity: this.validateQuantity(
        item.quantity ??
          defaultQuantityOf(this.validateUnit(item.unit) ?? 'UNIT')
      ),
      unit: this.validateUnit(item.unit) ?? 'UNIT',
      // The digest is a property of the set alone, so it can be stamped on the
      // row before the join rows exist (plan 0048, section 1.1).
      itemSetHash: itemSetHash(this.validateItemIds(item.itemIds ?? [])),
      position,
      joinedAt,
      approvalStatus:
        approval.decides || approval.autoApproves
          ? LineApprovalStatus.APPROVED
          : LineApprovalStatus.PENDING,
      createdByUserId: userId,
      approvedByUserId: approval.decides ? userId : null,
      version: 1,
    };
  }

  /**
   * Hold the list's own row for the rest of the transaction (plan 0091, section
   * 3.2), which is what serializes adds to one list.
   *
   * An add reads the list to decide whether the name is already on it, so two
   * adds of "milk" that overlap would both read no match and both create. A
   * unique index on the normalized name would be the stronger answer and cannot
   * be written: the fold is `String.prototype.normalize` and locale case folding,
   * neither of which Postgres can promise to compute identically or to keep
   * computing identically across upgrades, and an index expression has to be
   * immutable. One lock on one row per add costs nothing at a household's scale.
   *
   * The list was already read by `requireAccess` before the transaction opened,
   * so a miss here means it was deleted in between rather than never existed.
   */
  private async lockList(
    manager: EntityManager,
    listId: string
  ): Promise<ShoppingList> {
    const list = await manager.getRepository(ShoppingList).findOne({
      where: { id: listId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!list) {
      throw new NotFoundException('List not found');
    }
    return list;
  }

  /**
   * One line, read under `pessimistic_write` in the caller's transaction (plan
   * 0209, section 2.1). A miss means it was deleted after the read outside.
   */
  private async lockLine(
    manager: EntityManager,
    lineId: string
  ): Promise<ListLine> {
    const line = await manager.getRepository(ListLine).findOne({
      where: { id: lineId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!line) {
      throw new NotFoundException('Line not found');
    }
    return line;
  }

  /**
   * The answer an add carries to the question of plan 0228, as core reads it.
   *
   * Only a JSON `true` turns a flag on, as the gateway's DTO already insists,
   * so a message that names a flag by any other value asks for nothing.
   * `intoLineId` beside `newLine: true` is two answers to one question and is
   * refused on every add, a product add included: the request is malformed
   * whatever it carries. So is an `intoLineId` that is not a uuid, which
   * {@link validateReference} refuses before it reaches a `uuid` column.
   * `newLine: true` on an add of a product or a group is refused under
   * `newLine` (the owner, 2026-11-16): a second line of one product in one
   * unit is what plan 0260 prevents.
   */
  private validateAddChoice(
    req: AddLineRequest,
    freeText: boolean
  ): {
    askIfAmbiguous: boolean;
    intoLineId: string | undefined;
    newLine: boolean;
  } {
    const newLine = req.newLine === true;
    const intoLineId =
      this.validateReference(req.intoLineId, 'intoLineId') ?? undefined;
    if (intoLineId !== undefined && newLine) {
      throw new ValidationException(
        'intoLineId cannot be sent beside newLine true',
        { messageArgs: { field: 'intoLineId' } }
      );
    }
    if (newLine && !freeText) {
      throw new ValidationException(
        'newLine true is an answer for a typed name alone',
        { messageArgs: { field: 'newLine' } }
      );
    }
    return { askIfAmbiguous: req.askIfAmbiguous === true, intoLineId, newLine };
  }

  /**
   * The line a person chose for an add, locked (plan 0228, target 4).
   *
   * A line of the same list that is not `REJECTED`, and nothing else: an id of
   * another list, a deleted line and a rejected line are all the one line not
   * found refusal, so the route says nothing about lines the list does not
   * hold. That it is one of the lines the add meets is the caller's to check:
   * {@link add} refuses any other line the same way. A value that is not a uuid
   * never gets here ({@link validateAddChoice}).
   */
  private async lockChosenLine(
    manager: EntityManager,
    listId: string,
    lineId: string
  ): Promise<ListLine> {
    const line = await manager.getRepository(ListLine).findOne({
      where: { id: lineId, listId },
      lock: { mode: 'pessimistic_write' },
    });
    if (
      !line ||
      line.listId !== listId ||
      line.approvalStatus === LineApprovalStatus.REJECTED
    ) {
      throw new NotFoundException('Line not found');
    }
    return line;
  }

  /**
   * The one candidate of a typed name, read again whole and locked (plan 0228,
   * target 1.4), or null when it is gone.
   *
   * {@link matchesOfName} reads with no lock, and a delete does not
   * take the list lock, so the line can be deleted between that read and this
   * one. A miss is then no candidate and the add creates, as
   * {@link findFirstLines} does on the same miss: the person asked for a
   * plain add and gets one, never a line not found refusal. The list is in the
   * filter so the row read is one of this list.
   */
  private async lockCandidateLine(
    manager: EntityManager,
    listId: string,
    lineId: string
  ): Promise<ListLine | null> {
    const line = await manager.getRepository(ListLine).findOne({
      where: { id: lineId, listId },
      lock: { mode: 'pessimistic_write' },
    });
    if (
      !line ||
      line.listId !== listId ||
      line.approvalStatus === LineApprovalStatus.REJECTED
    ) {
      return null;
    }
    return line;
  }

  /**
   * The lines of a list that hold every one of these products (plan 0260 R5),
   * in list order: the same set, or a set of several products that
   * includes them (velista 0183). Read after the identity target of the add's
   * unit, and before an identity target of another unit refuses the add: a
   * line of the add's unit that holds the product takes it (the owner,
   * 2026-11-12).
   */
  private async findLinesHolding(
    manager: EntityManager,
    listId: string,
    itemIds: readonly string[]
  ): Promise<ListLine[]> {
    if (itemIds.length === 0) {
      return [];
    }
    return holdingIn(await this.readProductLines(manager, listId), itemIds);
  }

  /**
   * The lines of a list that hold a product or a group, as
   * {@link readLineRows} reads them.
   */
  private async readProductLineRows(
    manager: EntityManager,
    listId: string
  ): Promise<ListLine[]> {
    return (await this.readLineRows(manager, listId)).filter(holdsProduct);
  }

  /**
   * The lines of a list, a few columns of each, with no lock and in list
   * order. `REJECTED` lines are left out.
   */
  private async readLineRows(
    manager: EntityManager,
    listId: string
  ): Promise<ListLine[]> {
    const rows = await manager.getRepository(ListLine).find({
      where: { listId },
      select: {
        id: true,
        listId: true,
        content: true,
        named: true,
        quantity: true,
        // What each line counts, so a question names the line's own unit and
        // an add can tell a line of its unit from one of another (plan 0260).
        unit: true,
        // What an amount said in another unit converts with (plan 0299).
        pieceEstimate: true,
        pieceEstimateUnit: true,
        itemSetHash: true,
        productGroupId: true,
        // What tells two lines of one name with no product apart (plan 0298).
        categoryId: true,
        approvalStatus: true,
        joinedAt: true,
      },
      order: LIST_LINE_ORDER,
    });
    return rows
      .filter(
        (row) =>
          row.listId === listId &&
          row.approvalStatus !== LineApprovalStatus.REJECTED
      )
      .sort((a, b) => (isAboveLine(a, b) ? -1 : 1));
  }

  /** The same rows, with the products each holds, in one more query. */
  private async readProductLines(
    manager: EntityManager,
    listId: string
  ): Promise<ProductLines> {
    const rows = await this.readProductLineRows(manager, listId);
    const ids = rows
      .filter((row) => row.itemSetHash !== null)
      .map((row) => row.id);
    const sets = new Map<string, Set<string>>();
    if (ids.length > 0) {
      const items = await manager.getRepository(ListLineItem).find({
        where: { lineId: In(ids) },
      });
      for (const item of items) {
        const set = sets.get(item.lineId) ?? new Set<string>();
        set.add(item.itemId);
        sets.set(item.lineId, set);
      }
    }
    return { rows, sets };
  }

  /**
   * The views of lines an add met and left as they were (plan 0260, section
   * 2), at most {@link LINE_ADD_CHOICE_MAX}, in the order given.
   *
   * Read the way {@link writeEdit} reads one, through the transaction's
   * manager, with no save, no change record and no event. Each line is read
   * again whole, because the reads that find candidates ask for a few columns.
   * A line deleted since is left out before the cap, so a deleted line never
   * takes the place of a later match, and one view comes back only when one
   * match is left.
   */
  private async viewsOfMet(
    manager: EntityManager,
    lines: readonly ListLine[]
  ): Promise<LineView[]> {
    const views: LineView[] = [];
    for (const met of lines) {
      if (views.length >= LINE_ADD_CHOICE_MAX) {
        break;
      }
      const line = await manager
        .getRepository(ListLine)
        .findOne({ where: { id: met.id, listId: met.listId } });
      if (!line || line.listId !== met.listId) {
        continue;
      }
      const items = await this.itemSetOf(line.id, manager);
      const settlements = await this.settlementsOf(line.id, manager);
      const claim = await this.claims.claimOf(line.id, manager);
      views.push(toLineView(line, items, settlements, claim));
    }
    return views;
  }

  /**
   * Whether choosing this line changes nothing (plan 0300, rules 4 and 5): it
   * is full, it is raised by 0 ({@link amountOnto}), or the line is wanted and
   * the quantity route refuses this caller on it. The question and the choice
   * both ask it, so a candidate says what its choice answers.
   *
   * A line at 0 asks for nothing, so raising it is the add that `WRITE` already
   * allows, whatever its approval.
   */
  private choiceAddsNothing(
    line: ListLine,
    add: AddAmount,
    permissions: ReadonlySet<ListPermission>
  ): boolean {
    return (
      isAtCap(line) ||
      amountOnto(line, add) === 0 ||
      (isWanted(line) &&
        this.editRefusal({ quantity: line.quantity }, line, permissions) !==
          null)
    );
  }

  /**
   * The refusal that asks which line an add means (plan 0228, section 3),
   * asked of a typed name that is on the list and of every add that meets two
   * or more lines, wanted and kept alike (plan 0300), and never of a unit.
   *
   * The first {@link LINE_ADD_CHOICE_MAX} matches, each with its products, its
   * own unit, its category and what choosing it does: it is raised by the add's
   * amount onto it, or stays as it is ({@link choiceAddsNothing}), also when it
   * is this caller who may not raise it. The line with no product and no
   * category is named also when it stands below the cap, because it is where an
   * add that nobody answers lands. The products are read in one
   * query. Nothing has been written when this is thrown, so the transaction
   * rolls back an add that changed nothing.
   *
   * A new line is an answer to every typed name (plan 0300, D12). Core cannot
   * know that every category is taken, because the categories are catalog's.
   */
  private async needsChoice(
    manager: EntityManager,
    content: string,
    candidates: readonly ListLine[],
    add: AddAmount & { freeText: boolean },
    permissions: ReadonlySet<ListPermission>
  ): Promise<LineAddNeedsChoiceException> {
    const shown = candidates.slice(0, LINE_ADD_CHOICE_MAX);
    const plain = candidates.find(
      (line) => !holdsProduct(line) && storesCategory(line, null)
    );
    if (plain !== undefined && !shown.includes(plain)) {
      shown.splice(-1, 1, plain);
    }
    const rows = await manager.getRepository(ListLineItem).find({
      where: { lineId: In(shown.map((line) => line.id)) },
      order: { position: 'ASC', id: 'ASC' },
    });
    const details: LineAddNeedsChoiceDetails = {
      lines: shown.map((line) => {
        const stays = this.choiceAddsNothing(line, add, permissions);
        return {
          lineId: line.id,
          content: line.content,
          named: line.named,
          quantity: line.quantity,
          unit: unitOf(line),
          itemIds: toLineItemSet(rows.filter((row) => row.lineId === line.id))
            .itemIds,
          productGroupId: line.productGroupId ?? null,
          categoryId: line.categoryId ?? null,
          approvalStatus: line.approvalStatus,
          outcome: stays ? 'ALREADY_ON_LIST' : 'RAISED',
          resultingQuantity: stays
            ? line.quantity
            : this.capQuantity(line.quantity + amountOnto(line, add)),
        };
      }),
      newLineOffered: add.freeText,
    };
    return new LineAddNeedsChoiceException(
      `${candidates.length} lines of this list match "${content}"`,
      { details: { ...details }, messageArgs: { content } }
    );
  }

  /**
   * The line a renamed line would merge into under its new name, locked (plan
   * 0091, sections 1 and 3.1), or undefined when the name is free.
   *
   * Only a line that {@link renameMeets} accepts is one, so a rename passes
   * over a line of the name that stores another category and lands on the first
   * one below it that is the same thing.
   *
   * ## The fold happens here rather than in the query
   *
   * There is no `WHERE` clause that means {@link normalizeContent}, for the
   * reason {@link lockList} gives, so the list's lines are read and folded in
   * application code. That is a read of one household list rather than of a
   * table, it asks for a few columns, and it happens under a lock that has
   * already made this add the only one running on this list.
   *
   * ## The first line on the list wins, and a rejected line is not a target
   *
   * A list can already hold two lines of one name, because plan 0091 section 5
   * migrates nothing: summing them would have to pick a survivor and take the
   * loser's settlements, comments and products with it. So the next add lands on
   * the one higher on the list, the one a person sees first (backend plan 0296
   * D3, the owner 2026-12-18), and the household deletes the other when it
   * notices.
   *
   * A `REJECTED` line is skipped, because a rejection is a decision the household
   * made. Asking for the same thing again is a new request that they get to
   * decide again, and merging into the rejected line would instead raise a
   * quantity on a line the list will never buy.
   *
   * A **deleted** line is skipped too, and by TypeORM rather than by a branch
   * here: the read below is a repository read, so plan 0132's `deletedAt` keeps
   * it out. So adding "Milk" to a list whose Milk was deleted creates a new line,
   * with a new id and no history. That is intended. The old purchases stay
   * reachable by product through `GET /v1/items/:id/settlements`, and a merge
   * into a tombstone would put a household's deleted line back on their list.
   */
  private async findMergeTarget(
    manager: EntityManager,
    listId: string,
    content: string,
    renamed: RenameSide
  ): Promise<ListLine | undefined> {
    const key = normalizeContent(content);
    for (;;) {
      const found = (
        await this.findFirstLines(manager, listId, [key], (candidate) =>
          renameMeets(renamed, candidate)
            ? [normalizeContent(candidate.content)]
            : []
        )
      ).get(key);
      // Asked again of the locked row: an edit of a category takes the lock of
      // the line and not of the list, so the match can store another one by
      // now. The row is locked, so the next read passes over it.
      if (!found || renameMeets(renamed, found)) {
        return found;
      }
    }
  }

  /**
   * The line each of these identities would land an add on, locked and ready to
   * be raised.
   *
   * {@link findMergeTarget}'s rules about which line wins, asked of
   * {@link lineIdentities} rather than of the name: an add meets a line only
   * when the two name the same thing **and** mean the same products by it. A
   * rename compares no products, because it asks a person before it merges (plan
   * 0112), and an add asks nobody. What a rename does compare beside the name is
   * the category of two lines with no product ({@link renameMeets}).
   *
   * ## The first line in each unit as well (plan 0246 M5)
   *
   * Each identity is answered twice: the first line on the list under it
   * whatever its unit, and under {@link inUnit} the first line under it in each
   * unit. An add raises only a line of its own unit, so it asks the second key
   * first. Asking the first alone would answer a line of another unit forever,
   * beside a line of the add's unit.
   */
  private async findAddTarget(
    manager: EntityManager,
    listId: string,
    identities: readonly string[]
  ): Promise<Map<string, ListLine>> {
    return this.findFirstLines(
      manager,
      listId,
      [
        ...identities,
        ...identities.flatMap((identity) =>
          LINE_UNITS.map((unit) => inUnit(identity, unit))
        ),
      ],
      (candidate) => {
        const own = lineIdentities(candidate);
        return [
          ...own,
          ...own.map((identity) => inUnit(identity, candidate.unit ?? 'UNIT')),
        ];
      }
    );
  }

  /**
   * The first line of a list under each wanted key, whole and locked.
   *
   * The read both finders share. `keysOf` is what tells them apart: the folded
   * name for a rename, the identities for an add.
   */
  private async findFirstLines(
    manager: EntityManager,
    listId: string,
    keys: readonly string[],
    keysOf: (
      candidate: Pick<
        ListLine,
        | 'content'
        | 'named'
        | 'itemSetHash'
        | 'productGroupId'
        | 'unit'
        | 'categoryId'
      >
    ) => readonly string[]
  ): Promise<Map<string, ListLine>> {
    const wanted = new Set(keys);
    const targets = new Map<string, ListLine>();
    if (wanted.size === 0) {
      return targets;
    }

    const repo = manager.getRepository(ListLine);
    const candidates = await repo.find({
      where: { listId },
      select: {
        id: true,
        content: true,
        // Half of what an add compares since plan 0214: a line that is not
        // named is met by its products, whatever its name.
        named: true,
        itemSetHash: true,
        productGroupId: true,
        // What a rename compares between two lines with no product.
        categoryId: true,
        // What an add asks first: a line of its own unit (plan 0246 M5).
        unit: true,
        approvalStatus: true,
        joinedAt: true,
      },
      order: LIST_LINE_ORDER,
    });

    const ids = new Map<string, string>();
    for (const candidate of candidates) {
      if (candidate.approvalStatus === LineApprovalStatus.REJECTED) {
        continue;
      }
      for (const key of keysOf(candidate)) {
        if (wanted.has(key) && !ids.has(key)) {
          ids.set(key, candidate.id);
        }
      }
    }

    // Read again, whole and locked. The rows above were a few columns of a row
    // this transaction is about to write, and a raise needs the entity itself.
    // Once per row, so two keys of one line answer the same entity.
    const locked = new Map<string, ListLine | null>();
    for (const [key, id] of ids) {
      if (!locked.has(id)) {
        locked.set(
          id,
          await repo.findOne({
            where: { id },
            lock: { mode: 'pessimistic_write' },
          })
        );
      }
      const line = locked.get(id);
      if (line) {
        targets.set(key, line);
      }
    }
    return targets;
  }

  /**
   * Raise a line by what an add asked for (plan 0091, section 3).
   *
   * ## On a line at zero it is not an edit
   *
   * {@link authorizeEdit} is not asked, because the caller already holds `WRITE`
   * on the list and that is what an add needs. For an add that lands on a line
   * at zero, the edit check would refuse a plain writer adding "milk" to a list
   * whose Milk line is approved, for a reason no screen could explain: they did
   * not ask to change a number, they asked for milk.
   *
   * {@link reopenAfterEdit} is not called either, so a pending line stays
   * pending and an approved one stays approved (plan 0047, section 7: a quantity
   * change never re-triggers approval). The household agreed to buy this thing;
   * somebody asking for more of it has not changed what they agreed to.
   *
   * ## On a wanted line somebody chose it is one
   *
   * They were shown its number and asked for more of it (plan 0300, rule 5; the
   * owner, 2026-12-23). {@link choiceAddsNothing} has asked what
   * {@link addQuantity} asks before the raise, and the caller passes itself as
   * `asEdit`, so the approval moves through {@link reopenAfterEdit} as it does
   * there.
   *
   * ## What it leaves alone
   *
   * The flag of plan 0207: an add that raises a line leaves `named` as that
   * line has it (section 1.3), whatever the request said about the name.
   *
   * The line's products and its group. An add only reaches here for a line
   * that already means what the request means ({@link lineIdentities}), so there
   * is nothing of the request's to write: a free text add met a free text line,
   * and an add of a product met the line holding that product. Nothing is put
   * in a household's list on the strength of a name (plan 0065, section 3).
   * A free text add can also reach a line that holds a product (plan 0228),
   * or one of another category than it states (plan 0300): the line of that
   * name it lands on, or the line the person chose. It carries no
   * product, so there is still nothing of the request's to write.
   *
   * ## The ceiling clamps rather than refuses
   *
   * A line already at {@link LINE_QUANTITY_MAX} stays there instead of the add
   * being refused whole. An add is a request for a thing, not a request to write
   * a number, so the failure a caller would get from {@link validateQuantity}
   * here would be about an arithmetic result they never named.
   *
   * ## A raise takes the extra into the ask (plan 0276)
   *
   * Once the line is written, every unit bought above the ask in the open
   * baskets that cover the list moves into the ask, under the lock the caller
   * took on the line. `counters` are those baskets, read by the caller.
   */
  private async raiseForAdd(
    manager: EntityManager,
    line: ListLine,
    added: number,
    record: { list: ListRef; actor: LineChangeActor },
    counters: readonly CountingBasket[],
    asEdit?: QuantityEditor
  ): Promise<RaisedLine> {
    // Before the raise, since the change says what the list asked for and what
    // it asks for now. A raise is an **edit** rather than an add (plan 0091 made
    // it one), so the record says `QUANTITY_CHANGED` and not `ADDED`: the line
    // was already on the list.
    const before = snapshotOf(line);
    line.quantity = this.capQuantity(line.quantity + added);
    // An add asks for the line: one that lands on a line at 0 or less joins
    // it to the top of the list again (backend plan 0296, target 3).
    markJoin(line, before.quantity, line.quantity, new Date());
    if (asEdit) {
      this.reopenAfterEdit(line, asEdit.list, asEdit.permissions);
    }
    line.version += 1;
    const written = await this.writeEdit(manager, line);
    await this.changes.edited(
      manager,
      record.list,
      line.id,
      before,
      snapshotOf(written.line),
      record.actor
    );
    const absorbed =
      written.line.quantity > before.quantity
        ? await this.absorbExtra(manager, written.line, counters)
        : NOTHING_ABSORBED;
    return { written, from: before.quantity, absorbed };
  }

  /** A quantity held under the ceiling, for the sums only a merge produces. */
  private capQuantity(quantity: number): number {
    return Math.min(quantity, LINE_QUANTITY_MAX);
  }

  /** The highest position on a list, or zero when it holds no lines. */
  private async maxPosition(
    repo: Repository<ListLine>,
    listId: string
  ): Promise<number> {
    const max = await repo
      .createQueryBuilder('l')
      .select('COALESCE(MAX(l.position), 0)', 'max')
      .where('l."listId" = :listId', { listId })
      .getRawOne<{ max: number }>();
    return Number(max?.max ?? 0);
  }

  /**
   * A quantity between one and {@link LINE_QUANTITY_MAX} (plan 0037, section 4.4;
   * plan 0040, section 3.5).
   *
   * The gateway DTO says both bounds, and core says them again rather than
   * trusting the caller: core's callers are NATS messages, the gateway is one of
   * them rather than a wall, and a bound that only one of two layers enforces is
   * a bound that a second client, a replayed message or a future service can walk
   * straight through. "None of it was there" is `NOT_AVAILABLE` on the whole
   * line, which is a control the same caller already has.
   *
   * The **ceiling** arrived with the delta and is the reason this comment now
   * says "bound" where it used to say "floor". It was survivable at one layer
   * while every write carried an absolute value the gateway had already checked;
   * {@link addQuantity} computes its value here, so here is the only place that
   * can check the result. The numbers themselves come from the contract, so the
   * DTOs and this method cannot state different ones.
   */
  /**
   * A {@link LineUnit}, or undefined when none was named (plan 0246, section
   * 3.2). Checked here for the reason {@link validateQuantity} gives: the
   * gateway is one caller of core, not a wall.
   */
  private validateUnit(unit: unknown): LineUnit | undefined {
    return validateLineUnit(unit);
  }

  private validateQuantity(quantity: number): number {
    if (!Number.isInteger(quantity) || quantity < LINE_QUANTITY_MIN) {
      throw new ValidationException(
        `quantity must be at least ${LINE_QUANTITY_MIN}`,
        { messageArgs: { field: 'quantity' } }
      );
    }
    if (quantity > LINE_QUANTITY_MAX) {
      throw new ValidationException(
        `quantity must be at most ${LINE_QUANTITY_MAX}`,
        { messageArgs: { field: 'quantity' } }
      );
    }
    return quantity;
  }

  /**
   * Edit a line (plan 0007, section 2; plan 0036, section 4.1; plan 0037,
   * section 4; plan 0076). Bumps version.
   *
   * ## Who may touch a line
   *
   * - **`MANAGE` may edit any field of any line**, whatever its approval, and the
   *   line keeps its approval afterwards. A list admin governs the list, and a
   *   governed thing needs somebody who can fix it: a line approved with a typo
   *   in it, an item the group agreed to that turns out to be the wrong one. A
   *   fix that un-approved the line would not be much of a fix, and `MANAGE` does
   *   not grant approval, so its holder could not undo it.
   * - **`DECIDE` reaches an approved line's quantity on its own**, and nothing
   *   else on its own: it is a separate permission from `WRITE` rather than a
   *   larger one, so a caller holding it alone edits no content anywhere, on an
   *   approved line or a pending one (plan 0076, section 4.1). Held **alongside**
   *   `WRITE` it lifts the quantity refusal below, and it exempts the edit from
   *   the reversion, which would otherwise be ceremony for somebody who can
   *   un-approve, edit and approve again.
   * - **`WRITE` may edit any line and every field but one**: an `APPROVED` line's
   *   quantity stays with `DECIDE` and `MANAGE` (plan 0076, section 3). Content
   *   and the product set are what the group agreed to; the quantity is how many
   *   the household wants right now, and it is what velista's quantity reel
   *   writes one request at a time while a thumb is still moving. Every other
   *   edit a writer makes to an approved line puts it back in front of whoever
   *   approves it, which is {@link reopenAfterEdit}.
   * - **`READ` reaches none of it**, which is worth saying because "can see
   *   everything" is easy to read as "can correct a small thing".
   *
   * A writer who may rewrite an approved line's content but may not add one unit
   * to it is odd read aloud and correct in practice, and it resolves itself: the
   * content edit returns the line to `PENDING`, and a `PENDING` line's quantity is
   * a writer's to change.
   *
   * ## An edit can move the line's approval (0036, section 4.2; 0076, section 2)
   *
   * A `REJECTED` line reopens on any edit, and an `APPROVED` one goes back to
   * `PENDING` unless the caller decides, manages, or the list auto approves. Both
   * transitions and the reasoning for each exemption are on
   * {@link reopenAfterEdit}.
   *
   * ## Lowering a quantity no longer leaves a remainder behind
   *
   * Plan 0037 made a reduction of an approved line write **two** rows: the line
   * at its new lower quantity, and a second `NOT_AVAILABLE` line holding the
   * shortfall, so that a shopper coming back with one tin of three did not
   * silently rewrite the list into having asked for one.
   *
   * That rule died with the trip status it was written in (plan 0047). A zone
   * line's quantity is now how many the household wants **right now**, and
   * lowering it is the primary gesture on the list page rather than a report from
   * a shop; the remainder row would be an ordinary approved line at the shortfall
   * quantity, which is to say a line the list would immediately count as wanted
   * again. What a shopper found is a `line_settlements` row now, written by
   * `SettlementService.settle`, which is the record plan 0037 was reaching for
   * and could not have without a table to put it in.
   *
   * ## A rename onto a name the list holds merges (plan 0112)
   *
   * Plan 0091 made an add land on the line already holding its name, and a
   * rename is the other way a second line of one name could appear. A rename
   * collides with a line that {@link renameMeets} accepts: between two lines with
   * no product, one of the same category (backend plan 0297, D7). A rename
   * that collides is refused with `line_merge_required` until the caller
   * confirms, and then the two lines become one. {@link applyRename} is that
   * path, and the answer then names the line that went away.
   */
  async update(req: UpdateLineRequest): Promise<UpdateLineResult> {
    // Two opposite answers to one question (backend plan 0293, target 2),
    // refused before anything is read.
    if (req.allowSameName === true && req.confirmMerge === true) {
      throw new ValidationException(
        'allowSameName cannot be sent beside confirmMerge true',
        { messageArgs: { field: 'allowSameName' } }
      );
    }
    const line = await this.listAccess.getLine(req.lineId);
    const { list, permissions } = await this.listAccess.resolve(
      line.listId,
      req.userId
    );
    return this.applyLineEdit(
      line,
      list,
      req,
      permissions,
      this.plainWriter(),
      actorOf(req)
    );
  }

  /**
   * Edit a line, for an operator who is not in the zone (plan 0077, section 5.2).
   *
   * ## An operator edits with `MANAGE`
   *
   * An operator resolves to no membership and therefore to no permissions, and
   * {@link update} uses the caller's set **twice**: {@link authorizeEdit} decides
   * whether they may make this edit, and {@link reopenAfterEdit} decides what the
   * edit does to the line's approval. Both need an answer rather than a default,
   * and `MANAGE` answers both the way an operator wants.
   *
   * It allows the edit, and it leaves an approved line approved, because `MANAGE`
   * is one of the reversion's exemptions. Resolving the operator as a plain
   * writer instead was rejected on the second half alone: an operator fixing a
   * typo in an approved line would move it to `PENDING`, and the household would
   * have to approve their own line again for reasons no screen can explain. A
   * correction that silently un-approved the line is a second change nobody asked
   * for, visible to every member in the zone.
   *
   * A `REJECTED` line still reopens on any edit, because that rule applies to
   * everyone and is a decision the group made rather than a permission.
   *
   * The line is checked against the list it was addressed under, so an id from
   * another list is a 404 rather than an edit of somebody else's row.
   *
   * A rename that meets a line of the new name, by {@link renameMeets}, is
   * refused with `line_merge_required` and never merged here (plan 0112): the
   * operator route carries no confirmation, and writing the duplicate instead
   * would break the rule a household's own rename keeps. Beside a line of that
   * name which stores another category, with no product on either side, the
   * rename is written and the list has two lines of one name (plan 0297, D7).
   */
  async updateAsOperator(
    listId: string,
    lineId: string,
    changes: {
      content?: string;
      quantity?: number;
      unit?: LineUnit;
      itemIds?: string[];
    },
    actorId: string
  ): Promise<LineView> {
    const { line, list } = await this.loadLineOfList(listId, lineId);
    const before = { ...line };
    return this.applyLineEdit(
      line,
      list,
      changes,
      OPERATOR_PERMISSIONS,
      this.auditedWriter(actorId, before),
      // An operator's edit writes a change **as well as** its audit row (plan
      // 0138, section 9). The two tables answer different people: the trail is
      // for whoever investigates the operator, and the change is what tells the
      // household's shopper that their list moved while they were in the aisle.
      operatorActor(actorId)
    );
  }

  private async applyLineEdit(
    line: ListLine,
    list: ShoppingList,
    req: LineEdit,
    permissions: ReadonlySet<ListPermission>,
    writer: LineWriter,
    actor: LineChangeActor
  ): Promise<UpdateLineResult> {
    this.authorizeEdit(req, line, permissions);
    this.validateUnitEdit(req);

    // An edit that names a quantity may raise the line, and a raise takes the
    // units bought above the ask into the ask (plan 0276, section 1). The
    // baskets that cover the list are read out here, through the pool, for
    // the reason `addQuantity` reads its access out here: the lock is then
    // held no longer than it was. Their buys are read under the lock.
    const counters =
      req.quantity !== undefined
        ? await this.countersOf(this.dataSource, list.id)
        : [];

    // A new name, as the fold reads it, is a question about the rest of the list
    // and takes the list lock to answer it (plan 0112). A change of case, accents
    // or spacing alone is not, and stays on the path below.
    if (
      req.content !== undefined &&
      normalizeContent(req.content) !== normalizeContent(line.content)
    ) {
      return this.applyRename(
        line.id,
        req.content,
        list,
        req,
        permissions,
        writer,
        actor,
        counters
      );
    }

    // **One transaction for both shapes of edit, since plan 0138.** The set and
    // the line have to move together, or a stored hash outlives the rows it
    // summarises; the change and the line have to move together for the reason
    // the recorder gives about itself. The second applies to a quantity only
    // edit as much as to a product one, so the path that used to save the row on
    // its own is gone.
    //
    // **The line is read again under the lock** (plan 0209, section 2.1), as
    // `applyRename` and `addQuantity` read it. The object read before the
    // transaction answered the access check and nothing else: a settle that
    // landed after that read would otherwise be overwritten by a save of the
    // row as it stood before the purchase.
    let unitMoved = false;
    const outcome = await writer.transaction(async (manager, record) => {
      const locked = await this.lockLine(manager, line.id);
      // Asked again of the row the lock read, since its approval may have
      // moved since the check outside.
      this.authorizeEdit(req, locked, permissions);
      assertFrom(req, locked);
      const unitBefore = locked.unit ?? 'UNIT';
      const from = locked.quantity;
      const prepared = await this.prepareEdit(
        locked,
        list,
        req,
        permissions,
        manager
      );
      unitMoved = (locked.unit ?? 'UNIT') !== unitBefore;
      const written = await this.writePreparedEdit(
        manager,
        locked,
        list,
        prepared,
        actor,
        record
      );
      // Under the same lock, after the line is written (plan 0276, section
      // 1). A unit change is not a raise: its quantity is in another unit.
      const raised = !unitMoved && written.line.quantity > from;
      return {
        written,
        ...(await this.absorbOnEdit(manager, {
          raised,
          line: written.line,
          from,
          counters,
          zoneId: list.zoneId,
          report: req.reportExtra === true,
        })),
      };
    });
    const view = this.announce(
      list,
      outcome.written,
      // A reminder is in no basket read, so no basket is told of one that moved
      // alone (plan 0301). The zone hears `line.updated` all the same.
      //
      // The quantity alone moved, so the baskets are sent the numbers and do
      // not read again (plan 0204, section 3). A name, a product set, a
      // favourite or a chain is something a room must not carry or core does
      // not hold, and those edits send the ids as before. So is a unit change
      // (plan 0246 M6): it moves the line to another row. Either one tells
      // every covering basket, so a basket whose ask the raise moved is told.
      movesReminderAlone(req)
        ? 'caller'
        : movesQuantityAlone(req) && !unitMoved
          ? 'moved'
          : 'here'
    );
    return outcome.extra ? { ...view, extra: outcome.extra } : view;
  }

  /**
   * The absorption of an edit that raised the line (plan 0276, section 1),
   * and its report when the request asked for one.
   */
  private async absorbOnEdit(
    manager: EntityManager,
    edit: {
      raised: boolean;
      line: ListLine;
      from: number;
      counters: readonly CountingBasket[];
      zoneId: string;
      report: boolean;
    }
  ): Promise<{ extra?: AbsorbedExtra }> {
    if (!edit.raised) {
      return {};
    }
    const absorbed = await this.absorbExtra(manager, edit.line, edit.counters);
    return edit.report
      ? {
          extra: await this.reportOf(
            manager,
            absorbed,
            edit.zoneId,
            edit.from,
            edit.line.quantity
          ),
        }
      : {};
  }

  /**
   * A unit change names the quantity it starts from (plan 0246, section 3.2):
   * 500 read as 500 pieces after a chip moved from grams is worse than a
   * reset. Refused before anything is read, and whatever the line's unit.
   */
  private validateUnitEdit(req: LineEdit): void {
    if (
      this.validateUnit(req.unit) !== undefined &&
      req.quantity === undefined
    ) {
      throw new ValidationException('a unit change must name the quantity', {
        messageArgs: { field: 'quantity' },
      });
    }
  }

  /**
   * Apply an edit that does not rename to the line object, and say what the
   * write has to do. It writes nothing.
   *
   * `manager` is the transaction of a caller that already holds one, which is
   * {@link keepProductWithin}. Every read here then goes through it, because a
   * read through this service's own repositories would take a second
   * connection while the caller holds the first.
   */
  private async prepareEdit(
    line: ListLine,
    list: ShoppingList,
    req: LineEdit,
    permissions: ReadonlySet<ListPermission>,
    manager?: EntityManager
  ): Promise<PreparedEdit> {
    // Read before any of the three fields below is written, which is the move
    // `updateAsOperator` already makes for the audit trail.
    const before = snapshotOf(line);

    if (req.content !== undefined) {
      line.content = req.content;
    }
    if (req.quantity !== undefined) {
      line.quantity = this.validateQuantity(req.quantity);
      // An amount set asks for the line (backend plan 0296, target 3).
      markJoin(line, before.quantity, line.quantity, new Date());
    }
    // What the quantity counts (plan 0246, section 3.2). Any unit, whatever
    // the line's products: core stores what it is told (plan 0299 E1).
    const unit = this.validateUnit(req.unit);
    const unitMoved = unit !== undefined && unit !== (line.unit ?? 'UNIT');
    if (unit !== undefined) {
      line.unit = unit;
    }
    applyPieceEstimate(line, req.pieceEstimate);
    applyLineReminder(line, req.reminder, unitMoved);
    // `undefined` leaves the set alone; `[]` clears it back to free text.
    //
    // The count is checked against what the line **currently** holds, which is
    // why the set is read here rather than inside the write (plan 0070, section
    // 7.1): the rule is `next.length <= max(LINE_ITEM_SET_MAX, current.length)`,
    // so at 98 an update to 108 is refused whole, at 104 an update to 103 is
    // allowed, and at 104 an update to 105 is not.
    const adoptItemIds = req.adoptItemIds ?? [];
    const touchesSet = req.itemIds !== undefined || adoptItemIds.length > 0;
    const lineItems = manager
      ? manager.getRepository(ListLineItem)
      : this.lineItems;
    const nextItemIds =
      req.itemIds === undefined
        ? undefined
        : this.validateItemIds(
            req.itemIds,
            Math.max(
              LINE_ITEM_SET_MAX,
              await lineItems.count({ where: { lineId: line.id } })
            )
          );
    if (nextItemIds !== undefined) {
      line.itemSetHash = itemSetHash(nextItemIds);
    }
    // The favourite and the chain (plan 0199), and the category (backend plan
    // 0297). None of them is part of the hash.
    await this.applyLineChoices(line, req, nextItemIds, manager);
    // Whether a person typed the name (plan 0207, section 1.2). The hash is
    // null exactly while the line holds no product, and it already says what
    // this edit leaves.
    line.named = namedAfterEdit(line.named, req, line.itemSetHash !== null);
    // A category alone is not a new question for the approver (backend plan
    // 0297, target 8), and neither is a reminder alone (plan 0301 F5).
    if (!movesCategoryAlone(req) && !movesReminderAlone(req)) {
      this.reopenAfterEdit(line, list, permissions);
    }
    line.version += 1;

    return {
      before,
      // An adoption alone takes the set branch too (plan 0070, section 9): it
      // writes no product and moves no hash, but it does rewrite rows.
      set: touchesSet ? { next: nextItemIds, adopt: adoptItemIds } : undefined,
    };
  }

  /** Write a prepared edit and its change row, through the caller's manager. */
  private async writePreparedEdit(
    manager: EntityManager,
    line: ListLine,
    list: ShoppingList,
    prepared: PreparedEdit,
    actor: LineChangeActor,
    record?: RecordLine
  ): Promise<WrittenLine> {
    const written = await this.writeEdit(manager, line, prepared.set, record);
    await this.followUnit(manager, prepared.before, written.line);
    await this.changes.edited(
      manager,
      this.listRef(list),
      line.id,
      prepared.before,
      snapshotOf(written.line),
      actor
    );
    return written;
  }

  /**
   * Rewrite the trip rows of a line whose unit changed (plan 0246, section
   * 3.4), in the transaction of the edit, so a trip never reads a count
   * against a weight.
   *
   * A frozen row takes the line's unit and its new quantity as what it asked:
   * no conversion between pieces and weight exists (W4), and the quantity is
   * the amount the person just said the line starts from.
   */
  private async followUnit(
    manager: EntityManager,
    before: LineSnapshot,
    after: ListLine
  ): Promise<void> {
    if ((before.unit ?? 'UNIT') === (after.unit ?? 'UNIT')) {
      return;
    }
    await manager
      .getRepository(BasketTripRow)
      .update(
        { lineId: after.id },
        { unit: after.unit, asked: after.quantity }
      );
  }

  /**
   * Keep a product on a line: add it to the products of the line when it is not
   * one of them, and make it the favourite (plan 0202, section 3).
   *
   * **It is {@link update} without its transaction and without its
   * announcement.** A change of product from the basket rewrites the buys of
   * the trip and writes the line, and the two must commit together or not at
   * all. So this runs inside the transaction of that write, on the line object
   * that write locked, and the caller announces with {@link announceKept} after
   * its commit.
   *
   * Everything else is the edit a person makes on the line page:
   *
   * - **The permissions** are {@link authorizeEdit}'s, asked of the actor. A
   *   caller who may not edit the products of the line is refused with
   *   `forbidden`, and the refusal rolls back whatever the caller's transaction
   *   wrote before it.
   * - **The approval** moves as {@link reopenAfterEdit} says. A writer who adds
   *   a product to an approved line puts it back in front of whoever approves
   *   it.
   * - **The change row** is the recorder's own.
   * - **The bound on the products of a line** is `validateItemIds`'s.
   *
   * It answers null when the line already holds the product as its favourite:
   * nothing is written, and no version moves. The permission is asked first, so
   * an actor who may not edit the line is refused even then.
   */
  async keepProductWithin(
    manager: EntityManager,
    line: ListLine,
    list: ShoppingList,
    itemId: string,
    permissions: ReadonlySet<ListPermission>,
    actor: LineChangeActor
  ): Promise<WrittenLine | null> {
    const held = (await this.itemSetOf(line.id, manager)).itemIds;
    const holds = held.includes(itemId);
    const edit: LineEdit = {
      favoriteItemId: itemId,
      ...(holds ? {} : { itemIds: [...held, itemId] }),
    };
    this.authorizeEdit(edit, line, permissions);
    if (holds && line.favoriteItemId === itemId) {
      return null;
    }
    const prepared = await this.prepareEdit(
      line,
      list,
      edit,
      permissions,
      manager
    );
    return this.writePreparedEdit(manager, line, list, prepared, actor);
  }

  /**
   * Announce what {@link keepProductWithin} wrote, after the caller's commit.
   *
   * The ordinary `line.updated` to the zone, and the ids to every basket that
   * covers the list: a product set and a favourite are things a room does not
   * carry, so each basket reads again (plan 0204, section 3).
   */
  announceKept(list: ShoppingList, written: WrittenLine): LineView {
    return this.announce(list, written, 'here');
  }

  /**
   * {@link announceKept} for several lines of one list, after the caller's
   * commit (plan 0283).
   *
   * The zone hears `line.updated` for each line, as from {@link announceKept},
   * and the baskets that cover the list are told once with every line, as a
   * batch add tells them: a basket reads again whatever it is told, so one
   * nudge per line would be one read of the same basket per line. Nothing
   * written tells nobody.
   */
  announceKeptOnList(
    list: ShoppingList,
    written: readonly WrittenLine[]
  ): void {
    for (const line of written) {
      this.announce(list, line, 'caller');
    }
    if (written.length > 0) {
      void this.baskets.linesChanged(
        list.id,
        written.map((line) => line.line.id)
      );
    }
  }

  /**
   * An edit that gives a line another name (plan 0112, sections 2 and 3).
   *
   * ## Under the list lock, and decided again once it is held
   *
   * A name is taken only by a line that {@link renameMeets}: between two lines
   * with no product, one that stores the same category (backend plan 0297, D7).
   *
   * The collision is a fact about the whole list, so the edit takes the lock an
   * add takes (plan 0091, section 3.2) and reads the line and the list again
   * under it. Two renames onto one name then run one after the other: the first
   * merges or takes the name, and the second finds the line the first left and
   * merges into that. Without the lock both read a list without the name, and
   * the list ends with two lines of it.
   *
   * ## Nothing is written until every refusal has been asked
   *
   * Section 2's checks run in the plan's order, the permission check first, then
   * approval, then the product bound, then the confirmation. A request refused
   * at any of them has written nothing, so a client that asks the person and
   * sends the request again with `confirmMerge` meets the list exactly as it
   * was.
   *
   * ## The edit lands before the merge
   *
   * The request's quantity and products apply to the renamed line first, so the
   * merge sums the quantity the person just chose and unions the products they
   * just picked. Its approval is left as it stood, because section 3 decides the
   * merged approval from both lines before the edit, and a reversion here would
   * take the approval off a line the merge is about to count as approved.
   */
  private async applyRename(
    lineId: string,
    content: string,
    list: ShoppingList,
    req: LineEdit,
    permissions: ReadonlySet<ListPermission>,
    writer: LineWriter,
    actor: LineChangeActor,
    counters: readonly CountingBasket[]
  ): Promise<UpdateLineResult> {
    const adopt = req.adoptItemIds ?? [];
    const touchesSet = req.itemIds !== undefined || adopt.length > 0;
    const quantity =
      req.quantity === undefined
        ? undefined
        : this.validateQuantity(req.quantity);
    const key = normalizeContent(content);

    const outcome = await writer.transaction(
      async (
        manager,
        record
      ): Promise<{
        written: WrittenLine;
        absorbedLineId?: string;
        extra?: AbsorbedExtra;
      }> => {
        const locked = await this.lockList(manager, list.id);
        const line = await manager.getRepository(ListLine).findOne({
          where: { id: lineId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!line) {
          throw new NotFoundException('Line not found');
        }
        // Asked again of the row as it stands under the lock, since its approval
        // may have moved since the check outside.
        this.authorizeEdit(req, line, permissions);
        // The quantity the client saw, against the row the lock read (plan
        // 0209, section 2.2).
        assertFrom(req, line);
        // The row as the lock read it, which is what the change compares against:
        // the object outside this transaction was read before anybody else's
        // write could have landed on it.
        const before = snapshotOf(line);
        const nextItemIds =
          req.itemIds === undefined
            ? undefined
            : this.validateItemIds(
                req.itemIds,
                Math.max(
                  LINE_ITEM_SET_MAX,
                  await manager
                    .getRepository(ListLineItem)
                    .count({ where: { lineId: line.id } })
                )
              );
        // The favourite and the chain (plan 0199), against the set the renamed
        // line will hold after the edit. In memory, and ahead of every refusal
        // below, so a favourite outside that set is refused before anything is
        // written. When the rename merges, the merge decides between the two
        // lines (section 2, rule 6) from what is assigned here.
        await this.applyLineChoices(line, req, nextItemIds, manager);

        // A concurrent rename can have given this line the name already, and then
        // there is nothing to collide with. Asked of the fresh row, because
        // `findMergeTarget` would otherwise offer an earlier duplicate the list
        // already held for a rename that changes nothing.
        //
        // With `allowSameName` (backend plan 0293, target 1) no line is looked
        // for, so the rename is written as a rename onto a free name, still
        // under the list lock.
        const target =
          normalizeContent(line.content) === key || req.allowSameName === true
            ? undefined
            : await this.findMergeTarget(manager, list.id, content, {
                // As the edit leaves the line: a category the request states
                // is on the row already, and so decides here, and the products
                // are the ones it will hold.
                categoryId: line.categoryId,
                itemSetHash:
                  nextItemIds === undefined
                    ? line.itemSetHash
                    : itemSetHash(nextItemIds),
                productGroupId: line.productGroupId,
              });

        // What the quantity counts after the edit (plan 0246, section 3.2).
        const unit = this.validateUnit(req.unit);
        // On the renamed line in both branches: a merge keeps the estimate of
        // the line that survives (plan 0299 F5).
        applyPieceEstimate(line, req.pieceEstimate);
        // And so does the reminder (plan 0301, section 1).
        applyLineReminder(
          line,
          req.reminder,
          unit !== undefined && unit !== (line.unit ?? 'UNIT')
        );

        if (target === undefined) {
          line.content = content;
          if (quantity !== undefined) {
            // An amount set with the rename asks for the line (backend plan
            // 0296, target 3).
            markJoin(line, line.quantity, quantity, new Date());
            line.quantity = quantity;
          }
          if (unit !== undefined) {
            line.unit = unit;
          }
          if (nextItemIds !== undefined) {
            line.itemSetHash = itemSetHash(nextItemIds);
          }
          // After the hash, which then says what this edit leaves (plan 0207).
          line.named = namedAfterEdit(
            line.named,
            req,
            line.itemSetHash !== null
          );
          this.reopenAfterEdit(line, locked, permissions);
          line.version += 1;
          const written = await this.writeEdit(
            manager,
            line,
            touchesSet ? { next: nextItemIds, adopt } : undefined,
            record
          );
          await this.followUnit(manager, before, written.line);
          await this.changes.edited(
            manager,
            this.listRef(locked),
            line.id,
            before,
            snapshotOf(written.line),
            actor
          );
          // A rename that does not merge and raises the quantity is a raise
          // the person set (plan 0276, section 1); a merge is not, and takes
          // nothing in. A unit change is not a raise either.
          return {
            written,
            ...(await this.absorbOnEdit(manager, {
              raised:
                before.unit === snapshotOf(written.line).unit &&
                written.line.quantity > before.quantity,
              line: written.line,
              from: before.quantity,
              counters,
              zoneId: locked.zoneId,
              report: req.reportExtra === true,
            })),
          };
        }

        // Two lines of two units never merge (plan 0246 M5): converting needs
        // a product, and a merge has none to prefer. Refused before the
        // question of step 4, so nobody is asked to confirm a merge that
        // cannot happen.
        if ((unit ?? line.unit ?? 'UNIT') !== (target.unit ?? 'UNIT')) {
          throw new LineUnitDiffersException(
            `"${target.content}" counts in another unit`,
            { messageArgs: { content: target.content } }
          );
        }

        // Section 2, step 2. Statuses as they stand before the edit, and asked
        // from both sides as the merge by id asks it: an approved line renamed
        // onto a pending one would otherwise approve the pending line's
        // amount and products for a caller who may not decide.
        if (this.pairNeedsApproval(line, target, locked, permissions)) {
          throw new LineMergeNeedsApprovalException(
            'One of the two lines is approved and the other is not, and only somebody who can approve lines can merge them'
          );
        }

        // Step 3, against the set the renamed line will hold after the edit.
        const lineItemIds =
          nextItemIds ?? (await this.itemSetOf(line.id, manager)).itemIds;
        const targetItemIds = (await this.itemSetOf(target.id, manager))
          .itemIds;
        assertMergeFits(
          lineItemIds.length,
          targetItemIds.length,
          mergedItemIds(lineItemIds, targetItemIds).length
        );

        // Step 4. The details are what the client needs to ask the question.
        if (req.confirmMerge !== true) {
          const details: LineMergeRequiredDetails = {
            otherLineId: target.id,
            otherContent: target.content,
            otherQuantity: target.quantity,
          };
          throw new LineMergeRequiredException(
            `another line of this list is already called "${target.content}"`,
            {
              details: { ...details },
              messageArgs: { content: target.content },
            }
          );
        }

        if (touchesSet) {
          await this.rewriteItemSet(manager, line, lineItemIds, new Set(adopt));
        }
        line.content = content;
        if (quantity !== undefined) {
          // Before the merge, which then keeps the place of whichever line is
          // above 0 (backend plan 0296, targets 3 and 5).
          markJoin(line, line.quantity, quantity, new Date());
          line.quantity = quantity;
        }
        if (unit !== undefined) {
          line.unit = unit;
        }
        // The rule of this write, on the renamed line (plan 0207, section 1.3).
        // The merge then names the survivor when either line is named: a rename
        // with no flag leaves it named, and `named: false` leaves it with the
        // flag of the line the name already belonged to.
        line.named = namedAfterEdit(line.named, req, lineItemIds.length > 0);
        const [survivor, absorbed] = isAboveLine(line, target)
          ? [line, target]
          : [target, line];
        // The merge writes the one `MERGED` change itself (plan 0138, section
        // 4). No `edited` beside it: when the renamed line is the survivor its
        // new name rides in that row's `contentAfter`, and a second row would
        // draw the same act twice.
        //
        // `absorbedBefore` is the renamed line as it stood before the three
        // assignments above, and it is what keeps the name that disappeared in
        // the record: the renamed line is already carrying the new one.
        // `survivorBefore` does the same when it is the line that stays.
        await this.merges.merge(manager, survivor, absorbed, {
          list: this.listRef(locked),
          actor,
          absorbedBefore: absorbed.id === line.id ? before : undefined,
          survivorBefore: survivor.id === line.id ? before : undefined,
        });

        // Read again rather than answering from the object the merge saved: the
        // products, the settlements and the claim all moved underneath it.
        return {
          written: await this.readWritten(manager, survivor.id),
          absorbedLineId: absorbed.id,
        };
      }
    );

    if (outcome.absorbedLineId === undefined) {
      const view = this.announce(list, outcome.written);
      return outcome.extra ? { ...view, extra: outcome.extra } : view;
    }
    return this.announceMerge(list, outcome.written, outcome.absorbedLineId);
  }

  /**
   * What a committed merge announces, for a confirmed rename and for a merge
   * by id alike (backend plan 0293, target 9), and the answer of both.
   *
   * Plan 0112, section 5: the absorbed line goes first, so a client that
   * applies events in order never draws two lines of one name, then the
   * survivor as it now stands.
   */
  private announceMerge(
    list: ShoppingList,
    written: WrittenLine,
    absorbedLineId: string
  ): UpdateLineResult {
    this.events.emit(
      RealtimeEvent.LineDeleted,
      list.zoneId,
      { id: absorbedLineId, listId: list.id },
      list.id
    );
    const view = this.announce(list, written, 'caller');
    // One announcement naming both lines (plan 0139, section 3), rather than the
    // two single ones the delete and the helper would each have made. A basket
    // holding the absorbed line and the survivor is one row either way, and two
    // events would make it read the basket twice to draw the same row.
    void this.baskets.linesChanged(list.id, [absorbedLineId, written.line.id]);
    return { ...view, absorbedLineId };
  }

  /**
   * Merge two lines of one list by their ids (backend plan 0293, targets 5 to
   * 8).
   *
   * A person chose the two lines, so neither the names nor the categories are
   * compared (target 8, and plan 0297, D7). Two lines that share a name cannot be
   * merged by a rename, because a rename to the name a line already has changes
   * nothing, and this is the way they meet.
   *
   * ## Under the list lock, with both rows locked
   *
   * The lock a rename takes, then the two rows in id order, so two merges of
   * one pair wait for each other rather than deadlock. The second then finds
   * the absorbed line gone and answers not found (verification case 8).
   *
   * ## Every refusal before any write, in the plan's order
   *
   * Not found, the permission, the unit, the approval, the product bound.
   * A refusal writes nothing.
   */
  async merge(req: MergeLinesRequest): Promise<UpdateLineResult> {
    if (req.lineId === req.otherLineId) {
      throw new ValidationException('otherLineId must name another line', {
        messageArgs: { field: 'otherLineId' },
      });
    }
    this.validateReference(req.otherLineId, 'otherLineId');
    const line = await this.listAccess.getLine(req.lineId);
    const { list, permissions } = await this.listAccess.resolve(
      line.listId,
      req.userId
    );
    const actor = actorOf(req);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await this.lockList(manager, list.id);
      const rows = new Map<string, ListLine>();
      for (const id of [req.lineId, req.otherLineId].sort()) {
        const row = await manager.getRepository(ListLine).findOne({
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        // A line of another list, or one nobody wants, is not a line this
        // request can reach (target 6).
        if (
          !row ||
          row.listId !== locked.id ||
          row.approvalStatus === LineApprovalStatus.REJECTED
        ) {
          throw new NotFoundException('Line not found');
        }
        rows.set(id, row);
      }
      const first = rows.get(req.lineId) as ListLine;
      const second = rows.get(req.otherLineId) as ListLine;

      // The content of both lines is what a merge edits.
      this.authorizeEdit({ content: first.content }, first, permissions);
      this.authorizeEdit({ content: second.content }, second, permissions);

      // Two units never merge (plan 0246 M5).
      if ((first.unit ?? 'UNIT') !== (second.unit ?? 'UNIT')) {
        throw new LineUnitDiffersException(
          `"${second.content}" counts in another unit`,
          { messageArgs: { content: second.content } }
        );
      }

      if (this.pairNeedsApproval(first, second, locked, permissions)) {
        throw new LineMergeNeedsApprovalException(
          'One of the two lines is approved, and only somebody who can approve lines can merge a pending line into it'
        );
      }

      const firstItemIds = (await this.itemSetOf(first.id, manager)).itemIds;
      const secondItemIds = (await this.itemSetOf(second.id, manager)).itemIds;
      assertMergeFits(
        firstItemIds.length,
        secondItemIds.length,
        mergedItemIds(firstItemIds, secondItemIds).length
      );

      const [survivor, absorbed] = isAboveLine(first, second)
        ? [first, second]
        : [second, first];
      // The survivor keeps its own name, except when nobody typed it and
      // somebody typed the other: that is the only name a person chose
      // (target 7). The merge then names the survivor.
      const survivorBefore = snapshotOf(survivor);
      if (!survivor.named && absorbed.named) {
        survivor.content = absorbed.content;
      }
      await this.merges.merge(manager, survivor, absorbed, {
        list: this.listRef(locked),
        actor,
        survivorBefore,
      });
      return {
        written: await this.readWritten(manager, survivor.id),
        absorbedLineId: absorbed.id,
      };
    });

    return this.announceMerge(list, outcome.written, outcome.absorbedLineId);
  }

  /**
   * A line as a read of it would answer, through the caller's manager.
   *
   * For a write that moved rows the line object does not describe, which is what
   * a merge does to the survivor's products, settlements and claim.
   */
  private async readWritten(
    manager: EntityManager,
    lineId: string
  ): Promise<WrittenLine> {
    const line = await manager
      .getRepository(ListLine)
      .findOne({ where: { id: lineId } });
    if (!line) {
      throw new NotFoundException('Line not found');
    }
    const items = await this.itemSetOf(lineId, manager);
    const settlements = await this.settlementsOf(lineId, manager);
    const claim = await this.claims.claimOf(lineId, manager);
    return {
      view: toLineView(line, items, settlements, claim),
      line,
      items,
      settlements,
      claim,
    };
  }

  /**
   * Whether a merge is refused because it would fold a line nobody approved
   * into an approved one (plan 0112, section 2, step 2).
   *
   * Statuses as they stand before the edit. One method for both renames, the
   * zone line's own and a basket's (plan 0113), so the two cannot disagree.
   */
  private mergeNeedsApproval(
    renamed: Pick<ListLine, 'approvalStatus'>,
    other: Pick<ListLine, 'approvalStatus'>,
    list: ShoppingList,
    permissions: ReadonlySet<ListPermission>
  ): boolean {
    return (
      renamed.approvalStatus !== LineApprovalStatus.APPROVED &&
      other.approvalStatus === LineApprovalStatus.APPROVED &&
      !permissions.has(ListPermission.DECIDE) &&
      !permissions.has(ListPermission.MANAGE) &&
      !list.autoApproveLines
    );
  }

  /**
   * `mergeNeedsApproval` for a merge where either line can be the one that
   * folds in: a confirmed rename and the merge by id (plan 0293, target 6).
   *
   * Asked with the line that is not approved as the renamed one, so one
   * approved and one pending line are refused from either side. When both
   * are approved or neither is, the rule refuses nothing.
   */
  private pairNeedsApproval(
    first: Pick<ListLine, 'approvalStatus'>,
    second: Pick<ListLine, 'approvalStatus'>,
    list: ShoppingList,
    permissions: ReadonlySet<ListPermission>
  ): boolean {
    const [pending, other] =
      first.approvalStatus === LineApprovalStatus.APPROVED
        ? [second, first]
        : [first, second];
    return this.mergeNeedsApproval(pending, other, list, permissions);
  }

  // --- A basket rename (plan 0113) --------------------------------------------

  /**
   * Lock these lists for a basket rename, in ascending id order.
   *
   * One order for every caller, so two renames that reach the same two lists
   * wait for each other rather than deadlock.
   */
  async lockListsForRename(
    manager: EntityManager,
    listIds: readonly string[]
  ): Promise<Map<string, ShoppingList>> {
    const locked = new Map<string, ShoppingList>();
    for (const listId of [...new Set(listIds)].sort()) {
      locked.set(listId, await this.lockList(manager, listId));
    }
    return locked;
  }

  /**
   * What renaming some lines of one list would do, decided before anything is
   * written (plan 0113, sections 3 and 4).
   *
   * ## Several lines of one list
   *
   * A basket line can come from more than one line of the same list, because
   * plan 0091 migrated no duplicates. So the lines are folded in the order a run
   * of single renames would take them, first on the list first, and each one
   * that collides merges into the first line on the list holding the name at
   * that moment. That
   * is the rule {@link applyRename} applies to one line, asked of every line
   * without writing between them. A line meets only what {@link renameMeets}
   * accepts, so one of another category keeps its name to itself.
   *
   * ## Every refusal first
   *
   * The permission check, the approval refusal and the product bound are all
   * asked here, with the list's name in `messageArgs.listName`, so a refused
   * rename has written nothing on any list. The confirmation is the caller's,
   * because one confirmation covers every list and the basket.
   *
   * A line id that no longer exists is skipped: an origin carries no foreign key
   * (plan 0050, section 1), and a zone line deleted underneath a basket has no
   * name to change. The list must already be locked by the caller.
   */
  async planListRename(
    manager: EntityManager,
    list: ShoppingList,
    lineIds: readonly string[],
    content: string,
    permissions: ReadonlySet<ListPermission>,
    actor: LineChangeActor
  ): Promise<ListRenamePlan> {
    const key = normalizeContent(content);
    const repo = manager.getRepository(ListLine);
    const rows = await repo.find({
      where: { listId: list.id },
      select: {
        id: true,
        content: true,
        unit: true,
        approvalStatus: true,
        joinedAt: true,
      },
      order: LIST_LINE_ORDER,
    });
    const wanted = new Set(lineIds);
    // Every line holding the name that this rename does not rename. All of
    // them and not the first alone, because which one a line meets depends on
    // the category of both, and that is read under the lock below.
    const holders = new Set(
      rows
        .filter(
          (row) =>
            !wanted.has(row.id) &&
            row.approvalStatus !== LineApprovalStatus.REJECTED &&
            normalizeContent(row.content) === key
        )
        .map((row) => row.id)
    );
    const ids = rows
      .filter((row) => wanted.has(row.id) || holders.has(row.id))
      .map((row) => row.id);
    // Whole and locked, in id order, since these are the rows every step below
    // decides from.
    const locked =
      ids.length === 0
        ? []
        : await repo.find({
            where: { id: In(ids) },
            order: { id: 'ASC' },
            lock: { mode: 'pessimistic_write' },
          });
    const renamed = locked
      .filter((line) => wanted.has(line.id))
      .sort((a, b) => (isAboveLine(a, b) ? -1 : 1));
    for (const line of renamed) {
      this.authorizeEdit({ content }, line, permissions);
    }

    const fold = (line: ListLine): FoldLine => ({
      id: line.id,
      joinedAt: line.joinedAt,
      content: line.content,
      quantity: line.quantity,
      unit: line.unit ?? 'UNIT',
      approvalStatus: line.approvalStatus,
      categoryId: line.categoryId ?? null,
      itemSetHash: line.itemSetHash ?? null,
      productGroupId: line.productGroupId ?? null,
    });
    // The approval a rename that merges nothing leaves, asked of a copy.
    const reopened = (line: ListLine): LineApprovalStatus => {
      const copy = { ...line } as ListLine;
      this.reopenAfterEdit(copy, list, permissions);
      return copy.approvalStatus;
    };
    const itemSets = new Map<string, string[]>();
    const itemsOf = async (lineId: string): Promise<string[]> => {
      const known = itemSets.get(lineId);
      if (known) {
        return known;
      }
      const read = (await this.itemSetOf(lineId, manager)).itemIds;
      itemSets.set(lineId, read);
      return read;
    };

    // Every line that holds the name at the moment a step is asked, as a single
    // rename would find it.
    const pool: FoldLine[] = locked
      .filter((line) => holders.has(line.id))
      .map((line) => fold(line));
    for (const line of renamed) {
      if (
        line.approvalStatus !== LineApprovalStatus.REJECTED &&
        normalizeContent(line.content) === key
      ) {
        pool.push(fold(line));
      }
    }

    const steps: ListRenameStep[] = [];
    let collision: ListRenamePlan['collision'] = null;
    for (const line of renamed) {
      if (normalizeContent(line.content) === key) {
        // Its own name as the fold reads it, so it collides with nothing (plan
        // 0112, section 2) and only its spelling changes.
        if (line.content === content) {
          continue;
        }
        steps.push({ kind: 'rename', lineId: line.id });
        const status = reopened(line);
        const entry = pool.find((candidate) => candidate.id === line.id);
        if (entry) {
          entry.content = content;
          entry.approvalStatus = status;
        } else {
          // A rejected line reopens on the edit, and then it holds the name.
          pool.push({ ...fold(line), content, approvalStatus: status });
        }
        continue;
      }

      const target = pool
        .filter((candidate) => renameMeets(line, candidate))
        .reduce<
          FoldLine | undefined
        >((first, candidate) => (!first || isAboveLine(candidate, first) ? candidate : first), undefined);
      if (!target) {
        steps.push({ kind: 'rename', lineId: line.id });
        pool.push({ ...fold(line), content, approvalStatus: reopened(line) });
        continue;
      }

      // Two lines of two units are refused, not summed (plan 0246 M5), and
      // the rename does not happen on any list.
      if ((line.unit ?? 'UNIT') !== target.unit) {
        throw new LineUnitDiffersException(
          `In ${list.name}, "${target.content}" counts in another unit`,
          { messageArgs: { listName: list.name, content: target.content } }
        );
      }
      if (this.mergeNeedsApproval(line, target, list, permissions)) {
        throw new LineMergeNeedsApprovalException(
          `In ${list.name}, that name belongs to an approved line, and only somebody who can approve lines can merge a pending line into it`,
          { messageArgs: { listName: list.name } }
        );
      }
      const lineItems = await itemsOf(line.id);
      const targetItems = await itemsOf(target.id);
      const union = mergedItemIds(targetItems, lineItems);
      this.assertMergeFitsIn(
        list,
        targetItems.length,
        lineItems.length,
        union.length
      );

      collision ??= {
        otherContent: target.content,
        otherQuantity: target.quantity,
      };
      const renamedEntry: FoldLine = { ...fold(line), content };
      const [survivor, absorbed] = isAboveLine(renamedEntry, target)
        ? [renamedEntry, target]
        : [target, renamedEntry];
      steps.push({
        kind: 'merge',
        renamedId: line.id,
        survivorId: survivor.id,
        absorbedId: absorbed.id,
      });
      pool.splice(pool.indexOf(target), 1);
      pool.push({
        ...survivor,
        // The place the merge leaves it (backend plan 0296, target 5).
        joinedAt: mergedJoinedAt(survivor, absorbed),
        quantity: Math.min(
          survivor.quantity + absorbed.quantity,
          LINE_QUANTITY_MAX
        ),
        // Approved if either line was before the edit (plan 0112, section 3).
        approvalStatus:
          line.approvalStatus === LineApprovalStatus.APPROVED ||
          target.approvalStatus === LineApprovalStatus.APPROVED
            ? LineApprovalStatus.APPROVED
            : LineApprovalStatus.PENDING,
        // What the merge leaves on it, which the next line is compared with.
        categoryId: survivor.categoryId ?? absorbed.categoryId,
        itemSetHash: itemSetHash(union),
        productGroupId:
          survivor.productGroupId === absorbed.productGroupId
            ? survivor.productGroupId
            : null,
      });
      itemSets.set(survivor.id, union);
    }
    return { list, content, permissions, steps, collision, actor };
  }

  /** The product bound of a merge, refused with the list's name. */
  private assertMergeFitsIn(
    list: ShoppingList,
    survivorCount: number,
    absorbedCount: number,
    unionCount: number
  ): void {
    try {
      assertMergeFits(survivorCount, absorbedCount, unionCount);
    } catch (error) {
      if (error instanceof LineMergeTooManyProductsException) {
        throw new LineMergeTooManyProductsException(
          `In ${list.name}, ${error.message}`,
          {
            details: error.details,
            messageArgs: { ...error.messageArgs, listName: list.name },
          }
        );
      }
      throw error;
    }
  }

  /**
   * Write a plan {@link planListRename} made, in its order, through the caller's
   * manager (plan 0113, section 5, step 1).
   *
   * A `rename` is the edit {@link applyRename} writes for a free name, with the
   * reversion {@link reopenAfterEdit} decides. A `merge` hands both lines to
   * {@link LineMergeService.merge}, which is plan 0112's merge unchanged. Every
   * row is read again before its step, because an earlier step can have written
   * it, and every line still standing is read again at the end.
   */
  async writeListRename(
    manager: EntityManager,
    plan: ListRenamePlan
  ): Promise<ListRenameOutcome> {
    const repo = manager.getRepository(ListLine);
    const load = async (lineId: string): Promise<ListLine> => {
      const line = await repo.findOne({ where: { id: lineId } });
      if (!line) {
        throw new NotFoundException('Line not found');
      }
      return line;
    };
    const standing: string[] = [];
    const absorbedLineIds: string[] = [];
    const stands = (lineId: string) => {
      if (!standing.includes(lineId)) {
        standing.push(lineId);
      }
    };

    // Every step of every list in this rename shares one `createdAt`, because
    // they share the caller's transaction and the database stamps the row with
    // the transaction's start (plan 0138, section 2). So acknowledging one of
    // them acknowledges all of them, which is what a person renaming a row
    // across three households did: one act.
    const listRef = this.listRef(plan.list);

    for (const step of plan.steps) {
      if (step.kind === 'rename') {
        const line = await load(step.lineId);
        const before = snapshotOf(line);
        line.content = plan.content;
        // A basket row rename sends a name and no flag, so a person typed it
        // (plan 0207, section 1.2, rule 2).
        line.named = true;
        this.reopenAfterEdit(line, plan.list, plan.permissions);
        line.version += 1;
        const saved = await repo.save(line);
        await this.changes.edited(
          manager,
          listRef,
          line.id,
          before,
          snapshotOf(saved),
          plan.actor
        );
        stands(line.id);
        continue;
      }
      const survivor = await load(step.survivorId);
      const absorbed = await load(step.absorbedId);
      // Read before the assignment below, for the reason `applyRename` gives:
      // either line may be the renamed one, and the change has to keep the name
      // it had rather than the one it is being given.
      const absorbedBefore = snapshotOf(absorbed);
      const survivorBefore = snapshotOf(survivor);
      // The renamed line carries the new spelling into the merge, which keeps it
      // only when the renamed line is the survivor (plan 0112, section 3).
      const renamed = survivor.id === step.renamedId ? survivor : absorbed;
      renamed.content = plan.content;
      // Rule 2 of plan 0207, as in the step above. The merge reads it.
      renamed.named = true;
      // The merge records its own step, as it does for a single line's rename.
      await this.merges.merge(manager, survivor, absorbed, {
        list: listRef,
        actor: plan.actor,
        absorbedBefore,
        survivorBefore,
      });
      absorbedLineIds.push(absorbed.id);
      const gone = standing.indexOf(absorbed.id);
      if (gone >= 0) {
        standing.splice(gone, 1);
      }
      stands(survivor.id);
    }

    const written: WrittenLine[] = [];
    for (const lineId of standing) {
      written.push(await this.readWritten(manager, lineId));
    }
    return { list: plan.list, absorbedLineIds, written };
  }

  /**
   * What the list room hears after a basket rename commits (plan 0113, section
   * 6): plan 0112's events, each absorbed line first, then every line as it now
   * stands.
   */
  announceListRename(outcome: ListRenameOutcome): void {
    for (const lineId of outcome.absorbedLineIds) {
      this.events.emit(
        RealtimeEvent.LineDeleted,
        outcome.list.zoneId,
        { id: lineId, listId: outcome.list.id },
        outcome.list.id
      );
    }
    for (const written of outcome.written) {
      this.announce(outcome.list, written, 'caller');
    }
    // Once for the list, naming every line the outcome names (plan 0139, section
    // 3): the ones that went and the ones that stayed. A rename of a row that
    // spans two lists produces one outcome per list, so each of them announces
    // its own.
    void this.baskets.linesChanged(outcome.list.id, [
      ...outcome.absorbedLineIds,
      ...outcome.written.map((written) => written.line.id),
    ]);
  }

  /**
   * The line an operator addressed, and the list they addressed it under.
   *
   * The two are checked against each other because the operator routes are
   * nested, `lists/:id/lines/:lineId`, and a line id from another list is a
   * mistake rather than a shortcut to a row nobody named.
   */
  private async loadLineOfList(
    listId: string,
    lineId: string
  ): Promise<{ line: ListLine; list: ShoppingList }> {
    const line = await this.listAccess.getLine(lineId);
    if (line.listId !== listId) {
      throw new NotFoundException('Line not found in this list');
    }
    return { line, list: await this.listAccess.getList(listId) };
  }

  /**
   * A writer that puts the write, its audit row and its change row in one
   * transaction.
   *
   * It had a second method until plan 0138, for the edit that saved one row
   * outside a transaction. Every edit opens one now, so this is the whole of what
   * an operator's write adds: the same transaction, with `recordUpdate` in it.
   */
  private auditedWriter(actorId: string, before: ListLine): LineWriter {
    return {
      transaction: (work) =>
        this.audit.write(actorId, (tx) =>
          work(tx.manager, (saved) => tx.recordUpdate(ListLine, before, saved))
        ),
    };
  }

  /**
   * Add units to a line, or take them off, without reading it first (plan 0040,
   * section 3).
   *
   * ## It introduces no new permission, no new transition and no new event
   *
   * That is the claim the whole thing rests on. The delta is **arithmetic in
   * front of the edit that already exists**: it reaches the same
   * {@link authorizeEdit} and the same {@link reopenAfterEdit}, and it emits the
   * same event. So an approved line's quantity still moves only for a caller
   * holding `DECIDE` or `MANAGE`, and adding to a rejected line still returns it
   * to `PENDING` and clears its approver. Adding units is an edit, and this does
   * not get to be a softer edit.
   *
   * It picks up none of the approved-to-pending reversion plan 0076 added, and
   * that falls out of the two rules rather than being arranged: the only callers
   * this path authorizes on an approved line are exactly the two the reversion
   * exempts.
   *
   * It is also what velista's quantity reel writes, one delta per settled
   * adjustment (plan 0047, section 2.1). A control that follows a thumb emits a
   * run of changes, and absolute writes from a moving control race each other and
   * lose; a delta cannot.
   *
   * ## The read is inside the write
   *
   * A delta is computed from what the row says, so a concurrent write between
   * the read and the write is an update that vanishes with nothing logged and
   * nothing errored, which is what the API forced on every caller that wanted
   * "two more" and had to fetch, compute and `PATCH` to get it (section 2). So
   * the row is read under the lock it is written with, as `update` also reads
   * it since plan 0209.
   *
   * ## A negative delta is allowed
   *
   * Refusing one would leave "one less" as the single thing a caller still has to
   * do with a read and a write, which is precisely the failure this exists to
   * remove. Routing it through the same code costs nothing, because that code
   * already knows what a reduction means.
   *
   * ## A raise takes the extra into the ask (plan 0276)
   *
   * A positive delta raises the line by the whole delta, and then, under the
   * same lock, moves every unit bought above the ask in the open baskets that
   * cover the list into the ask ({@link absorbExtra}). So after a raise no
   * unit is left above any open basket's ask, whatever the caller, and the
   * line holds the amount the person set. Only "Count the extra"
   * ({@link countExtra}) lowers the line for the extra afterwards. With
   * `reportExtra`, the answer says what was taken in.
   */
  async addQuantity(
    req: AddLineQuantityRequest,
    /**
     * A write of the caller's that belongs in this transaction, run under the
     * line's lock after the `expect` check and before the line is written
     * (plan 0274, section 5: the basket's demand moves `applied` on its buys
     * with the line). It may refuse by throwing, and then nothing is written.
     */
    underLock?: (manager: EntityManager, line: ListLine) => Promise<void>
  ): Promise<AddLineQuantityResult> {
    this.validateDelta(req.delta);
    // Required (plan 0246 M8): an old client holding a weight line would add
    // one gram where it meant one kilo. Refused before anything is read.
    requireLineUnit(req.unit);
    const raising = req.delta > 0;
    // A JSON `true` alone (plan 0276); the schema refuses anything else.
    const reporting = req.reportExtra === true;

    // Resolved **before** the transaction, and not because it is cheaper there.
    // Every repository the access service holds draws its own connection from the
    // pool, so asking it a question from inside a transaction means one request
    // holding two connections at once; enough concurrent deltas and every
    // connection in the pool is a transaction waiting for a connection that will
    // never come free. What is resolved out here is a property of the caller and
    // the list rather than of the row, so reading it outside the lock changes no
    // answer. The row state the authorization actually branches on, its approval,
    // is read under the lock below.
    const found = await this.listAccess.getLine(req.lineId);
    const { list, permissions } = await this.listAccess.resolve(
      found.listId,
      req.userId
    );
    // The baskets whose buys a raise takes in, and the scope of each, read out
    // here for the reason the access is: each is a read through the pool. The
    // buys themselves are read under the lock below.
    const counters = raising
      ? await this.countersOf(this.dataSource, found.listId)
      : [];

    const outcome = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ListLine);
      const line = await repo.findOne({
        where: { id: req.lineId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!line) {
        throw new NotFoundException('Line not found');
      }

      // The unit the delta was made in, against the row the lock read (plan
      // 0246, section 3.2). First, because a stale quantity in another unit
      // would name a number the caller cannot read.
      assertLineUnit(line, req.unit);

      if (req.expect !== undefined && line.quantity !== req.expect) {
        // The `from` bargain of plan 0136 section 5.3, checked against **this**
        // read and never against the caller's: a shopper moving a household's
        // demand is acting on a number they were shown, and a settle that landed
        // in between makes the gesture mean something they did not intend. A
        // delta applied on top of it would move the line silently and correctly
        // to the wrong number.
        throw new StaleQuantityException(
          'Somebody else changed this while you were looking at it',
          { messageArgs: { current: line.quantity } }
        );
      }

      const quantity = this.validateQuantity(line.quantity + req.delta);
      // The request an absolute edit of the same field would have been, so the
      // refusal a caller gets is word for word the one the PATCH gives them.
      this.authorizeEdit({ quantity }, line, permissions);
      if (underLock) {
        await underLock(manager, line);
      }

      // The row as the lock read it, which is the only state a delta can
      // honestly say it moved from.
      const before = snapshotOf(line);
      line.quantity = quantity;
      // A step asks for the line, from a row, a basket's set ask or anywhere
      // else: a step from 0 joins it to the top (backend plan 0296, target 3).
      markJoin(line, before.quantity, line.quantity, new Date());
      this.reopenAfterEdit(line, list, permissions);
      line.version += 1;

      const written = await this.writeEdit(manager, line);
      await this.changes.edited(
        manager,
        this.listRef(list),
        line.id,
        before,
        snapshotOf(written.line),
        actorOf(req)
      );

      // The buys as they stand at the lock: a settle or a revert of this line
      // takes the same lock before it writes a settlement, so none can land
      // between this read and the writes of `applied`.
      if (!raising) {
        return { written };
      }
      const absorbed = await this.absorbExtra(manager, written.line, counters);
      return {
        written,
        extra: reporting
          ? await this.reportOf(
              manager,
              absorbed,
              list.zoneId,
              before.quantity,
              written.line.quantity
            )
          : undefined,
      };
    });

    // A delta moves the quantity and nothing else (plan 0204, section 3). The
    // announcement tells every covering basket what its entries read now,
    // which is also every basket whose ask the absorption moved.
    const view = this.announce(list, outcome.written, 'moved');
    return outcome.extra ? { ...view, extra: outcome.extra } : view;
  }

  /**
   * "Count the extra" (plan 0276, section 7): lower the line by `amount`, the
   * `countable` a raise's report answered, once the person said the extra
   * covers the raise.
   *
   * Nothing is remembered about the raise, so the server cannot tell that
   * `amount` is what it answered. It holds the count to the line as the person
   * saw it: the line the lock reads must hold `expect`, or the count is
   * refused with `stale_quantity` and writes nothing (the owner's answer 2).
   * The count is then a lowering the same reader could make with the
   * stepper, under the same authorization, and it moves no `applied`: the
   * extra stays inside the ask, and the ask of every basket falls with the
   * line.
   *
   * `options.permissions` replaces the requester's own, for a caller that has
   * already decided whose they are. The basket's count passes none: it writes
   * as the basket's owner, whose permissions the access resolves.
   */
  async countExtra(
    req: CountLineExtraRequest,
    options: { permissions?: ReadonlySet<ListPermission> } = {}
  ): Promise<CountLineExtraResult> {
    requireLineUnit(req.unit);
    const amount = req.amount;
    if (!Number.isInteger(amount) || amount < 1 || amount > LINE_QUANTITY_MAX) {
      throw new ValidationException(
        `amount must be a whole number between 1 and ${LINE_QUANTITY_MAX}`,
        { messageArgs: { field: 'amount' } }
      );
    }
    if (!Number.isInteger(req.expect) || req.expect < 0) {
      throw new ValidationException('expect must be a whole number', {
        messageArgs: { field: 'expect' },
      });
    }
    if (amount > req.expect) {
      // A count can never take the line below zero, so it is refused before
      // anything is read.
      throw new ValidationException('amount must be at most expect', {
        messageArgs: { field: 'amount' },
      });
    }

    // Outside the transaction, for the reason `addQuantity` gives.
    const found = await this.listAccess.getLine(req.lineId);
    const resolved = await this.listAccess.resolve(found.listId, req.userId);
    const { list } = resolved;
    const permissions = options.permissions ?? resolved.permissions;

    const written = await this.dataSource.transaction(async (manager) => {
      const line = await this.lockLine(manager, req.lineId);
      assertLineUnit(line, req.unit);
      if (line.quantity !== req.expect) {
        throw new StaleQuantityException(
          'Somebody else changed this while you were looking at it',
          { messageArgs: { current: line.quantity } }
        );
      }
      const quantity = this.validateQuantity(line.quantity - amount);
      // Exactly as any lowering of the amount.
      this.authorizeEdit({ quantity }, line, permissions);

      const before = snapshotOf(line);
      line.quantity = quantity;
      // A count is an ask, a lowering of what the list wants that writes no
      // buy, so it goes through the join rule (backend plan 0296, target 3).
      // It only ever lowers, so it never joins.
      markJoin(line, before.quantity, line.quantity, new Date());
      this.reopenAfterEdit(line, list, permissions);
      line.version += 1;
      const saved = await this.writeEdit(manager, line);
      await this.changes.edited(
        manager,
        this.listRef(list),
        line.id,
        before,
        snapshotOf(saved.line),
        actorOf(req)
      );
      return saved;
    });

    // As any written delta: `line.updated` to the zone, and the numbers to
    // every covering basket.
    return { ...this.announce(list, written, 'moved'), counted: amount };
  }

  /**
   * The open baskets that cover a list now, each with the scope its read
   * counts buys in (plan 0275, section 3). `COVERING_BASKETS_SQL` is the
   * announcer's own audience, so a basket is counted exactly when it is told.
   *
   * `runner` is the pool, for a caller that reads before its transaction, or
   * the transaction's manager, for one that learns under the lock that it
   * raises (plan 0276, section 1): through the manager it holds no second
   * connection.
   */
  private async countersOf(
    runner: DataSource | EntityManager,
    listId: string
  ): Promise<CountingBasket[]> {
    const covering = await runner.query<CoveringBasket[]>(
      COVERING_BASKETS_SQL,
      [listId]
    );
    const counters: CountingBasket[] = [];
    for (const basket of covering) {
      if (!basket.kind) {
        continue;
      }
      counters.push({
        basketId: basket.basketId,
        ownerUserId: basket.ownerUserId,
        scope: await basketScopeOf(runner, {
          id: basket.basketId,
          kind: basket.kind,
        }),
      });
    }
    return counters;
  }

  /**
   * Take every unit bought above the ask into the ask, under the line's lock,
   * after a raise wrote the line (plan 0276, section 1). The one place that
   * absorbs.
   *
   * The buys are each counting basket's standing buys of the line in its
   * scope, read with `buysOf`, the demand's own expression, and taken oldest
   * first across every basket by `(settledAt, id)`. Each one's `applied`
   * becomes its `quantity`, so each unit raises the ask of the basket that
   * bought it.
   *
   * The baskets may have been read before the lock, so a basket that finished
   * since is dropped by the read of its buys, which keeps only open baskets:
   * the units of a trip that is over are never taken in.
   */
  private async absorbExtra(
    manager: EntityManager,
    line: ListLine,
    counters: readonly CountingBasket[]
  ): Promise<Absorbed> {
    if (counters.length === 0) {
      return NOTHING_ABSORBED;
    }
    const buys: CountedBuy[] = [];
    for (const basket of counters) {
      for (const buy of await buysOf(
        manager,
        basket.basketId,
        line,
        basket.scope,
        { openOnly: true }
      )) {
        if (buy.quantity > buy.applied) {
          buys.push({ ...buy, ownerUserId: basket.ownerUserId });
        }
      }
    }
    buys.sort(
      (a, b) =>
        a.settledAt.getTime() - b.settledAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );

    const absorption = absorbAboveAsk(buys);
    const settlements = manager.getRepository(LineSettlement);
    for (const [id, applied] of absorption.changes) {
      await settlements.update({ id }, { applied });
    }
    return { above: absorption.above, buys };
  }

  /**
   * What a raise reports about what it took in (plan 0276, section 6).
   *
   * `countable` is bounded by the raise, so a count can never take the line
   * below where it stood before the raise, and by `above`, so it never takes
   * off more than the extra covers. `from` is the quantity the lock read and
   * `to` the quantity written.
   */
  private async reportOf(
    manager: EntityManager,
    absorbed: Absorbed,
    zoneId: string,
    from: number,
    to: number
  ): Promise<AbsorbedExtra> {
    const raisedBy = Math.max(to - Math.max(from, 0), 0);
    return {
      above: absorbed.above,
      countable: Math.min(absorbed.above, raisedBy),
      buyers:
        absorbed.above === 0
          ? []
          : await this.buyersOf(manager, absorbed.buys, zoneId),
    };
  }

  /**
   * Who bought the units above the ask, as user ids, in the order of each
   * one's oldest such buy (plan 0275, section 8).
   *
   * A participant with an account is that account. A guest is the owner of
   * the basket the guest bought through, never the guest: core serves no
   * name, and a guest has no account to name.
   *
   * A user id is answered only when that user is an approved member of the
   * list's zone (amended after the plan's review): the person who reads the
   * answer is a member, and an id of anyone else would tell them which account
   * a participant of somebody's basket is, which no read serves them. Anyone
   * else, and a buy whose participant row is gone, is `null`, and every `null`
   * is one entry, at the place of the first.
   */
  private async buyersOf(
    manager: EntityManager,
    buys: readonly CountedBuy[],
    zoneId: string
  ): Promise<ExtraBuyer[]> {
    const ids = [
      ...new Set(
        buys
          .map((buy) => buy.settledByParticipantId)
          .filter((id): id is string => id !== null)
      ),
    ];
    const participants = new Map(
      (ids.length === 0
        ? []
        : await manager.getRepository(BasketParticipant).find({
            select: { id: true, kind: true, userId: true },
            where: { id: In(ids) },
          })
      ).map((row) => [row.id, row])
    );

    const accountOf = (buy: CountedBuy): string | null => {
      const participant =
        buy.settledByParticipantId === null
          ? undefined
          : participants.get(buy.settledByParticipantId);
      if (!participant) {
        return null;
      }
      return participant.kind === ParticipantKind.GUEST
        ? buy.ownerUserId
        : participant.userId;
    };
    const accounts = [
      ...new Set(buys.map(accountOf).filter((id): id is string => id !== null)),
    ];
    // One read of the zone's approved members among them, through the
    // transaction's manager, so it takes no second connection.
    const members = new Set(
      (accounts.length === 0
        ? []
        : await manager.getRepository(ZoneMembership).find({
            select: { userId: true },
            where: {
              zoneId,
              userId: In(accounts),
              status: MembershipStatus.APPROVED,
            },
          })
      ).map((row) => row.userId)
    );

    const seen = new Set<string>();
    const buyers: ExtraBuyer[] = [];
    for (const buy of buys) {
      const account = accountOf(buy);
      const userId = account !== null && members.has(account) ? account : null;
      const key = userId ?? '';
      if (!seen.has(key)) {
        seen.add(key);
        buyers.push({ userId });
      }
    }
    return buyers;
  }

  /**
   * A non zero integer, bounded in both directions (plan 0040, section 3.3).
   *
   * Zero is refused because a delta of zero is a request that means nothing and
   * is more likely a client bug than an intention. The bound is the quantity
   * ceiling rather than a number of its own, so no single call can move a line
   * further than the largest quantity a line may hold; the **resulting** quantity
   * is what {@link validateQuantity} then applies the real floor and ceiling to.
   */
  private validateDelta(delta: number): number {
    if (!Number.isInteger(delta) || delta === 0) {
      throw new ValidationException('delta must be a non zero whole number', {
        messageArgs: { field: 'delta' },
      });
    }
    if (Math.abs(delta) > LINE_QUANTITY_MAX) {
      throw new ValidationException(
        `delta must be between -${LINE_QUANTITY_MAX} and ${LINE_QUANTITY_MAX}`,
        { messageArgs: { field: 'delta' } }
      );
    }
    return delta;
  }

  /**
   * What an edit does to the line's approval (plan 0036, section 4.2; plan 0076,
   * section 4.2). Both transitions clear the approver, and a `PENDING` line stays
   * `PENDING`.
   *
   * ## `REJECTED` to `PENDING`, on any edit
   *
   * ...which is what makes a rejection a conversation rather than a dead end. On
   * **any** edit but one of the category alone ({@link movesCategoryAlone}) or of
   * the reminder alone ({@link movesReminderAlone}), both asked by
   * {@link prepareEdit}, including a quantity-only one, a delta, and one on
   * a list that auto approves: that option decides what a **new** line starts as, and a
   * rejection somebody made on purpose is not undone by an edit.
   *
   * ## `APPROVED` to `PENDING`, unless the caller decides or the list auto
   * approves
   *
   * Somebody changed what the group was asked to agree to, so the group is asked
   * again. It is the same act as the reset above, from the other side of the same
   * conversation. Two exemptions:
   *
   * - **`DECIDE` and `MANAGE`.** For `DECIDE` the reversion is ceremony, since
   *   they can approve the line again in the next request. For `MANAGE` it is
   *   worse than ceremony: `MANAGE` does not grant approval, so a list admin who
   *   does not also decide would put the line into a state they cannot get it out
   *   of (plan 0076, sections 2.1 and 2.2).
   * - **A list with `autoApproveLines` set.** Nothing re-reads that option after
   *   creation, so a line put back to `PENDING` there waits for an approval the
   *   list's owner switched off. Note the asymmetry with the rejected reset,
   *   which fires even on such a list: a rejection is a decision somebody made,
   *   and an approval on an auto approving list is not.
   *
   * One function and not two, because it is one question asked at one moment, and
   * because its two callers must not be able to answer it differently.
   * {@link addQuantity} passes the same arguments and never satisfies the second
   * condition, since {@link authorizeEdit} lets nobody but a `DECIDE` or `MANAGE`
   * holder move an approved line's quantity, and both are exempt.
   */
  private reopenAfterEdit(
    line: ListLine,
    list: ShoppingList,
    permissions: ReadonlySet<ListPermission>
  ): void {
    if (
      editReopensApproval(
        line.approvalStatus,
        list.autoApproveLines,
        permissions
      )
    ) {
      line.approvalStatus = LineApprovalStatus.PENDING;
      line.approvedByUserId = null;
    }
  }

  /**
   * Set the preferred supermarket of one line, inside the caller's transaction
   * (plan 0283), as {@link keepProductWithin} sets a product.
   *
   * The caller has locked the line and decided that the edit is allowed, which
   * for the basket is {@link editReopensApproval} answering false: this path
   * never reopens an approval, so {@link reopenAfterEdit} is not called. It does
   * not reuse {@link prepareEdit}, which would.
   *
   * It answers null when the line already holds the value: nothing is saved
   * and no version moves. Otherwise the line is saved through the caller's
   * manager with its version bumped, through {@link writeEdit} with no product
   * set, which reads what the announcement carries through the same manager.
   * The caller announces with {@link announceKeptOnList} after its commit.
   */
  async setPreferredSupermarketWithin(
    manager: EntityManager,
    line: ListLine,
    supermarketId: string | null
  ): Promise<WrittenLine | null> {
    const value = this.validateReference(
      supermarketId,
      'preferredSupermarketId'
    );
    if ((line.preferredSupermarketId ?? null) === (value ?? null)) {
      return null;
    }
    line.preferredSupermarketId = value ?? null;
    line.version += 1;
    return this.writeEdit(manager, line);
  }

  /**
   * The write half of an edit, in whatever transaction its caller opened.
   *
   * It never opens one of its own, because every caller already holds one:
   * {@link update} opens one for every edit since plan 0138 and reads the line
   * under its lock since plan 0209, and {@link addQuantity} reads under the lock
   * it writes with because a delta is computed from the row. The event is
   * returned rather than emitted, so the caller announces it after its commit,
   * as everywhere else here.
   *
   * `record` is how an operator's edit leaves a trail without this method having
   * to know whose edit it is: the row is saved through the caller's manager
   * either way, and the recording is the only thing the operator path adds (plan
   * 0077, section 8).
   */
  private async writeEdit(
    manager: EntityManager,
    line: ListLine,
    set?: { next?: string[]; adopt: string[] },
    record?: RecordLine
  ): Promise<WrittenLine> {
    const repo = manager.getRepository(ListLine);
    if (set !== undefined) {
      // An adoption with no `itemIds` rewrites the set it already holds, which is
      // the whole gesture: the products do not move, their provenance does (plan
      // 0070, section 9).
      await this.rewriteItemSet(
        manager,
        line,
        set.next ?? (await this.itemSetOf(line.id, manager)).itemIds,
        new Set(set.adopt)
      );
    }
    // Whatever the line now holds. Re-read even when the set was just written,
    // because the write decided each product's provenance and the request only
    // stated the products.
    const items = await this.itemSetOf(line.id, manager);
    // **Through the caller's manager**, like the product set above it. Reading
    // through this service's own repository would take a second connection while
    // this transaction holds one, and `addQuantity` is exactly the concurrent path
    // where that deadlocks the pool. There is nothing to gain from the other route:
    // this service never writes settlements, so both see the same rows.
    const settlements = await this.settlementsOf(line.id, manager);
    // Through the caller's manager for the same reason, and with one of its own:
    // inside a settle's transaction the manager is the only route that can see
    // the basket line the settle has just moved (plan 0052, section 3.3).
    const claim = await this.claims.claimOf(line.id, manager);

    const saved = await repo.save(line);
    await record?.(saved);
    return {
      view: toLineView(saved, items, settlements, claim),
      line: saved,
      items,
      settlements,
      claim,
    };
  }

  /** Emits what a committed write produced, and answers with its view. */
  private announce(
    list: ShoppingList,
    written: WrittenLine,
    announces: Announcer = 'here'
  ): LineView {
    this.emit(
      RealtimeEvent.LineUpdated,
      list.zoneId,
      written.line,
      written.items,
      written.settlements,
      written.claim,
      announces
    );
    return written.view;
  }

  /**
   * Which of the answers above applies to this request (0036, section 4.1; 0076,
   * section 4.1): the refusal of the edit, or null when the caller may make it.
   * {@link authorizeEdit} throws it. {@link choiceAddsNothing} asks it without
   * throwing (plan 0300, rule 5), so a choice and the quantity route cannot
   * disagree.
   *
   * Written as one method rather than inline so the branch reads in the order the
   * plan states it, and so the refusal for "you may edit this line and you tried
   * to change its quantity" is distinguishable from "you may not touch this line
   * at all". `READ` reaches neither and falls out of the write check, which is
   * worth saying twice because "can see everything" is easy to read as "can
   * correct a small thing".
   *
   * The one field an approved line withholds from a writer is its quantity, and
   * the refusal names it rather than the line, because the writer may well be
   * about to edit the content instead and that is allowed.
   *
   * ## `WRITE` governs every field but that one, on every line
   *
   * The write check sits in front of `DECIDE`, and not behind it, because
   * `DECIDE` is not a superset of `WRITE`: the two are separate entries in
   * `ListPermission` and a member can hold either without the other. A caller
   * holding `DECIDE` alone who skipped this check would be able to rewrite an
   * approved line's content, and adopt its products, while still being refused
   * that same edit on a `PENDING` one, which is the more protected state
   * granting more. Plan 0076, section 4.1 states it the other way round and is
   * what this follows: a request naming the quantity needs `DECIDE` or `MANAGE`,
   * and everything else needs `WRITE`.
   *
   * Section 2.1's `DECIDE` exemption is about the reversion in
   * {@link reopenAfterEdit}, and its argument (such a caller reaches the same end
   * state by un-approving, editing and approving again) holds only for somebody
   * who can make the edit in the first place, which is to say somebody holding
   * `WRITE` as well. A `DECIDE` holder without it cannot edit the content of a
   * `PENDING` line either, so there is no end state for the exemption to save
   * requests on.
   */
  private editRefusal(
    req: LineEdit,
    line: ListLine,
    permissions: ReadonlySet<ListPermission>
  ): ForbiddenException | null {
    if (permissions.has(ListPermission.MANAGE)) {
      return null;
    }
    const approved = line.approvalStatus === LineApprovalStatus.APPROVED;
    const decides = permissions.has(ListPermission.DECIDE);
    // The one thing `DECIDE` reaches on its own, and the reason it is asked
    // ahead of the write check rather than after it: an approved line's quantity
    // is where plan 0040's delta path arrives, and that path's caller need hold
    // nothing else. Plan 0076, section 3 keeps it exactly as it was. A request
    // naming any other field alongside the quantity drops through, so a caller
    // who may move the number but not rename the line is refused the whole
    // request rather than half of it.
    if (
      approved &&
      decides &&
      req.content === undefined &&
      req.itemIds === undefined &&
      req.adoptItemIds === undefined &&
      // Guarded as `itemIds` is (plan 0199, section 2, rule 5): a request that
      // names either one drops through to the write check.
      req.favoriteItemId === undefined &&
      req.preferredSupermarketId === undefined &&
      req.categoryId === undefined &&
      // The flag of plan 0207 is about the name, so it is guarded as the
      // content is.
      req.named === undefined &&
      // The reminder needs `WRITE`, as the content does (plan 0301 F5).
      req.reminder === undefined
    ) {
      return null;
    }
    if (!permissions.has(ListPermission.WRITE)) {
      return new ForbiddenException('You need write access to this list');
    }
    // Asked through the rule rather than restated here (plan 0131): the basket
    // asks the same question of the same person, and two copies of it are two
    // things to keep in step. The answer is identical to the test this replaced,
    // `approved && !decides`, because `MANAGE` returned above and the `WRITE`
    // an unapproved line needs was checked immediately above it.
    //
    // The estimate of one piece is guarded as the quantity is (plan 0299 F6).
    if (
      (req.quantity !== undefined || req.pieceEstimate !== undefined) &&
      !canChangeDemand(permissions, line.approvalStatus)
    ) {
      return new ForbiddenException(
        'Only somebody who can approve lines can change the quantity of an approved line. Change something else on it first, which puts it back to pending'
      );
    }
    return null;
  }

  /** Refuse an edit this caller may not make ({@link editRefusal}). */
  private authorizeEdit(
    req: LineEdit,
    line: ListLine,
    permissions: ReadonlySet<ListPermission>
  ): void {
    const refusal = this.editRefusal(req, line, permissions);
    if (refusal !== null) {
      throw refusal;
    }
  }

  /**
   * Approve, reject or un-approve a line (plan 0007, section 2). `DECIDE`.
   *
   * It used to ask for a zone `OWNER` or `ADMIN`, which made approval a property
   * of the **group** rather than of the list and therefore impossible to delegate
   * (plan 0036, section 1.2). The person who actually walks the aisle is exactly
   * the person who should be allowed to say "yes, that one goes in", and they
   * could previously only be allowed to by being made an admin of the whole
   * group. Group staff still reach it, because they hold `DECIDE` on every list
   * in their zone by derivation.
   */
  async setApproval(req: SetLineApprovalRequest): Promise<LineView> {
    const line = await this.listAccess.getLine(req.lineId);
    const list = await this.listAccess.requireDecide(line.listId, req.userId);
    return this.applyApproval(
      line,
      list,
      req.approvalStatus,
      req.userId,
      this.plainWriter(),
      actorOf(req)
    );
  }

  /**
   * Approve, reject or un-approve a line, for an operator (plan 0077, section
   * 5.2).
   *
   * `approvedByUserId` is **null** whichever way the decision goes, for the
   * reason `MembershipService.approveAsOperator` writes null into its own: an
   * operator is not a member of the zone, every other reader treats that column
   * as a `users.id`, and an admin's id there resolves to nothing. Who decided is
   * the audit row's answer rather than the line's.
   */
  async setApprovalAsOperator(
    listId: string,
    lineId: string,
    status: LineApprovalStatus,
    actorId: string
  ): Promise<LineView> {
    const { line, list } = await this.loadLineOfList(listId, lineId);
    const before = { ...line };
    return this.applyApproval(
      line,
      list,
      status,
      null,
      this.auditedWriter(actorId, before),
      operatorActor(actorId)
    );
  }

  /**
   * Write a decision, and the change it is (plan 0138, section 4).
   *
   * **The member's path opens a transaction now**, where it used to save the row
   * through a callback and nothing else. A decision moves what the list asks for
   * as far as a basket is concerned, so it leaves a change, and the change has to
   * commit with it. The operator's path was already inside one.
   */
  private async applyApproval(
    line: ListLine,
    list: ShoppingList,
    status: LineApprovalStatus,
    approvedByUserId: string | null,
    writer: LineWriter,
    actor: LineChangeActor
  ): Promise<LineView> {
    const saved = await writer.transaction(async (manager, record) => {
      // **The line is read again under the lock** (plan 0294), as an edit reads
      // it since plan 0209. The object read outside answered the access check
      // and nothing else. A `save` writes every column that differs from the
      // row, so a save of that object wrote back a quantity somebody changed in
      // between, with no change row for it, and amount rows are kept for good.
      const locked = await this.lockLine(manager, line.id);
      const before = snapshotOf(locked);
      locked.approvalStatus = status;
      locked.approvedByUserId =
        status === LineApprovalStatus.PENDING ? null : approvedByUserId;
      locked.version += 1;
      const saved = await manager.getRepository(ListLine).save(locked);
      await record?.(saved);
      await this.changes.edited(
        manager,
        this.listRef(list),
        saved.id,
        before,
        snapshotOf(saved),
        actor
      );
      return saved;
    });
    // After the commit, through the pooled repositories: the transaction is over,
    // so there is no second connection held against it here.
    const [items, settlements, claim] = await Promise.all([
      this.itemSetOf(saved.id),
      this.settlementsOf(saved.id),
      this.claims.claimOf(saved.id),
    ]);
    this.emit(
      RealtimeEvent.LineUpdated,
      list.zoneId,
      saved,
      items,
      settlements,
      claim
    );
    return toLineView(saved, items, settlements, claim);
  }

  /**
   * Reorder the lines of a list (plan 0007, section 2). `WRITE`. Rewrites each
   * line's position to its index in `orderedLineIds` and bumps its version.
   *
   * Only those two columns are written (plan 0294). The lines are read outside
   * the transaction and unlocked, and a `save` of them wrote every column that
   * had moved since, a quantity included: the old amount came back with no
   * change row for it.
   */
  async reorder(req: ReorderLinesRequest): Promise<{ listId: string }> {
    const list = await this.listAccess.requireWrite(req.listId, req.userId);
    const lines = await this.lines.find({ where: { listId: req.listId } });
    const byId = new Map(lines.map((l) => [l.id, l]));
    if (req.orderedLineIds.some((id) => !byId.has(id))) {
      throw new ValidationException('The order references an unknown line');
    }

    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ListLine);
      let position = 1;
      for (const id of req.orderedLineIds) {
        await repo.update(
          { id, listId: req.listId },
          { position: position++, version: () => '"version" + 1' }
        );
      }
    });

    this.events.emit(
      RealtimeEvent.LineReordered,
      list.zoneId,
      {
        listId: req.listId,
        orderedLineIds: req.orderedLineIds,
      },
      req.listId
    );
    return { listId: req.listId };
  }

  /**
   * Delete a line (plan 0007, section 2; plan 0036, section 4.1).
   *
   * `MANAGE` deletes any line. `WRITE` deletes a `PENDING` or `REJECTED` line
   * on every list, and an `APPROVED` line on a list that approves lines by
   * itself (plan 0196, section 4). `DECIDE` alone deletes nothing.
   *
   * The refusal protects an agreement: a writer cannot quietly remove a line
   * that somebody with `DECIDE` approved. A list admin can, because somebody
   * has to be able to remove an approved line that should never have existed,
   * which includes a remainder somebody minds (plan 0037, section 4.2).
   *
   * On a list with `autoApproveLines` on, nobody agreed to anything. Each new
   * line starts approved, and the status says only that the list asks for no
   * approval. The refusal there stopped a writer from removing their own
   * mistake, so it does not apply. Who edits a line and who changes its
   * quantity did not change with that plan.
   *
   * Since plan 0132 it is a **soft** delete. The row stays, marked, and keeps its
   * `line_settlements` rows; {@link removeLineContents} takes everything else
   * away in the same transaction. Nothing a client can see changes: no read
   * serves a deleted line, and `line.deleted` carries what it always did.
   */
  async delete(req: DeleteLineRequest): Promise<{ id: string }> {
    const line = await this.listAccess.getLine(req.lineId);
    const { list, permissions } = await this.listAccess.resolve(
      line.listId,
      req.userId
    );
    if (!permissions.has(ListPermission.MANAGE)) {
      if (
        line.approvalStatus === LineApprovalStatus.APPROVED &&
        !list.autoApproveLines
      ) {
        throw new ForbiddenException(
          'This line was approved on a list that asks for approval, so only an admin of this list can delete it'
        );
      }
      if (!permissions.has(ListPermission.WRITE)) {
        throw new ForbiddenException('You need write access to this list');
      }
    }
    return this.applyLineDeletion(line, list, actorOf(req), (row, record) =>
      this.dataSource.transaction(async (manager) => {
        await this.removeLineContents(manager, row.id, req.userId, () =>
          manager.getRepository(ListLine).softDelete({ id: row.id })
        );
        await record(manager);
      })
    );
  }

  /**
   * Delete a line, for an operator (plan 0077, section 5.2).
   *
   * No approval branch, because the branch above is about which permission the
   * caller holds and an operator edits with `MANAGE`, which reaches an approved
   * line. That is the same answer a list admin gets, and it is the case the
   * asymmetry exists for: somebody has to be able to remove an approved line that
   * should never have existed.
   */
  async deleteAsOperator(
    listId: string,
    lineId: string,
    actorId: string
  ): Promise<{ id: string }> {
    const { line, list } = await this.loadLineOfList(listId, lineId);
    return this.applyLineDeletion(
      line,
      list,
      operatorActor(actorId),
      (row, record) =>
        this.audit.write(actorId, async (tx) => {
          // No `deletedByUserId`: the column names a member, and the trail this
          // write lands in is where an operator's name is kept (plan 0132).
          await this.removeLineContents(tx.manager, row.id, null, () =>
            tx.softDelete(ListLine, row)
          );
          await record(tx.manager);
        })
    );
  }

  /**
   * Everything a deleted line owned apart from its purchases (plan 0132,
   * section 2).
   *
   * This is today's cascade with one table taken out of it. `comment_audio`
   * follows its comment by cascade, so the three deletes here reach four tables,
   * and `line_settlements` is the one that stays: spend, a person's history and
   * a basket's removed row are all drawn from it.
   *
   * The row is left consistent with what it lost. `itemSetHash` and
   * `productGroupId` go to null, so no index and no group sync ever treats a
   * deleted line as holding products or following a group. `quantity`,
   * `approvalStatus`, `position` and `version` are left exactly as they were:
   * `version` is not bumped, because nothing reconciles against a deleted line.
   *
   * The row is locked first. A line deleted a moment ago answers "Line not
   * found", which is what a second delete of it has to say.
   *
   * `mark` is the call that writes `deletedAt`, and it is the caller's because
   * the two delete paths mark differently: a member's is a plain `softDelete`,
   * an operator's is the audited one, which records what the row said. It is
   * **the only** call in either path that writes that column.
   *
   * It runs **before** the update rather than after it, which is not the order
   * section 6 of the plan lists. `ck_list_lines_deleted_by` refuses a
   * `deletedByUserId` on a row whose `deletedAt` is still null, so a standing
   * line cannot be given a deleter and the mark has to land first. The
   * constraint is the stricter of the two statements, and it is the one worth
   * keeping: it is what makes a deleter impossible to leave behind on a line
   * that stands.
   */
  private async removeLineContents(
    manager: EntityManager,
    lineId: string,
    deletedByUserId: string | null,
    // Whatever the two calls answer with: one hands back an `UpdateResult` and
    // the other nothing, and neither is read.
    mark: () => Promise<unknown>
  ): Promise<void> {
    const locked = await manager.getRepository(ListLine).findOne({
      where: { id: lineId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!locked) {
      throw new NotFoundException('Line not found');
    }

    await manager.getRepository(LineComment).delete({ lineId });
    await manager.getRepository(ListLineItem).delete({ lineId });
    await manager.getRepository(ListLineGroupRemoval).delete({ lineId });

    await mark();

    // An ordinary `update`, which is not filtered by the soft delete column, so
    // it reaches the row the line above has just marked.
    await manager.getRepository(ListLine).update(
      { id: lineId },
      {
        itemSetHash: null,
        productGroupId: null,
        // A line with no products has no favourite (plan 0199, section 2, rule
        // 2). The chain stays, because only an update clears it.
        favoriteItemId: null,
        // And it is named (plan 0207, section 1.2, rule 1).
        named: true,
        deletedByUserId,
      }
    );
  }

  /**
   * The two deletes' shared half: the removal, its change row and the event.
   *
   * `remove` is handed a `record` it must call **inside** its own transaction
   * (plan 0138, section 4). Both callers open one, so the soft delete of plan
   * 0132 and the change that says the line went commit together or not at all: a
   * basket that was told a line was removed and found it still there would draw a
   * disabled row over a row that is still being shopped.
   */
  private async applyLineDeletion(
    line: ListLine,
    list: ShoppingList,
    actor: LineChangeActor,
    remove: (
      line: ListLine,
      record: (manager: EntityManager) => Promise<void>
    ) => Promise<void>
  ): Promise<{ id: string }> {
    // Read before the removal, and kept that way. Neither delete strips the
    // object any more, but the two ids the event carries are read from the line
    // as it stood, which is the only state either of them is certain to have.
    const { id, listId } = line;
    // The same reasoning for the snapshot: `removeLineContents` nulls columns on
    // the row, and the change says what the list was asking for when it went.
    const went = snapshotOf(line);
    await remove(line, (manager) =>
      this.changes.deleted(manager, this.listRef(list), { id, ...went }, actor)
    );
    this.events.emit(
      RealtimeEvent.LineDeleted,
      list.zoneId,
      { id, listId },
      listId
    );
    // A deleted line is a row that leaves every basket covering the list (plan
    // 0139, section 3).
    void this.baskets.linesChanged(listId, [id]);
    return { id };
  }

  /**
   * List a list's lines (plan 0007, section 3). `READ`. Cursor paginated and
   * orderable; the default order is `joined`, newest join first (backend plan
   * 0296, target 6). `position` is still served to a bundle that names it.
   */
  async list(req: ListLinesRequest): Promise<LinePage> {
    await this.listAccess.requireRead(req.listId, req.userId);
    const order = this.resolveOrder(req.order);
    const limit = clampPageSize(req.limit);
    const cursor = decodeCursor(req.cursor) as LineCursor | undefined;

    const qb = this.lines
      .createQueryBuilder('l')
      .where('l."listId" = :listId', { listId: req.listId })
      .take(limit + 1);

    this.applyOrder(qb, order, cursor);

    const rows = await qb.getMany();
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const pageIds = page.map((line) => line.id);
    // Three queries for the page, not three per row: the product sets, the
    // settlement summary two of the indicators are drawn from, and the live
    // baskets the third one is (plan 0052, section 4). This is the read that
    // makes the claim survive a reconnect, so a phone that was asleep while
    // somebody generated a basket draws the same row as one that was watching.
    // A fourth for the comment counts (plan 0214, section 2), which only this
    // read answers: a line event carries null there.
    const [sets, settlements, claims, comments] = await Promise.all([
      this.itemSetsOfMany(pageIds),
      this.settlementsOfMany(pageIds),
      this.claims.claimsOf(pageIds),
      this.commentCountsOfMany(pageIds),
    ]);
    const items = page.map((line) =>
      toLineView(
        line,
        sets.get(line.id) ?? EMPTY_LINE_ITEM_SET,
        settlements.get(line.id) ?? NO_LINE_SETTLEMENTS,
        claims.get(line.id) ?? NO_LINE_CLAIM,
        comments.get(line.id) ?? 0
      )
    );
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor({
            order,
            value: this.cursorValue(order, last),
            id: last.id,
          })
        : null;

    return { items, nextCursor };
  }

  private resolveOrder(order?: string): LineOrder {
    return order === 'created' || order === 'updated' || order === 'position'
      ? order
      : 'joined';
  }

  private applyOrder(
    qb: SelectQueryBuilder<ListLine>,
    order: LineOrder,
    cursor?: LineCursor
  ): void {
    if (order === 'created') {
      qb.orderBy('l.createdAt', 'DESC').addOrderBy('l.id', 'DESC');
      if (cursor) {
        qb.andWhere('(l."createdAt", l.id) < (:cv, :cid)', {
          cv: cursor.value,
          cid: cursor.id,
        });
      }
    } else if (order === 'updated') {
      qb.orderBy('l.updatedAt', 'DESC').addOrderBy('l.id', 'DESC');
      if (cursor) {
        qb.andWhere('(l."updatedAt", l.id) < (:cv, :cid)', {
          cv: cursor.value,
          cid: cursor.id,
        });
      }
    } else if (order === 'joined') {
      // `joinedAt` holds milliseconds, so the ISO cursor is exact (backend
      // plan 0296, target 1) and two lines of one millisecond page by id.
      qb.orderBy('l.joinedAt', 'DESC').addOrderBy('l.id', 'DESC');
      if (cursor) {
        qb.andWhere('(l."joinedAt", l.id) < (:cv, :cid)', {
          cv: cursor.value,
          cid: cursor.id,
        });
      }
    } else {
      // The frozen order of bundles older than velista 0223 (target 9).
      qb.orderBy('l.position', 'ASC').addOrderBy('l.id', 'ASC');
      if (cursor) {
        qb.andWhere('(l.position, l.id) > (:cv, :cid)', {
          cv: Number(cursor.value),
          cid: cursor.id,
        });
      }
    }
  }

  private cursorValue(order: LineOrder, line: ListLine): string {
    if (order === 'created') {
      return line.createdAt.toISOString();
    }
    if (order === 'updated') {
      return line.updatedAt.toISOString();
    }
    if (order === 'joined') {
      return line.joinedAt.toISOString();
    }
    return String(line.position);
  }
}

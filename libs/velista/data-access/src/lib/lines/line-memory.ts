import { inject, Injectable, Injector, signal } from '@angular/core';
import {
  addAmount,
  ALSO_ON_MAX_LISTS,
  AUTOMATIC_REMINDER,
  compareLineOrder,
  convertLineQuantity,
  defaultPaidFor,
  foldName,
  inLineOrder,
  joinedNow,
  joinsList,
  LINE_ITEM_SET_MAX,
  LINE_QUANTITY_MAX,
  LINE_QUANTITY_MIN,
  REMINDER_DAYS_MAX,
  REMINDER_DAYS_MIN,
  reminderAfter,
  renameMeets,
  type AbsorbedExtra,
  type AddLineOptions,
  type AlsoOnPlaceVm,
  type AlsoOnVm,
  type HeldLine,
  type ItemList,
  type ItemLists,
  type Line,
  type LineApprovalStatus,
  type LineOrder,
  type LineReminderChange,
  type LineSettlement,
  type LineUnit,
  type ListPermission,
  type Page,
  type PieceEstimate,
  type SettleLineOptions,
  type SettlementOutcome,
} from '@portfolio/velista/models';
import {
  CATALOG_SERVICE,
  type CatalogServiceI,
} from '../catalog/catalog-service';
import { GatewayError } from '../errors';
import { ListMemory } from '../lists/list-memory';
import { ZoneMemory } from '../zones/zone-memory';
import type {
  LineAddResult,
  LineServiceI,
  LineUpdateResult,
} from './line-service';
import { landMemoryAdd, mayChangeMemoryAmount } from './memory-add';
import { SEED_LINES } from './static-line-data';

/**
 * Lines, in memory. Asked for by name, never a default.
 *
 * This is the fake the whole list screen is built and tested against, and it exists
 * because section 3 has fourteen states that cannot all be produced against a live
 * gateway without several accounts, a second browser and a deliberately broken
 * network. Every one of them is reachable here in one call.
 *
 * It models the two things that make this screen unlike the others:
 *
 * - **`version` really increments**, on every write, so the overwritten branch of
 *   `Mutations.run` can be provoked deterministically rather than raced for.
 * - **Positions are integers with gaps**, exactly as deletes leave them on the server.
 *
 * ## It refuses what the server would refuse
 *
 * Since plan 0030 section 9. Every write asks `ListMemory.permissionsFor` and throws the
 * same `GatewayError` the gateway's refusal arrives as, because the states worth
 * exercising, a `WRITE`-only caller and a `DECIDE`-only caller, are exactly the ones
 * that cost four accounts and a share sheet to reach for real. `ListMemory` owns the
 * answer rather than this class recomputing it, so a line write and a list write cannot
 * disagree about who the caller is.
 *
 * It also creates a line with the approval the server would give it (backend plan 0037,
 * section 2), which is what lets the optimistic placeholder be checked against something
 * rather than against a guess.
 *
 * One thing it cannot do: this fake emits no events, so the remainder line a quantity
 * reduction splits off (backend plan 0037, section 4) appears on the next read rather
 * than arriving as `line.added`. That is a limit of the fake and not of the rule, and it
 * is worth knowing before reading a spec that reloads to see it.
 */
@Injectable()
export class LineMemory implements LineServiceI {
  private readonly _lists = inject(ListMemory);
  // For the one read that names a zone as well as a list (plan 0053, section 3). The
  // real gateway composes both names itself; here they live in two fakes.
  private readonly _zones = inject(ZoneMemory);
  // For the catalog, asked only when an add meets a line of another unit.
  private readonly _injector = inject(Injector);

  private readonly _byList = signal<ReadonlyMap<string, readonly Line[]>>(
    new Map(Object.entries(SEED_LINES))
  );

  /**
   * Every settlement anybody has written in this session, newest first.
   *
   * **Seeded empty, on purpose.** The seeded lines carry a `boughtCount` and a last
   * outcome, which is what draws their indicators, but no rows behind those numbers,
   * so a line page opened cold shows its indicator and an empty history. That is not
   * an oversight, it is exactly what the real migration did: backend plan 0047
   * section 8 backfills no settlements, because there is nobody to attribute them to
   * and no date to give them. A fixture that invented a plausible history would be
   * the one thing the migration deliberately refused to do.
   */
  private _settlements: readonly LineSettlement[] = [];

  /**
   * Set to refuse the next write with this code, so a spec can drive the failed and
   * read only paths without a network. Cleared once it has fired, because a failure
   * that stays armed makes the next assertion in the same spec fail for the wrong
   * reason.
   */
  private _nextWriteFails: GatewayError['code'] | null = null;

  async listLines(
    listId: string,
    options?: { cursor?: string; limit?: number; order?: LineOrder }
  ): Promise<Page<Line>> {
    // READ is genuinely everything a reader gets, lines included (backend plan 0036,
    // section 4.3), so this is the only gate on the read path.
    this._require(listId, 'READ');

    const ordered = order(this._lines(listId), options?.order ?? 'joined');
    const limit = options?.limit ?? 100;
    const start =
      options?.cursor === undefined ? 0 : Number(options.cursor) || 0;
    const slice = ordered.slice(start, start + limit);
    const end = start + slice.length;

    return {
      items: slice,
      nextCursor: end < ordered.length ? String(end) : null,
    };
  }

  /**
   * Put something on the list. `WRITE`, and the approval is decided here.
   *
   * The three rules of backend plan 0037 section 2, in their order. The adder holding
   * `DECIDE` is the one that matters most, because it is the fix for the approve button
   * that used to flash on the adder's own line: they are the person the approval would
   * have been asked of, and adding the line is them giving it. Auto-approve is second and
   * leaves the approver **null**, which is the honest record that nobody decided.
   *
   * Nothing here has ever been bought, in all three, because a line cannot acquire a
   * history in the same breath as being created.
   */
  /**
   * The add that says what it did. Unlike {@link addLine} it models where an add
   * lands, as backend `0300` resolves it ({@link landMemoryAdd}).
   *
   * The matches it lands on: for a product add, the lines of its unit of the same
   * name, of exactly the same products, or holding every product of the add. With
   * none of its unit, the lines of another unit it converts to (backend `0299`, E5),
   * and `line_unit_differs` when it converts to none, or not to the line the person
   * chose. For typed words, every line of
   * the name, in any unit and any category, with a product or without. Never a
   * turned down line, first on the list first (backend `0296`, target 7).
   */
  async addLineResult(
    listId: string,
    content: string,
    quantity?: number,
    itemIds?: readonly string[],
    named?: false,
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<LineAddResult> {
    const permissions = this._require(listId, 'WRITE');
    const decides =
      permissions.includes('DECIDE') || permissions.includes('MANAGE');

    const products = (itemIds ?? []).length > 0;
    const matches: readonly AddTarget[] = products
      ? await this._productAddTargets(
          listId,
          content,
          itemIds ?? [],
          named,
          unit ?? 'UNIT',
          quantity ?? addAmount(unit ?? 'UNIT'),
          quantity !== undefined,
          options?.intoLineId
        )
      : this._typedAddTargets(listId, content).map((line) => ({
          line,
          converted: null,
        }));
    const landing = landMemoryAdd(
      matches.map(({ line, converted }) => ({
        ...line,
        converted,
        amountIsTheirs: mayChangeMemoryAmount(decides, line.approvalStatus),
      })),
      { ...options, content, quantity, unit, typed: !products }
    );

    if (landing.kind === 'create') {
      const line = await this.addLine(
        listId,
        content,
        quantity,
        itemIds,
        named,
        options,
        unit
      );
      return { line, merged: false, outcome: 'created', alreadyOnList: [] };
    }

    this._maybeFail();
    const lineOf = (id: string) =>
      this._lines(listId).find((held) => held.id === id) as Line;
    const only = lineOf(landing.lineId);
    if (landing.kind === 'met') {
      // Nothing is written and nothing is versioned.
      return {
        line: only,
        merged: true,
        outcome: 'alreadyOnList',
        alreadyOnList: landing.lineIds.map(lineOf),
      };
    }
    const raised: Line = {
      ...only,
      quantity: landing.quantity,
      // An add asks for the line, so a raise from 0 joins it (backend `0296`).
      ...(joinsList(only.quantity, landing.quantity)
        ? { joinedAt: joinedNow(this._lines(listId)) }
        : {}),
      version: only.version + 1,
    };
    this._write(
      listId,
      this._lines(listId).map((held) => (held.id === raised.id ? raised : held))
    );
    return {
      line: raised,
      merged: true,
      outcome: 'raised',
      alreadyOnList: [],
      // Zeros, as for a raise by delta: the fixture bought nothing above an ask.
      ...(options?.reportExtra === true
        ? { extra: { above: 0, countable: 0, buyers: [] } }
        : {}),
    };
  }

  /**
   * The lines a product add meets in its own unit, first on the list first (backend
   * `0260`, the matches of an add): its identity lines, by the backend's
   * `lineIdentities` ({@link lineIdentities} below), and every line that holds every
   * product of the add. A free text line of the same name is no match, and neither
   * is a line of that name that holds other products.
   *
   * With no line of its own unit it meets every line of another unit the amount
   * converts to, through the catalog or that line's estimate, each with the
   * converted amount. Throws the refusal the server sends when it converts to none,
   * and when it does not convert to the chosen line, whatever other line it converts
   * to (backend `0299`, section 5.3). An add that states its amount gets the same
   * refusal for a chosen line that converts to nothing beside a line of its own unit.
   */
  private async _productAddTargets(
    listId: string,
    content: string,
    itemIds: readonly string[],
    named: false | undefined,
    unit: LineUnit,
    quantity: number,
    stated: boolean,
    intoLineId: string | undefined
  ): Promise<readonly AddTarget[]> {
    const own = lineIdentities({
      content,
      // `namedOnAdd`: an add that holds products is named unless it says not.
      named: named !== false,
      itemIds,
      productGroupId: null,
    });
    const met = this._lines(listId)
      .filter(
        (held) =>
          held.approvalStatus !== 'REJECTED' &&
          (lineIdentities(held).some((key) => own.includes(key)) ||
            itemIds.every((id) => held.itemIds.includes(id)))
      )
      .sort(compareLineOrder);
    const inUnit = met.filter((held) => (held.unit ?? 'UNIT') === unit);
    const chosen = met.find((held) => held.id === intoLineId);
    if (inUnit.length === 0 && met.length > 0) {
      const converting = await this._convertedTo(met, itemIds, unit, quantity);
      const chosenConverts =
        chosen === undefined ||
        converting.some(({ line }) => line.id === chosen.id);
      if (converting.length > 0 && chosenConverts) {
        return converting;
      }
      throw this._unitDiffers(chosen ?? met[0], unit);
    }
    if (
      stated &&
      chosen !== undefined &&
      (chosen.unit ?? 'UNIT') !== unit &&
      (await this._convertedTo([chosen], itemIds, unit, quantity)).length === 0
    ) {
      throw this._unitDiffers(chosen, unit);
    }
    return inUnit.map((line) => ({ line, converted: null }));
  }

  /** The server's refusal of an add in `unit` that does not convert to `line`. */
  private _unitDiffers(line: Line, unit: LineUnit): GatewayError {
    return new GatewayError({
      code: 'line_unit_differs',
      status: 409,
      correlationId: `memory-${Math.random().toString(36).slice(2, 10)}`,
      detail: 'produced by LineMemory, no request was sent',
      details: {
        line: {
          lineId: line.id,
          content: line.content,
          unit: line.unit,
          quantity: line.quantity,
        },
        unit,
        index: null,
      },
    });
  }

  /**
   * The lines an amount converts to, in the order given, each with the amount in
   * its own unit. The first product of the add that converts decides, and a catalog
   * that does not answer converts nothing, as on the server.
   */
  private async _convertedTo(
    lines: readonly Line[],
    itemIds: readonly string[],
    unit: LineUnit,
    quantity: number
  ): Promise<readonly AddTarget[]> {
    // The sizes of the add's products, as the gateway reads them for core (backend
    // `0299`, section 5.2).
    const catalog = this._injector.get<CatalogServiceI>(CATALOG_SERVICE);
    const products = (await catalog.itemsByIds(itemIds)) ?? [];
    return lines.flatMap((line) => {
      for (const itemId of itemIds) {
        const product = products.find((item) => item.id === itemId);
        const converted =
          product === undefined
            ? null
            : convertLineQuantity(
                quantity,
                unit,
                line.unit ?? 'UNIT',
                product,
                line.pieceEstimate ?? null
              );
        if (converted !== null) {
          return [{ line, converted: converted.quantity }];
        }
      }
      return [];
    });
  }

  /**
   * The lines a typed add meets, first on the list first (backend `0300`): every line
   * of the name, in any unit and any category, with a product or without.
   */
  private _typedAddTargets(listId: string, content: string): readonly Line[] {
    const typed = foldName(content);
    return this._lines(listId)
      .filter(
        (held) =>
          held.approvalStatus !== 'REJECTED' && foldName(held.content) === typed
      )
      .sort(compareLineOrder);
  }

  async addLine(
    listId: string,
    content: string,
    quantity?: number,
    itemIds?: readonly string[],
    named?: false,
    // Read by `addLineResult`, the add that models where a line lands. This one
    // always makes a line, in the category the add states.
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<Line> {
    const permissions = this._require(listId, 'WRITE');
    this._maybeFail();

    const caller = this._lists.callerUserId();
    const decides = permissions.includes('DECIDE');
    const auto = this._lists.listById(listId)?.autoApproveLines === true;

    const existing = this._lines(listId);
    const line: Line = {
      id: newId(),
      listId,
      content,
      // The two rules of backend `0207`, section 1.2: a line with no product is
      // named whatever the add says, and an add with no flag names the line.
      named: named !== false || (itemIds ?? []).length === 0,
      // One step of its unit when the add states no amount (backend `0260`, A2).
      quantity: quantity ?? addAmount(unit ?? 'UNIT'),
      // Absent is a count, as on the server (backend `0246`, section 3.2).
      unit: unit ?? 'UNIT',
      itemIds: [...(itemIds ?? [])],
      // A hand made set. The composer sends the products a group offered rather
      // than the group itself, and this fake does not model the binding a real
      // `line.add` would take (backend plan 0070, section 9): nothing on the client
      // creates one, so a fake that invented one would put a `Keep` control on a
      // subscription no server would agree exists.
      productGroupId: null,
      groupItemIds: [],
      favoriteItemId: null,
      preferredSupermarketId: null,
      // A line is created, then told (backend `0299`, section 3.2).
      pieceEstimate: null,
      categoryId: options?.categoryId ?? null,
      reminder: AUTOMATIC_REMINDER,
      // One past the highest, as the server still writes it for older bundles
      // (backend `0296`, target 9). Nothing here reads it for order.
      position: existing.reduce((top, l) => Math.max(top, l.position), 0) + 1,
      // Joined now, and drawn first (backend `0296`, target 2).
      joinedAt: joinedNow(existing),
      approvalStatus: decides || auto ? 'APPROVED' : 'PENDING',
      boughtCount: 0,
      lastSettlementOutcome: null,
      // Nothing can be in a basket a moment after it was typed, and the seed puts
      // nothing in one either (backend plan 0052).
      claimed: false,
      claimedByUserId: null,
      createdByUserId: caller,
      approvedByUserId: decides ? caller : null,
      version: 1,
    };

    this._write(listId, [...existing, line]);
    return line;
  }

  /**
   * Change what a line says, or how many.
   *
   * Three different answers on an approved line, the server's since backend plan 0076.
   * `WRITE` may change every field but the quantity, and the edit puts the line back to
   * `PENDING` so the group is asked again. `DECIDE` may change the quantity on its own,
   * which is the one thing a person in the aisle learns that the list did not know.
   * `MANAGE` may change any field of any line and the line keeps its approval.
   *
   * One further rule rides on the same call: editing a `REJECTED` line puts it back to
   * `PENDING` and clears the approver, on any edit and on any list, which is what makes a
   * rejection a conversation rather than a dead end.
   *
   * **Lowering the quantity no longer splits off a remainder.** Plan 0037 wrote the
   * shortfall to a second `NOT_AVAILABLE` line; with no trip status that row would be an
   * ordinary approved line at the shortfall quantity, which the list would immediately
   * count as wanted again. What a shopper found is a settlement now, and lowering a
   * quantity is the primary gesture on this page rather than a report from a shop.
   */
  async updateLine(
    lineId: string,
    changes: {
      content?: string;
      named?: false;
      quantity?: number;
      unit?: LineUnit;
      itemIds?: readonly string[];
      adoptItemIds?: readonly string[];
      favoriteItemId?: string | null;
      preferredSupermarketId?: string | null;
      pieceEstimate?: PieceEstimate | null;
      categoryId?: string | null;
      reminder?: LineReminderChange;
      confirmMerge?: boolean;
      reportExtra?: boolean;
      allowSameName?: boolean;
    }
  ): Promise<LineUpdateResult> {
    // Two opposite answers to one question (backend `0293`).
    if (changes.allowSameName === true && changes.confirmMerge === true) {
      throw memoryFailure('validation_failed', 400);
    }
    const line = this._lineOrThrow(lineId);
    const permissions = this._permissionsFor(line.listId);
    const approved = line.approvalStatus === 'APPROVED';

    const manages = permissions.includes('MANAGE');
    const decides = permissions.includes('DECIDE');
    const quantityOnly =
      changes.content === undefined &&
      changes.named === undefined &&
      changes.itemIds === undefined &&
      changes.adoptItemIds === undefined &&
      changes.favoriteItemId === undefined &&
      changes.preferredSupermarketId === undefined &&
      changes.categoryId === undefined &&
      changes.reminder === undefined;
    // The category alone is not a new question for the approver (backend `0297`,
    // target 8), nor is the reminder (backend `0301`), so an approved line and a
    // rejected one stay as they are.
    const written = Object.entries(changes)
      .filter(([, value]) => value !== undefined)
      .map(([field]) => field);
    const asksNobody =
      written.length === 1 &&
      (written[0] === 'categoryId' || written[0] === 'reminder');
    if (!manages && !(approved && decides && quantityOnly)) {
      if (!permissions.includes('WRITE')) {
        throw memoryFailure('forbidden', 403);
      }
      // The estimate follows the amount (backend `0299`, F6).
      if (
        (changes.quantity !== undefined ||
          changes.pieceEstimate !== undefined) &&
        approved &&
        !decides
      ) {
        throw memoryFailure('forbidden', 403);
      }
    }
    // A writer's edit to an approved line asks the group again (backend plan
    // 0076), unless the caller decides or manages or the list approves by itself.
    const reopens =
      !asksNobody &&
      (line.approvalStatus === 'REJECTED' ||
        (approved &&
          !decides &&
          !manages &&
          this._lists.listById(line.listId)?.autoApproveLines !== true));

    // A floor of **zero**, which moved there with the trip status (backend plan
    // 0047). Zero is the household saying it is stocked rather than an empty line
    // waiting to be deleted, so it is the stepper's ordinary floor and not a refusal.
    if (
      changes.quantity !== undefined &&
      (changes.quantity < LINE_QUANTITY_MIN ||
        changes.quantity > LINE_QUANTITY_MAX)
    ) {
      throw memoryFailure('validation_failed', 400);
    }

    // The cap as the server states it (backend plan 0070, section 7.1): a bound on
    // what a person may **grow** the set to, and not on its size. A line the
    // catalog's own sync has carried past the cap can still be shrunk, which is why
    // the rule is written against the current length rather than the constant alone.
    if (
      changes.itemIds !== undefined &&
      changes.itemIds.length > Math.max(LINE_ITEM_SET_MAX, line.itemIds.length)
    ) {
      throw memoryFailure('validation_failed', 400);
    }

    // The favourite is one of the products, as the set stands after this same
    // update (backend plan 0199, section 2, rule 1).
    if (
      typeof changes.favoriteItemId === 'string' &&
      !(changes.itemIds ?? line.itemIds).includes(changes.favoriteItemId)
    ) {
      throw memoryFailure('validation_failed', 400);
    }

    if (changes.pieceEstimate != null) {
      const { amount } = changes.pieceEstimate;
      if (
        !Number.isInteger(amount) ||
        amount < 1 ||
        amount > LINE_QUANTITY_MAX
      ) {
        throw memoryFailure('validation_failed', 400);
      }
    }

    const { days, amount } = changes.reminder ?? {};
    if (
      (days != null && !within(days, REMINDER_DAYS_MIN, REMINDER_DAYS_MAX)) ||
      (amount != null && !within(amount, 1, LINE_QUANTITY_MAX))
    ) {
      throw memoryFailure('validation_failed', 400);
    }

    this._maybeFail();

    // With `allowSameName` no line is looked for, so a taken name is saved as a free
    // one and both lines stay (backend `0293`, target 1).
    const other =
      changes.allowSameName === true ? null : this._collision(line, changes);
    if (other !== null) {
      if (changes.confirmMerge !== true) {
        throw new GatewayError({
          code: 'line_merge_required',
          status: 409,
          correlationId: `memory-${Math.random().toString(36).slice(2, 10)}`,
          detail: 'produced by LineMemory, no request was sent',
          details: {
            otherLineId: other.id,
            otherContent: other.content,
            otherQuantity: other.quantity,
          },
        });
      }
      return this._merge(line, other, changes);
    }

    const joinedAt = joinedNow(this._lines(line.listId));
    const updated = this._patch(lineId, (current) => ({
      ...current,
      content: changes.content ?? current.content,
      named: namedAfter(current, changes),
      quantity: changes.quantity ?? current.quantity,
      // An amount set asks for the line: from 0 or less to above 0 it joins the
      // list again (backend `0296`, target 3).
      joinedAt:
        changes.quantity !== undefined &&
        joinsList(current.quantity, changes.quantity)
          ? joinedAt
          : current.joinedAt,
      // A unit comes with the quantity it starts from (backend `0246`, 3.2).
      unit:
        changes.quantity !== undefined && changes.unit !== undefined
          ? changes.unit
          : current.unit,
      // Undefined leaves the set alone; an empty array clears it to free text.
      itemIds:
        changes.itemIds === undefined ? current.itemIds : [...changes.itemIds],
      // Provenance moves one way (backend plan 0070, section 3): adopting takes a
      // product off the catalog's side and nothing puts it back. A product removed
      // from the set leaves that side too, because it is no longer on the line.
      groupItemIds: adopted(current, changes),
      // A favourite that leaves the set is cleared in the same write (rule 2).
      favoriteItemId: keptFavorite(current, changes),
      preferredSupermarketId:
        changes.preferredSupermarketId === undefined
          ? current.preferredSupermarketId
          : changes.preferredSupermarketId,
      // Never cleared by a change of unit or of products (backend `0299`, F5).
      pieceEstimate:
        changes.pieceEstimate === undefined
          ? current.pieceEstimate
          : changes.pieceEstimate,
      // Kept through every other write, a product add too (backend `0297`, target 6).
      categoryId:
        changes.categoryId === undefined
          ? current.categoryId
          : changes.categoryId,
      reminder: reminderAfter(current, changes),
      ...(reopens
        ? {
            approvalStatus: 'PENDING' as LineApprovalStatus,
            approvedByUserId: null,
          }
        : {}),
    }));
    // A raise of the quantity in the same unit reports, as on the server (backend
    // `0276`, section 1). The fixture holds no shopping lists, so nothing was ever
    // bought above an ask and the report carries zeros, which ask nothing.
    const raised =
      changes.reportExtra === true &&
      updated.unit === line.unit &&
      updated.quantity > line.quantity;
    return {
      line: updated,
      absorbedLineId: null,
      extra: raised ? { above: 0, countable: 0, buyers: [] } : null,
    };
  }

  /**
   * Merge two lines by id (backend `0293`). The line above on the list survives, with
   * its own name, unless it shows a product's name and the other was named by a
   * person: then it takes that name. The names are not compared. The approval and
   * product bound refusals are the server's and are not repeated here.
   */
  async mergeLines(
    lineId: string,
    otherLineId: string
  ): Promise<LineUpdateResult> {
    if (lineId === otherLineId) {
      throw memoryFailure('validation_failed', 400);
    }
    const line = this._lineOrThrow(lineId);
    const other = this._lines(line.listId).find(
      (candidate) => candidate.id === otherLineId
    );
    if (
      other === undefined ||
      line.approvalStatus === 'REJECTED' ||
      other.approvalStatus === 'REJECTED'
    ) {
      throw memoryFailure('not_found', 404);
    }
    const permissions = this._permissionsFor(line.listId);
    if (!permissions.includes('WRITE') && !permissions.includes('MANAGE')) {
      throw memoryFailure('forbidden', 403);
    }
    if (line.unit !== other.unit) {
      throw memoryFailure('line_unit_differs', 409);
    }
    this._maybeFail();

    const [above, below] =
      compareLineOrder(line, other) < 0 ? [line, other] : [other, line];
    return this._merge(
      above,
      below,
      !above.named && below.named ? { content: below.content } : {}
    );
  }

  /**
   * The line a rename collides with, or null (backend plan 0112, section 2).
   *
   * Case and surrounding space only, where the server also folds accents: enough for
   * a development fake to reach the question, and not a second normalization rule.
   *
   * Which line of the name it meets is `renameMeets`, asked of the line as this edit
   * leaves it: the category or the products of the same request decide.
   */
  private _collision(
    line: Line,
    changes: {
      content?: string;
      itemIds?: readonly string[];
      categoryId?: string | null;
    }
  ): Line | null {
    const { content } = changes;
    if (content === undefined) {
      return null;
    }
    const fold = (value: string) => value.trim().toLocaleLowerCase();
    if (fold(content) === fold(line.content)) {
      return null;
    }

    const renamed = {
      itemIds: changes.itemIds ?? line.itemIds,
      productGroupId: line.productGroupId,
      categoryId:
        changes.categoryId === undefined ? line.categoryId : changes.categoryId,
    };
    const others = this._lines(line.listId).filter(
      (candidate) =>
        candidate.id !== line.id &&
        candidate.approvalStatus !== 'REJECTED' &&
        fold(candidate.content) === fold(content) &&
        renameMeets(renamed, candidate)
    );
    return [...others].sort(compareLineOrder)[0] ?? null;
  }

  /**
   * The confirmed merge: the line first on the list survives with its own spelling, the
   * summed quantity and both lines' products (backend plan 0112, section 3). The
   * approval and product bound refusals are the server's and are not repeated here.
   *
   * It keeps the newest `joinedAt` among the two lines that were above 0, or its own
   * when neither was (backend `0296`, target 5): a merge is not a join.
   */
  private _merge(
    line: Line,
    other: Line,
    changes: {
      content?: string;
      named?: false;
      quantity?: number;
      itemIds?: readonly string[];
      categoryId?: string | null;
    }
  ): LineUpdateResult {
    const renamed: Line = {
      ...line,
      content: changes.content ?? line.content,
      named: namedAfter(line, changes),
      quantity: changes.quantity ?? line.quantity,
      itemIds: changes.itemIds ?? line.itemIds,
      categoryId:
        changes.categoryId === undefined ? line.categoryId : changes.categoryId,
    };
    const [survivor, absorbed] =
      compareLineOrder(renamed, other) < 0
        ? [renamed, other]
        : [other, renamed];
    const visible = [line, other].filter((held) => held.quantity > 0);

    const merged: Line = {
      ...survivor,
      joinedAt:
        visible.length === 0
          ? survivor.joinedAt
          : new Date(
              Math.max(...visible.map((held) => held.joinedAt.getTime()))
            ),
      quantity: Math.min(
        LINE_QUANTITY_MAX,
        survivor.quantity + absorbed.quantity
      ),
      itemIds: [...new Set([...survivor.itemIds, ...absorbed.itemIds])],
      // Named when either line is, as `LineMergeService.merge` decides it.
      named: survivor.named || absorbed.named,
      // The survivor's own, else the other line's (backend `0297`, target 10).
      categoryId: survivor.categoryId ?? absorbed.categoryId,
      approvalStatus:
        survivor.approvalStatus === 'APPROVED' ||
        absorbed.approvalStatus === 'APPROVED'
          ? 'APPROVED'
          : survivor.approvalStatus,
      version: survivor.version + 1,
    };

    this._write(
      line.listId,
      this._lines(line.listId)
        .filter((current) => current.id !== absorbed.id)
        .map((current) => (current.id === merged.id ? merged : current))
    );
    return { line: merged, absorbedLineId: absorbed.id };
  }

  /**
   * Move the quantity by a signed delta. `DECIDE`.
   *
   * The stepper's write. Applied to whatever the line currently holds rather than to a
   * number the caller read a moment ago, which is the whole reason the route takes a
   * delta: two adjustments in flight at once both land, where two absolute writes
   * would have silently lost one.
   */
  async addQuantity(
    lineId: string,
    delta: number,
    unit: LineUnit
  ): Promise<Line> {
    const line = this._lineOrThrow(lineId);
    this._require(line.listId, 'DECIDE');

    // A delta made in another unit changes nothing (backend `0246`, 3.2).
    if ((unit ?? 'UNIT') !== (line.unit ?? 'UNIT')) {
      throw memoryFailure('line_unit_mismatch', 409);
    }

    // Never zero, which the server refuses too. A gesture that ended where it
    // started is not an adjustment to send.
    if (delta === 0 || !Number.isInteger(delta)) {
      throw memoryFailure('validation_failed', 400);
    }

    const next = line.quantity + delta;
    if (next < LINE_QUANTITY_MIN || next > LINE_QUANTITY_MAX) {
      throw memoryFailure('validation_failed', 400);
    }

    this._maybeFail();
    const joinedAt = joinedNow(this._lines(line.listId));
    return this._patch(lineId, (current) => ({
      ...current,
      quantity: current.quantity + delta,
      // A step asks for the line: from 0 or less to above 0 it joins the list again
      // (backend `0296`, target 3).
      joinedAt: joinsList(current.quantity, current.quantity + delta)
        ? joinedAt
        : current.joinedAt,
      version: current.version + 1,
    }));
  }

  /**
   * {@link addQuantity} with the zone list's flag (backend `0276`). The line rises by
   * the whole delta, as on the server (its target state 2). The fixture holds no
   * shopping lists, so nothing was ever bought above an ask and nothing was taken
   * in: the report carries zeros, as the server's does for a raise with nothing
   * above (its target state 6). A lowering carries no report.
   */
  async raiseReportingExtra(
    lineId: string,
    delta: number,
    unit: LineUnit
  ): Promise<{ readonly line: Line; readonly extra: AbsorbedExtra | null }> {
    const line = await this.addQuantity(lineId, delta, unit);
    return {
      line,
      extra: delta > 0 ? { above: 0, countable: 0, buyers: [] } : null,
    };
  }

  /**
   * "Count the extra" (backend `0276`, target state 7): a lowering by `amount`,
   * refused with `stale_quantity` when the line no longer holds `expect`, under the
   * permission any lowering of the amount needs. The fixture never reports anything
   * countable, so only a caller that names its own numbers reaches it.
   */
  async countExtra(
    lineId: string,
    amount: number,
    expect: number,
    unit: LineUnit
  ): Promise<{ readonly line: Line; readonly counted: number | null }> {
    const line = this._lineOrThrow(lineId);
    this._require(line.listId, 'DECIDE');
    if ((unit ?? 'UNIT') !== (line.unit ?? 'UNIT')) {
      throw memoryFailure('line_unit_mismatch', 409);
    }
    if (
      !Number.isInteger(amount) ||
      !Number.isInteger(expect) ||
      amount < 1 ||
      amount > expect
    ) {
      throw memoryFailure('validation_failed', 400);
    }
    if (line.quantity !== expect) {
      throw memoryFailure('stale_quantity', 409);
    }
    this._maybeFail();
    const counted = this._patch(lineId, (current) => ({
      ...current,
      quantity: current.quantity - amount,
      version: current.version + 1,
    }));
    return { line: counted, counted: amount };
  }

  /**
   * Say what happened to a line on a trip. `WRITE` (backend plan 0131).
   *
   * Three properties worth reproducing faithfully, because every screen built on this
   * fixture depends on them (backend plan 0047, section 4):
   *
   * - `BOUGHT` decrements by what was bought, **floored at zero**, and records what
   *   was really bought even when that exceeds what was asked for.
   * - `NOT_AVAILABLE` moves nothing and records a settlement of zero.
   * - Nothing is terminal: a partial settle leaves the remainder wanted, and a second
   *   settle finishes it.
   */
  async settle(
    lineId: string,
    outcome: SettlementOutcome,
    options: SettleLineOptions & { readonly unit: LineUnit }
  ): Promise<{ line: Line; settlement: LineSettlement }> {
    const line = this._lineOrThrow(lineId);
    // `WRITE` or `MANAGE`, which is `canSettle` on the server since backend plan
    // 0131. The fixture refuses exactly who the server refuses, or a screen
    // built against it draws a control the real API answers 403 to.
    this._requireSettle(line.listId);

    if (outcome === 'NOT_AVAILABLE' && options?.quantity !== undefined) {
      throw memoryFailure('validation_failed', 400);
    }
    if ((options?.unit ?? 'UNIT') !== (line.unit ?? 'UNIT')) {
      throw memoryFailure('line_unit_mismatch', 409);
    }

    const bought = outcome === 'BOUGHT' ? (options?.quantity ?? 1) : 0;
    if (outcome === 'BOUGHT' && (bought < 1 || !Number.isInteger(bought))) {
      throw memoryFailure('validation_failed', 400);
    }

    this._maybeFail();

    const settlement: LineSettlement = {
      id: newId(),
      lineId,
      listId: line.listId,
      // The exact product, copied at settle time: the one named, or the line's only
      // one, or none at all on a free text line.
      itemId:
        options?.itemId ?? (line.itemIds.length === 1 ? line.itemIds[0] : null),
      outcome,
      quantity: bought,
      unit: line.unit ?? 'UNIT',
      // What met the ask (backend `0274`): what the line asked, at most.
      applied: outcome === 'BOUGHT' ? Math.min(bought, line.quantity) : 0,
      // Unpriced, so nothing to estimate.
      estimated: false,
      settledByUserId: this._lists.callerUserId(),
      settledAt: new Date(),
      // A settle that has just happened has not been taken back. Reopening is a
      // basket act (luna `0054`, section 3) and this fake is the zone list surface,
      // which has no route that would set this.
      revertedAt: null,
      // A hand settle on a zone list names no scope, so nothing records a price.
      unitPriceCents: null,
      currency: null,
      paidFor: defaultPaidFor(line.unit ?? 'UNIT'),
    };
    this._settlements = [settlement, ...this._settlements];

    const updated = this._patch(lineId, (current) => ({
      ...current,
      quantity:
        outcome === 'BOUGHT'
          ? Math.max(0, current.quantity - bought)
          : current.quantity,
      boughtCount: current.boughtCount + (outcome === 'BOUGHT' ? 1 : 0),
      lastSettlementOutcome: outcome,
      version: current.version + 1,
    }));

    return { line: updated, settlement };
  }

  /** One line's own history, newest first. `READ`, because it is a zone fact. */
  async listSettlements(
    lineId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>> {
    const line = this._lineOrThrow(lineId);
    this._require(line.listId, 'READ');
    return this._pageOf(
      this._settlements.filter((row) => row.lineId === lineId),
      options
    );
  }

  /**
   * One product's history across every list this caller can read. `READ`.
   *
   * The access filter is the point of this read rather than a detail of it, so the
   * fixture applies one: settlements on lists the caller cannot read are dropped,
   * exactly as the server's `EXISTS` does it. A fixture that returned everything
   * would make the one property worth testing here untestable.
   */
  async listItemSettlements(
    itemId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>> {
    const readable = this._settlements.filter(
      (row) =>
        row.itemId === itemId &&
        this._permissionsFor(row.listId).includes('READ')
    );
    return this._pageOf(readable, options);
  }

  /**
   * Which other lists still want a product (backend plan 0053, section 3).
   *
   * The fake reproduces the three rules the screen depends on, because each of them is
   * a distinction the screen draws and a fake that blurred one would make the wrong
   * branch unreachable in development:
   *
   * - **A line with no product is refused**, not answered empty. "There was nothing to
   *   look for" and "no other list has this" are different answers.
   * - **Only lists this caller may read**, the same filter the settlement history
   *   applies, and applied on every call rather than remembered.
   * - **Only lines still wanted.** A line settled down to zero has stopped asking for
   *   the product, and reporting it would make the indicator say a household wants
   *   something it has just bought.
   */
  async listsHoldingItem(
    itemId: string,
    options?: { excludeListId?: string }
  ): Promise<AlsoOnVm> {
    if (itemId === '') {
      throw memoryFailure('validation_failed', 400);
    }

    const places: AlsoOnPlaceVm[] = [];

    for (const [listId, lines] of this._allLines()) {
      if (listId === options?.excludeListId) {
        continue;
      }
      if (!this._permissionsFor(listId).includes('READ')) {
        continue;
      }
      const wants = lines.some(
        (line) => line.quantity > 0 && line.itemIds.includes(itemId)
      );
      if (!wants) {
        continue;
      }

      const list = this._lists.listById(listId);
      const zone =
        list === null
          ? undefined
          : this._zones.zones().find((entry) => entry.id === list.zoneId);
      if (list === undefined || list === null || zone === undefined) {
        continue;
      }

      places.push({ listId, listName: list.name, zoneName: zone.name });
    }

    // Capped exactly as the server caps it, so a development run can reach the "and
    // more" caption rather than only ever seeing the short answer.
    return {
      places: places.slice(0, ALSO_ON_MAX_LISTS),
      hasMore: places.length > ALSO_ON_MAX_LISTS,
    };
  }

  /**
   * Every list the caller can read, with the lines of each that hold a product
   * (backend plan 0196, section 3).
   *
   * A list with no such line is answered too, and a line at zero or one that waits
   * is included: the table of lists draws a stepper for each. A rejected line is
   * left out, as the server leaves it out, because an add does not raise it.
   */
  async linesHoldingItem(itemId: string): Promise<ItemLists> {
    if (itemId === '') {
      throw memoryFailure('validation_failed', 400);
    }

    const lists: ItemList[] = [];
    const lines: HeldLine[] = [];

    for (const zone of this._zones.zones()) {
      // A group the caller is not approved in refuses the read, and has no list
      // of theirs to answer.
      const page = await this._lists
        .listLists(zone.id, { limit: 100 })
        .catch(() => null);
      for (const list of page?.items ?? []) {
        if (!list.myPermissions.includes('READ')) {
          continue;
        }
        lists.push({
          listId: list.id,
          zoneId: zone.id,
          name: list.name,
          zoneName: zone.name,
          autoApproveLines: list.autoApproveLines,
          permissions: list.myPermissions,
        });
        for (const line of order(this._lines(list.id), 'joined')) {
          if (
            line.itemIds.includes(itemId) &&
            line.approvalStatus !== 'REJECTED'
          ) {
            lines.push({
              lineId: line.id,
              listId: list.id,
              name: line.content,
              quantity: line.quantity,
              unit: line.unit,
              pending: line.approvalStatus === 'PENDING',
              itemIds: line.itemIds,
            });
          }
        }
      }
    }

    return { lists, lines, hasMore: false };
  }

  /**
   * A page of settlements, newest first, cursored on the boundary row's own id.
   *
   * An id rather than a timestamp, for the reason the server's cursor is one: two
   * settlements written in the same millisecond are separated by id, and a token
   * carrying the time would repeat one of them or skip it.
   */
  private _pageOf(
    rows: readonly LineSettlement[],
    options?: { cursor?: string; limit?: number }
  ): Page<LineSettlement> {
    const sorted = [...rows].sort(
      (a, b) => b.settledAt.getTime() - a.settledAt.getTime()
    );
    const from =
      options?.cursor === undefined
        ? 0
        : sorted.findIndex((row) => row.id === options.cursor) + 1;
    const limit = options?.limit ?? 20;
    const page = sorted.slice(from, from + limit);
    const last = page[page.length - 1];

    return {
      items: page,
      nextCursor:
        last !== undefined && from + limit < sorted.length ? last.id : null,
    };
  }

  /** Approve, turn down, or put a turned down line back. `DECIDE`. */
  async setApproval(
    lineId: string,
    approvalStatus: LineApprovalStatus
  ): Promise<Line> {
    const line = this._lineOrThrow(lineId);
    this._require(line.listId, 'DECIDE');
    this._maybeFail();

    const caller = this._lists.callerUserId();
    return this._patch(lineId, (current) => ({
      ...current,
      approvalStatus,
      approvedByUserId:
        approvalStatus === 'APPROVED' ? caller : current.approvedByUserId,
    }));
  }

  /**
   * Take it off the list, for everybody.
   *
   * `WRITE` reaches a `PENDING` or `REJECTED` line and stops there; deleting an approved
   * line is `MANAGE`, and not `DECIDE`, because un-approving it first is the path a
   * decider already has and it leaves the line's history saying what happened.
   *
   * On a list that approves lines by itself `WRITE` reaches an approved line too
   * (backend plan 0196, section 4): nobody agreed to that line, so there is no
   * agreement for a writer to undo.
   */
  async deleteLine(lineId: string): Promise<string> {
    const line = this._lineOrThrow(lineId);
    const agreed =
      line.approvalStatus === 'APPROVED' &&
      this._lists.listById(line.listId)?.autoApproveLines !== true;
    this._require(line.listId, agreed ? 'MANAGE' : 'WRITE');
    this._maybeFail();

    this._write(
      line.listId,
      this._lines(line.listId).filter((current) => current.id !== lineId)
    );
    return lineId;
  }

  /** Test and development seam: replace one list's lines outright. */
  setLines(listId: string, lines: readonly Line[]): void {
    this._write(listId, lines);
  }

  /** Test seam: the next write throws this code, once. */
  failNextWrite(code: GatewayError['code']): void {
    this._nextWriteFails = code;
  }

  /**
   * The right to record a purchase: `WRITE` or `MANAGE` (backend plan 0131).
   *
   * Its own method rather than a second argument on {@link _require}, because
   * the question is "may this person settle" and not "does this person hold one
   * named permission". The refusal is the same shape either way.
   */
  private _requireSettle(listId: string): readonly ListPermission[] {
    const permissions = this._permissionsFor(listId);
    if (!permissions.includes('WRITE') && !permissions.includes('MANAGE')) {
      throw memoryFailure(
        permissions.length === 0 ? 'not_found' : 'forbidden',
        permissions.length === 0 ? 404 : 403
      );
    }
    return permissions;
  }

  /**
   * The check every write goes through, answering the set it just validated.
   *
   * `not_found` before `forbidden`, matching core, so a list the caller cannot see never
   * leaks its existence through the difference between the two. Returning the set saves
   * the one caller that needs a second membership test from asking twice.
   */
  private _require(
    listId: string,
    permission: ListPermission
  ): readonly ListPermission[] {
    const permissions = this._permissionsFor(listId);
    if (!permissions.includes(permission)) {
      throw memoryFailure(
        permissions.length === 0 ? 'not_found' : 'forbidden',
        permissions.length === 0 ? 404 : 403
      );
    }

    return permissions;
  }

  private _permissionsFor(listId: string): readonly ListPermission[] {
    return this._lists.permissionsFor(listId);
  }

  private _lineOrThrow(lineId: string): Line {
    const listId = this._listOf(lineId);
    const line =
      listId === null
        ? undefined
        : this._lines(listId).find((candidate) => candidate.id === lineId);

    if (line === undefined) {
      throw memoryFailure('not_found', 404);
    }

    return line;
  }

  private _maybeFail(): void {
    const code = this._nextWriteFails;
    if (code === null) {
      return;
    }

    this._nextWriteFails = null;
    throw memoryFailure(code, statusFor(code));
  }

  private _patch(lineId: string, change: (line: Line) => Line): Line {
    const listId = this._listOf(lineId);
    if (listId === null) {
      throw memoryFailure('not_found', 404);
    }

    const lines = this._lines(listId);
    const current = lines.find((line) => line.id === lineId);
    if (current === undefined) {
      throw memoryFailure('not_found', 404);
    }

    // The version moves on every write, which is what makes the overwritten branch of
    // `Mutations.run` reachable in a spec: bump it twice and the second answer is
    // further ahead than the caller's own write alone would have taken it.
    const updated: Line = { ...change(current), version: current.version + 1 };
    this._write(
      listId,
      lines.map((line) => (line.id === lineId ? updated : line))
    );
    return updated;
  }

  private _lines(listId: string): readonly Line[] {
    return this._byList().get(listId) ?? [];
  }

  /** Every list this fake holds lines for, for the reads that span lists. */
  private _allLines(): ReadonlyMap<string, readonly Line[]> {
    return this._byList();
  }

  private _listOf(lineId: string): string | null {
    for (const [listId, lines] of this._byList()) {
      if (lines.some((line) => line.id === lineId)) {
        return listId;
      }
    }

    return null;
  }

  private _write(listId: string, lines: readonly Line[]): void {
    this._byList.update((current) => new Map(current).set(listId, lines));
  }
}

/** A line an add meets, with the add's amount in its unit when that took a conversion. */
interface AddTarget {
  readonly line: Line;
  readonly converted: number | null;
}

function order(lines: readonly Line[], by: LineOrder): readonly Line[] {
  if (by === 'joined') {
    // The list order (backend `0296`): newest join first, rejected lines last.
    return inLineOrder(lines);
  }
  if (by === 'position') {
    // What an older bundle asks for by name, and the order it still means.
    return [...lines].sort((a, b) => a.position - b.position);
  }

  // `created` and `updated` need timestamps the client's model of a line does not
  // carry, and no screen asks for either (section 9). The seeded order stands in.
  return lines;
}

/** The favourite after a write: the one named, if the set still holds it. */
function keptFavorite(
  line: Line,
  changes: { itemIds?: readonly string[]; favoriteItemId?: string | null }
): string | null {
  const wanted =
    changes.favoriteItemId === undefined
      ? line.favoriteItemId
      : changes.favoriteItemId;
  const itemIds = changes.itemIds ?? line.itemIds;
  return wanted !== null && itemIds.includes(wanted) ? wanted : null;
}

/**
 * The catalog's side of a line after one edit (backend plan 0070, section 3).
 *
 * Two rules, and both are one way. **Adopting moves a product off**, because the
 * person has claimed it and the sync stops touching it; nothing ever moves one back.
 * **A product that left the set leaves this too**, because it is not on the line for
 * anybody to own. The fake writes no removal tombstones: nothing on the client can
 * observe one, and the sync that would read them does not run here.
 */
function adopted(
  current: Line,
  changes: {
    itemIds?: readonly string[];
    adoptItemIds?: readonly string[];
    favoriteItemId?: string | null;
    preferredSupermarketId?: string | null;
  }
): readonly string[] {
  const adopting = new Set(changes.adoptItemIds ?? []);
  const stillOn =
    changes.itemIds === undefined ? null : new Set(changes.itemIds);

  return current.groupItemIds.filter(
    (itemId) =>
      !adopting.has(itemId) && (stillOn === null || stillOn.has(itemId))
  );
}

function newId(): string {
  return typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : `line-${Math.random().toString(36).slice(2, 10)}`;
}

function statusFor(code: GatewayError['code']): number {
  switch (code) {
    case 'not_found':
      return 404;
    case 'forbidden':
      return 403;
    case 'unauthorized':
      return 401;
    case 'validation_failed':
      return 400;
    case 'conflict':
      return 409;
    case 'rate_limited':
      return 429;
    default:
      return 500;
  }
}

function memoryFailure(
  code: GatewayError['code'],
  status: number
): GatewayError {
  return new GatewayError({
    code,
    status,
    correlationId: `memory-${Math.random().toString(36).slice(2, 10)}`,
    detail: 'produced by LineMemory, no request was sent',
  });
}

/**
 * The flag after an edit, by the two rules of backend `0207`, section 1.2.
 *
 * 1. A line with no product is named, whatever the edit says.
 * 2. A write of `content` with no flag names the line.
 *
 * `named: false` takes the name away, with or without `content`.
 */
function namedAfter(
  line: Line,
  changes: {
    readonly content?: string;
    readonly named?: false;
    readonly itemIds?: readonly string[];
  }
): boolean {
  if ((changes.itemIds ?? line.itemIds).length === 0) {
    return true;
  }
  if (changes.named === false) {
    return false;
  }
  return changes.content !== undefined ? true : line.named;
}

/**
 * What an add has to share with a line to land on it, as the backend decides it
 * (`apps/luna-shopper-backend/core/src/app/lists/line-content.ts`,
 * `lineIdentities`), with the product set written out where the backend hashes it.
 * A line that is not named and holds products is met by them alone; a named line
 * and a free text line keep their folded name in every key, so the two shapes
 * never meet.
 */
function lineIdentities(line: {
  readonly content: string;
  readonly named: boolean;
  readonly itemIds: readonly string[];
  readonly productGroupId: string | null;
}): string[] {
  const set =
    line.itemIds.length === 0
      ? null
      : [...new Set(line.itemIds)].sort().join(',');
  const byProduct =
    line.named === false && (set !== null || line.productGroupId !== null);
  const name = byProduct ? '' : `${foldName(line.content)}\u0000`;
  const identities: string[] = [];
  if (line.productGroupId !== null) {
    identities.push(`${name}group:${line.productGroupId}`);
  }
  if (set !== null) {
    identities.push(`${name}set:${set}`);
  } else if (line.productGroupId === null) {
    identities.push(`${name}text`);
  }
  return identities;
}

/** Whether a value is a whole number between two bounds, both included. */
function within(value: number, from: number, to: number): boolean {
  return Number.isInteger(value) && value >= from && value <= to;
}

import { inject } from '@angular/core';
import { serviceToken } from '@portfolio/shared/data-access';
import type {
  AbsorbedExtra,
  AddLineOptions,
  AddOutcome,
  AlsoOnVm,
  ItemLists,
  Line,
  LineApprovalStatus,
  LineOrder,
  LineReminderChange,
  LineSettlement,
  LineUnit,
  Page,
  PieceEstimate,
  SettleLineOptions,
  SettlementOutcome,
} from '@portfolio/velista/models';
import { LineApi } from './line-api';

/**
 * What an edit answers (backend plan 0112, section 6).
 *
 * After a merge `line` is the **surviving** line, whose id can differ from the line
 * the edit addressed, and `absorbedLineId` names the one that went away. Null when
 * nothing merged, which is every edit that did not rename onto a taken name.
 */
export interface LineUpdateResult {
  readonly line: Line;
  readonly absorbedLineId: string | null;
  /**
   * What a save sent with `reportExtra` that raised the quantity took into the ask
   * (backend `0276`, velista `0208`), or null: no report asked for, none answered,
   * or one this build cannot read. Absent reads as null.
   */
  readonly extra?: AbsorbedExtra | null;
}

/**
 * What an add answers (backend plan 0091): the line, and whether it is a line the
 * list already held rather than a new one.
 *
 * Since backend `0260` an add that meets a line the list already asks for changes
 * nothing: `outcome` is `alreadyOnList`, `line` is the first line it met, and
 * `alreadyOnList` names every one of them, unchanged and at their own versions. A
 * line kept at zero is `raised`, and nothing met is `created`.
 */
export interface LineAddResult {
  readonly line: Line;
  readonly merged: boolean;
  readonly outcome: AddOutcome;
  /** Empty unless {@link outcome} is `alreadyOnList`. In list position order. */
  readonly alreadyOnList: readonly Line[];
  /**
   * What a `raised` add sent with `reportExtra` took into the ask (backend `0276`,
   * velista `0208`), or null. Absent reads as null.
   */
  readonly extra?: AbsorbedExtra | null;
}

/**
 * The lines on a list, and every write the list screen makes to one.
 *
 * Split from `ListServiceI` on the same line that separates memberships from zones:
 * that interface is operations on **a list**, this is operations on **a line**. The
 * split is not cosmetic here, because the routes are on two different controllers and
 * two different permission rules: reading is addressed through the list, while
 * editing, ticking, deciding and deleting are addressed by line id alone.
 *
 * Every method returns a promise. The live half arrives through `REALTIME_CLIENT`, and
 * `LineStore` is the only thing that joins the two (plan 0012, section 5.2).
 */
export interface LineServiceI {
  /**
   * One list's lines (`GET /v1/lists/:id/lines`).
   *
   * Defaults to `position` order, which is the only order any screen asks for: a
   * shopping list has a manual order because that is the order of the aisles.
   */
  listLines(
    listId: string,
    options?: { cursor?: string; limit?: number; order?: LineOrder }
  ): Promise<Page<Line>>;

  /**
   * Put something on the list (`POST /v1/lists/:id/lines`).
   *
   * Requires WRITER on the list, which `requireWrite` grants from a `ListAccess` row
   * and **not** from being a zone admin: there is no manager bypass on that check.
   *
   * `itemIds` is here now, and its absence used to be the note in this place: the
   * catalog was out of scope in `0012` and every line this screen wrote left it
   * null. The composer's suggestions are what fill it (velista plan 0043, section
   * 6), and choosing a group sends that group's products whole.
   *
   * `named: false` is a line made from a card, whose `content` is the name of a
   * product and not a name somebody typed (backend `0207`). Omitted, the line is
   * named. The server keeps `false` only on a line that holds a product.
   *
   * `options` is what a free text add says about a name the list already holds
   * (backend `0228`): that the caller can ask, or which answer the person gave. It is
   * ignored on an add that carries products, and is not sent there.
   *
   * `unit` is what `quantity` counts (velista `0182`): the unit of the product
   * added, `lineUnitOf(soldAsOf(offer, product))`. Absent is `UNIT`. A typed name
   * sends neither (velista `0185`): the server then makes a line of one piece, or
   * meets the line of that name in whatever unit it counts.
   */
  addLine(
    listId: string,
    content: string,
    quantity?: number,
    itemIds?: readonly string[],
    named?: false,
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<Line>;

  /**
   * The same add, answering what it did as well (velista `0134`, section 4.4).
   *
   * A list holds one line for each name and product identity, so an add that
   * matches raises that line and answers `merged: true`. The catalog asks this way
   * because it has to undo an add exactly: a new line is deleted, and a raised one
   * goes back to the quantity it had. `LineStore` asks this way too since velista
   * `0170`: a merged answer is patched onto the row it raised, in its place, and
   * marked, where an upsert by id moved the row to the end.
   *
   * A free text add with `askIfAmbiguous` can be refused with
   * `line_add_needs_choice` (backend `0228`), which names the lines to choose from.
   */
  addLineResult(
    listId: string,
    content: string,
    quantity?: number,
    itemIds?: readonly string[],
    named?: false,
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<LineAddResult>;

  /**
   * Change what a line says, how many, or which products (`PATCH /v1/lines/:id`).
   * Version bumped.
   *
   * `itemIds` replaces the **whole** set, and an empty array clears it back to
   * free text. A whole set rather than an add or a remove, because two people
   * editing a line's products would otherwise each send a delta against a set
   * neither of them still has.
   *
   * `adoptItemIds` moves products from the catalog's side of the line to the
   * person's and changes the set not at all (backend plan 0070, section 9). It is
   * sent **alone**, which is what makes the gesture legible on the wire: a set
   * replacement that happens to keep a product is not a statement about who owns
   * it, and reading adoption out of one would adopt the whole line every time
   * somebody removed a product.
   *
   * Not the stepper's path, deliberately. This is an absolute write, which is a last
   * writer wins race over a value somebody deliberately chose; a moving control
   * writes {@link addQuantity} instead.
   *
   * A rename onto a name another line of the list holds is refused with
   * `line_merge_required` unless `confirmMerge` is true, and then the two lines merge
   * into the earlier one (backend plan 0112).
   *
   * `unit` is sent with `quantity` and never alone (velista `0182`): every
   * absolute write states what its number counts.
   *
   * `categoryId` is the id of a root of the category tree, null to clear it, and
   * absent to leave it (backend `0297`). Alone it does not ask for approval again.
   */
  updateLine(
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
      /** What one piece weighs or holds (backend `0299`), or null to clear it. */
      pieceEstimate?: PieceEstimate | null;
      categoryId?: string | null;
      /**
       * What a person chose about being reminded (backend `0301`). A key that is
       * absent is left as it is, and null gives a value back to the server. Alone it
       * does not ask for approval again.
       */
      reminder?: LineReminderChange;
      confirmMerge?: boolean;
      /**
       * Ask the answer to report the extra a raise of the quantity took into the
       * ask (backend `0276`, velista `0208`): the line sheet's Save of a larger
       * amount. Never with `confirmMerge` or a unit change.
       */
      reportExtra?: boolean;
      /**
       * Keep both lines on a rename onto a taken name (backend `0293`): the rename
       * is saved as one onto a free name, and nothing merges. Never with
       * `confirmMerge`. Sent only when the caller knows the name is taken, because
       * a gateway one release older refuses the field (velista `0221`).
       */
      allowSameName?: boolean;
    }
  ): Promise<LineUpdateResult>;

  /**
   * Merge two lines of one list (`POST /v1/lines/:id/merge`, backend `0293`).
   *
   * Answers as a confirmed merge does: `line` is the one that remains, which is the
   * line above on the list and so can be either of the two, and `absorbedLineId` names
   * the other. The names are not compared. Refused with `line_unit_differs`,
   * `line_merge_needs_approval` or `line_merge_too_many_products` as a rename merge is,
   * and with `not_found` when either line is gone, rejected or on another list.
   */
  mergeLines(lineId: string, otherLineId: string): Promise<LineUpdateResult>;

  /**
   * Move a line's quantity by a signed delta (`POST /v1/lines/:id/quantity`).
   *
   * **The stepper's write, and the reason the stepper is correct** (velista plan
   * 0043, section 4.1, which built it for the reel). Applied atomically under the
   * row's lock, so two people adjusting the same line both land where two absolute
   * writes would have silently lost one. Built by backend plan 0040 for the
   * assistant and never called by anything else until now.
   *
   * `DECIDE`, like settling, because both say what the household now has.
   *
   * `unit` is the line's (velista `0182`), required: a delta in another unit is
   * refused with `line_unit_mismatch` and changes nothing.
   */
  addQuantity(lineId: string, delta: number, unit: LineUnit): Promise<Line>;

  /**
   * {@link addQuantity} with `reportExtra: true` (backend `0276`, velista `0208`). The
   * line rises by the whole delta, and the raise takes every unit bought above the
   * ask in open shopping lists into the ask, as every raise does; the flag only adds
   * the report. Every control that raises a line by a delta calls it.
   *
   * `extra` is what the answer says was taken in, or null when the answer carried no
   * `extra` this build can read, which asks nothing.
   */
  raiseReportingExtra(
    lineId: string,
    delta: number,
    unit: LineUnit
  ): Promise<{ readonly line: Line; readonly extra: AbsorbedExtra | null }>;

  /**
   * "Count the extra" (`POST /v1/lines/:id/extra`, backend `0276`): take `amount`,
   * the `countable` a raise answered, off the line, which must still hold `expect`,
   * the quantity that raise answered. A line that moved in between is refused with
   * `stale_quantity` and nothing is written.
   */
  countExtra(
    lineId: string,
    amount: number,
    expect: number,
    unit: LineUnit
  ): Promise<{ readonly line: Line; readonly counted: number | null }>;

  /**
   * Say what happened to a line on a trip (`POST /v1/lines/:id/settle`).
   *
   * `DECIDE`. It is what `setStatus` was, and the replacement is not a rename:
   * that wrote a state onto the line and this appends a fact to its history, which
   * is what makes the whole model in section 1 work.
   *
   * Answers with both halves, and both are needed: the line carries its new
   * quantity and its moved indicators, and the settlement carries an id and a time
   * that nothing else can produce.
   *
   * Skipping is not a value here. Deciding not to buy something today leaves the
   * line alone and is the absence of this call.
   */
  settle(
    lineId: string,
    outcome: SettlementOutcome,
    options: SettleLineOptions & { readonly unit: LineUnit }
  ): Promise<{ line: Line; settlement: LineSettlement }>;

  /**
   * One line's own history, newest first (`GET /v1/lines/:id/settlements`).
   *
   * `READ`, because a settlement is a zone fact: what the flat bought and when is
   * exactly the shared knowledge a shared list exists to hold, and a history
   * visible only to whoever did the shopping is useless in a household (backend
   * plan 0047, section 3.1). What it never says is which basket a purchase came
   * out of.
   */
  listSettlements(
    lineId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>>;

  /**
   * One product's history across every list the caller can read
   * (`GET /v1/items/:id/settlements`).
   *
   * The second of the line page's two sections, and they are two rather than one
   * because they answer different questions: this is the reader's own consumption
   * across every household they shop for, where the first is one household's.
   * Filtered by read access **at request time**, so it can never widen with a
   * stale grant.
   */
  /**
   * Which of the caller's other lists still want a product
   * (`GET /v1/items/:id/lists`, backend plan 0053 section 3).
   *
   * The read behind the line page's "also on" indicator, which velista plan 0047
   * section 5 could previously only guess at from whatever lists the session happened
   * to hold. Filtered by the caller's read access **at request time**, the same rule
   * {@link listItemSettlements} follows and the same privacy question.
   *
   * Three things the caller must respect:
   *
   * - **Items only, never groups.** A line references no group once the composer has
   *   copied its members, so a line carrying several products asks once per product
   *   and merges the answers.
   * - **A line with no product must not ask.** The server refuses rather than
   *   answering empty, because "there was nothing to look for" and "no other list has
   *   this" are different and the page draws them differently.
   * - **Capped, not paged.** The answer is a caption. `hasMore` says the cap cut it
   *   short; there is no cursor and asking for one would make this a listing of every
   *   readable list that happens to want milk.
   *
   * `excludeListId` is the list being asked *from*, left out of the answer.
   */
  listsHoldingItem(
    itemId: string,
    options?: { excludeListId?: string }
  ): Promise<AlsoOnVm>;

  listItemSettlements(
    itemId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<LineSettlement>>;

  /**
   * Every list the caller can read, in every group, and the lines of each that
   * hold one product (`GET /v1/items/:id/list-lines`, backend `0196`, section 3).
   *
   * The read behind the product page's table of lists (velista `0134`, section 7).
   * It differs from {@link listsHoldingItem} in what the table needs: a list with
   * no such line is still answered, each line comes with its id, its name and its
   * quantity, lines that wait and lines at zero are included, and each list says
   * what the caller may do on it.
   *
   * Capped, not paged: `hasMore` says the server cut the lists short.
   */
  linesHoldingItem(itemId: string): Promise<ItemLists>;

  /**
   * Decide a suggested line (`POST /v1/lines/:id/approval`).
   *
   * Zone OWNER or ADMIN. Takes the status rather than a boolean, because putting a
   * turned down line back is a third outcome and not the negation of a second.
   */
  setApproval(lineId: string, status: LineApprovalStatus): Promise<Line>;

  /** Take it off the list, for everybody (`DELETE /v1/lines/:id`). */
  deleteLine(lineId: string): Promise<string>;
}

/**
 * Inject this, typed as the interface, never a concrete class.
 *
 * The default is the real gateway, matching every other service token in this library
 * and for the reason `ZONE_SERVICE` gives at length: a token that quietly falls back to
 * fixtures serves invented data while looking like a backend. The fake is asked for by
 * name with `{ provide: LINE_SERVICE, useExisting: LineMemory }`.
 */
export const LINE_SERVICE = serviceToken<LineServiceI>('LINE_SERVICE', () =>
  inject(LineApi)
);

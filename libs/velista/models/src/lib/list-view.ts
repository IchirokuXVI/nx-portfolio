import type {
  CommentTranscription,
  LineApprovalStatus,
  ListPermission,
  ZoneRole,
} from './enums';
import type { FailureCopy } from './failure-copy';
import type { LineUnit } from './line-unit';
import type { PieceQuestion } from './piece-field';
import type { PriceWords } from './sold-as';

/**
 * What the list page draws, as plain data (plan 0012).
 *
 * Rule D1's other half: the container reads the stores and hands these down, so every
 * component on this screen renders from a value and knows nothing about a backend, an
 * overlay or a socket. The two state machines in section 3.4 arrive here already
 * resolved into the things a row actually varies by, because a component deciding
 * "struck through when READY, or when REJECTED, but not when PENDING" is the kind of
 * rule that ends up written twice and differently.
 */

/**
 * How a pending write on this row is going (section 3.3).
 *
 * `none` is the overwhelming majority and is what a confirmed write returns to: the
 * confirmation was the change itself, so there is deliberately no `succeeded` member
 * here for the row to render.
 */
export type LineWriteState = 'none' | 'pending' | 'failed' | 'overwritten';

/**
 * What the detail sheet offers a reader for one line, beside the settle actions
 * (velista plan 0083).
 *
 * `edit` is the name and amount fields, `comments` the conversation, `delete` taking
 * the line off the list. It was the row's overflow menu until 0083 deleted the menu,
 * and it is still decided per row from the caller's permissions and the line's
 * approval, because the same caller gets different answers on two lines of one list.
 *
 * Changing the quantity from the row is not in here. It is the gesture the whole
 * screen is built around, so it is the row's own control (velista plan 0043, section
 * 4). Nor are `markNotAvailable` and `markPending`: saying the shop did not have
 * something is the detail sheet's settle action, and there is no pending trip state.
 */
export type LineAction = 'edit' | 'comments' | 'delete';

/**
 * The two modes of editing a line in the detail sheet (plan 0030, section 4; plan 0066,
 * section 2; velista plan 0083).
 *
 * `full` makes every field live: `WRITE` on a line that is `PENDING` or `REJECTED`,
 * `MANAGE` on any line at all, or `DECIDE` on an `APPROVED` one. `content` shows the
 * quantity and lets only the content be changed: `WRITE` alone on an `APPROVED` line,
 * whose author may fix what they typed but may not change how many the group agreed to.
 *
 * Two modes of one sheet rather than two sheets, because they are the same gesture from
 * the same row and the only difference is which fields are live. Naming the **scope** of
 * the edit rather than the permission behind it is deliberate: three different
 * permission combinations produce `full`, and a sheet that switched on a role would have
 * to learn all three.
 *
 * There used to be a `quantity` member, the mirror of this one, for a `DECIDE` holder on
 * an approved line. Backend plan 0076 gave that caller the whole sheet, so nothing could
 * produce it any more, and a mode the sheet still branches on that no row can reach is
 * the kind of thing that survives three plans and then gets a feature built on it.
 */
export type LineEditScope = 'full' | 'content';

/**
 * The three indicators a row can carry (velista plan 0043, section 3.3).
 *
 * `bought` and `notAvailable` come off the line itself, derived by the server
 * from its settlements. `claimed` arrives on a **zone event** and is the only one
 * that comes from outside the list: it is presence shaped rather than state
 * shaped, appearing and disappearing while the page is open, and the one thing it
 * must never be mistaken for is the line having been dealt with.
 *
 * A row can carry more than one at once. A loaf that was missing last week, is
 * wanted again, and is in somebody's basket right now shows two of them, which is
 * why this is a list and not a single value.
 */
export type LineIndicator = 'bought' | 'notAvailable' | 'claimed';

/**
 * What a row can say about its line in one word at the end of its second line
 * (velista `0145`, section 4).
 */
export type LineStatus =
  | 'awaiting'
  | 'rejected'
  | 'claimed'
  | 'notAvailable'
  | 'bought';

/**
 * The order the words are tried in. A row draws the first that applies, and a
 * screen reader hears all that apply, in this order.
 */
export const LINE_STATUS_ORDER: readonly LineStatus[] = [
  'awaiting',
  'rejected',
  'claimed',
  'notAvailable',
  'bought',
];

/** Every status word that applies to a row, in {@link LINE_STATUS_ORDER}. */
export function lineStatuses(
  row: Pick<LineRowVm, 'approvalStatus' | 'indicators'>
): readonly LineStatus[] {
  const applies = (status: LineStatus): boolean => {
    switch (status) {
      case 'awaiting':
        return row.approvalStatus === 'PENDING';
      case 'rejected':
        return row.approvalStatus === 'REJECTED';
      default:
        return row.indicators.includes(status);
    }
  };
  return LINE_STATUS_ORDER.filter(applies);
}

/**
 * The product a row shows, as its picture and its second line (velista `0145`,
 * section 3).
 *
 * - `loading`: the line has products and the catalog has not answered. The picture
 *   and the second line are bones of the same size.
 * - `none`: the line has no product. The row asks for one when `canChoose`.
 * - `unread`: the read of the products failed. The row draws its name and no
 *   product, and the page says so once.
 * - `shown`: the one product of `lineShownProduct`.
 */
export type LineRowProduct =
  | { readonly kind: 'loading' }
  | { readonly kind: 'none'; readonly canChoose: boolean }
  | { readonly kind: 'unread' }
  | LineRowShownProduct;

export interface LineRowShownProduct {
  readonly kind: 'shown';
  readonly itemId: string;
  /** Its name in the reader's language, or null for a product the catalog lost. */
  readonly name: string | null;
  /** "Hacendado · 1 L": the brand, then the size. Null with neither. */
  readonly brandSize: string | null;
  readonly imageUrl: string | null;
  /** Whether it is the favourite of the line, which draws the star. */
  readonly favorite: boolean;
  /** How many other products of the line will do, for "+2". */
  readonly others: number;
  /**
   * The price of one as two words (velista `0179`): the piece price of a kilo
   * piece, a price per kilo with its "/ kg", or the price. Null for "No price",
   * also for a kilo piece with no piece price, and for a line whose amount the
   * product cannot price (velista `0227`, target state 5).
   */
  readonly price: PriceWords | null;
  /**
   * What one piece costs at the line's own estimate of it (velista `0227`), as
   * words with its "/ u", or null where the catalog prices the piece or the line
   * holds no estimate. The compact row draws it with "≈" in the place of
   * {@link price}, which stays the price of a kilo.
   */
  readonly pieceEstimatePrice?: PriceWords | null;
  /**
   * What the row asks when the line has no price until the shopper says what one
   * piece weighs or holds (velista `0227`, section 4), or null to ask nothing:
   * the line has its price, no estimate helps, or the reader may not set one.
   */
  readonly question?: PieceQuestion | null;
  /**
   * The product's brand, trimmed, or null when it has none (velista `0191`). The
   * compact row draws it beside the label; {@link brandSize} stays for the row of
   * today.
   */
  readonly brand: string | null;
  /**
   * How big the product is, as `productSizeText` words ("1000 ml", "12 uds",
   * "~2,5 kg"), or null for a loose product and for a count of one (velista
   * `0191`, section 2.1). A loose product the line counts in pieces has the
   * line's estimate of one here, "~125 g" (velista `0227`).
   */
  readonly size: string | null;
  /**
   * What the line's whole amount costs with this product, as the list's total
   * counts it (`lineAmount`), for every kind of product (velista `0191`, the owner's
   * decision of 2026-11-12): two packs at 0,99 € are "1,98 €", 750 g at 2,50 € / kg
   * is about "1,88 €". `estimated` is the rule's own flag. Null at zero and when a
   * figure the amount needs is missing.
   */
  readonly total: {
    readonly amount: string;
    readonly estimated: boolean;
  } | null;
}

/**
 * How the rows of a zone list are drawn (velista `0202`, the owner's decision of
 * 2026-11-22). `default` is the row of velista `0191`, with its three lines of facts
 * beside the stepper. `compact` is the two line row, which fits more rows on a
 * screen. Chosen on the device, from the view picker of the zone list page and of
 * the basket page.
 */
export type ListRowLayout = 'default' | 'compact';

export const DEFAULT_LIST_ROW_LAYOUT: ListRowLayout = 'default';

/** The facts column of a compact row (velista `0191`, section 2.2). */
export interface LineRowFacts {
  /** Line 1 of the facts column, or null for an empty line. */
  readonly size: string | null;
  /**
   * Line 2: the price of one of what the line counts, as words: a pack's price, a
   * kilo piece's piece price, or the price of a kilo or a litre with its "/ kg" or
   * "/ L". Null with no price, and line 3 then says so.
   */
  readonly unitPrice: PriceWords | null;
  /** Line 3: what the line's amount costs, or null for an empty line. */
  readonly total: {
    readonly amount: string;
    readonly estimated: boolean;
  } | null;
  /** Line 3 reads "No price": the product has no price to count at any amount. */
  readonly noPrice: boolean;
}

/**
 * The three facts a compact row draws for its product, decided once so the template
 * only draws (velista `0191`, section 2.2, as the owner's decision of 2026-11-12
 * reads it).
 *
 * Line 2 is the unit price, the price the row of today shows. Line 3 is the total
 * the builder counted. With no unit price line 2 is empty and line 3 says "No
 * price", at any amount; with a unit price and no total (zero, or a figure the
 * amount needs is missing) line 3 is empty and keeps its height.
 */
export function lineRowFacts(product: LineRowShownProduct): LineRowFacts {
  return {
    size: product.size,
    unitPrice: product.price,
    total: product.price === null ? null : product.total,
    noPrice: product.price === null,
  };
}

/** One line, ready to draw. */
export interface LineRowVm {
  /**
   * The server's id, or the client key an optimistic add is held under until the
   * response returns (section 5.2). Either way it is what `trackBy` follows, so a
   * row is never destroyed and rebuilt on the frame its real id arrives.
   */
  readonly id: string;
  /** The name the row draws, from `lineName` (velista `0144`). */
  readonly content: string;
  /**
   * Whether a person named the line (velista `0145`, section 3). A named line draws
   * its name in the heavier weight and the product's name on its second line; a
   * line that is not named draws the product's name as its name.
   *
   * Optional, so a row built without a catalog draws as it always did.
   */
  readonly named?: boolean;
  /**
   * The picture and the second line (velista `0145`). Absent on a row built without
   * a catalog, which then draws {@link detail} as it always did.
   */
  readonly product?: LineRowProduct;
  /**
   * The format and the brand of the line's product, as one string, or null.
   *
   * Set only for a line that names **exactly one** product, and only for what the
   * catalog knows of it. A list can hold two lines of one name that differ in
   * brand or in format, and this is what tells them apart on the row. A line of
   * several products has no single format to state, and free text has none.
   *
   * Optional, so a row built without a catalog draws as it always did.
   */
  readonly detail?: string | null;
  /**
   * The category of a line with no product, when another line of the list with no
   * product has its name: "No category", the category's name, or "Unknown category"
   * (velista `0230`, target 17). It is what tells the two apart, as {@link detail}
   * does for products. Null, or absent, draws nothing.
   */
  readonly category?: string | null;
  /**
   * How many are wanted, which is the row's state and the stepper's value.
   *
   * Drawn on **every** row now, zero included, where `0012` drew it only above
   * one. It stopped being an annotation on a line and became the thing the line
   * says, and a control that is only sometimes there is not a control anybody
   * learns to reach for.
   */
  readonly quantity: number;
  /**
   * What {@link quantity} counts, which the stepper steps and draws by (velista
   * `0182`).
   */
  readonly unit: LineUnit;
  /**
   * The step its stepper presses by, `lineStepOf` of the line (velista `0186`), or
   * null for the unit's default. Optional, so a row built without a catalog steps
   * by the default.
   */
  readonly step?: number | null;
  readonly approvalStatus: LineApprovalStatus;
  /**
   * Whether this line is settled: at zero with a purchase on record.
   *
   * Drawn quietly, still present, still tappable, and **never struck through**.
   * `struck` is gone with the tick it drew: there is nothing done about a line
   * saying the household is stocked, and striking it out would say the record
   * itself was finished with (section 3.2).
   */
  readonly settled: boolean;
  /**
   * The indicators this row carries, in the order they are drawn.
   *
   * Derived by the container rather than compared in a template, for the reason
   * `struck` was: three unrelated facts produce them, one of them arrives on a
   * socket, and a row deciding "bought when the quantity is zero, unless nothing
   * was ever bought" is the kind of rule that ends up written twice and
   * differently.
   *
   * Empty on an ordinary row, and empty on a line at zero that has never been
   * bought, which is the never wanted case: somebody typed it, it has not been
   * needed yet, and there is nothing to report.
   */
  readonly indicators: readonly LineIndicator[];
  /**
   * Who is out buying this, for the `claimed` indicator. Null when nobody is.
   *
   * A name and not an id, resolved by the container exactly as {@link editor} is,
   * and null when it cannot be resolved. The row then draws no claim at all
   * rather than naming a stranger.
   */
  readonly claimedBy: string | null;
  /**
   * The caption under the row, as a translation key, or null for an ordinary row.
   *
   * Approval and the read-only note, and nothing else. The three indicators are
   * not captions: they have their own treatments in section 3.3, and a row can
   * carry two of them at once, which one line of text cannot.
   */
  readonly captionKey: string | null;
  /** How a write in flight on this row is going. Drives the 70% and the notices. */
  readonly write: LineWriteState;
  /**
   * The words of the write that failed (plan 0228). Null unless `write` is `failed`.
   * The row draws no retry: a tap opens the line.
   */
  readonly failure: FailureCopy | null;
  /**
   * Who overwrote this row, for the notice. Null unless `write` is `overwritten`,
   * and null even then when the name cannot be resolved (section 5.4).
   */
  readonly overwrittenBy: string | null;
  /**
   * How many comments this line has, as far as the client **knows**.
   *
   * The lines read carries the server's count (backend `0214`), so a row draws it
   * on a cold load and after a reload. A comment page this session loaded and the
   * `comment.added` events since keep it current. Events and write answers say
   * null, which means unknown, and they leave the count alone.
   *
   * Undefined rather than zero when no source has said, and the row draws nothing
   * in both cases. Rendering a confident zero for a line with nine comments on it
   * would be worse than rendering nothing.
   */
  readonly commentCount?: number;
  /**
   * Whether a tap opens the detail sheet.
   *
   * True for anybody holding `READ`, which is everybody who can see the row at
   * all, and that is the change (section 5.1). The tap used to **be** the tick, so
   * it followed `DECIDE` and a reader's rows sat there not answering; it opens
   * what the app knows about the thing now, and knowing is not a permission. The
   * page sets it true for every row; the reorder mode that set it false is gone
   * (velista `0189`).
   */
  readonly interactive: boolean;
  /**
   * Whether the quantity may actually be changed on this row.
   *
   * `DECIDE`, and separate from {@link interactive} for the first time, because
   * the tap and the drag stopped being one gesture. A `READ` caller gets a row
   * that opens and a stepper with no buttons, which is honest in both directions;
   * a `WRITE` only caller gets the same, and the page says once who does the
   * buying rather than letting each row refuse in turn.
   */
  readonly adjustable: boolean;
  /**
   * Whether to draw the two decision buttons on this row.
   *
   * Inline rather than in the detail sheet, because deciding is the whole reason
   * somebody is looking at a pending line and burying it one tap deeper would make
   * the queue tedious. True for `canDecide`, and only on a line actually waiting.
   */
  readonly decidable: boolean;
  /**
   * Whether to offer putting a turned down line back. `canDecide`, on a REJECTED
   * line.
   *
   * Restoring is the third outcome of the same decision the two buttons above
   * make, so it follows the same permission.
   */
  readonly restorable: boolean;
  /**
   * Who is editing this line right now, or null. Never the reader themselves.
   *
   * Advisory and nothing more (plan 0022, section 3): the row stays tappable, the
   * detail sheet still opens over it, and a simultaneous edit resolves exactly as
   * `0012` says it does. Null when nobody is editing and null when the editor's
   * name could not be resolved, because an id is not a person to the one reading
   * the row.
   */
  readonly editor: string | null;
}

/**
 * What the caller may do on this list.
 *
 * Derived booleans rather than the permission set itself, and that is the point of the
 * type: every component downstream renders from these and none of them has to learn what
 * a permission is. What changed in plan 0030 is where the booleans come from. They used
 * to be three guesses assembled from a zone role, with `canWrite` frankly optimistic,
 * because `ListView` carried no permission for the caller and there was no
 * `GET /v1/lists/:id/access`. The server sends the answer now (backend plan 0036,
 * section 7), so these are four membership tests on a set and a summary of it.
 *
 * `isStaff` is **not** an input any more. A zone `OWNER` or `ADMIN` holds all four
 * permissions on every list in their zone and the server sends them all four, so the
 * client has nothing left to special-case. That was the last place this screen
 * re-derived an authorization rule the server had already applied.
 *
 * `knownReader` is gone with it. It existed to record that a write had been refused, so
 * the page could stop guessing; there is nothing left to infer, and an inference kept
 * beside a fact is a second answer that will eventually disagree with the first.
 */
export interface ListAbilitiesVm {
  /** Add a line, edit or delete an unapproved one. `WRITE`. */
  readonly canWrite: boolean;
  /** Approve, reject, change an approved quantity. `DECIDE`. */
  readonly canDecide: boolean;
  /** Comment. `WRITE` or `DECIDE`; a read-only caller may not. */
  readonly canComment: boolean;
  /** Rename, configure, share and delete the list. `MANAGE`. */
  readonly canManage: boolean;
  /**
   * Nothing but `READ`, the empty set included. Drives the one banner that explains it.
   *
   * A summary of the four above rather than a fifth fact, so the banner is decided once
   * instead of by each surface asking "and none of the others either?". It is true for
   * an absent or unreadable `myPermissions` too, which is the deliberate inversion of
   * the old optimism: with four permissions there are eight or nine controls to be wrong
   * about, and guessing them all and correcting from refusals would be a screen that
   * rearranges itself as the user works (plan 0030, section 3.2).
   */
  readonly readOnly: boolean;
}

/**
 * One person who has this list open, as the header's presence row draws them.
 *
 * Richer than the bare name every other presence surface takes, because this is the
 * only one that opens: a card says "Ana and Marc are here" and stops there, while this
 * screen also answers who they are and how long they have been in the aisle.
 *
 * The reader is already gone by the time one of these exists, and so is anybody whose
 * name would not resolve, exactly as `presenceNames` has always decided it: presence
 * under reports by design (plan 0004, section 6.7) and an id is not a person.
 */
export interface ListViewerVm {
  readonly userId: string;
  /** Their name **in this group**, which is the only human readable name the API has. */
  readonly name: string;
  /**
   * Their role in the group, or null when the members have not arrived yet.
   *
   * The zone role rather than their permissions on this list, and it stays that way now
   * that `GET /v1/lists/:id/access` exists. The reason is no longer that the answer is
   * unavailable, it is that **the answer is not everybody's to see**: the access table
   * is `MANAGE` only (backend plan 0036, section 4.3), so a chip sourced from it would
   * say different things to two people standing in the same aisle looking at the same
   * sheet, which is worse than a chip that says less. The question this sheet asks is
   * also a question about the group, and the group's answer is the one that does not
   * change per list (plan 0029, and plan 0030 section 6.4).
   *
   * Null draws no chip rather than guessing MEMBER, which would demote an owner for as
   * long as one request is in flight.
   */
  readonly role: ZoneRole | null;
  /**
   * When this client first saw them here, or null.
   *
   * Not "when they opened the list": no presence payload carries a timestamp, so the
   * only honest instant available is the first snapshot **this** session saw them in.
   * Somebody who was already shopping when the reader arrived therefore reads as having
   * arrived with them, and a dropped socket restarts every clock, because
   * `PresenceStore` empties on a disconnect and nothing it held is true afterwards.
   */
  readonly since: Date | null;
}

/** The header: the list, the group it is in, and how far the shop has got. */
export interface ListHeaderVm {
  /** Null while a cold arrival is still finding the name (rule L2). */
  readonly listName: string | null;
  readonly zoneName: string | null;
  readonly wantedCount: number;
  readonly lineCount: number;
  /**
   * What the pending lines cost, formatted, or null with no priced line (velista
   * `0145`, section 6). An estimate: the lines with no product or no price add
   * nothing.
   */
  readonly cost?: string | null;
  /**
   * Whether {@link cost} is an estimate (velista `0182`, section 3): a weight, a
   * volume or a kilo piece added to it. The header draws "≈" before an estimate
   * and no mark before an exact sum.
   */
  readonly costEstimated?: boolean;
  /**
   * Who else has this list open right now, named and without the reader.
   *
   * It can only be filled because this page announces itself with `viewList`; while it
   * merely subscribed, the server's viewer set was empty forever and nobody ever saw
   * this row anywhere (plan 0022, section 2.1).
   *
   * Whole people rather than the bare names the resume card takes: this row opens, and
   * what it opens onto needs a role and an arrival time for each of them.
   */
  readonly viewers: readonly ListViewerVm[];
  /**
   * False only when the zone room was refused, which is the one case the band draws
   * (plan 0168, D7). A dropped connection leaves it true, because the page header
   * carries the connection mark.
   */
  readonly live: boolean;
}

/**
 * Every state the list page can be in (section 3.1).
 *
 * `loaded` covers the empty list too: the composer is the same composer and the header
 * is the same header, so an empty list is one sentence inside a loaded page rather than
 * a state that has to re-derive both.
 */
export type ListPageState =
  | { readonly kind: 'loading'; readonly header: ListHeaderVm }
  | {
      readonly kind: 'loaded';
      readonly header: ListHeaderVm;
      readonly lines: readonly LineRowVm[];
      readonly abilities: ListAbilitiesVm;
      /** Nothing on the list yet. The composer is focused, per section 3.1. */
      readonly empty: boolean;
      /**
       * Whether this list approves new lines by itself (backend plan 0037, section 3).
       *
       * A list fact rather than an ability, so it sits beside `abilities` and not inside
       * it. The page needs it in two places that both sit above a row: the optimistic
       * add, which has to construct its placeholder with the approval the server is
       * about to give it (plan 0030, section 5), and the detail sheet's warning, which is
       * absent on an auto-approving list because the split it warns about does not
       * happen there (section 4.1).
       */
      readonly autoApproveLines: boolean;
    }
  | {
      readonly kind: 'error';
      readonly messageKey: string;
      readonly correlationId: string | null;
    }
  /**
   * The reader cannot read the list, or the id names nothing. One state for both,
   * because a reader cannot tell them apart (velista 0156).
   */
  | { readonly kind: 'gone' };

/** One comment, ready to draw. */
export interface CommentRowVm {
  readonly id: string;
  /**
   * The author's name in this zone, or null when it cannot be resolved.
   *
   * Null renders `list.comments.someone`, never an id and never the word Unknown,
   * which reads like an error rather than like a person who left (section 5.4).
   */
  readonly author: string | null;
  /**
   * What was said, which for a voice comment is its transcript.
   *
   * Empty when the transcription failed or has not landed yet. The row draws
   * `list.comments.noTranscript` in its place rather than an empty bubble: a
   * recording nobody could transcribe is still a message somebody left (plan
   * 0039, section 3).
   */
  readonly body: string;
  /**
   * The recording to play, when this comment is one.
   *
   * `src` is the URL the player fetches **when play is pressed** and never
   * before: a thread with fifteen voice comments must not fetch fifteen files
   * because somebody opened it, and the length here is what lets the row be drawn
   * correctly before anything is downloaded (plan 0039, section 4).
   */
  readonly recording: {
    readonly src: string;
    readonly durationSeconds: number | null;
  } | null;
  /** How far the transcript got, so the row can say which. Null when typed. */
  readonly transcription: CommentTranscription | null;
  /**
   * A voice comment that is still being sent (plan 0039, section 5).
   *
   * A voice send takes seconds, and a composer sitting disabled with no bubble on
   * screen reads as a failure and gets pressed again. So a bubble appears the
   * moment sending starts, in the caller's own position, saying that a recording
   * is being sent. **It never shows a guess at the words**, because the client has
   * nothing to guess from and a bubble with invented text is worse than one that
   * says it is waiting.
   *
   * The typed path is untouched: one request with nothing racing it needs no
   * bubble that can be wrong.
   */
  readonly pending: boolean;
  readonly createdAt: Date;
  /** Whether this one is the caller's, which the sheet draws differently. */
  readonly mine: boolean;
}

/** One member, as a row in the share sheet. */
export interface ShareRowVm {
  readonly membershipId: string;
  readonly username: string;
  /**
   * What this member may do on the list. Empty is no access at all.
   *
   * A set drawn as four checkboxes, where a role was drawn as a segmented control. The
   * segmented control was right for three mutually exclusive states and cannot express a
   * set in which `WRITE` and `DECIDE` are independent (plan 0030, section 6.1).
   *
   * `READ` is ticked by the checkbox handler the moment any other box is ticked, which
   * matches what the server does to a non-empty set. That duplicates the feedback and
   * not the rule: the server enforces, and the sheet explains before the save rather
   * than after it.
   */
  readonly permissions: readonly ListPermission[];
  /**
   * The members of the set this row's checkboxes may **not** change, in either
   * direction.
   *
   * Not an ability, and deliberately not on `ListAbilitiesVm`. Whether the caller may
   * set `MANAGE` is a fact about the caller's zone role, which `MembershipStore` already
   * holds; nothing else on the list page needs it, and an ability only one sheet reads
   * would be a fact stored twice (plan 0030, section 6.1.1).
   *
   * One field covers both rules that produce it. A group staff row locks all four,
   * because staff hold everything on every list in the zone and it is not revocable.
   * Every other row locks `MANAGE` when the caller is not group staff, and nothing at
   * all when they are, because only the group appoints list admins.
   *
   * A locked box is drawn in its current state and **disabled**, which is the opposite
   * of what `LineRowVm.actions` does for a row menu, and the difference is deliberate:
   * an absent menu entry hides a capability that will never exist and needs no
   * explanation, while a locked List admin box is the answer to "why can Marc change who
   * uses this list?" and is visible in every other row of the same table. So it is
   * drawn, with `fixedReasonKey` drawn beside it.
   */
  readonly lockedPermissions: readonly ListPermission[];
  /**
   * Whether the whole row is beyond changing, checkboxes and all.
   *
   * True only for zone staff, who hold all four permissions on every list in the zone by
   * derivation and have no stored row to rewrite (backend plan 0036, section 2.4). Their
   * row is shown and fixed rather than hidden, because a hidden row invites the question
   * "why can Marc still edit this?" and this sheet is the only place that answers it.
   *
   * The list's **creator is no longer fixed**. Their power is an ordinary `list_access`
   * row now (backend plan 0036, section 2.5), so a group admin can rewrite it, `MANAGE`
   * included. To a list admin who is not staff the creator's row is an ordinary row with
   * its `MANAGE` box locked, like every other row, which is the asymmetry rendered: the
   * group appoints and unappoints, the list admin runs the list. What the creator keeps
   * is a label beside their name saying they made it.
   */
  readonly fixed: boolean;
  /**
   * Why it is fixed or partly locked, as a translation key. Null when it is neither.
   *
   * It explains `lockedPermissions` as well as `fixed`, because both need the same kind
   * of sentence in the same place: group admins always have full access to every list in
   * the group, or only group admins appoint list admins.
   */
  readonly fixedReasonKey: string | null;
  /**
   * What this person can do, in one word, for the row while it is closed (velista plan
   * 0036, section 5).
   *
   * A **subset of `permissions`** rather than a second answer: `selectShareSummary` is
   * the pure function that computes it, and the container calls it. It is on the view
   * model rather than in the row component because it is the row when the row is
   * collapsed, which is how every row starts, so it is the primary thing this type says
   * about a member and not a rendering detail.
   *
   * Empty means no access, which the row draws in words instead of as a badge. Group
   * staff summarise as `MANAGE` like anybody holding it, because the summary is about
   * what somebody can do and not about where it came from.
   */
  readonly summary: readonly ListPermission[];
  /**
   * Whether this row has been changed in this sitting and not yet saved.
   *
   * Marked in the summary rather than left open (section 6), so working through eight
   * members does not grow the sheet under the thumb that is about to press Save.
   */
  readonly edited: boolean;
}

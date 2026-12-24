import type {
  CommentTranscription,
  LineApprovalStatus,
  LineSuggestionReason,
  ListPermission,
  SettlementOutcome,
  TripKind,
  TripRowOutcome,
} from '../enums/list.enums';
import type { PageQuery, Paginated } from '../pagination';
import type { PieceEstimate } from '../units/line-amount';
import type { LineUnit, ProductSizing } from '../units/line-unit';
import type { ItemSnapshot, LocalizedText } from './catalog.messages';

/**
 * Shopping list, line, and comment message contracts (plan 0007). The gateway
 * calls these on core; core authorizes each against its own membership and
 * list-access tables using the resolved `userId`.
 */
export const LIST_PATTERNS = {
  create: 'list.create',
  setAccess: 'list.setAccess',
  getAccess: 'list.getAccess',
  update: 'list.update',
  delete: 'list.delete',
  list: 'list.list',
  /**
   * Which lists still want a given product (plan 0053, section 3). Answers the
   * "this is also on" indicator a line screen draws.
   *
   * It lives beside the list reads rather than beside the line ones because the
   * answer is a set of **lists**: the line that carries the product is how the
   * question is asked, not what it is about.
   */
  holdingItem: 'list.holdingItem',
  /**
   * Every readable list, with the lines of each one that hold a product (plan
   * 0196, section 3). A list that does not hold the product is in the answer
   * too, with no lines.
   */
  linesHoldingItem: 'list.linesHoldingItem',
  /**
   * The shopping trips that touched a list, newest first (plan 0122, section 3).
   * Live trips ride on the first response, ended ones come a page at a time.
   */
  trips: 'list.trips',
  /** What one trip did to each zone line of the list (plan 0122, section 4). */
  tripRows: 'list.tripRows',
  /**
   * Everything one trip did to one zone line: its buys, and who asked for the
   * amount (plan 0295). Not paged.
   */
  tripLine: 'list.tripLine',
  /**
   * Which lines of a list at zero are due again (plan 0123, section 5). Not
   * paged, and not capped: every due line (plan 0125).
   */
  suggestions: 'list.suggestions',
  /**
   * What the app calculated about one line: its days, its amount and whether it
   * stopped (plan 0301, section 4). Any standing line, due or not.
   */
  lineReminder: 'list.lineReminder',
} as const;

export const LINE_PATTERNS = {
  add: 'line.add',
  addMany: 'line.addMany',
  update: 'line.update',
  /**
   * Merge two lines of one list by their ids (backend plan 0293, target 5).
   * The line above on the list survives, as after a confirmed rename, so the
   * `id` of the answer can be either of the two lines.
   */
  merge: 'line.merge',
  addQuantity: 'line.addQuantity',
  /**
   * "Count the extra" (plan 0276, section 7): lower a line by what a raise's
   * report offered, refused when the line moved since that answer.
   */
  countExtra: 'line.countExtra',
  setApproval: 'line.setApproval',
  /**
   * Say what happened to a line on a trip (plan 0047, section 4). It replaced
   * `line.setStatus`, which moved a line between trip states a zone line no
   * longer carries.
   */
  settle: 'line.settle',
  /**
   * The product a settle on a line records when it names none (plan 0151). The
   * gateway asks before it reads a price, so it prices what core will write.
   */
  settlePick: 'line.settlePick',
  /** One line's own settlements, newest first (plan 0047, section 6.1). */
  settlements: 'line.settlements',
  /**
   * One product's settlements across every list the caller can read (plan 0047,
   * section 6.2). Keyed on the settlement's own copied `itemId`, never on a join
   * through lines whose product set may have moved since.
   */
  itemSettlements: 'line.itemSettlements',
  reorder: 'line.reorder',
  delete: 'line.delete',
  list: 'line.list',
} as const;

/**
 * The bounds a line's quantity has to satisfy, stated once (plan 0040, section
 * 3.5).
 *
 * The ceiling used to live only in the gateway DTO, which was survivable while
 * every write carried an absolute value the gateway had already checked. A delta
 * is computed **inside core**, so core is now the only place that can check the
 * result, and a bound written in two files is a bound that disagrees with itself
 * the first time one of them moves.
 */
/**
 * Zero, since plan 0047: a line at zero is a line the household knows about and
 * does not currently need, and it is the state the primary gesture on the list
 * page moves lines into. It used to be one, from when a line was a thing you
 * ticked off and a quantity of nothing was meaningless.
 *
 * **Zero is not deleted** (section 2.2). Deleting is a separate, confirmed
 * gesture and it is the only thing that discards the history, which is the whole
 * reason the model works. No write deletes a line because it reached 0 (plan
 * 0263 proposed it and was withdrawn on 2026-11-12); velista hides a line at 0
 * outside a search instead.
 *
 * **The ceiling is 99 999 base units** (plan 0262, the owner's ruling of
 * 2026-11-17): 99,999 kg, 99,999 l or 99 999 pieces, one number for the three
 * units. It was 100 000 from when a line counted pieces only, and 999 999 for a
 * few days before the ruling. A line already stored above it is still read,
 * and its next write must end at or below it. Every column that holds an
 * amount is `int`.
 */
export const LINE_QUANTITY_MIN = 0;
export const LINE_QUANTITY_MAX = 99999;

/**
 * How many lines one `line.addMany` may carry (plan 0040, section 6.1).
 *
 * A bound rather than a budget: fifty is well past any spoken sentence and past
 * any plausible paste, and its job is to stop one request writing an unbounded
 * number of rows.
 */
export const LINE_BATCH_MAX_ITEMS = 50;

/**
 * How many lines a `line_add_needs_choice` refusal names (plan 0228, section
 * 5). A list with eleven lines of one name is not a case a popover can draw
 * well, and a line past the cap is still on the list to be chosen there.
 */
export const LINE_ADD_CHOICE_MAX = 10;

/**
 * The largest set **a person may grow a line to** (plan 0048, section 1.1; plan
 * 0070, section 7).
 *
 * A bound rather than a budget, like the batch above it: a group is a few dozen
 * products at most, and a request naming more than this is a client bug or an
 * attempt to write an unbounded number of join rows from one call.
 *
 * It is not, and cannot be, a bound on the set's **size**. A line stays
 * subscribed to its group since plan 0070, so a growing group can carry one past
 * this number, and that is an accepted state rather than a bug: the alternative
 * is a subscription that silently stops working at a number the person cannot
 * see. The rule a client write is held to is therefore
 * `next.length <= max(LINE_ITEM_SET_MAX, current.length)`, which lets an over cap
 * line shrink and refuses to let it grow, and it lives in `LineService.update`
 * because that is the only place that knows the current size.
 */
export const LINE_ITEM_SET_MAX = 100;

/**
 * The structural bound on an `itemIds` array, which is a different number from
 * {@link LINE_ITEM_SET_MAX} and exists for a different reason (plan 0070,
 * section 7.2).
 *
 * `updateLine` used to state the cap as `maxItems: LINE_ITEM_SET_MAX`, and that
 * made an over cap line **uneditable**: at 104, a person removing one product
 * sends an array of 103 and gets a 400 before any service sees it, so they could
 * not shrink the line back under the cap by the rule that exists to keep it under
 * the cap. This is what that schema states instead: generous enough that no
 * curated group approaches it, small enough that a request body stays bounded.
 *
 * The sync respects it too and truncates a larger group in English name order,
 * which is the order `item.searchOffers` already caps by, so the two agree.
 *
 * `addLine` and `addLines` keep {@link LINE_ITEM_SET_MAX}: a new line starts
 * empty, so `max(100, 0)` is 100 and the schema is exactly right there.
 */
export const LINE_ITEM_SET_CEILING = 500;

export const COMMENT_PATTERNS = {
  add: 'comment.add',
  list: 'comment.list',
  /**
   * A comment that is a recording (plan 0045). Its own subject rather than a
   * second shape on `comment.add`, for the reason section 3 gives about the
   * route: the typed path is the busiest write in the product and it is left
   * untouched.
   */
  addVoice: 'comment.addVoice',
  /** The bytes back, gated on `READ` of the comment's list (plan 0045, section 5). */
  getAudio: 'comment.getAudio',
  /**
   * The transcript, once the assistant has produced one (plan 0045, section 4.1).
   *
   * Called by the gateway after it has already answered the caller, which is what
   * makes a provider outage cost a transcript and never a message.
   */
  setTranscription: 'comment.setTranscription',
} as const;

/** The counts shown alongside a full list (plan 0017, section 3.4). */
export interface ListCounts {
  /** Every line, whatever its approval or its quantity. */
  lineCount: number;
  /**
   * Lines with a quantity above zero: what the household wants right now (plan
   * 0047, section 2.3).
   *
   * It was `readyCount`, counting lines marked ready on some trip, and that is
   * the number a zone card should never have been showing: "four things needed"
   * is the useful figure and "four things already bought" never was. **Lines and
   * not units**, because a card has room for "4 things needed" and not for "17
   * units needed" (section 9).
   */
  wantedCount: number;
}

export interface ListView {
  id: string;
  zoneId: string;
  name: string;
  createdByUserId: string;
  /**
   * The line totals. Field names match `ZoneListPreview` deliberately, so the
   * frontend maps one shape whichever endpoint it came from (plan 0017, 3.4).
   */
  counts: ListCounts;
  /**
   * Whether a new line on this list is approved the moment it is added (plan
   * 0037, section 3). Configuration rather than a preference: changing it needs
   * `MANAGE`, and it governs only what a **new** line starts as.
   */
  autoApproveLines: boolean;
  /**
   * Whether every approved member of the zone may use this list, including
   * people who join later (plan 0042, section 2.1).
   *
   * State on the list rather than the one time action `shareWithZone` used to
   * be. `create` stores it, `update` may change it with `MANAGE`, and it is what
   * the approval path reads to decide what a new member is granted. Turning it
   * off revokes nobody: it governs who arrives next, and removing one person is
   * a row in the share sheet (section 2.2).
   */
  sharedWithZone: boolean;
  /**
   * What the **caller** may do on this list (plan 0036, section 7), including the
   * derived grant a zone OWNER or ADMIN holds on every list in the zone.
   *
   * It rides here rather than on a request of its own because it is per caller
   * data about a resource the caller is already fetching, and two round trips
   * could disagree for exactly as long as it took. It is what lets the client
   * stop offering controls and discovering from a refusal which of them existed.
   */
  myPermissions: ListPermission[];
  /** ISO 8601 UTC (plan 0017, section 7). */
  createdAt: string;
  /** ISO 8601 UTC (plan 0017, section 7). */
  updatedAt: string;
}

/**
 * One membership's stored permissions on one list.
 *
 * An **empty array means no access**, and `setAccess` stores it by deleting the
 * row rather than by writing an empty set (plan 0036, section 2.2). Group staff
 * never appear as an entry: their grant is derived from `ZoneRole` and there is
 * nothing stored to return or to revoke (section 2.4).
 */
export interface ListAccessEntry {
  membershipId: string;
  permissions: ListPermission[];
}

/** The stored access table for one list, as `GET /v1/lists/:id/access` returns it. */
export interface ListAccessView {
  listId: string;
  entries: ListAccessEntry[];
}

/**
 * What a person chose about being reminded of a line (plan 0301, section 1).
 * It belongs to the line, so everybody on the list shares it (F4).
 */
export interface LineReminder {
  /** False is "never": the line is not suggested. The other two are kept. */
  enabled: boolean;
  /** The chosen days, 1 to 365, or null for the calculated ones. */
  days: number | null;
  /**
   * The chosen amount of a suggestion, in the unit of the line, or null for
   * the amount the read works out. A change of the unit clears it (F6).
   */
  amount: number | null;
}

/** The bounds of {@link LineReminder.days} (plan 0301 F8). */
export const LINE_REMINDER_DAYS_MIN = 1;
export const LINE_REMINDER_DAYS_MAX = 365;

export interface LineView {
  id: string;
  listId: string;
  content: string;
  /**
   * How many of this the household wants **right now** (plan 0047, section 1).
   *
   * The line's only state: buying decrements it, zero means you are stocked, and
   * the line stays where it is until somebody deletes it on purpose. There is no
   * trip status beside it any more, because `READY` was a fact about one shopping
   * trip written onto a record that outlives every trip.
   *
   * Counted in {@link unit} since plan 0246: pieces or packs, grams or
   * millilitres, always an integer.
   */
  quantity: number;
  /**
   * What {@link quantity} counts (plan 0246, section 3.1). Base units only, so
   * 750 g is 750 and never 0.75.
   *
   * Any of the three on any line, whatever products it holds (plan 0299 E2).
   * A product the unit does not convert to has no price on the line (E3).
   */
  unit: LineUnit;
  /**
   * What one piece of this line weighs or holds, as a shopper estimates it, or
   * null (plan 0299 E4). Read only where the catalog has no conversion between
   * {@link unit} and the product (F4). It is one number for the line and not
   * for a product, and only an update clears it (F5).
   */
  pieceEstimate: PieceEstimate | null;
  /** What a person chose about being reminded of the line (plan 0301). */
  reminder: LineReminder;
  /**
   * The products this line stands for (plan 0048, section 1.1), in the order they
   * were attached. Empty for a free text line, which stays first class.
   *
   * It replaced a single nullable `itemId` that was null on every line ever
   * created. Picking a group in the composer copies the group's members here, and
   * removing a product the household never buys is an ordinary edit: a line is
   * its own hand made set, and the divergence always wins.
   *
   * The line no longer **forgets** where the set came from, which is the half of
   * plan 0048 section 1.1 that plan 0070 revises. Forgetting is one way to protect
   * a divergence and it is the way that also throws away every correction the
   * catalog will ever make; recording the divergence protects it just as well.
   * See {@link productGroupId} and {@link groupItemIds}.
   *
   * It keeps its meaning and its shape: it is what the hash is computed from,
   * what `0050` dedups on, what velista `0043` matches on and what a basket's
   * options are built from. Replacing it with an array of objects would rewrite
   * all of those to derive the array back.
   */
  itemIds: string[];
  /**
   * The product group this line is subscribed to, or null for a hand made set
   * (plan 0070, section 9).
   *
   * Null on every line plan 0048 created, and on every line since that was
   * assembled by hand. Existing lines are **not** retro bound by matching their
   * `itemSetHash` against a group's members: a line whose set happens to match
   * Milk's members today was still assembled by a person, and enrolling it into a
   * subscription it never asked for is an edit nobody asked for, applied to every
   * household at once (section 10).
   */
  productGroupId: string | null;
  /**
   * The subset of {@link itemIds} the group put there and nobody has adopted.
   * Empty for every line that is not subscribed, which is every line 0048
   * created.
   *
   * A subset rather than a second array of objects, because there are exactly two
   * sources: what is not here was put there by a person, whether they typed it or
   * adopted what the group offered. Velista `0065` draws the chip from it, and the
   * adoption gesture is what moves an id out of it for good.
   */
  groupItemIds: string[];
  /**
   * The one product of {@link itemIds} the household wants, or null (plan 0199,
   * section 1).
   *
   * On the line and not on a product, because a product here is an id and not an
   * object. It is always one of `itemIds`: every write that takes that product
   * off the line clears this in the same transaction (section 2, rule 2).
   *
   * Not part of the identity of a line. Two lines that differ only here are the
   * same line, so it is in neither {@link itemSetHash} nor the merge key.
   */
  favoriteItemId: string | null;
  /**
   * The chain this line is bought at, or null (plan 0199, section 1). A
   * supermarket and never a shop.
   *
   * An opaque catalog id, exactly as an `itemId` is: core never asks the catalog
   * whether it exists. It does not depend on the products, so it stays when the
   * set changes and when the set becomes empty. Only an update clears it.
   */
  preferredSupermarketId: string | null;
  /**
   * The root category of the catalog a person put this line in, or null (backend
   * plan 0297).
   *
   * An opaque catalog id. The gateway checked that it was a root when it was
   * written, and it is answered as stored: the catalog can have deleted the
   * category since, and a client reads an id it cannot name as no category. It
   * has an effect only on a line with no product, and it stays when the line
   * gets one.
   */
  categoryId: string | null;
  /**
   * Whether a person typed the name of this line (plan 0207, section 1).
   *
   * False means that {@link content} is the name a product had when the line
   * was made, and no person chose it. `content` is present and is read as
   * before in both cases: this is a fact beside the name and not a second name.
   *
   * **A line with no product is always named**, so a reader that draws the
   * product in place of the name of a line that is not named always has one.
   * Every line that existed before this plan says true.
   */
  named: boolean;
  /**
   * A digest of the sorted distinct {@link itemIds}, or null while the set is
   * empty (plan 0048, section 1.1).
   *
   * What makes the hand made sets legible. Two lines carrying the same products
   * carry the same hash **however the products got there**, which is what the
   * dedup rule in `0050` merges on and what the cross list indicator in velista
   * `0043` matches on.
   */
  itemSetHash: string | null;
  position: number;
  approvalStatus: LineApprovalStatus;
  createdByUserId: string;
  approvedByUserId: string | null;
  version: number;
  /**
   * How many `BOUGHT` settlements this line has ever had (plan 0047, section 5).
   *
   * Here, on the line, because it is half of an indicator the list page draws on
   * every row and neither half is computable from anything else the line carries.
   * `quantity = 0` alone cannot tell a thing the household has just bought from a
   * thing somebody typed and has never needed, and those two rows are drawn
   * differently on purpose (velista `0043`, section 3.2). The alternative was a
   * settlements read per row, which is a request per line to answer a question the
   * page asks about all of them at once.
   *
   * A **count** rather than a boolean, because the two readings are the same width
   * on the wire and the number is the one that survives the next question. It is
   * cumulative and never resets: a line bought, run down to zero and bought again
   * has two, and a settled line put back up to three still has them.
   */
  boughtCount: number;
  /**
   * The outcome of this line's most recent settlement, or null when it has none.
   *
   * The other half of the indicators, and the reason it is the **most recent** one
   * rather than a flag: "they did not have it" is a fact about the last trip and
   * expires the moment somebody does buy it, so it cannot be stored and has to be
   * read off the top of the history (plan 0047, section 5).
   */
  lastSettlementOutcome: SettlementOutcome | null;
  /**
   * Whether somebody is out buying this right now (plan 0052, section 4).
   *
   * The third indicator plan 0047 section 5 lists, and the one that could not be
   * derived from the line's own history: the line is carried by a basket that has
   * been composed and not yet finished, so putting it in a second trolley buys the
   * household two of it.
   *
   * It is **state on the line and not only an event**, which is the correction
   * plan 0052 makes to plan 0051. An event tells a connected client what changed
   * and tells a client that connects afterwards nothing at all, and a shopping
   * trip lasts an hour while a phone sleeps in a pocket. Announced as well as
   * read, exactly like {@link boughtCount}, so a reconnect and a live socket agree.
   *
   * **Derived on read and stored nowhere.** A flag on the line would have to stay
   * correct across basket deletion, account deletion, a trip nobody ever took and
   * a line carried by two baskets at once, and every one of those is a way to
   * leave a line claimed by a basket that no longer exists.
   */
  claimed: boolean;
  /**
   * Who is out buying it: the basket's **owner**, or null.
   *
   * The owner and never the participant holding the line (plan 0052, section 2). A
   * basket shared with three guests is still one person's trip from the
   * household's point of view, and naming a guest to a zone member would disclose
   * a participant of a private basket to somebody who is not on it. "Ana is buying
   * this" is true when Ana's guest is the one in the shop.
   *
   * Null on an unclaimed line, and **also** null on a claimed one whose owner has
   * since left the zone (section 6): the line still reports `claimed`, without a
   * name. Access is resolved at request time everywhere else here and this is the
   * same rule, so a zone a person left takes their name with it.
   */
  claimedByUserId: string | null;
  /**
   * How many comments the line has, or null when this answer does not say
   * (plan 0214, section 2).
   *
   * **A number on the lines read** (`GET /v1/lists/:id/lines`), counted for the
   * whole page in one query, and 0 on a line with no comment. **Null
   * everywhere else**: the `line.added` and `line.updated` events and the
   * answer of every write carry null, which means "unknown" and never "none",
   * so that no write pays for a count. A client keeps the count it already
   * holds when a line arrives with null.
   */
  commentCount: number | null;
  /**
   * When the line last joined its list, ISO 8601 UTC with millisecond
   * precision (backend plan 0296, target 8).
   *
   * A line joins when it is created, or when a write that asks for it raises
   * its quantity from 0 or less to above 0. A buy, the undo of a buy and every
   * other edit leave it alone. The list's default order is this, newest first.
   */
  joinedAt: string;
  /** ISO 8601 UTC (plan 0017, section 7). */
  createdAt: string;
  /** ISO 8601 UTC (plan 0017, section 7). */
  updatedAt: string;
}

/**
 * What one line's settlements say about it, as the line read derives it.
 *
 * The two fields {@link LineView} carries, named together so the query that
 * computes them for a whole page and the mapper that writes them onto one line
 * agree by type rather than by argument order.
 */
export interface LineSettlementSummary {
  boughtCount: number;
  lastOutcome: SettlementOutcome | null;
}

/** A line with no settlements at all, which is every line the moment it is added. */
export const NO_LINE_SETTLEMENTS: LineSettlementSummary = {
  boughtCount: 0,
  lastOutcome: null,
};

/**
 * Whether a line is in somebody's live basket, as the line read derives it.
 *
 * The two fields {@link LineView} carries, named together for the same reason
 * {@link LineSettlementSummary} is: the query that answers them for a whole page
 * and the mapper that writes them onto one line agree by type rather than by
 * argument order.
 *
 * The pair is not one nullable field, and that is section 6 of plan 0052 rather
 * than an oversight. `claimed` without a `claimedByUserId` is a real state, and
 * collapsing the two would make a claim whose owner has left the zone
 * indistinguishable from no claim at all.
 */
export interface LineClaim {
  claimed: boolean;
  claimedByUserId: string | null;
}

/** A line nobody is out buying, which is every line most of the time. */
export const NO_LINE_CLAIM: LineClaim = {
  claimed: false,
  claimedByUserId: null,
};

/** One zone line named by a claim change, with the list that holds it. */
export interface LineClaimRef {
  lineId: string;
  listId: string;
}

/**
 * A line is, or is no longer, in somebody's live basket (plan 0052), on the
 * **zone** room. The payload of {@link RealtimeEvent.LineClaimChanged}.
 *
 * ## What it may say, which is very little
 *
 * That a line is claimed and whose it is. Not what else is in the basket, not
 * where they are shopping, not what it costs, and **not the basket id**.
 * That last omission is the load bearing one: an id in a payload is an invitation
 * for a client to fetch it, and the refusal would then be the only thing standing
 * between a zone member and somebody else's basket. The event names a person, not
 * a basket.
 *
 * ## Why it names many lines and not one
 *
 * A run takes every wanted line of every list it drew from, and a per line fan out
 * of a hundred events into a household room is a self inflicted problem (section
 * 3.1). One event per zone room carries the whole burst, and the single line
 * transitions use the same shape with one entry rather than a second payload that
 * could drift from this one.
 *
 * The zone is the room's own addressing and rides the envelope as well; the list
 * is per line, because one basket draws from several lists of one zone at once.
 */
export interface LineClaimChangedEvent {
  zoneId: string;
  /** Whether the lines named are now claimed. False is a release. */
  claimed: boolean;
  /** The basket's owner, or null on a release and on a name the reader may not have. */
  claimedByUserId: string | null;
  lines: LineClaimRef[];
}

/**
 * What a recording on a comment weighs and how long it runs (plan 0045).
 *
 * It lives on the comment and not on the audio row, so a comment listing can draw
 * a player without the bytes ever entering the query: the whole point of keeping
 * `comment_audio` in its own table (section 2).
 */
export interface CommentRecording {
  /** What the browser recorded in, from the accepted list. */
  contentType: string;
  /** The stored size. The only number anything enforces on. */
  byteLength: number;
  /**
   * What the client said it lasts, or null when it said nothing.
   *
   * **Never trusted** (section 6). It is metadata for drawing a row before the
   * file is fetched; nothing authorizes on it and nothing rejects on it.
   */
  durationSeconds: number | null;
}

export interface CommentView {
  id: string;
  lineId: string;
  authorUserId: string;
  /**
   * The comment's text, which for a voice comment is its transcript.
   *
   * **It can be empty**, which every reader has to hold (plan 0045, section 4.2):
   * a comment whose transcription failed is a valid comment, and the client draws
   * a neutral phrase in its place rather than an empty bubble.
   */
  body: string;
  /** The recording, when this comment is one. Null for a typed comment. */
  recording: CommentRecording | null;
  /** How far the transcript got. Null for a typed comment, which has no transcript. */
  transcription: CommentTranscription | null;
  createdAt: string;
}

/** The bytes, base64 encoded for the broker (plan 0045, section 3). */
export interface CommentAudioView {
  commentId: string;
  contentType: string;
  /** Base64. It is decoded once, at the gateway, on the way to the caller. */
  audio: string;
}

export interface CreateListRequest {
  userId: string;
  zoneId: string;
  name: string;
  /**
   * Give every approved member of the zone access to the new list (plan 0034).
   *
   * **Optional, and absent means true.** A list nobody but its creator can open is
   * the rarer thing somebody chooses on purpose, and the field was added after
   * clients existed that do not send it; both point the default the same way. So an
   * older client keeps getting the shared list it has no way to ask for, rather than
   * silently starting to create private ones the moment this shipped.
   */
  shareWithZone?: boolean;
}

export interface SetListAccessRequest {
  userId: string;
  listId: string;
  entries: ListAccessEntry[];
}

export interface UpdateListRequest {
  userId: string;
  listId: string;
  name?: string;
  /** Turn approval on a new line on or off (plan 0037, section 3). `MANAGE`. */
  autoApproveLines?: boolean;
  /**
   * Open the list to its zone, or stop opening it (plan 0042, section 2.1).
   * `MANAGE`.
   *
   * Turning it **on** grants `{READ, WRITE, DECIDE}` to every currently approved
   * non staff member, exactly as creation does, widening rather than replacing
   * what anybody already holds. Turning it **off** revokes nobody.
   */
  sharedWithZone?: boolean;
}

/** Read a list's stored access table (plan 0036, section 6). `MANAGE` only. */
export interface GetListAccessRequest {
  userId: string;
  listId: string;
}

/**
 * The caller's own permissions on one list changed (plan 0036, section 8).
 *
 * Addressed to the person behind the membership rather than to the list room,
 * because the room event names nobody and, by construction, cannot reach the one
 * person it most needs to: somebody who has just been **granted** access was
 * never in the room to hear it.
 *
 * An empty `permissions` is somebody who has just lost the list entirely.
 */
export interface ListMyAccessChangedEvent {
  listId: string;
  zoneId: string;
  permissions: ListPermission[];
}

export interface ListIdRequest {
  userId: string;
  listId: string;
}

export interface ListListsRequest extends PageQuery {
  userId: string;
  zoneId: string;
}

/**
 * The basket a write to a list came through (plan 0138, section 4).
 *
 * **Core internal, and it never crosses the broker.** The basket services of plan
 * 0136 call `LineService` in process and set this so the change record says who
 * acted and where; the gateway's list DTOs do not carry it, and
 * `forbidNonWhitelisted` refuses it from a client.
 *
 * It is the **actor's** identity and not the account the write was authorized
 * against. Those differ on every delegated write: changing what a household asks
 * for is checked against the basket's owner (plan 0131) while the person doing it
 * may be a guest, so `userId` here is the participant's own account and is null
 * for a guest.
 */
export interface LineWriteVia {
  participantId: string;
  basketId: string;
  /** The participant's own account, null for a guest. */
  userId: string | null;
}

export interface AddLineRequest {
  userId: string;
  listId: string;
  content: string;
  /**
   * The amount of a line the add creates, or of the raise of a line kept at
   * zero (plan 0260) or of the line {@link intoLineId} names (plan 0300). An add
   * that meets a wanted line nobody chose writes nothing. Absent is one step of
   * {@link unit} (`defaultQuantityOf`).
   */
  quantity?: number;
  /**
   * What {@link quantity} counts (plan 0246, section 3.2). Absent is `UNIT`.
   * No unit is refused for the products of the add (plan 0299 E1). A product
   * add that meets only lines of another unit joins one its amount converts to,
   * and is refused with `line_unit_differs` and {@link LineUnitDiffersDetails}
   * when nothing converts (plan 0299 E5). A free text add is never
   * refused for a unit: it meets a line of any unit by name, and its unit only
   * shapes a line it creates (R4), which counts in that unit, any of the
   * three (the owner, 2026-11-17).
   */
  unit?: LineUnit;
  /** Set by a basket write alone (plan 0138). Never sent by a client. */
  via?: LineWriteVia;
  /**
   * The products this line stands for (plan 0048, section 1.1). Opaque references
   * into the catalog, validated as UUIDs in application code and never a database
   * foreign key: catalog is a separate service with its own database and core
   * never joins to it.
   *
   * Absent or empty is a free text line, which is deliberately still the ordinary
   * case: typing something and ignoring the dropdown adds a plain line.
   */
  itemIds?: string[];
  /**
   * The size fields of {@link itemIds}, by item id (plan 0299, section 5.2).
   * Written by the gateway from catalog, never by a client. What an add that
   * meets a line of another unit converts with. A product that is absent, or
   * no field at all, is a product nothing is known about.
   */
  sizing?: Record<string, ProductSizing>;
  /**
   * The group the composer says this set came from (plan 0070, section 9), which
   * subscribes the new line to it.
   *
   * **The server does not re-derive the set from the group.** The suggestion
   * already carries the members it offers and one tap adds the line, so a second
   * read of the group here would let the line be created with different products
   * than the row the person tapped said it would add.
   *
   * Only on a single add and not on {@link AddLinesItem}: a batch is a paste, an
   * import or the assistant, none of which is somebody picking a group in the
   * composer.
   */
  productGroupId?: string;
  /** The same flag {@link AddLinesItem} carries. */
  named?: boolean;
  /**
   * The root category of a line the add creates (backend plan 0297), and never
   * written on a line that exists (plan 0300, rule 11).
   *
   * Beside {@link newLine}, **absent and null differ**. Null says "a line with
   * no category", and is refused with `line_category_taken` when the name has
   * one. Absent is a client of before plan 0300, which is never refused.
   *
   * On a free text add that neither asks nor answers, it picks the line the add
   * lands on: the one of the name with no product that stores it comes first.
   * With {@link intoLineId} it is not read, and with {@link askIfAmbiguous} it
   * keeps no line out of the question.
   */
  categoryId?: string | null;
  /**
   * The caller can ask the person which line an add means (plan 0228; plan
   * 0300, rule 2). A typed name that the list already holds is then refused
   * with `line_add_needs_choice` and {@link LineAddNeedsChoiceDetails}, also
   * when one line holds it, and nothing is written. The one exception is a
   * single line that holds a product, which is met with no question. An add of
   * a product asks only when it meets two or more lines.
   *
   * Absent or false, a typed name lands on one line (plan 0300, rule 9): the
   * line with no product that stores {@link categoryId} when one is stated,
   * else the one with no category, else the first with no product, else the
   * first. Wanted, nothing is written; at zero, it is raised. A product add that
   * meets two or more lines writes nothing and answers with all of them. It is
   * never asked about a unit, and {@link newLine} wins over it.
   */
  askIfAmbiguous?: boolean;
  /**
   * The line the person chose, the answer to `line_add_needs_choice` (plan
   * 0228; the owner, 2026-11-16), on a free text add or a product add. It must
   * be one of the lines the add meets; any other id, a line of another list
   * and a `REJECTED` line are the line not found refusal, and the add never
   * falls back to a new line. The line is raised by the add's amount, wanted
   * or at zero, and the answer is `RAISED` (plan 0300, rule 4). On a line of
   * another unit that is the amount converted, or one step of the line's own
   * unit for a typed name or an add that states no amount (plan 0299, section
   * 5.2). A product add whose stated amount no longer converts to the line's
   * unit is refused with `line_unit_differs` and nothing is written (the
   * owner, 2026-12-23). A line that holds `LINE_QUANTITY_MAX` already, an add
   * of 0 in the unit of the line or in one that converts to it, and a wanted
   * line whose quantity this caller may not edit, answer
   * `ALREADY_ON_LIST` and nothing is written. The last is an approved line,
   * for a caller with neither `DECIDE` nor `MANAGE` (rule 5): never a
   * forbidden refusal. Its category stays. Refused beside `newLine: true`.
   */
  intoLineId?: string;
  /**
   * The person asked for a new line of this typed name (plan 0228; plan 0300,
   * rules 6 to 8). With {@link categoryId} in the request, null included, a line
   * with no product is created in it, or the add is refused with
   * `line_category_taken` and {@link LineCategoryTakenDetails} when a line of
   * the name with no product stores that one. With no `categoryId` it is never
   * refused: it creates a line with no category, or meets the one there is.
   * True wins over {@link askIfAmbiguous}. Refused
   * as a validation error under `newLine` on an add that carries products or a
   * group (the owner, 2026-11-16): a second line of one product in one unit is
   * what plan 0260 prevents.
   */
  newLine?: boolean;
  /**
   * Ask for {@link AddLineResult.extra} (plan 0276): on a `RAISED` answer,
   * what the raise took into the ask. The raise takes it in with or without
   * this flag; the flag only adds the report.
   */
  reportExtra?: boolean;
}

/**
 * One line a `line_add_needs_choice` refusal offers (plan 0228, section 3),
 * as it stood when the add was refused, and what choosing it does (the owner,
 * 2026-11-16). The client draws the product from its own catalog read of
 * {@link itemIds}.
 */
export interface LineAddChoice {
  lineId: string;
  content: string;
  named: boolean;
  quantity: number;
  /**
   * What {@link quantity} counts (plan 0246, section 3.1), the line's own, so
   * a client can say what each line becomes in its own unit.
   */
  unit: LineUnit;
  itemIds: string[];
  productGroupId: string | null;
  /**
   * The category the line stores, or null (plan 0298), so two lines of one
   * name can be told apart.
   */
  categoryId: string | null;
  approvalStatus: LineApprovalStatus;
  /**
   * What the add answers when this line is chosen (plan 0300, rule 3).
   * `RAISED`, wanted or at zero: it is raised to {@link resultingQuantity}.
   * `ALREADY_ON_LIST` only for a line that the choice does not change: one
   * that holds `LINE_QUANTITY_MAX` already, any line of the add's unit, or
   * of one that converts to it, when the add states quantity 0, or a wanted
   * line whose quantity **this caller** may not edit (rule 5). So two members
   * can read two outcomes for one line.
   */
  outcome: LineAddChoiceOutcome;
  /**
   * The line's quantity once it is chosen, in {@link unit}: {@link quantity}
   * itself for `ALREADY_ON_LIST`, and the raised amount for `RAISED`.
   */
  resultingQuantity: number;
}

/** What choosing one line of a `line_add_needs_choice` refusal does. */
export type LineAddChoiceOutcome = 'RAISED' | 'ALREADY_ON_LIST';

/**
 * The `details` a `line_add_needs_choice` refusal carries (plan 0228,
 * section 3): every line the add meets, wanted and kept alike (the owner,
 * 2026-11-16), in list order, at most {@link LINE_ADD_CHOICE_MAX} of
 * them. The line with no product and no category is always one of them (plan
 * 0300, rule 3).
 */
export interface LineAddNeedsChoiceDetails {
  lines: LineAddChoice[];
  /**
   * Whether the person can answer with `newLine: true`. True for every typed
   * name (plan 0300, D12), and false on an add of a product or a group, which
   * refuses that answer. It does not say that a category is still free: the
   * categories are catalog's, and the client knows them.
   */
  newLineOffered: boolean;
}

/**
 * The `details` a `line_category_taken` refusal carries (plan 0300, rule 6):
 * the line of the typed name with no product that already stores the category
 * the new line was asked for in, null for none.
 */
export interface LineCategoryTakenDetails {
  lineId: string;
  categoryId: string | null;
}

/**
 * The three things an add can do (plan 0260, R1), in the order of
 * {@link AddLineOutcome}.
 */
export const ADD_LINE_OUTCOMES = [
  'CREATED',
  'RAISED',
  'ALREADY_ON_LIST',
] as const;

/**
 * What an add did (plan 0260, R1). `CREATED` made a line at the add's amount.
 * `RAISED` put the add's amount on a line: one kept at zero (R2), or the one a
 * person chose with `intoLineId`, wanted or not (plan 0300, rule 4).
 * `ALREADY_ON_LIST` met a wanted line nobody chose, a chosen line that is full,
 * that the add states 0 for or whose quantity the caller may not edit, or two
 * or more lines of a product it could not choose between, and wrote nothing.
 */
export type AddLineOutcome = (typeof ADD_LINE_OUTCOMES)[number];

/**
 * What an add did (plan 0091, section 4; plan 0260, section 2).
 *
 * A zone list holds one line per normalized name, so an add created a line,
 * raised one kept at zero, or met one already wanted and left it as it was. A
 * caller that has to say something about it, the assistant reading its answer
 * back to a person, cannot tell from the line alone.
 *
 * The line is the line as it now stands in every case, so a client that only
 * draws it upserts by id and needs to read no flag. An `ALREADY_ON_LIST` answer
 * carries the line's own `version`, unchanged.
 */
export interface AddLineResult {
  /**
   * The line created or raised, or the line the add landed on (plan 0300, rule
   * 9), which is not always the first of {@link alreadyOnList}. A product add
   * that met two or more lines names the first of them.
   */
  line: LineView;
  /**
   * True when the add landed on a line that was already there: `RAISED` or
   * `ALREADY_ON_LIST`. Kept so a client that reads no {@link outcome} marks
   * the row it already draws (plan 0260 R1).
   */
  merged: boolean;
  outcome: AddLineOutcome;
  /**
   * Every line the add met and left as it was, in list order, at
   * most {@link LINE_ADD_CHOICE_MAX}. Empty unless {@link outcome} is
   * `ALREADY_ON_LIST`; then {@link line} is one of them. One entry is a wanted
   * line. Two or more are every line the add met, lines at zero included,
   * when the add could not ask which one (no `askIfAmbiguous`, or a batch
   * item): nothing was written for it (the owner, 2026-11-16).
   */
  alreadyOnList: LineView[];
  /**
   * What the raise took into the ask (plan 0276), only on a `RAISED` answer
   * to a request that carried `reportExtra: true`.
   */
  extra?: AbsorbedExtra;
}

/**
 * The `details` a `line_unit_differs` refusal of an add carries (plan 0260,
 * section 3). A merge throws the same code with no details.
 */
export interface LineUnitDiffersDetails {
  /** The line the add met, which counts in another unit. */
  line: {
    lineId: string;
    content: string;
    unit: LineUnit;
    quantity: number;
  };
  /** What the add counted in. */
  unit: LineUnit;
  /** The batch item's position, or null on a single add. */
  index: number | null;
}

/** One line of a {@link AddLinesRequest} batch (plan 0040, section 6.5). */
export interface AddLinesItem {
  content: string;
  quantity?: number;
  /**
   * What {@link quantity} counts (plan 0246, section 3.2). Absent is `UNIT`.
   * Two items of one product in two units are refused as a validation error
   * before anything is read (plan 0260 R7).
   */
  unit?: LineUnit;
  /** The same product set {@link AddLineRequest} carries. */
  itemIds?: string[];
  /** As {@link AddLineRequest.sizing}: written by the gateway. */
  sizing?: Record<string, ProductSizing>;
  /**
   * Whether a person typed {@link content} (plan 0207, section 1.3). Absent
   * means true, which is what every caller written before the flag sends.
   *
   * False is kept only when the line holds a product: a line with no product
   * is always named. An add that raises a line that is already there leaves the
   * flag of that line as it is.
   */
  named?: boolean;
  /**
   * The root category of the line this add creates (backend plan 0297). Absent
   * and null both mean none. A typed item that meets several lines of its name
   * lands on the one that stores it first (plan 0300, rule 10). An add that
   * meets a line that is already there leaves the category of that line as it
   * is.
   *
   * Core checks its shape and nothing else. The gateway checks that it is a
   * root.
   */
  categoryId?: string | null;
}

/**
 * Add up to {@link LINE_BATCH_MAX_ITEMS} lines in one transaction (plan 0040,
 * section 6).
 *
 * **All or nothing**, and the response is one {@link AddLineResult} per item in
 * request order. Nothing that can fail for one item can succeed for its
 * neighbour: access is a property of the list and the caller, the approval rules
 * are a property of their permissions and the list's `autoApproveLines`, and the
 * per item bounds have already produced a 400 for the whole request at the
 * gateway. So a per item result envelope would be a new response idiom describing
 * a partial failure the design cannot produce, and `merged` is a report about a
 * write that succeeded rather than one that did not.
 *
 * **It follows the single add per item, and never sums** (plan 0260 R6), and
 * it cannot ask, so a typed item lands on one line (plan 0300, rule 10). An
 * item that meets a wanted line, or a line an earlier item of this batch
 * created or raised, writes nothing and answers `ALREADY_ON_LIST`. So two items
 * naming one thing make one line at the first item's amount, and both slots of
 * the answer name that line. A product item that meets only a line of another
 * unit joins it when its amount converts (plan 0299 E5). One that does not
 * convert refuses the whole batch with `line_unit_differs`, `details.index`
 * naming the item (R7).
 */
export interface AddLinesRequest {
  userId: string;
  listId: string;
  items: AddLinesItem[];
}

export interface UpdateLineRequest {
  userId: string;
  lineId: string;
  /** Set by a basket write alone (plan 0138). Never sent by a client. */
  via?: LineWriteVia;
  content?: string;
  quantity?: number;
  /**
   * Change what {@link quantity} counts (plan 0246, section 3.2).
   *
   * **A unit change must name `quantity`**, the amount it starts from, or it
   * is refused as a validation error: 500 read as 500 pieces after a chip
   * moved from grams is worse than a reset. The client sends
   * `defaultQuantityOf` the new unit. Absent leaves the unit alone, also when
   * the products change. Any line takes any of the three: nothing about its
   * products is checked (plan 0299 E1 and E2).
   */
  unit?: LineUnit;
  /**
   * What one piece weighs or holds, as the shopper estimates it (plan 0299
   * E4). **Null clears it, and an absent field leaves it alone.** The amount is
   * a whole number of grams or millilitres from 1 to `LINE_QUANTITY_MAX`. Who
   * may change the quantity of the line may change this (F6).
   */
  pieceEstimate?: PieceEstimate | null;
  /**
   * What a person chooses about being reminded of the line (plan 0301). An
   * absent key is left as it is, and null `days` or `amount` give that value
   * back to the app. It needs `WRITE`, and alone it leaves the approval (F5).
   *
   * **A reminder sent in a request that ends in a merge is lost.** The line
   * that survives keeps its own, whichever of the two it is.
   */
  reminder?: Partial<LineReminder>;
  /**
   * The quantity the client saw (plan 0209, section 2.2). When present, the
   * line must still hold it when the edit reads the line under its lock, or
   * the edit is refused with `stale_quantity` and writes nothing, as the
   * basket's demand route refuses a stale `from`. Absent, the edit writes
   * what it was given.
   */
  from?: number;
  /**
   * Replace the line's product set (plan 0048, section 1.1). An empty array
   * clears it and returns the line to free text.
   *
   * A whole set and not an add or a remove, for the same reason `reorder` takes
   * the whole order: the client holds the set it is drawing, and two callers
   * trimming different products from one line should race over a value somebody
   * chose rather than compose into a set neither of them meant.
   *
   * Bounded by {@link LINE_ITEM_SET_CEILING} on the wire and by
   * `max(LINE_ITEM_SET_MAX, current.length)` in core (plan 0070, section 7). The
   * schema cannot state the real rule, because only core knows how many products
   * the line holds right now, and a schema that stated the cap alone would leave
   * an over cap line unable to shrink.
   */
  itemIds?: string[];
  /**
   * Products to move from `GROUP` to `USER` without otherwise changing the set
   * (plan 0070, section 9): the adoption gesture velista `0065` draws.
   *
   * A separate field rather than an inference from {@link itemIds}, because a set
   * replacement that happens to keep a product is not a statement about who owns
   * it. Reading adoption out of it would adopt the whole line every time somebody
   * removed one product, which is the opposite of what they did.
   *
   * Ids the line does not hold are ignored, and adopting an already adopted
   * product is a no op: provenance moves one way (section 3), so this can only
   * ever settle a product onto the person holding the line.
   */
  adoptItemIds?: string[];
  /**
   * The favourite product of the line (plan 0199, section 2).
   *
   * **Null clears it, and an absent field leaves it alone.** An id must be one
   * of the products of the line as the set stands after this same update, so one
   * request can add a product and make it the favourite. Any other id is refused
   * with `validation_failed`.
   */
  favoriteItemId?: string | null;
  /**
   * The chain the line is bought at (plan 0199, section 2). Null clears it, and
   * an absent field leaves it alone. Opaque: core checks its shape and nothing
   * else.
   */
  preferredSupermarketId?: string | null;
  /**
   * The root category of the line (backend plan 0297). Null clears it, and an
   * absent field leaves it alone. An edit that names nothing else leaves the
   * approval of the line as it is. Core checks its shape and nothing else.
   */
  categoryId?: string | null;
  /**
   * Whether a person typed the name of the line (plan 0207, section 1.3).
   *
   * - **Absent with `content`**: the line becomes named. A write of a name
   *   that says nothing else means a person typed it.
   * - **Absent with no `content`**: the flag stays as it is.
   * - **False with `content`**: the name is taken away, and `content` is the
   *   name of a product. A new name that another line holds still collides as
   *   every rename does, by the rule {@link confirmMerge} states.
   * - **False alone**: the flag changes and the name stays.
   *
   * A line that this update leaves with no product is named, whatever this
   * says.
   */
  named?: boolean;
  /**
   * Merge this line with the line the new name already belongs to (plan 0112,
   * section 2).
   *
   * A rename onto a name another line of the list holds is refused with
   * `line_merge_required` unless this is `true`, and the refusal writes nothing.
   *
   * Between two lines with no product, a line holds the name only when it
   * stores the same category, and none is the same as none. With a product or a
   * product group on either side the name decides alone (plan 0297, D7). A
   * rename beside a line of another category thus asks nothing and leaves two
   * lines of one name.
   *
   * The same request sent again with it merges the two lines into the one
   * above on the list. It changes nothing on a rename to a free name, or on an
   * edit that does not rename.
   */
  confirmMerge?: boolean;
  /**
   * Keep both lines on a rename onto a name another line of the list holds, by
   * the rule {@link confirmMerge} states (backend plan 0293, target 1). Only a
   * JSON `true` counts.
   *
   * With it, such a rename is written as a rename onto a free name: the same
   * approval rule, the same change row, the same event, and no
   * `absorbedLineId`. Without it, the rename answers `line_merge_required` as
   * before. Beside `confirmMerge: true` it is a validation error, because the
   * two are opposite answers to one question.
   */
  allowSameName?: boolean;
  /**
   * Ask for {@link UpdateLineResult.extra} (plan 0276): when this edit
   * raised the quantity, what the raise took into the ask. The raise takes it
   * in with or without this flag; the flag only adds the report.
   */
  reportExtra?: boolean;
}

/**
 * What a line edit answers (plan 0112, section 6): the line as it now stands.
 *
 * After a merge that is the **surviving** line, whose `id` can differ from the
 * line the request addressed, and {@link absorbedLineId} names the line that went
 * away. The field is absent when no merge happened.
 */
export interface UpdateLineResult extends LineView {
  absorbedLineId?: string;
  /**
   * What the raise took into the ask (plan 0276), only when the request
   * carried `reportExtra: true` and the edit raised the quantity without a
   * merge.
   */
  extra?: AbsorbedExtra;
}

/**
 * Merge two lines of one list by their ids (backend plan 0293, targets 5 to
 * 9). The answer is an {@link UpdateLineResult} with `absorbedLineId`, as a
 * confirmed rename answers.
 *
 * The line above on the list (the newer `joinedAt`, backend plan 0296)
 * survives with the summed amount, so the `id` of the answer can be either of
 * the two lines. It keeps its own name unless it is not named and the other
 * line is. The names are never compared: a person chose the two lines.
 * Refusals, in this order, and each writes nothing: either line missing, on
 * another list or `REJECTED` (`not_found`); a caller who may not edit the
 * content of both (`forbidden`);
 * two units (`line_unit_differs`); a line nobody approved into an approved
 * one by a caller who cannot approve (`line_merge_needs_approval`); too many
 * products (`line_merge_too_many_products`). The same id two times is
 * `validation_failed`.
 */
export interface MergeLinesRequest {
  userId: string;
  /** The line the request addresses. */
  lineId: string;
  /** The other line of the same list. */
  otherLineId: string;
}

/**
 * The `details` a `line_merge_required` refusal carries (plan 0112, section 2):
 * the line that already holds the new name, by the rule
 * {@link UpdateLineRequest.confirmMerge} states, as it stood when the rename was
 * refused.
 */
export interface LineMergeRequiredDetails {
  otherLineId: string;
  otherContent: string;
  otherQuantity: number;
}

/**
 * The `details` a `line_merge_too_many_products` refusal carries (velista plan
 * 0083): the bound the merge passed, and how many products the two lines hold
 * together.
 */
export interface LineMergeTooManyProductsDetails {
  max: number;
  offered: number;
}

/**
 * Add units to a line, or take them off, without reading it first (plan 0040,
 * section 3).
 *
 * `delta` is a non zero integer and the **resulting** quantity is what
 * {@link LINE_QUANTITY_MIN} and {@link LINE_QUANTITY_MAX} apply to. It is
 * arithmetic in front of the edit that already exists, so it introduces no new
 * permission, no new transition and no new event: an approved line's quantity
 * still moves only for a caller holding `DECIDE`, adding to a rejected line still
 * returns it to `PENDING`, and a negative delta on an approved line still splits
 * the remainder exactly as an absolute lowering does.
 *
 * A negative delta is allowed on purpose (section 3.3). Refusing one would leave
 * "one less" as the single thing a caller still has to do with a read and a
 * write, which is precisely the lost update this message exists to remove.
 */
export interface AddLineQuantityRequest {
  userId: string;
  lineId: string;
  delta: number;
  /**
   * The unit {@link delta} was made in (plan 0246, section 3.2). Required
   * (M8): an old client holding a weight line would add one gram where it
   * meant one kilo. A unit that is not the line's is refused with
   * `line_unit_mismatch` and changes nothing.
   */
  unit: LineUnit;
  /** Set by a basket write alone (plan 0138). Never sent by a client. */
  via?: LineWriteVia;
  /**
   * What the caller believed the line's quantity was, checked against the row
   * the lock reads and refused with `stale_quantity` on a mismatch (plan 0136,
   * section 5.3).
   *
   * Optional, and absent is the ordinary case: a delta needs no starting point,
   * which is the whole reason it exists. The basket sends one because a shopper
   * moving a household's demand is acting on a number they were **shown**, and a
   * settle that landed in between makes the gesture mean something the person
   * did not intend. A delta alone would apply silently on top of it.
   */
  expect?: number;
  /**
   * Ask for {@link AddLineQuantityResult.extra} (plan 0276).
   *
   * Every raise, with or without this flag, moves the units bought above the
   * ask on the standing buys of the line in every open basket that covers the
   * list into the ask, in the raise's own transaction under the line's lock,
   * and the line still rises by the whole {@link delta}. The flag only adds
   * the report of what was taken in. Absent or `false` answers the line alone.
   */
  reportExtra?: boolean;
}

/**
 * One person who bought units above the ask (plan 0275, section 8; plan
 * 0276).
 *
 * A participant with an account is that account. A guest is the owner of the
 * basket the guest bought through, never the guest. The id is answered only
 * for an approved member of the list's zone. `null` is anyone else, or a buy
 * whose participant is gone, and is one entry however many it stands for.
 * Core serves no name: the reader names the people.
 */
export interface ExtraBuyer {
  userId: string | null;
}

/**
 * What a raise took into the ask (plan 0276, section 6), on an answer to a
 * request that carried `reportExtra: true` and raised the line.
 *
 * `countable > 0` exactly when `above > 0` and the raise moved the line up.
 */
export interface AbsorbedExtra {
  /** The units above the ask the raise moved into the ask, in the line's unit. */
  above: number;
  /**
   * What "Count the extra" (`line.countExtra`) would take off the line: the
   * smaller of {@link above} and what the raise added to the line above zero.
   */
  countable: number;
  /**
   * Who bought the units of {@link above}, one entry each, in the order of
   * their oldest such buy. Empty when {@link above} is 0.
   */
  buyers: ExtraBuyer[];
}

/**
 * What `line.addQuantity` answers: the line as it now stands, and
 * {@link extra} only when the request carried `reportExtra: true` and raised
 * the line (plan 0276).
 */
export interface AddLineQuantityResult extends LineView {
  extra?: AbsorbedExtra;
}

/**
 * "Count the extra" (plan 0276, section 7): lower the line by {@link amount},
 * the `countable` a raise's report answered, once the person said the extra
 * covers the raise.
 *
 * Nothing is remembered about the raise, so the server holds the count to the
 * line as the person saw it: {@link expect} must be the line's quantity when
 * the count reads it under its lock, or the count is refused with
 * `stale_quantity` and writes nothing. It is a lowering of the line under the
 * same authorization as any other, and it moves no `applied`: the extra stays
 * inside the ask, and every covering basket's ask falls with the line.
 */
export interface CountLineExtraRequest {
  userId: string;
  lineId: string;
  /** The unit of {@link amount} and {@link expect}, which must be the line's. */
  unit: LineUnit;
  /** What to take off, a positive whole number, at most {@link expect}. */
  amount: number;
  /** The line's quantity as the raise answered it. */
  expect: number;
  /** Set by a basket write alone (plan 0138). Never sent by a client. */
  via?: LineWriteVia;
}

/** What `line.countExtra` answers: the line as it now stands, and what it took off. */
export interface CountLineExtraResult extends LineView {
  /** The units taken off the line, equal to the request's `amount`. */
  counted: number;
}

export interface SetLineApprovalRequest {
  userId: string;
  lineId: string;
  approvalStatus: LineApprovalStatus;
}

/**
 * What a settle cost, as the **gateway** read it (plan 0143, section 4.2).
 *
 * **It is on the NATS messages only and never on a DTO.** A client names a
 * place and the gateway reads the price, because the actor at the shelf can be
 * a guest and a guest writing money into a household's history is exactly the
 * write plan 0130 section 5 exists to refuse. `forbidNonWhitelisted` on both
 * settle DTOs is what makes that true rather than merely intended: there is no
 * field on either body to put an amount in.
 *
 * Core validates the shape and stores the four values on every row the settle
 * writes. It never reads a price of its own and has no catalog client (section
 * 4.3).
 */
export interface SettlementPaid {
  /** A chain's catchment and not a shop. Recorded even when no price was known. */
  priceScopeId: string;
  /** The one shop, or null: a reader not served shops never records one. */
  supermarketLocationId: string | null;
  /**
   * The shop's chain, copied so that a count by chain needs no join into
   * catalog (plan 0163, section 5). Set together with
   * {@link supermarketLocationId} and never without it. Optional on the wire,
   * and absent reads as null.
   */
  supermarketId?: string | null;
  /**
   * What **one** cost at {@link priceScopeId}, in the minor unit of
   * {@link pricePaidCurrency}, where {@link paidFor} says what one is (plan
   * 0259): one piece or pack for `UNIT`, one kilo or litre of a loose product,
   * one pack or piece of a weighed line served by packs or pieces. Never the
   * row's total, and never catalog's `unitPrice`.
   */
  pricePaidCents: number | null;
  /**
   * The base units of the settlement's unit that one {@link pricePaidCents}
   * buys (plan 0259, section 1): 1 for `UNIT`, 1000 for a kilo or litre of a
   * loose product, the pack's size for a sized pack, the approximate weight for
   * a piece on a `GRAM` line. What was spent is
   * `round(pricePaidCents × quantity / paidFor)`. A positive integer beside a
   * price; with no price core writes the unit's default.
   */
  paidFor: number;
  /**
   * ISO 4217. Null together with {@link pricePaidCents}: the scope was real and
   * the price was not known.
   */
  pricePaidCurrency: string | null;
  /**
   * Whether the price of one is itself an estimate (plan 0259 M3): a loose
   * product, or a piece whose weight the scale decides. Written by the gateway
   * beside the price. Core adds the second half: a weighed row whose quantity
   * is not a multiple of {@link paidFor} is an estimate too. Absent reads as
   * false, and core keeps it only beside a price.
   */
  estimated?: boolean;
}

/**
 * Which product a settle that names none records, answered by core before the
 * gateway reads the price (plan 0151, section 1).
 *
 * Core owns the rule, and the gateway prices exactly what core will write: a
 * row or line offering one product records that one, and anything else records
 * null. The gateway never works the answer out of an item list of its own,
 * because two copies of one rule are how a price and a settlement came to
 * disagree.
 */
export interface SettlePick {
  /** The product a settle with no `itemId` records, or null. */
  pickedItemId: string | null;
  /**
   * How many products the row or line offers. With several and no `itemId`
   * the settle records no product, so the gateway reads no price and no name
   * for it. Until plan 0202 that case was refused when the caller named a
   * scope. No caller's scope is read any more, so nothing is refused.
   */
  optionCount: number;
  /**
   * What the line says one piece weighs or holds (plan 0299, section 4), which
   * the price of one piece of a product sold by the kilo is read with. On the
   * answer about one line. A basket's answer names it for each line, in
   * `BasketSearchScope.lineEstimates`.
   */
  pieceEstimate?: PieceEstimate | null;
}

/** Which product a settle on this line records when it names none (plan 0151). */
export interface LineSettlePickRequest {
  userId: string;
  lineId: string;
}

/**
 * Say what happened to one line on a trip (plan 0047, section 4).
 *
 * `BOUGHT` writes a settlement for the units bought and decrements the line by
 * that many, floored at zero. `NOT_AVAILABLE` writes a settlement of quantity
 * zero and moves nothing. Skipping is **not a value here**: it writes nothing at
 * all, so it is the absence of a call rather than an outcome.
 *
 * Nothing about settling is terminal (section 4.1). Asking for three and buying
 * two decrements to one and leaves the line wanted, and a second settle later
 * takes it the rest of the way, which is what lets a basket be worked through two
 * shops in one afternoon.
 */
export interface SettleLineRequest {
  userId: string;
  lineId: string;
  outcome: SettlementOutcome;
  /**
   * What the screen said one of it costs, and where (plan 0143).
   *
   * Written by the **gateway** and never by a client. Absent is an ordinary
   * settle that records no money, which is every settle made from a client that
   * showed no price.
   */
  paid?: SettlementPaid;
  /**
   * What the product was called when it was bought (plan 0202, section 1).
   *
   * Written by the **gateway**, which read the product for its price, and never
   * by a client. Beside {@link paid} and not inside it, because a product with
   * no price anywhere still has a name, and `paid` cannot be sent without a
   * scope. Absent when catalog did not answer in time. Core stores it only on a
   * settlement that records a product.
   */
  itemSnapshot?: ItemSnapshot | null;
  /**
   * The units bought. Required for `BOUGHT`, and refused for `NOT_AVAILABLE`,
   * whose settlement is always zero.
   *
   * It may exceed what the line asks for (section 4.2): buying three of a line
   * that says two decrements to zero and records a settlement of three, because
   * the extra unit is real and belongs in the consumption history even though it
   * has no demand left to satisfy. A settlement clamped to the outstanding demand
   * would quietly under report what the household goes through.
   *
   * Counted in {@link unit} since plan 0246.
   */
  quantity?: number;
  /**
   * The unit {@link quantity} is in (plan 0246, section 3.5). Required, and
   * refused with `line_unit_mismatch` when it is not the line's, as a delta's
   * is. The outstanding demand stays in the line's unit.
   */
  unit: LineUnit;
  /**
   * The product actually bought, when the caller said which (plan 0047, section
   * 3.2). It is **copied onto the settlement** rather than joined later, because
   * a line's product set can change afterwards and the settlement must not move
   * with it.
   *
   * It has to be one of the line's own products. Absent is the honest answer for
   * a free text line and for a caller that did not say.
   */
  itemId?: string;
}

/**
 * One origin line, touched by one settling act (plan 0047, section 3).
 *
 * `basketLineId` is stored and **never served**: which basket a purchase
 * came out of is the one thing a settlement does not tell the list (section 3.1).
 * The purchase itself is a zone fact, readable by anybody who can read the list.
 */
export interface LineSettlementView {
  id: string;
  lineId: string;
  listId: string;
  /** The exact product bought, or null for a free text line (section 3.2). */
  itemId: string | null;
  outcome: SettlementOutcome;
  /** What was bought in {@link unit}, and 0 for `NOT_AVAILABLE`. */
  quantity: number;
  /**
   * What {@link quantity} counts: the line's unit when it was settled (plan
   * 0246, section 3.5).
   */
  unit: LineUnit;
  /**
   * How many of {@link quantity} met what the line asked (plan 0274). The
   * rest, `quantity - applied`, was bought above the ask. A later raise of the
   * line can take those units into the ask (plan 0276), so this is the split as
   * it stands now. 0 for `NOT_AVAILABLE`.
   */
  applied: number;
  /**
   * Whether what this settlement cost is an estimate (plan 0259 O3 and M3):
   * true for a loose product, a piece whose weight the scale decides, and a
   * weighed row whose quantity is not a multiple of {@link paidFor}. False for
   * a count and for whole packs.
   */
  estimated: boolean;
  /**
   * Who settled it, and **null when a shared basket did** (plan 0051,
   * section 6).
   *
   * Null does not mean nobody. It means the settle came off a basket, where the
   * actor is a participant rather than a user and may be a guest with no account
   * at all, and {@link settledByParticipantId} names them instead. Exactly one
   * of the two is set, which is `ck_line_settlements_actor`.
   */
  settledByUserId: string | null;
  /**
   * The basket participant who settled it, and null when the list page did
   * (plan 0151, section 5).
   *
   * **This reverses plan 0051 section 6**, which kept the participant id off
   * this view as meaningless to a zone reader. Without it a basket settle
   * answered "nobody" for who settled, and the view could not say what the
   * trips read already resolves through `COALESCE(settledByUserId, p.userId)`.
   */
  settledByParticipantId: string | null;
  /** ISO 8601 UTC. */
  settledAt: string;
  /**
   * When somebody took this settlement back, or null while it stands (plan
   * 0054, section 3.3).
   *
   * A reopen does not delete the row. A reverted settlement is **excluded from
   * every consumption total** and is **still served here, marked**, because
   * "somebody said they got this and then took it back" is a truer history than
   * a gap. The alternative, a compensating row with a negative quantity, would
   * make every existing sum over `quantity` wrong until it was taught about
   * signs; a nullable timestamp changes each of those by one `WHERE` clause.
   *
   * Null on every row written before that plan, and on every row a settle
   * writes. Who reverted it is not served: plan 0151 added only the settling
   * participant.
   */
  revertedAt: string | null;
  /**
   * What **one** cost when this was settled, in the minor unit of
   * {@link pricePaidCurrency} (plan 0143, section 6), where {@link paidFor}
   * says what one is (plan 0259). A row's cost is
   * `round(pricePaidCents × quantity / paidFor)`.
   *
   * Served to a reader of the list, because a reader already learns what the
   * household bought, how many, when and who settled it, and what the milk cost
   * at that chain is the same kind of fact. Plan 0066 section 5 already calls a
   * chain's price a product fact rather than a fact about anybody's household.
   *
   * Null whenever nobody knew: every settlement written before plan 0143, every
   * `NOT_AVAILABLE`, and every settle whose client named no scope.
   */
  pricePaidCents: number | null;
  /**
   * The base units of {@link unit} that one {@link pricePaidCents} buys (plan
   * 0259): 1 for `UNIT`, 1000 for a kilo or litre of a loose product, the
   * pack's size or the piece's weight for whole packs or pieces on a weighed
   * line. The unit's default (1 or 1000) when no price was recorded.
   */
  paidFor: number;
  /** ISO 4217, null exactly when {@link pricePaidCents} is. */
  pricePaidCurrency: string | null;
  /**
   * The price scope the shopper was looking at: a chain's catchment, not a
   * shop.
   */
  priceScopeId: string | null;
  /**
   * The one shop the settle was made in, or null (plan 0151, section 5).
   *
   * **This reverses plan 0143 section 6**, which served the shop only in a
   * person's own history, on the ground that a shop and a time say where a
   * member of the household was standing. Plan 0151 serves it beside the
   * scope. It is only ever set by a settler who was served shops (plan 0143
   * section 4.4), and null on every row written before that plan.
   */
  supermarketLocationId: string | null;
}

/**
 * A settlement as a history serves it (plan 0202, section 4).
 *
 * {@link LineSettlementView} with what the product was called when it was
 * bought. It is its own view because `LineSettlementView` is also half of the
 * payload of {@link RealtimeEvent.LineSettled}, and plan 0202 changes no event.
 *
 * **A history never serves a row that a correction replaced.** Changing the
 * product of a buy from the basket marks the old row reverted and writes a new
 * one beside it. The old row was not given back, so it is left out, and the new
 * row stands at the same `settledAt`. A plain revert is served marked, as
 * before.
 */
export interface LineSettlementHistoryView extends LineSettlementView {
  /**
   * Null on a free text buy, on a buy from before plan 0202, and when catalog
   * did not answer in time.
   */
  itemSnapshot: ItemSnapshot | null;
}

/**
 * What one settle did: the line as it now stands, and the settlement that moved
 * it (plan 0047, section 8).
 *
 * Both halves, because neither is derivable from the other: the line carries the
 * new quantity and the settlement carries an id and a time nothing else can
 * guess. A phone in the shop and a phone at home agree from this without a
 * refetch, which is why it is also the payload of
 * {@link RealtimeEvent.LineSettled}.
 */
export interface LineSettlementResult {
  line: LineView;
  settlement: LineSettlementView;
}

/** One line's own settlements, newest first (plan 0047, section 6.1). `READ`. */
export interface ListLineSettlementsRequest extends PageQuery {
  userId: string;
  lineId: string;
}

/**
 * One product's settlements across every list the caller can read (plan 0047,
 * section 6.2).
 *
 * Restricted to those lists **at request time**, the same rule everything else
 * here uses: a zone you have left takes its history with it (section 9). It is
 * what makes "you buy this about every eleven days" a useful number rather than a
 * per list fragment, and it is what pays for the settlement's own copied
 * `itemId`.
 */
export interface ListItemSettlementsRequest extends PageQuery {
  userId: string;
  itemId: string;
}

/** How much one {@link LIST_PATTERNS.holdingItem} read may answer with. */
export const LIST_HOLDING_ITEM_LIMITS = {
  /**
   * A ceiling, not a page size, and the read is deliberately not paginated.
   *
   * What it feeds is an indicator on a line screen: "also on Weekly shop and
   * Flat 3B". Nobody reads the twenty first entry, and a cursor would turn a
   * caption into a listing of every list a person can read that happens to want
   * milk, which is the search this is not. Past the cap the answer says there are
   * more rather than offering to enumerate them.
   */
  maxLists: 20,
} as const;

/**
 * Which lists still want a product, for one caller (plan 0053, section 3).
 *
 * Restricted to the lists this caller may read **at request time**, the same rule
 * {@link ListItemSettlementsRequest} applies and for the same reason: a zone you
 * have left takes its lists with it (plan 0047, section 9). It is the same
 * privacy question and it gets the same answer.
 *
 * **Items only, never groups** (plan 0053, section 6), and plan 0070 does not
 * change that even though a line now remembers its group: answering for a group
 * would need a rule for partial overlap that nothing yet asks for, and two lines
 * subscribed to Milk that hold different milks are exactly the case that rule
 * would have to decide. A client holding a line with several products asks once
 * per product and merges.
 *
 * The item id is required and must name a product. A line carrying **no** product
 * has no question to ask here and is refused rather than answered with an empty
 * array: "this is on no other list" and "there was nothing to look for" are
 * different, and velista `0047` section 5 draws them differently.
 */
export interface ListsHoldingItemRequest {
  userId: string;
  itemId: string;
  /**
   * The list the caller is asking *from*, left out of the answer.
   *
   * Null or absent asks about every readable list, which is what a basket line
   * wants: it belongs to no single list, so there is nothing to exclude.
   */
  excludeListId?: string | null;
}

/** One list that still wants the product, named for a caption. */
export interface ListHoldingItemView {
  listId: string;
  /** The list's own name, e.g. "Weekly shop". */
  name: string;
  zoneId: string;
  /** The zone it belongs to, e.g. "Flat 3B". */
  zoneName: string;
  /** How many of the product that list is still asking for. */
  quantity: number;
}

/**
 * The lists holding the product, most recently touched first.
 *
 * An explicit `hasMore` rather than a cursor, because
 * {@link LIST_HOLDING_ITEM_LIMITS.maxLists} is a ceiling and not a page: the
 * caption says "and 3 more" and stops. An **empty** `lists` is a real answer and
 * means no other readable list wants this, which is exactly the thing the client
 * could not previously tell apart from not having asked.
 */
export interface ListsHoldingItemResult {
  lists: ListHoldingItemView[];
  /** Whether the cap cut the answer short. */
  hasMore: boolean;
}

/** How much one {@link LIST_PATTERNS.linesHoldingItem} read may answer with. */
export const LISTS_WITH_ITEM_LINES_LIMITS = {
  /**
   * A ceiling, not a page size. Past it the answer says that more lists exist.
   * A person who reads more than a hundred lists is not the case this serves.
   */
  maxLists: 100,
  /** How many lines of one list the answer holds, the first on the list. */
  maxLinesPerList: 20,
} as const;

/**
 * Every list the caller can read, with the lines of each one that hold a
 * product (plan 0196, section 3).
 *
 * The same access rule as {@link ListsHoldingItemRequest}, at request time.
 * The item id must be a uuid, and it is not checked against the catalog.
 */
export interface ListsWithItemLinesRequest {
  userId: string;
  itemId: string;
}

/** One line that holds the product, with what a stepper needs to show it. */
export interface ItemLineView {
  id: string;
  content: string;
  /** Zero is a real answer: the line holds the product and wants none of it. */
  quantity: number;
  /**
   * What {@link quantity} counts, the line's own (plan 0246, section 3.1). A
   * stepper steps the line in this unit, and a delta in any other is refused
   * with `line_unit_mismatch` (M8).
   */
  unit: LineUnit;
  /** `APPROVED` or `PENDING`. A rejected line is never in the answer. */
  approvalStatus: LineApprovalStatus;
}

/**
 * One readable list, with its lines that hold the product.
 *
 * `lines` is empty for a list that does not hold the product. That is the
 * difference from {@link ListHoldingItemView}, which names only the lists
 * that want it.
 */
export interface ListWithItemLinesView {
  listId: string;
  name: string;
  zoneId: string;
  zoneName: string;
  autoApproveLines: boolean;
  /** What the caller holds on this list, in the order {@link ListView} uses. */
  myPermissions: ListPermission[];
  /** In list order, at most {@link LISTS_WITH_ITEM_LINES_LIMITS.maxLinesPerList}. */
  lines: ItemLineView[];
}

/**
 * The lists by zone name, zone id, list name, list id. `hasMore` says that
 * {@link LISTS_WITH_ITEM_LINES_LIMITS.maxLists} cut the answer.
 */
export interface ListsWithItemLinesResult {
  lists: ListWithItemLinesView[];
  hasMore: boolean;
}

export interface ReorderLinesRequest {
  userId: string;
  listId: string;
  orderedLineIds: string[];
}

export interface DeleteLineRequest {
  userId: string;
  lineId: string;
}

export interface ListLinesRequest extends PageQuery {
  userId: string;
  listId: string;
}

export interface AddCommentRequest {
  userId: string;
  lineId: string;
  body: string;
}

export interface ListCommentsRequest extends PageQuery {
  userId: string;
  lineId: string;
}

/**
 * Leave a comment that is a recording (plan 0045, section 4).
 *
 * There is no `body`: the transcript arrives later through
 * {@link COMMENT_PATTERNS.setTranscription}, and a comment with no body is a
 * valid comment in the meantime. Sending a guess at the words here would be the
 * one thing section 4 forbids.
 */
export interface AddVoiceCommentRequest {
  userId: string;
  lineId: string;
  /** Base64, because this crosses the broker (plan 0041, section 4.2). */
  audio: string;
  contentType: string;
  /** What the client claims it lasts, or null. Metadata only (section 6). */
  durationSeconds: number | null;
}

export interface GetCommentAudioRequest {
  userId: string;
  commentId: string;
}

/**
 * Fill in a voice comment's transcript, or record that it has none.
 *
 * `userId` is the comment's author and core checks it, so this cannot be used to
 * write words into somebody else's message even from inside the cluster. It only
 * ever moves a comment out of {@link CommentTranscription.PENDING}: a second call
 * on a settled comment changes nothing, which makes the gateway's retry safe.
 */
export interface SetCommentTranscriptionRequest {
  userId: string;
  commentId: string;
  /** Empty for every state but {@link CommentTranscription.READY}. */
  body: string;
  transcription: CommentTranscription;
}

/**
 * What a deployment accepts for a voice comment, unless its configuration says
 * otherwise (plan 0045, section 6; plan 0041, section 3.3).
 *
 * These are the defaults and the single place the numbers are written down; the
 * gateway and core both read their own configuration and fall back to here, so a
 * deployment can tighten them and neither service can hold a different idea of
 * what the other enforces.
 *
 * The list is what browsers actually produce through `MediaRecorder` (Chrome
 * gives WebM/Opus and will not negotiate Ogg, Firefox gives Ogg/Opus, Safari
 * gives MP4/AAC) plus the plain containers a provider documents. Anything else is
 * refused with a sentence rather than a stack trace, because "your browser
 * recorded in a format we cannot read" is a real thing that happens on some
 * device nobody tested.
 *
 * Parameters are stripped before the check, so `audio/webm;codecs=opus` is
 * `audio/webm`. The codec inside the container is not something this layer can
 * verify from a header anyway, so matching on it would be theatre.
 */
export const VOICE_COMMENT_CONTENT_TYPES: readonly string[] = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/aac',
  'audio/flac',
] as const;

/**
 * The byte cap, matching plan 0041's ceiling so one number governs both voice
 * features. Speech grade Opus is roughly two kilobytes a second, so this is a
 * long way past the sixty seconds velista 0039 lets somebody record.
 *
 * Enforced twice, at the multipart interceptor and again in core, for plan 0041
 * section 5's reason: a cap that is not on the interceptor is not a cap.
 */
export const VOICE_COMMENT_MAX_BYTES = 2 * 1024 * 1024;

/** Normalises a content type for the allowlist check: lowercase, no parameters. */
export function baseContentType(value: string): string {
  return (value.split(';')[0] ?? '').trim().toLowerCase();
}

/**
 * How long a silence ends a session of purchases: six hours (plan 0130,
 * section 3; plan 0134, section 7).
 *
 * Elapsed time and never a calendar day, so no time zone is involved and a shop
 * that crosses midnight stays one session. A gap of exactly this long continues
 * the session. Only a longer one starts the next.
 *
 * **One constant, here.** Two used to say it, six hours for a loose trip and
 * twelve for the fold behind a suggestion, so the same shopping read as one trip
 * on the list and two purchases in the estimate. A session is one thing, so it
 * is one number, and velista mirrors this one because rule D4 forbids it a
 * contract import.
 */
export const PURCHASE_SESSION_GAP_MS = 6 * 60 * 60 * 1000;

/** Whether `next` continues the session `previous` belongs to. */
export function continuesPurchaseSession(previous: Date, next: Date): boolean {
  return next.getTime() - previous.getTime() <= PURCHASE_SESSION_GAP_MS;
}

/**
 * One shopping trip that touched a list (plan 0122, section 3).
 *
 * A trip says its name, its date and what it did to **this** list. It never says
 * what else the basket holds, who takes part, where it shops or what anything
 * costs (section 5). Naming a basket to a reader of the list is the one thing
 * plan 0052 refused and this plan allows, and it is allowed here and on the list
 * room only.
 */
export interface TripView {
  /** The basket id, or the id of the session's earliest settlement. */
  id: string;
  kind: TripKind;
  /** `BASKET` only. Null is "shown as its date". */
  name: string | null;
  /** Whether the basket still claims its lines. Always false for `SESSION`. */
  live: boolean;
  /** `generatedAt`, or the earliest `settledAt` of the session. */
  startedAt: string;
  /**
   * Zone lines of this list the trip covers, and that still exist, pending
   * ones included.
   */
  lineCount: number;
  /** Of those, the ones whose row says `BOUGHT`: every unit asked was bought. */
  fullyBoughtLineCount: number;
  /**
   * The same value as {@link fullyBoughtLineCount}, for one release (plan 0159).
   *
   * @deprecated Read `fullyBoughtLineCount`. Removed by backlog plan 0015.
   */
  boughtLineCount: number;
}

/**
 * A page of trips (plan 0122, section 3).
 *
 * Not the house page, because it has two parts. Live trips are bounded by the
 * claim window and a client needs all of them, so they ride whole on the first
 * response and are `[]` on every response to a cursor. Ended trips grow without
 * bound and are paged.
 */
export interface TripPage {
  live: TripView[];
  items: TripView[];
  nextCursor: string | null;
}

/**
 * What one trip did to one zone line (plan 0122, section 4).
 *
 * It carries no name and no current quantity: a client holds every line of the
 * list and joins on `lineId`. The numbers are derived from origins and
 * settlements on every read, and they freeze by themselves when the basket ends.
 */
export interface TripRowView {
  lineId: string;
  /**
   * `BASKET`: what this trip's origins asked of the line. `SESSION`: what was
   * left after the session's last buy plus the units of its buys that met the
   * ask (plan 0295, target 13), and null when the records cannot say: a buy
   * from before backend plan 0294, an amount in another unit, or a line that
   * absorbed another one since. 0 is a fact: the line was at 0.
   */
  asked: number | null;
  /** Units in this trip's standing `BOUGHT` settlements of the line. */
  bought: number;
  /**
   * `BASKET`: `max(0, asked - applied)`. `SESSION`: what was left after the
   * session's last buy, and null exactly when {@link asked} is.
   */
  left: number | null;
  outcome: TripRowOutcome;
  /** `SESSION` only: the latest buyer, or null if they have left the zone. */
  settledByUserId: string | null;
}

export type TripRowPage = Paginated<TripRowView>;

/** The trips of one list. `READ`. */
export interface ListTripsRequest {
  userId: string;
  listId: string;
  cursor?: string;
  limit?: number;
}

/** The rows of one trip of one list. `READ`. */
export interface ListTripRowsRequest {
  userId: string;
  listId: string;
  kind: TripKind;
  tripId: string;
  cursor?: string;
  limit?: number;
}

/** Everything one trip did to one zone line of one list (plan 0295). `READ`. */
export interface GetTripLineRequest {
  userId: string;
  listId: string;
  kind: TripKind;
  tripId: string;
  lineId: string;
}

/** The most buys {@link TripLineView.buys} holds, newest first (plan 0295). */
export const TRIP_LINE_BUYS_MAX = 50;

/** The most changes {@link TripLineView.askChanges} holds, the newest (plan 0295). */
export const TRIP_LINE_ASK_CHANGES_MAX = 20;

/**
 * The shop a buy was made in (plan 0295, target 6).
 *
 * Core knows the id alone. The gateway names it from catalog, as the recent
 * shops read does, and when catalog does not answer the names stay null and the
 * id is still served.
 */
export interface TripBuyShopView {
  /** The `supermarket_locations` id. */
  id: string;
  /** The shop's own label, or null. */
  name: LocalizedText | null;
  address: string | null;
  supermarketName: LocalizedText | null;
  supermarketLogoUrl: string | null;
}

/**
 * One standing settlement of the line on the trip (plan 0295, targets 3 to 6).
 *
 * A taken back buy is not here, as it is not in the row's sum. A
 * `NOT_AVAILABLE` is, with {@link quantity} 0.
 */
export interface TripBuyView {
  /** The settlement's id. */
  id: string;
  outcome: SettlementOutcome;
  /** What was bought in {@link unit}, and 0 for `NOT_AVAILABLE`. */
  quantity: number;
  unit: LineUnit;
  /** ISO 8601 UTC. */
  settledAt: string;
  /**
   * The account behind the buy, the settling user or the participant's, and
   * only while that person is an approved member of the zone. Null for a guest
   * and for somebody who left.
   */
  buyerUserId: string | null;
  /** The exact product bought, or null for a free text line. */
  itemId: string | null;
  /** What the product was called that day, or null (plan 0202). */
  itemSnapshot: ItemSnapshot | null;
  /**
   * The photo catalog serves for {@link itemId} today, or null: no product,
   * no photo, or catalog did not answer.
   */
  imageUrl: string | null;
  /** As {@link LineSettlementView.pricePaidCents}. */
  pricePaidCents: number | null;
  /** As {@link LineSettlementView.paidFor}. */
  paidFor: number;
  /** As {@link LineSettlementView.pricePaidCurrency}. */
  pricePaidCurrency: string | null;
  /** As {@link LineSettlementView.priceScopeId}. */
  priceScopeId: string | null;
  /** As {@link LineSettlementView.estimated}. */
  estimated: boolean;
  /**
   * The shop, or null when the buyer had picked none. With no shop the price
   * is the cheapest one the catalog knew, not the price of a place.
   */
  shop: TripBuyShopView | null;
}

/**
 * One change that led to the amount the line asked for on the trip (plan
 * 0295, targets 7 to 11).
 *
 * Changes in a row by one person within ten minutes are one, from the first
 * `before` to the last `after`.
 */
export interface TripAskChangeView {
  /** ISO 8601 UTC, of the last change the entry folds in. */
  at: string;
  /** The account that made it, while an approved member of the zone, or null. */
  byUserId: string | null;
  /** Null for a line that was added. Counted in {@link unitBefore}. */
  before: number | null;
  /**
   * The unit {@link before} is counted in, which differs from {@link unit}
   * when the change moved the line's unit. Null exactly when `before` is. For
   * a folded run, the unit of the run's first `before`.
   */
  unitBefore: LineUnit | null;
  /** Counted in {@link unit}. */
  after: number;
  /** The unit {@link after} is counted in. */
  unit: LineUnit;
  /**
   * True when another line was merged into this one: `before` and `after` are
   * this line's amount around the merge, and {@link byUserId} merged them.
   */
  merged: boolean;
  /**
   * True when the change was made on a line that this one later absorbed,
   * before the merge: `before` and `after` are that line's own amount, not
   * this one's. False for this line's own changes and for the merge itself.
   */
  absorbed: boolean;
}

/**
 * Everything one trip did to one zone line (plan 0295): the head of the trip,
 * the row as the rows read gives it, each buy, and who asked for the amount.
 */
export interface TripLineView {
  tripId: string;
  kind: TripKind;
  /** As {@link TripView.startedAt}. */
  startedAt: string;
  /** As {@link TripView.live}. */
  live: boolean;
  /** The row, from the same SQL as the rows read. */
  row: TripRowView;
  /** The line's unit, which {@link row} counts. */
  unit: LineUnit;
  /** Newest first, at most {@link TRIP_LINE_BUYS_MAX}. */
  buys: TripBuyView[];
  /** Oldest first, the newest {@link TRIP_LINE_ASK_CHANGES_MAX}. */
  askChanges: TripAskChangeView[];
  /** True when older changes were left out of {@link askChanges}. */
  askChangesTruncated: boolean;
}

/**
 * The payload of {@link RealtimeEvent.ListTripsChanged}, on the `list:{listId}`
 * room (plan 0122, section 6).
 *
 * It says "read the trips again" and nothing else, so it cannot leak a basket
 * and cannot drift from the read.
 */
export interface ListTripsChangedEvent {
  listId: string;
}

/**
 * A line at zero offering to come back (plan 0123, section 5).
 *
 * Never a new line: it names an existing line of the list, which the client
 * already holds and joins on `lineId`. Nothing is stored, so a suggestion nobody
 * takes stays until the line is wanted again.
 */
export interface LineSuggestionView {
  lineId: string;
  /** Always `PERIOD` since plan 0301. Kept for older clients. */
  reason: LineSuggestionReason;
  /** The days the line goes by: the chosen ones, else the calculated ones. */
  periodDays: number | null;
  /** True when a person chose {@link periodDays} (plan 0301). */
  chosen: boolean;
  /** Whole days since the line was last bought. */
  daysSinceBought: number;
  /** @deprecated Always null since plan 0301. Kept for older clients. */
  tripsWith: number | null;
  /** @deprecated Always null since plan 0301. Kept for older clients. */
  tripsSeen: number | null;
  /** What to add: the chosen amount, else what the newest ended basket asked
   * while it is still the last word on the line, else the units of the last
   * purchase. */
  quantity: number;
}

/**
 * The suggestions of one list, in the order a client shows them.
 *
 * Not the house page: there is no cursor and no ceiling. The read answers every
 * due line (plan 0125), and the client decides how many of them to draw. The
 * answer is bounded by the lines of the list, which the client already holds.
 */
export interface LineSuggestionPage {
  items: LineSuggestionView[];
}

/** The suggestions of one list. `READ`. */
export interface ListSuggestionsRequest {
  userId: string;
  listId: string;
}

/**
 * What the app calculated for one line (plan 0301, section 4). What a person
 * chose is not repeated here: it is {@link LineView.reminder}.
 */
export interface LineReminderView {
  lineId: string;
  /**
   * The median days between merged purchases, or null when they are too few:
   * three always have one, and two only when they are less than 30 days apart.
   */
  calculatedDays: number | null;
  /**
   * What a suggestion would come with when no amount is chosen, or null when
   * never bought. With no purchase in the unit of the line it is what the line
   * asks for now, or the default of the unit when the line is at zero.
   */
  calculatedAmount: number | null;
  /** How many merged purchases the line has. */
  purchases: number;
  /** Whole days since the last merged purchase, or null when never bought. */
  daysSinceBought: number | null;
  /**
   * The line has no chosen days and went unbought past the stop. The switch
   * does not count, so a client that turns it on knows the answer already.
   */
  stopped: boolean;
}

/** What the app calculated for one standing line of a list. `READ`. */
export interface GetLineReminderRequest {
  userId: string;
  listId: string;
  lineId: string;
}

export type ListPage = Paginated<ListView>;
export type LineSettlementPage = Paginated<LineSettlementHistoryView>;
export type LinePage = Paginated<LineView>;
export type CommentPage = Paginated<CommentView>;

/** Orders a caller may choose for lists and lines (plan 0007, section 3). */
export const LIST_ORDERS = ['name', 'created', 'updated'] as const;
export type ListOrder = (typeof LIST_ORDERS)[number];

/**
 * `joined` is the default since backend plan 0296: newest join first.
 * `position` is the frozen order of bundles older than velista `0223`.
 */
export const LINE_ORDERS = [
  'joined',
  'position',
  'created',
  'updated',
] as const;
export type LineOrder = (typeof LINE_ORDERS)[number];

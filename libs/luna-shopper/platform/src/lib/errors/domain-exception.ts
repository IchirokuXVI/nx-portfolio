import { ERROR_CODES, type ErrorCode } from './error-codes';

/**
 * The domain exception hierarchy (plan 0004, section 2).
 *
 * A service throws one of these to signal a *deliberately handled* domain outcome
 * (not found, permission denied, a conflict). They carry a stable {@link ErrorCode}
 * and optional structured details, and the exception filter turns them into the
 * house error envelope with the right HTTP status and a localized message. Because
 * the code, not the class, crosses the broker, auth/core can raise these and the
 * gateway reproduces them for the client without sharing a stack.
 *
 * Anything that is *not* one of these is treated as unexpected: logged at `error`
 * with full reproduction context and returned as a generic 500 (section 1).
 */
export abstract class DomainException extends Error {
  abstract readonly code: ErrorCode;

  /**
   * Optional machine details. For a validation error this is the per field map;
   * for others it can carry the offending id or key. Never contains secrets.
   */
  readonly details?: Record<string, unknown>;

  /**
   * Message arguments for the error catalog (for example the resource name), so
   * the localized message can be parameterized without embedding user text here.
   */
  readonly messageArgs?: Record<string, string | number>;

  /**
   * Whether {@link details} reaches the client on the error envelope (plan 0112,
   * section 2).
   *
   * Off unless a class turns it on, because the bag was written for logs and
   * for the thrower's own tests long before anything published it: most of what
   * it carries today is a field message nobody reviewed as a public contract. A
   * class that turns it on is stating that its details are part of the API.
   */
  readonly exposesDetails: boolean = false;

  constructor(
    message: string,
    options?: {
      details?: Record<string, unknown>;
      messageArgs?: Record<string, string | number>;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = new.target.name;
    this.details = options?.details;
    this.messageArgs = options?.messageArgs;
    if (options?.cause !== undefined) {
      // `Error`'s `cause` option needs the ES2022 lib; assign it directly so the
      // chain is preserved regardless of the compile target.
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/** The request body failed DTO validation, or a domain invariant on input. */
export class ValidationException extends DomainException {
  readonly code = ERROR_CODES.VALIDATION_FAILED;
}

/** No credentials, or the token could not be verified. */
export class UnauthorizedException extends DomainException {
  readonly code = ERROR_CODES.UNAUTHORIZED;
}

/**
 * The credential names no live participant of the basket addressed (plan 0051,
 * section 3.3). A 401 that says nothing about the account behind it, so a client
 * must not answer it by refreshing or ending the session. See
 * `ERROR_CODES.NOT_A_PARTICIPANT`.
 */
export class NotAParticipantException extends DomainException {
  readonly code = ERROR_CODES.NOT_A_PARTICIPANT;
}

/**
 * The credential named a participant of this basket whose access ran out (plan
 * 0140, section 8).
 *
 * Raised only after the ordinary lookup found nothing live, and only for a
 * caller whose own row ended by the clock. Everybody else keeps
 * {@link NotAParticipantException}. See `ERROR_CODES.PARTICIPANT_EXPIRED`.
 */
export class ParticipantExpiredException extends DomainException {
  readonly code = ERROR_CODES.PARTICIPANT_EXPIRED;
}

/** Authenticated, but not allowed to perform this action (or on this zone). */
export class ForbiddenException extends DomainException {
  readonly code = ERROR_CODES.FORBIDDEN;
}

/** The addressed resource does not exist (or is not visible to the caller). */
export class NotFoundException extends DomainException {
  readonly code = ERROR_CODES.NOT_FOUND;
}

/** The request conflicts with current state (duplicate, version clash). */
export class ConflictException extends DomainException {
  readonly code = ERROR_CODES.CONFLICT;
}

/**
 * The feature exists in the code but is not configured on this deployment (plan
 * 0026): Google sign in with no OAuth credentials, registration with no SMTP
 * host.
 *
 * Renders as 501, and the distinction from every other code here is that it is a
 * statement about the server. Nothing the caller changes will make the request
 * succeed, and nothing is broken — the operator chose not to configure it.
 */
export class NotConfiguredException extends DomainException {
  readonly code = ERROR_CODES.NOT_CONFIGURED;
}

/**
 * The caller's build is older than the oldest this deployment serves (velista plan
 * 0034, D9).
 *
 * Renders as 426. Thrown only by `MinClientVersionGuard`, and only when the caller
 * identified itself with a version that parses *and* sorts below the configured
 * floor: an unrecognisable version, or no version at all, is never refused.
 */
export class ClientTooOldException extends DomainException {
  readonly code = ERROR_CODES.CLIENT_TOO_OLD;
}

/**
 * The basket is over, and the write asked to change it (plan 0055, section 3.3).
 *
 * A `COMPLETED` or `ARCHIVED` basket takes no new lines. Kept apart from
 * `conflict` and from `validation_failed` by its own code for the reason plan
 * 0054 section 4 gives: a client that cannot tell a state it can explain from a
 * bug it cannot will show the wrong sentence for both, and "this basket is
 * finished" is a sentence the shopper can act on.
 */
export class BasketFinishedException extends DomainException {
  readonly code = ERROR_CODES.BASKET_FINISHED;
}

/**
 * The basket has its own shop, and the request named a different one (plan
 * 0163).
 *
 * Renders as 409. A basket created with a shop keeps it for life and for every
 * participant, so a read or a settle at another shop is refused rather than
 * answered at the basket's own, which the caller did not ask for.
 */
export class BasketShopLockedException extends DomainException {
  readonly code = ERROR_CODES.BASKET_SHOP_LOCKED;
}

/**
 * A buy for a list that does not ask named a line the row already holds (plan
 * 0273).
 *
 * Renders as 409. The client buys on that line with the plain settle instead.
 */
export class BasketLineAlreadyInRowException extends DomainException {
  readonly code = ERROR_CODES.BASKET_LINE_ALREADY_IN_ROW;
}

/**
 * A buy for a list that does not ask was made on a row with no product (plan
 * 0273). Renders as 409.
 */
export class BasketRowHasNoProductException extends DomainException {
  readonly code = ERROR_CODES.BASKET_ROW_HAS_NO_PRODUCT;
}

/**
 * A buy for a list that does not ask had to make a line for a product with
 * no name in any language (plan 0273). Renders as 409, and nothing is
 * written.
 */
export class BasketProductHasNoNameException extends DomainException {
  readonly code = ERROR_CODES.BASKET_PRODUCT_HAS_NO_NAME;
}

/**
 * A row write would set the preferred supermarket of a line whose approval
 * that edit would reopen (plan 0283). Renders as 409, and nothing is written.
 */
export class BasketRowSupermarketLockedException extends DomainException {
  readonly code = ERROR_CODES.BASKET_ROW_SUPERMARKET_LOCKED;
}

/**
 * A write needed an answer of catalog, and catalog did not give one in time
 * or failed (plan 0273, amended on 2026-11-22). Renders as 503, nothing is
 * written, and the client sends the same request again.
 */
export class CatalogUnavailableException extends DomainException {
  readonly code = ERROR_CODES.CATALOG_UNAVAILABLE;
}

/**
 * The number being moved is not where the caller believed it started (plan 0057,
 * section 5).
 *
 * Renders as 409 beside {@link ConflictException} and stays apart from it by
 * code, because the client's reaction is not "that failed" but "refetch and
 * redraw the control where the number actually is". The message names the
 * current value through `messageArgs.current`, so the person is told what
 * happened rather than that something did.
 */
export class StaleQuantityException extends DomainException {
  readonly code = ERROR_CODES.STALE_QUANTITY;
}

/**
 * Too many attempts. Carries the wait so the client can count it down (plan 0021,
 * section 2.2). The seconds travel in {@link DomainException.details} under
 * {@link RETRY_AFTER_SECONDS_DETAIL}, and the exception filter lifts them onto the
 * envelope; the class exists so the throttler guard has something to throw that
 * the filter already knows how to render.
 */
export class RateLimitedException extends DomainException {
  readonly code = ERROR_CODES.RATE_LIMITED;
}

/**
 * A person's assistant allowance, or the deployment's ceiling, would not fit
 * the turn (plan 0234, section 8.1). Thrown before any provider call.
 *
 * Beside {@link RateLimitedException} and apart from it by code, because the
 * answer is a time of day and not a countdown. It publishes its details, which
 * are exactly `scope`, `period`, `limit` and `resetsAt`, because the client
 * cannot say when the assistant is back without them. It carries no
 * `retryAfterSeconds`.
 */
export class AllowanceReachedException extends DomainException {
  readonly code = ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED;
  override readonly exposesDetails = true;
}

/** The `details` key a {@link PriceNotRefreshableException} names its reason under. */
export const PRICE_REFRESH_REASON_DETAIL = 'reason';

/**
 * Nothing can fetch a fresh price of this product at this scope (harvester
 * plan 0216, section 7.1, steps 1 to 5). Renders as 409.
 *
 * It publishes its details, which are exactly `reason`, one value of
 * `PriceRefreshRefusal`, because the client draws a sentence for each and has
 * nothing else to tell them apart by. A cooldown is not this exception: it is
 * a {@link RateLimitedException} with the wait.
 */
export class PriceNotRefreshableException extends DomainException {
  readonly code = ERROR_CODES.PRICE_NOT_REFRESHABLE;
  override readonly exposesDetails = true;
}

/**
 * A change or a revoke named an invite link that no longer works (backend plan
 * 0287, section 9). Renders as 409.
 */
export class InviteLinkNotWorkingException extends DomainException {
  readonly code = ERROR_CODES.INVITE_LINK_NOT_WORKING;
}

/**
 * A change asked for a limit of people at or below the link's count of uses
 * (backend plan 0287, section 9). Renders as 409.
 */
export class InviteLinkLimitBelowUsesException extends DomainException {
  readonly code = ERROR_CODES.INVITE_LINK_LIMIT_BELOW_USES;
}

/**
 * An invite link that does not work, whatever the reason (backend plan 0288,
 * section 1). Renders as 404. One message for every case, so neither the code
 * nor the detail tells a dead link from an invented one.
 */
export class InviteLinkNotFoundException extends DomainException {
  readonly code = ERROR_CODES.INVITE_LINK_NOT_FOUND;
  constructor() {
    super('Invite link not found');
  }
}

/**
 * The account has failed too many times in a row and is refusing attempts (plan
 * 0071, section 7).
 *
 * Renders as 423 beside {@link RateLimitedException}'s 429 and stays apart from
 * it by code, because the two protect different things and resolve differently:
 * throttling limits a source, so another address or another minute gets through,
 * while this protects one account, so neither does. The client's reaction is a
 * different sentence rather than a different wait, which is why it cannot be a
 * detail on the rate limit.
 *
 * It carries its wait the same way, under {@link RETRY_AFTER_SECONDS_DETAIL}, so
 * the screen can say when the window passes.
 */
export class AccountLockedException extends DomainException {
  readonly code = ERROR_CODES.ACCOUNT_LOCKED;
}

/**
 * The postal code is not one catalog holds (plan 0097, section 6.1).
 *
 * Thrown before the queue row is written, so a refused add leaves nothing
 * behind: the gateway asks catalog once, and a code the shipped national table
 * does not have is a typo rather than a coverage gap worth queueing.
 */
export class PostalCodeUnknownException extends DomainException {
  readonly code = ERROR_CODES.POSTAL_CODE_UNKNOWN;
}

/**
 * The queue row is `RUNNING`, and the write asked to change it (plan 0097,
 * section 6.2).
 *
 * Its own class beside {@link ConflictException} so the screen can say "wait for
 * the run" rather than the generic sentence. Requeueing a running row would
 * clear the attempt count of an attempt that is still in progress.
 */
export class RunInProgressException extends DomainException {
  readonly code = ERROR_CODES.RUN_IN_PROGRESS;
}

/**
 * The new name belongs to another line of the list, and the rename did not
 * confirm the merge (plan 0112, section 2).
 *
 * The one class that publishes its details, because the client cannot ask the
 * question without them: `otherLineId`, `otherContent` and `otherQuantity` name
 * the line the rename collided with. Nothing was written when this is thrown.
 */
export class LineMergeRequiredException extends DomainException {
  readonly code = ERROR_CODES.LINE_MERGE_REQUIRED;
  override readonly exposesDetails = true;
}

/**
 * A typed name is already on the list, or an add of a product meets two or more
 * lines, and the add said it can ask (plan 0228, section 3; plan 0300, rule 2).
 *
 * It publishes its details, for the reason {@link LineMergeRequiredException}
 * does: the client cannot ask the question without them. `details.lines` names
 * each line in list position order, at most `LINE_ADD_CHOICE_MAX` of them.
 * Nothing was written when this is thrown.
 */
export class LineAddNeedsChoiceException extends DomainException {
  readonly code = ERROR_CODES.LINE_ADD_NEEDS_CHOICE;
  override readonly exposesDetails = true;
}

/**
 * A new line of a typed name was asked for in a category, null for none, that a
 * line of that name with no product already stores (plan 0300, rule 6).
 *
 * It publishes its details, `lineId` and `categoryId`, so the client can say
 * which line it is. Nothing was written when this is thrown.
 */
export class LineCategoryTakenException extends DomainException {
  readonly code = ERROR_CODES.LINE_CATEGORY_TAKEN;
  override readonly exposesDetails = true;
}

/**
 * A delta, a settle or a demand named a unit that is not the line's (plan
 * 0246, section 3.2). Nothing was written.
 */
export class LineUnitMismatchException extends DomainException {
  readonly code = ERROR_CODES.LINE_UNIT_MISMATCH;
}

/**
 * A rename would merge two lines of different units (plan 0246, section 3.3),
 * or a product add met only lines of another unit (plan 0260, section 3).
 * Nothing was written and the lines stay.
 *
 * It publishes its details: on an add, `details.line` names the line met
 * (`lineId`, `content`, `unit`, `quantity`), `details.unit` what the add
 * counted in and `details.index` the batch item or null. A merge throws it
 * with no details, and the envelope then carries none.
 */
export class LineUnitDiffersException extends DomainException {
  readonly code = ERROR_CODES.LINE_UNIT_DIFFERS;
  override readonly exposesDetails = true;
}

/**
 * The unit is not one the line's products can serve (plan 0246, section 4.2).
 * It publishes its details: `details.offered` lists the units the line does
 * offer, which the client needs to draw the choice.
 */
export class LineUnitNotOfferedException extends DomainException {
  readonly code = ERROR_CODES.LINE_UNIT_NOT_OFFERED;
  override readonly exposesDetails = true;
}

/**
 * A pending or rejected line was renamed onto an approved one by somebody who
 * holds neither `DECIDE` nor `MANAGE`, on a list that does not auto approve
 * (plan 0112, section 2).
 */
export class LineMergeNeedsApprovalException extends DomainException {
  readonly code = ERROR_CODES.LINE_MERGE_NEEDS_APPROVAL;
}

/**
 * The merged product set would pass the bound a line is held to (plan 0112,
 * section 2). The bound travels in `messageArgs.max` for the server's own
 * sentence, and in `details` as `{ max, offered }` for a client that writes its
 * own (velista plan 0083). It publishes its details because the bound is not a
 * constant the client could read: a line already past the cap raises it.
 */
export class LineMergeTooManyProductsException extends DomainException {
  readonly code = ERROR_CODES.LINE_MERGE_TOO_MANY_PRODUCTS;
  override readonly exposesDetails = true;
}

/**
 * A brand label made of punctuation, which makes no key (plan 0115,
 * section 5.3).
 *
 * Refused rather than stored, because a brand with no key cannot meet any
 * spelling of itself, which is the only thing the registry is for. LIDL's `-`
 * and `---` are the real cases.
 */
export class BrandLabelEmptyException extends DomainException {
  readonly code = ERROR_CODES.BRAND_LABEL_EMPTY;
}

/**
 * Another brand already holds this key (plan 0115, section 5.3).
 *
 * It publishes its details, for the same reason
 * {@link LineMergeRequiredException} does: the back office's next act is to open
 * the brand that holds the key, and it cannot without the id. The id travels
 * under {@link BRAND_KEY_HOLDER_DETAIL}.
 */
export class BrandKeyTakenException extends DomainException {
  readonly code = ERROR_CODES.BRAND_KEY_TAKEN;
  override readonly exposesDetails = true;
}

/**
 * The `details` key a {@link BrandKeyTakenException} names the holding brand
 * under.
 */
export const BRAND_KEY_HOLDER_DETAIL = 'brandId';

/**
 * A brand pointed at itself (plan 0124, section 3).
 *
 * Refused rather than ignored, because the two readings of a self link are a
 * brand that is linked and a brand that is not, and the column cannot hold both.
 */
export class BrandLinkToSelfException extends DomainException {
  readonly code = ERROR_CODES.BRAND_LINK_TO_SELF;
}

/**
 * The link would make a chain of links (plan 0124, section 3).
 *
 * It publishes its details for the same reason {@link BrandKeyTakenException}
 * does: the back office's next act is to open the brand that breaks the rule,
 * which is either the target that is itself a spelling or one of the brands
 * already pointing at this one. That id travels under
 * {@link BRAND_LINK_BLOCKER_DETAIL}.
 */
export class BrandLinkTooDeepException extends DomainException {
  readonly code = ERROR_CODES.BRAND_LINK_TOO_DEEP;
  override readonly exposesDetails = true;
}

/**
 * A brand was given both a private label chain and a link (plan 0124,
 * section 2).
 *
 * The canonical brand's chain is the one that counts, so a linked row holding a
 * chain of its own would be a second answer to which chain owns the label.
 */
export class BrandLinkOwnsNoChainException extends DomainException {
  readonly code = ERROR_CODES.BRAND_LINK_OWNS_NO_CHAIN;
}

/**
 * A linked brand was renamed onto a different key (plan 0124, section 4).
 *
 * No details: the brand the client was editing is the brand it already has on
 * screen, and there is nothing else to open. What it does next is either keep
 * the key or register the new spelling as a brand of its own.
 */
export class BrandLinkKeepsKeyException extends DomainException {
  readonly code = ERROR_CODES.BRAND_LINK_KEEPS_KEY;
}

/**
 * A brand cannot be deleted while something points at it (the follow up of
 * plan 0178).
 *
 * It publishes its details, because the number is what the back office says
 * next: how many products hold the brand, under {@link BRAND_IN_USE_ITEMS_DETAIL},
 * and how many spellings are linked to it, under
 * {@link BRAND_IN_USE_LINKS_DETAIL}. Both are always present, and at least one
 * is above zero. Nothing was written when this is thrown.
 */
export class BrandInUseException extends DomainException {
  readonly code = ERROR_CODES.BRAND_IN_USE;
  override readonly exposesDetails = true;
}

/**
 * The `details` key a {@link BrandInUseException} counts the products that
 * hold the brand under. The same word a brand view counts them with.
 */
export const BRAND_IN_USE_ITEMS_DETAIL = 'itemCount';

/**
 * The `details` key a {@link BrandInUseException} counts the spellings linked
 * to the brand under. The same word a brand view counts them with.
 */
export const BRAND_IN_USE_LINKS_DETAIL = 'linkCount';

/**
 * A homonym's printed key is the brand's own key (plan 0178).
 *
 * No details: the brand is the one the client asked about, and what it does
 * next is type the key of the other brand that shares the printed name.
 */
export class BrandHomonymIsOwnKeyException extends DomainException {
  readonly code = ERROR_CODES.BRAND_HOMONYM_IS_OWN_KEY;
}

/**
 * The discovered place is already imported (plan 0152, section 5). No details:
 * the place is the one the client asked about.
 */
export class PlaceAlreadyImportedException extends DomainException {
  readonly code = ERROR_CODES.PLACE_ALREADY_IMPORTED;
}

/**
 * The catalog already holds a shop the place may be (plan 0152, section 2).
 *
 * It publishes its details, because the back office cannot offer a link
 * without them: the candidates travel under {@link PLACE_CANDIDATES_DETAIL}.
 * Nothing was written when this is thrown.
 */
export class PlaceMatchesLocationException extends DomainException {
  readonly code = ERROR_CODES.PLACE_MATCHES_LOCATION;
  override readonly exposesDetails = true;
}

/** The `details` key a {@link PlaceMatchesLocationException} lists its candidates under. */
export const PLACE_CANDIDATES_DETAIL = 'candidates';

/**
 * A link named a shop of one chain for a place that resolves to another (plan
 * 0193).
 *
 * It publishes its details, because the back office cannot ask the question
 * without the name of that chain: it travels under {@link PLACE_CHAIN_DETAIL}
 * as `{ id, name }`. Nothing was written when this is thrown, and the same
 * link with `acrossChains` succeeds.
 */
export class PlaceNamesAnotherChainException extends DomainException {
  readonly code = ERROR_CODES.PLACE_NAMES_ANOTHER_CHAIN;
  override readonly exposesDetails = true;
}

/** The `details` key a {@link PlaceNamesAnotherChainException} names the chain under. */
export const PLACE_CHAIN_DETAIL = 'chain';

/**
 * The run declared a price scope the chain does not hold (plan 0152, section
 * 1). It publishes the key under {@link SCOPE_KEY_DETAIL}, which is what the
 * operator types when they create the scope.
 */
export class ScopeNotFoundException extends DomainException {
  readonly code = ERROR_CODES.SCOPE_NOT_FOUND;
  override readonly exposesDetails = true;
}

/** The `details` key a {@link ScopeNotFoundException} names the key under. */
export const SCOPE_KEY_DETAIL = 'scopeKey';

/**
 * The write would make a third level of the category tree (plan 0166, rule
 * R1). It publishes the row that breaks the rule under
 * {@link CATEGORY_DETAIL}: the parent that is itself a child, or the root whose
 * children stop it becoming one.
 */
export class CategoryTooDeepException extends DomainException {
  readonly code = ERROR_CODES.CATEGORY_TOO_DEEP;
  override readonly exposesDetails = true;
}

/**
 * A product named a root, or a child holding products was made a root (plan
 * 0166, rule R2). It publishes the root under {@link CATEGORY_DETAIL}, so a
 * refusal of a list of ids can say which one.
 */
export class CategoryNotALeafException extends DomainException {
  readonly code = ERROR_CODES.CATEGORY_NOT_A_LEAF;
  override readonly exposesDetails = true;
}

/**
 * A product with no category (plan 0166, rule R3). No details: the product is
 * the one the request is about, and the fix is to name a leaf.
 */
export class ItemNeedsACategoryException extends DomainException {
  readonly code = ERROR_CODES.ITEM_NEEDS_A_CATEGORY;
}

/** The key the refused EAN travels under in {@link ItemEanInvalidException}. */
export const ITEM_EAN_DETAIL = 'ean';

/** The key that says why, as `readGtin` named it: `IN_STORE`, `LENGTH`, ... */
export const ITEM_EAN_REASON_DETAIL = 'reason';

/**
 * A product was given an EAN that is not a real barcode (plan 0184).
 *
 * The details are public: the code the request carried and the reason
 * `readGtin` gave for it. Both come straight from the request, so publishing
 * them tells the caller nothing it did not send.
 */
export class ItemEanInvalidException extends DomainException {
  readonly code = ERROR_CODES.ITEM_EAN_INVALID;
  override readonly exposesDetails = true;
}

/** The key the product that holds the barcode travels under (plan 0185). */
export const ITEM_EAN_HOLDER_DETAIL = 'heldBy';

/**
 * A barcode was given to a product while another product holds it (plan 0185).
 *
 * The details are public: the barcode under {@link ITEM_EAN_DETAIL} and the id
 * of the product that holds it under {@link ITEM_EAN_HOLDER_DETAIL}. Only an
 * admin reaches a route that raises it, and the id is what the admin needs.
 */
export class ItemEanHeldException extends DomainException {
  readonly code = ERROR_CODES.ITEM_EAN_HELD;
  override readonly exposesDetails = true;
}

/**
 * The `details` key an {@link ItemExpectationFailedException} lists its
 * failures under: one entry per product, `{ itemId, fields }`, and each field
 * as `{ field, expected, actual }`.
 */
export const ITEM_EXPECTATION_FAILURES_DETAIL = 'failures';

/**
 * A product edit stated what it expected, and the product holds something
 * else (plan 0237, section 3.2).
 *
 * The details are public. `expected` is what the request sent, and `actual`
 * is the product's own value, which only an admin reaches and which is the
 * one fact the operator needs to decide again.
 */
export class ItemExpectationFailedException extends DomainException {
  readonly code = ERROR_CODES.ITEM_EXPECTATION_FAILED;
  override readonly exposesDetails = true;
}

/** The `details` key a {@link BrandUnregisteredException} lists its labels under. */
export const BRAND_LABELS_DETAIL = 'labels';

/**
 * A batch that asked for registered brands named labels the registry does not
 * hold (plan 0237, section 3.6). The details are public: the labels, as the
 * request sent them, under {@link BRAND_LABELS_DETAIL}.
 */
export class BrandUnregisteredException extends DomainException {
  readonly code = ERROR_CODES.BRAND_UNREGISTERED;
  override readonly exposesDetails = true;
}

/**
 * The `details` keys of the two unit refusals (plan 0237, section 3.3): the
 * unit the write would store, and what the write should store instead.
 */
export const ITEM_UNIT_DETAIL = 'unit';
export const ITEM_UNIT_BECOMES_DETAIL = 'becomes';
export const ITEM_UNIT_SIZE_DETAIL = 'unitSize';
export const ITEM_GRAMS_DETAIL = 'grams';

/**
 * A product write would store `LITER` or `PACK` (plan 0237, section 3.3).
 *
 * The details are public: the unit sent under {@link ITEM_UNIT_DETAIL}, and
 * the unit and size it becomes under {@link ITEM_UNIT_BECOMES_DETAIL}. A
 * batch also names the product (`itemId`) or the position of the entry
 * (`index`). All of it comes from the request or from the product an admin
 * is editing.
 */
export class ItemUnitNotBaseException extends DomainException {
  readonly code = ERROR_CODES.ITEM_UNIT_NOT_BASE;
  override readonly exposesDetails = true;
}

/**
 * A product write would store a `KILOGRAM` with a size (plan 0237, section
 * 3.3). The details are public: the size under {@link ITEM_UNIT_SIZE_DETAIL}
 * and the grams it would be under {@link ITEM_GRAMS_DETAIL}, with `itemId` or
 * `index` as for {@link ItemUnitNotBaseException}.
 */
export class ItemKilogramHasSizeException extends DomainException {
  readonly code = ERROR_CODES.ITEM_KILOGRAM_HAS_SIZE;
  override readonly exposesDetails = true;
}

/** The `details` key of the weight a refused write would store (plan 0244). */
export const ITEM_APPROX_WEIGHT_DETAIL = 'approxWeight';

/**
 * A product write would store an approximate weight beside a size, or a
 * weight that is not above zero (plan 0244, section 3.2). The details are
 * public: the weight under {@link ITEM_APPROX_WEIGHT_DETAIL}, the size under
 * {@link ITEM_UNIT_SIZE_DETAIL}, the unit under `defaultUnit`, with `itemId`
 * or `index` as for {@link ItemUnitNotBaseException}.
 */
export class ItemApproxWeightBesideSizeException extends DomainException {
  readonly code = ERROR_CODES.ITEM_APPROX_WEIGHT_BESIDE_SIZE;
  override readonly exposesDetails = true;
}

/** The `details` keys of a refused step (plan 0261, section 2.2). */
export const ITEM_QUANTITY_STEP_DETAIL = 'quantityStep';
export const ITEM_QUANTITY_STEPS_ALLOWED_DETAIL = 'allowed';

/**
 * A product write would store a step off the list, or a step on a product
 * that is not sold by the kilo (plan 0261, section 2.2 and S3). The
 * details are public: the step under {@link ITEM_QUANTITY_STEP_DETAIL}, the
 * allowed steps under {@link ITEM_QUANTITY_STEPS_ALLOWED_DETAIL}, the unit
 * under `defaultUnit`, the size under {@link ITEM_UNIT_SIZE_DETAIL} and the
 * weight under {@link ITEM_APPROX_WEIGHT_DETAIL}, with `itemId` or `index` as
 * for {@link ItemUnitNotBaseException}.
 */
export class ItemQuantityStepNotAllowedException extends DomainException {
  readonly code = ERROR_CODES.ITEM_QUANTITY_STEP_NOT_ALLOWED;
  override readonly exposesDetails = true;
}

/** The `details` keys of a refused piece count (plan 0278, section 2). */
export const ITEM_PIECE_COUNT_DETAIL = 'pieceCount';
export const ITEM_PACK_COUNT_DETAIL = 'packCount';

/**
 * A product write would store a piece count off its bounds, on a product
 * without a fixed size in `GRAM` or `MILLILITER`, or not above the pack count
 * (plan 0278, section 2). The details are public: the piece count under
 * {@link ITEM_PIECE_COUNT_DETAIL}, the pack count under
 * {@link ITEM_PACK_COUNT_DETAIL}, the size under {@link ITEM_UNIT_SIZE_DETAIL}
 * and the unit under `defaultUnit`, with `itemId` or `index` as for
 * {@link ItemUnitNotBaseException}.
 */
export class ItemPieceCountNotAllowedException extends DomainException {
  readonly code = ERROR_CODES.ITEM_PIECE_COUNT_NOT_ALLOWED;
  override readonly exposesDetails = true;
}

/**
 * The `details` keys of the merge refusals (plan 0239): the product the
 * refusal is about, and the product it was merged into.
 */
export const ITEM_MERGED_ITEM_DETAIL = 'itemId';
export const ITEM_MERGED_INTO_DETAIL = 'mergedIntoId';

/**
 * A merged product was named by a merge or a delete (plan 0239). The details
 * are public: the product under {@link ITEM_MERGED_ITEM_DETAIL} and the
 * product it was merged into under {@link ITEM_MERGED_INTO_DETAIL}.
 */
export class ItemMergedException extends DomainException {
  readonly code = ERROR_CODES.ITEM_MERGED;
  override readonly exposesDetails = true;
}

/** The `details` key the chains of a two article refusal travel under. */
export const ITEM_MERGE_CHAINS_DETAIL = 'supermarketIds';

/**
 * Both products of a merge hold a bound queue row of one chain (plan 0239,
 * section 1.1). The details are public: the chains under
 * {@link ITEM_MERGE_CHAINS_DETAIL}.
 */
export class ItemMergeTwoArticlesOneChainException extends DomainException {
  readonly code = ERROR_CODES.ITEM_MERGE_TWO_ARTICLES_ONE_CHAIN;
  override readonly exposesDetails = true;
}

/**
 * The `details` keys of a format refusal: the format of the product to merge
 * and the format of the survivor, each as `{ unitSize, defaultUnit }`.
 */
export const ITEM_MERGE_FORMAT_DETAIL = 'item';
export const ITEM_MERGE_INTO_FORMAT_DETAIL = 'into';

/**
 * The two products of a merge differ in size or unit (plan 0239, section
 * 1.1). The details are public: both formats, under
 * {@link ITEM_MERGE_FORMAT_DETAIL} and {@link ITEM_MERGE_INTO_FORMAT_DETAIL}.
 */
export class ItemMergeFormatDiffersException extends DomainException {
  readonly code = ERROR_CODES.ITEM_MERGE_FORMAT_DIFFERS;
  override readonly exposesDetails = true;
}

/**
 * The `details` keys of {@link ItemInUseException}, each a count that is
 * always present: price rows, products merged into this one, harvester queue
 * rows, and shopper list lines.
 */
export const ITEM_IN_USE_PRICES_DETAIL = 'priceCount';
export const ITEM_IN_USE_MERGED_DETAIL = 'mergedFromCount';
export const ITEM_IN_USE_QUEUE_DETAIL = 'queueRowCount';
export const ITEM_IN_USE_LINES_DETAIL = 'listLineCount';

/**
 * A product that something still names was asked to be deleted (plan 0239,
 * section 4). The details are public, the four counts above, and at least
 * one of them is above zero. Nothing was deleted.
 */
export class ItemInUseException extends DomainException {
  readonly code = ERROR_CODES.ITEM_IN_USE;
  override readonly exposesDetails = true;
}

/**
 * A category with children or products cannot be deleted (plan 0166, rule R4).
 * No details: the category is the one the client asked to delete, and the back
 * office links to its products from the id it already holds.
 */
export class CategoryInUseException extends DomainException {
  readonly code = ERROR_CODES.CATEGORY_IN_USE;
}

/**
 * An id or a slug named no category (plan 0166, section 3). It publishes what
 * matched nothing under {@link CATEGORY_UNKNOWN_DETAIL}, a list, because a
 * product write names several and a decisions file is read by a person.
 */
export class CategoryNotFoundException extends DomainException {
  readonly code = ERROR_CODES.CATEGORY_NOT_FOUND;
  override readonly exposesDetails = true;
}

/**
 * The `details` key a {@link CategoryTooDeepException} or a
 * {@link CategoryNotALeafException} names the offending category under.
 */
export const CATEGORY_DETAIL = 'categoryId';

/**
 * The `details` key a {@link CategoryNotFoundException} lists the ids or slugs
 * that matched nothing under.
 */
export const CATEGORY_UNKNOWN_DETAIL = 'unknown';

/**
 * An id named no shop section (plan 0167, section 4). It publishes what
 * matched nothing under {@link SECTION_UNKNOWN_DETAIL}, a list, because the
 * order of a shop names several.
 */
export class SectionNotFoundException extends DomainException {
  readonly code = ERROR_CODES.SECTION_NOT_FOUND;
  override readonly exposesDetails = true;
}

/**
 * The order of a shop named a section of another shop (plan 0200). It
 * publishes the offending sections under {@link SECTION_OTHER_SHOP_DETAIL}, a
 * list, so the back office can say which ones rather than only that one of
 * them was wrong.
 */
export class SectionOfAnotherShopException extends DomainException {
  readonly code = ERROR_CODES.SECTION_OF_ANOTHER_SHOP;
  override readonly exposesDetails = true;
}

/**
 * The shop already has a section with this slug (plan 0167, section 1). It
 * publishes the holder's id under {@link SECTION_SLUG_HOLDER_DETAIL}, for the
 * reason {@link BrandKeyTakenException} publishes its holder: the back office's
 * next act is to open it.
 */
export class SectionSlugTakenException extends DomainException {
  readonly code = ERROR_CODES.SECTION_SLUG_TAKEN;
  override readonly exposesDetails = true;
}

/**
 * A shop was given an external reference that another shop holds (plan 0195).
 *
 * It publishes its details, for the reason {@link ItemEanHeldException} does:
 * only an admin reaches a route that raises it, and what the admin does next
 * is open the shop that holds the reference. The reference travels under
 * {@link LOCATION_REF_DETAIL} and that shop under
 * {@link LOCATION_REF_HOLDER_DETAIL}, as a `LocationRefHolder` of the
 * contracts. The holder is null only when it left between the refusal of the
 * database and the read that names it. Nothing was written when this is
 * thrown.
 */
export class LocationExternalRefTakenException extends DomainException {
  readonly code = ERROR_CODES.LOCATION_EXTERNAL_REF_TAKEN;
  override readonly exposesDetails = true;
}

/** The `details` key a {@link LocationExternalRefTakenException} names the reference under. */
export const LOCATION_REF_DETAIL = 'externalRef';

/** The `details` key a {@link LocationExternalRefTakenException} names the holding shop under. */
export const LOCATION_REF_HOLDER_DETAIL = 'heldBy';

/**
 * The catalog read was sent `locationId` beside another selector of where a
 * price comes from, or beside a `soldBy` naming another chain (plan 0170).
 */
export class CatalogLocationExclusiveException extends DomainException {
  readonly code = ERROR_CODES.CATALOG_LOCATION_EXCLUSIVE;
}

/** A shop id named no shop (plan 0170), on a read where it is a parameter. */
export class SupermarketLocationNotFoundException extends DomainException {
  readonly code = ERROR_CODES.SUPERMARKET_LOCATION_NOT_FOUND;
}

/**
 * The account behind the token does not hold the permission a route requires
 * (plan 0175). It publishes the permission's name under
 * {@link PERMISSION_REQUIRED_DETAIL}, which is the only fact in its details, so
 * a client can say which thing it may not do. See
 * `ERROR_CODES.PERMISSION_REQUIRED`.
 */
export class PermissionRequiredException extends DomainException {
  readonly code = ERROR_CODES.PERMISSION_REQUIRED;
  override readonly exposesDetails = true;
}

/** An operator tried to give a guest a role (plan 0175). */
export class GuestHasNoRolesException extends DomainException {
  readonly code = ERROR_CODES.GUEST_HAS_NO_ROLES;
}

/**
 * A walk entry was built on a `lastSeq` the walk has moved past (plan 0168).
 * Publishes the current one under {@link WALK_CHANGED_LAST_SEQ_DETAIL}.
 */
export class WalkChangedException extends DomainException {
  readonly code = ERROR_CODES.WALK_CHANGED;
  override readonly exposesDetails = true;
}

/**
 * The document a walk entry folds to does not validate (plan 0168). Publishes
 * the problems under {@link SHOP_MAP_PROBLEMS_DETAIL}.
 */
export class ShopMapInvalidException extends DomainException {
  readonly code = ERROR_CODES.SHOP_MAP_INVALID;
  override readonly exposesDetails = true;
}

/**
 * A walk entry or its folded document is over its cap (plan 0168). Publishes
 * which under {@link SHOP_MAP_LIMIT_DETAIL} and the cap under
 * {@link SHOP_MAP_MAX_BYTES_DETAIL}.
 */
export class ShopMapTooLargeException extends DomainException {
  readonly code = ERROR_CODES.SHOP_MAP_TOO_LARGE;
  override readonly exposesDetails = true;
}

/** Support sessions are switched off in this deployment (plan 0194). */
export class ImpersonationDisabledException extends DomainException {
  readonly code = ERROR_CODES.IMPERSONATION_DISABLED;
}

/**
 * The handoff code of a support session was not accepted (plan 0194). Thrown
 * for every reason alike. See `ERROR_CODES.IMPERSONATION_CODE_INVALID`.
 */
export class ImpersonationCodeInvalidException extends DomainException {
  readonly code = ERROR_CODES.IMPERSONATION_CODE_INVALID;
}

/** The token belongs to a support session that is over (plan 0194). */
export class ImpersonationEndedException extends DomainException {
  readonly code = ERROR_CODES.IMPERSONATION_ENDED;
}

/** A support session called a route that only the person may use (plan 0194). */
export class ImpersonationNotAllowedException extends DomainException {
  readonly code = ERROR_CODES.IMPERSONATION_NOT_ALLOWED;
}

/** The token that asked to end a support session belongs to none (plan 0194). */
export class NotImpersonatingException extends DomainException {
  readonly code = ERROR_CODES.NOT_IMPERSONATING;
}

/**
 * A live sign in link was opened by another signed in account, which did not
 * agree to leave (plan 0210). Nothing was spent.
 */
export class RecoveryOtherAccountException extends DomainException {
  readonly code = ERROR_CODES.RECOVERY_OTHER_ACCOUNT;
}

/** An operator asked for a reset grant for an account with no address (plan 0210). */
export class RecoveryNeedsEmailException extends DomainException {
  readonly code = ERROR_CODES.RECOVERY_NEEDS_EMAIL;
}

/** An operator asked for a reset grant for a Google only account (plan 0210). */
export class RecoveryNeedsPasswordException extends DomainException {
  readonly code = ERROR_CODES.RECOVERY_NEEDS_PASSWORD;
}

/** The `details` key both Terms refusals name the current version under (plan 0231). */
export const TERMS_CURRENT_VERSION_DETAIL = 'currentVersion';

/**
 * The supplied Terms version is not the current one (plan 0231, section 4.3).
 *
 * It publishes its details, because the client's next act is to draw the
 * version under {@link TERMS_CURRENT_VERSION_DETAIL}. Nothing was written.
 */
export class TermsVersionStaleException extends DomainException {
  readonly code = ERROR_CODES.TERMS_VERSION_STALE;
  override readonly exposesDetails = true;
}

/**
 * No Terms version was supplied and this deployment requires one (plan 0231,
 * section 4.3). It publishes its details for the reason
 * {@link TermsVersionStaleException} does. Nothing was written.
 */
export class TermsAcceptanceMissingException extends DomainException {
  readonly code = ERROR_CODES.TERMS_ACCEPTANCE_MISSING;
  override readonly exposesDetails = true;
}

/**
 * A Google ID token signed nobody in (plan 0238, decision D4). Every check of
 * the token and of its nonce answers with this one class, so the answer says
 * nothing about which check failed. Its message never carries the token.
 */
export class InvalidGoogleTokenException extends DomainException {
  readonly code = ERROR_CODES.INVALID_GOOGLE_TOKEN;
}

/**
 * A silent Google sign in met a Google account that opens no account here yet
 * (plan 0238, decision D3). Nothing was written; the person has to press the
 * button.
 */
export class GoogleSignInNeedsConsentException extends DomainException {
  readonly code = ERROR_CODES.GOOGLE_SIGN_IN_NEEDS_CONSENT;
}

/** The `details` key a {@link WalkChangedException} publishes the walk's `lastSeq` under. */
export const WALK_CHANGED_LAST_SEQ_DETAIL = 'lastSeq';

/** The `details` key a {@link ShopMapInvalidException} lists the problems under. */
export const SHOP_MAP_PROBLEMS_DETAIL = 'problems';

/** The `details` key a {@link ShopMapTooLargeException} names `entry` or `document` under. */
export const SHOP_MAP_LIMIT_DETAIL = 'limit';

/** The `details` key a {@link ShopMapTooLargeException} publishes the cap under. */
export const SHOP_MAP_MAX_BYTES_DETAIL = 'maxBytes';

/** The `details` key a {@link PermissionRequiredException} names the permission under. */
export const PERMISSION_REQUIRED_DETAIL = 'permission';

/** The `details` key a {@link SectionNotFoundException} lists the unknown ids under. */
export const SECTION_UNKNOWN_DETAIL = 'unknown';

/**
 * The `details` key a {@link SectionOfAnotherShopException} lists the
 * sections of another shop under.
 */
export const SECTION_OTHER_SHOP_DETAIL = 'sectionIds';

/**
 * The `details` key a {@link SectionSlugTakenException} names the section
 * that holds the slug under.
 */
export const SECTION_SLUG_HOLDER_DETAIL = 'sectionId';

/**
 * The `details` key a {@link BrandLinkTooDeepException} names the brand that
 * breaks the one level rule under.
 *
 * The same spelling as {@link BRAND_KEY_HOLDER_DETAIL} and a different fact: one
 * names the brand holding a key, the other the brand holding a link. A client
 * reads `details.brandId` either way, which is what lets one panel open
 * whichever brand a refusal is about.
 */
export const BRAND_LINK_BLOCKER_DETAIL = 'brandId';

/**
 * The `details` key a {@link RateLimitedException} or an
 * {@link AccountLockedException} carries its wait under.
 */
export const RETRY_AFTER_SECONDS_DETAIL = 'retryAfterSeconds';

/**
 * Reads a whole second wait out of a domain exception's details bag. Returns
 * undefined for every exception that does not carry one, which is all of them
 * except {@link RateLimitedException} and {@link AccountLockedException}.
 */
export function retryAfterSecondsOf(
  exception: DomainException
): number | undefined {
  const value = exception.details?.[RETRY_AFTER_SECONDS_DETAIL];
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/** Type guard: is this a deliberately handled domain outcome? */
export function isDomainException(error: unknown): error is DomainException {
  return error instanceof DomainException;
}

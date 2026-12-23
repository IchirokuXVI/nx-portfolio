import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  ERROR_CODES,
  ERROR_STATUS,
  PROBLEM_JSON_CONTENT_TYPE,
  resolveErrorMessage,
  type ErrorCode,
} from '@portfolio/luna-shopper/platform';
import { componentRef, hoistProblemDetails } from './openapi-schema';

export interface ProblemResponseOptions {
  /** The route is behind `JwtAuthGuard`, so a missing or bad token is a 401. */
  auth?: boolean;
  /**
   * The route is behind `ParticipantGuard`, so a credential naming no live
   * participant of the basket is a 401 with its own code, which a client must not
   * read as a dead account.
   */
  participant?: boolean;
  /** The route resolves a zone membership, so it can be a 403 or a 404. */
  membership?: boolean;
  /**
   * The route carries `@RequirePermission`, so an account without the
   * permission is a 403 of its own code (plan 0175). The decorator already
   * documents this; a route that also documents another 403 of its own must
   * pass it again, because Swagger keeps one response per status.
   */
  permission?: boolean;
  /** The route sets an account's roles, which a guest cannot hold (plan 0175). */
  guestRoles?: boolean;
  /** The route takes a request body, so validation can reject it with a 400. */
  body?: boolean;
  /**
   * The route can answer 404 without ever answering 403, which `membership`
   * cannot express: a public lookup has no membership to be forbidden by.
   */
  notFound?: boolean;
  /** The route can collide with the current state (a 409). */
  conflict?: boolean;
  /**
   * The route moves a number the caller read first, so the state can have moved
   * under them (plan 0057, section 5, and plan 0056, section 3.2). A 409 beside
   * `conflict`, told apart by code because the client's reaction is particular:
   * refetch and redraw the control at the number as it now stands.
   */
  staleQuantity?: boolean;
  /**
   * The global throttler guard covers every route, so 429 is documented by
   * default; pass `false` for the handful that carry `@SkipThrottle()`.
   */
  throttled?: boolean;
  /**
   * The route depends on a feature the deployment may not have configured, so it
   * can answer 501 (plan 0026). The routes stay in the document in every
   * environment; this is what says the document is honest about them.
   */
  notConfigured?: boolean;
  /**
   * The route writes to a basket that may be over, so it can answer 409 with a
   * code the client tells apart from a plain conflict (plan 0055, section 3.3).
   *
   * Documented separately from `conflict` for the same reason `staleQuantity`
   * is: they share a status and are told apart by `code`, and this is the one a
   * client turns into "this basket is finished" rather than into a retry.
   */
  finishedBasket?: boolean;
  /**
   * The route names a shop, and a basket started at a shop refuses any other
   * with a 409 of its own code (plan 0163).
   */
  shopLocked?: boolean;
  /**
   * The route buys for a list that does not ask, so a line that is already an
   * entry of the row answers 409 with a code of its own (plan 0273). The
   * client buys on that line with the settle instead.
   */
  lineInRow?: boolean;
  /**
   * The route buys the row's product for a list that does not ask, so a
   * product with no name answers 409 with a code of its own (plan 0273). A
   * line it must make needs the product's name, so a catalog that does not
   * answer is a 503 `catalog_unavailable`, which the client answers by trying
   * again. A row with no product is bought by its name since plan 0280, so
   * `basket_row_has_no_product` is no longer answered; the code stays in the
   * list for the clients that know it.
   */
  rowProduct?: boolean;
  /**
   * The route sets the preferred supermarket of a row's lines (plan 0283), so
   * a line whose approval that edit would reopen answers 409 with a code of
   * its own. Setting a chain (`set`) also asks catalog, so a catalog that
   * cannot say whether it knows the chain answers 503 `catalog_unavailable`.
   * Neither writes anything.
   */
  rowSupermarket?: 'set' | 'clear';
  /**
   * The route renames a line, so a name the list already holds can answer 409
   * with one of the three merge codes (plan 0112, section 7), each told apart
   * from a plain conflict because the client asks, explains, or explains with a
   * number.
   *
   * `'byId'` is the merge of two lines a person chose (backend plan 0293): it
   * never asks, so it answers the two merge codes that explain and not
   * `line_merge_required`.
   */
  lineMerge?: boolean | 'byId';
  /**
   * The route adds a line, so it can answer 409 with two codes of its own (plan
   * 0228; plan 0300). `line_add_needs_choice` when the body set
   * `askIfAmbiguous` and the name is on the list: the client asks the person
   * which line, from `details.lines`, and never about a unit.
   * `line_category_taken` when the body asked for a new line in a category the
   * name already has there.
   */
  lineAddChoice?: boolean;
  /**
   * The route writes the category of a line (backend plan 0297), so a catalog
   * that cannot say whether the id is a root category answers 503
   * `catalog_unavailable` and nothing is written. Only a body that states a
   * category can meet it.
   */
  lineCategory?: boolean;
  /**
   * The route moves a number in the unit the body names, so a unit that is
   * not the line's answers 409 `line_unit_mismatch` (plan 0246, section 3.2).
   * Told apart from a plain conflict because the client reads the line again.
   */
  lineUnitMismatch?: boolean;
  /**
   * The route renames lines, so a merge of two lines of different units
   * answers 409 `line_unit_differs` (plan 0246, section 3.3), or it adds a
   * line, and a product add that meets only lines of another unit answers it
   * with the line in `details.line`, the add's unit in `details.unit` and the
   * batch item in `details.index` (plan 0260, section 3).
   */
  lineUnitDiffers?: boolean;
  /**
   * The route names a unit or the products of a line, so a unit the products
   * cannot be counted in answers 422 `line_unit_not_offered`, with the units
   * the line does offer in `details.offered` (plan 0246, section 4.2).
   */
  lineUnitNotOffered?: boolean;
  /**
   * The route reads the catalog at one shop (plan 0170): `locationId` beside
   * another selector is a 400 of its own code, and an unknown shop a 404 of
   * its own code.
   */
  atLocation?: boolean;
  /**
   * The route appends an entry to a walk (plan 0168, section 2): a stale base
   * is a 409 of its own code, a fold that does not validate or is too large a
   * 422, and an entry id already stored on another walk a plain 409.
   */
  shopWalk?: boolean;
  /**
   * The route can give a product a barcode (plan 0185), so a barcode another
   * product holds answers 409 with a code of its own. It is told apart from a
   * plain conflict because the client names the product that holds it.
   */
  eanHeld?: boolean;
  /**
   * The route merges or deletes a product (plan 0239), and each answers 409
   * with codes of its own:
   *
   * - `merge`: a product that is merged already, two articles of one chain,
   *   and two formats. The last two are lifted by a flag of the body.
   * - `delete`: a merged product, and a product something still names.
   */
  itemMerge?: 'merge' | 'delete';
  /**
   * The route writes a product's unit or size (plan 0237, section 3.3), so a
   * unit the catalog does not store answers 400 with one of two codes of its
   * own: `LITER` or `PACK`, and `KILOGRAM` with a size. Each names what the
   * client should send instead. Since plan 0244 it also writes the weight of
   * a piece, so a weight beside a size answers a third code.
   */
  baseUnit?: boolean;
  /**
   * The route edits a product that the body can say it expects (plan 0237,
   * section 3.2), so a product that moved since the caller read it answers
   * 409 with a code of its own. It is told apart from a plain conflict
   * because the client reads the product again, from `details.failures`.
   */
  itemExpectation?: boolean;
  /**
   * The route writes a batch that can ask for registered brands only (plan
   * 0237, section 3.6), so a label the registry lacks answers 409 with a code
   * of its own, naming the labels in `details`.
   */
  registeredBrands?: boolean;
  /**
   * The route can give a shop an external reference (plan 0195), so a
   * reference another shop holds answers 409 with a code of its own. It is
   * told apart from a plain conflict because the client names the shop that
   * holds it.
   */
  locationRefTaken?: boolean;
  /**
   * The route has a part in a support session (plan 0194), and each part
   * answers with a code of its own:
   *
   * - `refused`: the route carries `@RefuseImpersonation`, so a support
   *   session gets a 403. Passed here and not documented by that decorator,
   *   because Swagger keeps one response per status and the route may
   *   document another 403 of its own.
   * - `start`: support sessions can be switched off in the deployment.
   * - `exchange`: the handoff code can be refused.
   * - `end`: the token can belong to no session, or to one that is over.
   */
  impersonation?: 'refused' | 'start' | 'exchange' | 'end';
  /**
   * The route has a part in a reset grant (plan 0210), and each part answers
   * a 409 of its own code:
   *
   * - `signIn`: a live link opened by another signed in account.
   * - `operator`: an account with no address, or with no password.
   */
  recovery?: 'signIn' | 'operator';
  /**
   * The route takes a Terms version (plan 0231, section 4.3). Both codes
   * carry `details.currentVersion`:
   *
   * - `true`: the route can create an account, and its version is optional.
   *   A stale version is a 409 of its own code, and a missing one a 400 where
   *   the deployment requires acceptance.
   * - `stale`: the route requires the version in its body, so a missing one is
   *   a validation 400 and only the 409 can be answered.
   */
  terms?: boolean | 'stale';
  /**
   * The route signs in with a Google ID token (plan 0238). A token that fails
   * any check is a 401 of its own code, and a silent sign in that meets a
   * Google account it may not open a 409 of its own code.
   */
  googleIdToken?: boolean;
  /**
   * The route spends the caller's assistant allowance (plan 0234, section
   * 8.1), so it can answer 429 with a code of its own beside `rate_limited`.
   * It carries `details.scope`, `period`, `limit` and `resetsAt`, and no
   * `retryAfterSeconds`.
   */
  allowance?: boolean;
  /**
   * The route reads or uses an invite link (backend plan 0288), so a link
   * that does not work answers 404 `invite_link_not_found`, one code for a
   * dead link and an invented one.
   */
  inviteLink?: boolean;
}

const problemName = hoistProblemDetails();

/**
 * One documented status, always the house envelope (plan 0004, section 2), and
 * **every code that can produce it**.
 *
 * Several codes per status rather than one, because Swagger keeps the last
 * `@ApiResponse` applied to a status and silently drops the rest: a route that
 * can answer `conflict`, `outstanding_moved` and `basket_finished` would
 * otherwise document one of the three and hide the two a client actually
 * branches on (plan 0056, section 7). Each is named with its own message, so the
 * document says what the code means as well as that it exists.
 */
function problem(status: HttpStatus, codes: readonly ErrorCode[]) {
  return ApiResponse({
    status,
    description: codes
      .map((code) => `\`${code}\` — ${resolveErrorMessage(code)}`)
      .join('\n\n'),
    content: {
      [PROBLEM_JSON_CONTENT_TYPE]: { schema: componentRef(problemName) },
    },
  });
}

/**
 * Documents the errors a route can produce, derived from what guards it (plan
 * 0019, section 3).
 *
 * Every error in this system is the same RFC 7807 envelope, and the set of
 * statuses a route can return follows from its guards, so the statuses come from
 * `ERROR_STATUS` — the very map the exception filter uses to pick them — rather
 * than from a hand written `@ApiResponse({ status: 403 })` repeated across a
 * hundred handlers. Applied on a controller class it covers every one of its
 * routes; applied on a handler it adds to that set, because Swagger merges class
 * level responses into each operation.
 */
export function ApiProblemResponses(
  options: ProblemResponseOptions = {}
): MethodDecorator & ClassDecorator {
  const codes: ErrorCode[] = [];
  if (options.body) {
    codes.push(ERROR_CODES.VALIDATION_FAILED);
  }
  if (options.auth) {
    codes.push(ERROR_CODES.UNAUTHORIZED);
  }
  if (options.participant) {
    codes.push(ERROR_CODES.NOT_A_PARTICIPANT);
  }
  if (options.membership) {
    codes.push(ERROR_CODES.FORBIDDEN, ERROR_CODES.NOT_FOUND);
  }
  if (options.permission) {
    codes.push(ERROR_CODES.PERMISSION_REQUIRED);
  }
  if (options.guestRoles) {
    codes.push(ERROR_CODES.GUEST_HAS_NO_ROLES);
  }
  if (options.notFound && !options.membership) {
    codes.push(ERROR_CODES.NOT_FOUND);
  }
  if (options.conflict) {
    codes.push(ERROR_CODES.CONFLICT);
  }
  if (options.staleQuantity) {
    codes.push(ERROR_CODES.STALE_QUANTITY);
  }
  if (options.notConfigured) {
    codes.push(ERROR_CODES.NOT_CONFIGURED);
  }
  if (options.finishedBasket) {
    codes.push(ERROR_CODES.BASKET_FINISHED);
  }
  if (options.shopLocked) {
    codes.push(ERROR_CODES.BASKET_SHOP_LOCKED);
  }
  if (options.lineInRow) {
    codes.push(ERROR_CODES.BASKET_LINE_ALREADY_IN_ROW);
  }
  if (options.rowProduct) {
    codes.push(
      ERROR_CODES.BASKET_PRODUCT_HAS_NO_NAME,
      ERROR_CODES.CATALOG_UNAVAILABLE
    );
  }
  if (options.rowSupermarket) {
    codes.push(ERROR_CODES.BASKET_ROW_SUPERMARKET_LOCKED);
  }
  if (options.rowSupermarket === 'set') {
    codes.push(ERROR_CODES.CATALOG_UNAVAILABLE);
  }
  if (options.lineMerge === true) {
    codes.push(ERROR_CODES.LINE_MERGE_REQUIRED);
  }
  if (options.lineMerge) {
    codes.push(
      ERROR_CODES.LINE_MERGE_NEEDS_APPROVAL,
      ERROR_CODES.LINE_MERGE_TOO_MANY_PRODUCTS
    );
  }
  if (options.lineCategory) {
    codes.push(ERROR_CODES.CATALOG_UNAVAILABLE);
  }
  if (options.lineAddChoice) {
    codes.push(
      ERROR_CODES.LINE_ADD_NEEDS_CHOICE,
      ERROR_CODES.LINE_CATEGORY_TAKEN
    );
  }
  if (options.lineUnitMismatch) {
    codes.push(ERROR_CODES.LINE_UNIT_MISMATCH);
  }
  if (options.lineUnitDiffers) {
    codes.push(ERROR_CODES.LINE_UNIT_DIFFERS);
  }
  if (options.lineUnitNotOffered) {
    codes.push(ERROR_CODES.LINE_UNIT_NOT_OFFERED);
  }
  if (options.atLocation) {
    codes.push(
      ERROR_CODES.CATALOG_LOCATION_EXCLUSIVE,
      ERROR_CODES.SUPERMARKET_LOCATION_NOT_FOUND
    );
  }
  if (options.shopWalk) {
    codes.push(
      ERROR_CODES.WALK_CHANGED,
      ERROR_CODES.CONFLICT,
      ERROR_CODES.SHOP_MAP_INVALID,
      ERROR_CODES.SHOP_MAP_TOO_LARGE
    );
  }
  if (options.eanHeld) {
    codes.push(ERROR_CODES.ITEM_EAN_HELD);
  }
  if (options.itemMerge === 'merge') {
    codes.push(
      ERROR_CODES.ITEM_MERGED,
      ERROR_CODES.ITEM_MERGE_TWO_ARTICLES_ONE_CHAIN,
      ERROR_CODES.ITEM_MERGE_FORMAT_DIFFERS
    );
  }
  if (options.itemMerge === 'delete') {
    codes.push(ERROR_CODES.ITEM_MERGED, ERROR_CODES.ITEM_IN_USE);
  }
  if (options.baseUnit) {
    codes.push(
      ERROR_CODES.ITEM_UNIT_NOT_BASE,
      ERROR_CODES.ITEM_KILOGRAM_HAS_SIZE,
      // Plan 0244, section 3.2: a weight never beside a size.
      ERROR_CODES.ITEM_APPROX_WEIGHT_BESIDE_SIZE,
      // Plan 0261, section 3: a step only on a product by the kilo.
      ERROR_CODES.ITEM_QUANTITY_STEP_NOT_ALLOWED,
      // Plan 0278, section 2: pieces only on a sized product, above its pack.
      ERROR_CODES.ITEM_PIECE_COUNT_NOT_ALLOWED
    );
  }
  if (options.itemExpectation) {
    codes.push(ERROR_CODES.ITEM_EXPECTATION_FAILED);
  }
  if (options.registeredBrands) {
    codes.push(ERROR_CODES.BRAND_UNREGISTERED);
  }
  if (options.locationRefTaken) {
    codes.push(ERROR_CODES.LOCATION_EXTERNAL_REF_TAKEN);
  }
  if (options.impersonation === 'refused') {
    codes.push(ERROR_CODES.IMPERSONATION_NOT_ALLOWED);
  }
  if (options.impersonation === 'start') {
    codes.push(ERROR_CODES.IMPERSONATION_DISABLED);
  }
  if (options.impersonation === 'exchange') {
    codes.push(ERROR_CODES.IMPERSONATION_CODE_INVALID);
  }
  if (options.impersonation === 'end') {
    codes.push(ERROR_CODES.IMPERSONATION_ENDED, ERROR_CODES.NOT_IMPERSONATING);
  }
  if (options.recovery === 'signIn') {
    codes.push(ERROR_CODES.RECOVERY_OTHER_ACCOUNT);
  }
  if (options.recovery === 'operator') {
    codes.push(
      ERROR_CODES.RECOVERY_NEEDS_EMAIL,
      ERROR_CODES.RECOVERY_NEEDS_PASSWORD
    );
  }
  if (options.terms) {
    codes.push(ERROR_CODES.TERMS_VERSION_STALE);
  }
  if (options.terms === true) {
    codes.push(ERROR_CODES.TERMS_ACCEPTANCE_MISSING);
  }
  if (options.googleIdToken) {
    codes.push(
      ERROR_CODES.INVALID_GOOGLE_TOKEN,
      ERROR_CODES.GOOGLE_SIGN_IN_NEEDS_CONSENT
    );
  }
  if (options.allowance) {
    codes.push(ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED);
  }
  if (options.inviteLink) {
    codes.push(ERROR_CODES.INVITE_LINK_NOT_FOUND);
  }
  if (options.throttled !== false) {
    codes.push(ERROR_CODES.RATE_LIMITED);
  }
  codes.push(ERROR_CODES.INTERNAL);

  // Grouped by status before anything is applied, so a status with several codes
  // is documented once with all of them (see `problem`). This is what lets
  // `finishedBasket` and `staleQuantity` sit beside `conflict`: they share a
  // status, and before the grouping the later of two declarations replaced the
  // earlier rather than adding to it, so a route had to choose which of its own
  // 409s to publish and hide the rest.
  const byStatus = new Map<HttpStatus, ErrorCode[]>();
  for (const code of codes) {
    const status = ERROR_STATUS[code];
    const listed = byStatus.get(status);
    if (listed) {
      listed.push(code);
    } else {
      byStatus.set(status, [code]);
    }
  }

  return applyDecorators(
    ...[...byStatus].map(([status, group]) => problem(status, group))
  );
}

/**
 * The backend's RFC 7807 problem document, re-declared.
 *
 * **This duplication is forced, not chosen.** The real definition lives in
 * `@portfolio/luna-shopper/platform`, which pulls NestJS, pino and `node:crypto`, so
 * it is never safe in a browser bundle. It is the one place in this app where copying
 * a backend type is the correct answer rather than a shortcut (plan 0004, section 4.4).
 *
 * Kept in sync by hand with
 * `libs/luna-shopper/platform/src/lib/errors/problem-details.ts` and
 * `libs/luna-shopper/platform/src/lib/errors/error-codes.ts`.
 */

/** Every error code the gateway can return, mapping one to one onto a status. */
export const ERROR_CODES = [
  'validation_failed',
  'unauthorized',
  /**
   * The credential names no live participant of the basket addressed (backend plan
   * 0051, section 3.3), as a 401.
   *
   * **Not a statement about the account.** A member removed from a shared list still
   * holds a good token, so `gatewayInterceptor` passes this straight to the caller
   * instead of refreshing, and `BasketStore` reads the 401 as it always has.
   */
  'not_a_participant',
  /**
   * The credential named a participant whose **time ran out** (backend plan
   * 0140, section 8), as a 401.
   *
   * The same status and the same treatment as `not_a_participant`: not a
   * statement about the account, passed straight to the caller by
   * `gatewayInterceptor` instead of refreshing, and read by `BasketStore` as a
   * whole screen rather than a sentence. It exists so that screen can say "your
   * time has ended" instead of "you were removed", which are two different
   * things to whoever is holding the phone.
   *
   * It leaks nothing. The caller presented a credential that **was** good for
   * this basket, so being told it ran out tells them nothing they did not hold.
   * The preview and the join, which carry no credential, stay silent as ever.
   */
  'participant_expired',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  /**
   * The deployment does not have this feature configured (backend plan 0026), as a
   * 501.
   *
   * **A statement about the server, not about the caller.** Nobody did anything wrong
   * and retrying will not help, which is the whole reason it is not `internal`: an
   * install with no `ANTHROPIC_API_KEY` answers this on `/v1/assistant`, and one with no
   * OAuth credentials answers it on Google sign in.
   *
   * It was missing from this list, which is the cost of the hand sync this file admits
   * to at the top: it has existed on the backend since `0026` and every client that
   * met it read it as `internal` and said "try again". Backend `0039` is what made it
   * reachable often enough to notice.
   */
  'not_configured',
  /**
   * This build predates the oldest one the deployment serves (plan 0034 D9).
   *
   * The only code here that is about the app rather than about the request, and the
   * only one the app answers by acting on its own: `gatewayInterceptor` asks
   * `AppUpdates` for a new version, and in the normal case the page has reloaded
   * into it before the user finishes reading whatever was shown.
   */
  'client_too_old',
  /**
   * The caller's shopping profile says nothing about where they shop, so a catalog
   * read that would have quoted prices refuses instead (backend plan 0049, section 3),
   * as a 400.
   *
   * Neither "there is nothing" nor "here is everything": a profile holding no postal
   * code and no included chain has not said where it is, and both of those answers
   * would be a lie about the catalog rather than a statement about the profile. The
   * app answers it by sending somebody to the profiles page (plan 0046, section 3.1),
   * which is the one screen that can turn it into a real answer.
   */
  'catalog_scope_required',
  /**
   * The basket is `COMPLETED` or `ARCHIVED` and the write asked to change it
   * (backend plan 0055, section 3.3), as a 409.
   *
   * A state the screen can explain rather than a failure it cannot: the trip is over,
   * nothing about the request was malformed, and no field of it is at fault. Without
   * this member it read as a plain `conflict`, which on the settle path is a
   * different sentence entirely: "somebody already finished this line".
   */
  'basket_finished',
  /**
   * The basket was started at a shop and the request named another (backend `0163`),
   * as a 409.
   *
   * The page never sends one on purpose: a basket's own shop is drawn locked and
   * only a device's choice can differ from it. So the app answers it by acting
   * rather than by a sentence of its own: the store drops the device's choice and
   * reads the basket again at its own shop (velista `0102`).
   */
  'basket_shop_locked',
  /**
   * The number this write was moving is not where the caller believed it started
   * (backend plans 0056 and 0057), as a 409.
   *
   * The one code on this screen the app **acts** on rather than only reporting: two
   * phones in one shop dragging one line is the ordinary case, so the store refetches
   * and the control redraws at the number as it now stands, with a sentence naming
   * it. Read as a plain `conflict` it drew "somebody already finished this line" over
   * a line nobody had finished.
   */
  'stale_quantity',
  /**
   * A delta, a settle or a demand named another unit than the line's (backend
   * `0246`, section 3.2), as a 409. Nothing was written. The app recovers it as
   * it does {@link stale_quantity}, by reading the line again, and shows no
   * error (velista `0182`).
   */
  'line_unit_mismatch',
  /**
   * A rename would merge two lines that count in different units (backend `0246`,
   * section 3.3), as a 409. The two lines stay as they are.
   */
  'line_unit_differs',
  /**
   * The unit named is not one the line's products can serve (backend `0246`,
   * section 4.2), as a 422. `details.offered` lists the units it allows; velista
   * `0183` draws the choice.
   */
  'line_unit_not_offered',
  /**
   * A contribution was set below what this basket has already bought against it
   * (backend plan 0057, section 5.2), as a 409.
   *
   * Distinct from `stale_quantity` because nothing moved underneath the caller. Two
   * units of the flat's milk having been bought means the flat cannot retroactively
   * have wanted one, and the honest sentence names the floor rather than saying the
   * save failed.
   */
  'below_settled',
  /**
   * A rename onto a name another line of the list holds, without the merge confirmed
   * (backend plan 0112, section 2), as a 409.
   *
   * Nothing was written. The one code whose `details` the app reads: they name the
   * other line, so the detail sheet can ask the question (velista plan 0083).
   */
  'line_merge_required',
  /** A pending line renamed onto an approved one by somebody who cannot approve (409). */
  'line_merge_needs_approval',
  /**
   * The two lines together would hold more products than one line may (409). The bound
   * is in `details.max`, because it is not a constant: a line already past the cap
   * raises it.
   */
  'line_merge_too_many_products',
  /**
   * A typed name is on the list already, and the add said it can ask (backend `0228`,
   * section 3; backend `0300`, rule 2), as a 409. Nothing was written.
   * `details.lines` names the lines, and the page asks which one (velista `0230`).
   */
  'line_add_needs_choice',
  /**
   * A new line was asked for in a category that a line of its name with no product
   * already stores (backend `0300`, rule 6), as a 409, with `details.lineId` and
   * `details.categoryId`. Nothing was written.
   */
  'line_category_taken',
  /**
   * The walk moved on since this phone read it (backend `0168`), as a 409, with
   * `details.lastSeq`. Nothing was written. The rewind screen answers it by
   * reading the walk again (velista `0122`).
   */
  'walk_changed',
  /** The account lacks a permission the route takes (backend `0175`), as a 403. */
  'permission_required',
  /**
   * An appended entry folds to a map the rules refuse (backend `0168`), as a 422,
   * with `details.problems`. Nothing was written. The edit page drops the entry
   * and reads the walk again (velista `0123`).
   */
  'shop_map_invalid',
  /** An entry or the map it folds to is over its size limit (backend `0168`), as a 422. */
  'shop_map_too_large',
  /**
   * A support session called a route only the person may use (backend `0194`), as a
   * 403. Velista meets it on the sign in link of a reset mail (backend `0210`), and
   * shows it as the dead link screen (velista `0148`).
   */
  'impersonation_not_allowed',
  /**
   * The support session this token belongs to is over (backend `0194`), as a 401:
   * ended from the strip, past its deadline, or its operator disabled. A refresh does
   * not revive it, so the tab drops the pair and draws the ended page (velista `0133`).
   */
  'impersonation_ended',
  /**
   * The handoff code is missing, used, too old, or its session ended (backend `0194`),
   * as a 400. One code for all four, on purpose, so the answer says nothing about
   * which. The handoff page says the link no longer works (velista `0133`).
   */
  'impersonation_code_invalid',
  /**
   * A sign in link was opened while another account is signed in, and the link is
   * still good (backend `0210`), as a 409. Nothing was spent. The reset page asks
   * before it sends the link again with `switchAccount` (velista `0148`).
   */
  'recovery_other_account',
  /**
   * A version of the terms was sent and it is not the current one (backend `0231`), as
   * a 409. `details.currentVersion` names the current one. The screen reads the
   * settings again and shows the new terms (velista `0173`, target 7).
   */
  'terms_version_stale',
  /**
   * No version was sent where the deployment requires acceptance (backend `0231`), as a
   * 400, with `details.currentVersion`. A build from before velista `0173` meets it;
   * `minClientVersion` is what keeps one from reaching it.
   */
  'terms_acceptance_missing',
  /**
   * The person's assistant allowance, or the deployment's, would not fit this turn
   * (backend `0234`, section 8.1), as a 429. Not `rate_limited`: it carries no
   * `retryAfterSeconds`, and its answer is a time of day, read from `details` by
   * `allowanceRefusal` (velista `0174`). Without this member it read as `internal`
   * and the panel said "try again" to somebody who cannot until tomorrow.
   */
  'assistant_allowance_reached',
  /**
   * The Google ID token the Android app posted failed a check: its signature, its
   * audience, its age, its address, or the nonce inside it (backend `0238`, D4), as a
   * 401. One code for every check, so the answer is no oracle.
   *
   * **Not a statement about the account.** A guest who picks Google posts the token
   * with their bearer, so `gatewayInterceptor` passes this straight to the caller
   * instead of refreshing, as it does `not_a_participant` (velista `0177`).
   */
  'invalid_google_token',
  /**
   * A silent Google sign in met a Google account this app does not know yet (backend
   * `0238`, D3), as a 409. Nothing was made or linked. `GoogleSignIn.trySilent` reads
   * it as one more `false`, and the front door stays as it was (velista `0177`).
   */
  'google_sign_in_needs_consent',
  /**
   * A change or a revoke named an invite link that no longer works: it ended, was
   * revoked or is used up (backend `0287`), as a 409. The invite sheet reads its link
   * again (velista `0215`).
   */
  'invite_link_not_working',
  /**
   * A limit at or below the number of people who already used the link (backend
   * `0287`), as a 409. Nothing was changed.
   */
  'invite_link_limit_below_uses',
  /**
   * A buy for another list named a line that is already an entry of the row
   * (backend `0273`), as a 409. Nothing was written. The sheet reads the basket
   * again, and the list then steps among the row's lists (velista `0201`).
   */
  'basket_line_already_in_row',
  /** A buy for another list on a row with no product (backend `0273`), as a 409. */
  'basket_row_has_no_product',
  /**
   * The line a buy for another list had to make would have no name: the product
   * has none in any language (backend `0273`), as a 409. Nothing was written.
   */
  'basket_product_has_no_name',
  /**
   * Choosing a supermarket on a basket row would send a line back for approval
   * (backend `0283`), as a 409. Nothing was written: the chain is changed from
   * the line page of the list.
   */
  'basket_row_supermarket_locked',
  /**
   * The catalog did not answer while a buy for another list had to make a line
   * (backend `0273`), as a 503. Nothing was written, and trying again is right.
   */
  'catalog_unavailable',
  'internal',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * An unrecognised code reads as `internal`: something went wrong and the app has no
 * specific handling for it, which is exactly what a code from a newer backend means.
 */
export const ERROR_CODE_FALLBACK: ErrorCode = 'internal';

/**
 * The wire shape of a problem document.
 *
 * Note what is **not** useful here. `message` is localized but generic: the backend's
 * catalog holds exactly one message per code, so every 409 in the product reads "That
 * request conflicts with the current state". `detail` carries the specific reason and
 * is untranslated developer text. Neither is what the user should read; the app keys
 * its own copy per code and operation (plan 0004, section 4.5).
 */
export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ErrorCode;
  /** Untranslated developer detail. Goes in the support blob, never on screen. */
  readonly detail?: string;
  /** Localized but generic. A fallback for copy, not the copy. */
  readonly message: string;
  readonly correlationId: string;
  /** Present only for `validation_failed`. Used for its keys, not its strings. */
  readonly errors?: Readonly<Record<string, readonly string[]>>;
  /**
   * How long the caller must wait, in seconds, on a `rate_limited`.
   *
   * **In the body rather than in a `Retry-After` header, and that is forced.**
   * `main.ts` calls `enableCors({ origin, credentials: true })` with no
   * `exposedHeaders`, so a browser reading this API cross origin can see only the
   * CORS safelisted response headers, and `Retry-After` is not one of them. It is the
   * same reasoning that already puts the correlation id in the body (plan 0004,
   * section 4.6).
   *
   * Optional, because most throttled routes do not need the client to render a clock
   * and only the resend flow does (plan 0009, rule C3). Absent means "we were not
   * told", which is a state the UI has to have an answer for rather than a number it
   * may invent.
   */
  readonly retryAfterSeconds?: number;
  /**
   * Machine readable facts about this occurrence, sent only for a code whose server
   * side class publishes them (backend plan 0112, section 2). A bag of unknowns: each
   * reader maps the keys it needs, as rule D4 asks of any other body.
   */
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * The header the gateway reads an inbound correlation id from.
 *
 * The client mints and sends this rather than waiting for one back, because the
 * gateway returns the id in the **body** of a problem document and in no response
 * header at all, and a request that never arrived has no body. `0003` promises a
 * copyable reference on its error state, and this is what makes that keepable in the
 * case the user is most likely to be reporting (plan 0004, section 4.6).
 */
export const CORRELATION_ID_HEADER = 'x-correlation-id';

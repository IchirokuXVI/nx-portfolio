import {
  failureCopy,
  GatewayError,
  listErrorKey,
  type LineCountResult,
} from '@portfolio/velista/data-access';
import type { FailureCopy } from '@portfolio/velista/models';
import type { ExtraCountOutcome } from '@portfolio/velista/ui';

/**
 * Which sentence a failure gets on the basket, keyed on the code **and the operation**
 * (plan 0052, section 7.2).
 *
 * In the shape of `list-error-copy.ts`, for the reason `zone-error-copy.ts` sets out at
 * length: the gateway's catalog holds exactly one message per code, so
 * `GatewayError.serverMessage` reads identically for every conflict in the product and
 * is a fallback rather than copy. This screen writes its own, and a refusal it has no
 * words for says the server's (plan 0228).
 *
 * ## Why the operation is part of the key here
 *
 * `forbidden` and `conflict` each mean several things on this one screen. A refused
 * settle is somebody whose access to a source list moved since the basket was
 * generated; a refused revoke is somebody who is not the owner. They are different
 * sentences to the person reading them, and one message for both would be no sentence
 * at all.
 *
 * ## What is deliberately absent
 *
 * **`unauthorized`, `not_a_participant` and `participant_expired` have no row.**
 * All three are 401s, and `BasketStore._fail` already turns a 401 into the
 * `revoked`, `needsSignIn` or `notYours` state, which is a whole screen rather
 * than a sentence, and that stays where it is. Reaching a row here for one
 * would mean drawing a sentence over a screen that has already said something
 * better.
 *
 * The third is the newest and the least obviously absent (backend `0140`,
 * section 8): it says a visit ran out, which is very much a thing to tell
 * somebody, and the screen that tells them is the ended state of velista `0094`
 * section 5, reading `BasketStore.accessEnded`. Adding a row here would put a
 * second, smaller sentence about it over the top.
 */
export type BasketOperation =
  /** Loading the basket, refreshing it. */
  | 'basket.read'
  /** Settle all, settle some, allocate, they had none. */
  | 'basket.settle'
  /** Taking a finished line back to outstanding (section 6). */
  | 'basket.reopen'
  /** Ending the trip, or opening it again: the owner's (plan 0228). */
  | 'basket.status'
  /** Giving units of a line to other products, which splits it (velista 0069). */
  | 'basket.split'
  /** Minting the link, revoking it. */
  | 'basket.share'
  /** Removing somebody from the basket. */
  | 'basket.people'
  /** Leaving the basket, as somebody who does not own it. */
  | 'basket.leave'
  /** The summary: reading every list on a line, and changing what one asked for. */
  | 'basket.origins'
  /**
   * Changing what one list **got** (velista 0073). Its control was the summary's
   * second reel, which went with velista 0190, and no screen sends it now.
   *
   * Apart from `basket.origins` because it is the opposite act on the same rows: that
   * one changes what a household asked for and buys nothing, and this one records a
   * purchase or takes one back. A conflict on it is somebody else finishing the line,
   * which is the settle's sentence and not the generic one.
   */
  | 'basket.originSettled'
  /** Renaming a line, and the zone lines it came from (velista 0084). */
  | 'basket.rename'
  /**
   * Changing what one list asks for, from the entries pane (velista 0092,
   * section 6).
   *
   * Apart from `basket.origins`, although both are about a household's demand,
   * because the rule behind this one is the **basket owner's** rather than the
   * reader's. A 403 here is the owner's standing on that list having moved
   * between the basket being read and the button being pressed, which is not
   * something the person holding the phone did or can fix.
   */
  | 'basket.demand'
  /**
   * Adding a line, onto one of the basket's covered lists (velista 0092,
   * section 7.4).
   *
   * Its own member rather than sharing `basket.origins`, because a refused add
   * is a different fact: the target list stopped being one this reader may
   * write between the basket being read and the button being pressed. The chip
   * above the field is still naming it, so the sentence has to say the list and
   * not the line.
   */
  | 'basket.addLine'
  /**
   * Taking another product on a row's lines, from the change sheet (velista
   * `0140`, section 4). A 403 is the reader's own access to one of those lists
   * having moved, which is the sentence an add says too.
   */
  | 'basket.change'
  /**
   * Buying the row's product for a list that did not ask for it, from "Bought for
   * another list" (velista `0201`, backend `0273`). A 403 is the reader's own
   * access to that list having moved, as for an add.
   */
  | 'basket.buyForList';

/** What a failure with no words of its own says, by whether it can pass later. */
const GENERIC = {
  retry: 'basket.error.failed',
  refused: 'basket.error.refused',
};

/**
 * The words of a failure on this screen, and whether sending the same request again can
 * work (plan 0228).
 *
 * There is no silent outcome. Every act on this screen is one
 * somebody in a shop performed on purpose and is waiting on, so a failure that said
 * nothing would leave them believing a line was settled that was not.
 */
export function basketErrorKey(
  error: unknown,
  operation: BasketOperation
): FailureCopy {
  const key = ownKey(error, operation);
  return failureCopy(
    error,
    key === null ? null : { key, args: argsOf(error) },
    GENERIC
  );
}

/** The same words with the number they name: what the line now says, or what is left. */
export function withCount(copy: FailureCopy, count: number): FailureCopy {
  return { ...copy, args: { ...copy.args, count } };
}

/** What the extra's popover says of a count: done, stale, or why it failed. */
export function basketCountOutcome(
  counted: LineCountResult
): ExtraCountOutcome {
  switch (counted.state) {
    case 'counted':
      return 'done';
    case 'stale':
      return 'stale';
    case 'failed':
      return basketErrorKey(counted.error, 'basket.demand');
  }
}

/** This screen's own sentence for a failure, or null when it has none. */
function ownKey(error: unknown, operation: BasketOperation): string | null {
  if (!(error instanceof GatewayError)) {
    // A `NetworkError`, or something that never reached the transport. The blocking
    // connection screen owns the first of those.
    return null;
  }

  switch (error.code) {
    case 'line_unit_mismatch':
    // The line counts in another unit now (velista `0182`). The store has read the
    // basket again and keeps no error for it, so this is only reached by a caller
    // holding the refusal itself, and the true number is already drawn.
    // falls through
    case 'stale_quantity':
      // The number this write was moving is not where the control believed it
      // started, which is two phones in one shop working one line. The store has
      // already refetched by the time this is read, so the sentence names the number
      // as it now stands rather than saying the save failed.
      //
      // Every operation, and deliberately not keyed on one: it means exactly the
      // same thing to somebody stepping a list's amount and to somebody typing a
      // household's share.
      return 'basket.error.staleLine';

    case 'below_settled':
      // A contribution set under what this basket has already bought against that
      // list. Nothing moved underneath the caller, so this is not the sentence
      // above: two of the flat's milk having been bought means the flat cannot
      // retroactively have wanted one.
      return 'basket.error.belowSettled';

    case 'basket_finished':
      // The trip is over. Its own code on the backend since luna `0055`, and its own
      // member here since velista `0054`, because read as a plain conflict it drew
      // "somebody already finished this line" over a line nobody had finished.
      return 'basket.error.basketFinished';

    case 'not_found':
      // The basket, or the line on it. Either way there is nothing left to act on,
      // and the two are indistinguishable to whoever is holding the phone.
      return 'basket.error.gone';

    case 'conflict':
      switch (operation) {
        case 'basket.buyForList':
          // A co-shopper changed the row's product between the read and the buy
          // (backend `0273`). The store has read the row again; the person tries
          // once more on the row as it now is.
          return 'basket.entries.buyChanged';
        case 'basket.settle':
        case 'basket.originSettled':
          // Somebody else finished this line between the sheet opening and the tap
          // landing, which luna `0054` section 4 is what makes reachable as a
          // conflict: it used to arrive as `validation_failed`, indistinguishable
          // from a malformed quantity. Two people working one list in a shop is the
          // ordinary case rather than the exotic one, so it gets its own sentence.
          return 'basket.error.alreadyFinished';
        default:
          return null;
      }

    case 'validation_failed':
      switch (operation) {
        case 'basket.settle':
          // The same sentence as the conflict above, for a backend **before** luna
          // `0054`, where an already finished line raised a validation failure.
          // Caught in the sheet before the request in every other case, so this is
          // the belt on top of the braces.
          return 'basket.error.alreadyFinished';
        default:
          // A refused raise, among others. The units sheet answers this one itself
          // (velista `0068`, section 5): a list that said no to the line and a list
          // another basket has claimed both arrive here, and the honest sentence is
          // whichever of the two the row says about itself once it has been read
          // again, so the sheet re-reads rather than picking one blind.
          return null;
      }

    case 'forbidden':
      // `basket.origins` sits with the row writes rather than apart: the zone surface
      // refuses a guest and a reader who has lost `WRITE` outright rather than
      // answering an empty sheet, so a 403 on it is the same fact as a 403 on a
      // settle. The comment is above the group and not between two of its labels
      // because `no-fallthrough` reads one there as a case with a body and no break.
      switch (operation) {
        // The last two refuse a guest and a reader who has lost `WRITE` outright
        // rather than answering an empty sheet, so a 403 on one of them is the same
        // fact the first two report.
        case 'basket.settle':
        case 'basket.reopen':
        case 'basket.origins':
        case 'basket.originSettled':
          // Access to one of the lists behind this line moved since the basket was
          // generated. The line is still on the screen and still readable, so this
          // says what changed rather than taking the basket away.
          return 'basket.error.accessChanged';
        case 'basket.demand':
          // Not the sentence above, and that is the point of the separate member:
          // this is about the **owner's** standing on that list, not the
          // reader's, so "your access has changed" would be a sentence about the
          // wrong person. A guest reading it has no access to have changed.
          return 'basket.demand.refused';
        case 'basket.addLine':
        case 'basket.change':
        case 'basket.buyForList':
          // The target list stopped being one this reader may write. That **is**
          // their own access, unlike the case above, so it takes the sentence
          // about access having changed.
          return 'basket.error.accessChanged';
        case 'basket.rename':
          // The server asks who may rename per request, against every list behind the
          // line, so a field drawn from the last basket read can be one write stale.
          return 'basket.error.renameForbidden';
        case 'basket.share':
        case 'basket.people':
        case 'basket.status':
          // The one thing that stays the owner's, even for a registered participant
          // who passes the all or nothing rule everywhere else (`0044` section 4.1).
          // No such control is drawn for anybody else, so this is the belt.
          return 'basket.error.ownerOnly';
        default:
          // A refused read or a refused split. Neither has a reading specific
          // enough to be worth its own sentence: the options a split moves units
          // between are catalog data that everybody may use, so a 403 on one is a
          // server side surprise rather than something the reader did.
          return null;
      }

    case 'line_merge_needs_approval':
      // A pending line renamed onto an approved one on some list (backend 0112). The
      // list is named when the refusal says which; backend 0113 puts that name only in
      // the server's own sentence today, so the unnamed zone sentence stands in.
      return listNameOf(error) === null
        ? 'list.error.mergeNeedsApproval'
        : 'basket.error.mergeNeedsApproval';

    case 'line_category_taken':
      // The category step says this one itself (velista `0230`), with the name of the
      // line. Its sentence would print a placeholder here, so the server's own stands in.
      return null;

    case 'line_unit_differs':
      // A rename onto a line that counts in another unit (backend `0246`, 3.3).
      return 'list.error.unitDiffers';

    case 'line_merge_too_many_products':
      // Both sentences interpolate the bound, so without one the server's sentence
      // stands in rather than one with a hole in it.
      if (maxOf(error) === null) {
        return null;
      }
      return listNameOf(error) === null
        ? 'list.error.mergeTooManyProducts'
        : 'basket.error.mergeTooManyProducts';

    case 'basket_line_already_in_row':
      // The list already asks through a line of this row (backend `0273`). The
      // store has read the basket again, so the list is now among the row's lists
      // and is stepped there.
      return 'basket.entries.buyAlreadyInRow';

    case 'basket_row_has_no_product':
      return 'basket.entries.buyNoProduct';

    case 'basket_product_has_no_name':
      return 'basket.entries.buyNoName';

    case 'catalog_unavailable':
      // Nothing was written, and trying again is the answer.
      return 'basket.entries.buyCatalogDown';

    case 'rate_limited':
      // A run of quick taps through an aisle hitting a bucket. Nothing is wrong and
      // nothing is lost, so the sentence says when to try rather than what broke.
      return 'basket.error.tooFast';

    default:
      // Neither 401 code reaches here; see the class comment. Everything else has no
      // words here: a refusal says the server's, and a failure the generic ones.
      return null;
  }
}

/**
 * What a refusal's sentence interpolates: the list it names and the product bound.
 *
 * Read from `details`, the only machine readable half of a refusal. Absent keys stay
 * absent, and {@link ownKey} only picks a sentence whose arguments are here.
 */
function argsOf(error: unknown): Readonly<Record<string, unknown>> {
  const list = listNameOf(error);
  const max = maxOf(error);
  return {
    ...(list === null ? {} : { list }),
    ...(max === null ? {} : { max }),
  };
}

function listNameOf(error: unknown): string | null {
  const name =
    error instanceof GatewayError ? error.details?.['listName'] : undefined;
  return typeof name === 'string' && name !== '' ? name : null;
}

function maxOf(error: unknown): number | null {
  const max =
    error instanceof GatewayError ? error.details?.['max'] : undefined;
  return typeof max === 'number' && Number.isFinite(max) ? max : null;
}

export { correlationIdOf } from '@portfolio/velista/data-access';

/**
 * The words of a comment read or write that failed on a row's comments sheet (velista
 * `0212`), in the list's copy, since a comment is the same act there.
 */
export function rowCommentErrorKey(
  error: unknown,
  operation: 'comments' | 'comments.read' = 'comments'
): FailureCopy {
  return listErrorKey(error, operation);
}

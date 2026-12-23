import type { FailureCopy } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import { failureCopy, type OwnFailureWords } from '../failure-copy';

/**
 * Which sentence a failure gets on this screen, keyed on the code **and the operation**.
 *
 * `zone-error-copy.ts` makes the argument at length and it holds here: the gateway's
 * catalog gives every code one message, so the server's `message` reads identically for
 * every 403 in the product. This is section 5.7's table. A refusal with no row in it
 * does read that message, which still says more than a generic line (plan 0228).
 *
 * Here and not in `feature-lists`, because the catalog's picker and its plus write to a
 * line too, and one feature library does not import another.
 *
 * The operation matters more here than anywhere else in the app, because `forbidden`
 * means four different things on four different calls: a list that was never readable,
 * a caller who is a reader, a caller who was demoted out of staff, and access withdrawn
 * while the page was open. Two of those change what the page **is**, not just what it
 * says, which is why {@link listErrorEffect} exists beside the copy.
 */
export type ListOperation =
  /** Loading the lines. */
  | 'lines.read'
  /** Adding, editing, ticking off, deleting a line. */
  | 'lines.write'
  /**
   * Merging two lines by id (velista `0221`). Its `not_found` is the other line gone,
   * or a gateway one release older that has no such route, and never the list.
   */
  | 'lines.merge'
  /** Approving or turning down. */
  | 'lines.decide'
  /** Adding a comment. */
  | 'comments'
  /** Reading the comments of a line. */
  | 'comments.read'
  /** Renaming, sharing, deleting the list itself. */
  | 'list.manage';

/** What a failure with no words of its own says, by whether it can pass later. */
const GENERIC = {
  retry: 'list.error.failed',
  refused: 'list.error.refused',
};

/**
 * A read changes nothing, so "that was not saved" is not true of one. A refused read
 * says that it could not be done, which is true of it and asks for no second try
 * (plan 0228).
 */
const GENERIC_READ = {
  retry: 'list.error.failed',
  refused: 'zone.error.refused',
};

const READS: readonly ListOperation[] = ['lines.read', 'comments.read'];

/** The writes that name one line, whose `not_found` may be that line. */
const LINE_WRITES: readonly ListOperation[] = [
  'lines.write',
  'lines.decide',
  'lines.merge',
];

/**
 * The words of a failure and whether sending the same request again can work (plan
 * 0228). Never null: no failure is silent here since the reorder mode left (velista
 * `0189`).
 */
export function listErrorKey(
  error: unknown,
  operation: ListOperation
): FailureCopy {
  const key = ownKey(error, operation);
  return failureCopy(
    error,
    key === null ? null : own(key, error),
    READS.includes(operation) ? GENERIC_READ : GENERIC
  );
}

/** The key with the bound of a refused merge, which one of the sentences names. */
function own(key: string, error: unknown): OwnFailureWords {
  const max =
    error instanceof GatewayError ? error.details?.['max'] : undefined;
  return typeof max === 'number' ? { key, args: { max } } : { key };
}

/** This screen's own sentence for a failure, or null when it has none. */
function ownKey(error: unknown, operation: ListOperation): string | null {
  if (!(error instanceof GatewayError)) {
    // A `NetworkError`, or something that never reached the transport. The blocking
    // connection screen owns the first of those.
    return null;
  }

  switch (error.code) {
    case 'not_found':
      // A write on a line answers this for a line that was deleted as well as for the
      // list, so the sentence about the list may be false (plan 0228).
      return LINE_WRITES.includes(operation) ? null : 'list.error.notAvailable';

    case 'forbidden':
      switch (operation) {
        case 'lines.read':
          // A caller whose access was withdrawn between the group page and here. It is
          // deliberately the **same copy** as `not_found`, because the two are
          // indistinguishable to the person reading them and pretending otherwise would
          // be a distinction drawn for the developer's benefit.
          return 'list.error.notAvailable';
        case 'lines.decide':
          return 'list.error.roleChanged';
        case 'list.manage':
          return 'list.error.roleChanged';
        default:
          // Somebody whose access narrowed while the page was open. The page keeps its
          // shape and says this, and the redraw arrives separately over the socket. It
          // is no longer how the client **discovers** a reader, which is what
          // `myPermissions` took over (plan 0030, section 3).
          return 'list.error.readOnly';
      }

    case 'line_merge_needs_approval':
      // A pending line renamed onto an approved one, by somebody who cannot approve
      // (backend plan 0112). The sentence says why rather than that it failed.
      return 'list.error.mergeNeedsApproval';

    case 'line_merge_too_many_products':
      // The bound travels in `details.max`, which the sentence interpolates. Without it
      // it would print a placeholder, so the server's own sentence stands in.
      return typeof error.details?.['max'] === 'number'
        ? 'list.error.mergeTooManyProducts'
        : null;

    case 'line_category_taken':
      // The category step says this one itself (velista `0230`), with the name of the
      // line. Its sentence would print a placeholder here, so the server's own stands in.
      return null;

    case 'line_unit_differs':
      // A rename onto a line that counts in another unit (backend `0246`, 3.3). The
      // two lines stay as they are, and the sentence says why.
      return 'list.error.unitDiffers';

    case 'line_unit_not_offered':
      // A unit the line's products do not serve (backend `0246`, 4.2), chosen
      // on a chip drawn from a set that changed under it. Nothing was written.
      return 'line.unit.notOffered';

    case 'rate_limited':
      // A run of quick adds hitting a bucket. The composer keeps its text, which is the
      // composer's business; this is only the sentence.
      return 'list.error.tooFast';

    default:
      // `unauthorized` is handled by the interceptor before it reaches a page, and
      // `internal` gets a generic sentence. `validation_failed` is caught in the field
      // before the request, so the server's sentence about it is the useful one.
      return null;
  }
}

/**
 * What a failure does to the page, beyond what it says.
 *
 * Separate from the copy because one of these changes the page's **state** and the
 * sentence is only the visible half of that: `gone` is the list being deleted, or the
 * caller's access to it withdrawn, which are indistinguishable and get the same
 * treatment.
 *
 * `read-only` was another, and it is **deleted** rather than kept and made inert (plan
 * 0030, section 3). It existed because a refused write was the only way the client could
 * learn the caller was a reader, and it did two things: it set `_knownReader` on the
 * page, and it swallowed the failure so nothing was said. The page draws from
 * `myPermissions` now, so there is nothing structural left to apply, and keeping a case
 * that only swallows would leave a refused write with no visible outcome at all. Falling
 * through to `none` gives the sentence back: {@link listErrorKey} still answers
 * `list.error.readOnly` for those two operations, and the page announces it.
 */
export type ListErrorEffect = 'none' | 'gone';

export function listErrorEffect(
  error: unknown,
  operation: ListOperation
): ListErrorEffect {
  if (!(error instanceof GatewayError)) {
    return 'none';
  }

  if (error.code === 'not_found' && operation === 'lines.read') {
    return 'gone';
  }

  if (error.code === 'forbidden') {
    // Only a refused **read** changes the page. Everything else keeps the page it has
    // and says something: a caller whose permissions narrowed under them is redrawn by
    // `list.myAccessChanged` reaching `ListStore` (backend plan 0036, section 8), not by
    // this client inferring the new set from which call happened to fail first.
    return operation === 'lines.read' ? 'gone' : 'none';
  }

  return 'none';
}

/** The support reference to show beside a generic failure, when there is one. */
export function correlationIdOf(error: unknown): string | null {
  return error instanceof GatewayError ? error.correlationId : null;
}

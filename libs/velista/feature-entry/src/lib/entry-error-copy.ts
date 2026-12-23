import {
  failureCopy,
  GatewayError,
  termsRefusal,
} from '@portfolio/velista/data-access';
import type { FailureCopy } from '@portfolio/velista/models';

/**
 * Which sentence a failure gets, keyed on the error code **and the operation**.
 *
 * `ERROR_CATALOG` gives every code one message, so the server's `message` reads
 * identically for every 409 in the product: "already exists" tells somebody joining a
 * group nothing they can act on. It is read only for a refusal with no words here (plan
 * 0228). Plan 0004 concluded the
 * client keys its own copy on code plus operation, and plan 0008 section 5.4 is that
 * table for these two calls.
 *
 * It is unambiguous because only one thing in core produces each code on each route.
 * That is what makes this a mapping rather than a guess, and it is also why it has to
 * be redone per operation rather than shared: the same 409 means "somebody took that
 * join code" on a create and "you already asked" on a join, and the two want opposite
 * things from the reader.
 */
export type EntryOperation = 'zones.create' | 'zones.join';

/** What a failure with no words of its own says, by whether it can pass later. */
const GENERIC = {
  retry: 'entry.error.failed',
  refused: 'entry.error.refused',
};

export function entryErrorKey(
  error: unknown,
  operation: EntryOperation
): FailureCopy {
  const key = ownKey(error, operation);
  return failureCopy(error, key === null ? null : { key }, GENERIC);
}

/** This screen's own sentence for a failure, or null when it has none. */
function ownKey(error: unknown, operation: EntryOperation): string | null {
  // A refusal about the terms, on either route (velista `0173`, target 7). The
  // sentence links the terms, and the screen reads the settings again so the next
  // press sends the version the server now asks for.
  const terms = termsRefusal(error);
  if (terms !== null) {
    return terms.kind === 'stale'
      ? 'legal.accept.stale'
      : 'legal.accept.missing';
  }

  if (!(error instanceof GatewayError)) {
    // A `NetworkError`, or something that never reached the transport. The blocking
    // connection screen owns the first of those, so all that is needed here is a
    // sentence that does not claim to know why.
    return null;
  }

  // Throttled at `THROTTLE_LIMITS.anonymousZone`, ten a minute, on both routes. The
  // copy says the same thing either way, so it is answered before the split.
  if (error.code === 'rate_limited') {
    return 'entry.error.tooMany';
  }

  // The credentials this request carried were refused and have been deleted, so the
  // caller is signed out and the same tap will now work. True because `unauthorized`
  // reaches a page only when the session ended: a session that could not be proven
  // fails as a `NetworkError` and is never sent bare (velista `0213`). A guest never
  // reaches this:
  // `ZoneApi` answers that case with `guest-account-lost` and the whole panel, because
  // for a guest there is nothing left to sign back in to. Before the split for the same
  // reason as the throttle, since being signed out is not about the operation.
  if (error.code === 'unauthorized') {
    return 'entry.error.signedOut';
  }

  if (operation === 'zones.create') {
    // The only specific one on a create, and it is not the person's fault: two zones
    // drew the same join code. So the copy says so, and the primary stays enabled.
    return error.code === 'conflict' ? 'entry.error.createClash' : null;
  }

  // A 404 on a join is a dead link, which the link page draws as its own state before
  // it asks for a sentence (velista `0216`), so it has no words here.
  switch (error.code) {
    case 'conflict':
      // Already APPROVED here, or already PENDING. One message, because the person
      // cannot act differently on the two.
      return 'entry.error.alreadyAsked';
    case 'forbidden':
      // A BANNED membership exists. Deliberately does not say why.
      return 'entry.error.notAllowed';
    default:
      // `validation_failed` lands here, and is unreachable from the field: it
      // enforces the shape before anything is sent.
      return null;
  }
}

import {
  hours,
  minutes,
  seconds,
  type ThrottlerModuleOptions,
} from '@nestjs/throttler';

/**
 * Rate limiting (plan 0004, section 8).
 *
 * Exactly one bucket is registered, because the global `ThrottlerGuard` applies
 * *every* configured throttler to *every* route. Registering the strict limits as
 * additional named throttlers therefore rate limits the whole API at the
 * strictest of them rather than only the routes that name it, and
 * `@Throttle({ [name]: {} })` does not opt a route in either: it overrides that
 * throttler's options for one handler, while the rest keep counting. With the
 * strict buckets registered, the tightest of them governed every request, health
 * probes included.
 *
 * So the open, abusable surfaces override this single bucket's limit for
 * themselves with `@Throttle(THROTTLE_LIMITS.login)`. The values below are the
 * production numbers, and {@link THROTTLE_MULTIPLIER_VARIABLE} is how a
 * development stack raises all of them at once.
 */
const DEFAULT_BUCKET = 'default';

/**
 * The environment variable that scales every limit in this file.
 *
 * It exists because the numbers are sized for one honest client on the public
 * internet, and a development stack is not that. One machine runs the browser,
 * the e2e suites, the seeding scripts and the curation CLI against one gateway,
 * they share one Redis and one source address, so they share one bucket: five
 * logins a minute is spent by a CLI that signs in on every run while somebody is
 * also using the back office, and the next honest login is refused. The counters
 * are per source, so nothing about that is visible from the code that was
 * refused, which is what makes it worth a knob rather than a habit of waiting a
 * minute.
 *
 * Unset means 1, so both clusters keep the numbers written below and a raise
 * cannot leak into them by being forgotten: it is set in the `.env` that
 * `luna-slot.sh` writes and in the local compose file, and in neither values
 * file. The gateway's Joi schema names it too, so a malformed value fails boot
 * rather than silently reading as 1.
 *
 * **It is read from `process.env` at import time, not from `ConfigService`.**
 * The per route limits are arguments to `@Throttle()`, which runs while the
 * controller file is imported, long before Nest builds a container to ask. Nx
 * loads `{projectRoot}/.env` before it starts the task and Docker sets the
 * environment before node starts, so the value is present either way.
 */
export const THROTTLE_MULTIPLIER_VARIABLE = 'THROTTLE_MULTIPLIER';

/**
 * Reads {@link THROTTLE_MULTIPLIER_VARIABLE}, falling back to 1.
 *
 * Anything that is not a finite number of at least 1 reads as 1, because the
 * failure mode of the alternative is a stack that quietly rate limits itself to
 * nothing. A value below 1 would tighten the limits, which is not what the
 * variable is for and is better said by editing the numbers.
 *
 * Exported for the tests, which cannot restart the module to try a value.
 */
export function readThrottleMultiplier(raw: string | undefined): number {
  const parsed = Number(raw ?? '');
  if (raw === undefined || raw.trim() === '' || !Number.isFinite(parsed)) {
    return 1;
  }
  return Math.max(1, parsed);
}

const MULTIPLIER = readThrottleMultiplier(
  process.env[THROTTLE_MULTIPLIER_VARIABLE]
);

/**
 * One limit, scaled by {@link THROTTLE_MULTIPLIER_VARIABLE}.
 *
 * The window is left alone and only the count moves, so a route that reports its
 * own wait from the window keeps reporting the same wait. The result is rounded
 * and floored at 1, because a fractional limit is not a limit and a limit of 0
 * refuses everything.
 */
export function scaleThrottleLimit(limit: number): number {
  return Math.max(1, Math.round(limit * MULTIPLIER));
}

/** One override of the single bucket, with the count already scaled. */
function bucket(ttl: number, limit: number): ThrottleLimit {
  return { [DEFAULT_BUCKET]: { ttl, limit: scaleThrottleLimit(limit) } };
}

export function createThrottlerOptions(): ThrottlerModuleOptions {
  return {
    throttlers: [
      { name: DEFAULT_BUCKET, ttl: minutes(1), limit: scaleThrottleLimit(120) },
    ],
  };
}

/**
 * Per route overrides of the single bucket. Join code redemption is limited per
 * client to frustrate enumeration, which pairs with the high entropy join codes
 * designed in 0006.
 */
export const THROTTLE_LIMITS = {
  /** Login attempts. */
  login: bucket(minutes(1), 5),
  /** Account registration. */
  registration: bucket(minutes(1), 3),
  /** Anonymous zone create / join. */
  anonymousZone: bucket(minutes(1), 10),
  /**
   * Email verification resend (plan 0021, section 4.2). One at a time, so the
   * countdown the client renders means something, and so the whole of the
   * enforcement is this bucket rather than a second limiter in the domain.
   */
  verifyResend: bucket(minutes(1), 1),
  /**
   * Consuming a verification link (plan 0021, section 4.3). Brute forcing a 256
   * bit single use token is not a threat worth designing around, so this exists
   * only to make hammering pointless. Ten a minute covers every honest pattern,
   * a mail client that prefetches links included; the resend bucket used to sit
   * here and could refuse a link that would have worked.
   */
  verifyConsume: bucket(minutes(1), 10),
  /**
   * Asking for a password reset link (plan 0022, section 2.2). One a minute, the
   * same shape as the resend and for the same reason: the whole of the
   * enforcement is this bucket, so `retryAfterSeconds` can be read from it rather
   * than restated. It keys on the caller's IP, which is what makes it a limit on
   * hammering the endpoint rather than a limit on filling one person's inbox; a
   * per address limit is the answer to that, and section 9 leaves it unbuilt.
   */
  passwordReset: bucket(minutes(1), 1),
  /**
   * The public lookups keyed on a secret: the join code preview and the
   * invite link preview (enumeration protection). Named `joinCode` until
   * backend plan 0288 put the link preview on it.
   */
  inviteLink: bucket(seconds(30), 5),
  /**
   * The public platform totals (plan 0017, section 8.2). Tighter than the
   * default because an unauthenticated endpoint is the cheapest thing to hammer,
   * and loose enough that a real visitor never meets it: the gateway serves this
   * from a 60 second cache, so a client polling faster than this gains nothing.
   */
  publicStats: bucket(minutes(1), 30),
  /**
   * Renaming, global or per zone (plan 0018, section 6). Usernames are public,
   * non unique and freely changeable, so rapid renaming is a plausible
   * harassment pattern: take a target's name, act under it, change back. Five an
   * hour leaves ordinary editing untouched and makes that loop impractical.
   */
  usernameChange: bucket(hours(1), 5),
  /**
   * Marking the setup finished or the tour seen (plan 0145, section 3).
   *
   * Modest rather than tight. This is **two writes in an account's life**, and
   * the client fires and forgets them, so a limit exists only to stop a loop
   * hammering the route. Ten a minute is far more than the flow can spend and
   * leaves room for the retry of a write whose answer was lost.
   */
  appState: bucket(minutes(1), 10),
  /**
   * Asking for another generated name (plan 0145, section 4).
   *
   * Tight, because the button is the cheapest thing on the screen to press: it
   * costs a round trip, a bored thumb can hold it down, and the honest use is a
   * person reading three or four names before keeping one. Twenty a minute is
   * one press every three seconds for a whole minute.
   *
   * Not `usernameChange`, which is five an hour: that bucket exists because a
   * rename is public and abusable, and this writes nothing at all.
   */
  usernameSuggestion: bucket(minutes(1), 20),
  /**
   * Accepting the Terms from the prompt (plan 0231, section 4.4). One write per
   * version in an account's life, and idempotent, so ten a minute only stops a
   * loop and leaves room for the retry of a lost answer.
   */
  termsAccept: bucket(minutes(1), 10),
  /**
   * Uploading a voice comment (plan 0045, section 6).
   *
   * Stricter than the default bucket because an upload is orders of magnitude
   * more expensive than a sentence: it is up to two megabytes on the wire, a
   * write of those bytes to the database, and a provider round trip behind it.
   * The default bucket's 120 a minute was sized for sentences and would be a
   * quarter of a gigabyte a minute here.
   *
   * Ten a minute leaves a real conversation untouched. Somebody leaving ten voice
   * messages on one shopping list inside a minute is not a use this product has,
   * and the eleventh is refused with a wait rather than lost.
   */
  voiceComment: bucket(minutes(1), 10),
  /**
   * Turning a device's point into a postal code (`apps/velista/plans/0058`,
   * section 3).
   *
   * Backend plan 0060 section 7 refused a public lookup over the centroid table
   * on the grounds that it would be a geocoding service nobody asked for.
   * Requiring a token is most of that refusal; this bucket is the rest, because
   * an authenticated caller at the default 120 a minute could walk the table
   * anyway.
   *
   * Ten a minute is far more than the gesture needs. It is one press behind a
   * browser permission prompt, and a person who presses it twice has already
   * been told twice where they are.
   */
  postalCodeLookup: bucket(minutes(1), 10),
};

/** One per route override, as {@link THROTTLE_LIMITS} publishes them. */
export type ThrottleLimit = Record<
  typeof DEFAULT_BUCKET,
  { ttl: number; limit: number }
>;

/**
 * The wait a client owes after spending a bucket, in whole seconds (plan 0021,
 * section 4.2).
 *
 * A route that returns the wait in its own success body reads it from here
 * rather than restating the number, so the bucket and the response cannot drift
 * apart when the limit is retuned. The 429 path does not use this: a refusal
 * carries what is actually left on the bucket, which is smaller.
 */
export function throttleWaitSeconds(limit: ThrottleLimit): number {
  return Math.ceil(limit[DEFAULT_BUCKET].ttl / 1000);
}

import {
  BASKET_ACCESS_ENDED_FALLBACK,
  ERROR_CODE_FALLBACK,
  ERROR_CODES,
  type BasketAccessEnded,
  type ErrorCode,
  type FailureKind,
  type ProblemDetails,
} from '@portfolio/velista/models';
import { TimeoutError } from 'rxjs';

/**
 * The only two failures that leave `data-access`.
 *
 * No component ever sees an `HttpErrorResponse`. A container switches on `code`,
 * never on a status number scattered through the app (plan 0004, section 4.4).
 */

/** A failure the server described. */
export class GatewayError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly correlationId: string;
  /** Untranslated developer text. Goes in the support blob, never on screen. */
  readonly detail?: string;
  /** The server's localized but generic message. A fallback for copy, not the copy. */
  readonly serverMessage?: string;
  /** Field keys for a `validation_failed`. Used for its keys, not its strings. */
  readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
  /**
   * The wait the server asked for on a `rate_limited`, in seconds, when it named one.
   *
   * Undefined means it did not, which is not the same as zero and must never be
   * rendered as a countdown from an invented number (plan 0009, rule C3).
   */
  readonly retryAfterSeconds?: number;
  /**
   * The server's machine readable facts about this failure, when the code publishes
   * any (backend plan 0112, section 2). Unvalidated past being a record: the reader of
   * a given code maps the keys it needs.
   */
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(init: {
    code: ErrorCode;
    status: number;
    correlationId: string;
    detail?: string;
    serverMessage?: string;
    fieldErrors?: Readonly<Record<string, readonly string[]>>;
    retryAfterSeconds?: number;
    details?: Readonly<Record<string, unknown>>;
  }) {
    // The message is for a stack trace and a log, not for a user. Every user-facing
    // string is chosen by the page from `code`.
    super(`${init.code} (${init.status}) ref ${init.correlationId}`);
    this.name = 'GatewayError';
    this.code = init.code;
    this.status = init.status;
    this.correlationId = init.correlationId;
    this.detail = init.detail;
    this.serverMessage = init.serverMessage;
    this.fieldErrors = init.fieldErrors;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.details = init.details;
  }
}

/**
 * Why a request produced no answer (velista `0213`, section 2.3).
 *
 * `no-response` is a request that went out, or tried to, and heard nothing back.
 * `session-unproven` is a request that was never sent, because a session is held and
 * no fresh token could be had for it. For a support report and for specs: no page
 * reads it.
 */
export type NetworkFailureReason = 'no-response' | 'session-unproven';

/**
 * A request that produced no response at all.
 *
 * Distinct from a `GatewayError` with a 5xx, which means the server is there and
 * answering. This one is what trips the blocking connection screen, and it is the
 * case where the client minted correlation id is the **only** id that exists, because
 * there is no body to read one from (plan 0004, section 4.6).
 *
 * It is also how a request that was never sent fails (velista `0213`): a session is
 * held and could not be proven, and a request that starts with a session held never
 * leaves the device without a credential.
 */
export class NetworkError extends Error {
  readonly correlationId: string;
  readonly operation: string;
  /**
   * Whether the server cannot have applied this request (velista `0159`, `0213`).
   * True when the browser reported itself offline at the moment the request was
   * handed on, when the request was never dispatched because its session could not
   * be proven, and for `refuseUnprovenSession`. False whenever the request may have
   * gone out, which is the safe answer: only a write known never to have left may be
   * sent again.
   */
  readonly neverApplied: boolean;
  readonly reason: NetworkFailureReason;

  constructor(
    correlationId: string,
    operation: string,
    neverApplied = false,
    reason: NetworkFailureReason = 'no-response'
  ) {
    super(`network failure during ${operation} ref ${correlationId}`);
    this.name = 'NetworkError';
    this.correlationId = correlationId;
    this.operation = operation;
    this.neverApplied = neverApplied;
    this.reason = reason;
  }
}

/**
 * Whether a failure carried an HTTP response at all.
 *
 * Angular reports a request that never reached a server as status 0, and that one
 * number is the whole difference between "the server said no" and "nothing was said".
 * `ConnectionRecovery` turns on it, because any answer, a 503 included, proves the
 * network works.
 *
 * **`TokenStore` used to turn on it too, and must not** (plan 0067, section 2).
 * "Anything the server answered" is the right test for whether the network is up and
 * the wrong test for whether a credential was refused: a 500 from a gateway that never
 * reached auth, and a 503 from the proxy while auth restarts, are answers that say
 * nothing at all about the token. That question is {@link isCredentialRejection}.
 */
export function hasResponse(error: unknown): boolean {
  return statusOf(error) !== null;
}

/**
 * The statuses that are a statement about the credential the request carried.
 *
 * 401 is auth refusing the refresh token. 403 is the same refusal one shade further
 * on, and is included because the two are decided by the same guard and neither can
 * be retried into a different answer.
 *
 * **Everything else is excluded, and 5xx above all** (plan 0067, section 2). The
 * refresh route is `this.nats.send` behind the gateway, so an auth service that is
 * down, restarting, or unreachable over the broker produces a 500 `internal` from
 * `GlobalExceptionFilter`, and a gateway pod that is down produces Envoy's own 503.
 * Both are the ordinary shape of a deploy. Reading either as "your refresh token was
 * rejected" deletes the session of every user whose app happened to resume inside that
 * window, and for a temporary user the session is the account.
 */
const REJECTION_STATUSES: readonly number[] = [401, 403];

/**
 * Whether the server refused the credential, as opposed to failing to answer for it.
 *
 * This is the only thing that may delete a session. See {@link hasResponse} for why
 * the two questions are separate, and `TokenStore` for what turns on the answer.
 */
export function isCredentialRejection(error: unknown): boolean {
  const status = statusOf(error);
  return status !== null && REJECTION_STATUSES.includes(status);
}

/**
 * Which of the two endings a refusal about a basket describes (velista `0094`,
 * section 2).
 *
 * `participant_expired` is a visit that ran out (backend `0140`, section 8) and
 * `not_a_participant` is somebody taken off the basket. Anything else is
 * `UNKNOWN`, which is the honest answer for a 401 whose body could not be read
 * at all: `toGatewayError` turns that into a plain `unauthorized`, and reading
 * it as either named reason would be inventing one.
 *
 * Shared by `BasketStore` and `BasketSocket` because both learn the same fact
 * from the same shape of failure, one on a request and the other on a token
 * refresh, and two copies of this mapping would be two ways to answer it.
 */
export function endedReasonOf(error: unknown): BasketAccessEnded {
  if (!(error instanceof GatewayError)) {
    return BASKET_ACCESS_ENDED_FALLBACK;
  }

  switch (error.code) {
    case 'participant_expired':
      return 'EXPIRED';
    case 'not_a_participant':
      return 'REMOVED';
    default:
      return BASKET_ACCESS_ENDED_FALLBACK;
  }
}

/**
 * The statuses below 500 that say "not now" rather than "no": a timeout, a request sent
 * too early, and the rate limit.
 */
const RETRY_LATER_STATUSES: readonly number[] = [408, 425, 429];

/**
 * Whether the same request can pass later (plan 0228, section 1).
 *
 * The one place in velista that decides it. It reads `status` and never the code this
 * build guessed from it: an unknown 422 reads `internal` as a code and is still a
 * refusal. The two named exceptions are answers a wait of seconds does not change: the
 * assistant's daily allowance, which is a 429, and a route the deployment has not
 * configured, which is a 501.
 *
 * Anything that is neither an answer of the server nor a lost connection (a mapper that
 * could not read an answer, a bug) is refused: sending it again does not help.
 */
export function failureOf(error: unknown): FailureKind {
  if (error instanceof NetworkError || error instanceof TimeoutError) {
    return 'retry';
  }
  if (!(error instanceof GatewayError)) {
    return 'refused';
  }
  if (error.code === 'assistant_allowance_reached' || error.status === 501) {
    return 'refused';
  }
  if (error.status >= 400 && error.status < 500) {
    return RETRY_LATER_STATUSES.includes(error.status) ? 'retry' : 'refused';
  }
  return 'retry';
}

/** The HTTP status a failure carried, or null when it carried none. */
function statusOf(error: unknown): number | null {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('status' in error) ||
    typeof (error as { status: unknown }).status !== 'number'
  ) {
    return null;
  }

  const status = (error as { status: number }).status;
  return status === 0 ? null : status;
}

/**
 * Maps whatever came back into a `GatewayError`.
 *
 * Rule D4 applies to the error path too, and an error body is the response **most**
 * likely to arrive malformed: a proxy, a gateway timeout page, or an unhandled
 * exception all produce a non-JSON body with an HTTP status. Nothing here reads a
 * property off an unvalidated object.
 */
export function toGatewayError(
  body: unknown,
  status: number,
  fallbackCorrelationId: string
): GatewayError {
  const problem = asProblemDetails(body);

  return new GatewayError({
    code: problem?.code ?? codeForStatus(status),
    status,
    correlationId: problem?.correlationId ?? fallbackCorrelationId,
    detail: problem?.detail,
    serverMessage: problem?.message,
    fieldErrors: problem?.errors,
    retryAfterSeconds: problem?.retryAfterSeconds,
    details: problem?.details,
  });
}

function asProblemDetails(body: unknown): Partial<ProblemDetails> | null {
  if (!isRecord(body)) {
    return null;
  }

  const code = body['code'];
  const correlationId = body['correlationId'];

  return {
    code: isErrorCode(code) ? code : undefined,
    correlationId:
      typeof correlationId === 'string' ? correlationId : undefined,
    detail: typeof body['detail'] === 'string' ? body['detail'] : undefined,
    message: typeof body['message'] === 'string' ? body['message'] : undefined,
    errors: asFieldErrors(body['errors']),
    retryAfterSeconds: asWaitSeconds(body['retryAfterSeconds']),
    details: isRecord(body['details']) ? body['details'] : undefined,
  };
}

/**
 * The server's own wait, or `undefined`.
 *
 * Rule D4 applies with unusual force here: this number is rendered as a clock the user
 * watches count down, so a string, a negative, or a `NaN` has to become "we were not
 * told" rather than something the countdown tries to display.
 */
function asWaitSeconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.ceil(value)
    : undefined;
}

function asFieldErrors(
  value: unknown
): Readonly<Record<string, readonly string[]>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const entries = Object.entries(value).flatMap(([field, messages]) =>
    Array.isArray(messages)
      ? [
          [
            field,
            messages.filter((m): m is string => typeof m === 'string'),
          ] as const,
        ]
      : []
  );

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * When the body carried no usable code, derive one from the status, so a proxy's HTML
 * 502 still becomes something a page can switch on.
 */
function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'validation_failed';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 429:
      return 'rate_limited';
    case 501:
      // A proxy's own 501, or a body this build could not read on a route the
      // deployment does not have configured. Distinct from `internal` because
      // retrying will not help and the copy has to say a different thing.
      return 'not_configured';
    default:
      return ERROR_CODE_FALLBACK;
  }
}

function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === 'string' &&
    (ERROR_CODES as readonly string[]).includes(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

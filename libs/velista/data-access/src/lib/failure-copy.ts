import type { FailureCopy } from '@portfolio/velista/models';
import { failureOf, GatewayError } from './errors';

/** A mapper's own words for one code. They win over every other source. */
export interface OwnFailureWords {
  readonly key: string;
  readonly args?: Readonly<Record<string, unknown>>;
}

/** What a mapper, or a screen without one, says about a failure it has no words for. */
export interface GenericFailureWords {
  /** Says "try again". Drawn only for a failure the same request can pass later. */
  readonly retry: string;
  /** Says the change was not accepted, and never "try again". */
  readonly refused: string;
}

/**
 * The end of every mapper from an error to words (plan 0228, section 2).
 *
 * The words of a refusal come, in this order, from the mapper's own key, from the
 * server's `message`, or from the generic refused key. The server's sentence is in the
 * person's language already and is drawn as text. It is read only off a refusal: for a
 * failure that can pass later, the app's own "try again" is the useful sentence.
 */
export function failureCopy(
  error: unknown,
  own: OwnFailureWords | null,
  generic: GenericFailureWords
): FailureCopy {
  const kind = failureOf(error);

  if (own !== null) {
    return {
      key: own.key,
      ...(own.args === undefined ? {} : { args: own.args }),
      text: null,
      kind,
    };
  }
  if (kind === 'retry') {
    return { key: generic.retry, text: null, kind };
  }

  const said =
    error instanceof GatewayError ? (error.serverMessage ?? '').trim() : '';
  return said === ''
    ? { key: generic.refused, text: null, kind }
    : { key: null, text: said, kind };
}

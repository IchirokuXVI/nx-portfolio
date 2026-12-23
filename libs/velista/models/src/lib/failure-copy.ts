/** Whether the same request can pass later (plan 0228). */
export type FailureKind = 'retry' | 'refused';

/** What a failed write says, and whether sending it again can work (plan 0228). */
export interface FailureCopy {
  /** A translation key, or null when `text` is the server's own sentence. */
  readonly key: string | null;
  readonly args?: Readonly<Record<string, unknown>>;
  /** The server's `message`, already in the person's language. Set only when `key` is null. */
  readonly text: string | null;
  readonly kind: FailureKind;
}

/**
 * The words of a failure, for a place that needs a string: a polite region, a notice
 * under a field. A template draws `lib-failure-message` instead.
 */
export function failureText(
  copy: FailureCopy,
  translate: (key: string, args?: Record<string, unknown>) => string
): string {
  return copy.key === null
    ? (copy.text ?? '')
    : translate(
        copy.key,
        copy.args === undefined ? undefined : { ...copy.args }
      );
}

/**
 * The same failure with this surface's own words for a retry: "Your change to Milk was
 * not saved. Try again." A refusal keeps the words that say why.
 */
export function withRetryWords(
  copy: FailureCopy,
  key: string,
  args?: Readonly<Record<string, unknown>>
): FailureCopy {
  return copy.kind === 'retry'
    ? {
        key,
        ...(args === undefined ? {} : { args }),
        text: null,
        kind: 'retry',
      }
    : copy;
}

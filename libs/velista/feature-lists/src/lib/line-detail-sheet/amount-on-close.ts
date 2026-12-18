import type { Line, LineEditScope } from '@portfolio/velista/models';

/** What the line sheet knows as it closes (velista `0219`, target state 3). */
export interface AmountOnCloseInput {
  /** The line as the store holds it now, or undefined when it is gone. */
  readonly line: Line | undefined;
  /** Which fields this reader may change, or null for none. */
  readonly scope: LineEditScope | null;
  /** A save, a settle or a unit change is out: that write speaks for the sheet. */
  readonly busy: boolean;
  /** The sheet is following the survivor of a merge. */
  readonly leaving: boolean;
  /** The sheet recorded a purchase, which moved the amount on the server. */
  readonly bought: boolean;
  /** The amount the stepper holds. */
  readonly amount: number;
  /**
   * The amount the fields last drew from the line, or null before they drew any.
   * Only an amount that differs from it is the reader's change: the stepper keeps
   * a stale number when somebody else moves the line under a typed name.
   */
  readonly shown: number | null;
  /**
   * Text typed into the amount field and not committed, parsed as a blur parses it:
   * undefined with nothing typed, null for text that does not parse.
   */
  readonly typed: number | null | undefined;
}

/**
 * The amount a closing line sheet writes, or null for no write (velista `0219`).
 *
 * The one place that decides it, so every exit agrees: a tap outside, a swipe, Escape,
 * the back button, and the three buttons that navigate away. Text that does not parse
 * counts as no text, as a blur puts the shown amount back. An amount the reader did
 * not move is never written, even when the line moved under it: that would put back
 * what somebody else just bought.
 */
export function amountOnClose(input: AmountOnCloseInput): number | null {
  const { line } = input;
  if (
    line === undefined ||
    input.shown === null ||
    input.scope !== 'full' ||
    input.busy ||
    input.leaving ||
    input.bought
  ) {
    return null;
  }
  const amount = typeof input.typed === 'number' ? input.typed : input.amount;
  return amount === input.shown || amount === line.quantity ? null : amount;
}

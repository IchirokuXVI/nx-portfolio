import {
  ADD_CHOICE_MAX,
  addAmount,
  LINE_QUANTITY_MAX,
  type AddLineOptions,
  type LineApprovalStatus,
  type LineUnit,
} from '@portfolio/velista/models';
import { GatewayError } from '../errors';

/**
 * Where an add lands, as backend `0300` decides it, for the two memory classes that
 * answer an add (`LineMemory` and `BasketMemory`). One copy, so the list and the
 * shopping list cannot disagree with each other about it. Each class finds its own
 * matches and writes its own line; only the choice between them is here.
 */

/** A line an add could land on, as both memories can state it. */
export interface MemoryAddMatch {
  readonly id: string;
  readonly content: string;
  readonly named: boolean;
  readonly quantity: number;
  readonly unit: LineUnit;
  readonly itemIds: readonly string[];
  readonly productGroupId: string | null;
  readonly categoryId: string | null;
  readonly approvalStatus: LineApprovalStatus;
  /**
   * Whether the caller may change the amount of this line, which is what the
   * quantity route would allow them (core's `canChangeDemand`). Each memory knows its
   * own caller.
   */
  readonly amountIsTheirs: boolean;
  /**
   * The add's amount said in the unit of this line, when the line counts in another
   * one and the amount converts (backend `0299`, section 5.2). Null for a line of the
   * add's own unit and where nothing converts.
   */
  readonly converted: number | null;
}

/** What the add asked for. */
export interface MemoryAdd extends Pick<
  AddLineOptions,
  'askIfAmbiguous' | 'intoLineId' | 'newLine' | 'categoryId'
> {
  readonly content: string;
  /** Absent is one step of {@link unit}. */
  readonly quantity: number | undefined;
  /** Absent is a count. */
  readonly unit: LineUnit | undefined;
  /** No product and no group: a typed name. */
  readonly typed: boolean;
}

/** What the add does. The caller writes it. */
export type MemoryAddLanding =
  | { readonly kind: 'create' }
  | {
      readonly kind: 'raise';
      readonly lineId: string;
      readonly quantity: number;
    }
  | {
      readonly kind: 'met';
      readonly lineId: string;
      /** Every line the answer names, the one it landed on among them. */
      readonly lineIds: readonly string[];
    };

function isPlain(line: MemoryAddMatch): boolean {
  return line.itemIds.length === 0 && line.productGroupId === null;
}

/**
 * Whether a caller who writes the list may change the amount of a line (core's
 * `canChangeDemand`): an approved amount is what the group agreed to, so it takes
 * `DECIDE` or `MANAGE`.
 */
export function mayChangeMemoryAmount(
  decidesOrManages: boolean,
  approvalStatus: LineApprovalStatus
): boolean {
  return decidesOrManages || approvalStatus !== 'APPROVED';
}

/**
 * Pick what `add` does about `matches`, which are in list order. Throws the server's
 * refusals: `validation_failed`, `not_found`, `line_category_taken` and
 * `line_add_needs_choice`.
 */
export function landMemoryAdd(
  matches: readonly MemoryAddMatch[],
  add: MemoryAdd
): MemoryAddLanding {
  if (add.newLine === true && (!add.typed || add.intoLineId !== undefined)) {
    throw refusal('validation_failed', 400);
  }

  const unit = add.unit ?? 'UNIT';
  // Core's `amountOnto`: the question promises it and a choice writes it, so both read
  // it here. An amount nobody stated is one step of the line's unit.
  const amountOnto = (line: MemoryAddMatch) =>
    line.unit === unit
      ? (add.quantity ?? addAmount(unit))
      : ((add.quantity === undefined ? null : line.converted) ??
        addAmount(line.unit));
  const raised = (line: MemoryAddMatch) =>
    Math.min(LINE_QUANTITY_MAX, line.quantity + amountOnto(line));
  // Core's `choiceAddsNothing`: the line is full, the add states 0 in its unit, or the
  // line is wanted and its amount is not the caller's to change. A line at 0 is raised
  // with `WRITE` alone.
  const addsNothing = (line: MemoryAddMatch) =>
    line.quantity >= LINE_QUANTITY_MAX ||
    amountOnto(line) === 0 ||
    (line.quantity > 0 && !line.amountIsTheirs);
  const raise = (line: MemoryAddMatch): MemoryAddLanding => ({
    kind: 'raise',
    lineId: line.id,
    quantity: raised(line),
  });
  const met = (
    line: MemoryAddMatch,
    lines: readonly MemoryAddMatch[] = [line]
  ): MemoryAddLanding => ({
    kind: 'met',
    lineId: line.id,
    lineIds: capped(lines, line).map(({ id }) => id),
  });

  if (add.intoLineId !== undefined) {
    const chosen = matches.find((line) => line.id === add.intoLineId);
    if (chosen === undefined) {
      throw refusal('not_found', 404);
    }
    return addsNothing(chosen) ? met(chosen) : raise(chosen);
  }

  if (add.newLine === true) {
    const holder = matches.find(
      (line) => isPlain(line) && line.categoryId === (add.categoryId ?? null)
    );
    if (holder === undefined) {
      return { kind: 'create' };
    }
    if (add.categoryId !== undefined) {
      throw refusal('line_category_taken', 409, {
        lineId: holder.id,
        categoryId: holder.categoryId,
      });
    }
    return holder.quantity > 0 ? met(holder) : raise(holder);
  }

  const [first] = matches;
  if (first === undefined) {
    return { kind: 'create' };
  }

  if (
    add.askIfAmbiguous === true &&
    (matches.length > 1 || (add.typed && isPlain(first)))
  ) {
    throw refusal('line_add_needs_choice', 409, {
      lines: capped(
        matches,
        matches.find((line) => isPlain(line) && line.categoryId === null)
      ).map((line) => ({
        lineId: line.id,
        content: line.content,
        named: line.named,
        quantity: line.quantity,
        unit: line.unit,
        itemIds: [...line.itemIds],
        categoryId: line.categoryId,
        productGroupId: line.productGroupId,
        approvalStatus: line.approvalStatus,
        outcome: addsNothing(line) ? 'ALREADY_ON_LIST' : 'RAISED',
        resultingQuantity: addsNothing(line) ? line.quantity : raised(line),
      })),
      newLineOffered: add.typed,
    });
  }

  // Two or more lines of a product are never guessed between.
  if (!add.typed && matches.length > 1) {
    return met(first, matches);
  }

  const plain = matches.filter(isPlain);
  const landed =
    (add.categoryId != null
      ? plain.find((line) => line.categoryId === add.categoryId)
      : undefined) ??
    plain.find((line) => line.categoryId === null) ??
    plain[0] ??
    first;
  return landed.quantity > 0 ? met(landed, matches) : raise(landed);
}

/**
 * The first {@link ADD_CHOICE_MAX} of the lines, with `kept` in the last place when it
 * stands below them.
 */
function capped(
  lines: readonly MemoryAddMatch[],
  kept: MemoryAddMatch | undefined
): readonly MemoryAddMatch[] {
  const shown = lines.slice(0, ADD_CHOICE_MAX);
  if (kept !== undefined && !shown.includes(kept)) {
    shown.splice(-1, 1, kept);
  }
  return shown;
}

function refusal(
  code: GatewayError['code'],
  status: number,
  details?: Record<string, unknown>
): GatewayError {
  return new GatewayError({
    code,
    status,
    correlationId: `memory-${Math.random().toString(36).slice(2, 10)}`,
    detail: 'produced in memory, no request was sent',
    ...(details === undefined ? {} : { details }),
  });
}

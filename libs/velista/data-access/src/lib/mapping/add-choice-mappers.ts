import {
  ADD_CHOICE_MAX,
  addAmount,
  LINE_APPROVAL_STATUS_FALLBACK,
  LINE_APPROVAL_STATUSES,
  LINE_QUANTITY_MAX,
  LINE_UNIT_FALLBACK,
  LINE_UNITS,
  type AddChoice,
  type AddChoiceLine,
  type AddChoiceOutcome,
  type AddChoiceProblem,
  type AddOutcome,
  type AddUnitRefusal,
  type LineUnit,
} from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import {
  isRecord,
  mapArray,
  nullableStr,
  oneOf,
  oneOfOrNull,
  str,
} from './primitives';

/**
 * The question a `line_add_needs_choice` refusal asks, or null for any other failure
 * (velista `0170`, target 7; backend `0228`, section 3).
 *
 * Mapped from `unknown` (rule D4). An entry this build cannot read is dropped, and a
 * refusal left with no line it can draw is not a question: it falls through to the
 * generic sentence like any other failure. Held to the server's cap of ten, so a
 * newer server that sent more cannot grow the popover past what it was drawn for.
 */
export function toAddChoice(error: unknown): AddChoice | null {
  if (
    !(error instanceof GatewayError) ||
    error.code !== 'line_add_needs_choice'
  ) {
    return null;
  }

  const lines = mapArray(error.details?.['lines'], toAddChoiceLine).slice(
    0,
    ADD_CHOICE_MAX
  );
  return lines.length === 0
    ? null
    : {
        lines,
        // Only an explicit false takes the row away: a server before backend `0298`
        // says nothing, and there a new line was always an answer to typed words.
        newLineOffered: error.details?.['newLineOffered'] !== false,
      };
}

/**
 * Why a new line asked for in a category was not made, as the category step says it
 * (velista `0230`, targets 12 and 16).
 *
 * `noCatalog` is a 503 or a 400: a catalog that fails after the tree was read, or an
 * older gateway that knows no category on an add, during a rollback. `failed` is any
 * other failure, one with no answer included. "No category" needs no catalog, so a
 * refusal of it is never `noCatalog`. Asked only about an add that states a category or
 * null.
 */
export function toAddChoiceProblem(
  error: unknown,
  categoryId: string | null
): AddChoiceProblem {
  if (!(error instanceof GatewayError)) {
    return 'failed';
  }
  if (error.code === 'line_category_taken') {
    return 'taken';
  }
  return categoryId !== null && (error.status === 503 || error.status === 400)
    ? 'noCatalog'
    : 'failed';
}

/**
 * One step of its unit more, when the server did not say what a raise comes to:
 * held to the ceiling of every line (`LINE_QUANTITY_MAX`, 99 999), and never
 * under what the line already holds, so an amount the server keeps above the
 * ceiling is drawn as it is.
 */
function raisedBy(quantity: number, unit: LineUnit): number {
  return Math.min(
    Math.max(LINE_QUANTITY_MAX, quantity),
    quantity + addAmount(unit)
  );
}

/** One entry of `details.lines`, or null when it cannot be drawn. */
export function toAddChoiceLine(raw: unknown): AddChoiceLine | null {
  if (!isRecord(raw)) {
    return null;
  }

  const lineId = str(raw['lineId']);
  const content = str(raw['content']);
  const quantity = raw['quantity'];
  if (
    lineId === null ||
    lineId === '' ||
    content === null ||
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity)
  ) {
    return null;
  }

  // Backend `0246`: a line of another unit is named alone. Absent is a count.
  const unit = oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK);
  // What choosing it does, as the server says it (backend `0300`, D9): a wanted line
  // is raised, and one already on the list is at the cap. A server of before the
  // ruling of 2026-11-16 names no outcome, and there a line that holds an amount is
  // only shown, and a line at zero is raised.
  const outcome =
    toAddChoiceOutcome(raw['outcome']) ??
    (quantity > 0 ? 'alreadyOnList' : 'raised');
  const resulting = raw['resultingQuantity'];
  const resultingQuantity =
    outcome === 'alreadyOnList'
      ? quantity
      : typeof resulting === 'number' && Number.isFinite(resulting)
        ? resulting
        : raisedBy(quantity, unit);

  return {
    lineId,
    content,
    // A line the server did not say is unnamed draws its own words, which is the
    // reading that never shows a product's name over somebody's typing.
    named: raw['named'] !== false,
    quantity,
    unit,
    outcome,
    resultingQuantity,
    itemIds: mapArray(raw['itemIds'], str),
    productGroupId: nullableStr(raw['productGroupId']),
    categoryId: str(raw['categoryId']),
    approvalStatus: oneOf(
      raw['approvalStatus'],
      LINE_APPROVAL_STATUSES,
      LINE_APPROVAL_STATUS_FALLBACK
    ),
  };
}

/** The `outcome` of one line of the question, or null for one this build does not know. */
function toAddChoiceOutcome(raw: unknown): AddChoiceOutcome | null {
  switch (raw) {
    case 'RAISED':
      return 'raised';
    case 'ALREADY_ON_LIST':
      return 'alreadyOnList';
    default:
      return null;
  }
}

/**
 * The refusal of a product add that met a line of another unit, or null for any
 * other failure (velista `0185`, section 4; backend `0260`, section 3).
 *
 * Mapped from `details.line` (rule D4). A refusal whose bag is missing or unreadable
 * is still that refusal: it names no line, `name` falls back to `addedName`, the
 * product the person added, and the unit is unknown, which draws the sentence that
 * names no unit. Only a product add reaches this; a merge's `line_unit_differs`
 * carries no bag and keeps the rename sentence, because its caller never asks here.
 */
export function toAddUnitRefusal(
  error: unknown,
  addedName: string
): AddUnitRefusal | null {
  if (!(error instanceof GatewayError) || error.code !== 'line_unit_differs') {
    return null;
  }

  const line = error.details?.['line'];
  if (!isRecord(line)) {
    return { lineId: null, name: addedName, unit: null };
  }

  const lineId = str(line['lineId']);
  const content = str(line['content'])?.trim() ?? '';
  return {
    lineId: lineId === null || lineId === '' ? null : lineId,
    name: content === '' ? addedName : content,
    unit: oneOfOrNull(line['unit'], LINE_UNITS),
  };
}

/** The line a `line_unit_differs` refusal of an add names, as `details.line` carries it. */
export interface RefusedLine {
  readonly lineId: string;
  readonly content: string;
  readonly unit: LineUnit;
  readonly quantity: number;
}

/**
 * The line a product add's `line_unit_differs` refusal met (backend `0260`,
 * section 3), or null for any other failure and for a bag that does not name all
 * four fields in a shape this build reads (rule D4). Only a line known in full is
 * returned, because its caller holds it as a saved line of the list.
 */
export function toRefusedLine(error: unknown): RefusedLine | null {
  if (!(error instanceof GatewayError) || error.code !== 'line_unit_differs') {
    return null;
  }
  const line = error.details?.['line'];
  if (!isRecord(line)) {
    return null;
  }
  const lineId = str(line['lineId']);
  const content = str(line['content']);
  const unit = oneOfOrNull(line['unit'], LINE_UNITS);
  const quantity = line['quantity'];
  if (
    lineId === null ||
    lineId === '' ||
    content === null ||
    unit === null ||
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    quantity < 0
  ) {
    return null;
  }
  return { lineId, content, unit, quantity };
}

/**
 * The `outcome` of an add's answer, or the `addOutcome` of the basket's (backend
 * `0260`, R1), in velista's own words. Null for an answer that names none or one
 * this build does not know: a gateway of before backend `0260`, whose caller then
 * reads `merged` as it always did.
 */
export function toAddOutcome(raw: unknown): AddOutcome | null {
  switch (raw) {
    case 'CREATED':
      return 'created';
    case 'RAISED':
      return 'raised';
    case 'ALREADY_ON_LIST':
      return 'alreadyOnList';
    default:
      return null;
  }
}

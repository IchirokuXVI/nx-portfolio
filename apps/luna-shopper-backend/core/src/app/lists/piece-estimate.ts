import {
  LINE_QUANTITY_MAX,
  PIECE_ESTIMATE_UNITS,
  type LineUnit,
  type PieceEstimate,
} from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';

/** The two columns of an estimate (plan 0299), as an entity or a raw row has them. */
export interface PieceEstimateColumns {
  pieceEstimate?: number | null;
  pieceEstimateUnit?: LineUnit | null;
}

/** The estimate two columns hold, as the wire says it, or null. */
export function pieceEstimateOf(
  columns: PieceEstimateColumns
): PieceEstimate | null {
  const { pieceEstimate: amount, pieceEstimateUnit: unit } = columns;
  return amount == null || (unit !== 'GRAM' && unit !== 'MILLILITER')
    ? null
    : { amount, unit };
}

/**
 * An estimate an edit names: null clears it, and undefined leaves it alone
 * (plan 0299, section 3.2). Checked here because the gateway is one caller of
 * core and not a wall.
 */
export function validatePieceEstimate(
  estimate: PieceEstimate | null | undefined
): PieceEstimate | null | undefined {
  if (estimate === undefined || estimate === null) {
    return estimate;
  }
  const { amount, unit } = estimate;
  if (
    !Number.isInteger(amount) ||
    amount < 1 ||
    amount > LINE_QUANTITY_MAX ||
    !PIECE_ESTIMATE_UNITS.includes(unit)
  ) {
    throw new ValidationException(
      `pieceEstimate must be a whole number of grams or millilitres from 1 to ${LINE_QUANTITY_MAX}`,
      { messageArgs: { field: 'pieceEstimate' } }
    );
  }
  return { amount, unit };
}

/** Write the estimate an edit names onto the line object. It saves nothing. */
export function applyPieceEstimate(
  line: PieceEstimateColumns,
  estimate: PieceEstimate | null | undefined
): void {
  const next = validatePieceEstimate(estimate);
  if (next !== undefined) {
    line.pieceEstimate = next?.amount ?? null;
    line.pieceEstimateUnit = next?.unit ?? null;
  }
}

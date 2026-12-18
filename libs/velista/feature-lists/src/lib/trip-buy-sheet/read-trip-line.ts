import {
  GatewayError,
  type TripServiceI,
} from '@portfolio/velista/data-access';
import type { TripKind } from '@portfolio/velista/models';
import type { TripLineRead } from './select-trip-buy';

/** The rows asked for when the read of one line is refused: one page, the largest. */
export const TRIP_ROWS_PROBE_LIMIT = 100;

/**
 * Read one line of one trip for its sheet (velista `0222`, target 3).
 *
 * A 404 from the read is two things this client cannot tell apart by itself: a trip
 * or a line that is gone, or a server one release older that has no such route
 * (decision 3 of the build). The rows read of the trip, which every server since
 * velista `0088` answers, tells them apart:
 *
 * - The rows read refuses the trip too, or reads it whole without the line: gone.
 * - Anything else, and a rows read that fails for another reason: the read failed,
 *   which draws "Reintentar" and leaves the button working. Never "gone" on a guess.
 *
 * Never throws.
 */
export async function readTripLine(
  service: TripServiceI,
  listId: string,
  kind: TripKind,
  tripId: string,
  lineId: string
): Promise<TripLineRead> {
  try {
    const line = await service.getTripLine(listId, kind, tripId, lineId);
    return line === null ? { state: 'failed' } : { state: 'loaded', line };
  } catch (error) {
    if (!isNotFound(error)) {
      return { state: 'failed' };
    }
  }

  try {
    const page = await service.listTripRows(listId, kind, tripId, {
      limit: TRIP_ROWS_PROBE_LIMIT,
    });
    const lineThere = page.items.some((row) => row.lineId === lineId);
    return !lineThere && page.nextCursor === null
      ? { state: 'gone' }
      : { state: 'failed' };
  } catch (error) {
    return isNotFound(error) ? { state: 'gone' } : { state: 'failed' };
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof GatewayError && error.code === 'not_found';
}

import { inject } from '@angular/core';
import { serviceToken } from '@portfolio/shared/data-access';
import type {
  Page,
  TripKind,
  TripLine,
  TripPage,
  TripRow,
} from '@portfolio/velista/models';
import { TripApi } from './trip-api';

/**
 * The shopping trips of one zone list (backend `0122`).
 *
 * Three reads and no writes. A trip changes because a basket or a purchase changed, and
 * the page hears that as a signal to read again (velista `0088`, section 8).
 */
export interface TripServiceI {
  /**
   * One page of trip heads (`GET /v1/lists/:id/trips`), newest first.
   *
   * The live trips ride on the first page only. A page read with a cursor answers
   * `live: []`.
   */
  listTrips(
    listId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<TripPage>;

  /**
   * One page of one trip's rows (`GET /v1/lists/:id/trips/:kind/:tripId/rows`), in the
   * list's order.
   *
   * A trip that no longer exists answers `not_found`, with a cursor or without one. A
   * session's id can disappear when a purchase is undone.
   */
  listTripRows(
    listId: string,
    kind: TripKind,
    tripId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<TripRow>>;

  /**
   * Everything one trip did to one line
   * (`GET /v1/lists/:id/trips/:kind/:tripId/lines/:lineId`, backend `0295`): its
   * buys, newest first, and the changes that led to the amount asked for.
   *
   * `not_found` for a trip, a line or a pair the rows read would not show. A server
   * from before that plan answers the same for the route itself, which the caller
   * tells apart with {@link listTripRows}. A body this build cannot read answers
   * null.
   */
  getTripLine(
    listId: string,
    kind: TripKind,
    tripId: string,
    lineId: string
  ): Promise<TripLine | null>;
}

/** Inject this, typed as the interface. The default is the real gateway. */
export const TRIP_SERVICE = serviceToken<TripServiceI>('TRIP_SERVICE', () =>
  inject(TripApi)
);

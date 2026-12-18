import { Injectable } from '@angular/core';
import {
  tripKey,
  type Page,
  type Trip,
  type TripKind,
  type TripLine,
  type TripPage,
  type TripRow,
} from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import type { TripServiceI } from './trip-service';

/** One list's trips as the fake holds them. */
interface HeldTrip {
  readonly trip: Trip;
  readonly rows: TripRow[];
  /** The whole story of a line, by line id, where one was seeded. */
  readonly lines: Map<string, TripLine>;
}

/**
 * Trips, in memory. Asked for by name, never a default (rule D5): specs seed it, and
 * `trip-service.shared-spec.ts` holds it and the API class to one contract.
 *
 * A line of a trip with rows but no seeded story answers its row with no buys and no
 * changes, which is what a server says about a line nobody touched on the trip.
 */
@Injectable()
export class TripMemory implements TripServiceI {
  private readonly _lists = new Map<string, HeldTrip[]>();

  /** Put a trip on a list, with its rows in list order. */
  seedTrip(listId: string, trip: Trip, rows: readonly TripRow[] = []): void {
    const held = this._lists.get(listId) ?? [];
    const kept = held.filter((one) => tripKey(one.trip) !== tripKey(trip));
    kept.push({ trip, rows: [...rows], lines: new Map() });
    this._lists.set(listId, kept);
  }

  /**
   * Put the whole story of one line on a trip that was seeded, with its row in place
   * of the trip's row for that line.
   */
  seedTripLine(listId: string, line: TripLine): void {
    const held = this._find(listId, line.kind, line.tripId);
    if (held === null) {
      throw new Error(`no trip ${line.kind} ${line.tripId} on ${listId}`);
    }
    const at = held.rows.findIndex((row) => row.lineId === line.row.lineId);
    if (at === -1) {
      held.rows.push(line.row);
    } else {
      held.rows[at] = line.row;
    }
    held.lines.set(line.row.lineId, line);
  }

  /** A session's id gone, as an undone purchase leaves it. */
  removeTrip(listId: string, kind: TripKind, tripId: string): void {
    const held = this._lists.get(listId) ?? [];
    this._lists.set(
      listId,
      held.filter((one) => tripKey(one.trip) !== `${kind}:${tripId}`)
    );
  }

  async listTrips(
    listId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<TripPage> {
    const trips = (this._lists.get(listId) ?? [])
      .map((one) => one.trip)
      .sort(
        (a, b) =>
          b.startedAt.getTime() - a.startedAt.getTime() ||
          (a.id < b.id ? 1 : -1)
      );
    const past = trips.filter((trip) => !trip.live);
    const { items, nextCursor } = paged(past, options);
    return {
      live: options?.cursor === undefined ? trips.filter((t) => t.live) : [],
      items,
      nextCursor,
    };
  }

  async listTripRows(
    listId: string,
    kind: TripKind,
    tripId: string,
    options?: { cursor?: string; limit?: number }
  ): Promise<Page<TripRow>> {
    const held = this._find(listId, kind, tripId);
    if (held === null) {
      throw notFound();
    }
    return paged(held.rows, options);
  }

  async getTripLine(
    listId: string,
    kind: TripKind,
    tripId: string,
    lineId: string
  ): Promise<TripLine | null> {
    const held = this._find(listId, kind, tripId);
    const row = held?.rows.find((one) => one.lineId === lineId);
    if (held === null || row === undefined) {
      throw notFound();
    }
    return (
      held.lines.get(lineId) ?? {
        tripId: held.trip.id,
        kind: held.trip.kind,
        startedAt: held.trip.startedAt,
        live: held.trip.live,
        row,
        unit: 'UNIT',
        buys: [],
        askChanges: [],
        askChangesTruncated: false,
      }
    );
  }

  private _find(
    listId: string,
    kind: TripKind,
    tripId: string
  ): HeldTrip | null {
    return (
      (this._lists.get(listId) ?? []).find(
        (one) => one.trip.kind === kind && one.trip.id === tripId
      ) ?? null
    );
  }
}

/** A page of `items` from the cursor, which is the index of its first item. */
function paged<T>(
  items: readonly T[],
  options?: { cursor?: string; limit?: number }
): Page<T> {
  const from = Number(options?.cursor ?? 0) || 0;
  const limit = Math.min(100, Math.max(1, options?.limit ?? 20));
  const page = items.slice(from, from + limit);
  return {
    items: page,
    nextCursor: from + limit < items.length ? String(from + limit) : null,
  };
}

/** A failure shaped like the one the interceptor builds. */
function notFound(): GatewayError {
  return new GatewayError({
    code: 'not_found',
    status: 404,
    correlationId: `memory-${Math.random().toString(36).slice(2, 10)}`,
    detail: 'produced by TripMemory, no request was sent',
  });
}

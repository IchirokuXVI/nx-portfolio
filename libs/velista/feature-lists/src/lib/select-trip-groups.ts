import {
  calendarDayKey,
  TRIP_ROWS_PAGE_SIZE,
  tripDateFormatter,
  type Line,
  type LineRowVm,
  type TripGroup,
  type TripGroupVm,
  type TripRowMark,
  type TripRowVm,
} from '@portfolio/velista/models';

/** Everything `selectTripGroups` needs beside the composed groups. */
export interface TripGroupsInput {
  readonly groups: readonly TripGroup<LineRowVm>[];
  /** The line behind a row, for its claim. */
  readonly lineOf: (lineId: string) => Line | null;
  /** A user id's name in this zone, or null. */
  readonly nameOf: (userId: string) => string | null;
  readonly locale: string;
  /** Now, for whether a trip's date needs its year. */
  readonly now: Date;
}

/**
 * The trip groups as `lib-trip-group` draws them (velista `0088`, sections 4 and 5).
 *
 * Pure, so every rule about a label, a count and a row is tested without a page.
 */
export function selectTripGroups(
  input: TripGroupsInput
): readonly TripGroupVm[] {
  const format = tripDateFormatter(input.locale);

  // A session is told apart from another group on its calendar day by its time of day,
  // and only then (velista `0095`, section 4).
  const perDay = new Map<string, number>();
  for (const { trip } of input.groups) {
    const day = calendarDayKey(trip.startedAt);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }

  return input.groups.map(({ key, trip, open, rows }) => {
    const live = trip.live;
    const countArgs: Readonly<Record<string, number>> =
      trip.kind === 'BASKET'
        ? { bought: trip.boughtLineCount, total: trip.lineCount }
        : { count: trip.lineCount };

    return {
      key,
      kind: trip.kind,
      tripId: trip.id,
      live,
      name: trip.kind === 'BASKET' ? trip.name : null,
      date:
        trip.kind === 'SESSION' &&
        (perDay.get(calendarDayKey(trip.startedAt)) ?? 0) > 1
          ? format.dateTime(trip.startedAt, input.now)
          : format.date(trip.startedAt, input.now),
      countKey:
        trip.kind === 'BASKET' ? 'list.trips.bought' : 'list.trips.lines',
      countArgs,
      liveBy: live ? liveOwner(rows, input) : null,
      open,
      rows:
        rows === null
          ? null
          : rows.map(({ row, line }) => {
              const held = input.lineOf(line.id);
              const claimed = live && (held?.claimed ?? false);
              const mark: TripRowMark =
                row.outcome === 'NOT_BOUGHT' && claimed
                  ? 'claimed'
                  : MARKS[row.outcome];

              return {
                lineId: line.id,
                content: line.content,
                left: row.left,
                bought: row.bought,
                asked: row.asked,
                // The line's unit (velista `0182`): a trip row is within one line.
                unit: held?.unit ?? 'UNIT',
                mark,
                claimedBy: mark === 'claimed' ? line.claimedBy : null,
                buyer:
                  trip.kind === 'SESSION' && row.settledByUserId !== null
                    ? input.nameOf(row.settledByUserId)
                    : null,
                quiet: !live,
              } satisfies TripRowVm;
            }),
      skeletonCount: Math.max(1, Math.min(trip.lineCount, TRIP_ROWS_PAGE_SIZE)),
    } satisfies TripGroupVm;
  });
}

const MARKS = {
  BOUGHT: 'bought',
  PARTLY: 'partly',
  NOT_AVAILABLE: 'notAvailable',
  NOT_BOUGHT: 'notBought',
} as const satisfies Record<string, TripRowMark>;

/**
 * Who is buying on a live trip: the owner its claimed lines already name.
 *
 * Null until the rows arrive, and null when the owner left the zone, which the head
 * draws as the nameless form.
 */
function liveOwner(
  rows: TripGroup<LineRowVm>['rows'],
  input: TripGroupsInput
): string | null {
  for (const { line } of rows ?? []) {
    const userId = input.lineOf(line.id)?.claimedByUserId ?? null;
    if (userId !== null) {
      return input.nameOf(userId);
    }
  }
  return null;
}

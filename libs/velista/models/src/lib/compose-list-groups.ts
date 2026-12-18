import { foldForSearch } from './basket-search';
import {
  composeListView,
  pickedListCategory,
  type ListCategoryPick,
  type ListViewContext,
  type ListViewLine,
  type ListViewState,
} from './compose-list-view';
import { tripKey, type Trip, type TripRow } from './trips';

/**
 * The zone list drawn as groups (velista `0088`, sections 2 to 7).
 *
 * To buy first, then the live trips, then the past trips, each one a fold. Pure, like
 * `composeListView`, which it calls for every narrowing and ordering it does, so the
 * search, A to Z and the category mean the same thing inside a trip as in To buy.
 */

/** The facts about a line the groups are decided from. */
export interface GroupLineFacts {
  readonly quantity: number;
  readonly boughtCount: number;
  /** A live basket holds the line with units outstanding. */
  readonly claimed: boolean;
  readonly rejected: boolean;
}

export interface ListGroupsInput<T extends ListViewLine> {
  /** Every line's row, in list order with rejected lines last. */
  readonly lines: readonly T[];
  readonly factsOf: (lineId: string) => GroupLineFacts | null;
  /** Live trips, newest first. */
  readonly live: readonly Trip[];
  /** Ended trips paged in so far, newest first. */
  readonly past: readonly Trip[];
  /** One trip's rows, or undefined until they arrive. */
  readonly rowsOf: (key: string) => readonly TripRow[] | undefined;
  /**
   * Whether a heads read for this list succeeded (velista `0095`, section 5). False
   * while the first read is out and after it failed.
   */
  readonly tripsReady: boolean;
  /**
   * Whether the first heads read for this list has not answered yet (velista `0192`,
   * owner ruling of 2026-11-16). While it is out, no line at 0 or less is drawn in To
   * buy, so a bought line at 0 does not flash there and leave once the trips arrive.
   * Absent reads as false.
   */
  readonly tripsLoading?: boolean;
  /** The keys of the trips somebody has open. */
  readonly openKeys: ReadonlySet<string>;
  /**
   * The ids of the lines the list suggests, in the server's order (velista `0089`).
   * Absent or empty draws no due line.
   */
  readonly dueLineIds?: readonly string[];
  /**
   * The lines whose trash was pressed and whose write to 0 has not answered yet
   * (velista `0199`). Each one stays drawn in To buy, where it was, at 0, until the
   * page takes it out of this set. Absent reads as empty.
   */
  readonly clearingIds?: ReadonlySet<string>;
  /**
   * The list order as it stood when the words in the field last changed: each line's
   * rank by id (velista `0223`, target 6, decision D1). The page takes it, never a
   * store, so a stale one cannot order the next search. Read only during a search in
   * the list order: the results keep these ranks, so a row somebody raises from 0, or
   * one an event moves, stays where it is. A line the ranks do not name is placed by
   * the list order. Absent orders the results by the list order.
   */
  readonly searchRanks?: ReadonlyMap<string, number>;
}

/** One trip row joined to the line it is about. */
export interface JoinedTripRow<T extends ListViewLine> {
  readonly row: TripRow;
  readonly line: T;
}

export interface TripGroup<T extends ListViewLine> {
  readonly key: string;
  readonly trip: Trip;
  readonly open: boolean;
  /** Null until the rows arrive, which the group draws as skeleton rows. */
  readonly rows: readonly JoinedTripRow<T>[] | null;
}

export type ListGroupsView<T extends ListViewLine> =
  | {
      /** A search is active: every matching line once, with no group (section 6). */
      readonly kind: 'flat';
      readonly lines: readonly T[];
      readonly category: ListCategoryPick | null;
    }
  | {
      readonly kind: 'groups';
      readonly toBuy: readonly T[];
      /**
       * How many rows at the start of `toBuy` are wanted lines. The due lines are drawn
       * after them and before the lines at zero (velista `0089`, section 2).
       */
      readonly wantedCount: number;
      /** The due lines to draw, in the server's order. */
      readonly due: readonly T[];
      readonly category: ListCategoryPick | null;
      readonly trips: readonly TripGroup<T>[];
    };

/**
 * The page, as groups or as one flat search.
 *
 * ## What goes in To buy (section 3)
 *
 * Every wanted line no live trip draws, in list order, then the lines at zero with
 * purchases that no trip can be trusted to hold, then the rejected lines of either
 * kind.
 *
 * - A claimed line leaves To buy only once a live trip's rows that name it have
 *   arrived.
 * - **A line at 0 or less that was never bought is not drawn at rest** (velista
 *   `0192`). Nothing deletes it: the search, which is flat, finds it at 0, and a step
 *   above 0 puts it back in To buy. The amount read is the stored one, so a run of
 *   stepper presses that is still open keeps its row (velista `0188`, decision H).
 *   A line being cleared keeps its row too, among the wanted lines, until its write
 *   to 0 answers (velista `0199`), and is never a due line meanwhile.
 * - A line at zero with purchases leaves To buy only once a heads read succeeded and
 *   named at least one trip (velista `0095`, section 5). After the heads failed, and
 *   when the list has no trip at all, it stays in To buy, where it can be raised.
 *   While the first heads read is out it is not drawn there at all (velista `0192`,
 *   owner ruling of 2026-11-16): it would only flash and leave once the trips arrive.
 *
 * ## The due lines (velista `0089`, section 2)
 *
 * The lines the list suggests, in the server's order, kept only while the line is held,
 * is at zero, is not rejected and is not claimed. A line raised above zero leaves at
 * once, which is what makes an add feel instant. A category keeps only the due lines in
 * it. None during a search, which is flat.
 */
export function composeListGroups<T extends ListViewLine>(
  input: ListGroupsInput<T>,
  state: ListViewState,
  context: ListViewContext
): ListGroupsView<T> {
  const category = pickedListCategory(state);

  if (foldForSearch(context.query) !== '') {
    const flat = composeListView(input.lines, state, context);
    const lines =
      state.order === 'list' && input.searchRanks !== undefined
        ? keepSearchRanks(flat.lines, input.searchRanks)
        : flat.lines;
    return { kind: 'flat', lines, category: flat.category };
  }

  const unsearched: ListViewContext = { ...context, query: '' };
  const narrow = (lines: readonly T[]) =>
    composeListView(lines, state, unsearched).lines;

  const heldByLive = new Set<string>();
  for (const trip of input.live) {
    for (const row of input.rowsOf(tripKey(trip)) ?? []) {
      heldByLive.add(row.lineId);
    }
  }

  const tripsHold =
    input.tripsReady && input.live.length + input.past.length > 0;

  const wanted: T[] = [];
  const boughtAtZero: T[] = [];
  const rejected: T[] = [];
  for (const line of input.lines) {
    const facts = input.factsOf(line.id);
    // A row the store cannot describe stays reachable in To buy.
    if (facts === null) {
      wanted.push(line);
      continue;
    }

    // A line being cleared is drawn where it was until its write answers (velista
    // `0199`): the store already holds its 0, and that alone would hide it.
    const isWanted =
      input.clearingIds?.has(line.id) === true ||
      (facts.quantity > 0 && !(facts.claimed && heldByLive.has(line.id)));
    const isUnheld =
      !tripsHold &&
      input.tripsLoading !== true &&
      facts.quantity <= 0 &&
      facts.boughtCount > 0;
    if (!isWanted && !isUnheld) {
      continue;
    }

    if (facts.rejected) {
      rejected.push(line);
    } else if (isWanted) {
      wanted.push(line);
    } else {
      boughtAtZero.push(line);
    }
  }

  const due = dueLinesOf(input, narrow);
  // A due line is drawn in its own section under To buy, so it is held already.
  const dueIds = new Set(due.map((line) => line.id));

  const narrowedWanted = narrow(wanted);
  const toBuy = [
    ...narrowedWanted,
    ...narrow(boughtAtZero.filter((line) => !dueIds.has(line.id))),
    ...narrow(rejected),
  ];

  const byId = new Map(input.lines.map((line) => [line.id, line]));
  const trips: TripGroup<T>[] = [];

  for (const trip of [...input.live, ...input.past]) {
    const key = tripKey(trip);
    const held = input.rowsOf(key);

    if (held === undefined) {
      // Under a category a trip is drawn only once its rows show it holds a line in
      // it: drawn before, a trip with none would sit there until somebody opened it
      // and then vanish. The page asks for every trip's rows while a category is on.
      if (category === null) {
        trips.push({ key, trip, open: input.openKeys.has(key), rows: null });
      }
      continue;
    }

    // A row whose line is not held is not drawn (section 5).
    const rowByLine = new Map<string, TripRow>();
    const lines: T[] = [];
    for (const row of held) {
      const line = byId.get(row.lineId);
      if (line !== undefined && !rowByLine.has(row.lineId)) {
        rowByLine.set(row.lineId, row);
        lines.push(line);
      }
    }

    const rows = narrow(lines).map((line) => ({
      row: rowByLine.get(line.id) as TripRow,
      line,
    }));

    // A category leaves out a trip with no row in it (section 6).
    if (category !== null && rows.length === 0) {
      continue;
    }

    trips.push({ key, trip, open: input.openKeys.has(key), rows });
  }

  return {
    kind: 'groups',
    toBuy,
    wantedCount: narrowedWanted.length,
    due,
    category,
    trips,
  };
}

/** The due lines still worth offering, narrowed by the view, in the server's order. */
function dueLinesOf<T extends ListViewLine>(
  input: ListGroupsInput<T>,
  narrow: (lines: readonly T[]) => readonly T[]
): readonly T[] {
  const ids = input.dueLineIds ?? [];
  if (ids.length === 0) {
    return [];
  }

  const byId = new Map(input.lines.map((line) => [line.id, line]));
  const offered: T[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const line = byId.get(id);
    const facts = input.factsOf(id);
    if (
      line === undefined ||
      facts === null ||
      seen.has(id) ||
      input.clearingIds?.has(id) === true ||
      facts.quantity > 0 ||
      facts.rejected ||
      facts.claimed
    ) {
      continue;
    }
    seen.add(id);
    offered.push(line);
  }

  // The view decides membership only. The order stays the server's, most due first.
  const kept = new Set(narrow(offered).map((line) => line.id));
  return offered.filter((line) => kept.has(line.id));
}

/**
 * The results of a search in the order they had when the words last changed (velista
 * `0223`, target 6).
 *
 * `lines` are in today's list order. A line `ranks` names takes its rank. A line it
 * does not name, one that joined the list since, goes where today's list order puts
 * it: before the first ranked line that today's order draws after it. A line that
 * stops matching and matches again is named, so it comes back at its rank.
 */
export function keepSearchRanks<T extends ListViewLine>(
  lines: readonly T[],
  ranks: ReadonlyMap<string, number>
): readonly T[] {
  const now = new Map(lines.map((line, index) => [line.id, index]));
  const ranked = lines
    .filter((line) => ranks.has(line.id))
    .sort((a, b) => (ranks.get(a.id) as number) - (ranks.get(b.id) as number));
  const fresh = lines.filter((line) => !ranks.has(line.id));
  if (fresh.length === 0) {
    return ranked;
  }

  const placed: T[] = [];
  let next = 0;
  for (const line of ranked) {
    const at = now.get(line.id) as number;
    while (next < fresh.length && (now.get(fresh[next].id) as number) < at) {
      placed.push(fresh[next]);
      next += 1;
    }
    placed.push(line);
  }
  return [...placed, ...fresh.slice(next)];
}

/**
 * The ranks {@link keepSearchRanks} keeps: each line's place in the list order now, by
 * id. The page takes them when the words in the field change.
 */
export function searchRanksOf(
  lines: readonly ListViewLine[]
): ReadonlyMap<string, number> {
  return new Map(lines.map((line, index) => [line.id, index]));
}

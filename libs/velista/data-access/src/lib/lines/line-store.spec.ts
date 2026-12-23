import type { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  AbsorbedExtra,
  AddLineOptions,
  Line,
  Page,
} from '@portfolio/velista/models';
import { inLineOrder, reminderAfter } from '@portfolio/velista/models';
import {
  ConnectionState,
  provideFakeBrowserFacade,
  provideVelistaTesting,
} from '@portfolio/velista/platform';
import { TimeoutError } from 'rxjs';
import { GatewayError, NetworkError } from '../errors';
import { listErrorKey } from '../lists/list-error-copy';
import { DroppedWrites, Mutations } from '../mutations';
import { REALTIME_CLIENT } from '../realtime/realtime-client';
import { RealtimeMemory } from '../realtime/realtime-memory';
import { LINE_SERVICE, type LineServiceI } from './line-service';
import { LineStore } from './line-store';

const LIST = 'list-1';
const ME = 'user-me';

/**
 * The approval facts an add carries, for a caller who decides nothing on a list that
 * asks. It is the ordinary case and the one the placeholder must draw as `PENDING`.
 */
const ASKS_FIRST = { canDecide: false, autoApproveLines: false };

function line(id: string, overrides: Partial<Line> = {}): Line {
  return {
    id,
    listId: LIST,
    content: 'Sourdough loaf',
    quantity: 1,
    unit: 'UNIT',
    itemIds: [],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    preferredSupermarketId: null,
    categoryId: null,
    position: 1,
    // One minute older per position, so a spec that orders by position reads
    // the same in the list order (velista `0223`).
    joinedAt: new Date(
      Date.UTC(2026, 0, 1) - (overrides.position ?? 1) * 60_000
    ),
    approvalStatus: 'APPROVED',
    boughtCount: 0,
    lastSettlementOutcome: null,
    claimed: false,
    named: true,
    claimedByUserId: null,
    createdByUserId: ME,
    approvedByUserId: ME,
    version: 1,
    ...overrides,
  };
}

/**
 * A service whose answers a spec can steer.
 *
 * Deliberately not `LineMemory`: these are assertions about the **store**, and a fake
 * that also holds state would make it ambiguous which of the two produced a result.
 */
function service(seed: readonly Line[]) {
  let served = seed;
  let nextCursor: string | null = null;
  /** Pages answered one per read, in order, when a spec stages a list of several. */
  let pages: (readonly Line[])[] = [];
  let failWith: Error | null = null;
  /** What the next write answers, so a version race can be staged rather than raced. */
  let answerWith: Line | null = null;
  /** Set while writes are held open, resolved by `releaseWrites`. */
  let held: Promise<void> | null = null;
  let release: (() => void) | null = null;
  const calls: string[] = [];

  const answer = async (fallback: Line): Promise<Line> => {
    calls.push('write');
    if (held !== null) {
      // The write is left in flight so a spec can stage what reaches the store while
      // it is out. A deployed environment does this by itself: the echo off the socket
      // is quicker than the response back through the gateway.
      await held;
    }
    if (failWith !== null) {
      const error = failWith;
      failWith = null;
      throw error;
    }
    const value = answerWith ?? fallback;
    answerWith = null;
    return value;
  };

  let readFailsWith: Error | null = null;
  /** The line the next edit reports as absorbed by a merge (backend plan 0112). */
  let absorbNext: string | null = null;
  /** The line the next add answers as raised, `merged: true` (velista `0170`). */
  let raiseNext: Line | null = null;
  /** The lines the next add answers as already on the list (velista `0185`). */
  let metNext: readonly Line[] | null = null;
  /** Whether that answer says `merged`, which a malformed one may not. */
  let metMerged = true;
  /** What each add said about a name the list holds, in order (backend `0228`). */
  const addOptions: (AddLineOptions | undefined)[] = [];
  /** The unit every write named, in order, for velista `0182`. */
  const units: (string | undefined)[] = [];
  /** What each absolute update asked for, in order. */
  const updates: Record<string, unknown>[] = [];
  /** What each delta asked for, in order. */
  const deltas: { delta: number; unit: string; reportExtra?: true }[] = [];
  /** What the next raise that reports the extra answers it took in (velista `0208`). */
  let extraNext: AbsorbedExtra | null = null;
  /** What the next add answers it took in, on any outcome (velista `0208`). */
  let addExtraNext: AbsorbedExtra | null = null;
  /** Every merge by id, in order (velista `0221`). */
  const merges: { lineId: string; otherLineId: string }[] = [];
  /** Every count sent, in order (velista `0208`). */
  const counts: { amount: number; expect: number; unit: string }[] = [];

  /** Set while the reads after the first are held open, opened by `releaseFollowUps`. */
  let followUps: Promise<void> | null = null;
  let openFollowUps: (() => void) | null = null;

  const impl: LineServiceI = {
    listLines: async (): Promise<Page<Line>> => {
      calls.push('list');
      if (
        followUps !== null &&
        calls.filter((call) => call === 'list').length > 1
      ) {
        await followUps;
      }
      if (readFailsWith !== null) {
        const error = readFailsWith;
        readFailsWith = null;
        throw error;
      }

      if (pages.length > 0) {
        const items = pages.shift() ?? [];
        return {
          items,
          nextCursor: pages.length > 0 ? `cursor-${pages.length}` : null,
        };
      }

      // The cursor is handed out once, exactly as a real endpoint does it: the follow
      // up page is the last one. A fake that repeated its own cursor would describe a
      // server that does not exist.
      const cursor = nextCursor;
      nextCursor = null;
      return { items: served, nextCursor: cursor };
    },
    addLine: async (listId, content, quantity) =>
      answer(
        line('server-id', {
          listId,
          content,
          quantity: quantity ?? 1,
          version: 1,
        })
      ),
    addLineResult: async (
      listId,
      content,
      quantity,
      _itemIds,
      _named,
      options
    ) => {
      addOptions.push(options);
      const extra = addExtraNext;
      addExtraNext = null;
      const met = metNext;
      metNext = null;
      if (met !== null) {
        return {
          line: await answer(met[0]),
          merged: metMerged,
          outcome: 'alreadyOnList' as const,
          alreadyOnList: met,
          extra,
        };
      }
      const raised = raiseNext;
      raiseNext = null;
      if (raised !== null) {
        return {
          line: await answer(raised),
          merged: true,
          outcome: 'raised' as const,
          alreadyOnList: [],
          extra,
        };
      }
      return {
        line: await answer(
          line('server-id', {
            listId,
            content,
            quantity: quantity ?? 1,
            // A made line joins now, on the server's clock (backend `0296`).
            joinedAt: new Date(),
            version: 1,
          })
        ),
        merged: false,
        outcome: 'created' as const,
        alreadyOnList: [],
        extra,
      };
    },
    updateLine: async (lineId, { confirmMerge: _confirm, ...changes }) => {
      units.push(changes.unit);
      updates.push({ ...changes });
      const absorbedLineId = absorbNext;
      absorbNext = null;
      const { reminder, ...rest } = changes;
      return {
        line: await answer(
          line(lineId, {
            ...rest,
            // The server answers the whole reminder, not the keys that were sent.
            ...(reminder === undefined
              ? {}
              : { reminder: reminderAfter({}, { reminder }) }),
            version: 2,
          })
        ),
        absorbedLineId,
      };
    },
    mergeLines: async (lineId, otherLineId) => {
      merges.push({ lineId, otherLineId });
      const absorbedLineId = absorbNext ?? otherLineId;
      absorbNext = null;
      return {
        line: await answer(line(lineId, { quantity: 2, version: 2 })),
        absorbedLineId,
      };
    },
    addQuantity: async (lineId, delta, unit) => {
      units.push(unit);
      deltas.push({ delta, unit });
      return answer(line(lineId, { quantity: 1 + delta, unit, version: 2 }));
    },
    raiseReportingExtra: async (lineId, delta, unit) => {
      units.push(unit);
      deltas.push({ delta, unit, reportExtra: true });
      const extra = extraNext;
      extraNext = null;
      return {
        line: await answer(
          line(lineId, { quantity: 1 + delta, unit, version: 2 })
        ),
        extra,
      };
    },
    countExtra: async (lineId, amount, expect, unit) => {
      counts.push({ amount, expect, unit });
      return {
        line: await answer(
          line(lineId, { quantity: expect - amount, unit, version: 3 })
        ),
        counted: amount,
      };
    },
    settle: async (lineId, outcome, options) => {
      units.push(options.unit);
      // Awaited, and that matters: `answer` is what `failNext` throws from, and an
      // unawaited rejection here takes the whole jest worker down rather than failing
      // the one spec that staged it.
      const settled = await answer(
        line(lineId, {
          quantity: outcome === 'BOUGHT' ? 0 : 1,
          boughtCount: outcome === 'BOUGHT' ? 1 : 0,
          lastSettlementOutcome: outcome,
          version: 2,
        })
      );
      return {
        line: settled,
        settlement: {
          id: 's1',
          lineId,
          listId: LIST,
          itemId: options?.itemId ?? null,
          outcome,
          quantity: outcome === 'BOUGHT' ? (options?.quantity ?? 1) : 0,
          settledByUserId: ME,
          settledAt: new Date('2026-09-01T10:00:00.000Z'),
        },
      };
    },
    listSettlements: async () => ({ items: [], nextCursor: null }),
    listItemSettlements: async () => ({ items: [], nextCursor: null }),
    // Nothing in this file draws the "also on" indicator; the store does not hold it.
    listsHoldingItem: async () => ({ places: [], hasMore: false }),
    // The catalog's read, which `CatalogAddStore` makes and this store never does.
    linesHoldingItem: async () => ({ lists: [], lines: [], hasMore: false }),
    setApproval: async (lineId, approvalStatus) =>
      answer(line(lineId, { approvalStatus, version: 2 })),
    deleteLine: async (lineId) => {
      calls.push('delete');
      if (failWith !== null) {
        const error = failWith;
        failWith = null;
        throw error;
      }
      return lineId;
    },
  };

  return {
    ...impl,
    calls,
    setServed: (next: readonly Line[], cursor: string | null = null) => {
      served = next;
      nextCursor = cursor;
    },
    /** The next read answers these pages in order, each with a cursor to the next. */
    setPages: (next: readonly (readonly Line[])[]) => {
      pages = [...next];
    },
    failNext: (error: Error) => {
      failWith = error;
    },
    failNextRead: (error: Error) => {
      readFailsWith = error;
    },
    answerNext: (value: Line) => {
      answerWith = value;
    },
    absorbNext: (lineId: string) => {
      absorbNext = lineId;
    },
    raiseNext: (value: Line) => {
      raiseNext = value;
    },
    extraNext: (value: AbsorbedExtra | null) => {
      extraNext = value;
    },
    addExtraNext: (value: AbsorbedExtra | null) => {
      addExtraNext = value;
    },
    metNext: (value: readonly Line[], merged = true) => {
      metNext = value;
      metMerged = merged;
    },
    addOptions,
    units,
    updates,
    deltas,
    counts,
    merges,
    /** The rest of a long list stays out until `releaseFollowUps`. */
    holdFollowUps: () => {
      followUps = new Promise<void>((resolve) => {
        openFollowUps = resolve;
      });
    },
    releaseFollowUps: () => {
      followUps = null;
      openFollowUps?.();
      openFollowUps = null;
    },
    holdWrites: () => {
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    releaseWrites: () => {
      held = null;
      release?.();
      release = null;
    },
  };
}

async function build(seed: readonly Line[] = [], extra: Provider[] = []) {
  TestBed.resetTestingModule();

  const lines = service(seed);
  const realtime = new RealtimeMemory();

  await TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      Mutations,
      LineStore,
      { provide: LINE_SERVICE, useValue: lines },
      { provide: REALTIME_CLIENT, useValue: realtime },
      ...extra,
    ],
  }).compileComponents();

  return { store: TestBed.inject(LineStore), lines, realtime };
}

describe('LineStore', () => {
  describe('loading', () => {
    it('loads a list and reports its state', async () => {
      const { store } = await build([line('a')]);

      await store.load(LIST);

      expect(store.stateOf(LIST)).toBe('loaded');
      expect(store.linesIn(LIST)).toHaveLength(1);
    });

    it('reports a failed read rather than an empty list', async () => {
      // An empty list and a list that failed to load look identical on screen unless
      // the store keeps them apart: one offers a composer, the other offers a retry.
      const { store, lines } = await build([line('a')]);
      lines.failNextRead(new Error('offline'));

      await store.load(LIST);

      expect(store.stateOf(LIST)).toBe('failed');
      expect(store.errorOf(LIST)).toBeInstanceOf(Error);
    });

    it('is complete when the first page is the only page (rule L4)', async () => {
      const { store } = await build([line('a')]);

      await store.load(LIST);

      expect(store.isComplete(LIST)).toBe(true);
    });

    it('fetches the rest behind the first page', async () => {
      // Rule L4's cost, paid in the background rather than in front of the reader: a
      // long list keeps every other function and loses only drag until this finishes.
      const { store, lines } = await build([line('a')]);
      lines.setServed([line('a')], 'cursor-1');

      await store.load(LIST);
      // The first page is on screen and the follow up has been issued.
      expect(store.linesIn(LIST).length).toBeGreaterThan(0);
      expect(
        lines.calls.filter((call) => call === 'list').length
      ).toBeGreaterThan(1);
    });
  });

  describe('an optimistic add, and its identity problem', () => {
    it('shows the row before the server answers', async () => {
      const { store } = await build();
      await store.load(LIST);

      const adding = store.addLine(LIST, 'Milk', 2, ME, ASKS_FIRST);

      // Already on screen, under a client key, because there is no server id yet.
      expect(store.linesIn(LIST)).toHaveLength(1);
      expect(store.linesIn(LIST)[0].content).toBe('Milk');

      await adding;
    });

    it('replaces the local row with the server one rather than adding a second', async () => {
      const { store } = await build();
      await store.load(LIST);

      const outcome = await store.addLine(LIST, 'Milk', 2, ME, ASKS_FIRST);

      expect(outcome.state).toBe('added');
      expect(store.linesIn(LIST)).toHaveLength(1);
      expect(store.linesIn(LIST)[0].id).toBe('server-id');
    });

    it('does not draw a second row when its own event echoes back', async () => {
      // The identity problem section 5.2 is about: the event cannot be matched by id
      // against a row that had none, so the store remembers the ids it minted.
      const { store, realtime } = await build();
      await store.load(LIST);
      await store.addLine(LIST, 'Milk', 2, ME, ASKS_FIRST);

      realtime.emit(
        'line.added',
        line('server-id', { content: 'Milk', quantity: 2 })
      );

      expect(store.linesIn(LIST)).toHaveLength(1);
    });

    it('does not draw a second row when the echo arrives before the response', async () => {
      // The order a deployed environment actually produces, and the one this store got
      // wrong: `line.added` travels core to NATS to the socket while the response is
      // still coming back through the gateway, so the id is not claimed yet when the
      // event lands. The event inserted a row, the response then rewrote the client
      // keyed row into the same server row, and the list held one id twice, which
      // `track line.id` draws as two identical items until the next load. Locally the
      // response wins the race, which is why only staging and production showed it.
      const { store, realtime, lines } = await build();
      await store.load(LIST);

      lines.holdWrites();
      const adding = store.addLine(LIST, 'Milk', 2, ME, ASKS_FIRST);
      realtime.emit(
        'line.added',
        line('server-id', { content: 'Milk', quantity: 2 })
      );
      lines.releaseWrites();
      await adding;

      expect(store.linesIn(LIST)).toHaveLength(1);
      expect(store.linesIn(LIST)[0].id).toBe('server-id');
      expect(store.linesIn(LIST)[0].content).toBe('Milk');
    });

    it('inserts somebody else’s line', async () => {
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);

      realtime.emit('line.added', line('theirs', { position: 2 }));

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['a', 'theirs']);
    });

    it('draws the placeholder as PENDING when the adder cannot decide', async () => {
      const { store } = await build();
      await store.load(LIST);

      const adding = store.addLine(LIST, 'Milk', 2, ME, ASKS_FIRST);

      expect(store.linesIn(LIST)[0].approvalStatus).toBe('PENDING');
      expect(store.linesIn(LIST)[0].approvedByUserId).toBeNull();
      await adding;
    });

    it('draws it approved, by the adder, when the adder holds DECIDE', async () => {
      // Backend plan 0037 section 2, rule 1: they are the person the approval would
      // have been asked of, so adding the line is them giving it. Drawing PENDING here
      // is the approve button that flashes on your own line.
      const { store } = await build();
      await store.load(LIST);

      const adding = store.addLine(LIST, 'Milk', 2, ME, {
        canDecide: true,
        autoApproveLines: false,
      });

      expect(store.linesIn(LIST)[0].approvalStatus).toBe('APPROVED');
      expect(store.linesIn(LIST)[0].approvedByUserId).toBe(ME);
      await adding;
    });

    it('draws it approved with no approver on an auto-approving list', async () => {
      // Rule 2. Nobody decided: the list is configured not to ask, and a null approver
      // is the honest record of that.
      const { store } = await build();
      await store.load(LIST);

      const adding = store.addLine(LIST, 'Milk', 2, ME, {
        canDecide: false,
        autoApproveLines: true,
      });

      expect(store.linesIn(LIST)[0].approvalStatus).toBe('APPROVED');
      expect(store.linesIn(LIST)[0].approvedByUserId).toBeNull();
      await adding;
    });

    it('takes the row away again when the add fails', async () => {
      // Unlike an edit there is nothing to snap back to: the line never existed, and
      // leaving it would be an item somebody believes is on a shared list.
      const { store, lines } = await build();
      await store.load(LIST);
      lines.failNext(new Error('offline'));

      const outcome = await store.addLine(LIST, 'Milk', 1, ME, ASKS_FIRST);

      expect(outcome.state).toBe('failed');
      expect(store.linesIn(LIST)).toHaveLength(0);
    });
  });

  /**
   * A typed name already on the list (velista `0170`, targets 2 and 3).
   *
   * The server can answer an add with a line the list already held, raised. That
   * line stays where it is, and no row is drawn and taken away for it.
   */
  describe('an add that raises a line already held (velista 0170)', () => {
    const milk = (overrides: Partial<Line> = {}) =>
      line('milk', {
        content: 'Leche entera',
        named: false,
        itemIds: ['item-milk'],
        quantity: 2,
        position: 1,
        ...overrides,
      });

    it('answers merged, and raises the line in its own place', async () => {
      const { store, lines } = await build([
        milk(),
        line('bread', { content: 'Pan', position: 2 }),
      ]);
      await store.load(LIST);
      lines.raiseNext(milk({ quantity: 3, version: 2 }));

      const outcome = await store.addLine(
        LIST,
        'Leche entera',
        1,
        ME,
        ASKS_FIRST,
        undefined,
        undefined,
        { askIfAmbiguous: true }
      );

      expect(outcome).toEqual(
        expect.objectContaining({ state: 'added', merged: true })
      );
      // The raised line is first still, and nothing else is on the list.
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk', 'bread']);
      expect(store.linesIn(LIST)[0].quantity).toBe(3);
      expect(lines.addOptions).toEqual([{ askIfAmbiguous: true }]);
    });

    it('hands on what a raise took into the ask, and nothing for any other outcome (velista 0208)', async () => {
      const EXTRA: AbsorbedExtra = { above: 2, countable: 1, buyers: [] };
      const { store, lines } = await build([milk()]);
      await store.load(LIST);
      const add = () =>
        store.addLine(
          LIST,
          'Leche entera',
          1,
          ME,
          ASKS_FIRST,
          undefined,
          undefined,
          {
            askIfAmbiguous: true,
            reportExtra: true,
          }
        );

      lines.raiseNext(milk({ quantity: 3, version: 2 }));
      lines.addExtraNext(EXTRA);
      expect(await add()).toEqual(
        expect.objectContaining({ outcome: 'raised', extra: EXTRA })
      );
      expect(lines.addOptions.at(-1)).toEqual({
        askIfAmbiguous: true,
        reportExtra: true,
      });

      lines.metNext([milk({ quantity: 3, version: 2 })]);
      lines.addExtraNext(EXTRA);
      expect(await add()).toEqual(
        expect.objectContaining({ outcome: 'alreadyOnList', extra: null })
      );

      lines.raiseNext(milk({ quantity: 4, version: 3 }));
      expect(await add()).toEqual(
        expect.objectContaining({ outcome: 'raised', extra: null })
      );
    });

    it('draws no row before the answer when a loaded line has the typed name', async () => {
      const { store, lines } = await build([milk()]);
      await store.load(LIST);
      lines.holdWrites();
      lines.raiseNext(milk({ quantity: 3, version: 2 }));

      // Folded as the server folds it: case, accents and spaces do not matter.
      const adding = store.addLine(
        LIST,
        '  LECHE   éntera ',
        1,
        ME,
        ASKS_FIRST
      );

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk']);
      lines.releaseWrites();
      await adding;
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk']);
    });

    it('still draws the row at once for a name no loaded line has', async () => {
      const { store } = await build([milk()]);
      await store.load(LIST);

      const adding = store.addLine(LIST, 'Huevos', 1, ME, ASKS_FIRST);

      expect(store.linesIn(LIST)).toHaveLength(2);
      await adding;
    });

    it('does not count a turned down line as one the add will meet', async () => {
      const { store } = await build([milk({ approvalStatus: 'REJECTED' })]);
      await store.load(LIST);

      expect(store.drawsBeforeAnswer(LIST, 'Leche entera')).toBe(true);
    });

    it('draws no row for a line the person chose', async () => {
      const { store } = await build([milk()]);
      await store.load(LIST);

      expect(
        store.drawsBeforeAnswer(LIST, 'Huevos', undefined, {
          intoLineId: 'milk',
        })
      ).toBe(false);
      // A product add that names its line draws none either (backend 0260, rule 6),
      // also for a product no loaded line holds.
      expect(
        store.drawsBeforeAnswer(LIST, 'Pan', ['item-bread'], {
          intoLineId: 'milk',
        })
      ).toBe(false);
    });

    it('draws no row for a product a loaded line holds, at any amount (velista 0185, decision I)', async () => {
      const { store } = await build([
        milk(),
        line('fruit', {
          content: 'Fruta',
          itemIds: ['item-bananas', 'item-apples'],
          quantity: 0,
          position: 2,
        }),
      ]);
      await store.load(LIST);

      expect(store.drawsBeforeAnswer(LIST, 'Leche entera', ['item-milk'])).toBe(
        false
      );
      // Whatever its name, and also among other products.
      expect(store.drawsBeforeAnswer(LIST, 'Milk', ['item-milk'])).toBe(false);
      // A line kept at zero is raised where it stands, so no row is drawn for it
      // either; a product no line holds is new.
      expect(store.drawsBeforeAnswer(LIST, 'Plátanos', ['item-bananas'])).toBe(
        false
      );
      expect(store.drawsBeforeAnswer(LIST, 'Pan', ['item-bread'])).toBe(true);
    });

    it('draws no placeholder for a product add onto a line kept at zero, which is raised in place', async () => {
      // A product add on a line at zero meets that line (backend 0091, 0260), hidden
      // or not (velista 0192): no row is drawn that would leave again, and the held
      // line takes the units.
      const { store, lines } = await build([
        milk({ quantity: 0 }),
        line('bread', { content: 'Pan', position: 2 }),
      ]);
      await store.load(LIST);
      lines.raiseNext(milk({ quantity: 3, version: 2 }));

      const adding = store.addLine(
        LIST,
        'Leche entera',
        1,
        ME,
        ASKS_FIRST,
        ['item-milk'],
        false
      );
      expect(store.linesIn(LIST)).toHaveLength(2);
      await adding;

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk', 'bread']);
      expect(store.linesIn(LIST)[0].quantity).toBe(3);
      expect(store.writeNoteOf(store.linesIn(LIST)[0].id)).toBeNull();
    });

    it('adds nothing for a line already asked for, and passes on every line it met (velista 0185)', async () => {
      const { store, lines } = await build([
        milk(),
        line('bread', { content: 'Pan', position: 2 }),
      ]);
      await store.load(LIST);
      const before = store.linesIn(LIST);
      lines.metNext([milk()]);

      const outcome = await store.addLine(
        LIST,
        'Leche entera',
        undefined,
        ME,
        ASKS_FIRST
      );

      expect(outcome).toEqual(
        expect.objectContaining({
          state: 'added',
          merged: true,
          outcome: 'alreadyOnList',
          alreadyOnList: [expect.objectContaining({ id: 'milk' })],
        })
      );
      expect(store.linesIn(LIST)).toEqual(before);
    });

    it('takes the placeholder of a product add away when the answer is a line already asked for', async () => {
      // A product a loaded line does not hold draws at once; another device may
      // have made its line meanwhile.
      const { store, lines } = await build([milk()]);
      await store.load(LIST);
      const elsewhere = line('fresh', {
        content: 'Huevos',
        itemIds: ['item-eggs'],
        quantity: 6,
        position: 2,
        version: 4,
      });
      lines.metNext([elsewhere]);

      const adding = store.addLine(
        LIST,
        'Huevos',
        1,
        ME,
        ASKS_FIRST,
        ['item-eggs'],
        false
      );
      expect(store.linesIn(LIST)).toHaveLength(2);
      await adding;

      expect(store.linesIn(LIST).map((l) => [l.id, l.quantity])).toEqual([
        ['milk', 2],
        ['fresh', 6],
      ]);
    });

    it('settles a met line in place by the outcome, also when the answer says merged false', async () => {
      // Malformed, but it must not settle as a made line: that draws a second row
      // with the met line's id. Once drawn at once, once on the answer.
      for (const drawnFirst of [true, false]) {
        const { store, lines } = await build([
          milk(),
          line('bread', { content: 'Pan', position: 2 }),
        ]);
        await store.load(LIST);
        lines.metNext([milk()], false);

        const outcome = drawnFirst
          ? await store.addLine(
              LIST,
              'Leche',
              1,
              ME,
              ASKS_FIRST,
              ['item-other'],
              false
            )
          : await store.addLine(
              LIST,
              'Leche entera',
              undefined,
              ME,
              ASKS_FIRST
            );

        expect(outcome).toEqual(
          expect.objectContaining({
            state: 'added',
            merged: true,
            outcome: 'alreadyOnList',
          })
        );
        expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk', 'bread']);
      }
    });

    it('draws a typed name it cannot place as one piece', async () => {
      const { store } = await build([milk()]);
      await store.load(LIST);

      const adding = store.addLine(LIST, 'Huevos', undefined, ME, ASKS_FIRST);

      // First, where a new line is drawn (velista `0223`).
      expect(store.linesIn(LIST)[0]).toEqual(
        expect.objectContaining({ quantity: 1, unit: 'UNIT' })
      );
      await adding;
    });

    it('leaves no ghost when the echo of the raise arrives before the answer', async () => {
      const { store, lines, realtime } = await build([
        milk(),
        line('bread', { content: 'Pan', position: 2 }),
      ]);
      await store.load(LIST);
      lines.holdWrites();
      lines.raiseNext(milk({ quantity: 3, version: 2 }));

      const adding = store.addLine(
        LIST,
        'Leche entera',
        1,
        ME,
        ASKS_FIRST,
        ['item-milk'],
        false
      );
      realtime.emit('line.updated', milk({ quantity: 3, version: 2 }));
      lines.releaseWrites();
      await adding;

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk', 'bread']);
      expect(store.linesIn(LIST)[0].quantity).toBe(3);
    });

    it('keeps a newer echo over an older answer', async () => {
      const { store, lines, realtime } = await build([milk()]);
      await store.load(LIST);
      lines.holdWrites();
      lines.raiseNext(milk({ quantity: 3, version: 2 }));

      const adding = store.addLine(LIST, 'Leche entera', 1, ME, ASKS_FIRST);
      // Somebody else raised it again before this answer got back.
      realtime.emit('line.updated', milk({ quantity: 4, version: 3 }));
      lines.releaseWrites();
      await adding;

      expect(store.linesIn(LIST)[0].quantity).toBe(4);
    });

    it('puts a raised line it does not hold where the order puts it', async () => {
      const { store, lines } = await build([
        line('eggs', { content: 'Huevos', position: 1 }),
        line('bread', { content: 'Pan', position: 5 }),
      ]);
      await store.load(LIST);
      lines.raiseNext(milk({ quantity: 1, version: 2, position: 3 }));

      await store.addLine(LIST, 'Leche entera', 1, ME, ASKS_FIRST);

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual([
        'eggs',
        'milk',
        'bread',
      ]);
    });

    it('draws a raised line once when the rest of a long list brings it again', async () => {
      const { store, lines } = await build();
      lines.setPages([
        [line('eggs', { content: 'Huevos', position: 1 })],
        [milk({ position: 3 }), line('bread', { content: 'Pan', position: 5 })],
      ]);
      lines.holdFollowUps();
      await store.load(LIST);
      lines.raiseNext(milk({ quantity: 3, version: 2, position: 3 }));

      await store.addLine(LIST, 'Leche entera', 1, ME, ASKS_FIRST);
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['eggs', 'milk']);

      lines.releaseFollowUps();
      await new Promise((resolve) => setTimeout(resolve));

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual([
        'eggs',
        'milk',
        'bread',
      ]);
      // The raise is newer than the page, so it is the one kept.
      expect(store.linesIn(LIST)[1].quantity).toBe(3);
    });

    it('puts a new line at the top when no row was drawn for it (velista 0223)', async () => {
      const { store } = await build([milk(), line('bread', { position: 2 })]);
      await store.load(LIST);

      // The name is held, so nothing is drawn, and the server makes a line anyway.
      const outcome = await store.addLine(
        LIST,
        'Leche entera',
        1,
        ME,
        ASKS_FIRST,
        undefined,
        undefined,
        { newLine: true }
      );

      expect(outcome).toEqual(
        expect.objectContaining({ state: 'added', merged: false })
      );
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual([
        'server-id',
        'milk',
        'bread',
      ]);
    });

    it('hands a refusal out and draws nothing', async () => {
      const { store, lines } = await build([milk()]);
      await store.load(LIST);
      const refusal = new GatewayError({
        code: 'line_add_needs_choice',
        status: 409,
        correlationId: 'ref',
      });
      lines.failNext(refusal);

      const outcome = await store.addLine(
        LIST,
        'Leche entera',
        1,
        ME,
        ASKS_FIRST
      );

      expect(outcome).toEqual({ state: 'failed', error: refusal });
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['milk']);
    });
  });

  /**
   * The reel's write (velista plan 0043, section 4.1), which replaced ticking off.
   *
   * The three endings are the same three `0012` gave the tick, because they are
   * `Mutations.run`'s and not the gesture's. What is new is the **shape of the write**:
   * the row shows the snapped number at once while the request carries a signed delta,
   * and those are two answers to two different problems.
   */
  describe('moving a quantity (section 4.1)', () => {
    it('changes the row before the request resolves', async () => {
      const { store } = await build([line('a', { quantity: 2 })]);
      await store.load(LIST);

      const writing = store.addQuantity('a', 3);

      expect(store.linesIn(LIST)[0].quantity).toBe(5);
      expect(store.writeNoteOf('a')?.outcome).toBe('pending');

      await writing;
    });

    it('floors the optimistic number at zero rather than going negative', async () => {
      const { store } = await build([line('a', { quantity: 2 })]);
      await store.load(LIST);

      const writing = store.addQuantity('a', -9);

      expect(store.linesIn(LIST)[0].quantity).toBe(0);

      await writing;
    });

    it('reports nothing at all on success, because the change was the feedback', async () => {
      const { store } = await build([line('a')]);
      await store.load(LIST);

      const outcome = await store.addQuantity('a', 1);

      expect(outcome.state).toBe('succeeded');
      expect(store.writeNoteOf('a')).toBeNull();
    });

    it('sends nothing for a delta of zero', async () => {
      // A gesture that ended where it began is not an adjustment, and a delta of zero
      // is a 400 at the gateway.
      const { store } = await build([line('a')]);
      await store.load(LIST);

      expect((await store.addQuantity('a', 0)).state).toBe('failed');
      expect(store.writeNoteOf('a')).toBeNull();
    });

    /**
     * Plan 0228: every write hands out what it failed with, and the note holds it, so
     * the row and the page that waits say why the server refused.
     */
    describe('hands out the refusal (plan 0228)', () => {
      const refused = new GatewayError({
        code: 'conflict',
        status: 409,
        correlationId: 'c-228',
        serverMessage: 'Esta línea ya no admite cambios.',
      });
      const said = {
        key: null,
        text: 'Esta línea ya no admite cambios.',
        kind: 'refused',
      };

      it.each([
        ['addQuantity', (store: LineStore) => store.addQuantity('a', 1)],
        [
          'raiseReportingExtra',
          (store: LineStore) => store.raiseReportingExtra('a', 1),
        ],
        [
          'setApproval',
          (store: LineStore) => store.setApproval('a', 'REJECTED'),
        ],
        [
          'updateLine',
          (store: LineStore) => store.updateLine('a', { content: 'b' }),
        ],
        [
          'settle',
          (store: LineStore) => store.settle('a', 'BOUGHT', { quantity: 2 }),
        ],
      ] as const)('%s, and its note holds it', async (_name, write) => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);
        lines.failNext(refused);

        const result = await write(store);

        expect(result).toMatchObject({ state: 'failed', error: refused });
        const note = store.writeNoteOf('a');
        expect(note).toMatchObject({ outcome: 'failed', error: refused });
        expect(listErrorKey(note?.error, 'lines.write')).toEqual(said);
      });

      it('says on the note whether the write was a decision', async () => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);

        lines.failNext(refused);
        await store.setApproval('a', 'APPROVED');
        expect(store.writeNoteOf('a')?.operation).toBe('lines.decide');

        lines.failNext(refused);
        await store.addQuantity('a', 1);
        expect(store.writeNoteOf('a')?.operation).toBe('lines.write');
      });

      it('countExtra', async () => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);
        lines.failNext(refused);

        expect(await store.countExtra('a', 3, 4)).toEqual({
          state: 'failed',
          error: refused,
        });
      });
    });

    it('snaps the row back and leaves an inline note when it fails', async () => {
      const { store, lines } = await build([line('a', { quantity: 2 })]);
      await store.load(LIST);
      lines.failNext(new Error('offline'));

      const outcome = await store.addQuantity('a', 3);

      expect(outcome.state).toBe('failed');
      // Back to what it was **before this adjustment**, and not the negation of the
      // delta: somebody else's may have landed while ours was out.
      expect(store.linesIn(LIST)[0].quantity).toBe(2);
      expect(store.writeNoteOf('a')?.outcome).toBe('failed');
    });

    /**
     * Velista `0159`: the reconnect reloads the page and the inline note goes with
     * it, so a write the network dropped is also written down for the next document.
     */
    it('writes down a quantity the network dropped before it was sent, with its replay', async () => {
      const { store, lines } = await build(
        [line('a', { content: 'Pan de pueblo', quantity: 1 })],
        [provideFakeBrowserFacade(new Map())]
      );
      await store.load(LIST);
      lines.failNext(new NetworkError('c1', 'lines.quantity', true));

      expect(
        (await store.addQuantity('a', 1, { reportDropped: true })).state
      ).toBe('failed');

      expect(TestBed.inject(DroppedWrites).take(`list:${LIST}`)).toEqual([
        expect.objectContaining({
          subject: 'a:quantity',
          lineId: 'a',
          key: 'list.dropped.quantity',
          args: { name: 'Pan de pueblo', delta: '+1', unit: 'UNIT' },
          replay: {
            kind: 'line-quantity',
            lineId: 'a',
            delta: 1,
            unit: 'UNIT',
          },
        }),
      ]);
    });

    describe('a raise that reports the extra it took in (velista 0208)', () => {
      const EXTRA: AbsorbedExtra = {
        above: 3,
        countable: 2,
        buyers: [{ userId: 'u-marta' }],
      };

      it('patches the row at once to the amount set, keeps it, and answers the report and the quantity', async () => {
        const { store, lines } = await build([line('a', { quantity: 0 })]);
        await store.load(LIST);
        lines.extraNext(EXTRA);
        lines.holdWrites();

        const raised = store.raiseReportingExtra('a', 2);
        expect(store.linesIn(LIST)[0].quantity).toBe(2);
        lines.releaseWrites();

        expect(await raised).toEqual({
          state: 'succeeded',
          extra: EXTRA,
          quantity: 3,
        });
        expect(lines.deltas).toEqual([
          { delta: 2, unit: 'UNIT', reportExtra: true },
        ]);
        // The server's line, which rose by the whole delta (backend 0276).
        expect(store.linesIn(LIST)[0].quantity).toBe(3);
        expect(store.writeNoteOf('a')).toBeNull();
      });

      it('sends a lowering without the flag, and answers no report', async () => {
        const { store, lines } = await build([line('a', { quantity: 3 })]);
        await store.load(LIST);

        expect(await store.raiseReportingExtra('a', -1)).toEqual({
          state: 'succeeded',
          extra: null,
          quantity: null,
        });
        expect(lines.deltas).toEqual([{ delta: -1, unit: 'UNIT' }]);
      });

      it('snaps back and answers no report when it fails', async () => {
        const { store, lines } = await build([line('a', { quantity: 2 })]);
        await store.load(LIST);
        lines.failNext(new Error('offline'));

        expect(await store.raiseReportingExtra('a', 1)).toEqual({
          state: 'failed',
          error: new Error('offline'),
          extra: null,
          quantity: null,
        });
        expect(store.linesIn(LIST)[0].quantity).toBe(2);
      });

      it('writes down a dropped one with the flag in its replay', async () => {
        const { store, lines } = await build(
          [line('a', { content: 'Pan de pueblo', quantity: 1 })],
          [provideFakeBrowserFacade(new Map())]
        );
        await store.load(LIST);
        lines.failNext(new NetworkError('c1', 'lines.quantity', true));

        await store.raiseReportingExtra('a', 1, { reportDropped: true });

        expect(TestBed.inject(DroppedWrites).take(`list:${LIST}`)).toEqual([
          expect.objectContaining({
            replay: {
              kind: 'line-quantity',
              lineId: 'a',
              delta: 1,
              unit: 'UNIT',
              reportExtra: true,
            },
          }),
        ]);
      });
    });

    describe('"Count the extra" (velista 0208, target state 1)', () => {
      const refusal = (code: 'stale_quantity' | 'forbidden') =>
        new GatewayError({
          code,
          status: code === 'forbidden' ? 403 : 409,
          correlationId: 'c-count',
        });

      it('shows the smaller amount at once and takes the answered line', async () => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);
        lines.holdWrites();

        const counted = store.countExtra('a', 3, 4);
        expect(store.linesIn(LIST)[0].quantity).toBe(1);
        lines.releaseWrites();

        expect((await counted).state).toBe('counted');
        expect(lines.counts).toEqual([{ amount: 3, expect: 4, unit: 'UNIT' }]);
        expect(store.linesIn(LIST)[0]).toEqual(
          expect.objectContaining({ quantity: 1, version: 3 })
        );
        expect(store.writeNoteOf('a')).toBeNull();
      });

      it('takes the server line on stale_quantity, and counts nothing', async () => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);
        // Somebody lowered the line to 2 meanwhile: the read after the refusal says so.
        lines.setServed([line('a', { quantity: 2, version: 5 })]);
        lines.failNext(refusal('stale_quantity'));

        expect((await store.countExtra('a', 3, 4)).state).toBe('stale');
        expect(store.linesIn(LIST)[0].quantity).toBe(2);
        expect(store.writeNoteOf('a')).toBeNull();
      });

      it.each([
        ['a refusal', () => refusal('forbidden')],
        ['the network', () => new Error('offline')],
      ])('puts the line back on any other failure: %s', async (_, error) => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);
        lines.failNext(error());

        expect((await store.countExtra('a', 3, 4)).state).toBe('failed');
        expect(store.linesIn(LIST)[0].quantity).toBe(4);
      });

      it('is never a dropped write record (spec 9)', async () => {
        const { store, lines } = await build(
          [line('a', { content: 'Pan de pueblo', quantity: 4 })],
          [provideFakeBrowserFacade(new Map())]
        );
        await store.load(LIST);
        lines.failNext(new NetworkError('c1', 'lines.extra', true));

        expect((await store.countExtra('a', 3, 4)).state).toBe('failed');
        expect(TestBed.inject(DroppedWrites).take(`list:${LIST}`)).toEqual([]);
      });

      it('sends the count unpatched when the line no longer holds what the question was about', async () => {
        const { store, lines, realtime } = await build([
          line('a', { quantity: 4 }),
        ]);
        await store.load(LIST);
        // Somebody raised the line to 5 while the question was open.
        realtime.emit('line.updated', line('a', { quantity: 5, version: 2 }));
        expect(store.linesIn(LIST)[0].quantity).toBe(5);
        lines.holdWrites();

        const counted = store.countExtra('a', 3, 4);
        // No Z drawn over a number nobody asked about: the server decides.
        expect(store.linesIn(LIST)[0].quantity).toBe(5);
        expect(lines.counts).toEqual([{ amount: 3, expect: 4, unit: 'UNIT' }]);
        lines.failNext(refusal('stale_quantity'));
        lines.setServed([line('a', { quantity: 5, version: 2 })]);
        lines.releaseWrites();

        expect((await counted).state).toBe('stale');
        expect(store.linesIn(LIST)[0].quantity).toBe(5);
      });

      it('keeps the count drawn over a realtime update that lands while it is out, and takes the answer', async () => {
        const { store, lines, realtime } = await build([
          line('a', { quantity: 4 }),
        ]);
        await store.load(LIST);
        lines.holdWrites();

        const counted = store.countExtra('a', 3, 4);
        expect(store.linesIn(LIST)[0].quantity).toBe(1);
        // The echo of the raise, older than the count, arrives while it is out.
        realtime.emit('line.updated', line('a', { quantity: 4, version: 2 }));
        expect(store.linesIn(LIST)[0].quantity).toBe(1);
        lines.releaseWrites();

        expect((await counted).state).toBe('counted');
        expect(store.linesIn(LIST)[0]).toEqual(
          expect.objectContaining({ quantity: 1, version: 3 })
        );
      });

      it('lets a save report only a raise of the amount in its own unit (velista 0208, target state 11)', async () => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);

        await store.updateLine('a', { quantity: 6, reportExtra: true });
        await store.updateLine('a', { quantity: 2, reportExtra: true });
        await store.updateLine('a', {
          quantity: 9,
          content: 'Pan',
          confirmMerge: true,
          reportExtra: true,
        });
        await store.updateLine('a', {
          quantity: 1000,
          unit: 'GRAM',
          reportExtra: true,
        });

        expect(lines.updates.map((sent) => sent.reportExtra)).toEqual([
          true,
          undefined,
          undefined,
          undefined,
        ]);
      });

      it('sends nothing for an amount it cannot count', async () => {
        const { store, lines } = await build([line('a', { quantity: 4 })]);
        await store.load(LIST);

        expect((await store.countExtra('a', 0, 4)).state).toBe('failed');
        expect((await store.countExtra('a', 5, 4)).state).toBe('failed');
        expect((await store.countExtra('gone', 1, 4)).state).toBe('failed');
        expect(lines.counts).toEqual([]);
        expect(store.linesIn(LIST)[0].quantity).toBe(4);
      });
    });

    it('writes down a quantity lost to a timeout with no replay', async () => {
      const { store, lines } = await build(
        [line('a', { content: 'Pan de pueblo', quantity: 3 })],
        [provideFakeBrowserFacade(new Map())]
      );
      await store.load(LIST);
      lines.failNext(new TimeoutError());

      await store.addQuantity('a', -2, { reportDropped: true });

      expect(TestBed.inject(DroppedWrites).take(`list:${LIST}`)).toEqual([
        expect.objectContaining({
          args: { name: 'Pan de pueblo', delta: '-2', unit: 'UNIT' },
          replay: null,
        }),
      ]);
    });

    it('writes nothing down for a caller that did not ask, as the line page does not', async () => {
      // Only the list page draws the notice, so only its writes are recorded.
      const { store, lines } = await build(
        [line('a', { quantity: 1 })],
        [provideFakeBrowserFacade(new Map())]
      );
      await store.load(LIST);
      lines.failNext(new NetworkError('c1', 'lines.quantity', true));

      expect((await store.addQuantity('a', 1)).state).toBe('failed');

      expect(TestBed.inject(DroppedWrites).take(`list:${LIST}`)).toEqual([]);
    });

    it('reports overwritten when the server moved further than this write alone', async () => {
      const { store, lines } = await build([line('a', { version: 1 })]);
      await store.load(LIST);
      // Version 3 off a base of 1: somebody else's change landed in between.
      lines.answerNext(line('a', { quantity: 9, version: 3 }));

      const outcome = await store.addQuantity('a', 1);

      expect(outcome.state).toBe('overwritten');
      expect(store.writeNoteOf('a')?.outcome).toBe('overwritten');
    });

    describe('the unit (velista 0182, criterion 7)', () => {
      it('sends the line’s unit with the delta, and adds base units', async () => {
        const { store, lines } = await build([
          line('a', { quantity: 750, unit: 'GRAM' }),
        ]);
        await store.load(LIST);

        const writing = store.addQuantity('a', -250);

        expect(store.linesIn(LIST)[0].quantity).toBe(500);
        await writing;
        expect(lines.units).toEqual(['GRAM']);
      });

      it('sends the line’s unit with an absolute quantity, and none with a rename', async () => {
        const { store, lines } = await build([
          line('a', { quantity: 750, unit: 'GRAM' }),
        ]);
        await store.load(LIST);

        await store.updateLine('a', { quantity: 1000 });
        await store.updateLine('a', { content: 'Bananas' });

        expect(lines.units).toEqual(['GRAM', undefined]);
      });

      it('settles in the line’s unit', async () => {
        const { store, lines } = await build([
          line('a', { quantity: 750, unit: 'GRAM' }),
        ]);
        await store.load(LIST);

        await store.settle('a', 'BOUGHT', { quantity: 250 });

        expect(lines.units).toEqual(['GRAM']);
      });

      it('recovers a line_unit_mismatch as stale_quantity: reads the line again and shows no error', async () => {
        const { store, lines } = await build([
          line('a', { quantity: 2, unit: 'UNIT' }),
        ]);
        await store.load(LIST);
        // Somebody moved the line to grams; the read brings it.
        lines.setServed([
          line('a', { quantity: 750, unit: 'GRAM', version: 3 }),
        ]);
        lines.failNext(
          new GatewayError({
            status: 409,
            code: 'line_unit_mismatch',
            correlationId: 'c1',
            detail: 'This line counts in another unit',
          })
        );

        const outcome = await store.addQuantity('a', 1);

        expect(outcome.state).toBe('overwritten');
        expect(store.writeNoteOf('a')).toBeNull();
        expect(store.linesIn(LIST)[0]).toMatchObject({
          quantity: 750,
          unit: 'GRAM',
        });
        expect(lines.calls.filter((call) => call === 'list')).toHaveLength(2);
      });
    });

    /** The shopper picks the unit, and no code picks it for them (velista `0227`). */
    describe('a line that counts pieces of a product sold by the kilo', () => {
      const loose = (quantity: number) =>
        line('a', { quantity, unit: 'UNIT', itemIds: ['bananas'] });

      it('reads and steps in pieces, from three and from nothing', async () => {
        for (const quantity of [3, 0]) {
          const { store, lines } = await build([loose(quantity)]);
          await store.load(LIST);

          expect(store.linesIn(LIST)[0]).toMatchObject({
            quantity,
            unit: 'UNIT',
          });
          expect(store.forList(LIST)().lines[0].unit).toBe('UNIT');
          await store.addQuantity('a', 1);

          expect(lines.updates).toEqual([]);
          expect(lines.deltas).toEqual([{ delta: 1, unit: 'UNIT' }]);
        }
      });

      it('saves an amount of the detail sheet in pieces', async () => {
        const { store, lines } = await build([loose(3)]);
        await store.load(LIST);

        await store.updateLine('a', { quantity: 5 });

        expect(lines.updates).toEqual([{ quantity: 5, unit: 'UNIT' }]);
      });

      it('sends what one piece weighs only when it changes', async () => {
        const said = { amount: 125, unit: 'GRAM' } as const;
        const { store, lines } = await build([
          { ...loose(3), pieceEstimate: said },
        ]);
        await store.load(LIST);

        const same = await store.updateLine('a', {
          pieceEstimate: { ...said },
        });
        expect(same.state).toBe('succeeded');
        expect(lines.updates).toEqual([]);

        const writing = store.updateLine('a', { pieceEstimate: null });
        expect(store.linesIn(LIST)[0].pieceEstimate).toBeNull();
        await writing;
        expect(lines.updates).toEqual([{ pieceEstimate: null }]);
      });
    });

    describe('what one piece weighs, with writes that overlap (velista 0227)', () => {
      const grams = (amount: number) => ({ amount, unit: 'GRAM' }) as const;
      const ham = (amount: number, version = 1) =>
        line('a', { quantity: 2, pieceEstimate: grams(amount), version });

      /** The store with 125 held, and each write answered by the spec. */
      const opened = async () => {
        const built = await build([ham(125)]);
        const { store, lines } = built;
        await store.load(LIST);
        const out: { land: (answer: Line) => void; fail: () => void }[] = [];
        lines.updateLine = (_lineId, changes) => {
          lines.updates.push({ ...changes });
          return new Promise((resolve, reject) =>
            out.push({
              land: (answer) => resolve({ line: answer, absorbedLineId: null }),
              fail: () => reject(new Error('offline')),
            })
          );
        };
        return {
          ...built,
          out,
          write: (amount: number) =>
            store.updateLine('a', { pieceEstimate: grams(amount) }),
          shown: () => store.linesIn(LIST)[0].pieceEstimate,
        };
      };

      it('puts the old value back when the write fails', async () => {
        const { out, write, shown } = await opened();
        const writing = write(200);
        expect(shown()).toEqual(grams(200));
        out[0].fail();

        expect((await writing).state).toBe('failed');
        expect(shown()).toEqual(grams(125));
      });

      it('sends a change back while the first write is out', async () => {
        const { lines, out, write, shown } = await opened();
        const first = write(200);
        const back = write(125);
        expect(lines.updates).toEqual([
          { pieceEstimate: grams(200) },
          { pieceEstimate: grams(125) },
        ]);

        out[0].land(ham(200, 2));
        await first;
        // The first answer does not draw over the newer write.
        expect(shown()).toEqual(grams(125));
        out[1].land(ham(125, 3));
        await back;
        expect(shown()).toEqual(grams(125));
      });

      it('sends the same value again while the first write can still fail', async () => {
        const { lines, out, write, shown } = await opened();
        const first = write(200);
        const again = write(200);
        expect(lines.updates).toHaveLength(2);

        out[0].fail();
        await first;
        expect(shown()).toEqual(grams(200));
        out[1].land(ham(200, 2));
        expect((await again).state).toBe('succeeded');
        expect(shown()).toEqual(grams(200));
      });

      it.each([
        ['in order', [0, 1]],
        ['the newest first', [1, 0]],
      ])(
        'ends on what the server holds when both fail, %s',
        async (_, order) => {
          const { lines, out, write, shown } = await opened();
          const both = [write(200), write(250)];
          for (const at of order) {
            out[at].fail();
            await both[at];
          }
          expect(shown()).toEqual(grams(125));

          // And 200 is a change again, so it is sent.
          const retry = write(200);
          expect(lines.updates).toHaveLength(3);
          out[2].land(ham(200, 2));
          await retry;
          expect(shown()).toEqual(grams(200));
        }
      );

      it('goes back to the first write when only the second fails', async () => {
        const { out, write, shown } = await opened();
        const both = [write(200), write(250)];
        out[0].land(ham(200, 2));
        await both[0];
        expect(shown()).toEqual(grams(250));
        out[1].fail();
        await both[1];
        expect(shown()).toEqual(grams(200));
      });

      it('keeps a pending value over an echo, and goes back to the echo', async () => {
        const { realtime, out, write, shown } = await opened();
        const both = [write(200), write(250)];
        out[0].fail();
        await both[0];
        // The first write is over and the second still claims the estimate.
        realtime.emit('line.updated', ham(140, 2));
        expect(shown()).toEqual(grams(250));
        out[1].fail();
        await both[1];
        expect(shown()).toEqual(grams(140));
      });

      it('keeps it over an echo when the write carries another field too', async () => {
        const { store, realtime, out, shown } = await opened();
        const writing = store.updateLine('a', {
          pieceEstimate: grams(200),
          favoriteItemId: null,
        });
        realtime.emit('line.updated', ham(125, 2));
        expect(shown()).toEqual(grams(200));
        out[0].land(ham(200, 3));
        await writing;
        expect(shown()).toEqual(grams(200));
      });

      it('is not put back to a guess by another write that fails', async () => {
        const { store, lines, out, write, shown } = await opened();
        const estimate = write(200);
        lines.holdWrites();
        lines.failNext(new Error('offline'));
        const step = store.addQuantity('a', 1);
        out[0].fail();
        await estimate;
        lines.releaseWrites();
        await step;

        expect(store.linesIn(LIST)[0]).toMatchObject({ quantity: 2 });
        expect(shown()).toEqual(grams(125));
      });
    });

    it('shows the server’s value once the write has landed', async () => {
      const { store, lines } = await build([line('a')]);
      await store.load(LIST);
      lines.answerNext(line('a', { content: 'Theirs', version: 3 }));

      await store.addQuantity('a', 1);

      expect(store.linesIn(LIST)[0].content).toBe('Theirs');
    });
  });

  /**
   * Settling, which is **not** optimistic and is the one deliberate exception on this
   * screen (section 5.2).
   *
   * Every other write here is a gesture whose result the person already knows. This
   * one's result is a derivation the server performs over history the client does not
   * hold, so guessing it to save a round trip on a gesture made once per shop would be
   * optimism spent in the wrong place.
   */
  describe('settling a line (section 5.2)', () => {
    it('takes the server’s line and its moved indicators', async () => {
      const { store } = await build([line('a', { quantity: 2 })]);
      await store.load(LIST);

      const result = await store.settle('a', 'BOUGHT', { quantity: 2 });

      expect(result.state).toBe('settled');
      expect(store.linesIn(LIST)[0].quantity).toBe(0);
      expect(store.linesIn(LIST)[0].boughtCount).toBe(1);
      expect(store.linesIn(LIST)[0].lastSettlementOutcome).toBe('BOUGHT');
    });

    it('does not move the row before the server answers', async () => {
      const { store } = await build([line('a', { quantity: 2 })]);
      await store.load(LIST);

      const settling = store.settle('a', 'BOUGHT', { quantity: 2 });

      expect(store.linesIn(LIST)[0].quantity).toBe(2);
      expect(store.writeNoteOf('a')?.outcome).toBe('pending');

      await settling;
    });

    it('leaves a note and moves nothing when it fails', async () => {
      const { store, lines } = await build([line('a', { quantity: 2 })]);
      await store.load(LIST);
      lines.failNext(new Error('offline'));

      const result = await store.settle('a', 'BOUGHT', { quantity: 2 });

      expect(result.state).toBe('failed');
      expect(store.linesIn(LIST)[0].quantity).toBe(2);
      expect(store.writeNoteOf('a')?.outcome).toBe('failed');
    });
  });

  describe('what the store knows about a deleted line (velista plan 0083)', () => {
    it('marks its own delete as its own, even when the event echoes it', async () => {
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);

      await store.deleteLine('a');
      realtime.emit('line.deleted', { id: 'a', listId: LIST });

      expect(store.deletionOf('a')).toBe('mine');
    });

    it('forgets a delete that failed', async () => {
      const { store, lines } = await build([line('a')]);
      await store.load(LIST);
      lines.failNext(new Error('offline'));

      await store.deleteLine('a');

      expect(store.deletionOf('a')).toBeNull();
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['a']);
    });

    it('marks an event for a line it did not remove as somebody else', async () => {
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);

      realtime.emit('line.deleted', { id: 'a', listId: LIST });
      expect(store.deletionOf('a')).toBe('others');

      store.acknowledgeDeletion('a');
      expect(store.deletionOf('a')).toBe('seen');
    });

    it('marks both sides of its own merge as its own', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Milk', position: 1 }),
        line('b', { content: 'Bread', position: 2 }),
      ]);
      await store.load(LIST);
      lines.answerNext(line('a', { content: 'Milk', version: 2 }));
      lines.absorbNext('b');

      await store.updateLine('b', { content: 'Milk', confirmMerge: true });

      expect(store.deletionOf('b')).toBe('mine');
      expect(store.deletionOf('a')).toBeNull();
    });
  });

  describe('an edit that merges two lines (velista plan 0083, section 5)', () => {
    it('removes the absorbed line at once and keeps the survivor', async () => {
      const { store, lines, realtime } = await build([
        line('a', { content: 'Milk', quantity: 2, position: 1 }),
        line('b', { content: 'Bread', quantity: 3, position: 2 }),
      ]);
      await store.load(LIST);
      lines.answerNext(
        line('a', { content: 'Milk', quantity: 5, position: 1, version: 2 })
      );
      lines.absorbNext('b');

      const outcome = await store.updateLine('b', {
        content: 'Milk',
        confirmMerge: true,
      });

      expect(outcome).toEqual(
        expect.objectContaining({ state: 'succeeded', absorbedLineId: 'b' })
      );
      expect(store.linesIn(LIST).map((l) => [l.id, l.quantity])).toEqual([
        ['a', 5],
      ]);

      // The event that follows finds nothing left to remove.
      realtime.emit('line.deleted', { id: 'b', listId: LIST });
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['a']);
    });

    it('hands the refusal out and snaps the row back', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Milk' }),
        line('b', { content: 'Bread' }),
      ]);
      await store.load(LIST);
      const refusal = new GatewayError({
        code: 'line_merge_required',
        status: 409,
        correlationId: 'c',
        details: { otherLineId: 'a', otherContent: 'Milk', otherQuantity: 1 },
      });
      lines.failNext(refusal);

      const outcome = await store.updateLine('b', { content: 'Milk' });

      expect(outcome).toEqual({ state: 'failed', error: refusal });
      expect(store.linesIn(LIST).map((l) => l.content)).toEqual([
        'Milk',
        'Bread',
      ]);
    });
  });

  describe('a merge by id and a taken name (velista 0221, backend 0293)', () => {
    it('passes allowSameName through with the rename', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Milk' }),
        line('b', { content: 'Bread', position: 2 }),
      ]);
      await store.load(LIST);

      const outcome = await store.updateLine('b', {
        content: 'Milk',
        allowSameName: true,
      });

      expect(outcome.state).toBe('succeeded');
      expect(lines.updates).toEqual([{ content: 'Milk', allowSameName: true }]);
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['a', 'b']);
    });

    it('sends both ids, keeps the survivor the answer names and marks the other as mine', async () => {
      const { store, lines, realtime } = await build([
        line('a', { content: 'Milk', quantity: 2, position: 1 }),
        line('b', { content: 'Milk', quantity: 3, position: 2 }),
      ]);
      await store.load(LIST);
      // The line above survives, which is not the line the sheet was about.
      lines.answerNext(line('a', { content: 'Milk', quantity: 5, version: 2 }));
      lines.absorbNext('b');

      const outcome = await store.mergeLines('b', 'a');

      expect(lines.merges).toEqual([{ lineId: 'b', otherLineId: 'a' }]);
      expect(outcome).toEqual(
        expect.objectContaining({
          state: 'succeeded',
          absorbedLineId: 'b',
          line: expect.objectContaining({ id: 'a', quantity: 5 }),
        })
      );
      expect(store.linesIn(LIST).map((l) => [l.id, l.quantity])).toEqual([
        ['a', 5],
      ]);
      expect(store.deletionOf('b')).toBe('mine');
      realtime.emit('line.deleted', { id: 'b', listId: LIST });
      expect(store.deletionOf('b')).toBe('mine');
    });

    it('changes nothing on a refusal and hands the error out', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Milk' }),
        line('b', { content: 'Milk', position: 2 }),
      ]);
      await store.load(LIST);
      const refusal = new GatewayError({
        code: 'line_unit_differs',
        status: 409,
        correlationId: 'c',
      });
      lines.failNext(refusal);

      const outcome = await store.mergeLines('a', 'b');

      expect(outcome).toEqual({ state: 'failed', error: refusal });
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['a', 'b']);
      expect(store.writeNoteOf('a')).toBeNull();
    });

    // The plan's tests 3 and 4 are the sheet's: they need the sheet's queue, and
    // `line-detail-sheet.writes.spec.ts` runs them over this store.
  });

  describe('which writes of a line are out (velista 0221)', () => {
    it('answers at once for a line with no write out', async () => {
      const { store } = await build([line('a')]);
      await store.load(LIST);

      expect(store.isWriting('a')).toBe(false);
      await expect(store.whenWritten('a')).resolves.toBeUndefined();
    });

    it('waits for every write of the line, whoever made it, and runs after the answer is in', async () => {
      const { store, lines } = await build([
        line('a', { quantity: 1, version: 1 }),
      ]);
      await store.load(LIST);
      lines.holdWrites();
      lines.answerNext(line('a', { quantity: 4, version: 2 }));

      const writing = store.addQuantity('a', 1);
      expect(store.isWriting('a')).toBe(true);
      expect(store.isWriting('b')).toBe(false);
      let seen: number | null = null;
      const waited = store.whenWritten('a').then(() => {
        seen = store.linesIn(LIST)[0]?.quantity ?? null;
      });
      await Promise.resolve();
      expect(seen).toBeNull();

      lines.releaseWrites();
      await writing;
      await waited;

      // The answer, not the optimistic 2: the waiter reads the line as it was left.
      expect(seen).toBe(4);
      expect(store.isWriting('a')).toBe(false);
    });

    it('lets the waiter go after a write that failed', async () => {
      const { store, lines } = await build([line('a', { quantity: 1 })]);
      await store.load(LIST);
      lines.holdWrites();
      lines.failNext(new Error('offline'));

      const writing = store.settle('a', 'NOT_AVAILABLE');
      expect(store.isWriting('a')).toBe(true);
      lines.releaseWrites();
      await writing;

      await expect(store.whenWritten('a')).resolves.toBeUndefined();
      expect(store.isWriting('a')).toBe(false);
    });
  });

  describe('the reminder of a line (velista 0231)', () => {
    const AUTOMATIC = { enabled: true, days: null, amount: null };

    it('shows the keys that changed at once, and an echo does not undo them', async () => {
      const { store, lines, realtime } = await build([
        line('a', { reminder: { ...AUTOMATIC, amount: 3 } }),
      ]);
      await store.load(LIST);

      lines.holdWrites();
      const writing = store.updateLine('a', { reminder: { days: 14 } });
      const wanted = { enabled: true, days: 14, amount: 3 };
      expect(store.linesIn(LIST)[0].reminder).toEqual(wanted);

      realtime.emit(
        'line.updated',
        line('a', { quantity: 9, version: 2, reminder: AUTOMATIC })
      );
      expect(store.linesIn(LIST)[0]).toMatchObject({
        reminder: wanted,
        quantity: 9,
      });

      lines.releaseWrites();
      await writing;
    });

    it('puts the old reminder back when the write fails', async () => {
      const { store, lines } = await build([
        line('a', { reminder: AUTOMATIC }),
      ]);
      await store.load(LIST);

      lines.failNext(new Error('offline'));
      const outcome = await store.updateLine('a', {
        reminder: { enabled: false },
      });

      expect(outcome.state).toBe('failed');
      expect(store.linesIn(LIST)[0].reminder).toEqual(AUTOMATIC);
    });
  });

  describe('the category of a line (velista 0225)', () => {
    it('shows a category at once, and an echo does not undo it', async () => {
      const { store, lines, realtime } = await build([line('a')]);
      await store.load(LIST);

      lines.holdWrites();
      const writing = store.updateLine('a', { categoryId: 'cat-1' });
      expect(store.linesIn(LIST)[0].categoryId).toBe('cat-1');

      realtime.emit('line.updated', line('a', { quantity: 9, version: 2 }));
      expect(store.linesIn(LIST)[0]).toMatchObject({
        categoryId: 'cat-1',
        quantity: 9,
      });

      lines.releaseWrites();
      await writing;
    });

    it('puts the old category back when the write fails', async () => {
      const { store, lines } = await build([
        line('a', { categoryId: 'cat-old' }),
      ]);
      await store.load(LIST);

      lines.failNext(new Error('offline'));
      const outcome = await store.updateLine('a', { categoryId: 'cat-1' });

      expect(outcome.state).toBe('failed');
      expect(store.linesIn(LIST)[0].categoryId).toBe('cat-old');
    });
  });

  describe('an event arriving during a write (plan 0004, 7.2 case 3)', () => {
    it('keeps the local value for the field being written and takes the rest', async () => {
      const { store, realtime } = await build([
        line('a', { content: 'Bread', quantity: 1 }),
      ]);
      await store.load(LIST);

      const writing = store.updateLine('a', { content: 'Sourdough' });

      realtime.emit(
        'line.updated',
        line('a', { content: 'Somebody else', quantity: 9, version: 2 })
      );

      // The field being edited keeps the local guess; every other field takes the
      // event. Without this, an echo overwrites a half finished change.
      expect(store.linesIn(LIST)[0].content).toBe('Sourdough');
      expect(store.linesIn(LIST)[0].quantity).toBe(9);

      await writing;
    });

    it('takes the whole record when no overlay claims anything', async () => {
      const { store, realtime } = await build([
        line('a', { content: 'Bread' }),
      ]);
      await store.load(LIST);

      realtime.emit(
        'line.updated',
        line('a', { content: 'Theirs', version: 2 })
      );

      expect(store.linesIn(LIST)[0].content).toBe('Theirs');
    });

    it('ignores an update for a line it does not hold', async () => {
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);

      realtime.emit('line.updated', line('elsewhere', { listId: 'other' }));

      expect(store.linesIn(LIST)).toHaveLength(1);
    });
  });

  describe('a read that lands after a write (plan 0158, item 2)', () => {
    it('keeps the patched line when the read carries an older version', async () => {
      // The catalog's "Use this product": the list page PATCHes the answer and loads
      // its lines in one construction, and a read started before the write committed
      // answers with the old row after it.
      const { store, lines } = await build([line('a', { version: 1 })]);
      await store.load(LIST);

      await store.updateLine('a', { itemIds: ['item-9'] });
      lines.setServed([line('a', { itemIds: [], version: 1 })]);
      await store.load(LIST);

      expect(store.linesIn(LIST)[0].itemIds).toEqual(['item-9']);
      expect(store.linesIn(LIST)[0].version).toBe(2);
    });

    it('keeps the local line while this device is writing to it', async () => {
      const { store, lines } = await build([line('a', { version: 1 })]);
      await store.load(LIST);

      lines.holdWrites();
      const writing = store.updateLine('a', { itemIds: ['item-9'] });
      await store.refresh(LIST);

      expect(store.linesIn(LIST)[0].itemIds).toEqual(['item-9']);

      lines.releaseWrites();
      await writing;
    });

    it('takes a read that is newer than the local line', async () => {
      const { store, lines } = await build([line('a', { version: 1 })]);
      await store.load(LIST);

      await store.updateLine('a', { itemIds: ['item-9'] });
      lines.setServed([line('a', { itemIds: ['item-3'], version: 3 })]);
      await store.refresh(LIST);

      expect(store.linesIn(LIST)[0].itemIds).toEqual(['item-3']);
    });

    it('keeps a patched line past the first page when a later page is older', async () => {
      // A list over one page: the first page replaces the array and drops every line
      // past it, so the later pages must be merged against what stood before.
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
      const { store, lines } = await build();
      lines.setPages([[line('a')], [line('b', { position: 2, version: 1 })]]);
      await store.load(LIST);
      await settle();

      await store.updateLine('b', { itemIds: ['item-9'] });
      lines.setPages([
        [line('a')],
        [line('b', { itemIds: [], position: 2, version: 1 })],
      ]);
      await store.load(LIST);
      await settle();

      expect(store.linesIn(LIST).map((each) => each.id)).toEqual(['a', 'b']);
      expect(store.linesIn(LIST)[1].itemIds).toEqual(['item-9']);
      expect(store.linesIn(LIST)[1].version).toBe(2);
    });

    it('lets the read decide which lines exist', async () => {
      const { store, lines } = await build([line('a'), line('b')]);
      await store.load(LIST);

      lines.setServed([line('b'), line('c')]);
      await store.refresh(LIST);

      expect(store.linesIn(LIST).map((each) => each.id)).toEqual(['b', 'c']);
    });

    it('refuses an event older than the local line', async () => {
      const { store, realtime } = await build([
        line('a', { content: 'Bread', version: 1 }),
      ]);
      await store.load(LIST);
      await store.updateLine('a', { content: 'Sourdough' });

      realtime.emit(
        'line.updated',
        line('a', { content: 'Bread', version: 1 })
      );

      expect(store.linesIn(LIST)[0].content).toBe('Sourdough');
    });
  });

  describe('the other events', () => {
    it('takes a deleted row away without announcing it', async () => {
      const { store, realtime } = await build([line('a'), line('b')]);
      await store.load(LIST);

      realtime.emit('line.deleted', { id: 'a', listId: LIST });

      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['b']);
    });

    it('rewrites the whole order on a reorder', async () => {
      const { store, realtime } = await build([
        line('a', { position: 1 }),
        line('b', { position: 2 }),
      ]);
      await store.load(LIST);

      realtime.emit('line.reordered', {
        listId: LIST,
        orderedLineIds: ['b', 'a'],
      });

      const byId = new Map(store.linesIn(LIST).map((l) => [l.id, l.position]));
      expect(byId.get('b')).toBe(1);
      expect(byId.get('a')).toBe(2);
    });

    it('raises a comment count it already knows', async () => {
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);
      store.recordCommentCount('a', 2);

      realtime.emit('comment.added', {
        id: 'c1',
        lineId: 'a',
        authorUserId: 'user-toni',
        body: 'hi',
        createdAt: new Date().toISOString(),
      });

      expect(store.commentCountOf('a')).toBe(3);
    });

    it('does not invent a count it has never seen', async () => {
      // A read that does not say leaves the count unknown, so starting one at 1 from
      // an event would claim a line with nine comments has one.
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);

      realtime.emit('comment.added', {
        id: 'c1',
        lineId: 'a',
        authorUserId: 'user-toni',
        body: 'hi',
        createdAt: new Date().toISOString(),
      });

      expect(store.commentCountOf('a')).toBeUndefined();
    });

    /**
     * Plan 0018, gap 2. The comments themselves used to be sheet state, so a comment
     * from anybody but the reader moved the count and reached no conversation.
     */
    describe('the conversation itself', () => {
      const comment = (
        id: string,
        overrides: Record<string, unknown> = {}
      ) => ({
        id,
        lineId: 'a',
        authorUserId: 'user-toni',
        body: `body ${id}`,
        createdAt: new Date().toISOString(),
        ...overrides,
      });

      it('puts an arriving comment at the top of a loaded conversation', async () => {
        const { store, realtime } = await build([line('a')]);
        await store.load(LIST);
        store.recordComments('a', [
          {
            id: 'c1',
            lineId: 'a',
            authorUserId: 'me',
            body: 'first',
            createdAt: new Date().toISOString(),
          },
        ]);

        realtime.emit('comment.added', comment('c2'));

        // Newest first, which is the order the endpoint answers in and the sheet draws.
        expect(store.commentsOf('a')?.map((row) => row.id)).toEqual([
          'c2',
          'c1',
        ]);
        // The count follows from the list's length, so the two cannot disagree.
        expect(store.commentCountOf('a')).toBe(2);
      });

      it('shows a comment once when it arrives twice', async () => {
        const { store, realtime } = await build([line('a')]);
        await store.load(LIST);
        store.recordComments('a', []);

        // The reader's own comment: once as the response to the POST, once on the
        // socket. An append rather than an upsert would draw it twice.
        store.addComment(comment('c1'));
        realtime.emit('comment.added', comment('c1'));

        expect(store.commentsOf('a')?.map((row) => row.id)).toEqual(['c1']);
        expect(store.commentCountOf('a')).toBe(1);
      });

      it('leaves a line whose conversation was never opened alone', async () => {
        const { store, realtime } = await build([line('a')]);
        await store.load(LIST);
        store.recordCommentCount('a', 9);

        realtime.emit('comment.added', comment('c1'));

        // Starting a list from an event would show one comment for a line with nine.
        // The count still moves, which is the behaviour that was already right.
        expect(store.commentsOf('a')).toBeUndefined();
        expect(store.commentCountOf('a')).toBe(10);
      });
    });
  });

  describe('the comment count the read carries (plan 0158, item 6)', () => {
    it('records the count of a cold load', async () => {
      const { store } = await build([line('a', { commentCount: 2 })]);

      await store.load(LIST);

      expect(store.commentCountOf('a')).toBe(2);
      expect(store.forList(LIST)().commentCounts.get('a')).toBe(2);
    });

    it('records the count on a refresh and on the pages after the first', async () => {
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
      const { store, lines } = await build();
      lines.setPages([
        [line('a', { commentCount: 1 })],
        [line('b', { position: 2, commentCount: 4 })],
      ]);

      await store.load(LIST);
      await settle();

      expect(store.commentCountOf('b')).toBe(4);

      lines.setServed([line('a', { commentCount: 5 })]);
      await store.refresh(LIST);

      expect(store.commentCountOf('a')).toBe(5);
    });

    it('keeps a known count when an event says null', async () => {
      const { store, realtime } = await build([line('a', { commentCount: 2 })]);
      await store.load(LIST);

      realtime.emit(
        'line.updated',
        line('a', { content: 'Theirs', commentCount: null, version: 2 })
      );

      expect(store.linesIn(LIST)[0].content).toBe('Theirs');
      expect(store.commentCountOf('a')).toBe(2);
    });

    it('keeps the local count when a read does not say', async () => {
      const { store, lines } = await build([line('a', { commentCount: 2 })]);
      await store.load(LIST);

      lines.setServed([line('a', { commentCount: null })]);
      await store.refresh(LIST);
      expect(store.commentCountOf('a')).toBe(2);

      // A server that predates the field leaves it out, which is unknown too.
      lines.setServed([line('a')]);
      await store.refresh(LIST);
      expect(store.commentCountOf('a')).toBe(2);
    });

    it('keeps the count of a line it keeps from the local copy', async () => {
      const { store, lines } = await build([
        line('a', { commentCount: 3, version: 1 }),
      ]);
      await store.load(LIST);
      await store.updateLine('a', { itemIds: ['item-9'] });

      lines.setServed([line('a', { commentCount: 1, version: 1 })]);
      await store.refresh(LIST);

      expect(store.linesIn(LIST)[0].itemIds).toEqual(['item-9']);
      expect(store.commentCountOf('a')).toBe(3);
    });

    it('never lowers a count an event already raised', async () => {
      // Posting a comment does not bump the version of its line, so a read whose
      // count ran before the comment committed can land after the event.
      const { store, lines, realtime } = await build([
        line('a', { commentCount: 2 }),
      ]);
      await store.load(LIST);

      realtime.emit('comment.added', {
        id: 'c3',
        lineId: 'a',
        authorUserId: 'user-toni',
        body: 'hi',
        createdAt: new Date().toISOString(),
      });
      expect(store.commentCountOf('a')).toBe(3);

      lines.setServed([line('a', { commentCount: 2 })]);
      await store.refresh(LIST);

      expect(store.commentCountOf('a')).toBe(3);
    });
  });

  describe('deleting', () => {
    it('takes the row away at once', async () => {
      const { store } = await build([line('a'), line('b')]);
      await store.load(LIST);

      const outcome = await store.deleteLine('a');

      expect(outcome.state).toBe('deleted');
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['b']);
    });

    it('puts it back where it was when the delete fails', async () => {
      const { store, lines } = await build([
        line('a', { position: 1 }),
        line('b', { position: 2 }),
      ]);
      await store.load(LIST);
      lines.failNext(new Error('offline'));

      const outcome = await store.deleteLine('a');

      expect(outcome.state).toBe('failed');
      expect(store.linesIn(LIST).map((l) => l.id)).toEqual(['a', 'b']);
    });
  });

  /**
   * The third indicator (backend plan 0052).
   *
   * Two halves, and the second is the one plan 0051 did not answer: the event moves
   * it for a client that is watching, and the **read** carries it for one that was
   * asleep in a pocket while somebody generated a basket. An indicator that is right
   * only for whoever happened to be connected is worse than absent.
   */
  describe('who is out buying it (backend plan 0052)', () => {
    it('reads the claim off the line rather than waiting for an event', async () => {
      const { store } = await build([
        line('a', { claimed: true, claimedByUserId: 'user-ana' }),
      ]);

      await store.load(LIST);

      expect(store.claimOf('a')).toBe('user-ana');
    });

    it('marks every line one event names, because a run claims them together', async () => {
      // One event per zone rather than one per line (backend plan 0052, section
      // 3.1): a run takes every wanted line of every list it drew from.
      const { store, realtime } = await build([line('a'), line('b')]);
      await store.load(LIST);

      realtime.emit('line.claimChanged', {
        zoneId: 'zone-1',
        claimed: true,
        claimedByUserId: 'user-ana',
        lines: [
          { lineId: 'a', listId: LIST },
          { lineId: 'b', listId: LIST },
        ],
      });

      expect(store.claimOf('a')).toBe('user-ana');
      expect(store.claimOf('b')).toBe('user-ana');
    });

    it('lets go when the trip is over', async () => {
      const { store, realtime } = await build([
        line('a', { claimed: true, claimedByUserId: 'user-ana' }),
      ]);
      await store.load(LIST);

      realtime.emit('line.claimChanged', {
        zoneId: 'zone-1',
        claimed: false,
        claimedByUserId: null,
        lines: [{ lineId: 'a', listId: LIST }],
      });

      expect(store.claimOf('a')).toBeNull();
    });

    it('names nobody for a claim whose owner has left the zone', async () => {
      // Section 6: the line still reads as claimed and there is no name to put on
      // it, so the map that holds names has no entry.
      const { store } = await build([
        line('a', { claimed: true, claimedByUserId: null }),
      ]);

      await store.load(LIST);

      expect(store.claimOf('a')).toBeNull();
      expect(store.linesIn(LIST)[0].claimed).toBe(true);
    });

    it('ignores a line it has never loaded', async () => {
      // There is no row to mark, and the read that eventually brings the line in
      // carries the claim with it.
      const { store, realtime } = await build([line('a')]);
      await store.load(LIST);

      realtime.emit('line.claimChanged', {
        zoneId: 'zone-1',
        claimed: true,
        claimedByUserId: 'user-ana',
        lines: [{ lineId: 'never-seen', listId: LIST }],
      });

      expect(store.claims().size).toBe(0);
    });
  });

  describe('a reconnect (velista 0169)', () => {
    const OTHER = 'list-other';

    /** Load two lists, hold the first, and count the reads from here on. */
    async function twoLists() {
      const built = await build([line('a')]);
      await built.store.load(LIST);
      await built.store.load(OTHER);
      TestBed.tick();
      const read = jest.spyOn(built.lines, 'listLines');
      return { ...built, read };
    }

    async function reconnect(realtime: RealtimeMemory): Promise<void> {
      realtime.setReconnects(1);
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();
    }

    it('reads nothing at construction', async () => {
      const { lines } = await build([line('a')]);
      TestBed.tick();

      expect(lines.calls).toEqual([]);
    });

    it('reads nothing when no list is loaded', async () => {
      const { lines, realtime } = await build([line('a')]);
      TestBed.tick();

      await reconnect(realtime);

      expect(lines.calls).toEqual([]);
    });

    it('reads again only the lists a screen holds, keeping their rows', async () => {
      const { store, realtime, read } = await twoLists();
      store.hold(LIST);

      realtime.setReconnects(1);
      TestBed.tick();
      // No skeleton: the held list stays loaded while its read runs.
      expect(store.stateOf(LIST)).toBe('loaded');
      expect(store.linesIn(LIST)).toHaveLength(1);
      await Promise.resolve();

      expect(read.mock.calls.map(([listId]) => listId)).toEqual([LIST]);
    });

    it('marks the other lists stale, and serves them from the server on the next load', async () => {
      const { store, realtime, read } = await twoLists();
      store.hold(LIST);

      await reconnect(realtime);

      // Stale reads as not read, so a page that loads only what is not held asks.
      expect(store.stateOf(OTHER)).toBe('idle');
      // The rows stay until the read replaces them.
      expect(store.linesIn(OTHER)).toHaveLength(1);
      read.mockClear();

      await store.load(OTHER);

      expect(read.mock.calls.map(([listId]) => listId)).toEqual([OTHER]);
      expect(store.stateOf(OTHER)).toBe('loaded');
    });

    it('stops reading a list once its last holder releases it', async () => {
      const { store, realtime, read } = await twoLists();
      const first = store.hold(LIST);
      const second = store.hold(LIST);
      first();
      second();

      await reconnect(realtime);

      expect(read).not.toHaveBeenCalled();
      expect(store.stateOf(LIST)).toBe('idle');
    });

    it('does not let a second call of one release drop another holder', async () => {
      const { store, realtime, read } = await twoLists();
      const first = store.hold(LIST);
      store.hold(LIST);
      first();
      first();

      await reconnect(realtime);

      expect(read.mock.calls.map(([listId]) => listId)).toEqual([LIST]);
      expect(store.stateOf(LIST)).toBe('loaded');
    });

    it('neither reads again nor marks stale a list whose read did not load', async () => {
      const { store, lines, realtime } = await build([line('a')]);
      const HELD = 'list-held-failed';
      const LOOSE = 'list-loose-failed';
      lines.failNextRead(new Error('offline'));
      await store.load(HELD);
      lines.failNextRead(new Error('offline'));
      await store.load(LOOSE);
      store.hold(HELD);
      TestBed.tick();
      const read = jest.spyOn(lines, 'listLines');

      await reconnect(realtime);

      expect(read).not.toHaveBeenCalled();
      expect(store.stateOf(HELD)).toBe('failed');
      expect(store.stateOf(LOOSE)).toBe('failed');
    });
  });

  describe('a recovered connection (velista 0214)', () => {
    const OTHER = 'list-other';

    async function recover(): Promise<void> {
      const connection = TestBed.inject(ConnectionState);
      connection.reportNetworkFailure();
      connection.reportReachable();
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();
    }

    it('reads nothing when no list was asked for', async () => {
      const { lines } = await build([line('a')]);
      TestBed.tick();

      await recover();

      expect(lines.calls).toEqual([]);
    });

    it('reads the held list again quietly and marks the others stale', async () => {
      const { store, lines } = await build([line('a')]);
      await store.load(LIST);
      await store.load(OTHER);
      store.hold(LIST);
      TestBed.tick();
      const read = jest.spyOn(lines, 'listLines');

      await recover();

      expect(read.mock.calls.map(([listId]) => listId)).toEqual([LIST]);
      expect(store.stateOf(LIST)).toBe('loaded');
      expect(store.stateOf(OTHER)).toBe('idle');
      expect(store.linesIn(OTHER)).toHaveLength(1);
    });

    it('loads again a held list whose read failed, and leaves a loose one', async () => {
      const { store, lines } = await build([line('a')]);
      const HELD = 'list-held-failed';
      const LOOSE = 'list-loose-failed';
      lines.failNextRead(new Error('offline'));
      await store.load(HELD);
      lines.failNextRead(new Error('offline'));
      await store.load(LOOSE);
      store.hold(HELD);
      TestBed.tick();
      const read = jest.spyOn(lines, 'listLines');

      await recover();

      expect(read.mock.calls.map(([listId]) => listId)).toEqual([HELD]);
      expect(store.stateOf(HELD)).toBe('loaded');
      expect(store.linesIn(HELD)).toHaveLength(1);
      expect(store.stateOf(LOOSE)).toBe('failed');
    });
  });

  /**
   * A line that joins the list is drawn first (velista `0223`, tests 3 to 8). "Drawn"
   * is the list order the page sorts by, `inLineOrder`; the store also holds a line
   * it places itself in that order.
   */
  describe('a line that joins the list is drawn first (velista 0223)', () => {
    const drawn = (lines: readonly Line[]) =>
      inLineOrder(lines).map((held) => held.id);
    /** A line as an event carries it: the time as an ISO string (`LineView`). */
    const onWire = (held: Line) => ({
      ...held,
      joinedAt: held.joinedAt.toISOString(),
    });

    it('draws the optimistic row of an add first, and the server row takes its place', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Pan', position: 1 }),
        line('b', { content: 'Huevos', position: 2 }),
        line('c', { content: 'Leche', position: 3 }),
      ]);
      await store.load(LIST);
      lines.holdWrites();

      const adding = store.addLine(LIST, 'Café', 1, ME, ASKS_FIRST);

      const pending = store.linesIn(LIST)[0];
      expect(pending.content).toBe('Café');
      expect(drawn(store.linesIn(LIST))).toEqual([pending.id, 'a', 'b', 'c']);

      lines.releaseWrites();
      await adding;

      expect(store.linesIn(LIST).map((held) => held.id)).toEqual([
        'server-id',
        'a',
        'b',
        'c',
      ]);
      expect(drawn(store.linesIn(LIST))).toEqual(['server-id', 'a', 'b', 'c']);
    });

    it('draws an add first when the newest line is a minute ahead of this clock', async () => {
      const ahead = new Date(Date.now() + 60_000);
      const { store, lines } = await build([
        line('a', { content: 'Pan', joinedAt: ahead }),
        line('b', { content: 'Huevos', position: 2 }),
      ]);
      await store.load(LIST);
      lines.holdWrites();

      const adding = store.addLine(LIST, 'Café', 1, ME, ASKS_FIRST);

      const pending = store.linesIn(LIST)[0];
      expect(pending.content).toBe('Café');
      expect(pending.joinedAt.getTime()).toBe(ahead.getTime() + 1);
      expect(drawn(store.linesIn(LIST))[0]).toBe(pending.id);

      lines.releaseWrites();
      await adding;
    });

    it('draws another person’s new line first when its event comes before any answer', async () => {
      const { store, realtime } = await build([
        line('a', { content: 'Pan', position: 1 }),
        line('b', { content: 'Huevos', position: 2 }),
      ]);
      await store.load(LIST);

      realtime.emit(
        'line.added',
        onWire(line('theirs', { content: 'Café', joinedAt: new Date() }))
      );

      expect(store.linesIn(LIST).map((held) => held.id)).toEqual([
        'theirs',
        'a',
        'b',
      ]);
      expect(drawn(store.linesIn(LIST))).toEqual(['theirs', 'a', 'b']);
    });

    it('patches the join time on a step from 0 to 1, and puts it back when the write fails', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Pan', position: 1 }),
        line('z', { content: 'Sal', quantity: 0, position: 2 }),
      ]);
      await store.load(LIST);
      const before = store.linesIn(LIST)[1].joinedAt;
      lines.holdWrites();
      lines.failNext(new Error('offline'));

      const writing = store.addQuantity('z', 1);

      const raised = store.linesIn(LIST).find((held) => held.id === 'z');
      expect(raised?.quantity).toBe(1);
      expect(raised?.joinedAt.getTime()).toBeGreaterThan(before.getTime());
      expect(drawn(store.linesIn(LIST))).toEqual(['z', 'a']);

      lines.releaseWrites();
      expect((await writing).state).toBe('failed');

      const back = store.linesIn(LIST).find((held) => held.id === 'z');
      expect(back?.quantity).toBe(0);
      expect(back?.joinedAt).toEqual(before);
      expect(drawn(store.linesIn(LIST))).toEqual(['a', 'z']);
    });

    it('patches the join time on an amount set from 0 too', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Pan', position: 1 }),
        line('z', { content: 'Sal', quantity: 0, position: 2 }),
      ]);
      await store.load(LIST);
      lines.holdWrites();

      const writing = store.updateLine('z', { quantity: 3 });

      expect(drawn(store.linesIn(LIST))).toEqual(['z', 'a']);
      // The time is the store's own: no request carries it.
      expect(lines.updates[0]).not.toHaveProperty('joinedAt');

      lines.releaseWrites();
      await writing;
    });

    it('patches no join time on a step from 1 to 2', async () => {
      const { store, lines } = await build([
        line('a', { content: 'Pan', position: 1 }),
        line('b', { content: 'Huevos', quantity: 1, position: 2 }),
      ]);
      await store.load(LIST);
      const before = store.linesIn(LIST)[1].joinedAt;
      lines.holdWrites();

      const writing = store.addQuantity('b', 1);

      const stepped = store.linesIn(LIST).find((held) => held.id === 'b');
      expect(stepped?.quantity).toBe(2);
      expect(stepped?.joinedAt).toEqual(before);
      expect(drawn(store.linesIn(LIST))).toEqual(['a', 'b']);

      lines.releaseWrites();
      await writing;
    });

    it('patches no join time when the undo of a buy brings a line from 0 to 1', async () => {
      const bought = line('b', {
        content: 'Huevos',
        quantity: 0,
        boughtCount: 1,
        lastSettlementOutcome: 'BOUGHT',
        position: 2,
      });
      const { store, realtime } = await build([
        line('a', { content: 'Pan', position: 1 }),
        bought,
      ]);
      await store.load(LIST);

      // The undo is a basket act; this store hears of it as the line's update, which
      // carries the time the server left as it was (backend `0296`, target 4).
      realtime.emit(
        'line.updated',
        onWire(
          line('b', {
            content: 'Huevos',
            quantity: 1,
            boughtCount: 0,
            position: 2,
            version: 2,
          })
        )
      );

      const undone = store.linesIn(LIST).find((held) => held.id === 'b');
      expect(undone?.quantity).toBe(1);
      expect(undone?.joinedAt).toEqual(bought.joinedAt);
      expect(drawn(store.linesIn(LIST))).toEqual(['a', 'b']);
    });
  });
});

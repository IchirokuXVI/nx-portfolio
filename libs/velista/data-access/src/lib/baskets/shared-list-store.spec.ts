import { TestBed } from '@angular/core/testing';
import type {
  Page,
  SharedBasketSummary,
} from '@portfolio/velista/models';
import {
  ConnectionState,
  provideVelistaTesting,
} from '@portfolio/velista/platform';
import { REALTIME_CLIENT } from '../realtime/realtime-client';
import { RealtimeMemory } from '../realtime/realtime-memory';
import {
  BASKET_LIST_SERVICE,
  type BasketListServiceI,
} from './basket-list-service';
import { SharedListStore } from './shared-list-store';

/** The Shared lists tab's store (velista `0085`, section 5, test 7). */

function shared(id: string): SharedBasketSummary {
  return {
    id,
    kind: 'GENERATED',
    name: null,
    status: 'OPEN',
    generatedAt: new Date('2026-08-21T10:00:00.000Z'),
    lineCount: 3,
    settledLineCount: 0,
    boughtLineCount: 0,
    notAvailableLineCount: 0,
    presentCount: 0,
    owner: { userId: 'u-marta', name: 'Marta' },
    sharedAt: new Date('2026-08-21T11:00:00.000Z'),
  };
}

function harness(
  pages: readonly Page<SharedBasketSummary>[],
  /** How many first reads fail before one answers (velista `0214`). */
  failures = 0
) {
  TestBed.resetTestingModule();
  const reads: (string | undefined)[] = [];
  let firstReads = 0;
  let failing = failures;

  const service: Pick<BasketListServiceI, 'listShared'> = {
    listShared: async (cursor?: string) => {
      reads.push(cursor);
      if (cursor === undefined && failing > 0) {
        failing -= 1;
        throw new Error('no response');
      }
      if (cursor === undefined) {
        // Every cursorless read after the first is a refresh, and answers the last page
        // given, which is how a spec says "the listing changed underneath".
        const at = Math.min(firstReads++, pages.length - 1);
        return pages[at] ?? { items: [], nextCursor: null };
      }
      return { items: [shared('older')], nextCursor: null };
    },
  };

  TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting(),
      SharedListStore,
      { provide: BASKET_LIST_SERVICE, useValue: service },
      { provide: REALTIME_CLIENT, useExisting: RealtimeMemory },
    ],
  });

  return {
    store: TestBed.inject(SharedListStore),
    realtime: TestBed.inject(RealtimeMemory),
    reads,
  };
}

describe('SharedListStore', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('reads the first page once, however often it is asked', async () => {
    const { store, reads } = harness([
      { items: [shared('a')], nextCursor: 'c1' },
    ]);

    await store.load();
    await store.load();

    expect(reads).toEqual([undefined]);
    expect(store.lists().map((list) => list.id)).toEqual(['a']);
    expect(store.state()).toBe('loaded');
    expect(store.hasMore()).toBe(true);
    expect(store.pagesLoaded()).toBe(1);
  });

  it('appends the next page on its own cursor', async () => {
    const { store, reads } = harness([
      { items: [shared('a')], nextCursor: 'c1' },
    ]);
    await store.load();

    await store.loadMore();

    expect(reads).toEqual([undefined, 'c1']);
    expect(store.lists().map((list) => list.id)).toEqual(['a', 'older']);
    expect(store.pagesLoaded()).toBe(2);
  });

  it('refreshes once for a burst of shared events, quietly', async () => {
    jest.useFakeTimers();
    const { store, realtime, reads } = harness([
      { items: [shared('a')], nextCursor: null },
      { items: [shared('b'), shared('a')], nextCursor: null },
    ]);
    await store.load();

    realtime.emit('basket.shared', { basketId: 'b' });
    jest.advanceTimersByTime(500);
    realtime.emit('basket.shared', { basketId: 'c' });
    jest.advanceTimersByTime(500);
    realtime.emit('basket.shared', { basketId: 'd' });
    expect(store.state()).toBe('loaded');
    jest.advanceTimersByTime(2000);
    await Promise.resolve();
    await Promise.resolve();

    expect(reads).toEqual([undefined, undefined]);
    expect(store.lists().map((list) => list.id)).toEqual(['b', 'a']);
    // Quiet: no skeleton, and no announcement.
    expect(store.state()).toBe('loaded');
    expect(store.pagesLoaded()).toBe(1);
  });

  it('drops an unshared row at once', async () => {
    jest.useFakeTimers();
    const { store, realtime } = harness([
      { items: [shared('a'), shared('b')], nextCursor: null },
    ]);
    await store.load();

    realtime.emit('basket.unshared', { basketId: 'a' });

    expect(store.lists().map((list) => list.id)).toEqual(['b']);
  });

  it('reads nothing for an event while the tab was never opened', async () => {
    jest.useFakeTimers();
    const { realtime, reads } = harness([{ items: [], nextCursor: null }]);

    realtime.emit('basket.shared', { basketId: 'b' });
    jest.advanceTimersByTime(2000);
    await Promise.resolve();

    expect(reads).toEqual([]);
  });

  describe('a reconnect (velista 0169)', () => {
    it('reads nothing at construction', async () => {
      jest.useFakeTimers();
      const { reads } = harness([{ items: [shared('a')], nextCursor: null }]);
      TestBed.tick();
      jest.advanceTimersByTime(2000);
      await Promise.resolve();

      expect(reads).toEqual([]);
    });

    it('reads nothing before the tab was opened', async () => {
      jest.useFakeTimers();
      const { realtime, reads } = harness([
        { items: [shared('a')], nextCursor: null },
      ]);
      TestBed.tick();

      realtime.setReconnects(1);
      TestBed.tick();
      jest.advanceTimersByTime(2000);
      await Promise.resolve();

      expect(reads).toEqual([]);
    });

    it('reads the first page again, quietly, once the tab was opened', async () => {
      jest.useFakeTimers();
      const { store, realtime, reads } = harness([
        { items: [shared('a')], nextCursor: null },
        { items: [shared('b'), shared('a')], nextCursor: null },
      ]);
      await store.load();
      TestBed.tick();

      realtime.setReconnects(1);
      TestBed.tick();
      jest.advanceTimersByTime(2000);
      await Promise.resolve();
      await Promise.resolve();

      expect(reads).toEqual([undefined, undefined]);
      expect(store.state()).toBe('loaded');
      expect(store.lists().map((list) => list.id)).toEqual(['b', 'a']);
    });
  });

  describe('the connection coming back (velista 0214)', () => {
    /** One rise of `recoveries`: a request got no answer, then one did. */
    function recover(): void {
      const connection = TestBed.inject(ConnectionState);
      connection.reportNetworkFailure();
      connection.reportReachable();
      TestBed.tick();
    }

    it('reads nothing before the tab was opened', async () => {
      jest.useFakeTimers();
      const { reads } = harness([{ items: [shared('a')], nextCursor: null }]);
      TestBed.tick();

      recover();
      jest.advanceTimersByTime(2000);
      await Promise.resolve();

      expect(reads).toEqual([]);
    });

    it('reads a held listing again, quietly', async () => {
      jest.useFakeTimers();
      const { store, reads } = harness([
        { items: [shared('a')], nextCursor: null },
        { items: [shared('b'), shared('a')], nextCursor: null },
      ]);
      await store.load();
      TestBed.tick();

      recover();
      expect(store.state()).toBe('loaded');
      jest.advanceTimersByTime(2000);
      await Promise.resolve();
      await Promise.resolve();

      expect(reads).toEqual([undefined, undefined]);
      expect(store.state()).toBe('loaded');
      expect(store.lists().map((list) => list.id)).toEqual(['b', 'a']);
    });

    it('reads again through its Try again after a first read that failed', async () => {
      jest.useFakeTimers();
      const { store, reads } = harness(
        [{ items: [shared('a')], nextCursor: null }],
        1
      );
      await store.load();
      TestBed.tick();
      expect(store.state()).toBe('failed');

      recover();
      await Promise.resolve();
      await Promise.resolve();

      expect(reads).toEqual([undefined, undefined]);
      expect(store.state()).toBe('loaded');
      expect(store.lists().map((list) => list.id)).toEqual(['a']);
    });
  });
});

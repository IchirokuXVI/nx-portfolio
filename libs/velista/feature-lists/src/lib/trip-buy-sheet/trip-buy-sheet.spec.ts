import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  fakeItemNames,
  fakeLineStore,
  fakeListStore,
  fakeMemberNames,
  NetworkError,
  provideFakeItemNames,
  provideFakeLineStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeSessionStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  TRIP_SERVICE,
  TripMemory,
  TripStore,
} from '@portfolio/velista/data-access';
import type {
  Line,
  ListPermission,
  ShoppingListSummary,
  Trip,
  TripLine,
  TripRow,
} from '@portfolio/velista/models';
import {
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { QuantityStepper } from '@portfolio/velista/ui';
import { BehaviorSubject } from 'rxjs';
import { LineSheetArrival } from './early-presses';
import { TRIP_BUY_CLOSE_MS, TripBuySheet } from './trip-buy-sheet';
import { TripBuySheetEvents } from './trip-buy-sheet-events';

const ZONE_ID = 'zone-1';
const LIST_ID = 'list-1';
const LINE_ID = 'line-milk';
const TRIP_ID = 'set-1';
const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];
const READ_ONLY: readonly ListPermission[] = ['READ'];

const TRIP: Trip = {
  id: TRIP_ID,
  kind: 'SESSION',
  name: null,
  live: false,
  startedAt: new Date(2026, 11, 10, 17),
  lineCount: 1,
  boughtLineCount: 1,
};

const ROW: TripRow = {
  lineId: LINE_ID,
  asked: 3,
  bought: 3,
  left: 0,
  outcome: 'BOUGHT',
  settledByUserId: 'user-ana',
};

const STORY: TripLine = {
  tripId: TRIP_ID,
  kind: 'SESSION',
  startedAt: TRIP.startedAt,
  live: false,
  row: ROW,
  unit: 'UNIT',
  buys: [
    {
      id: 'settle-1',
      outcome: 'BOUGHT',
      quantity: 3,
      unit: 'UNIT',
      settledAt: new Date(2026, 11, 10, 18, 42),
      buyerUserId: 'user-ana',
      itemId: null,
      item: null,
      imageUrl: null,
      unitPriceCents: 95,
      currency: 'EUR',
      paidFor: 1,
      estimated: false,
      shop: null,
    },
  ],
  askChanges: [],
  askChangesTruncated: false,
};

function line(overrides: Partial<Line> = {}): Line {
  return {
    id: LINE_ID,
    listId: LIST_ID,
    content: 'Leche',
    quantity: 0,
    itemIds: [],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    named: true,
    preferredSupermarketId: null,
    position: 1,
    joinedAt: new Date(Date.UTC(2026, 0, 1)),
    approvalStatus: 'APPROVED',
    boughtCount: 1,
    lastSettlementOutcome: 'BOUGHT',
    createdByUserId: 'user-me',
    approvedByUserId: 'user-me',
    version: 1,
    ...overrides,
  };
}

function list(permissions: readonly ListPermission[]): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Compra semanal',
    createdByUserId: 'user-me',
    autoApproveLines: false,
    lineCount: 1,
    wantedCount: 0,
    myPermissions: permissions,
  };
}

interface Options {
  readonly line?: Line;
  readonly permissions?: readonly ListPermission[];
  /** What the read answers: the story, a hold, or a failure. */
  readonly read?: 'story' | 'hold' | 'fail';
  readonly rows?: readonly TripRow[];
  readonly writeOutcome?: 'succeeded' | 'failed';
}

async function render(options: Options = {}) {
  TestBed.resetTestingModule();
  const lines = fakeLineStore({
    lines: [options.line ?? line()],
    writeOutcome: options.writeOutcome,
  });
  const memory = new TripMemory();
  memory.seedTrip(LIST_ID, TRIP, options.rows ?? [ROW]);
  memory.seedTripLine(LIST_ID, STORY);
  let releaseRead: () => void = () => undefined;
  if (options.read === 'hold') {
    const answer = memory.getTripLine.bind(memory);
    jest.spyOn(memory, 'getTripLine').mockImplementation(
      (...args) =>
        new Promise((resolve) => {
          releaseRead = () => resolve(answer(...args));
        })
    );
  } else if (options.read === 'fail') {
    jest.spyOn(memory, 'getTripLine').mockRejectedValue(new Error('network'));
  }
  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const router = {
    navigate: jest.fn().mockResolvedValue(true),
    createUrlTree: jest.fn((commands: string[], extras: unknown) => ({
      commands,
      extras,
    })),
    serializeUrl: jest.fn((tree: { commands: string[] }) => tree.commands[0]),
  };
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    kind: 'session',
    tripId: TRIP_ID,
    lineId: LINE_ID,
  });
  const trips = {
    live: signal<readonly Trip[]>([]),
    past: signal<readonly Trip[]>([TRIP]),
    rowsOf: () => options.rows ?? [ROW],
  };

  await TestBed.configureTestingModule({
    imports: [TripBuySheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeLineStore(lines),
      provideFakeListStore(
        fakeListStore({
          lists: [list(options.permissions ?? ADMIN)],
          state: 'loaded',
        })
      ),
      provideFakeMemberNames(fakeMemberNames({ 'user-ana': 'Ana' })),
      provideFakeItemNames(fakeItemNames({ items: [] })),
      provideFakeSessionStore('REGISTERED', { userId: 'user-me' }),
      { provide: REALTIME_CLIENT, useValue: new RealtimeMemory() },
      { provide: TRIP_SERVICE, useValue: memory },
      { provide: TripStore, useValue: trips },
      { provide: SheetNavigation, useValue: sheets },
      { provide: Router, useValue: router },
      { provide: RokuLocaleStore, useValue: { locale: signal('es') } },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: new BehaviorSubject(map),
          snapshot: { paramMap: map, queryParams: {}, parent: null },
          parent: null,
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(TripBuySheet);
  await settle(fixture);
  return {
    fixture,
    lines,
    sheets,
    memory,
    release: async () => {
      releaseRead();
      await settle(fixture);
    },
  };
}

/**
 * Let the read and the writes answer, then draw. Microtasks only, so it works under
 * fake timers too: the memory service answers without a timer.
 */
async function settle(fixture: ComponentFixture<TripBuySheet>): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    fixture.detectChanges();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

function host(fixture: ComponentFixture<TripBuySheet>): HTMLElement {
  return fixture.nativeElement as HTMLElement;
}

function addButton(fixture: ComponentFixture<TripBuySheet>) {
  return host(fixture).querySelector<HTMLButtonElement>(
    'lib-trip-buy-add .add'
  );
}

function stepper(fixture: ComponentFixture<TripBuySheet>): QuantityStepper {
  return fixture.debugElement.query(By.directive(QuantityStepper))
    .componentInstance as QuantityStepper;
}

afterEach(() => {
  jest.useRealTimers();
});

describe('TripBuySheet (velista 0222)', () => {
  it('draws the story once the read answers', async () => {
    const { fixture } = await render();

    expect(host(fixture).querySelector('ol.story')).not.toBeNull();
    expect(fixture.componentInstance.read().state).toBe('loaded');
  });

  // Target 15: the stepper and the button stay in view while the story scrolls,
  // which they do only in the shell's footer and not in its scrolling body.
  it('puts the stepper and the button in the footer, out of the scrolling story', async () => {
    const { fixture } = await render();

    const footer = host(fixture).querySelector('.sheet-footer');
    expect(footer?.querySelector('lib-trip-buy-add')).not.toBeNull();
    expect(
      host(fixture).querySelector('.sheet-body lib-trip-buy-add')
    ).toBeNull();
    expect(
      host(fixture).querySelector('.sheet-body lib-trip-buy')
    ).not.toBeNull();
  });

  // Test 5, through the sheet: the trip's amount, from the page's row at once.
  it('starts the stepper at what the trip bought, before the read answers', async () => {
    const { fixture, release } = await render({
      read: 'hold',
      rows: [{ ...ROW, bought: 2, asked: 4 }],
    });

    expect(fixture.componentInstance.read().state).toBe('loading');
    expect(host(fixture).querySelector('.story-placeholder')).not.toBeNull();
    expect(stepper(fixture).value()).toBe(2);
    expect(addButton(fixture)).not.toBeNull();
    await release();
  });

  // A cold arrival: the page holds no row, so nothing says the amount until the read.
  describe('with no row on the page yet', () => {
    it('makes the button wait, then starts at what the trip bought', async () => {
      const { fixture, lines, release } = await render({
        read: 'hold',
        rows: [],
      });
      const spy = jest.spyOn(lines, 'addQuantity');

      expect(fixture.componentInstance.waiting()).toBe(true);
      expect(addButton(fixture)?.getAttribute('aria-busy')).toBe('true');
      addButton(fixture)?.click();
      expect(spy).not.toHaveBeenCalled();

      await release();

      expect(fixture.componentInstance.waiting()).toBe(false);
      expect(addButton(fixture)?.getAttribute('aria-busy')).toBeNull();
      expect(stepper(fixture).value()).toBe(3);
      addButton(fixture)?.click();
      expect(spy).toHaveBeenCalledWith(LINE_ID, 3, { reportDropped: true });
    });

    it('works at one step once the read failed (target 11)', async () => {
      const { fixture, lines } = await render({ read: 'fail', rows: [] });
      const spy = jest.spyOn(lines, 'addQuantity');

      expect(fixture.componentInstance.waiting()).toBe(false);
      expect(stepper(fixture).value()).toBe(1);
      addButton(fixture)?.click();
      expect(spy).toHaveBeenCalledWith(LINE_ID, 1, { reportDropped: true });
    });

    it('never moves an amount the reader touched while it waited', async () => {
      const { fixture, release } = await render({ read: 'hold', rows: [] });

      fixture.componentInstance.typed.set(2);
      fixture.detectChanges();
      expect(fixture.componentInstance.waiting()).toBe(false);
      await release();

      expect(fixture.componentInstance.amount()).toBe(2);
    });
  });

  it('keeps an amount the reader chose when the read answers', async () => {
    const { fixture, release } = await render({ read: 'hold' });

    fixture.componentInstance.typed.set(5);
    await release();

    expect(fixture.componentInstance.amount()).toBe(5);
  });

  // Test 6: the line at 0, at 2, and changed by somebody else while open.
  describe('what the list holds now (test 6)', () => {
    it('says nothing about the list with the line at 0', async () => {
      const { fixture } = await render({ line: line({ quantity: 0 }) });

      expect(host(fixture).querySelector('.on-list')).toBeNull();
      expect(addButton(fixture)?.textContent).toContain('list.tripBuy.add');
    });

    it('says how many are on it with the line at 2, and adds "más"', async () => {
      const { fixture } = await render({ line: line({ quantity: 2 }) });

      expect(host(fixture).querySelector('.on-list')?.textContent).toContain(
        'list.tripBuy.onList'
      );
      expect(addButton(fixture)?.textContent).toContain('list.tripBuy.addMore');
    });

    it('follows the list when somebody else changes the line', async () => {
      const { fixture, lines } = await render({ line: line({ quantity: 0 }) });

      lines.set([line({ quantity: 4 })]);
      fixture.detectChanges();

      expect(fixture.componentInstance.add()?.onList).toBe(4);
      expect(host(fixture).querySelector('.on-list')).not.toBeNull();
    });
  });

  // Test 7: one press, one write, and the sheet closes 600 ms later.
  it('raises the line once for two fast presses, and closes after 600 ms', async () => {
    jest.useFakeTimers();
    const { fixture, lines, sheets } = await render();
    const added = jest.fn();
    TestBed.inject(TripBuySheetEvents).listen({ added, failed: jest.fn() });
    const spy = jest.spyOn(lines, 'addQuantity');

    addButton(fixture)?.click();
    addButton(fixture)?.click();
    fixture.detectChanges();
    await Promise.resolve();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(LINE_ID, 3, { reportDropped: true });
    expect(addButton(fixture)?.textContent).toContain('list.tripBuy.added');
    expect(added).toHaveBeenCalledWith(LINE_ID);
    expect(sheets.dismiss).not.toHaveBeenCalled();

    jest.advanceTimersByTime(TRIP_BUY_CLOSE_MS);

    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    expect(sheets.dismiss).toHaveBeenCalledWith(
      `/velista/es/zones/${ZONE_ID}/lists/${LIST_ID}`
    );
  });

  // Target 16: from the press until the sheet is gone, nothing answers.
  it('answers nothing else once the button was pressed', async () => {
    const { fixture, sheets } = await render();

    addButton(fixture)?.click();
    fixture.detectChanges();
    host(fixture).querySelector<HTMLButtonElement>('.see')?.click();

    expect(sheets.leaveTo).not.toHaveBeenCalled();
    expect(fixture.componentInstance.locked()).toBe(true);
  });

  // Test 8: a failed write is said on the page; the store has put the amount back.
  it('tells the page when the write fails', async () => {
    const { fixture } = await render({ writeOutcome: 'failed' });
    const failed = jest.fn();
    TestBed.inject(TripBuySheetEvents).listen({ added: jest.fn(), failed });

    addButton(fixture)?.click();
    await settle(fixture);

    // With what it failed with, so the page says why (plan 0228).
    expect(failed).toHaveBeenCalledWith(LINE_ID, expect.any(NetworkError));
  });

  // Test 9 and target 17.
  it('draws no stepper and no button without DECIDE, and keeps the link', async () => {
    const { fixture } = await render({ permissions: READ_ONLY });

    expect(host(fixture).querySelector('lib-trip-buy-add')).toBeNull();
    expect(host(fixture).querySelector('.see')).not.toBeNull();
  });

  it('draws no button for a rejected line', async () => {
    const { fixture } = await render({
      line: line({ approvalStatus: 'REJECTED' }),
    });

    expect(host(fixture).querySelector('lib-trip-buy-add')).toBeNull();
  });

  // Test 10 and decision 3 of the build: a failed read, the button still adds.
  it('still adds after a failed read, and tries the read again', async () => {
    const { fixture, lines, memory } = await render({ read: 'fail' });
    const spy = jest.spyOn(lines, 'addQuantity');

    expect(host(fixture).querySelector('.failed')).not.toBeNull();
    addButton(fixture)?.click();
    expect(spy).toHaveBeenCalledWith(LINE_ID, 3, { reportDropped: true });

    (memory.getTripLine as jest.Mock).mockRestore();
    fixture.componentInstance.retry();
    await settle(fixture);
    expect(fixture.componentInstance.read().state).toBe('loaded');
  });

  it('says the line is gone when the trip is not there, with the notice of the line sheet', async () => {
    const { fixture, memory } = await render({ read: 'hold' });
    memory.removeTrip(LIST_ID, 'SESSION', TRIP_ID);
    (memory.getTripLine as jest.Mock).mockRestore();

    fixture.componentInstance.retry();
    await settle(fixture);

    expect(host(fixture).querySelector('lib-line-gone-notice')).not.toBeNull();
    expect(host(fixture).querySelector('lib-trip-buy-add')).toBeNull();
  });

  // Targets 18 and 19: the link replaces this sheet and marks the arrival.
  it('replaces itself with the line sheet, marking it for the early press guard', async () => {
    const { fixture, sheets } = await render();
    const arrival = TestBed.inject(LineSheetArrival);
    let marked = false;
    sheets.leaveTo.mockImplementation(async () => {
      marked = arrival.take();
    });

    host(fixture).querySelector<HTMLButtonElement>('.see')?.click();
    await settle(fixture);

    expect(sheets.leaveTo).toHaveBeenCalledWith(
      `/velista/es/zones/${ZONE_ID}/lists/${LIST_ID}/sheet/lines/${LINE_ID}/detail`
    );
    expect(marked).toBe(true);
    expect(arrival.take()).toBe(false);
  });

  // A navigation the router cancelled or replaced without throwing: the sheet stays,
  // and it must not stay locked.
  it('answers again when the way to the line sheet did not happen', async () => {
    const { fixture, sheets } = await render();

    host(fixture).querySelector<HTMLButtonElement>('.see')?.click();
    await settle(fixture);

    expect(sheets.leaveTo).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.locked()).toBe(false);
    host(fixture).querySelector<HTMLButtonElement>('.see')?.click();
    await settle(fixture);
    expect(sheets.leaveTo).toHaveBeenCalledTimes(2);
  });
});

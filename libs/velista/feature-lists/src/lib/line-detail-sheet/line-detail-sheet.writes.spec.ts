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
  fakeListStore,
  fakeMemberNames,
  LINE_SERVICE,
  LineStore,
  Mutations,
  NetworkError,
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineReminderStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeSessionStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  type LineServiceI,
} from '@portfolio/velista/data-access';
import type {
  Line,
  ListPermission,
  ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  BrowserFacade,
  fakeBrowserFacade,
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { QuantityStepper } from '@portfolio/velista/ui';
import { BehaviorSubject } from 'rxjs';
import { LineDetailSheet } from './line-detail-sheet';

/**
 * The sheet over the **real** `LineStore`, with a service whose every write waits for
 * the spec to answer it (velista `0221`, targets 9 and the plan's tests 3 and 4).
 *
 * The store double of the main spec patches and answers by itself, and keeps no
 * version and no snapshot, so two writes that overlap and two that wait for each
 * other look the same through it. What goes wrong when they overlap is the real
 * store's: a failed write puts back the line it read as it started, and an answer two
 * versions ahead reads as somebody else's change.
 */

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
const LINE_ID = 'ln-1';
const ME = 'user-me';
const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];

/** A line with no product, so the store has no unit of a product to correct it to. */
function line(overrides: Partial<Line> = {}): Line {
  return {
    id: LINE_ID,
    listId: LIST_ID,
    content: 'Milk',
    quantity: 2,
    unit: 'UNIT',
    itemIds: [],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    preferredSupermarketId: null,
    categoryId: null,
    named: true,
    position: 1,
    joinedAt: new Date(Date.UTC(2026, 0, 1)),
    approvalStatus: 'APPROVED',
    boughtCount: 0,
    lastSettlementOutcome: null,
    claimed: false,
    claimedByUserId: null,
    createdByUserId: ME,
    approvedByUserId: ME,
    version: 1,
    ...overrides,
  };
}

function list(): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Weekly shop',
    createdByUserId: ME,
    autoApproveLines: false,
    lineCount: 1,
    wantedCount: 1,
    myPermissions: ADMIN,
  };
}

/** One write the service holds until the spec answers it. */
interface HeldCall {
  readonly kind: 'quantity' | 'raise' | 'update' | 'settle';
  readonly lineId: string;
  readonly args: Record<string, unknown>;
  answered: boolean;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/** A service that reads the seed and holds every write until it is answered. */
function heldService(seed: readonly Line[]) {
  const calls: HeldCall[] = [];
  const take = (
    kind: HeldCall['kind'],
    lineId: string,
    args: Record<string, unknown>
  ): Promise<never> =>
    new Promise((resolve, reject) => {
      calls.push({
        kind,
        lineId,
        args,
        answered: false,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });

  const service = {
    listLines: async () => ({ items: seed, nextCursor: null }),
    listSettlements: async () => ({ items: [], nextCursor: null }),
    addQuantity: (lineId: string, delta: number) =>
      take('quantity', lineId, { delta }),
    raiseReportingExtra: (lineId: string, delta: number) =>
      take('raise', lineId, { delta }),
    updateLine: (lineId: string, changes: Record<string, unknown>) =>
      take('update', lineId, changes),
    settle: (lineId: string, outcome: string) =>
      take('settle', lineId, { outcome }),
  } as unknown as LineServiceI;

  /** The first write of this kind still out. */
  const out = (kind: HeldCall['kind']): HeldCall => {
    const call = calls.find(
      (candidate) => candidate.kind === kind && !candidate.answered
    );
    if (call === undefined) {
      throw new Error(`no ${kind} write is out`);
    }
    call.answered = true;
    return call;
  };

  return {
    service,
    calls,
    kinds: () => calls.map((call) => call.kind),
    /** Answer the write out of this kind with the line as the server holds it. */
    answer: (kind: HeldCall['kind'], answered: Line) => {
      const call = out(kind);
      call.resolve(
        kind === 'quantity'
          ? answered
          : kind === 'raise'
            ? { line: answered, extra: null }
            : kind === 'update'
              ? { line: answered, absorbedLineId: null }
              : {
                  line: answered,
                  settlement: {
                    id: 'settlement-1',
                    lineId: answered.id,
                    outcome: 'NOT_AVAILABLE',
                    quantity: 0,
                    unit: answered.unit,
                    itemId: null,
                    settledAt: new Date(),
                    settledByUserId: ME,
                  },
                }
      );
    },
    fail: (kind: HeldCall['kind'], error: unknown) => out(kind).reject(error),
  };
}

async function render(seed: readonly Line[] = [line()]): Promise<{
  fixture: ComponentFixture<LineDetailSheet>;
  store: LineStore;
  server: ReturnType<typeof heldService>;
}> {
  TestBed.resetTestingModule();
  const server = heldService(seed);
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });

  await TestBed.configureTestingModule({
    imports: [LineDetailSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      Mutations,
      LineStore,
      { provide: LINE_SERVICE, useValue: server.service },
      { provide: REALTIME_CLIENT, useValue: new RealtimeMemory() },
      provideFakeListStore(fakeListStore({ lists: [list()], state: 'loaded' })),
      provideFakeMemberNames(fakeMemberNames({})),
      provideFakeLineReminderStore(),
      provideFakeItemNames(fakeItemNames({ items: [] })),
      provideFakeSessionStore('REGISTERED'),
      provideFakeCategoryStore(),
      { provide: BrowserFacade, useValue: fakeBrowserFacade(new Map()) },
      {
        provide: SheetNavigation,
        useValue: {
          dismiss: jest.fn().mockResolvedValue(undefined),
          leaveTo: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: Router,
        useValue: {
          navigate: jest.fn().mockResolvedValue(true),
          navigateByUrl: jest.fn().mockResolvedValue(true),
        },
      },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: new BehaviorSubject(map),
          snapshot: { paramMap: map, parent: null },
          parent: null,
        },
      },
    ],
  }).compileComponents();

  const store = TestBed.inject(LineStore);
  await store.load(LIST_ID);

  const fixture = TestBed.createComponent(LineDetailSheet);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, store, server };
}

/** Let every answered write run on, then draw. */
async function settle(
  fixture: ComponentFixture<LineDetailSheet>
): Promise<void> {
  for (let turn = 0; turn < 3; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  fixture.detectChanges();
}

function rename(fixture: ComponentFixture<LineDetailSheet>, to: string): void {
  const input = fixture.nativeElement.querySelector(
    '#line-detail-name'
  ) as HTMLInputElement;
  input.value = to;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
  );
  fixture.detectChanges();
}

/** A press of the sheet's stepper to `to`, written at once as the beat would. */
function stepTo(fixture: ComponentFixture<LineDetailSheet>, to: number): void {
  fixture.debugElement
    .query(By.directive(QuantityStepper))
    .triggerEventHandler('stepped', {
      from: fixture.componentInstance.amount(),
      to,
      repeat: false,
    });
  fixture.componentInstance.runs.flush(LINE_ID);
  fixture.detectChanges();
}

function button(
  fixture: ComponentFixture<LineDetailSheet>,
  key: string
): HTMLButtonElement | undefined {
  return (
    [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[]
  ).find((candidate) => candidate.textContent?.includes(key));
}

describe('LineDetailSheet over the real LineStore: one write of a line at a time (velista 0221)', () => {
  it('3. keeps the saved amount when the rename after it fails', async () => {
    const { fixture, store, server } = await render();

    stepTo(fixture, 3);
    rename(fixture, 'Oat milk');
    await settle(fixture);
    // The rename waits for the answer of the amount.
    expect(server.kinds()).toEqual(['raise']);

    // Somebody else's delta landed too: the server holds 6.
    server.answer('raise', line({ quantity: 6, version: 2 }));
    await settle(fixture);
    expect(server.kinds()).toEqual(['raise', 'update']);
    server.fail('update', new NetworkError('c1', 'lines.write'));
    await settle(fixture);

    expect(store.linesIn(LIST_ID)[0]).toEqual(
      expect.objectContaining({ content: 'Milk', quantity: 6, version: 2 })
    );
    expect(fixture.componentInstance.amount()).toBe(6);
    expect(fixture.componentInstance.writeError()).toMatchObject({
      kind: 'name',
      copy: { kind: 'retry' },
    });
  });

  it('4. reads no change by somebody else after two writes of the sheet in a row', async () => {
    const { fixture, store, server } = await render();

    stepTo(fixture, 3);
    rename(fixture, 'Oat milk');
    await settle(fixture);
    server.answer('raise', line({ quantity: 3, version: 2 }));
    await settle(fixture);
    server.answer(
      'update',
      line({ content: 'Oat milk', quantity: 3, version: 3 })
    );
    await settle(fixture);

    expect(store.writeNoteOf(LINE_ID)).toBeNull();
    expect(fixture.componentInstance.writeError()).toBeNull();
    expect(fixture.componentInstance.saveState()).toBe('saved');
    expect(store.linesIn(LIST_ID)[0]).toEqual(
      expect.objectContaining({ content: 'Oat milk', quantity: 3 })
    );
  });

  describe("a write the row's open run left out as it opened the sheet", () => {
    it('makes the rename wait for its answer, so it reads no change by somebody else', async () => {
      const { fixture, store, server } = await render();
      // `ListPage.openLine` flushes the row's run with the store, outside the queue.
      void store.addQuantity(LINE_ID, 1);

      rename(fixture, 'Oat milk');
      await settle(fixture);
      expect(server.kinds()).toEqual(['quantity']);

      server.answer('quantity', line({ quantity: 3, version: 2 }));
      await settle(fixture);
      expect(server.kinds()).toEqual(['quantity', 'update']);
      server.answer(
        'update',
        line({ content: 'Oat milk', quantity: 3, version: 3 })
      );
      await settle(fixture);

      expect(store.writeNoteOf(LINE_ID)).toBeNull();
      expect(store.linesIn(LIST_ID)[0]).toEqual(
        expect.objectContaining({ content: 'Oat milk', quantity: 3 })
      );
    });

    it('makes "They did not have it" spin until it is answered', async () => {
      const { fixture, store, server } = await render();
      void store.addQuantity(LINE_ID, 1);

      button(fixture, 'list.detail.notAvailable')?.click();
      await settle(fixture);
      expect(fixture.componentInstance.waitingFor()).toBe('notAvailable');
      expect(server.kinds()).toEqual(['quantity']);

      server.answer('quantity', line({ quantity: 3, version: 2 }));
      await settle(fixture);
      expect(fixture.componentInstance.waitingFor()).toBeNull();
      expect(server.kinds()).toEqual(['quantity', 'settle']);
      server.answer(
        'settle',
        line({
          quantity: 3,
          version: 3,
          lastSettlementOutcome: 'NOT_AVAILABLE',
        })
      );
      await settle(fixture);
    });
  });
});

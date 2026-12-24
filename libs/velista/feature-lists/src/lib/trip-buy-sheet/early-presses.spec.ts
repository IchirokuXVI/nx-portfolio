import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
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
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineReminderStore,
  provideFakeLineStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeSessionStore,
  REALTIME_CLIENT,
  RealtimeMemory,
} from '@portfolio/velista/data-access';
import {
  AUTOMATIC_REMINDER,
  type Line,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  BrowserFacade,
  fakeBrowserFacade,
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { BehaviorSubject } from 'rxjs';
import { LineDetailSheet } from '../line-detail-sheet/line-detail-sheet';
import { EARLY_PRESS_WINDOW_MS, LineSheetArrival } from './early-presses';

const ZONE_ID = 'zone-1';
const LIST_ID = 'list-1';
const LINE_ID = 'line-1';

const LINE: Line = {
  id: LINE_ID,
  listId: LIST_ID,
  content: 'Leche',
  quantity: 2,
  itemIds: [],
  productGroupId: null,
  groupItemIds: [],
  favoriteItemId: null,
  categoryId: null,
  reminder: AUTOMATIC_REMINDER,
  named: true,
  preferredSupermarketId: null,
  position: 1,
  joinedAt: new Date(Date.UTC(2026, 0, 1)),
  approvalStatus: 'APPROVED',
  boughtCount: 0,
  lastSettlementOutcome: null,
  createdByUserId: 'user-me',
  approvedByUserId: 'user-me',
  version: 1,
};

const LIST: ShoppingListSummary = {
  id: LIST_ID,
  zoneId: ZONE_ID,
  name: 'Compra semanal',
  createdByUserId: 'user-me',
  autoApproveLines: false,
  lineCount: 1,
  wantedCount: 1,
  myPermissions: ['READ', 'WRITE', 'DECIDE', 'MANAGE'],
};

let clock = 0;

/** The real line sheet, opened from an old buy or not (velista 0222, target 19). */
async function render(fromOldBuy: boolean): Promise<{
  fixture: ComponentFixture<LineDetailSheet>;
  sheets: { dismiss: jest.Mock; leaveTo: jest.Mock };
}> {
  TestBed.resetTestingModule();
  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });
  await TestBed.configureTestingModule({
    imports: [LineDetailSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeLineStore(
        fakeLineStore({ lines: [LINE], settlements: { [LINE_ID]: [] } })
      ),
      provideFakeListStore(fakeListStore({ lists: [LIST], state: 'loaded' })),
      provideFakeMemberNames(fakeMemberNames({})),
      provideFakeLineReminderStore(),
      provideFakeItemNames(fakeItemNames({ items: [] })),
      provideFakeSessionStore('REGISTERED'),
      provideFakeCategoryStore(),
      { provide: REALTIME_CLIENT, useValue: new RealtimeMemory() },
      { provide: BrowserFacade, useValue: fakeBrowserFacade(new Map()) },
      { provide: SheetNavigation, useValue: sheets },
      {
        provide: Router,
        useValue: {
          navigate: jest.fn().mockResolvedValue(true),
          navigateByUrl: jest.fn().mockResolvedValue(true),
        },
      },
      { provide: RokuLocaleStore, useValue: { locale: signal('es') } },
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

  if (fromOldBuy) {
    TestBed.inject(LineSheetArrival).mark();
  }
  const fixture = TestBed.createComponent(LineDetailSheet);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, sheets };
}

/** A tap as a finger makes it: pointer, touch and mouse down, up, then the click. */
function tap(target: HTMLElement): void {
  for (const type of ['pointerdown', 'mousedown']) {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 })
    );
  }
  for (const type of ['pointerup', 'mouseup']) {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 })
    );
  }
  target.dispatchEvent(
    new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
  );
}

/** A control of the line sheet, and a spy on its own listener. */
function control(fixture: ComponentFixture<LineDetailSheet>): {
  button: HTMLButtonElement;
  heard: jest.Mock;
} {
  const button = (
    fixture.nativeElement as HTMLElement
  ).querySelector<HTMLButtonElement>('lib-sheet-shell button');
  if (button === null) {
    throw new Error('the line sheet drew no button');
  }
  const heard = jest.fn();
  button.addEventListener('click', heard);
  return { button, heard };
}

beforeEach(() => {
  clock = 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  jest.restoreAllMocks();
});

// Test 11.
describe('the line sheet opened from an old buy (velista 0222, target 19)', () => {
  it('ignores a press that starts in its first 400 ms', async () => {
    const { fixture } = await render(true);
    const { button, heard } = control(fixture);

    clock += EARLY_PRESS_WINDOW_MS - 50;
    tap(button);

    expect(heard).not.toHaveBeenCalled();
  });

  it('answers a press that starts after 400 ms', async () => {
    const { fixture } = await render(true);
    const { button, heard } = control(fixture);

    clock += EARLY_PRESS_WINDOW_MS + 1;
    tap(button);

    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('swallows a press whose click comes after the window, and only that one', async () => {
    const { fixture } = await render(true);
    const { button, heard } = control(fixture);

    clock += 100;
    button.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    );
    clock += EARLY_PRESS_WINDOW_MS;
    button.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    );
    expect(heard).not.toHaveBeenCalled();

    tap(button);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('answers a tap after the window when a drag that started inside it made no click', async () => {
    const { fixture } = await render(true);
    const { button, heard } = control(fixture);

    // A drag: a start inside the window, an end, and no click.
    clock += 100;
    for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend']) {
      button.dispatchEvent(
        new Event(type, { bubbles: true, cancelable: true })
      );
    }

    clock += 600;
    tap(button);

    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('swallows the late mouse echo of a touch that started in the window', async () => {
    const { fixture } = await render(true);
    const { button, heard } = control(fixture);

    clock += 100;
    for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend']) {
      button.dispatchEvent(
        new Event(type, { bubbles: true, cancelable: true })
      );
    }
    clock += EARLY_PRESS_WINDOW_MS;
    for (const type of ['mousedown', 'mouseup', 'click']) {
      button.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 })
      );
    }

    expect(heard).not.toHaveBeenCalled();
  });

  it('takes a key at once: a keyboard click has no pointer start', async () => {
    const { fixture } = await render(true);
    const { button, heard } = control(fixture);

    button.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
    );

    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('ignores nothing when it opened any other way', async () => {
    const { fixture } = await render(false);
    const { button, heard } = control(fixture);

    tap(button);

    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('takes the mark once, and not after it went stale', () => {
    const arrival = new LineSheetArrival();

    arrival.mark(0);
    expect(arrival.take(500)).toBe(true);
    expect(arrival.take(600)).toBe(false);

    arrival.mark(0);
    expect(arrival.take(5000)).toBe(false);
  });
});

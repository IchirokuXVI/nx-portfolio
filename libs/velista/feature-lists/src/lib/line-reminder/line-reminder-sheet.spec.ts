import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  fakeLineReminderStore,
  fakeLineStore,
  fakeListStore,
  GatewayError,
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineReminderStore,
  provideFakeLineStore,
  provideFakeListStore,
} from '@portfolio/velista/data-access';
import {
  AUTOMATIC_REMINDER,
  QUANTITY_STEP_QUIET_MS,
  type Line,
  type LineReminder,
  type ListPermission,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import {
  DaysStepper,
  QuantityStepper,
  SheetShell,
} from '@portfolio/velista/ui';
import { of } from 'rxjs';
import { LineReminderSheet } from './line-reminder-sheet';

/** The pane of velista `0231`, section 3, at the DOM. */

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
const LINE_ID = 'ln-1';
const LIST_URL = `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}`;

const CALCULATED: LineReminder = {
  calculatedDays: 10,
  calculatedAmount: 2,
  purchases: 4,
  daysSinceBought: 3,
  stopped: false,
};

function line(overrides: Partial<Line> = {}): Line {
  return {
    id: LINE_ID,
    listId: LIST_ID,
    content: 'Milk',
    quantity: 0,
    unit: 'UNIT',
    pieceEstimate: null,
    itemIds: [],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    preferredSupermarketId: null,
    categoryId: null,
    reminder: AUTOMATIC_REMINDER,
    position: 1,
    joinedAt: new Date(0),
    approvalStatus: 'APPROVED',
    boughtCount: 4,
    lastSettlementOutcome: null,
    claimed: false,
    named: true,
    claimedByUserId: null,
    createdByUserId: 'user-me',
    approvedByUserId: null,
    version: 1,
    ...overrides,
  };
}

async function drain(
  fixture: ComponentFixture<LineReminderSheet>
): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    fixture.detectChanges();
    for (let tick = 0; tick < 12; tick += 1) {
      await Promise.resolve();
    }
  }
  fixture.detectChanges();
}

async function render(
  options: {
    line?: Partial<Line>;
    calculated?: LineReminder | null;
    permissions?: readonly ListPermission[];
    overLinePage?: boolean;
  } = {}
) {
  TestBed.resetTestingModule();
  const lines = fakeLineStore({ lines: [line(options.line)], state: 'loaded' });
  const reminders = fakeLineReminderStore(
    options.calculated === null
      ? {}
      : { [LINE_ID]: options.calculated ?? CALCULATED }
  );
  const sheets = { dismiss: jest.fn().mockResolvedValue(undefined) };
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });
  await TestBed.configureTestingModule({
    imports: [LineReminderSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeLineStore(lines),
      provideFakeLineReminderStore(reminders),
      provideFakeItemNames(),
      provideFakeCategoryStore(),
      provideFakeListStore(
        fakeListStore({
          lists: [
            {
              id: LIST_ID,
              zoneId: ZONE_ID,
              name: 'Weekly shop',
              myPermissions: options.permissions ?? ['READ', 'WRITE'],
            } as unknown as ShoppingListSummary,
          ],
          state: 'loaded',
        })
      ),
      { provide: SheetNavigation, useValue: sheets },
      { provide: Router, useValue: { navigateByUrl: jest.fn() } },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(map),
          snapshot: {
            paramMap: map,
            parent: null,
            data: options.overLinePage === true ? { overLinePage: true } : {},
          },
          parent: null,
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(LineReminderSheet);
  document.body.appendChild(fixture.nativeElement);
  await drain(fixture);

  const host = fixture.nativeElement as HTMLElement;
  const days = () =>
    fixture.debugElement.query(By.directive(DaysStepper))
      .componentInstance as DaysStepper;
  const amount = () =>
    fixture.debugElement.query(By.directive(QuantityStepper))
      .componentInstance as QuantityStepper;
  return {
    fixture,
    host,
    lines,
    reminders,
    sheets,
    days,
    amount,
    plus: (stepper: 'days' | 'quantity') =>
      host.querySelector(`lib-${stepper}-stepper .plus`) as HTMLButtonElement,
    toggle: () => host.querySelector('input[role=switch]') as HTMLInputElement,
    links: () => [...host.querySelectorAll<HTMLButtonElement>('.who .link')],
    note: (kind: 'days' | 'amount') =>
      host.querySelector(`.${kind}-note`)?.textContent?.trim(),
    writes: () =>
      lines.calls.flatMap((call) =>
        call.kind === 'update' ? [call.reminder] : []
      ),
    beat: async () => {
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      await drain(fixture);
    },
    settle: () => drain(fixture),
  };
}

describe('LineReminderSheet (velista 0231)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    document.body.replaceChildren();
    jest.useRealTimers();
  });

  it('opens on the calculated values, with the focus on the title', async () => {
    const pane = await render();

    expect(pane.days().value()).toBe(10);
    expect(pane.amount().value()).toBe(2);
    expect(pane.note('days')).toBe('list.reminder.autoTime');
    expect(pane.note('amount')).toBe('list.reminder.autoAmount');
    expect(pane.links()).toHaveLength(0);
    expect(pane.toggle().checked).toBe(true);
    expect(document.activeElement?.textContent?.trim()).toBe('Milk');
  });

  it('writes the time once after the beat, and the link gives it back (criterion 3)', async () => {
    const pane = await render();

    pane.plus('days').click();
    pane.plus('days').click();
    await pane.settle();
    expect(pane.note('days')).toBe('list.reminder.byHand');
    expect(pane.links()).toHaveLength(1);
    expect(pane.writes()).toEqual([]);

    await pane.beat();
    expect(pane.writes()).toEqual([{ days: 12 }]);
    expect(pane.days().value()).toBe(12);

    pane.links()[0].click();
    await pane.settle();
    expect(pane.writes()).toEqual([{ days: 12 }, { days: null }]);
    expect(pane.days().value()).toBe(10);
    expect(pane.note('days')).toBe('list.reminder.autoTime');
    expect(pane.links()).toHaveLength(0);
    // The link the press removed had the focus.
    expect(document.activeElement?.id).toBe('line-reminder-title');
  });

  it('does the same for the amount (criterion 4)', async () => {
    const pane = await render();

    pane.plus('quantity').click();
    await pane.settle();
    expect(pane.note('amount')).toBe('list.reminder.handAmount');
    await pane.beat();
    expect(pane.writes()).toEqual([{ amount: 3 }]);

    pane.links()[0].click();
    await pane.settle();
    expect(pane.writes()).toEqual([{ amount: 3 }, { amount: null }]);
    expect(pane.amount().value()).toBe(2);
  });

  it('sends both values of one beat as one write', async () => {
    const pane = await render();

    pane.plus('days').click();
    pane.plus('quantity').click();
    await pane.beat();

    expect(pane.writes()).toEqual([{ days: 11, amount: 3 }]);
  });

  it('switched off, disables both and keeps their values (criterion 5)', async () => {
    const pane = await render({
      line: { reminder: { enabled: true, days: 14, amount: 3 } },
    });

    pane.toggle().click();
    await pane.settle();

    expect(pane.writes()).toEqual([{ enabled: false }]);
    expect(pane.days().value()).toBe(14);
    expect(pane.amount().value()).toBe(3);
    expect(pane.plus('days').disabled).toBe(true);
    expect(pane.amount().locked()).toBe(true);
    expect(
      pane.host.querySelector('lib-quantity-stepper')?.closest('[inert]')
    ).not.toBeNull();
    expect(pane.links().every((link) => link.disabled)).toBe(true);
    expect(pane.host.querySelectorAll('.block.is-off')).toHaveLength(2);
    // The switch and the explanation stay usable.
    expect(pane.toggle().disabled).toBe(false);
    expect(
      (pane.host.querySelector('.how') as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it('gives a reader every control disabled, and writes nothing (criterion 6)', async () => {
    const pane = await render({
      permissions: ['READ'],
      line: { reminder: { enabled: true, days: 14, amount: 3 } },
    });

    expect(pane.toggle().disabled).toBe(true);
    expect(pane.plus('days').disabled).toBe(true);
    expect(pane.amount().locked()).toBe(true);
    expect(pane.links().map((link) => link.disabled)).toEqual([true, true]);
    // The reminder is on, so its words keep their tone.
    expect(pane.host.querySelector('.is-off')).toBeNull();

    pane.toggle().click();
    pane.plus('days').click();
    pane.plus('quantity').click();
    pane.fixture.componentInstance.setEnabled(false);
    await pane.beat();
    expect(pane.writes()).toEqual([]);
  });

  it('with no calculated time asks for one, and starts at a week (F4)', async () => {
    const pane = await render({
      calculated: { ...CALCULATED, calculatedDays: null },
    });
    expect(pane.days().value()).toBeNull();
    expect(pane.note('days')).toBe('list.reminder.few');

    pane.plus('days').click();
    await pane.beat();
    expect(pane.writes()).toEqual([{ days: 7 }]);
  });

  it('claims nothing about the buys while the read is out, and opens up when it fails', async () => {
    const pane = await render({ calculated: null });
    expect(pane.note('days')).toBe('list.reminder.autoTime');
    expect(pane.plus('days').disabled).toBe(true);

    pane.reminders.fail();
    await pane.settle();
    expect(pane.note('days')).toBe('list.reminder.autoTime');
    expect(pane.plus('days').disabled).toBe(false);
  });

  it('puts a refused change back, says why, and offers no second try', async () => {
    const pane = await render();
    pane.lines.answerNextUpdate({
      state: 'failed',
      error: new GatewayError({
        code: 'validation_failed',
        status: 400,
        correlationId: 'c-1',
      }),
    });

    pane.plus('days').click();
    await pane.beat();

    expect(pane.days().value()).toBe(10);
    expect(pane.note('days')).toBe('list.reminder.autoTime');
    const alert = pane.host.querySelector('[role=alert]');
    expect(alert?.textContent).toContain('list.error.refused');
    expect(alert?.querySelector('button')).toBeNull();

    // The next change takes the sentence away.
    pane.plus('days').click();
    await pane.settle();
    expect(pane.host.querySelector('[role=alert]')).toBeNull();
  });

  it('keeps a newer press over the answer of an older write', async () => {
    const pane = await render();
    pane.lines.holdWrites();
    pane.plus('days').click();
    await pane.beat();
    pane.plus('days').click();
    await pane.settle();
    pane.lines.releaseWrites();
    await pane.settle();
    expect(pane.days().value()).toBe(12);

    await pane.beat();
    expect(pane.writes()).toEqual([{ days: 11 }, { days: 12 }]);
    expect(pane.days().value()).toBe(12);
  });

  it('says nothing of a failure that a newer write got past', async () => {
    const pane = await render();
    pane.lines.answerNextUpdate({ state: 'failed', error: null });
    pane.lines.holdWrites();
    pane.plus('days').click();
    await pane.beat();
    pane.plus('days').click();
    await pane.settle();

    // The first write fails while the second is waiting for its beat.
    pane.lines.releaseWrites();
    await pane.settle();
    expect(pane.host.querySelector('[role=alert]')).toBeNull();

    await pane.beat();
    expect(pane.writes()).toEqual([{ days: 11 }, { days: 12 }]);
    expect(pane.host.querySelector('[role=alert]')).toBeNull();
    expect(pane.days().value()).toBe(12);
  });

  it('takes a failure away once a write queued after it succeeds', async () => {
    const pane = await render();
    pane.lines.answerNextUpdate({ state: 'failed', error: null });
    pane.lines.holdWrites();
    pane.plus('days').click();
    await pane.beat();
    pane.plus('quantity').click();
    await pane.beat();

    pane.lines.releaseWrites();
    await pane.settle();

    expect(pane.writes()).toEqual([{ days: 11 }, { amount: 3 }]);
    expect(pane.host.querySelector('[role=alert]')).toBeNull();
  });

  it.each([
    ['2', []],
    ['5', [{ amount: 5 }]],
  ])(
    'closes over a typed amount of %s, and writes it only when it differs',
    async (typed, writes) => {
      const pane = await render();
      const field = pane.host.querySelector(
        'lib-quantity-stepper input'
      ) as HTMLInputElement;
      field.value = typed;
      field.dispatchEvent(new Event('input'));

      await pane.fixture.componentInstance.dismiss();
      await pane.settle();

      expect(pane.writes()).toEqual(writes);
    }
  );

  it('opens the explanation from a disclosure that starts closed', async () => {
    const pane = await render();
    const how = pane.host.querySelector('.how') as HTMLButtonElement;
    const text = pane.host.querySelector('#line-reminder-how') as HTMLElement;
    expect(how.getAttribute('aria-expanded')).toBe('false');
    expect(text.hidden).toBe(true);

    how.click();
    await pane.settle();
    expect(how.getAttribute('aria-expanded')).toBe('true');
    expect(text.hidden).toBe(false);
    expect(text.textContent).toContain('list.reminder.how1');
    expect(text.textContent).toContain('list.reminder.how2');
  });

  it('goes back to the line sheet over the list, sending what is pending', async () => {
    const pane = await render();
    pane.plus('days').click();
    await pane.fixture.componentInstance.dismiss();
    await pane.settle();

    expect(pane.writes()).toEqual([{ days: 11 }]);
    expect(pane.sheets.dismiss).toHaveBeenCalledWith(
      `${LIST_URL}/sheet/lines/${LINE_ID}/detail`
    );
  });

  it('goes back to the line page over it', async () => {
    const pane = await render({ overLinePage: true });
    pane.fixture.debugElement
      .query(By.directive(SheetShell))
      .componentInstance.dismiss.emit();
    await pane.settle();

    expect(pane.sheets.dismiss).toHaveBeenCalledWith(
      `${LIST_URL}/lines/${LINE_ID}`
    );
  });

  it('sends what is pending when it goes away without a dismiss', async () => {
    const pane = await render();
    pane.plus('days').click();
    pane.fixture.destroy();
    for (let tick = 0; tick < 12; tick += 1) {
      await Promise.resolve();
    }

    expect(pane.writes()).toEqual([{ days: 11 }]);
  });

  it('draws a line of an older gateway as automatic (criterion 8)', async () => {
    const pane = await render({
      line: { reminder: undefined as unknown as Line['reminder'] },
    });

    expect(pane.toggle().checked).toBe(true);
    expect(pane.note('days')).toBe('list.reminder.autoTime');
  });
});

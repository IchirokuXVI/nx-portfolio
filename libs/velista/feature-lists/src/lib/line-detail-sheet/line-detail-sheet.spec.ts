import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  boughtShopRecord,
  fakeCategoryStore,
  fakeItemNames,
  fakeLineStore,
  fakeListStore,
  fakeMemberNames,
  GatewayError,
  NetworkError,
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineReminderStore,
  provideFakeLineStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeSessionStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  type FakeCategoryStore,
  type FakeIdentity,
  type FakeItemNames,
} from '@portfolio/velista/data-access';
import {
  NAME_QUIET_MS,
  QUANTITY_STEP_QUIET_MS,
  type BasketShop,
  type CatalogItem,
  type CategoryNode,
  type Line,
  type LineSettlement,
  type ListPermission,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  BrowserFacade,
  fakeBrowserFacade,
  PIECE_ASKED_STATE,
  provideVelistaTesting,
  SheetNavigation,
  StorageKeys,
} from '@portfolio/velista/platform';
import {
  ExtraAskHost,
  PieceField,
  QuantityStepper,
  SheetShell,
} from '@portfolio/velista/ui';
import { BehaviorSubject } from 'rxjs';
import { LineDetailSheet } from './line-detail-sheet';
import { LineSheetEvents } from './line-sheet-events';

/**
 * The sheet, at the DOM, for the four things velista plan `0047` puts on it.
 *
 * The selector's own spec covers what the sheet **says**; this covers what reaches the
 * screen: names that came from the service rather than from a fixture, a failure that
 * is drawn as a failure and never as "no products", and the row's indicators on the
 * header.
 */

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
const LINE_ID = 'ln-1';
const ME = 'user-me';

const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];
/** `content` scope on an approved line: a writer who cannot decide. */
const WRITER: readonly ListPermission[] = ['READ', 'WRITE'];
const READ_ONLY: readonly ListPermission[] = ['READ'];

const MILK: CatalogItem = {
  id: 'item-milk-a',
  quantityStep: null,
  name: { es: 'Leche entera', en: 'Whole milk' },
  brand: 'Hacendado',
  size: 1,
  unit: 'LITER',
  productGroupId: null,
  approxWeight: null,
};

const DAIRY: CategoryNode = {
  id: 'cat-dairy',
  parentId: null,
  slug: 'dairy',
  name: { en: 'Dairy', es: 'Lácteos' },
  position: 1,
  itemCount: 4,
};

function line(overrides: Partial<Line> = {}): Line {
  return {
    id: LINE_ID,
    listId: LIST_ID,
    content: 'Milk',
    quantity: 2,
    itemIds: ['item-milk-a'],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    named: true,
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
    createdByUserId: ME,
    approvedByUserId: ME,
    version: 1,
    ...overrides,
  };
}

function list(
  permissions: readonly ListPermission[] = ADMIN,
  autoApproveLines = false
): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Weekly shop',
    createdByUserId: ME,
    autoApproveLines,
    lineCount: 1,
    wantedCount: 1,
    myPermissions: permissions,
  };
}

interface Options {
  readonly lines?: readonly Line[];
  readonly itemNames?: FakeItemNames;
  readonly settlements?: Readonly<Record<string, readonly LineSettlement[]>>;
  readonly claims?: Readonly<Record<string, string>>;
  readonly permissions?: readonly ListPermission[];
  readonly autoApproveLines?: boolean;
  readonly commentCount?: number;
  readonly state?: 'loading' | 'loaded';
  /** This device's storage, for the remembered shop (velista `0114`). */
  readonly storage?: Map<string, string>;
  /** Opened by "How much does one weigh?" under a row (velista `0227`). */
  readonly pieceAsked?: boolean;
  /** The category tree, holding the one root by default. */
  readonly categories?: FakeCategoryStore;
  readonly identity?: FakeIdentity;
}

async function render(options: Options = {}): Promise<{
  fixture: ComponentFixture<LineDetailSheet>;
  itemNames: FakeItemNames;
  sheets: { dismiss: jest.Mock; leaveTo: jest.Mock };
  lines: ReturnType<typeof fakeLineStore>;
  realtime: RealtimeMemory;
  router: { navigate: jest.Mock; navigateByUrl: jest.Mock };
  /** Each time the weight field took the caret. */
  focused: jest.SpyInstance;
}> {
  TestBed.resetTestingModule();
  jest.restoreAllMocks();
  const focused = jest.spyOn(PieceField.prototype, 'focusField');

  const lines = fakeLineStore({
    lines: options.lines ?? [line()],
    state: options.state ?? 'loaded',
    settlements: options.settlements ?? { [LINE_ID]: [] },
    claims: options.claims,
  });
  if (options.commentCount !== undefined) {
    lines.recordCommentCount(LINE_ID, options.commentCount);
  }
  const realtime = new RealtimeMemory();
  const router = {
    navigate: jest.fn().mockResolvedValue(true),
    navigateByUrl: jest.fn().mockResolvedValue(true),
    currentNavigation: () =>
      options.pieceAsked ? { extras: { state: PIECE_ASKED_STATE } } : null,
  };

  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const itemNames = options.itemNames ?? fakeItemNames({ items: [MILK] });
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });
  // A subject, so a navigation to another line of the same route can be played the way
  // the router plays it: the component is reused and only the parameters change.
  const params = new BehaviorSubject(map);
  const snapshot = { paramMap: map, parent: null };
  sheets.leaveTo.mockImplementation(async (url: string) => {
    const lineId = /\/lines\/([^/]+)\/detail$/.exec(url)?.[1];
    if (lineId !== undefined) {
      const next = convertToParamMap({
        zoneId: ZONE_ID,
        listId: LIST_ID,
        lineId,
      });
      snapshot.paramMap = next;
      params.next(next);
    }
  });

  await TestBed.configureTestingModule({
    imports: [LineDetailSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeLineStore(lines),
      provideFakeListStore(
        fakeListStore({
          lists: [list(options.permissions ?? ADMIN, options.autoApproveLines)],
          state: 'loaded',
        })
      ),
      provideFakeMemberNames(fakeMemberNames({ 'user-ana': 'Ana' })),
      provideFakeLineReminderStore(),
      provideFakeItemNames(itemNames),
      provideFakeSessionStore(options.identity ?? 'REGISTERED'),
      provideFakeCategoryStore(
        options.categories ?? fakeCategoryStore([DAIRY])
      ),
      { provide: REALTIME_CLIENT, useValue: realtime },
      {
        provide: BrowserFacade,
        useValue: fakeBrowserFacade(options.storage ?? new Map()),
      },
      { provide: SheetNavigation, useValue: sheets },
      { provide: Router, useValue: router },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: params,
          snapshot,
          parent: null,
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(LineDetailSheet);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();

  return { fixture, itemNames, sheets, lines, realtime, router, focused };
}

/** Let every awaited promise settle, then draw. */
async function settle(
  fixture: ComponentFixture<LineDetailSheet>
): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
  // The writes of the line go one after another (velista `0221`), each a few
  // promises deep: a macrotask lets every one of them answer.
  await new Promise((resolve) => setTimeout(resolve, 0));
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

const nameField = (
  fixture: ComponentFixture<LineDetailSheet>
): HTMLInputElement | null =>
  fixture.nativeElement.querySelector('#line-detail-name');

/** The Save button, which velista `0221` took away. */
const saveButton = (
  fixture: ComponentFixture<LineDetailSheet>
): HTMLButtonElement | null => fixture.nativeElement.querySelector('.save');

/** "Saving" and "Saved" at the end of the label's line (velista `0221`, target 11). */
const saveState = (
  fixture: ComponentFixture<LineDetailSheet>
): HTMLElement | null => fixture.nativeElement.querySelector('.save-state');

function type(fixture: ComponentFixture<LineDetailSheet>, value: string): void {
  const input = nameField(fixture) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

/** Enter in the name field, which writes it now. */
function enter(fixture: ComponentFixture<LineDetailSheet>): void {
  nameField(fixture)?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
  );
  fixture.detectChanges();
}

/** Leaving the name field, which writes it. */
function blur(fixture: ComponentFixture<LineDetailSheet>): void {
  nameField(fixture)?.dispatchEvent(new Event('blur'));
  fixture.detectChanges();
}

/** One press of the stepper to `to`, into the line's open run. */
function moveReel(
  fixture: ComponentFixture<LineDetailSheet>,
  to: number
): void {
  const reel = fixture.debugElement.query(By.directive(QuantityStepper));
  reel.triggerEventHandler('stepped', {
    from: fixture.componentInstance.amount(),
    to,
    repeat: false,
  });
  fixture.detectChanges();
}

/** The quiet beat ends: the open run is written. */
function writeRun(fixture: ComponentFixture<LineDetailSheet>): void {
  fixture.componentInstance.runs.flush(LINE_ID);
  fixture.detectChanges();
}

type LineCall = ReturnType<typeof fakeLineStore>['calls'][number];

const quantities = (calls: readonly LineCall[]) =>
  calls.filter((call) => call.kind === 'quantity');

const updates = (calls: readonly LineCall[]) =>
  calls.filter((call) => call.kind === 'update');

function button(
  fixture: ComponentFixture<LineDetailSheet>,
  key: string
): HTMLButtonElement | undefined {
  return (
    [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[]
  ).find((candidate) => candidate.textContent?.includes(key));
}

function mergeRefusal(): GatewayError {
  return new GatewayError({
    code: 'line_merge_required',
    status: 409,
    correlationId: 'c',
    details: { otherLineId: 'ln-2', otherContent: 'Bread', otherQuantity: 3 },
  });
}

/**
 * What reached the DOM, as **keys**.
 *
 * The testing translator emits the key rather than a sentence and interpolates
 * nothing, so a spec asserting on English would be asserting on the translator. Every
 * question here is "was this drawn", which a key answers exactly; the one question that
 * is about a value, the product's name, is asked of the view model instead.
 */
const textOf = (fixture: ComponentFixture<LineDetailSheet>): string =>
  fixture.nativeElement.textContent ?? '';

/** A 409 with the sentence the server wrote, which this app has no words for. */
function refusedWrite(): GatewayError {
  return new GatewayError({
    code: 'conflict',
    status: 409,
    correlationId: 'c',
    serverMessage: 'Esta línea ya no admite cambios.',
  });
}

describe('LineDetailSheet', () => {
  it('asks the service for the line products, once, as a set', async () => {
    // One request for the set rather than one per product, which is the acceptance
    // criterion the batch route exists for.
    const { itemNames } = await render({
      lines: [line({ itemIds: ['item-milk-a', 'item-milk-b'] })],
    });

    expect(itemNames.asked).toEqual([['item-milk-a', 'item-milk-b']]);
  });

  it('names the product from the service, not from a fixture', async () => {
    const { fixture } = await render();

    // The name is a value rather than a key, so it is asked of the view model: the
    // testing translator interpolates nothing, and `products.one` reaches the DOM
    // without its argument whatever the argument is.
    expect(fixture.componentInstance.detail()?.productsArgs).toEqual({
      name: 'Whole milk',
    });
  });

  it('says the names could not be loaded, and never that the line has no products', async () => {
    // The defect this plan is about, at the DOM. A failed lookup used to take the
    // template's empty branch and tell the reader their line carried nothing.
    const { fixture } = await render({
      itemNames: fakeItemNames({ items: [], failed: ['item-milk-a'] }),
    });

    const text = textOf(fixture);
    expect(text).toContain('list.detail.namesFailed');
    expect(text).not.toContain('list.page.noProducts');
    expect(text).not.toContain('list.detail.products.none');
    // The count survives the failure, because the count is a fact about the line.
    expect(text).toContain('list.detail.products.unnamed');
  });

  it('says nothing about names on a line that genuinely has no products', async () => {
    const { fixture } = await render({ lines: [line({ itemIds: [] })] });

    const text = textOf(fixture);
    expect(text).toContain('list.detail.products.none');
    expect(text).not.toContain('list.detail.namesFailed');
  });

  it('shows the same indicators as the row it opened from', async () => {
    // A settled line: at zero with a purchase on record, which is what the row draws
    // "bought" from. The header used to be passed `[]` and drew nothing at all.
    const { fixture } = await render({
      lines: [line({ quantity: 0, boughtCount: 1 })],
    });

    expect(textOf(fixture)).toContain('line.indicator.bought');
    expect(fixture.componentInstance.detail()?.indicators).toEqual(['bought']);
  });

  it('draws no indicators on an ordinary line', async () => {
    const { fixture } = await render();

    expect(textOf(fixture)).not.toContain('line.indicator.');
  });

  it('names who is out buying it, as the row does', async () => {
    const { fixture } = await render({ claims: { [LINE_ID]: 'user-ana' } });

    expect(textOf(fixture)).toContain('line.indicator.claimedBy');
    expect(fixture.componentInstance.detail()?.claimedBy).toBe('Ana');
  });

  describe('every how long the line is remembered (velista 0231)', () => {
    it('is a fact that opens the pane over the list, and no rate is drawn', async () => {
      const { fixture, router } = await render({
        lines: [line({ reminder: { enabled: false, days: 14, amount: 3 } })],
      });
      const fact = fixture.nativeElement.querySelector(
        'button.fact-open'
      ) as HTMLButtonElement;

      expect(fact.closest('.fact')?.textContent).toContain('list.reminder.row');
      expect(fact.textContent).toContain('list.reminder.never');
      expect(fixture.nativeElement.textContent).not.toContain(
        'list.detail.rate'
      );

      fact.click();
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/sheet/lines/${LINE_ID}/reminder`
      );
    });

    it('describes the button with the sentence under the label, when there is one', async () => {
      const describedBy = async (days: number | null) => {
        const { fixture } = await render({
          lines: [line({ reminder: { enabled: true, days, amount: null } })],
        });
        const host = fixture.nativeElement as HTMLElement;
        const id = host
          .querySelector('button.fact-open')
          ?.getAttribute('aria-describedby');
        return id == null ? null : host.querySelector(`#${id}`)?.textContent;
      };

      expect((await describedBy(14))?.trim()).toBe('list.reminder.byHand');
      expect(await describedBy(null)).toBeNull();
    });
  });

  describe('the category of a line with no product (velista 0225)', () => {
    const FREE = { itemIds: [] };
    const row = (
      fixture: ComponentFixture<LineDetailSheet>
    ): HTMLButtonElement | null =>
      fixture.nativeElement.querySelector('button.category');

    it('says No category and opens the sheet over the list, pushed', async () => {
      const { fixture, router } = await render({ lines: [line(FREE)] });

      expect(row(fixture)?.textContent).toContain('list.page.category');
      expect(row(fixture)?.textContent).toContain('list.page.categoryNone');

      row(fixture)?.click();
      await settle(fixture);
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/sheet/lines/${LINE_ID}/category`
      );
    });

    it('names the root the line is in, once the tree is read', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: DAIRY.id })],
        categories,
      });

      expect(categories.ensured()).toBe(1);
      expect(row(fixture)?.textContent).not.toContain('list.page.categoryNone');

      categories.land([DAIRY]);
      await settle(fixture);
      expect(row(fixture)?.textContent).toContain('Dairy');
    });

    it('says Unknown category for an id the tree does not hold, once it is read', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: 'deleted' })],
        categories,
      });
      expect(row(fixture)?.textContent).not.toContain(
        'list.page.categoryUnknown'
      );

      categories.land([DAIRY]);
      await settle(fixture);
      expect(row(fixture)?.textContent).toContain('list.page.categoryUnknown');
      expect(row(fixture)?.textContent).not.toContain('list.page.categoryNone');
    });

    it('is not drawn for a line with a product, and reads no tree', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: [line({ categoryId: DAIRY.id })],
        categories,
      });

      expect(row(fixture)).toBeNull();
      expect(categories.ensured()).toBe(0);
    });

    it('is drawn for a writer on an approved line, a guest too, and not for a reader', async () => {
      const writer = await render({ lines: [line(FREE)], permissions: WRITER });
      expect(row(writer.fixture)).not.toBeNull();

      const guest = await render({
        lines: [line(FREE)],
        permissions: WRITER,
        identity: 'TEMPORARY',
      });
      expect(row(guest.fixture)).not.toBeNull();

      const reader = await render({
        lines: [line(FREE)],
        permissions: READ_ONLY,
      });
      expect(row(reader.fixture)).toBeNull();
    });
  });

  /**
   * The way out of the sheet, and the difference between the two ways.
   *
   * `dismiss` gives back the screen underneath and pops the history to do it, so it
   * ignores the URL it is handed whenever there is something to pop. Sending the line
   * page through it therefore did not open the line page: it went back to the list,
   * which is the defect these two assert against, and it is invisible in any test that
   * only checks which URL was built.
   */
  describe('leaving it', () => {
    it('travels to the line page rather than popping back to the list', async () => {
      const { fixture, sheets } = await render();

      await fixture.componentInstance.openPage();

      expect(sheets.leaveTo).toHaveBeenCalledWith(
        `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/lines/${LINE_ID}`
      );
      expect(sheets.dismiss).not.toHaveBeenCalled();
    });

    it('still dismisses to the list, which is what cancelling means', async () => {
      const { fixture, sheets } = await render();

      await fixture.componentInstance.dismiss();

      expect(sheets.dismiss).toHaveBeenCalledWith(
        `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}`
      );
      expect(sheets.leaveTo).not.toHaveBeenCalled();
    });
  });

  describe('editing the line (velista plans 0083 and 0221)', () => {
    it('draws the name for both scopes, the stepper only for full, no Save, and no fields with no scope', async () => {
      const full = await render();
      expect(nameField(full.fixture)?.value).toBe('Milk');
      expect(saveButton(full.fixture)).toBeNull();
      expect(saveState(full.fixture)).not.toBeNull();
      expect(
        full.fixture.debugElement.query(By.directive(QuantityStepper))
      ).not.toBeNull();
      // The header's pill goes, because the stepper is the same number.
      expect(full.fixture.nativeElement.querySelector('.quantity')).toBeNull();

      const content = await render({ permissions: WRITER });
      expect(nameField(content.fixture)).not.toBeNull();
      expect(saveButton(content.fixture)).toBeNull();
      expect(
        content.fixture.debugElement.query(By.directive(QuantityStepper))
      ).toBeNull();
      expect(
        content.fixture.nativeElement.querySelector('.shown')?.textContent
      ).toContain('2');

      const none = await render({ permissions: READ_ONLY });
      expect(nameField(none.fixture)).toBeNull();
      expect(saveState(none.fixture)).toBeNull();
      expect(
        none.fixture.nativeElement.querySelector('.quantity')
      ).not.toBeNull();
    });

    it('keeps the dialog labelled by the saved name while the field changes', async () => {
      const { fixture } = await render();
      type(fixture, 'Oat milk');

      const title = fixture.nativeElement.querySelector('#line-detail-title');
      expect(title?.textContent?.trim()).toBe('Milk');
      expect(title?.classList.contains('visually-hidden')).toBe(true);
      expect(
        fixture.nativeElement.querySelector('label[for="line-detail-name"]')
      ).not.toBeNull();
    });

    describe('the amount (targets 1 to 3)', () => {
      afterEach(() => jest.useRealTimers());

      it('1. writes three presses in the beat as one write, with the sum as its delta', async () => {
        const { fixture, lines } = await render();
        jest.useFakeTimers();

        moveReel(fixture, 3);
        moveReel(fixture, 4);
        moveReel(fixture, 5);
        expect(fixture.componentInstance.amount()).toBe(5);
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS - 1);
        expect(quantities(lines.calls)).toEqual([]);
        jest.advanceTimersByTime(1);
        jest.useRealTimers();
        await settle(fixture);

        expect(quantities(lines.calls)).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 3, reportExtra: true },
        ]);
        expect(fixture.componentInstance.amount()).toBe(5);
      });

      it('writes an amount typed into the field at once (velista 0190)', async () => {
        const { fixture, lines } = await render();
        const stepper = fixture.debugElement.query(
          By.directive(QuantityStepper)
        );
        expect(stepper.componentInstance.variant()).toBe('sheet');

        stepper.triggerEventHandler('stepped', {
          from: 2,
          to: 7,
          repeat: false,
          typed: true,
        });
        await settle(fixture);

        expect(quantities(lines.calls)).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 5, reportExtra: true },
        ]);
      });

      it('reports nothing for a lowered amount', async () => {
        const { fixture, lines } = await render();

        moveReel(fixture, 1);
        writeRun(fixture);
        await settle(fixture);

        expect(quantities(lines.calls)).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: -1 },
        ]);
      });

      it('10. disables nothing and holds nothing open while a write is out', async () => {
        const { fixture, lines } = await render();
        lines.holdQuantities();

        moveReel(fixture, 1);
        writeRun(fixture);
        type(fixture, 'Oat milk');
        await settle(fixture);

        const shell = fixture.debugElement.query(By.directive(SheetShell))
          .componentInstance as SheetShell;
        expect(shell.dismissible()).toBe(true);
        expect(nameField(fixture)?.readOnly).toBe(false);
        expect(
          fixture.debugElement
            .query(By.directive(QuantityStepper))
            .componentInstance.disabled()
        ).toBe(false);
        expect(button(fixture, 'list.detail.bought')?.disabled).toBe(false);

        lines.releaseQuantities();
        await settle(fixture);
      });

      it('12. puts a failed amount back, says which change was lost, and sends it again', async () => {
        const { fixture, lines } = await render();
        lines.failNextQuantity();

        moveReel(fixture, 3);
        writeRun(fixture);
        await settle(fixture);

        expect(fixture.componentInstance.amount()).toBe(2);
        expect(fixture.componentInstance.writeError()).toMatchObject({
          kind: 'amount',
          to: 3,
        });
        const alert = fixture.nativeElement.querySelector('.write-error');
        expect(alert?.getAttribute('role')).toBe('alert');
        expect(alert?.textContent).toContain('list.detail.amountNotSaved');

        button(fixture, 'list.detail.retry')?.click();
        await settle(fixture);

        expect(quantities(lines.calls)).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 1, reportExtra: true },
          { kind: 'quantity', lineId: LINE_ID, delta: 1, reportExtra: true },
        ]);
        expect(fixture.componentInstance.amount()).toBe(3);
        expect(fixture.nativeElement.querySelector('.write-error')).toBeNull();
      });

      it('says why a refused amount was refused, puts it back, and offers no second try (plan 0228)', async () => {
        const { fixture, lines } = await render();
        lines.setWriteError(refusedWrite());
        lines.failNextQuantity();

        moveReel(fixture, 3);
        writeRun(fixture);
        await settle(fixture);

        expect(fixture.componentInstance.amount()).toBe(2);
        const alert = fixture.nativeElement.querySelector('.write-error');
        expect(alert?.textContent).toContain(
          'Esta línea ya no admite cambios.'
        );
        expect(alert?.textContent).not.toContain('list.detail.amountNotSaved');
        expect(button(fixture, 'list.detail.retry')).toBeUndefined();
        expect(quantities(lines.calls)).toHaveLength(1);
      });

      it('offers a second try for an amount the server could not take now (plan 0228)', async () => {
        const { fixture, lines } = await render();
        lines.setWriteError(
          new GatewayError({
            code: 'internal',
            status: 503,
            correlationId: 'c',
            serverMessage: 'Something went wrong.',
          })
        );
        lines.failNextQuantity();

        moveReel(fixture, 3);
        writeRun(fixture);
        await settle(fixture);

        const alert = fixture.nativeElement.querySelector('.write-error');
        expect(alert?.textContent).toContain('list.detail.amountNotSaved');
        expect(alert?.textContent).not.toContain('Something went wrong.');
        expect(button(fixture, 'list.detail.retry')).toBeDefined();
      });

      it('2. writes a name and an amount changed together one after the other', async () => {
        const { fixture, lines } = await render();
        lines.holdRaises();

        moveReel(fixture, 5);
        writeRun(fixture);
        type(fixture, 'Oat milk');
        enter(fixture);
        await settle(fixture);

        // The rename waits for the answer of the amount.
        expect(lines.calls.map((call) => call.kind)).toEqual(['quantity']);

        lines.releaseRaises();
        await settle(fixture);

        expect(lines.calls.map((call) => call.kind)).toEqual([
          'quantity',
          'update',
        ]);
        expect(lines.linesIn(LIST_ID)[0]).toMatchObject({
          content: 'Oat milk',
          quantity: 5,
        });
      });
    });

    describe('the name (targets 5 to 8)', () => {
      afterEach(() => jest.useRealTimers());

      it('5. writes the name 1500 ms after the last key, and says Saved until the next change', async () => {
        const { fixture, lines } = await render();
        jest.useFakeTimers();

        type(fixture, 'Oat');
        jest.advanceTimersByTime(1000);
        type(fixture, 'Oat milk');
        jest.advanceTimersByTime(NAME_QUIET_MS - 1);
        expect(updates(lines.calls)).toEqual([]);
        jest.advanceTimersByTime(1);
        jest.useRealTimers();
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Oat milk' },
        ]);
        expect(saveState(fixture)?.textContent).toContain('list.detail.saved');
        expect(saveState(fixture)?.getAttribute('aria-live')).toBe('polite');

        type(fixture, 'Oat milk, 2 L');
        expect(saveState(fixture)?.textContent).not.toContain(
          'list.detail.saved'
        );
      });

      it('11. says Saving after a second with no answer', async () => {
        const { fixture, lines } = await render();
        lines.holdWrites();
        jest.useFakeTimers();

        type(fixture, 'Oat milk');
        enter(fixture);
        jest.advanceTimersByTime(999);
        fixture.detectChanges();
        expect(saveState(fixture)?.textContent).not.toContain(
          'list.detail.saving'
        );
        jest.advanceTimersByTime(1);
        fixture.detectChanges();
        expect(saveState(fixture)?.textContent).toContain('list.detail.saving');

        jest.useRealTimers();
        lines.releaseWrites();
        await settle(fixture);
        expect(saveState(fixture)?.textContent).toContain('list.detail.saved');
      });

      it('writes on Enter and on leaving the field, once', async () => {
        const { fixture, lines } = await render();

        type(fixture, 'Oat milk ');
        enter(fixture);
        await settle(fixture);
        blur(fixture);
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Oat milk' },
        ]);
      });

      it('6. never writes an empty field from the timer; leaving it takes the name away', async () => {
        const { fixture, lines } = await render();
        jest.useFakeTimers();

        type(fixture, '');
        jest.advanceTimersByTime(5000);
        jest.useRealTimers();
        await settle(fixture);
        expect(updates(lines.calls)).toEqual([]);

        blur(fixture);
        await settle(fixture);
        expect(updates(lines.calls)).toEqual([
          {
            kind: 'update',
            lineId: LINE_ID,
            named: false,
            content: 'Whole milk',
          },
        ]);
        // The line now has no name of its own, so the field stays empty.
        expect(nameField(fixture)?.value).toBe('');
      });

      it('6. refuses an empty name on a line with no product, and puts the old name back', async () => {
        const { fixture, lines } = await render({
          lines: [line({ itemIds: [] })],
        });

        type(fixture, '   ');
        blur(fixture);
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([]);
        expect(nameField(fixture)?.value).toBe('Milk');
      });

      it('names a line with no name of its own (velista 0144)', async () => {
        const { fixture, lines } = await render({
          lines: [line({ named: false })],
        });
        expect(nameField(fixture)?.value).toBe('');
        expect(nameField(fixture)?.placeholder).toBe('Whole milk');

        type(fixture, 'Milk for the coffee');
        enter(fixture);
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Milk for the coffee' },
        ]);
      });

      it('7. keeps the newer text when the answer lands after more was typed', async () => {
        const { fixture, lines } = await render();
        lines.holdWrites();

        type(fixture, 'Oat');
        enter(fixture);
        await settle(fixture);
        type(fixture, 'Oat milk');
        lines.releaseWrites();
        await settle(fixture);

        expect(nameField(fixture)?.value).toBe('Oat milk');
        // A later update from somebody else does not overwrite it either.
        lines.set([line({ content: 'Skimmed milk', version: 3 })]);
        await settle(fixture);
        expect(nameField(fixture)?.value).toBe('Oat milk');
      });

      it('8. in content scope the timer writes nothing, and leaving the field writes it', async () => {
        const { fixture, lines } = await render({ permissions: WRITER });
        jest.useFakeTimers();

        type(fixture, 'Oat milk');
        jest.advanceTimersByTime(NAME_QUIET_MS * 3);
        jest.useRealTimers();
        await settle(fixture);
        expect(updates(lines.calls)).toEqual([]);
        expect(textOf(fixture)).toContain('list.detail.unapproves');

        blur(fixture);
        await settle(fixture);
        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Oat milk' },
        ]);
      });

      it('warns about approval from the first key, and only where it applies', async () => {
        const warned = await render({ permissions: WRITER });
        expect(textOf(warned.fixture)).not.toContain('list.detail.unapproves');
        type(warned.fixture, 'O');
        expect(textOf(warned.fixture)).toContain('list.detail.unapproves');

        const auto = await render({
          permissions: WRITER,
          autoApproveLines: true,
        });
        type(auto.fixture, 'Oat milk');
        expect(textOf(auto.fixture)).not.toContain('list.detail.unapproves');

        const admin = await render();
        type(admin.fixture, 'Oat milk');
        expect(textOf(admin.fixture)).not.toContain('list.detail.unapproves');
      });

      it('12. keeps a failed name in the field with its sentence, and sends it again', async () => {
        const { fixture, lines } = await render();
        lines.answerNextUpdate({
          state: 'failed',
          error: new GatewayError({
            code: 'internal',
            status: 503,
            correlationId: 'c',
          }),
        });

        type(fixture, 'Oat milk');
        enter(fixture);
        await settle(fixture);

        expect(nameField(fixture)?.value).toBe('Oat milk');
        expect(
          fixture.nativeElement.querySelector('.write-error')?.textContent
        ).toContain('list.detail.nameNotSaved');

        button(fixture, 'list.detail.retry')?.click();
        await settle(fixture);

        expect(updates(lines.calls)).toHaveLength(2);
        expect(lines.linesIn(LIST_ID)[0]?.content).toBe('Oat milk');
        expect(fixture.nativeElement.querySelector('.write-error')).toBeNull();
      });

      it('says why a refused name was refused, puts it back, and offers no second try (plan 0228)', async () => {
        const { fixture, lines } = await render();
        lines.answerNextUpdate({ state: 'failed', error: refusedWrite() });

        type(fixture, 'Oat milk');
        enter(fixture);
        await settle(fixture);

        expect(nameField(fixture)?.value).toBe('Milk');
        const alert = fixture.nativeElement.querySelector('.write-error');
        expect(alert?.textContent).toContain(
          'Esta línea ya no admite cambios.'
        );
        expect(button(fixture, 'list.detail.retry')).toBeUndefined();
        expect(updates(lines.calls)).toHaveLength(1);
      });
    });

    it('redraws clean fields from a socket update and leaves edited ones alone', async () => {
      const { fixture, lines } = await render();

      lines.set([line({ content: 'Semi skimmed', quantity: 4, version: 2 })]);
      await settle(fixture);
      expect(nameField(fixture)?.value).toBe('Semi skimmed');
      expect(fixture.componentInstance.amount()).toBe(4);

      type(fixture, 'Oat milk');
      lines.set([line({ content: 'Skimmed milk', quantity: 6, version: 3 })]);
      await settle(fixture);
      expect(nameField(fixture)?.value).toBe('Oat milk');
    });

    it('announces the edit on focus, and clears it after the name is saved and on destroy', async () => {
      const { fixture, realtime } = await render();
      const editing = jest.spyOn(realtime, 'setEditingLine');

      nameField(fixture)?.dispatchEvent(new Event('focus'));
      expect(editing).toHaveBeenLastCalledWith(LIST_ID, LINE_ID);

      type(fixture, 'Oat milk');
      enter(fixture);
      await settle(fixture);
      expect(editing).toHaveBeenLastCalledWith(LIST_ID, null);

      moveReel(fixture, 4);
      expect(editing).toHaveBeenLastCalledWith(LIST_ID, LINE_ID);
      fixture.destroy();
      expect(editing).toHaveBeenLastCalledWith(LIST_ID, null);
    });

    it('cannot be dismissed while a settle is out', async () => {
      const { fixture, lines } = await render();
      lines.holdWrites();

      void fixture.componentInstance.recordNotAvailable();
      await settle(fixture);

      const shell = fixture.debugElement.query(By.directive(SheetShell))
        .componentInstance as SheetShell;
      expect(shell.dismissible()).toBe(false);

      lines.releaseWrites();
      await settle(fixture);
    });

    /**
     * The owner's rule of 2026-12-18 for D6: a press on "I bought this" saves the amount
     * that waits for its beat first, spins, and opens the step from the saved amount.
     */
    describe('a buy waits for the amount (target 3, the owner, 2026-12-18)', () => {
      it('9. writes a raise pressed inside the beat before the step opens, spinning meanwhile', async () => {
        const { fixture, lines } = await render();
        lines.holdQuantities();

        moveReel(fixture, 5);
        button(fixture, 'list.detail.bought')?.click();
        await settle(fixture);

        const bought = button(fixture, 'list.detail.bought');
        expect(fixture.componentInstance.waitingFor()).toBe('bought');
        expect(bought?.getAttribute('aria-busy')).toBe('true');
        expect(bought?.querySelector('lib-spinner-icon')).not.toBeNull();
        expect(fixture.componentInstance.step()).toBe('summary');
        // Asks nothing and reports nothing, as the write on close.
        expect(quantities(lines.calls)).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 3 },
        ]);

        // A second press while it spins does nothing.
        bought?.click();
        await settle(fixture);
        expect(quantities(lines.calls)).toHaveLength(1);

        lines.releaseQuantities();
        await settle(fixture);

        expect(fixture.componentInstance.step()).toBe('howMany');
        expect(fixture.componentInstance.howMany()).toBe(5);
        expect(fixture.componentInstance.waitingFor()).toBeNull();
        expect(
          fixture.debugElement.injector.get(ExtraAskHost).asked()
        ).toBeNull();
      });

      it('opens the step at once, with no spinner, when nothing is pending', async () => {
        const { fixture } = await render();

        const opening = fixture.componentInstance.startBought();
        expect(fixture.componentInstance.waitingFor()).toBeNull();
        await opening;
        await settle(fixture);

        expect(fixture.componentInstance.step()).toBe('howMany');
        expect(
          fixture.nativeElement.querySelector('.actions lib-spinner-icon')
        ).toBeNull();
      });

      it('opens nothing when the save fails, and says which change was lost', async () => {
        const { fixture, lines } = await render();
        lines.failNextQuantity();

        moveReel(fixture, 5);
        await fixture.componentInstance.startBought();
        await settle(fixture);

        expect(fixture.componentInstance.step()).toBe('summary');
        expect(fixture.componentInstance.waitingFor()).toBeNull();
        expect(fixture.componentInstance.amount()).toBe(2);
        expect(textOf(fixture)).toContain('list.detail.amountNotSaved');
        expect(button(fixture, 'list.detail.retry')).toBeDefined();
      });

      it('still saves the amount when the sheet closes during the wait, and opens nothing', async () => {
        const { fixture, lines } = await render();
        lines.holdQuantities();

        moveReel(fixture, 5);
        const opening = fixture.componentInstance.startBought();
        await settle(fixture);
        fixture.destroy();
        lines.releaseQuantities();
        await opening;

        expect(fixture.componentInstance.step()).toBe('summary');
        expect(lines.calls).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 3 },
        ]);
        expect(lines.linesIn(LIST_ID)[0]?.quantity).toBe(5);
      });

      it('"They did not have it" waits the same way, spinning in its own button', async () => {
        const { fixture, lines } = await render();
        lines.holdQuantities();

        moveReel(fixture, 5);
        button(fixture, 'list.detail.notAvailable')?.click();
        await settle(fixture);

        expect(fixture.componentInstance.waitingFor()).toBe('notAvailable');
        expect(
          button(fixture, 'list.detail.notAvailable')?.getAttribute('aria-busy')
        ).toBe('true');
        expect(
          button(fixture, 'list.detail.bought')?.querySelector(
            'lib-spinner-icon'
          )
        ).toBeNull();
        expect(lines.calls.map((call) => call.kind)).toEqual(['quantity']);

        lines.releaseQuantities();
        await settle(fixture);

        expect(lines.calls.map((call) => call.kind)).toEqual([
          'quantity',
          'settle',
        ]);
      });
    });

    describe('lines with the same name (targets 13 to 17)', () => {
      const breadAbove = (): Line =>
        line({ id: 'ln-2', content: 'Bread', quantity: 3, position: 0 });

      it('11. saves a taken name with allowSameName, asks nothing, and offers the merge', async () => {
        const { fixture, lines } = await render({
          lines: [line(), breadAbove()],
        });

        type(fixture, 'bread');
        enter(fixture);
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([
          {
            kind: 'update',
            lineId: LINE_ID,
            content: 'bread',
            allowSameName: true,
          },
        ]);
        expect(fixture.componentInstance.mergeAsk()).toBeNull();
        expect(lines.linesIn(LIST_ID)).toHaveLength(2);
        expect(fixture.componentInstance.sameName()).toEqual([
          { id: 'ln-2', name: 'Bread', amount: '3', product: 'Whole milk' },
        ]);
        const offer = fixture.nativeElement.querySelector('.same-name');
        expect(offer?.textContent).toContain('list.detail.sameName');
        expect(offer?.textContent).toContain('list.detail.merge');
      });

      it('sends an ordinary rename without the flag', async () => {
        const { fixture, lines } = await render({
          lines: [line(), breadAbove()],
        });

        type(fixture, 'Rye');
        enter(fixture);
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Rye' },
        ]);
      });

      it('renames beside a line of the name in another category with no flag and no question (the owner, 2026-12-22)', async () => {
        const { fixture, lines } = await render({
          lines: [
            line({ content: 'Sopas', itemIds: [] }),
            line({
              id: 'ln-2',
              content: 'Sopa',
              itemIds: [],
              categoryId: 'cat-1',
              position: 0,
            }),
          ],
        });

        type(fixture, 'Sopa');
        enter(fixture);
        await settle(fixture);

        // The server looks for no line to merge with, so the flag has nothing to say.
        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Sopa' },
        ]);
        expect(fixture.componentInstance.mergeAsk()).toBeNull();
        expect(fixture.componentInstance.writeError()).toBeNull();
        expect(lines.linesIn(LIST_ID)).toHaveLength(2);
        // Nor is the merge offered after it (the owner, 2026-12-23).
        expect(fixture.componentInstance.sameName()).toEqual([]);
        expect(fixture.nativeElement.querySelector('.same-name')).toBeNull();
      });

      it('offers the merge as the categories of the two lines come to agree (the owner, 2026-12-23)', async () => {
        const mine = line({ content: 'Sopa', itemIds: [] });
        const other = (overrides: Partial<Line>): Line =>
          line({
            id: 'ln-2',
            content: 'Sopa',
            itemIds: [],
            position: 0,
            ...overrides,
          });
        const { fixture, lines } = await render({
          lines: [mine, other({ categoryId: DAIRY.id })],
        });
        const offered = () =>
          fixture.componentInstance.sameName().map((offer) => offer.id);
        expect(offered()).toEqual([]);

        lines.set([
          { ...mine, categoryId: DAIRY.id, version: 2 },
          other({ categoryId: DAIRY.id }),
        ]);
        await settle(fixture);
        expect(offered()).toEqual(['ln-2']);

        // A product on the other line: the name decides alone.
        lines.set([
          { ...mine, version: 3 },
          other({
            categoryId: DAIRY.id,
            itemIds: ['item-milk-a'],
            version: 2,
          }),
        ]);
        await settle(fixture);
        expect(offered()).toEqual(['ln-2']);
      });

      it('sends a refused rename once more with the flag, when the store did not hold the other line', async () => {
        const { fixture, lines } = await render();
        lines.answerNextUpdate({ state: 'failed', error: mergeRefusal() });

        type(fixture, 'Bread');
        enter(fixture);
        await settle(fixture);

        expect(updates(lines.calls)).toEqual([
          { kind: 'update', lineId: LINE_ID, content: 'Bread' },
          {
            kind: 'update',
            lineId: LINE_ID,
            content: 'Bread',
            allowSameName: true,
          },
        ]);
        expect(fixture.componentInstance.writeError()).toBeNull();
      });

      it('is there when the sheet opens, compares the saved name, and needs a scope', async () => {
        const { fixture } = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
          permissions: WRITER,
        });
        expect(
          fixture.componentInstance.sameName().map((offer) => offer.id)
        ).toEqual(['ln-2']);

        // Typing does not move it: only the saved name counts (target 15).
        type(fixture, 'Rye');
        expect(fixture.componentInstance.sameName()).toHaveLength(1);

        const reader = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
          permissions: READ_ONLY,
        });
        expect(reader.fixture.componentInstance.sameName()).toEqual([]);
        expect(
          reader.fixture.nativeElement.querySelector('.same-name')
        ).toBeNull();
      });

      it('offers the merge between two lines named only by their product (D4, reversed on 2026-12-18)', async () => {
        const { fixture } = await render({
          lines: [
            line({ named: false, content: 'Whole milk' }),
            line({
              id: 'ln-2',
              named: false,
              content: 'Whole milk',
              position: 0,
            }),
          ],
        });

        expect(fixture.componentInstance.sameName()).toEqual([
          {
            id: 'ln-2',
            name: 'Whole milk',
            amount: '2',
            product: 'Whole milk',
          },
        ]);
      });

      it('leaves out a line of another unit', async () => {
        const { fixture } = await render({
          lines: [
            line({ content: 'Bread' }),
            line({ ...breadAbove(), unit: 'GRAM', quantity: 500 }),
          ],
        });

        expect(fixture.componentInstance.sameName()).toEqual([]);
      });

      it('13. goes when somebody else renames or deletes the other line', async () => {
        const { fixture, lines } = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
        });
        expect(fixture.componentInstance.sameName()).toHaveLength(1);

        lines.set([
          line({ content: 'Bread' }),
          line({ ...breadAbove(), content: 'Rye', version: 2 }),
        ]);
        await settle(fixture);
        expect(fixture.componentInstance.sameName()).toEqual([]);

        lines.set([line({ content: 'Bread' }), breadAbove()]);
        await settle(fixture);
        expect(fixture.componentInstance.sameName()).toHaveLength(1);
        lines.deleteByOthers('ln-2');
        await settle(fixture);
        expect(fixture.componentInstance.sameName()).toEqual([]);
        expect(fixture.nativeElement.querySelector('.same-name')).toBeNull();
      });

      it('16. asks in place of the sheet, naming the other line and both amounts', async () => {
        const { fixture } = await render({
          lines: [line({ content: 'Bread', quantity: 4 }), breadAbove()],
        });

        button(fixture, 'list.detail.merge')?.click();
        await settle(fixture);

        expect(fixture.componentInstance.mergeAsk()?.question).toEqual({
          other: 'Bread',
          otherQuantity: 3,
          total: 7,
        });
        const text = textOf(fixture);
        expect(text).toContain('list.merge.taken');
        expect(text).toContain('list.merge.question');
        expect(text).toContain('list.merge.keeps');
        expect(nameField(fixture)).toBeNull();
        expect(document.activeElement).toBe(
          fixture.nativeElement.querySelector('.merge-taken')
        );
      });

      it('14. merges with one call naming both lines, and follows the survivor', async () => {
        const { fixture, lines, sheets } = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
        });

        button(fixture, 'list.detail.merge')?.click();
        await settle(fixture);
        button(fixture, 'list.merge.confirm')?.click();
        await settle(fixture);

        expect(lines.calls).toEqual([
          { kind: 'merge', lineId: LINE_ID, otherLineId: 'ln-2' },
        ]);
        expect(sheets.leaveTo).toHaveBeenCalledWith(
          `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/sheet/lines/ln-2/detail`
        );
        // The reused sheet is about the survivor now, and does not close as if its
        // line had gone.
        expect(sheets.dismiss).not.toHaveBeenCalled();
        expect(fixture.componentInstance.lineId()).toBe('ln-2');
        expect(fixture.componentInstance.mergeAsk()).toBeNull();
        expect(nameField(fixture)?.value).toBe('Bread');
        expect(fixture.componentInstance.amount()).toBe(5);
        expect(fixture.componentInstance.sameName()).toEqual([]);
        expect(document.activeElement).toBe(
          fixture.nativeElement.querySelector('#line-detail-title')
        );
      });

      it('stays where it is when this line is the one above', async () => {
        const { fixture, sheets } = await render({
          lines: [
            line({ content: 'Bread', position: 0 }),
            line({ id: 'ln-2', content: 'Bread', quantity: 3, position: 1 }),
          ],
        });

        button(fixture, 'list.detail.merge')?.click();
        await settle(fixture);
        button(fixture, 'list.merge.confirm')?.click();
        await settle(fixture);

        expect(sheets.leaveTo).not.toHaveBeenCalled();
        expect(fixture.componentInstance.amount()).toBe(5);
      });

      it('writes the pending amount before it merges (target 3)', async () => {
        const { fixture, lines } = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
        });

        moveReel(fixture, 4);
        button(fixture, 'list.detail.merge')?.click();
        await settle(fixture);
        button(fixture, 'list.merge.confirm')?.click();
        await settle(fixture);

        expect(lines.calls).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 2 },
          { kind: 'merge', lineId: LINE_ID, otherLineId: 'ln-2' },
        ]);
        expect(fixture.componentInstance.amount()).toBe(7);
      });

      it.each([
        [
          'line_merge_needs_approval',
          undefined,
          'list.error.mergeNeedsApproval',
        ],
        [
          'line_merge_too_many_products',
          { max: 100, offered: 104 },
          'list.error.mergeTooManyProducts',
        ],
        ['line_unit_differs', undefined, 'list.error.unitDiffers'],
        // An older gateway answers 404 to the route: it was not accepted.
        ['not_found', undefined, 'list.error.refused'],
      ])(
        'says why a merge was refused (%s), in the question',
        async (code, details, key) => {
          const { fixture, lines, sheets } = await render({
            lines: [line({ content: 'Bread' }), breadAbove()],
          });
          lines.refuseNextMerge(
            new GatewayError({
              code,
              status: code === 'not_found' ? 404 : 409,
              correlationId: 'c',
              details,
            })
          );

          button(fixture, 'list.detail.merge')?.click();
          await settle(fixture);
          button(fixture, 'list.merge.confirm')?.click();
          await settle(fixture);

          expect(fixture.componentInstance.mergeFailure()?.key).toBe(key);
          expect(
            fixture.nativeElement.querySelector('[role="alert"]')?.textContent
          ).toContain(key);
          expect(fixture.componentInstance.mergeAsk()).not.toBeNull();
          expect(sheets.leaveTo).not.toHaveBeenCalled();
          expect(fixture.componentInstance.mergeFailure()?.args).toEqual(
            code === 'line_merge_too_many_products' ? { max: 100 } : undefined
          );
        }
      );

      it('returns to the fields with focus on the name, and merges nothing', async () => {
        const { fixture, lines } = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
        });

        button(fixture, 'list.detail.merge')?.click();
        await settle(fixture);
        button(fixture, 'list.merge.keepEditing')?.click();
        await settle(fixture);

        expect(nameField(fixture)?.value).toBe('Bread');
        expect(document.activeElement).toBe(nameField(fixture));
        expect(lines.calls).toEqual([]);
      });

      it('17. merges nothing when the sheet closes on the question', async () => {
        const { fixture, lines } = await render({
          lines: [line({ content: 'Bread' }), breadAbove()],
        });

        button(fixture, 'list.detail.merge')?.click();
        await settle(fixture);
        fixture.destroy();
        await settle(fixture);

        expect(lines.calls).toEqual([]);
      });
    });

    describe('comments and delete', () => {
      it('pushes both with navigateByUrl, never leaveTo', async () => {
        const { fixture, router, sheets } = await render();

        button(fixture, 'list.line.comments')?.click();
        await settle(fixture);
        button(fixture, 'list.detail.delete')?.click();
        await settle(fixture);

        expect(router.navigateByUrl.mock.calls.map((call) => call[0])).toEqual([
          `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/sheet/lines/${LINE_ID}/comments`,
          `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/sheet/lines/${LINE_ID}/confirm/delete`,
        ]);
        expect(sheets.leaveTo).not.toHaveBeenCalled();
      });

      it('draws Comments for a reader, and Delete only where it is allowed', async () => {
        const reader = await render({ permissions: READ_ONLY });
        expect(button(reader.fixture, 'list.line.comments')).toBeDefined();
        expect(button(reader.fixture, 'list.detail.delete')).toBeUndefined();

        // A writer on an approved line edits it and may not delete it.
        const writer = await render({ permissions: WRITER });
        expect(button(writer.fixture, 'list.detail.delete')).toBeUndefined();

        const admin = await render();
        expect(button(admin.fixture, 'list.detail.delete')).toBeDefined();
      });

      it('carries the comment count, in the name as well', async () => {
        const { fixture } = await render({ commentCount: 2 });
        const comments = button(fixture, 'list.line.comments');

        expect(
          comments?.querySelector('.more-count')?.textContent?.trim()
        ).toBe('2');
        expect(comments?.getAttribute('aria-label')).toBe(
          'list.detail.commentsLabel'
        );

        const quiet = await render();
        expect(
          button(quiet.fixture, 'list.line.comments')?.hasAttribute(
            'aria-label'
          )
        ).toBe(false);
      });
    });
  });

  describe('when the line is gone (velista plan 0083)', () => {
    it('closes quietly, once, when this reader deleted it', async () => {
      const { fixture, lines, sheets } = await render();

      await lines.deleteLine(LINE_ID);
      await settle(fixture);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
      expect(textOf(fixture)).not.toContain('list.gone.');
    });

    it('says another user deleted it, and closes once when told', async () => {
      const { fixture, lines, sheets } = await render();

      lines.deleteByOthers(LINE_ID);
      await settle(fixture);

      expect(textOf(fixture)).toContain('list.gone.byOthers');
      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(
        fixture.nativeElement.querySelector('#line-detail-title')?.textContent
      ).toContain('list.gone.byOthers');

      button(fixture, 'list.gone.close')?.click();
      await settle(fixture);

      expect(lines.deletionOf(LINE_ID)).toBe('seen');
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('says a line that is not on a fully loaded list is no longer available', async () => {
      const { fixture, sheets } = await render({ lines: [] });

      expect(textOf(fixture)).toContain('list.gone.unavailable');
      expect(sheets.dismiss).not.toHaveBeenCalled();
    });

    it('says nothing while the list is still loading', async () => {
      const { fixture } = await render({ lines: [], state: 'loading' });

      expect(textOf(fixture)).not.toContain('list.gone.');
    });

    it('closes quietly once the reader has been told, from another sheet', async () => {
      const { fixture, lines, sheets } = await render();

      lines.deleteByOthers(LINE_ID);
      lines.acknowledgeDeletion(LINE_ID);
      await settle(fixture);

      expect(textOf(fixture)).not.toContain('list.gone.');
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  describe('which one did you get (velista 0163)', () => {
    const SEMI: CatalogItem = {
      ...MILK,
      id: 'item-milk-b',
      name: { es: 'Leche semidesnatada', en: 'Semi-skimmed milk' },
      brand: 'Pascual',
      imageUrl: 'https://img.test/semi.png',
    };

    async function openStep(): Promise<ComponentFixture<LineDetailSheet>> {
      const { fixture } = await render({
        lines: [line({ itemIds: ['item-milk-a', 'item-milk-b'] })],
        itemNames: fakeItemNames({ items: [MILK, SEMI] }),
      });
      button(fixture, 'list.detail.bought')?.click();
      await settle(fixture);
      return fixture;
    }

    const cards = (
      fixture: ComponentFixture<LineDetailSheet>
    ): HTMLElement[] => [
      ...fixture.nativeElement.querySelectorAll('.choices lib-product-row'),
    ];

    it('draws each product as the compact card with its radio at the right edge', async () => {
      const fixture = await openStep();

      const [first, second] = cards(fixture);
      expect(cards(fixture)).toHaveLength(2);
      expect(first.querySelector('.row')?.classList.contains('compact')).toBe(
        true
      );
      expect(first.querySelector('.name')?.textContent?.trim()).toBe(
        'Whole milk'
      );
      expect(first.querySelector('.detail')?.textContent).toBe('Hacendado');
      expect(second.querySelector('img')?.getAttribute('src')).toBe(
        'https://img.test/semi.png'
      );
      // The whole card is the label, and the radio is its last part.
      const label = first.querySelector('label.open');
      expect(label?.lastElementChild?.matches('input[type="radio"]')).toBe(
        true
      );
    });

    it('marks the chosen one with its radio only, never a tint', async () => {
      const fixture = await openStep();

      const radios = cards(fixture).map(
        (card) => card.querySelector('input[type="radio"]') as HTMLInputElement
      );
      expect(radios.map((radio) => radio.checked)).toEqual([true, false]);
      expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
      expect(fixture.nativeElement.querySelector('.chosen')).toBeNull();
    });

    it('records the second product once it is picked', async () => {
      const fixture = await openStep();

      (
        cards(fixture)[1].querySelector(
          'input[type="radio"]'
        ) as HTMLInputElement
      ).click();
      fixture.detectChanges();

      expect(fixture.componentInstance.chosenItemId()).toBe('item-milk-b');
    });
  });

  describe('where it was bought (velista 0114)', () => {
    const SHOP: BasketShop = {
      id: 'loc-1',
      supermarketId: 'chain-1',
      chain: { es: 'Mercadona', en: 'Mercadona' },
      label: null,
      address: 'Ronda de los Tejares 1',
      city: 'Cordoba',
      postalCode: '14008',
      inProfile: null,
    };

    const remembered = (): Map<string, string> =>
      new Map([[StorageKeys.boughtShop, boughtShopRecord(SHOP, Date.now())]]);

    async function openStep(
      fixture: ComponentFixture<LineDetailSheet>
    ): Promise<void> {
      button(fixture, 'list.detail.bought')?.click();
      await settle(fixture);
    }

    async function record(
      fixture: ComponentFixture<LineDetailSheet>
    ): Promise<void> {
      button(fixture, 'list.detail.record')?.click();
      await settle(fixture);
    }

    it('asks where, says Not specified, and settles exactly as before with no shop', async () => {
      const { fixture, lines } = await render();

      await openStep(fixture);
      expect(textOf(fixture)).toContain('list.detail.shop.label');
      expect(textOf(fixture)).toContain('list.detail.shop.none');
      expect(fixture.nativeElement.querySelector('.shop-clear')).toBeNull();

      await record(fixture);
      const call = lines.calls.at(-1);
      expect(call).toMatchObject({ kind: 'settle', outcome: 'BOUGHT' });
      expect(call).not.toHaveProperty('supermarketLocationId');
    });

    it('starts on the shop this device named last, and sends it', async () => {
      const { fixture, lines } = await render({ storage: remembered() });

      await openStep(fixture);
      expect(textOf(fixture)).toContain('Mercadona');
      expect(textOf(fixture)).toContain('Ronda de los Tejares 1, Cordoba');

      await record(fixture);
      expect(lines.calls.at(-1)).toMatchObject({
        kind: 'settle',
        outcome: 'BOUGHT',
        supermarketLocationId: SHOP.id,
      });
    });

    it('clears the shop, sends none, and stops offering it', async () => {
      const storage = remembered();
      const { fixture, lines } = await render({ storage });

      await openStep(fixture);
      (
        fixture.nativeElement.querySelector('.shop-clear') as HTMLButtonElement
      ).click();
      await settle(fixture);

      expect(textOf(fixture)).toContain('list.detail.shop.none');
      expect(storage.has(StorageKeys.boughtShop)).toBe(false);

      await record(fixture);
      expect(lines.calls.at(-1)).not.toHaveProperty('supermarketLocationId');
    });

    it('starts how many at one step of the unit: 1, or 25 g (velista 0188)', async () => {
      const counted = await render();
      expect(counted.fixture.componentInstance.howManyFloor()).toBe(1);

      const weighed = await render({
        lines: [line({ unit: 'GRAM', quantity: 500 })],
      });
      expect(weighed.fixture.componentInstance.howManyFloor()).toBe(25);
    });

    it('remembers a picked shop, back on the step, and sends it', async () => {
      const storage = new Map<string, string>();
      const { fixture, lines } = await render({ storage });

      await openStep(fixture);
      // The picker itself is the shared body's to test; here it is its output.
      fixture.componentInstance.step.set('shop');
      fixture.componentInstance.onShopPicked(SHOP);
      await settle(fixture);

      expect(fixture.componentInstance.step()).toBe('howMany');
      expect(storage.has(StorageKeys.boughtShop)).toBe(true);
      expect(textOf(fixture)).toContain('Mercadona');

      await record(fixture);
      expect(lines.calls.at(-1)).toMatchObject({
        supermarketLocationId: SHOP.id,
      });
    });

    it('never names a shop for "they did not have it"', async () => {
      const { fixture, lines } = await render({ storage: remembered() });

      await fixture.componentInstance.recordNotAvailable();
      await settle(fixture);

      expect(lines.calls.at(-1)).toMatchObject({ outcome: 'NOT_AVAILABLE' });
      expect(lines.calls.at(-1)).not.toHaveProperty('supermarketLocationId');
    });
  });
});

describe('LineDetailSheet: what one piece weighs (velista 0227)', () => {
  const HAM = {
    ...MILK,
    id: 'item-ham',
    name: { es: 'Jamón cocido', en: 'Cooked ham' },
    size: null,
    unit: 'KILOGRAM',
    chainPrices: [
      {
        chain: { id: 'sm-1', name: { es: 'Mercadona', en: 'Mercadona' } },
        offer: {
          price: 9.95,
          currency: 'EUR',
          piecePrice: null,
          unitPrice: 9.95,
          priceScopeId: 's1',
        },
      },
    ],
  } as unknown as CatalogItem;
  const ham = (over: Partial<Line> = {}, options: Options = {}) =>
    render({
      lines: [
        line({
          itemIds: [HAM.id],
          quantity: 3,
          unit: 'UNIT',
          pieceEstimate: null,
          ...over,
        }),
      ],
      itemNames: fakeItemNames({ items: [HAM] }),
      ...options,
    });
  const field = (fixture: ComponentFixture<LineDetailSheet>) =>
    fixture.debugElement.query(By.directive(PieceField));
  const step = (
    fixture: ComponentFixture<LineDetailSheet>,
    from: number,
    to: number,
    typed = false
  ) => {
    field(fixture).triggerEventHandler('stepped', {
      from,
      to,
      repeat: false,
      ...(typed ? { typed: true } : {}),
    });
    fixture.detectChanges();
  };

  it('keeps "To buy" on the stepper alone, with the unit above it', async () => {
    const { fixture } = await ham();
    const amount = fixture.nativeElement.querySelector(
      '.amount'
    ) as HTMLElement;

    expect(amount.textContent).toContain('list.detail.askedFor');
    expect(amount.querySelector('lib-quantity-stepper')).not.toBeNull();
    expect(amount.querySelector('lib-line-unit-chip')).toBeNull();
    expect(
      fixture.nativeElement.querySelector('lib-line-unit-chip.unit')
    ).not.toBeNull();
  });

  it('sets, changes and clears it, each in a write of its own', async () => {
    const { fixture, lines } = await ham();

    step(fixture, 0, 125, true);
    await settle(fixture);
    expect(field(fixture).componentInstance.field()).toMatchObject({
      value: 125,
      noPrice: false,
    });
    step(fixture, 125, 150, true);
    await settle(fixture);
    step(fixture, 150, 0, true);
    await settle(fixture);

    expect(updates(lines.calls)).toEqual([
      {
        kind: 'update',
        lineId: LINE_ID,
        pieceEstimate: { amount: 125, unit: 'GRAM' },
      },
      {
        kind: 'update',
        lineId: LINE_ID,
        pieceEstimate: { amount: 150, unit: 'GRAM' },
      },
      { kind: 'update', lineId: LINE_ID, pieceEstimate: null },
    ]);
    expect(field(fixture).componentInstance.field()).toMatchObject({
      value: 0,
      noPrice: true,
    });
  });

  it('puts the old value back on a failure, says so, and tries again', async () => {
    const { fixture, lines } = await ham({
      pieceEstimate: { amount: 125, unit: 'GRAM' },
    });
    lines.answerNextUpdate({ state: 'failed', error: new NetworkError() });

    step(fixture, 125, 150, true);
    await settle(fixture);
    expect(field(fixture).componentInstance.field().value).toBe(125);
    expect(fixture.nativeElement.textContent).toContain(
      'line.estimate.notSaved'
    );

    fixture.componentInstance.retryWrite();
    await settle(fixture);
    expect(updates(lines.calls).at(-1)).toMatchObject({
      pieceEstimate: { amount: 150, unit: 'GRAM' },
    });
    expect(field(fixture).componentInstance.field().value).toBe(150);
  });

  it('writes a waiting step when the sheet closes', async () => {
    const { fixture, lines } = await ham();

    step(fixture, 0, 125);
    expect(updates(lines.calls)).toEqual([]);
    fixture.destroy();
    await settle(fixture);

    expect(updates(lines.calls)).toEqual([
      {
        kind: 'update',
        lineId: LINE_ID,
        pieceEstimate: { amount: 125, unit: 'GRAM' },
      },
    ]);
  });

  it('is not drawn for who may not change the amount, or on a pack', async () => {
    const reader = await ham({}, { permissions: READ_ONLY });
    expect(field(reader.fixture)).toBeNull();
    const writer = await ham({}, { permissions: WRITER });
    expect(field(writer.fixture)).toBeNull();
    const pack = await render();
    expect(field(pack.fixture)).toBeNull();
  });

  it('lets a reader who only approves set it on an approved line, and nothing else', async () => {
    const { fixture, lines } = await ham(
      { approvalStatus: 'APPROVED' },
      { permissions: ['READ', 'DECIDE'], state: 'loaded', pieceAsked: true }
    );
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('#line-detail-name')).toBeNull();
    expect(host.querySelector('.amount')).toBeNull();
    lines.answerNextUpdate({ state: 'failed', error: new NetworkError() });

    step(fixture, 0, 125, true);
    await settle(fixture);
    expect(host.textContent).toContain('line.estimate.notSaved');

    fixture.componentInstance.retryWrite();
    await settle(fixture);
    expect(updates(lines.calls).at(-1)).toEqual({
      kind: 'update',
      lineId: LINE_ID,
      pieceEstimate: { amount: 125, unit: 'GRAM' },
    });
    expect(field(fixture).componentInstance.field().value).toBe(125);
  });

  it('is not drawn for that reader on a line that waits for approval', async () => {
    const { fixture } = await ham(
      { approvalStatus: 'PENDING' },
      { permissions: ['READ', 'DECIDE'] }
    );
    expect(field(fixture)).toBeNull();
  });

  it('takes the caret when the question of a row opened the sheet', async () => {
    const asked = await ham({}, { state: 'loaded', pieceAsked: true });
    document.body.appendChild(asked.fixture.nativeElement);
    await settle(asked.fixture);

    expect(asked.focused).toHaveBeenCalledTimes(1);
    asked.fixture.nativeElement.remove();
    const plain = await ham();
    expect(plain.focused).not.toHaveBeenCalled();
  });
});

describe('LineDetailSheet: the unit chip (velista 0183)', () => {
  // Loose bananas by the kilo, and a bunch sold as a kilo piece of 700 g.
  const LOOSE: CatalogItem = {
    ...MILK,
    id: 'item-loose',
    name: { es: 'Plátano a granel', en: 'Loose bananas' },
    size: null,
    unit: 'KILOGRAM',
  };
  const PIECE: CatalogItem = {
    ...MILK,
    id: 'item-piece',
    name: { es: 'Plátano en racimo', en: 'Banana bunch' },
    size: null,
    unit: 'KILOGRAM',
    approxWeight: 700,
  };
  const bananas = () =>
    render({
      lines: [
        line({ itemIds: [LOOSE.id, PIECE.id], quantity: 2, unit: 'UNIT' }),
      ],
      itemNames: fakeItemNames({ items: [LOOSE, PIECE] }),
    });
  const segments = (fixture: ComponentFixture<LineDetailSheet>) =>
    [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll(
        'lib-line-unit-chip [role="radio"]'
      ),
    ] as HTMLButtonElement[];

  it("steps both steppers and the how many floor by the product's step (velista 0186)", async () => {
    const stepped: CatalogItem = { ...LOOSE, quantityStep: 100 };
    const { fixture } = await render({
      lines: [line({ itemIds: [LOOSE.id], unit: 'GRAM', quantity: 1000 })],
      itemNames: fakeItemNames({ items: [stepped] }),
    });

    expect(fixture.componentInstance.productStep()).toBe(100);
    expect(fixture.componentInstance.howManyFloor()).toBe(100);
    const steppers = fixture.debugElement
      .queryAll(By.directive(QuantityStepper))
      .map((one) => one.componentInstance as QuantityStepper);
    expect(steppers.length).toBeGreaterThan(0);
    expect(steppers.every((one) => one.step() === 100)).toBe(true);
  });

  describe('how many takes any typed amount (the owner, ruling 44 of 2026-11-16)', () => {
    const stepped: CatalogItem = { ...LOOSE, quantityStep: 100 };
    const howMany = (fixture: ComponentFixture<LineDetailSheet>) =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '.step-row lib-quantity-stepper input'
      ) as HTMLInputElement;
    const typeInto = (
      fixture: ComponentFixture<LineDetailSheet>,
      text: string
    ) => {
      const input = howMany(fixture);
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        })
      );
      fixture.detectChanges();
    };

    it('opens at one step when nothing is wanted, and records 10 g typed under it', async () => {
      const { fixture, lines } = await render({
        lines: [line({ itemIds: [LOOSE.id], unit: 'GRAM', quantity: 0 })],
        itemNames: fakeItemNames({ items: [stepped] }),
      });
      fixture.componentInstance.startBought();
      await settle(fixture);
      expect(fixture.componentInstance.howMany()).toBe(100);

      typeInto(fixture, '10');
      expect(fixture.componentInstance.howMany()).toBe(10);
      typeInto(fixture, '0');
      // Recording nothing is never offered: the least typed is one gram.
      expect(fixture.componentInstance.howMany()).toBe(1);

      typeInto(fixture, '10');
      await fixture.componentInstance.recordBought();
      await settle(fixture);
      expect(lines.calls.at(-1)).toMatchObject({
        kind: 'settle',
        outcome: 'BOUGHT',
        quantity: 10,
      });
    });

    it('opens at what is wanted under one step, and its minus stops at one step', async () => {
      const { fixture } = await render({
        lines: [line({ itemIds: [LOOSE.id], unit: 'GRAM', quantity: 10 })],
        itemNames: fakeItemNames({ items: [stepped] }),
      });
      fixture.componentInstance.startBought();
      await settle(fixture);
      expect(fixture.componentInstance.howMany()).toBe(10);
      const stepper = fixture.debugElement
        .queryAll(By.directive(QuantityStepper))
        .map((one) => one.componentInstance as QuantityStepper)
        .find((one) => one.typedMin() === 1);
      expect(stepper?.min()).toBe(100);
      expect(stepper?.minusAtEnd()).toBe(true);
    });
  });

  it('draws no chip on a line of free text, and all three units on a line of one product (velista 0227)', async () => {
    const typed = await render({
      lines: [line({ itemIds: [], unit: 'GRAM', quantity: 500 })],
    });
    expect(segments(typed.fixture)).toEqual([]);

    TestBed.resetTestingModule();
    const loose = await render({
      lines: [line({ itemIds: [LOOSE.id], unit: 'GRAM', quantity: 500 })],
      itemNames: fakeItemNames({ items: [LOOSE] }),
    });
    expect(segments(loose.fixture)).toHaveLength(3);
  });

  it('draws pieces and weight above the reel, the line unit chosen', async () => {
    const { fixture } = await bananas();
    expect(segments(fixture).map((s) => s.textContent?.trim())).toEqual([
      'line.unit.UNIT',
      'line.unit.GRAM',
      'line.unit.MILLILITER',
    ]);
    expect(segments(fixture)[0].getAttribute('aria-checked')).toBe('true');
  });

  it('still draws the chip when a third record is gone from the catalog', async () => {
    // `item-gone` is neither held nor pending: its lookup answered nothing, which
    // `sizingOf` reads as null and not as "still loading".
    const { fixture } = await render({
      lines: [
        line({
          itemIds: ['item-gone', LOOSE.id, PIECE.id],
          quantity: 2,
          unit: 'UNIT',
        }),
      ],
      itemNames: fakeItemNames({ items: [LOOSE, PIECE] }),
    });
    expect(segments(fixture).map((s) => s.textContent?.trim())).toEqual([
      'line.unit.UNIT',
      'line.unit.GRAM',
      'line.unit.MILLILITER',
    ]);
  });

  it('sends one updateLine with the unit and its default amount, and moves the reel there', async () => {
    const { fixture, lines } = await bananas();

    segments(fixture)[1].click();
    await settle(fixture);

    expect(lines.calls.filter((call) => call.kind === 'update')).toEqual([
      { kind: 'update', lineId: LINE_ID, unit: 'GRAM', quantity: 1000 },
    ]);
    expect(fixture.componentInstance.amount()).toBe(1000);
    expect(fixture.componentInstance.unit()).toBe('GRAM');
    expect(segments(fixture)[1].getAttribute('aria-checked')).toBe('true');
  });

  it('writes the pending amount in the old unit before the unit (velista 0221, target 3)', async () => {
    const { fixture, lines } = await bananas();

    moveReel(fixture, 3);
    segments(fixture)[1].click();
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 1 },
      { kind: 'update', lineId: LINE_ID, unit: 'GRAM', quantity: 1000 },
    ]);
  });

  it('disables the chip while the write is out', async () => {
    const { fixture, lines } = await bananas();
    lines.holdWrites();

    segments(fixture)[1].click();
    await settle(fixture);
    expect(
      segments(fixture).every(
        (segment) => segment.getAttribute('aria-disabled') === 'true'
      )
    ).toBe(true);

    lines.releaseWrites();
    await settle(fixture);
    expect(
      segments(fixture).some((segment) => segment.hasAttribute('aria-disabled'))
    ).toBe(false);
  });

  it('puts the segment and the amount back when the server refuses, with the error line', async () => {
    const { fixture, lines } = await bananas();
    lines.answerNextUpdate({
      state: 'failed',
      error: new GatewayError({
        code: 'forbidden',
        status: 403,
        correlationId: 'cid-403',
      }),
    });

    segments(fixture)[1].click();
    await settle(fixture);

    expect(
      segments(fixture).map((s) => s.getAttribute('aria-checked'))
    ).toEqual(['true', 'false', 'false']);
    expect(fixture.componentInstance.amount()).toBe(2);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.error')
        ?.textContent
    ).toContain('list.error.readOnly');
  });
});

describe('LineDetailSheet: a raise of the stepper asks about the extra already bought (velista 0208, target state 11)', () => {
  const EXTRA = { above: 1, countable: 1, buyers: [{ userId: 'user-ana' }] };

  const extraHost = (fixture: ComponentFixture<LineDetailSheet>) =>
    fixture.debugElement.injector.get(ExtraAskHost);

  it('reports a raised amount and asks on the stepper, above the amount row', async () => {
    const { fixture, lines } = await render();
    lines.answerNextRaise({ extra: EXTRA });

    moveReel(fixture, 3);
    writeRun(fixture);
    await settle(fixture);
    await settle(fixture);

    expect(quantities(lines.calls)).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 1, reportExtra: true },
    ]);
    const asked = extraHost(fixture).asked();
    expect(asked?.shown).toBe(true);
    expect(asked?.quantity).toBe(3);
    expect(asked?.side).toBe('above');
    const host = fixture.nativeElement as HTMLElement;
    expect(asked?.anchor).toBe(
      host.querySelector('.amount lib-quantity-stepper')
    );
    expect(asked?.keepInSight).toBe(host.querySelector('.amount'));
    expect(extraHost(fixture).words()?.question).toContain('list.extra');
  });

  it('"Count the extra" counts from Y and the stepper shows Z', async () => {
    const { fixture, lines } = await render();
    lines.answerNextRaise({ extra: EXTRA });
    moveReel(fixture, 3);
    writeRun(fixture);
    await settle(fixture);
    await settle(fixture);

    extraHost(fixture).answerCount();
    await settle(fixture);

    expect(lines.calls.at(-1)).toEqual({
      kind: 'countExtra',
      lineId: LINE_ID,
      amount: 1,
      expect: 3,
    });
    expect(fixture.componentInstance.amount()).toBe(2);
  });

  it('asks nothing for a rename alone', async () => {
    const { fixture, lines } = await render();

    type(fixture, 'Oat milk');
    enter(fixture);
    await settle(fixture);

    expect(updates(lines.calls)).toEqual([
      { kind: 'update', lineId: LINE_ID, content: 'Oat milk' },
    ]);
    expect(extraHost(fixture).asked()).toBeNull();
  });

  it('asks nothing once the sheet is gone, throws nothing, and the line holds the amount saved', async () => {
    const { fixture, lines } = await render();
    lines.holdRaises();
    lines.answerNextRaise({ extra: EXTRA });

    moveReel(fixture, 3);
    writeRun(fixture);
    await settle(fixture);
    fixture.destroy();
    lines.releaseRaises();
    await settle(fixture);

    expect(quantities(lines.calls)).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 1, reportExtra: true },
    ]);
    expect(lines.linesIn(LIST_ID)[0]?.quantity).toBe(3);
    expect(lines.calls.filter((call) => call.kind === 'countExtra')).toEqual(
      []
    );
  });
});

describe('LineDetailSheet: what is pending is written when the sheet closes (velista 0219 and 0221)', () => {
  const typeAmount = (
    fixture: ComponentFixture<LineDetailSheet>,
    to: string
  ): void => {
    const input = fixture.debugElement
      .query(By.directive(QuantityStepper))
      .nativeElement.querySelector(
        'input[role="spinbutton"]'
      ) as HTMLInputElement;
    input.focus();
    input.value = to;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };

  it('writes a changed amount once on destroy, with no report', async () => {
    const { fixture, lines } = await render();
    const events = TestBed.inject(LineSheetEvents);
    const closing = jest.spyOn(events, 'closing');
    const written = jest.spyOn(events, 'closeWritten');

    moveReel(fixture, 5);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 3 },
    ]);
    expect(closing.mock.calls).toEqual([[LINE_ID]]);
    expect(written.mock.calls).toEqual([[LINE_ID, { state: 'kept' }]]);
  });

  it('writes nothing when nothing changed, and tells the page only that it closed', async () => {
    const { fixture, lines } = await render();
    const events = TestBed.inject(LineSheetEvents);
    const closing = jest.spyOn(events, 'closing');
    const closed = jest.spyOn(events, 'closed');

    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([]);
    expect(closing).not.toHaveBeenCalled();
    expect(closed.mock.calls).toEqual([[LINE_ID]]);
  });

  it("writes nothing when the amount was stepped back to the line's", async () => {
    const { fixture, lines } = await render();

    moveReel(fixture, 5);
    moveReel(fixture, 2);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([]);
  });

  it('sends one write for a run written in the beat, then a close', async () => {
    const { fixture, lines } = await render();

    moveReel(fixture, 1);
    writeRun(fixture);
    await settle(fixture);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: -1 },
    ]);
  });

  it('5. sends a pending name and amount, the amount first, and asks nothing', async () => {
    const { fixture, lines } = await render();
    const host = fixture.debugElement.injector.get(ExtraAskHost);

    type(fixture, 'Oat milk');
    moveReel(fixture, 5);
    fixture.destroy();
    await settle(fixture);
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 3 },
      { kind: 'update', lineId: LINE_ID, content: 'Oat milk' },
    ]);
    expect(host.asked()).toBeNull();
    expect(lines.linesIn(LIST_ID)[0]).toMatchObject({
      content: 'Oat milk',
      quantity: 5,
    });
  });

  it('writes the amount first, then records the purchase, and nothing after it', async () => {
    const { fixture, lines } = await render();

    moveReel(fixture, 5);
    await fixture.componentInstance.startBought();
    await settle(fixture);
    await fixture.componentInstance.recordBought();
    await settle(fixture);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 3 },
      { kind: 'settle', lineId: LINE_ID, outcome: 'BOUGHT', quantity: 5 },
    ]);
  });

  it('writes nothing in content scope', async () => {
    const { fixture, lines } = await render({ permissions: WRITER });

    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([]);
  });

  it('writes an amount typed and not committed', async () => {
    const { fixture, lines } = await render();

    typeAmount(fixture, '7');
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 5 },
    ]);
  });

  it('writes nothing for typed text that does not parse', async () => {
    const { fixture, lines } = await render();
    const stepper = fixture.debugElement.query(By.directive(QuantityStepper))
      .componentInstance as QuantityStepper;

    typeAmount(fixture, '');
    expect(stepper.draftAmount()).toBeNull();
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([]);
  });

  it('writes nothing for a line somebody else deleted under the sheet', async () => {
    const { fixture, lines } = await render();

    moveReel(fixture, 5);
    lines.deleteByOthers(LINE_ID);
    await settle(fixture);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([]);
  });

  it('writes nothing when only the name field was typed back and somebody else moved the amount', async () => {
    const { fixture, lines } = await render();

    type(fixture, 'Oat milk');
    type(fixture, 'Milk');
    // Bought by another person: the store goes to 0 under the sheet.
    lines.set([line({ quantity: 0, version: 2 })]);
    await settle(fixture);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([]);
  });

  it('adds what the reader stepped to what somebody else left, as the list does', async () => {
    const { fixture, lines } = await render();

    moveReel(fixture, 5);
    lines.set([line({ quantity: 0, version: 2 })]);
    await settle(fixture);
    fixture.destroy();
    await settle(fixture);

    expect(lines.calls).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 3 },
    ]);
  });

  it('tells the page a failed write, with the line as the sheet held it', async () => {
    const { fixture, lines } = await render({ lines: [line({ quantity: 0 })] });
    const written = jest.spyOn(TestBed.inject(LineSheetEvents), 'closeWritten');
    lines.failNextQuantity();

    moveReel(fixture, 1);
    fixture.destroy();
    await settle(fixture);

    expect(written.mock.calls).toEqual([
      [
        LINE_ID,
        {
          state: 'failed',
          line: line({ quantity: 0 }),
          error: expect.any(NetworkError),
        },
      ],
    ]);
  });

  it('4. tells the page once that a line left To buy, after its write', async () => {
    const { fixture } = await render();
    const events = TestBed.inject(LineSheetEvents);
    const order: string[] = [];
    jest
      .spyOn(events, 'closing')
      .mockImplementation(() => order.push('closing'));
    jest.spyOn(events, 'closed').mockImplementation(() => order.push('closed'));
    jest
      .spyOn(events, 'lowered')
      .mockImplementation(() => order.push('told lowered'));
    jest
      .spyOn(events, 'closeWritten')
      .mockImplementation((_id, outcome) => order.push(outcome.state));

    moveReel(fixture, 0);
    fixture.destroy();
    await settle(fixture);

    expect(order).toEqual(['closing', 'closed', 'lowered']);
  });

  it('10. tells it nothing for a line stepped to 0 and back, nor for one that opened at 0', async () => {
    const through = await render();
    const lowered = jest.spyOn(TestBed.inject(LineSheetEvents), 'lowered');
    const written = jest.spyOn(TestBed.inject(LineSheetEvents), 'closeWritten');
    moveReel(through.fixture, 0);
    writeRun(through.fixture);
    await settle(through.fixture);
    moveReel(through.fixture, 2);
    writeRun(through.fixture);
    await settle(through.fixture);
    through.fixture.destroy();
    await settle(through.fixture);
    expect(lowered).not.toHaveBeenCalled();
    expect(written).not.toHaveBeenCalled();

    const atZero = await render({ lines: [line({ quantity: 0 })] });
    const told = jest.spyOn(TestBed.inject(LineSheetEvents), 'lowered');
    atZero.fixture.destroy();
    await settle(atZero.fixture);
    expect(told).not.toHaveBeenCalled();
  });

  it('tells it once, with nothing left to write, for a line already written to 0', async () => {
    const { fixture } = await render();
    const lowered = jest.spyOn(TestBed.inject(LineSheetEvents), 'lowered');

    moveReel(fixture, 0);
    writeRun(fixture);
    await settle(fixture);
    expect(lowered).not.toHaveBeenCalled();
    fixture.destroy();
    await settle(fixture);

    expect(lowered.mock.calls).toEqual([[LINE_ID]]);
  });
});

describe('LineDetailSheet: what waits, what asks and what stays (velista 0221, the review of PR #1226)', () => {
  afterEach(() => jest.useRealTimers());

  const amountInput = (
    fixture: ComponentFixture<LineDetailSheet>
  ): HTMLInputElement =>
    fixture.debugElement
      .query(By.directive(QuantityStepper))
      .nativeElement.querySelector('input[role="spinbutton"]');

  it("opens the step with the amount the row's own write was answered with", async () => {
    const { fixture, lines } = await render();
    // The row flushed its run with the store as it opened the sheet.
    const answer = lines.holdOutsideWrite(LINE_ID, 4);

    button(fixture, 'list.detail.bought')?.click();
    await settle(fixture);
    expect(fixture.componentInstance.waitingFor()).toBe('bought');
    expect(fixture.componentInstance.step()).toBe('summary');

    answer(5);
    await settle(fixture);

    expect(fixture.componentInstance.step()).toBe('howMany');
    expect(fixture.componentInstance.howMany()).toBe(5);
    expect(lines.calls).toEqual([]);
  });

  it('writes a press made while "I bought this" spins, quietly, and opens the step with it', async () => {
    const { fixture, lines } = await render();
    lines.holdQuantities();

    moveReel(fixture, 5);
    button(fixture, 'list.detail.bought')?.click();
    await settle(fixture);
    // The stepper stays live while the button spins.
    moveReel(fixture, 6);
    lines.releaseQuantities();
    await settle(fixture);
    await settle(fixture);

    expect(fixture.componentInstance.step()).toBe('howMany');
    expect(fixture.componentInstance.howMany()).toBe(6);
    expect(fixture.componentInstance.runs.pending().size).toBe(0);
    // Neither write reports the extra, and nothing is left for the beat to write.
    expect(quantities(lines.calls)).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 3 },
      { kind: 'quantity', lineId: LINE_ID, delta: 1 },
    ]);
  });

  it('writes a typed draft quietly when its blur goes to "I bought this" (Chrome and Android)', async () => {
    const { fixture, lines } = await render();
    const input = amountInput(fixture);
    input.focus();
    input.value = '7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    input.dispatchEvent(
      new FocusEvent('blur', {
        relatedTarget: button(fixture, 'list.detail.bought') ?? null,
      })
    );
    fixture.detectChanges();
    await settle(fixture);

    expect(quantities(lines.calls)).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 5 },
    ]);
  });

  it('still reports a typed raise whose blur goes anywhere else', async () => {
    const { fixture, lines } = await render();
    const input = amountInput(fixture);
    input.focus();
    input.value = '7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    input.dispatchEvent(
      new FocusEvent('blur', { relatedTarget: nameField(fixture) })
    );
    fixture.detectChanges();
    await settle(fixture);

    expect(quantities(lines.calls)).toEqual([
      { kind: 'quantity', lineId: LINE_ID, delta: 5, reportExtra: true },
    ]);
  });

  it('writes no name during an IME composition, nor on the Enter that confirms it', async () => {
    const { fixture, lines } = await render();
    const input = nameField(fixture) as HTMLInputElement;
    jest.useFakeTimers();

    input.dispatchEvent(new Event('compositionstart'));
    input.value = 'にほ';
    input.dispatchEvent(new InputEvent('input', { isComposing: true }));
    jest.advanceTimersByTime(NAME_QUIET_MS * 3);
    const confirm = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      cancelable: true,
    });
    input.dispatchEvent(confirm);
    expect(confirm.defaultPrevented).toBe(false);
    expect(updates(lines.calls)).toEqual([]);

    input.value = 'にほん';
    input.dispatchEvent(new Event('compositionend'));
    jest.advanceTimersByTime(NAME_QUIET_MS - 1);
    expect(updates(lines.calls)).toEqual([]);
    jest.advanceTimersByTime(1);
    jest.useRealTimers();
    await settle(fixture);

    expect(updates(lines.calls)).toEqual([
      { kind: 'update', lineId: LINE_ID, content: 'にほん' },
    ]);
  });

  it('shows neither the approval sentence nor "Saved" of the other line on the survivor of a merge', async () => {
    const { fixture } = await render({
      permissions: WRITER,
      lines: [
        line({ content: 'Bread' }),
        line({ id: 'ln-2', content: 'Bread', quantity: 3, position: 0 }),
      ],
    });
    type(fixture, 'Bread rolls');
    expect(fixture.componentInstance.warnsAboutUnapproval()).toBe(true);

    button(fixture, 'list.detail.merge')?.click();
    await settle(fixture);
    button(fixture, 'list.merge.confirm')?.click();
    await settle(fixture);

    expect(fixture.componentInstance.lineId()).toBe('ln-2');
    expect(fixture.componentInstance.warnsAboutUnapproval()).toBe(false);
    expect(fixture.componentInstance.saveState()).toBe('idle');
    expect(textOf(fixture)).not.toContain('list.detail.unapproves');
    expect(textOf(fixture)).not.toContain('list.detail.saved');
  });
});

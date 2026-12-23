import {
  type EnvironmentProviders,
  type Provider,
  signal,
} from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
  Router,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  CATALOG_BROWSE_SERVICE,
  type CatalogBrowseServiceI,
  fakeCategoryStore,
  type FakeCategoryStore,
  type FakeIdentity,
  fakeItemNames,
  fakeLineStore,
  type FakeLineStore,
  fakeListStore,
  fakeMemberNames,
  fakeZoneStore,
  GatewayError,
  LINE_SERVICE,
  type LineServiceI,
  NetworkError,
  ProductPickStore,
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineReminderStore,
  provideFakeLineStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeSessionStore,
  provideFakeZoneStore,
} from '@portfolio/velista/data-access';
import {
  type AlsoOnVm,
  type CatalogBrowseContext,
  type CatalogItem,
  type CatalogScopeOffer,
  type CategoryNode,
  type Line,
  type ListPermission,
  type MyZone,
  QUANTITY_HOLD_DELAY_MS,
  QUANTITY_HOLD_FIRST_MS,
  QUANTITY_STEP_QUIET_MS,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  AppHistory,
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { ExtraAskHost, QuantityStepper } from '@portfolio/velista/ui';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { of } from 'rxjs';
import { DeleteLineSheet } from '../delete-line-sheet/delete-line-sheet';
import { LinePage } from './line-page';

/**
 * The line page, at the DOM (velista plan `0135`, sections 2 to 4).
 *
 * What a selector cannot hold: that a press sends the write it says it sends, that
 * a control a reader may not use is absent, and that the page reads what it needs
 * when nothing read it before.
 */

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
const LINE_ID = 'ln-1';
const ME = 'user-me';
const LINE_URL = `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/lines/${LINE_ID}`;
const MERCADONA = 'chain-mercadona';

const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];
const READER: readonly ListPermission[] = ['READ'];
const WRITER: readonly ListPermission[] = ['READ', 'WRITE'];

function line(overrides: Partial<Line> = {}): Line {
  return {
    id: LINE_ID,
    listId: LIST_ID,
    content: 'Shampoo',
    quantity: 3,
    itemIds: ['normal', 'classic'],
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
    boughtCount: 12,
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

function list(
  myPermissions: readonly ListPermission[] = ADMIN
): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Weekly shop',
    createdByUserId: ME,
    autoApproveLines: false,
    lineCount: 1,
    wantedCount: 1,
    myPermissions,
  } as ShoppingListSummary;
}

function zone(): MyZone {
  return {
    id: ZONE_ID,
    name: 'Home',
    role: 'OWNER',
    status: 'APPROVED',
    memberCount: 2,
    listCount: 1,
  } as MyZone;
}

function item(id: string, en: string): CatalogItem {
  return {
    id,
    name: { en, es: '' },
    brand: 'Deliplus',
    size: 400,
    unit: 'MILLILITER',
    productGroupId: null,
    categories: [],
    offer: null,
    chainPrices: [],
    imageUrl: null,
    unitBasis: 'LITER',
  } as unknown as CatalogItem;
}

const DAIRY: CategoryNode = {
  id: 'cat-dairy',
  parentId: null,
  slug: 'dairy',
  name: { en: 'Dairy', es: 'Lácteos' },
  position: 1,
  itemCount: 4,
};

const CONTEXT: CatalogBrowseContext = {
  state: 'priced',
  postalCodes: ['28001'],
  chains: [
    {
      supermarketId: MERCADONA,
      name: { en: 'Mercadona', es: 'Mercadona' },
      locations: 1,
      logoUrl: null,
    },
  ],
  scopes: [{ priceScopeId: 'scope-m', supermarketId: MERCADONA }],
  chainNames: new Map(),
};

function offers(price: number): readonly CatalogScopeOffer[] {
  return [
    {
      available: true,
      offer: {
        price,
        unitPrice: price * 2.5,
        comparablePrice: price * 2.5,
        comparableBasis: 'LITER',
        currency: 'EUR',
        priceScopeId: 'scope-m',
      } as CatalogScopeOffer['offer'],
    },
  ];
}

interface Options {
  readonly lines?: readonly Line[];
  readonly permissions?: readonly ListPermission[];
  readonly linesState?: 'idle' | 'loading' | 'loaded' | 'failed';
  /** What the read of the lines failed with, beside `linesState: 'failed'`. */
  readonly linesError?: unknown;
  readonly alsoOn?: AlsoOnVm;
  /** The catalog's records, in place of the two shampoos. */
  readonly items?: readonly CatalogItem[];
  /** The category tree, holding the one root by default. */
  readonly categories?: FakeCategoryStore;
  readonly identity?: FakeIdentity;
}

async function render(options: Options = {}): Promise<{
  fixture: ComponentFixture<LinePage>;
  lines: FakeLineStore;
  router: { navigateByUrl: jest.Mock };
  browse: { context: jest.Mock; scopeOffers: jest.Mock };
}> {
  TestBed.resetTestingModule();

  const lines = fakeLineStore({
    lines: options.lines ?? [line()],
    state: options.linesState ?? 'loaded',
    error: options.linesError,
  });
  const router = { navigateByUrl: jest.fn().mockResolvedValue(true) };
  const browse = {
    context: jest.fn().mockResolvedValue(CONTEXT),
    scopeOffers: jest.fn(async (itemId: string) =>
      offers(itemId === 'normal' ? 2.15 : 3.45)
    ),
  };
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });

  await TestBed.configureTestingModule({
    imports: [LinePage, RokuTranslatorTestingModule.forTesting()],
    providers: [
      ...pageProviders(options, lines, browse),
      { provide: Router, useValue: router },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(map),
          snapshot: { paramMap: map, parent: null, data: {} },
          parent: null,
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(LinePage);
  await drain(fixture);

  return { fixture, lines, router, browse };
}

/**
 * The page under a real router, with the delete sheet in its outlet, for what only a
 * routed child can show: a sheet that stays drawn while the line leaves the list.
 */
async function renderRouted(url: string): Promise<{
  harness: RouterTestingHarness;
  lines: FakeLineStore;
}> {
  TestBed.resetTestingModule();

  const lines = fakeLineStore({ lines: [line()], state: 'loaded' });
  const browse = {
    context: jest.fn().mockResolvedValue(CONTEXT),
    scopeOffers: jest.fn(async () => offers(2.15)),
  };

  await TestBed.configureTestingModule({
    imports: [RokuTranslatorTestingModule.forTesting()],
    providers: [
      ...pageProviders({}, lines, browse),
      provideRouter([
        {
          path: 'velista/en/zones/:zoneId/lists/:listId/lines/:lineId',
          component: LinePage,
          children: [{ path: 'sheet/delete', component: DeleteLineSheet }],
        },
      ]),
      {
        provide: SheetNavigation,
        useValue: {
          dismiss: jest.fn().mockResolvedValue(undefined),
          leaveTo: jest.fn().mockResolvedValue(undefined),
        },
      },
    ],
  }).compileComponents();

  const harness = await RouterTestingHarness.create(url);
  await drain(harness.fixture);

  return { harness, lines };
}

/** What both harnesses share: every store and service the page reads. */
function pageProviders(
  options: Options,
  lines: FakeLineStore,
  browse: { context: jest.Mock; scopeOffers: jest.Mock }
): (Provider | EnvironmentProviders)[] {
  const holding: Pick<LineServiceI, 'listsHoldingItem'> = {
    listsHoldingItem: async () =>
      options.alsoOn ?? { places: [], hasMore: false },
  };

  return [
    provideVelistaTesting({ basePath: '/velista' }),
    provideFakeLineStore(lines),
    provideFakeListStore(
      fakeListStore({
        lists: [list(options.permissions ?? ADMIN)],
        state: 'loaded',
      })
    ),
    provideFakeZoneStore(fakeZoneStore({ zones: [zone()] })),
    provideFakeMemberNames(fakeMemberNames({})),
    provideFakeLineReminderStore(),
    provideFakeItemNames(
      fakeItemNames({
        items: options.items ?? [
          item('normal', 'Shampoo for normal hair'),
          item('classic', 'Classic care shampoo'),
        ],
      })
    ),
    provideFakeSessionStore(options.identity ?? 'REGISTERED'),
    provideFakeCategoryStore(options.categories ?? fakeCategoryStore([DAIRY])),
    {
      provide: CATALOG_BROWSE_SERVICE,
      useValue: browse as unknown as CatalogBrowseServiceI,
    },
    { provide: LINE_SERVICE, useValue: holding },
    ProductPickStore,
    { provide: AppHistory, useValue: { depth: () => 4 } },
    { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
  ];
}

/**
 * Let the effects wake and their promises land. The price and "also on" reads
 * resolve through promises that `whenStable` does not wait for in a zoneless test.
 */
async function drain(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    fixture.detectChanges();
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }
  }
  fixture.detectChanges();
}

const textOf = (fixture: ComponentFixture<LinePage>): string =>
  fixture.nativeElement.textContent ?? '';

function buttonWith(
  fixture: ComponentFixture<LinePage>,
  key: string
): HTMLButtonElement | null {
  return (
    fixture.debugElement
      .queryAll(By.css('button'))
      .map((element) => element.nativeElement as HTMLButtonElement)
      .find((element) => (element.textContent ?? '').includes(key)) ?? null
  );
}

function stars(fixture: ComponentFixture<LinePage>): HTMLButtonElement[] {
  return fixture.debugElement
    .queryAll(By.css('button.star'))
    .map((element) => element.nativeElement as HTMLButtonElement);
}

describe('LinePage', () => {
  it('titles the header with the line and says where it is', async () => {
    const { fixture } = await render();

    expect(fixture.nativeElement.querySelector('h1')?.textContent?.trim()).toBe(
      'Shampoo'
    );
    expect(textOf(fixture)).toContain('list.page.where');
    expect(textOf(fixture)).toContain('list.page.addedBy');
  });

  it('names the list on the chevron, which is where it goes (plan 0158)', async () => {
    const { fixture } = await render();
    const chevron = fixture.nativeElement.querySelector(
      'lib-page-header button.lead'
    ) as HTMLButtonElement | null;

    expect(chevron?.getAttribute('aria-label')).toBe('list.page.toList');
  });

  describe('a line with no name of its own (velista 0144, section 5)', () => {
    const addName = (fixture: ComponentFixture<LinePage>) =>
      fixture.nativeElement.querySelector(
        '.add-name'
      ) as HTMLButtonElement | null;

    it('is titled with its product and offers Add a name, which opens the name sheet', async () => {
      const { fixture, router } = await render({
        lines: [line({ named: false })],
      });

      expect(
        fixture.nativeElement.querySelector('h1')?.textContent?.trim()
      ).toBe('Shampoo for normal hair');
      expect(addName(fixture)?.textContent).toContain('list.page.addName');

      addName(fixture)?.click();
      await drain(fixture);
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        LINE_URL + '/sheet/name'
      );
    });

    it('draws no Add a name for a named line', async () => {
      const { fixture } = await render();

      expect(addName(fixture)).toBeNull();
    });

    it('draws no Add a name for a reader who may not rename it', async () => {
      const { fixture } = await render({
        lines: [line({ named: false })],
        permissions: READER,
      });

      expect(addName(fixture)).toBeNull();
    });
  });

  describe('the number', () => {
    it('writes one run of presses once, after the quiet beat (velista 0188)', async () => {
      const { fixture, lines } = await render();
      const more = fixture.debugElement
        .queryAll(By.css('lib-quantity-stepper button'))
        .map((element) => element.nativeElement as HTMLButtonElement)[1];
      jest.useFakeTimers();

      more.click();
      fixture.detectChanges();
      more.click();
      fixture.detectChanges();
      more.click();
      fixture.detectChanges();
      expect(lines.calls.filter((call) => call.kind === 'quantity')).toEqual(
        []
      );
      expect(
        fixture.nativeElement
          .querySelector('lib-quantity-stepper')
          ?.getAttribute('data-value')
      ).toBe('6');

      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      jest.useRealTimers();
      await drain(fixture);

      expect(lines.calls.filter((call) => call.kind === 'quantity')).toEqual([
        { kind: 'quantity', lineId: LINE_ID, delta: 3, reportExtra: true },
      ]);
    });

    it('writes a run 800 ms after its last step while the finger is still down (velista 0188)', async () => {
      // The owner, 2026-11-12: kept. A minus hold from 3 repeats to 2 and 1 and stops
      // there (S8b); the finger never lifts, and the run is written all the same.
      const { fixture, lines } = await render();
      const fewer = fixture.debugElement
        .queryAll(By.css('lib-quantity-stepper button'))
        .map((element) => element.nativeElement as HTMLButtonElement)[0];
      const quantityCalls = () =>
        lines.calls.filter((call) => call.kind === 'quantity');
      jest.useFakeTimers();

      fewer.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      // The repeats land at 500 and 800 ms (velista 0194); the next one would reach
      // 0 and stops.
      jest.advanceTimersByTime(QUANTITY_HOLD_DELAY_MS + QUANTITY_HOLD_FIRST_MS);
      fixture.detectChanges();
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS - 1);
      fixture.detectChanges();
      expect(
        fixture.nativeElement
          .querySelector('lib-quantity-stepper')
          ?.getAttribute('data-value')
      ).toBe('1');
      expect(quantityCalls()).toEqual([]);

      jest.advanceTimersByTime(1);
      jest.useRealTimers();
      await drain(fixture);

      expect(quantityCalls()).toEqual([
        { kind: 'quantity', lineId: LINE_ID, delta: -2 },
      ]);
    });

    it('sends a run back to where it started as nothing', async () => {
      const { fixture, lines } = await render();
      const [fewer, more] = fixture.debugElement
        .queryAll(By.css('lib-quantity-stepper button'))
        .map((element) => element.nativeElement as HTMLButtonElement);
      jest.useFakeTimers();

      more.click();
      fixture.detectChanges();
      fewer.click();
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      jest.useRealTimers();
      await drain(fixture);

      expect(lines.calls.filter((call) => call.kind === 'quantity')).toEqual(
        []
      );
    });

    it('asks for no record of a write the network drops (velista 0159)', async () => {
      // The notice and its "Send it again" are the list page's, so an entry recorded
      // here would surface on a page that never made the write.
      const { fixture, lines } = await render();
      // A raise reports the extra (velista 0208), with no record option either.
      const raise = jest.spyOn(lines, 'raiseReportingExtra');
      const [, more] = fixture.debugElement
        .queryAll(By.css('lib-quantity-stepper button'))
        .map((element) => element.nativeElement as HTMLButtonElement);

      jest.useFakeTimers();
      more.click();
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      jest.useRealTimers();
      await drain(fixture);

      expect(raise).toHaveBeenCalledTimes(1);
      expect(raise.mock.calls[0]).toEqual([LINE_ID, 1]);
    });

    describe('the question about the extra already bought (velista 0208, target state 12)', () => {
      const EXTRA = { above: 1, countable: 1, buyers: [{ userId: null }] };

      const raiseOnce = async (fixture: ComponentFixture<LinePage>) => {
        const [, more] = fixture.debugElement
          .queryAll(By.css('lib-quantity-stepper button'))
          .map((element) => element.nativeElement as HTMLButtonElement);
        jest.useFakeTimers();
        more.click();
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        jest.useRealTimers();
        await drain(fixture);
        await drain(fixture);
      };

      it('asks on the stepper, below it, and "Count the extra" counts from Y', async () => {
        const { fixture, lines } = await render();
        lines.answerNextRaise({ extra: EXTRA });

        await raiseOnce(fixture);

        const host = fixture.debugElement.injector.get(ExtraAskHost);
        const asked = host.asked();
        expect(asked?.shown).toBe(true);
        expect(asked?.quantity).toBe(4);
        expect(asked?.side).toBe('below');
        expect(asked?.anchor).toBe(
          (fixture.nativeElement as HTMLElement).querySelector(
            '.amount lib-quantity-stepper'
          )
        );

        host.answerCount();
        await drain(fixture);
        expect(lines.calls.at(-1)).toEqual({
          kind: 'countExtra',
          lineId: LINE_ID,
          amount: 1,
          expect: 4,
        });
      });

      it('asks nothing for a report with nothing to count, nor over a sheet', async () => {
        const { fixture, lines } = await render();
        lines.answerNextRaise({
          extra: { above: 2, countable: 0, buyers: [] },
        });

        await raiseOnce(fixture);

        expect(
          fixture.debugElement.injector.get(ExtraAskHost).asked()
        ).toBeNull();
      });

      it('writes the run a quick back leaves open as a plain raise, with no report', async () => {
        // Nobody is left to ask, as on the zone list (velista 0208, stage 1).
        const { fixture, lines } = await render();
        const [, more] = fixture.debugElement
          .queryAll(By.css('lib-quantity-stepper button'))
          .map((element) => element.nativeElement as HTMLButtonElement);
        jest.useFakeTimers();
        more.click();
        fixture.detectChanges();

        fixture.destroy();
        jest.useRealTimers();
        await drain(fixture);

        expect(lines.calls.filter((call) => call.kind === 'quantity')).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 1 },
        ]);
      });

      it('asks nothing and rejects nothing when the answer lands after the page is gone', async () => {
        const { fixture, lines } = await render();
        const host = fixture.debugElement.injector.get(ExtraAskHost);
        lines.answerNextRaise({ extra: EXTRA });
        lines.holdRaises();
        const [, more] = fixture.debugElement
          .queryAll(By.css('lib-quantity-stepper button'))
          .map((element) => element.nativeElement as HTMLButtonElement);
        jest.useFakeTimers();
        more.click();
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        jest.useRealTimers();
        const write = (
          fixture.componentInstance as unknown as {
            _runWrites: Map<string, Promise<void>>;
          }
        )._runWrites.get(LINE_ID);
        expect(write).toBeDefined();

        fixture.destroy();
        lines.releaseRaises();

        await expect(write).resolves.toBeUndefined();
        expect(host.asked()).toBeNull();
        expect(lines.calls.filter((call) => call.kind === 'quantity')).toEqual([
          { kind: 'quantity', lineId: LINE_ID, delta: 1, reportExtra: true },
        ]);
      });
    });

    it('is a number with no buttons for a reader without DECIDE', async () => {
      const { fixture } = await render({ permissions: READER });

      expect(
        fixture.nativeElement.querySelector('lib-quantity-stepper')
      ).toBeNull();
      expect(
        fixture.nativeElement.querySelector('.quantity')?.textContent
      ).toContain('3');
    });
  });

  describe('the unit chip (velista 0183)', () => {
    // A line of bananas: loose by the kilo, and a bunch sold as a kilo piece.
    const LOOSE = {
      ...item('normal', 'Loose bananas'),
      size: null,
      unit: 'KILOGRAM',
      approxWeight: null,
    } as CatalogItem;
    const PIECE = {
      ...item('classic', 'Banana bunch'),
      size: null,
      unit: 'KILOGRAM',
      approxWeight: 700,
    } as CatalogItem;
    const segments = (fixture: ComponentFixture<LinePage>) =>
      [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll(
          'lib-line-unit-chip [role="radio"]'
        ),
      ] as HTMLButtonElement[];

    it('steps a weight line by the smallest step its products carry (velista 0186)', async () => {
      const { fixture } = await render({
        items: [{ ...LOOSE, quantityStep: 100 }, PIECE],
        lines: [line({ unit: 'GRAM', quantity: 1000 })],
      });
      const fewer = fixture.debugElement
        .queryAll(By.css('lib-quantity-stepper button'))
        .map((element) => element.nativeElement as HTMLButtonElement)[0];

      fewer.click();
      fixture.detectChanges();

      expect(
        fixture.nativeElement
          .querySelector('lib-quantity-stepper')
          ?.getAttribute('data-value')
      ).toBe('900');
    });

    it('draws no chip on a line of free text', async () => {
      const { fixture } = await render({ lines: [line({ itemIds: [] })] });
      expect(segments(fixture)).toEqual([]);
    });

    it('draws all three on a line of two counted packs (velista 0227)', async () => {
      const { fixture } = await render({
        items: [
          {
            ...item('normal', 'Six eggs'),
            size: 6,
            unit: 'UNIT',
          } as CatalogItem,
          {
            ...item('classic', 'A dozen'),
            size: 12,
            unit: 'UNIT',
          } as CatalogItem,
        ],
      });
      expect(segments(fixture)).toHaveLength(3);
    });

    it('draws all three for two bottles sized in millilitres (velista 0227)', async () => {
      const { fixture } = await render();
      expect(segments(fixture).map((s) => s.textContent?.trim())).toEqual([
        'line.unit.UNIT',
        'line.unit.GRAM',
        'line.unit.MILLILITER',
      ]);
    });

    it('draws all three on a line of a loose product and a kilo piece', async () => {
      const { fixture } = await render({
        items: [LOOSE, PIECE],
        lines: [line({ unit: 'UNIT', quantity: 2 })],
      });
      expect(segments(fixture).map((s) => s.textContent?.trim())).toEqual([
        'line.unit.UNIT',
        'line.unit.GRAM',
        'line.unit.MILLILITER',
      ]);
      expect(
        segments(fixture).map((s) => s.getAttribute('aria-checked'))
      ).toEqual(['true', 'false', 'false']);
      // The loose product has no price for a count until one is weighed.
      expect(textOf(fixture)).toContain('line.unit.noPrice');
    });

    it('sends one updateLine with the unit and the amount it starts at', async () => {
      const { fixture, lines } = await render({
        items: [LOOSE, PIECE],
        lines: [line({ unit: 'UNIT', quantity: 2 })],
      });

      segments(fixture)[1].click();
      await drain(fixture);

      expect(lines.calls.filter((call) => call.kind === 'update')).toEqual([
        { kind: 'update', lineId: LINE_ID, unit: 'GRAM', quantity: 1000 },
      ]);
      expect(segments(fixture)[1].getAttribute('aria-checked')).toBe('true');
    });

    it('puts the segment back and says why when the server refuses', async () => {
      const { fixture, lines } = await render({
        items: [LOOSE, PIECE],
        lines: [line({ unit: 'UNIT', quantity: 2 })],
      });
      lines.answerNextUpdate({
        state: 'failed',
        error: new GatewayError({
          code: 'forbidden',
          status: 403,
          correlationId: 'cid-403',
        }),
      });

      segments(fixture)[1].click();
      await drain(fixture);

      expect(
        segments(fixture).map((s) => s.getAttribute('aria-checked'))
      ).toEqual(['true', 'false', 'false']);
      expect(
        fixture.nativeElement.querySelector('.unit-error')?.textContent
      ).toContain('list.error.readOnly');
    });

    it('takes the refusal away once a step lands', async () => {
      const { fixture, lines } = await render({
        items: [LOOSE, PIECE],
        lines: [line({ unit: 'UNIT', quantity: 2 })],
      });
      lines.answerNextUpdate({
        state: 'failed',
        error: new GatewayError({
          code: 'forbidden',
          status: 403,
          correlationId: 'cid-403',
        }),
      });
      segments(fixture)[1].click();
      await drain(fixture);
      expect(fixture.nativeElement.querySelector('.unit-error')).not.toBeNull();

      fixture.componentInstance.step({ from: 2, to: 3, repeat: false });
      fixture.componentInstance.quantityRuns.flush(LINE_ID);
      await drain(fixture);

      expect(lines.calls.at(-1)).toMatchObject({ kind: 'quantity', delta: 1 });
      expect(fixture.nativeElement.querySelector('.unit-error')).toBeNull();
    });

    it('writes an open run before it changes the unit (velista 0188)', async () => {
      const { fixture, lines } = await render({
        items: [LOOSE, PIECE],
        lines: [line({ unit: 'UNIT', quantity: 2 })],
      });

      fixture.componentInstance.step({ from: 2, to: 3, repeat: false });
      segments(fixture)[1].click();
      await drain(fixture);

      const kinds = lines.calls.map((call) => call.kind);
      expect(kinds.indexOf('quantity')).toBeGreaterThanOrEqual(0);
      expect(kinds.indexOf('quantity')).toBeLessThan(
        kinds.lastIndexOf('update')
      );
    });

    it('sends the unit only after the open run has answered', async () => {
      // A delta in the old unit that reached the server after the change would be
      // refused, and the refusal would draw the line in the old unit again.
      const { fixture, lines } = await render({
        items: [LOOSE, PIECE],
        lines: [line({ unit: 'UNIT', quantity: 2 })],
      });
      let answer: (outcome: 'succeeded') => void = () => undefined;
      // The raise of the open run, which reports the extra (velista 0208).
      jest.spyOn(lines, 'raiseReportingExtra').mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = (state) => resolve({ state, extra: null, quantity: 3 });
          })
      );

      fixture.componentInstance.step({ from: 2, to: 3, repeat: false });
      segments(fixture)[1].click();
      await drain(fixture);
      expect(lines.calls.filter((call) => call.kind === 'update')).toEqual([]);

      answer('succeeded');
      await drain(fixture);
      expect(lines.calls.filter((call) => call.kind === 'update')).toEqual([
        { kind: 'update', lineId: LINE_ID, unit: 'GRAM', quantity: 1000 },
      ]);
    });
  });

  describe('what one piece weighs (velista 0227)', () => {
    const HAM = {
      ...item('normal', 'Loose ham'),
      size: null,
      unit: 'KILOGRAM',
      approxWeight: null,
    } as CatalogItem;
    const ham = (over: Partial<Line> = {}, options: Partial<Options> = {}) =>
      render({
        items: [HAM],
        lines: [
          line({ itemIds: ['normal'], unit: 'UNIT', quantity: 3, ...over }),
        ],
        ...options,
      });
    const estimates = (lines: FakeLineStore) =>
      lines.calls.filter((call) => call.kind === 'update');
    const fieldValue = (fixture: ComponentFixture<LinePage>) =>
      fixture.nativeElement
        .querySelector('lib-piece-field lib-quantity-stepper')
        ?.getAttribute('data-value');

    it('labels the amount stepper alone, and draws both steppers in one size', async () => {
      const { fixture } = await ham();
      const amount = fixture.nativeElement.querySelector(
        '.amount'
      ) as HTMLElement;

      expect(amount.textContent).toContain('list.detail.askedFor');
      expect(amount.querySelector('lib-line-unit-chip')).toBeNull();
      expect(
        fixture.nativeElement.querySelector('lib-line-unit-chip')
      ).not.toBeNull();
      expect(
        fixture.debugElement
          .queryAll(By.css('.fields lib-quantity-stepper'))
          .map((one) => (one.componentInstance as QuantityStepper).variant())
      ).toEqual(['sheet', 'sheet']);
    });

    it('sets, changes and clears the estimate, with null for none', async () => {
      const { fixture, lines } = await ham();
      const page = fixture.componentInstance;

      page.stepEstimate({ from: 0, to: 125, repeat: false, typed: true });
      await drain(fixture);
      expect(fieldValue(fixture)).toBe('125');
      page.stepEstimate({ from: 125, to: 150, repeat: false, typed: true });
      await drain(fixture);
      page.stepEstimate({ from: 150, to: 0, repeat: false, typed: true });
      await drain(fixture);

      expect(estimates(lines).map((call) => call.pieceEstimate)).toEqual([
        { amount: 125, unit: 'GRAM' },
        { amount: 150, unit: 'GRAM' },
        null,
      ]);
    });

    it('puts the old value back and says so when the write fails', async () => {
      const { fixture, lines } = await ham({
        pieceEstimate: { amount: 125, unit: 'GRAM' },
      });
      lines.answerNextUpdate({ state: 'failed', error: new NetworkError() });

      fixture.componentInstance.stepEstimate({
        from: 125,
        to: 150,
        repeat: false,
        typed: true,
      });
      await drain(fixture);

      expect(fieldValue(fixture)).toBe('125');
      expect(textOf(fixture)).toContain('line.estimate.notSaved');
    });

    it('keeps a typed weight while the write of the amount is out, and steps on from it', async () => {
      const { fixture, lines } = await ham();
      const page = fixture.componentInstance;
      let answer: () => void = () => undefined;
      jest.spyOn(lines, 'raiseReportingExtra').mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = () =>
              resolve({ state: 'succeeded', extra: null, quantity: 4 });
          })
      );

      page.step({ from: 3, to: 4, repeat: false, typed: true });
      page.stepEstimate({ from: 0, to: 125, repeat: false, typed: true });
      await drain(fixture);
      expect(estimates(lines)).toEqual([]);
      expect(fieldValue(fixture)).toBe('125');

      (
        fixture.nativeElement.querySelectorAll(
          'lib-piece-field button'
        ) as NodeListOf<HTMLButtonElement>
      )[1].click();
      page.estimateRuns.flush(LINE_ID);
      await drain(fixture);
      const stepped = Number(fieldValue(fixture));
      expect(stepped).toBeGreaterThan(125);

      answer();
      await drain(fixture);
      expect(estimates(lines).map((call) => call.pieceEstimate)).toEqual([
        { amount: 125, unit: 'GRAM' },
        { amount: stepped, unit: 'GRAM' },
      ]);
      expect(fieldValue(fixture)).toBe(String(stepped));
    });

    it('keeps the refusal of a weight when an amount saves, until the weight is written again', async () => {
      const { fixture, lines } = await ham();
      const page = fixture.componentInstance;
      lines.answerNextUpdate({ state: 'failed', error: new NetworkError() });
      page.stepEstimate({ from: 0, to: 125, repeat: false, typed: true });
      await drain(fixture);

      page.step({ from: 3, to: 4, repeat: false, typed: true });
      await drain(fixture);
      expect(textOf(fixture)).toContain('line.estimate.notSaved');

      page.stepEstimate({ from: 0, to: 125, repeat: false, typed: true });
      await drain(fixture);
      expect(textOf(fixture)).not.toContain('line.estimate.notSaved');
    });

    it('writes an amount and a weight typed and not committed when the page goes', async () => {
      const { fixture, lines } = await ham();
      const type = (selector: string, text: string) => {
        const input = fixture.nativeElement.querySelector(
          `${selector} input`
        ) as HTMLInputElement;
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();
      };

      type('.amount', '5');
      type('lib-piece-field', '125');
      expect(lines.calls).toEqual([]);
      fixture.destroy();
      for (let turn = 0; turn < 10; turn += 1) {
        await Promise.resolve();
      }

      expect(lines.calls).toEqual([
        { kind: 'quantity', lineId: LINE_ID, delta: 2 },
        {
          kind: 'update',
          lineId: LINE_ID,
          pieceEstimate: { amount: 125, unit: 'GRAM' },
        },
      ]);
    });

    it('is offered to a reader who only approves, on an approved line alone', async () => {
      const decider: readonly ListPermission[] = ['READ', 'DECIDE'];
      const approved = await ham({}, { permissions: decider });
      expect(fieldValue(approved.fixture)).toBe('0');
      const pending = await ham(
        { approvalStatus: 'PENDING' },
        { permissions: decider }
      );
      expect(
        pending.fixture.nativeElement.querySelector('lib-piece-field')
      ).toBeNull();
    });

    it('is not offered to a reader, or on a line that has its price', async () => {
      const reader = await ham({}, { permissions: READER });
      expect(
        reader.fixture.nativeElement.querySelector('lib-piece-field')
      ).toBeNull();
      const priced = await render();
      expect(
        priced.fixture.nativeElement.querySelector('lib-piece-field')
      ).toBeNull();
    });
  });

  describe('the products', () => {
    it('draws a card for each product, with the price it read', async () => {
      const { fixture, browse } = await render();

      const cards = fixture.nativeElement.querySelectorAll(
        'lib-line-product-rail li'
      );
      expect(cards).toHaveLength(2);
      expect(textOf(fixture)).toContain('Shampoo for normal hair');
      expect(textOf(fixture)).toContain('2.15');
      expect(browse.context).toHaveBeenCalledTimes(1);
      expect(browse.scopeOffers).toHaveBeenCalledTimes(2);
      // Two products, so one of them is the cheapest.
      expect(textOf(fixture)).toContain('list.page.card.cheapest');
    });

    it('draws the cheapest card first when the line holds the dearer one first', async () => {
      const { fixture } = await render({
        lines: [line({ itemIds: ['classic', 'normal'] })],
      });

      expect(
        fixture.nativeElement.querySelector('lib-line-product-rail li')
          ?.textContent
      ).toContain('Shampoo for normal hair');
    });

    it('opens the sheet that says which product a shopper gets, from the info button', async () => {
      const { fixture, router } = await render({ permissions: READER });
      const info = fixture.nativeElement.querySelector(
        'button.info'
      ) as HTMLButtonElement;

      expect(info.getAttribute('aria-label')).toBe('list.page.aboutLabel');
      info.click();
      await drain(fixture);

      expect(router.navigateByUrl).toHaveBeenCalledWith(
        LINE_URL + '/sheet/about-products'
      );
    });

    it('has no info button on a line with no products', async () => {
      const { fixture } = await render({ lines: [line({ itemIds: [] })] });

      expect(fixture.nativeElement.querySelector('button.info')).toBeNull();
    });

    it('opens the catalog that chooses the products of the line from Change, with them ticked (velista 0146)', async () => {
      const { fixture, router } = await render();

      buttonWith(fixture, 'list.page.productsChange')?.click();
      await drain(fixture);

      expect(router.navigateByUrl).toHaveBeenCalledWith(`${LINE_URL}/products`);
      expect(TestBed.inject(ProductPickStore).request()).toMatchObject({
        kind: 'set',
        lineId: LINE_ID,
        forLabel: 'list.row.pickFor',
        forDetail: 'Weekly shop',
        chosenIds: ['normal', 'classic'],
        returnUrl: LINE_URL,
        returnDepth: 4,
      });
      expect(TestBed.inject(ProductPickStore).ticked()).toEqual([
        'normal',
        'classic',
      ]);
    });

    it('says No product yet, one sentence and Choose a product on a line with none (velista 0146)', async () => {
      const { fixture, router } = await render({
        lines: [line({ itemIds: [] })],
      });

      expect(
        fixture.nativeElement.querySelector('lib-line-product-rail')
      ).toBeNull();
      expect(textOf(fixture)).toContain('list.page.productsNone');
      expect(textOf(fixture)).toContain('list.page.productsWhy');
      expect(textOf(fixture)).not.toContain('list.page.productsTitle');
      expect(buttonWith(fixture, 'list.page.productsChange')).toBeNull();

      buttonWith(fixture, 'list.page.productsChoose')?.click();
      await drain(fixture);
      expect(router.navigateByUrl).toHaveBeenCalledWith(`${LINE_URL}/products`);
      expect(TestBed.inject(ProductPickStore).request()?.chosenIds).toEqual([]);
    });

    it('offers Change and Choose a product to a writer on an approved line (backend 0076)', async () => {
      const withProducts = await render({ permissions: WRITER });
      expect(
        buttonWith(withProducts.fixture, 'list.page.productsChange')
      ).not.toBeNull();

      const empty = await render({
        permissions: WRITER,
        lines: [line({ itemIds: [] })],
      });
      expect(
        buttonWith(empty.fixture, 'list.page.productsChoose')
      ).not.toBeNull();
    });

    it('offers neither Change nor Choose a product to a reader who may not edit', async () => {
      const withProducts = await render({ permissions: READER });
      expect(
        buttonWith(withProducts.fixture, 'list.page.productsChange')
      ).toBeNull();

      const empty = await render({
        permissions: READER,
        lines: [line({ itemIds: [] })],
      });
      expect(buttonWith(empty.fixture, 'list.page.productsChoose')).toBeNull();
      expect(textOf(empty.fixture)).toContain('list.page.productsNone');
    });
  });

  describe('the favourite', () => {
    it('makes the product of the pressed star the favourite', async () => {
      const { fixture, lines } = await render();

      stars(fixture)[1].click();
      await drain(fixture);

      expect(lines.calls.filter((call) => call.kind === 'update')).toEqual([
        { kind: 'update', lineId: LINE_ID, favoriteItemId: 'classic' },
      ]);
    });

    it('draws the favourite first with its star pressed, and clears it on a second press', async () => {
      const { fixture, lines } = await render({
        lines: [line({ favoriteItemId: 'classic' })],
      });

      const [first, second] = stars(fixture);
      expect(first.getAttribute('aria-pressed')).toBe('true');
      expect(second.getAttribute('aria-pressed')).toBe('false');
      expect(
        fixture.nativeElement.querySelector('lib-line-product-rail li')
          ?.textContent
      ).toContain('Classic care shampoo');

      first.click();
      await drain(fixture);

      expect(lines.calls.filter((call) => call.kind === 'update')).toEqual([
        { kind: 'update', lineId: LINE_ID, favoriteItemId: null },
      ]);
    });

    it('asks for the price of a favourite the line holds past the products it reads on opening', async () => {
      const others = Array.from({ length: 24 }, (_, index) => `other-${index}`);
      const { browse } = await render({
        lines: [
          line({ itemIds: [...others, 'classic'], favoriteItemId: 'classic' }),
        ],
      });

      const asked = browse.scopeOffers.mock.calls.map(([itemId]) => itemId);
      expect(asked).toContain('classic');
      expect(asked).not.toContain('other-23');
    });

    it('shows a reader the favourite as a mark, and no star to press', async () => {
      const { fixture } = await render({
        permissions: READER,
        lines: [line({ favoriteItemId: 'classic' })],
      });

      expect(stars(fixture)).toHaveLength(0);
      expect(
        fixture.nativeElement.querySelectorAll('.star.is-mark')
      ).toHaveLength(1);
    });
  });

  describe('the rows', () => {
    it('opens the supermarket sheet, the history page and the comments', async () => {
      const { fixture, router } = await render();

      buttonWith(fixture, 'list.page.supermarket')?.click();
      buttonWith(fixture, 'list.page.history')?.click();
      buttonWith(fixture, 'list.page.comments')?.click();
      await drain(fixture);

      expect(router.navigateByUrl.mock.calls.map(([url]) => url)).toEqual([
        `${LINE_URL}/sheet/supermarket`,
        `${LINE_URL}/history`,
        `${LINE_URL}/sheet/comments`,
      ]);
    });

    it('says Any with no supermarket, and the name with one', async () => {
      const any = await render();
      expect(textOf(any.fixture)).toContain('list.page.supermarketAny');

      const chosen = await render({
        lines: [line({ preferredSupermarketId: MERCADONA })],
      });
      expect(textOf(chosen.fixture)).toContain('Mercadona');
      expect(textOf(chosen.fixture)).not.toContain('list.page.supermarketAny');
    });

    it('does not let a reader open the supermarket sheet', async () => {
      const { fixture } = await render({ permissions: READER });

      expect(textOf(fixture)).toContain('list.page.supermarket');
      expect(buttonWith(fixture, 'list.page.supermarket')).toBeNull();
    });
  });

  describe('the reminder row (velista 0231)', () => {
    it('stands between the supermarket and the history, and opens the pane', async () => {
      const { fixture, router } = await render();
      const rows = [
        ...fixture.nativeElement.querySelectorAll('.rows .row'),
      ].map((row: HTMLElement) => row.textContent ?? '');
      const at = (key: string) => rows.findIndex((row) => row.includes(key));

      expect(at('list.reminder.row')).toBeGreaterThan(
        at('list.page.supermarket')
      );
      expect(at('list.page.history')).toBeGreaterThan(at('list.reminder.row'));

      buttonWith(fixture, 'list.reminder.row')?.click();
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `${LINE_URL}/sheet/reminder`
      );
    });

    it('says what a person chose before the server answers', async () => {
      const { fixture } = await render({
        lines: [line({ reminder: { enabled: true, days: 14, amount: 3 } })],
      });

      const row = buttonWith(fixture, 'list.reminder.row');
      expect(row?.textContent).toContain('list.reminder.days · 3');
      expect(row?.textContent).toContain('list.reminder.byHand');
    });
  });

  describe('the category row (velista 0225)', () => {
    const FREE = { itemIds: [] };

    it('is drawn for a line with no product, and says No category', async () => {
      const { fixture, router } = await render({ lines: [line(FREE)] });

      const row = buttonWith(fixture, 'list.page.category');
      expect(row?.textContent).toContain('list.page.categoryNone');
      expect(textOf(fixture)).not.toContain('list.page.supermarket');

      row?.click();
      await drain(fixture);
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `${LINE_URL}/sheet/category`
      );
    });

    it('is not drawn for a line with a product, whatever it stores', async () => {
      const { fixture } = await render({
        lines: [line({ categoryId: DAIRY.id })],
      });

      expect(textOf(fixture)).not.toContain('list.page.category');
    });

    it('names the root the line is in', async () => {
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: DAIRY.id })],
      });

      expect(buttonWith(fixture, 'list.page.category')?.textContent).toContain(
        'Dairy'
      );
    });

    it('says Unknown category for an id the tree does not hold', async () => {
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: 'deleted' })],
      });

      const row = buttonWith(fixture, 'list.page.category');
      expect(row?.textContent).toContain('list.page.categoryUnknown');
      expect(row?.textContent).not.toContain('list.page.categoryNone');
    });

    it('claims nothing about the category when the tree could not be read', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: 'deleted' })],
        categories,
      });
      categories.fail();
      await drain(fixture);

      expect(textOf(fixture)).toContain('list.page.category');
      expect(textOf(fixture)).not.toContain('list.page.categoryUnknown');
      expect(textOf(fixture)).not.toContain('list.page.categoryNone');
    });

    it('asks for the tree and claims nothing until it lands', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: DAIRY.id })],
        categories,
      });

      expect(categories.ensured()).toBe(1);
      expect(textOf(fixture)).toContain('list.page.category');
      expect(textOf(fixture)).not.toContain('list.page.categoryNone');

      categories.land([DAIRY]);
      await drain(fixture);
      expect(textOf(fixture)).toContain('Dairy');
    });

    it('is text with no button for a reader', async () => {
      const { fixture } = await render({
        lines: [line({ ...FREE, categoryId: DAIRY.id })],
        permissions: READER,
      });

      expect(textOf(fixture)).toContain('Dairy');
      expect(buttonWith(fixture, 'list.page.category')).toBeNull();
    });

    it('opens for a guest who may write the list, as for a member', async () => {
      const { fixture, router } = await render({
        lines: [line(FREE)],
        permissions: ['READ', 'WRITE'],
        identity: 'TEMPORARY',
      });

      buttonWith(fixture, 'list.page.category')?.click();
      await drain(fixture);
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `${LINE_URL}/sheet/category`
      );
    });

    it('is text with no button for a guest who may only read the list', async () => {
      const { fixture } = await render({
        lines: [line(FREE)],
        permissions: READER,
        identity: 'TEMPORARY',
      });

      expect(textOf(fixture)).toContain('list.page.categoryNone');
      expect(buttonWith(fixture, 'list.page.category')).toBeNull();
    });
  });

  describe('the three dots', () => {
    it('open the menu sheet', async () => {
      const { fixture, router } = await render();

      (
        fixture.nativeElement.querySelector(
          'button[libPageHeaderAction]'
        ) as HTMLButtonElement
      ).click();
      await drain(fixture);

      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `${LINE_URL}/sheet/menu`
      );
    });

    it('are absent for a reader, whose menu would be empty', async () => {
      const { fixture } = await render({ permissions: READER });

      expect(
        fixture.nativeElement.querySelector('button[libPageHeaderAction]')
      ).toBeNull();
    });
  });

  describe('also on', () => {
    it('is absent when no other list wants a product', async () => {
      const { fixture } = await render();
      expect(textOf(fixture)).not.toContain('list.page.alsoOn');
    });

    it('lists the other lists as rows', async () => {
      const { fixture } = await render({
        alsoOn: {
          places: [{ listId: 'l2', listName: 'Party list', zoneName: 'Home' }],
          hasMore: true,
        },
      });

      expect(textOf(fixture)).toContain('list.page.alsoOn');
      expect(textOf(fixture)).toContain('Party list');
      expect(textOf(fixture)).toContain('list.page.alsoOnMore');
    });
  });

  describe('loading (section 4)', () => {
    it('reads the lines when nothing holds them, and draws the skeleton', async () => {
      const { fixture, lines } = await render({
        lines: [],
        linesState: 'idle',
      });

      expect(lines.loadCount()).toBe(1);
      expect(fixture.nativeElement.querySelector('.bones')).not.toBeNull();
      expect(
        fixture.nativeElement.querySelector('h1')?.textContent?.trim()
      ).toBe('line.title');
    });

    it('does not read lines the store already holds', async () => {
      const { lines } = await render();
      expect(lines.loadCount()).toBe(0);
    });

    it('says the line is gone on a list read to its end that does not hold it', async () => {
      const { fixture } = await render({ lines: [] });

      expect(textOf(fixture)).toContain('list.gone.unavailable');
      expect(buttonWith(fixture, 'list.page.toList')).not.toBeNull();
    });

    it('offers to try again when the read failed', async () => {
      const { fixture, lines } = await render({
        lines: [],
        linesState: 'failed',
      });

      buttonWith(fixture, 'list.page.retry')?.click();
      await drain(fixture);

      expect(textOf(fixture)).toContain('list.page.failed');
      expect(lines.loadCount()).toBe(1);
    });
  });

  /**
   * Velista 0156. A line of a list this reader may not read drew the generic failure
   * and a Try again that only asked to be refused again; a line of another list said
   * it was deleted.
   */
  describe('a line you cannot read (velista 0156)', () => {
    const forbidden = new GatewayError({
      code: 'forbidden',
      status: 403,
      correlationId: 'cid-403',
    });

    it('draws the not available sentence and a way back to the group, and no retry', async () => {
      const { fixture, router } = await render({
        lines: [],
        linesState: 'failed',
        linesError: forbidden,
      });

      expect(textOf(fixture)).toContain('list.error.notAvailable');
      expect(textOf(fixture)).not.toContain('list.page.failed');
      expect(buttonWith(fixture, 'list.page.retry')).toBeNull();

      buttonWith(fixture, 'list.header.back')?.click();
      await drain(fixture);

      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `/velista/en/zones/${ZONE_ID}`,
        { replaceUrl: true }
      );
    });

    it('says the same on a 404, so the two cannot be told apart', async () => {
      const { fixture } = await render({
        lines: [],
        linesState: 'failed',
        linesError: new GatewayError({
          code: 'not_found',
          status: 404,
          correlationId: 'cid-404',
        }),
      });

      expect(textOf(fixture)).toContain('list.error.notAvailable');
      expect(buttonWith(fixture, 'list.page.retry')).toBeNull();
    });

    it('draws no sheet over a line it cannot read', async () => {
      const gone = await render({
        lines: [],
        linesState: 'failed',
        linesError: forbidden,
      });
      expect(
        gone.fixture.nativeElement.querySelector('router-outlet')
      ).toBeNull();

      const ready = await render();
      expect(
        ready.fixture.nativeElement.querySelector('router-outlet')
      ).not.toBeNull();
    });

    it('keeps the sheet that is open when another user deletes the line, so its notice is drawn', async () => {
      const { harness, lines } = await renderRouted(LINE_URL + '/sheet/delete');
      const page = harness.fixture.nativeElement as HTMLElement;
      expect(page.querySelector('lib-delete-line-sheet')).not.toBeNull();

      lines.deleteByOthers(LINE_ID);
      await drain(harness.fixture);

      expect(page.querySelector('router-outlet')).not.toBeNull();
      expect(page.querySelector('lib-delete-line-sheet')).not.toBeNull();
      expect(page.textContent).toContain('list.gone.byOthers');
    });

    it('says a line absent from a loaded list is no longer in this list, in both languages', async () => {
      const { fixture } = await render({ lines: [] });

      expect(textOf(fixture)).toContain('list.gone.unavailable');
      expect(buttonWith(fixture, 'list.page.toList')).not.toBeNull();

      // The testing translator echoes the key, so the words are read from the files.
      const i18n = join(
        __dirname,
        '..',
        '..',
        '..',
        '..',
        'ui',
        'assets',
        'i18n'
      );
      const words = (locale: string): string =>
        JSON.parse(readFileSync(join(i18n, `${locale}.json`), 'utf8')).list.gone
          .unavailable;
      expect(words('en')).toBe('That line is no longer in this list');
      expect(words('es')).toBe('Esa línea ya no está en esta lista');
    });
  });
});

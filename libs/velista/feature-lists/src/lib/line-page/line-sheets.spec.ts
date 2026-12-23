import { signal, type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  CATALOG_BROWSE_SERVICE,
  type CatalogBrowseServiceI,
  fakeCategoryStore,
  type FakeCategoryStore,
  fakeItemNames,
  type FakeItemNames,
  fakeLineStore,
  type FakeLineStore,
  fakeListStore,
  type FakeListStore,
  GatewayError,
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineStore,
  provideFakeListStore,
} from '@portfolio/velista/data-access';
import type {
  CatalogBrowseContext,
  CatalogItem,
  CatalogScopeOffer,
  CategoryNode,
  Line,
  ListPermission,
  ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { SheetShell } from '@portfolio/velista/ui';
import { of } from 'rxjs';
import { LineCategorySheet } from '../line-category-sheet/line-category-sheet';
import { LineWriteQueue } from '../line-detail-sheet/line-write-queue';
import { LineMenuSheet } from '../line-menu-sheet/line-menu-sheet';
import { LineProductsInfoSheet } from '../line-products-info-sheet/line-products-info-sheet';
import { LineSupermarketSheet } from '../line-supermarket-sheet/line-supermarket-sheet';
import { RenameLineSheet } from '../rename-line-sheet/rename-line-sheet';
import { LineProductPrices } from './line-product-prices';

/**
 * The three sheets over the line page, at the DOM (velista `0135`, sections 3.2
 * and 6): what each one writes, and where each one goes when it closes.
 */

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
const LINE_ID = 'ln-1';
const LINE_URL = `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}/lines/${LINE_ID}`;
const LIST_URL = `/velista/en/zones/${ZONE_ID}/lists/${LIST_ID}`;
const MERCADONA = 'chain-mercadona';
const LIDL = 'chain-lidl';

const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];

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
    approvalStatus: 'PENDING',
    boughtCount: 0,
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

function list(myPermissions: readonly ListPermission[]): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Weekly shop',
    createdByUserId: 'user-me',
    autoApproveLines: false,
    lineCount: 1,
    wantedCount: 1,
    myPermissions,
  } as ShoppingListSummary;
}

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
    {
      supermarketId: LIDL,
      name: { en: 'Lidl', es: 'Lidl' },
      locations: 1,
      logoUrl: null,
    },
  ],
  scopes: [
    { priceScopeId: 'scope-m', supermarketId: MERCADONA },
    { priceScopeId: 'scope-l', supermarketId: LIDL },
  ],
  chainNames: new Map(),
};

/** Mercadona sells both products. Lidl sells neither. */
function offers(price: number): readonly CatalogScopeOffer[] {
  return [
    {
      available: true,
      offer: {
        price,
        unitPrice: null,
        currency: 'EUR',
        priceScopeId: 'scope-m',
      } as CatalogScopeOffer['offer'],
    },
  ];
}

interface Rendered<T> {
  fixture: ComponentFixture<T>;
  lines: FakeLineStore;
  sheets: { dismiss: jest.Mock; leaveTo: jest.Mock };
}

async function render<T>(
  component: Type<T>,
  options: {
    lines?: readonly Line[];
    permissions?: readonly ListPermission[];
    itemNames?: FakeItemNames;
    categories?: FakeCategoryStore;
    /** What each product costs at the scopes near the reader. */
    offers?: (itemId: string) => readonly CatalogScopeOffer[];
    /** A translator that echoes the values a sentence was given. */
    echoValues?: boolean;
    /** What the route says of itself. Over the line page when not stated. */
    data?: Record<string, unknown>;
    /** The lists of the group, in place of the one with `permissions`. */
    lists?: FakeListStore;
  } = {}
): Promise<Rendered<T>> {
  TestBed.resetTestingModule();

  const lines = fakeLineStore({
    lines: options.lines ?? [line()],
    state: 'loaded',
  });
  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const browse = {
    context: jest.fn().mockResolvedValue(CONTEXT),
    scopeOffers: jest.fn(async (itemId: string) =>
      options.offers === undefined
        ? offers(itemId === 'normal' ? 2.15 : 3.45)
        : options.offers(itemId)
    ),
  };
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });

  await TestBed.configureTestingModule({
    imports: [component, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeLineStore(lines),
      provideFakeItemNames(options.itemNames),
      provideFakeCategoryStore(options.categories),
      provideFakeListStore(
        options.lists ??
          fakeListStore({
            lists: [list(options.permissions ?? ADMIN)],
            state: 'loaded',
          })
      ),
      // The line page provides it to the sheets in its outlet.
      LineProductPrices,
      {
        provide: CATALOG_BROWSE_SERVICE,
        useValue: browse as unknown as CatalogBrowseServiceI,
      },
      { provide: SheetNavigation, useValue: sheets },
      { provide: Router, useValue: { navigateByUrl: jest.fn() } },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      // Listed after the testing module's own, which is what makes it win.
      ...(options.echoValues === true
        ? [
            {
              provide: RokuTranslatorService,
              useValue: {
                loaded: signal(true),
                locale: signal('en'),
                getLocale: () => 'en',
                t: (
                  key: string,
                  _ns?: string,
                  _l?: string,
                  values?: unknown
                ) =>
                  values === undefined
                    ? key
                    : `${key}:${JSON.stringify(values)}`,
              },
            },
          ]
        : []),
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(map),
          snapshot: {
            paramMap: map,
            parent: null,
            data: options.data ?? { overLinePage: true },
          },
          parent: null,
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(component);
  await drain(fixture);

  return { fixture, lines, sheets };
}

async function drain<T>(fixture: ComponentFixture<T>): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    fixture.detectChanges();
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }
  }
  fixture.detectChanges();
}

function buttonWith<T>(
  fixture: ComponentFixture<T>,
  key: string
): HTMLButtonElement | null {
  return (
    fixture.debugElement
      .queryAll(By.css('button'))
      .map((element) => element.nativeElement as HTMLButtonElement)
      .find((element) => (element.textContent ?? '').includes(key)) ?? null
  );
}

const textOf = <T>(fixture: ComponentFixture<T>): string =>
  fixture.nativeElement.textContent ?? '';

const updates = (lines: FakeLineStore) =>
  lines.calls.filter((call) => call.kind === 'update');

const WRITE_MS = 400;

/** Every update answers {@link WRITE_MS} after it is sent, on fake timers. */
function slowWrites(lines: FakeLineStore): void {
  const update = lines.updateLine.bind(lines);
  jest.spyOn(lines, 'updateLine').mockImplementation(async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, WRITE_MS));
    return update(...args);
  });
}

/** Let the held write answer, and what waits on it run. */
async function answerWrite(): Promise<void> {
  await jest.advanceTimersByTimeAsync(WRITE_MS);
}

/** How long the panel falls, where a stylesheet says so. jsdom has none. */
const FALL_MS = 200;

/** The shell of the sheet, with an exit fall that takes {@link FALL_MS}. */
function fallingShell<T>(fixture: ComponentFixture<T>): SheetShell {
  const shell = fixture.debugElement.query(By.directive(SheetShell))
    .componentInstance as SheetShell;
  jest
    .spyOn(shell as unknown as { _motionDuration(): number }, '_motionDuration')
    .mockReturnValue(FALL_MS);
  return shell;
}

/** The dialog, on the page: an element that is not on it cannot take the focus. */
function panelOnPage<T>(fixture: ComponentFixture<T>): HTMLElement {
  document.body.appendChild(fixture.nativeElement);
  return fixture.nativeElement.querySelector('.panel') as HTMLElement;
}

/** A key pressed on whatever has the focus. False when the browser may not act on it. */
const press = (key: string, init: KeyboardEventInit = {}): boolean =>
  (document.activeElement as HTMLElement).dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    })
  );

describe('LineMenuSheet', () => {
  it('is titled with the line and offers the name and the delete', async () => {
    const { fixture } = await render(LineMenuSheet);

    expect(textOf(fixture)).toContain('Shampoo');
    expect(buttonWith(fixture, 'list.menu.rename')).not.toBeNull();
    expect(buttonWith(fixture, 'list.menu.delete')).not.toBeNull();
  });

  it('offers Add a name for a line with no name of its own (velista 0144)', async () => {
    const { fixture, sheets } = await render(LineMenuSheet, {
      lines: [line({ named: false })],
    });

    expect(buttonWith(fixture, 'list.menu.rename')).toBeNull();
    const add = buttonWith(fixture, 'list.menu.addName');
    expect(add?.getAttribute('aria-label')).toBe('list.menu.addNameLabel');

    add?.click();
    await drain(fixture);
    expect(sheets.leaveTo).toHaveBeenCalledWith(`${LINE_URL}/sheet/name`);
  });

  it('replaces itself with the sheet of the row that was pressed', async () => {
    const rename = await render(LineMenuSheet);
    buttonWith(rename.fixture, 'list.menu.rename')?.click();
    await drain(rename.fixture);
    expect(rename.sheets.leaveTo).toHaveBeenCalledWith(
      `${LINE_URL}/sheet/name`
    );

    const remove = await render(LineMenuSheet);
    buttonWith(remove.fixture, 'list.menu.delete')?.click();
    await drain(remove.fixture);
    expect(remove.sheets.leaveTo).toHaveBeenCalledWith(
      `${LINE_URL}/sheet/confirm/delete`
    );
  });

  it('leaves out a row the reader may not use, and never disables one', async () => {
    // A writer on an approved line may fix its name and may not delete it.
    const { fixture } = await render(LineMenuSheet, {
      permissions: ['READ', 'WRITE'],
      lines: [line({ approvalStatus: 'APPROVED' })],
    });

    expect(buttonWith(fixture, 'list.menu.rename')).not.toBeNull();
    expect(buttonWith(fixture, 'list.menu.delete')).toBeNull();
    expect(fixture.nativeElement.querySelector('button:disabled')).toBeNull();
  });

  it('closes onto the line page', async () => {
    const { fixture, sheets } = await render(LineMenuSheet);

    await fixture.componentInstance.dismiss();

    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
  });
});

describe('LineProductsInfoSheet', () => {
  it('says which product a shopper gets, in four sentences that name the line', async () => {
    const { fixture } = await render(LineProductsInfoSheet);

    expect(fixture.nativeElement.querySelectorAll('.say')).toHaveLength(4);
    expect(textOf(fixture)).toContain('list.page.about.title');
    expect(fixture.componentInstance.lineName()).toBe('Shampoo');
  });

  it('closes onto the line page', async () => {
    const { fixture, sheets } = await render(LineProductsInfoSheet);

    buttonWith(fixture, 'list.page.about.close')?.click();
    await drain(fixture);

    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
  });
});

describe('RenameLineSheet', () => {
  function type(fixture: ComponentFixture<RenameLineSheet>, value: string) {
    const field = fixture.nativeElement.querySelector(
      'input'
    ) as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('starts with the name of the line, and Save waits for a change', async () => {
    const { fixture } = await render(RenameLineSheet);

    expect(
      (fixture.nativeElement.querySelector('input') as HTMLInputElement).value
    ).toBe('Shampoo');
    expect(buttonWith(fixture, 'list.rename.save')?.disabled).toBe(true);
  });

  it('saves the new name, trimmed, and closes onto the line page', async () => {
    const { fixture, lines, sheets } = await render(RenameLineSheet);

    type(fixture, '  Champú  ');
    buttonWith(fixture, 'list.rename.save')?.click();
    await drain(fixture);

    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, content: 'Champú' },
    ]);
    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
  });

  it('does not save an empty name on a line with no product', async () => {
    const { fixture, lines } = await render(RenameLineSheet, {
      lines: [line({ itemIds: [] })],
    });

    type(fixture, '   ');
    expect(buttonWith(fixture, 'list.rename.save')?.disabled).toBe(true);
    await fixture.componentInstance.save();

    expect(updates(lines)).toEqual([]);
  });

  describe('the name sheet (velista 0144, section 4)', () => {
    const NORMAL: CatalogItem = {
      id: 'normal',
      name: { en: 'Shampoo for normal hair', es: 'Champú cabello normal' },
      brand: 'Deliplus',
      size: 400,
      unit: 'MILLILITER',
      productGroupId: null,
    } as CatalogItem;

    function named(): FakeItemNames {
      return fakeItemNames({ items: [NORMAL] });
    }

    function field(
      fixture: ComponentFixture<RenameLineSheet>
    ): HTMLInputElement {
      return fixture.nativeElement.querySelector('input') as HTMLInputElement;
    }

    it('says what a name is for, and names the product the line shows', async () => {
      const { fixture } = await render(RenameLineSheet, { itemNames: named() });
      const text = fixture.nativeElement.textContent as string;

      expect(text).toContain('list.rename.title');
      expect(text).toContain('list.rename.note');
      expect(
        fixture.nativeElement.querySelector('.product')?.textContent
      ).toContain('Shampoo for normal hair');
    });

    it('draws no product line for a line with none', async () => {
      const { fixture } = await render(RenameLineSheet, {
        lines: [line({ itemIds: [] })],
        itemNames: named(),
      });

      expect(fixture.nativeElement.querySelector('.product')).toBeNull();
    });

    it('starts empty for a line that is not named, and waits for words', async () => {
      const { fixture, lines } = await render(RenameLineSheet, {
        lines: [line({ named: false, content: 'Shampoo for normal hair' })],
        itemNames: named(),
      });

      expect(field(fixture).value).toBe('');
      expect(field(fixture).placeholder).toBe('Shampoo for normal hair');
      expect(buttonWith(fixture, 'list.rename.save')?.disabled).toBe(true);

      type(fixture, 'For the gym bag');
      buttonWith(fixture, 'list.rename.save')?.click();
      await drain(fixture);

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, content: 'For the gym bag' },
      ]);
    });

    it('starts empty for an old line named after its product', async () => {
      const { fixture } = await render(RenameLineSheet, {
        lines: [line({ named: true, content: 'Champú cabello normal' })],
        itemNames: named(),
      });

      expect(field(fixture).value).toBe('');
    });

    it('takes the name away with an empty save, sending the product name', async () => {
      const { fixture, lines, sheets } = await render(RenameLineSheet, {
        itemNames: named(),
      });

      type(fixture, '');
      expect(buttonWith(fixture, 'list.rename.save')?.disabled).toBe(false);
      buttonWith(fixture, 'list.rename.save')?.click();
      await drain(fixture);

      expect(updates(lines)).toEqual([
        {
          kind: 'update',
          lineId: LINE_ID,
          named: false,
          content: 'Shampoo for normal hair',
        },
      ]);
      expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
    });

    it('takes the name away with no words while the product name is not loaded', async () => {
      const { fixture, lines } = await render(RenameLineSheet);

      type(fixture, '');
      buttonWith(fixture, 'list.rename.save')?.click();
      await drain(fixture);

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, named: false },
      ]);
    });

    it('closes with Cancel, writing nothing', async () => {
      const { fixture, lines, sheets } = await render(RenameLineSheet);

      buttonWith(fixture, 'list.rename.cancel')?.click();
      await drain(fixture);

      expect(updates(lines)).toEqual([]);
      expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
    });
  });

  it('renames beside a line of the name in another category with no question (the owner, 2026-12-22)', async () => {
    const { fixture, lines, sheets } = await render(RenameLineSheet, {
      lines: [
        line({ content: 'Sopas', itemIds: [] }),
        line({
          id: 'ln-2',
          content: 'Sopa',
          itemIds: [],
          categoryId: 'cat-1',
          position: 2,
        }),
      ],
    });

    type(fixture, 'Sopa');
    buttonWith(fixture, 'list.rename.save')?.click();
    await drain(fixture);

    // The sheet asks only what the server asks: nothing here comes from the store.
    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, content: 'Sopa' },
    ]);
    expect(fixture.componentInstance.merge()).toBeNull();
    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
    expect(lines.linesIn(LIST_ID)).toHaveLength(2);
  });

  it('asks before a merge, and merges with the confirmation', async () => {
    const { fixture, lines, sheets } = await render(RenameLineSheet, {
      lines: [line(), line({ id: 'ln-2', content: 'Champú', quantity: 2 })],
    });
    lines.answerNextUpdate({
      state: 'failed',
      error: new GatewayError({
        code: 'line_merge_required',
        status: 409,
        correlationId: 'spec',
        details: {
          otherLineId: 'ln-2',
          otherContent: 'Champú',
          otherQuantity: 2,
        },
      }),
    });

    type(fixture, 'Champú');
    await fixture.componentInstance.save();
    await drain(fixture);

    expect(textOf(fixture)).toContain('list.merge.taken');
    expect(sheets.dismiss).not.toHaveBeenCalled();

    // The earlier line survives, so the sheet goes to the page of that line.
    lines.answerNextUpdate({
      state: 'succeeded',
      line: { id: 'ln-2', content: 'Champú', quantity: 5 },
      absorbedLineId: LINE_ID,
    });
    buttonWith(fixture, 'list.merge.confirm')?.click();
    await drain(fixture);

    expect(updates(lines)[1]).toEqual({
      kind: 'update',
      lineId: LINE_ID,
      content: 'Champú',
      confirmMerge: true,
    });
    expect(sheets.leaveTo).toHaveBeenCalledWith(
      LINE_URL.replace(LINE_ID, 'ln-2')
    );
  });

  it('stays open and says so when the save is refused', async () => {
    const { fixture, lines, sheets } = await render(RenameLineSheet);
    lines.setWriteOutcome('failed');

    type(fixture, 'Champú');
    await fixture.componentInstance.save();
    await drain(fixture);

    expect(
      fixture.nativeElement.querySelector('[role="alert"]')
    ).not.toBeNull();
    expect(sheets.dismiss).not.toHaveBeenCalled();
  });
});

describe('LineSupermarketSheet', () => {
  function radios(
    fixture: ComponentFixture<LineSupermarketSheet>
  ): HTMLInputElement[] {
    return [
      ...(
        fixture.nativeElement as HTMLElement
      ).querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
  }

  it('offers any supermarket and the ones near the reader, with what each sells', async () => {
    const { fixture } = await render(LineSupermarketSheet);
    const choices = fixture.componentInstance.choices();

    expect(choices.map((choice) => choice.name)).toEqual([
      'list.supermarket.any',
      'Mercadona',
      'Lidl',
    ]);
    expect(choices[0].selected).toBe(true);
    expect(choices[1]).toMatchObject({
      detailKey: 'list.supermarket.all',
      detailArgs: { count: 2 },
    });
    expect(choices[1].price).toContain('list.supermarket.from');
    expect(choices[2]).toMatchObject({
      detailKey: 'list.supermarket.none',
      price: null,
    });
    expect(radios(fixture)).toHaveLength(3);
  });

  it('says the lowest price of a kilo piece is a price per kilo (velista 0179)', async () => {
    const { fixture } = await render(LineSupermarketSheet, {
      echoValues: true,
      offers: (itemId) =>
        offers(itemId === 'normal' ? 13.42 : 14.1).map((row) => ({
          ...row,
          offer: { ...row.offer, piecePrice: itemId === 'normal' ? 20.94 : 22 },
        })),
    });

    expect(fixture.componentInstance.choices()[1].price).toBe(
      'list.supermarket.from:{"price":"€13.42 catalog.per.KILOGRAM"}'
    );
  });

  it('says the lowest price of a pack bare', async () => {
    const { fixture } = await render(LineSupermarketSheet, {
      echoValues: true,
    });

    expect(fixture.componentInstance.choices()[1].price).toBe(
      'list.supermarket.from:{"price":"€2.15"}'
    );
  });

  it('writes the supermarket that was picked and closes', async () => {
    const { fixture, lines, sheets } = await render(LineSupermarketSheet);

    radios(fixture)[1].click();
    await drain(fixture);

    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, preferredSupermarketId: MERCADONA },
    ]);
    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
  });

  it('clears it with Any supermarket', async () => {
    const { fixture, lines } = await render(LineSupermarketSheet, {
      lines: [line({ preferredSupermarketId: MERCADONA })],
    });

    await fixture.componentInstance.pick(null);

    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, preferredSupermarketId: null },
    ]);
  });

  it('closes with nothing written when the answer is the one it has', async () => {
    const { fixture, lines, sheets } = await render(LineSupermarketSheet);

    await fixture.componentInstance.pick(null);

    expect(updates(lines)).toEqual([]);
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
  });

  it('stays open and says so when the write is refused', async () => {
    const { fixture, lines, sheets } = await render(LineSupermarketSheet);
    lines.setWriteOutcome('failed');

    await fixture.componentInstance.pick(LIDL);
    await drain(fixture);

    expect(
      fixture.nativeElement.querySelector('[role="alert"]')
    ).not.toBeNull();
    expect(sheets.dismiss).not.toHaveBeenCalled();
    expect(radios(fixture).every((radio) => !radio.disabled)).toBe(true);
  });

  it('puts the focus on the panel for a save, so a refused one leaves Escape working', async () => {
    const { fixture, lines } = await render(LineSupermarketSheet);
    const panel = panelOnPage(fixture);
    lines.setWriteOutcome('failed');

    radios(fixture)[1].focus();
    radios(fixture)[1].click();
    await drain(fixture);

    expect(updates(lines)).toHaveLength(1);
    expect(document.activeElement).toBe(panel);
  });

  it('moves the focus with an arrow key and writes nothing', async () => {
    const { fixture, lines, sheets } = await render(LineSupermarketSheet);
    panelOnPage(fixture);

    radios(fixture)[0].focus();
    expect(press('ArrowDown')).toBe(false);
    await drain(fixture);

    expect(document.activeElement).toBe(radios(fixture)[1]);
    expect(radios(fixture)[0].checked).toBe(true);
    expect(updates(lines)).toEqual([]);
    expect(sheets.dismiss).not.toHaveBeenCalled();
  });

  describe('a save that answers late', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('closes once when it lands with the sheet still open', async () => {
      const { fixture, lines, sheets } = await render(LineSupermarketSheet);
      slowWrites(lines);

      radios(fixture)[1].click();
      await drain(fixture);
      expect(sheets.dismiss).not.toHaveBeenCalled();

      await answerWrite();
      await drain(fixture);
      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, preferredSupermarketId: MERCADONA },
      ]);
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('is kept, and closes nothing more, when the browser went back meanwhile', async () => {
      const { fixture, lines, sheets } = await render(LineSupermarketSheet);
      slowWrites(lines);

      radios(fixture)[1].click();
      await drain(fixture);
      fixture.destroy();
      await answerWrite();

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, preferredSupermarketId: MERCADONA },
      ]);
      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(sheets.leaveTo).not.toHaveBeenCalled();
      expect(TestBed.inject(Router).navigateByUrl).not.toHaveBeenCalled();
    });

    it('is kept, and closes nothing more, when it lands while the panel falls after browser back', async () => {
      const { fixture, lines, sheets } = await render(LineSupermarketSheet);
      const shell = fallingShell(fixture);
      slowWrites(lines);

      radios(fixture)[1].click();
      await drain(fixture);
      await jest.advanceTimersByTimeAsync(WRITE_MS - FALL_MS / 2);
      // What `sheetFallGuard` does with the back button: the sheet stays alive.
      void shell.fall();
      await jest.advanceTimersByTimeAsync(FALL_MS / 2);
      await drain(fixture);

      expect(shell.closing()).toBe(true);
      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, preferredSupermarketId: MERCADONA },
      ]);
      expect(sheets.dismiss).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(FALL_MS);
      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(sheets.leaveTo).not.toHaveBeenCalled();
    });
  });

  describe('a second press on the way out', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('closes once for one press on the row that is the answer', async () => {
      const { fixture, sheets } = await render(LineSupermarketSheet);
      fallingShell(fixture);

      radios(fixture)[0].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('closes once for two fast presses on it', async () => {
      const { fixture, lines, sheets } = await render(LineSupermarketSheet);
      fallingShell(fixture);

      radios(fixture)[0].click();
      radios(fixture)[0].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
      expect(updates(lines)).toEqual([]);
    });

    it.each([
      ['Escape', () => press('Escape')],
      [
        'the scrim',
        () => document.querySelector<HTMLButtonElement>('.scrim')?.click(),
      ],
    ])('closes once for %s and then a press on it', async (_way, leave) => {
      const { fixture, lines, sheets } = await render(LineSupermarketSheet);
      const shell = fallingShell(fixture);
      panelOnPage(fixture).focus();

      leave();
      expect(shell.closing()).toBe(true);
      radios(fixture)[0].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
      expect(updates(lines)).toEqual([]);
    });

    it('writes nothing for a press on another row while the panel falls', async () => {
      const { fixture, lines, sheets } = await render(LineSupermarketSheet);
      fallingShell(fixture).requestDismiss();

      radios(fixture)[1].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(updates(lines)).toEqual([]);
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps a supermarket that is not near the reader, and says so', async () => {
    const { fixture } = await render(LineSupermarketSheet, {
      lines: [line({ preferredSupermarketId: 'chain-far' })],
    });
    const last = fixture.componentInstance.choices().at(-1);

    expect(last).toMatchObject({
      supermarketId: 'chain-far',
      name: 'list.supermarket.other',
      detailKey: 'list.supermarket.notNear',
      selected: true,
    });
  });
});

describe('LineCategorySheet (velista 0225)', () => {
  function root(id: string, position: number): CategoryNode {
    return {
      id,
      parentId: null,
      slug: id,
      name: { en: `The ${id}`, es: '' },
      position,
      itemCount: 0,
    };
  }

  /** Answered out of order, with a child: the sheet draws the roots in order. */
  const TREE: readonly CategoryNode[] = [
    root('cleaning', 2),
    { ...root('milk', 1), parentId: 'dairy' },
    root('dairy', 1),
  ];
  const FREE = { itemIds: [] };

  function radios(
    fixture: ComponentFixture<LineCategorySheet>
  ): HTMLInputElement[] {
    return [
      ...(
        fixture.nativeElement as HTMLElement
      ).querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
  }

  const open = (
    overrides: Partial<Line> = {},
    categories: FakeCategoryStore = fakeCategoryStore(TREE)
  ) =>
    render(LineCategorySheet, {
      lines: [line({ ...FREE, ...overrides })],
      categories,
    });

  it('offers No category, then the roots in the order of the tree, and marks the current one', async () => {
    const { fixture } = await open({ categoryId: 'cleaning' });

    expect(
      fixture.componentInstance.choices().map((choice) => choice.name)
    ).toEqual(['list.page.categoryNone', 'The dairy', 'The cleaning']);
    expect(radios(fixture).map((radio) => radio.checked)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('marks No category for a line with none, and no row for an id the tree does not know', async () => {
    const none = await open();
    expect(radios(none.fixture).map((radio) => radio.checked)).toEqual([
      true,
      false,
      false,
    ]);

    const deleted = await open({ categoryId: 'deleted' });
    expect(radios(deleted.fixture).some((radio) => radio.checked)).toBe(false);
  });

  it('writes the one field on a press and closes onto the line page', async () => {
    const { fixture, lines, sheets } = await open();

    radios(fixture)[1].click();
    await drain(fixture);

    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
    ]);
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
  });

  it('clears it with No category', async () => {
    const { fixture, lines } = await open({ categoryId: 'dairy' });

    radios(fixture)[0].click();
    await drain(fixture);

    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, categoryId: null },
    ]);
  });

  it('closes with nothing written on a press on the current one', async () => {
    const { fixture, lines, sheets } = await open({ categoryId: 'dairy' });

    radios(fixture)[1].click();
    await drain(fixture);

    expect(updates(lines)).toEqual([]);
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
  });

  it('closes from Cancel with nothing written', async () => {
    const { fixture, lines, sheets } = await open({ categoryId: 'dairy' });

    fixture.debugElement
      .query(By.directive(SheetShell))
      .triggerEventHandler('dismiss');
    await drain(fixture);
    expect(buttonWith(fixture, 'entry.cancel')).not.toBeNull();
    expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
    expect(updates(lines)).toEqual([]);
  });

  it('closes onto the list when it covers the list page', async () => {
    const { fixture, lines, sheets } = await render(LineCategorySheet, {
      lines: [line(FREE)],
      categories: fakeCategoryStore(TREE),
      data: {},
    });

    radios(fixture)[1].click();
    await drain(fixture);

    expect(updates(lines)).toEqual([
      { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
    ]);
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    expect(sheets.dismiss).toHaveBeenCalledWith(LIST_URL);
  });

  it('writes after what the line sheet under it still has out', async () => {
    const { fixture, lines, sheets } = await open();
    let answer: () => void = () => undefined;
    void TestBed.inject(LineWriteQueue).run(
      LINE_ID,
      () => new Promise<void>((resolve) => (answer = resolve))
    );

    radios(fixture)[1].click();
    await drain(fixture);
    expect(updates(lines)).toEqual([]);
    expect(sheets.dismiss).not.toHaveBeenCalled();

    answer();
    await drain(fixture);
    expect(updates(lines)).toHaveLength(1);
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
  });

  describe('a save that answers late', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('closes once when it lands with the sheet still open', async () => {
      const { fixture, lines, sheets } = await open();
      slowWrites(lines);

      radios(fixture)[1].click();
      await drain(fixture);
      expect(sheets.dismiss).not.toHaveBeenCalled();

      await answerWrite();
      await drain(fixture);
      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
      ]);
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('is kept, and closes nothing more, when the browser went back meanwhile', async () => {
      const { fixture, lines, sheets } = await open();
      slowWrites(lines);

      radios(fixture)[1].click();
      await drain(fixture);
      fixture.destroy();
      await answerWrite();

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
      ]);
      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(sheets.leaveTo).not.toHaveBeenCalled();
      expect(TestBed.inject(Router).navigateByUrl).not.toHaveBeenCalled();
    });

    it('is kept, and closes nothing more, when it lands while the panel falls after browser back', async () => {
      const { fixture, lines, sheets } = await open();
      const shell = fallingShell(fixture);
      slowWrites(lines);

      radios(fixture)[1].click();
      await drain(fixture);
      await jest.advanceTimersByTimeAsync(WRITE_MS - FALL_MS / 2);
      // What `sheetFallGuard` does with the back button: the sheet stays alive.
      void shell.fall();
      await jest.advanceTimersByTimeAsync(FALL_MS / 2);
      await drain(fixture);

      expect(shell.closing()).toBe(true);
      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
      ]);
      expect(sheets.dismiss).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(FALL_MS);
      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(sheets.leaveTo).not.toHaveBeenCalled();
    });

    it('is kept, and closes nothing more, for No category too', async () => {
      const { fixture, lines, sheets } = await open({ categoryId: 'dairy' });
      slowWrites(lines);

      radios(fixture)[0].click();
      await drain(fixture);
      fixture.destroy();
      await answerWrite();

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, categoryId: null },
      ]);
      expect(sheets.dismiss).not.toHaveBeenCalled();
    });

    it('closes nothing when it is refused after the browser went back', async () => {
      const { fixture, lines, sheets } = await open();
      slowWrites(lines);
      lines.setWriteOutcome('failed');

      radios(fixture)[1].click();
      await drain(fixture);
      fixture.destroy();
      await answerWrite();

      expect(updates(lines)).toHaveLength(1);
      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(sheets.leaveTo).not.toHaveBeenCalled();
    });
  });

  describe('a second press on the way out', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('closes once for one press on the row that is the answer', async () => {
      const { fixture, sheets } = await open();
      fallingShell(fixture);

      radios(fixture)[0].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('closes once for two fast presses on it', async () => {
      const { fixture, lines, sheets } = await open();
      fallingShell(fixture);

      radios(fixture)[0].click();
      radios(fixture)[0].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
      expect(updates(lines)).toEqual([]);
    });

    it.each([
      ['Escape', () => press('Escape')],
      [
        'the scrim',
        () => document.querySelector<HTMLButtonElement>('.scrim')?.click(),
      ],
    ])('closes once for %s and then a press on it', async (_way, leave) => {
      const { fixture, lines, sheets } = await open();
      const shell = fallingShell(fixture);
      panelOnPage(fixture).focus();

      leave();
      expect(shell.closing()).toBe(true);
      radios(fixture)[0].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
      expect(updates(lines)).toEqual([]);
    });

    it('writes nothing for a press on another row while the panel falls', async () => {
      const { fixture, lines, sheets } = await open();
      fallingShell(fixture).requestDismiss();

      radios(fixture)[1].click();
      await jest.advanceTimersByTimeAsync(FALL_MS);

      expect(updates(lines)).toEqual([]);
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  describe('its own URL, opened with no row pressed', () => {
    it('closes nothing more when the refusal comes while the panel falls', async () => {
      const { fixture, lines, sheets } = await open();
      jest.useFakeTimers();
      try {
        void fallingShell(fixture).fall();
        lines.set([line({ itemIds: ['normal'] })]);
        await drain(fixture);

        expect(radios(fixture)).toHaveLength(0);
        expect(sheets.dismiss).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['the line page', { overLinePage: true }, () => LINE_URL],
      ['the list page', {}, () => LIST_URL],
    ])(
      'refuses a line with a product, onto %s',
      async (_page, data, fallback) => {
        const { fixture, lines, sheets } = await render(LineCategorySheet, {
          lines: [line({ itemIds: ['normal'], categoryId: 'dairy' })],
          categories: fakeCategoryStore(TREE),
          data,
        });

        expect(sheets.dismiss).toHaveBeenCalledTimes(1);
        expect(sheets.dismiss).toHaveBeenCalledWith(fallback());
        expect(radios(fixture)).toHaveLength(0);
        await fixture.componentInstance.pick('cleaning');
        expect(updates(lines)).toEqual([]);
      }
    );

    it('refuses a reader who may not write the list', async () => {
      const { fixture, lines, sheets } = await render(LineCategorySheet, {
        lines: [line(FREE)],
        permissions: ['READ', 'DECIDE'],
        categories: fakeCategoryStore(TREE),
      });

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
      expect(sheets.dismiss).toHaveBeenCalledWith(LINE_URL);
      expect(radios(fixture)).toHaveLength(0);
      await fixture.componentInstance.pick('dairy');
      expect(updates(lines)).toEqual([]);
    });

    it('says it is loading, and refuses nobody, while the permissions are not read', async () => {
      const { fixture, sheets } = await render(LineCategorySheet, {
        lines: [line(FREE)],
        categories: fakeCategoryStore(TREE),
        lists: fakeListStore({ lists: [], state: 'loading' }),
      });

      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(textOf(fixture)).toContain('list.category.loading');
      expect(radios(fixture)).toHaveLength(0);
    });

    it('refuses when the list is not one the reader holds', async () => {
      const { sheets } = await render(LineCategorySheet, {
        lines: [line(FREE)],
        categories: fakeCategoryStore(TREE),
        lists: fakeListStore({ lists: [], state: 'loaded' }),
      });

      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  it('says it is loading until the tree lands', async () => {
    const categories = fakeCategoryStore();
    const { fixture } = await open({}, categories);

    expect(categories.ensured()).toBe(1);
    expect(textOf(fixture)).toContain('list.category.loading');

    categories.land(TREE);
    await drain(fixture);
    expect(textOf(fixture)).not.toContain('list.category.loading');
    expect(radios(fixture)).toHaveLength(3);
  });

  it('offers no rows and a retry when the tree cannot be read', async () => {
    const categories = fakeCategoryStore();
    categories.fail();
    const { fixture } = await open({}, categories);
    // The sheet asks once as it opens, which puts the fake back in flight.
    categories.fail();
    await drain(fixture);

    expect(radios(fixture)).toHaveLength(0);
    expect(textOf(fixture)).toContain('list.category.unavailable');

    buttonWith(fixture, 'list.category.retry')?.click();
    categories.land(TREE);
    await drain(fixture);
    expect(categories.ensured()).toBe(2);
    expect(radios(fixture)).toHaveLength(3);
  });

  it('says why a save was refused, in the words of the server, and offers no retry (plan 0228)', async () => {
    const { fixture, lines } = await open();
    lines.setWriteOutcome(
      'failed',
      new GatewayError({
        code: 'validation_failed',
        status: 400,
        serverMessage: 'Esa categoría ya no existe.',
      })
    );

    await fixture.componentInstance.pick('dairy');
    await drain(fixture);

    const alert = (fixture.nativeElement as HTMLElement).querySelector(
      '[role="alert"]'
    );
    expect(alert?.textContent?.trim()).toBe('Esa categoría ya no existe.');
    expect(alert?.querySelector('button')).toBeNull();
    expect(fixture.componentInstance.failure()?.kind).toBe('refused');
  });

  it('says to try again when the catalog could not answer the save (plan 0228)', async () => {
    const { fixture, lines } = await open();
    lines.setWriteOutcome(
      'failed',
      new GatewayError({
        code: 'catalog_unavailable',
        status: 503,
        correlationId: 'corr-1',
      })
    );

    await fixture.componentInstance.pick('dairy');
    await drain(fixture);

    expect(fixture.componentInstance.failure()).toMatchObject({
      key: 'list.error.failed',
      kind: 'retry',
    });
  });

  it('stays open and says so when the write is refused', async () => {
    const { fixture, lines, sheets } = await open();
    lines.setWriteOutcome('failed');

    await fixture.componentInstance.pick('dairy');
    await drain(fixture);

    expect(
      fixture.nativeElement.querySelector('[role="alert"]')
    ).not.toBeNull();
    expect(sheets.dismiss).not.toHaveBeenCalled();
    expect(radios(fixture).every((radio) => !radio.disabled)).toBe(true);
  });

  describe('the keyboard', () => {
    it('puts the focus on the panel for a save, so a refused one leaves Escape working', async () => {
      const { fixture, lines } = await open();
      const panel = panelOnPage(fixture);
      lines.setWriteOutcome('failed');

      radios(fixture)[1].focus();
      radios(fixture)[1].click();
      await drain(fixture);

      expect(updates(lines)).toHaveLength(1);
      expect(document.activeElement).toBe(panel);
    });

    it('puts the focus on the panel for a retry, whose button goes away', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await open({}, categories);
      const panel = panelOnPage(fixture);
      categories.fail();
      await drain(fixture);

      const retry = buttonWith(fixture, 'list.category.retry');
      retry?.focus();
      expect(document.activeElement).toBe(retry);
      retry?.click();
      await drain(fixture);

      expect(buttonWith(fixture, 'list.category.retry')).toBeNull();
      expect(document.activeElement).toBe(panel);
    });

    it('moves the focus with the arrows, Home and End, round the ends, and writes nothing', async () => {
      const { fixture, lines, sheets } = await open();
      panelOnPage(fixture);
      const rows = radios(fixture);
      rows[0].focus();

      for (const [key, row] of [
        ['ArrowDown', 1],
        ['ArrowRight', 2],
        ['ArrowDown', 0],
        ['ArrowUp', 2],
        ['ArrowLeft', 1],
        ['Home', 0],
        ['End', 2],
      ] as const) {
        // Refused to the browser, which would check the next radio.
        expect(press(key)).toBe(false);
        expect(document.activeElement).toBe(rows[row]);
      }
      await drain(fixture);

      expect(rows.map((radio) => radio.checked)).toEqual([true, false, false]);
      expect(updates(lines)).toEqual([]);
      expect(sheets.dismiss).not.toHaveBeenCalled();
    });

    it('writes the focused row once on Space', async () => {
      const { fixture, lines, sheets } = await open();
      panelOnPage(fixture);
      radios(fixture)[0].focus();
      press('ArrowDown');

      // The key is left to the browser, whose answer to it is a click. jsdom has none.
      expect(press(' ')).toBe(true);
      (document.activeElement as HTMLElement).click();
      await drain(fixture);

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
      ]);
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('writes the focused row once on Enter, held or not', async () => {
      const { fixture, lines, sheets } = await open();
      panelOnPage(fixture);
      radios(fixture)[0].focus();
      press('ArrowDown');

      press('Enter');
      press('Enter', { repeat: true });
      await drain(fixture);

      expect(updates(lines)).toEqual([
        { kind: 'update', lineId: LINE_ID, categoryId: 'dairy' },
      ]);
      expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    });

    it('is one tab stop: the checked row, else the first, and the focused one while it has the focus', async () => {
      const stops = (fixture: ComponentFixture<LineCategorySheet>) =>
        radios(fixture).map((radio) => radio.tabIndex);

      const deleted = await open({ categoryId: 'deleted' });
      expect(stops(deleted.fixture)).toEqual([0, -1, -1]);

      const { fixture } = await open({ categoryId: 'cleaning' });
      const panel = panelOnPage(fixture);
      expect(stops(fixture)).toEqual([-1, -1, 0]);

      // Tab from the panel, where the sheet opens, goes to the marked row.
      panel.focus();
      press('Tab');
      expect(document.activeElement).toBe(radios(fixture)[2]);

      press('ArrowUp');
      expect(stops(fixture)).toEqual([-1, 0, -1]);

      // It is the first control of the sheet, so Shift and Tab wraps to the last.
      press('Tab', { shiftKey: true });
      expect(document.activeElement).toBe(buttonWith(fixture, 'entry.cancel'));
      expect(stops(fixture)).toEqual([-1, -1, 0]);
    });
  });
});

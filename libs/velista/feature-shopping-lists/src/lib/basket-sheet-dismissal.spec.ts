import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BasketListStore,
  BasketStore,
  BasketViewStore,
  ContactStore,
  fakeZoneStore,
  LINE_SERVICE,
  ListRowsStore,
  provideFakeCategoryStore,
  provideFakeGroupMembers,
  provideFakeItemNames,
  provideFakeShopSectionsStore,
  provideFakeZoneStore,
  SessionStore,
  SHOP_FINDER_SERVICE,
  ShopFinderMemory,
} from '@portfolio/velista/data-access';
import {
  provideFakeBrowserFacade,
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { SheetShell } from '@portfolio/velista/ui';
import { of } from 'rxjs';
import { FilterSheet } from './filter-sheet/filter-sheet';
import { FinishSheet } from './finish-sheet/finish-sheet';
import { HeldBuy } from './held-buy';
import { PeopleSheet } from './people-sheet/people-sheet';
import { RowJump } from './row-jump';
import { SettleSheet } from './settle-sheet/settle-sheet';
import { ShareSheet } from './share-sheet/share-sheet';
import { ShopPickerSheet } from './shop-picker-sheet/shop-picker-sheet';

const BASKET_ID = 'b4b1f0e2-1f5a-4c2e-9a4d-6f0e2b7c1d33';
const LINE_ID = 'c0ffee00-1111-4222-8333-444455556666';

/**
 * Every sheet declared over the basket, with the path it is declared on.
 *
 * The paths are the ones in `routes.ts`, and `routes.spec.ts` asserts the route table
 * still spells them this way, so the two cannot drift apart quietly.
 *
 * A table rather than three copies, because this is a rule and not three examples: a
 * fourth sheet over this screen is one row here, and it fails until it closes the way
 * the other three do.
 */
const SHEETS: readonly {
  readonly name: string;
  readonly component: Type<unknown>;
  /** What the route consumes, which is what a relative `..` would climb one of. */
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  /** The route's own `data`, which turns the shop picker into the question. */
  readonly data?: Readonly<Record<string, unknown>>;
}[] = [
  {
    name: 'SettleSheet',
    component: SettleSheet,
    path: 'rows/:rowKey/settle',
    params: { rowKey: LINE_ID },
  },
  { name: 'PeopleSheet', component: PeopleSheet, path: 'people', params: {} },
  { name: 'ShareSheet', component: ShareSheet, path: 'share', params: {} },
  { name: 'FinishSheet', component: FinishSheet, path: 'finish', params: {} },
  { name: 'FilterSheet', component: FilterSheet, path: 'filter', params: {} },
  // The shop question at the first buy (velista `0141`): the shop picker in its
  // asking mode, which closes onto the basket and never onto the filter.
  {
    name: 'ShopPickerSheet, asking',
    component: ShopPickerSheet,
    path: 'shop',
    params: {},
    data: { shopAsk: true },
  },
];

/**
 * The sheets opened **from** another sheet, with the one they close onto.
 *
 * One row since velista `0078`. It is a separate table because the URL it closes on
 * is a different URL: the picker is reached from the filter sheet and goes back to
 * it, and dismissing it onto the basket would take somebody two screens back from
 * one gesture.
 */
const FROM_FILTER: readonly {
  readonly name: string;
  readonly component: Type<unknown>;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
}[] = [
  {
    name: 'ShopPickerSheet',
    component: ShopPickerSheet,
    path: 'filter/shop',
    params: {},
  },
];

/**
 * A store that answers everything and holds nothing.
 *
 * These tests are about the URL a sheet leaves on, and that URL is the same whether the
 * basket has thirty lines or none, so the emptiest store there is keeps them about it.
 */
function storeDouble() {
  return {
    basket: signal(null),
    // How every sheet over this page addresses its own basket since velista
    // `0091`: off the store, never off `paramMap`, which has no id at all under
    // `shopping-lists/live`. That is what these tests are about, so it is the one
    // member of this double that is not a placeholder.
    address: signal({ basketId: BASKET_ID }),
    // The three members the two line sheets and the basket page read. They are here
    // rather than in each plan's own double so that a sheet added by either plan can
    // rely on the same store shape this file already provides.
    state: signal('loaded'),
    error: signal(null),
    shareLink: signal(null),
    busyRows: signal(new Set<string>()),
    // What `BasketViewStore` composes the page's sections from. Empty, because
    // these tests are about the URL a sheet leaves on, and that URL is the same
    // whether the basket has thirty rows or none.
    rows: signal([]),
    categoryNames: signal(new Map()),
    namesakes: signal(new Map()),
    products: signal(new Map()),
    lists: signal(new Map()),
    // The device's shop (velista `0102`), which no sheet here chooses.
    readAt: signal(null),
    shopRead: signal(null),
    readAtShop: jest.fn().mockResolvedValue(undefined),
    participants: signal([]),
    me: signal(null),
    participantsById: signal(new Map()),
    progress: signal({ done: 0, unavailable: 0, total: 0 }),
    // The finish sheet's two readings of the basket underneath (velista `0057`).
    finished: signal(false),
    pending: signal(0),
    // A sheet that cannot find its row dismisses itself and the page says so
    // once (velista `0090`, section 7.3).
    rowGone: signal(0),
    sayRowGone: jest.fn(),
    rowFor: () => null,
    open: jest.fn().mockResolvedValue(undefined),
    refresh: jest.fn().mockResolvedValue(undefined),
    settle: jest.fn().mockResolvedValue(null),
    revert: jest.fn().mockResolvedValue(null),
    setLeft: jest.fn().mockResolvedValue(null),
    renameRow: jest.fn().mockResolvedValue(null),
    suggest: jest.fn().mockResolvedValue([]),
    loadShareLink: jest.fn().mockResolvedValue(undefined),
    share: jest.fn().mockResolvedValue(null),
    revokeLink: jest.fn().mockResolvedValue(undefined),
    removeParticipant: jest.fn().mockResolvedValue(undefined),
  };
}

/**
 * The two activated routes a sheet over the basket really has: the page, which owns
 * `:basketId`, and the sheet, which owns whatever its own path declares.
 *
 * Two and not one, deliberately. Flattening every parameter onto the leaf would let
 * every sheet pass without walking up the tree, and walking up the tree is the whole of
 * how a sheet knows which basket it is covering.
 */
function routeTree(
  params: Readonly<Record<string, string>>,
  data: Readonly<Record<string, unknown>> = {}
) {
  const pageMap = convertToParamMap({ basketId: BASKET_ID });
  const page = {
    paramMap: of(pageMap),
    snapshot: { paramMap: pageMap, parent: null },
    parent: null,
  };

  const sheetMap = convertToParamMap(params);
  return {
    paramMap: of(sheetMap),
    snapshot: { paramMap: sheetMap, parent: page.snapshot, data },
    parent: page,
  };
}

async function render(
  component: Type<unknown>,
  params: Readonly<Record<string, string>>,
  basePath: string,
  data: Readonly<Record<string, unknown>> = {}
) {
  TestBed.resetTestingModule();

  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const router = {
    navigate: jest.fn().mockResolvedValue(true),
    navigateByUrl: jest.fn().mockResolvedValue(true),
  };

  await TestBed.configureTestingModule({
    imports: [component, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath }),
      { provide: BasketStore, useValue: storeDouble() },
      // The real view store rather than a double. It holds nothing but signals over
      // the store above, and the filter sheet reads five of them, so a double here
      // would be a second implementation of the thing under test's whole input.
      BasketViewStore,
      // The view the settle sheet's entries draw by (velista `0204`).
      ListRowsStore,
      provideFakeCategoryStore(),
      // The catalog's group reads, for the settle sheet's Change product.
      provideFakeGroupMembers(),
      provideFakeItemNames(),
      provideFakeShopSectionsStore(),
      // And a fresh `Map` for what it remembers (`0076`), so no test in this file
      // inherits an order or a grouping another one chose.
      provideFakeBrowserFacade(new Map()),
      // The shop picker's nearby and recent shops (velista `0103`), which nothing
      // here asks for, bound to the fake so the picker sheet can be built.
      { provide: SHOP_FINDER_SERVICE, useClass: ShopFinderMemory },
      // The settle sheet reads a line's settlement history through this. These tests
      // are about the URL a sheet leaves on and never open that pane, so an empty page
      // is enough: what matters is that the injection resolves.
      {
        provide: LINE_SERVICE,
        useValue: {
          listSettlements: async () => ({ items: [], nextCursor: null }),
        },
      },
      // The people sheet names the reader's own row from the account, because core
      // keeps no `displayName` for an owner. These tests are about the URL a sheet
      // leaves on, so the emptiest session there is keeps them about it.
      { provide: SessionStore, useValue: { username: signal(null) } },
      // The owner's surface, which the finish sheet writes its one status change
      // to. These tests are about the URL a sheet leaves on and never press the
      // confirm, so what matters is that the injection resolves.
      {
        provide: BasketListStore,
        useValue: {
          setStatus: jest.fn().mockResolvedValue({ state: 'succeeded' }),
        },
      },
      // The share sheet's people (velista `0085`). Nobody to choose, since these
      // tests never tick anyone: what matters is that the injections resolve.
      {
        provide: ContactStore,
        useValue: { contacts: signal([]), load: async () => undefined },
      },
      provideFakeZoneStore(fakeZoneStore()),
      { provide: SheetNavigation, useValue: sheets },
      { provide: Router, useValue: router },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      { provide: ActivatedRoute, useValue: routeTree(params, data) },
      // The buy the shop question holds, which the basket page provides.
      HeldBuy,
      RowJump,
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();

  return { fixture, sheets, router };
}

/** Close the sheet the way every gesture that closes one does: through the shell. */
async function close(fixture: Awaited<ReturnType<typeof render>>['fixture']) {
  fixture.debugElement
    .query(By.directive(SheetShell))
    .componentInstance.dismiss.emit();
  await fixture.whenStable();
}

/**
 * Closing a sheet over the basket, for all three of them at once.
 *
 * ## The defect this exists for
 *
 * `SettleSheet` closed with `navigate(['..'])`. Its route's path is **three** segments,
 * `rows/:rowKey/settle`, and `..` climbs exactly one, so closing it left the URL on
 * `rows/:rowKey`, a path no route under the basket declares, and the sheet dismissed
 * onto the app's own 404. Nothing about the sheet read as wrong: what was wrong was the
 * number of segments in a path it does not contain.
 *
 * So a relative close is not a style this app allows anywhere. It makes a component's
 * correctness depend on how long some other file's path happens to be, and it starts
 * failing silently the day that path grows a segment. Every sheet names the page it
 * covers in full, and this asserts it for all of them rather than for the one that
 * broke.
 */
describe('the sheets over the basket', () => {
  describe.each(SHEETS)(
    '$name, declared at $path',
    ({ component, params, data }) => {
      it('closes onto the basket it covers, whole', async () => {
        const { fixture, sheets } = await render(
          component,
          params,
          '/velista',
          data
        );

        await close(fixture);

        expect(sheets.dismiss).toHaveBeenCalledWith(
          `/velista/en/shopping-lists/${BASKET_ID}`
        );
      });

      it('leaves no part of its own path behind', async () => {
        const { fixture, sheets } = await render(
          component,
          params,
          '/velista',
          data
        );

        await close(fixture);

        // The basket id is the last segment there is, so no `lines`, no line id and no
        // half climbed path can survive this. It is the assertion the defect fails.
        const [url] = sheets.dismiss.mock.calls[0] as [string];
        expect(url).toBe(`/velista/en/shopping-lists/${BASKET_ID}`);
      });

      it('names the basket in the standalone build too', async () => {
        // The mount is `/velista` under the shell and `''` when velista is served from
        // its own origin (plan 0001, the extraction contract). A sheet that wrote either
        // one down would close onto a 404 in the other, and only in the other.
        const { fixture, sheets } = await render(component, params, '', data);

        await close(fixture);

        expect(sheets.dismiss).toHaveBeenCalledWith(
          `/en/shopping-lists/${BASKET_ID}`
        );
      });

      it('dismisses rather than navigating, so back cannot reopen it', async () => {
        // `SheetNavigation` pops the entry the sheet was opened with; an ordinary
        // `Router.navigate` pushes a second one, and the next back press lands on the
        // sheet that was just closed and opens it again (plan 0031). Reaching the router
        // at all from a close is the shape of that defect, whatever URL it was handed.
        const { fixture, sheets, router } = await render(
          component,
          params,
          '/velista',
          data
        );

        await close(fixture);

        expect(sheets.dismiss).toHaveBeenCalledTimes(1);
        expect(router.navigate).not.toHaveBeenCalled();
        expect(router.navigateByUrl).not.toHaveBeenCalled();
      });
    }
  );

  /**
   * The sheets reached **from** another sheet, which close onto that one.
   *
   * This table emptied twice and is back. `0068` folded the send sheet into the units
   * sheet and `0073` folded the units sheet into the settle sheet, so for two plans
   * nothing in the basket was opened from a sheet. Velista `0078`'s shop picker is,
   * and the rule it broke the first time around is the rule here: a sheet opened from
   * another one closes onto **that** one's whole URL, because closing it onto the
   * basket would take somebody two screens back from one gesture.
   *
   * The picker is a **sibling** route of the filter sheet rather than its child, and
   * the two replace each other with `leaveTo`, so neither is ever drawn over the
   * other. What that changes is the panel; what it does not change is where closing
   * goes, which is what these assert.
   */
  describe.each(FROM_FILTER)(
    '$name, declared at $path',
    ({ component, params }) => {
      it('closes onto the sheet it was opened from, whole', async () => {
        const { fixture, sheets } = await render(component, params, '/velista');

        await close(fixture);

        expect(sheets.dismiss).toHaveBeenCalledWith(
          `/velista/en/shopping-lists/${BASKET_ID}/sheet/filter`
        );
      });

      it('names that sheet in the standalone build too', async () => {
        const { fixture, sheets } = await render(component, params, '');

        await close(fixture);

        expect(sheets.dismiss).toHaveBeenCalledWith(
          `/en/shopping-lists/${BASKET_ID}/sheet/filter`
        );
      });

      it('dismisses rather than navigating, so back cannot reopen it', async () => {
        const { fixture, sheets, router } = await render(
          component,
          params,
          '/velista'
        );

        await close(fixture);

        expect(sheets.dismiss).toHaveBeenCalledTimes(1);
        expect(router.navigate).not.toHaveBeenCalled();
        expect(router.navigateByUrl).not.toHaveBeenCalled();
      });
    }
  );
});

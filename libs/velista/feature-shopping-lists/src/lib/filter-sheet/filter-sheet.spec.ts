import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BasketStore,
  BasketViewStore,
  fakeCategoryStore,
  fakeShopSectionsStore,
  provideFakeCategoryStore,
  provideFakeShopSectionsStore,
  ShopPickNotices,
  type FakeShopSectionsStore,
} from '@portfolio/velista/data-access';
import type {
  BasketListRef,
  BasketPriceScope,
  BasketProduct,
  BasketRow,
  BasketShop,
  ParticipantKind,
} from '@portfolio/velista/models';
import {
  provideFakeBrowserFacade,
  provideVelistaTesting,
  SheetNavigation,
} from '@portfolio/velista/platform';
import { FilterSheet } from './filter-sheet';

const BASKET_ID = 'b4b1f0e2-1f5a-4c2e-9a4d-6f0e2b7c1d33';

/**
 * One row, on the named lists.
 *
 * `null` is a reader served no list at all, which is a guest: every entry they
 * hold names none, so there is nothing for the filter to offer (velista `0090`,
 * section 8.2).
 */
function line(
  rowKey: string,
  content: string,
  listIds: readonly string[] | null
): BasketRow {
  const lists = listIds ?? [null];
  return {
    rowKey,
    content,
    left: 1,
    bought: 0,
    asked: 1,
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    productId: null,
    touchedBy: null,
    touchedAt: null,
    usual: null,
    categoryId: null,
    entries: (lists.length === 0 ? [null] : lists).map((listId) => ({
      lineId: `zl-${rowKey}-${listId ?? 'none'}`,
      listId,
      left: 1,
      bought: 0,
      asked: 1,
      boughtElsewhere: 0,
      state: 'WANTED' as const,
      awaitingApproval: false,
      demandEditable: true,
      categoryId: null,
      version: 1,
    })),
  };
}

function ref(listId: string, name: string): BasketListRef {
  return { listId, name, zoneId: 'z1', zoneName: 'Home' };
}

/** The owner's basket: three rows, two lists they were served. */
const OWNER_LINES = [
  line('l-1', 'Milk', ['l-groceries']),
  line('l-2', 'Bread', ['l-weekly']),
  line('l-3', 'Batteries', []),
];

/** A guest's: the same rows, with no list any of them can name. */
const GUEST_LINES = [
  line('l-1', 'Milk', null),
  line('l-2', 'Bread', null),
  line('l-3', 'Batteries', null),
];

/**
 * One price scope, with as many shops as the case needs (velista `0078`).
 *
 * Locations are what tells an owner's basket from a guest's here, which is the same
 * test the sheet itself asks: the server sends a guest the chain and no addresses.
 */
function scope(
  priceScopeId: string,
  chain: string,
  shops: readonly string[] = []
): BasketPriceScope {
  return {
    priceScopeId,
    supermarketName: { en: chain, es: chain },
    locations: shops.map((address, index) => ({
      id: `${priceScopeId}-${index}`,
      label: null,
      address,
      city: 'Córdoba',
      postalCode: '14001',
    })),
  };
}

function render(options: {
  readonly lines: readonly BasketRow[];
  /** The lists this reader was served, which is what the sheet offers. */
  readonly served?: readonly BasketListRef[];
  readonly scopes?: readonly BasketPriceScope[];
  /** Who is reading. The owner unless a test says otherwise. */
  readonly meKind?: ParticipantKind;
  /** The shop the basket was started at, which locks it (velista `0102`). */
  readonly own?: BasketShop;
  /** What the basket's products are, for the aisles of velista `0120`. */
  readonly products?: ReadonlyMap<string, BasketProduct>;
  /** The shops' aisles already read (velista `0120`). */
  readonly shopSections?: FakeShopSectionsStore;
}) {
  TestBed.resetTestingModule();

  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };

  const scopes = signal(
    new Map((options.scopes ?? []).map((held) => [held.priceScopeId, held]))
  );
  const served = options.served ?? [
    ref('l-groceries', 'Groceries'),
    ref('l-weekly', 'Weekly shop'),
  ];
  // The device's shop (velista `0102`), read at once by this double.
  const readAt = signal<string | null>(null);
  const store = {
    readAt,
    shopRead: readAt,
    readAtShop: jest.fn((locationId: string | null) => {
      readAt.set(locationId);
      return Promise.resolve();
    }),
    rows: signal(options.lines),
    // How a sheet addresses its own basket since velista `0091`: off the store,
    // never off `paramMap`, which has no id under `shopping-lists/live`.
    address: signal({ basketId: BASKET_ID }),
    categoryNames: signal(new Map()),
    namesakes: signal(new Map()),
    products: signal(options.products ?? new Map()),
    me: signal({ kind: options.meKind ?? 'OWNER' }),
    basket: computed(() => ({
      id: BASKET_ID,
      scopes: scopes(),
      shop: options.own ?? null,
      lockedShopId: options.own?.id ?? null,
      readAt: options.own?.id ?? readAt(),
    })),
    lists: signal(new Map(served.map((held) => [held.listId, held]))),
  };

  const paramMap = convertToParamMap({ basketId: BASKET_ID });
  TestBed.configureTestingModule({
    imports: [FilterSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '' }),
      { provide: BasketStore, useValue: store },
      BasketViewStore,
      // A tree that has landed, so the aisles are not held back for it (velista
      // `0138`): until it does, the list is drawn ungrouped and the radio says so.
      provideFakeCategoryStore(fakeCategoryStore([])),
      provideFakeShopSectionsStore(options.shopSections),
      // A fresh `Map` per test for what the sheet remembers (`0076`), rather than
      // the one `localStorage` jsdom shares with every other test in this file.
      provideFakeBrowserFacade(new Map()),
      { provide: SheetNavigation, useValue: sheets },
      {
        provide: Router,
        useValue: { navigate: jest.fn(), navigateByUrl: jest.fn() },
      },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: { paramMap, parent: null },
          paramMap: { subscribe: () => ({ unsubscribe: () => undefined }) },
          parent: null,
        },
      },
    ],
  });

  const fixture = TestBed.createComponent(FilterSheet);
  fixture.detectChanges();

  return { fixture, sheets, view: TestBed.inject(BasketViewStore) };
}

function legends(
  fixture: ReturnType<typeof render>['fixture']
): readonly string[] {
  return fixture.debugElement
    .queryAll(By.css('.legend'))
    .map(
      (node) => (node.nativeElement as HTMLElement).textContent?.trim() ?? ''
    );
}

function choices(fixture: ReturnType<typeof render>['fixture'], name: string) {
  return fixture.debugElement.queryAll(
    By.css(`input[name="${name}"]`)
  ) as ReturnType<typeof fixture.debugElement.queryAll>;
}

/**
 * The filter sheet (velista `0075`, section 4).
 *
 * Two ideas carry every test here. **Every control applies at once**, so there is no
 * Apply to press and no draft to lose. And **what a guest sees is decided by the
 * data**, not by a flag: no sources means no list grouping and no lists section, in
 * one place rather than two that could disagree.
 */
describe('FilterSheet', () => {
  it('draws order and group by for every reader', () => {
    const { fixture } = render({ lines: GUEST_LINES, served: [] });

    expect(legends(fixture)).toEqual([
      'basket.view.order.legend',
      'basket.view.group.legend',
    ]);
    expect(choices(fixture, 'basket-order')).toHaveLength(2);
  });

  /**
   * The redaction rule, and the reason it is one question: `sourceLists` is empty for
   * a reader the server sent no sources to, and the same emptiness hides both.
   */
  it('draws no list grouping and no lists section for a reader with no sources', () => {
    const { fixture } = render({ lines: GUEST_LINES, served: [] });

    expect(legends(fixture)).not.toContain('basket.view.lists.legend');
    expect(choices(fixture, 'basket-grouping')).toHaveLength(2);
    expect(
      fixture.debugElement.queryAll(By.css('input[type="checkbox"]'))
    ).toHaveLength(0);
  });

  it('draws the lists section and the list grouping for a reader with sources', () => {
    const { fixture } = render({
      lines: OWNER_LINES,
      sources: [
        { zoneId: 'z1', listId: 'l-groceries' },
        { zoneId: 'z1', listId: 'l-weekly' },
      ],
    });

    expect(legends(fixture)).toContain('basket.view.lists.legend');
    expect(choices(fixture, 'basket-grouping')).toHaveLength(3);

    const boxes = fixture.debugElement.queryAll(
      By.css('input[type="checkbox"]')
    );
    expect(boxes).toHaveLength(2);
    // Everything kept until something is unchecked, which is the default.
    expect(boxes.every((box) => box.nativeElement.checked)).toBe(true);
  });

  it('names each list and says how many lines reach it', () => {
    const { fixture } = render({
      lines: OWNER_LINES,
      sources: [
        { zoneId: 'z1', listId: 'l-groceries' },
        { zoneId: 'z1', listId: 'l-weekly' },
      ],
    });

    expect(
      fixture.debugElement
        .queryAll(By.css('.choice-count'))
        .map((node) => (node.nativeElement as HTMLElement).textContent?.trim())
    ).toEqual(['1', '1']);
  });

  it('applies an order the moment the radio is tapped', () => {
    const { fixture, view } = render({ lines: OWNER_LINES });

    const alpha = fixture.debugElement.queryAll(
      By.css('input[name="basket-order"]')
    )[1];
    alpha.nativeElement.click();
    fixture.detectChanges();

    expect(view.order()).toBe('alpha');
    // No Apply and no Cancel: there is one button in the footer and it closes.
    expect(
      fixture.debugElement.queryAll(By.css('[sheetFooter] button'))
    ).toHaveLength(1);
  });

  it('applies a grouping the moment the radio is tapped', () => {
    const { fixture, view } = render({ lines: OWNER_LINES });

    fixture.debugElement
      .queryAll(By.css('input[name="basket-grouping"]'))[1]
      .nativeElement.click();
    fixture.detectChanges();

    expect(view.grouping()).toBe('category');
  });

  describe('the list checkboxes', () => {
    function renderWithLists() {
      return render({
        lines: OWNER_LINES,
        sources: [
          { zoneId: 'z1', listId: 'l-groceries' },
          { zoneId: 'z1', listId: 'l-weekly' },
        ],
      });
    }

    it('drops a list when it is unchecked', () => {
      const { fixture, view } = renderWithLists();

      fixture.debugElement
        .queryAll(By.css('input[type="checkbox"]'))[1]
        .nativeElement.click();
      fixture.detectChanges();

      expect([...(view.lists() ?? [])]).toEqual(['l-groceries']);
    });

    /**
     * The refusal shows up as a checkbox that **does not move**, which is why the
     * control is bound to the store's answer rather than to the event.
     */
    it('refuses to uncheck the last kept list, and the box stays checked', () => {
      const { fixture, view } = renderWithLists();
      const boxes = fixture.debugElement.queryAll(
        By.css('input[type="checkbox"]')
      );

      boxes[1].nativeElement.click();
      fixture.detectChanges();
      boxes[0].nativeElement.click();
      fixture.detectChanges();

      expect([...(view.lists() ?? [])]).toEqual(['l-groceries']);
      expect(
        fixture.debugElement.queryAll(By.css('input[type="checkbox"]'))[0]
          .nativeElement.checked
      ).toBe(true);
    });
  });

  it('puts everything back on reset', () => {
    const { fixture, view } = render({ lines: OWNER_LINES });
    view.setOrder('alpha');
    view.setGrouping('category');
    fixture.detectChanges();

    fixture.debugElement.query(By.css('.reset')).nativeElement.click();
    fixture.detectChanges();

    expect(view.order()).toBe('shop');
    expect(view.grouping()).toBe('none');
  });

  /**
   * Asserted on the key and its argument rather than on rendered text, because the
   * copy is a plural rule with a count substituted into it and a test that read the
   * sentence would be testing the translator.
   */
  it('says how many lines the page shows, on the footer button', () => {
    const { fixture, view } = render({ lines: OWNER_LINES });

    const button = fixture.debugElement.query(By.css('.confirm'))
      .nativeElement as HTMLElement;
    expect(button.textContent).toContain('basket.view.show');
    expect(view.visibleCount()).toBe(3);
  });

  /** `dismiss` and not `leaveTo`: there is nothing to commit, so every way out is one. */
  it('closes on the footer button without writing anything', () => {
    const { fixture, sheets } = render({ lines: OWNER_LINES });

    fixture.debugElement.query(By.css('.confirm')).nativeElement.click();

    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    expect(sheets.leaveTo).not.toHaveBeenCalled();
  });

  /**
   * PRICES FROM, and the three things it draws (velista `0078`, section 3).
   *
   * A basket with no scopes, a basket with scopes and nothing chosen, and a basket
   * with a shop chosen. The first is the state staging and production are in, the
   * second is the one every basket opens in, and the third is the point of the plan.
   */
  describe('the prices section', () => {
    it('is absent for a basket with no price scopes', () => {
      const { fixture } = render({ lines: OWNER_LINES });

      expect(legends(fixture)).not.toContain('basket.view.shop.legend');
    });

    it('draws "One shop" unchecked and live, with Choose, before anything is picked', () => {
      const { fixture } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      expect(legends(fixture)).toContain('basket.view.shop.legend');

      const shopRadio = fixture.debugElement
        .queryAll(By.css('input[name="basket-shop"]'))
        .map((node) => node.nativeElement as HTMLInputElement);
      expect(shopRadio).toHaveLength(2);
      // The first radio is "any of your shops" and is what a basket opens on.
      expect(shopRadio[0].checked).toBe(true);
      // Live and not disabled: a tap on it is the answer to "which shop", and a
      // radio that did nothing when tapped read as broken.
      expect(shopRadio[1].disabled).toBe(false);
      expect(shopRadio[1].checked).toBe(false);

      expect(text(fixture, '.shops .is-muted')).toBe('basket.view.shop.none');
      expect(text(fixture, '.shops .pick')).toBe('basket.view.shop.choose');
    });

    /**
     * The empty radio opens the picker, and it stays unchecked while it does: the
     * group must not claim a shop the picker has not yet answered with.
     */
    it('opens the picker from the empty radio and leaves it unchecked', () => {
      const { fixture, view, sheets } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      const radio = fixture.debugElement.queryAll(
        By.css('input[name="basket-shop"]')
      )[1];
      const input = radio.nativeElement as HTMLInputElement;
      // What a native radio does before `change` fires.
      input.checked = true;
      radio.triggerEventHandler('change', { target: input });

      expect(input.checked).toBe(false);
      expect(view.shop()).toBeNull();
      expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
        `/en/shopping-lists/${BASKET_ID}/sheet/filter/shop`
      );
      expect(sheets.leaveTo).not.toHaveBeenCalled();
    });

    it('draws the chain, the shop and Change once one is picked', () => {
      const { fixture, view } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      view.setShop('s-merca-0');
      fixture.detectChanges();

      expect(text(fixture, '.shops .choice-body .choice-title')).toBe(
        'Mercadona'
      );
      expect(text(fixture, '.shops .choice-body .choice-hint')).toBe(
        'Ronda de los Tejares 32'
      );
      expect(text(fixture, '.shops .pick')).toBe('basket.view.shop.change');

      const shopRadio = fixture.debugElement
        .queryAll(By.css('input[name="basket-shop"]'))
        .map((node) => node.nativeElement as HTMLInputElement);
      expect(shopRadio[1].disabled).toBe(false);
      expect(shopRadio[1].checked).toBe(true);
    });

    /**
     * The radio switches the two views without opening the picker.
     *
     * Somebody comparing "what does this shop charge" with "what is the cheapest"
     * should not have to choose the shop again on the way back.
     */
    it('switches between the two without leaving the sheet', () => {
      const { fixture, view, sheets } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      view.setShop('s-merca-0');
      fixture.detectChanges();

      fixture.debugElement
        .queryAll(By.css('input[name="basket-shop"]'))[0]
        .triggerEventHandler('change', { target: {} });
      expect(view.shop()).toBeNull();

      fixture.detectChanges();
      fixture.debugElement
        .queryAll(By.css('input[name="basket-shop"]'))[1]
        .triggerEventHandler('change', { target: {} });
      expect(view.shop()).toBe('s-merca-0');

      expect(sheets.leaveTo).not.toHaveBeenCalled();
    });

    /**
     * A guest picks from the same shops the owner sees (backend `0163`, section 4),
     * and is told they are "the shops" and never "your shops".
     */
    it('offers a guest the same shops, and never calls them theirs', () => {
      const { fixture } = render({
        lines: GUEST_LINES,
        served: [],
        meKind: 'GUEST',
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      expect(text(fixture, '.shops .choice-title')).toBe(
        'basket.view.shop.anyGuest'
      );
      expect(text(fixture, '.shops .pick')).toBe('basket.view.shop.choose');
    });

    it('calls them the owner’s own shops for the owner', () => {
      const { fixture } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      expect(text(fixture, '.shops .choice-title')).toBe(
        'basket.view.shop.any'
      );
    });

    it('is titled Buying at', () => {
      const { fixture } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      expect(legends(fixture)).toContain('basket.view.shop.legend');
    });

    /**
     * Velista `0102`: a basket started at a shop. **The lock is the server's fact**,
     * drawn from the basket read, and nobody can change it, the owner included.
     */
    describe('on a basket started at a shop', () => {
      const MERCADONA: BasketShop = {
        id: 'loc-mayor',
        supermarketId: 'sm-merca',
        chain: { en: 'Mercadona', es: 'Mercadona' },
        label: null,
        address: 'Calle Mayor 3',
        city: 'Córdoba',
        postalCode: '14001',
        inProfile: true,
      };

      it.each<ParticipantKind>(['OWNER', 'GUEST'])(
        'draws the shop checked and disabled for the %s, with the line under it',
        (meKind) => {
          const { fixture, view } = render({
            lines: OWNER_LINES,
            meKind,
            scopes: [
              scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32']),
            ],
            own: MERCADONA,
          });

          const fieldset = fixture.debugElement.query(By.css('fieldset.shops'))
            .nativeElement as HTMLFieldSetElement;
          expect(fieldset.disabled).toBe(true);

          const radios = choices(fixture, 'basket-shop').map(
            (node) => node.nativeElement as HTMLInputElement
          );
          expect(radios[0].checked).toBe(false);
          expect(radios[1].checked).toBe(true);

          expect(text(fixture, '.shops .choice-body .choice-title')).toBe(
            'Mercadona'
          );
          expect(text(fixture, '.shops .choice-body .choice-hint')).toBe(
            'Calle Mayor 3'
          );
          // A padlock where Change would be, and no Change at all.
          expect(
            fixture.debugElement.query(By.css('.shops .lock'))
          ).not.toBeNull();
          expect(fixture.debugElement.query(By.css('.shops .pick'))).toBeNull();
          expect(text(fixture, '.locked-note')).toBe('basket.view.shop.locked');
          expect(view.shop()).toBe('loc-mayor');
        }
      );

      it('says a shop outside the owner’s areas is outside them', () => {
        const { fixture } = render({
          lines: OWNER_LINES,
          scopes: [],
          own: {
            ...MERCADONA,
            chain: { en: 'Lidl', es: 'Lidl' },
            address: 'Avenida de Andalucía 21',
            city: 'Málaga',
            inProfile: false,
          },
        });

        expect(text(fixture, '.shops .choice-body .choice-hint')).toBe(
          'Avenida de Andalucía 21, Málaga'
        );
        expect(
          fixture.debugElement.query(By.css('.shops lib-outside-areas'))
        ).not.toBeNull();
      });

      it('draws no note for a shop in the owner’s areas', () => {
        const { fixture } = render({
          lines: OWNER_LINES,
          scopes: [],
          own: MERCADONA,
        });

        expect(
          fixture.debugElement.query(By.css('.shops lib-outside-areas'))
        ).toBeNull();
      });
    });

    /**
     * Change **pushes** the picker over this sheet, so the picker's own back pops
     * onto this sheet rather than onto the basket. It used to `leaveTo`, which
     * replaced this sheet's entry and left the picker's chevron two screens away
     * from here.
     */
    it('pushes the shop picker over this sheet', () => {
      const { fixture, sheets } = render({
        lines: OWNER_LINES,
        scopes: [scope('s-merca', 'Mercadona', ['Ronda de los Tejares 32'])],
      });

      fixture.debugElement.query(By.css('.shops .pick')).nativeElement.click();

      expect(sheets.dismiss).not.toHaveBeenCalled();
      expect(sheets.leaveTo).not.toHaveBeenCalled();
      expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
        `/en/shopping-lists/${BASKET_ID}/sheet/filter/shop`
      );
    });
  });
});

/** The first match's trimmed text, which is what most of these assert on. */
function text(
  fixture: ReturnType<typeof render>['fixture'],
  selector: string
): string {
  const node = fixture.debugElement.query(By.css(selector));
  return (
    (node?.nativeElement as HTMLElement | undefined)?.textContent?.trim() ?? ''
  );
}

/**
 * The message after "Near me" picked the shop (velista `0103`): drawn in the
 * "Buying at" section, with the distance and Change, until dismissed or until the
 * shop changes.
 */
describe('FilterSheet, the pick message', () => {
  const SCOPES = [scope('s-merca', 'Mercadona', ['Calle Mayor 3'])];
  const PICKED: BasketShop = {
    id: 's-merca-0',
    supermarketId: 'sm-merca',
    chain: { en: 'Mercadona', es: 'Mercadona' },
    label: null,
    address: 'Calle Mayor 3',
    city: 'Córdoba',
    postalCode: '14001',
    inProfile: true,
  };

  function picked(basket = BASKET_ID) {
    const rendered = render({ lines: OWNER_LINES, scopes: SCOPES });
    rendered.view.setShop(PICKED.id);
    TestBed.inject(ShopPickNotices).show({
      basket,
      shop: PICKED,
      distanceMetres: 120,
    });
    rendered.fixture.detectChanges();
    return rendered;
  }

  const message = (fixture: ReturnType<typeof render>['fixture']) =>
    fixture.debugElement.query(By.css('lib-shop-pick-message'));

  it('names the shop and the distance above the radios', () => {
    const { fixture } = picked();

    const node = message(fixture);
    expect(node).not.toBeNull();
    expect(node.componentInstance.shop()).toBe('Mercadona, Calle Mayor 3');
    expect(node.componentInstance.distance()).toBe('120 m');
  });

  it('goes when dismissed, and the shop stays', () => {
    const { fixture, view } = picked();

    (
      fixture.nativeElement.querySelector(
        'lib-shop-pick-message .dismiss'
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(message(fixture)).toBeNull();
    expect(view.shop()).toBe(PICKED.id);
  });

  it('opens the picker from Change', () => {
    const { fixture } = picked();

    (
      fixture.nativeElement.querySelector(
        'lib-shop-pick-message .change'
      ) as HTMLButtonElement
    ).click();

    expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
      `/en/shopping-lists/${BASKET_ID}/sheet/filter/shop`
    );
  });

  it('goes when the shop changes, and does not come back with the same shop', () => {
    const { fixture, view } = picked();

    const radios = fixture.debugElement.queryAll(
      By.css('input[name="basket-shop"]')
    );
    radios[0].triggerEventHandler('change', {
      target: radios[0].nativeElement,
    });
    fixture.detectChanges();
    expect(view.shop()).toBeNull();
    expect(message(fixture)).toBeNull();

    view.setShop(PICKED.id);
    fixture.detectChanges();
    expect(message(fixture)).toBeNull();
  });

  it('is not drawn over another basket', () => {
    const { fixture } = picked('another-basket');

    expect(message(fixture)).toBeNull();
  });
});

/**
 * Only what I usually buy here (velista `0104`).
 *
 * The switch exists only once a shop is chosen, a basket's own locked shop
 * included, and it applies at once like every other control in this sheet.
 */
describe('FilterSheet: the usual switch', () => {
  const MERCADONA_SCOPE = scope('s-merca', 'Mercadona', [
    'Ronda de los Tejares 32',
  ]);

  function usualSwitch(
    fixture: ReturnType<typeof render>['fixture']
  ): HTMLInputElement | null {
    return (
      (fixture.debugElement.query(By.css('input[role="switch"]'))
        ?.nativeElement as HTMLInputElement | undefined) ?? null
    );
  }

  it('is absent while no shop is chosen', () => {
    const { fixture } = render({
      lines: OWNER_LINES,
      scopes: [MERCADONA_SCOPE],
    });

    expect(usualSwitch(fixture)).toBeNull();
  });

  it('is drawn off below Buying at once a shop is chosen', () => {
    const { fixture, view } = render({
      lines: OWNER_LINES,
      scopes: [MERCADONA_SCOPE],
    });

    view.setShop('s-merca-0');
    fixture.detectChanges();

    const control = usualSwitch(fixture);
    expect(control).not.toBeNull();
    expect(control?.type).toBe('checkbox');
    expect(control?.checked).toBe(false);
    expect(text(fixture, '.usual .choice-title')).toBe(
      'basket.view.usual.label'
    );

    // Below the shop fieldset, and before the lists.
    const order = fixture.debugElement
      .queryAll(By.css('.shops, .usual'))
      .map((node) => (node.nativeElement as HTMLElement).classList[1]);
    expect(order).toEqual(['shops', 'usual']);
  });

  it('turns the filter on and off at once, and goes with the shop', () => {
    const { fixture, view } = render({
      lines: OWNER_LINES,
      scopes: [MERCADONA_SCOPE],
    });
    view.setShop('s-merca-0');
    fixture.detectChanges();

    const control = usualSwitch(fixture);
    if (control === null) {
      throw new Error('the switch was not drawn');
    }
    control.click();
    fixture.detectChanges();
    expect(view.usual()).toBe(true);

    control.click();
    fixture.detectChanges();
    expect(view.usual()).toBe(false);

    control.click();
    view.setShop(null);
    fixture.detectChanges();
    expect(view.usual()).toBe(false);
    expect(usualSwitch(fixture)).toBeNull();
  });

  it('is drawn, and usable, on a basket started at its own shop', () => {
    const { fixture, view } = render({
      lines: OWNER_LINES,
      meKind: 'GUEST',
      scopes: [MERCADONA_SCOPE],
      own: {
        id: 'loc-mayor',
        supermarketId: 'sm-merca',
        chain: { en: 'Mercadona', es: 'Mercadona' },
        label: null,
        address: 'Calle Mayor 3',
        city: 'Córdoba',
        postalCode: '14001',
        inProfile: true,
      },
    });

    const control = usualSwitch(fixture);
    expect(control).not.toBeNull();
    expect(control?.disabled).toBe(false);

    control?.click();
    fixture.detectChanges();
    expect(view.usual()).toBe(true);
  });
});

/**
 * One radio with two names (velista `0120`): Category, and Aisle with its note once
 * the chosen shop's sections have landed.
 */
describe('FilterSheet: the aisles of the shop', () => {
  const MILK = {
    id: 'i-milk',
    name: { en: 'Milk', es: 'Leche' },
    brand: null,
    imageUrl: null,
    size: null,
    unit: null,
    offer: null,
    offers: [],
    atShop: null,
    productGroupId: null,
    categories: [],
    sectionIds: ['sec-dairy'],
    approxWeight: null,
  } satisfies BasketProduct;

  const DAIRY = {
    id: 'sec-dairy',
    slug: 'dairy',
    name: { en: 'Dairy', es: 'Lácteos' },
    position: 0,
    categoryIds: [],
  };

  function categoryRadio(fixture: ReturnType<typeof render>['fixture']) {
    return (
      (
        choices(fixture, 'basket-grouping')[1].nativeElement as HTMLElement
      ).closest('label')?.textContent ?? ''
    ).replace(/\s+/g, ' ');
  }

  function atMercadona(landed: boolean) {
    const shopSections = fakeShopSectionsStore(
      landed ? { 's-merca-0': [DAIRY] } : {}
    );
    const rendered = render({
      lines: GUEST_LINES,
      scopes: [scope('s-merca', 'Mercadona', ['Calle Mayor 3'])],
      products: new Map([['i-milk', MILK]]),
      shopSections,
    });
    return { ...rendered, shopSections };
  }

  it('reads Category with no shop chosen', () => {
    const { fixture } = atMercadona(true);

    expect(categoryRadio(fixture)).toContain('basket.view.group.category');
    expect(categoryRadio(fixture)).not.toContain('basket.view.group.aisle');
  });

  it('reads Aisle, with this shop’s order, once the shop’s sections have landed', () => {
    const { fixture, view, shopSections } = atMercadona(false);
    view.setShop('s-merca-0');
    fixture.detectChanges();

    expect(categoryRadio(fixture)).toContain('basket.view.group.category');

    shopSections.land('s-merca-0', [DAIRY]);
    fixture.detectChanges();

    expect(categoryRadio(fixture)).toContain('basket.view.group.aisle');
    expect(categoryRadio(fixture)).toContain('basket.view.group.aisleHint');
    expect(categoryRadio(fixture)).not.toContain('basket.view.group.category');
  });
});

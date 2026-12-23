import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import type {
  BasketListRef,
  BasketParticipant,
  BasketPriceScope,
  BasketProduct,
  BasketRow,
  BasketRowEntry,
  ListRowLayout,
  ProductOffer,
} from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { AnchoredPopover } from '@portfolio/velista/ui';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { RowNamesake } from '../basket-labels';
import { BasketRow as BasketRowComponent } from './basket-row';

/**
 * The default row and its bar (velista `0211`, section 3, specs 1 to 3, 5 to 8 and
 * 11 to 13). The testing translator echoes keys, so names are asserted by key.
 */

const ME = 'p-me';
const ANA = 'p-ana';

function entry(
  lineId: string,
  listId: string | null,
  over: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  return {
    lineId,
    listId,
    act: null,
    left: 3,
    bought: 0,
    asked: 3,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    commentCount: null,
    commentListId: null,
    preferredSupermarketId: null,
    canChooseSupermarket: true,
    ...over,
  } as BasketRowEntry;
}

function row(over: Partial<BasketRow> = {}): BasketRow {
  return {
    rowKey: 'r-1',
    content: 'Yogurt',
    left: 3,
    bought: 0,
    asked: 3,
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    productId: 'p-yogurt',
    touchedBy: null,
    touchedAt: null,
    usual: null,
    categoryId: null,
    entries: [entry('l-1', 'list-a')],
    ...over,
  };
}

/** Bought out by one person, whose act stands on the entry. */
function boughtBy(who: string, over: Partial<BasketRow> = {}): BasketRow {
  return row({
    left: 0,
    bought: 3,
    state: 'DONE',
    touchedBy: who,
    entries: [
      entry('l-1', 'list-a', {
        left: 0,
        bought: 3,
        state: 'DONE',
        act: {
          participantId: who,
          outcome: 'BOUGHT',
          at: '2026-12-01T10:00:00Z',
        } as BasketRowEntry['act'],
      }),
    ],
    ...over,
  });
}

const offer = (scope: string, price: number | null): ProductOffer => ({
  price,
  currency: 'EUR',
  unitPrice: null,
  unitPriceLabel: null,
  comparablePrice: null,
  comparableBasis: null,
  observedAt: null,
  sourceKind: 'OFFICIAL_WEB',
  stale: false,
  priceScopeId: scope,
  piecePrice: null,
});

function scope(id: string, chain: string, name: string): BasketPriceScope {
  return {
    priceScopeId: id,
    supermarketId: chain,
    logoUrl: null,
    supermarketName: { en: name, es: name },
    locations: [],
    quotesBasket: true,
  };
}

const SCOPES = new Map<string, BasketPriceScope>([
  ['s-merca', scope('s-merca', 'chain-merca', 'Mercadona')],
  ['s-jamon', scope('s-jamon', 'chain-jamon', 'El Jamon')],
  ['s-deza', scope('s-deza', 'chain-deza', 'Deza')],
]);

function yogurt(): BasketProduct {
  const offers = [
    offer('s-merca', 2.95),
    offer('s-jamon', 3.99),
    offer('s-deza', null),
  ];
  return {
    id: 'p-yogurt',
    name: { en: 'Yogurt', es: 'Yogur' },
    brand: null,
    imageUrl: null,
    productGroupId: null,
    size: null,
    unit: null,
    approxWeight: null,
    quantityStep: null,
    packCount: null,
    pieceCount: null,
    offer: offers[0],
    offers,
    atShop: null,
    categories: [],
    sectionIds: null,
  };
}

function person(id: string, displayName: string): BasketParticipant {
  return {
    id,
    kind: 'MEMBER',
    displayName,
    guestNumber: null,
    userId: id,
  } as BasketParticipant;
}

async function render(
  model: BasketRow,
  options: {
    layout?: ListRowLayout;
    busy?: boolean;
    finished?: boolean;
    guest?: boolean;
    products?: boolean;
    /** The row's product in place of the yogurt with its three offers. */
    product?: BasketProduct;
    supermarketNotice?: unknown;
    /** The entry of one list, for a row drawn under that list's heading. */
    entry?: BasketRowEntry;
    /** Whether the rows are read at a chosen shop. */
    atShop?: boolean;
    /** Whether a shop is chosen, read or not. */
    shopChosen?: boolean;
    priceMark?: unknown;
    shopChain?: unknown;
    /**
     * A translator that says the values a sentence was given, for a test about
     * how a sentence is put together rather than which key was chosen.
     */
    echoValues?: boolean;
    /** The rows of its name in other categories (velista `0226`). */
    namesakes?: readonly RowNamesake[];
    category?: string | null;
  } = {}
): Promise<ComponentFixture<BasketRowComponent>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [BasketRowComponent, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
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
                  values?: Record<string, unknown>
                ) =>
                  values === undefined
                    ? key
                    : `${key}(${Object.entries(values)
                        .map(([name, value]) => `${name}=${String(value)}`)
                        .join('|')})`,
              },
            },
          ]
        : []),
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(BasketRowComponent);
  const set = (name: string, value: unknown) =>
    fixture.componentRef.setInput(name, value);
  set('row', model);
  set('layout', options.layout ?? 'default');
  set(
    'people',
    new Map([
      [ME, person(ME, 'Me')],
      [ANA, person(ANA, 'Ana')],
    ])
  );
  set(
    'products',
    options.products === false
      ? new Map()
      : new Map([['p-yogurt', options.product ?? yogurt()]])
  );
  set(
    'lists',
    new Map<string, BasketListRef>([
      [
        'list-a',
        { listId: 'list-a', name: 'Weekly', zoneId: 'z', zoneName: 'Home' },
      ],
    ])
  );
  set('scopes', SCOPES);
  set('meId', ME);
  set('busy', options.busy ?? false);
  set('finished', options.finished ?? false);
  set('guest', options.guest ?? false);
  set('supermarketNotice', options.supermarketNotice ?? null);
  set('entry', options.entry ?? null);
  set('atShop', options.atShop ?? false);
  set('shopChosen', options.shopChosen ?? options.atShop ?? false);
  set('priceMark', options.priceMark ?? null);
  set('shopChain', options.shopChain ?? null);
  set('namesakes', options.namesakes ?? []);
  set('category', options.category ?? null);
  fixture.detectChanges();
  return fixture;
}

const host = (fixture: ComponentFixture<BasketRowComponent>) =>
  fixture.nativeElement as HTMLElement;

function part(
  fixture: ComponentFixture<BasketRowComponent>,
  which: 'bought' | 'second' | 'comments'
): HTMLButtonElement {
  const found = host(fixture).querySelector<HTMLButtonElement>(
    `.part-${which}`
  );
  if (found === null) {
    throw new Error(`no ${which} part`);
  }
  return found;
}

/** Every event the row emitted, by name. */
function listen(fixture: ComponentFixture<BasketRowComponent>): string[] {
  const heard: string[] = [];
  const row = fixture.componentInstance;
  row.settle.subscribe(() => heard.push('settle'));
  row.revert.subscribe(() => heard.push('revert'));
  row.open.subscribe(() => heard.push('open'));
  row.skip.subscribe(() => heard.push('skip'));
  row.unskip.subscribe(() => heard.push('unskip'));
  row.skipOverBuy.subscribe((units) => heard.push(`skipOverBuy:${units}`));
  row.openComments.subscribe(() => heard.push('comments'));
  row.chooseSupermarket.subscribe((id) => heard.push(`choose:${id}`));
  row.undoSupermarket.subscribe((undo) =>
    heard.push(`undo:${undo.supermarketId}:${undo.lineIds.join(',')}`)
  );
  return heard;
}

afterEach(() => {
  document
    .querySelectorAll('.cdk-overlay-container')
    .forEach((node) => node.remove());
});

describe('BasketRow: the two views (velista 0211, specs 1 and 2)', () => {
  it('draws today’s row in compact: the circle, no bar, and the body opens the sheet', async () => {
    const fixture = await render(row(), { layout: 'compact' });
    const heard = listen(fixture);

    expect(host(fixture).querySelector('button.status')).not.toBeNull();
    expect(host(fixture).querySelector('.bar')).toBeNull();
    host(fixture).querySelector<HTMLButtonElement>('button.body')?.click();
    expect(heard).toEqual(['open']);
  });

  it('draws the block, the amount as text, the pencil and the bar in default, and no circle', async () => {
    const fixture = await render(row());
    const heard = listen(fixture);
    const block = host(fixture).querySelector('.block');

    expect(host(fixture).querySelector('button.status')).toBeNull();
    expect(host(fixture).querySelector('button.amount')).toBeNull();
    expect(host(fixture).querySelector('.amount-text')).not.toBeNull();
    expect(host(fixture).querySelectorAll('.bar .part')).toHaveLength(3);
    expect(block?.getAttribute('role')).toBe('group');
    expect(block?.getAttribute('aria-label')).toContain('Yogurt');

    host(fixture).querySelector<HTMLElement>('.content')?.click();
    expect(heard).toEqual([]);

    const pencil = host(fixture).querySelector<HTMLButtonElement>('.pencil');
    expect(pencil?.getAttribute('aria-label')).toBe('basket.defaultRow.edit');
    pencil?.click();
    expect(heard).toEqual(['open']);
  });

  it('keeps the list names before the status on the second line, and cuts the status first', async () => {
    const fixture = await render(row({ state: 'SKIPPED' }));
    const facts = host(fixture).querySelector('.facts');

    expect(facts?.firstElementChild?.className).toContain('facts-lists');
    expect(facts?.lastElementChild?.className).toContain('facts-status');

    // jsdom lays nothing out, so the rules that decide which gives way are read
    // from the stylesheet: one line; the list names do not shrink while they fit;
    // the status shrinks to nothing and is cut with an ellipsis.
    const scss = readFileSync(
      resolve(__dirname, 'basket-row.scss'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    const rule = (selector: string) => {
      const at = scss.indexOf(`\n${selector} {`);
      expect(at).toBeGreaterThanOrEqual(0);
      return scss.slice(at, scss.indexOf('\n}', at));
    };
    expect(rule('.facts')).toMatch(/white-space: nowrap;/);
    expect(rule('.facts-lists')).toMatch(/flex: 0 0 auto;/);
    expect(rule('.facts-lists')).toMatch(/max-inline-size: 100%;/);
    expect(rule('.facts-status')).toMatch(/flex: 0 1 auto;/);
    expect(rule('.facts-status')).toMatch(/min-inline-size: 0;/);
    expect(rule('.facts-status')).toMatch(/overflow: hidden;/);
    expect(rule('.facts-status')).toMatch(/text-overflow: ellipsis;/);
  });

  it('cuts the price marks to nothing before the chain name loses a letter (item 6)', () => {
    // jsdom lays nothing out, so the rules are read from the stylesheet. The
    // marks take a zero basis and only the room left: a shrink weight shared the
    // overflow with the name, and a fraction of a pixel drew its ellipsis while
    // the marks still showed (measured in Chromium). The price and the chevron
    // never shrink; the name is the one part of the words that can.
    const scss = readFileSync(
      resolve(__dirname, 'basket-row.scss'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    const rule = (selector: string) => {
      const at = scss.indexOf(`\n${selector} {`);
      expect(at).toBeGreaterThanOrEqual(0);
      return scss.slice(at, scss.indexOf('\n}', at));
    };
    expect(rule('.price-marks')).toMatch(/flex: 1 1 0;/);
    expect(rule('.price-marks')).toMatch(/min-inline-size: 0;/);
    expect(rule('.price-marks')).toMatch(/overflow: hidden;/);
    expect(rule('.price-marks')).toMatch(/text-overflow: ellipsis;/);
    expect(rule('.price-words')).toMatch(/flex: 0 1 auto;/);
    expect(rule('.price-words')).toMatch(/min-inline-size: 0;/);
    expect(rule('.price-chain')).toMatch(/text-overflow: ellipsis;/);
    expect(rule('.price-chevron')).toMatch(/flex: none;/);
    expect(rule('.price-logo')).toMatch(/flex: none;/);
  });

  it('cuts the name to one line with an ellipsis on every default row, a row with no product included', () => {
    const scss = readFileSync(
      resolve(__dirname, 'basket-row.scss'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    const at = scss.indexOf('.content.is-product,\n.is-default .content {');
    expect(at).toBeGreaterThanOrEqual(0);
    const rule = scss.slice(at, scss.indexOf('\n}', at));
    expect(rule).toMatch(/white-space: nowrap;/);
    expect(rule).toMatch(/overflow: hidden;/);
    expect(rule).toMatch(/text-overflow: ellipsis;/);
  });

  it('keeps the third line on a row with no product, at the price line’s height', async () => {
    const fixture = await render(row({ productId: null }), {
      products: false,
    });
    const line = host(fixture).querySelector('.price-line');

    expect(line).not.toBeNull();
    expect(line?.children).toHaveLength(0);
  });

  it('sizes the three lines in the type they hold, so larger text grows them (spec 3)', () => {
    const scss = readFileSync(
      resolve(__dirname, 'basket-row.scss'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    for (const token of [
      '--app-basket-row-name-leading',
      '--app-basket-row-facts-leading',
      '--app-basket-row-price-leading',
      '--app-basket-row-bar-height',
    ]) {
      expect(scss).toContain(token);
    }
    const semantic = readFileSync(
      resolve(__dirname, '../../../../ui/src/lib/styles/_semantic.scss'),
      'utf8'
    );
    // Ratios and em, never pixels, for the line heights and the bar.
    expect(semantic).toMatch(/--app-basket-row-name-leading: 1\.5;/);
    expect(semantic).toMatch(/--app-basket-row-bar-height: calc\(44em/);

    // Each reserved line is one line of its own type, `1lh`, so it grows with the
    // text, the empty third line included. `lh` needs Chromium 109 and the
    // WebView floor is 94 (`minWebViewVersion`), so the same height from the
    // line's own tokens comes just before it, and a WebView that drops `1lh`
    // keeps that.
    const rule = (selector: string) => {
      const at = scss.indexOf(`\n${selector} {`);
      expect(at).toBeGreaterThanOrEqual(0);
      return scss.slice(at, scss.indexOf('\n}', at));
    };
    const squash = (text: string) => text.replace(/\s+/g, ' ');
    for (const [selector, line] of [
      ['.facts', 'facts'],
      ['.price-line', 'price'],
      ['.amount-text', 'name'],
    ]) {
      const body = squash(rule(selector));
      const fallback = body.indexOf(
        `min-block-size: calc( var(--app-basket-row-${line}-leading) * var(--app-basket-row-${line}-size) );`
      );
      expect(fallback).toBeGreaterThanOrEqual(0);
      expect(body.indexOf('min-block-size: 1lh;')).toBeGreaterThan(fallback);
      expect(body).toMatch(/line-height: var\(--app-basket-row-/);
    }

    // The price line's 44 px target, the same way round.
    const target = squash(scss.slice(scss.indexOf('\n.price-button {')));
    const tokens = target.indexOf(
      'inset-block: calc( ( var(--app-touch-target) - var(--app-basket-row-price-leading) * var(--app-basket-row-price-size) ) / -2 );'
    );
    expect(tokens).toBeGreaterThanOrEqual(0);
    expect(
      target.indexOf('inset-block: calc((var(--app-touch-target) - 1lh) / -2);')
    ).toBeGreaterThan(tokens);
  });
});

describe('BasketRow: the bar by the row’s state (velista 0211, spec 8)', () => {
  it('wanted: Bought buys, Not today skips', async () => {
    const fixture = await render(row());
    const heard = listen(fixture);

    expect(part(fixture, 'bought').getAttribute('aria-pressed')).toBe('false');
    expect(part(fixture, 'second').getAttribute('aria-pressed')).toBe('false');
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    expect(heard).toEqual(['settle', 'skip']);
  });

  it('skipped: Not today is pressed with the filled clock and takes the skip back', async () => {
    const fixture = await render(row({ state: 'SKIPPED' }));
    const heard = listen(fixture);

    expect(part(fixture, 'second').getAttribute('aria-pressed')).toBe('true');
    expect(
      part(fixture, 'second').querySelector('lib-clock-filled-icon')
    ).not.toBeNull();
    part(fixture, 'second').click();
    part(fixture, 'bought').click();
    expect(heard).toEqual(['unskip', 'settle']);
  });

  it('bought in part: the half circle, mixed, and a press buys the rest', async () => {
    const fixture = await render(
      row({ state: 'PARTLY', bought: 1, left: 2, touchedBy: ANA })
    );
    const heard = listen(fixture);

    expect(part(fixture, 'bought').getAttribute('aria-pressed')).toBe('mixed');
    expect(
      part(fixture, 'bought').querySelector('lib-half-circle-icon')
    ).not.toBeNull();
    expect(part(fixture, 'bought').getAttribute('aria-label')).toBe(
      'basket.defaultRow.boughtPart'
    );
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    expect(heard).toEqual(['settle', 'skip']);
  });

  it('says the amounts of a part bought as words, a weight in its unit and a pack as a number', async () => {
    const weighed = await render(
      row({
        state: 'PARTLY',
        unit: 'GRAM',
        bought: 500,
        left: 500,
        asked: 1000,
        entries: [
          entry('l-1', 'list-a', {
            state: 'PARTLY',
            unit: 'GRAM',
            bought: 500,
            left: 500,
            asked: 1000,
          }),
        ],
      }),
      { echoValues: true }
    );
    const label = (fixture: ComponentFixture<BasketRowComponent>) =>
      part(fixture, 'bought').getAttribute('aria-label')?.replace(/\s/g, ' ');

    expect(label(weighed)).toContain('bought=500 g|asked=1 kg');

    const packs = await render(
      row({
        state: 'PARTLY',
        bought: 1,
        left: 2,
        entries: [
          entry('l-1', 'list-a', { state: 'PARTLY', bought: 1, left: 2 }),
        ],
      }),
      { echoValues: true }
    );
    expect(label(packs)).toContain('bought=1|asked=3');
  });

  it('bought by me: Bought is pressed and takes the buy back; Not today takes it back and skips', async () => {
    const fixture = await render(boughtBy(ME));
    const heard = listen(fixture);

    expect(part(fixture, 'bought').getAttribute('aria-pressed')).toBe('true');
    expect(part(fixture, 'bought').classList).toContain('is-filled');
    expect(part(fixture, 'bought').getAttribute('aria-label')).toBe(
      'basket.defaultRow.boughtTakeBack'
    );
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    expect(heard).toEqual(['revert', 'skipOverBuy:3']);
  });

  /** The owner's change of 2026-12-03, which replaced velista `0151`. */
  it('Ana bought and I press: Bought is pressed and takes her buy back, and Not today takes it back and skips', async () => {
    const fixture = await render(boughtBy(ANA));
    const heard = listen(fixture);

    expect(part(fixture, 'bought').getAttribute('aria-pressed')).toBe('true');
    expect(part(fixture, 'bought').getAttribute('aria-label')).toBe(
      'basket.defaultRow.boughtTakeBack'
    );
    expect(part(fixture, 'second').hasAttribute('aria-disabled')).toBe(false);
    expect(part(fixture, 'second').getAttribute('aria-label')).toBe(
      'basket.defaultRow.notToday'
    );
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    expect(heard).toEqual(['revert', 'skipOverBuy:3']);
  });

  it('a guest over Ana’s buy and her close: Bought, Not today and They had none all act', async () => {
    const done = await render(boughtBy(ANA), { guest: true });
    const heardDone = listen(done);

    expect(part(done, 'bought').getAttribute('aria-pressed')).toBe('true');
    part(done, 'bought').click();
    part(done, 'second').click();
    expect(heardDone).toEqual(['revert', 'skipOverBuy:3']);

    const none = await render(row({ state: 'NOT_AVAILABLE', touchedBy: ANA }), {
      guest: true,
    });
    const heardNone = listen(none);

    expect(part(none, 'second').getAttribute('aria-pressed')).toBe('true');
    part(none, 'second').click();
    expect(heardNone).toEqual(['revert']);
  });

  it('a row bought by two people acts as a row bought by one', async () => {
    const two = boughtBy(ME, {
      entries: [
        entry('l-1', 'list-a', {
          bought: 2,
          left: 0,
          state: 'DONE',
          act: {
            participantId: ANA,
            outcome: 'BOUGHT',
            at: '2026-12-01T11:00:00Z',
          } as BasketRowEntry['act'],
        }),
        entry('l-2', 'list-a', {
          bought: 1,
          left: 0,
          state: 'DONE',
          act: {
            participantId: ME,
            outcome: 'BOUGHT',
            at: '2026-12-01T10:00:00Z',
          } as BasketRowEntry['act'],
        }),
      ],
    });
    const fixture = await render(two);
    const heard = listen(fixture);

    expect(part(fixture, 'second').hasAttribute('aria-disabled')).toBe(false);
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    expect(heard).toEqual(['revert', 'skipOverBuy:3']);
  });

  it('they had none: pressed in the second part, a press takes my close back; Bought buys', async () => {
    const fixture = await render(
      row({ state: 'NOT_AVAILABLE', touchedBy: ME })
    );
    const heard = listen(fixture);

    expect(part(fixture, 'second').classList).toContain('is-none');
    expect(part(fixture, 'second').getAttribute('aria-pressed')).toBe('true');
    expect(part(fixture, 'bought').getAttribute('aria-pressed')).toBe('false');
    part(fixture, 'second').click();
    part(fixture, 'bought').click();
    expect(heard).toEqual(['revert', 'settle']);
  });

  it('they had none, said by somebody else: pressed, and a press takes the close back', async () => {
    const fixture = await render(
      row({ state: 'NOT_AVAILABLE', touchedBy: ANA })
    );
    const heard = listen(fixture);

    expect(part(fixture, 'second').getAttribute('aria-pressed')).toBe('true');
    expect(part(fixture, 'second').getAttribute('aria-label')).toBe(
      'basket.defaultRow.none'
    );
    part(fixture, 'second').click();
    expect(heard).toEqual(['revert']);
  });

  it('a finished trip: static parts that emit nothing; comments and the pencil still open', async () => {
    const fixture = await render(boughtBy(ME), { finished: true });
    const heard = listen(fixture);

    expect(part(fixture, 'bought').classList).toContain('is-static');
    expect(part(fixture, 'bought').hasAttribute('aria-pressed')).toBe(false);
    // Named by state, as the compact row's static glyph is, and not operable.
    expect(part(fixture, 'bought').getAttribute('aria-label')).toBe(
      'basket.status.isGot'
    );
    expect(part(fixture, 'second').getAttribute('aria-label')).toBe(
      'basket.defaultRow.notSkippedState'
    );
    for (const which of ['bought', 'second'] as const) {
      expect(part(fixture, which).getAttribute('aria-disabled')).toBe('true');
    }
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    part(fixture, 'comments').click();
    host(fixture).querySelector<HTMLButtonElement>('.pencil')?.click();
    expect(heard).toEqual(['comments', 'open']);
  });

  it('a busy bar is aria-busy, every part aria-disabled, and a press does nothing', async () => {
    const fixture = await render(row(), { busy: true });
    const heard = listen(fixture);

    expect(host(fixture).querySelector('.bar')?.getAttribute('aria-busy')).toBe(
      'true'
    );
    for (const which of ['bought', 'second', 'comments'] as const) {
      expect(part(fixture, which).getAttribute('aria-disabled')).toBe('true');
      expect(part(fixture, which).disabled).toBe(false);
      part(fixture, which).click();
    }
    expect(heard).toEqual([]);
  });

  it('under a list heading, a done entry on a row with units left skips only what is left', async () => {
    // Backend `0282` refuses `bought` on a row that still has units left, so the
    // bar sends an ordinary skip there (question O2).
    const mine = entry('l-1', 'list-a', {
      left: 0,
      bought: 3,
      state: 'DONE',
      act: {
        participantId: ME,
        outcome: 'BOUGHT',
        at: '2026-12-01T10:00:00Z',
      } as BasketRowEntry['act'],
    });
    const fixture = await render(
      row({
        left: 2,
        bought: 3,
        asked: 5,
        state: 'PARTLY',
        entries: [mine, entry('l-2', 'list-b', { left: 2, asked: 2 })],
      }),
      { entry: mine }
    );
    const heard = listen(fixture);

    part(fixture, 'second').click();
    expect(heard).toEqual(['skip']);
  });
});

/**
 * The bar holds as the round control does (velista `0151`): a flip somebody else
 * made holds every part for a beat, whoever's act is left standing, and a flip
 * this person made holds nothing.
 */
describe('BasketRow: the bar after somebody else moved the row', () => {
  afterEach(() => jest.useRealTimers());

  it('holds Bought after Ana took back my buy, and hears it after the beat', async () => {
    jest.useFakeTimers();
    const fixture = await render(boughtBy(ME));
    const heard = listen(fixture);

    // A revert leaves no act of its own, so my act still stands on the entry.
    const act = boughtBy(ME).entries?.[0].act ?? null;
    fixture.componentRef.setInput(
      'row',
      row({ touchedBy: ME, entries: [entry('l-1', 'list-a', { act })] })
    );
    fixture.detectChanges();
    part(fixture, 'bought').click();
    part(fixture, 'second').click();
    expect(heard).toEqual([]);

    jest.advanceTimersByTime(251);
    part(fixture, 'bought').click();
    expect(heard).toEqual(['settle']);
  });

  it('holds Bought after Ana bought the row', async () => {
    jest.useFakeTimers();
    const fixture = await render(row());
    const heard = listen(fixture);

    fixture.componentRef.setInput('row', boughtBy(ANA));
    fixture.detectChanges();
    part(fixture, 'bought').click();
    expect(heard).toEqual([]);

    jest.advanceTimersByTime(251);
    part(fixture, 'bought').click();
    expect(heard).toEqual(['revert']);
  });

  it('holds nothing after my own take back from the bar, whoever’s act is left', async () => {
    jest.useFakeTimers();
    const fixture = await render(boughtBy(ME));
    const heard = listen(fixture);

    part(fixture, 'bought').click();
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('row', row({ touchedBy: ANA }));
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    part(fixture, 'bought').click();

    expect(heard).toEqual(['revert', 'settle']);
  });

  it('holds my second part after Ana’s Not today, and hears it after the beat', async () => {
    jest.useFakeTimers();
    const fixture = await render(row());
    const heard = listen(fixture);

    // Her skip turns my Not today into its take back, with no write of mine out.
    fixture.componentRef.setInput(
      'row',
      row({ state: 'SKIPPED', touchedBy: ANA })
    );
    fixture.detectChanges();
    part(fixture, 'second').click();
    expect(heard).toEqual([]);

    jest.advanceTimersByTime(251);
    part(fixture, 'second').click();
    expect(heard).toEqual(['unskip']);
  });

  it('holds nothing after my own Not today', async () => {
    jest.useFakeTimers();
    const fixture = await render(row());
    const heard = listen(fixture);

    // As the page does it: the store marks the row busy as the skip is sent,
    // then folds the answer and clears busy in one pass.
    part(fixture, 'second').click();
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    fixture.componentRef.setInput(
      'row',
      row({ state: 'SKIPPED', touchedBy: ME })
    );
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    part(fixture, 'second').click();

    expect(heard).toEqual(['skip', 'unskip']);
  });

  it('holds nothing after somebody else changed only the amount', async () => {
    jest.useFakeTimers();
    const fixture = await render(row());
    const heard = listen(fixture);

    fixture.componentRef.setInput(
      'row',
      row({
        left: 5,
        asked: 5,
        touchedBy: ANA,
        entries: [entry('l-1', 'list-a', { left: 5, asked: 5 })],
      })
    );
    fixture.detectChanges();
    part(fixture, 'second').click();
    part(fixture, 'bought').click();

    expect(heard).toEqual(['skip', 'settle']);
  });

  it('holds nothing after a switch between the views, either way', async () => {
    jest.useFakeTimers();
    const fixture = await render(boughtBy(ANA));
    const heard = listen(fixture);

    fixture.componentRef.setInput('layout', 'compact');
    fixture.detectChanges();
    host(fixture).querySelector<HTMLButtonElement>('button.status')?.click();

    fixture.componentRef.setInput('layout', 'default');
    fixture.detectChanges();
    part(fixture, 'second').click();

    expect(heard).toEqual(['revert', 'skipOverBuy:3']);
  });

  it('holds nothing after my own Reopen, and hears a press right after it', async () => {
    jest.useFakeTimers();
    const fixture = await render(boughtBy(ME), { finished: true });
    const heard = listen(fixture);

    // As the page does it: the Reopen marks no row busy, and the refresh
    // folds the open trip in one pass.
    fixture.componentRef.setInput('finished', false);
    fixture.detectChanges();
    part(fixture, 'bought').click();

    expect(heard).toEqual(['revert']);
  });

  it('holds nothing after somebody else finished the trip and reopened it', async () => {
    jest.useFakeTimers();
    const fixture = await render(row());
    const heard = listen(fixture);

    fixture.componentRef.setInput('finished', true);
    fixture.detectChanges();
    jest.advanceTimersByTime(100);
    fixture.componentRef.setInput('finished', false);
    fixture.detectChanges();
    part(fixture, 'second').click();

    expect(heard).toEqual(['skip']);
  });
});

describe('BasketRow: the second line (velista 0211, target state 4)', () => {
  const bought = (who: string) =>
    ({
      participantId: who,
      outcome: 'BOUGHT',
      at: '2026-12-01T10:00:00Z',
    }) as BasketRowEntry['act'];

  // A row asking 6 over two lists, 3 each: A bought out by Ana, B 1 of 3 by me.
  const listA = entry('l-1', 'list-a', {
    left: 0,
    bought: 3,
    state: 'DONE',
    act: bought(ANA),
  });
  const listB = entry('l-2', 'list-b', {
    left: 2,
    bought: 1,
    state: 'PARTLY',
    act: bought(ME),
  });
  const both = row({
    left: 2,
    bought: 4,
    asked: 6,
    state: 'PARTLY',
    touchedBy: ME,
    entries: [listA, listB],
  });

  const status = (fixture: ComponentFixture<BasketRowComponent>) =>
    host(fixture).querySelector('.facts-status')?.textContent?.trim() ?? '';
  const label = (fixture: ComponentFixture<BasketRowComponent>) =>
    host(fixture).querySelector('.block')?.getAttribute('aria-label') ?? '';

  it('answers for the entry under a list heading, as the bar does', async () => {
    const underB = await render(both, { entry: listB, echoValues: true });
    expect(status(underB)).toContain(
      'basket.defaultRow.gotSomeOf(name=Me|bought=1|asked=3)'
    );
    expect(part(underB, 'bought').getAttribute('aria-label')).toContain(
      'bought=1|asked=3'
    );

    const underA = await render(both, { entry: listA, echoValues: true });
    expect(status(underA)).toContain('basket.touched.got(name=Ana)');
    expect(status(underA)).not.toContain('asked=6');
  });

  it('keeps the row’s totals with no list heading', async () => {
    const fixture = await render(both, { echoValues: true });
    expect(status(fixture)).toContain(
      'basket.defaultRow.gotCountOf(count=4|bought=4|asked=6)'
    );
  });

  it('says the progress once in the row’s name when the buyer sentence carries it', async () => {
    const partly = row({
      left: 2,
      bought: 1,
      state: 'PARTLY',
      touchedBy: ANA,
      entries: [
        entry('l-1', 'list-a', {
          left: 2,
          bought: 1,
          state: 'PARTLY',
          act: bought(ANA),
        }),
      ],
    });

    const named = label(await render(partly));
    expect(named).toContain('basket.defaultRow.gotSomeOf');
    expect(named).not.toContain('basket.row.boughtOf');

    // The compact row's name is as it was: the progress, then who touched it.
    const button =
      host(await render(partly, { layout: 'compact' }))
        .querySelector('button.body')
        ?.getAttribute('aria-label') ?? '';
    expect(button).toContain('basket.row.boughtOf');
    expect(button).toContain('basket.touched.gotSome');
  });

  it('keeps the progress in the row’s name when the buyer sentence has no "of"', async () => {
    const done = row({
      left: 0,
      bought: 3,
      state: 'DONE',
      entries: [
        entry('l-1', 'list-a', {
          left: 0,
          bought: 3,
          state: 'DONE',
          act: bought(ANA),
        }),
      ],
    });
    const fixture = await render(done, { echoValues: true });

    expect(status(fixture)).toContain('basket.touched.got(name=Ana)');
    expect(status(fixture)).not.toContain('asked=');
    expect(label(fixture)).toContain('basket.row.boughtOf(bought=3|asked=3)');
  });

  it('keeps the over buy in the row’s name when another list still asks', async () => {
    // List A asked 3 and was bought 4; list B asks 3 and holds none. The row
    // reads 4 of 6, and only the bare progress says the 1 more.
    const mixed = row({
      left: 3,
      bought: 4,
      asked: 6,
      state: 'PARTLY',
      entries: [
        entry('l-1', 'list-a', {
          left: 0,
          bought: 4,
          state: 'DONE',
          act: bought(ANA),
        }),
        entry('l-2', 'list-b', { left: 3, bought: 0, state: 'WANTED' }),
      ],
    });
    const fixture = await render(mixed, { echoValues: true });

    expect(status(fixture)).toContain(
      'basket.touched.gotSome(name=Ana|count=4)'
    );
    expect(status(fixture)).not.toContain('asked=6');
    expect(label(fixture)).toContain(
      'basket.row.boughtOfOver(bought=4|asked=6|over=1)'
    );
  });

  it('keeps the progress in the row’s name on a list bought above its ask', async () => {
    const over = row({
      left: 0,
      bought: 4,
      state: 'PARTLY',
      entries: [
        entry('l-1', 'list-a', {
          left: 0,
          bought: 4,
          state: 'PARTLY',
          act: bought(ANA),
        }),
      ],
    });
    const fixture = await render(over, { echoValues: true });

    expect(status(fixture)).toContain(
      'basket.touched.gotSome(name=Ana|count=4)'
    );
    expect(label(fixture)).toContain(
      'basket.row.boughtOfOver(bought=4|asked=3|over=1)'
    );
  });
});

describe('BasketRow: comments (velista 0211, spec 11)', () => {
  it('sums the counts that are not null, and opens the comments sheet', async () => {
    const fixture = await render(
      row({
        entries: [
          entry('l-1', 'list-a', { commentCount: 2 }),
          entry('l-2', 'list-a', { commentCount: null }),
          entry('l-3', 'list-a', { commentCount: 1 }),
        ],
      })
    );
    const heard = listen(fixture);

    expect(part(fixture, 'comments').textContent?.trim()).toBe('3');
    part(fixture, 'comments').click();
    expect(heard).toEqual(['comments']);
  });

  it('draws no number at 0 or when every count is null', async () => {
    for (const counts of [[0], [null, null]]) {
      const fixture = await render(
        row({
          entries: counts.map((commentCount, at) =>
            entry(`l-${at}`, 'list-a', { commentCount })
          ),
        })
      );

      expect(part(fixture, 'comments').textContent?.trim()).toBe('');
      expect(part(fixture, 'comments').getAttribute('aria-label')).toBe(
        'basket.defaultRow.commentsNone'
      );
    }
  });

  it('draws 99 as it is, and a count over 99 as "99+" with the true count in its name', async () => {
    for (const [count, shown] of [
      [99, '99'],
      [100, '99+'],
    ] as const) {
      const fixture = await render(
        row({ entries: [entry('l-1', 'list-a', { commentCount: count })] }),
        { echoValues: true }
      );

      expect(part(fixture, 'comments').textContent?.trim()).toBe(shown);
      expect(part(fixture, 'comments').getAttribute('aria-label')).toContain(
        `count=${count}`
      );
    }
  });

  it('is off for a guest, with its name, and a press does nothing', async () => {
    const fixture = await render(row(), { guest: true });
    const heard = listen(fixture);

    expect(part(fixture, 'comments').getAttribute('aria-disabled')).toBe(
      'true'
    );
    expect(part(fixture, 'comments').getAttribute('aria-label')).toBe(
      'basket.defaultRow.commentsGuest'
    );
    part(fixture, 'comments').click();
    expect(heard).toEqual([]);
  });
});

describe('BasketRow: the tint (velista 0211, specs 12 and 13)', () => {
  for (const layout of ['default', 'compact'] as const) {
    it(`tints a bought row and a held one, and not a wanted one, in ${layout}`, async () => {
      const done = await render(boughtBy(ME), { layout });
      expect(host(done).classList).toContain('is-tint-done');

      for (const state of ['SKIPPED', 'NOT_AVAILABLE', 'PARTLY'] as const) {
        const held = await render(row({ state }), { layout });
        expect(host(held).classList).toContain('is-tint-held');
      }

      const wanted = await render(row(), { layout });
      expect(host(wanted).classList).not.toContain('is-tint-done');
      expect(host(wanted).classList).not.toContain('is-tint-held');
    });
  }

  it('no longer fades a done row’s caption', () => {
    const scss = readFileSync(
      resolve(__dirname, 'basket-row.scss'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    expect(scss).not.toMatch(/opacity:\s*0\.7/);
  });
});

describe('BasketRow: the price line and its popover (velista 0211, specs 5 to 7)', () => {
  async function open(model: BasketRow) {
    const fixture = await render(model);
    host(fixture).querySelector<HTMLButtonElement>('.price-button')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const popover = () =>
    document.querySelector<HTMLElement>('[data-row-prices]');

  it('names the price line whole, as a button that opens a dialog', async () => {
    const fixture = await render(row());
    const button = host(fixture).querySelector('.price-button');

    expect(button?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.getAttribute('aria-label')).toContain(
      'basket.defaultRow.priceLabel'
    );
    expect(button?.getAttribute('aria-label')).toContain(
      'catalog.product.pricesTitle'
    );
  });

  it('lists the chains cheapest first, marks the cheapest, and is a choice', async () => {
    const fixture = await open(row());

    expect(
      host(fixture)
        .querySelector('.price-button')
        ?.getAttribute('aria-expanded')
    ).toBe('true');
    const radios = [
      ...(popover()?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
    ];
    expect(radios.map((radio) => radio.dataset['chain'])).toEqual([
      'chain-merca',
      'chain-jamon',
      'chain-deza',
    ]);
    expect(radios[0].querySelector('.is-cheapest')).not.toBeNull();
    expect(radios[1].querySelector('.is-cheapest')).toBeNull();
    expect(radios[2].querySelector('.no-price')).not.toBeNull();
    expect(popover()?.querySelector('.everyone')).not.toBeNull();
    expect(document.activeElement).toBe(radios[0]);
  });

  it('emits a choice, and a clear on the chosen chain', async () => {
    const chosen = row({
      entries: [
        entry('l-1', 'list-a', { preferredSupermarketId: 'chain-jamon' }),
      ],
    });
    const fixture = await open(chosen);
    const heard = listen(fixture);
    const selected = popover()?.querySelector<HTMLElement>(
      '[data-chain="chain-jamon"]'
    );

    expect(selected?.getAttribute('aria-checked')).toBe('true');
    expect(selected?.querySelector('.is-selected')).not.toBeNull();
    expect(document.activeElement).toBe(selected);
    selected?.click();
    expect(heard).toEqual(['choose:null']);

    host(fixture).querySelector<HTMLButtonElement>('.price-button')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    popover()
      ?.querySelector<HTMLElement>('[data-chain="chain-merca"]')
      ?.click();
    expect(heard).toEqual(['choose:null', 'choose:chain-merca']);
  });

  it('moves between the rows with the arrows, and Escape gives focus back to the price line', async () => {
    const fixture = await open(row());
    const radios = [
      ...(popover()?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
    ];
    const press = (key: string) =>
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true })
      );

    press('ArrowDown');
    expect(document.activeElement).toBe(radios[1]);
    press('End');
    expect(document.activeElement).toBe(radios[2]);
    press('Home');
    expect(document.activeElement).toBe(radios[0]);
    press('Escape');
    fixture.detectChanges();
    expect(document.activeElement).toBe(
      host(fixture).querySelector('.price-button')
    );
  });

  it.each([
    [
      'its price options empty',
      (fixture: ComponentFixture<BasketRowComponent>) =>
        fixture.componentRef.setInput('products', new Map()),
      (fixture: ComponentFixture<BasketRowComponent>) =>
        fixture.componentRef.setInput(
          'products',
          new Map([['p-yogurt', yogurt()]])
        ),
    ],
    [
      'crossed',
      (fixture: ComponentFixture<BasketRowComponent>) =>
        fixture.componentRef.setInput(
          'row',
          row({ state: 'BOUGHT_ELSEWHERE', left: 0 })
        ),
      (fixture: ComponentFixture<BasketRowComponent>) =>
        fixture.componentRef.setInput('row', row()),
    ],
  ] as const)(
    'comes back closed after the row was %s while it was open',
    async (_how, lose, restore) => {
      const fixture = await open(row());
      expect(popover()).not.toBeNull();

      lose(fixture);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(host(fixture).querySelector('.price-button')).toBeNull();

      restore(fixture);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const button = host(fixture).querySelector('.price-button');
      expect(button).not.toBeNull();
      expect(button?.getAttribute('aria-expanded')).toBe('false');
      expect(popover()).toBeNull();
    }
  );

  it('is a plain list with no line under it when any entry may not choose, focused on itself', async () => {
    await open(
      row({
        entries: [
          entry('l-1', 'list-a'),
          entry('l-2', 'list-a', { canChooseSupermarket: false }),
        ],
      })
    );

    expect(popover()?.querySelector('[role="radiogroup"]')).toBeNull();
    expect(popover()?.querySelector('[role="list"]')).not.toBeNull();
    expect(popover()?.querySelector('.everyone')).toBeNull();
    expect(document.activeElement).toBe(popover());
  });

  for (const [kind, words, sentence] of [
    ['unlisted', 'basket.row.notSoldHere', 'basket.defaultRow.notSoldAt'],
    [
      'noPriceHere',
      'basket.row.noPriceHere',
      'basket.defaultRow.noPriceAtShop',
    ],
  ] as const) {
    it(`draws the shop's logo and the words, not the chain's name, for ${kind}, and names it in a sentence`, async () => {
      const fixture = await render(row(), {
        atShop: true,
        priceMark: { kind, chain: 'Mercadona', elsewhere: null },
        shopChain: { logoUrl: null, name: 'Mercadona', store: false },
        echoValues: true,
      });
      const line = host(fixture).querySelector('.price-line');

      const logo = line?.querySelector('lib-chain-logo');
      expect(logo).not.toBeNull();
      expect(line?.querySelector('.price-chain')).toBeNull();
      // The words after the logo, whose own initial stands in for a missing
      // picture; the chain's name is not drawn.
      const said = line?.querySelector('.price-words')?.textContent ?? '';
      expect(said).not.toContain('Mercadona');
      expect(said.replace(logo?.textContent ?? '', '').trim()).toBe(words);
      expect(
        line?.querySelector('.price-button')?.getAttribute('aria-label')
      ).toBe(
        `basket.defaultRow.priceLabel(price=${sentence}(chain=Mercadona)). catalog.product.pricesTitle`
      );
    });

    it(`says the same sentence for ${kind} when the line is plain text, and hides the drawn words`, async () => {
      const fixture = await render(row(), {
        atShop: true,
        priceMark: { kind, chain: 'Mercadona', elsewhere: null },
        shopChain: { logoUrl: null, name: 'Mercadona', store: false },
        echoValues: true,
        product: { ...yogurt(), offer: null, offers: [] },
      });
      const line = host(fixture).querySelector('.price-line');

      expect(line?.querySelector('.price-button')).toBeNull();
      expect(
        line?.querySelector('.price-text')?.getAttribute('aria-hidden')
      ).toBe('true');
      expect(line?.querySelector('.visually-hidden')?.textContent?.trim()).toBe(
        `basket.defaultRow.priceLabel(price=${sentence}(chain=Mercadona))`
      );
    });
  }

  it('shows "No price at" a preferred chain that lists it without a price', async () => {
    const fixture = await render(
      row({
        entries: [
          entry('l-1', 'list-a', { preferredSupermarketId: 'chain-deza' }),
        ],
      })
    );

    expect(host(fixture).querySelector('.price-words')?.textContent).toContain(
      'basket.defaultRow.noPriceAt'
    );
  });

  it('draws the preferred chain with no shop chosen, and the cheapest while a chosen shop has not been read (D4)', async () => {
    const jamon = row({
      entries: [
        entry('l-1', 'list-a', { preferredSupermarketId: 'chain-jamon' }),
      ],
    });
    const chain = (fixture: ComponentFixture<BasketRowComponent>) =>
      host(fixture).querySelector('.price-chain')?.textContent?.trim();

    expect(chain(await render(jamon))).toBe('El Jamon');
    expect(chain(await render(jamon, { shopChosen: true }))).toBe('Mercadona');
  });
});

describe('BasketRow: the supermarket notice (velista 0211, spec 7)', () => {
  it('offers Undo with the value and the lines', async () => {
    const fixture = await render(row(), {
      supermarketNotice: {
        key: 'basket.defaultRow.chosen',
        chain: 'Mercadona',
        lists: 'Weekly',
        undo: { supermarketId: null, lineIds: ['l-1'] },
      },
    });
    const heard = listen(fixture);

    host(fixture).querySelector<HTMLButtonElement>('.notice-undo')?.click();
    expect(heard).toEqual(['undo:null:l-1']);
  });

  it('underlines Undo, as velista underlines an action inside a sentence', () => {
    const scss = readFileSync(
      resolve(__dirname, 'basket-row.scss'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    const undo = /\n\.notice-undo \{([^}]*)/.exec(scss)?.[1] ?? '';

    expect(undo).toMatch(/text-decoration: underline;/);
    expect(undo).toMatch(/text-underline-offset: var\(--app-space-2\);/);
  });

  it('has no Undo after a choice on lines that disagreed, nor on a refusal', async () => {
    for (const key of [
      'basket.defaultRow.chosen',
      'basket.defaultRow.locked',
      'basket.defaultRow.invalid',
    ]) {
      const fixture = await render(row(), {
        supermarketNotice: { key, chain: null, lists: 'Weekly', undo: null },
      });
      expect(
        host(fixture).querySelector('.supermarket-notice')?.textContent
      ).toContain(key);
      expect(host(fixture).querySelector('.notice-undo')).toBeNull();
    }
  });
});

describe('BasketRow: a row with no price until one is weighed (velista 0227)', () => {
  const ham = (): BasketProduct => ({
    ...yogurt(),
    unit: 'KILOGRAM',
  });
  const grams = (amount: number) => ({ amount, unit: 'GRAM' as const });
  const asking = (over: Partial<BasketRowEntry> = {}, unit = 'UNIT') =>
    row({
      unit: unit as BasketRow['unit'],
      entries: [
        entry('l-1', 'list-a', {
          unit: unit as BasketRow['unit'],
          pieceEstimate: null,
          ...over,
        }),
      ],
    });
  const question = (fixture: ComponentFixture<BasketRowComponent>) =>
    host(fixture).querySelector<HTMLButtonElement>('lib-piece-question button');

  it.each(['default', 'compact'] as const)(
    'says "No price" and asks, in the %s layout, never the price of a kilo',
    async (layout) => {
      const fixture = await render(asking(), { layout, product: ham() });
      const heard = listen(fixture);
      fixture.componentInstance.pieceAsked.subscribe(() => heard.push('piece'));

      expect(host(fixture).textContent).toContain(
        layout === 'default'
          ? 'basket.defaultRow.noPriceLine'
          : 'list.row.noPrice'
      );
      expect(host(fixture).textContent).not.toContain('2.95');
      question(fixture)?.click();
      expect(heard).toEqual(['piece']);
    }
  );

  it.each(['default', 'compact'] as const)(
    'draws one at the estimate, marked, and asks nothing, in the %s layout',
    async (layout) => {
      const fixture = await render(asking({ pieceEstimate: grams(100) }), {
        layout,
        product: ham(),
        echoValues: true,
      });

      // 100 g at 2.95 a kilo.
      expect(host(fixture).textContent).toContain(
        'line.estimate.about(price=€0.30)'
      );
      expect(question(fixture)).toBeNull();
    }
  );

  it('asks nobody who may not write the line, and nothing on a finished or bought row', async () => {
    const options = { product: ham() };
    expect(
      question(await render(asking({ canChooseSupermarket: false }), options))
    ).toBeNull();
    expect(
      question(await render(asking(), { ...options, finished: true }))
    ).toBeNull();
    expect(
      question(await render(asking(), { ...options, guest: true }))
    ).toBeNull();
    expect(
      question(await render({ ...asking(), state: 'DONE', left: 0 }, options))
    ).toBeNull();
  });

  /** Two lists that ask for the ham, each with its own answer. */
  const twoLists = (a: Partial<BasketRowEntry>, b: Partial<BasketRowEntry>) => {
    const entries = [
      entry('l-1', 'list-a', { unit: 'UNIT', pieceEstimate: null, ...a }),
      entry('l-2', 'list-b', { unit: 'UNIT', pieceEstimate: null, ...b }),
    ];
    const sum = (of: 'left' | 'bought' | 'asked') =>
      entries.reduce((total, one) => total + one[of], 0);
    return row({
      unit: 'UNIT',
      left: sum('left'),
      bought: sum('bought'),
      asked: sum('asked'),
      entries,
    });
  };

  it('asks nothing for a list that has all of it while the row draws the price of the rest', async () => {
    const fixture = await render(
      twoLists(
        { left: 0, bought: 2, asked: 2, state: 'DONE' },
        { left: 2, asked: 2, pieceEstimate: grams(100) }
      ),
      { layout: 'compact', product: ham(), echoValues: true }
    );

    expect(host(fixture).textContent).toContain(
      'line.estimate.about(price=€0.30)'
    );
    expect(question(fixture)).toBeNull();
  });

  it('draws what one costs on average over lists that say different weights, and asks for the one that says none', async () => {
    const options = {
      layout: 'compact',
      product: ham(),
      echoValues: true,
    } as const;
    // 100 g is 30 cents and 200 g is 59, at 2.95 a kilo.
    const both = await render(
      twoLists(
        { left: 1, asked: 1, pieceEstimate: grams(100) },
        { left: 1, asked: 1, pieceEstimate: grams(200) }
      ),
      options
    );
    expect(host(both).textContent).toContain(
      'line.estimate.about(price=€0.45)'
    );
    expect(question(both)).toBeNull();

    const one = await render(
      twoLists(
        { left: 1, asked: 1, pieceEstimate: grams(100) },
        { left: 1, asked: 1 }
      ),
      options
    );
    expect(host(one).textContent).toContain('list.row.noPrice');
    expect(question(one)).not.toBeNull();
  });

  it('asks nothing for a weight against a volume, and still says "No price"', async () => {
    const fixture = await render(asking({}, 'MILLILITER'), { product: ham() });

    expect(question(fixture)).toBeNull();
    expect(host(fixture).textContent).toContain(
      'basket.defaultRow.noPriceLine'
    );
  });

  it('compares no price of one with a row that has none', async () => {
    const fixture = await render(asking(), {
      layout: 'compact',
      product: ham(),
      priceMark: { kind: 'cheaper', price: 2, currency: 'EUR', chain: 'Dia' },
    });

    expect(host(fixture).textContent).not.toContain('basket.price.cheaperAt');
  });

  it('keeps the price of a kilo in the popover and says the row has none with it, or marks the total', async () => {
    const totals = async (model: BasketRow) => {
      const fixture = await render(model, {
        product: ham(),
        echoValues: true,
      });
      host(fixture).querySelector<HTMLButtonElement>('.price-button')?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return document.querySelector('[data-chain="chain-merca"]')?.textContent;
    };

    const none = await totals(asking());
    expect(none).toContain('€2.95');
    expect(none).toContain('line.unit.noPrice');
    expect(await totals(asking({ pieceEstimate: grams(100) }))).toContain(
      'total=line.estimate.about(price=€0.89)|count=3'
    );
  });
});

/** Velista `0226`, targets 9 to 19. */
describe.each<ListRowLayout>(['default', 'compact'])(
  'BasketRowComponent: the category of a row that shares its name (velista 0226), %s',
  (layout) => {
    const RICE: RowNamesake = {
      rowKey: 'row-rice',
      lineId: null,
      category: 'Rice, pasta and pulses',
      where: "Mum's list · Mum's flat",
      amount: '1',
    };
    const NONE: RowNamesake = {
      rowKey: 'row-none',
      lineId: null,
      category: 'No category',
      where: null,
      amount: '750 g',
    };
    const soup = (over: Partial<BasketRow> = {}) =>
      row({ content: 'Soup', productId: null, categoryId: 'c-dish', ...over });
    const show = (options: Parameters<typeof render>[1] = {}) =>
      render(soup(), {
        layout,
        category: 'Prepared meals and pizzas',
        namesakes: [RICE, NONE],
        ...options,
      });
    const button = (fixture: ComponentFixture<BasketRowComponent>) =>
      host(fixture).querySelector<HTMLButtonElement>('.category');
    const popover = () =>
      document.querySelector<HTMLElement>('[data-row-namesakes]');

    async function opened() {
      const fixture = await show();
      document.body.append(host(fixture));
      button(fixture)?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      return fixture;
    }

    it('says nothing without a namesake', async () => {
      const fixture = await show({ namesakes: [] });
      expect(button(fixture)).toBeNull();
      expect(host(fixture).textContent).not.toContain('Prepared meals');
      expect(
        host(fixture).querySelector('[aria-label*="Prepared meals"]')
      ).toBeNull();
    });

    it('draws the category and the warning mark as one button, beside no other', async () => {
      const fixture = await show({ echoValues: true });
      const category = button(fixture);
      expect(category?.querySelector('.category-name')?.textContent).toBe(
        'Prepared meals and pizzas'
      );
      expect(category?.querySelector('lib-warning-icon')).not.toBeNull();
      expect(category?.getAttribute('aria-haspopup')).toBe('dialog');
      expect(category?.getAttribute('aria-expanded')).toBe('false');
      expect(category?.getAttribute('aria-label')).toBe(
        'basket.category.label(category=Prepared meals and pizzas|name=Soup)'
      );
      expect(category?.parentElement?.closest('button')).toBeNull();
      if (layout === 'default') {
        expect(category?.parentElement?.classList).toContain('price-line');
      } else {
        expect(category?.previousElementSibling?.classList).toContain('body');
      }
    });

    it('draws the mark alone for a category nobody can name', async () => {
      const fixture = await show({ category: null, echoValues: true });
      const category = button(fixture);
      expect(category?.querySelector('.category-name')).toBeNull();
      expect(category?.querySelector('lib-warning-icon')).not.toBeNull();
      expect(category?.getAttribute('aria-label')).toBe(
        'basket.category.labelUnnamed(name=Soup)'
      );
    });

    it('says the category in the row’s label', async () => {
      const fixture = await show();
      const labelled = host(fixture).querySelector(
        layout === 'default' ? '.block' : '.body'
      );
      expect(labelled?.getAttribute('aria-label')).toContain(
        'Prepared meals and pizzas'
      );
    });

    it('opens a dialog held against the button that lists the others', async () => {
      const fixture = await opened();
      expect(button(fixture)?.getAttribute('aria-expanded')).toBe('true');

      const popup = fixture.debugElement.query(By.directive(AnchoredPopover))
        .componentInstance as AnchoredPopover;
      expect(popup.origin()).toBe(button(fixture));
      expect(popup.pointer()).toBe(true);
      expect(popup.side()).toBe('below');
      expect(popup.pointAt()?.tagName).toBe('LIB-WARNING-ICON');

      const dialog = popover()?.closest('[role="dialog"]');
      const title = document.getElementById(
        dialog?.getAttribute('aria-labelledby') ?? ''
      );
      expect(title?.tagName).toBe('H2');
      expect(title?.textContent).toBe('basket.category.also');
      const rows = [...(popover()?.querySelectorAll('button') ?? [])];
      expect(
        rows.map((each) =>
          ['.category', '.where', '.amount'].map(
            (part) => each.querySelector(part)?.textContent ?? null
          )
        )
      ).toEqual([
        ['Rice, pasta and pulses', "Mum's list · Mum's flat", '1'],
        ['No category', null, '750 g'],
      ]);
      expect(document.activeElement).toBe(rows[0]);
    });

    it('asks for the row that was pressed, and closes', async () => {
      const fixture = await opened();
      const asked: string[] = [];
      fixture.componentInstance.goTo.subscribe((each) =>
        asked.push(each.rowKey)
      );
      popover()?.querySelectorAll('button')[1].click();
      fixture.detectChanges();
      expect(asked).toEqual(['row-none']);
      expect(popover()).toBeNull();
    });

    it.each(['Escape', 'the button', 'outside'])(
      'closes by %s, and gives the focus back',
      async (way) => {
        const fixture = await opened();
        if (way === 'Escape') {
          popover()
            ?.querySelector('button')
            ?.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
            );
        } else if (way === 'the button') {
          button(fixture)?.focus();
          button(fixture)?.click();
        } else {
          document.body.click();
        }
        fixture.detectChanges();
        expect(popover()).toBeNull();
        expect(document.activeElement).toBe(button(fixture));
      }
    );

    it('never opens from the row', async () => {
      const fixture = await show();
      host(fixture).querySelector<HTMLElement>('.name')?.click();
      fixture.detectChanges();
      expect(popover()).toBeNull();
    });
  }
);

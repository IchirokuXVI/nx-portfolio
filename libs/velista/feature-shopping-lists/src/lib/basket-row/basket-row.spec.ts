import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  type BasketListRef,
  type BasketParticipant,
  type BasketProduct,
  type BasketRow,
  type BasketRowEntry,
} from '@portfolio/velista/models';
import {
  exactAmount,
  provideVelistaTesting,
} from '@portfolio/velista/platform';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { BasketRow as BasketRowComponent } from './basket-row';

/**
 * The row's status control (plan 0052, section 6).
 *
 * What this is really asserting is that the control **says what pressing it does**,
 * differently for each of the four states, and that the row's own button is still the
 * control it always was with the composed label it always had. A row that grew a
 * second button and lost the first would pass a test that only counted glyphs.
 *
 * Assertions are on `aria-label` keys rather than on rendered English, because the
 * testing translator echoes keys: the question is which sentence was chosen and what
 * it was given, never how it reads after a copy edit.
 */

function line(overrides: Partial<BasketRow> = {}): BasketRow {
  return {
    rowKey: 'zl-1',
    content: 'Milk',
    left: 3,
    bought: 0,
    asked: 3,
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
    entries: [entry(null)],
    ...overrides,
  };
}

function entry(
  listId: string | null,
  over: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  return {
    lineId: `zl-${listId ?? 'none'}`,
    listId,
    left: 3,
    bought: 0,
    asked: 3,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    ...over,
  };
}

function ref(listId: string, name: string): BasketListRef {
  return { listId, name, zoneId: 'z', zoneName: 'Home' };
}

/**
 * The two finished states, which is the pair the glyph is really about: a row
 * somebody bought out and one the shop had none of are both done, and no pair of
 * numbers can tell them apart.
 */
const bought = () =>
  line({ left: 0, bought: 3, state: 'DONE', touchedBy: 'p-1' });
const unavailable = () => line({ state: 'NOT_AVAILABLE', touchedBy: 'p-1' });

async function render(
  row: BasketRow,
  options: {
    entry?: BasketRowEntry | null;
    people?: ReadonlyMap<string, BasketParticipant>;
    lists?: ReadonlyMap<string, BasketListRef>;
    busy?: boolean;
    notice?: { key: string; count: number } | null;
    /** Whether the **trip** is over, which is not the same as a finished line. */
    finished?: boolean;
    /** What the basket is being searched for, already folded (velista `0074`). */
    highlight?: string;
    /** The products the row may resolve, by id (velista `0164`). */
    products?: ReadonlyMap<string, BasketProduct>;
  } = {}
) {
  TestBed.resetTestingModule();

  await TestBed.configureTestingModule({
    imports: [BasketRowComponent, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(BasketRowComponent);
  fixture.componentRef.setInput('row', row);
  fixture.componentRef.setInput('layout', 'compact');
  fixture.componentRef.setInput('entry', options.entry ?? null);
  fixture.componentRef.setInput(
    'people',
    options.people ?? new Map<string, BasketParticipant>()
  );
  fixture.componentRef.setInput('products', options.products ?? new Map());
  fixture.componentRef.setInput('lists', options.lists ?? new Map());
  fixture.componentRef.setInput('busy', options.busy ?? false);
  fixture.componentRef.setInput('notice', options.notice ?? null);
  fixture.componentRef.setInput('finished', options.finished ?? false);
  fixture.componentRef.setInput('highlight', options.highlight ?? '');
  fixture.detectChanges();

  return fixture;
}

/** One participant, enough to be named. */
function person(id: string, displayName: string): BasketParticipant {
  return {
    id,
    kind: 'GUEST',
    displayName,
    username: null,
    guestNumber: 1,
    userId: null,
    joinedAt: null,
    lastSeenAt: null,
    shareLinkId: 'link-1',
  };
}

const status = (fixture: Awaited<ReturnType<typeof render>>) =>
  (fixture.nativeElement as HTMLElement).querySelector('.status');

const body = (fixture: Awaited<ReturnType<typeof render>>) =>
  (fixture.nativeElement as HTMLElement).querySelector('.body');

const amount = (fixture: Awaited<ReturnType<typeof render>>) =>
  (fixture.nativeElement as HTMLElement).querySelector(
    '.amount'
  ) as HTMLButtonElement | null;

const text = (fixture: Awaited<ReturnType<typeof render>>, selector: string) =>
  (fixture.nativeElement as HTMLElement).querySelector(selector)?.textContent ??
  '';

describe('BasketRowComponent: the status control', () => {
  it('offers to get the whole thing on a line nobody has touched', async () => {
    const fixture = await render(line());

    const control = status(fixture);
    expect(control?.tagName).toBe('BUTTON');
    expect(control?.getAttribute('aria-label')).toContain('basket.status.got');
  });

  it('offers the rest on a line somebody got some of', async () => {
    // A different sentence, because a person who has already got two of three is not
    // being asked the same question as somebody starting the line.
    const fixture = await render(
      line({ left: 2, bought: 1, asked: 3, state: 'PARTLY' })
    );

    expect(status(fixture)?.getAttribute('aria-label')).toContain(
      'basket.status.rest'
    );
  });

  it('offers to undo a purchase on a finished line', async () => {
    const fixture = await render(bought());

    expect(status(fixture)?.getAttribute('aria-label')).toContain(
      'basket.status.undoGot'
    );
  });

  it('does not call a shop that had none a purchase', async () => {
    // The reason the fourth state exists at all. `NOT_AVAILABLE` closes the
    // outstanding amount exactly as a purchase does, so these two lines have
    // identical numbers, and a tick on this one would claim a purchase that never
    // happened.
    const fixture = await render(unavailable());

    expect(status(fixture)?.getAttribute('aria-label')).toContain(
      'basket.status.undoNone'
    );
  });

  it('draws a different shape for each of the four states', async () => {
    // Never colour alone (`0044`, section 7). The shape is what survives a bright
    // aisle and a reader who does not distinguish the hues.
    const glyphs = await Promise.all(
      [
        line(),
        line({ left: 2, bought: 1, asked: 3, state: 'PARTLY' }),
        bought(),
        unavailable(),
      ].map(async (row) => {
        const fixture = await render(row);
        return status(fixture)?.firstElementChild?.tagName ?? '';
      })
    );

    expect(new Set(glyphs).size).toBe(4);
    expect(glyphs).not.toContain('');
  });
});

describe('BasketRowComponent: what a tap does', () => {
  it('asks for the whole outstanding amount, and never opens the sheet', async () => {
    // One tap is the whole point: settling everything used to cost a tap, a sheet, a
    // tap and a dismissal.
    const fixture = await render(line());
    const settled: unknown[] = [];
    const opened: unknown[] = [];
    fixture.componentInstance.settle.subscribe(() => settled.push(1));
    fixture.componentInstance.open.subscribe(() => opened.push(1));

    (status(fixture) as HTMLButtonElement).click();

    expect(settled).toHaveLength(1);
    expect(opened).toHaveLength(0);
  });

  it('reopens a finished line rather than settling it again', async () => {
    // Bought by the reader: a row somebody else bought opens the sheet instead
    // (velista `0151`).
    const fixture = await render(bought());
    fixture.componentRef.setInput('meId', 'p-1');
    fixture.detectChanges();
    const reopened: unknown[] = [];
    const settled: unknown[] = [];
    fixture.componentInstance.revert.subscribe(() => reopened.push(1));
    fixture.componentInstance.settle.subscribe(() => settled.push(1));

    (status(fixture) as HTMLButtonElement).click();

    expect(reopened).toHaveLength(1);
    expect(settled).toHaveLength(0);
  });
});

/**
 * A finished row is a control again, always (velista `0090`).
 *
 * `BASKET_REOPEN_AVAILABLE` gated a reopen route backend `0136` replaced with a
 * revert that is always available, so the constant went with it: there is no build
 * where a finished row's glyph would 404.
 */
describe('BasketRowComponent: a finished row', () => {
  it('offers the act rather than stating what the row is', async () => {
    const fixture = await render(bought());

    const control = status(fixture);
    expect(control?.tagName).toBe('BUTTON');
    expect(control?.getAttribute('aria-label')).toContain(
      'basket.status.undoGot'
    );
  });

  it('still lets an unfinished row be settled in one tap', async () => {
    const fixture = await render(line());

    expect(status(fixture)?.tagName).toBe('BUTTON');
  });

  /**
   * A row whose lines all left the coverage (velista `0093`, section 4).
   *
   * Every control is gone, which is the whole of it: no status glyph, no amount,
   * no body button and so no sheet. What is left is words, because the reason
   * the row is on screen at all is that somebody has to be told.
   */
  it('offers nothing at all on a REMOVED row, and still says what it is', async () => {
    const fixture = await render(line({ state: 'REMOVED', entries: [] }));
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.status')).toBeNull();
    expect(host.querySelector('.amount')).toBeNull();
    // Nothing focusable at all, which is what "skipped by Tab" means for a row
    // whose only elements are spans: a query for every natively focusable tag
    // finds none, so there is no stop here to pass over.
    expect(host.querySelectorAll('button, a, input, [tabindex]')).toHaveLength(
      0
    );
    expect(host.textContent).toContain('Milk');
    expect(host.textContent).toContain('basket.line.removed');
  });
});

/**
 * What this viewer has not seen about a row (velista `0093`, section 3).
 *
 * Two of the three marks draw a tag. `REMOVED` is a whole second shape of row
 * and is asserted above, beside the other states.
 *
 * The tag is inside the row's **one** accessible name rather than a second
 * focus stop, and nothing about the row moves: a marked row is drawn exactly
 * where the server's order put it, because a list that rearranges under a thumb
 * is what velista `0053` section 7 refused.
 */
describe('BasketRowComponent: the change mark', () => {
  it('tags a row somebody added, and says so in the row’s own name', async () => {
    const fixture = await render(line({ mark: 'ADDED' }));

    expect(text(fixture, '.mark')).toContain('basket.mark.added');
    expect(body(fixture)?.getAttribute('aria-label')).toContain(
      'basket.mark.addedLabel'
    );
  });

  it('tags a row somebody changed, with its own word', async () => {
    const fixture = await render(line({ mark: 'CHANGED' }));

    expect(text(fixture, '.mark')).toContain('basket.mark.changed');
    expect(body(fixture)?.getAttribute('aria-label')).toContain(
      'basket.mark.changedLabel'
    );
  });

  it('draws no tag on a row with no mark', async () => {
    const fixture = await render(line());

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.mark')
    ).toBeNull();
  });

  it('keeps the tag out of the accessible tree, because the row already says it', async () => {
    // Said once. The tag is four letters at the end of the name line, and a
    // second announcement of it is a row read twice.
    const fixture = await render(line({ mark: 'ADDED' }));
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.mark')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
  });

  it('adds no control, so a marked row is the row it was', async () => {
    const marked = await render(line({ mark: 'CHANGED' }));
    const plain = await render(line());
    const count = (fixture: Awaited<ReturnType<typeof render>>) =>
      (fixture.nativeElement as HTMLElement).querySelectorAll('button').length;

    expect(count(marked)).toBe(count(plain));
  });

  it('puts the tag inside the name, so the row keeps its height', async () => {
    // Inside `.content` and not a sibling of it: a tag on a line of its own
    // would make a marked row taller than the rows around it, and the list
    // would jump as marks arrive and go.
    const fixture = await render(line({ mark: 'ADDED' }));
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.content .mark')).not.toBeNull();
  });
});

/**
 * A row on a trip that is over (velista `0057`, section 6).
 *
 * The row still **says** everything it said: the words, the product, who settled it,
 * which household it came from. What goes is everything that would change it, absent
 * rather than disabled, because every one of those writes is refused by the server on
 * a finished basket and a drawn control is an invitation that cannot be honoured.
 */
describe('BasketRowComponent: the trip is finished', () => {
  it('draws no settle control, even on a line nobody settled', async () => {
    // The case a line-level check would miss entirely: this line has everything
    // outstanding, so `canReopen` and the line's own state both say "offer the
    // control", and the basket says no.
    const fixture = await render(line(), { finished: true });

    const control = status(fixture);
    expect(control?.tagName).toBe('SPAN');
    expect(control?.getAttribute('aria-label')).toContain(
      'basket.status.isWanted'
    );
  });

  it('says what a partly settled line is rather than offering the rest', async () => {
    const fixture = await render(
      line({ left: 2, bought: 1, asked: 3, state: 'PARTLY' }),
      { finished: true }
    );

    expect(status(fixture)?.getAttribute('aria-label')).toContain(
      'basket.status.isPartly'
    );
  });

  it('offers no undo on a line somebody did settle', async () => {
    const fixture = await render(bought(), { finished: true });

    const control = status(fixture);
    expect(control?.tagName).toBe('SPAN');
    expect(control?.getAttribute('aria-label')).toContain(
      'basket.status.isGot'
    );
  });

  it('still opens the sheet, which is where the history is', async () => {
    // A finished basket is the receipt for a trip somebody took, and the most likely
    // reason to open one is to see what was bought.
    const fixture = await render(bought(), { finished: true });

    expect(body(fixture)?.tagName).toBe('BUTTON');
  });
});

describe('BasketRowComponent: the row itself', () => {
  it('still opens the sheet, and still carries the whole line in its name', async () => {
    // `0044`'s composed label is not a casualty of the split: the quantity and the
    // attribution are separate lines visually, and a reader moving by button would
    // otherwise hear only the content.
    const fixture = await render(line({ left: 3, asked: 3 }));
    const opened: unknown[] = [];
    fixture.componentInstance.open.subscribe(() => opened.push(1));

    const control = body(fixture) as HTMLButtonElement;
    control.click();

    expect(opened).toHaveLength(1);
    const label = control.getAttribute('aria-label') ?? '';
    expect(label).toContain('Milk');
    expect(label).toContain('basket.line.wanted');
  });

  /**
   * Plan 0053, section 5: a line somebody typed in an aisle.
   *
   * It is an ordinary row with two things absent and one added, and none of the
   * three needs a flag: the data decides, which is the same rule the "from" caption
   * has followed since `0044` section 4.1.
   */
  describe('a line added in the shop', () => {
    /**
     * "Who put this here" needs a line's own author, and a row is a group of
     * lines: backend `0136` leaves `createdBy` on the line rather than on the
     * row. Velista `0092` brings the question back with the composer.
     */
    it('names who last touched it, which is the question a row can answer', async () => {
      const fixture = await render(
        line({ bought: 1, state: 'PARTLY', touchedBy: 'p-1' }),
        { people: new Map([['p-1', person('p-1', 'Dani')]]) }
      );

      expect(
        (fixture.nativeElement as HTMLElement).textContent ?? ''
      ).toContain('basket.touched.gotSome');
    });

    it('shows no list name, for a reader who would otherwise see one', async () => {
      // An entry on a list this reader was not served: they know how much and
      // never where. Nothing in the row says so; the caption simply has nothing
      // to draw, which is the whole design.
      const fixture = await render(line({ entries: [entry(null)] }), {
        people: new Map([['p-1', person('p-1', 'Dani')]]),
        lists: new Map([['list-weekly', ref('list-weekly', 'Weekly shop')]]),
      });

      const html = fixture.nativeElement as HTMLElement;
      expect(html.querySelector('.from')).toBeNull();
      expect(html.textContent ?? '').not.toContain('Weekly shop');
    });
  });

  it('is a container rather than a control, so it may hold its buttons', async () => {
    // A button cannot contain a button, which is what splits the row in the first
    // place. The row keeping its own `button` role would be an invalid tree that
    // renders anyway and announces wrongly. Three of its own: the status, the body
    // and the amount cell (velista 0190).
    const fixture = await render(line());

    const row = (fixture.nativeElement as HTMLElement).querySelector('.row');
    expect(row?.tagName).toBe('DIV');
    expect(row?.querySelector('button.status')).not.toBeNull();
    expect(row?.querySelector('button.body')).not.toBeNull();
    expect(row?.querySelectorAll('button')).toHaveLength(3);
  });
});

/**
 * The amount cell (velista `0190`): one plain cell of one size, the short form of
 * what is still to get, and a button that opens the same sheet as the words. It
 * changes nothing itself; the amount is changed in the sheet.
 */
describe('BasketRowComponent: the amount cell', () => {
  const figure = (fixture: Awaited<ReturnType<typeof render>>) =>
    amount(fixture)?.querySelector('lib-amount-figure');

  it('is a button after the body that opens the sheet, as the words do', async () => {
    const fixture = await render(line({ left: 5, asked: 5 }));
    const opened: unknown[] = [];
    fixture.componentInstance.open.subscribe(() => opened.push(1));

    const cell = amount(fixture);
    expect(cell?.tagName).toBe('BUTTON');
    expect(cell?.getAttribute('type')).toBe('button');
    // In the tab order after the body, where the reel was (decision D).
    const buttons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    );
    expect(buttons.indexOf(cell as HTMLButtonElement)).toBe(
      buttons.indexOf(body(fixture) as HTMLButtonElement) + 1
    );
    cell?.click();
    (body(fixture) as HTMLButtonElement).click();

    expect(opened).toHaveLength(2);
  });

  it('draws the short form of what is still to get on a wanted row', async () => {
    const fixture = await render(line({ left: 5, asked: 5 }));

    expect(figure(fixture)?.querySelector('.number')?.textContent).toBe('5');
    expect(figure(fixture)?.querySelector('.visually-hidden')).toBeNull();
  });

  it('draws what is still to get on a partly settled row, in grams', async () => {
    const fixture = await render(
      line({
        unit: 'GRAM',
        left: 1275,
        bought: 250,
        asked: 1525,
        state: 'PARTLY',
        entries: [entry(null, { left: 1275, bought: 250, asked: 1525 })],
      })
    );

    // The short form, "1.28" over "kg" (velista 0188).
    expect(figure(fixture)?.querySelector('.number')?.textContent).toBe('1.28');
    expect(figure(fixture)?.querySelector('.symbol')?.textContent).toBe('kg');
  });

  it('draws what was asked on a bought and on a closed row (decision B)', async () => {
    const done = await render(
      line({ left: 0, bought: 6, asked: 6, state: 'DONE', touchedBy: 'p-1' })
    );
    const none = await render(
      line({ left: 0, asked: 4, state: 'NOT_AVAILABLE', touchedBy: 'p-1' })
    );

    expect(figure(done)?.querySelector('.number')?.textContent).toBe('6');
    expect(figure(none)?.querySelector('.number')?.textContent).toBe('4');
  });

  it("draws the entry's numbers under a list heading", async () => {
    const mine = entry('l1', { left: 0, bought: 2, asked: 2, state: 'DONE' });
    const fixture = await render(
      line({ left: 3, asked: 5, bought: 2, state: 'PARTLY', entries: [mine] }),
      { entry: mine, lists: new Map([['l1', ref('l1', 'Weekly shop')]]) }
    );

    expect(figure(fixture)?.querySelector('.number')?.textContent).toBe('2');
  });

  it('is named by the label key, with the amount in the exact form', async () => {
    // Drawn at one amount first, so the spy sees the name composed for the next.
    const fixture = await render(
      line({ unit: 'GRAM', left: 1000, asked: 1275 })
    );
    const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');
    fixture.componentRef.setInput(
      'row',
      line({ unit: 'GRAM', left: 1275, asked: 1275 })
    );
    fixture.detectChanges();

    expect(amount(fixture)?.getAttribute('aria-label')).toBe(
      'basket.amount.label'
    );
    expect(t).toHaveBeenCalledWith('basket.amount.label', undefined, 'en', {
      list: '',
      name: 'Milk',
      amount: exactAmount(1275, 'GRAM', 'en').spoken,
    });
  });

  it('leads with the list under a list heading', async () => {
    const mine = entry('l1');
    const fixture = await render(line({ entries: [mine] }), {
      entry: mine,
      lists: new Map([['l1', ref('l1', 'Weekly shop')]]),
    });

    expect(amount(fixture)?.getAttribute('aria-label')).toBe(
      'basket.amount.listLabel'
    );
  });

  it('carries the took mark of an add', async () => {
    const fixture = await render(line());
    fixture.componentRef.setInput('took', true);
    fixture.detectChanges();

    expect(amount(fixture)?.classList.contains('took')).toBe(true);
  });

  it('is drawn on a finished trip, where it still opens the sheet', async () => {
    const fixture = await render(
      line({ left: 2, bought: 1, asked: 3, state: 'PARTLY' }),
      { finished: true }
    );

    expect(amount(fixture)).not.toBeNull();
    expect(figure(fixture)?.querySelector('.number')?.textContent).toBe('2');
  });

  it('draws no stepper and no caption under the amount anywhere', async () => {
    const fixture = await render(
      line({ left: 4, bought: 2, asked: 6, state: 'PARTLY' })
    );
    const html = fixture.nativeElement as HTMLElement;

    expect(html.querySelector('lib-quantity-stepper')).toBeNull();
    expect(html.querySelector('.progress')).toBeNull();
    expect(html.querySelector('.preview')).toBeNull();
  });

  it("keeps the progress caption in the body's name on a partly settled row", async () => {
    const fixture = await render(
      line({ left: 4, bought: 2, asked: 6, state: 'PARTLY' })
    );

    expect(body(fixture)?.getAttribute('aria-label')).toContain(
      'basket.row.boughtOf'
    );
  });

  it('sits at the top of the row beside the name line (velista 0190, section 1)', () => {
    const styles = readFileSync(resolve(__dirname, 'basket-row.scss'), 'utf8');
    const rule = /\n\.amount \{([^}]*)\}/.exec(styles)?.[1] ?? '';
    expect(rule).toContain('align-self: flex-start;');
    const row = /\n\.row \{([^}]*)\}/.exec(styles)?.[1] ?? '';
    expect(row).toContain('align-items: flex-start;');
  });

  it('is one cell of 59 by 48 on every row, whatever its unit', async () => {
    // jsdom resolves no layout and no custom property, so the rule is read as
    // written, and the two tokens it names as the stylesheet defines them.
    const styles = readFileSync(resolve(__dirname, 'basket-row.scss'), 'utf8');
    const rule = /\n\.amount \{([^}]*)\}/.exec(styles)?.[1] ?? '';
    expect(rule).toContain('inline-size: var(--app-stepper-cell-row);');
    expect(rule).toContain('block-size: var(--app-stepper-button);');
    expect(rule).toContain('flex: none;');
    const tokens = readFileSync(
      resolve(__dirname, '../../../../ui/src/lib/styles/_semantic.scss'),
      'utf8'
    );
    expect(tokens).toContain('--app-stepper-cell-row: 59px;');
    expect(tokens).toContain('--app-stepper-button: var(--app-space-10);');
    expect(tokens).toContain('--app-space-10: 48px;');

    // A row in millilitres draws the same element with no size of its own.
    const fixture = await render(
      line({ unit: 'MILLILITER', left: 1500, asked: 1500 })
    );
    expect(amount(fixture)?.getAttribute('style')).toBeNull();
    expect(figure(fixture)?.querySelector('.symbol')?.textContent).toBe('l');
  });
});

describe('BasketRowComponent: what somebody else did', () => {
  it('says the number as it now stands, in one sentence', async () => {
    // Section 4.1. The store refetched before it answered, so by the time this is
    // drawn the count beside it is the true one, which is the only thing that makes
    // the sentence worth saying.
    const fixture = await render(line({ left: 3, asked: 3 }), {
      notice: { key: 'basket.error.staleLine', count: 3 },
    });

    expect(text(fixture, '.line-notice')).toContain('basket.error.staleLine');
  });

  it('draws nothing at all when there is nothing to report', async () => {
    const fixture = await render(line({ left: 3, asked: 3 }));

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.line-notice')
    ).toBeNull();
  });
});

/**
 * The searched fragment, painted on the row (velista `0074`, section 4.5).
 *
 * Two things have to hold and the second is the easy one to break. The mark has to
 * land on the letters that matched, accents and all, and **the words have to still
 * read as the words**: splitting a string across three nodes is exactly how a space
 * gets into the middle of a name.
 */
describe('the searched fragment', () => {
  const content = (fixture: Awaited<ReturnType<typeof render>>) =>
    (fixture.nativeElement as HTMLElement).querySelector('.content');

  it('marks the first match and leaves the words unchanged', async () => {
    const fixture = await render(line({ content: 'Skimmed milk' }), {
      highlight: 'mil',
    });

    const mark = content(fixture)?.querySelector('mark');
    expect(mark?.textContent).toBe('mil');
    // No space anywhere it was split. Angular collapses whitespace around an
    // interpolation into a real one, so a line break between the pieces would put
    // a space inside the word.
    expect(content(fixture)?.textContent?.trim()).toBe('Skimmed milk');
  });

  it('marks the accented letters the query found without them', async () => {
    const fixture = await render(line({ content: 'Zumo de plátano' }), {
      highlight: 'platano',
    });

    expect(content(fixture)?.querySelector('mark')?.textContent).toBe(
      'plátano'
    );
  });

  it('marks nothing when nothing is being searched for', async () => {
    const fixture = await render(line({ content: 'Skimmed milk' }));

    expect(content(fixture)?.querySelector('mark')).toBeNull();
    expect(content(fixture)?.textContent?.trim()).toBe('Skimmed milk');
  });

  it('marks nothing when the line matched on its product rather than its words', async () => {
    // The page searched a brand, the line was kept, and there is nothing in its own
    // words to point at. The caption is matched but never marked: it is 12px muted
    // text and a mark on it competes with the name beside it.
    const fixture = await render(line({ content: 'Milk' }), {
      highlight: 'hacendado',
    });

    expect(content(fixture)?.querySelector('mark')).toBeNull();
  });

  it("leaves the row's accessible name alone, because the mark is presentational", async () => {
    const fixture = await render(line({ content: 'Skimmed milk' }), {
      highlight: 'mil',
    });

    expect(body(fixture)?.getAttribute('aria-label')).toContain('Skimmed milk');
  });
});

/**
 * Three ways for a row to be finished with, and they have to be three (velista
 * `0092`, section 4).
 *
 * "I got it", "they had none" and "not today" are different facts, and the
 * acceptance criterion is that a shopper cannot mistake one for another in either
 * theme, in greyscale. So what is asserted here is the **shape**: which glyph,
 * and what the words under the name say. Colour is
 * asserted nowhere, deliberately, because it is never the carrier.
 */
describe('BasketRowComponent: skipped, unavailable and bought to zero', () => {
  const skipped = () => line({ state: 'SKIPPED' });

  it('draws a clock on a skipped row', async () => {
    const fixture = await render(skipped());
    const html = fixture.nativeElement as HTMLElement;

    expect(html.querySelector('lib-clock-icon')).not.toBeNull();
  });

  it('says it is skipped for now, in words under the name', async () => {
    const fixture = await render(skipped());
    expect(text(fixture, '.skipped')).toContain('basket.skip.caption');
  });

  it('never strikes the name through', async () => {
    // velista `0043`: a skipped row is still on a household's list and still a
    // thing to buy tomorrow.
    const fixture = await render(skipped());
    const html = fixture.nativeElement as HTMLElement;

    expect(html.querySelector('.content s')).toBeNull();
    expect(html.querySelector('.content del')).toBeNull();
    // `is-done` is what mutes a finished row's words, and a skipped one is not
    // finished: it counts as pending and its name keeps its ordinary weight.
    expect(html.querySelector('.row')?.classList.contains('is-done')).toBe(
      false
    );
  });

  it('names a skipped row by what it is, and offers to buy it', async () => {
    const fixture = await render(skipped());

    // What the glyph promises is the same act a wanted row's promises: a person
    // who skipped the bread and then found it presses this, and the server ends
    // the skip with the purchase.
    expect(status(fixture)?.getAttribute('aria-label')).toContain(
      'basket.status.got'
    );
    // And what the row **is** reaches a reader who hears it rather than sees it.
    expect(body(fixture)?.getAttribute('aria-label')).toContain(
      'basket.skip.state'
    );
  });

  it('draws three different glyphs for the three ways of being finished with', async () => {
    const one = (fixture: Awaited<ReturnType<typeof render>>) => {
      const html = fixture.nativeElement as HTMLElement;
      return html.querySelector('.status-glyph')?.tagName.toLowerCase() ?? '';
    };

    expect(one(await render(bought()))).toBe('lib-check-filled-icon');
    expect(one(await render(unavailable()))).toBe('lib-slash-circle-icon');
    expect(one(await render(skipped()))).toBe('lib-clock-icon');
  });
});

/**
 * After the window (velista `0092`, section 3.3).
 *
 * The row arrives `WANTED` with a note, which is the server saying twelve hours
 * have passed. **This side never counts hours**, so what is asserted is that the
 * row reads the note and the date it came with, and nothing more.
 */
describe('BasketRowComponent: a row skipped earlier', () => {
  const earlier = (noteAt: Date | null) =>
    line({ state: 'WANTED', note: 'SKIPPED_EARLIER', noteAt });

  it('is an ordinary row again, with its amount', async () => {
    const fixture = await render(earlier(new Date('2026-09-01T09:00:00.000Z')));
    const html = fixture.nativeElement as HTMLElement;

    expect(html.querySelector('.amount')).not.toBeNull();
    expect(html.querySelector('lib-circle-icon')).not.toBeNull();
  });

  it('draws the dated sentence when the server sent a date', async () => {
    const fixture = await render(earlier(new Date('2026-09-01T09:00:00.000Z')));

    // Which sentence, and not how it reads: the testing translator echoes a key
    // without its values, so the date itself is asserted where it is composed,
    // in `basket-labels.spec.ts`.
    expect(text(fixture, '.skipped')).toContain('basket.skip.earlierOn');
  });

  it('says it plainly when the server sent no date', async () => {
    // A guard rather than a case anybody meets, and it draws the undated
    // sentence rather than a sentence with a hole in it.
    const fixture = await render(earlier(null));

    const said = text(fixture, '.skipped');
    expect(said).toContain('basket.skip.earlier');
    expect(said).not.toContain('basket.skip.earlierOn');
  });

  it('says nothing about a skip on a row that carries no note', async () => {
    const fixture = await render(line());
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.skipped')
    ).toBeNull();
  });
});

/**
 * "Bought here 2 of the last 6 times" (velista `0104`).
 *
 * The row draws what the pipeline hands it and decides nothing: the threshold and
 * the filter are the pipeline's, and their specs are in `compose-basket-view`.
 */
describe('BasketRow: how often it was bought here', () => {
  async function withUsual(usual: { bought: number; of: number } | null) {
    const fixture = await render(line());
    fixture.componentRef.setInput('usual', usual);
    fixture.detectChanges();
    return fixture;
  }

  it('draws the message it is handed, and says it with the row', async () => {
    const fixture = await withUsual({ bought: 2, of: 6 });

    expect(text(fixture, '.usual')).toBe('basket.view.usual.here');
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.body')
        ?.getAttribute('aria-label')
    ).toContain('basket.view.usual.here');
  });

  it('draws nothing when it is handed nothing', async () => {
    const fixture = await withUsual(null);

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.usual')
    ).toBeNull();
  });

  /**
   * The copy itself, through a real i18next, because the testing translator echoes
   * keys: pluralised on the purchases counted, in both languages, with the
   * server's two numbers and never the street.
   */
  it.each([
    ['en', 6, 2, 'Bought here 2 of the last 6 times'],
    ['en', 1, 1, 'Bought here the one time it was bought'],
    ['es', 6, 2, 'Comprado aquí 2 de las últimas 6 veces'],
    ['es', 1, 1, 'Comprado aquí la única vez que se compró'],
  ])(
    'reads in %s for %i counted and %i here',
    async (lng, of, bought, said) => {
      const { readFileSync } = await import('fs');
      const { resolve } = await import('path');
      const i18next = (await import('i18next')).default;
      const file = resolve(__dirname, `../../../../ui/assets/i18n/${lng}.json`);
      const instance = i18next.createInstance();
      await instance.init({
        lng,
        resources: {
          [lng]: { translation: JSON.parse(readFileSync(file, 'utf8')) },
        },
      });

      expect(instance.t('basket.view.usual.here', { count: of, bought })).toBe(
        said
      );
    }
  );
});

/**
 * Velista `0142`: a row somebody bought outside this shopping list.
 *
 * Crossed out like a `REMOVED` row, with where it was bought under the name. No
 * circle and no amount, because nothing on it buys or takes back, and it still
 * opens its sheet. A row that outside buys only lowered is an ordinary row.
 */
describe('BasketRow: bought outside this shopping list (velista 0142)', () => {
  const boughtElsewhere = (over: Partial<BasketRow> = {}) =>
    line({
      content: 'Butter',
      left: 0,
      bought: 0,
      asked: 0,
      boughtElsewhere: 2,
      state: 'BOUGHT_ELSEWHERE',
      note: 'BOUGHT_ON_ANOTHER_BASKET',
      noteAt: new Date('2026-10-04T10:00:00.000Z'),
      mark: 'CHANGED',
      entries: [
        entry(null, {
          left: 0,
          bought: 0,
          asked: 0,
          boughtElsewhere: 2,
          state: 'BOUGHT_ELSEWHERE',
        }),
      ],
      ...over,
    });

  const element = (fixture: Awaited<ReturnType<typeof render>>) =>
    fixture.nativeElement as HTMLElement;

  it.each([
    ['BOUGHT_ON_ANOTHER_BASKET', 'basket.line.boughtFromAnotherList'],
    ['BOUGHT_ON_THE_LIST', 'basket.line.boughtFromTheList'],
    [null, 'basket.line.alreadyBought'],
  ] as const)(
    'strikes the name and says where it was bought, for the note %p',
    async (note, key) => {
      const fixture = await render(boughtElsewhere({ note }));

      const row = element(fixture).querySelector('.row.is-removed');
      expect(row).not.toBeNull();
      expect(row?.querySelector('.content')?.textContent?.trim()).toBe(
        'Butter'
      );
      expect(row?.querySelector('.removed-note')?.textContent?.trim()).toBe(
        key
      );
      expect(element(fixture).textContent).not.toContain('basket.line.removed');
    }
  );

  it('draws no circle and no amount', async () => {
    const fixture = await render(boughtElsewhere());

    expect(element(fixture).querySelector('.status')).toBeNull();
    expect(element(fixture).querySelector('.amount')).toBeNull();
    expect(element(fixture).querySelector('.change-product')).toBeNull();
  });

  it('still opens its sheet, named by the row and its words', async () => {
    const fixture = await render(boughtElsewhere());
    const opened = jest.fn();
    fixture.componentInstance.open.subscribe(opened);

    const body = element(fixture).querySelector<HTMLButtonElement>(
      '.row.is-removed button.body'
    );
    body?.click();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(body?.getAttribute('aria-label')).toBe(
      'Butter. basket.line.boughtFromAnotherList'
    );
  });

  it('crosses out an entry bought elsewhere under its list heading', async () => {
    const mine = entry('l1', {
      left: 0,
      bought: 0,
      asked: 0,
      boughtElsewhere: 2,
      state: 'BOUGHT_ELSEWHERE',
    });
    const row = line({ left: 3, boughtElsewhere: 2, entries: [mine] });

    const fixture = await render(row, {
      entry: mine,
      lists: new Map([['l1', ref('l1', 'Weekly shop')]]),
    });

    expect(
      element(fixture).querySelector('.row.is-removed .removed-note')
        ?.textContent
    ).toContain('basket.line.alreadyBought');
    expect(element(fixture).querySelector('.status')).toBeNull();
  });

  it('draws a row that outside buys only lowered as any row that changed, with no caption', async () => {
    const fixture = await render(
      line({
        left: 2,
        asked: 2,
        boughtElsewhere: 1,
        mark: 'CHANGED',
        note: 'BOUGHT_ON_ANOTHER_BASKET',
        noteAt: new Date('2026-10-04T10:00:00.000Z'),
      })
    );

    expect(element(fixture).querySelector('.row.is-removed')).toBeNull();
    expect(element(fixture).querySelector('button.status')).not.toBeNull();
    expect(element(fixture).querySelector('.amount')).not.toBeNull();
    expect(element(fixture).querySelector('.mark')?.textContent).toContain(
      'basket.mark.changed'
    );
    expect(element(fixture).textContent).not.toContain('basket.line.bought');
    expect(element(fixture).textContent).not.toContain(
      'basket.line.alreadyBought'
    );
  });

  /** Three asked: two bought here, the last by somebody else. */
  it('reads 2 of 2 on a row this shopping list bought two of and somebody else finished', async () => {
    const fixture = await render(
      line({
        left: 0,
        bought: 2,
        asked: 2,
        boughtElsewhere: 1,
        state: 'DONE',
      })
    );

    expect(element(fixture).querySelector('.row.is-done')).not.toBeNull();
    expect(
      element(fixture).querySelector('.body')?.getAttribute('aria-label')
    ).toContain('basket.row.boughtOf');
    // The revert stays: this shopping list bought two, and those it can take back.
    expect(element(fixture).querySelector('button.status')).not.toBeNull();
  });
});

/** Backend `0203` keeps a removed row for six hours, and its mark ends first. */
describe('BasketRow: a crossed out row with no mark (velista 0142, section 5)', () => {
  it('draws a REMOVED row with no mark crossed out, with no tag', async () => {
    const fixture = await render(
      line({ state: 'REMOVED', mark: null, entries: [] })
    );
    const element = fixture.nativeElement as HTMLElement;

    expect(
      element.querySelector('.row.is-removed .removed-note')?.textContent
    ).toContain('basket.line.removed');
    expect(element.querySelector('.mark')).toBeNull();
    expect(element.querySelector('button')).toBeNull();
  });
});

/**
 * The round control takes back any buy or close, whoever made it (the owner's
 * change of 2026-12-03, which replaced velista `0151`). Anyone on the basket,
 * guests included, reverts from the row, and no sheet opens for it.
 *
 * F6.1 of the e2e report of 2026-10-16 still stands behind the hold: a tap meant
 * to tick that lands just after somebody else's tick arrived does nothing.
 */
describe('BasketRow: the round control reverts whoever finished the row', () => {
  afterEach(() => jest.useRealTimers());

  /** Every act the row reported, in order. */
  function acts(fixture: Awaited<ReturnType<typeof render>>): string[] {
    const seen: string[] = [];
    fixture.componentInstance.settle.subscribe(() => seen.push('settle'));
    fixture.componentInstance.revert.subscribe(() => seen.push('revert'));
    fixture.componentInstance.open.subscribe(() => seen.push('open'));
    return seen;
  }

  async function renderAs(row: BasketRow, meId: string, guest = false) {
    const fixture = await render(row);
    fixture.componentRef.setInput('meId', meId);
    fixture.componentRef.setInput('guest', guest);
    fixture.detectChanges();
    return fixture;
  }

  it('reverts a row Ana bought when Ben presses, and opens no sheet', async () => {
    const fixture = await renderAs(bought(), 'p-2');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['revert']);
  });

  it('undoes a row this person bought', async () => {
    const fixture = await renderAs(bought(), 'p-1');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['revert']);
  });

  it('reverts a row somebody else said the shop had none of', async () => {
    const fixture = await renderAs(unavailable(), 'p-2');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['revert']);
  });

  // `guest` is a real input, but it gates only the comments part and the
  // supermarket choice. Set here, it proves the flag stops no revert.
  it('reverts with the guest input set, over a buy and a close somebody else made', async () => {
    const done = await renderAs(bought(), 'p-guest', true);
    const seenDone = acts(done);
    (status(done) as HTMLButtonElement).click();
    expect(seenDone).toEqual(['revert']);

    const none = await renderAs(unavailable(), 'p-guest', true);
    const seenNone = acts(none);
    (status(none) as HTMLButtonElement).click();
    expect(seenNone).toEqual(['revert']);
  });

  it('reverts when the newest units are somebody else, under a heading of mine', async () => {
    const mine = entry('l-a', {
      bought: 1,
      left: 0,
      asked: 1,
      state: 'DONE',
      act: {
        participantId: 'p-1',
        at: '2026-10-16T10:00:00Z',
        outcome: 'BOUGHT',
      },
    });
    const theirs = entry('l-b', {
      bought: 1,
      left: 0,
      asked: 1,
      state: 'DONE',
      act: {
        participantId: 'p-2',
        at: '2026-10-16T10:05:00Z',
        outcome: 'BOUGHT',
      },
    });
    const row = line({
      left: 0,
      bought: 2,
      asked: 2,
      state: 'DONE',
      touchedBy: 'p-2',
      entries: [mine, theirs],
    });
    const fixture = await render(row, { entry: mine });
    fixture.componentRef.setInput('meId', 'p-1');
    fixture.detectChanges();
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['revert']);
  });

  it('holds the control for a beat after somebody else finished the row', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(line(), 'p-2');
    const seen = acts(fixture);

    fixture.componentRef.setInput('row', bought());
    fixture.componentRef.setInput('layout', 'compact');
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual([]);

    jest.advanceTimersByTime(251);
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual(['revert']);
  });

  it('holds a tap that lands before the screen caught up', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(line(), 'p-2');
    const seen = acts(fixture);

    // The change is in, and no frame has drawn it yet.
    fixture.componentRef.setInput('row', bought());
    fixture.componentRef.setInput('layout', 'compact');
    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual([]);
  });

  it('holds nothing after this person finished the row from the sheet', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(line(), 'p-1');
    const seen = acts(fixture);

    // The sheet's write is out on this row, and comes back with the buy.
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('row', bought());
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['revert']);
  });

  /**
   * A revert leaves no act of its own, so after somebody else takes a row back
   * the act left standing can be this person's. The reviewer's case: Ben bought
   * list A's share and list B's share, and Ana takes the whole row back.
   */
  it.each([
    ['a buy, with my act left standing', bought, 'p-1'],
    ['a buy, with no act left', bought, null],
    ['a close, with my act left standing', unavailable, 'p-1'],
  ] as const)(
    'holds the control after somebody else took back %s',
    async (_what, finished, touchedBy) => {
      jest.useFakeTimers();
      const fixture = await renderAs(finished(), 'p-1');
      const seen = acts(fixture);

      fixture.componentRef.setInput('row', line({ touchedBy }));
      fixture.detectChanges();
      (status(fixture) as HTMLButtonElement).click();
      expect(seen).toEqual([]);

      jest.advanceTimersByTime(251);
      (status(fixture) as HTMLButtonElement).click();
      expect(seen).toEqual(['settle']);
    }
  );

  it('holds the control after somebody else took back the whole row, under a heading whose act is mine', async () => {
    jest.useFakeTimers();
    const act = {
      participantId: 'p-1',
      at: '2026-12-04T10:00:00Z',
      outcome: 'BOUGHT' as const,
    };
    const shareA = entry('l-a', {
      bought: 1,
      left: 0,
      asked: 1,
      state: 'DONE',
      act,
    });
    const shareB = entry('l-b', {
      bought: 1,
      left: 0,
      asked: 1,
      state: 'DONE',
      act,
    });
    const done = line({
      left: 0,
      bought: 2,
      asked: 2,
      state: 'DONE',
      touchedBy: 'p-1',
      entries: [shareA, shareB],
    });
    const fixture = await render(done, { entry: shareA });
    fixture.componentRef.setInput('meId', 'p-1');
    fixture.detectChanges();
    const seen = acts(fixture);

    // Ana's revert: both shares open again, and Ben's act still stands on each.
    const openA = entry('l-a', { bought: 0, left: 1, asked: 1, act });
    const openB = entry('l-b', { bought: 0, left: 1, asked: 1, act });
    fixture.componentRef.setInput(
      'row',
      line({ left: 2, asked: 2, touchedBy: 'p-1', entries: [openA, openB] })
    );
    fixture.componentRef.setInput('entry', openA);
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual([]);

    jest.advanceTimersByTime(251);
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual(['settle']);
  });

  it('holds a flip after a press that started no write, such as a buy held for the shop question', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(line(), 'p-1');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();
    fixture.detectChanges();
    // Bought under the question on another phone, so the act reads as mine.
    fixture.componentRef.setInput('row', bought());
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['settle']);
  });

  it('holds nothing after this person took the row back, while the write was out', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(bought(), 'p-1');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('row', line({ touchedBy: 'p-1' }));
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['revert', 'settle']);
  });

  it.each([
    ['somebody else', 'p-2'],
    ['nobody', null],
    ['this person', 'p-1'],
  ])(
    "holds nothing after this person's own undo leaves %s's act standing",
    async (_who, touchedBy) => {
      jest.useFakeTimers();
      const fixture = await renderAs(bought(), 'p-1');
      const seen = acts(fixture);

      // As the page does it: the store marks the row busy as the revert is
      // sent, then folds the answer and clears busy in one pass.
      (status(fixture) as HTMLButtonElement).click();
      fixture.componentRef.setInput('busy', true);
      fixture.detectChanges();
      fixture.componentRef.setInput('row', line({ touchedBy }));
      fixture.componentRef.setInput('busy', false);
      fixture.detectChanges();
      (status(fixture) as HTMLButtonElement).click();

      expect(seen).toEqual(['revert', 'settle']);
    }
  );

  it('holds a remote flip again once the own press came back', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(bought(), 'p-1');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    fixture.componentRef.setInput('row', line({ touchedBy: 'p-1' }));
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    // A later pass, with no write of mine out: Ana buys the row.
    fixture.componentRef.setInput(
      'row',
      line({ ...bought(), touchedBy: 'p-2' })
    );
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual(['revert']);

    jest.advanceTimersByTime(251);
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual(['revert', 'revert']);
  });

  /**
   * The row tells mine by the request, so a pass that folds my answer cannot
   * tell my flip from one of somebody else's that landed with it. It counts
   * the flip as mine and holds nothing: a press in that pass was this person's
   * to aim, and the act under the finger is the one the answer drew. Here the
   * row comes back closed, which my buy cannot make: Ana said the shop had
   * none in the same pass.
   */
  it('holds nothing when a remote flip lands in the same pass as my own answer', async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(line(), 'p-1');
    const seen = acts(fixture);

    (status(fixture) as HTMLButtonElement).click();
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    fixture.componentRef.setInput(
      'row',
      line({ state: 'NOT_AVAILABLE', touchedBy: 'p-2' })
    );
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();

    expect(seen).toEqual(['settle', 'revert']);
  });

  /**
   * The hold reads the acts of both views whichever is drawn, so a change the
   * round control's own press does not see still holds it: Ana's Not today
   * turns the bar's second part into its take back, and the round control,
   * whose press stays a settle, is deaf for the beat too.
   */
  it("holds the round control for a beat after Ana's Not today, though its press stays a settle", async () => {
    jest.useFakeTimers();
    const fixture = await renderAs(line(), 'p-1');
    const seen = acts(fixture);

    fixture.componentRef.setInput(
      'row',
      line({ state: 'SKIPPED', touchedBy: 'p-2' })
    );
    fixture.detectChanges();
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual([]);

    jest.advanceTimersByTime(251);
    (status(fixture) as HTMLButtonElement).click();
    expect(seen).toEqual(['settle']);
  });
});

/**
 * The product's picture (velista `0164`): the list rows' square after the status
 * control, an empty one on a row with no product and on a crossed out row. A
 * photo opens large on a press, as on a list row; the icon does nothing.
 */
describe("BasketRow: the product's picture (velista 0164)", () => {
  const milk = (imageUrl: string | null): [string, BasketProduct] => [
    'i-milk',
    {
      id: 'i-milk',
      name: { en: 'Whole milk', es: 'Leche entera' },
      brand: 'Hacendado',
      imageUrl,
      productGroupId: null,
      size: 1,
      unit: 'LITER',
      offer: null,
    } as BasketProduct,
  ];

  const element = (fixture: Awaited<ReturnType<typeof render>>) =>
    fixture.nativeElement as HTMLElement;

  it('draws the photo of a row with a product, after the status control', async () => {
    const fixture = await render(line({ productId: 'i-milk' }), {
      products: new Map([milk('https://img.example/milk.jpg')]),
    });

    const picture = element(fixture).querySelector('lib-product-picture');
    expect(picture).not.toBeNull();
    expect(picture?.querySelector('img')?.getAttribute('src')).toBe(
      'https://img.example/milk.jpg'
    );
    expect(element(fixture).querySelector('.picture.is-empty')).toBeNull();

    const row = element(fixture).querySelector('.row') as HTMLElement;
    const order = [...row.children].map((child) => child.classList[0]);
    expect(order.indexOf('status')).toBe(0);
    expect(order.indexOf('picture')).toBe(1);
    // The body, and the category line under it (velista `0226`).
    expect(order.indexOf('words')).toBe(2);
    expect(row.querySelector('.words > .body')).not.toBeNull();
  });

  it('draws the product glyph for a product with no photo', async () => {
    const fixture = await render(line({ productId: 'i-milk' }), {
      products: new Map([milk(null)]),
    });

    const picture = element(fixture).querySelector('lib-product-picture');
    expect(picture?.querySelector('img')).toBeNull();
    expect(picture?.querySelector('lib-product-icon')).not.toBeNull();
  });

  it('keeps an empty square on a row with no product', async () => {
    const fixture = await render(line());

    expect(element(fixture).querySelector('lib-product-picture')).toBeNull();
    expect(
      element(fixture)
        .querySelector('.picture.is-empty')
        ?.getAttribute('aria-hidden')
    ).toBe('true');
  });

  it.each([
    ['REMOVED', line({ state: 'REMOVED', productId: 'i-milk', entries: [] })],
    [
      'BOUGHT_ELSEWHERE',
      line({
        state: 'BOUGHT_ELSEWHERE',
        productId: 'i-milk',
        left: 0,
        asked: 0,
        boughtElsewhere: 2,
        entries: [
          entry(null, {
            left: 0,
            asked: 0,
            boughtElsewhere: 2,
            state: 'BOUGHT_ELSEWHERE',
          }),
        ],
      }),
    ],
  ] as const)(
    'keeps the square empty on a crossed out %s row, even with a product',
    async (_state, row) => {
      const fixture = await render(row, {
        products: new Map([milk('https://img.example/milk.jpg')]),
      });

      expect(
        element(fixture).querySelector('.row.is-removed .picture.is-empty')
      ).not.toBeNull();
      expect(element(fixture).querySelector('lib-product-picture')).toBeNull();
    }
  );

  it('opens the photo large, named for the product, and not the sheet', async () => {
    const fixture = await render(line({ productId: 'i-milk' }), {
      products: new Map([milk('https://img.example/milk.jpg')]),
    });
    const opened = jest.fn();
    fixture.componentInstance.open.subscribe(opened);

    const picture = element(fixture).querySelector('lib-product-picture');
    expect(picture?.getAttribute('aria-hidden')).toBeNull();
    const button = picture?.querySelector<HTMLButtonElement>('button.zoom');
    expect(button?.getAttribute('aria-label')).toBe('photo.open');

    button?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(picture?.querySelector('dialog')?.getAttribute('aria-label')).toBe(
      'Whole milk Hacendado'
    );
    expect(opened).not.toHaveBeenCalled();
  });

  it('keeps the glyph of a product with no photo as decoration', async () => {
    const fixture = await render(line({ productId: 'i-milk' }), {
      products: new Map([milk(null)]),
    });
    const picture = element(fixture).querySelector('lib-product-picture');

    expect(picture?.getAttribute('aria-hidden')).toBe('true');
    expect(picture?.querySelector('button')).toBeNull();
  });

  it('leaves the status control and the body their names', async () => {
    const fixture = await render(line({ productId: 'i-milk' }), {
      products: new Map([milk('https://img.example/milk.jpg')]),
    });

    expect(status(fixture)?.getAttribute('aria-label')).toContain(
      'basket.status.got'
    );
    expect(body(fixture)?.getAttribute('aria-label')).toMatch(
      /^Whole milk Hacendado\./
    );
  });
});

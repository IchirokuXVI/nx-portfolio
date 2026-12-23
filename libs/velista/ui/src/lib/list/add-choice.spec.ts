import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import type { AddChoiceRow, AddChoiceStep } from '@portfolio/velista/models';
import { BackStack } from '@portfolio/velista/platform';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AddChoice } from './add-choice';

/**
 * The question a typed name already on the list asks (velista `0170`, target 5):
 * one row per line, in order, then "A new line"; focus on the first row; a press is
 * the answer.
 */
const ROWS: readonly AddChoiceRow[] = [
  {
    lineId: 'line-a',
    name: 'Leche entera',
    product: 'Hacendado · 1 L',
    imageUrl: null,
    from: 0,
    to: 3,
    unit: 'UNIT',
    outcome: 'raised',
  },
  {
    lineId: 'line-b',
    name: 'Leche entera sin lactosa de la marca más larga del pasillo',
    product: null,
    imageUrl: null,
    from: 0,
    to: 1,
    unit: 'UNIT',
    outcome: 'raised',
  },
];

/** A line that can take no more, which a choice only shows (backend `0300`). */
const ON_LIST: AddChoiceRow = {
  lineId: 'line-w',
  name: 'Plátanos',
  product: 'Granel',
  imageUrl: null,
  from: 750,
  to: 750,
  unit: 'GRAM',
  outcome: 'alreadyOnList',
};

/** The categories behind "A new line" (velista `0230`), "No category" taken. */
const STEP: AddChoiceStep = {
  state: 'ready',
  catalogDown: false,
  problem: null,
  failure: null,
  categories: [
    { categoryId: null, name: 'No category', taken: true, closed: false },
    { categoryId: 'fruit', name: 'Fruits', taken: false, closed: false },
    { categoryId: 'dish', name: 'Prepared meals', taken: false, closed: false },
  ],
};

/** The same with the categories out of reach: "No category" alone (D7). */
const DOWN = (taken: boolean): AddChoiceStep => ({
  ...STEP,
  catalogDown: true,
  categories: [{ ...STEP.categories[0], taken }],
});

async function render(
  inputs: Partial<{
    name: string;
    rows: readonly AddChoiceRow[];
    scope: 'list' | 'basket';
    back: string | null;
    step: AddChoiceStep | null;
    busy: boolean;
  }> = {}
): Promise<ComponentFixture<AddChoice>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [AddChoice, RokuTranslatorTestingModule.forTesting()],
  }).compileComponents();

  const fixture = TestBed.createComponent(AddChoice);
  fixture.componentRef.setInput('name', inputs.name ?? 'Leche entera');
  fixture.componentRef.setInput('rows', inputs.rows ?? ROWS);
  if (inputs.scope !== undefined) {
    fixture.componentRef.setInput('scope', inputs.scope);
  }
  if (inputs.back !== undefined) {
    fixture.componentRef.setInput('back', inputs.back);
  }
  fixture.componentRef.setInput(
    'step',
    inputs.step === undefined ? STEP : inputs.step
  );
  fixture.componentRef.setInput('busy', inputs.busy ?? false);
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture;
}

function rows(fixture: ComponentFixture<AddChoice>): HTMLButtonElement[] {
  return [
    ...(
      fixture.nativeElement as HTMLElement
    ).querySelectorAll<HTMLButtonElement>('.row'),
  ];
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AddChoice', () => {
  it('draws one row per line in order, and a new line last', async () => {
    const fixture = await render();

    const drawn = rows(fixture);
    expect(drawn).toHaveLength(3);
    expect(drawn[0].querySelector('.name')?.textContent?.trim()).toBe(
      'Leche entera'
    );
    expect(drawn[0].querySelector('.product')?.textContent?.trim()).toBe(
      'Hacendado · 1 L'
    );
    expect(drawn[0].querySelector('.count')?.textContent).toMatch(/0\s*→\s*3/);
    expect(drawn[1].querySelector('.product')).toBeNull();
    expect(drawn[1].querySelector('.count')?.textContent).toMatch(/0\s*→\s*1/);
    expect(drawn[2].classList.contains('new')).toBe(true);
    expect(drawn[2].textContent).toContain('list.addChoice.newLine');
    expect(drawn[2].querySelector('.dashed lib-plus-icon')).not.toBeNull();
  });

  it('draws a weighed line from 0 to one step in its own unit: "0 g" to "25 g" (velista 0185)', async () => {
    const fixture = await render({
      rows: [{ ...ROWS[0], from: 0, to: 25, unit: 'GRAM' }],
    });

    const row = rows(fixture)[0];
    expect(row.querySelector('.count')?.textContent).toMatch(/0 g\s*→\s*25 g/);
    expect(row.querySelector('.to')?.textContent).toBe('25 g');
    expect(row.getAttribute('aria-label')).toBe('list.addChoice.row');
  });

  it('draws a line the add cannot raise with its amount and no arrow, and says what a press does (velista 0230, target 6)', async () => {
    const fixture = await render({ rows: [ON_LIST, ROWS[1]] });

    const [onList, raised] = rows(fixture);
    // Its amount alone: a choice leaves it as it is.
    expect(onList.querySelector('.count')?.textContent?.trim()).toBe('750 g');
    expect(onList.querySelector('.count')?.textContent).not.toContain('→');
    expect(onList.querySelector('.state')).toBeNull();
    expect(onList.getAttribute('aria-label')).toBe('list.addChoice.rowShown');
    expect(onList.querySelector('.count')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
    expect(raised.querySelector('.count')?.textContent).toMatch(/0\s*→\s*1/);
  });

  it('answers a press on a line the add cannot raise, which the page then shows', async () => {
    const fixture = await render({
      rows: [{ ...ON_LIST, product: null }, ROWS[1]],
    });
    const chose: string[] = [];
    fixture.componentInstance.chose.subscribe((id) => chose.push(id));

    const row = rows(fixture)[0];
    expect(row.getAttribute('aria-label')).toBe(
      'list.addChoice.rowShownNoProduct'
    );
    row.click();

    expect(chose).toEqual(['line-w']);
  });

  it('keeps the line of a category nobody can name yet, and reads no hole', async () => {
    const fixture = await render({ rows: [{ ...ROWS[1], product: '' }] });

    const row = rows(fixture)[0];
    expect(row.querySelector('.product')?.textContent).toBe('');
    expect(row.getAttribute('aria-label')).toBe('list.addChoice.rowNoProduct');
  });

  it('offers no new line when it is told not to, for a chosen product', async () => {
    const fixture = await render({ step: null });

    const drawn = rows(fixture);
    expect(drawn).toHaveLength(2);
    expect(drawn.some((row) => row.classList.contains('new'))).toBe(false);
  });

  it('titles the list and the basket each in their own words', async () => {
    let fixture = await render();
    const title = () =>
      (fixture.nativeElement as HTMLElement).querySelector('.title');
    expect(title()?.textContent).toContain('list.addChoice.title');

    fixture = await render({ scope: 'basket' });
    expect(title()?.textContent).toContain('basket.addChoice.title');
  });

  it('names each row for a screen reader, with what the add makes of it', async () => {
    const fixture = await render();

    expect(rows(fixture)[0].getAttribute('aria-label')).toBe(
      'list.addChoice.row'
    );
    expect(rows(fixture)[1].getAttribute('aria-label')).toBe(
      'list.addChoice.rowNoProduct'
    );
    // The arrow is drawn for the eye; the name already says it.
    expect(
      rows(fixture)[0].querySelector('.count')?.getAttribute('aria-hidden')
    ).toBe('true');
  });

  it('moves focus to the first row when it opens', async () => {
    const fixture = await render();

    expect(document.activeElement).toBe(rows(fixture)[0]);
  });

  it('answers with the line pressed', async () => {
    const fixture = await render();
    const chose: string[] = [];
    fixture.componentInstance.chose.subscribe((id) => chose.push(id));

    rows(fixture)[1].click();

    expect(chose).toEqual(['line-b']);
  });

  describe('the category step (velista 0230)', () => {
    const one = <T extends HTMLElement>(
      fixture: ComponentFixture<AddChoice>,
      selector: string
    ) => (fixture.nativeElement as HTMLElement).querySelector<T>(selector);
    const radios = (fixture: ComponentFixture<AddChoice>) => [
      ...(
        fixture.nativeElement as HTMLElement
      ).querySelectorAll<HTMLInputElement>('[role="radiogroup"] input'),
    ];
    const settle = async (fixture: ComponentFixture<AddChoice>) => {
      fixture.detectChanges();
      await fixture.whenStable();
    };
    async function opened(step: AddChoiceStep = STEP) {
      const fixture = await render({ step });
      const answers: (string | null)[] = [];
      fixture.componentInstance.newLine.subscribe((id) => answers.push(id));
      rows(fixture)[2].click();
      await settle(fixture);
      return { fixture, answers };
    }

    it('takes the place of the question, under the same title id, and sends nothing', async () => {
      const { fixture, answers } = await opened();

      expect(rows(fixture)).toHaveLength(0);
      expect(answers).toEqual([]);
      expect(one(fixture, '.title')?.textContent).toContain(
        'list.addChoice.step.title'
      );
      expect(one(fixture, '.title')?.id).toBe(
        fixture.componentInstance.titleId()
      );
      const group = one(fixture, '[role="radiogroup"]');
      expect(group?.getAttribute('aria-labelledby')).toBe(
        fixture.componentInstance.titleId()
      );
      expect(one(fixture, '.back')?.getAttribute('aria-label')).toBe(
        'list.addChoice.step.back'
      );
    });

    it('lists every category, marks the taken one, and focuses the first that is free', async () => {
      const { fixture } = await opened();

      const options = [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll('.option'),
      ];
      expect(
        options.map((each) => each.querySelector('.name')?.textContent)
      ).toEqual(['No category', 'Fruits', 'Prepared meals']);
      expect(options[0].querySelector('.mark')?.textContent).toContain(
        'list.addChoice.step.taken'
      );
      expect(options[1].querySelector('.mark')).toBeNull();
      const [taken, free] = radios(fixture);
      expect(taken.getAttribute('aria-disabled')).toBe('true');
      // Reachable by the arrow keys, so it is heard.
      expect(taken.disabled).toBe(false);
      expect(taken.getAttribute('aria-label')).toBe(
        'list.addChoice.step.takenLabel'
      );
      expect(free.getAttribute('aria-label')).toBeNull();
      expect(document.activeElement).toBe(free);
    });

    it('answers a press with the category, stays open, and leaves nothing checked', async () => {
      const { fixture, answers } = await opened();

      radios(fixture)[2].click();
      radios(fixture)[2].click();
      await settle(fixture);

      expect(answers).toEqual(['dish', 'dish']);
      expect(radios(fixture).some((each) => each.checked)).toBe(false);
      expect(one(fixture, '[role="radiogroup"]')).not.toBeNull();
    });

    it('answers null for "No category" when it is free', async () => {
      const { fixture, answers } = await opened({
        ...STEP,
        categories: STEP.categories.map((each) => ({ ...each, taken: false })),
      });

      expect(document.activeElement).toBe(radios(fixture)[0]);
      radios(fixture)[0].click();
      expect(answers).toEqual([null]);
    });

    it('ignores a press on a taken category, and every press while one is sent', async () => {
      const { fixture, answers } = await opened();

      radios(fixture)[0].click();
      fixture.componentRef.setInput('busy', true);
      await settle(fixture);
      radios(fixture)[1].click();

      expect(answers).toEqual([]);
      expect(
        one(fixture, '[role="radiogroup"]')?.getAttribute('aria-busy')
      ).toBe('true');
    });

    it.each([
      [{ problem: 'taken' }, 'list.addChoice.step.categoryTaken'],
      [{ catalogDown: true }, 'list.addChoice.step.noCatalogTaken'],
      [
        {
          failure: { key: 'list.error.readOnly', text: null, kind: 'refused' },
        },
        'list.error.readOnly',
      ],
      [{ failure: { key: null, text: 'No.', kind: 'refused' } }, 'No.'],
    ] as const)(
      'says %j under the options, in a live region',
      async (change, key) => {
        const { fixture } = await opened();
        const note = one(fixture, '[role="status"]');
        expect(note?.textContent?.trim()).toBe('');

        fixture.componentRef.setInput('step', { ...STEP, ...change });
        await settle(fixture);

        expect(one(fixture, '[role="status"]')).toBe(note);
        expect(note?.textContent?.trim()).toBe(key);
      }
    );

    it('goes back to the question on its control, with focus on "A new line"', async () => {
      const { fixture } = await opened();

      one(fixture, '.back')?.click();
      await settle(fixture);

      expect(rows(fixture)).toHaveLength(3);
      expect(document.activeElement).toBe(rows(fixture)[2]);
    });

    it('goes back on Escape, which the overlay around it never sees', async () => {
      const { fixture } = await opened();
      const heard = jest.fn();
      document.body.addEventListener('keydown', heard);

      radios(fixture)[1].dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
      );
      await settle(fixture);
      document.body.removeEventListener('keydown', heard);

      expect(heard).not.toHaveBeenCalled();
      expect(rows(fixture)).toHaveLength(3);
    });

    it('goes back on the back gesture, and closes on the next', async () => {
      const { fixture } = await opened();
      let dismissed = 0;
      fixture.componentInstance.dismissed.subscribe(() => (dismissed += 1));
      const back = TestBed.inject(BackStack);

      expect(back.handle()).toBe(true);
      await settle(fixture);
      expect(dismissed).toBe(0);
      expect(rows(fixture)).toHaveLength(3);

      expect(back.handle()).toBe(true);
      expect(dismissed).toBe(1);
    });

    it('says there is more below while options are hidden, silently', async () => {
      const { fixture } = await opened();
      expect(one(fixture, '.fade')).toBeNull();

      const options = one(fixture, '.options') as HTMLElement;
      let scrollTop = 0;
      Object.defineProperties(options, {
        scrollHeight: { value: 900 },
        clientHeight: { value: 250 },
        scrollTop: { get: () => scrollTop },
      });
      options.dispatchEvent(new Event('scroll'));
      await settle(fixture);
      expect(one(fixture, '.fade')?.getAttribute('aria-hidden')).toBe('true');

      scrollTop = 650;
      options.dispatchEvent(new Event('scroll'));
      await settle(fixture);
      expect(one(fixture, '.fade')).toBeNull();
    });

    it('stays until the answer: no way back, no Escape and no back gesture while one is sent', async () => {
      const { fixture } = await opened();
      let left = 0;
      fixture.componentInstance.stepClosed.subscribe(() => (left += 1));
      let dismissed = 0;
      fixture.componentInstance.dismissed.subscribe(() => (dismissed += 1));
      const escape = () =>
        radios(fixture)[1].dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );

      radios(fixture)[2].click();
      fixture.componentRef.setInput('busy', true);
      await settle(fixture);

      const back = one<HTMLButtonElement>(fixture, '.back');
      expect(back?.getAttribute('aria-disabled')).toBe('true');
      back?.click();
      escape();
      expect(TestBed.inject(BackStack).handle()).toBe(true);
      await settle(fixture);
      expect(radios(fixture)).toHaveLength(3);
      expect([left, dismissed]).toEqual([0, 0]);

      fixture.componentRef.setInput('busy', false);
      await settle(fixture);
      escape();
      await settle(fixture);
      expect(rows(fixture)).toHaveLength(3);
      expect(left).toBe(1);
    });

    it('draws the option that was pressed as waiting, and only that one', async () => {
      const { fixture } = await opened();
      const sent = () =>
        [
          ...(fixture.nativeElement as HTMLElement).querySelectorAll('.option'),
        ].map((each) => each.classList.contains('sent'));

      radios(fixture)[2].click();
      await settle(fixture);
      expect(sent()).toEqual([false, false, false]);

      fixture.componentRef.setInput('busy', true);
      await settle(fixture);
      expect(sent()).toEqual([false, false, true]);
    });

    it('waits for categories that are on their way', async () => {
      const waiting = { ...STEP, state: 'waiting' as const };
      const fixture = await render({ step: waiting });

      expect(rows(fixture)[2].getAttribute('aria-disabled')).toBe('true');
      rows(fixture)[2].click();
      await settle(fixture);
      expect(rows(fixture)).toHaveLength(3);
    });

    it('offers "No category" alone when the categories cannot be read, and says so (D7)', async () => {
      const { fixture, answers } = await opened(DOWN(false));

      const [none, ...others] = radios(fixture);
      expect(others).toHaveLength(0);
      expect(document.activeElement).toBe(none);
      const note = one(fixture, '[role="status"]');
      expect(note?.textContent?.trim()).toBe('list.addChoice.step.noCatalog');
      // There from the first moment, so it describes the group for whoever arrives.
      expect(
        one(fixture, '[role="radiogroup"]')?.getAttribute('aria-describedby')
      ).toBe(note?.id);

      none.click();
      expect(answers).toEqual([null]);
      fixture.componentRef.setInput('busy', true);
      await settle(fixture);
      expect(one(fixture, '.option')?.classList.contains('sent')).toBe(true);
    });

    it('shows "No category" as taken when a line has it, and still leaves (D7)', async () => {
      const { fixture, answers } = await opened(DOWN(true));

      const [none] = radios(fixture);
      expect(document.activeElement).toBe(none);
      expect(none.getAttribute('aria-disabled')).toBe('true');
      expect(one(fixture, '.mark')?.textContent).toContain(
        'list.addChoice.step.taken'
      );
      expect(one(fixture, '[role="status"]')?.textContent?.trim()).toBe(
        'list.addChoice.step.noCatalogTaken'
      );
      none.click();
      expect(answers).toEqual([]);

      none.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      await settle(fixture);
      expect(document.activeElement).toBe(rows(fixture)[2]);
    });

    it('takes no press on a root that nobody can check now, and keeps the focus (target 16)', async () => {
      const free = STEP.categories.map((each) => ({ ...each, taken: false }));
      const { fixture, answers } = await opened({ ...STEP, categories: free });
      radios(fixture)[1].focus();

      fixture.componentRef.setInput('step', {
        ...STEP,
        catalogDown: true,
        categories: free.map((each) => ({
          ...each,
          closed: each.categoryId !== null,
        })),
      });
      await settle(fixture);

      expect(
        radios(fixture).map((each) => each.getAttribute('aria-disabled'))
      ).toEqual([null, 'true', 'true']);
      expect(document.activeElement).toBe(radios(fixture)[1]);
      expect(one(fixture, '.mark')).toBeNull();
      radios(fixture)[1].click();
      radios(fixture)[0].click();
      expect(answers).toEqual([null]);
    });

    it('stays open while the categories are asked for again', async () => {
      const { fixture } = await opened(DOWN(false));

      fixture.componentRef.setInput('step', {
        ...DOWN(false),
        state: 'waiting',
        catalogDown: false,
      });
      await settle(fixture);

      expect(document.activeElement).toBe(radios(fixture)[0]);
    });
  });

  it('takes no press while an answer is on its way, and says so on every row', async () => {
    const fixture = await render({ scope: 'basket', back: 'Compra semanal' });
    const { componentInstance: choice } = fixture;
    const chose: string[] = [];
    choice.chose.subscribe((id) => chose.push(id));
    let left = 0;
    choice.returned.subscribe(() => (left += 1));
    choice.dismissed.subscribe(() => (left += 1));

    rows(fixture)[1].click();
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      rows(fixture).map((row) => row.getAttribute('aria-disabled'))
    ).toEqual(['true', 'true', 'true']);
    expect(rows(fixture).map((row) => row.classList.contains('sent'))).toEqual([
      false,
      true,
      false,
    ]);
    for (const row of rows(fixture)) {
      row.click();
    }
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.back')
      ?.click();
    expect(TestBed.inject(BackStack).handle()).toBe(true);
    fixture.detectChanges();

    expect(chose).toEqual(['line-b']);
    expect(left).toBe(0);
    expect(rows(fixture)).toHaveLength(3);
  });

  it('draws the way back to the lists only when it is given one', async () => {
    let fixture = await render();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.back')
    ).toBeNull();

    fixture = await render({ scope: 'basket', back: 'Compra semanal' });
    const back = (fixture.nativeElement as HTMLElement).querySelector(
      '.back'
    ) as HTMLButtonElement;
    let returned = 0;
    fixture.componentInstance.returned.subscribe(() => (returned += 1));
    expect(back.textContent).toContain('Compra semanal');

    back.click();

    expect(returned).toBe(1);
  });

  it('draws no bare chevron for a list with no name', async () => {
    const fixture = await render({ scope: 'basket', back: '' });

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.back')
    ).toBeNull();
  });

  it('closes on the back gesture, which has no route to pop', async () => {
    const fixture = await render();
    let dismissed = 0;
    fixture.componentInstance.dismissed.subscribe(() => (dismissed += 1));

    expect(TestBed.inject(BackStack).handle()).toBe(true);
    expect(dismissed).toBe(1);
  });

  it('wraps the title and cuts a row, and never shrinks the count', () => {
    // The rules of the mock, stated where they live: a title is never clamped and
    // breaks a word with no spaces, a name and a product line cut with an ellipsis,
    // and the count beside them does not give way.
    const scss = ['add-choice.scss', '_add-choice-head.scss']
      .map((file) => readFileSync(join(__dirname, file), 'utf8'))
      .join('\n');
    const rule = (selector: string) => {
      const start = scss.search(new RegExp(`\\n *\\${selector} \\{`));
      return start === -1 ? '' : scss.slice(start, scss.indexOf('}', start));
    };

    expect(rule('.title')).toContain('overflow-wrap: anywhere');
    expect(rule('.title')).not.toMatch(/line-clamp|nowrap/);
    expect(scss).toMatch(
      /\.name,\s*\n\.product\s*\{[^}]*text-overflow: ellipsis/
    );
    expect(rule('.count')).toContain('flex: none');
    expect(rule('.count')).toContain('white-space: nowrap');
  });
});

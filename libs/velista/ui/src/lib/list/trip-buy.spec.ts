import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import type {
  TripBuyAddVm,
  TripBuySheetVm,
  TripStoryStepVm,
} from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import en from '../../../assets/i18n/en.json';
import es from '../../../assets/i18n/es.json';
import { TripBuy, TripBuyAdd } from './trip-buy';

type Lang = 'en' | 'es';

const FILES: Record<Lang, unknown> = { en, es };

function translate(
  lang: Lang,
  key: string,
  values: Record<string, unknown> = {}
): string {
  const found = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      FILES[lang]
    );
  if (typeof found !== 'string') {
    throw new Error(`${lang} has no string at ${key}`);
  }
  return found.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
    String(values[name])
  );
}

function providers(lang: Lang) {
  return [
    provideVelistaTesting(),
    { provide: RokuLocaleStore, useValue: { locale: signal(lang) } },
    {
      provide: RokuTranslatorService,
      useValue: {
        locale: signal(lang),
        loaded: signal(true),
        t: (
          key: string,
          _ns?: string,
          _locale?: string,
          values?: Record<string, unknown>
        ) => translate(lang, key, values),
      },
    },
  ];
}

function step(overrides: Partial<TripStoryStepVm> = {}): TripStoryStepVm {
  return {
    id: 'buy-1',
    person: { initial: 'A' },
    words: 'Ana compró 3',
    under: null,
    shop: {
      text: 'Mercadona, Calle Real 12',
      chain: 'Mercadona',
      logoUrl: null,
    },
    mark: 'bought',
    when: '18:42',
    at: '2026-12-10T17:42:00.000Z',
    ...overrides,
  };
}

function sheet(overrides: Partial<TripBuySheetVm> = {}): TripBuySheetVm {
  return {
    date: 'Jueves, 10 de diciembre',
    name: 'Leche',
    head: {
      imageUrl: 'https://img.example/milk.jpg',
      product: 'Hacendado, Leche entera, 1 L',
      price: { total: '2,85 €', note: '3 x 0,95 €', spokenNote: null },
    },
    story: {
      more: null,
      steps: [
        step({
          id: 'change-0',
          person: { initial: 'L' },
          words: 'Luis pidió 3',
          shop: null,
          mark: null,
          when: 'mar 8',
        }),
        step(),
      ],
    },
    state: 'loaded',
    ...overrides,
  };
}

async function render(
  vm: TripBuySheetVm,
  lang: Lang = 'es'
): Promise<ComponentFixture<TripBuy>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [TripBuy, RokuTranslatorTestingModule.forTesting()],
    providers: providers(lang),
  }).compileComponents();
  const fixture = TestBed.createComponent(TripBuy);
  fixture.componentRef.setInput('vm', vm);
  fixture.detectChanges();
  return fixture;
}

function host(fixture: ComponentFixture<unknown>): HTMLElement {
  return fixture.nativeElement as HTMLElement;
}

function text(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('TripBuy (velista 0222)', () => {
  it('draws the day, the link, the name as the heading, the product and the price', async () => {
    const fixture = await render(sheet());

    expect(text(host(fixture).querySelector('.date'))).toBe(
      'Jueves, 10 de diciembre'
    );
    expect(text(host(fixture).querySelector('.see'))).toBe('Ver la línea');
    const name = host(fixture).querySelector('h2');
    expect(name?.id).toBe('trip-buy-title');
    expect(text(name)).toBe('Leche');
    expect(text(host(fixture).querySelector('.product'))).toBe(
      'Hacendado, Leche entera, 1 L'
    );
    expect(text(host(fixture).querySelector('.price .total'))).toBe('2,85 €');
    expect(text(host(fixture).querySelector('.price .note'))).toBe(
      '3 x 0,95 €'
    );
  });

  it('draws the story as an ordered list, the time in a time element', async () => {
    const fixture = await render(sheet());
    const steps = host(fixture).querySelectorAll('ol.story > li');

    expect(
      Array.from(steps).map((li) => text(li.querySelector('.words')))
    ).toEqual(['Luis pidió 3', 'Ana compró 3']);
    expect(steps[1].querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-12-10T17:42:00.000Z'
    );
    expect(text(steps[1].querySelector('.shop > span'))).toBe(
      'Mercadona, Calle Real 12'
    );
  });

  // Target 10: the avatar, the logo and the photo say nothing to a screen reader.
  it('hides the avatar and the logo from a screen reader, and keeps the mark beside words', async () => {
    const fixture = await render(sheet());
    const bought = host(fixture).querySelectorAll('ol.story > li')[1];

    expect(bought.querySelector('.avatar')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
    expect(
      bought.querySelector('lib-chain-logo')?.getAttribute('aria-hidden')
    ).toBe('true');
    expect(
      bought.querySelector('.mark.is-bought lib-check-icon')
    ).not.toBeNull();
  });

  it('draws a red minus for a shop that had none, the person icon for "Alguien"', async () => {
    const fixture = await render(
      sheet({
        story: {
          more: 'y 2 cambios más',
          steps: [
            step({
              person: { initial: null },
              words: 'Alguien no lo encontró',
              mark: 'none',
            }),
          ],
        },
      })
    );

    expect(text(host(fixture).querySelector('.more'))).toBe('y 2 cambios más');
    expect(
      host(fixture).querySelector('.mark.is-none lib-minus-icon')
    ).not.toBeNull();
    expect(
      host(fixture).querySelector('.avatar lib-person-icon')
    ).not.toBeNull();
  });

  it('draws the closing step with no person', async () => {
    const fixture = await render(
      sheet({
        story: {
          more: null,
          steps: [
            step({
              id: 'nobody',
              person: null,
              words: 'Nadie lo compró',
              shop: null,
              mark: null,
              when: null,
              at: null,
            }),
          ],
        },
      })
    );
    const li = host(fixture).querySelector('ol.story > li');

    expect(li?.classList).toContain('is-closing');
    expect(li?.querySelector('.avatar')).toBeNull();
    expect(li?.querySelector('time')).toBeNull();
  });

  it('reads the tally of several buys in words, and draws "4 / 6"', async () => {
    const fixture = await render(
      sheet({
        head: {
          imageUrl: null,
          product: null,
          price: {
            total: '4,35 €',
            note: '4 / 6',
            spokenNote: '4 comprados, 6 pedidos',
          },
        },
      })
    );
    const note = host(fixture).querySelector('.note');

    expect(text(note)).toBe('4 / 6');
    expect(note?.getAttribute('aria-hidden')).toBe('true');
    expect(text(host(fixture).querySelector('.visually-hidden'))).toBe(
      '4 comprados, 6 pedidos'
    );
  });

  // Target 11: the top line and the name at once, and a placeholder for the rest.
  it('draws a square and two steps while the read is out', async () => {
    const fixture = await render(
      sheet({ head: null, story: null, state: 'loading' })
    );

    expect(text(host(fixture).querySelector('h2'))).toBe('Leche');
    expect(host(fixture).querySelector('.picture-placeholder')).not.toBeNull();
    expect(host(fixture).querySelectorAll('.placeholder-step')).toHaveLength(2);
    expect(host(fixture).querySelector('ol')).toBeNull();
  });

  it('says a failed read, and offers to try again', async () => {
    const fixture = await render(
      sheet({ head: null, story: null, state: 'failed' }),
      'en'
    );
    const retried = jest.fn();
    fixture.componentInstance.retried.subscribe(retried);

    expect(text(host(fixture).querySelector('.failed-words'))).toBe(
      'The details could not be loaded.'
    );
    host(fixture).querySelector<HTMLButtonElement>('.retry')?.click();
    expect(retried).toHaveBeenCalledTimes(1);
  });

  it('says when "Ver la línea" is pressed', async () => {
    const fixture = await render(sheet());
    const opened = jest.fn();
    fixture.componentInstance.lineOpened.subscribe(opened);

    host(fixture).querySelector<HTMLButtonElement>('.see')?.click();

    expect(opened).toHaveBeenCalledTimes(1);
  });
});

function add(overrides: Partial<TripBuyAddVm> = {}): TripBuyAddVm {
  return {
    name: 'Leche',
    amount: 3,
    unit: 'UNIT',
    step: null,
    min: 1,
    onList: 0,
    added: false,
    waiting: false,
    ...overrides,
  };
}

async function renderAdd(
  vm: TripBuyAddVm,
  lang: Lang = 'es',
  locked = false
): Promise<ComponentFixture<TripBuyAdd>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [TripBuyAdd, RokuTranslatorTestingModule.forTesting()],
    providers: providers(lang),
  }).compileComponents();
  const fixture = TestBed.createComponent(TripBuyAdd);
  fixture.componentRef.setInput('vm', vm);
  fixture.componentRef.setInput('locked', locked);
  fixture.detectChanges();
  return fixture;
}

function button(fixture: ComponentFixture<TripBuyAdd>): HTMLButtonElement {
  const found = host(fixture).querySelector<HTMLButtonElement>('.add');
  if (found === null) {
    throw new Error('no add button');
  }
  return found;
}

describe('TripBuyAdd (velista 0222, target 14)', () => {
  it.each([
    ['es', 'Añadir a la lista', 'Añadir 3 a la lista'],
    ['en', 'Add to the list', 'Add 3 to the list'],
  ] as const)(
    'says "add to the list" in %s, with the amount in its name',
    async (lang, drawn, label) => {
      const fixture = await renderAdd(add(), lang);

      expect(text(button(fixture))).toBe(drawn);
      expect(button(fixture).getAttribute('aria-label')).toBe(label);
      expect(host(fixture).querySelector('.on-list')).toBeNull();
    }
  );

  it.each([
    ['es', 'Ya hay 2 en la lista', 'Añadir 3 más'],
    ['en', 'Already 2 on the list', 'Add 3 more'],
  ] as const)(
    'says how many are on the list now, in %s',
    async (lang, onList, drawn) => {
      const fixture = await renderAdd(add({ onList: 2 }), lang);

      expect(text(host(fixture).querySelector('.on-list'))).toBe(onList);
      expect(text(button(fixture))).toBe(drawn);
      expect(button(fixture).getAttribute('aria-label')).toBe(drawn);
    }
  );

  it('draws the amount in the unit of the line', async () => {
    const fixture = await renderAdd(
      add({ unit: 'GRAM', amount: 850, onList: 1000, min: 100 })
    );

    expect(
      text(host(fixture).querySelector('.on-list')).replace(/\u00a0/g, ' ')
    ).toBe('Ya hay 1 kg en la lista');
    expect(text(button(fixture)).replace(/\u00a0/g, ' ')).toBe(
      'Añadir 850 g más'
    );
  });

  it('says "Añadido" with a check once added', async () => {
    const fixture = await renderAdd(add({ added: true }));

    expect(text(button(fixture))).toBe('Añadido');
    expect(button(fixture).querySelector('lib-check-icon')).not.toBeNull();
  });

  it('emits the amount on a press, and nothing while locked or once added', async () => {
    const fixture = await renderAdd(add());
    const added = jest.fn();
    fixture.componentInstance.added.subscribe(added);
    button(fixture).click();
    expect(added).toHaveBeenCalledWith(3);

    const locked = await renderAdd(add(), 'es', true);
    const none = jest.fn();
    locked.componentInstance.added.subscribe(none);
    button(locked).click();
    expect(none).not.toHaveBeenCalled();
    expect(button(locked).getAttribute('aria-disabled')).toBe('true');
  });

  it('waits in place, with the same words, while the amount is not known', async () => {
    const fixture = await renderAdd(add({ waiting: true }));
    const added = jest.fn();
    fixture.componentInstance.added.subscribe(added);

    button(fixture).click();

    expect(added).not.toHaveBeenCalled();
    expect(text(button(fixture))).toBe('Añadir a la lista');
    expect(button(fixture).getAttribute('aria-busy')).toBe('true');
    expect(button(fixture).getAttribute('aria-disabled')).toBe('true');
  });

  // Target 13: the floor is one step, minus is disabled there, and there is no bin.
  it('draws no bin, and disables minus at the floor', async () => {
    const fixture = await renderAdd(add({ amount: 1 }));

    expect(host(fixture).querySelector('lib-trash-icon')).toBeNull();
    const minus = host(fixture).querySelector<HTMLButtonElement>(
      'lib-quantity-stepper button'
    );
    expect(
      minus?.disabled || minus?.getAttribute('aria-disabled') === 'true'
    ).toBe(true);
  });
});

import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import type { TripRowVm } from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TripRow } from './trip-row';

function row(overrides: Partial<TripRowVm> = {}): TripRowVm {
  return {
    lineId: 'l-1',
    content: 'Bananas',
    left: 3,
    bought: 3,
    asked: 6,
    mark: 'partly',
    claimedBy: null,
    buyer: null,
    quiet: false,
    ...overrides,
  };
}

async function render(vm: TripRowVm): Promise<ComponentFixture<TripRow>> {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [TripRow, RokuTranslatorTestingModule.forTesting()],
    providers: [provideVelistaTesting()],
  }).compileComponents();

  const fixture = TestBed.createComponent(TripRow);
  fixture.componentRef.setInput('row', vm);
  fixture.detectChanges();
  return fixture;
}

function button(fixture: ComponentFixture<TripRow>): HTMLButtonElement {
  const found = (fixture.nativeElement as HTMLElement).querySelector('button');
  if (found === null) {
    throw new Error('the row is not a button');
  }
  return found;
}

/** The pair as a sighted person reads it: "3 / 6". */
function drawn(fixture: ComponentFixture<TripRow>): string {
  const tally = button(fixture).querySelector('.tally');
  return [tally?.querySelector('.bought'), tally?.querySelector('.asked')]
    .map((part) => part?.textContent?.trim() ?? '')
    .join(' ')
    .replace(/\s+/g, ' ');
}

/**
 * The numbers of the accessible name in the shipped words. The testing translator
 * answers keys, so the spec fills the shipped sentence with the row's own arguments.
 */
function spoken(
  fixture: ComponentFixture<TripRow>,
  locale: 'en' | 'es'
): string {
  const copy = JSON.parse(
    readFileSync(join(__dirname, `../../../assets/i18n/${locale}.json`), 'utf8')
  ) as { list: { trips: { row: Record<string, string> } } };
  const args = (
    fixture.componentInstance as unknown as {
      numbersArgs: () => Record<string, string>;
    }
  ).numbersArgs();
  return copy.list.trips.row['amounts'].replace(
    /\{\{(\w+)\}\}/g,
    (_, name: string) => args[name]
  );
}

describe('TripRow (velista 0088)', () => {
  describe('the indicator (test 5)', () => {
    it.each([
      ['bought', 'line.indicator.bought', 'lib-check-icon'],
      ['partly', 'list.trips.row.partly', 'lib-check-icon'],
      ['notAvailable', 'list.trips.row.notAvailable', 'lib-x-circle-icon'],
      ['notBought', 'list.trips.row.notBought', null],
      ['claimed', 'line.indicator.claimed', '.dot'],
    ] as const)(
      'draws %s with its words and shape',
      async (mark, key, shape) => {
        const fixture = await render(row({ mark }));
        const marks = button(fixture).querySelector('.mark');

        expect(marks?.textContent).toContain(key);
        if (shape === null) {
          expect(
            marks?.querySelector('lib-check-icon, lib-x-circle-icon, .dot')
          ).toBeNull();
        } else {
          expect(marks?.querySelector(shape)).not.toBeNull();
        }
      }
    );

    it('names who is buying a claimed row, and the buyer of a loose purchase', async () => {
      const claimed = await render(
        row({ mark: 'claimed', claimedBy: 'Marta' })
      );
      expect(button(claimed).querySelector('.mark')?.textContent).toContain(
        'line.indicator.claimedBy'
      );

      const loose = await render(
        row({ mark: 'bought', buyer: 'Dani', asked: null, left: null })
      );
      expect(button(loose).querySelector('.mark')?.textContent).toContain(
        'list.trips.row.boughtBy'
      );
    });
  });

  // velista 0220, target 1: what was bought, then what was asked for, always both.
  describe('the numbers (velista 0220)', () => {
    it.each<
      [string, Partial<TripRowVm>, string, string, string, string, string]
    >([
      [
        'bought 3, asked 3',
        { bought: 3, asked: 3, left: 0 },
        '3',
        '3',
        '3 / 3',
        '3 bought, 3 asked for',
        '3 comprados, 3 pedidos',
      ],
      [
        'bought 4, asked 6',
        { bought: 4, asked: 6, left: 2 },
        '4',
        '6',
        '4 / 6',
        '4 bought, 6 asked for',
        '4 comprados, 6 pedidos',
      ],
      [
        'bought 3, asked 2',
        { bought: 3, asked: 2, left: 0 },
        '3',
        '2',
        '3 / 2',
        '3 bought, 2 asked for',
        '3 comprados, 2 pedidos',
      ],
      [
        'bought 850 g, asked 1 kg',
        { unit: 'GRAM', bought: 850, asked: 1000, left: 150 },
        '850 g',
        '1 kg',
        '850 g / 1 kg',
        '850 g bought, 1 kg asked for',
        '850 g comprados, 1 kg pedidos',
      ],
      [
        'bought nothing, asked 2',
        { bought: 0, asked: 2, left: 2 },
        '0',
        '2',
        '0 / 2',
        '0 bought, 2 asked for',
        '0 comprados, 2 pedidos',
      ],
      [
        'bought nothing, asked 1 kg',
        { unit: 'GRAM', bought: 0, asked: 1000, left: 1000 },
        '0',
        '1 kg',
        '0 / 1 kg',
        '0 bought, 1 kg asked for',
        '0 comprados, 1 kg pedidos',
      ],
      [
        'bought 3, asked null',
        { mark: 'bought', bought: 3, asked: null, left: null },
        '3',
        '0',
        '3 / 0',
        '3 bought, 0 asked for',
        '3 comprados, 0 pedidos',
      ],
      [
        'bought 3, asked 0',
        { mark: 'bought', bought: 3, asked: 0, left: 0 },
        '3',
        '0',
        '3 / 0',
        '3 bought, 0 asked for',
        '3 comprados, 0 pedidos',
      ],
      [
        'bought 850 g, asked null',
        { mark: 'bought', unit: 'GRAM', bought: 850, asked: null, left: null },
        '850 g',
        '0',
        '850 g / 0',
        '850 g bought, 0 asked for',
        '850 g comprados, 0 pedidos',
      ],
      [
        'bought 850 g, asked 0',
        { mark: 'bought', unit: 'GRAM', bought: 850, asked: 0, left: 0 },
        '850 g',
        '0',
        '850 g / 0',
        '850 g bought, 0 asked for',
        '850 g comprados, 0 pedidos',
      ],
      [
        'bought nothing, asked null',
        { mark: 'bought', unit: 'GRAM', bought: 0, asked: null, left: null },
        '0',
        '0',
        '0 / 0',
        '0 bought, 0 asked for',
        '0 comprados, 0 pedidos',
      ],
      [
        'bought nothing, asked 0',
        { mark: 'notBought', bought: 0, asked: 0, left: 0 },
        '0',
        '0',
        '0 / 0',
        '0 bought, 0 asked for',
        '0 comprados, 0 pedidos',
      ],
    ])('%s', async (_, overrides, bought, asked, pair, en, es) => {
      const fixture = await render(row(overrides));
      const tally = button(fixture).querySelector('.tally');

      expect(tally?.querySelector('.bought')?.textContent?.trim()).toBe(bought);
      expect(
        tally?.querySelector('.asked')?.textContent?.replace('/', '').trim()
      ).toBe(asked);
      expect(drawn(fixture)).toBe(pair);

      const label = button(fixture).getAttribute('aria-label') ?? '';
      expect(label).toContain('list.trips.row.amounts');
      expect(spoken(fixture, 'en')).toBe(en);
      expect(spoken(fixture, 'es')).toBe(es);
    });

    it('hides the pair, and so its slash, from a screen reader', async () => {
      const fixture = await render(row());

      expect(
        button(fixture).querySelector('.tally')?.getAttribute('aria-hidden')
      ).toBe('true');
      expect(button(fixture).querySelector('.slash')?.textContent).toBe('/');
    });

    // velista 0220, verification 2: what the trip left is neither drawn nor said.
    it.each<[Partial<TripRowVm>]>([
      [{ bought: 3, asked: 6, left: 3 }],
      [{ bought: 0, asked: 2, left: 2 }],
      [{ unit: 'GRAM', bought: 250, asked: 1000, left: 750 }],
      [{ mark: 'bought', bought: 2, asked: null, left: null }],
    ])(
      'draws and says nothing of what the trip left: %o',
      async (overrides) => {
        const fixture = await render(row(overrides));
        const label = button(fixture).getAttribute('aria-label') ?? '';

        expect(button(fixture).querySelector('.left')).toBeNull();
        expect(label).not.toContain('list.trips.row.left');
        expect(label).not.toContain('boughtOf');
        if (overrides.unit === 'GRAM') {
          expect(drawn(fixture)).toBe('250 g / 1 kg');
          expect(drawn(fixture)).not.toContain('750');
        }
      }
    );
  });

  it('draws no caption comparing the trip with the list (velista 0095, test 7)', async () => {
    const fixture = await render(row());

    expect(button(fixture).querySelector('.now-asks')).toBeNull();
    expect(button(fixture).textContent).not.toContain('nowAsks');
  });

  it('is a button named by the line, the outcome and the numbers, and opens the line', async () => {
    const fixture = await render(row());
    const opened = jest.fn();
    fixture.componentInstance.opened.subscribe(opened);

    const label = button(fixture).getAttribute('aria-label') ?? '';
    expect(label).toBe(
      'Bananas, list.trips.row.partly, list.trips.row.amounts'
    );

    button(fixture).click();
    expect(opened).toHaveBeenCalledWith('l-1');
  });

  it('is quieter on a past trip', async () => {
    const fixture = await render(row({ quiet: true }));

    expect(button(fixture).classList.contains('quiet')).toBe(true);
  });
});

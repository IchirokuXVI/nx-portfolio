import { TestBed } from '@angular/core/testing';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import {
  QUANTITY_HOLD_DELAY_MS,
  QUANTITY_HOLD_FIRST_MS,
} from '@portfolio/velista/models';
import { DaysStepper } from './days-stepper';

/** The harness plays the caller: every emitted number is written back. */
function render(value: number | null, inputs: Record<string, unknown> = {}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [DaysStepper, RokuTranslatorTestingModule.forTesting()],
  });
  const fixture = TestBed.createComponent(DaysStepper);
  const given: number[] = [];
  fixture.componentInstance.valueChange.subscribe((days) => {
    given.push(days);
    fixture.componentRef.setInput('value', days);
    fixture.detectChanges();
  });
  for (const [name, input] of Object.entries({
    value,
    label: 'Remind every',
    name: 'Milk',
    ...inputs,
  })) {
    fixture.componentRef.setInput(name, input);
  }
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const [minus, plus] = [...host.querySelectorAll('button')];
  return { fixture, given, host, minus, plus };
}

const words = (host: HTMLElement) =>
  host.querySelector('.days')?.textContent?.trim();

describe('DaysStepper (velista 0231)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('steps by one day', () => {
    const { given, plus, minus, host } = render(10);
    expect(words(host)).toBe('list.reminder.days');

    plus.click();
    plus.click();
    minus.click();

    expect(given).toEqual([11, 12, 11]);
  });

  it('reads Choose with no value, and the first press gives a week', () => {
    const { given, plus, host } = render(null);
    expect(words(host)).toBe('list.reminder.choose');
    plus.click();
    expect(given).toEqual([7]);

    const other = render(null);
    other.minus.click();
    expect(other.given).toEqual([7]);
  });

  it('says nothing while the days are being read', () => {
    expect(words(render(null, { pending: true }).host)).toBe('');
  });

  it('stops at one day and at a year, and both ends keep the focus', () => {
    const least = render(1);
    least.minus.click();
    expect(least.given).toEqual([]);
    expect(least.minus.getAttribute('aria-disabled')).toBe('true');
    expect(least.minus.disabled).toBe(false);

    const most = render(365);
    most.plus.click();
    expect(most.given).toEqual([]);
    expect(most.plus.getAttribute('aria-disabled')).toBe('true');
  });

  it('repeats while a button is held, and the release adds no step', () => {
    const { given, plus } = render(10);
    plus.dispatchEvent(new Event('pointerdown'));
    jest.advanceTimersByTime(QUANTITY_HOLD_DELAY_MS + QUANTITY_HOLD_FIRST_MS);
    expect(given).toEqual([11, 12]);

    plus.dispatchEvent(new Event('pointerup'));
    plus.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    jest.advanceTimersByTime(5000);
    expect(given).toEqual([11, 12]);
  });

  it('disabled, takes both buttons out of the tab order and steps nothing', () => {
    const { given, host, plus, minus } = render(10, { disabled: true });
    plus.click();

    expect(given).toEqual([]);
    expect(plus.disabled && minus.disabled).toBe(true);
    expect(host.classList).toContain('is-locked');
    expect(words(host)).toBe('list.reminder.days');
  });
});

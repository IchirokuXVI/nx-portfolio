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

  describe('the guards of a hold (velista 0193)', () => {
    /** An event with the fields the stepper reads, and whether it was prevented. */
    const send = (
      target: EventTarget,
      type: string,
      fields: Record<string, unknown> = {}
    ): boolean => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 7, isPrimary: true, button: 0 });
      Object.assign(event, fields);
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const click = (button: HTMLElement) =>
      button.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    const placed = (button: HTMLElement) => {
      button.getBoundingClientRect = () =>
        ({ left: 100, right: 148, top: 200, bottom: 248 }) as DOMRect;
    };

    it.each(['mouse', 'pen'])(
      'steps nothing for a %s press released off the button',
      (pointerType) => {
        const { given, plus } = render(10);
        placed(plus);
        const at = { pointerType, clientX: 120, clientY: 220 };
        send(plus, 'pointerdown', at);
        send(plus, 'pointerup', { ...at, clientY: 300 });
        click(plus);
        expect(given).toEqual([]);

        // The next press is a new one.
        send(plus, 'pointerdown', at);
        send(plus, 'pointerup', at);
        click(plus);
        expect(given).toEqual([11]);
      }
    );

    it('steps for a touch whose lift lands past the button', () => {
      const { given, plus } = render(10);
      placed(plus);
      const at = { pointerType: 'touch', clientX: 146, clientY: 246 };
      send(plus, 'pointerdown', at);
      send(plus, 'pointerup', { ...at, clientX: 152 });
      click(plus);
      expect(given).toEqual([11]);
    });

    it('cancels a touch move once the hold repeated, and only then', () => {
      const { plus, minus } = render(10);
      send(plus, 'pointerdown');
      expect(send(plus, 'touchmove')).toBe(false);

      jest.advanceTimersByTime(QUANTITY_HOLD_DELAY_MS);
      expect(send(plus, 'touchmove')).toBe(true);
      expect(send(minus, 'touchmove')).toBe(false);

      send(plus, 'pointerup');
      expect(send(plus, 'touchmove')).toBe(false);
    });

    it('listens for touches non passive, and stops when it goes away', () => {
      const added = jest.spyOn(HTMLElement.prototype, 'addEventListener');
      const removed = jest.spyOn(HTMLElement.prototype, 'removeEventListener');
      try {
        const { fixture } = render(10);
        const touch = (calls: unknown[][]) =>
          calls.filter(([type]) => String(type).startsWith('touch'));
        const adds = touch(added.mock.calls);
        expect(adds.map(([type, , options]) => [type, options])).toEqual([
          ['touchstart', { passive: false }],
          ['touchmove', { passive: false }],
          ['touchstart', { passive: false }],
          ['touchmove', { passive: false }],
        ]);
        fixture.destroy();
        expect(touch(removed.mock.calls).map(([, fn]) => fn)).toEqual(
          adds.map(([, fn]) => fn)
        );
      } finally {
        added.mockRestore();
        removed.mockRestore();
      }
    });

    it.each(['pointerup', 'pointercancel', 'destroy'])(
      'selects no text during a hold, until %s',
      (end) => {
        const { fixture, plus } = render(10);
        expect(send(document.body, 'selectstart')).toBe(false);
        send(plus, 'pointerdown');
        expect(send(document.body, 'selectstart')).toBe(true);

        if (end === 'destroy') {
          fixture.destroy();
        } else {
          send(plus, end);
        }
        expect(send(document.body, 'selectstart')).toBe(false);
      }
    );

    it('clears a selection the hold made, and keeps one from before', () => {
      const { plus } = render(10);
      const text = document.createElement('p');
      text.textContent = 'Milk';
      document.body.appendChild(text);
      const select = () => {
        const range = document.createRange();
        range.selectNodeContents(text);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
      };
      try {
        send(plus, 'pointerdown');
        select();
        send(plus, 'pointerup');
        expect(document.getSelection()?.toString()).toBe('');

        select();
        send(plus, 'pointerdown');
        send(plus, 'pointerup');
        expect(document.getSelection()?.toString()).toBe('Milk');
      } finally {
        document.getSelection()?.removeAllRanges();
        text.remove();
      }
    });

    it('keeps the guards of the first finger when a second one lifts', () => {
      const { given, plus, minus } = render(10);
      const second = { pointerId: 8, isPrimary: false };
      send(plus, 'pointerdown');
      jest.advanceTimersByTime(QUANTITY_HOLD_DELAY_MS);
      send(minus, 'pointerdown', second);
      send(minus, 'pointerup', second);
      click(minus);
      expect(send(plus, 'touchmove')).toBe(true);

      send(plus, 'pointerup');
      click(plus);
      expect(given).toEqual([11]);
    });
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

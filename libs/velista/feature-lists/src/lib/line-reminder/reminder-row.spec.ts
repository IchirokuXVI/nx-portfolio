import type { LineReminder } from '@portfolio/velista/models';
import { reminderRow, spanOfDays } from './reminder-row';

const AUTOMATIC = { enabled: true, days: null, amount: null };

const CALCULATED: LineReminder = {
  calculatedDays: 10,
  calculatedAmount: 2,
  purchases: 4,
  daysSinceBought: 3,
  stopped: false,
};

function row(overrides: Partial<Parameters<typeof reminderRow>[0]> = {}) {
  return reminderRow({
    setting: AUTOMATIC,
    calculated: CALCULATED,
    unit: 'UNIT',
    locale: 'es',
    ...overrides,
  });
}

const days = (count: number) => ({
  key: 'list.reminder.days',
  args: { count },
});
const BY_HAND = { key: 'list.reminder.byHand', args: {} };

describe('reminderRow (velista 0231, criterion 1)', () => {
  it('automatic: the calculated time and amount, and nothing under them', () => {
    expect(row()).toEqual({ value: days(10), amount: '2', detail: null });
  });

  it('either value chosen: says it was chosen by hand', () => {
    expect(row({ setting: { ...AUTOMATIC, days: 14 } })).toEqual({
      value: days(14),
      amount: '2',
      detail: BY_HAND,
    });
    expect(row({ setting: { ...AUTOMATIC, amount: 3 } })).toEqual({
      value: days(10),
      amount: '3',
      detail: BY_HAND,
    });
  });

  it('off: never, whatever was chosen', () => {
    expect(row({ setting: { enabled: false, days: 14, amount: 3 } })).toEqual({
      value: { key: 'list.reminder.never', args: {} },
      amount: null,
      detail: null,
    });
  });

  it('automatic and stopped: since when, unless a time was chosen', () => {
    const calculated = { ...CALCULATED, stopped: true, daysSinceBought: 125 };

    expect(row({ calculated })).toEqual({
      value: { key: 'list.reminder.stopped', args: {} },
      amount: null,
      detail: {
        key: 'list.reminder.stoppedSince',
        args: { when: '4 meses' },
      },
    });
    expect(
      row({ calculated, setting: { ...AUTOMATIC, days: 14 } }).value
    ).toEqual(days(14));
  });

  it('automatic with no calculated time: choose, and why', () => {
    expect(
      row({ calculated: { ...CALCULATED, calculatedDays: null } })
    ).toEqual({
      value: { key: 'list.reminder.choose', args: {} },
      amount: null,
      detail: { key: 'list.reminder.fewShort', args: {} },
    });
  });

  it('only the amount chosen and no time: choose, with the amount and who chose it', () => {
    expect(
      row({
        unit: 'GRAM',
        setting: { ...AUTOMATIC, amount: 500 },
        calculated: { ...CALCULATED, calculatedDays: null },
      })
    ).toEqual({
      value: { key: 'list.reminder.choose', args: {} },
      amount: expect.stringMatching(/^500\sg$/),
      detail: BY_HAND,
    });
  });

  it('only the amount chosen on a stopped line: still says it stopped', () => {
    expect(
      row({
        setting: { ...AUTOMATIC, amount: 3 },
        calculated: { ...CALCULATED, stopped: true, daysSinceBought: 125 },
      })
    ).toEqual({
      value: { key: 'list.reminder.stopped', args: {} },
      amount: null,
      detail: {
        key: 'list.reminder.stoppedSince',
        args: { when: '4 meses' },
      },
    });
  });

  it('shows the time alone on a line that was never bought', () => {
    expect(
      row({
        setting: { ...AUTOMATIC, days: 14 },
        calculated: {
          ...CALCULATED,
          calculatedDays: null,
          calculatedAmount: null,
        },
      })
    ).toEqual({ value: days(14), amount: null, detail: BY_HAND });
  });

  it('while the read is out, says what the line alone can say', () => {
    const calculated = undefined;

    expect(row({ calculated })).toEqual({
      value: null,
      amount: null,
      detail: null,
    });
    expect(row({ calculated, setting: { ...AUTOMATIC, days: 14 } })).toEqual({
      value: days(14),
      amount: null,
      detail: BY_HAND,
    });
    expect(
      row({ calculated, setting: { ...AUTOMATIC, enabled: false } }).value?.key
    ).toBe('list.reminder.never');
  });

  it('draws a line of an older gateway as automatic (criterion 8)', () => {
    expect(row({ setting: undefined })).toEqual(row());
  });

  it('writes the amount with its unit', () => {
    expect(
      row({ unit: 'GRAM', setting: { ...AUTOMATIC, amount: 500 } }).amount
    ).toMatch(/^500\sg$/);
  });
});

describe('spanOfDays', () => {
  it('says the largest unit that fits, in the words of the locale', () => {
    expect(spanOfDays(1, 'en')).toBe('1 day');
    expect(spanOfDays(13, 'en')).toBe('13 days');
    expect(spanOfDays(45, 'en')).toBe('6 weeks');
    expect(spanOfDays(400, 'es')).toBe('1 año');
  });

  it.each([
    [59, '8 semanas'],
    [60, '2 meses'],
    [61, '2 meses'],
    [91, '3 meses'],
    [364, '11 meses'],
    [365, '1 año'],
  ])('never says less for more days: %i', (days, span) => {
    expect(spanOfDays(days, 'es')).toBe(span);
  });

  it('falls back on the runtime locale for a tag Intl refuses', () => {
    expect(typeof spanOfDays(20, 'not a locale!!')).toBe('string');
  });
});

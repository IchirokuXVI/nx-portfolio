import {
  AUTOMATIC_REMINDER,
  type LineReminder,
  type LineReminderRowVm,
  type LineReminderSetting,
  type LineUnit,
  type ReminderWords,
} from '@portfolio/velista/models';
import { formatAmount } from '@portfolio/velista/platform';

export interface ReminderRowInput {
  /** What a person chose, from the line. */
  readonly setting: LineReminderSetting | undefined;
  /** What the server calculated, or undefined while nothing has answered. */
  readonly calculated: LineReminder | undefined;
  readonly unit: LineUnit;
  readonly locale: string;
}

/**
 * The row "Remind every" of the line sheet and the line page (velista `0231`, section
 * 2). One function, so the two screens cannot say two things about one line.
 *
 * In this order: switched off, stopped, a time, and no time at all. A chosen amount
 * does not hide that the line stopped, or that it has no time: the row is about when.
 * With no time it is drawn after "Choose", so the choice is still seen.
 *
 * While the read is out it says only what the line itself can: a chosen time and
 * amount, "Never", and nothing in place of a number that is still on its way.
 */
export function reminderRow(input: ReminderRowInput): LineReminderRowVm {
  const setting = { ...AUTOMATIC_REMINDER, ...input.setting };
  const { calculated } = input;

  if (!setting.enabled) {
    return { value: words('list.reminder.never'), amount: null, detail: null };
  }

  const byHand =
    setting.days !== null || setting.amount !== null
      ? words('list.reminder.byHand')
      : null;
  const days = setting.days ?? calculated?.calculatedDays ?? null;

  if (setting.days === null && calculated?.stopped === true) {
    return {
      value: words('list.reminder.stopped'),
      amount: null,
      detail:
        calculated.daysSinceBought === null
          ? null
          : words('list.reminder.stoppedSince', {
              when: spanOfDays(calculated.daysSinceBought, input.locale),
            }),
    };
  }

  const written = (amount: number | null) =>
    amount === null ? null : formatAmount(amount, input.unit, input.locale);

  if (days === null) {
    return calculated === undefined
      ? { value: null, amount: null, detail: byHand }
      : {
          value: words('list.reminder.choose'),
          amount: written(setting.amount),
          detail: byHand ?? words('list.reminder.fewShort'),
        };
  }

  return {
    value: words('list.reminder.days', { count: days }),
    amount: written(setting.amount ?? calculated?.calculatedAmount ?? null),
    detail: byHand,
  };
}

/**
 * How long some days are, in the largest unit that says it: "12 days", "6 weeks", "4
 * months", "1 year". `Intl` writes the unit and its plural.
 *
 * The unit style of `NumberFormat` and not `RelativeTimeFormat`, because a language
 * can put its "ago" after the unit, and English does, so it cannot be cut off.
 *
 * Months are rounded and start at two, because 59 days are "8 weeks" and 60 must not
 * say less. They end at eleven, because the next one is the year.
 */
export function spanOfDays(days: number, locale: string): string {
  const [count, unit] =
    days < 14
      ? [days, 'day']
      : days < 60
        ? [Math.floor(days / 7), 'week']
        : days < 365
          ? [Math.min(11, Math.max(2, Math.round(days / 30.4))), 'month']
          : [Math.floor(days / 365), 'year'];
  const options: Intl.NumberFormatOptions = {
    style: 'unit',
    unit,
    unitDisplay: 'long',
  };
  try {
    return new Intl.NumberFormat(locale, options).format(count);
  } catch {
    // A tag `Intl` refuses falls back on the runtime's own locale.
    return new Intl.NumberFormat(undefined, options).format(count);
  }
}

function words(key: string, args: ReminderWords['args'] = {}): ReminderWords {
  return { key, args };
}

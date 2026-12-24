import { ValidationException } from '@portfolio/luna-shopper/platform';
import { applyLineReminder, lineReminderOf } from './line-reminder';
import { movesQuantityAlone, movesReminderAlone } from './line.service';

const CHOSEN = { remindEnabled: true, remindDays: 14, remindAmount: 2 };

describe('the reminder of a line (plan 0301, section 1)', () => {
  it('is automatic on a row with none of the columns', () => {
    expect(lineReminderOf({})).toEqual({
      enabled: true,
      days: null,
      amount: null,
    });
  });

  it('writes the keys it names and leaves the others', () => {
    const line = { ...CHOSEN };
    applyLineReminder(line, { enabled: false }, false);
    expect(line).toEqual({ ...CHOSEN, remindEnabled: false });
    applyLineReminder(line, { days: null }, false);
    expect(line).toEqual({
      remindEnabled: false,
      remindDays: null,
      remindAmount: 2,
    });
    applyLineReminder(line, undefined, false);
    expect(line.remindAmount).toBe(2);
  });

  it('loses its amount with a change of unit, and keeps one stated beside it', () => {
    const line = { ...CHOSEN };
    applyLineReminder(line, undefined, true);
    expect(line).toEqual({ ...CHOSEN, remindAmount: null });
    applyLineReminder(line, { amount: 500 }, true);
    expect(line.remindAmount).toBe(500);
  });

  it.each([
    null,
    14,
    { enabled: null },
    { enabled: 'false' },
    { days: 0 },
    { days: 366 },
    { days: 1.5 },
    { amount: 0 },
    { amount: 100000 },
  ])('refuses %j and writes nothing', (bad) => {
    const line = { ...CHOSEN };
    expect(() => applyLineReminder(line, bad as never, true)).toThrow(
      ValidationException
    );
    expect(line).toEqual(CHOSEN);
  });
});

describe('an edit that names the reminder', () => {
  it('moves the reminder alone only when it names no other field of the line', () => {
    const reminder = { days: 14 };
    expect(movesReminderAlone({ reminder })).toBe(true);
    expect(movesReminderAlone({ reminder, from: 1, reportExtra: true })).toBe(
      true
    );
    expect(movesReminderAlone({})).toBe(false);
    for (const other of [
      { content: 'Rye bread' },
      { quantity: 2 },
      { unit: 'GRAM' as const },
      { pieceEstimate: null },
      { itemIds: [] },
      { adoptItemIds: [] },
      { favoriteItemId: null },
      { preferredSupermarketId: null },
      { categoryId: null },
      { named: true },
    ]) {
      expect(movesReminderAlone({ reminder, ...other })).toBe(false);
    }
  });

  it('is not a quantity only edit', () => {
    expect(movesQuantityAlone({ quantity: 2, reminder: { days: 1 } })).toBe(
      false
    );
  });
});

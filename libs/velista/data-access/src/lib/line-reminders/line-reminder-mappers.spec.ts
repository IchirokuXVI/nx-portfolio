import { toLineReminder } from './line-reminder-mappers';

const WIRE = {
  lineId: 'line-1',
  calculatedDays: 10,
  calculatedAmount: 2,
  purchases: 4,
  daysSinceBought: 3,
  stopped: true,
};

describe('toLineReminder (velista 0231)', () => {
  it('maps the numbers of a line', () => {
    const { lineId: _lineId, ...numbers } = WIRE;

    expect(toLineReminder(WIRE)).toEqual(numbers);
  });

  it('reads a number it cannot use as one nobody calculated', () => {
    expect(
      toLineReminder({
        calculatedDays: 'ten',
        calculatedAmount: 0,
        daysSinceBought: -1,
        stopped: 'yes',
      })
    ).toEqual({
      calculatedDays: null,
      calculatedAmount: null,
      purchases: 0,
      daysSinceBought: null,
      stopped: false,
    });
  });

  it('refuses what is not a record', () => {
    expect(toLineReminder(null)).toBeNull();
    expect(toLineReminder('10 days')).toBeNull();
  });
});

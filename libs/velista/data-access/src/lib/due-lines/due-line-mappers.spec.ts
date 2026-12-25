import { toDueLine, toDueLines } from './due-line-mappers';

const PERIOD = {
  lineId: 'l-1',
  reason: 'PERIOD',
  periodDays: 7,
  chosen: false,
  daysSinceBought: 5,
  quantity: 2,
};

describe('due line mappers (velista 0089, test 1, and 0231)', () => {
  it('maps a row, calculated or chosen', () => {
    expect(toDueLine(PERIOD)).toEqual(PERIOD);
    expect(toDueLine({ ...PERIOD, chosen: true })?.chosen).toBe(true);
  });

  it('reads a server from before 0301 as a calculated time', () => {
    const { chosen: _chosen, ...old } = PERIOD;

    expect(toDueLine(old)?.chosen).toBe(false);
    expect(toDueLine({ ...PERIOD, chosen: 'yes' })?.chosen).toBe(false);
  });

  it('refuses a malformed row', () => {
    expect(toDueLine(null)).toBeNull();
    expect(toDueLine('l-1')).toBeNull();
    expect(toDueLine({ ...PERIOD, lineId: undefined })).toBeNull();
    expect(toDueLine({ ...PERIOD, lineId: '' })).toBeNull();
    // A reason without its period cannot say why the line is due.
    expect(toDueLine({ ...PERIOD, periodDays: null })).toBeNull();
    expect(toDueLine({ ...PERIOD, periodDays: 0 })).toBeNull();
  });

  it('drops a row whose reason it does not know, whatever its numbers', () => {
    expect(toDueLine({ ...PERIOD, reason: 'SEASONAL' })).toBeNull();
    expect(toDueLine({ ...PERIOD, reason: undefined })).toBeNull();
  });

  it('never adds less than one, and reads no day count as today', () => {
    const mapped = toDueLine({
      ...PERIOD,
      quantity: 0,
      daysSinceBought: 'soon',
    });

    expect(mapped?.quantity).toBe(1);
    expect(mapped?.daysSinceBought).toBe(0);
  });

  it('drops a malformed row and keeps the answer', () => {
    expect(
      toDueLines({
        items: [PERIOD, { reason: 'PERIOD' }, { ...PERIOD, lineId: 'l-2' }],
      }).map((line) => line.lineId)
    ).toEqual(['l-1', 'l-2']);
    expect(toDueLines(null)).toEqual([]);
    expect(toDueLines({ items: 'none' })).toEqual([]);
  });
});

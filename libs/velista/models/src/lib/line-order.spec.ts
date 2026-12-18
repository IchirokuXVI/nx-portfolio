import {
  compareLineOrder,
  inLineOrder,
  joinedNow,
  joinsList,
  type OrderedLine,
} from './line-order';

function line(
  id: string,
  joinedAt: string,
  approvalStatus: OrderedLine['approvalStatus'] = 'APPROVED'
): OrderedLine {
  return { id, joinedAt: new Date(joinedAt), approvalStatus };
}

const ids = (lines: readonly OrderedLine[]) => lines.map((one) => one.id);

describe('compareLineOrder (velista 0223, test 2)', () => {
  it('draws the line that joined most recently first', () => {
    const lines = [
      line('old', '2026-12-01T10:00:00.000Z'),
      line('new', '2026-12-18T10:00:00.000Z'),
      line('mid', '2026-12-10T10:00:00.000Z'),
    ];

    expect(ids(inLineOrder(lines))).toEqual(['new', 'mid', 'old']);
  });

  it('draws a rejected line last, however recently it joined', () => {
    const lines = [
      line('rejected', '2026-12-18T10:00:00.000Z', 'REJECTED'),
      line('old', '2026-12-01T10:00:00.000Z'),
    ];

    expect(ids(inLineOrder(lines))).toEqual(['old', 'rejected']);
  });

  it('breaks a tie on the time by id, descending, as the server does', () => {
    const at = '2026-12-18T10:00:00.000Z';
    const lines = [line('a', at), line('c', at), line('b', at)];

    expect(ids(inLineOrder(lines))).toEqual(['c', 'b', 'a']);
    expect(compareLineOrder(line('a', at), line('a', at))).toBe(0);
  });

  it('draws a line a server before backend 0296 sent with no time last', () => {
    const lines = [
      line('unknown', new Date(0).toISOString()),
      line('known', '2026-12-01T10:00:00.000Z'),
    ];

    expect(ids(inLineOrder(lines))).toEqual(['known', 'unknown']);
  });
});

describe('joinedNow (velista 0223, target 4)', () => {
  const now = new Date('2026-12-18T10:00:00.000Z');

  it('is now when every line joined before now', () => {
    expect(
      joinedNow([line('a', '2026-12-18T09:00:00.000Z')], now).toISOString()
    ).toBe(now.toISOString());
  });

  it('is one millisecond past the newest line when that line is ahead of the clock', () => {
    expect(
      joinedNow([line('a', '2026-12-18T10:01:00.000Z')], now).toISOString()
    ).toBe('2026-12-18T10:01:00.001Z');
  });

  it('is now on an empty list', () => {
    expect(joinedNow([], now).toISOString()).toBe(now.toISOString());
  });
});

describe('joinsList (velista 0223, target 5)', () => {
  it('is true only from 0 or less to above 0', () => {
    expect(joinsList(0, 1)).toBe(true);
    expect(joinsList(-1, 2)).toBe(true);
    expect(joinsList(1, 2)).toBe(false);
    expect(joinsList(0, 0)).toBe(false);
    expect(joinsList(2, 0)).toBe(false);
  });
});

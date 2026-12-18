import { batchJoinedAt, joinsList, markJoin } from './line-joins';

/**
 * The rule of what joins a list (backend plan 0296, targets 2 and 3). Every
 * write that asks for a line calls it; the order it gives is proven against
 * Postgres in `line-joins-list.integration.spec.ts`.
 */
describe('what joins a list (backend plan 0296)', () => {
  it('joins on a raise from 0 or less to above 0, and on nothing else', () => {
    expect(joinsList(0, 1)).toBe(true);
    expect(joinsList(-1, 3)).toBe(true);
    expect(joinsList(1, 2)).toBe(false);
    expect(joinsList(2, 0)).toBe(false);
    expect(joinsList(0, 0)).toBe(false);
  });

  it('sets the time only when the write joins', () => {
    const was = new Date('2026-01-01T00:00:00.000Z');
    const now = new Date('2026-12-18T10:00:00.000Z');
    const line = { joinedAt: was };

    markJoin(line, 1, 2, now);
    expect(line.joinedAt).toBe(was);
    markJoin(line, 0, 1, now);
    expect(line.joinedAt).toBe(now);
  });

  it('gives a batch the order it was given, the first line newest', () => {
    const now = new Date('2026-12-18T10:00:00.000Z');
    const times = [0, 1, 2].map((index) =>
      batchJoinedAt(now, index, 3).getTime()
    );
    expect(times).toEqual([
      now.getTime() + 2,
      now.getTime() + 1,
      now.getTime(),
    ]);
  });
});

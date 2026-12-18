import { Injectable, signal } from '@angular/core';

/**
 * One queue of writes for each line the line sheet changes (velista `0221`, target 9).
 *
 * The next write starts after the answer of the one before it, and reads the line at
 * that moment. Two writes to one line must not overlap: `LineStore.updateLine` and
 * `_write` put the whole line back as it was before a write that fails, so a failed
 * rename that overlapped an amount would also undo the amount, and a version two steps
 * ahead reads as a change by somebody else.
 *
 * At the root and not in the sheet, because it outlives the sheet: a close with a name
 * and an amount pending sends both, in order, after the component is gone. It holds
 * nothing but the chains of promises, so it needs nothing injected; each write is a
 * closure over the store the sheet was given.
 *
 * `providedIn: 'root'` against velista rule D5 on purpose: it must outlive the sheet
 * and the injector of the route it opened under, and it is not a data access
 * implementation, so it has no token, no fake and no configuration to reach.
 *
 * It knows only the writes handed to it. A write the store already has out for
 * somebody else, such as a row's open run written as the row opens the sheet, is
 * waited for by the sheet, which asks the store before each write it hands here.
 */
@Injectable({ providedIn: 'root' })
export class LineWriteQueue {
  private readonly _tails = new Map<string, Promise<void>>();
  private readonly _counts = signal<ReadonlyMap<string, number>>(new Map());

  /**
   * Run `write` once every write queued before it on this line has its answer, and
   * hand its answer on. A write that throws does not stop the ones after it.
   */
  run<T>(lineId: string, write: () => Promise<T>): Promise<T> {
    const before = this._tails.get(lineId) ?? Promise.resolve();
    this._count(lineId, 1);
    const answer = before.then(write);
    const tail = answer.then(
      () => undefined,
      () => undefined
    );
    this._tails.set(lineId, tail);
    void tail.then(() => {
      this._count(lineId, -1);
      if (this._tails.get(lineId) === tail) {
        this._tails.delete(lineId);
      }
    });
    return answer;
  }

  /** Whether a write of this line is queued or out. A signal read. */
  busy(lineId: string): boolean {
    return (this._counts().get(lineId) ?? 0) > 0;
  }

  /** Resolves once no write of this line is queued or out, however many join meanwhile. */
  async idle(lineId: string): Promise<void> {
    for (
      let tail = this._tails.get(lineId);
      tail !== undefined;
      tail = this._tails.get(lineId)
    ) {
      await tail;
      // The count drops in a callback queued after the tail resolves.
      await Promise.resolve();
    }
  }

  private _count(lineId: string, by: number): void {
    this._counts.update((current) => {
      const next = new Map(current);
      const count = (next.get(lineId) ?? 0) + by;
      if (count > 0) {
        next.set(lineId, count);
      } else {
        next.delete(lineId);
      }
      return next;
    });
  }
}

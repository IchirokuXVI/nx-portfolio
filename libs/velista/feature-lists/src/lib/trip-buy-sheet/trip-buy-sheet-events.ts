import { Injectable } from '@angular/core';

/** What the page under the sheet of an old buy hears from it (velista `0222`). */
export interface TripBuySheetListener {
  /** The line was raised: the page says how many are on the list now. */
  added(lineId: string): void;
  /** The raise failed and the line is back where it was: the page says why. */
  failed(lineId: string, error: unknown): void;
}

/**
 * The sheet of an old buy telling the list page what its add came to (target 15).
 *
 * The answer can come after the sheet has closed, so the page, which stays, says it
 * in its own polite region and its own error notice, as it does for a due row. Plain
 * calls, as `LineSheetEvents` makes them: a sheet with no page listening tells nobody.
 */
@Injectable({ providedIn: 'root' })
export class TripBuySheetEvents {
  private readonly _listeners = new Set<TripBuySheetListener>();

  /** Listen until the returned function is called. */
  listen(listener: TripBuySheetListener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  added(lineId: string): void {
    for (const listener of [...this._listeners]) {
      listener.added(lineId);
    }
  }

  failed(lineId: string, error: unknown): void {
    for (const listener of [...this._listeners]) {
      listener.failed(lineId, error);
    }
  }
}

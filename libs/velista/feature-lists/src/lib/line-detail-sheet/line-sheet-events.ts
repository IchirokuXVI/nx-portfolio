import { Injectable } from '@angular/core';
import type { Line } from '@portfolio/velista/models';

/**
 * How the amount the sheet wrote as it closed ended (velista `0219`): accepted and
 * lowered to 0 from above, accepted otherwise, or failed, with the line as the
 * sheet last held it, so the page can name it even when the store has let it go.
 */
export type CloseWriteOutcome =
  | { readonly state: 'lowered' }
  | { readonly state: 'kept' }
  | {
      readonly state: 'failed';
      readonly line: Line;
      /** What the write failed with, for the page's words (plan 0228). */
      readonly error: unknown;
    };

/** What the page under a line's sheet hears from it (velista `0192`). */
export interface LineSheetListener {
  /** A save from the sheet was accepted and took the line from above 0 to 0 or less. */
  lowered(lineId: string): void;
  /**
   * The sheet is closing with a changed amount it is writing (velista `0219`). Said
   * before {@link closed}, and {@link closeWritten} follows once the answer is in.
   */
  closing(lineId: string): void;
  /** The sheet went away, however it closed. */
  closed(lineId: string): void;
  /** The write a closing sheet started has its answer, after the sheet is gone. */
  closeWritten(lineId: string, outcome: CloseWriteOutcome): void;
}

/**
 * The line sheet telling the list page under it what it did (velista `0192`, owner
 * ruling of 2026-11-16): a save that lowered the line to 0 is said on the page, and
 * focus that went back to the line's row when the sheet closed goes where it goes for
 * any row that left. Since velista `0219` it also tells the page about the amount it
 * wrote as it closed, whose answer comes when the sheet is gone.
 *
 * Plain calls rather than a signal, because two saves in one turn are two events and
 * a signal would keep only the last. A sheet with no page listening, over the line
 * page for example, tells nobody.
 */
@Injectable({ providedIn: 'root' })
export class LineSheetEvents {
  private readonly _listeners = new Set<LineSheetListener>();

  /** Listen until the returned function is called. */
  listen(listener: LineSheetListener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  lowered(lineId: string): void {
    for (const listener of [...this._listeners]) {
      listener.lowered(lineId);
    }
  }

  closing(lineId: string): void {
    for (const listener of [...this._listeners]) {
      listener.closing(lineId);
    }
  }

  closed(lineId: string): void {
    for (const listener of [...this._listeners]) {
      listener.closed(lineId);
    }
  }

  closeWritten(lineId: string, outcome: CloseWriteOutcome): void {
    for (const listener of [...this._listeners]) {
      listener.closeWritten(lineId, outcome);
    }
  }
}

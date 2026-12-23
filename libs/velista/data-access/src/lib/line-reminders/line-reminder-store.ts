import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import {
  sameReminder,
  type LineReminder,
  type LineReminderSetting,
} from '@portfolio/velista/models';
import { ConnectionState, onEdge } from '@portfolio/velista/platform';
import {
  REALTIME_CLIENT,
  type RealtimeClientI,
} from '../realtime/realtime-client';
import {
  LINE_REMINDER_SERVICE,
  type LineReminderServiceI,
} from './line-reminder-service';

/** One line on a screen, and how many screens draw it. */
interface Watched {
  readonly listId: string;
  screens: number;
  /** The reminder of its last event, or undefined when no event says what it is. */
  seen?: LineReminderSetting;
}

/**
 * What the server calculated for the lines on screen (velista `0231`, section 1).
 *
 * A screen {@link watch}es its line while it is drawn: the line is read when the screen
 * opens and again after every `line.settled` of it, because a buy is what moves both
 * numbers. It is read again too when a line event changes its `reminder`: the server
 * never says that a line with chosen days stopped, so the answer depends on the choice,
 * and the event follows the committed write. A line whose reminder was not seen yet is
 * read for, because nothing says it did not change. What was held stays on screen while
 * a read runs, so the pane opened from a row draws its numbers at once.
 *
 * A failed read says nothing. What is held stays, and with nothing held the row draws
 * what the line itself can say.
 */
@Injectable()
export class LineReminderStore {
  private readonly _service = inject<LineReminderServiceI>(
    LINE_REMINDER_SERVICE
  );
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);

  private readonly _held = signal<ReadonlyMap<string, LineReminder>>(new Map());
  private readonly _failed = signal<ReadonlySet<string>>(new Set());

  private readonly _watched = new Map<string, Watched>();
  /** The newest read of each line, so a slower one before it is dropped. */
  private readonly _reads = new Map<string, number>();
  private _read = 0;

  constructor() {
    const subscription = this._realtime.events.subscribe((event) => {
      if (event.type === 'line.settled') {
        this._moved(event.line.id);
      } else if (event.type === 'line.updated') {
        this._edited(event.line.id, event.line.reminder);
      }
    });
    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());

    // A settle broadcast while the socket was down never arrived (velista `0169`), and
    // a first read that failed is retried by a recovered connection (plan 0214).
    onEdge(this._realtime.reconnects, () => this._caughtUp());
    onEdge(inject(ConnectionState).recoveries, () => this._caughtUp());
  }

  /** What was calculated for a line, or undefined while nothing has answered. */
  of(lineId: string): LineReminder | undefined {
    return this._held().get(lineId);
  }

  /** Whether the last read of a line that holds nothing failed. */
  failed(lineId: string): boolean {
    return this._failed().has(lineId) && !this._held().has(lineId);
  }

  /** A screen draws this line: read it, and keep it current until the answer is called. */
  watch(listId: string, lineId: string): () => void {
    const held = this._watched.get(lineId);
    if (held === undefined) {
      this._watched.set(lineId, { listId, screens: 1 });
    } else {
      held.screens += 1;
    }
    void this._load(listId, lineId);

    return () => {
      const watched = this._watched.get(lineId);
      if (watched !== undefined && (watched.screens -= 1) === 0) {
        this._watched.delete(lineId);
      }
    };
  }

  /** A line on screen was edited: read it when the edit changed its reminder. */
  private _edited(lineId: string, reminder: LineReminderSetting): void {
    const watched = this._watched.get(lineId);
    if (watched === undefined) {
      return;
    }
    const changed =
      watched.seen === undefined || !sameReminder(watched.seen, reminder);
    watched.seen = reminder;
    if (changed) {
      void this._load(watched.listId, lineId);
    }
  }

  /** The numbers of a line moved: read it if it is on screen, else forget it. */
  private _moved(lineId: string): void {
    const watched = this._watched.get(lineId);
    if (watched !== undefined) {
      void this._load(watched.listId, lineId);
      return;
    }
    this._reads.delete(lineId);
    this._held.update((held) => {
      const next = new Map(held);
      next.delete(lineId);
      return next;
    });
  }

  private _caughtUp(): void {
    // An event missed meanwhile may have changed a reminder.
    for (const watched of this._watched.values()) {
      watched.seen = undefined;
    }
    for (const lineId of new Set([
      ...this._held().keys(),
      ...this._watched.keys(),
    ])) {
      this._moved(lineId);
    }
  }

  private async _load(listId: string, lineId: string): Promise<void> {
    const read = (this._read += 1);
    this._reads.set(lineId, read);
    try {
      const reminder = await this._service.getReminder(listId, lineId);
      if (this._reads.get(lineId) === read) {
        this._held.update((held) => new Map(held).set(lineId, reminder));
        this._setFailed(lineId, false);
      }
    } catch {
      if (this._reads.get(lineId) === read) {
        this._setFailed(lineId, true);
      }
    }
  }

  private _setFailed(lineId: string, failed: boolean): void {
    if (this._failed().has(lineId) === failed) {
      return;
    }
    this._failed.update((current) => {
      const next = new Set(current);
      if (failed) {
        next.add(lineId);
      } else {
        next.delete(lineId);
      }
      return next;
    });
  }
}

import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  type Signal,
  untracked,
} from '@angular/core';
import { BasketChangeStore, BasketStore } from '@portfolio/velista/data-access';
import { BrowserFacade } from '@portfolio/velista/platform';

/**
 * How long a change has to stay in front of somebody before it counts as read.
 *
 * A **display debounce** and not a rule about what is new, which is why a timer
 * is allowed here and nowhere else in velista `0093`: what is new is the
 * server's answer on the server's clock, and this only decides whether a screen
 * that drew it was looked at or scrolled past.
 *
 * A second and a half. Shorter, and a flick through the basket acknowledges
 * everything it passes; longer, and somebody who read the row and locked their
 * phone is told about it again tomorrow.
 */
export const CHANGE_SEEN_DWELL_MS = 1500;

/**
 * Decides when this viewer has really seen a change, and tells the server once
 * (velista `0093`, section 7).
 *
 * ## Provided by the page, not by the route
 *
 * A route's injector is never destroyed, so an acknowledger on the route would
 * outlive the basket page with a timer running and an observer's worth of state
 * about rows that are not on screen any more. This is in `BasketPage.providers`,
 * so it dies with the page and its `DestroyRef` really fires.
 *
 * ## Three conditions, and all three at once
 *
 * The document is visible, **and** either a marked row is on screen or the
 * changes sheet is drawing entries, **and** both have been true for
 * {@link CHANGE_SEEN_DWELL_MS}. Anything less sends nothing, which is the safe
 * way to be wrong in every case: a mark that stays is a tag somebody reads
 * twice, and a mark cleared too early is the one thing they opened the screen
 * to find out about, gone.
 *
 * The rows and the sheet each count their own dwell. The one of the sheet starts
 * when the sheet draws its entries and ends with it, so a row that was on screen
 * before never lends the sheet its time.
 *
 * No dwell of the rows starts behind the open sheet, which covers them: a row that
 * is marked there starts its dwell when the sheet closes. One that was already
 * counting when the sheet opened goes on, and closing the sheet starts nothing for
 * a row that had its dwell before.
 *
 * ## It never runs from a refetch
 *
 * A read caused by the socket, by a reconnect or by the app resuming changes
 * what is drawn and nothing else. It is the intersection and the visibility
 * that decide, afterwards, whether a person saw it. Nothing here subscribes to
 * a read.
 *
 * ## What it sends is an id, never a time
 *
 * `through` is the newest change that was **rendered** when the dwell ended, so
 * a change that arrives between the render and the request stays unseen. A
 * cursor in this product never carries a timestamp (backend `0130`, section
 * 13).
 */
@Injectable()
export class ChangeAcknowledger {
  private readonly _browser = inject(BrowserFacade);
  private readonly _basket = inject(BasketStore);
  private readonly _changes = inject(BasketChangeStore);

  /**
   * The marked rows currently on screen, by element.
   *
   * Keyed rather than counted, because two rows reporting independently cannot
   * keep a bare counter honest: a row destroyed by a refetch reports itself
   * gone after its replacement has reported itself here, and a counter would
   * drift negative or stick above zero.
   */
  private readonly _rowsOnScreen = new Set<object>();

  /** {@link _rowsOnScreen}'s size, as its dwell reads it. */
  private readonly _rowCount = signal(0);

  /** How many entries the changes sheet has drawn, or zero when it is shut. */
  private readonly _sheetEntries = signal(0);

  constructor() {
    this._dwellOn(
      this._rowCount,
      () => null,
      computed(() => this._sheetEntries() > 0)
    );
    // The sheet's own first entry, because that is the newest thing the reader is
    // actually looking at.
    this._dwellOn(
      this._sheetEntries,
      () => this._changes.changes()[0]?.id ?? null
    );
  }

  /** A marked row came into view, or left it. */
  reportRowSeen(key: object, onScreen: boolean): void {
    if (onScreen) {
      this._rowsOnScreen.add(key);
    } else {
      this._rowsOnScreen.delete(key);
    }
    this._rowCount.set(this._rowsOnScreen.size);
  }

  /**
   * The changes sheet said how many entries it is drawing. Zero when it shuts.
   *
   * The sheet reports rather than being asked, because "is the sheet open" is a
   * router fact this class has no business reading, and "has it drawn anything"
   * is not a router fact at all: a sheet loading or showing its empty state has
   * put no change in front of anybody.
   */
  reportSheetEntries(count: number): void {
    this._sheetEntries.set(count);
  }

  /**
   * Count a dwell while `drawn` is above zero in a visible document, and send once
   * at the end of it. A count that moves after that starts the next one.
   *
   * While `covered` is true no dwell starts, and one that would have starts when it
   * ends. A dwell that is already counting goes on.
   */
  private _dwellOn(
    drawn: Signal<number>,
    newestDrawn: () => string | null,
    covered: Signal<boolean> = signal(false)
  ): void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** A dwell that `covered` kept from starting. */
    let owed = false;
    const cancel = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const start = () => {
      owed = false;
      // Already counting down. Restarting on every row that scrolls into view
      // would mean a slow scroll down a changed basket never reaches the end of
      // one dwell.
      timer ??= setTimeout(() => {
        timer = null;
        void this._send(newestDrawn());
      }, CHANGE_SEEN_DWELL_MS);
    };

    effect(() => {
      const count = drawn();
      if (!this._browser.visible() || count === 0) {
        cancel();
        owed = false;
        return;
      }
      // Untracked: the cover going away is the effect below, which starts only what
      // is owed. Here it would start one for rows that had theirs.
      if (untracked(covered)) {
        owed = timer === null;
        return;
      }
      start();
    });

    effect(() => {
      if (!covered() && owed) {
        start();
      }
    });

    inject(DestroyRef).onDestroy(cancel);
  }

  /**
   * Name the newest change that was on screen, and tell the server once.
   *
   * That is `newestDrawn` for the sheet. For the rows it is the basket read's own
   * `newestUnseenChangeId`, which is the id that goes with the marks the rows are
   * wearing.
   *
   * Nothing goes out when the server says nothing is unseen. There is no cursor
   * to move and the request would cost a basket read for no change.
   */
  private async _send(newestDrawn: string | null): Promise<void> {
    const basket = this._basket.basket();
    if (basket === null || basket.unseenChangeCount === 0) {
      return;
    }

    const through = newestDrawn ?? basket.newestUnseenChangeId;
    if (through === null) {
      return;
    }

    // The store refuses a `through` it has already sent and asks for the basket
    // again on success, so the marks and the count that come back are the
    // server's new answer rather than anything decided here.
    await this._changes.acknowledge(through);
  }
}

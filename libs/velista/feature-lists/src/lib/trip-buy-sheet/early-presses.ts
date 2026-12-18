import {
  DestroyRef,
  Directive,
  ElementRef,
  inject,
  Injectable,
} from '@angular/core';

/** How long the line sheet ignores presses after it opens from an old buy (target 19). */
export const EARLY_PRESS_WINDOW_MS = 400;

/** A swallowed press with no click after this long is over: a drag, or a cancel. */
const PRESS_OVER_MS = 1000;

/** How long a mark waits for the line sheet it announces, after which it is stale. */
const ARRIVAL_STALE_MS = 1000;

/**
 * The note that the next line sheet opens from the sheet of an old buy (velista
 * `0222`, target 19). "Ver la línea" marks it, then replaces its sheet; the line
 * sheet takes it once, as it is created.
 *
 * A note and not a router state or a query parameter, so that the line sheet's own
 * code, which another plan is rewriting, needs no more than one directive.
 */
@Injectable({ providedIn: 'root' })
export class LineSheetArrival {
  private _markedAt: number | null = null;

  /** The line sheet about to open comes from the sheet of an old buy. */
  mark(now = Date.now()): void {
    this._markedAt = now;
  }

  /** The navigation did not happen: nothing is arriving. */
  clear(): void {
    this._markedAt = null;
  }

  /** Whether this sheet arrived from an old buy. True once per mark. */
  take(now = Date.now()): boolean {
    const markedAt = this._markedAt;
    this._markedAt = null;
    return markedAt !== null && now - markedAt <= ARRIVAL_STALE_MS;
  }
}

/** Where a press starts. Everything that follows it belongs to the same press. */
const STARTS = ['pointerdown', 'mousedown', 'touchstart'] as const;
const FOLLOWS = ['pointerup', 'mouseup', 'touchend', 'click'] as const;

/**
 * A sheet that ignores every press that starts in its first 400 ms (velista `0222`,
 * target 19), when it opened from the sheet of an old buy.
 *
 * A double tap on "Ver la línea" lands its second tap on the line sheet, which is
 * taller, and on one of its controls. The press is swallowed in the capture phase on
 * the host, before any control under it hears it, with the click it would make.
 * Keys are not ignored: a keyboard press has no pointer start, so its click passes.
 *
 * A press is judged by where it starts: one that starts after the window is never cut,
 * and one that starts inside it is swallowed whole, even if it ends after.
 */
@Directive({ selector: '[libIgnoresEarlyPresses]' })
export class IgnoresEarlyPresses {
  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    if (!inject(LineSheetArrival).take()) {
      return;
    }

    const openedAt = performance.now();
    // The start of the press being swallowed. One touch fires a pointer, a touch and
    // a mouse start, the last after the finger lifts, so a press stays swallowed
    // until its click, or until it is plainly over without one.
    let swallowedAt: number | null = null;
    // The last start was a pointer start, so a touch start now is the same press.
    let afterPointerStart = false;

    const start = (event: Event): void => {
      const now = performance.now();
      const early = now - openedAt < EARLY_PRESS_WINDOW_MS;
      if (event.type === 'mousedown') {
        // A mouse start may be the late echo of a touch that began in the window.
        // A real mouse press fires its pointer start first, which ends any old one.
        if (swallowedAt !== null && now - swallowedAt > PRESS_OVER_MS) {
          swallowedAt = null;
        }
        if (swallowedAt === null && early) {
          swallowedAt = now;
        }
      } else if (event.type === 'touchstart' && afterPointerStart) {
        // The touch start of the pointer start just seen: judged with it.
        afterPointerStart = false;
      } else {
        // A new press. One that starts after the window is never cut, even when an
        // earlier press, a drag, ended with no click and is still being swallowed.
        swallowedAt = early ? now : null;
        afterPointerStart = event.type === 'pointerdown';
      }
      if (swallowedAt !== null) {
        swallow(event);
      }
    };
    const follow = (event: Event): void => {
      if (swallowedAt === null) {
        return;
      }
      // A click with no pointer start is a key: never ignored.
      if (event.type === 'click' && (event as MouseEvent).detail === 0) {
        return;
      }
      swallow(event);
      if (event.type === 'click') {
        swallowedAt = null;
      }
    };

    for (const type of STARTS) {
      host.addEventListener(type, start, { capture: true });
    }
    for (const type of FOLLOWS) {
      host.addEventListener(type, follow, { capture: true });
    }
    inject(DestroyRef).onDestroy(() => {
      for (const type of STARTS) {
        host.removeEventListener(type, start, { capture: true });
      }
      for (const type of FOLLOWS) {
        host.removeEventListener(type, follow, { capture: true });
      }
    });
  }
}

function swallow(event: Event): void {
  event.stopPropagation();
  // A touch start cannot be cancelled once passive, and need not be: the click that
  // would follow is swallowed on its own.
  if (event.cancelable && event.type !== 'touchstart') {
    event.preventDefault();
  }
}

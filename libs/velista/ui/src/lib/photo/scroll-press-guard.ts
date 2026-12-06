/**
 * Tells a tap on a control apart from a touch that was meant to scroll the page
 * under it.
 *
 * A browser already sends no `click` for a touch that turns into a scroll. Two
 * cases still get through, and on a list of rows that each hold a small control
 * they are what opens something by accident:
 *
 * - **A tap that stops a fling.** The page is still moving when the finger comes
 *   down. Some browsers treat that tap as a click on whatever is under it.
 * - **A press during which the page scrolled anyway**, from momentum or a scroll
 *   that some other code started.
 *
 * So a press is refused when the page scrolled within {@link SETTLE_MS} before the
 * finger came down, when anything scrolled between the finger coming down and the
 * click, or when the finger travelled more than {@link SLOP_PX} from where it came
 * down.
 *
 * Only touch and pen presses are checked. A mouse click never stops a fling, and a
 * click from the keyboard has no pointer behind it, so both always pass.
 */
export class ScrollPressGuard {
  private start: {
    x: number;
    y: number;
    at: number;
    scrolling: boolean;
  } | null = null;

  constructor(private readonly scrolls: ScrollClock) {}

  /** Call from the control's `pointerdown`. */
  down(event: PointerEvent): void {
    if (event.pointerType === 'mouse') {
      this.start = null;
      return;
    }
    const at = now();
    this.start = {
      x: event.clientX,
      y: event.clientY,
      at,
      scrolling: at - this.scrolls.last() < SETTLE_MS,
    };
  }

  /** Call from the control's `pointercancel`: the browser took the touch. */
  cancel(): void {
    this.start = null;
  }

  /** Whether a `click` is a real press. Forgets the press either way. */
  allows(event: MouseEvent): boolean {
    const start = this.start;
    this.start = null;
    // A click from the keyboard has a `detail` of 0 and no press of its own.
    if (start === null || event.detail === 0) {
      return true;
    }
    if (start.scrolling || this.scrolls.last() >= start.at) {
      return false;
    }
    return (
      Math.hypot(event.clientX - start.x, event.clientY - start.y) <= SLOP_PX
    );
  }
}

/** How long after the last scroll the page is taken to be still moving. */
export const SETTLE_MS = 150;

/** How far a finger may drift and still be tapping. */
export const SLOP_PX = 10;

/** When anything in a document last scrolled. */
export interface ScrollClock {
  last(): number;
}

const clocks = new WeakMap<Document, ScrollClock>();

/**
 * The scroll clock of a document: one capturing listener for the whole document,
 * added the first time a guard asks, so a list of a hundred rows adds one, not a
 * hundred. `scroll` does not bubble, but a capturing listener on the document
 * hears it from every scroll container.
 */
export function scrollClock(document: Document): ScrollClock {
  let clock = clocks.get(document);
  if (clock === undefined) {
    let last = Number.NEGATIVE_INFINITY;
    document.addEventListener(
      'scroll',
      () => {
        last = now();
      },
      { capture: true, passive: true }
    );
    clock = { last: () => last };
    clocks.set(document, clock);
  }
  return clock;
}

function now(): number {
  return performance.now();
}

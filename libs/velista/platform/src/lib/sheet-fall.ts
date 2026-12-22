import { inject, Injectable } from '@angular/core';
import {
  Router,
  type ActivatedRouteSnapshot,
  type CanDeactivateFn,
  type RouterStateSnapshot,
} from '@angular/router';
import { pageUnderSheet, SHEET_SEGMENT } from './sheet-path';

/**
 * What a sheet has to be able to do for its exit to be animated from the outside.
 *
 * Narrow on purpose. The registry lives here, in `platform`, and `SheetShell` lives in
 * `ui`; naming the component would point the dependency the wrong way round, and the
 * guard only ever needs to ask one thing.
 */
export interface FallingSheet {
  /**
   * Play the exit animation and resolve when the panel has landed.
   *
   * Resolves at once when there is nothing to play: the fall is already running, or
   * motion is off. Never rejects, because a guard that rejected would strand somebody
   * on a sheet they asked to leave.
   */
  fall(): Promise<void>;
}

/**
 * Which sheet is on screen, so a navigation away from it can wait for it to fall.
 *
 * Rule E1 (plan 0008) makes a sheet a child route, which is what gives the back button
 * something to pop, and plan 0011 gave the panel an exit animation by holding the
 * navigation back inside `SheetShell`. That only ever worked for the exits that start
 * **inside** the shell: Cancel, the scrim and Escape. Every other way out changed the
 * route first and the router destroyed the component before a frame could be drawn, so
 * the panel vanished rather than falling.
 *
 * That gap is not a corner: on a phone the system back gesture is the ordinary way to
 * close a bottom sheet, and a successful submit leaves through `SheetNavigation.leaveTo`.
 * Both were instant, which is what made the two entry sheets read as having no close
 * animation at all.
 *
 * So the shell registers itself here while it is on screen and {@link sheetFallGuard}
 * asks it to fall before letting any navigation off the sheet's route through. One
 * registration rather than a per component wiring: the guard has no way to reach the
 * shell from the routed container otherwise, and eleven containers would each have to
 * expose it.
 *
 * Only ever one sheet is registered, because only one sheet route is active at a time.
 * `release` checks identity before clearing so a sheet that is torn down after its
 * successor has registered cannot unregister the new one.
 */
@Injectable({ providedIn: 'root' })
export class OpenSheet {
  private readonly _router = inject(Router);

  private _current: FallingSheet | null = null;

  register(sheet: FallingSheet): void {
    this._current = sheet;
  }

  release(sheet: FallingSheet): void {
    if (this._current === sheet) {
      this._current = null;
    }
  }

  /** Where the app is now, which a sheet notes as it opens. For {@link uncoveredItsPage}. */
  url(): string {
    // Many specs render a sheet over a `Router` double that only navigates.
    return (this._router.url as string | undefined) ?? '';
  }

  /**
   * Whether a sheet that opened on `openedOn` and is gone now left the app on the page
   * it covered, so its opener may have the focus back (velista `0225`).
   *
   * Asked here because a `ui` component does not reach for the `Router` (rule D1).
   *
   * False on another page, also when the router kept the page component for it. False
   * on the very URL the sheet opened on, when that is a sheet's: its route is still up
   * and draws something else in place of the panel, as `CreateGroupSheet` does, so the
   * page is still covered. Another sheet over the same page answers true: it takes the
   * focus itself, and remembers the opener as the control it was opened from.
   */
  uncoveredItsPage(openedOn: string): boolean {
    const url = this.url();
    if (url === openedOn && url.includes(`/${SHEET_SEGMENT}/`)) {
      return false;
    }
    return pageUnderSheet(url) === pageUnderSheet(openedOn);
  }

  /**
   * Let the sheet on screen fall, and resolve when it has.
   *
   * Resolves at once when nothing is registered, which is the case for a sheet route
   * whose component renders something other than a panel: `CreateGroupSheet` swaps the
   * whole shell for `AccountLostPanel` when the guest account is spent, and leaving
   * that screen has no panel to animate.
   */
  async fall(): Promise<void> {
    await this._current?.fall();
  }
}

/**
 * Hold a navigation off a sheet route until the panel has finished falling.
 *
 * On every sheet route, and deliberately not on the pages: this is the one place that
 * knows a route is drawn as a panel that has to leave the screen before its component
 * is destroyed.
 *
 * It is a `canDeactivate` rather than anything in the component because the back button
 * is the case that matters, and by the time a component could react to a popstate the
 * router has already decided to destroy it. A guard is the only hook that runs early
 * enough to delay that, and delaying is all this does: it always allows.
 *
 * The exits that already animate cost nothing here. `SheetShell.requestDismiss` plays
 * the fall itself and only then navigates, so by the time the guard runs the panel is
 * already down and `fall()` resolves on the spot rather than playing a second one.
 *
 * `inject` is called before anything is awaited, which is not a style choice: a guard
 * runs in an injection context only until its first suspension, so resolving the
 * registry inside the promise chain would throw NG0203 on the back button and nowhere
 * else. Hence a `.then` rather than an `async` function.
 *
 * ## A navigation that stays on the sheet does not fall
 *
 * When the next URL matches the same sheet route with other parameters, the router
 * keeps the component and only its parameters change. Nothing is leaving, so there is
 * nothing to animate, and a fall there would leave the kept sheet down for good, with
 * its scrim still over the page. The detail sheet does this after a merge absorbs its
 * line: it follows the surviving line to that line's URL (velista plan 0083).
 */
export const sheetFallGuard: CanDeactivateFn<unknown> = (
  _component,
  currentRoute,
  _currentState,
  nextState
) => {
  const open = inject(OpenSheet);
  if (staysOnRoute(currentRoute, nextState)) {
    return Promise.resolve(true);
  }
  return open.fall().then(() => true);
};

/** Whether the next state still holds the route being left, which the router reuses. */
function staysOnRoute(
  current: ActivatedRouteSnapshot | undefined,
  next: RouterStateSnapshot | undefined
): boolean {
  const config = current?.routeConfig;
  if (config === undefined || config === null) {
    return false;
  }

  let snapshot: ActivatedRouteSnapshot | null = next?.root ?? null;
  while (snapshot !== null) {
    if (snapshot.routeConfig === config) {
      return true;
    }
    snapshot = snapshot.firstChild;
  }
  return false;
}

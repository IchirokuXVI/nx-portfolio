import { inject, Injectable } from '@angular/core';
import { BrowserFacade } from './browser-facade';
import { StorageKeys } from './storage-keys';

/** How long a press on an invite link's sign in still joins (velista `0216`). */
export const JOIN_INTENT_LIFETIME_MS = 30 * 60 * 1000;

/**
 * That a person pressed Google or "Sign in with email" on the page an invite link
 * opens, so that page may join for them when they come back signed in (velista `0216`,
 * target 5).
 *
 * **The only way the page joins without a press.** A chat app that opens the link to
 * draw its preview has no session and no record, and a crafted address cannot make a
 * signed in person join a group: the address carries nothing that says "join now",
 * and the record lives in this tab's `sessionStorage`, written by a press in this tab.
 *
 * It holds the token and the time and nothing else, and nothing else in the app keeps
 * the token. It is never logged.
 *
 * In `platform` rather than beside the page, because the Google flow leaves the page
 * and comes back through the sign in callback (`feature-auth`) or the native picker
 * (`data-access`), and both need to know where to land.
 */
@Injectable({ providedIn: 'root' })
export class JoinIntent {
  private readonly _browser = inject(BrowserFacade);

  /** Remember a press on this token, now. A second press replaces the first. */
  record(token: string): void {
    this._browser.writeSessionStorage(
      StorageKeys.joinIntent,
      JSON.stringify({ token, at: Date.now() })
    );
  }

  /**
   * The token of a record that is still fresh, or null. Removes nothing: the sign in
   * callback reads it to know where to land, and the page then spends it.
   */
  peek(): string | null {
    return this._fresh();
  }

  /**
   * Whether the page of this token should join now. Removes the record first, in
   * every case, so a reload or a second visit never joins again.
   */
  consume(token: string): boolean {
    const fresh = this._fresh();
    this._browser.removeSessionStorage(StorageKeys.joinIntent);
    return fresh !== null && fresh === token;
  }

  /** Forget any record, for a page that will not join (a member, a dead link). */
  clear(): void {
    this._browser.removeSessionStorage(StorageKeys.joinIntent);
  }

  private _fresh(): string | null {
    const raw = this._browser.readSessionStorage(StorageKeys.joinIntent);
    if (raw === null) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }

    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const { token, at } = parsed as { token?: unknown; at?: unknown };
    if (typeof token !== 'string' || token === '' || typeof at !== 'number') {
      return null;
    }

    const age = Date.now() - at;
    return age >= 0 && age < JOIN_INTENT_LIFETIME_MS ? token : null;
  }
}

import { inject, Injectable } from '@angular/core';
import { ProfileStore } from '../account/profile-store';
import { SessionStore } from './session-store';

/**
 * The longest a sign in waits for the profile before it moves on anyway.
 *
 * Long enough for `GET /v1/account/me` on a slow phone network, short enough that a
 * server that does not answer costs a busy button and not a stuck screen.
 */
export const AFTER_SIGN_IN_PROFILE_CAP_MS = 2_500;

/**
 * The one step every sign in takes before it leaves its page.
 *
 * ## Why it exists
 *
 * `setupGuard` decides from the profile `ProfileStore` holds and never asks the server
 * (velista `0098`, section 3). A sign in that navigated before the profile was read
 * reached home with no answer held, so the guard let home through and left a watch,
 * and when the profile landed a moment later the watch replaced home with the setup.
 * Home was built and torn down in between, and its teardown spends the notices it
 * shows once: "You asked to join", and the register wording of the confirm email card.
 *
 * So register, the email sign in, both Google paths, the upgrade and the password reset
 * read the profile here first. With the answer held, the guard sends a new account to
 * the setup before any page under it is built.
 *
 * ## It never blocks a sign in
 *
 * The read is awaited for at most {@link AFTER_SIGN_IN_PROFILE_CAP_MS}. A read that
 * fails or takes longer lets the page go on exactly as it did before this step existed,
 * and the guard's own watch decides when the profile does land. The read itself is not
 * cancelled: `ProfileStore.load` is single flight, so the page after joins it.
 *
 * ## It invents nothing
 *
 * Every caller waits for the server's own answer, register included. The register
 * answer is a token pair and carries no `appState`, so there is nothing in it to seed
 * the store with, and a client written "new account, so the setup is owed" would be a
 * second source of a fact the server already keeps.
 *
 * Nothing for a guest or for nobody: the setup is never offered to either.
 */
// Provided by the app layer, never root: rule D5. It reaches `ProfileStore` and
// `SessionStore`, which exist only in the app's injector.
@Injectable()
export class AfterSignIn {
  private readonly _profile = inject(ProfileStore);
  private readonly _session = inject(SessionStore);

  /** Resolves once the profile is held, or at the cap, or on a failed read. Never rejects. */
  async settle(): Promise<void> {
    if (!this._session.isAuthenticated() || this._session.isGuest()) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, AFTER_SIGN_IN_PROFILE_CAP_MS);
    });

    try {
      await Promise.race([this._profile.load().catch(() => undefined), cap]);
    } finally {
      clearTimeout(timer);
    }
  }
}

import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import type {
  AccountPermission,
  AccountTerms,
  AppState,
  ProfileLoad,
  UsernameScope,
  UserProfile,
} from '@portfolio/velista/models';
import { ConnectionState, onEdge } from '@portfolio/velista/platform';
import { termsRefusal } from '../auth/terms-refusal';
import { TokenStore } from '../auth/token-store';
import { Mutations } from '../mutations';
import {
  REALTIME_CLIENT,
  type RealtimeClientI,
} from '../realtime/realtime-client';
import { ACCOUNT_SERVICE, type AccountServiceI } from './account-service';

/**
 * The caller's own profile, and the name every screen in the app reads.
 *
 * ## Rule A2: the profile owns the name, not the token
 *
 * `SessionStore.username` used to be computed from the token pair alone. The name rides
 * in the **response body** of every issue and refresh, deliberately, so it cannot go
 * stale for a token's whole lifetime — but `PATCH /v1/account/me` answers a profile and
 * **no new pair**, and the access token's default life is fifteen minutes. So a person
 * who renamed themselves would see the new name on the account screen, go back to the
 * dashboard, and find the old initial in the app bar for up to a quarter of an hour.
 *
 * The tempting fix is to refresh the pair after a rename, and it is the wrong one:
 * refresh **rotates**, revoking the presented token and issuing a new one, which is why
 * `TokenStore` refreshes single flight in the first place. Spending a rotation to update
 * one letter puts a race into the cheapest possible action.
 *
 * So the rename's own response is written straight in here, `SessionStore` prefers this
 * over the pair, and the app bar changes on the same tick on every screen with no
 * request at all. The token catches up on its own schedule and agrees when it does.
 *
 * ## Why that rule needs `user.usernameChanged` to stand up in a second tab
 *
 * In the tab that did the rename the paragraph above is true. In a **second** tab it
 * was exactly backwards, and not for fifteen minutes but forever: the profile was read
 * before the rename and holds the old name, the token pair does refresh and does carry
 * the new one, and the profile is preferred, so the corrected value is shadowed by the
 * stale one. The fallback that exists to prevent staleness was unreachable precisely
 * where it would have helped.
 *
 * The fix belongs here rather than in a cleverer fallback: with the realtime event
 * applied the two agree again and A2 stands unchanged (plan 0021, section 5).
 *
 * ## Why it lives in `data-access` rather than in `feature-account`
 *
 * A store owned by a feature library is destroyed on navigation, and the app bar on
 * four other screens reads the name it holds. `ZoneStore`'s own header gives the same
 * reason and `0010` section 5.2 repeated it.
 */
// Provided by the app layer, never root: rule D5, plan 0004 section 9. It resolves
// `ACCOUNT_SERVICE`, and at the root it would get that token's own default instead of
// whatever the app bound, which is the failure that survives longest unnoticed.
@Injectable()
export class ProfileStore {
  private readonly _account = inject<AccountServiceI>(ACCOUNT_SERVICE);
  private readonly _mutations = inject(Mutations);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _connection = inject(ConnectionState);

  /**
   * The caller's id, read off the token pair.
   *
   * `SessionStore.userId` is the same value and is what plan 0021 named, and it cannot
   * be injected here: `SessionStore` injects **this** store to apply rule A2, so
   * reaching back for it would close a DI cycle. The pair is where that id comes from
   * anyway, since `SessionStore.userId` is `tokens.userId` for every non-anonymous
   * identity, so this reads the same field one link earlier in the same chain.
   */
  private readonly _tokens = inject(TokenStore);

  private readonly _profile = signal<UserProfile | null>(null);
  private readonly _state = signal<ProfileLoad>('loading');
  private readonly _error = signal<unknown>(null);

  /**
   * Whether this document has said the setup is over (velista `0098`, section 7).
   *
   * Its own signal rather than a stamp written into the held profile, because the
   * setup can end before any profile has been read, and a stamp needs a profile to sit
   * on. It also outlives a re-read that still says null: that is a write that was lost,
   * and the plan re-asks at most once per cold start, not on the next `load`.
   */
  private readonly _setupMarked = signal(false);

  /**
   * Bumped by {@link clear}, so a stamp still in flight for the account that signed out
   * cannot land on the profile of the one that signs in next.
   */
  private _session = 0;

  /** Whether this document has sent the tour's stamp already (velista `0099`). */
  private _tourMarked = false;

  /** The one read in flight, shared by every caller that asks while it runs. */
  private _loading: Promise<void> | null = null;

  /** The profile, or null until one has been read. */
  readonly profile = this._profile.asReadonly();

  /** How the one request this store makes has got on. */
  readonly state = this._state.asReadonly();

  /** The failure behind a `failed` state, for its correlation id. */
  readonly error = this._error.asReadonly();

  constructor() {
    // By hand, not `takeUntilDestroyed`: `@angular/core/rxjs-interop` is a secondary
    // entry point module federation does not dedupe, and a service several remotes
    // provide throws `NG0203` from it with a perfectly correct DI graph.
    // `MembershipStore`, `PresenceStore` and `ZoneStore` all say the same thing.
    const subscription = this._realtime.events.subscribe((event) => {
      if (
        event.type !== 'user.usernameChanged' ||
        // The room makes it the caller's, and this does not take that on faith: a
        // client that trusts routing to be its authorization is one server bug away
        // from wearing somebody else's name.
        event.userId !== this._tokens.tokens()?.userId
      ) {
        return;
      }

      // A null profile stays null. The event carries a name and not a profile, and
      // inventing one would hand `SessionStore` a name to prefer over a token that is
      // already correct. Null is what makes that fallback a fallback.
      //
      // This also fires in the tab that did the renaming, after `rename` has already
      // written the response. Writing the same string twice is a no-op, and
      // suppressing it would need the "did I do this" flag plan 0021 refuses.
      this._profile.update((profile) =>
        profile === null ? profile : { ...profile, username: event.username }
      );
    });

    this._destroyRef.onDestroy(() => subscription.unsubscribe());

    // A rename broadcast while the socket was down never arrived (velista `0169`).
    // Only a profile already held is read again, and quietly: a store that holds none
    // has nothing a reconnect could correct.
    onEdge(this._realtime.reconnects, () => {
      if (this._profile() !== null) {
        void this._reread();
      }
    });

    // A recovered connection (plan 0214). A held profile is read again quietly, as
    // above. A profile whose first read failed while the network was down is read
    // again through `load`, the read the failure line's retry makes, which is what the
    // reload used to do for `SessionValidation`. A store that never asked reads nothing.
    onEdge(this._connection.recoveries, () => {
      if (this._profile() !== null) {
        void this._reread();
      } else if (this._state() === 'failed') {
        void this.load();
      }
    });
  }

  /**
   * The name rule A2 is about, or null when nothing has been loaded.
   *
   * Null is what makes the fallback in `SessionStore` a fallback rather than a race:
   * until this store has an answer the token pair is the only thing that knows the
   * name, and it is already correct.
   */
  readonly username = computed(() => {
    const profile = this._profile();
    return profile === null || profile.username === ''
      ? null
      : profile.username;
  });

  /**
   * What the account has been shown, or null when `me` has not answered yet.
   *
   * Null is "not known", never "not shown". A guard that read null as a new account
   * would send everybody through the setup for the length of one round trip.
   */
  readonly appState = computed<AppState | null>(
    () => this._profile()?.appState ?? null
  );

  /**
   * What the account may do beyond shopping (backend `0175`), or null while `me` has
   * not answered. Null is "not known", never "none": a guard that must decide waits
   * for {@link load}, and a button that may appear later simply appears.
   */
  readonly permissions = computed<readonly AccountPermission[] | null>(
    () => this._profile()?.permissions ?? null
  );

  /**
   * Where the account stands with the terms (velista `0173`), or null while no profile
   * is held or the backend sent no block. Null asks nothing of anybody.
   */
  readonly terms = computed<AccountTerms | null>(
    () => this._profile()?.terms ?? null
  );

  /**
   * Accept a version of the terms, then read the profile again (velista `0173`,
   * target 8). The prompt's acceptor.
   *
   * Through `Mutations.run` like every other write (rule D2). A stale version is not a
   * failure to report: the terms changed while the prompt was up, so the profile is
   * read again and the prompt redraws with the version it now asks for. Any other
   * failure rejects, and the prompt says the accept did not save.
   */
  async acceptTerms(version: string): Promise<void> {
    const outcome = await this._mutations.run(null, () =>
      this._account.acceptTerms(version)
    );

    if (outcome.state === 'failed' && termsRefusal(outcome.error) === null) {
      throw outcome.error;
    }

    await this.load();
  }

  /** Whether the account holds a permission. False while it is not known. */
  can(permission: AccountPermission): boolean {
    return this.permissions()?.includes(permission) ?? false;
  }

  /**
   * Whether the setup is still owed: true, false, or null for "not known yet".
   *
   * The setup guard's whole question, answered from what is already held so that the
   * guard never issues a request of its own (velista `0098`, section 3).
   */
  readonly setupPending = computed<boolean | null>(() => {
    if (this._setupMarked()) {
      return false;
    }

    const state = this.appState();
    return state === null ? null : state.setupCompletedAt === null;
  });

  /**
   * Read the profile.
   *
   * Three callers: the account screen, the dashboard's confirm-your-email card, and
   * `SessionValidation` at startup. No other screen spends a request on it, which is
   * the whole point of the name coming off the token pair: everything else already
   * knows what it needs.
   *
   * Single flight, because two of those callers ask on the same tick: validation fires
   * when the startup gate lifts, and the dashboard's constructor runs as the page it
   * uncovered renders. Whichever asks second joins the request the first started
   * rather than sending `/v1/account/me` twice per cold load.
   *
   * A second call while a profile is already held does not blank it. Re-reading is how
   * the retry line on a failed screen works, and a screen that emptied itself first
   * would flash between the name it has and the name it is about to have again.
   */
  load(): Promise<void> {
    this._loading ??= this._performLoad().finally(() => {
      this._loading = null;
    });

    return this._loading;
  }

  private async _performLoad(): Promise<void> {
    if (this._profile() === null) {
      this._state.set('loading');
    }
    this._error.set(null);

    try {
      this._profile.set(await this._account.getProfile());
      this._state.set('loaded');
    } catch (error) {
      this._error.set(error);
      this._state.set('failed');
    }
  }

  /**
   * Read the held profile again after a reconnect, with no failure state (velista
   * `0169`).
   *
   * Not {@link load}: a failed `load` sets `failed` and an error even while a profile
   * is held, which turns the account page's email row into its failure line and hides
   * home's unverified email banner. The profile on screen is still the best thing to
   * draw, so a failure here is swallowed and the store stays `loaded`. A read that is
   * already running answers the same question, and an answer that lands after a sign
   * out is dropped.
   */
  private async _reread(): Promise<void> {
    if (this._loading !== null) {
      return;
    }
    const session = this._session;
    try {
      const profile = await this._account.getProfile();
      if (session === this._session && this._profile() !== null) {
        this._profile.set(profile);
        this._state.set('loaded');
        this._error.set(null);
      }
    } catch {
      // Deliberately quiet. See above.
    }
  }

  /**
   * Rename the caller, and adopt the answer.
   *
   * Through `Mutations.run` like every other write in this app (rule D2), which is what
   * keeps an offline queue a change to one file rather than to every call site. No
   * overlay: the sheet's primary is busy and its field is read only for the whole of
   * the request, so there is no interim state for an overlay to describe, and an
   * optimistic name that then failed would have to be un-rendered from five screens.
   *
   * `TokenStore.refresh` is **not** called, here or anywhere near here. See rule A2 in
   * the class comment; a spec asserts it.
   */
  async rename(
    username: string,
    scope: UsernameScope
  ): Promise<
    | { readonly state: 'renamed' }
    | { readonly state: 'failed'; readonly error: unknown }
  > {
    const outcome = await this._mutations.run(null, () =>
      this._account.setUsername(username, scope)
    );

    if (outcome.state === 'failed') {
      return { state: 'failed', error: outcome.error };
    }

    // The response, not the string that was typed. They differ whenever the server
    // normalizes: `normalizeUsername` collapses whitespace runs and normalizes to NFC,
    // and writing back what was sent would leave the screen showing a name the server
    // does not have.
    //
    // The `appState` is carried over, because the rename's answer is the auth half of
    // the profile alone and has none. Dropping it would make `setupPending` unknown
    // again in the middle of the setup's own name step.
    const held = this._profile()?.appState;
    const heldPermissions = this._profile()?.permissions;
    const heldTerms = this._profile()?.terms;
    this._profile.set({
      ...outcome.value,
      ...(outcome.value.appState === undefined && held !== undefined
        ? { appState: held }
        : {}),
      ...(outcome.value.permissions === undefined &&
      heldPermissions !== undefined
        ? { permissions: heldPermissions }
        : {}),
      // A rename's answer has no terms either (velista `0173`).
      ...(outcome.value.terms === undefined && heldTerms !== undefined
        ? { terms: heldTerms }
        : {}),
    });
    this._state.set('loaded');

    return { state: 'renamed' };
  }

  /**
   * Delete the account.
   *
   * The store does **not** clear the session on success. Clearing is a decision about
   * where the app goes next, which belongs to the sheet that has somewhere to navigate
   * to; a store that signed the user out would do it before the sheet could tell them
   * why, and a failed delete would be indistinguishable from a successful one.
   */
  async remove(): Promise<
    | { readonly state: 'deleted' }
    | { readonly state: 'failed'; readonly error: unknown }
  > {
    const outcome = await this._mutations.run(null, () =>
      this._account.deleteAccount()
    );

    return outcome.state === 'failed'
      ? { state: 'failed', error: outcome.error }
      : { state: 'deleted' };
  }

  /**
   * Say the setup is over, and do not wait to hear back (velista `0098`, section 7).
   *
   * {@link setupPending} turns false on this tick, so no guard sends the person back
   * in during this document, whatever the network does. Then the stamp is sent, fire
   * and forget: the person is finished with the flow whatever the server thinks, and a
   * lost write costs one more offer on the next cold start.
   *
   * **At most one request per document.** Every exit calls this, and some calls
   * follow each other (a button, then the flow's own teardown), so a second call, or a
   * call for an account the server already knows is set up, sends nothing.
   */
  completeSetup(): void {
    if (this._setupMarked()) {
      return;
    }

    const known = this.appState()?.setupCompletedAt ?? null;
    this._setupMarked.set(true);
    if (known !== null) {
      return;
    }

    const session = this._session;
    void this._mutations
      .run(null, () => this._account.setAppState({ setupCompleted: true }))
      .then((outcome) => {
        if (outcome.state === 'failed' || session !== this._session) {
          return;
        }

        this._profile.update((profile) =>
          profile === null ? profile : { ...profile, appState: outcome.value }
        );
      });
  }

  /**
   * Say the tour was finished or skipped, and do not wait to hear back (velista
   * `0099`, section 6).
   *
   * Every end of a run comes here, from the effect in `app-providers.ts`, and a replay
   * ends too. **So an account the server already has as seen sends nothing**, and
   * neither does a second call in one document: `tourSeenAt` is a fact about the past,
   * and a second stamp would only move it later.
   */
  markTourSeen(): void {
    if (this._tourMarked || (this.appState()?.tourSeenAt ?? null) !== null) {
      return;
    }

    this._tourMarked = true;
    const session = this._session;
    void this._mutations
      .run(null, () => this._account.setAppState({ tourSeen: true }))
      .then((outcome) => {
        if (outcome.state === 'failed' || session !== this._session) {
          return;
        }

        this._profile.update((profile) =>
          profile === null ? profile : { ...profile, appState: outcome.value }
        );
      });
  }

  /**
   * One name from the registration pool, written nowhere
   * (`GET /v1/account/username-suggestions`).
   *
   * Here rather than on the name step, because the step renames through
   * {@link rename} and the two belong to the same account.
   */
  suggestUsername(): Promise<string> {
    return this._account.suggestUsername();
  }

  /** Drop what is held. Called on sign out and after a delete. */
  clear(): void {
    this._session += 1;
    this._setupMarked.set(false);
    this._tourMarked = false;
    this._profile.set(null);
    this._state.set('loading');
    this._error.set(null);
  }
}

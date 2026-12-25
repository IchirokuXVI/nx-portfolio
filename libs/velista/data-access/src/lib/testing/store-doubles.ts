import { computed, signal, type Provider } from '@angular/core';
import type {
  AbsorbedExtra,
  AddLineOptions,
  AddPostalCodeRequest,
  BasketSummary,
  CatalogItem,
  Comment,
  Identity,
  InviteLinkPreview,
  Line,
  LineApprovalStatus,
  LineReminder,
  LineReminderChange,
  LineSettlement,
  LineUnit,
  LiveBasketSummary,
  Membership,
  MembershipStatus,
  MyZone,
  PieceEstimate,
  PresenceEditor,
  PresenceUser,
  ProductGroup,
  ProfileLoad,
  ProfilePostalCode,
  ResolvedPostalCode,
  SessionTokens,
  SettleLineOptions,
  SettlementOutcome,
  SharedBasketSummary,
  ShoppingListsLoad,
  ShoppingListSummary,
  ShoppingProfile,
  ShopSection,
  Supermarket,
  UserKind,
  UsernameScope,
  UserProfile,
  WriteShoppingProfileRequest,
} from '@portfolio/velista/models';
import {
  addAmount,
  addMayMeetLine,
  addMayMeetProduct,
  AUTOMATIC_REMINDER,
  buildCategoryTree,
  compareLineOrder,
  EMPTY_CATEGORY_TREE,
  isOpenBasket,
  itemShopPrices,
  joinedNow,
  reminderAfter,
  type AddOutcome,
  type CategoryNode,
  type LineProductPriceRead,
  type LineUnitProductRead,
} from '@portfolio/velista/models';
import { ProfileStore } from '../account/profile-store';
import { AccountNotice } from '../auth/account-notice';
import { AfterSignIn } from '../auth/after-sign-in';
import {
  AUTH_SERVICE,
  type AuthServiceI,
  type RecoveryOutcome,
  type ResendOutcome,
  type ResetPasswordOutcome,
  type VerifiedEmail,
} from '../auth/auth-service';
import { SessionStore } from '../auth/session-store';
import { BasketListStore } from '../baskets/basket-list-store';
import { LiveBasketStore } from '../baskets/live-basket-store';
import { SharedListStore } from '../baskets/shared-list-store';
import {
  CategoryStore,
  type CategoryTreeState,
} from '../catalog/category-store';
import {
  GroupMembers,
  type GroupMembersEntry,
  type GroupMembersScope,
} from '../catalog/group-members';
import { GroupNames } from '../catalog/group-names';
import { ItemNames } from '../catalog/item-names';
import { NetworkError } from '../errors';
import { LineReminderStore } from '../line-reminders/line-reminder-store';
import { LineStore, type LineLoadState } from '../lines/line-store';
import { ListStore, type ListLoadState } from '../lists/list-store';
import { MemberNames } from '../memberships/member-names';
import {
  MEMBERSHIP_SERVICE,
  type MembershipServiceI,
} from '../memberships/membership-service';
import type { WriteOutcome } from '../mutations';
import { PresenceStore } from '../presence/presence-store';
import {
  ShoppingProfileStore,
  type FieldSaveState,
  type ProfileField,
} from '../profiles/shopping-profile-store';
import type { ShopDetailRead } from '../shops/shop-detail-service';
import { ShopDetailStore } from '../shops/shop-detail-store';
import { ShopSectionsStore } from '../shops/shop-sections-store';
import {
  ZoneStore,
  type ZoneDeparture,
  type ZoneEntry,
  type ZoneEntryOutcome,
  type ZoneLoadState,
  type ZoneWriteOutcome,
} from '../zones/zone-store';

/**
 * Stand-ins for the two stores a page container injects.
 *
 * ## Why a page spec wants these
 *
 * `ZoneStore` is a real object with real behaviour: it checks whether the caller is
 * authenticated, calls `ZONE_SERVICE`, applies realtime events and books rooms. A page
 * spec that uses the real one has to build a whole `ZoneServiceI`, a whole
 * `SessionStore` and a realtime client just to get a card on screen, and then has to
 * drive the store to a state before it can assert anything. That is a data layer test
 * wearing a page test's clothes.
 *
 * Worse, it does not compose with how the page actually starts. `HomePage`'s
 * constructor calls `void this._zoneStore.load()` and discards the promise, so a spec
 * has no handle on the load the component itself began. `home-page.spec.ts` used to
 * work around that by calling `TestBed.inject(ZoneStore).load()` a **second** time
 * purely to get something to await. That ran every fetch twice, awaited a promise that
 * was not the one the page was waiting on, and tied the page's spec to the store's
 * method names and to the fact that loading twice happens to be safe. Give the page a
 * store that is already in the state under test and all of it goes away.
 *
 * The real store keeps its own spec (`zone-store.spec.ts`), which is where that
 * behaviour belongs.
 *
 * ## Why this does not need a `ZoneStoreI` interface
 *
 * Angular substitutes a class token as readily as an interface token, so
 * `{ provide: ZoneStore, useValue: ... }` works without a single production change.
 * Adding an interface to make a test seam possible would be paying in production code
 * for something the injector already gives away (plan `0005`, section 5).
 */

/** The state a faked `ZoneStore` should present. */
export interface FakeZoneStateOptions {
  readonly zones?: readonly MyZone[];
  readonly state?: ZoneLoadState;
  readonly error?: unknown;
  readonly staleZoneIds?: ReadonlySet<string>;
  /** The way in just taken, which is what the dashboard reports once (plan 0008). */
  readonly lastEntry?: ZoneEntry | null;
  /**
   * What the two mutations answer.
   *
   * A function, so one fake can answer differently per call, which is what a sheet
   * spec that fixes a rejected code and asks again needs. The default succeeds.
   *
   * It may answer with a promise, and a promise that never settles is how a spec puts
   * a sheet into its submitting state and leaves it there: that state is defined by a
   * request being out, so anything else would be simulating it rather than reaching it.
   */
  readonly respond?: (
    call: ZoneMutationCall
  ) => ZoneEntryOutcome | Promise<ZoneEntryOutcome>;

  /**
   * What an invite link preview answers (velista `0216`). A function, so a spec can
   * answer a 404 or a network failure by throwing, or hold the page in its loading
   * state with a promise that never settles.
   */
  readonly preview?: (inviteToken: string) => Promise<InviteLinkPreview>;

  /** A zone the caller has just lost, for the page that has to leave and say why. */
  readonly departure?: ZoneDeparture | null;

  /** How the single-zone load is going. Defaults to `loaded` for every seeded zone. */
  readonly zoneState?: ZoneLoadState;

  /** What a governance write answers. The default succeeds. */
  readonly respondToWrite?: (call: ZoneWriteCall) => ZoneWriteOutcome;
}

/** One recorded call to a faked mutation. */
export type ZoneMutationCall =
  | { readonly method: 'createZone'; readonly name: string }
  | { readonly method: 'joinZone'; readonly inviteToken: string };

/** One recorded governance write, or a count nudge that followed one (plan 0010). */
export type ZoneWriteCall =
  | {
      readonly method: 'renameZone';
      readonly zoneId: string;
      readonly name: string;
    }
  | { readonly method: 'deleteZone'; readonly zoneId: string }
  | { readonly method: 'claimOwnership'; readonly zoneId: string }
  | {
      readonly method: 'recordMembershipChange';
      readonly zoneId: string;
      readonly change: 'approved' | 'rejected' | 'removed';
    };

/**
 * A `ZoneStore` that is simply in the state you asked for.
 *
 * `load` is a resolved promise that records the call, so a spec can still assert that
 * retrying asks for the data again, which is the only thing about loading a page test
 * legitimately cares about.
 */
export function fakeZoneStore(options: FakeZoneStateOptions = {}) {
  const zones = signal<readonly MyZone[]>(options.zones ?? []);
  const state = signal<ZoneLoadState>(options.state ?? 'loaded');
  const error = signal<unknown>(options.error ?? null);
  const loads = signal(0);
  const lastEntry = signal<ZoneEntry | null>(options.lastEntry ?? null);
  const departure = signal<ZoneDeparture | null>(options.departure ?? null);

  /**
   * How the load of each individual zone is going (plan 0010).
   *
   * Defaults to `loaded` for every zone the fake was seeded with, and to whatever
   * `zoneState` names otherwise, so a spec that just wants a group on screen says
   * nothing and a spec about a cold deep link says `{ zoneState: 'loading' }`.
   */
  const zoneStates = signal<ReadonlyMap<string, ZoneLoadState>>(
    new Map(
      (options.zones ?? []).map((zone) => [
        zone.id,
        options.zoneState ?? 'loaded',
      ])
    )
  );

  /** Every governance write asked for, in order, so a spec can assert what was sent. */
  const writes: ZoneWriteCall[] = [];

  const writeOutcome = options.respondToWrite;

  /** Every mutation asked for, in order, so a spec can assert what was sent. */
  const calls: {
    method: 'createZone' | 'joinZone';
    name?: string;
    inviteToken?: string;
  }[] = [];

  const termsVersions: (string | null)[] = [];

  const respond =
    options.respond ??
    ((call: ZoneMutationCall): ZoneEntryOutcome =>
      call.method === 'createZone'
        ? { state: 'created', zoneId: 'zone-new' }
        : { state: 'joined', zoneId: 'zone-joined', waitReason: null });

  /** Every preview asked for, in order (velista `0216`). */
  const previews: string[] = [];

  /** Records a governance write and answers however the spec asked. */
  function record(call: ZoneWriteCall): ZoneWriteOutcome {
    writes.push(call);
    return writeOutcome?.(call) ?? { state: 'succeeded' };
  }

  return {
    myZones: zones.asReadonly(),
    state: state.asReadonly(),
    error: error.asReadonly(),
    staleZoneIds: computed(() => options.staleZoneIds ?? new Set<string>()),
    lastEntry: lastEntry.asReadonly(),

    /** How many times the page asked for a load. Starts at one after a render. */
    loadCount: loads.asReadonly(),

    /** What the page asked the store to write. */
    mutations: calls as readonly {
      readonly method: 'createZone' | 'joinZone';
      readonly name?: string;
      readonly inviteToken?: string;
    }[],

    /** The tokens the page asked a preview for (velista `0216`). */
    previews: previews as readonly string[],

    load: async () => {
      loads.update((count) => count + 1);
    },
    upsert: (zone: MyZone) => zones.update((current) => [zone, ...current]),

    /** The version of the terms each create or join sent, in order (velista `0173`). */
    termsVersions: termsVersions as readonly (string | null)[],

    createZone: async (
      name: string,
      acceptedTermsVersion: string | null = null
    ): Promise<ZoneEntryOutcome> => {
      calls.push({ method: 'createZone', name });
      termsVersions.push(acceptedTermsVersion);
      return respond({ method: 'createZone', name });
    },
    joinZone: async (
      inviteToken: string,
      acceptedTermsVersion: string | null = null
    ): Promise<ZoneEntryOutcome> => {
      calls.push({ method: 'joinZone', inviteToken });
      termsVersions.push(acceptedTermsVersion);
      return respond({ method: 'joinZone', inviteToken });
    },
    previewInviteLink: async (
      inviteToken: string
    ): Promise<InviteLinkPreview> => {
      previews.push(inviteToken);
      if (options.preview !== undefined) {
        return options.preview(inviteToken);
      }
      return {
        zoneName: 'Casa',
        invitedBy: 'Marta',
        requiresApproval: false,
        viewer: null,
        zoneId: null,
      };
    },
    clearLastEntry: () => lastEntry.set(null),

    /** Put a page into the state it would be in straight after a way in. */
    setLastEntry: (entry: ZoneEntry | null) => lastEntry.set(entry),

    // ---------------------------------------------------------- plan 0010
    //
    // The group page and the members screen read one zone rather than the list, and
    // both write to it. The same argument as above applies twice over: driving the
    // real store to "an admin looking at an ownerless group" means a service, a
    // session, a realtime client and four calls, and the page spec is not about any
    // of that.

    zoneById: (zoneId: string) => zones().find((zone) => zone.id === zoneId),

    zoneState: zoneStates.asReadonly(),

    /**
     * No zone read has failed (velista 0157). A spec about a failed read replaces
     * this beside `loadZone`, as the group page spec does.
     */
    zoneErrorOf: (): unknown => null,

    departure: departure.asReadonly(),
    clearDeparture: () => departure.set(null),

    /** Drive a live removal or deletion at a page that is already mounted. */
    setDeparture: (next: ZoneDeparture | null) => departure.set(next),

    // ---------------------------------------------------------- plan 0015

    /**
     * Drive a live rename at a members screen that is already mounted.
     *
     * This is the whole of section 5.8's acceptance criterion: a rename that propagates
     * to the groups has to change an open members list **without a refetch**, and a
     * spec proves it by calling this and asserting the row changed while `loadCount`
     * stood still.
     */

    /**
     * Reads one zone, and writes what it read back into the cache.
     *
     * The write is the point. The real store upserts whatever `getZone` answered, so
     * every reload hands out a fresh cache signal even when the group came back
     * unchanged, and a page effect that both calls this and reads the cache schedules
     * itself again on its own request. A double that only moved `zoneState` could not
     * reproduce that, and did not: the loop it hides is one `GET /v1/zones/{id}` per
     * frame for as long as the screen is open.
     *
     * The `await` before it matters as much as the write. The real store writes what
     * the request answered, which is a microtask later at the earliest, and a signal
     * written **during** an effect and read after it leaves that effect clean. A
     * double that wrote synchronously would therefore look innocent while shipping the
     * loop.
     */
    loadZone: async (zoneId: string) => {
      loads.update((count) => count + 1);
      zoneStates.update((current) => new Map(current).set(zoneId, 'loaded'));

      await Promise.resolve();
      zones.update((current) =>
        current.map((zone) => (zone.id === zoneId ? { ...zone } : zone))
      );
    },

    /** What the page asked the store to write to the zone itself. */
    writes: writes as readonly ZoneWriteCall[],

    renameZone: async (zoneId: string, name: string) =>
      record({ method: 'renameZone', zoneId, name }),
    deleteZone: async (zoneId: string) =>
      record({ method: 'deleteZone', zoneId }),
    claimOwnership: async (zoneId: string) =>
      record({ method: 'claimOwnership', zoneId }),

    recordMembershipChange: (
      zoneId: string,
      change: 'approved' | 'rejected' | 'removed'
    ) => {
      writes.push({ method: 'recordMembershipChange', zoneId, change });
    },

    /** Move the store while a fixture is mounted, to test a live update. */
    set: (next: readonly MyZone[]) => zones.set(next),
    setState: (next: ZoneLoadState, cause: unknown = null) => {
      state.set(next);
      error.set(cause);
    },
  };
}

export type FakeZoneStore = ReturnType<typeof fakeZoneStore>;

/** {@link fakeZoneStore} bound to the real token. */
export function provideFakeZoneStore(store: FakeZoneStore): Provider {
  return { provide: ZoneStore, useValue: store };
}

/** Who the page thinks is looking at it. `anonymous` is a designed state, not an error. */
export type FakeIdentity = 'anonymous' | UserKind;

/**
 * A `SessionStore` reporting one identity.
 *
 * Built from the same `Identity` the real store computes, rather than from a bag of
 * loose booleans, so a spec cannot ask for a combination the real one never produces
 * (a guest who is not authenticated, say).
 */
export function fakeSessionStore(
  kind: FakeIdentity = 'REGISTERED',
  overrides: { userId?: string; username?: string | null } = {}
) {
  const userId = overrides.userId ?? 'u1';
  const username =
    overrides.username === undefined ? 'Dani' : overrides.username;

  const identity: Identity =
    kind === 'anonymous'
      ? { kind: 'anonymous' }
      : { kind, userId, username: username ?? '' };

  return {
    identity: () => identity,
    username: () => (kind === 'anonymous' || !username ? null : username),
    isAuthenticated: () => kind !== 'anonymous',
    isGuest: () => kind === 'TEMPORARY',
    userId: () => (kind === 'anonymous' ? null : userId),
  };
}

/** {@link fakeSessionStore} bound to the real token. */
export function provideFakeSessionStore(
  kind: FakeIdentity = 'REGISTERED',
  overrides?: { userId?: string; username?: string | null }
): Provider {
  return {
    provide: SessionStore,
    useValue: fakeSessionStore(kind, overrides),
  };
}

/**
 * A `SessionTokens` with the shape the app actually stores.
 *
 * Only `kind` and `userId` usually matter to a caller, so the rest is filled in rather
 * than asked for.
 */
function tokensFor(userId: string, kind: UserKind): SessionTokens {
  return {
    userId,
    kind,
    username: 'dani',
    accessToken: 'access',
    refreshToken: 'refresh',
  };
}

/** One recorded call to a faked auth service. */
export type AuthCall =
  | { readonly method: 'register'; readonly email: string }
  | { readonly method: 'login'; readonly email: string }
  | { readonly method: 'upgrade'; readonly email: string }
  | { readonly method: 'verifyEmail'; readonly token: string }
  | { readonly method: 'resendVerification' }
  | { readonly method: 'forgotPassword'; readonly email: string }
  | {
      readonly method: 'resetPassword';
      readonly token: string;
      readonly password: string;
    }
  | {
      readonly method: 'recoverySignIn';
      readonly token: string;
      readonly switchAccount: boolean;
    };

/** What a faked auth service does when asked. */
export interface FakeAuthOptions {
  /**
   * The user id every issued pair carries.
   *
   * One id for all three calls by default, because the property plan 0009 cares about
   * most is that upgrading keeps the caller's own. A spec that wants to prove register
   * does not keep it says so.
   */
  readonly userId?: string;

  /** What each call throws, if anything. Keyed by method, so one fake covers a form. */
  readonly rejectWith?: Partial<Record<AuthCall['method'], unknown>>;

  /** What a resend answers. The default is a send with a wait the server named. */
  readonly resend?: ResendOutcome;

  /** What a password reset ask answers. The default is a send with a wait. */
  readonly forgotPassword?: ResendOutcome;

  /** What spending a reset link on a new password answers. The default signs in. */
  readonly resetPassword?: ResetPasswordOutcome;

  /**
   * What spending a reset link on a sign in answers, given whether the person agreed
   * to leave the account on this phone. The default signs in.
   */
  readonly recoverySignIn?: (switchAccount: boolean) => RecoveryOutcome;
}

/**
 * An `AuthServiceI` that records what it was asked and answers without a transport.
 *
 * The same reasoning as {@link fakeZoneStore}: a page spec using the real `AuthApi`
 * would be building an `HttpClient`, an interceptor and a token store to get a form on
 * screen, and would then be testing the transport rather than the page. `AuthApi` keeps
 * its own spec, which is where that behaviour belongs.
 */
export function fakeAuthService(options: FakeAuthOptions = {}) {
  const userId = options.userId ?? 'u1';
  const calls: AuthCall[] = [];
  /** The version of the terms each register or upgrade sent, in order (velista `0173`). */
  const termsVersions: (string | null)[] = [];

  const answer = (call: AuthCall, kind: UserKind): SessionTokens => {
    calls.push(call);
    const rejection = options.rejectWith?.[call.method];
    if (rejection !== undefined) {
      throw rejection;
    }

    return tokensFor(userId, kind);
  };

  const service: AuthServiceI = {
    register: async (
      email: string,
      _password: string,
      acceptedTermsVersion: string | null
    ) => {
      termsVersions.push(acceptedTermsVersion);
      return answer({ method: 'register', email }, 'REGISTERED');
    },
    login: async (email: string) =>
      answer({ method: 'login', email }, 'REGISTERED'),
    upgrade: async (
      email: string,
      _password: string,
      acceptedTermsVersion: string | null
    ) => {
      termsVersions.push(acceptedTermsVersion);
      return answer({ method: 'upgrade', email }, 'REGISTERED');
    },

    verifyEmail: async (token: string): Promise<VerifiedEmail> => {
      calls.push({ method: 'verifyEmail', token });
      const rejection = options.rejectWith?.['verifyEmail'];
      if (rejection !== undefined) {
        throw rejection;
      }

      return { userId };
    },

    resendVerification: async (): Promise<ResendOutcome> => {
      calls.push({ method: 'resendVerification' });
      return options.resend ?? { state: 'sent', waitSeconds: 52 };
    },

    forgotPassword: async (email: string): Promise<ResendOutcome> => {
      calls.push({ method: 'forgotPassword', email });
      // Defaulted separately from the resend, because the two buckets differ and a
      // shared default would hide the difference rule A4 is about: the reset is one
      // per minute and the rename is five per hour.
      return options.forgotPassword ?? { state: 'sent', waitSeconds: 60 };
    },

    resetPassword: async (
      token: string,
      password: string
    ): Promise<ResetPasswordOutcome> => {
      calls.push({ method: 'resetPassword', token, password });
      return (
        options.resetPassword ?? {
          state: 'signed-in',
          tokens: tokensFor(userId, 'REGISTERED'),
        }
      );
    },

    recoverySignIn: async (
      token: string,
      recovery: { readonly switchAccount?: boolean } = {}
    ): Promise<RecoveryOutcome> => {
      const switchAccount = recovery.switchAccount === true;
      calls.push({ method: 'recoverySignIn', token, switchAccount });
      return (
        options.recoverySignIn?.(switchAccount) ?? {
          state: 'signed-in',
          tokens: tokensFor(userId, 'REGISTERED'),
        }
      );
    },
  };

  return {
    ...service,
    /** Everything the page asked for, in order. */
    calls: calls as readonly AuthCall[],
    /** The version of the terms each register or upgrade sent, in order. */
    termsVersions: termsVersions as readonly (string | null)[],
  };
}

export type FakeAuthService = ReturnType<typeof fakeAuthService>;

/** {@link fakeAuthService} bound to the real token. */
export function provideFakeAuthService(
  service: FakeAuthService = fakeAuthService()
): Provider {
  return { provide: AUTH_SERVICE, useValue: service };
}

/** How a faked `ListStore` should present one zone. */
export interface FakeListStateOptions {
  readonly lists?: readonly ShoppingListSummary[];
  readonly state?: ListLoadState;
  readonly error?: unknown;
}

/**
 * A `ListStore` that is simply in the state you asked for.
 *
 * `fakeZoneStore`'s reasoning, applied to the second store the group page injects. The
 * real one resolves `LIST_SERVICE`, subscribes to a realtime client and keys its cache
 * by zone, and a page spec that used it would be building all three to get three rows
 * on screen.
 *
 * `loadCount` is what an acceptance criterion actually turns on: a caller whose
 * membership is still PENDING must cause **no** request for the lists, and asserting
 * on the double is the only way to prove a request was not made (section 3.3).
 *
 * The two reads are counted apart, because the real store treats them apart and a page
 * choosing the wrong one is a visible defect either way: a `load` where a `refresh`
 * belongs blinks the rows away and back, and a `refresh` where a `load` belongs leaves
 * a skeletonless page with nothing in it. `readCount` is for a spec that cares only
 * that the server was asked at all.
 */
export function fakeListStore(options: FakeListStateOptions = {}) {
  const lists = signal<readonly ShoppingListSummary[]>(options.lists ?? []);
  const state = signal<ListLoadState>(options.state ?? 'loaded');
  const error = signal<unknown>(options.error ?? null);
  const loads = signal(0);
  const refreshes = signal(0);

  const created: { zoneId: string; name: string; shareWithZone: boolean }[] =
    [];

  return {
    /** How many times a page asked for this zone's lists from cold. Starts at zero. */
    loadCount: loads.asReadonly(),

    /** How many times a page read them again without dropping what was on screen. */
    refreshCount: refreshes.asReadonly(),

    /** Both kinds of read together. */
    readCount: computed(() => loads() + refreshes()),

    /** Every list this page asked to create. */
    creations: created as readonly {
      readonly zoneId: string;
      readonly name: string;
      readonly shareWithZone: boolean;
    }[],

    listsIn: () => lists(),
    stateOf: () => state(),
    errorOf: () => error(),
    forZone: () =>
      computed(() => ({
        lists: lists(),
        state: state(),
        error: error(),
      })),

    load: async () => {
      loads.update((count) => count + 1);
    },
    refresh: async () => {
      refreshes.update((count) => count + 1);
    },

    createList: async (
      zoneId: string,
      name: string,
      shareWithZone: boolean
    ) => {
      // The flag is recorded rather than dropped: the sheet's whole job is to send
      // the answer somebody ticked, and a double that swallowed it would pass whether
      // or not the checkbox was wired to anything.
      created.push({ zoneId, name, shareWithZone });
      const list: ShoppingListSummary = {
        id: 'list-new',
        zoneId,
        name,
        createdByUserId: 'u1',
        lineCount: 0,
        wantedCount: 0,
        autoApproveLines: false,
        sharedWithZone: shareWithZone,
        // All four, because the person who just created a list holds all four on it
        // (backend plan 0036, section 2.5). A double that answered an empty set would
        // have the page draw a read only banner over a list its reader had just made.
        myPermissions: ['READ', 'WRITE', 'DECIDE', 'MANAGE'],
      };
      lists.update((current) => [list, ...current]);
      return { state: 'created' as const, list };
    },

    /** Move the store while a fixture is mounted, to test a live update. */
    set: (next: readonly ShoppingListSummary[]) => lists.set(next),
    setState: (next: ListLoadState, cause: unknown = null) => {
      state.set(next);
      error.set(cause);
    },
  };
}

export type FakeListStore = ReturnType<typeof fakeListStore>;

/** {@link fakeListStore} bound to the real token. */
export function provideFakeListStore(store: FakeListStore): Provider {
  return { provide: ListStore, useValue: store };
}

export interface FakeLineStateOptions {
  readonly lines?: readonly Line[];
  readonly state?: LineLoadState;
  readonly error?: unknown;
  /** Whether every page has arrived. False turns dragging off (rule L4). */
  readonly complete?: boolean;
  /** What the next write answers, so a spec can drive the failure paths. */
  readonly writeOutcome?: 'succeeded' | 'failed' | 'overwritten';
  /**
   * Seeded histories, keyed by line id.
   *
   * A record rather than a map because a spec writes it as a literal, and **absent
   * means unread** rather than empty, which is the distinction the sheet draws a
   * skeleton from.
   */
  readonly settlements?: Readonly<Record<string, readonly LineSettlement[]>>;
  readonly itemSettlements?: Readonly<
    Record<string, readonly LineSettlement[]>
  >;
  /**
   * A further page of either history, keyed by line id (plan 0047, section 4).
   *
   * Present means `hasMore` is true and one press will append these rows; absent means
   * the store holds the whole history and the control is not drawn.
   */
  readonly moreSettlements?: Readonly<
    Record<string, readonly LineSettlement[]>
  >;
  readonly moreItemSettlements?: Readonly<
    Record<string, readonly LineSettlement[]>
  >;
  /** Seeded claims, keyed by line id, valued by the user id doing the buying. */
  readonly claims?: Readonly<Record<string, string>>;
}

/** One write a page asked for, so a spec can assert what was sent and in what order. */
export type LineWriteCall =
  | {
      readonly kind: 'add';
      readonly content: string;
      /** Absent for a typed name, which states no amount (velista `0185`). */
      readonly quantity?: number;
      /** What `quantity` counts. Absent for a typed name (velista `0185`). */
      readonly unit?: LineUnit;
      /**
       * The products the composer attached, or undefined for a free text line.
       *
       * Recorded because "choosing a group attaches all of its products" is an
       * acceptance criterion in its own right (velista plan 0043, section 8), and
       * the only place it can be observed is the arguments of this call.
       */
      readonly itemIds?: readonly string[]; /** `false` for a line made from a card (velista `0144`), absent for typed text. */
      readonly named?: false;
      /** What a free text add said about a name the list holds (velista `0170`). */
      readonly options?: AddLineOptions;
    }
  /**
   * A quantity adjustment, as the **delta** that was sent.
   *
   * The delta rather than the resulting number, because that is what the page is
   * responsible for computing and therefore the thing worth asserting: a stepper that
   * sent two increments where it should have sent one settled adjustment is a defect
   * a recorded end state would hide (velista plan 0043, section 4.1).
   */
  | {
      readonly kind: 'quantity';
      readonly lineId: string;
      readonly delta: number;
      /** Present only on a zone list raise that reports the extra (velista `0208`). */
      readonly reportExtra?: true;
    }
  /** "Count the extra" (velista `0208`), with what it took off and what it expected. */
  | {
      readonly kind: 'countExtra';
      readonly lineId: string;
      readonly amount: number;
      readonly expect: number;
    }
  /** A settle, with what it claimed happened. */
  | {
      readonly kind: 'settle';
      readonly lineId: string;
      readonly outcome: SettlementOutcome;
      readonly quantity?: number;
      readonly itemId?: string;
      readonly supermarketLocationId?: string;
    }
  | {
      readonly kind: 'approval';
      readonly lineId: string;
      readonly status: LineApprovalStatus;
    }
  /**
   * An edit, with whatever it changed.
   *
   * `itemIds` is recorded for the `add` call's reason one screen further in: the line
   * page attaches a product by rewriting the whole set (velista plan 0047, section 2),
   * and "the chosen product was unioned onto the set rather than replacing it" is only
   * observable in the arguments.
   */
  | {
      readonly kind: 'update';
      readonly lineId: string;
      readonly content?: string;
      readonly named?: false;
      readonly itemIds?: readonly string[];
      /**
       * The products this edit adopted (velista plan 0065, section 4).
       *
       * Recorded because the rule under test is what the request **carries**: `Keep`
       * sends this field and nothing else, so a spec asserting on the resulting set
       * alone could not tell adoption from an ordinary edit that happened to leave
       * the set where it was.
       */
      readonly adoptItemIds?: readonly string[];
      readonly quantity?: number;
      /** What {@link quantity} counts, on a unit change (velista `0183`). */
      readonly unit?: LineUnit;
      /** What was chosen about the reminder, only the keys sent (velista `0231`). */
      readonly reminder?: LineReminderChange;
      /** Whether the edit confirmed a merge (velista plan 0083, section 5). */
      readonly confirmMerge?: boolean;
      /** Whether the edit asked for the report of the extra (velista `0208`). */
      readonly reportExtra?: boolean;
      /** Whether the rename keeps a taken name (velista `0221`, backend `0293`). */
      readonly allowSameName?: boolean;
    }
  /** Two lines merged by id (velista `0221`, backend `0293`). */
  | {
      readonly kind: 'merge';
      readonly lineId: string;
      readonly otherLineId: string;
    }
  | { readonly kind: 'delete'; readonly lineId: string }
  /**
   * A further page of a history, asked for by a "show more" (plan 0047, section 4).
   *
   * Recorded because the rule under test is that the second page is **asked for**
   * rather than sliced off something already held: the cross list history is refiltered
   * by the caller's read access at request time, which only a fresh request can do.
   */
  | { readonly kind: 'moreSettlements'; readonly lineId: string }
  | { readonly kind: 'moreItemSettlements'; readonly lineId: string };

/**
 * A `LineStore` that is simply in the state you asked for.
 *
 * `fakeListStore`'s reasoning one level down, and the calls it records are what several
 * of plan 0012's acceptance criteria actually turn on. Rule L3 in particular is a claim
 * about **two requests in order**: a staff member's add is followed by an approval of
 * the id that came back, and a plain member's is not. Only a double that keeps the
 * sequence can state that.
 *
 * `addedApprovalStatus` exists for the other half of L3: when the backend's auto
 * approve option lands, the created line comes back already APPROVED and the second
 * call must stop happening on its own, with no edit to the page.
 */
export function fakeLineStore(options: FakeLineStateOptions = {}) {
  const lines = signal<readonly Line[]>(options.lines ?? []);
  const state = signal<LineLoadState>(options.state ?? 'loaded');
  const error = signal<unknown>(options.error ?? null);
  const complete = signal(options.complete ?? true);
  const writes = signal<
    ReadonlyMap<
      string,
      {
        readonly outcome: 'pending' | 'failed' | 'overwritten';
        readonly error: unknown;
        readonly byUserId: string | null;
      }
    >
  >(new Map());
  const commentCounts = signal<ReadonlyMap<string, number>>(new Map());
  /** Newest first, the wire's order, which is the order the real store keeps. */
  const comments = signal<ReadonlyMap<string, readonly Comment[]>>(new Map());
  /** One line's own history, for the sheet and the page that draw it. */
  const settlements = signal<ReadonlyMap<string, readonly LineSettlement[]>>(
    new Map(Object.entries(options.settlements ?? {}))
  );
  /**
   * The page a "show more" would fetch, per line, consumed once (plan 0047, section 4).
   *
   * Plain maps rather than signals: nothing reads them, they only decide what the next
   * press appends, and deleting the entry as it is handed over is what makes `hasMore`
   * go false at the end of the history exactly as a spent cursor does.
   */
  const moreSettlements = new Map<string, readonly LineSettlement[]>(
    Object.entries(options.moreSettlements ?? {})
  );
  const holdLog: string[] = [];
  const moreItemSettlements = new Map<string, readonly LineSettlement[]>(
    Object.entries(options.moreItemSettlements ?? {})
  );
  /** The cross list history, keyed by line as the real store keys it. */
  const itemSettlements = signal<
    ReadonlyMap<string, readonly LineSettlement[]>
  >(new Map(Object.entries(options.itemSettlements ?? {})));
  /** Who is out buying what, which arrives on a zone event and never on a read. */
  const claims = signal<ReadonlyMap<string, string>>(
    new Map(Object.entries(options.claims ?? {}))
  );
  const loads = signal(0);
  /** Lines known to be gone, as `LineStore.deletionOf` answers (velista plan 0083). */
  const deletions = signal<ReadonlyMap<string, 'mine' | 'others' | 'seen'>>(
    new Map()
  );

  const calls: LineWriteCall[] = [];
  let outcome = options.writeOutcome ?? 'succeeded';
  /**
   * What a failed write failed with (plan 0228). A write that never reached the server
   * unless a spec stages a refusal, so the ordinary failure is one a person can retry.
   */
  let writeError: unknown = new NetworkError('c-fake', 'lines.write');
  /** The shape every plain write of the real store answers with. */
  const written = (state: typeof outcome) =>
    state === 'failed' ? { state, error: writeError } : { state };
  /** What an add answers with. APPROVED here makes rule L3's second call unnecessary. */
  let addedApproval: LineApprovalStatus = 'PENDING';
  /**
   * The answers the next edits give, in order, before falling back to `outcome`.
   *
   * A failure carries its error, because a merge refusal is a failure whose error is
   * the whole of what the sheet draws next. A success may name an absorbed line, which
   * leaves the list as it does in the real store (velista plan 0083, section 5).
   */
  const updateAnswers: (
    | { readonly state: 'failed'; readonly error: unknown }
    | {
        readonly state: 'succeeded';
        readonly line?: Partial<Line> & { readonly id: string };
        readonly absorbedLineId?: string;
        /** What the save's report says was taken in (velista `0208`). */
        readonly extra?: AbsorbedExtra | null;
      }
  )[] = [];
  /** Holds every edit in flight until released, for the states a save passes through. */
  let updateHeld: Promise<void> | null = null;
  let releaseUpdate: (() => void) | null = null;
  /**
   * The answers the next adds give, in order, before an add makes a line (velista
   * `0170`): a refusal with its error, a raise of a line this double holds, or the
   * lines an add met and left as they are (velista `0185`).
   */
  const addAnswers: (
    | { readonly state: 'failed'; readonly error: unknown }
    | {
        readonly state: 'raised';
        readonly lineId: string;
        /** What the raise took into the ask, answered to an add that asked (`0208`). */
        readonly extra?: AbsorbedExtra | null;
      }
    | {
        readonly state: 'alreadyOnList';
        readonly lineIds: readonly string[];
        /** Lines the server met that this double does not hold, so no row draws. */
        readonly unseen?: readonly Line[];
      }
  )[] = [];
  /** Holds every add in flight until released. */
  let addHeld: Promise<void> | null = null;
  let releaseAdd: (() => void) | null = null;
  /**
   * The answers the next raises that report the extra give, in order (velista
   * `0208`): what was taken in, and the amount the line holds, which defaults to the
   * line's amount plus the delta, as on the server (backend `0276`). With none
   * staged, nothing was above, as the memory service answers.
   */
  const raiseAnswers: {
    readonly extra: AbsorbedExtra | null;
    readonly quantity?: number;
  }[] = [];
  /**
   * The answers the next counts give, in order (velista `0208`): counted, refused as
   * stale with the amount the server holds, or failed. With none staged, counted.
   */
  const countAnswers: (
    | { readonly state: 'counted' }
    | { readonly state: 'stale'; readonly quantity: number }
    | { readonly state: 'failed'; readonly error?: unknown }
  )[] = [];
  /** Holds every count until released. */
  let countHeld: Promise<void> | null = null;
  let releaseCount: (() => void) | null = null;
  /** Holds every raise that reports the extra until released. */
  let raiseHeld: Promise<void> | null = null;
  let releaseRaise: (() => void) | null = null;
  /** Holds every plain delta until released (velista `0221`). */
  let quantityHeld: Promise<void> | null = null;
  let releaseQuantity: (() => void) | null = null;
  /** The refusals the next merges by id answer, in order (velista `0221`). */
  const mergeAnswers: { readonly error: unknown }[] = [];
  /** Quantity writes still to fail, one each, whatever `outcome` says (velista `0221`). */
  let quantityFailures = 0;
  /**
   * Writes the store has out that no caller of this double made, by line, each with
   * its release: a row of the list writing its run as it opens a sheet (velista
   * `0221`). The double's own writes answer by themselves and are not counted.
   */
  const outside = new Map<string, number>();
  const outsideWaiters = new Map<string, (() => void)[]>();

  return {
    loadCount: loads.asReadonly(),
    calls: calls as readonly LineWriteCall[],

    linesIn: () => lines(),
    stateOf: () => state(),
    errorOf: () => error(),
    isComplete: () => complete(),
    writeNoteOf: (lineId: string) => writes().get(lineId) ?? null,
    isWriting: (lineId: string) => (outside.get(lineId) ?? 0) > 0,
    whenWritten: (lineId: string): Promise<void> =>
      (outside.get(lineId) ?? 0) === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            outsideWaiters.set(lineId, [
              ...(outsideWaiters.get(lineId) ?? []),
              resolve,
            ]);
          }),
    /**
     * A write of the line the store has out that nobody here made (velista `0221`),
     * moving the line to `quantity` at once as the real store patches it. The
     * function it returns answers it, with the line at `answered` when given.
     */
    holdOutsideWrite: (
      lineId: string,
      quantity?: number
    ): ((answered?: number) => void) => {
      outside.set(lineId, (outside.get(lineId) ?? 0) + 1);
      const set = (to: number) =>
        lines.update((current) =>
          current.map((l) => (l.id === lineId ? { ...l, quantity: to } : l))
        );
      if (quantity !== undefined) {
        set(quantity);
      }
      return (answered?: number) => {
        if (answered !== undefined) {
          set(answered);
        }
        const left = (outside.get(lineId) ?? 0) - 1;
        if (left > 0) {
          outside.set(lineId, left);
          return;
        }
        outside.delete(lineId);
        const waiting = outsideWaiters.get(lineId) ?? [];
        outsideWaiters.delete(lineId);
        waiting.forEach((resolve) => resolve());
      };
    },
    commentCountOf: (lineId: string) => commentCounts().get(lineId),
    commentsOf: (lineId: string) => comments().get(lineId),
    forList: () =>
      computed(() => ({
        lines: lines(),
        state: state(),
        error: error(),
        complete: complete(),
        writes: writes(),
        commentCounts: commentCounts(),
        claims: claims(),
      })),

    load: async () => {
      loads.update((count) => count + 1);
    },
    refresh: async () => {
      loads.update((count) => count + 1);
    },
    /**
     * The lists a page holds live (velista `0169`), as `hold:<id>` and `release:<id>`
     * in call order, so a spec can assert that a page holds what it shows and lets go
     * of it when it leaves. A release counts once, as in the real store.
     */
    holdLog,
    hold: (listId: string) => {
      holdLog.push(`hold:${listId}`);
      let released = false;
      return () => {
        if (!released) {
          released = true;
          holdLog.push(`release:${listId}`);
        }
      };
    },

    addLine: async (
      listId: string,
      content: string,
      quantity: number | undefined,
      createdByUserId: string,
      _approval: unknown,
      itemIds?: readonly string[],
      named?: false,
      options?: AddLineOptions,
      unit?: LineUnit
    ): Promise<
      | {
          readonly state: 'added';
          readonly line: Line;
          readonly merged: boolean;
          readonly outcome: AddOutcome;
          readonly alreadyOnList: readonly Line[];
          readonly extra: AbsorbedExtra | null;
        }
      | { readonly state: 'failed'; readonly error: unknown }
    > => {
      calls.push({
        kind: 'add',
        content,
        ...(quantity === undefined ? {} : { quantity }),
        ...(unit === undefined ? {} : { unit }),
        itemIds,
        ...(named === undefined ? {} : { named }),
        ...(options === undefined ? {} : { options }),
      });

      if (addHeld !== null) {
        await addHeld;
      }

      const next = addAnswers.shift();
      if (next?.state === 'failed') {
        return { state: 'failed' as const, error: next.error };
      }
      if (next?.state === 'raised') {
        const held = lines().find((each) => each.id === next.lineId);
        if (held !== undefined) {
          const raised: Line = {
            ...held,
            quantity: held.quantity + (quantity ?? addAmount(held.unit)),
            version: held.version + 1,
          };
          lines.update((current) =>
            current.map((each) => (each.id === raised.id ? raised : each))
          );
          return {
            state: 'added' as const,
            line: raised,
            merged: true,
            outcome: 'raised' as const,
            alreadyOnList: [],
            extra: options?.reportExtra === true ? (next.extra ?? null) : null,
          };
        }
      }
      if (next?.state === 'alreadyOnList') {
        const met = [
          ...next.lineIds
            .map((id) => lines().find((each) => each.id === id))
            .filter((each): each is Line => each !== undefined),
          ...(next.unseen ?? []),
        ];
        if (met.length > 0) {
          return {
            state: 'added' as const,
            line: met[0],
            merged: true,
            outcome: 'alreadyOnList' as const,
            alreadyOnList: met,
            extra: null,
          };
        }
      }

      if (outcome === 'failed') {
        return { state: 'failed' as const, error: writeError };
      }

      const added: Line = {
        id: 'server-id',
        listId,
        content,
        named: named !== false || (itemIds ?? []).length === 0,
        quantity: quantity ?? addAmount(unit ?? 'UNIT'),
        unit: unit ?? 'UNIT',
        itemIds: [...(itemIds ?? [])],
        // Following no group, like every line the composer adds: nothing on the
        // client creates a binding, so a double that invented one would put a `Keep`
        // control on a subscription no server would agree exists.
        productGroupId: null,
        groupItemIds: [],
        favoriteItemId: null,
        preferredSupermarketId: null,
        pieceEstimate: null,
        categoryId: null,
        reminder: AUTOMATIC_REMINDER,
        position: lines().length + 1,
        // Joined now, so it draws first (velista `0223`).
        joinedAt: joinedNow(lines()),
        approvalStatus: addedApproval,
        boughtCount: 0,
        lastSettlementOutcome: null,
        claimed: false,
        claimedByUserId: null,
        createdByUserId,
        approvedByUserId: null,
        version: 1,
      };
      lines.update((current) => [...current, added]);
      return {
        state: 'added' as const,
        line: added,
        merged: false,
        outcome: 'created' as const,
        alreadyOnList: [],
        extra: null,
      };
    },

    /**
     * As the real store reads it: whether the loaded lines carry the typed name, or
     * a loaded line holds every product of the add, at any amount (velista `0185`).
     */
    drawsBeforeAnswer: (
      _listId: string,
      content: string,
      itemIds?: readonly string[],
      options?: AddLineOptions
    ) =>
      itemIds !== undefined && itemIds.length > 0
        ? !addMayMeetProduct(lines(), itemIds)
        : options?.intoLineId === undefined &&
          options?.newLine !== true &&
          !addMayMeetLine(lines(), content),

    /** The next add answers this, before any add makes a line (velista `0170`). */
    answerAddWith: (
      answer:
        | { readonly state: 'failed'; readonly error: unknown }
        | {
            readonly state: 'raised';
            readonly lineId: string;
            readonly extra?: AbsorbedExtra | null;
          }
        | {
            readonly state: 'alreadyOnList';
            readonly lineIds: readonly string[];
            readonly unseen?: readonly Line[];
          }
    ) => {
      addAnswers.push(answer);
    },
    /** Every add waits until {@link releaseAdds}. */
    holdAdds: () => {
      addHeld = new Promise<void>((resolve) => {
        releaseAdd = resolve;
      });
    },
    releaseAdds: () => {
      addHeld = null;
      releaseAdd?.();
      releaseAdd = null;
    },

    /**
     * An edit, **applied** rather than only recorded.
     *
     * `addQuantity` below has always applied its change, and this did not, which was
     * fine while every caller only removed a product and checked the call. Velista plan
     * 0047 section 2 made the page add one, and the rule worth asserting there is what
     * the resulting set **is**: unioned onto what the line already carries, with a
     * product that was already on it a no-op rather than a duplicate. A double that
     * dropped the patch could not state that.
     */
    updateLine: async (
      lineId: string,
      patch?: {
        content?: string;
        named?: false;
        quantity?: number;
        unit?: LineUnit;
        itemIds?: readonly string[];
        adoptItemIds?: readonly string[];
        favoriteItemId?: string | null;
        preferredSupermarketId?: string | null;
        pieceEstimate?: PieceEstimate | null;
        categoryId?: string | null;
        reminder?: LineReminderChange;
        confirmMerge?: boolean;
        reportExtra?: boolean;
        allowSameName?: boolean;
      }
    ) => {
      calls.push({ kind: 'update', lineId, ...patch });
      if (updateHeld !== null) {
        await updateHeld;
      }

      const staged = updateAnswers.shift();
      if (staged?.state === 'failed') {
        return { state: 'failed' as const, error: staged.error };
      }
      if (staged !== undefined) {
        const target = staged.line?.id ?? lineId;
        // A merge this client confirmed, marked as the real store marks it.
        for (const gone of [
          staged.absorbedLineId,
          target === lineId ? undefined : lineId,
        ]) {
          if (gone !== undefined) {
            deletions.update((current) => new Map(current).set(gone, 'mine'));
          }
        }
        lines.update((current) =>
          current
            .filter(
              (l) =>
                l.id !== staged.absorbedLineId &&
                (target === lineId || l.id !== lineId)
            )
            .map((l) =>
              l.id === target
                ? {
                    ...l,
                    ...(target === lineId && patch?.content !== undefined
                      ? { content: patch.content }
                      : {}),
                    ...(target === lineId && patch?.quantity !== undefined
                      ? { quantity: patch.quantity }
                      : {}),
                    ...staged.line,
                  }
                : l
            )
        );
        const answered = lines().find((l) => l.id === target);
        return {
          state: 'succeeded' as const,
          line: answered as Line,
          absorbedLineId: staged.absorbedLineId ?? null,
          extra: patch?.reportExtra === true ? (staged.extra ?? null) : null,
        };
      }

      if (outcome === 'failed') {
        return { state: 'failed' as const, error: writeError };
      }

      if (patch !== undefined) {
        const adopting = new Set(patch.adoptItemIds ?? []);
        const stillOn =
          patch.itemIds === undefined ? null : new Set(patch.itemIds);

        lines.update((current) =>
          current.map((l) =>
            l.id === lineId
              ? {
                  ...l,
                  ...(patch.content === undefined
                    ? {}
                    : { content: patch.content }),
                  ...(patch.named === false
                    ? { named: false }
                    : patch.content === undefined
                      ? {}
                      : { named: true }),
                  ...(patch.quantity === undefined
                    ? {}
                    : { quantity: patch.quantity }),
                  // What the quantity counts (velista `0183`), sent with it.
                  ...(patch.unit === undefined ? {} : { unit: patch.unit }),
                  ...(patch.itemIds === undefined
                    ? {}
                    : { itemIds: patch.itemIds }),
                  ...(patch.favoriteItemId === undefined
                    ? {}
                    : { favoriteItemId: patch.favoriteItemId }),
                  ...(patch.preferredSupermarketId === undefined
                    ? {}
                    : { preferredSupermarketId: patch.preferredSupermarketId }),
                  ...(patch.pieceEstimate === undefined
                    ? {}
                    : { pieceEstimate: patch.pieceEstimate }),
                  ...(patch.categoryId === undefined
                    ? {}
                    : { categoryId: patch.categoryId }),
                  ...(patch.reminder === undefined
                    ? {}
                    : { reminder: reminderAfter(l, patch) }),
                  // Provenance moves one way (backend plan 0070, section 3), and the
                  // double has to move it: the feedback for `Keep` is the chip
                  // changing cluster, so a double that left this alone would let a
                  // spec pass over a gesture that visibly did nothing.
                  groupItemIds: l.groupItemIds.filter(
                    (itemId) =>
                      !adopting.has(itemId) &&
                      (stillOn === null || stillOn.has(itemId))
                  ),
                }
              : l
          )
        );
      }
      const edited = lines().find((l) => l.id === lineId);
      return edited === undefined
        ? { state: 'failed' as const, error: null }
        : {
            state: outcome as 'succeeded' | 'overwritten',
            line: edited,
            absorbedLineId: null,
            extra: null,
          };
    },

    addQuantity: async (lineId: string, delta: number) => {
      calls.push({ kind: 'quantity', lineId, delta });
      const before = lines().find((l) => l.id === lineId);
      // Patched as the request leaves, as the real store does, and put back on a
      // failure, so a page that draws the store sees the number it would see.
      lines.update((current) =>
        current.map((l) =>
          l.id === lineId
            ? { ...l, quantity: Math.max(0, l.quantity + delta) }
            : l
        )
      );
      const fails = outcome === 'failed' || quantityFailures > 0;
      quantityFailures = Math.max(0, quantityFailures - 1);
      if (quantityHeld !== null) {
        await quantityHeld;
      }
      if (fails && before !== undefined) {
        lines.update((current) =>
          current.map((l) => (l.id === lineId ? before : l))
        );
      }
      return written(fails ? 'failed' : outcome);
    },

    /**
     * A merge by id (velista `0221`): recorded, held with the edits, and answered
     * from what is staged, or else as the server answers it: the line above on the
     * list survives with the sum, and the other leaves, marked as this client's.
     */
    mergeLines: async (lineId: string, otherLineId: string) => {
      calls.push({ kind: 'merge', lineId, otherLineId });
      if (updateHeld !== null) {
        await updateHeld;
      }
      const staged = mergeAnswers.shift();
      if (staged !== undefined) {
        return { state: 'failed' as const, error: staged.error };
      }
      const one = lines().find((l) => l.id === lineId);
      const other = lines().find((l) => l.id === otherLineId);
      if (outcome === 'failed' || one === undefined || other === undefined) {
        return { state: 'failed' as const, error: writeError };
      }
      const [survivor, absorbed] =
        compareLineOrder(one, other) <= 0 ? [one, other] : [other, one];
      const merged: Line = {
        ...survivor,
        quantity: survivor.quantity + absorbed.quantity,
        itemIds: [...new Set([...survivor.itemIds, ...absorbed.itemIds])],
      };
      deletions.update((current) => new Map(current).set(absorbed.id, 'mine'));
      lines.update((current) =>
        current
          .filter((l) => l.id !== absorbed.id)
          .map((l) => (l.id === merged.id ? merged : l))
      );
      return {
        state: 'succeeded' as const,
        line: merged,
        absorbedLineId: absorbed.id,
      };
    },

    /**
     * A zone list raise (velista `0208`): recorded with its flag, patched at once as
     * the real store does, then patched again from the staged answer.
     */
    raiseReportingExtra: async (lineId: string, delta: number) => {
      calls.push({ kind: 'quantity', lineId, delta, reportExtra: true });
      const before = lines().find((l) => l.id === lineId);
      lines.update((current) =>
        current.map((l) =>
          l.id === lineId
            ? { ...l, quantity: Math.max(0, l.quantity + delta) }
            : l
        )
      );
      const answer = raiseAnswers.shift() ?? {
        extra: { above: 0, countable: 0, buyers: [] },
      };
      const fails = outcome === 'failed' || quantityFailures > 0;
      quantityFailures = Math.max(0, quantityFailures - 1);
      // The answer comes back after the request went out, as the network's does,
      // never in the task that sent it.
      await (raiseHeld ?? Promise.resolve());
      if (fails || before === undefined) {
        lines.update((current) =>
          current.map((l) => (l.id === lineId && before ? before : l))
        );
        return { ...written('failed'), extra: null, quantity: null };
      }
      // The line holds what it holds now, plus the delta, unless the answer names
      // another amount (somebody else's write that landed in between).
      if (answer.quantity !== undefined) {
        const quantity = answer.quantity;
        lines.update((current) =>
          current.map((l) => (l.id === lineId ? { ...l, quantity } : l))
        );
      }
      const held = lines().find((l) => l.id === lineId)?.quantity ?? null;
      return { ...written(outcome), extra: answer.extra, quantity: held };
    },

    /**
     * "Count the extra" (velista `0208`): recorded, patched at once to `expect -
     * amount` as the real store does, then settled by the staged answer: counted, a
     * stale refusal that leaves the server's amount, or a failure that puts the line
     * back.
     */
    countExtra: async (lineId: string, amount: number, expect: number) => {
      calls.push({ kind: 'countExtra', lineId, amount, expect });
      const before = lines().find((l) => l.id === lineId);
      if (before === undefined) {
        return { state: 'failed' as const, error: null };
      }
      const set = (quantity: number) =>
        lines.update((current) =>
          current.map((l) => (l.id === lineId ? { ...l, quantity } : l))
        );
      set(expect - amount);
      const answer = countAnswers.shift() ?? { state: 'counted' as const };
      await (countHeld ?? Promise.resolve());
      if (answer.state === 'stale') {
        set(answer.quantity);
        return { state: 'stale' as const };
      }
      if (answer.state === 'failed') {
        set(before.quantity);
        return {
          state: 'failed' as const,
          error: answer.error ?? writeError,
        };
      }
      return { state: 'counted' as const };
    },

    settle: async (
      lineId: string,
      settleOutcome: SettlementOutcome,
      settleOptions?: SettleLineOptions
    ) => {
      calls.push({
        kind: 'settle',
        lineId,
        outcome: settleOutcome,
        ...settleOptions,
      });
      if (updateHeld !== null) {
        await updateHeld;
      }
      if (outcome === 'failed') {
        return { state: 'failed' as const, error: writeError };
      }

      const bought =
        settleOutcome === 'BOUGHT' ? (settleOptions?.quantity ?? 1) : 0;
      let settled: Line | null = null;
      lines.update((current) =>
        current.map((l) => {
          if (l.id !== lineId) {
            return l;
          }
          settled = {
            ...l,
            quantity: Math.max(0, l.quantity - bought),
            boughtCount: l.boughtCount + (settleOutcome === 'BOUGHT' ? 1 : 0),
            lastSettlementOutcome: settleOutcome,
          };
          return settled;
        })
      );
      return settled === null
        ? { state: 'failed' as const, error: new Error('no such line') }
        : { state: 'settled' as const, line: settled };
    },

    loadSettlements: async () => undefined,
    loadItemSettlements: async () => undefined,
    settlementsOf: (lineId: string) => settlements().get(lineId),
    itemSettlementsOf: (lineId: string) => itemSettlements().get(lineId),

    /**
     * The paging half (velista plan 0047, section 4).
     *
     * `hasMore` is stated as a fact about the fixture rather than derived from a
     * cursor, because a page spec wants to say "there is another page" and press the
     * button, not to drive two requests and a merge. The real cursor arithmetic is
     * covered against the real store in its own spec.
     *
     * A further page **appends** what the options seeded as `morePage`, which is what
     * lets a spec assert the rule that matters: page two joins page one rather than
     * replacing it.
     */
    hasMoreSettlements: (lineId: string) =>
      (moreSettlements.get(lineId)?.length ?? 0) > 0,
    hasMoreItemSettlements: (lineId: string) =>
      (moreItemSettlements.get(lineId)?.length ?? 0) > 0,
    loadMoreSettlements: async (lineId: string) => {
      calls.push({ kind: 'moreSettlements', lineId });
      const next = moreSettlements.get(lineId) ?? [];
      moreSettlements.delete(lineId);
      settlements.update((current) =>
        new Map(current).set(lineId, [...(current.get(lineId) ?? []), ...next])
      );
    },
    loadMoreItemSettlements: async (line: Line) => {
      calls.push({ kind: 'moreItemSettlements', lineId: line.id });
      const next = moreItemSettlements.get(line.id) ?? [];
      moreItemSettlements.delete(line.id);
      itemSettlements.update((current) =>
        new Map(current).set(line.id, [
          ...(current.get(line.id) ?? []),
          ...next,
        ])
      );
    },
    claimOf: (lineId: string) => claims().get(lineId) ?? null,
    claims: () => claims(),
    setClaim: (lineId: string, claimedByUserId: string | null) => {
      claims.update((current) => {
        const next = new Map(current);
        if (claimedByUserId === null) {
          next.delete(lineId);
        } else {
          next.set(lineId, claimedByUserId);
        }
        return next;
      });
    },
    recordSettlement: () => undefined,

    setApproval: async (lineId: string, status: LineApprovalStatus) => {
      calls.push({ kind: 'approval', lineId, status });
      return written(outcome);
    },

    deleteLine: async (lineId: string) => {
      calls.push({ kind: 'delete', lineId });
      if (outcome === 'failed') {
        return { state: 'failed' as const, error: writeError };
      }
      deletions.update((current) => new Map(current).set(lineId, 'mine'));
      lines.update((current) => current.filter((l) => l.id !== lineId));
      return { state: 'deleted' as const };
    },

    deletionOf: (lineId: string) => deletions().get(lineId) ?? null,
    acknowledgeDeletion: (lineId: string) => {
      deletions.update((current) => new Map(current).set(lineId, 'seen'));
    },
    /** Somebody else deleted the line: the event reached the store. */
    deleteByOthers: (lineId: string) => {
      deletions.update((current) => new Map(current).set(lineId, 'others'));
      lines.update((current) => current.filter((l) => l.id !== lineId));
    },

    recordCommentCount: (lineId: string, count: number) => {
      commentCounts.update((current) => new Map(current).set(lineId, count));
    },
    recordComments: (lineId: string, page: readonly Comment[]) => {
      comments.update((current) => new Map(current).set(lineId, page));
      commentCounts.update((current) =>
        new Map(current).set(lineId, page.length)
      );
    },
    /** Prepends, because the real store holds the wire's newest first order. */
    addComment: (comment: Comment) => {
      comments.update((current) => {
        const held = current.get(comment.lineId) ?? [];
        return new Map(current).set(comment.lineId, [comment, ...held]);
      });
    },
    dismissNote: (lineId: string) => {
      writes.update((current) => {
        const next = new Map(current);
        next.delete(lineId);
        return next;
      });
    },
    forget: () => undefined,

    /** Move the store while a fixture is mounted, to test a live update. */
    set: (next: readonly Line[]) => lines.set(next),
    setState: (next: LineLoadState, cause: unknown = null) => {
      state.set(next);
      error.set(cause);
    },
    setComplete: (next: boolean) => complete.set(next),
    setWriteOutcome: (
      next: 'succeeded' | 'failed' | 'overwritten',
      error?: unknown
    ) => {
      outcome = next;
      if (error !== undefined) {
        writeError = error;
      }
    },
    /** What the next failures fail with, for a spec of a refusal (plan 0228). */
    setWriteError: (error: unknown) => {
      writeError = error;
    },
    /** Stage what the next edit answers. See `updateAnswers`. */
    answerNextUpdate: (answer: (typeof updateAnswers)[number]) => {
      updateAnswers.push(answer);
    },
    /** Keep every edit and settle in flight until `releaseWrites`. */
    holdWrites: () => {
      updateHeld = new Promise<void>((resolve) => {
        releaseUpdate = resolve;
      });
    },
    releaseWrites: () => {
      updateHeld = null;
      releaseUpdate?.();
      releaseUpdate = null;
    },
    /** Stage what the next raise that counts the extra answers (velista `0207`). */
    answerNextRaise: (answer: (typeof raiseAnswers)[number]) => {
      raiseAnswers.push(answer);
    },
    answerNextCount: (answer: (typeof countAnswers)[number]) => {
      countAnswers.push(answer);
    },
    /** Keep every count in flight until `releaseCounts`. */
    holdCounts: () => {
      countHeld = new Promise<void>((resolve) => {
        releaseCount = resolve;
      });
    },
    releaseCounts: () => {
      countHeld = null;
      releaseCount?.();
      releaseCount = null;
    },
    /** Keep every plain delta in flight until `releaseQuantities` (velista `0221`). */
    holdQuantities: () => {
      quantityHeld = new Promise<void>((resolve) => {
        releaseQuantity = resolve;
      });
    },
    releaseQuantities: () => {
      quantityHeld = null;
      releaseQuantity?.();
      releaseQuantity = null;
    },
    /** Fail the next delta only, plain or raising (velista `0221`). */
    failNextQuantity: () => {
      quantityFailures++;
    },
    /** Stage a refusal of the next merge by id (velista `0221`). */
    refuseNextMerge: (error: unknown) => {
      mergeAnswers.push({ error });
    },
    /** Keep every raise that reports the extra in flight until `releaseRaises`. */
    holdRaises: () => {
      raiseHeld = new Promise<void>((resolve) => {
        releaseRaise = resolve;
      });
    },
    releaseRaises: () => {
      raiseHeld = null;
      releaseRaise?.();
      releaseRaise = null;
    },
    /** What a created line comes back as. APPROVED is the backend's auto approve. */
    setAddedApproval: (next: LineApprovalStatus) => {
      addedApproval = next;
    },
    setNote: (
      lineId: string,
      note: {
        readonly outcome: 'pending' | 'failed' | 'overwritten';
        readonly error?: unknown;
        readonly byUserId: string | null;
      }
    ) =>
      writes.update((current) =>
        new Map(current).set(lineId, {
          ...note,
          error: note.error ?? (note.outcome === 'failed' ? writeError : null),
        })
      ),
  };
}

export type FakeLineStore = ReturnType<typeof fakeLineStore>;

/** {@link fakeLineStore} bound to the real token. */
export function provideFakeLineStore(store: FakeLineStore): Provider {
  return { provide: LineStore, useValue: store };
}

/**
 * A `MemberNames` that resolves whatever map it was given.
 *
 * The absence of a name is the interesting case rather than the presence of one: a
 * comment outlives its author's membership, so an unresolved id has to render as a
 * neutral phrase and never as an id (plan 0012, section 5.4).
 */
export function fakeMemberNames(
  names: Readonly<Record<string, string>> = {},
  members: readonly Membership[] = []
) {
  /**
   * Every zone whose members were asked for, in order and without repeats.
   *
   * `ensure` is a request in production, so **whether** a screen makes it is a design
   * decision rather than plumbing: plan 0022 asks for a group's names only once
   * somebody is actually present in it, so that an advisory row costs nothing on a
   * dashboard where nobody is. That is a property of the call and can only be asserted
   * on the double.
   */
  const asked: string[] = [];

  return {
    nameOf: (_zoneId: string, userId: string) => names[userId] ?? null,
    /**
     * The role from whichever seeded membership carries this user id, or null.
     *
     * Read off `members` rather than taking a map of its own, so a fixture cannot seed
     * a role for somebody the share sheet has never heard of. Null is the ordinary
     * answer for a fake given only names, which is the state every screen is in before
     * the members request lands.
     */
    roleOf: (_zoneId: string, userId: string) =>
      members.find((member) => member.userId === userId)?.role ?? null,
    membersOf: () => members,
    ensure: async (zoneId: string) => {
      if (!asked.includes(zoneId)) {
        asked.push(zoneId);
      }
    },
    prime: () => undefined,
    asked,
  };
}

export function provideFakeMemberNames(
  store: ReturnType<typeof fakeMemberNames>
): Provider {
  return { provide: MemberNames, useValue: store };
}

/** What a fake catalog says a product is called, and whether it says anything at all. */
export interface FakeItemNamesOptions {
  /** The products it can name, by id. Anything else answers null. */
  readonly items?: readonly CatalogItem[];
  /**
   * Ids whose lookup **failed**, as opposed to answering with nothing.
   *
   * The one distinction this double exists to make (velista plan 0047, section 1.2):
   * a screen draws a failed lookup and a withdrawn product differently, and a fake
   * that could only be empty could not tell a spec which one it was showing.
   */
  readonly failed?: readonly string[];
  /** Ids the lookup has not answered about yet, which a row draws as bones. */
  readonly pending?: readonly string[];
}

/**
 * An `ItemNames` that simply knows what you told it.
 *
 * A double rather than the real holder over a fake catalog, for `fakeZoneStore`'s
 * reason: a screen spec wants to state "this product is called Whole milk and that one
 * could not be read" as a fact about the world, not to drive a request and await it.
 * The real holder's own behaviour, which is asking once per id and clearing a failure
 * when a later answer arrives, is covered against the real thing in its own spec.
 */
export function fakeItemNames(options: FakeItemNamesOptions = {}) {
  const items = options.items ?? [];
  const failed = new Set(options.failed ?? []);
  const pending = new Set(options.pending ?? []);
  const asked: string[][] = [];
  const refreshed: string[][] = [];
  const itemOf = (itemId: string) =>
    items.find((row) => row.id === itemId) ?? null;

  return {
    nameOf: itemOf,
    anyFailed: (itemIds: readonly string[]) =>
      itemIds.some((itemId) => failed.has(itemId)),
    settled: (itemId: string) => !pending.has(itemId),
    pricesOf: (itemId: string): LineProductPriceRead => {
      const item = itemOf(itemId);
      if (item !== null) {
        return itemShopPrices({ chainPrices: item.chainPrices ?? [] });
      }
      if (failed.has(itemId)) {
        return null;
      }
      return pending.has(itemId) ? undefined : [];
    },
    /** The record's size fields (velista `0183`), as `ItemNames.sizingOf`. */
    sizingOf: (itemId: string): LineUnitProductRead => {
      const item = itemOf(itemId);
      if (item !== null) {
        return item;
      }
      return pending.has(itemId) ? undefined : null;
    },
    ensure: async (itemIds: readonly string[]) => {
      asked.push([...itemIds]);
    },
    refresh: async (itemIds: readonly string[]) => {
      refreshed.push([...itemIds]);
    },
    prime: () => undefined,
    /** Every set that was asked for, in order, so a spec can assert one request. */
    asked,
    /** Every set read again with its prices (velista `0145`), in order. */
    refreshed,
  };
}

export type FakeItemNames = ReturnType<typeof fakeItemNames>;

export function provideFakeItemNames(
  store: FakeItemNames = fakeItemNames()
): Provider {
  return { provide: ItemNames, useValue: store };
}

/**
 * A `CategoryStore` that holds what you gave it (velista `0118`).
 *
 * Holds nothing by default, which is the state every screen is in before the tree
 * lands: lookups miss and nothing is ranked. {@link land} is the tree arriving later,
 * for a spec that asserts a list re-sorts. The real store's own behaviour, asking
 * once and retrying after a failure, is covered against the real thing in its spec.
 */
export function fakeCategoryStore(rows: readonly CategoryNode[] | null = null) {
  const tree = signal(
    rows === null ? EMPTY_CATEGORY_TREE : buildCategoryTree(rows)
  );
  const state = signal<CategoryTreeState>(rows === null ? 'idle' : 'loaded');
  let ensured = 0;

  return {
    state: state.asReadonly(),
    tree: tree.asReadonly(),
    loaded: computed(() => state() === 'loaded'),
    roots: computed(() => tree().roots),
    byId: (categoryId: string) => tree().byId.get(categoryId) ?? null,
    bySlug: (slug: string) => tree().bySlug.get(slug) ?? null,
    rank: (categoryId: string) => tree().ranks.get(categoryId) ?? null,
    ensure: async () => {
      ensured += 1;
      // A failed read asked again is in flight, as the real store's would be.
      if (state() === 'failed') {
        state.set('loading');
      }
    },
    prime: (next: readonly CategoryNode[]) => {
      tree.set(buildCategoryTree(next));
      state.set('loaded');
    },
    /** The tree arriving, as the real store's read landing would. */
    land: (next: readonly CategoryNode[]) => {
      tree.set(buildCategoryTree(next));
      state.set('loaded');
    },
    /** The read failing, as the real store's does when the catalog will not answer. */
    fail: () => {
      state.set('failed');
    },
    /** How many times a screen asked for the tree. */
    ensured: () => ensured,
  };
}

export type FakeCategoryStore = ReturnType<typeof fakeCategoryStore>;

export function provideFakeCategoryStore(
  store: FakeCategoryStore = fakeCategoryStore()
): Provider {
  return { provide: CategoryStore, useValue: store };
}

/**
 * What the server calculated about when a line is bought (velista `0231`), for a page
 * whose spec is not about it. Nothing answered by default, as on a slow read.
 */
export function fakeLineReminderStore(
  answers: Readonly<Record<string, LineReminder>> = {}
) {
  const held = signal<Readonly<Record<string, LineReminder>>>(answers);
  const failing = signal(false);
  const watched: string[] = [];

  return {
    of: (lineId: string): LineReminder | undefined => held()[lineId],
    failed: (lineId: string) => failing() && held()[lineId] === undefined,
    watch: (_listId: string, lineId: string) => {
      watched.push(lineId);
      return () => {
        watched.splice(watched.indexOf(lineId), 1);
      };
    },
    /** The read landing. */
    land: (lineId: string, reminder: LineReminder) =>
      held.update((current) => ({ ...current, [lineId]: reminder })),
    /** Every read failing. */
    fail: () => failing.set(true),
    /** The lines some screen draws now. */
    watched: (): readonly string[] => watched,
  };
}

export type FakeLineReminderStore = ReturnType<typeof fakeLineReminderStore>;

export function provideFakeLineReminderStore(
  store: FakeLineReminderStore = fakeLineReminderStore()
): Provider {
  return { provide: LineReminderStore, useValue: store };
}

/** What a fake catalog says a group is called (velista plan 0065, section 2.1). */
export interface FakeGroupNamesOptions {
  /** The groups it knows. An id not in here resolves to null, as a gone group does. */
  readonly groups?: readonly ProductGroup[];
  /**
   * Ids whose lookup **failed**, as opposed to answering with nothing.
   *
   * `FakeItemNames`' distinction, kept here for the same reason even though both
   * cases draw the same heading today: the page is entitled to start telling them
   * apart, and a double that could not say which one it was in would make that
   * change untestable.
   */
  readonly failed?: readonly string[];
}

/** A `GroupNames` that simply knows what you told it. `fakeItemNames`' twin. */
export function fakeGroupNames(options: FakeGroupNamesOptions = {}) {
  const groups = options.groups ?? [];
  const failed = new Set(options.failed ?? []);
  const asked: string[][] = [];

  return {
    nameOf: (groupId: string) =>
      groups.find((row) => row.id === groupId) ?? null,
    anyFailed: (groupIds: readonly string[]) =>
      groupIds.some((groupId) => failed.has(groupId)),
    ensure: async (groupIds: readonly string[]) => {
      asked.push([...groupIds]);
    },
    prime: () => undefined,
    /** Every set that was asked for, in order, so a spec can assert one request. */
    asked,
  };
}

export type FakeGroupNames = ReturnType<typeof fakeGroupNames>;

export function provideFakeGroupNames(
  store: FakeGroupNames = fakeGroupNames()
): Provider {
  return { provide: GroupNames, useValue: store };
}

/** What a fake catalog says a product group holds. */
export interface FakeGroupMembersOptions {
  /** Group id to its members. A group not in here has not answered yet. */
  readonly members?: Readonly<Record<string, readonly CatalogItem[]>>;
  /** Groups whose read failed. */
  readonly failed?: readonly string[];
}

/** A `GroupMembers` that knows what you told it, at every scope alike. */
export function fakeGroupMembers(options: FakeGroupMembersOptions = {}) {
  const members = options.members ?? {};
  const failed = new Set(options.failed ?? []);
  const asked: { groupIds: string[]; scope?: GroupMembersScope }[] = [];

  const entry = (groupId: string): GroupMembersEntry | null => {
    if (failed.has(groupId)) {
      return { status: 'failed' };
    }
    const found = members[groupId];
    return found === undefined ? null : { status: 'ready', members: found };
  };

  return {
    entry: (groupId: string, _scope?: GroupMembersScope) => entry(groupId),
    membersOf: (groupId: string, _scope?: GroupMembersScope) => {
      const found = entry(groupId);
      return found?.status === 'ready' ? found.members : null;
    },
    ensure: async (groupIds: readonly string[], scope?: GroupMembersScope) => {
      asked.push({ groupIds: [...groupIds], scope });
    },
    /** Every read that was asked for, in order, with its scope. */
    asked,
  };
}

export type FakeGroupMembers = ReturnType<typeof fakeGroupMembers>;

export function provideFakeGroupMembers(
  store: FakeGroupMembers = fakeGroupMembers()
): Provider {
  return { provide: GroupMembers, useValue: store };
}

/** Who a fake says is present, per zone and per list (plan 0017). */
export interface FakePresenceOptions {
  /** Zone id to the user ids online in it. */
  readonly online?: Readonly<Record<string, readonly string[]>>;
  /** List id to the user ids looking at it. */
  readonly viewers?: Readonly<Record<string, readonly string[]>>;
  /** List id to `userId -> lineId`, for who is editing what. */
  readonly editors?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * List id to `userId -> when this client first saw them`, in epoch milliseconds.
   *
   * Absent is the interesting case rather than present: a viewer with no arrival time
   * is what every page draws on its first frame and after every reconnection, so it is
   * the state the header's panel has to read well.
   */
  readonly since?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/**
 * A `PresenceStore` holding whatever it was given, with no socket behind it.
 *
 * Takes user ids rather than `PresenceUser`s because that is what the wire carries:
 * presence payloads have no username in them, so a double that accepted names would
 * let a screen pass a test by rendering a field the server never sends
 * (plan 0017, section 3.4).
 */
export function fakePresenceStore(options: FakePresenceOptions = {}) {
  const users = (ids: readonly string[] = []): readonly PresenceUser[] =>
    ids.map((userId) => ({ userId, username: '' }));

  const editorsOf = (listId: string): readonly PresenceEditor[] =>
    Object.entries(options.editors?.[listId] ?? {}).map(([userId, lineId]) => ({
      userId,
      username: '',
      lineId,
    }));

  return {
    onlineIn: (zoneId: string) => users(options.online?.[zoneId]),
    viewersOf: (listId: string) => users(options.viewers?.[listId]),
    viewerSince: (listId: string, userId: string) => {
      const at = options.since?.[listId]?.[userId];
      return at === undefined ? null : new Date(at);
    },
    editorsOf,
    editorOfLine: (listId: string, lineId: string) =>
      editorsOf(listId).find((editor) => editor.lineId === lineId) ?? null,
    forList: (listId: string) =>
      computed(() => ({
        listId,
        viewers: users(options.viewers?.[listId]),
        editors: editorsOf(listId),
      })),
    clear: () => undefined,
  };
}

export type FakePresenceStore = ReturnType<typeof fakePresenceStore>;

/** {@link fakePresenceStore} bound to the real token. */
export function provideFakePresenceStore(
  store: FakePresenceStore = fakePresenceStore()
): Provider {
  return { provide: PresenceStore, useValue: store };
}

/** One recorded call to a faked membership service. */
export interface MembershipCall {
  readonly method:
    | 'listMembers'
    | 'approve'
    | 'reject'
    | 'kick'
    | 'ban'
    | 'setRole'
    | 'transferOwnership'
    | 'setUsername';
  readonly zoneId: string;
  readonly membershipId?: string;
  /** What `listMembers` was asked for, which is where rule G2 is observable. */
  readonly statuses?: readonly MembershipStatus[];
  readonly role?: string;
  readonly username?: string;
}

/** What a faked membership service does when asked. */
export interface FakeMembershipOptions {
  readonly members?: readonly Membership[];
  readonly nextCursor?: string | null;
  /** What each method throws, if anything. Keyed by method, so one fake covers a screen. */
  readonly rejectWith?: Partial<Record<MembershipCall['method'], unknown>>;
}

/**
 * A `MembershipServiceI` that records what it was asked and answers without a transport.
 *
 * The `statuses` it recorded is the interesting part: rule G2 says an ordinary member
 * must not ask for the pending ones, because the server answers `forbidden` rather than
 * an empty page. That is a property of the **request**, so it can only be asserted on
 * the double.
 */
export function fakeMembershipService(options: FakeMembershipOptions = {}) {
  const members = signal<readonly Membership[]>(options.members ?? []);
  const calls: MembershipCall[] = [];

  function refuseIfAsked(method: MembershipCall['method']): void {
    const rejection = options.rejectWith?.[method];
    if (rejection !== undefined) {
      throw rejection;
    }
  }

  function patch(
    membershipId: string,
    changes: Partial<Membership>
  ): Membership {
    const existing = members().find((member) => member.id === membershipId);
    const updated: Membership = {
      id: membershipId,
      zoneId: existing?.zoneId ?? 'zone-1',
      userId: existing?.userId ?? 'u-other',
      username: existing?.username ?? '',
      role: existing?.role ?? 'MEMBER',
      status: existing?.status ?? 'APPROVED',
      ...changes,
    };

    members.update((current) =>
      current.map((member) => (member.id === membershipId ? updated : member))
    );
    return updated;
  }

  const service: MembershipServiceI = {
    listMembers: async (zoneId, listOptions) => {
      calls.push({
        method: 'listMembers',
        zoneId,
        statuses: listOptions?.statuses,
      });
      refuseIfAsked('listMembers');

      const statuses = listOptions?.statuses ?? ['APPROVED'];
      return {
        items: members().filter((member) => statuses.includes(member.status)),
        nextCursor: options.nextCursor ?? null,
      };
    },

    approve: async (zoneId, membershipId) => {
      calls.push({ method: 'approve', zoneId, membershipId });
      refuseIfAsked('approve');
      return patch(membershipId, { status: 'APPROVED' });
    },

    reject: async (zoneId, membershipId) => {
      calls.push({ method: 'reject', zoneId, membershipId });
      refuseIfAsked('reject');
      members.update((current) =>
        current.filter((member) => member.id !== membershipId)
      );
      return membershipId;
    },

    kick: async (zoneId, membershipId) => {
      calls.push({ method: 'kick', zoneId, membershipId });
      refuseIfAsked('kick');
      return patch(membershipId, { status: 'KICKED' });
    },

    ban: async (zoneId, membershipId) => {
      calls.push({ method: 'ban', zoneId, membershipId });
      refuseIfAsked('ban');
      return patch(membershipId, { status: 'BANNED' });
    },

    setRole: async (zoneId, membershipId, role) => {
      calls.push({ method: 'setRole', zoneId, membershipId, role });
      refuseIfAsked('setRole');
      return patch(membershipId, { role });
    },

    transferOwnership: async (zoneId, membershipId) => {
      calls.push({ method: 'transferOwnership', zoneId, membershipId });
      refuseIfAsked('transferOwnership');
      return {
        id: zoneId,
        name: 'Flat 3B',
        status: 'ACTIVE',
        ownerUserId: 'u-other',
      };
    },

    setUsername: async (zoneId, membershipId, username) => {
      calls.push({ method: 'setUsername', zoneId, membershipId, username });
      refuseIfAsked('setUsername');
      return patch(membershipId, { username });
    },
  };

  return {
    ...service,
    /** Everything the screen asked for, in order. */
    calls: calls as readonly MembershipCall[],
    /** What the fake currently holds. */
    members: () => members(),
  };
}

export type FakeMembershipService = ReturnType<typeof fakeMembershipService>;

/** {@link fakeMembershipService} bound to the real token. */
export function provideFakeMembershipService(
  service: FakeMembershipService
): Provider {
  return { provide: MEMBERSHIP_SERVICE, useValue: service };
}

/**
 * The real `AccountNotice`, provided.
 *
 * Deliberately not a double: it is one signal and two setters with no dependencies, so
 * faking it would mean writing the same object twice and would let a spec pass against
 * behaviour the app does not have.
 */
export function provideAccountNotice(): Provider {
  return AccountNotice;
}

/** How a faked `ProfileStore` should present the caller (plan 0015). */
export interface FakeProfileOptions {
  readonly profile?: UserProfile | null;
  readonly state?: ProfileLoad;
  readonly error?: unknown;
  /** What `rename` throws back as its failure, if anything. */
  readonly renameRejectsWith?: unknown;
  /** What `remove` throws back as its failure, if anything. */
  readonly removeRejectsWith?: unknown;
  /** The names `suggestUsername` hands out, in turn. */
  readonly suggestions?: readonly string[];
}

/** One recorded call to a faked `ProfileStore`. */
export type ProfileCall =
  | { readonly method: 'load' }
  | {
      readonly method: 'rename';
      readonly username: string;
      readonly scope: UsernameScope;
    }
  | { readonly method: 'remove' }
  | { readonly method: 'completeSetup' }
  | { readonly method: 'suggestUsername' }
  | { readonly method: 'acceptTerms'; readonly version: string }
  | { readonly method: 'clear' };

/**
 * A `ProfileStore` that answers without a transport.
 *
 * {@link fakeZoneStore}'s reasoning, and one thing specific to this store: the real one
 * writes the **response** into itself rather than the string it was handed, so a fake
 * that echoed the argument would let a page pass a test the server would fail. This one
 * updates its held profile from the argument only because it has no server to normalize
 * it, and `ProfileStore` keeps its own spec for the part that matters.
 */
export function fakeProfileStore(options: FakeProfileOptions = {}) {
  const calls: ProfileCall[] = [];
  const profile = signal<UserProfile | null>(options.profile ?? null);
  const state = signal<ProfileLoad>(options.state ?? 'loaded');
  const setupMarked = signal(false);
  const appState = computed(() => profile()?.appState ?? null);
  let suggested = 0;

  return {
    profile: profile.asReadonly(),
    state: state.asReadonly(),
    error: () => options.error ?? null,
    username: computed(() => {
      const held = profile();
      return held === null || held.username === '' ? null : held.username;
    }),

    load: async () => {
      calls.push({ method: 'load' });
    },

    appState,

    /** The real rule, on the fake's own state: a mark wins, else the held stamp. */
    setupPending: computed<boolean | null>(() => {
      if (setupMarked()) {
        return false;
      }
      const held = appState();
      return held === null ? null : held.setupCompletedAt === null;
    }),

    completeSetup: () => {
      calls.push({ method: 'completeSetup' });
      setupMarked.set(true);
    },

    suggestUsername: async () => {
      calls.push({ method: 'suggestUsername' });
      const pool = options.suggestions ?? ['Quiet Harbour'];
      const name = pool[suggested % pool.length];
      suggested += 1;
      return name;
    },

    /** Put a profile in, as a load that answered would. */
    setProfile: (next: UserProfile | null) => profile.set(next),

    rename: async (username: string, scope: UsernameScope) => {
      calls.push({ method: 'rename', username, scope });
      if (options.renameRejectsWith !== undefined) {
        return { state: 'failed' as const, error: options.renameRejectsWith };
      }

      profile.update((held) => (held === null ? held : { ...held, username }));
      return { state: 'renamed' as const };
    },

    remove: async () => {
      calls.push({ method: 'remove' });
      return options.removeRejectsWith !== undefined
        ? { state: 'failed' as const, error: options.removeRejectsWith }
        : { state: 'deleted' as const };
    },

    clear: () => {
      calls.push({ method: 'clear' });
      profile.set(null);
    },

    /** The real rule: the held profile's terms block, or null (velista `0173`). */
    terms: computed(() => profile()?.terms ?? null),

    acceptTerms: async (version: string) => {
      calls.push({ method: 'acceptTerms', version });
    },

    /** Everything the page asked for, in order. */
    calls: calls as readonly ProfileCall[],
  };
}

export type FakeProfileStore = ReturnType<typeof fakeProfileStore>;

/** {@link fakeProfileStore} bound to the real class. */
export function provideFakeProfileStore(
  store: FakeProfileStore = fakeProfileStore()
): Provider {
  return { provide: ProfileStore, useValue: store };
}

/**
 * An `AfterSignIn` that answers at once, or holds until a spec lets it go.
 *
 * The real step has its own spec. A page's spec asks one question of it: was the wait
 * over before the page navigated. `hold()` keeps the next waits open, `release()`
 * lets every open one go, and `log` records both ends in order.
 */
export function fakeAfterSignIn() {
  const log: Array<'settle' | 'settled'> = [];
  const open: Array<() => void> = [];
  let holding = false;

  return {
    settle: (): Promise<void> => {
      log.push('settle');
      if (!holding) {
        log.push('settled');
        return Promise.resolve();
      }

      return new Promise<void>((resolve) => {
        open.push(() => {
          log.push('settled');
          resolve();
        });
      });
    },

    /** Keep every later wait open until {@link release}. */
    hold: () => {
      holding = true;
    },

    /** Let every open wait go, and stop holding. */
    release: () => {
      holding = false;
      open.splice(0).forEach((resolve) => resolve());
    },

    log: log as readonly ('settle' | 'settled')[],
  };
}

export type FakeAfterSignIn = ReturnType<typeof fakeAfterSignIn>;

/** {@link fakeAfterSignIn} bound to the real class. */
export function provideFakeAfterSignIn(
  fake: FakeAfterSignIn = fakeAfterSignIn()
): Provider {
  return { provide: AfterSignIn, useValue: fake };
}

/**
 * A `UserProfile` with the shape the app actually reads.
 *
 * A registered, confirmed account by default, because that is the screen most specs
 * are about; the guest and the unconfirmed states are one override each.
 */
export function profileFor(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    userId: 'u1',
    kind: 'REGISTERED',
    username: 'Dani',
    email: 'dani@example.com',
    emailVerified: true,
    displayName: null,
    ...overrides,
  };
}

// --- Shopping profiles (plan 0046) -------------------------------------------

/**
 * A `ShoppingProfile` with the shape the page actually reads.
 *
 * The default is the lazily created one a brand new account gets: a null name, nothing
 * else set, and the default flag on it. Every other state is one override.
 */
export function shoppingProfileFor(
  overrides: Partial<ShoppingProfile> = {}
): ShoppingProfile {
  return {
    id: 'sp1',
    name: null,
    isDefault: true,
    position: 0,
    minSavingCents: 0,
    postalCodes: [],
    chains: [],
    ...overrides,
  };
}

/**
 * A `ProfilePostalCode`, defaulting to one the user typed (plan 0058, section 4).
 *
 * `TYPED` is the default because it is the ordinary row: a spec about a derived chip
 * says `source: 'NEARBY'` and thereby says what it is about, and every other spec gets
 * a chip with no story attached.
 */
export function profilePostalCodeFor(
  overrides: Partial<ProfilePostalCode> = {}
): ProfilePostalCode {
  return {
    id: 'pc1',
    postalCode: '14001',
    label: null,
    position: 0,
    source: 'TYPED',
    ...overrides,
  };
}

export interface FakeShoppingProfileOptions {
  readonly profiles?: readonly ShoppingProfile[];
  readonly state?: ProfileLoad;
  readonly error?: unknown;
  readonly chains?: readonly Supermarket[];
  /** Codes the catalog is pretending nobody serves. */
  readonly unserved?: readonly string[];
  /** Which controls answer `failed` rather than saving. */
  readonly failing?: readonly ProfileField[];
  /** What a failed save or delete fails with. A lost request unless stated. */
  readonly failsWith?: unknown;
  /** Whether `create` fails rather than minting a profile. */
  readonly createFails?: boolean;
  /** Whether `remove` fails rather than deleting. */
  readonly removeFails?: boolean;
  /**
   * The codes an expansion finds, by the code that brings them (plan 0058, section 5).
   *
   * Stated by the spec rather than invented here, because how many neighbours a code
   * has is a fact about geography that only the server holds: a fake that guessed would
   * be asserting its own guess.
   */
  readonly nearby?: Readonly<Record<string, readonly string[]>>;
  /**
   * What a device point resolves to, or null for "we don't know".
   *
   * Undefined means the lookup **throws**, which is the third case and a different one:
   * a server that could not be asked is not a server saying it cannot place you.
   */
  readonly resolvesTo?: string | null;
}

/** One recorded call to a faked `ShoppingProfileStore`. */
export type ShoppingProfileCall =
  | { readonly method: 'load' }
  | { readonly method: 'select'; readonly profileId: string }
  | { readonly method: 'create' }
  | {
      readonly method: 'save';
      readonly profileId: string;
      readonly field: ProfileField;
      readonly body: WriteShoppingProfileRequest;
    }
  | {
      readonly method: 'addPostalCode';
      readonly profileId: string;
      readonly body: AddPostalCodeRequest;
    }
  | {
      readonly method: 'removePostalCode';
      readonly profileId: string;
      readonly postalCode: string;
    }
  | {
      /**
       * The point, recorded so a spec can assert it appears **here and nowhere else**
       * (plan 0058, section 3.3). It is on the call and not on any profile this fake
       * holds, which is the shape the acceptance criterion is about.
       */
      readonly method: 'resolvePostalCode';
      readonly latitude: number;
      readonly longitude: number;
    }
  | { readonly method: 'makeDefault'; readonly profileId: string }
  | { readonly method: 'remove'; readonly profileId: string }
  | { readonly method: 'clear' };

/**
 * A `ShoppingProfileStore` that answers without a transport.
 *
 * {@link fakeZoneStore}'s reasoning, and two things specific to this one.
 *
 * It **applies** what a page saves, through the same `apply` the real store hands to
 * its overlay, so a spec asserting that the screen followed the selector or that a
 * chain came back un-excluded is asserting the rendered result rather than the fact
 * that a method was called. A save it is told to fail changes nothing and reports
 * `failed`, which is the state the failed treatment is drawn from.
 *
 * It keeps the real store's rule that **the list is never empty**: the server creates
 * the default profile on the first read, so a fake with no profiles would put a page
 * into a state that cannot happen.
 */
export function fakeShoppingProfileStore(
  options: FakeShoppingProfileOptions = {}
) {
  const calls: ShoppingProfileCall[] = [];
  const profiles = signal<readonly ShoppingProfile[]>(
    options.profiles ?? [shoppingProfileFor()]
  );
  const state = signal<ProfileLoad>(options.state ?? 'loaded');
  const selectedId = signal<string | null>(null);
  const saves = signal<ReadonlyMap<string, FieldSaveState>>(new Map());
  const failing = new Set<ProfileField>(options.failing ?? []);
  const unserved = new Set(options.unserved ?? []);
  const nearbyAdded = signal(0);
  let minted = 0;

  const selected = computed<ShoppingProfile | null>(() => {
    const held = profiles();
    const id = selectedId();
    return (
      held.find((profile) => profile.id === id) ??
      held.find((profile) => profile.isDefault) ??
      held[0] ??
      null
    );
  });

  const setSave = (key: string, next: FieldSaveState): void => {
    saves.update((current) => {
      const map = new Map(current);
      if (next === 'idle') {
        map.delete(key);
      } else {
        map.set(key, next);
      }
      return map;
    });
  };

  const successorOf = (profileId: string): ShoppingProfile | null => {
    const held = profiles();
    const going = held.find((profile) => profile.id === profileId);
    return going === undefined || !going.isDefault
      ? null
      : (held.find((profile) => profile.id !== profileId) ?? null);
  };

  const save = async (
    profileId: string,
    field: ProfileField,
    body: WriteShoppingProfileRequest,
    apply: (profile: ShoppingProfile) => ShoppingProfile
  ): Promise<'saved' | 'failed'> => {
    calls.push({ method: 'save', profileId, field, body });

    if (failing.has(field)) {
      setSave(`${profileId}:${field}`, 'failed');
      return 'failed';
    }

    profiles.update((held) =>
      held.map((profile) =>
        profile.id === profileId ? apply(profile) : profile
      )
    );
    setSave(`${profileId}:${field}`, 'idle');
    return 'saved';
  };

  return {
    profiles: profiles.asReadonly(),
    state: state.asReadonly(),
    error: () => options.error ?? null,
    chains: signal<readonly Supermarket[]>(options.chains ?? []).asReadonly(),
    selected,

    scopeSaid: computed(() => {
      const profile = selected();
      return (
        profile !== null &&
        (profile.postalCodes.length > 0 ||
          profile.chains.some((chain) => !chain.excluded))
      );
    }),

    saveState: (profileId: string, field: ProfileField): FieldSaveState =>
      saves().get(`${profileId}:${field}`) ?? 'idle',

    saveError: (profileId: string, field: ProfileField): unknown =>
      saves().get(`${profileId}:${field}`) === 'failed'
        ? (options.failsWith ?? new NetworkError('c-fake', 'profiles.save'))
        : null,

    isUnserved: (postalCode: string): boolean => unserved.has(postalCode),

    nearbyAdded: nearbyAdded.asReadonly(),

    acknowledgeNearby: () => nearbyAdded.set(0),

    successorOf,

    load: async () => {
      calls.push({ method: 'load' });
    },

    select: (profileId: string) => {
      calls.push({ method: 'select', profileId });
      selectedId.set(profileId);
    },

    refreshCoverage: async () => {
      // Nothing to refresh: this fake's coverage is whatever the spec declared.
    },

    create: async (): Promise<ShoppingProfile | null> => {
      calls.push({ method: 'create' });
      if (options.createFails === true) {
        return null;
      }

      const created = shoppingProfileFor({
        id: `sp-new-${++minted}`,
        isDefault: false,
        position: profiles().length,
      });
      profiles.update((held) => [...held, created]);
      selectedId.set(created.id);
      return created;
    },

    save,

    /**
     * Add one code, and the neighbours the spec said it brings (plan 0058, section 5).
     *
     * It reports `nearbyAdded` from those neighbours rather than from a count it was
     * handed, so a screen that says "we added three" is saying it about three chips a
     * spec can also see in the list.
     */
    addPostalCode: async (
      profileId: string,
      body: AddPostalCodeRequest
    ): Promise<'saved' | 'failed'> => {
      calls.push({ method: 'addPostalCode', profileId, body });

      if (failing.has('postalCodes')) {
        setSave(`${profileId}:postalCodes`, 'failed');
        return 'failed';
      }

      const profile = profiles().find((held) => held.id === profileId);
      if (profile === undefined) {
        return 'failed';
      }

      const kept = profile.postalCodes.filter(
        (code) => code.postalCode !== body.postalCode
      );
      const added =
        body.expandNearby === true
          ? (options.nearby?.[body.postalCode] ?? []).filter(
              (code) =>
                code !== body.postalCode &&
                !kept.some((existing) => existing.postalCode === code)
            )
          : [];

      const next: ProfilePostalCode[] = [
        ...kept,
        profilePostalCodeFor({
          id: `pc-${body.postalCode}`,
          postalCode: body.postalCode,
          label: body.label ?? null,
          position: kept.length,
          source: body.source ?? 'TYPED',
        }),
        ...added.map((code, at) =>
          profilePostalCodeFor({
            id: `pc-${code}`,
            postalCode: code,
            position: kept.length + 1 + at,
            source: 'NEARBY',
          })
        ),
      ];

      profiles.update((held) =>
        held.map((entry) =>
          entry.id === profileId ? { ...entry, postalCodes: next } : entry
        )
      );
      setSave(`${profileId}:postalCodes`, 'idle');
      nearbyAdded.set(added.length);

      return 'saved';
    },

    /** Remove one code by the code itself, whoever it belongs to. */
    removePostalCode: async (
      profileId: string,
      postalCode: string
    ): Promise<'saved' | 'failed'> => {
      calls.push({ method: 'removePostalCode', profileId, postalCode });

      if (failing.has('postalCodes')) {
        setSave(`${profileId}:postalCodes`, 'failed');
        return 'failed';
      }

      profiles.update((held) =>
        held.map((profile) =>
          profile.id === profileId
            ? {
                ...profile,
                postalCodes: profile.postalCodes.filter(
                  (code) => code.postalCode !== postalCode
                ),
              }
            : profile
        )
      );
      setSave(`${profileId}:postalCodes`, 'idle');
      return 'saved';
    },

    /**
     * Answer a point with a code, with null, or by throwing.
     *
     * The three are the three the sheet has to draw, and they are chosen by the spec
     * rather than derived from the coordinates: this fake models no geography.
     */
    resolvePostalCode: async (
      latitude: number,
      longitude: number
    ): Promise<ResolvedPostalCode> => {
      calls.push({ method: 'resolvePostalCode', latitude, longitude });

      if (options.resolvesTo === undefined) {
        throw new NetworkError('c-fake', 'profiles.locate');
      }

      return { country: 'es', postalCode: options.resolvesTo };
    },

    /**
     * The real store's chain write, through this fake's own `save`.
     *
     * It goes through `save` rather than editing the profiles signal directly, so a spec
     * asserting what a chain toggle sends sees the same recorded call the page's other
     * controls produce, and a spec that made `chains` fail still gets a failure here.
     */
    setChainsExcluded: async (
      profileId: string,
      supermarketIds: readonly string[],
      excluded: boolean
    ): Promise<'saved' | 'failed'> => {
      const profile = profiles().find((held) => held.id === profileId);
      if (profile === undefined) {
        return 'failed';
      }

      const named = new Set(supermarketIds);
      const kept = profile.chains.filter(
        (chain) => !named.has(chain.supermarketId)
      );
      const next = excluded
        ? [
            ...kept,
            ...supermarketIds.map((supermarketId) => ({
              id: `pending-${supermarketId}`,
              supermarketId,
              excluded: true,
            })),
          ]
        : kept;

      return save(
        profileId,
        'chains',
        {
          supermarkets: next.map((chain) => ({
            supermarketId: chain.supermarketId,
            excluded: chain.excluded,
          })),
        },
        (current) => ({ ...current, chains: next })
      );
    },

    makeDefault: async (profileId: string): Promise<'saved' | 'failed'> => {
      calls.push({ method: 'makeDefault', profileId });
      profiles.update((held) =>
        held.map((profile) => ({
          ...profile,
          isDefault: profile.id === profileId,
        }))
      );
      return 'saved';
    },

    remove: async (profileId: string): Promise<WriteOutcome> => {
      calls.push({ method: 'remove', profileId });
      if (options.removeFails === true) {
        return {
          state: 'failed',
          error:
            options.failsWith ?? new NetworkError('c-fake', 'profiles.remove'),
        };
      }

      const successor = successorOf(profileId);
      profiles.update((held) =>
        held
          .filter((profile) => profile.id !== profileId)
          .map((profile) => ({
            ...profile,
            isDefault:
              successor === null
                ? profile.isDefault
                : profile.id === successor.id,
          }))
      );
      if (selectedId() === profileId) {
        selectedId.set(null);
      }
      return { state: 'succeeded' };
    },

    clear: () => {
      calls.push({ method: 'clear' });
      profiles.set([]);
    },

    /** Everything the page asked for, in order. */
    calls: calls as readonly ShoppingProfileCall[],
  };
}

export type FakeShoppingProfileStore = ReturnType<
  typeof fakeShoppingProfileStore
>;

/** {@link fakeShoppingProfileStore} bound to the real class. */
export function provideFakeShoppingProfileStore(
  store: FakeShoppingProfileStore = fakeShoppingProfileStore()
): Provider {
  return { provide: ShoppingProfileStore, useValue: store };
}

/**
 * A `BasketListStore` holding a fixed listing (plan 0045).
 *
 * A double rather than the real store over a fake service, for `fakeZoneStore`'s
 * reason: a page spec wants to state "there is one active basket" as a fact about the
 * world, not to drive a request and wait for it. The real store's own behaviour, which
 * is the paging, the merge on a further page and the realtime upsert, is covered
 * against the real thing in its own spec.
 */
export function fakeBasketListStore(
  initial: readonly BasketSummary[] = [],
  options: {
    state?: ShoppingListsLoad;
    error?: unknown;
    hasMore?: boolean;
    /** Pages landed so far. Defaults to one; zero is a store that has read nothing. */
    pagesLoaded?: number;
  } = {}
) {
  const lists = signal<readonly BasketSummary[]>(initial);
  const state = signal<ShoppingListsLoad>(options.state ?? 'loaded');
  const error = signal<unknown>(options.error ?? null);
  const loadingMore = signal(false);
  const hasMore = signal(options.hasMore ?? false);
  /**
   * How many pages have landed. One by default, because a fixture handed a listing is
   * a page that has already arrived, which is what the history's live region speaks
   * about. `landPage` is how a spec makes a second one arrive.
   */
  const pagesLoaded = signal(options.pagesLoaded ?? 1);

  /** What the page asked for, so a spec can assert the read happened at all. */
  const calls: string[] = [];

  return {
    lists: lists.asReadonly(),
    state: state.asReadonly(),
    error: error.asReadonly(),
    loadingMore: loadingMore.asReadonly(),
    hasMore: hasMore.asReadonly(),
    pagesLoaded: pagesLoaded.asReadonly(),
    // `isOpenBasket` rather than a status comparison, for the reason the real
    // store now uses it: a double that filtered differently from the thing it stands in
    // for is how a card stayed green in every spec and drew on no phone.
    active: computed(() => lists().filter((list) => isOpenBasket(list.status))),

    load: async () => {
      calls.push('load');
    },
    reload: async () => {
      calls.push('reload');
    },
    loadMore: async () => {
      calls.push('loadMore');
    },
    create: async () => {
      calls.push('create');
      throw new Error('fakeBasketListStore.create is not configured');
    },

    calls: calls as readonly string[],

    /** Move the store while a fixture is mounted, to test a live update. */
    set: (next: readonly BasketSummary[]) => lists.set(next),
    setState: (next: ShoppingListsLoad, cause: unknown = null) => {
      state.set(next);
      error.set(cause);
    },
    setLoadingMore: (next: boolean) => loadingMore.set(next),
    setHasMore: (next: boolean) => hasMore.set(next),

    /**
     * A further page of results arriving: the rows, and the counter that says so.
     *
     * The two move **together** here because they move together in the real store, and
     * the history's live region is the thing that tells them apart from a settle
     * refresh, which changes the rows and leaves the counter where it is. A spec about
     * that quiet case uses {@link set} on its own.
     */
    landPage: (next: readonly BasketSummary[]) => {
      lists.set(next);
      pagesLoaded.update((n) => n + 1);
    },
  };
}

export type FakeBasketListStore = ReturnType<typeof fakeBasketListStore>;

/** {@link fakeBasketListStore} bound to the real token. */
export function provideFakeBasketListStore(
  store: FakeBasketListStore = fakeBasketListStore()
): Provider {
  return { provide: BasketListStore, useValue: store };
}

/**
 * A `LiveBasketStore` in whatever state a spec needs (velista `0091`).
 *
 * **Loaded with nothing by default**, which is the ordinary dashboard: an
 * account with no lines has a permanent basket saying "0 to buy", and the card
 * is drawn for it. A spec about the skeleton passes `state: 'loading'` with no
 * summary; a spec about a failed read passes `'failed'`.
 */
export function fakeLiveBasketStore(
  initial: LiveBasketSummary | null = {
    id: 'basket-live',
    progress: { done: 0, unavailable: 0, total: 0 },
    pending: 0,
  },
  options: { state?: ShoppingListsLoad } = {}
) {
  const summary = signal<LiveBasketSummary | null>(initial);
  const state = signal<ShoppingListsLoad>(
    options.state ?? (initial === null ? 'loading' : 'loaded')
  );

  /** What the page asked for, so a spec can assert the read happened at all. */
  const calls: string[] = [];

  return {
    summary: summary.asReadonly(),
    state: state.asReadonly(),

    load: async () => {
      calls.push('load');
    },

    calls: calls as readonly string[],

    /** Move the store while a fixture is mounted, to test a live update. */
    set: (next: LiveBasketSummary | null) => summary.set(next),
    setState: (next: ShoppingListsLoad) => state.set(next),
  };
}

export type FakeLiveBasketStore = ReturnType<typeof fakeLiveBasketStore>;

/** {@link fakeLiveBasketStore} bound to the real token. */
export function provideFakeLiveBasketStore(
  store: FakeLiveBasketStore = fakeLiveBasketStore()
): Provider {
  return { provide: LiveBasketStore, useValue: store };
}

/**
 * A `SharedListStore` in whatever state a spec needs (velista `0085`).
 *
 * `fakeBasketListStore`'s shape, over the shared listing, and **idle with no pages
 * by default**: the Shared lists tab is read only when it is first shown, so a store
 * that had already read something would hide the one thing a page spec checks.
 */
export function fakeSharedListStore(
  initial: readonly SharedBasketSummary[] = [],
  options: {
    state?: ShoppingListsLoad;
    error?: unknown;
    hasMore?: boolean;
    pagesLoaded?: number;
  } = {}
) {
  const lists = signal<readonly SharedBasketSummary[]>(initial);
  const state = signal<ShoppingListsLoad>(options.state ?? 'idle');
  const error = signal<unknown>(options.error ?? null);
  const loadingMore = signal(false);
  const hasMore = signal(options.hasMore ?? false);
  const pagesLoaded = signal(options.pagesLoaded ?? 0);
  const calls: string[] = [];

  return {
    lists: lists.asReadonly(),
    state: state.asReadonly(),
    error: error.asReadonly(),
    loadingMore: loadingMore.asReadonly(),
    hasMore: hasMore.asReadonly(),
    pagesLoaded: pagesLoaded.asReadonly(),

    load: async () => {
      calls.push('load');
    },
    reload: async () => {
      calls.push('reload');
    },
    loadMore: async () => {
      calls.push('loadMore');
    },

    calls: calls as readonly string[],

    set: (next: readonly SharedBasketSummary[]) => lists.set(next),
    setState: (next: ShoppingListsLoad, cause: unknown = null) => {
      state.set(next);
      error.set(cause);
    },
    landPage: (next: readonly SharedBasketSummary[]) => {
      lists.set(next);
      state.set('loaded');
      pagesLoaded.update((n) => n + 1);
    },
  };
}

export type FakeSharedListStore = ReturnType<typeof fakeSharedListStore>;

/** {@link fakeSharedListStore} bound to the real token. */
export function provideFakeSharedListStore(
  store: FakeSharedListStore = fakeSharedListStore()
): Provider {
  return { provide: SharedListStore, useValue: store };
}

/**
 * A `ShopSectionsStore` that holds what you gave it (velista `0120`).
 *
 * Holds nothing by default, which is every shop before its sections land: the basket
 * is grouped by category. {@link land} is a shop's sections arriving later, for a spec
 * that asserts the page regroups. The real store's own behaviour, asking once per shop
 * and retrying after a failure, is covered against the real thing in its spec.
 */
export function fakeShopSectionsStore(
  held: Readonly<Record<string, readonly ShopSection[]>> = {}
) {
  const sections = signal<ReadonlyMap<string, readonly ShopSection[]>>(
    new Map(Object.entries(held))
  );
  const ensured: string[] = [];

  return {
    sectionsOf: (locationId: string | null) =>
      locationId === null ? null : (sections().get(locationId) ?? null),
    ensure: async (locationId: string) => {
      ensured.push(locationId);
    },
    prime: (locationId: string, next: readonly ShopSection[]) => {
      sections.update((all) => new Map(all).set(locationId, next));
    },
    /** A shop's sections arriving, as the real store's read landing would. */
    land: (locationId: string, next: readonly ShopSection[]) => {
      sections.update((all) => new Map(all).set(locationId, next));
    },
    /** Every shop a screen asked about, in order. */
    ensured: () => [...ensured],
  };
}

export type FakeShopSectionsStore = ReturnType<typeof fakeShopSectionsStore>;

/**
 * A `ShopDetailStore` that holds the shops you gave it (velista `0121`).
 *
 * A shop it was not given reads as loading, which is every shop before its read
 * lands: the basket draws no Map button. {@link land} is a read arriving later.
 */
export function fakeShopDetailStore(
  held: Readonly<Record<string, ShopDetailRead>> = {}
) {
  const reads = signal<ReadonlyMap<string, ShopDetailRead>>(
    new Map(Object.entries(held))
  );
  const ensured: string[] = [];

  return {
    read: (locationId: string): ShopDetailRead | { readonly kind: 'loading' } =>
      reads().get(locationId) ?? { kind: 'loading' },
    ensure: async (locationId: string) => {
      ensured.push(locationId);
    },
    /** A shop's read arriving, as the real store's would. */
    land: (locationId: string, read: ShopDetailRead) => {
      reads.update((all) => new Map(all).set(locationId, read));
    },
    forget: (locationId: string) => {
      reads.update((all) => {
        const next = new Map(all);
        next.delete(locationId);
        return next;
      });
    },
    /** Every shop a screen asked about, in order. */
    ensured: () => [...ensured],
  };
}

export type FakeShopDetailStore = ReturnType<typeof fakeShopDetailStore>;

export function provideFakeShopDetailStore(
  store: FakeShopDetailStore = fakeShopDetailStore()
): Provider {
  return { provide: ShopDetailStore, useValue: store };
}

export function provideFakeShopSectionsStore(
  store: FakeShopSectionsStore = fakeShopSectionsStore()
): Provider {
  return { provide: ShopSectionsStore, useValue: store };
}

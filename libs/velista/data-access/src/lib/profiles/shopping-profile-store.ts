import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import type {
  AddPostalCodeRequest,
  ProfileLoad,
  ProfilePostalCode,
  ResolvedPostalCode,
  ShoppingProfile,
  Supermarket,
  WriteShoppingProfileRequest,
} from '@portfolio/velista/models';
import { ConnectionState, onEdge } from '@portfolio/velista/platform';
import {
  Mutations,
  overlayKey,
  type Overlay,
  type WriteOutcome,
} from '../mutations';
import {
  REALTIME_CLIENT,
  type RealtimeClientI,
} from '../realtime/realtime-client';
import {
  SHOPPING_PROFILE_SERVICE,
  type ShoppingProfileServiceI,
} from './shopping-profile-service';

/**
 * The controls a save is reported against, one per control on the page.
 *
 * Section 3.1 says saving is **per control**, so this is what the page keys its
 * failed treatment on. `chains` covers a whole collection because a collection is what
 * the wire replaces there.
 *
 * `postalCodes` stayed a single key after plan 0058 moved codes onto a row at a time
 * surface, and that is deliberate rather than left over. The control it names is the
 * chip list, one add or one remove is one write, and the failed treatment it drives is
 * a sentence under that control. A key per chip would report a per row state the screen
 * has nowhere to draw, on rows the server may have added by itself.
 */
export type ProfileField = 'name' | 'postalCodes' | 'chains' | 'minSavingCents';

/** How the last write to one control went. `idle` is also "nothing has been saved". */
export type FieldSaveState = 'idle' | 'saving' | 'failed';

/**
 * The caller's shopping profiles: the list, which one is being edited, and the chains
 * a preference can name (plan 0046, section 5).
 *
 * ## Why it lives in `data-access` and is provided by the app
 *
 * `ProfileStore`'s reasons, both of them. It resolves `SHOPPING_PROFILE_SERVICE`, so at
 * the root it would get that token's own default rather than whatever the app bound and
 * would quietly serve fixture chains beside a real account (rule D5). And its selection
 * outlives the page: `0045`'s generation sheet asks which profile a basket is being
 * built for, and a store owned by the profiles page would have been destroyed on the way
 * back to the list.
 *
 * ## The selected profile is an id, never a copy
 *
 * Everything on the page below the selector is derived from {@link selected}, which is
 * looked up in the list every time. A held copy would go stale the moment
 * `profiles.changed` arrived from another device, and the page would edit a profile the
 * server no longer has.
 *
 * ## What keeps a second device current
 *
 * `profiles.changed` carries the **whole list** rather than the profile that moved,
 * because every rule it exists to propagate is about the set: which one is default, how
 * many are left, and what a deleted one was replaced by. It is applied field by field
 * against the overlays in flight (plan 0004, section 7.2, case 3), so an echo of the
 * state somebody is editing does not overwrite what they typed.
 */
// Provided by the app layer, never root: rule D5, plan 0004 section 9.
@Injectable()
export class ShoppingProfileStore {
  private readonly _service = inject<ShoppingProfileServiceI>(
    SHOPPING_PROFILE_SERVICE
  );
  private readonly _mutations = inject(Mutations);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _connection = inject(ConnectionState);

  private readonly _raw = signal<readonly ShoppingProfile[]>([]);
  private readonly _state = signal<ProfileLoad>('loading');
  private readonly _error = signal<unknown>(null);
  private readonly _selectedId = signal<string | null>(null);
  private readonly _chains = signal<readonly Supermarket[]>([]);
  private readonly _saves = signal<ReadonlyMap<string, FieldSaveState>>(
    new Map()
  );

  /** What each `failed` save in {@link _saves} failed with, by the same key. */
  private readonly _saveErrors = signal<ReadonlyMap<string, unknown>>(
    new Map()
  );

  /**
   * Postal codes the catalog says nobody we know serves.
   *
   * A set of the codes themselves rather than of chip ids: the flag is a property of
   * the code, and a chip that is removed and typed again is the same code.
   */
  private readonly _unserved = signal<ReadonlySet<string>>(new Set());

  /**
   * How many derived codes the last add brought in (plan 0058, section 5).
   *
   * Zero is both "the last add expanded nothing" and "nothing has been added", and the
   * screen says nothing for either, so the two do not need telling apart.
   *
   * It is cleared by {@link select}, and by {@link acknowledgeNearby} for a screen that
   * wants to drop the sentence sooner. Clearing on selection is the one that matters: a
   * count left standing would sit under the **next** profile's chips, describing codes
   * that are not on it.
   */
  private readonly _nearbyAdded = signal(0);

  /** Whether the chain listing has been fetched. It is cached for the page's life. */
  private _chainsAsked = false;

  /**
   * Every profile, in `position` order, with any pending local change applied.
   *
   * The overlay is what makes an edit feel instant while its request is out, and
   * dropping it is `Mutations.run`'s business rather than this store's.
   */
  readonly profiles = computed<readonly ShoppingProfile[]>(() =>
    this._raw().map((profile) =>
      this._mutations.applyOverlays(profile.id, profile)
    )
  );

  /** How the one read this store makes has got on. */
  readonly state = this._state.asReadonly();

  /** The failure behind a `failed` state, for its correlation id. */
  readonly error = this._error.asReadonly();

  /** Every chain in the catalog, unscoped, in the order the listing gave them. */
  readonly chains = this._chains.asReadonly();

  /**
   * The neighbours the last add brought in, for the screen's sentence about them.
   *
   * Zero says nothing happened worth mentioning, which is what a typed code with the
   * box unticked always produces.
   */
  readonly nearbyAdded = this._nearbyAdded.asReadonly();

  /**
   * The profile being edited.
   *
   * The selection when there is one and it still exists, else the default, else the
   * first. Null only before anything has loaded: the server creates the default profile
   * on the first read, so a loaded list is never empty.
   */
  readonly selected = computed<ShoppingProfile | null>(() => {
    const profiles = this.profiles();
    const id = this._selectedId();

    return (
      profiles.find((profile) => profile.id === id) ??
      profiles.find((profile) => profile.isDefault) ??
      profiles[0] ??
      null
    );
  });

  /**
   * Whether the selected profile says anything at all about where the caller shops.
   *
   * The client side of the server's `empty`, and the same rule: a profile holding only
   * *exclusions* is empty too, because "not DIA" is not a place. It is what clears the
   * scope banner the moment either field is filled in (section 8).
   */
  readonly scopeSaid = computed<boolean>(() => {
    const profile = this.selected();
    if (profile === null) {
      return false;
    }

    return (
      profile.postalCodes.length > 0 ||
      profile.chains.some((chain) => !chain.excluded)
    );
  });

  constructor() {
    // By hand, not `takeUntilDestroyed`: `@angular/core/rxjs-interop` is a secondary
    // entry point module federation does not dedupe, and a service several remotes
    // provide throws `NG0203` from it with a perfectly correct DI graph. Every other
    // store in this library says the same thing.
    const subscription = this._realtime.events.subscribe((event) => {
      if (event.type === 'profiles.changed') {
        this._applyRemote(event.profiles);
      }
    });

    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());

    // A `profiles.changed` broadcast while the socket was down never arrived
    // (velista `0169`). Only the profiles are read again: the chains and the
    // coverage are not fed by the socket, so a reconnect cannot have made them stale.
    onEdge(this._realtime.reconnects, () => {
      if (this._state() === 'loaded') {
        void this._refreshProfiles();
      }
    });

    // A lost connection that came back is the same catch up (velista `0214`), and a
    // first read that failed while it was down is tried again through the retry line's
    // own `load`. A store that never asked reads nothing.
    onEdge(this._connection.recoveries, () => {
      if (this._state() === 'loaded') {
        void this._refreshProfiles();
      } else if (this._state() === 'failed') {
        void this.load();
      }
    });
  }

  /** How the last write to one control of one profile went. */
  saveState(profileId: string, field: ProfileField): FieldSaveState {
    return this._saves().get(overlayKey(profileId, field)) ?? 'idle';
  }

  /**
   * What the last write to one control of one profile failed with (plan 0228), for the
   * words under it. Null unless {@link saveState} is `failed`.
   */
  saveError(profileId: string, field: ProfileField): unknown {
    return this._saveErrors().get(overlayKey(profileId, field)) ?? null;
  }

  /** Whether the catalog says nobody we know serves this postal code. */
  isUnserved(postalCode: string): boolean {
    return this._unserved().has(postalCode);
  }

  /**
   * Forget the last expansion's count, once its sentence has been said.
   *
   * Called by the screen that drew it. A live region holding text it has already
   * announced reads it out again the next time anything inside it changes, which turns
   * one piece of news into a stutter.
   */
  acknowledgeNearby(): void {
    this._nearbyAdded.set(0);
  }

  /**
   * The profile that becomes default if the given one is deleted, or null when it is
   * not the default and nothing changes hands.
   *
   * The oldest remaining, which is the server's own rule, so the confirm copy names
   * whoever will actually be promoted rather than whoever happens to be next on screen.
   */
  successorOf(profileId: string): ShoppingProfile | null {
    const profiles = this.profiles();
    const going = profiles.find((profile) => profile.id === profileId);

    if (going === undefined || !going.isDefault) {
      return null;
    }

    return profiles.find((profile) => profile.id !== profileId) ?? null;
  }

  /**
   * Read the list, and the chains beside it.
   *
   * A second call while profiles are already held does not blank them, for
   * `ProfileStore.load`'s reason: re-reading is how the retry line works, and a screen
   * that emptied itself first would flash between the list it has and the list it is
   * about to have again.
   */
  async load(): Promise<void> {
    if (this._raw().length === 0) {
      this._state.set('loading');
    }
    this._error.set(null);

    try {
      this._raw.set(await this._service.listProfiles());
      this._state.set('loaded');
    } catch (error) {
      this._error.set(error);
      this._state.set('failed');
      return;
    }

    // Both after the list and both allowed to fail quietly. A chain listing that did
    // not arrive costs the supermarket rows and nothing else, and the coverage flags
    // are an explanation rather than a control: neither is worth an error panel over a
    // page whose fields all work.
    await Promise.all([this._loadChains(), this.refreshCoverage()]);
  }

  /** Choose which profile the page is editing. */
  select(profileId: string): void {
    this._selectedId.set(profileId);
    this._nearbyAdded.set(0);
    void this.refreshCoverage();
  }

  /**
   * Ask the catalog what the selected profile's postal codes reach.
   *
   * Called after every postal code write as well as on load, because a code that was
   * just typed has no coverage answer yet and the flag has to land under its own chip.
   * A failure leaves the previous answer alone rather than clearing it: forgetting that
   * a code is unserved would silently withdraw an explanation somebody has read.
   *
   * A profile that has said nothing is not asked about at all. The endpoint answers
   * `CATALOG_SCOPE_REQUIRED` for one, by design, so asking would be spending a request
   * on a refusal the page can already work out from the profile it is holding, on the
   * very screen somebody is opening for the first time.
   */
  async refreshCoverage(): Promise<void> {
    const profile = this.selected();
    if (profile === null || !this.scopeSaid()) {
      return;
    }

    try {
      const scope = await this._service.describeScope(profile.id);
      this._unserved.set(
        new Set(
          scope.coverage
            .filter((entry) => !entry.served)
            .map((entry) => entry.postalCode)
        )
      );
    } catch {
      // See the doc comment. A profile that says nothing at all answers
      // `catalog_scope_required` here, which is not a failure worth reporting: the page
      // already knows, from the profile it is holding.
    }
  }

  /**
   * Mint a profile, select it, and answer it.
   *
   * Created with a null name rather than with the localized default written into it:
   * the server stores no English word because it does not know the caller's language,
   * and the page renders null as "My profile" in whichever one they are reading.
   */
  async create(): Promise<ShoppingProfile | null> {
    const outcome = await this._mutations.run(null, () =>
      this._service.createProfile({})
    );

    if (outcome.state === 'failed') {
      return null;
    }

    // **Upserted, never appended.** The server emits `profiles.changed` with the whole
    // list as it creates, and that event routinely arrives before the POST's own
    // response does. Appending would then add a profile the event had already put in
    // the list, and the selector would offer the new one twice with the same id, which
    // is also a duplicate track key. Found live rather than in a spec, because a fake
    // service emits no events.
    const created = outcome.value;
    this._raw.update((profiles) =>
      profiles.some((profile) => profile.id === created.id)
        ? profiles.map((profile) =>
            profile.id === created.id ? created : profile
          )
        : [...profiles, created]
    );
    this._selectedId.set(created.id);
    return created;
  }

  /**
   * Edit one control of one profile, optimistically.
   *
   * Section 3.1's three endings, and section 7.2's mechanism:
   *
   * - the overlay puts the new value on screen before the request leaves;
   * - a success replaces the row with the server's answer, which is what normalizes a
   *   trimmed name or an empty one that became null;
   * - a failure restores the control and leaves `failed` for the page to draw.
   *
   * The overlay's key names the **field**, so a `profiles.changed` for anything this
   * write does not claim still wins while the request is out.
   */
  async save(
    profileId: string,
    field: ProfileField,
    body: WriteShoppingProfileRequest,
    apply: (profile: ShoppingProfile) => ShoppingProfile
  ): Promise<'saved' | 'failed'> {
    const key = overlayKey(profileId, field);
    const overlay: Overlay<unknown> = {
      key,
      apply: (current) => apply(current as ShoppingProfile) as unknown,
      fields: [field],
    };

    this._setSave(key, 'saving');

    const outcome = await this._mutations.run(overlay, () =>
      this._service.updateProfile(profileId, body)
    );

    if (outcome.state === 'failed') {
      this._setSave(key, 'failed', outcome.error);
      return 'failed';
    }

    this._replace(outcome.value);
    this._setSave(key, 'idle');

    return 'saved';
  }

  /**
   * Add one postal code, and optionally the ones near it (plan 0058, sections 4 and 5).
   *
   * **One row, not the list.** The replacement collection is gone from
   * `WriteShoppingProfileRequest` because a profile's codes are no longer all the
   * user's: sending the list back would promote every derived row to theirs.
   *
   * The optimistic chip carries a temporary id and the source the caller claimed, and
   * the answer replaces it. What the overlay deliberately does **not** invent is the
   * neighbours: how many codes an expansion finds is a fact about geography that only
   * the server holds, and guessing at chips that may not appear would be a list that
   * flickers shorter.
   *
   * What it leaves behind for the screen is {@link nearbyAdded}, and it is on the store
   * rather than on the return value because the two writers are on different screens:
   * the chip list adds a typed code and the location sheet adds a resolved one, and the
   * sheet is a routed child that closes before the sentence is drawn. One signal both
   * of them set is the only shape in which the page says the same thing either way.
   */
  async addPostalCode(
    profileId: string,
    request: AddPostalCodeRequest
  ): Promise<'saved' | 'failed'> {
    const profile = this.profiles().find((held) => held.id === profileId);
    if (profile === undefined) {
      return 'failed';
    }

    const before = new Set(profile.postalCodes.map((code) => code.postalCode));

    const pending: ProfilePostalCode = {
      id: `pending-${request.postalCode}`,
      postalCode: request.postalCode,
      label: request.label ?? null,
      position: profile.postalCodes.length,
      source: request.source ?? 'TYPED',
    };

    const written = await this._writeCodes(
      profileId,
      () => this._service.addPostalCode(profileId, request),
      (current) =>
        current.postalCodes.some(
          (code) => code.postalCode === request.postalCode
        )
          ? current
          : { ...current, postalCodes: [...current.postalCodes, pending] }
    );

    if (written === null) {
      return 'failed';
    }

    this._nearbyAdded.set(
      written.postalCodes.filter(
        (code) => code.source === 'NEARBY' && !before.has(code.postalCode)
      ).length
    );

    return 'saved';
  }

  /**
   * Remove one postal code, whoever it belongs to.
   *
   * **By the code and not the row id**, which is the route's own shape: the server
   * decides from the row's source whether that is a delete or a suppression, and a
   * client that had to know the difference would eventually get it wrong.
   *
   * The optimistic removal takes out the one row. A remove can move more than that on
   * the server, because dropping a code of the user's own prunes the neighbours it was
   * justifying, and the answer is what settles it: guessing which derived rows lose
   * their parent would mean holding a copy of the recompute here.
   */
  async removePostalCode(
    profileId: string,
    postalCode: string
  ): Promise<'saved' | 'failed'> {
    const written = await this._writeCodes(
      profileId,
      () => this._service.removePostalCode(profileId, postalCode),
      (current) => ({
        ...current,
        postalCodes: current.postalCodes.filter(
          (code) => code.postalCode !== postalCode
        ),
      })
    );

    return written === null ? 'failed' : 'saved';
  }

  /**
   * Ask the server which postal code a point is in (plan 0058, section 3.3).
   *
   * **It writes nothing and holds nothing.** The point is passed straight through to
   * the one request that carries it and is not kept on this store, on the profile, or
   * anywhere else; only the code the user then confirms is written, through
   * {@link addPostalCode} with `source: 'DEVICE'`.
   *
   * Null for a point the server will not place and null for a lookup that failed are
   * deliberately **not** the same answer: the first comes back as a resolved code of
   * null and the second throws, because "we cannot tell where you are" and "we could
   * not ask" lead a person to do different things.
   */
  resolvePostalCode(
    latitude: number,
    longitude: number
  ): Promise<ResolvedPostalCode> {
    return this._service.resolvePostalCode(latitude, longitude);
  }

  /**
   * Include or exclude whole chains, in one write (plan 0046, section 4; plan 0059).
   *
   * **Excluding is adding a row and including is removing one**, rather than flipping a
   * stored `excluded` back to false. An included chain and a chain nobody has an opinion
   * about are the same thing to the resolver, so keeping the row would leave the profile
   * carrying a decision that was undone, and a chain the catalog adds next month has no
   * row at all and is therefore included by default.
   *
   * Several ids at once because the supermarkets screen's OTHER bucket is several
   * independent chains that its one button refuses together, and the collection on the
   * wire is a full replacement anyway: one id or twenty is the same request.
   *
   * It lives on this store, and not on the two screens that call it, because both write
   * the same field and a second copy of this rule is how the two would come to disagree
   * about what an included chain looks like.
   */
  async setChainsExcluded(
    profileId: string,
    supermarketIds: readonly string[],
    excluded: boolean
  ): Promise<'saved' | 'failed'> {
    const profile = this.profiles().find((held) => held.id === profileId);
    if (profile === null || profile === undefined) {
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

    return this.save(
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
  }

  /** Move the default onto a profile. */
  async makeDefault(profileId: string): Promise<'saved' | 'failed'> {
    const outcome = await this._mutations.run(null, () =>
      this._service.makeDefault(profileId)
    );

    if (outcome.state === 'failed') {
      return 'failed';
    }

    // The whole list moves, not one row: exactly one profile is the default, so the
    // one that held it has to lose it here rather than on the next read.
    this._raw.update((profiles) =>
      profiles.map((profile) => ({
        ...profile,
        isDefault: profile.id === profileId,
      }))
    );

    return 'saved';
  }

  /**
   * Delete a profile.
   *
   * The successor is promoted locally by the same rule the server uses, so the page can
   * draw the new default on the frame the sheet closes rather than after a round trip.
   * `profiles.changed` arrives moments later and agrees.
   */
  async remove(profileId: string): Promise<WriteOutcome> {
    const successor = this.successorOf(profileId);

    const outcome = await this._mutations.run(null, () =>
      this._service.deleteProfile(profileId)
    );

    if (outcome.state === 'failed') {
      return { state: 'failed', error: outcome.error };
    }

    this._raw.update((profiles) =>
      profiles
        .filter((profile) => profile.id !== profileId)
        .map((profile) => ({
          ...profile,
          isDefault:
            successor === null
              ? profile.isDefault
              : profile.id === successor.id,
        }))
    );

    if (this._selectedId() === profileId) {
      this._selectedId.set(null);
    }

    return { state: 'succeeded' };
  }

  /** Drop what is held. Called on sign out and after an account delete. */
  clear(): void {
    this._raw.set([]);
    this._state.set('loading');
    this._error.set(null);
    this._selectedId.set(null);
    this._chains.set([]);
    this._unserved.set(new Set());
    this._nearbyAdded.set(0);
    this._saves.set(new Map());
    this._saveErrors.set(new Map());
    this._chainsAsked = false;
  }

  /**
   * The chain listing, once per store rather than once per visit.
   *
   * Cached for the page's life, which for an app scoped store is the session's: the
   * catalog's chains do not change while somebody is filling in an address, and a
   * second visit to this page should not spend a request re-learning them.
   */
  private async _loadChains(): Promise<void> {
    if (this._chainsAsked) {
      return;
    }
    this._chainsAsked = true;

    try {
      this._chains.set(await this._service.listSupermarkets());
    } catch {
      // Asked again on the next load, because the flag is not set back: a page with no
      // chain rows is worth one more attempt.
      this._chainsAsked = false;
    }
  }

  /**
   * Read the profiles again without a skeleton, after a reconnect (velista `0169`).
   *
   * Laid over what is held the way a `profiles.changed` event is, so a control whose
   * write is still in flight keeps the value the person typed. A failure is
   * swallowed: the profiles on screen are still the best thing to draw.
   */
  private async _refreshProfiles(): Promise<void> {
    try {
      this._applyRemote(await this._service.listProfiles());
    } catch {
      // Deliberately quiet. See above.
    }
  }

  /**
   * Apply the whole list an event carried, field by field against what is in flight.
   *
   * Plan 0004 section 7.2, case 3, applied literally: a field with a pending overlay
   * keeps the local value until that overlay's own request resolves, and every other
   * field takes the server's. A profile the event does not mention is gone, which is
   * how a delete on another device reaches this one.
   */
  private _applyRemote(incoming: readonly ShoppingProfile[]): void {
    const local = new Map(this._raw().map((profile) => [profile.id, profile]));

    this._raw.set(
      incoming.map((profile) => {
        const held = local.get(profile.id);
        if (held === undefined) {
          return profile;
        }

        const claims = (field: ProfileField): boolean =>
          this._mutations.claims(overlayKey(profile.id, field));

        return {
          ...profile,
          name: claims('name') ? held.name : profile.name,
          minSavingCents: claims('minSavingCents')
            ? held.minSavingCents
            : profile.minSavingCents,
          postalCodes: claims('postalCodes')
            ? held.postalCodes
            : profile.postalCodes,
          chains: claims('chains') ? held.chains : profile.chains,
        };
      })
    );

    // An event can only arrive once something has answered, so a page still showing its
    // skeleton when one lands has a list and should stop.
    this._state.set('loaded');
  }

  /**
   * One postal code write, whichever route it takes.
   *
   * Both of them touch the same control, answer the whole profile, and want the same
   * three endings as {@link save}: an overlay while the request is out, the server's
   * profile when it lands, and the previous chips back when it does not. What they do
   * not share with `save` is a request body, so this is that function with the body
   * lifted out rather than a second copy of the rule.
   *
   * Null is the failure, and the caller turns it into whatever it needs to say.
   */
  private async _writeCodes(
    profileId: string,
    send: () => Promise<ShoppingProfile>,
    apply: (profile: ShoppingProfile) => ShoppingProfile
  ): Promise<ShoppingProfile | null> {
    const key = overlayKey(profileId, 'postalCodes');
    const overlay: Overlay<unknown> = {
      key,
      apply: (current) => apply(current as ShoppingProfile) as unknown,
      fields: ['postalCodes'],
    };

    this._setSave(key, 'saving');

    const outcome = await this._mutations.run(overlay, send);

    if (outcome.state === 'failed') {
      this._setSave(key, 'failed', outcome.error);
      return null;
    }

    this._replace(outcome.value);
    this._setSave(key, 'idle');

    // A code that just arrived has no coverage answer yet, and the flag belongs under
    // its own chip. The same call `save` makes for the same reason.
    void this.refreshCoverage();

    return outcome.value;
  }

  private _replace(profile: ShoppingProfile): void {
    this._raw.update((profiles) =>
      profiles.map((held) => (held.id === profile.id ? profile : held))
    );
  }

  private _setSave(
    key: string,
    state: FieldSaveState,
    error: unknown = null
  ): void {
    this._saveErrors.update((current) => {
      const next = new Map(current);
      if (state === 'failed') {
        next.set(key, error);
      } else {
        next.delete(key);
      }
      return next;
    });
    this._saves.update((current) => {
      const next = new Map(current);
      if (state === 'idle') {
        next.delete(key);
      } else {
        next.set(key, state);
      }
      return next;
    });
  }
}

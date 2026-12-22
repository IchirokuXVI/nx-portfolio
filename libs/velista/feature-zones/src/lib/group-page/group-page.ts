import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, Router, RouterOutlet } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
} from '@portfolio/localization/rokutranslator-angular';
import {
  hasOthers,
  ListStore,
  MemberNames,
  presenceNames,
  PresenceStore,
  REALTIME_CLIENT,
  SessionStore,
  ZoneStore,
  type RealtimeClientI,
} from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  type FailureCopy,
  type GroupState,
  type PresenceUser,
} from '@portfolio/velista/models';
import {
  appPath,
  PageNavigation,
  sheetSegments,
  zoneIdOf,
} from '@portfolio/velista/platform';
import {
  EmptyState,
  ErrorState,
  GroupSummary,
  ListRow,
  MemberAddIcon,
  OwnerlessPanel,
  PageHeader,
  RowSkeleton,
} from '@portfolio/velista/ui';
import { selectGroupState } from '../select-group-state';
import { correlationIdOf, zoneErrorKey } from '../zone-error-copy';

/**
 * The group: its lists, and the way through to the people in it.
 *
 * Every card on the dashboard used to be a dead end. This is the screen behind it, and
 * it is the container in rule D1's sense: the only thing here that injects a store, it
 * holds the page's state, and it passes plain values down to components that know
 * nothing about a backend. Its one piece of presentation logic, choosing which state to
 * render, is delegated to a pure function so it can be tested without a fixture.
 *
 * ## The zone id is a signal, not a snapshot
 *
 * Read from `paramMap` as a signal rather than from `route.snapshot`, because the
 * router **reuses this component** when navigating from one group to another: a
 * snapshot read once in the constructor would leave the second group rendering the
 * first one's rows under the second one's name.
 *
 * Not `withComponentInputBinding` either, which would be the tidier version of the
 * same thing. This app is mounted by the shell, so the shell's `provideRouter` decides
 * whether route inputs are bound at all, and it does not enable them. A page that
 * depended on it would work in the standalone build and silently receive `undefined`
 * in the one that ships (plan 0001, the extraction contract).
 *
 * ## What it does not request
 *
 * For a membership that is still PENDING it asks for **nothing** beyond the zone it
 * already has. Core answers `forbidden` to both the lists and the members for a caller
 * who is not APPROVED, and firing two requests to be refused twice is how somebody ends
 * up reading an error panel about a situation that is not an error (section 3.3).
 */
@Component({
  selector: 'lib-group-page',
  imports: [
    RokuTranslatorPipe,
    RouterOutlet,
    EmptyState,
    ErrorState,
    GroupSummary,
    ListRow,
    MemberAddIcon,
    OwnerlessPanel,
    PageHeader,
    RowSkeleton,
  ],
  templateUrl: './group-page.html',
  styleUrl: './group-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupPage {
  private readonly _zones = inject(ZoneStore);
  private readonly _lists = inject(ListStore);
  private readonly _presence = inject(PresenceStore);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _names = inject(MemberNames);
  private readonly _session = inject(SessionStore);
  private readonly _router = inject(Router);
  private readonly _pages = inject(PageNavigation);
  private readonly _route = inject(ActivatedRoute);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);

  /** From the `:zoneId` segment. See the class comment on why it is a signal. */
  readonly zoneId = zoneIdOf(this._route);

  /** A failure from claiming an ownerless group, as a key. Null when there is none. */
  readonly claimFailure = signal<FailureCopy | null>(null);
  readonly claiming = signal(false);

  readonly state = computed<GroupState>(() => {
    const id = this.zoneId();
    const zone = this._zones.zoneById(id);
    const lists = this._lists.forZone(id)();

    return selectGroupState({
      zone,
      zoneState: this._zones.zoneState().get(id) ?? 'idle',
      lists: lists.lists,
      listsState: lists.state,
      zoneError: this._zones.zoneErrorOf(id),
      correlationId:
        correlationIdOf(this._zones.zoneErrorOf(id)) ??
        correlationIdOf(lists.error),
      stale: this._zones.staleZoneIds().has(id),
      online: this._online(),
      listViewers: (listId) => this._listViewers().get(listId) ?? [],
    });
  });

  /**
   * Who is in this group right now, named and without the reader.
   *
   * Plan 0022, section 3.1 said this needed no intent, because the server computed
   * zone presence from who holds the zone room and `ZoneStore` holds one per zone
   * already. That was true and it was the defect: `ZoneStore` holds a room for
   * **every** group the caller belongs to, for the whole session, so everybody was
   * reported as being in all of their groups at once and never left any of them. Plan
   * 0023 splits the intent out, and the effect below is this page announcing it. The
   * three joins are still `presenceNames`.
   */
  private readonly _online = computed(() =>
    this._named(this._presence.onlineIn(this.zoneId()))
  );

  /**
   * Who is shopping each of this group's lists, named.
   *
   * This page subscribes to no list and does not have to. Backend `0032` joins a socket
   * that subscribed to a zone to the presence room of every list in it the caller may
   * read, so `presence.listUpdated` arrives for lists this client has never opened and
   * `PresenceStore` applies it exactly as it always has (section 3.3).
   *
   * These are names, so they resolve only for a group whose memberships were asked for.
   * That is the one thing landing `0032` did require of this page, and it is the effect
   * below rather than anything here.
   */
  private readonly _listViewers = computed(() => {
    const named = new Map<string, readonly string[]>();
    for (const list of this._lists.forZone(this.zoneId())().lists) {
      named.set(list.id, this._named(this._presence.viewersOf(list.id)));
    }

    return named;
  });

  private _named(users: readonly PresenceUser[]): readonly string[] {
    const zoneId = this.zoneId();
    return presenceNames(users, this._session.userId(), (userId) =>
      this._names.nameOf(zoneId, userId)
    );
  }

  /**
   * The page header's title: the group's name, or null while nothing is known.
   *
   * Straight off the cache and not through the state union, because the union's
   * `error` carries no header and a group whose lists failed to load is still a group
   * with a name. Null on a cold deep link until the zone lands, and the template
   * then says the word for the kind of page instead (velista `0130`, rule H6).
   */
  readonly groupName = computed(() => {
    const name = this._zones.zoneById(this.zoneId())?.name ?? '';
    return name === '' ? null : name;
  });

  /**
   * The summary under the page header, or null when there is nothing to draw one from.
   *
   * Pulled out of the union here rather than narrowed in the template, because an
   * `@else if` chain does not narrow a discriminated union far enough for the compiler
   * to accept `current.header` after the error branch. One `computed` is clearer than
   * repeating the summary markup inside five `@if` blocks that each narrow correctly.
   */
  readonly header = computed(() => {
    const current = this.state();
    return current.kind === 'error' || current.kind === 'not-available'
      ? null
      : current.header;
  });

  /**
   * Whether to offer "Invite people" (velista `0215`), where the invite card was.
   *
   * Not to somebody still waiting, since inviting people to a group you have not been
   * let into yourself would be odd, and not on an ownerless group, where the only thing
   * that matters is whether an admin takes it on.
   *
   * And not to an ordinary member: only an owner or an admin invites, and the server
   * refuses the invite links to anybody else. `isStaff` is the fact Settings is drawn
   * from too, so the two appear and disappear together. Because it comes from `myRole`
   * and nothing else (**rule G2**), this is live: promoted, the action appears;
   * demoted, it goes.
   */
  readonly showInvite = computed(() => {
    const kind = this.state().kind;
    if (kind === 'error' || kind === 'pending' || kind === 'ownerless') {
      return false;
    }

    // Read through `header` rather than off the union, because `loading` carries an
    // optional one and there is nothing to decide from until it arrives.
    return this.header()?.isStaff === true;
  });

  /**
   * Whether the lists may be asked for yet.
   *
   * A boolean and not the zone itself, deliberately. `ZoneStore` keeps its cache in one
   * map signal, so every write to any zone hands out a new map and anything reading the
   * zone through it wakes up. Narrowing to the one fact that decides the request means
   * the effect below runs when the answer changes rather than every time the cache is
   * touched, and a `boolean` compares equal to itself where a record does not.
   */
  private readonly _mayLoadLists = computed(() => {
    const zone = this._zones.zoneById(this.zoneId());
    return (
      zone !== undefined &&
      zone.myStatus === 'APPROVED' &&
      zone.status !== 'MARKED_FOR_DELETION'
    );
  });

  constructor() {
    // Reloads when the id changes, which is what makes navigating between two groups
    // correct rather than showing the previous one's rows under the new one's name.
    //
    // **Keyed on the id and nothing else.** `loadZone` upserts what it fetched, which
    // writes the store's cache signal, so an effect that both called it and read the
    // cache would schedule itself again the moment its own request landed: one
    // `GET /v1/zones/{id}` per turn of the loop, forever. The read that the reload
    // needs is inside the call, and everything else this page wants from the cache is
    // in `_mayLoadLists` below.
    effect(() => {
      const id = this.zoneId();
      untracked(() => void this._zones.loadZone(id));
    });

    // The lists are asked for only once the caller is known to be approved, which on a
    // deep link is not true until the reload above lands. That is why this is its own
    // effect rather than a branch in that one: it wants to run again when the answer
    // changes, and the reload must not.
    //
    // **A warm cache is read again rather than trusted.** `ListStore` survives
    // navigation and applies no line event to the counts on purpose: `wantedCount`
    // counts the lines above zero, so an event carrying a line as it now stands cannot
    // move it without knowing what the line was before. The rows this store already
    // holds are therefore right about names and access and stale about counts from the
    // moment anybody adds a line, and a page that asked only for what it did not have
    // drew "3 of 8 pending" over a list of eleven until the next cold start.
    //
    // `refresh` and not `load`, which is the distinction `ListStore` draws and the list
    // page already uses: what is on screen is good enough to keep drawing, and dropping
    // the rows back to a skeleton on every return to the group would be a worse page
    // than the stale number was.
    effect(() => {
      const id = this.zoneId();
      const mayLoad = this._mayLoadLists();

      untracked(() => {
        if (!mayLoad) {
          return;
        }

        // `loading` already has a request in flight, and `failed` belongs to the retry
        // button, which is the control that says on screen that it failed.
        const state = this._lists.stateOf(id);
        if (state === 'idle') {
          void this._lists.load(id);
        } else if (state === 'loaded') {
          void this._lists.refresh(id);
        }
      });
    });

    // This page is what makes the caller present in this group (plan 0023).
    //
    // An intent rather than a subscription, and held by a screen rather than a store,
    // because a screen is the only thing that knows where somebody is. It takes the
    // zone room with it, which `ZoneStore` is holding anyway, so the refcount keeps
    // one subscription and this adds the intent riding on it. Released on destroy,
    // which is what navigating away from this group does.
    effect((onCleanup) => {
      const leave = this._realtime.enterZone(this.zoneId());
      onCleanup(leave);
    });

    // The names behind the presence rows, asked for only when there is somebody to
    // name (plan 0022, section 3.1).
    //
    // Demand driven for the dashboard's reason: `MemberNames.ensure` is a request, and
    // presence is advisory, so a screen must not spend one on the chance that somebody
    // turns up. It is idempotent, so the second arrival in a group costs nothing.
    //
    // A viewer on one of this group's lists counts as somebody being here, and has to,
    // now that backend `0032` sends this page list presence for lists it never opened:
    // the row it feeds is drawn from names, `presenceNames` drops the ones it cannot
    // resolve, and only this request resolves them. Gating on `onlineIn` alone left
    // section 3.3's whole indicator dark for the case it was built for, a shopper deep
    // linked to a list who holds no zone subscription and so appears in no zone's
    // presence.
    effect(() => {
      const id = this.zoneId();
      const me = this._session.userId();
      const peopled =
        hasOthers(this._presence.onlineIn(id), me) ||
        this._lists
          .forZone(id)()
          .lists.some((list) =>
            hasOthers(this._presence.viewersOf(list.id), me)
          );

      untracked(() => {
        if (peopled) {
          void this._names.ensure(id);
        }
      });
    });

    // The caller was removed, or the group was deleted, while this page was open.
    // `ZoneStore` has already dropped it from the cache, so the dashboard behind is
    // correct the moment they land on it; all that is left is to leave and say why.
    //
    // **A role change must not navigate.** It arrives as `member.roleChanged`, which
    // updates `myRole` in place and records no departure, so the governance row
    // appears or disappears under the caller and the page stays put (section 3.5).
    effect(() => {
      const departure = this._zones.departure();
      if (departure === null || departure.zoneId !== this.zoneId()) {
        return;
      }

      this._zones.clearDeparture();
      void this._router.navigateByUrl(
        appPath(this._locale(), this._basePath, 'home')
      );
    });
  }

  /** Back to wherever this group was opened from, the dashboard being the usual one. */
  async back(): Promise<void> {
    await this._pages.back(appPath(this._locale(), this._basePath, 'home'));
  }

  /**
   * The way out of a group this reader may not read (velista 0157).
   *
   * Forward to the dashboard rather than a pop: the link that brought them here is
   * the thing that did not work, and going back to it says nothing new.
   */
  goHome(): void {
    void this._router.navigateByUrl(
      appPath(this._locale(), this._basePath, 'home')
    );
  }

  openMembers(): void {
    void this._router.navigate(['members'], { relativeTo: this._route });
  }

  openSettings(): void {
    void this._router.navigate(sheetSegments('settings'), {
      relativeTo: this._route,
    });
  }

  /** The invite sheet over this group (velista `0215`). Staff only, as the action is. */
  openInvite(): void {
    void this._router.navigate(sheetSegments('invite'), {
      relativeTo: this._route,
    });
  }

  /**
   * Start a list.
   *
   * Offered to a plain member too, and that is not an oversight: `ListService.create`
   * requires only an approved membership, so anybody here really can make the first one
   * (section 5.5).
   */
  newList(): void {
    void this._router.navigate(sheetSegments('lists', 'new'), {
      relativeTo: this._route,
    });
  }

  /**
   * Take on an ownerless group.
   *
   * The one action anywhere in the product that gets a zone out of
   * `MARKED_FOR_DELETION`, and it is admin only. A `conflict` means another admin got
   * there first, which is a real race and gets its own sentence rather than the
   * generic one.
   */
  async claim(): Promise<void> {
    if (this.claiming()) {
      return;
    }

    this.claiming.set(true);
    this.claimFailure.set(null);

    const outcome = await this._zones.claimOwnership(this.zoneId());
    this.claiming.set(false);

    if (outcome.state === 'failed') {
      this.claimFailure.set(zoneErrorKey(outcome.error, 'zone.claim'));
      return;
    }

    // Now an ordinary active group with this caller as its owner, so its lists are
    // readable for the first time.
    void this._lists.load(this.zoneId());
  }

  retry(): void {
    void this._zones.loadZone(this.zoneId());
    void this._lists.load(this.zoneId());
  }

  /**
   * The list screen, which now exists (plan 0012).
   *
   * This was a `pendingRoutes` recorder until the list page landed, which is the
   * pattern `HomePage` uses for a destination that has not been built: the rows stay
   * real, focusable and testable, and connecting them is one line. This is that line.
   */
  openList(listId: string): void {
    // Built with `appPath` rather than relatively, like `back()` above: the list page
    // is a sibling of this route and not a child of it, so a relative navigation would
    // have to climb out first and would then be a fact about this route's depth rather
    // than about where the list lives.
    void this._router.navigateByUrl(
      appPath(
        this._locale(),
        this._basePath,
        'zones',
        this.zoneId(),
        'lists',
        listId
      )
    );
  }
}

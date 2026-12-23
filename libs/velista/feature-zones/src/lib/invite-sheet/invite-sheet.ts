import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  ActivatedRoute,
  NavigationEnd,
  Router,
  type ActivatedRouteSnapshot,
} from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
} from '@portfolio/localization/rokutranslator-angular';
import {
  failureCopy,
  GatewayError,
  InviteLinkStore,
  ZoneStore,
} from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  APP_STANDALONE_ORIGIN,
  type FailureCopy,
  type InviteLink,
  type InviteLinkOptions,
} from '@portfolio/velista/models';
import {
  APP_RUNTIME,
  AppHistory,
  appPath,
  BrowserFacade,
  PageNavigation,
  SHARE_TARGET,
  shareUrl,
  SheetNavigation,
  sheetSegments,
  zoneIdOf,
} from '@portfolio/velista/platform';
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ConfirmSheet,
  CopyIcon,
  differsWords,
  inviteBodyKey,
  InviteHistory,
  InviteOptions,
  QrCode,
  QrCodeIcon,
  ShareIosIcon,
  SheetShell,
  stayingNames,
  worksUntilWords,
} from '@portfolio/velista/ui';

/** The three panes of the sheet, each on its own address (velista `0215`, target 1). */
export type InvitePane = 'link' | 'qr' | 'history';

/** The route data key the pane routes carry. */
export const INVITE_PANE = 'invitePane';

/**
 * The invite sheet of a group (velista `0215`): a link ready on open, its options, a
 * code to scan and the invite history. Staff only, which `zoneStaffGuard` decides on
 * the route.
 *
 * ## One sheet, three addresses
 *
 * `sheet/invite`, `sheet/invite/qr` and `sheet/invite/history` are one route with
 * three children that carry nothing but the pane. So the sheet, its store and its
 * panel stay up while the pane changes, and the fall guard lets the panel fall only
 * when the sheet is left.
 *
 * Each pane is its own address, so opening the code or the history from the link
 * **pushes** an entry, and back from a pane loads the link again, as back does over
 * any other sheet: the browser's button, a native back press (through the shell's
 * `stepBack`) and the chevron alike. The chevron pops only onto the link entry this
 * document pushed, and otherwise puts the link in place of the pane, so it never
 * leaves the app.
 *
 * Close, Escape and the scrim leave the whole sheet from any pane, past every entry
 * the sheet pushed, so no later back press opens it again (see {@link close}).
 *
 * ## A link is ready before the press
 *
 * A share has to fire inside the press that asks for it, so the link must exist
 * before. The link pane and the code to scan ask the store for one whenever they show,
 * which reads `current` once on open and again after the link on screen was revoked.
 *
 * ## The token
 *
 * It is drawn, copied and shared, and nothing else: it is never logged, reported or
 * stored. The QR code holds the same address the share sends.
 */
@Component({
  selector: 'lib-invite-sheet',
  imports: [
    RokuTranslatorPipe,
    ChevronDownIcon,
    ChevronLeftIcon,
    ConfirmSheet,
    CopyIcon,
    InviteHistory,
    InviteOptions,
    QrCode,
    QrCodeIcon,
    ShareIosIcon,
    SheetShell,
  ],
  providers: [InviteLinkStore],
  templateUrl: './invite-sheet.html',
  styleUrl: './invite-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InviteSheet {
  private readonly _store = inject(InviteLinkStore);
  private readonly _zones = inject(ZoneStore);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _pages = inject(PageNavigation);
  private readonly _history = inject(AppHistory);
  private readonly _router = inject(Router);
  private readonly _route = inject(ActivatedRoute);
  private readonly _browser = inject(BrowserFacade);
  private readonly _share = inject(SHARE_TARGET);
  private readonly _standaloneOrigin = inject(APP_STANDALONE_ORIGIN);
  private readonly _runtime = inject(APP_RUNTIME);
  private readonly _basePath = inject(APP_BASE_PATH);
  protected readonly locale = inject(RokuLocaleStore).locale;

  readonly zoneId = zoneIdOf(this._route);

  /** Which pane the address names. */
  readonly pane = signal<InvitePane>(paneOf(this._route.snapshot));

  readonly groupName = computed(
    () => this._zones.zoneById(this.zoneId())?.name ?? ''
  );

  readonly link = this._store.link;
  readonly linkState = this._store.linkState;
  readonly history = this._store.history;
  readonly historyState = this._store.historyState;
  readonly saving = this._store.saving;

  /** "Link options" is closed on every open of the sheet. */
  readonly optionsOpen = signal(false);

  /** A choice being saved, drawn at once and dropped when the answer lands. */
  private readonly _draft = signal<Partial<InviteLinkOptions>>({});

  /** What the options draw: the link's, with the choice being saved over it. */
  readonly shownOptions = computed<InviteLinkOptions | null>(() => {
    const link = this.link();
    return link === null
      ? null
      : {
          ttlSeconds: link.ttlSeconds,
          maxUses: link.maxUses,
          requiresApproval: link.requiresApproval,
          ...this._draft(),
        };
  });

  /** A refusal of a choice or of a new link, said under the options. */
  readonly optionsFailure = signal<FailureCopy | null>(null);

  /** Set after a copy that the browser confirmed, for the live region. */
  readonly copied = signal(false);

  /** The link a revoke is being asked about, or null. */
  readonly revoking = signal<InviteLink | null>(null);
  readonly revokeBusy = signal(false);
  readonly revokeFailure = signal<FailureCopy | null>(null);

  /**
   * The row open in the history and whether its ended links are open. Held here, not
   * in the history, because the revoke confirm takes the place of the whole sheet and
   * the history is drawn again after "Keep it". Both start closed on each open of the
   * history pane.
   */
  readonly historyOpenId = signal<string | null>(null);
  readonly historyEndedOpen = signal(false);

  /**
   * The lowest `AppHistory` depth this sheet has stood on: the entry it opened with.
   * Null until the navigation that drew it has ended. Close walks back below it.
   */
  private _sheetDepth: number | null = null;

  /**
   * The depth the link pane stood on when it last showed, or null when it has not
   * shown in this sheet. The chevron pops only when the entry below is this one.
   */
  private _linkDepth: number | null = null;

  /**
   * Set while Close walks back down to the sheet's first entry on the floor, so the
   * sheet is left from there once the walk has landed (see {@link close}).
   */
  private _leaveOnArrival = false;

  /**
   * The address to hand somebody: `{origin}{mount}/join/{token}`, with no locale, so
   * the reader's own language is put in on arrival (`shareUrl`). The same rule the
   * invite card followed: inside a native shell the app's own origin, which has no
   * mount; everywhere else the document's origin and mount.
   */
  readonly url = computed(() => {
    const token = this.link()?.token ?? null;
    if (token === null) {
      return '';
    }
    return this._runtime === 'native' && this._standaloneOrigin
      ? shareUrl(this._standaloneOrigin, '', 'join', token)
      : shareUrl(
          this._browser.location?.origin ?? '',
          this._basePath,
          'join',
          token
        );
  });

  /** The address as it is drawn: without the scheme, which nobody reads aloud. */
  readonly shownUrl = computed(() => this.url().replace(/^https?:\/\//, ''));

  readonly bodyKey = computed(() => {
    const link = this.link();
    return link === null ? '' : inviteBodyKey(link);
  });

  /** "Works until …", under the button and under the code. */
  readonly worksUntil = computed(() => {
    const link = this.link();
    return link === null ? null : worksUntilWords(link, this.locale());
  });

  /**
   * What differs from the usual link, under the closed "Link options", in the
   * attention colour. Open, the selects say it themselves and the line goes.
   */
  readonly differs = computed(() => {
    const link = this.link();
    return link === null || this.optionsOpen() ? [] : differsWords(link);
  });

  /** "Pablo stays in Casa." for the revoke confirm, or null when nobody joined. */
  readonly staying = computed(() => {
    const target = this.revoking();
    if (target === null) {
      return null;
    }
    const { names, count } = stayingNames(target.people, this.locale());
    return count === 0 ? null : { names, count, group: this.groupName() };
  });

  readonly canShare = this._share.canShare();

  constructor() {
    effect(() => {
      const zoneId = this.zoneId();
      untracked(() => this._store.open(zoneId));
    });

    // The pane follows the address. The sheet itself is not rebuilt by a move between
    // its panes, so it listens for the navigation rather than reading once.
    // It also notes where the sheet and its link pane stand in the history, which
    // `AppHistory` has already counted by the time this runs: it subscribed first.
    const navigations = this._router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this._arrived(paneOf(this._route.snapshot));
      }
    });
    // Drawn after its navigation ended, as on a cold arrival, where the group page
    // and its outlet are made in the same pass: that end was never heard, and the
    // entry it counted is the one on screen.
    if (this._router.getCurrentNavigation() === null) {
      this._note(this.pane());
    }
    inject(DestroyRef).onDestroy(() => navigations.unsubscribe());

    // What each pane needs, asked for when it shows. A link revoked from the history
    // is replaced here, the moment the person goes back to it.
    effect(() => {
      const pane = this.pane();
      this.zoneId();
      untracked(() => {
        if (pane === 'history') {
          void this._store.loadHistory();
        } else {
          void this._store.ensureLink();
        }
      });
    });

    // Somebody demoted while the sheet is open is no longer staff, and every call
    // here would be refused. The sheet leaves for the group page (rule G2).
    effect(() => {
      const zone = this._zones.zoneById(this.zoneId());
      if (
        zone !== undefined &&
        zone.myRole !== 'OWNER' &&
        zone.myRole !== 'ADMIN'
      ) {
        untracked(() => void this._sheet.leaveTo(this._groupUrl()));
      }
    });
  }

  openHistory(): void {
    this.historyOpenId.set(null);
    this.historyEndedOpen.set(false);
    this._toPane('history');
  }

  openQr(): void {
    this._toPane('qr');
  }

  /**
   * The chevron of the code and of the history, and a native back press there: back
   * to the link. A pop when the entry below is the link this document pushed or
   * loaded on, which is what the browser's back button does from the same place.
   * Otherwise the pane was reached by its own address (a shared link, a reload), and
   * the link takes its entry, so the chevron never leaves the app.
   */
  backToLink(): void {
    const link = this._linkDepth;
    if (link !== null && this._history.depth() === link + 1) {
      void this._pages.backTo(link, this._paneUrl('link'));
      return;
    }
    void this._sheet.leaveTo(this._paneUrl('link'));
  }

  toggleOptions(): void {
    this.optionsOpen.update((open) => !open);
  }

  retryLink(): void {
    void this._store.ensureLink();
  }

  retryHistory(): void {
    void this._store.loadHistory();
  }

  /**
   * Copy the link. Best effort: the Clipboard API needs a secure context and a press,
   * and rejects where either is missing. The live region speaks only after a write the
   * browser confirmed.
   */
  copy(): void {
    const url = this.url();
    if (url === '') {
      return;
    }
    this.copied.set(false);
    void this._browser.window?.navigator.clipboard
      ?.writeText(url)
      .then(() => this.copied.set(true))
      .catch(() => undefined);
  }

  /**
   * "Send the link": the system share sheet, called first in the press so the gesture
   * is still live. Copy is the fall back where sharing is not available or refuses; a
   * person who closed the share sheet is left alone.
   */
  send(): void {
    const url = this.url();
    if (url === '') {
      return;
    }
    if (!this.canShare) {
      this.copy();
      return;
    }
    void this._share.share({ url }).then((outcome) => {
      if (outcome === 'unavailable') {
        this.copy();
      }
    });
  }

  /**
   * A choice of the options, saved at once. The box shows the choice while it saves;
   * a refusal puts the old value back and says so under the options.
   */
  async changeOption(change: Partial<InviteLinkOptions>): Promise<void> {
    if (this.saving()) {
      return;
    }
    this._draft.set({ ...this._draft(), ...change });
    this.optionsFailure.set(null);

    const outcome = await this._store.change(change);
    this._draft.set({});
    if (outcome.state === 'failed') {
      this.optionsFailure.set(optionFailure(outcome.error));
    }
  }

  async makeNew(): Promise<void> {
    if (this.saving()) {
      return;
    }
    this.optionsFailure.set(null);
    const outcome = await this._store.makeNew();
    if (outcome.state === 'failed') {
      this.optionsFailure.set(
        optionFailure(outcome.error, 'invite.options.newFailed')
      );
    }
  }

  askRevoke(link: InviteLink): void {
    this.revokeFailure.set(null);
    this.revoking.set(link);
  }

  keepLink(): void {
    if (!this.revokeBusy()) {
      this.revoking.set(null);
      this.revokeFailure.set(null);
    }
  }

  async revoke(): Promise<void> {
    const target = this.revoking();
    if (target === null || this.revokeBusy()) {
      return;
    }

    this.revokeBusy.set(true);
    this.revokeFailure.set(null);
    const outcome = await this._store.revoke(target.id);
    this.revokeBusy.set(false);

    // Back may have left the history while the revoke was out. The pane on screen
    // asked for its link while the old one still read as working, so it asks again.
    if (this.pane() !== 'history') {
      void this._store.ensureLink();
    }

    // A link that had already stopped working is as revoked as the person wanted.
    if (
      outcome.state === 'succeeded' ||
      isCode(outcome.error, 'invite_link_not_working')
    ) {
      this.revoking.set(null);
      return;
    }
    this.revokeFailure.set(
      failureCopy(outcome.error, null, {
        retry: 'invite.revoke.failed',
        refused: 'zone.error.refused',
      })
    );
  }

  /**
   * Close, Escape and the scrim: the whole sheet goes, from any pane.
   *
   * On the entry the sheet opened with, that is `SheetNavigation.dismiss`, as for any
   * sheet. On a pane pushed above it, the walk goes past every entry of the sheet in
   * one jump to the entry below, so none of them is left for a later back press to
   * open again. When the sheet opened on the floor there is nothing of ours below to
   * jump to: the walk lands on the sheet's first entry, and the arrival then leaves
   * from there as `dismiss` does on the floor, putting the group page in its place.
   */
  close(): void {
    const first = this._sheetDepth;
    const above = first === null ? 0 : this._history.depth() - first;
    if (first === null || above <= 0) {
      void this._sheet.dismiss(this._groupUrl());
      return;
    }
    if (first >= 0) {
      void this._pages.backTo(first - 1, this._groupUrl());
      return;
    }
    this._leaveOnArrival = true;
    void this._pages.backTo(first, this._groupUrl());
  }

  /** A navigation inside the sheet ended on `pane`. */
  private _arrived(pane: InvitePane): void {
    const depth = this._note(pane);
    if (pane !== 'history') {
      // A back press from the revoke confirm leaves the history, and the confirm
      // with it: it asks about a row that is no longer on screen.
      this.revoking.set(null);
      this.revokeFailure.set(null);
    }
    this.pane.set(pane);

    if (this._leaveOnArrival && depth <= (this._sheetDepth ?? depth)) {
      this._leaveOnArrival = false;
      void this._sheet.dismiss(this._groupUrl());
    }
  }

  /** Where the sheet and its link stand, with `pane` on screen. Returns the depth. */
  private _note(pane: InvitePane): number {
    const depth = this._history.depth();
    this._sheetDepth =
      this._sheetDepth === null ? depth : Math.min(this._sheetDepth, depth);
    if (pane === 'link') {
      this._linkDepth = depth;
    }
    return depth;
  }

  /** Open a pane from the link: a push, so back returns to the link. */
  private _toPane(pane: Exclude<InvitePane, 'link'>): void {
    void this._router.navigateByUrl(this._paneUrl(pane));
  }

  private _paneUrl(pane: InvitePane): string {
    const segments = pane === 'link' ? [] : [pane];
    return appPath(
      this.locale(),
      this._basePath,
      'zones',
      this.zoneId(),
      ...sheetSegments('invite', ...segments)
    );
  }

  private _groupUrl(): string {
    return appPath(this.locale(), this._basePath, 'zones', this.zoneId());
  }
}

/** The pane the address names, from the child route of the sheet. */
function paneOf(snapshot: ActivatedRouteSnapshot): InvitePane {
  const pane: unknown = snapshot.firstChild?.data[INVITE_PANE];
  return pane === 'qr' || pane === 'history' ? pane : 'link';
}

function isCode(error: unknown, code: GatewayError['code']): boolean {
  return error instanceof GatewayError && error.code === code;
}

/** The words under the options for a choice, or a new link, that did not land. */
function optionFailure(
  error: unknown,
  retry = 'invite.options.changeFailed'
): FailureCopy {
  const own = isCode(error, 'invite_link_limit_below_uses')
    ? { key: 'invite.options.limitBelowUses' }
    : isCode(error, 'invite_link_not_working')
      ? { key: 'invite.options.notWorking' }
      : null;
  return failureCopy(error, own, { retry, refused: 'zone.error.refused' });
}

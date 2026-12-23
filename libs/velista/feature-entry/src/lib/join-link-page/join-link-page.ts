import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
} from '@portfolio/localization/rokutranslator-angular';
import {
  GatewayError,
  GoogleSignIn,
  OperatorSettingsStore,
  SessionStore,
  TokenStore,
  ZoneStore,
} from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  type FailureCopy,
  type InviteLinkPreview,
} from '@portfolio/velista/models';
import {
  appPath,
  EmbeddedBrowser,
  InstallStore,
  JoinIntent,
} from '@portfolio/velista/platform';
import {
  AccountLostPanel,
  AlertIcon,
  AppVersion,
  BrandWordmark,
  ChevronDownIcon,
  FailureTextPipe,
  GoogleIcon,
  InfoIcon,
  LinkedText,
  MemberAddIcon,
  SpinnerIcon,
  WarningIcon,
} from '@portfolio/velista/ui';
import { entryErrorKey } from '../entry-error-copy';
import { entryTerms, isTermsSentence } from '../entry-terms';

/**
 * What the page draws, from the preview and from what a press answered.
 *
 * `waits` is the one state a press reaches and stays on: the link let people straight
 * in, and the answer said this person waits because an admin removed or rejected them
 * before (frames 16 and 17).
 */
type LinkState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unreachable'; readonly bodyKey: string }
  | { readonly kind: 'dead' }
  | { readonly kind: 'ready'; readonly preview: InviteLinkPreview }
  | {
      readonly kind: 'waits';
      readonly preview: InviteLinkPreview;
      readonly reason: 'KICKED' | 'REJECTED';
    };

/** The screen the template draws, one per frame of the mock and per standing. */
export type JoinLinkView =
  | 'loading'
  | 'unreachable'
  | 'dead'
  | 'invite'
  | 'member'
  | 'waiting'
  | 'banned'
  | 'waits';

/**
 * The page an invite link opens (velista `0216`, frames 13 to 18 of the mock).
 *
 * **Deliberately not a sheet.** A sheet covers a page the person was already on, and
 * there is nothing underneath this one: they came from a message in another app
 * (plan 0008, section 4.1).
 *
 * It reads the link's preview (backend `0288`), which names the group and the person
 * who invited, and draws one state of it. Somebody with no session gets Google first
 * and the other two ways folded under "More ways to join"; somebody with a session,
 * a guest included, gets one button and never a way to another account (rule C2).
 *
 * **Nothing joins on load**, with one exception: a session plus the record a press on
 * Google or on "Sign in with email" wrote on this very page, for this token, less than
 * 30 minutes ago ({@link JoinIntent}). A chat app that opens the link to draw a preview
 * has neither, and the address carries nothing that says "join now".
 */
@Component({
  selector: 'lib-join-link-page',
  imports: [
    FailureTextPipe,
    NgTemplateOutlet,
    RokuTranslatorPipe,
    AccountLostPanel,
    AlertIcon,
    AppVersion,
    BrandWordmark,
    ChevronDownIcon,
    GoogleIcon,
    InfoIcon,
    LinkedText,
    MemberAddIcon,
    SpinnerIcon,
    WarningIcon,
  ],
  templateUrl: './join-link-page.html',
  styleUrl: './join-link-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JoinLinkPage {
  private readonly _zones = inject(ZoneStore);
  private readonly _session = inject(SessionStore);
  private readonly _tokens = inject(TokenStore);
  private readonly _router = inject(Router);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);
  private readonly _install = inject(InstallStore);
  private readonly _google = inject(GoogleSignIn);
  private readonly _settings = inject(OperatorSettingsStore);
  private readonly _intent = inject(JoinIntent);

  /** The link's token, out of the path. Never logged, never put anywhere else. */
  private readonly _token =
    inject(ActivatedRoute).snapshot.paramMap.get('token') ?? '';

  private readonly _state = signal<LinkState>({ kind: 'loading' });

  readonly submitting = signal(false);
  readonly failure = signal<FailureCopy | null>(null);
  readonly accountLost = signal(false);

  /** True from a press on Google until the document leaves, or the start fails. */
  readonly googleStarting = signal(false);

  /** Whether "More ways to join" is open. Closed on arrival (frame 13). */
  readonly moreOpen = signal(false);

  /** The terms the notices name, and the version a press sends (velista `0173`). */
  private readonly _terms = entryTerms();

  /** The terms' page, or null when the deployment published none. */
  readonly termsUrl = this._terms.termsUrl;

  readonly signedIn = this._session.isAuthenticated;
  readonly username = this._session.username;

  /**
   * Inside the browser a chat app embeds, Google refuses to sign in, so the guest
   * button takes the solid place and Google moves under "More ways to join". Never
   * true in velista's own native shell.
   */
  readonly embedded = inject(EmbeddedBrowser).active;

  /** Whether the deployment offers Google at all (`features.googleSignIn`). */
  readonly googleOffered = computed(
    () => this._settings.settings()?.features.googleSignIn === true
  );

  /** Google is the one solid button: offered, and not refused by the browser. */
  readonly googleFirst = computed(() => this.googleOffered() && !this.embedded);

  readonly preview = computed<InviteLinkPreview | null>(() => {
    const state = this._state();
    return state.kind === 'ready' || state.kind === 'waits'
      ? state.preview
      : null;
  });

  readonly view = computed<JoinLinkView>(() => {
    const state = this._state();
    if (state.kind !== 'ready') {
      return state.kind;
    }

    switch (state.preview.viewer) {
      case 'MEMBER':
        return 'member';
      case 'WAITING':
        return 'waiting';
      case 'BANNED':
        return 'banned';
      default:
        return 'invite';
    }
  });

  /** The sentence under "We could not check the link": offline, or too many tries. */
  readonly unreachableBody = computed(() => {
    const state = this._state();
    return state.kind === 'unreachable'
      ? state.bodyKey
      : 'entry.joinLink.unreachableBody';
  });

  /** Why the person waits, on the page a press left them on (frames 16 and 17). */
  readonly waitReason = computed(() => {
    const state = this._state();
    return state.kind === 'waits' ? state.reason : null;
  });

  /**
   * Whether the press asks rather than joins. The link asks first, or the person was
   * removed or rejected before and the preview, which knows their standing, says so
   * before the press (target 7).
   */
  readonly asks = computed(() => {
    const preview = this.preview();
    return (
      preview !== null &&
      (preview.requiresApproval ||
        preview.viewer === 'KICKED' ||
        preview.viewer === 'REJECTED')
    );
  });

  /**
   * Whether to offer install and join as one press (plan 0033 D6), on a state with one
   * solid join button: somebody signed in, or the guest button when it is the solid
   * one. Never beside Google (target 10). A prompt has to be in hand, and this has to
   * be velista's own origin (D5, rule I5).
   */
  readonly canInstall = computed(
    () =>
      this._basePath === '' &&
      this._install.state() === 'ready' &&
      (this.signedIn() || !this.googleFirst())
  );

  constructor() {
    void this._load();
  }

  /** Read the preview again, after a network failure. */
  retry(): void {
    void this._load();
  }

  toggleMore(): void {
    this.moreOpen.update((open) => !open);
  }

  /** The one press that joins, as a guest or as the session held. */
  async join(): Promise<void> {
    if (this.submitting()) {
      return;
    }

    this.submitting.set(true);
    this.failure.set(null);
    await this._settle(
      await this._zones.joinZone(this._token, this._versionToSend())
    );
  }

  /**
   * Install and join, in that order, without waiting between them (plan 0033 D6).
   * `prompt()` needs the press's user activation, so it is the first call, and the join
   * is started in the same tick.
   */
  async installAndJoin(): Promise<void> {
    if (this.submitting()) {
      return;
    }

    this.submitting.set(true);
    this.failure.set(null);

    const prompting = this._install.prompt();
    const joining = this._zones.joinZone(this._token, this._versionToSend());

    await prompting;
    await this._settle(await joining);
  }

  /**
   * Google, then back here, then the join (target 5). The record goes first, so the
   * page the flow lands on knows this press asked to join this group.
   */
  async continueWithGoogle(): Promise<void> {
    if (this.googleStarting()) {
      return;
    }

    this.googleStarting.set(true);
    this.failure.set(null);
    this._intent.record(this._token);
    const signedInBefore = this.signedIn();

    try {
      const outcome = await this._google.start({
        acceptedTermsVersion: this._terms.version(),
        fromJoinLink: true,
      });
      // The system sheet closed in the Android app (velista `0177`): nothing to say.
      if (outcome === 'cancelled') {
        this.googleStarting.set(false);
        this._intent.clear();
        return;
      }

      // The Android picker signed in inside this document and asked the router for
      // this very page, which the router ignores. Load again here, with the session:
      // that spends the record and joins, as a return from the web flow does.
      if (!signedInBefore && this.signedIn()) {
        this.googleStarting.set(false);
        await this._load();
      }
    } catch (error) {
      this.googleStarting.set(false);
      this._intent.clear();
      const copy = entryErrorKey(error, 'zones.join');
      if (isTermsSentence(copy)) {
        this._terms.reload();
      }
      this.failure.set(copy);
    }
  }

  /**
   * The sign in page, which leads to register, with `returnUrl` set to this page. The
   * token is in the path of that address and in no parameter of its own.
   */
  signInWithEmail(): void {
    this._intent.record(this._token);
    void this._router.navigate(
      [appPath(this._locale(), this._basePath, 'auth', 'login')],
      { queryParams: { returnUrl: this._here() } }
    );
  }

  /** The group's page, for a member. */
  openGroup(): void {
    const zoneId = this.preview()?.zoneId;
    if (zoneId === null || zoneId === undefined) {
      this.goHome();
      return;
    }
    void this._router.navigateByUrl(
      appPath(this._locale(), this._basePath, 'zones', zoneId)
    );
  }

  /**
   * Not now, and every "Go to Velista": home with a session, the front door without.
   * Forgets any press on Google or email, so it cannot join later.
   */
  goHome(): void {
    this._intent.clear();
    void this._router.navigateByUrl(
      this.signedIn()
        ? appPath(this._locale(), this._basePath, 'home')
        : appPath(this._locale(), this._basePath)
    );
  }

  async restart(): Promise<void> {
    this._tokens.clear();
    await this._router.navigateByUrl(appPath(this._locale(), this._basePath));
  }

  private async _load(): Promise<void> {
    // Every load spends the record first, with a session or without, whatever it
    // says, so a press somebody abandoned never joins later. Only a fresh one for this
    // token, with a session, joins, and only somebody the join can take.
    const pressed = this._intent.consume(this._token) && this.signedIn();

    if (this._token === '') {
      this._state.set({ kind: 'dead' });
      return;
    }

    this._state.set({ kind: 'loading' });

    let preview: InviteLinkPreview;
    try {
      preview = await this._zones.previewInviteLink(this._token);
    } catch (error) {
      this._state.set(
        isDeadLink(error)
          ? { kind: 'dead' }
          : { kind: 'unreachable', bodyKey: unreachableBodyKey(error) }
      );
      return;
    }

    this._state.set({ kind: 'ready', preview });

    if (pressed && this.view() === 'invite') {
      await this.join();
    }
  }

  /** The version the notice names, read at the press, when the join makes an account. */
  private _versionToSend(): string | null {
    return this.signedIn() ? null : this._terms.version();
  }

  private _here(): string {
    return appPath(this._locale(), this._basePath, 'join', this._token);
  }

  private async _settle(
    outcome: Awaited<ReturnType<ZoneStore['joinZone']>>
  ): Promise<void> {
    if (outcome.state === 'joined') {
      if (outcome.waitReason === null) {
        await this._router.navigateByUrl(
          appPath(this._locale(), this._basePath, 'zones', outcome.zoneId)
        );
        return;
      }

      const preview = this.preview();
      if (
        preview !== null &&
        (outcome.waitReason === 'KICKED' || outcome.waitReason === 'REJECTED')
      ) {
        this.submitting.set(false);
        this._state.set({
          kind: 'waits',
          preview,
          reason: outcome.waitReason,
        });
        return;
      }

      // The link asks first: home, where the notice says they asked (target 6).
      await this._router.navigateByUrl(
        appPath(this._locale(), this._basePath, 'home')
      );
      return;
    }

    this.submitting.set(false);

    if (outcome.state === 'guest-account-lost') {
      this.accountLost.set(true);
      return;
    }

    if (outcome.state === 'failed') {
      // The link died between the preview and the press: the same page as any other
      // dead link.
      if (isDeadLink(outcome.error)) {
        this._state.set({ kind: 'dead' });
        return;
      }

      const copy = entryErrorKey(outcome.error, 'zones.join');
      if (isTermsSentence(copy)) {
        this._terms.reload();
      }
      this.failure.set(copy);
    }
  }
}

/**
 * A link that ended, was revoked, is used up or never existed: backend `0288` answers
 * all four with one 404, and an old link's eight character code is one of them. Only
 * a 404: a 400 on the join is a refusal with its own sentence (the terms, say).
 */
function isDeadLink(error: unknown): boolean {
  return error instanceof GatewayError && error.status === 404;
}

/** Too many tries is not being offline: say which, and keep the retry either way. */
function unreachableBodyKey(error: unknown): string {
  return error instanceof GatewayError &&
    (error.status === 429 || error.code === 'rate_limited')
    ? 'entry.error.tooMany'
    : 'entry.joinLink.unreachableBody';
}

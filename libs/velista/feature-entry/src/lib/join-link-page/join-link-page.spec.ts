import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  fakeZoneStore,
  GatewayError,
  GoogleSignIn,
  MEMORY_OPERATOR_SETTINGS,
  NetworkError,
  OperatorSettingsStore,
  provideFakeOperatorSettingsStore,
  provideFakeSessionStore,
  provideFakeZoneStore,
  SessionStore,
  TokenStore,
  type FakeIdentity,
  type FakeOperatorSettingsStore,
  type FakeZoneStore,
  type ZoneEntryOutcome,
  type ZoneMutationCall,
} from '@portfolio/velista/data-access';
import type { InviteLinkPreview } from '@portfolio/velista/models';
import {
  EmbeddedBrowser,
  InstallStore,
  JOIN_INTENT_LIFETIME_MS,
  provideFakeBrowserFacade,
  provideVelistaTesting,
  StorageKeys,
  type InstallState,
} from '@portfolio/velista/platform';
import { JoinLinkPage } from './join-link-page';

const TOKEN = 'tok_9f3a2c';

const PREVIEW: InviteLinkPreview = {
  zoneName: 'Casa',
  invitedBy: 'Marta',
  requiresApproval: false,
  viewer: null,
  zoneId: null,
};

interface Options {
  readonly token?: string;
  readonly identity?: FakeIdentity;
  readonly preview?: (token: string) => Promise<InviteLinkPreview>;
  readonly respond?: (
    call: ZoneMutationCall
  ) => ZoneEntryOutcome | Promise<ZoneEntryOutcome>;
  readonly embedded?: boolean;
  /** Which mount this copy runs under. `''` is velista's own origin (plan 0033 D5). */
  readonly basePath?: string;
  readonly install?: InstallState;
  /** What this tab's `sessionStorage` holds before the page loads. */
  readonly session?: Map<string, string>;
  readonly google?: { start: jest.Mock };
  /** A session store of the spec's own, in place of the fixed identity. */
  readonly sessionStore?: object;
  /** Write a sentence's arguments out beside its key, to see the names. */
  readonly echo?: boolean;
}

interface Rendered {
  fixture: ComponentFixture<JoinLinkPage>;
  store: FakeZoneStore;
  router: { navigateByUrl: jest.Mock; navigate: jest.Mock };
  tokens: { clear: jest.Mock };
  install: { prompt: jest.Mock };
  google: { start: jest.Mock };
  session: Map<string, string>;
  order: string[];
}

async function render(options: Options = {}): Promise<Rendered> {
  TestBed.resetTestingModule();

  const order: string[] = [];
  const store = fakeZoneStore({
    preview: options.preview ?? (() => Promise.resolve(PREVIEW)),
    respond: (call) => {
      order.push('join');
      return (
        options.respond?.(call) ?? {
          state: 'joined',
          zoneId: 'zone-casa',
          waitReason: null,
        }
      );
    },
  });
  const router = {
    navigateByUrl: jest.fn().mockResolvedValue(true),
    navigate: jest.fn().mockResolvedValue(true),
  };
  const tokens = { clear: jest.fn() };
  const install = {
    prompt: jest.fn(() => {
      order.push('prompt');
      return Promise.resolve('accepted');
    }),
  };
  const google = options.google ?? {
    start: jest.fn().mockResolvedValue('leaving'),
  };
  const session = options.session ?? new Map<string, string>();

  await TestBed.configureTestingModule({
    imports: [JoinLinkPage, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: options.basePath ?? '/velista' }),
      provideFakeBrowserFacade(new Map(), {
        readSessionStorage: (key: string) => session.get(key) ?? null,
        writeSessionStorage: (key: string, value: string) =>
          void session.set(key, value),
        removeSessionStorage: (key: string) => void session.delete(key),
      }),
      {
        provide: InstallStore,
        useValue: {
          ...install,
          state: signal<InstallState>(options.install ?? 'manual'),
          guide: signal('android-menu'),
          canPrompt: signal(options.install === 'ready'),
        },
      },
      {
        provide: EmbeddedBrowser,
        useValue: { active: options.embedded ?? false },
      },
      { provide: GoogleSignIn, useValue: google },
      provideFakeZoneStore(store),
      provideFakeOperatorSettingsStore(),
      // Listed after the testing module's own, which is what makes it win.
      ...(options.echo === true ? [ECHOING_TRANSLATOR] : []),
      // Anonymous by default: the page is reached from somebody else's message.
      options.sessionStore === undefined
        ? provideFakeSessionStore(options.identity ?? 'anonymous', {
            username: 'Pablo',
          })
        : { provide: SessionStore, useValue: options.sessionStore },
      { provide: Router, useValue: router },
      { provide: TokenStore, useValue: tokens },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            paramMap: convertToParamMap({ token: options.token ?? TOKEN }),
          },
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(JoinLinkPage);
  await settle(fixture);

  return { fixture, store, router, tokens, install, google, session, order };
}

/** The testing translator with the sentence's arguments written out, for the names. */
const ECHOING_TRANSLATOR = {
  provide: RokuTranslatorService,
  useValue: {
    loaded: signal(true),
    locale: signal('en'),
    getLocale: () => 'en',
    t: (key: string, _ns?: string, _l?: string, values?: unknown) =>
      values === undefined ? key : `${key}:${JSON.stringify(values)}`,
  },
};

function query(fixture: ComponentFixture<JoinLinkPage>, selector: string) {
  return (fixture.nativeElement as HTMLElement).querySelector(selector);
}

function queryAll(fixture: ComponentFixture<JoinLinkPage>, selector: string) {
  return Array.from(
    (fixture.nativeElement as HTMLElement).querySelectorAll(selector)
  );
}

function text(fixture: ComponentFixture<JoinLinkPage>): string {
  return (fixture.nativeElement as HTMLElement).textContent ?? '';
}

/**
 * Let the preview, a join and the navigation after it land. The page awaits plain
 * promises the zoneless `whenStable` does not count, so the microtasks are drained by
 * hand.
 */
async function settle(fixture: ComponentFixture<JoinLinkPage>): Promise<void> {
  for (let i = 0; i < 10; i++) {
    fixture.detectChanges();
    await Promise.resolve();
  }
  await fixture.whenStable();
  fixture.detectChanges();
}

async function press(
  fixture: ComponentFixture<JoinLinkPage>,
  selector: string
): Promise<void> {
  (query(fixture, selector) as HTMLButtonElement).click();
  await settle(fixture);
}

function intentFor(token: string, ageMs = 0): Map<string, string> {
  return new Map([
    [StorageKeys.joinIntent, JSON.stringify({ token, at: Date.now() - ageMs })],
  ]);
}

function notFound(): GatewayError {
  return new GatewayError({
    code: 'not_found',
    status: 404,
    correlationId: 'ref',
  });
}

describe('JoinLinkPage', () => {
  describe('the preview (spec 1)', () => {
    it('is a page, not a sheet: there is nothing underneath to cover', async () => {
      const { fixture } = await render();

      expect(query(fixture, 'lib-sheet-shell')).toBeNull();
      expect(query(fixture, '.page')).not.toBeNull();
    });

    it('reads the preview of the token in the path', async () => {
      const { store } = await render();

      expect(store.previews).toEqual([TOKEN]);
    });

    it('names the group and the person who invited', async () => {
      const { fixture } = await render({ echo: true });

      expect(query(fixture, '.title')?.textContent).toContain(
        'entry.joinLink.title:{"name":"Marta","group":"Casa"}'
      );
    });

    it('says it is checking while the preview is out', async () => {
      const { fixture } = await render({
        preview: () => new Promise(() => undefined),
      });

      expect(query(fixture, '.checking')?.textContent).toContain(
        'entry.joinLink.checking'
      );
      expect(query(fixture, '.primary')).toBeNull();
    });

    it('draws the dead link for a 404, and offers no join', async () => {
      const { fixture } = await render({
        preview: () => Promise.reject(notFound()),
      });

      expect(query(fixture, '.title')?.textContent).toContain(
        'entry.joinLink.deadTitle'
      );
      expect(text(fixture)).toContain('entry.joinLink.deadBody');
      expect(query(fixture, '.primary')).toBeNull();
      expect(query(fixture, '.secondary')?.textContent).toContain(
        'entry.joinLink.goHome'
      );
    });

    it('draws the same dead link for an old link with an eight character code', async () => {
      const { fixture, store } = await render({
        token: 'HK7M2QPD',
        preview: () => Promise.reject(notFound()),
      });

      expect(store.previews).toEqual(['HK7M2QPD']);
      expect(query(fixture, '.title')?.textContent).toContain(
        'entry.joinLink.deadTitle'
      );
    });

    it('offers a retry after a network failure, and reads again', async () => {
      let calls = 0;
      const { fixture, store } = await render({
        preview: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new NetworkError('c1', 'zones.previewInviteLink'))
            : Promise.resolve(PREVIEW);
        },
      });

      expect(text(fixture)).toContain('entry.joinLink.unreachableTitle');

      await press(fixture, '.primary');

      expect(store.previews).toEqual([TOKEN, TOKEN]);
      expect(text(fixture)).toContain('entry.joinLink.title');
    });

    it('says too many tries, not offline, after a 429, and keeps the retry', async () => {
      const { fixture } = await render({
        preview: () =>
          Promise.reject(
            new GatewayError({
              code: 'rate_limited',
              status: 429,
              correlationId: 'ref',
            })
          ),
      });

      expect(text(fixture)).toContain('entry.joinLink.unreachableTitle');
      expect(text(fixture)).toContain('entry.error.tooMany');
      expect(text(fixture)).not.toContain('entry.joinLink.unreachableBody');
      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.retry'
      );
    });
  });

  describe('nobody signed in (spec 2)', () => {
    it('draws Google first and folds the two other ways', async () => {
      const { fixture } = await render();

      const google = query(fixture, '.google') as HTMLElement;
      expect(google.classList).toContain('solid');
      expect(google.textContent).toContain('entry.joinLink.google');
      expect(text(fixture)).toContain('legal.accept.google');
      expect(query(fixture, '.more')?.getAttribute('aria-expanded')).toBe(
        'false'
      );
      expect(query(fixture, '.ways')).toBeNull();
    });

    it('opens the guest join and the email sign in in place', async () => {
      const { fixture } = await render();

      await press(fixture, '.more');

      const ways = queryAll(fixture, '.ways .secondary').map(
        (button) => button.textContent ?? ''
      );
      expect(ways).toHaveLength(2);
      expect(ways[0]).toContain('entry.joinLink.guest');
      expect(ways[1]).toContain('entry.joinLink.email');
      expect(text(fixture)).toContain('entry.joinLink.guestTerms');
      // No way to a new account: the sign in page already leads to register.
      expect(text(fixture)).not.toContain('register');
    });

    it('says "and ask to join" on a link that asks first', async () => {
      const { fixture } = await render({
        preview: () => Promise.resolve({ ...PREVIEW, requiresApproval: true }),
      });

      expect(query(fixture, '.google')?.textContent).toContain(
        'entry.joinLink.googleApproval'
      );
      expect(text(fixture)).toContain('entry.joinLink.bodyApproval');
    });

    it('joins as a guest with the version of the terms', async () => {
      const { fixture, store } = await render();

      await press(fixture, '.more');
      await press(fixture, '.ways .secondary');

      expect(store.mutations).toEqual([
        { method: 'joinZone', inviteToken: TOKEN },
      ]);
      expect(store.termsVersions).toEqual([
        MEMORY_OPERATOR_SETTINGS.terms.version,
      ]);
    });

    it('keeps the old account note when no terms were published', async () => {
      const { fixture } = await render();
      (
        TestBed.inject(
          OperatorSettingsStore
        ) as unknown as FakeOperatorSettingsStore
      ).land({ ...MEMORY_OPERATOR_SETTINGS, published: false });
      await press(fixture, '.more');

      expect(text(fixture)).toContain('entry.joinLink.guestNotice');
      expect(text(fixture)).not.toContain('entry.joinLink.guestTerms');
    });

    it('makes the guest button the solid one where Google is not offered', async () => {
      const { fixture } = await render();
      (
        TestBed.inject(
          OperatorSettingsStore
        ) as unknown as FakeOperatorSettingsStore
      ).land({
        ...MEMORY_OPERATOR_SETTINGS,
        features: { ...MEMORY_OPERATOR_SETTINGS.features, googleSignIn: false },
      });
      fixture.detectChanges();

      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.guest'
      );
      await press(fixture, '.more');
      expect(query(fixture, '.google')).toBeNull();
    });
  });

  describe('somebody signed in (spec 2)', () => {
    it('draws one button for a guest, and never a way to another account', async () => {
      const { fixture } = await render({ identity: 'TEMPORARY' });

      expect(text(fixture)).toContain('entry.joinLink.signedInAs');
      expect(queryAll(fixture, '.primary')).toHaveLength(1);
      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.join'
      );
      expect(query(fixture, '.google')).toBeNull();
      expect(query(fixture, '.more')).toBeNull();
      expect(text(fixture)).not.toContain('entry.joinLink.email');
      expect(query(fixture, '.quiet')?.textContent).toContain(
        'entry.joinLink.decline'
      );
    });

    it('sends no version of the terms for somebody who has an account', async () => {
      const { fixture, store } = await render({ identity: 'REGISTERED' });

      await press(fixture, '.primary');

      expect(store.termsVersions).toEqual([null]);
    });

    it('reads "Ask to join" before the press for a person removed before', async () => {
      // Target 7: with a session the preview already knows.
      const { fixture } = await render({
        identity: 'REGISTERED',
        preview: () => Promise.resolve({ ...PREVIEW, viewer: 'KICKED' }),
      });

      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.ask'
      );
      expect(text(fixture)).toContain('entry.joinLink.bodyApproval');
    });

    it('goes home on Not now', async () => {
      const { fixture, router } = await render({ identity: 'REGISTERED' });

      await press(fixture, '.quiet');

      expect(router.navigateByUrl).toHaveBeenCalledWith('/velista/en/home');
    });
  });

  describe('inside an embedded browser (spec 3)', () => {
    it('makes the guest button the solid one and moves Google under More', async () => {
      const { fixture } = await render({ embedded: true });

      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.guest'
      );
      expect(query(fixture, '.google')).toBeNull();

      await press(fixture, '.more');

      const google = query(fixture, '.ways .google') as HTMLElement;
      expect(google).not.toBeNull();
      expect(google.classList).not.toContain('solid');
      expect(text(fixture)).toContain('entry.joinLink.email');
    });
  });

  describe('the join survives signing in (spec 4)', () => {
    it('records the token before Google starts', async () => {
      const session = new Map<string, string>();
      const google = {
        start: jest.fn(() => {
          // The record is there when the flow leaves the page.
          expect(
            JSON.parse(session.get(StorageKeys.joinIntent) ?? '{}')
          ).toEqual({ token: TOKEN, at: expect.any(Number) });
          return Promise.resolve('leaving');
        }),
      };
      const { fixture } = await render({ session, google });

      await press(fixture, '.google');

      expect(google.start).toHaveBeenCalledWith({
        acceptedTermsVersion: MEMORY_OPERATOR_SETTINGS.terms.version,
        fromJoinLink: true,
      });
    });

    it('joins once with no second press when the Android picker signs in here', async () => {
      // The picker signs in inside this document and asks the router for this very
      // page, which the router ignores: the page has to load again by itself.
      const signedIn = signal(false);
      const sessionStore = {
        identity: () =>
          signedIn()
            ? { kind: 'REGISTERED', userId: 'u1', username: 'Pablo' }
            : { kind: 'anonymous' },
        username: () => (signedIn() ? 'Pablo' : null),
        isAuthenticated: signedIn,
        isGuest: () => false,
        userId: () => (signedIn() ? 'u1' : null),
      };
      const google = {
        start: jest.fn(() => {
          signedIn.set(true);
          return Promise.resolve('leaving');
        }),
      };
      const { fixture, store, router, session } = await render({
        sessionStore,
        google,
      });

      await press(fixture, '.google');

      expect(google.start).toHaveBeenCalledTimes(1);
      expect(store.previews).toEqual([TOKEN, TOKEN]);
      expect(store.mutations).toEqual([
        { method: 'joinZone', inviteToken: TOKEN },
      ]);
      expect(session.has(StorageKeys.joinIntent)).toBe(false);
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/velista/en/zones/zone-casa'
      );
    });

    it('does not load again when the web flow leaves the document', async () => {
      const { fixture, store, session } = await render();

      await press(fixture, '.google');

      expect(store.previews).toEqual([TOKEN]);
      expect(store.mutations).toEqual([]);
      // Kept for the callback page, which lands back here.
      expect(session.has(StorageKeys.joinIntent)).toBe(true);
    });

    it('sets returnUrl to this page for the email sign in, the token in its path only', async () => {
      const { fixture, router, session } = await render();

      await press(fixture, '.more');
      await press(fixture, '.ways .secondary:last-child');

      expect(router.navigate).toHaveBeenCalledWith(['/velista/en/auth/login'], {
        queryParams: { returnUrl: `/velista/en/join/${TOKEN}` },
      });
      expect(session.has(StorageKeys.joinIntent)).toBe(true);
    });

    it('joins once on a load with a session and a matching record, and clears it first', async () => {
      const session = intentFor(TOKEN);
      let recordAtJoin: string | undefined;
      const { store } = await render({
        identity: 'REGISTERED',
        session,
        respond: () => {
          recordAtJoin = session.get(StorageKeys.joinIntent);
          return { state: 'joined', zoneId: 'zone-casa', waitReason: null };
        },
      });

      expect(store.mutations).toEqual([
        { method: 'joinZone', inviteToken: TOKEN },
      ]);
      expect(recordAtJoin).toBeUndefined();
      expect(session.has(StorageKeys.joinIntent)).toBe(false);
    });

    it('waits for a press with no record', async () => {
      const { store } = await render({ identity: 'REGISTERED' });

      expect(store.mutations).toEqual([]);
    });

    it('waits for a press with an old record, and clears it', async () => {
      const session = intentFor(TOKEN, JOIN_INTENT_LIFETIME_MS + 1);
      const { store } = await render({ identity: 'REGISTERED', session });

      expect(store.mutations).toEqual([]);
      expect(session.has(StorageKeys.joinIntent)).toBe(false);
    });

    it('waits for a press with a record for another link', async () => {
      const { store } = await render({
        identity: 'REGISTERED',
        session: intentFor('another-token'),
      });

      expect(store.mutations).toEqual([]);
    });

    it('never joins on load with no session, and spends the record', async () => {
      // A press somebody abandoned: no later sign in may join through it.
      const session = intentFor(TOKEN);
      const { store } = await render({ session });

      expect(store.mutations).toEqual([]);
      expect(session.has(StorageKeys.joinIntent)).toBe(false);
    });

    it('spends the record on a dead link too', async () => {
      const session = intentFor(TOKEN);
      await render({
        identity: 'REGISTERED',
        session,
        preview: () => Promise.reject(notFound()),
      });

      expect(session.has(StorageKeys.joinIntent)).toBe(false);
    });

    it('forgets a press on Not now', async () => {
      const { fixture, router, session } = await render({
        identity: 'REGISTERED',
      });
      session.set(
        StorageKeys.joinIntent,
        JSON.stringify({ token: TOKEN, at: Date.now() })
      );

      await press(fixture, '.quiet');

      expect(router.navigateByUrl).toHaveBeenCalledWith('/velista/en/home');
      expect(session.has(StorageKeys.joinIntent)).toBe(false);
    });

    it('does not join a member on load, and spends the record', async () => {
      const session = intentFor(TOKEN);
      const { store } = await render({
        identity: 'REGISTERED',
        session,
        preview: () =>
          Promise.resolve({
            ...PREVIEW,
            viewer: 'MEMBER',
            zoneId: 'zone-casa',
          }),
      });

      expect(store.mutations).toEqual([]);
      expect(session.has(StorageKeys.joinIntent)).toBe(false);
    });
  });

  describe('after the join (spec 5)', () => {
    it('goes to the group for a person who is in', async () => {
      const { fixture, router } = await render({ identity: 'REGISTERED' });

      await press(fixture, '.primary');

      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/velista/en/zones/zone-casa'
      );
    });

    it('goes home for a person who waits for the link’s approval', async () => {
      const { fixture, router } = await render({
        identity: 'REGISTERED',
        respond: () => ({
          state: 'joined',
          zoneId: 'zone-casa',
          waitReason: 'LINK',
        }),
      });

      await press(fixture, '.primary');

      expect(router.navigateByUrl).toHaveBeenCalledWith('/velista/en/home');
    });

    it('draws the dead link when the link died before the press', async () => {
      const { fixture } = await render({
        identity: 'REGISTERED',
        respond: () => ({ state: 'failed', error: notFound() }),
      });

      await press(fixture, '.primary');

      expect(text(fixture)).toContain('entry.joinLink.deadTitle');
    });

    it('shows the terms refusal of a 400, not the dead link', async () => {
      const { fixture } = await render({
        respond: () => ({
          state: 'failed',
          error: new GatewayError({
            code: 'terms_acceptance_missing',
            status: 400,
            correlationId: 'ref',
          }),
        }),
      });

      await press(fixture, '.more');
      await press(fixture, '.ways .secondary');

      expect(text(fixture)).not.toContain('entry.joinLink.deadTitle');
      expect(text(fixture)).toContain('entry.joinLink.title');
      expect(text(fixture)).toContain('legal.accept.missing');
    });

    it('covers the page when the guest account is gone', async () => {
      const { fixture, tokens, router } = await render({
        identity: 'TEMPORARY',
        respond: () => ({ state: 'guest-account-lost' }),
      });

      await press(fixture, '.primary');

      expect(query(fixture, 'lib-account-lost-panel')).not.toBeNull();
      (query(fixture, '.action') as HTMLButtonElement).click();
      expect(tokens.clear).toHaveBeenCalled();
      expect(router.navigateByUrl).toHaveBeenCalledWith('/velista/en');
    });
  });

  describe('removed or rejected before (spec 6)', () => {
    for (const [reason, key] of [
      ['KICKED', 'entry.joinLink.kicked'],
      ['REJECTED', 'entry.joinLink.rejected'],
    ] as const) {
      it(`draws the ${reason} sentence and one button`, async () => {
        const { fixture, router } = await render({
          identity: 'REGISTERED',
          respond: () => ({
            state: 'joined',
            zoneId: 'zone-casa',
            waitReason: reason,
          }),
        });

        await press(fixture, '.primary');

        expect(router.navigateByUrl).not.toHaveBeenCalled();
        expect(query(fixture, '.content .mark.is-bad')).not.toBeNull();
        expect(text(fixture)).toContain('entry.joinLink.waitsTitle');
        expect(text(fixture)).toContain(key);
        expect(queryAll(fixture, 'button')).toHaveLength(1);
        expect(query(fixture, '.primary')?.textContent).toContain(
          'entry.joinLink.understood'
        );

        await press(fixture, '.primary');
        expect(router.navigateByUrl).toHaveBeenCalledWith('/velista/en/home');
      });
    }
  });

  describe('already there (spec 7)', () => {
    it('shows a member their group and a way into it', async () => {
      const { fixture, router } = await render({
        identity: 'REGISTERED',
        preview: () =>
          Promise.resolve({
            ...PREVIEW,
            viewer: 'MEMBER',
            zoneId: 'zone-casa',
          }),
      });

      expect(text(fixture)).toContain('entry.joinLink.memberTitle');
      await press(fixture, '.primary');
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/velista/en/zones/zone-casa'
      );
    });

    it('tells a person who waits that they already asked, with a way home', async () => {
      const { fixture, store } = await render({
        identity: 'REGISTERED',
        preview: () =>
          Promise.resolve({
            ...PREVIEW,
            viewer: 'WAITING',
            zoneId: 'zone-casa',
          }),
      });

      expect(text(fixture)).toContain('entry.joinLink.waitingTitle');
      expect(query(fixture, '.primary')).toBeNull();
      expect(query(fixture, '.secondary')?.textContent).toContain(
        'entry.joinLink.goHome'
      );
      expect(store.mutations).toEqual([]);
    });

    it('shows a banned person the refusal and a way home', async () => {
      const { fixture } = await render({
        identity: 'REGISTERED',
        preview: () => Promise.resolve({ ...PREVIEW, viewer: 'BANNED' }),
      });

      expect(text(fixture)).toContain('entry.joinLink.bannedTitle');
      expect(query(fixture, '.content .mark.is-bad')).not.toBeNull();
      expect(query(fixture, '.primary')).toBeNull();
    });
  });

  /** Install and join (plan 0033 D6), on the states with one solid button only. */
  describe('offering the app', () => {
    const READY = { basePath: '', install: 'ready' } as const;

    it('makes the one button do both for somebody signed in', async () => {
      const { fixture, order, router } = await render({
        ...READY,
        identity: 'REGISTERED',
      });

      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.installAndJoin'
      );
      expect(query(fixture, '.secondary')?.textContent).toContain(
        'entry.joinLink.joinOnly'
      );

      await press(fixture, '.primary');

      expect(order).toEqual(['prompt', 'join']);
      expect(router.navigateByUrl).toHaveBeenCalledWith('/en/zones/zone-casa');
    });

    it('is never offered beside the Google button', async () => {
      const { fixture } = await render(READY);

      expect(text(fixture)).not.toContain('entry.joinLink.installAndJoin');
    });

    it('is offered on the guest button when it is the solid one', async () => {
      const { fixture } = await render({ ...READY, embedded: true });

      expect(query(fixture, '.primary')?.textContent).toContain(
        'entry.joinLink.installAndJoin'
      );
    });

    it('offers nothing extra under the shell, even with a prompt in hand', async () => {
      const { fixture } = await render({
        basePath: '/velista',
        install: 'ready',
        identity: 'REGISTERED',
      });

      expect(text(fixture)).not.toContain('entry.joinLink.installAndJoin');
    });
  });
});

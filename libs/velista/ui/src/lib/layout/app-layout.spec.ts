import { Component, signal, type Provider } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, type Routes } from '@angular/router';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import { type AppBrand } from '@portfolio/velista/models';
import {
  APP_RUNTIME,
  APP_STORE_URL,
  BackendReadiness,
  ConnectionState,
  COVER_AFTER_MS,
  ImpersonationState,
  LiveBasketBadge,
  NavChrome,
  provideFakeBrowserFacade,
  provideVelistaTesting,
  READ_BEFORE_TERMS,
  RENDERS_WHILE_CONNECTING,
  StorageKeys,
  TermsGate,
  ThemeStore,
  TourStore,
  WORKS_WITHOUT_BACKEND,
  type TourCardView,
} from '@portfolio/velista/platform';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { TermsPrompt } from '../legal/terms-prompt';
import { AppLayout } from './app-layout';

/** A page below the layout, so a route can actually activate under it. */
@Component({ selector: 'lib-test-page', template: 'page' })
class TestPage {}

async function createFixture(
  override: Partial<AppBrand> = {},
  routes: Routes = [],
  extra: Provider[] = []
): Promise<ComponentFixture<AppLayout>> {
  await TestBed.configureTestingModule({
    imports: [AppLayout, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideRouter(routes),
      provideVelistaTesting({ brand: override }),
      // `AppUpdates` is real here and it acts on a refusal: with no worker it spends
      // this document's one attempt and reloads (plan 0072 D6). The double keeps that
      // out of jsdom's `location`, and gives every fixture its own `sessionStorage`,
      // without which the first refused fixture would leave the rest of the file
      // looking like a tab that had already tried.
      provideFakeBrowserFacade(),
      ...extra,
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(AppLayout);
  fixture.detectChanges();
  return fixture;
}

/**
 * Lose the connection for long enough to cover the page. One failed request is only a
 * suspicion; the app is offline once it has held for the cover delay (plan 0214, D2).
 */
function loseConnection(): void {
  jest.useFakeTimers();
  try {
    TestBed.inject(ConnectionState).reportNetworkFailure();
    jest.advanceTimersByTime(COVER_AFTER_MS);
  } finally {
    jest.useRealTimers();
  }
}

function outletOf(fixture: ComponentFixture<AppLayout>): Element | null {
  return (fixture.nativeElement as HTMLElement).querySelector('router-outlet');
}

function navOf(fixture: ComponentFixture<AppLayout>): Element | null {
  return (fixture.nativeElement as HTMLElement).querySelector('lib-app-nav');
}

describe('AppLayout', () => {
  // Plan 0001, the extraction contract, item 4: the app's tokens live on its own
  // root element, never on `:root`, so the shell's global styles and this app's
  // tokens cannot reach each other.
  it('carries the token scope and the default theme on one element', async () => {
    const fixture = await createFixture();
    const host: HTMLElement = fixture.nativeElement;

    expect(host.classList).toContain('app-root');
    expect(host.classList).toContain('theme-night');
  });

  it('follows the theme store when the choice changes', async () => {
    const fixture = await createFixture();
    const host: HTMLElement = fixture.nativeElement;

    TestBed.inject(ThemeStore).setPreference('day');
    fixture.detectChanges();

    expect(host.classList).toContain('app-root');
    expect(host.classList).toContain('theme-day');
    expect(host.classList).not.toContain('theme-night');
  });

  it('lets the brand pin a theme, so a rebrand ships its palette', async () => {
    const fixture = await createFixture({ themeClass: 'theme-dusk' });
    const host: HTMLElement = fixture.nativeElement;

    expect(host.classList).toContain('app-root');
    expect(host.classList).toContain('theme-dusk');

    // A brand that ships one palette means one palette: the preference is inert,
    // because a `theme-day` the rebrand never defined would leave the app with
    // primitives and no semantic layer.
    TestBed.inject(ThemeStore).setPreference('day');
    fixture.detectChanges();

    expect(host.classList).toContain('theme-dusk');
    expect(host.classList).not.toContain('theme-day');
  });

  it('renders the outlet every page mounts into once the backend answers', async () => {
    const fixture = await createFixture();

    TestBed.inject(BackendReadiness).reportReady();
    fixture.detectChanges();

    expect(outletOf(fixture)).not.toBeNull();
  });

  /**
   * The startup gate, plan 0071. The outlet is **held** rather than covered: a page
   * constructed behind a screen runs its resolvers and sends its requests on behalf of
   * somebody who has just been told to wait.
   */
  describe('the startup gate', () => {
    it('does not create the outlet while it is still connecting', async () => {
      const fixture = await createFixture();

      expect(outletOf(fixture)).toBeNull();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          'lib-startup-screen'
        )
      ).not.toBeNull();
    });

    it('keeps holding it when the backend turns out to be unreachable', async () => {
      const fixture = await createFixture();

      TestBed.inject(BackendReadiness).reportUnreachable();
      fixture.detectChanges();

      expect(outletOf(fixture)).toBeNull();
    });

    it('opens it as soon as the backend answers, with no reload', async () => {
      const fixture = await createFixture();

      TestBed.inject(BackendReadiness).reportUnreachable();
      fixture.detectChanges();
      expect(outletOf(fixture)).toBeNull();

      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();

      expect(outletOf(fixture)).not.toBeNull();
    });

    // D4. Landing is the one route that draws while connecting, and it says so itself.
    it('creates the outlet for a route that renders while connecting', async () => {
      const fixture = await createFixture({}, [
        {
          path: 'landing',
          component: TestPage,
          data: { [RENDERS_WHILE_CONNECTING]: true },
        },
      ]);

      await TestBed.inject(Router).navigate(['/landing']);
      fixture.detectChanges();

      expect(outletOf(fixture)).not.toBeNull();
    });

    it('holds it for a route that does not carry the flag', async () => {
      const fixture = await createFixture({}, [
        { path: 'zones', component: TestPage },
      ]);

      await TestBed.inject(Router).navigate(['/zones']);
      fixture.detectChanges();

      expect(outletOf(fixture)).toBeNull();
    });

    // Angular's `emptyOnly` inheritance is what keeps the flag from spreading: a child
    // carrying its own `data` does not inherit the parent's, so a deep link into an
    // entry sheet waits like every other screen.
    it('holds it for a child of that route that carries its own data', async () => {
      const fixture = await createFixture({}, [
        {
          path: 'landing',
          component: TestPage,
          data: { [RENDERS_WHILE_CONNECTING]: true },
          children: [
            { path: 'sheet/zones/new', component: TestPage, data: {} },
          ],
        },
      ]);

      await TestBed.inject(Router).navigate(['/landing/sheet/zones/new']);
      fixture.detectChanges();

      expect(outletOf(fixture)).toBeNull();
    });

    // Section 5.3: the gate is about **starting**. A connection lost afterwards is
    // covered by a screen over a page that is still there, not by destroying it.
    it('does not close again when the connection is lost later', async () => {
      const fixture = await createFixture();
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();

      loseConnection();
      fixture.detectChanges();

      expect(TestBed.inject(BackendReadiness).state()).toBe('unreachable');
      expect(outletOf(fixture)).not.toBeNull();
    });

    // It opens, and `0072`'s screen takes the place the outlet would have had. What
    // it does not do is hold the word Connecting in front of somebody whose build the
    // deployment will not serve, which is a thing that is not true.
    it('opens for a build the deployment refuses', async () => {
      const fixture = await createFixture();

      TestBed.inject(BackendReadiness).reportTooOld();
      fixture.detectChanges();

      const host: HTMLElement = fixture.nativeElement;
      expect(host.querySelector('lib-startup-screen')).toBeNull();
      expect(host.querySelector('lib-update-screen')).not.toBeNull();
    });

    it('asks for a retry when the startup screen does', async () => {
      const fixture = await createFixture();
      const readiness = TestBed.inject(BackendReadiness);

      fixture.componentInstance.retryConnection();

      expect(readiness.retryRequested()).toBe(1);
    });
  });

  /**
   * Plan 0072. A refused build is wrong about everything: every request it makes comes
   * back 426, so it usually looks offline as well, and this is the one screen that
   * tells the truth about why.
   */
  describe('a build the deployment refuses', () => {
    it('replaces the app, landing included', async () => {
      // D1. Landing draws while connecting because a front door in a tunnel is worth
      // having, and all four of its actions end in a request this server will not
      // answer, so there is nothing left worth showing.
      const fixture = await createFixture({}, [
        {
          path: 'landing',
          component: TestPage,
          data: { [RENDERS_WHILE_CONNECTING]: true },
        },
      ]);

      await TestBed.inject(Router).navigate(['/landing']);
      TestBed.inject(BackendReadiness).reportTooOld();
      fixture.detectChanges();

      const host: HTMLElement = fixture.nativeElement;
      expect(host.querySelector('lib-update-screen')).not.toBeNull();
      expect(outletOf(fixture)).toBeNull();
    });

    it('replaces a page that was already running', async () => {
      const fixture = await createFixture();
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();
      expect(outletOf(fixture)).not.toBeNull();

      TestBed.inject(BackendReadiness).reportTooOld();
      fixture.detectChanges();

      expect(outletOf(fixture)).toBeNull();
    });

    it('wins over the connection screen', async () => {
      const fixture = await createFixture();
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();

      // Which is what a refused build looks like from the outside: every request
      // fails, so the transport reports itself as gone.
      loseConnection();
      TestBed.inject(BackendReadiness).reportTooOld();
      fixture.detectChanges();

      const host: HTMLElement = fixture.nativeElement;
      expect(host.querySelector('lib-update-screen')).not.toBeNull();
      expect(host.querySelector('lib-connection-lost')).toBeNull();
    });

    it('draws the updating face while the attempt is still outstanding', async () => {
      const fixture = await createFixture();

      TestBed.inject(BackendReadiness).reportTooOld();
      TestBed.tick();
      fixture.detectChanges();

      // No button: there is nothing for the user to do yet, and the screen says what
      // is happening rather than asking them to fix it.
      const screen = (fixture.nativeElement as HTMLElement).querySelector(
        'lib-update-screen'
      );
      expect(screen?.querySelector('button')).toBeNull();
    });

    it('offers one reload from the dead end, and takes it', async () => {
      // A tab that already spent its attempt, which is the D4 loop being refused.
      const reload = jest.fn();
      const session = new Map([[StorageKeys.updateAttempt, '1']]);
      const fixture = await createFixture({}, [], [
        provideFakeBrowserFacade(new Map(), {
          reload,
          readSessionStorage: (key: string) => session.get(key) ?? null,
          writeSessionStorage: (key: string, value: string) =>
            void session.set(key, value),
          removeSessionStorage: (key: string) => void session.delete(key),
        }),
      ] as Provider[]);

      TestBed.inject(BackendReadiness).reportTooOld();
      TestBed.tick();
      fixture.detectChanges();

      // The app itself reloaded nothing: that is the whole of D4.
      expect(reload).not.toHaveBeenCalled();

      const button = (fixture.nativeElement as HTMLElement).querySelector(
        'lib-update-screen button'
      ) as HTMLButtonElement | null;
      button?.click();

      expect(reload).toHaveBeenCalledTimes(1);
    });

    /**
     * Velista `0166`, D3, in the order of velista `0180` D9. Inside a native shell a
     * reload loads the same bundle, so the way out is a verified bundle, then Play's
     * immediate update, and only then the dead end, whose one action is the store
     * listing. With no updater bound (the unavailable defaults), the bundle check
     * answers nothing and Play answers false, so the chain ends at the dead end.
     */
    describe('inside a native shell', () => {
      async function refusedNativeFixture(storeUrl: string | null) {
        const reload = jest.fn();
        const openExternal = jest.fn();
        const fixture = await createFixture({}, [], [
          provideFakeBrowserFacade(new Map(), { reload, openExternal }),
          { provide: APP_RUNTIME, useValue: 'native' },
          { provide: APP_STORE_URL, useValue: storeUrl },
        ] as Provider[]);

        TestBed.inject(BackendReadiness).reportTooOld();
        TestBed.tick();
        fixture.detectChanges();

        const host: HTMLElement = fixture.nativeElement;
        return { fixture, reload, openExternal, host };
      }

      /**
       * Let the bundle check and Play's answer run out. The chain is promises only,
       * and no pending task tracks it, so `whenStable` would not wait for it; one
       * macrotask runs every microtask queued before it.
       */
      async function settleChain(
        fixture: ComponentFixture<AppLayout>
      ): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();
      }

      async function refusedNative(storeUrl: string | null) {
        const refused = await refusedNativeFixture(storeUrl);
        await settleChain(refused.fixture);

        const button = refused.host.querySelector(
          'lib-update-screen button'
        ) as HTMLButtonElement | null;
        return { ...refused, button };
      }

      it('draws the updating face while the bundle and Play are still asked', async () => {
        const { fixture, host } = await refusedNativeFixture(null);

        expect(host.textContent).toContain('update.required.title');
        expect(host.querySelector('lib-update-screen button')).toBeNull();

        await settleChain(fixture);

        expect(host.textContent).toContain('update.failed.bodyNative');
        expect(host.textContent).not.toContain('update.required.title');
      });

      it('offers the newer version from the store, and opens it', async () => {
        const store = 'https://play.google.com/store/apps/details?id=app.test';
        const { button, reload, openExternal } = await refusedNative(store);

        expect(button?.textContent?.trim()).toBe('update.failed.store');
        button?.click();

        expect(openExternal).toHaveBeenCalledWith(store);
        expect(reload).not.toHaveBeenCalled();
      });

      // The web body sends the person to their browser, which inside the app is a
      // different install with its own session (plan 0167).
      it('tells the person to install the newer version, not to open a browser', async () => {
        const { host } = await refusedNative(null);

        expect(host.textContent).toContain('update.failed.bodyNative');
      });

      it('keeps Try again where no listing is configured', async () => {
        const { button, reload } = await refusedNative(null);

        expect(button?.textContent?.trim()).toBe('update.failed.reload');
        button?.click();

        expect(reload).toHaveBeenCalledTimes(1);
      });
    });
  });

  /**
   * The bar at the bottom of the app (plan 0097).
   *
   * It is rendered **inside the branch that renders the outlet**, which is what keeps
   * it off the startup, connection and update screens by construction rather than by a
   * rule somebody has to remember: those screens replace the outlet, so no page is
   * drawn at all and there is nothing for a bar to sit under.
   */
  describe('the tour (velista 0099)', () => {
    function tourDouble(card: Partial<TourCardView> | null = {}) {
      return {
        running: signal(true),
        card: signal<TourCardView | null>(
          card === null
            ? null
            : {
                stopId: 'nav',
                titleKey: 'tour.nav.title',
                bodyKey: 'tour.nav.body',
                n: 1,
                total: 4,
                last: false,
                placement: 'above',
                element: document.createElement('div'),
                ...card,
              }
        ),
        next: jest.fn(),
        skip: jest.fn(),
      };
    }

    const SHEET_ROUTES: Routes = [
      {
        path: 'home',
        component: TestPage,
        children: [{ path: 'sheet/zones/new', component: TestPage }],
      },
    ];

    async function withTour(
      tour: ReturnType<typeof tourDouble>,
      routes: Routes = SHEET_ROUTES
    ): Promise<ComponentFixture<AppLayout>> {
      const fixture = await createFixture({}, routes, [
        { provide: TourStore, useValue: tour },
      ]);
      TestBed.inject(NavChrome).setUsable(true);
      TestBed.inject(BackendReadiness).reportReady();
      await TestBed.inject(Router).navigateByUrl('/home');
      fixture.detectChanges();
      return fixture;
    }

    function mainOf(fixture: ComponentFixture<AppLayout>): HTMLElement {
      return (fixture.nativeElement as HTMLElement).querySelector(
        'main'
      ) as HTMLElement;
    }

    function cardOf(fixture: ComponentFixture<AppLayout>): Element | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        'lib-tour-card'
      );
    }

    it('draws the card over the app, and nothing behind it responds', async () => {
      const fixture = await withTour(tourDouble());

      expect(cardOf(fixture)).not.toBeNull();
      expect(mainOf(fixture).hasAttribute('inert')).toBe(true);
    });

    it('keeps the app dimmed and inert between two stops, with no card', async () => {
      const fixture = await withTour(tourDouble(null));

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          'lib-tour-spotlight'
        )
      ).not.toBeNull();
      expect(cardOf(fixture)).toBeNull();
      expect(mainOf(fixture).hasAttribute('inert')).toBe(true);
    });

    it('draws no card while a sheet is open', async () => {
      const fixture = await withTour(tourDouble());

      await TestBed.inject(Router).navigateByUrl('/home/sheet/zones/new');
      fixture.detectChanges();

      expect(cardOf(fixture)).toBeNull();
      expect(mainOf(fixture).hasAttribute('inert')).toBe(false);
    });

    it('draws nothing and leaves the app alone when no run is going', async () => {
      const tour = tourDouble();
      tour.running.set(false);
      const fixture = await withTour(tour);

      expect(cardOf(fixture)).toBeNull();
      expect(mainOf(fixture).hasAttribute('inert')).toBe(false);
    });

    it('puts the card above the bar', async () => {
      const fixture = await withTour(tourDouble());
      const host = fixture.nativeElement as HTMLElement;
      const nav = host.querySelector('lib-app-nav') as Element;
      const spotlight = host.querySelector('lib-tour-spotlight') as Element;

      // After it in the DOM, and over it in the stacking order.
      expect(
        nav.compareDocumentPosition(spotlight) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();

      const styles = resolve(__dirname, '..');
      const semantic = readFileSync(
        resolve(styles, 'styles/_semantic.scss'),
        'utf8'
      );
      const layer = (name: string): number =>
        Number(new RegExp(`--app-${name}-z:\\s*(\\d+)`).exec(semantic)?.[1]);
      expect(layer('tour')).toBeGreaterThan(layer('nav'));
      expect(
        readFileSync(resolve(styles, 'tour/tour-spotlight.scss'), 'utf8')
      ).toContain('z-index: var(--app-tour-z)');
    });

    it('declares the bar as the first stop’s anchor', async () => {
      const fixture = await withTour(tourDouble());

      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('lib-app-nav')
          ?.getAttribute('libtouranchor')
      ).toBe('nav');
    });

    it('hands Next and Skip to the store', async () => {
      const tour = tourDouble();
      const fixture = await withTour(tour);
      const buttons = Array.from(
        cardOf(fixture)?.querySelectorAll('button') ?? []
      );

      buttons[1]?.dispatchEvent(new Event('click'));
      buttons[0]?.dispatchEvent(new Event('click'));

      expect(tour.next).toHaveBeenCalledTimes(1);
      expect(tour.skip).toHaveBeenCalledTimes(1);
    });
  });

  describe('the bottom bar', () => {
    it('is absent while the startup gate holds the outlet', async () => {
      const fixture = await createFixture();
      TestBed.inject(NavChrome).setUsable(true);
      fixture.detectChanges();

      expect(outletOf(fixture)).toBeNull();
      expect(navOf(fixture)).toBeNull();
    });

    it('is present once the gate releases it', async () => {
      const fixture = await createFixture();
      TestBed.inject(NavChrome).setUsable(true);
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();

      expect(outletOf(fixture)).not.toBeNull();
      expect(navOf(fixture)).not.toBeNull();
    });

    it('is absent on a screen that asks for no chrome', async () => {
      const fixture = await createFixture();
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();

      // `usable` is false until the app layer says otherwise, which is the whole of
      // the default: under-showing costs one navigation, over-showing hands an
      // anonymous visitor two tabs that answer with a sign in screen.
      expect(navOf(fixture)).toBeNull();
    });

    it('is absent behind the screen a refused build draws', async () => {
      const fixture = await createFixture();
      TestBed.inject(NavChrome).setUsable(true);
      TestBed.inject(BackendReadiness).reportTooOld();
      fixture.detectChanges();

      expect(navOf(fixture)).toBeNull();
    });

    it('carries the count the badge holds', async () => {
      const fixture = await createFixture();
      TestBed.inject(NavChrome).setUsable(true);
      TestBed.inject(BackendReadiness).reportReady();
      TestBed.inject(LiveBasketBadge).set(8);
      fixture.detectChanges();

      expect(navOf(fixture)?.querySelector('.badge')?.textContent?.trim()).toBe(
        '8'
      );
    });

    // Section 5, and the rule the whole app reads through one token: while the bar
    // belongs to the screen it carries the bottom inset and nothing inside the page
    // does. It is bound to `reserved` rather than `visible`, so a sheet takes the bar
    // away without reflowing the page underneath it.
    it('says so on the host, so every dock below loses its inset', async () => {
      const fixture = await createFixture();
      const host: HTMLElement = fixture.nativeElement;
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();

      expect(host.classList).not.toContain('nav-up');

      TestBed.inject(NavChrome).setUsable(true);
      fixture.detectChanges();

      expect(host.classList).toContain('nav-up');
    });

    // velista 0106: the app is a column one viewport tall that never scrolls. The page
    // slot scrolls and the bar is the item after it, so nothing a page draws can be
    // under the bar, and no page needs to know how tall the bar is.
    describe('as the last item of the frame (velista 0106)', () => {
      const SHEET_ROUTES: Routes = [
        {
          path: 'home',
          component: TestPage,
          children: [{ path: 'sheet/zones/new', component: TestPage }],
        },
      ];

      async function onHome(): Promise<ComponentFixture<AppLayout>> {
        const fixture = await createFixture({}, SHEET_ROUTES);
        TestBed.inject(NavChrome).setUsable(true);
        TestBed.inject(BackendReadiness).reportReady();
        await TestBed.inject(Router).navigateByUrl('/home');
        fixture.detectChanges();
        return fixture;
      }

      function roomOf(fixture: ComponentFixture<AppLayout>): Element | null {
        return (fixture.nativeElement as HTMLElement).querySelector(
          '.nav-room'
        );
      }

      it('comes after the page slot, which holds the outlet', async () => {
        const fixture = await onHome();
        const slot = (fixture.nativeElement as HTMLElement).querySelector(
          '.app-page'
        );

        expect(slot?.contains(outletOf(fixture))).toBe(true);
        expect(slot?.contains(navOf(fixture))).toBe(false);
        expect(navOf(fixture)?.previousElementSibling).toBe(slot);
      });

      it('keeps its room while a sheet has put it away, so the page does not reflow', async () => {
        const fixture = await onHome();
        expect(roomOf(fixture)).toBeNull();

        await TestBed.inject(Router).navigateByUrl('/home/sheet/zones/new');
        fixture.detectChanges();

        expect(navOf(fixture)).toBeNull();
        expect(roomOf(fixture)).not.toBeNull();
        expect(roomOf(fixture)?.getAttribute('aria-hidden')).toBe('true');

        await TestBed.inject(Router).navigateByUrl('/home');
        fixture.detectChanges();

        expect(navOf(fixture)).not.toBeNull();
        expect(roomOf(fixture)).toBeNull();
      });

      it('keeps no room on a screen that has no bar', async () => {
        const fixture = await createFixture();
        TestBed.inject(BackendReadiness).reportReady();
        fixture.detectChanges();

        expect(navOf(fixture)).toBeNull();
        expect(roomOf(fixture)).toBeNull();
      });

      // jsdom lays nothing out, so the half a spec can see is the stylesheets. Comments
      // are stripped first, because both files say what they used to do.
      function rules(file: string): string {
        return readFileSync(resolve(__dirname, file), 'utf8').replace(
          /\/\/.*$/gm,
          ''
        );
      }

      it('sizes the frame to the small viewport and pads nothing under the page', () => {
        const layout = rules('app-layout.scss');

        expect(layout).toMatch(/:host\s*\{[^}]*block-size:\s*100svh/);
        expect(layout).not.toContain('--app-page-foot');
        expect(layout).not.toMatch(/padding-bottom/);
      });

      it('draws the bar in the flow rather than fixed over the page', () => {
        expect(rules('app-nav.scss')).not.toMatch(/position:\s*fixed/);
      });
    });
  });

  /**
   * Losing the connection later is unchanged: the page below is already alive, so the
   * blocking screen is drawn **over** a live outlet rather than instead of it, and its
   * half typed fields are still there when the connection comes back (plan 0214).
   */
  it('covers a live outlet when the connection is lost after startup', async () => {
    const fixture = await createFixture();
    TestBed.inject(BackendReadiness).reportReady();
    fixture.detectChanges();

    loseConnection();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('lib-connection-lost')).not.toBeNull();
    expect(outletOf(fixture)).not.toBeNull();
  });

  // Velista `0159`, F7.9: the screen that says the network is gone cannot fetch its
  // own icon, so the icon must already be in the bundle. Jest has no chunks, so the
  // half about the bundle is read off the source: an eager `import()` is one webpack
  // puts in the chunk of the file that holds it, with no request of its own.
  it('draws the icon of the connection screen with no chunk to fetch', async () => {
    const icons = readFileSync(resolve(__dirname, '../icons/icons.ts'), 'utf8');
    const start = icons.indexOf('export class OfflineIcon');
    const offline = icons.slice(start, icons.indexOf('\n}', start));
    expect(offline).toContain(
      `import(/* webpackMode: "eager" */ './offline-icon.svg?raw')`
    );

    const fixture = await createFixture();
    TestBed.inject(BackendReadiness).reportReady();
    fixture.detectChanges();

    loseConnection();
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const icon = host.querySelector(
      'lib-connection-lost lib-offline-icon .icon'
    );
    expect(icon?.innerHTML).not.toBe('');
  });

  // The walk lab (recorder plan 0002) records in a supermarket with no signal and
  // needs no backend. The connection screen would cover its controls, and its reload
  // would end the recording.
  it('draws a page that works without the backend with no connection screen over it', async () => {
    const fixture = await createFixture({}, [
      {
        path: 'lab',
        component: TestPage,
        data: { [WORKS_WITHOUT_BACKEND]: true },
      },
    ]);
    await TestBed.inject(Router).navigate(['/lab']);
    TestBed.inject(BackendReadiness).reportUnreachable();
    loseConnection();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    expect(outletOf(fixture)).not.toBeNull();
    expect(host.querySelector('lib-connection-lost')).toBeNull();
    expect(host.querySelector('lib-startup-screen')).toBeNull();
  });

  // Velista `0133`: the strip of a support session.
  describe('the strip of a support session', () => {
    const view = {
      username: 'marta_r',
      until: new Date(Date.now() + 3_600_000),
    };

    function stateWith(session: typeof view | null) {
      return {
        active: session !== null,
        session: signal(session),
        end: jest.fn(),
      };
    }

    async function withSession(session: typeof view | null): Promise<{
      fixture: ComponentFixture<AppLayout>;
      state: ReturnType<typeof stateWith>;
    }> {
      const state = stateWith(session);
      const fixture = await createFixture(
        {},
        [],
        [{ provide: ImpersonationState, useValue: state }]
      );
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();
      return { fixture, state };
    }

    function stripOf(fixture: ComponentFixture<AppLayout>): Element | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        'lib-support-strip'
      );
    }

    it('is the first thing in the frame, above the main column, while a session holds', async () => {
      const { fixture } = await withSession(view);
      const host: HTMLElement = fixture.nativeElement;

      expect(host.firstElementChild).toBe(stripOf(fixture));
      expect(stripOf(fixture)?.nextElementSibling?.tagName).toBe('MAIN');
      expect(host.classList).toContain('support-up');
    });

    it('stays outside the column the tour makes inert', async () => {
      const { fixture } = await withSession(view);
      const main = (fixture.nativeElement as HTMLElement).querySelector('main');

      expect(main?.contains(stripOf(fixture))).toBe(false);
    });

    it('hands End to the session', async () => {
      const { fixture, state } = await withSession(view);

      stripOf(fixture)?.querySelector('button')?.click();
      expect(state.end).toHaveBeenCalledTimes(1);
    });

    it('is absent in an ordinary tab, and the frame is as it was', async () => {
      // The real state, over a tab with no marker.
      const fixture = await createFixture();
      TestBed.inject(BackendReadiness).reportReady();
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;

      expect(TestBed.inject(ImpersonationState).active).toBe(false);
      expect(stripOf(fixture)).toBeNull();
      expect(host.classList).not.toContain('support-up');
      expect(host.firstElementChild?.tagName).toBe('MAIN');
    });

    // jsdom lays nothing out, so the half a spec can see is the stylesheets.
    function rules(file: string): string {
      return readFileSync(resolve(__dirname, file), 'utf8').replace(
        /\/\/.*$/gm,
        ''
      );
    }

    it('makes the column below it shorter by the strip, and the frame no taller', () => {
      const layout = rules('app-layout.scss');
      const strip = rules('support-strip.scss');

      // The frame stays one small viewport, and the strip is an item of it with the
      // height the app root gives it, so the main column (flex: 1) is 100svh less it.
      expect(layout).toMatch(/:host\s*\{[^}]*block-size:\s*100svh/);
      expect(layout).toMatch(
        /:host\(\.support-up\)\s*\{[^}]*--app-support-strip-height:\s*calc\(\s*var\(--app-support-strip-row\)\s*\+\s*var\(--app-support-strip-safe-top\)\s*\)/
      );
      expect(layout).toMatch(/\.app-main\s*\{[^}]*flex:\s*1/);
      expect(strip).toMatch(/:host\s*\{[^}]*flex:\s*none/);
      expect(strip).toMatch(
        /:host\s*\{[^}]*block-size:\s*var\(--app-support-strip-height\)/
      );
      expect(strip).not.toMatch(/position:\s*fixed/);
    });

    it('takes the top inset for the screen while it is up', () => {
      expect(rules('app-layout.scss')).toMatch(
        /:host\(\.support-up\)\s*\{[^}]*--app-safe-top:\s*0px/
      );
    });

    it('sits over every cover', () => {
      const semantic = readFileSync(
        resolve(__dirname, '../styles/_semantic.scss'),
        'utf8'
      );
      const z = (name: string) =>
        Number(new RegExp(`--app-${name}:\\s*(\\d+)`).exec(semantic)?.[1]);
      const fixedZ = (file: string) =>
        Number(/z-index:\s*(\d+)/.exec(rules(file))?.[1]);

      const strip = z('support-strip-z');
      expect(strip).toBeGreaterThan(z('tour-z'));
      expect(strip).toBeGreaterThan(z('nav-z'));
      expect(strip).toBeGreaterThan(fixedZ('../entry/sheet-shell.scss'));
      expect(strip).toBeGreaterThan(fixedZ('../entry/account-lost-panel.scss'));
      expect(strip).toBeGreaterThan(fixedZ('../home/state-panels.scss'));
    });
  });

  /**
   * The terms prompt (velista `0173`, target 8). `TermsGate` decides when; these check
   * that the layout draws it in place of the page and nothing else beside it.
   */
  describe('the terms prompt', () => {
    async function withPrompt(
      required: boolean,
      routes: Routes = [{ path: 'home', component: TestPage }],
      extra: Provider[] = []
    ): Promise<ComponentFixture<AppLayout>> {
      const fixture = await createFixture({}, routes, extra);
      TestBed.inject(BackendReadiness).reportReady();
      await TestBed.inject(Router).navigate(['/home']);
      TestBed.inject(TermsGate).report(required, '2026-10-29', {
        canSignOut: true,
      });
      fixture.detectChanges();
      return fixture;
    }

    function promptOf(fixture: ComponentFixture<AppLayout>): Element | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        'lib-terms-prompt'
      );
    }

    it('stands in place of the page while the account must accept', async () => {
      const fixture = await withPrompt(true);

      expect(promptOf(fixture)).not.toBeNull();
      expect(outletOf(fixture)).toBeNull();
      expect(navOf(fixture)).toBeNull();
    });

    it('is absent when nothing is required', async () => {
      const fixture = await withPrompt(false);

      expect(promptOf(fixture)).toBeNull();
      expect(outletOf(fixture)).not.toBeNull();
    });

    it('stands down on a page somebody must read first', async () => {
      const fixture = await withPrompt(true, [
        { path: 'home', component: TestPage },
        {
          path: 'terms',
          component: TestPage,
          data: { [READ_BEFORE_TERMS]: true },
        },
      ]);

      await TestBed.inject(Router).navigate(['/terms']);
      fixture.detectChanges();

      expect(promptOf(fixture)).toBeNull();
      expect(outletOf(fixture)).not.toBeNull();
    });

    it('is never drawn in a support session', async () => {
      const fixture = await withPrompt(
        true,
        [{ path: 'home', component: TestPage }],
        [
          {
            provide: ImpersonationState,
            useValue: { active: true, session: signal(null), end: jest.fn() },
          },
        ]
      );

      expect(promptOf(fixture)).toBeNull();
    });

    it('hands the press to the gate, and the gate calls the acceptor once', async () => {
      const fixture = await withPrompt(true);
      const acceptor = jest.fn(() => new Promise<void>(() => undefined));
      TestBed.inject(TermsGate).handleAccept(acceptor);

      const button =
        promptOf(fixture)?.querySelector<HTMLButtonElement>('button.primary');
      button?.click();
      button?.click();

      expect(acceptor).toHaveBeenCalledTimes(1);
      expect(acceptor).toHaveBeenCalledWith('2026-10-29');
    });

    it('links the two documents to their pages', async () => {
      const fixture = await withPrompt(true);
      const prompt = fixture.debugElement.query(By.directive(TermsPrompt))
        .componentInstance as TermsPrompt;

      expect(prompt.termsUrl()).toBe('/en/terms');
      expect(prompt.privacyUrl()).toBe('/en/privacy');
    });
  });
});

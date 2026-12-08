import { provideHttpClient } from '@angular/common/http';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ActivationEnd,
  NavigationEnd,
  provideRouter,
  Router,
  type Routes,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import { provideService } from '@portfolio/shared/data-access';
import {
  ACCOUNT_SERVICE,
  AccountMemory,
  AccountNotice,
  AUTH_SERVICE,
  AuthMemory,
  fakeBasketListStore,
  fakeMemberNames,
  fakePresenceStore,
  fakeShoppingProfileStore,
  GoogleSignIn,
  MEMBERSHIP_SERVICE,
  MembershipMemory,
  OPERATOR_SETTINGS_SERVICE,
  OperatorSettingsMemory,
  ProfileStore,
  provideFakeBasketListStore,
  provideFakeMemberNames,
  provideFakePresenceStore,
  provideFakeShoppingProfileStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  SEED_INVITE_TOKENS,
  SEED_JOINABLE_ZONE,
  SessionStore,
  VELISTA_DATA_ACCESS_PROVIDERS,
  ZONE_SERVICE,
  ZoneMemory,
  ZoneStore,
} from '@portfolio/velista/data-access';
import { APP_STANDALONE_ORIGIN } from '@portfolio/velista/models';
import {
  APP_RUNTIME,
  EmbeddedBrowser,
  InstallStore,
  provideVelistaTesting,
} from '@portfolio/velista/platform';
import { ConfirmEmailNudge } from '@portfolio/velista/ui';
import { authenticatedGuard } from './auth-guards';
import { setupGuard } from './setup-guard';

/**
 * A new account from an invite link that asks first: register, the setup, then home
 * with "You asked to join" still on it.
 *
 * The defect this guards against: the join page sent the new account home before its
 * profile was read, so `setupGuard` let home through, the profile landed a moment
 * later, the guard's watch replaced home with the setup, and home's teardown spent the
 * notice. Register now waits for the profile, so the guard holds the answer when the
 * join page navigates, and home is first built after the setup.
 *
 * Driven through the router with the real pages (register, the link page, the setup,
 * home) and the real stores over the memory services. The routes mirror the slice of
 * `AppShellRoutes` the walk crosses, guards included.
 */

@Component({ template: '<p class="group">group</p>' })
class GroupStandIn {}

const ROUTES: Routes = [
  {
    path: 'en',
    children: [
      {
        path: 'join/:token',
        loadComponent: () =>
          import('@portfolio/velista/feature-entry').then(
            (m) => m.JoinLinkPage
          ),
      },
      {
        path: 'auth/register',
        loadComponent: () =>
          import('@portfolio/velista/feature-auth').then((m) => m.RegisterPage),
      },
      {
        path: 'home',
        canActivate: [authenticatedGuard, setupGuard],
        loadComponent: () =>
          import('@portfolio/velista/feature-home').then((m) => m.HomePage),
      },
      {
        path: 'setup',
        canActivate: [authenticatedGuard],
        loadComponent: () =>
          import('@portfolio/velista/feature-setup').then((m) => m.SetupLayout),
        children: [
          {
            path: '',
            pathMatch: 'full',
            loadComponent: () =>
              import('@portfolio/velista/feature-setup').then(
                (m) => m.WelcomePage
              ),
          },
        ],
      },
      {
        // The group page, which carries the same guards. Its contents are not the
        // point here, only where the setup ends.
        path: 'zones/:zoneId',
        canActivate: [authenticatedGuard, setupGuard],
        component: GroupStandIn,
      },
    ],
  },
];

async function arrive() {
  TestBed.resetTestingModule();

  TestBed.configureTestingModule({
    imports: [RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting(),
      provideHttpClient(),
      provideRouter(ROUTES),
      ...VELISTA_DATA_ACCESS_PROVIDERS,
      provideService(AUTH_SERVICE, AuthMemory),
      provideService(ZONE_SERVICE, ZoneMemory),
      provideService(ACCOUNT_SERVICE, AccountMemory),
      provideService(MEMBERSHIP_SERVICE, MembershipMemory),
      provideService(OPERATOR_SETTINGS_SERVICE, OperatorSettingsMemory),
      { provide: REALTIME_CLIENT, useExisting: RealtimeMemory },
      // Home's other cards, which this walk is not about.
      provideFakeBasketListStore(fakeBasketListStore()),
      provideFakePresenceStore(fakePresenceStore()),
      provideFakeMemberNames(fakeMemberNames()),
      provideFakeShoppingProfileStore(fakeShoppingProfileStore()),
      { provide: GoogleSignIn, useValue: { start: jest.fn() } },
      { provide: EmbeddedBrowser, useValue: { active: false } },
      {
        provide: InstallStore,
        useValue: {
          state: signal('manual'),
          guide: signal('android-menu'),
          canPrompt: signal(false),
          prompt: jest.fn(),
        },
      },
      { provide: APP_STANDALONE_ORIGIN, useValue: '' },
      { provide: APP_RUNTIME, useValue: 'web' },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
    ],
  });

  const harness = await RouterTestingHarness.create();
  return { harness, router: TestBed.inject(Router) };
}

/** Let the pages' own awaits and the lazy routes run out. */
async function settle(harness: RouterTestingHarness): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.detectChanges();
  }
}

function element(harness: RouterTestingHarness): HTMLElement {
  return harness.fixture.nativeElement as HTMLElement;
}

describe('a new account from a link that asks first', () => {
  it('registers, goes through the setup before home, and home keeps the notice', async () => {
    const { harness, router } = await arrive();
    const navigations: string[] = [];
    // How many times home was activated, which is when its page is built.
    let homesBuilt = 0;
    router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        navigations.push(event.urlAfterRedirects);
      }
      if (
        event instanceof ActivationEnd &&
        event.snapshot.routeConfig?.path === 'home'
      ) {
        homesBuilt += 1;
      }
    });

    // The link page, signed out. "Sign in with email" writes the join record and
    // carries the page as `returnUrl`; sign in then hands it to register.
    const token = SEED_INVITE_TOKENS.asksFirst;
    await harness.navigateByUrl(`/en/join/${token}`);
    await settle(harness);
    const join = harness.routeDebugElement?.componentInstance as {
      signInWithEmail(): void;
    };
    jest.spyOn(router, 'navigate').mockResolvedValue(true);
    join.signInWithEmail();

    await harness.navigateByUrl(
      `/en/auth/register?returnUrl=${encodeURIComponent(`/en/join/${token}`)}`
    );
    await settle(harness);
    const register = harness.routeDebugElement?.componentInstance as {
      submit(value: { email: string; password: string }): Promise<void>;
    };

    await register.submit({
      email: 'new@example.com',
      password: 'password123',
    });
    await settle(harness);

    // Back on the link page, which joined once and sent the account home; the guard
    // held the profile's answer and sent it to the setup instead.
    expect(router.url).toBe('/en/setup');
    expect(navigations).toEqual([
      `/en/join/${token}`,
      `/en/auth/register?returnUrl=${encodeURIComponent(`/en/join/${token}`)}`,
      `/en/join/${token}`,
      '/en/setup',
    ]);
    expect(homesBuilt).toBe(0);
    expect(TestBed.inject(ProfileStore).setupPending()).toBe(true);
    expect(TestBed.inject(ZoneStore).lastEntry()).toEqual({
      kind: 'joined',
      zoneId: SEED_JOINABLE_ZONE.id,
    });

    // "Not now" ends the setup on home.
    element(harness).querySelector<HTMLButtonElement>('.later')?.click();
    await settle(harness);

    expect(router.url).toBe('/en/home');
    expect(homesBuilt).toBe(1);
    expect(element(harness).querySelector('lib-asked-notice')).not.toBeNull();
    expect(TestBed.inject(AccountNotice).notice()?.kind).toBe('registered');
    // The confirm email card keeps its register wording, "We sent a link".
    const nudge = harness.fixture.debugElement.query(
      By.directive(ConfirmEmailNudge)
    );
    expect(nudge).not.toBeNull();
    expect((nudge.componentInstance as ConfirmEmailNudge).occasion()).toBe(
      'justRegistered'
    );
    expect(TestBed.inject(SessionStore).isGuest()).toBe(false);
    // The first walk of the file also pays for every lazy route it loads, which
    // took more than jest's five seconds on a busy CI runner (three runs of 2026-12-08).
  }, 30_000);

  it('from a link that lets people straight in, ends the setup on the group', async () => {
    const { harness, router } = await arrive();
    let homesBuilt = 0;
    router.events.subscribe((event) => {
      if (
        event instanceof ActivationEnd &&
        event.snapshot.routeConfig?.path === 'home'
      ) {
        homesBuilt += 1;
      }
    });

    const token = SEED_INVITE_TOKENS.joinable;
    await harness.navigateByUrl(`/en/join/${token}`);
    await settle(harness);
    jest.spyOn(router, 'navigate').mockResolvedValue(true);
    (
      harness.routeDebugElement?.componentInstance as {
        signInWithEmail(): void;
      }
    ).signInWithEmail();

    await harness.navigateByUrl(
      `/en/auth/register?returnUrl=${encodeURIComponent(`/en/join/${token}`)}`
    );
    await settle(harness);
    await (
      harness.routeDebugElement?.componentInstance as {
        submit(value: { email: string; password: string }): Promise<void>;
      }
    ).submit({ email: 'straight@example.com', password: 'password123' });
    await settle(harness);

    // The link page joined and asked for the group, and the guard put the setup in
    // its place, carrying the group as the page to come back to.
    const group = `/en/zones/${SEED_JOINABLE_ZONE.id}`;
    expect(router.url).toBe(`/en/setup?returnUrl=${encodeURIComponent(group)}`);

    element(harness).querySelector<HTMLButtonElement>('.later')?.click();
    await settle(harness);

    expect(router.url).toBe(group);
    expect(element(harness).querySelector('.group')).not.toBeNull();
    expect(homesBuilt).toBe(0);
  });
});

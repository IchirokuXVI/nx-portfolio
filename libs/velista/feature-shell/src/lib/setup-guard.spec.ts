import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideRouter,
  Router,
  type ActivatedRouteSnapshot,
  type RouterStateSnapshot,
  type Routes,
  type UrlTree,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  fakeProfileStore,
  profileFor,
  provideFakeProfileStore,
  provideFakeSessionStore,
  type FakeIdentity,
  type FakeProfileStore,
} from '@portfolio/velista/data-access';
import type { AppState } from '@portfolio/velista/models';
import { setupGuard, SetupPromptMemory } from './setup-guard';

/**
 * Velista `0098`, section 3: who is walked into the setup, and when.
 *
 * Asserted on where the guard sends the visitor, as `auth-guards.spec.ts` does, plus
 * the one case a return value cannot show: the profile that lands after the guard
 * already let the page through.
 */

@Component({ template: '' })
class Blank {}

const FRESH: AppState = { setupCompletedAt: null, tourSeenAt: null };
const DONE: AppState = {
  setupCompletedAt: '2026-09-01T10:00:00.000Z',
  tourSeenAt: null,
};

interface Harness {
  readonly profile: FakeProfileStore;
  readonly router: Router;
  /** Run the guard for one page, the way the router does. */
  run(frontDoor: string, page: string): string | true;
}

function setUp(
  identity: FakeIdentity,
  appState: AppState | null,
  userId = 'u1'
): Harness {
  TestBed.resetTestingModule();

  const profile = fakeProfileStore({
    profile: appState === null ? null : profileFor({ userId, appState }),
  });

  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', component: Blank }]),
      provideFakeSessionStore(identity, { userId }),
      provideFakeProfileStore(profile),
    ],
  });

  const router = TestBed.inject(Router);

  return {
    profile,
    router,
    run(frontDoor, page) {
      const url = `${frontDoor}/${page}`;
      const result = TestBed.runInInjectionContext(() =>
        setupGuard(snapshotOf(frontDoor, page), {
          url,
        } as RouterStateSnapshot)
      );

      return result === true ? true : router.serializeUrl(result as UrlTree);
    },
  };
}

/** The snapshot a guard is handed: the page last, the mount and locale above it. */
function snapshotOf(frontDoor: string, page: string): ActivatedRouteSnapshot {
  const segments = (path: string) => path.split('/').filter(Boolean);
  const above = { url: segments(frontDoor) };
  const self = { url: segments(page) };

  return { ...self, pathFromRoot: [above, self] } as ActivatedRouteSnapshot;
}

describe('setupGuard', () => {
  it('never sends somebody who is not signed in', () => {
    const { run } = setUp('anonymous', FRESH);

    expect(run('/velista/en', 'home')).toBe(true);
  });

  it('never sends a guest, who is not shopping for themselves', () => {
    const { run } = setUp('TEMPORARY', FRESH);

    expect(run('/velista/en', 'home')).toBe(true);
  });

  it('never sends an account that has been set up', () => {
    const { run } = setUp('REGISTERED', DONE);

    expect(run('/velista/en', 'home')).toBe(true);
  });

  it('sends a fresh account to the welcome, keeping the mount and the locale', () => {
    const { run } = setUp('REGISTERED', FRESH);

    expect(run('/velista/es', 'home')).toBe('/velista/es/setup');
  });

  it('builds the same URL in the standalone build, where the mount is empty', () => {
    const { run } = setUp('REGISTERED', FRESH);

    expect(run('/en', 'home')).toBe('/en/setup');
  });

  it('carries any page but home as the page to come back to', () => {
    // A new account a link let straight into a group ends the setup on that group.
    const { run } = setUp('REGISTERED', FRESH);

    expect(run('/en', 'zones/z1/lists/l1')).toBe(
      `/en/setup?returnUrl=${encodeURIComponent('/en/zones/z1/lists/l1')}`
    );
  });

  it('carries home too when it has more than its own address, a sheet say', () => {
    const { run } = setUp('REGISTERED', FRESH);

    expect(run('/en', 'home/sheet/join')).toBe(
      `/en/setup?returnUrl=${encodeURIComponent('/en/home/sheet/join')}`
    );
  });

  it('asks only once per document', () => {
    // Somebody who pressed Home instead of answering is not sent back.
    const { run } = setUp('REGISTERED', FRESH);

    expect(run('/velista/en', 'home')).toBe('/velista/en/setup');
    expect(run('/velista/en', 'home')).toBe(true);
    expect(run('/velista/en', 'account')).toBe(true);
  });

  it('stops asking the moment the setup is marked over', () => {
    const { run, profile } = setUp('REGISTERED', FRESH);

    profile.completeSetup();

    expect(run('/velista/en', 'home')).toBe(true);
  });

  it('asks a second account in the same document on its own account', () => {
    // The account that signed out of this tab was asked; the one signing in was not.
    const { run } = setUp('REGISTERED', FRESH, 'u2');
    TestBed.inject(SetupPromptMemory).markAsked('u1');

    expect(run('/velista/en', 'home')).toBe('/velista/en/setup');
  });

  describe('before the profile has answered', () => {
    it('lets the page through rather than waiting on a request', () => {
      const { run } = setUp('REGISTERED', null);

      expect(run('/velista/en', 'home')).toBe(true);
    });

    it('moves the person to the setup when the profile lands, if they are still there', async () => {
      const { run, router, profile } = setUp('REGISTERED', null);
      await router.navigateByUrl('/velista/en/home');
      const navigate = jest.spyOn(router, 'navigateByUrl');

      expect(run('/velista/en', 'home')).toBe(true);
      profile.setProfile(profileFor({ appState: FRESH }));
      TestBed.tick();

      expect(navigate).toHaveBeenCalledTimes(1);
      const [target, extras] = navigate.mock.calls[0] ?? [];
      expect(router.serializeUrl(target as UrlTree)).toBe('/velista/en/setup');
      expect(extras).toEqual({ replaceUrl: true });
    });

    it('does nothing when the person has already moved on', async () => {
      const { run, router, profile } = setUp('REGISTERED', null);
      await router.navigateByUrl('/velista/en/home');
      expect(run('/velista/en', 'home')).toBe(true);

      await router.navigateByUrl('/velista/en/account');
      const navigate = jest.spyOn(router, 'navigateByUrl');
      profile.setProfile(profileFor({ appState: FRESH }));
      TestBed.tick();

      expect(navigate).not.toHaveBeenCalled();
      // Not asked yet, so the next page it guards still offers it, once.
      expect(run('/velista/en', 'account')).toBe(
        `/velista/en/setup?returnUrl=${encodeURIComponent('/velista/en/account')}`
      );
    });

    it('does nothing when the profile says the setup was done', async () => {
      const { run, router, profile } = setUp('REGISTERED', null);
      await router.navigateByUrl('/velista/en/home');
      expect(run('/velista/en', 'home')).toBe(true);

      const navigate = jest.spyOn(router, 'navigateByUrl');
      profile.setProfile(profileFor({ appState: DONE }));
      TestBed.tick();

      expect(navigate).not.toHaveBeenCalled();
    });
  });
});

/**
 * With the answer already held, which is what every sign in now arranges before it
 * navigates: the router never builds home under the setup.
 */
describe('setupGuard, with the profile already held', () => {
  let homesBuilt = 0;

  @Component({ template: '<p class="home">home</p>' })
  class Home {
    constructor() {
      homesBuilt += 1;
    }
  }

  @Component({ template: '<p class="welcome">welcome</p>' })
  class Welcome {}

  const ROUTES: Routes = [
    {
      path: 'en',
      children: [
        { path: 'home', canActivate: [setupGuard], component: Home },
        { path: 'setup', component: Welcome },
      ],
    },
  ];

  async function arrive(appState: AppState) {
    TestBed.resetTestingModule();
    homesBuilt = 0;
    TestBed.configureTestingModule({
      providers: [
        provideRouter(ROUTES),
        provideFakeSessionStore('REGISTERED', { userId: 'u1' }),
        provideFakeProfileStore(
          fakeProfileStore({ profile: profileFor({ userId: 'u1', appState }) })
        ),
      ],
    });
    return RouterTestingHarness.create();
  }

  it('sends a new account asking for home to the setup, and home is never built', async () => {
    const harness = await arrive(FRESH);

    await harness.navigateByUrl('/en/home');

    expect(TestBed.inject(Router).url).toBe('/en/setup');
    expect(homesBuilt).toBe(0);
    expect(
      (harness.routeNativeElement as HTMLElement).querySelector('.welcome')
    ).not.toBeNull();
  });

  it('lets an account that was set up straight into home', async () => {
    const harness = await arrive(DONE);

    await harness.navigateByUrl('/en/home');

    expect(TestBed.inject(Router).url).toBe('/en/home');
    expect(homesBuilt).toBe(1);
  });
});

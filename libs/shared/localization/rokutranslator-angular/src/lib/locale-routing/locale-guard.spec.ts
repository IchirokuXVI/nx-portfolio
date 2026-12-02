import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  NavigationEnd,
  provideRouter,
  Route,
  Router,
} from '@angular/router';
import { filter, firstValueFrom } from 'rxjs';
import { provideRokuTranslator } from '../provide-rokutranslator';
import { RokuLocaleStore } from '../roku-locale-store';
import { ROKU_TRANSLATOR } from '../roku-translator-token';
import { writeAppLocale } from './app-locale-storage';
import { localeGuard, rerunOnLocaleSegmentChange } from './locale-guard';

@Component({ selector: 'lib-page', template: 'page' })
class Page {}

@Component({ selector: 'lib-missing', template: 'not found' })
class NotFound {}

/**
 * velista's shape: mounted at `/velista`, locale below the mount, and the app's own
 * wildcard underneath so the 404 rows can be asserted for real rather than reasoned
 * about.
 */
function routes(mountPath: string, path: string): Route[] {
  return [
    {
      path,
      canActivate: [localeGuard],
      data: {
        appKey: 'velista',
        supportedLocales: ['en', 'es'],
        defaultLocale: 'en',
        mountPath,
      },
      children: [
        { path: ':locale/home', component: Page },
        { path: ':locale', component: Page },
        { path: ':locale/**', component: NotFound },
      ],
    },
  ];
}

/** The real wiring of a locale owning app: the guard re-runs on a locale segment change. */
function configureRerunning(guard: typeof localeGuard) {
  TestBed.configureTestingModule({
    providers: [
      provideLocationMocks(),
      provideRouter([
        {
          ...routes('/velista', 'velista')[0],
          canActivate: [guard],
          runGuardsAndResolvers: rerunOnLocaleSegmentChange,
        },
      ]),
      provideRokuTranslator({
        locales: ['en', 'es'],
        defaultNamespace: 'ns-guard',
        loader: () => Promise.resolve({ greeting: 'hi' }),
      }),
    ],
  });

  return {
    router: TestBed.inject(Router),
    translator: TestBed.inject(ROKU_TRANSLATOR),
  };
}

async function navigate(url: string, mountPath = '/velista') {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes(mountPath, mountPath.replace(/^\//, ''))),
      provideRokuTranslator({
        locales: ['en', 'es'],
        defaultNamespace: 'ns-guard',
        loader: () => Promise.resolve({ greeting: 'hi' }),
      }),
    ],
  });

  const router = TestBed.inject(Router);
  await router.navigateByUrl(url);

  return { router, translator: TestBed.inject(ROKU_TRANSLATOR) };
}

describe('localeGuard', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    writeAppLocale('velista', 'es');
  });

  it('leaves a supported canonical locale alone and adopts it', async () => {
    const { router, translator } = await navigate('/velista/en/home');

    expect(router.url).toBe('/velista/en/home');
    expect(translator.getLocale()).toBe('en');
  });

  it('rewrites a supported non canonical locale', async () => {
    const { router, translator } = await navigate('/velista/en-US');

    expect(router.url).toBe('/velista/en');
    expect(translator.getLocale()).toBe('en');
  });

  it('replaces an unsupported locale shaped segment', async () => {
    const { router, translator } = await navigate('/velista/de/home');

    expect(router.url).toBe('/velista/es/home');
    expect(translator.getLocale()).toBe('es');
  });

  it('inserts the resolved locale in front of a path segment', async () => {
    const { router } = await navigate('/velista/home');

    expect(router.url).toBe('/velista/es/home');
  });

  /**
   * The invariant, end to end: nothing below the mount renders before the locale is
   * settled, so the app's own 404 is drawn in a language the visitor can read.
   */
  it('settles a locale before an unroutable path reaches the app 404', async () => {
    const { router, translator } = await navigate('/velista/qwfp');

    expect(router.url).toBe('/velista/es/qwfp');
    expect(translator.getLocale()).toBe('es');
  });

  it('preserves the query string and fragment while correcting', async () => {
    const { router } = await navigate('/velista/home?tab=lists#top');

    expect(router.url).toBe('/velista/es/home?tab=lists#top');
  });

  /**
   * Plan 0006, the landing defect: a history move between two locale URLs changes
   * only the `:locale` child's param, so the guard on the parent never ran. It has to
   * run on such a move, and since the language is kept once settled, what it does
   * there is correct the URL.
   */
  it('re-runs on a move that changes only the locale segment', async () => {
    const guard = jest.fn(localeGuard);
    const { router, translator } = configureRerunning(guard);

    await router.navigateByUrl('/velista/en/home');
    await router.navigateByUrl('/velista/es/home');
    expect(guard).toHaveBeenCalledTimes(2);

    // A change below the locale segment does not re-run it.
    await router.navigateByUrl('/velista/en');
    expect(guard).toHaveBeenCalledTimes(2);
    expect(translator.getLocale()).toBe('en');
  });

  describe('once the app has settled a language', () => {
    it('keeps it against a URL that names another, and corrects the URL', async () => {
      const { router, translator } = configureRerunning(localeGuard);

      await router.navigateByUrl('/velista/en/home');
      await router.navigateByUrl('/velista/es/home');

      expect(router.url).toBe('/velista/en/home');
      expect(translator.getLocale()).toBe('en');
    });

    it('lets an adopted switch through', async () => {
      const { router, translator } = configureRerunning(localeGuard);

      await router.navigateByUrl('/velista/en/home');
      await TestBed.inject(RokuLocaleStore).adoptLocale('velista', 'es');
      await router.navigateByUrl('/velista/es/home');

      expect(router.url).toBe('/velista/es/home');
      expect(translator.getLocale()).toBe('es');
    });

    /**
     * The defect this exists for: switch the language, press back, and the entry the
     * browser restores still names the old locale. The language must not follow it.
     */
    it('keeps the new language when back restores an entry in the old one', async () => {
      const { router, translator } = configureRerunning(localeGuard);
      const location = TestBed.inject(Location);

      // A bootstrapped app does this in its initial navigation, which a spec has not.
      router.setUpLocationChangeListener();

      await router.navigateByUrl('/velista/en');
      await router.navigateByUrl('/velista/en/home');
      await TestBed.inject(RokuLocaleStore).switchAppLocale(
        'velista',
        'es',
        '/velista'
      );
      expect(router.url).toBe('/velista/es/home');

      const settled = firstValueFrom(
        router.events.pipe(filter((event) => event instanceof NavigationEnd))
      );
      location.back();
      await settled;

      expect(translator.getLocale()).toBe('es');
      expect(router.url).toBe('/velista/es/home');
      expect(location.path()).toBe('/velista/es/home');
    });
  });

  it('persists a locale taken from the URL, so it survives the next visit', async () => {
    // Arrives at English while the app remembers Spanish: the link wins, and the
    // preference is rewritten rather than merely honoured for this navigation.
    await navigate('/velista/en/home');

    TestBed.resetTestingModule();
    const { router } = await navigate('/velista/home');

    expect(router.url).toBe('/velista/en/home');
  });
});

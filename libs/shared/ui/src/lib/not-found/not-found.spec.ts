import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  composeTranslationLoader,
  provideRokuTranslator,
  ROKU_TRANSLATOR,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import { firstValueFrom } from 'rxjs';
import { SHARED_UI_TRANSLATIONS } from '../translations';
import { NotFoundComponent } from './not-found';

/**
 * Rendered under a translator the way an app installs one: the app's own namespace
 * is the default and `shared/ui` is composed beside it. The component must read that
 * translator and its locale, not one of its own.
 */
async function render() {
  TestBed.configureTestingModule({
    imports: [NotFoundComponent],
    providers: [
      provideRouter([]),
      ...provideRokuTranslator({
        locales: ['en', 'es'],
        defaultNamespace: 'host-app',
        namespaces: [SHARED_UI_TRANSLATIONS.namespace],
        loader: composeTranslationLoader([
          {
            namespace: 'host-app',
            locales: ['en', 'es'],
            loader: async () => ({}),
          },
          SHARED_UI_TRANSLATIONS,
        ]),
      }),
    ],
  });
  await firstValueFrom(TestBed.inject(RokuTranslatorService).loaded$);
  const fixture = TestBed.createComponent(NotFoundComponent);
  // This library is still zone based, so nothing renders until asked.
  fixture.autoDetectChanges();
  await fixture.whenStable();
  return fixture;
}

const heading = (fixture: { nativeElement: HTMLElement }) =>
  fixture.nativeElement.querySelector('h1')?.textContent?.trim();

describe('NotFoundComponent', () => {
  it('reads the host app translator in English', async () => {
    const fixture = await render();
    await TestBed.inject(ROKU_TRANSLATOR).changeLocale('en');
    await fixture.whenStable();

    expect(heading(fixture)).toBe('404 - Page Not Found');
  });

  it("follows the host app's locale when it changes", async () => {
    const fixture = await render();
    await TestBed.inject(ROKU_TRANSLATOR).changeLocale('en');
    await fixture.whenStable();

    await TestBed.inject(ROKU_TRANSLATOR).changeLocale('es');
    await fixture.whenStable();

    expect(heading(fixture)).toBe('404 - Página no encontrada');
  });
});

describe('SHARED_UI_TRANSLATIONS', () => {
  it.each(SHARED_UI_TRANSLATIONS.locales)(
    'ships the 404 string for %s',
    async (locale) => {
      const strings = (await SHARED_UI_TRANSLATIONS.loader(locale)) as Record<
        string,
        string
      >;
      expect(strings['page_not_found']).toEqual(expect.any(String));
    }
  );
});

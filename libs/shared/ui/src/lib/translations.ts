import type { TranslationSource } from '@portfolio/localization/rokutranslator-angular';

/**
 * The locales this library ships strings for. Every portfolio app that renders
 * `lib-not-found` must find each of its own locales here: the app's translator loads
 * every namespace for every locale it declares, so a missing file is a failed load.
 */
export const SHARED_UI_AVAILABLE_LOCALES: string[] = ['en', 'es', 'fr'];

/**
 * This library's contribution to the translations of the app that shows its
 * components (today the 404 page).
 *
 * A descriptor, not a provider list. A shared component that called
 * `provideRokuTranslator` itself got a translator of its own, whose locale nothing
 * ever set from the URL, so the 404 page stayed English under `/es/...`. The app
 * composes this source in its `translation-providers.ts` instead, and the component
 * reads the app's one translator.
 *
 * The namespace is `shared/ui`, the Nx project name. Keys are read with an explicit
 * namespace (`'key' | rokuT: 'shared/ui'`), because the app's default namespace is
 * its own.
 */
export const SHARED_UI_TRANSLATIONS: TranslationSource = {
  namespace: 'shared/ui',
  locales: SHARED_UI_AVAILABLE_LOCALES,
  loader: (locale) => import(`../../assets/i18n/${locale}.json`),
};

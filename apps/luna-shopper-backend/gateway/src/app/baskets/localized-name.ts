import {
  CONTENT_LOCALES,
  type LocalizedText,
} from '@portfolio/luna-shopper/contracts';
import {
  getRequestContext,
  toSupportedLocale,
} from '@portfolio/luna-shopper/platform';

/**
 * A catalog text in the reader's language, else in another one the catalog
 * holds, else null.
 */
export function localizedName(text: LocalizedText): string | null {
  const locale = toSupportedLocale(getRequestContext()?.locale);
  const names = text as Partial<Record<string, string>>;
  const order = [
    ...(locale ? [locale] : []),
    ...CONTENT_LOCALES,
    ...Object.keys(names),
  ];
  for (const key of order) {
    const name = names[key]?.trim();
    if (name) {
      return name;
    }
  }
  return null;
}

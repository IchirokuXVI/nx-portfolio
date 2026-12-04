import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import { SHARED_UI_TRANSLATIONS } from '../translations';

/**
 * The 404 page of a portfolio app, in the language of the app that shows it.
 *
 * It provides no translator. The hosting app must compose `SHARED_UI_TRANSLATIONS`
 * in its `translation-providers.ts`; the route's `translationsReady` resolver has
 * then loaded the strings before this renders.
 */
@Component({
  selector: 'lib-not-found',
  imports: [RokuTranslatorPipe],
  templateUrl: './not-found.html',
  styleUrl: './not-found.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotFoundComponent {
  protected readonly namespace = SHARED_UI_TRANSLATIONS.namespace;
}

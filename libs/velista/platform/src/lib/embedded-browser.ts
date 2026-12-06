import { inject, Injectable } from '@angular/core';
import { APP_RUNTIME } from './app-runtime';
import { BrowserFacade } from './browser-facade';

/**
 * The names the browsers some chat and social apps embed put in their user agent.
 *
 * Google refuses to sign anybody in inside these (velista `0216`, target 4), and an
 * invite link is opened from a chat app more than from anywhere else. Only names the
 * apps write themselves: a generic WebView mark would also match velista's own native
 * shell, which signs in with Android's account picker and has no such problem.
 */
const EMBEDDED_BROWSER_MARKS: readonly RegExp[] = [
  /Instagram/i,
  // Facebook and Messenger: the app's name and version tags.
  /\bFBAN\/|\bFBAV\/|\bFB_IAB\/|\bFBIOS\b/,
  /\bLine\//,
  // WeChat.
  /MicroMessenger/i,
  // TikTok.
  /musical_ly|BytedanceWebview|\bTikTok\b/i,
  /Snapchat/i,
  /LinkedInApp/i,
  /Pinterest/i,
  /KAKAOTALK/i,
];

/** Whether a user agent names one of the embedding apps. Pure, for the specs. */
export function isEmbeddedBrowserAgent(userAgent: string): boolean {
  return EMBEDDED_BROWSER_MARKS.some((mark) => mark.test(userAgent));
}

/**
 * Whether this document runs inside the browser a chat or social app embeds, where
 * Google refuses to sign in (velista `0216`).
 *
 * **Never true in velista's own native shell** (velista `0166`): that is a WebView
 * too, and its Google button opens Android's picker, which works.
 */
@Injectable({ providedIn: 'root' })
export class EmbeddedBrowser {
  private readonly _runtime = inject(APP_RUNTIME);
  private readonly _browser = inject(BrowserFacade);

  readonly active: boolean =
    this._runtime !== 'native' &&
    isEmbeddedBrowserAgent(this._browser.window?.navigator?.userAgent ?? '');
}

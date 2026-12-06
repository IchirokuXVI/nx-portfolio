import { APP_KEY } from '@portfolio/velista/models';

/**
 * Every key this app writes to browser storage, in one place.
 *
 * All of them are namespaced with `APP_KEY`, and that is load bearing rather than
 * tidiness: while the app runs as a remote it shares an origin with the whole
 * portfolio, so an unnamespaced key collides with the shell and with every other
 * remote (plan 0004, section 5.3).
 *
 * The names describe the **role** of what is stored, never the product, so a rename
 * stays a data edit (rule N1, plan 0001).
 *
 * The shape is `{role}:{appKey}`, following the convention `RokuTranslator` already
 * set with `roku-locale:{appKey}`
 * (`libs/shared/localization/rokutranslator-angular/src/lib/locale-routing/app-locale-storage.ts:1`).
 * Plan 0002 landed its theme key the other way round, as `{appKey}:theme`; merging the
 * two plans is where that showed up, and one convention per app is worth more than
 * either ordering, so the theme key moved here. Nothing had shipped, so no stored
 * preference was orphaned.
 */
export const StorageKeys = {
  /** The persisted token pair. See plan 0004 section 5.3 for why it is here at all. */
  session: `session:${APP_KEY}`,
  /** The user's explicit theme choice, overriding the system preference (plan 0002). */
  theme: `theme:${APP_KEY}`,
  /** The last list the user opened, so the home page can offer to resume it (plan 0003). */
  lastList: `last-list:${APP_KEY}`,
  /**
   * That `appinstalled` fired on this origin (plan 0033, section 2.4).
   *
   * The event fires once, in the tab that installed, and the installed window is a
   * separate document that never sees it, so without this the belief would last until
   * the next reload. There is no matching uninstall event anywhere, which is why every
   * screen that renders it has to stay useful when it is wrong (rule I4).
   */
  installed: `installed:${APP_KEY}`,
  /**
   * How the shopper likes the basket drawn: its order, its grouping and the shop
   * its prices come from (plan 0076).
   *
   * **One record for the device, not one per basket.** The preference is the
   * shopper's rather than this trip's, and somebody with two baskets in a week does
   * not want to set it twice. What the record may hold is deliberately short: the
   * search and the list filter **hide** lines, and a basket that opens with half of
   * its lines missing because of a choice made last week is a basket somebody thinks
   * is broken.
   *
   * Each property carries its own expiry date, because they are not all worth the
   * same lifetime: "prices from Mercadona" is true for the trip and not for the
   * month. See `BASKET_VIEW_LIFETIME_MS` in `data-access` for the numbers.
   */
  basketView: `basket-view:${APP_KEY}`,
  /**
   * How the shopper likes a zone list drawn: its order (velista `0082`, section 8).
   *
   * One record for the device, following `basketView`. The category view has a
   * lifetime of one visit and is never written, and the search is never stored. See
   * `LIST_VIEW_LIFETIME_MS` in `data-access`.
   */
  listView: `list-view:${APP_KEY}`,
  /**
   * The shop the last "I bought this" on a zone list named (velista `0114`), so
   * the next one starts on it.
   *
   * One record for the device, like `basketView`, and with the basket shop's
   * lifetime for the basket shop's reason: a shop is true for the trip and not for
   * the month. It holds the shop as the picker named it, so the step can print it
   * without asking anybody, and clearing the choice deletes it.
   */
  boughtShop: `bought-shop:${APP_KEY}`,
  /**
   * That this device answered "Don't ask again" to the shop question at the first
   * buy of a trip (velista `0141`).
   *
   * One flag for the device and every shopping list on it, with no expiry: the
   * answer is about the person, not about a trip. Nothing turns it back on except
   * clearing the app's data, and the filter still chooses a shop.
   */
  shopAskOff: `shop-ask-off:${APP_KEY}`,
  /**
   * The last shop map opened, with the basket lines it was opened with (velista
   * `0121`, target 6), so the map opens in a shop with poor signal.
   *
   * One record for the device, and with the basket shop's lifetime for the basket
   * shop's reason: the map is wanted for the trip. It holds the body exactly as the
   * wire sent it, read back through the same mapper as a response, and the lines of
   * the basket it counted, the live basket keyed by the account.
   */
  shopMap: `shop-map:${APP_KEY}`,
  /**
   * The settings for every walk this device records (velista `0122`, target 6):
   * today one, "Walking across a shelf makes it a path".
   *
   * One record for the device, like `basketView`, and with no expiry: it is how
   * somebody likes to map, not a fact about one trip. Not on the server, which the
   * plan leaves for later.
   */
  mappingSettings: `mapping-settings:${APP_KEY}`,
  /**
   * The compass baseline of each walk this device recorded (velista `0126`,
   * target 7): the circular median of compass minus camera heading over the first
   * minute of good tracking, in degrees, by walk id. A manual resume turns the new
   * camera session by the difference between its own offset and this. Not on the
   * server, which has no field for it; a walk resumed on another phone lines up by
   * the direction the phone points at the chosen mark instead.
   */
  walkBaselines: `walk-baselines:${APP_KEY}`,
  /**
   * That this tab replays the scripted walk instead of the camera (velista `0126`,
   * dev builds only), and how fast. In `sessionStorage`, so it dies with the tab.
   */
  fakeWalk: `fake-walk:${APP_KEY}`,
  /**
   * That this document already spent its one reload on a build the server refuses
   * (plan 0072 D4).
   *
   * The only key here that lives in `sessionStorage`, and it has to: it must survive
   * the reload it records and die with the tab. A deployment whose floor sits above
   * its own newest build, or a cache serving the old bundle back, produces a real
   * `VERSION_READY`, a reload and another refusal, and without this the pair repeats
   * for as long as the tab is open.
   */
  updateAttempt: `update-attempt:${APP_KEY}`,
  /**
   * The URL this tab last reloaded for because no route matched it and a newer
   * version was ready (plan 0150).
   *
   * In `sessionStorage` for the reason `updateAttempt` is: it must survive the reload
   * it records and die with the tab. It is kept apart from `updateAttempt`, because a
   * spent attempt there means the server refuses this build, and a 404 does not.
   */
  notFoundUpdate: `not-found-update:${APP_KEY}`,
  /**
   * The writes this tab lost to the network, so the page they were made on can say so
   * after the reconnect reloads it (velista `0159`).
   *
   * In `sessionStorage` for the reason `updateAttempt` is: it must survive the reload
   * and die with the tab. It holds the last few entries and is cleared as it is read.
   */
  droppedWrites: `dropped-writes:${APP_KEY}`,
  /**
   * That this tab holds a support session: an operator opened the app as a user
   * (velista `0133`, backend `0194`).
   *
   * In `sessionStorage`, and that is the whole design. The marker scopes the session
   * to one tab: while it is there, `BrowserFacade` keeps every other key of this
   * object in `sessionStorage` too, so the account of the operator in
   * `localStorage` is neither read nor written. `ImpersonationState` reads it one
   * time as the document starts. The handoff page writes it and the end of the
   * session removes it, and each one then leaves the document behind.
   */
  supportSession: `support-session:${APP_KEY}`,
  /**
   * The verifier of the Google sign in this tab started (velista `0171`, backend
   * `0230`).
   *
   * In `sessionStorage`, and that is the design: the verifier belongs to this tab and
   * this flow, so a second tab cannot finish a flow the first one started, and nothing
   * in `localStorage` ever holds it. `GoogleSignIn.start()` writes it before the state
   * is minted, and the callback page removes it before it posts the exchange.
   */
  googleVerifier: `google-verifier:${APP_KEY}`,
  /**
   * That a sign out on this device switched the automatic Google sign in off
   * (velista `0177`, D4).
   *
   * In `localStorage`, because it has to outlive the app being closed: without it, a
   * person who signs out is signed in again on the next open, which reads as a sign out
   * that did nothing. Written only where a native Google picker exists. A Google sign
   * in somebody pressed removes it, and clearing the app's data removes it with
   * everything else, which is the case the automatic sign in is for.
   */
  googleAutoSignInOff: `google-auto-sign-in-off:${APP_KEY}`,
  /**
   * The OTA bundles that never confirmed their boot on this device, as a JSON array
   * of manifest `bundle` ids (velista `0180`, D7).
   *
   * In `localStorage`, because the record must outlive the rollback that wrote it and
   * every later cold start: a recorded id is never downloaded again. It clears when
   * the manifest names another bundle, which is the next release.
   */
  failedBundles: `failed-bundles:${APP_KEY}`,
  /**
   * The Google Play version code this device was last asked to update to with a
   * flexible in-app update (velista `0180`, D9 and Q6).
   *
   * In `localStorage`, so a person who declined is not asked again for that code, on
   * any later start. A higher code asks once more.
   */
  flexibleUpdateAsked: `flexible-update-asked:${APP_KEY}`,
  /**
   * How this device draws the rows of a zone list (velista `0202`): the default view
   * or the compact view, as `{ version: 2, layout }`.
   *
   * One record for the device, like `mappingSettings`, and with no expiry: it is about
   * this screen and this person's eyes, not a fact about one trip. Not on the server.
   */
  listRows: `list-rows:${APP_KEY}`,
  /**
   * The invite link a person pressed Google or "Sign in with email" on, and when
   * (velista `0216`), as `{ token, at }`.
   *
   * In `sessionStorage`, so it dies with the tab. It is the only thing that lets the
   * page join on load: a session plus a record that names the page's token and is
   * less than 30 minutes old. The page removes it before it joins, so it joins once.
   */
  joinIntent: `join-intent:${APP_KEY}`,
} as const;

export type StorageKey = (typeof StorageKeys)[keyof typeof StorageKeys];

/**
 * Where one shared basket's participant credential is kept (plan 0044).
 *
 * A function rather than a member of {@link StorageKeys} because there is one per
 * basket rather than one per app: somebody can be a guest on their flatmate's
 * shop and a registered participant on their mother's at the same time, and the
 * two credentials are unrelated.
 *
 * It is in `localStorage` for the same reason the token pair is (plan 0004,
 * section 5.3), and the reason is stronger here: for a guest this secret **is**
 * their identity on that basket, returned exactly once at join and stored hashed
 * on the server. Losing it does not merely sign them out, it makes them a
 * different person on their next visit, with a new `Guest N` and none of their
 * attributions. `sessionStorage` would do that every time they closed the tab,
 * in the middle of a shop.
 *
 * The cost is the same one recorded on the session key and is bounded the same
 * way: it is scoped to one basket, it expires with the trip, and the owner can
 * revoke the participant it names at any time.
 */
export function basketSessionKey(basketId: string): string {
  return `basket-session:${APP_KEY}:${basketId}`;
}

/**
 * That this device has already read the notice saying when a visit ends
 * (velista `0094`, section 5).
 *
 * One per basket, following {@link basketSessionKey}, because a visit is per
 * basket: somebody shopping two shared lists in a week has two of them, and
 * dismissing one says nothing about the other.
 *
 * In **`sessionStorage`**, where `updateAttempt` is and for a related reason,
 * though the balance is the other way round. It is a convenience and never a
 * rule: nothing is granted or refused by it, so losing it costs a sentence
 * somebody has already read, and a tab that outlives the twelve hours it is
 * about is not the case worth optimizing for. `localStorage` would keep it for
 * the next visit too, where the sentence is new again.
 */
export function visitNoticeKey(basketId: string): string {
  return `visit-notice:${APP_KEY}:${basketId}`;
}

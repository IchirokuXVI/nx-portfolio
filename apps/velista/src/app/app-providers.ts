import {
  provideHttpClient,
  withFetch,
  withInterceptors,
} from '@angular/common/http';
import {
  effect,
  inject,
  Injector,
  provideEnvironmentInitializer,
  untracked,
  type EnvironmentProviders,
  type Provider,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  APP_MOUNT_PATH,
  RokuLocaleStore,
} from '@portfolio/localization/rokutranslator-angular';
import { provideService } from '@portfolio/shared/data-access';
import {
  ACCOUNT_SERVICE,
  AccountApi,
  ASSISTANT_SERVICE,
  AssistantApi,
  AUTH_SERVICE,
  AuthApi,
  BASKET_LIST_SERVICE,
  BASKET_SERVICE,
  BasketApi,
  BasketListApi,
  CATALOG_BROWSE_SERVICE,
  CATALOG_SERVICE,
  CatalogAddStore,
  CatalogApi,
  CatalogBrowseApi,
  COMMENT_SERVICE,
  CommentApi,
  ConnectionRecovery,
  CONTACT_SERVICE,
  ContactApi,
  DUE_LINE_SERVICE,
  DueLineApi,
  failureCopy,
  gatewayInterceptor,
  ImpersonationSession,
  INVITE_LINK_SERVICE,
  InviteLinkApi,
  LINE_REMINDER_SERVICE,
  LINE_SERVICE,
  LineApi,
  LineReminderApi,
  LIST_SERVICE,
  ListApi,
  MEMBERSHIP_SERVICE,
  MembershipApi,
  OPERATOR_SETTINGS_SERVICE,
  OperatorSettingsApi,
  OperatorSettingsStore,
  ProfileStore,
  PURCHASE_SERVICE,
  PurchaseApi,
  REALTIME_CLIENT,
  RealtimeSocket,
  SessionStore,
  SessionValidation,
  SHOP_DETAIL_SERVICE,
  SHOP_FINDER_SERVICE,
  SHOP_MAP_SERVICE,
  SHOP_SECTIONS_SERVICE,
  SHOP_SERVICE,
  SHOP_WALK_SERVICE,
  ShopApi,
  ShopDetailApi,
  ShopFinderApi,
  ShopMapApi,
  SHOPPING_PROFILE_SERVICE,
  ShoppingProfileApi,
  ShopSectionsApi,
  ShopWalkApi,
  StartupProbe,
  TokenStore,
  TRIP_SERVICE,
  TripApi,
  VELISTA_DATA_ACCESS_PROVIDERS,
  ZONE_SERVICE,
  ZoneApi,
  ZoneStore,
} from '@portfolio/velista/data-access';
import {
  APP_API_CONFIG,
  APP_BASE_PATH,
  APP_BRAND,
  APP_STANDALONE_ORIGIN,
  APP_VERSION,
  AppBrand,
} from '@portfolio/velista/models';
import {
  AppHistory,
  appPath,
  AppUpdates,
  InstallStore,
  NavChrome,
  TermsGate,
  tourHoldingsOf,
  TourStore,
  VELISTA_PLATFORM_PROVIDERS,
} from '@portfolio/velista/platform';
import { environment } from '../environments/environment';
import { VELISTA_TRANSLATION_PROVIDERS } from './translation-providers';

/**
 * Product identity, as **values** in one place (rule N1, plan 0001). A rename is a
 * change to this object, the two asset files, and the product name in the
 * translation JSON. Nothing else — no component, no route, no CSS token.
 *
 * The asset entries are filenames rather than resolved URLs on purpose: how a
 * filename becomes a URL is the design system's business (plan 0002, section 5).
 */
const brand: AppBrand = {
  name: 'Velista',
  shortName: 'Velista',
  wordmarkSrc: 'velista-mark.svg',
  iconSrc: 'velista-app-icon.svg',
};

/**
 * Everything the app layer supplies to its libraries.
 *
 * Attached in **one** place, the route. `appRootRoute` spreads these onto the route
 * it builds, which is what `app.routes.ts` mounts at either address (plan 0013, plan
 * 0165). The placement dates from when the portfolio shell loaded that route without
 * running this app's `bootstrapApplication`.
 *
 * `appConfig` does **not** attach them again (velista `0155`). It used to, for the
 * standalone bootstrap, and that gave velista's own origin two environment injectors
 * holding this list: every initializer below ran twice, and two `ProfileStore`s each
 * built a `RealtimeSocket` joined to the same user room, so every frame arrived twice.
 *
 * **This injector is a child of the root one, and that is the whole reason rule D5
 * exists** (plan 0004, section 9; plan 0005). Everything here sits one level below
 * the root injector. A `providedIn: 'root'`
 * service is created up there and resolves its own dependencies from up there, so it
 * cannot see anything on this list. That is why the app's services are named here
 * rather than providing themselves, and why nothing on this list may be assumed to
 * reach a service that is still root scoped.
 */
export const appProviders: (Provider | EnvironmentProviders)[] = [
  { provide: APP_BRAND, useValue: brand },
  // The mount itself is **not** here. It is the one value the two run modes disagree
  // about (`/velista` under the portfolio path, `''` on velista's own origin), and a list
  // shared by both cannot hold it. `appRootRoute(mount)` binds `APP_BASE_PATH`
  // alongside this list, from the argument it was given (plan 0013 D2).
  //
  // This alias stays, because it costs nothing and follows for free: `useExisting`
  // resolves at injection time, in the same injector the route builds, so it picks up
  // whichever mount that route was created with. The localization layer knows the
  // value by this name, and the locale switcher reads it to rewrite the segment
  // *after* the mount rather than the mount itself (plan 0005 D7). One mount, written
  // once, and now written once per mode instead of once per file.
  { provide: APP_MOUNT_PATH, useExisting: APP_BASE_PATH },
  // The app's own backend configuration, not the portfolio's (item 6).
  { provide: APP_API_CONFIG, useValue: environment.api },

  // Which build this is (plan 0034 D4), from the same environment surface and for
  // the same reason: the app layer reads the environment file so no library has to.
  // `gateway-interceptor.ts` sends it on every request, which is what lets a
  // deployment recognise a client too old to serve.
  //
  // Bound in both run modes on purpose. Under the portfolio path there is no service worker
  // and so no way for this app to update itself, but the requests still go to the
  // same gateway and are still worth identifying.
  { provide: APP_VERSION, useValue: environment.version },

  // Where this app answers on its own origin (plan 0033 D10). Read by the three
  // surfaces that have to point at it when they are running as the portfolio's
  // mounted copy, where an install would install the portfolio.
  //
  // On this list rather than beside the mount in `appRootRoute`, because unlike the
  // mount it is the **same value in both run modes**: it is velista's address, not a
  // statement about where this particular copy is.
  { provide: APP_STANDALONE_ORIGIN, useValue: environment.appUrl },

  // The app's translations, on **this** injector rather than on the route table that
  // owns every page, which is where plan 0006 section 3 put them and where they lived
  // until the gateway interceptor started reading the locale.
  //
  // A functional interceptor resolves its `inject()` calls from the injector that
  // declares `provideHttpClient`, which is this one. `gatewayInterceptor` injects
  // `RokuTranslatorService` for the `Accept-Language` header (plan 0004, section 4.3),
  // so the service has to be reachable from here. Route providers sit one level below
  // and are invisible looking up, so every gateway request threw `NG0201` instead of
  // being sent. Providing it here fixes that for both run modes at once.
  //
  // It is written above `provideHttpClient` to say that out loud. Injector membership
  // is what actually decides this, not position in the array, but a reader who moves
  // it below has no way to tell the constraint exists.
  //
  // The import is an ordinary local one now. It used to reach into `feature-shell` by
  // relative path, with an `@nx/enforce-module-boundaries` suppression, because that
  // library is lazy-loaded and a static import of its barrel is forbidden (and would
  // pull the whole library into the entry chunk besides). Plan 0005 D11 moved the file
  // into the app, which is the only place this line can import from without either
  // problem, and the suppression came out with it.
  ...VELISTA_TRANSLATION_PROVIDERS,

  // HTTP, with the one interceptor that decides every outgoing header
  // (plan 0004, section 4.3). `withFetch` because the standalone phase wants it
  // and it costs nothing now.
  provideHttpClient(withFetch(), withInterceptors([gatewayInterceptor])),

  // The app's own services, which cannot provide themselves (rule D5). Each array
  // is owned by the library it belongs to, so a service that moves is added in one
  // place and both the app and every spec pick it up from there.
  ...VELISTA_PLATFORM_PROVIDERS,
  ...VELISTA_DATA_ACCESS_PROVIDERS,

  // The real gateway, which is the token's default too, but it still has to be bound
  // **here**: `ZoneApi` needs the `HttpClient` configured a few lines above, and that
  // only exists in this injector, so resolving the token at the root would not work.
  //
  // `provideService`, not `useService`: the first provides the implementation as well
  // as binding it, the second is an alias to one provided elsewhere. Under rule D5
  // `ZoneApi` provides itself nowhere, so an alias would have nothing to point at.
  provideService(ZONE_SERVICE, ZoneApi),

  // The credential flows (plan 0009), bound here for exactly the reasons above:
  // `AuthApi` needs this injector's `HttpClient`, and the token's default being the
  // same class does not provide it.
  provideService(AUTH_SERVICE, AuthApi),

  // The group and its people (plan 0010). Same reasoning a third and fourth time:
  // each reaches this injector's `HttpClient`, so each has to be provided here rather
  // than resolved from its token's default at the root.
  provideService(LIST_SERVICE, ListApi),
  provideService(MEMBERSHIP_SERVICE, MembershipApi),

  // The list screen (plan 0012). Same reasoning a fifth and sixth time, and there is
  // nothing new about either: both reach this injector's `HttpClient`.
  provideService(LINE_SERVICE, LineApi),
  provideService(COMMENT_SERVICE, CommentApi),
  // The trips of a zone list (velista `0088`). The same reason again.
  provideService(TRIP_SERVICE, TripApi),
  // The lines a zone list suggests (velista `0089`). The same reason again.
  provideService(DUE_LINE_SERVICE, DueLineApi),
  // What the server calculated for one line (velista `0231`). The same reason again.
  provideService(LINE_REMINDER_SERVICE, LineReminderApi),

  // The account screen (plan 0015). A seventh time, and still nothing new: `AccountApi`
  // reaches this injector's `HttpClient`, so the token's default resolving at the root
  // would not work.
  provideService(ACCOUNT_SERVICE, AccountApi),

  // The assistant (plan 0032). An eighth time, and it is the plainest of the lot:
  // `AssistantApi` is one endpoint on the gateway base URL the app already has, so it
  // reaches this injector's `HttpClient` and nothing else new. That is the whole point
  // of backend `0039` section 3 proxying the service through the gateway — no second
  // origin, no second base URL, and `gatewayInterceptor` already attaching the token
  // and the `Accept-Language` the bot answers in.
  provideService(ASSISTANT_SERVICE, AssistantApi),

  // Shopping profiles (plan 0046). A ninth time, and the only thing worth noting is
  // that one service reaches two of the gateway's areas: the profile routes on
  // `/v1/account` and the two catalog reads that fill a profile in. That is a fact
  // about the screen rather than about the transport, and both are the same base URL
  // through the same `HttpClient`.
  provideService(SHOPPING_PROFILE_SERVICE, ShoppingProfileApi),

  // The shops in a profile's postal codes (plan 0059). Bound apart from the profile
  // service above even though one of its three calls is a profile route, for the reason
  // the catalog search below is bound apart: they fail apart. A shop listing that does
  // not answer costs the supermarkets screen its rows and must not be able to take the
  // profiles page down with it.
  provideService(SHOP_SERVICE, ShopApi),

  // The catalog search behind the composer's suggestions (plan 0043, section 6). A
  // tenth time, and separate from the profile service beside it even though both
  // touch `/v1/catalog`: that one reads the chains a profile is filled in from, and
  // this one searches products while somebody types. They are bound apart because
  // they fail apart, and this one fails softly by design — a search that does not
  // answer must never be able to stop a line being added.
  provideService(CATALOG_SERVICE, CatalogApi),

  // The catalog tab (velista 0100): browsing rather than suggesting, so its own
  // service, bound apart from the one above for the reason given there.
  provideService(CATALOG_BROWSE_SERVICE, CatalogBrowseApi),

  // Generated shopping lists (plan 0045). The note worth making is
  // what is **not** on this service: it carries the owner's two calls, listing their
  // own baskets and composing one, and nothing a participant does inside a basket.
  // Those are authenticated by a participant session rather than by this account token,
  // so they are a different service on a different credential and not a wider version
  // of this one.
  provideService(BASKET_LIST_SERVICE, BasketListApi),
  provideService(BASKET_SERVICE, BasketApi),
  // The people the reader shares a group with (velista `0085`), for the picker that
  // shares a basket with them.
  provideService(CONTACT_SERVICE, ContactApi),
  // A group's invite links (velista `0215`), for the invite sheet.
  provideService(INVITE_LINK_SERVICE, InviteLinkApi),
  // What the reader bought, with or without a basket (velista `0095`): the history
  // page's "Bought" tab.
  provideService(PURCHASE_SERVICE, PurchaseApi),
  // The shops near you and the ones you bought at (velista 0103), for the shop
  // picker. Bound apart so a nearby lookup that fails costs one line in the picker.
  provideService(SHOP_FINDER_SERVICE, ShopFinderApi),
  // A shop's aisles (velista 0120), for grouping the basket in the order the shop
  // is walked. Bound apart so aisles that do not answer cost the basket nothing but
  // its category headings.
  provideService(SHOP_SECTIONS_SERVICE, ShopSectionsApi),
  // One shop for its own page, and the map every shopper sees (velista 0121).
  // Bound apart so a map that does not answer costs the map page and nothing else.
  provideService(SHOP_DETAIL_SERVICE, ShopDetailApi),
  provideService(SHOP_MAP_SERVICE, ShopMapApi),
  // A shop's walks and their logs (velista 0122), for accounts that map shops.
  provideService(SHOP_WALK_SERVICE, ShopWalkApi),

  // What this deployment states about itself (velista 0172): the operator's name for
  // the legal pages, and the flags plans 0173 and 0174 read.
  provideService(OPERATOR_SETTINGS_SERVICE, OperatorSettingsApi),

  // The live connection (plan 0016). Bound here for the same reason as every line
  // above: talking to a real server is the app's call, and `RealtimeSocket` reaches
  // `ApiUrl`, `TokenStore` and `SessionStore`, which exist only in this injector.
  //
  // Deliberately **not** in `VELISTA_DATA_ACCESS_PROVIDERS`. `RealtimeMemory` stays the
  // token's default, so every spec and every run without a backend keeps working with
  // no change at all, and the fake and the transport are chosen in exactly the same
  // place as every other real transport.
  //
  // No initializer, unlike `ConnectionRecovery` below. `ZoneStore` injects
  // `REALTIME_CLIENT`, so this is constructed when the store is, and its constructor
  // effect on `isAuthenticated()` starts the lifecycle from there.
  provideService(REALTIME_CLIENT, RealtimeSocket),

  // Start the connection listener. Nothing injects it, so without this nothing would
  // ever construct it: it is a listener, not a dependency. It probes the backend while
  // the connection screen is up and reloads once something answers (plan 0004, section 8).
  // The class itself is installed by `VELISTA_DATA_ACCESS_PROVIDERS`; being available
  // is the library's business, being *running* is the app's, which is the split here.
  //
  // An **environment** initializer, not `provideAppInitializer`. `APP_INITIALIZER` is
  // read once by `ApplicationInitStatus` at bootstrap from the root injector, and
  // nothing ever asks a route injector for it, so as an app initializer this listener
  // was simply never constructed. `ENVIRONMENT_INITIALIZER` runs when the injector it
  // is declared on is created, which is true in both the mounted and standalone cases.
  provideEnvironmentInitializer(() => void inject(ConnectionRecovery)),

  // Ask whether the backend is there, before the app acts on the answer (plan 0071).
  // A listener again, and started here for the same reason as every other one on this
  // list: nothing injects it, so without this line nothing would construct it and the
  // app would go back to finding out it has no backend from whichever request the
  // user's first tap happened to send.
  //
  // Deliberately **not** an app initializer, and not only for the injector reason above:
  // waiting on the answer would delay the landing page too, which is precisely the
  // screen that must appear at once. The gate is a cover decided during rendering, so
  // the app starts, the router runs, and the locale guard settles the language while
  // this is in flight (plan 0071 D2).
  provideEnvironmentInitializer(() => void inject(StartupProbe)),

  // Prove the stored session names an account that still exists, once the probe
  // above has found a backend to ask (its class comment holds the why). A listener
  // again: nothing injects it, so without this line a deleted account's pair would
  // sit in storage forever, booting every load into a signed-in app whose every
  // request fails, with nothing that ever clears it.
  provideEnvironmentInitializer(() => void inject(SessionValidation)),

  // Read what the operator states (velista 0172) the first time the backend answers,
  // so the legal pages, and the screens of 0173 and 0174, find it already there.
  provideEnvironmentInitializer(() => void inject(OperatorSettingsStore)),

  // A support session in this tab (velista `0133`): the strip's name and deadline, the
  // clock that ends the session, and what "End" does. Nothing injects it, so without
  // this line the strip would never draw. In an ordinary tab it does nothing.
  provideEnvironmentInitializer(() => void inject(ImpersonationSession)),

  // Start the update schedule (plan 0034, section 4). A listener again, and started
  // the same way and for the same reason: nothing injects it, so without this line
  // nothing would ever construct it and the app would go on checking for a new
  // version exactly once per cold start.
  //
  // Started in both run modes even though only one of them has a service worker,
  // and started **here** rather than left to whatever injects it first, because a
  // refusal can arrive on the boot probe and the watch that answers it has to be
  // registered before that (plan 0072, section 3). With no enabled worker the service
  // checks nothing and schedules nothing; what it keeps in that mode is the refusal
  // watch, whose answer there is a plain reload (D6).
  provideEnvironmentInitializer(() => void inject(AppUpdates)),

  // Start listening for `beforeinstallprompt` (plan 0033 D1). Nothing injects this
  // until somebody opens the install page or the account screen, and by then the
  // event has already fired and been dropped: Chromium fires it once, early, at its
  // own discretion, and a page cannot ask for another. Constructed here, the listener
  // is running on whatever route the visitor actually arrived on.
  //
  // An **environment** initializer for the same reason `ConnectionRecovery` is one:
  // `APP_INITIALIZER` is read once from the root injector at bootstrap, and nothing
  // asks a route injector for it, so it would never run at all.
  provideEnvironmentInitializer(() => void inject(InstallStore)),

  // Start counting history entries, which is what every back control in the app asks
  // before it pops rather than navigates. A listener again, and one with the same
  // reason to be started here as `InstallStore`: nothing injects it until a back button
  // is pressed, and by then every navigation it needed to watch has already happened.
  // Unstarted it reports no entry behind and each button walks to its own fallback,
  // which is safe but is not the behaviour these screens are written for.
  provideEnvironmentInitializer(() => inject(AppHistory).watch()),

  // Tell the bottom bar whether this session can use its tabs (velista `0097`,
  // section 3).
  //
  // **This file is the only place that may see both sides of it.** `NavChrome` lives in
  // `platform`, which does not import `data-access`, and `SessionStore` is the answer;
  // the signal therefore lives there and is written from here, which is the inversion
  // `ConnectionState` and the gateway interceptor already use.
  //
  // An effect rather than a one time read, because the answer changes: signing in has
  // to raise the bar without a reload, and signing out has to take it away before the
  // next screen is drawn. `isAuthenticated` and nothing finer: a temporary user has
  // groups, lists and baskets and all three tabs answer for them, while somebody
  // holding only a shared basket's participant session is not authenticated at all,
  // which is the guest case section 4 leaves to this signal rather than to route data.
  provideEnvironmentInitializer(() => {
    const session = inject(SessionStore);
    const chrome = inject(NavChrome);

    effect(() => chrome.setUsable(session.isAuthenticated()));
  }),

  // Tell the catalog's add store where the app is (velista `0134`, section 4.5).
  // The record of what a visit added is erased when a navigation ends outside the
  // catalog, and the store lives in `data-access`, which reads no router. `NavChrome`
  // already holds the URL after each navigation, so it is handed over from here.
  //
  // Started here and not by whatever injects the store first, so the erase runs on
  // the way out of the catalog whichever page was the last to hold it.
  provideEnvironmentInitializer(() => {
    const chrome = inject(NavChrome);
    const adds = inject(CatalogAddStore);

    effect(() => {
      const url = chrome.url();
      untracked(() => adds.visited(url));
    });
  }),

  // Tell the tour what it needs from `data-access`, and send its one write (velista
  // `0099`, sections 3 and 6). Here for `NavChrome`'s reason: `TourStore` lives in
  // `platform`, which may not import the stores or reach the API.
  //
  // - **What the account holds**, only while a run is going. `ZoneStore` is taken from
  //   the injector then, rather than injected here, because constructing it at startup
  //   would open its realtime subscription on the landing page for nobody. The run
  //   starts on home, which loads the zones; until they arrive the store waits.
  // - **Whether it was seen**, from `appState.tourSeenAt`.
  // - **The write**, once per ended run, fire and forget. `ProfileStore` sends at most
  //   one per document and nothing for an account already stamped.
  provideEnvironmentInitializer(() => {
    const injector = inject(Injector);
    const profile = inject(ProfileStore);
    const tour = inject(TourStore);
    const settings = inject(OperatorSettingsStore);

    effect(() => {
      if (!tour.running()) {
        return;
      }

      const zones = untracked(() => injector.get(ZoneStore));
      // Whether the list's field has a microphone for the voice card to light
      // (velista `0174`, target 3): the same two flags the list page reads. A read
      // still out is waited for like the zones; a failed one is no microphone.
      const operator = settings.state();
      const features = settings.settings()?.features;
      const assistant = features?.assistant === true;
      const voice = features?.transcription === true && assistant;
      tour.setHoldings(
        zones.state() === 'loaded' &&
          operator !== 'idle' &&
          operator !== 'loading'
          ? tourHoldingsOf(zones.myZones(), { voice, assistant })
          : null
      );
    });

    effect(() =>
      tour.setSeen((profile.appState()?.tourSeenAt ?? null) !== null)
    );

    effect(() => {
      if (tour.ended() > 0) {
        untracked(() => profile.markTourSeen());
      }
    });
  }),

  // Tell the terms gate where the account stands, and give it its two acts (velista
  // `0173`, target 8). Here for the tour's reason: `TermsGate` lives in `platform`,
  // which may not import the stores, and `AppLayout`, which draws the prompt, may not
  // either.
  //
  // - **Where the account stands**, from `ProfileStore.terms`, whenever it changes. A
  //   profile with no terms block, or no session at all, asks nothing. The version the
  //   press accepts is the one the account was asked for.
  // - **Accepting** is the data-access call and then a read of the profile, which is
  //   what takes the prompt away (or redraws it, when the terms moved meanwhile).
  // - **Sign out**, offered to an account with credentials and never to a guest, who
  //   would lose the account with it: the pair and the profile cleared, as the account
  //   page does, then the front door.
  provideEnvironmentInitializer(() => {
    const profile = inject(ProfileStore);
    const session = inject(SessionStore);
    const tokens = inject(TokenStore);
    const gate = inject(TermsGate);
    const router = inject(Router);
    const locale = inject(RokuLocaleStore).locale;
    // At the press, not here: the mount sits beside these providers on the app's
    // route, not in this list (`app-root-route.ts`).
    const injector = inject(Injector);

    gate.handleAccept(
      (version) => profile.acceptTerms(version),
      (error) =>
        failureCopy(error, null, {
          retry: 'legal.prompt.failed',
          refused: 'account.error.refused',
        })
    );
    gate.handleSignOut(() => {
      tokens.clear();
      profile.clear();
      void router.navigateByUrl(appPath(locale(), injector.get(APP_BASE_PATH)));
    });

    effect(() => {
      const terms = profile.terms();
      const signedIn = session.isAuthenticated();
      gate.report(
        signedIn && terms?.acceptanceRequired === true,
        terms === null || terms.currentVersion === ''
          ? null
          : terms.currentVersion,
        {
          acceptedBefore: (terms?.acceptedVersion ?? null) !== null,
          canSignOut: signedIn && !session.isGuest(),
        }
      );
    });
  }),
];

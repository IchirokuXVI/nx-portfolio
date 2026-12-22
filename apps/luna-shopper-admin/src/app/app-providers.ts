import {
  provideHttpClient,
  withFetch,
  withInterceptors,
} from '@angular/common/http';
import {
  inject,
  provideAppInitializer,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
  type Provider,
} from '@angular/core';
import {
  adminAuthInterceptor,
  CATEGORY_USAGE_SERVICE,
  CategoryUsageApi,
  clientVersionInterceptor,
  contentLocaleInterceptor,
  DASHBOARD_SERVICE,
  DashboardApi,
  dashboardFollowsSession,
  DEPLOYMENT_SERVICE,
  DeploymentApi,
  DIRECTORY_SERVICE,
  DirectoryApi,
  earlierRunTotalsFollowSession,
  HARVEST_SERVICE,
  HarvestApi,
  HEALTH_SERVICE,
  HealthApi,
  LUNA_SHOPPER_ADMIN_DATA_ACCESS_PROVIDERS,
  POSTAL_CODE_SERVICE,
  PostalCodeApi,
  RESOURCE_GATEWAYS,
  ResourceApiGateways,
  ServerReachability,
  SESSION_SERVICE,
  SessionApi,
  SessionBootstrap,
  SessionLifecycle,
} from '@portfolio/luna-shopper-admin/data-access';
import { provideSections } from '@portfolio/luna-shopper-admin/feature-resource';
import {
  ADMIN_API_CONFIG,
  ADMIN_APP_VERSION,
} from '@portfolio/luna-shopper-admin/models';
import { provideService } from '@portfolio/shared/data-access';
import { environment } from '../environments/environment';
import { DocumentTitle } from './document-title';
import { ADMIN_SECTIONS } from './sections';
import { LUNA_SHOPPER_ADMIN_TRANSLATION_PROVIDERS } from './translation-providers';

/**
 * Everything the app layer supplies to its libraries.
 *
 * Attached in **one** place, unlike velista's, which has to be spread into both a
 * standalone bootstrap and a route the shell mounts. This app has one run mode: it
 * is not a micro-frontend, it is never mounted anywhere, and `app.config.ts` is the
 * only entry point there is (plan 0001, section 2).
 */
export const appProviders: (Provider | EnvironmentProviders)[] = [
  // Where the backend is, from this app's own environment surface. Every service in
  // `data-access` injects this token and no library reads an environment file.
  { provide: ADMIN_API_CONFIG, useValue: environment.api },

  // The app's translations, on this injector so they sit above every route.
  ...LUNA_SHOPPER_ADMIN_TRANSLATION_PROVIDERS,

  // Which build this is (backend plan 0080, section 11), from the same environment
  // surface as the gateway URL and for the same reason: the app layer reads the
  // environment file so no library has to. `clientVersionInterceptor` sends it on
  // every gateway request, which is what lets a deployment's `MIN_CLIENT_VERSION`
  // retire a back office too old to read the wire.
  { provide: ADMIN_APP_VERSION, useValue: environment.version },

  // `withFetch` because it costs nothing and is what the rest of the workspace uses.
  // The first interceptor attaches the bearer token to gateway requests and to
  // nothing else, and turns a 401 into a renewal, an overlay and a retry rather
  // than into a lost request (plan 0003, section 6). The second stamps the build
  // version on the same requests and reloads once on a `client_too_old` refusal.
  // The third says which language the operator reads, so the server's own
  // messages come back in it (admin plan 0026, section 4); it is last, so the
  // request it clones already carries the token and the version.
  provideHttpClient(
    withFetch(),
    withInterceptors([
      adminAuthInterceptor,
      clientVersionInterceptor,
      contentLocaleInterceptor,
    ])
  ),

  // The app's own services, which cannot provide themselves. The array is owned by
  // the library, so a service that moves is added in one place.
  ...LUNA_SHOPPER_ADMIN_DATA_ACCESS_PROVIDERS,

  // The real transports, bound **here** rather than left as their tokens' defaults:
  // both need the `HttpClient` configured a few lines above, which only exists in
  // this injector. `DeploymentMemory` and `SessionMemory` stay the defaults, so
  // every spec and every run without a backend keeps working with no change at all.
  //
  // `provideService`, not `useService`: the first provides the implementation as
  // well as binding it, and neither class provides itself anywhere.
  provideService(DEPLOYMENT_SERVICE, DeploymentApi),
  provideService(SESSION_SERVICE, SessionApi),
  provideService(RESOURCE_GATEWAYS, ResourceApiGateways),
  provideService(DIRECTORY_SERVICE, DirectoryApi),

  // The harvester's own surface, bound the same way and for the same reason
  // (plan 0006). `HarvestMemory` stays the token's default, which is what makes
  // these screens render at all for anybody not sitting in front of the compose
  // stack: the service is switched off in both clusters on purpose.
  provideService(HARVEST_SERVICE, HarvestApi),

  // What catalog and core say about a postal code (admin plan 0021). Two
  // backends behind one client, because the postal code screen is one subject
  // asking three services and the third is the harvester above.
  provideService(POSTAL_CODE_SERVICE, PostalCodeApi),

  // How many lines draw a category, which core answers and the category screens
  // say before a root is deleted or moved (admin plan 0077).
  provideService(CATEGORY_USAGE_SERVICE, CategoryUsageApi),

  // The one read the dashboard makes (admin plan 0016), bound here for the same
  // reason as the rest: it needs the `HttpClient` configured above.
  // `DashboardMemory` stays the token's default, so the screen draws a populated
  // dashboard for anybody running this app with nothing listening.
  provideService(DASHBOARD_SERVICE, DashboardApi),

  // The liveness probe (plan 0008). Bound here for the same reason the others
  // are: it needs the `HttpClient` configured above. `HealthMemory` stays the
  // token's default and answers that the server is there, so no spec and no run
  // without a backend is covered by an outage nobody asked for.
  provideService(HEALTH_SERVICE, HealthApi),

  // Which sections this app has, and through them which resources and which
  // hand written screens (plan 0004, admin plan 0022). The route table is built
  // from the same list, so a resource cannot be reachable without a link, linked
  // without a route, or mounted without being registered, and a reference field
  // pointing at one of them resolves through this rather than through a second
  // registry.
  provideSections(...ADMIN_SECTIONS),

  // Ask the server about itself, and take a passwordless session if it offers one
  // (plan 0002, section 5).
  //
  // An **app** initializer rather than an environment one, because the router's
  // first navigation must not run until this settles: the guard would otherwise
  // bounce a development operator to the login screen and sign them in behind it.
  // This is also what starts the environment read that decides the accent colour,
  // so `0001`'s `DeploymentStore.load()` is no longer called separately.
  provideAppInitializer(() => inject(SessionBootstrap).run()),

  // Notice a tab that comes back to the foreground during an outage (plan 0008,
  // section 6). An **environment** initializer, and started explicitly, for the
  // reason below: nothing injects this service until a request fails, and by
  // then the listener it needed has missed everything.
  provideEnvironmentInitializer(() => inject(ServerReachability).start()),

  // Start counting interaction before anything can happen (plan 0003, section 2).
  //
  // An **environment** initializer, which runs earlier than the app initializer
  // above, and started explicitly because nothing injects this service until a
  // token needs renewing — by which point every interaction it should have been
  // counting has already happened and the session would look idle from birth.
  provideEnvironmentInitializer(() => inject(SessionLifecycle).start()),

  // Stop the dashboard read when the session ends, and start it for the next
  // one (admin plan 0044). The rail's two counters watch it for as long as the
  // tab lives, so without this the read went on after a sign out and the next
  // admin on the same tab saw the last one's numbers first.
  provideEnvironmentInitializer(() => dashboardFollowsSession()),

  // Forget the estimates of runs without a total when the session ends (owner
  // decision 113b of the harvester round), so the next admin on the same tab
  // reads them under their own session.
  provideEnvironmentInitializer(() => earlierRunTotalsFollowSession()),

  // Put the environment name in the document title (plan 0001, section 6). A
  // listener, not a dependency: nothing injects it, so without this line nothing
  // would ever construct it and the tab would keep the static title from
  // `index.html`.
  DocumentTitle,
  provideEnvironmentInitializer(() => void inject(DocumentTitle)),
];

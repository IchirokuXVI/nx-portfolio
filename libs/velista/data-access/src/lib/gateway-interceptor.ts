import {
  HttpErrorResponse,
  type HttpEvent,
  type HttpHandlerFn,
  type HttpHeaders,
  type HttpInterceptorFn,
  type HttpRequest,
  HttpResponse,
} from '@angular/common/http';
import { inject, Injector } from '@angular/core';
import { RokuTranslatorService } from '@portfolio/localization/rokutranslator-angular';
import {
  APP_VERSION,
  CLIENT_VERSION_HEADER,
  CORRELATION_ID_HEADER,
  type ErrorCode,
  isOlderThan,
  MIN_CLIENT_VERSION_HEADER,
} from '@portfolio/velista/models';
import {
  AppUpdates,
  BackendReadiness,
  BrowserFacade,
  ConnectionState,
} from '@portfolio/velista/platform';
import {
  catchError,
  from,
  map,
  type Observable,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { ApiUrl } from './api-url';
import { OPERATION, SKIP_AUTH } from './auth/http-context';
import { ImpersonationSession } from './auth/impersonation-session';
import { type FreshToken, TokenStore } from './auth/token-store';
import { PARTICIPANT_SECRET_HEADER } from './baskets/basket-api';
import { newCorrelationId } from './correlation-id';
import { GatewayError, NetworkError, toGatewayError } from './errors';

/**
 * The 401s that are about something other than the bearer the request carried
 * (velista `0213`, section 2.2). The first attempt and the retry both read this one
 * list: neither refreshes for them, and a retry refused with one of them never ends
 * the session.
 *
 * - `not_a_participant`: a basket refusing this person is a 401 about the basket and
 *   not about the account. A member removed from a shared list still holds a good
 *   token, and a refresh and a retry would be refused the same way. That second
 *   refusal is what `reportRejected` reads as a dead account, so a removed member was
 *   signed out of the whole app.
 * - `participant_expired`: the same fact one reason further on (backend `0140`,
 *   section 8), a visit that ran out. The account behind it is in perfect health.
 * - `invalid_google_token`: about the Google ID token a native sign in posted, not
 *   about the bearer beside it (backend `0238`). A retry would post the same refused
 *   token again, and its second refusal would sign a guest out and lose their groups.
 * - `impersonation_ended`: the support session is over (backend `0194`), and a
 *   refresh does not revive it.
 */
const RESOURCE_CODES: readonly ErrorCode[] = [
  'not_a_participant',
  'participant_expired',
  'invalid_google_token',
  'impersonation_ended',
];

/**
 * Every outgoing header is decided here. Nothing is set at a call site.
 *
 * In order (plan 0004, section 4.3):
 *
 * 1. Scope check, so a bearer token can never reach a third party URL.
 * 2. `Authorization`, from a token that has been refreshed if it needed it.
 * 3. `Accept-Language`, which is what makes the backend's error catalog translate.
 * 4. `x-correlation-id`, minted client side.
 * 5. `x-client-version`, so the deployment can tell how old this build is.
 * 6. `traceparent`, when backend plan `0016` lands. Not built yet.
 * 7. On failure, a typed error, a single 401 retry, and a report to `ConnectionState`.
 *
 * It is also where the gateway's answer about *this build* is read (velista plan
 * 0034, section 5): an advertised floor above this version, or a `client_too_old`
 * refusal, asks `AppUpdates` for a new version. Both reactions are that call and
 * nothing more. The interceptor never reloads, per D7, because a reload taken on the
 * server's word alone would repeat forever in the window between a deployment moving
 * its floor and the new bundle being reachable.
 */
export const gatewayInterceptor: HttpInterceptorFn = (req, next) => {
  const urls = inject(ApiUrl);

  // 1. The interceptor is global. This is the only thing standing between the app and
  // sending its bearer token somewhere it does not belong, so it comes first and
  // everything else is inside it.
  if (!urls.isGateway(req.url)) {
    return next(req);
  }

  const tokens = inject(TokenStore);
  const i18n = inject(RokuTranslatorService);
  const connection = inject(ConnectionState);
  const updates = inject(AppUpdates);
  const readiness = inject(BackendReadiness);
  const version = inject(APP_VERSION);
  // The support session is looked up only when the server says it ended, and
  // optionally, so a spec that knows nothing of support sessions needs no double for
  // one. The app constructs the service in every tab anyway, through its initializer.
  const injector = inject(Injector);
  // Read at the moment each attempt is handed on, never when the call started: a
  // stale token makes the request wait for a refresh, and the connection can come
  // back during it (velista `0159`).
  const attempt = dispatcher(next, inject(BrowserFacade));

  // Stamped here rather than in `decorate`, and that is the one header that is.
  // `retryAfterRefresh` builds the second attempt from this request, so a header put
  // on it survives into the retry without threading the value through a function that
  // already takes seven arguments. Everything `decorate` sets is per attempt; this is
  // a property of the build and is the same on both.
  const stamped = req.clone({
    setHeaders: { [CLIENT_VERSION_HEADER]: version },
  });

  const correlationId = newCorrelationId();
  const operation = req.context.get(OPERATION);
  const skipAuth = req.context.get(SKIP_AUTH);

  // A request that must go out anonymously never asks for a token, because the refresh
  // call is itself one of them and would otherwise recurse.
  //
  // The synchronous branch is not an optimisation for its own sake: making every
  // request in the app wait a microtask for a token that was already valid changes the
  // ordering of every caller for no benefit.
  const ready = skipAuth ? null : tokens.accessTokenIfFresh();
  const needsRefresh = !skipAuth && ready === null && tokens.hasSession();

  const accessToken$ = needsRefresh
    ? from(tokens.freshToken()).pipe(
        map((fresh) => credentialFor(fresh, stamped, correlationId, operation))
      )
    : of(ready);

  return accessToken$.pipe(
    switchMap((token) =>
      attempt.send(decorate(stamped, token, i18n.getLocale(), correlationId))
    ),
    // Any response at all, including a 500 or a 503, proves the network works.
    tap({ next: (event) => reportIfResponse(event, connection) }),
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse)) {
        return throwError(() => error);
      }

      if (error.status === 0) {
        // No response. Distinct from a 5xx, which means the server is there and
        // answering, and this is the case where the client minted id is the only one
        // that exists because there is no body to read one from.
        connection.reportNetworkFailure();
        return throwError(
          () =>
            new NetworkError(
              correlationId,
              operation,
              attempt.offlineAtHandOff()
            )
        );
      }

      connection.reportReachable();

      if (error.status === 401 && !skipAuth) {
        // A 401 that names a resource or another credential goes straight to the
        // caller, with no refresh and no retry (see `RESOURCE_CODES`).
        const refused = toGatewayError(
          errorBody(error),
          error.status,
          correlationId
        );
        if (RESOURCE_CODES.includes(refused.code)) {
          // The support session is over (backend `0194`). A refresh does not revive
          // it, so none is tried: the tab drops the pair and draws the ended page
          // (velista `0133`, target 7).
          if (refused.code === 'impersonation_ended') {
            injector.get(ImpersonationSession, null)?.endedByServer();
          }
          return throwError(() => refused);
        }

        return retryAfterRefresh(
          stamped,
          attempt,
          tokens,
          i18n.getLocale(),
          correlationId,
          operation,
          connection
        );
      }

      return throwError(() =>
        toGatewayError(errorBody(error), error.status, correlationId)
      );
    }),
    // **After** the `catchError`, so both the first attempt and the refreshed retry
    // pass through it and neither `retryAfterRefresh` nor `decorate` grows an
    // argument for it. `tap` re-throws, so the error a caller sees is unchanged.
    tap({
      next: (event) => noticeAdvertisedFloor(event, updates, version),
      error: (error: unknown) => noticeRefusal(error, updates, readiness),
    })
  );
};

/**
 * The deployment advertises the oldest build it serves on every response
 * (plan 0034 D8). When this one is older, ask for a new version.
 *
 * This is the reaction that does the work in practice: a client learns it is behind
 * from whatever it happened to request, within one round trip of the deploy, rather
 * than waiting for the next resume or the next half hour.
 *
 * Readable at all only because the gateway names the header in `exposedHeaders`. A
 * cross origin response exposes nothing else, so before that it was there and
 * invisible, which is the failure this would have had with no symptom.
 */
function noticeAdvertisedFloor(
  event: HttpEvent<unknown>,
  updates: AppUpdates,
  version: string
): void {
  if (!(event instanceof HttpResponse)) {
    return;
  }

  // False whenever either side fails to parse, so a development build and a staging
  // one never act on this (plan 0034 D6).
  if (isOlderThan(version, event.headers.get(MIN_CLIENT_VERSION_HEADER))) {
    updates.checkNow();
  }
}

/**
 * A refusal aimed at the build rather than at the request or the user.
 *
 * Two reactions, and no more than that: `checkNow` may find nothing, in which case the
 * app keeps running on what it has and the error travels on to the caller to be
 * rendered like any other.
 *
 * The second is the startup gate (plan 0071, section 4). `MinClientVersionGuard` is a
 * global `APP_GUARD` on the gateway, so it runs for `/health/*` as well and the boot
 * probe comes back refused like anything else. That is how `BackendReadiness` reaches
 * `too-old` without the probe having to read a status code of its own, and it is why
 * this is the only place the state is written from an HTTP answer.
 *
 * **Only the refusal, never the advertised floor.** A header is the server saying this
 * build is old, which is worth a background check and nothing else; a refusal is the
 * server saying it will not serve it, and only the second one is worth a screen.
 * `noticeAdvertisedFloor` above is deliberately unchanged.
 */
function noticeRefusal(
  error: unknown,
  updates: AppUpdates,
  readiness: BackendReadiness
): void {
  if (error instanceof GatewayError && error.code === 'client_too_old') {
    updates.checkNow();
    readiness.reportTooOld();
  }
}

/**
 * The bearer for a request that started with a session held and needed a refresh
 * (velista `0213`, section 2.2), or a throw when there is none to give.
 *
 * **A request that starts with a session held never leaves the device without a
 * credential.** Sent bare, the server reads it as a stranger, and on a route that
 * serves strangers it creates an identity for a person who already has one, or a
 * basket refuses its own owner as "not a participant".
 *
 * - `unavailable`: the session could not be proven now. The request is not
 *   dispatched and fails as never applied. Nothing is reported to `ConnectionState`,
 *   because the refresh passed through this interceptor and reported its own result.
 * - `ended`: the server refused the session. The request fails with the same 401
 *   `unauthorized` the retry builds, and `leavePageWhenSessionRefused` moves the
 *   person.
 * - `none`: nobody is signed in any more, so the request goes out as a stranger's.
 *
 * One exception: a request that carries the participant secret leaves without a
 * bearer when none can be had. The secret is its credential and `ParticipantGuard`
 * reads it first, so a guest in a shop is not stopped by an account session that the
 * request does not need.
 */
function credentialFor(
  fresh: FreshToken,
  req: HttpRequest<unknown>,
  correlationId: string,
  operation: string
): string | null {
  switch (fresh.state) {
    case 'token':
      return fresh.accessToken;
    case 'none':
      return null;
    case 'unavailable':
      if (req.headers.has(PARTICIPANT_SECRET_HEADER)) {
        return null;
      }
      throw new NetworkError(
        correlationId,
        operation,
        true,
        'session-unproven'
      );
    case 'ended':
      if (req.headers.has(PARTICIPANT_SECRET_HEADER)) {
        return null;
      }
      throw toGatewayError(null, 401, correlationId);
  }
}

/**
 * One retry, and only one.
 *
 * `freshToken` already refreshes proactively, so a 401 here means the token was
 * rejected despite looking valid: revoked, signed by a key that has rotated, or naming
 * an account that no longer exists. The retry is sent with `SKIP_AUTH` semantics for
 * its own error handling, so a second 401 ends the request instead of starting another
 * refresh.
 *
 * **A 401 on the retry is the one thing here that may end a session**, and it is
 * `TokenStore.reportRejected` that decides, not this file: a token minted a moment ago
 * and rejected on the same tick says the identity behind it is gone, unless the other
 * document on this origin rotated the pair in between, which the store is the only
 * thing that can tell (plan 0067, section 5).
 *
 * A refresh that produced no pair no longer implies a cleared session. It can equally
 * be an auth service that is restarting, and the session outlives that (plan 0067,
 * section 2), so the store is left alone. With the session still held the request
 * fails as never applied, because the first attempt was refused and so not applied
 * (velista `0213`); with no session left it fails with the original 401.
 *
 * A 401 on the retry that names one of `RESOURCE_CODES` is about the resource, not
 * the pair, and ends nothing: a member really removed from a basket, whose first
 * attempt was answered `unauthorized`, used to be signed out by the retry's
 * `not_a_participant`.
 */
function retryAfterRefresh(
  req: HttpRequest<unknown>,
  attempt: Dispatcher,
  tokens: TokenStore,
  locale: string,
  correlationId: string,
  operation: string,
  connection: ConnectionState
): Observable<HttpEvent<unknown>> {
  return from(tokens.refresh()).pipe(
    switchMap((refreshed) => {
      if (refreshed === null) {
        // The store could not prove the session, and kept it. The request is not
        // sent again without a credential.
        if (tokens.hasSession()) {
          return throwError(
            () =>
              new NetworkError(
                correlationId,
                operation,
                true,
                'session-unproven'
              )
          );
        }

        // The store cleared the session: the original 401, as the page expects.
        return throwError(() => toGatewayError(null, 401, correlationId));
      }

      // The retry's own error handling lives inside this closure so that the pair it
      // presented is in scope below. A 401 has to be reported against **that** pair,
      // because "was this still ours" is the whole question.
      return attempt
        .send(decorate(req, refreshed.accessToken, locale, correlationId))
        .pipe(
          tap({ next: (event) => reportIfResponse(event, connection) }),
          catchError((error: unknown) => {
            if (!(error instanceof HttpErrorResponse)) {
              return throwError(() => error);
            }

            if (error.status === 0) {
              connection.reportNetworkFailure();
              return throwError(
                () =>
                  new NetworkError(
                    correlationId,
                    operation,
                    attempt.offlineAtHandOff()
                  )
              );
            }

            connection.reportReachable();

            const refused = toGatewayError(
              errorBody(error),
              error.status,
              correlationId
            );

            if (
              error.status === 401 &&
              !RESOURCE_CODES.includes(refused.code)
            ) {
              // Refused twice, the second time holding a pair issued between the two.
              tokens.reportRejected(refreshed);
            }

            return throwError(() => refused);
          })
        );
    })
  );
}

/**
 * The error body in the form `toGatewayError` reads, a record when it was JSON.
 *
 * A request sent with `responseType: 'text'` receives its error body as text too, so
 * the gateway's problem document reaches here as a string. `StartupProbe` asks for
 * text, and the one refusal it exists to notice, `client_too_old` from
 * `MinClientVersionGuard` on `/health/ready`, then mapped to the fallback code of a
 * 426 and never reached `noticeRefusal`: the device drew "cannot reach the server"
 * instead of pulling the bundle or the dead end face (plan 0180, row 12 of section 5).
 *
 * Parsed only when the response says it is JSON, so a proxy's text or HTML page stays
 * the string it was and maps by its status as before.
 */
function errorBody(error: HttpErrorResponse): unknown {
  const body: unknown = error.error;
  if (typeof body !== 'string' || !isJsonMediaType(error.headers)) {
    return body;
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

/** `application/json` or `application/problem+json`, with any parameters. */
function isJsonMediaType(headers: HttpHeaders): boolean {
  const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  return type === 'application/json' || type === 'application/problem+json';
}

function decorate(
  req: HttpRequest<unknown>,
  token: string | null,
  locale: string,
  correlationId: string
): HttpRequest<unknown> {
  const headers: Record<string, string> = {
    // The backend resolves this with q weighting and keeps only the primary subtag,
    // so a plain locale code is exactly what it wants.
    'Accept-Language': locale,
    [CORRELATION_ID_HEADER]: correlationId,
  };

  if (token !== null) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return req.clone({ setHeaders: headers });
}

/**
 * Hands a request on, and remembers whether the browser was offline as it did
 * (velista `0159`). Only that moment can say a request never left: before it, a
 * token refresh may still be in flight, and the connection can return during it.
 */
interface Dispatcher {
  send(req: HttpRequest<unknown>): Observable<HttpEvent<unknown>>;
  /** Whether the last attempt was handed on while the browser said offline. */
  offlineAtHandOff(): boolean;
}

function dispatcher(next: HttpHandlerFn, browser: BrowserFacade): Dispatcher {
  let offline = false;
  return {
    send(req) {
      offline = !isOnline(browser);
      return next(req);
    },
    offlineAtHandOff: () => offline,
  };
}

/** Online unless the browser says otherwise, and online when it cannot say. */
function isOnline(browser: BrowserFacade): boolean {
  try {
    return browser.onLine();
  } catch {
    return true;
  }
}

function reportIfResponse(
  event: HttpEvent<unknown>,
  connection: ConnectionState
): void {
  if (event instanceof HttpResponse) {
    connection.reportReachable();
  }
}

import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideRouter,
  Router,
  RouterOutlet,
  type ActivatedRouteSnapshot,
  type Route,
  type RouterStateSnapshot,
} from '@angular/router';
import { localeGuard } from '@portfolio/localization/rokutranslator-angular';
import {
  CATALOG_PATHS,
  CATALOG_PICK_DATA,
  NAV_CHROME,
  NO_NAV_CHROME,
  productPagePath,
  READ_BEFORE_TERMS,
  SHEET_SEGMENT,
  sheetFallGuard,
  SHOP_PATHS,
  WORKS_WITHOUT_BACKEND,
} from '@portfolio/velista/platform';
import { AppLayout } from '@portfolio/velista/ui';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve, sep } from 'path';
import { authenticatedGuard } from './auth-guards';
import { catalogPickLeaveGuard } from './catalog-pick-guards';
import { NotFoundPage } from './not-found-page/not-found-page';
import { AppShellRoutes } from './routes';
import { setupGuard } from './setup-guard';
import {
  shopMapRecordGuard,
  unsavedWalkGuard,
  walkIdGuard,
} from './shop-map-guards';

/**
 * What every signed in page carries: an account, and the setup's one offer
 * (velista `0098`, section 3).
 */
const SIGNED_IN = [authenticatedGuard, setupGuard];

@Component({ selector: 'lib-blank', template: '' })
class Blank {}

/**
 * Everything below the app's layout route, which is where the pages live.
 *
 * Two levels down rather than one since plan 0003: the top route carries the locale
 * guard and is componentless, and `:locale` below it carries `AppLayout` and the
 * pages. Reached by path rather than by index so the sibling `**` that keeps the
 * guard reachable cannot be mistaken for the layout.
 */
const localeRoute: Route | undefined = AppShellRoutes[0]?.children?.find(
  (route) => route.path === ':locale'
);

const pages: readonly Route[] = localeRoute?.children ?? [];

/** A page's own children, which today means the two sheets it offers. */
function sheetsOf(path: string): readonly Route[] {
  return pages.find((route) => route.path === path)?.children ?? [];
}

describe('AppShellRoutes', () => {
  /**
   * Plan 0008, section 4.1.1, and an acceptance criterion in its own right.
   *
   * The front door's path is `''`, so it consumes no segments and then offers its own
   * children whatever is left. Declared before its siblings it would swallow `home`
   * and `join/:token`, which is the trap `0001` section 6.1 documents in the shell.
   *
   * One assertion about the order rather than a test per route: it cannot be satisfied
   * by accident, it costs nothing as the table grows, and it fails the moment somebody
   * appends `zones/:zoneId` in the obvious place, which is exactly the mistake it
   * exists to catch.
   *
   * The one route after it is the `**` catch-all, the app's 404, which must be after
   * the front door for the opposite reason: it matches the empty remainder too, and
   * would take `/en` from it. Nothing but that one route may follow.
   */
  it('declares every non empty path before the empty one', () => {
    const paths = pages.map((route) => route.path);
    const emptyAt = paths.indexOf('');

    expect(emptyAt).toBeGreaterThanOrEqual(0);
    expect(paths.slice(emptyAt + 1)).toEqual(['**']);
  });

  /**
   * Angular validates the whole table when the router is made, and one route
   * it refuses takes every route with it: the app draws nothing. Velista 0129
   * met that with a `redirectTo` beside a `canMatch` (NG04014), which no other
   * test here could see, because they read the table and never hand it to the
   * router.
   */
  it('is a table the router accepts', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideRouter(AppShellRoutes)],
    });

    expect(() => TestBed.inject(Router)).not.toThrow();
    expect(TestBed.inject(Router).config).toHaveLength(AppShellRoutes.length);
  });

  /**
   * Rokutranslator plan 0006. The guard sits on the componentless parent and the
   * locale is the `:locale` child's param, so with the router default a history move
   * from `/en` to `/es` never re-ran it. Driven through a real router with this
   * table's own parent settings, and pages a test can activate in their place.
   */
  it('runs the locale guard again when only the locale segment changes', async () => {
    const parent = AppShellRoutes[0];
    const visited: string[] = [];

    expect(parent.canActivate).toEqual([localeGuard]);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: parent.path,
            runGuardsAndResolvers: parent.runGuardsAndResolvers,
            canActivate: [
              (_route: unknown, state: RouterStateSnapshot) => {
                visited.push(state.url);
                return true;
              },
            ],
            children: [
              { path: ':locale', children: [{ path: '**', component: Blank }] },
            ],
          },
        ]),
      ],
    });
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/en/home');
    await router.navigateByUrl('/es/home');
    // A list or line id change below the locale does not re-run it.
    await router.navigateByUrl('/es/zones');

    expect(visited).toEqual(['/en/home', '/es/home']);
  });

  it('has exactly one empty path among the pages', () => {
    // Two would mean the second is unreachable, which is a silent failure rather
    // than a loud one.
    expect(pages.filter((route) => route.path === '')).toHaveLength(1);
  });

  describe('the ways in', () => {
    it('offers the create sheet over the front door, publicly', () => {
      const front = pages.find((route) => route.path === '');

      // The join code sheet is gone (velista 0216): a group is joined from its link.
      expect(sheetsOf('').map((route) => route.path)).toEqual([
        'sheet/zones/new',
      ]);
      // The front door's own guard is `anonymousOnlyGuard`; the sheet adds none,
      // because a person with no account is exactly who it is for.
      expect(front?.canActivate).toHaveLength(1);
      expect(
        sheetsOf('').every((route) => route.canActivate === undefined)
      ).toBe(true);
    });

    it('offers the same one over the dashboard, and the sign in link sheet', () => {
      // Both pages offer the entry action, so the two copies come from one function
      // and cannot drift apart.
      //
      // Get shopping list is **not** among them any more (velista 0097, section 6):
      // the button that opened it was in home's bottom row, and that row went when
      // the app's own bar took its place. A sheet no control can open is a URL that
      // draws a form over the wrong page.
      //
      // The third is velista 0148: a sign in link opened while another account is on
      // this phone goes home, and this sheet asks before the link is spent.
      expect(sheetsOf('home').map((route) => route.path)).toEqual([
        'sheet/zones/new',
        'sheet/recovery-link',
      ]);
    });

    /**
     * Get shopping list is offered by two screens, so it is a sheet over both.
     *
     * It used to be the dashboard's alone, and the history's button opened that copy:
     * the page under the sheet was swapped for the dashboard on the way in and the
     * person was dropped back on the history on the way out. A sheet has to cover the
     * page it was opened from, which means one child route per page that offers it.
     */
    it('draws Get shopping list over the history and over the third tab', () => {
      expect(sheetsOf('shopping-lists').map((route) => route.path)).toEqual([
        'sheet/get',
      ]);
      expect(
        sheetsOf('shopping-lists/current').map((route) => route.path)
      ).toEqual(['sheet/get']);
    });

    /**
     * The basket's menu offers Create your shopping list (velista `0130`, section
     * 6.1), so the same sheet covers both basket routes as well. A copy over one and
     * not the other would be a menu row that works on a trip and leads nowhere on the
     * basket that is always there.
     */
    it('draws it over both baskets too, which is where the menu offers it', () => {
      for (const basket of [
        'shopping-lists/live',
        'shopping-lists/:basketId',
      ]) {
        expect(sheetsOf(basket).map((route) => route.path)).toContain(
          'sheet/get'
        );
      }
    });

    it('tells the copy over a basket to return to the page under it', () => {
      // Not a path, because one of the two routes has a parameter: the pattern
      // `shopping-lists/:basketId` is not an address anybody can be sent to. The
      // sheet reads the page's own address off its parent route instead.
      for (const basket of [
        'shopping-lists/live',
        'shopping-lists/:basketId',
      ]) {
        expect(
          sheetsOf(basket).find((route) => route.path === 'sheet/get')?.data?.[
            'returnTo'
          ]
        ).toBe('parent');
      }
    });

    it('tells each sheet which page it is covering', () => {
      // Which is how Cancel knows where to go back to, without doing string surgery
      // on a URL, and correctly for a deep link with no history behind it.
      expect(sheetsOf('').map((route) => route.data?.['returnTo'])).toEqual([
        'landing',
      ]);
      expect(
        sheetsOf('home')
          .filter((route) => route.path !== 'sheet/recovery-link')
          .map((route) => route.data?.['returnTo'])
      ).toEqual(['home']);
      expect(
        sheetsOf('shopping-lists').map((route) => route.data?.['returnTo'])
      ).toEqual(['shopping-lists']);
      // A path rather than a name, which is what lets the sheet's Cancel hand it
      // straight to `appPath` (velista 0097, section 6).
      expect(
        sheetsOf('shopping-lists/current').map(
          (route) => route.data?.['returnTo']
        )
      ).toEqual(['shopping-lists/current']);
    });

    /**
     * The history grew a child, and a parent only matches when one of its children
     * matches the remainder. So `shopping-lists` now declines `shopping-lists/<uuid>`,
     * and the basket would be reached only by the router backtracking to a later
     * sibling. Stating the order makes the match a decision rather than a piece of luck
     * about how backtracking works, which is the same reason `zones/:zoneId/lists/:listId`
     * sits before `zones/:zoneId`.
     */
    it('declares the basket before the history that now has children', () => {
      const paths = pages.map((route) => route.path);

      expect(paths).toContain('shopping-lists/:basketId');
      expect(paths).toContain('shopping-lists');
      expect(paths.indexOf('shopping-lists/:basketId')).toBeLessThan(
        paths.indexOf('shopping-lists')
      );
    });

    /**
     * The basket's connection is the **screen's**, not the session's (plan 0048).
     *
     * Being in the basket's room is the intent to be present on it, and leaving the
     * screen ends it, which is `0023`'s rule and the reason presence on this screen
     * can be trusted at all. Route `providers` are what enforce it: the injector is
     * created when the page is entered and destroyed when it is left, by a tap, by
     * the back gesture, or by a sheet over it walking away, and `BasketSocket` closes
     * itself on that destruction. Provided app wide instead, a socket would outlive
     * the screen and keep a face in somebody else's row.
     */
    it('scopes the connection and the store to the basket route', () => {
      const basket = pages.find(
        (route) => route.path === 'shopping-lists/:basketId'
      );
      const provided = (basket?.providers ?? []).map((provider) =>
        typeof provider === 'function' ? provider.name : String(provider)
      );

      expect(provided).toContain('BasketSocket');
      expect(provided).toContain('BasketStore');
    });

    it('keeps the shared link page public and full screen', () => {
      // A cold arrival from somebody else's message: no guard, and no parent page to
      // render over, which is why it is not a sheet (section 4.1).
      const link = pages.find((route) => route.path === 'join/:token');

      expect(link).toBeDefined();
      expect(link?.canActivate).toBeUndefined();
      expect(link?.children).toBeUndefined();
    });

    it('keeps every page lazy, sheets included', () => {
      // The shell's initial payload carries the layout and the locale guard, and a
      // visitor downloads the one screen they are shown.
      const everyRoute = [
        ...pages,
        ...sheetsOf(''),
        ...sheetsOf('home'),
        ...sheetsOf('shopping-lists'),
      ];

      // A redirect loads nothing at all (velista 0129: a walk's old settings URL).
      expect(
        everyRoute.every(
          (route) =>
            route.loadComponent !== undefined ||
            route.loadChildren !== undefined ||
            route.redirectTo !== undefined
        )
      ).toBe(true);
    });
  });

  describe('the credential flows', () => {
    const AUTH_PATHS = [
      'auth/login',
      'auth/register',
      'auth/upgrade',
      'auth/verify',
      'auth/callback',
      'auth/forgot-password',
      'auth/reset-password',
      // Velista 0133: the handoff of a support session, and its end.
      'auth/impersonate',
      'auth/support-ended',
    ];

    it('opens the two pages of a support session to anybody, outside any sheet', () => {
      // Velista 0133: no session is needed to trade a code, the operator is usually
      // signed in as themselves, and the ended page is drawn in an ordinary tab.
      for (const path of ['auth/impersonate', 'auth/support-ended']) {
        const route = pages.find((page) => page.path === path);
        expect(route?.canActivate ?? []).toEqual([]);
        expect(route?.canMatch ?? []).toEqual([]);
        expect(route?.path?.split('/')).not.toContain(SHEET_SEGMENT);
      }
    });

    it('declares all nine, before the front door', () => {
      // The `''` ordering assertion above covers this for the table as a whole. This
      // one names the five, so removing one is a failure rather than a shorter list
      // that still happens to be ordered.
      const paths = pages.map((route) => route.path);

      for (const path of AUTH_PATHS) {
        expect(paths).toContain(path);
        expect(paths.indexOf(path)).toBeLessThan(paths.indexOf(''));
      }
    });

    it('guards register and sign in against anybody who is signed in', () => {
      // Rule C2 at the route: a guest filling in the register form would silently
      // strand every group they have.
      expect(
        pages.find((r) => r.path === 'auth/login')?.canActivate
      ).toHaveLength(1);
      expect(
        pages.find((r) => r.path === 'auth/register')?.canActivate
      ).toHaveLength(1);
    });

    it('guards the forgot password page as it guards sign in (velista 0148)', () => {
      // It is the way out of the sign in page, and somebody signed in asks for a
      // link from the account page with their own address.
      const login = pages.find((r) => r.path === 'auth/login');
      const forgot = pages.find((r) => r.path === 'auth/forgot-password');

      expect(forgot?.canActivate).toHaveLength(1);
      expect(forgot?.canActivate?.[0]).toBe(login?.canActivate?.[0]);
    });

    it('guards upgrade, and guards it differently', () => {
      // Rule C1. The two guards are not the same function, which is the whole point:
      // whichever of the two screens a guest reaches, they end up on upgrade.
      const register = pages.find((r) => r.path === 'auth/register');
      const upgrade = pages.find((r) => r.path === 'auth/upgrade');

      expect(upgrade?.canActivate).toHaveLength(1);
      expect(upgrade?.canActivate?.[0]).not.toBe(register?.canActivate?.[0]);
    });

    it('leaves the three public ones public', () => {
      // A confirmation link is opened wherever the mail app happens to be, which is
      // often a phone that has never signed in, and the OAuth callback lands before
      // there is a session at all.
      expect(
        pages.find((r) => r.path === 'auth/verify')?.canActivate
      ).toBeUndefined();
      expect(
        pages.find((r) => r.path === 'auth/callback')?.canActivate
      ).toBeUndefined();
      // A reset mail is opened wherever the mail app is, too, and the page answers
      // a person signed in as somebody else with a question, not a guard (velista 0148).
      expect(
        pages.find((r) => r.path === 'auth/reset-password')?.canActivate
      ).toBeUndefined();
    });

    it('gives none of them children but the two documents over the three forms', () => {
      // None of them is a sheet. Sign in, register and upgrade carry the privacy
      // policy and the terms as sheets over them (velista 0173), so nothing typed
      // into the form is lost; the others carry nothing.
      const forms = ['auth/login', 'auth/register', 'auth/upgrade'];
      for (const path of AUTH_PATHS) {
        const children = pages.find((route) => route.path === path)?.children;
        if (forms.includes(path)) {
          expect(children?.map((child) => child.path)).toEqual([
            `${SHEET_SEGMENT}/privacy`,
            `${SHEET_SEGMENT}/terms`,
          ]);
          expect(children?.map((child) => child.data?.['document'])).toEqual([
            'privacy',
            'terms',
          ]);
          expect(
            children?.every(
              (child) => child.data?.[NAV_CHROME] === NO_NAV_CHROME
            )
          ).toBe(true);
        } else {
          expect(children).toBeUndefined();
        }
      }
    });

    it('keeps them lazy', () => {
      for (const path of AUTH_PATHS) {
        expect(
          pages.find((route) => route.path === path)?.loadComponent
        ).toBeDefined();
      }
    });
  });

  describe('the ways in, still', () => {
    it('keeps every page lazy after plan 0009 added five', () => {
      // The shell's initial payload carries the layout and the locale guard, and a
      // visitor downloads the one screen they are shown.
      const everyRoute = [
        ...pages,
        ...sheetsOf(''),
        ...sheetsOf('home'),
        ...sheetsOf('shopping-lists'),
      ];

      // A redirect loads nothing at all (velista 0129: a walk's old settings URL).
      expect(
        everyRoute.every(
          (route) =>
            route.loadComponent !== undefined ||
            route.loadChildren !== undefined ||
            route.redirectTo !== undefined
        )
      ).toBe(true);
    });
  });

  /**
   * Plan 0010, rule G1, and the ordering trap it exists to defuse.
   *
   * `zones/new` is a child of `''` and of `home`, and `''` is
   * declared last. A `zones/:zoneId` added in the obvious place is therefore offered
   * `/zones/new` first, matches it with `zoneId` set to the string `new`, and makes
   * the create sheet unreachable. Reordering cannot fix it, so the parameterised route
   * declines a non-UUID instead.
   */
  describe('the group page', () => {
    const groupPath = 'zones/:zoneId';
    const membersPath = 'zones/:zoneId/members';

    function routeAt(path: string): Route | undefined {
      return pages.find((route) => route.path === path);
    }

    it('declares both group routes, before the empty front door', () => {
      const paths = pages.map((route) => route.path);

      expect(paths).toContain(groupPath);
      expect(paths).toContain(membersPath);
      expect(paths.indexOf(groupPath)).toBeLessThan(paths.indexOf(''));
      expect(paths.indexOf(membersPath)).toBeLessThan(paths.indexOf(''));
    });

    it('puts the more specific members route before the general one', () => {
      // Habit rather than necessity: a route with children absent and segments left
      // over does not match anyway. It is the ordering that stays correct when
      // somebody later gives the group page more children.
      const paths = pages.map((route) => route.path);

      expect(paths.indexOf(membersPath)).toBeLessThan(paths.indexOf(groupPath));
    });

    it('guards both with canMatch, not canActivate', () => {
      // The distinction is the whole mechanism: a false `canActivate` aborts the
      // navigation, while a false `canMatch` carries on to the next route.
      expect(routeAt(groupPath)?.canMatch).toHaveLength(1);
      expect(routeAt(membersPath)?.canMatch).toHaveLength(1);
    });

    it('still leaves /zones/new to the front door', () => {
      // The half of rule G1 that `0008` predicted by name. The sheets stay children
      // of the pages they cover, and `''` stays last; the guard is what lets both.
      expect(sheetsOf('').map((route) => route.path)).toContain(
        'sheet/zones/new'
      );
    });

    it('offers the new list sheet, the settings sheet and the invite sheet over the group', () => {
      expect(routeAt(groupPath)?.children?.map((route) => route.path)).toEqual([
        'sheet/lists/new',
        'sheet/settings',
        'sheet/invite',
      ]);
    });

    it('addresses the invite sheet three ways, behind the staff guard (velista 0215)', () => {
      // The link, the code to scan and the history: one sheet, so a move between
      // them keeps the panel up, and one guard on it covers all three addresses.
      const children = routeAt(groupPath)?.children ?? [];
      const invite = children.find((route) => route.path === 'sheet/invite');
      const settings = children.find(
        (route) => route.path === 'sheet/settings'
      );

      expect(invite?.canActivate).toEqual(settings?.canActivate);
      expect(invite?.canDeactivate).toEqual([sheetFallGuard]);
      expect(
        invite?.children?.map((pane) => [pane.path, pane.data?.['invitePane']])
      ).toEqual([
        ['', 'link'],
        ['qr', 'qr'],
        ['history', 'history'],
      ]);
      for (const pane of invite?.children ?? []) {
        // Panes carry no guard of their own: the parent's covers them, and a pane
        // that could be left with a fall would drop the panel between two panes.
        expect(pane.canActivate).toBeUndefined();
        expect(pane.canDeactivate).toBeUndefined();
        expect(pane.children).toEqual([]);
      }
    });

    it('guards the new list sheet as a member and settings as staff', () => {
      // Any approved member may start a list (section 5.5), so demanding staff there
      // would hide a control that works.
      const children = routeAt(groupPath)?.children ?? [];

      expect(children[0]?.canActivate).toHaveLength(1);
      expect(children[1]?.canActivate).toHaveLength(1);
      expect(children[0]?.canActivate?.[0]).not.toBe(
        children[1]?.canActivate?.[0]
      );
    });

    /**
     * Rule L1 (plan 0012, section 4.1), which is rule G1 one level deeper.
     *
     * `lists/new` is already a child of `zones/:zoneId`, so `zones/:zoneId/lists/:listId`
     * declared beside it is offered `/lists/new` first and matches it with `listId` set
     * to the string `new`. Same trap, same fix, same reason for `canMatch`.
     */
    describe('the list page', () => {
      const listPath = 'zones/:zoneId/lists/:listId';

      it('is declared before the group page it is a prefix of', () => {
        // `zones/:zoneId` would otherwise match `/zones/<uuid>/lists/<uuid>` with two
        // segments left over, and this route would never be reached.
        const paths = pages.map((route) => route.path);

        expect(paths).toContain(listPath);
        expect(paths.indexOf(listPath)).toBeLessThan(paths.indexOf(groupPath));
        expect(paths.indexOf(listPath)).toBeLessThan(paths.indexOf(''));
      });

      it('declines a non UUID list segment with canMatch', () => {
        // Two guards, one per id. `canMatch` and not `canActivate`, because a declined
        // match has to carry on to the next route rather than abort the navigation.
        expect(routeAt(listPath)?.canMatch).toHaveLength(2);
        expect(routeAt(listPath)?.canActivate).toEqual(SIGNED_IN);
      });

      it('still leaves /zones/<uuid>/lists/new to the create sheet', () => {
        expect(
          routeAt(groupPath)?.children?.map((route) => route.path)
        ).toContain('sheet/lists/new');
      });

      it('offers the eight sheets over it, as routes rather than flags', () => {
        // Rule E1: each covers the page without losing it, and Android's back button
        // has to dismiss it. Ticking a line off is deliberately not among them.
        expect(routeAt(listPath)?.children?.map((route) => route.path)).toEqual(
          [
            // What a tap opens (velista plan 0043, section 5.1). `/sheet`, because
            // `/detail` is the line page and neither of them is the bare
            // `lines/:lineId` any more.
            // The edit sheet is gone: the detail sheet edits the line (velista 0083).
            'sheet/lines/:lineId/detail',
            // What a row of a trip opens (velista 0222).
            'sheet/trips/:kind/:tripId/lines/:lineId',
            'sheet/lines/:lineId/comments',
            // The category of a line with no product (velista `0225`).
            'sheet/lines/:lineId/category',
            // Every how long it is remembered (velista `0231`).
            'sheet/lines/:lineId/reminder',
            'sheet/lines/:lineId/confirm/delete',
            'sheet/settings',
            // The order and the category view (velista `0082`, section 4).
            'sheet/filter',
          ]
        );
      });

      it('provides the view store on the list route, where the filter sheet reaches it', () => {
        const provided = (routeAt(listPath)?.providers ?? []).map(
          (provider) => (provider as { name?: string }).name
        );

        expect(provided).toEqual(['ListViewStore', 'TripStore']);
      });

      it('guards none of the sheets, because write access is not knowable', () => {
        // There is no `GET /v1/lists/:id/access` and `ListView` carries no role for the
        // caller, so whether somebody may write is not decidable before a write is
        // attempted (section 5.5). The page decides what to draw; core decides what is
        // allowed, on every request.
        const sheets = routeAt(listPath)?.children ?? [];

        expect(sheets).toHaveLength(8);
        for (const sheet of sheets) {
          expect(sheet.canActivate).toBeUndefined();
        }
      });
    });

    /**
     * The line page (velista plan 0043, section 5.3).
     *
     * It holds the line's own URL, which is the point of it being a page: it is the
     * screen a link, and later a search result, addresses. The sheet over the list is
     * the one that carries a segment, and the segment says what it is rather than what
     * it is about. It used to say `/detail`, which described both screens equally and
     * so told a reader nothing about which of them they had.
     */
    describe('the line page', () => {
      const linePath = 'zones/:zoneId/lists/:listId/lines/:lineId';
      const coveredPath = 'zones/:zoneId/lists/:listId';

      it('holds the URL of the line itself, with no segment after it', () => {
        expect(pages.map((route) => route.path)).toContain(linePath);
      });

      it('is declared before the list page, whose prefix it shares', () => {
        // The list page's path is a prefix of this one and it carries children, so
        // this URL is offered to that branch first. It falls through today because no
        // sheet under the list matches a bare line id, which is exactly the kind of
        // thing that stops being true when somebody adds a sheet. The order is what
        // makes it not depend on that.
        const paths = pages.map((route) => route.path);

        expect(paths.indexOf(linePath)).toBeLessThan(
          paths.indexOf(coveredPath)
        );
      });

      it('leaves the sheet over the list on its own segment', () => {
        const sheets = routeAt(coveredPath)?.children?.map(
          (route) => route.path
        );

        expect(sheets).toContain('sheet/lines/:lineId/detail');
        expect(sheets).not.toContain('lines/:lineId');
      });

      it('checks both ids with canMatch and demands an account', () => {
        expect(routeAt(linePath)?.canMatch).toHaveLength(2);
        expect(routeAt(linePath)?.canActivate).toEqual(SIGNED_IN);
      });

      it('covers itself with its own sheets, the delete confirm among them', () => {
        // Deleting is the one thing on either screen that discards a history, so it is
        // confirmed from here too, and its URL sits under this page's own. The menu,
        // the name, the supermarket and the comments are velista `0135`, section 11.
        expect(routeAt(linePath)?.children?.map((route) => route.path)).toEqual(
          [
            'sheet/menu',
            'sheet/name',
            'sheet/about-products',
            'sheet/supermarket',
            // Which root category a line with no product is in (velista `0225`).
            'sheet/category',
            // Every how long it is remembered (velista `0231`).
            'sheet/reminder',
            'sheet/comments',
            'sheet/confirm/delete',
          ]
        );
      });

      it('tells the category and the reminder which of their two pages they cover (velista 0225, 0231)', () => {
        const over = (page: string, path: string) =>
          routeAt(page)?.children?.find((route) => route.path === path)?.data;

        for (const sheet of ['category', 'reminder']) {
          expect(over(linePath, `sheet/${sheet}`)).toEqual({
            overLinePage: true,
          });
          expect(
            over(coveredPath, `sheet/lines/:lineId/${sheet}`)
          ).toBeUndefined();
        }
      });

      it('has its history as a page of its own, declared before it', () => {
        // A page and not a child: a child is drawn over the line page, which is what
        // a sheet does. Before the line page, as the specific before the general.
        // Its products are the catalog that chooses them (velista 0146), below.
        const paths = pages.map((route) => route.path);

        for (const page of ['history']) {
          const path = `${linePath}/${page}`;
          expect(paths).toContain(path);
          expect(paths.indexOf(path)).toBeLessThan(paths.indexOf(linePath));
          expect(routeAt(path)?.canMatch).toHaveLength(2);
          expect(routeAt(path)?.canActivate).toEqual(SIGNED_IN);
          expect(routeAt(path)?.children).toBeUndefined();
        }
      });

      it('has the catalog that chooses and its two pickers as pages under the line, outside the marker (velista 0140)', () => {
        // A page cannot take a `sheet` segment, so the catalog that chooses one
        // product is addressed under the line, at the path velista `0146` gives it.
        // Its pickers are declared under it, so each comes back to it.
        const paths = pages.map((route) => route.path);
        const page = `${linePath}/product`;

        for (const path of [
          `${page}/categories/:parentSlug`,
          `${page}/categories`,
          `${page}/supermarket`,
          page,
        ]) {
          expect(paths).toContain(path);
          expect(paths.indexOf(path)).toBeLessThan(paths.indexOf(linePath));
          expect(path.split('/')).not.toContain(SHEET_SEGMENT);
          expect(routeAt(path)?.data).toEqual({
            [CATALOG_PICK_DATA]: 'one',
            [NAV_CHROME]: NO_NAV_CHROME,
          });
          expect(routeAt(path)?.canMatch).toHaveLength(2);
          expect(routeAt(path)?.canActivate).toEqual(SIGNED_IN);
          expect(routeAt(path)?.children).toBeUndefined();
          expect(routeAt(path)?.canDeactivate).toBeUndefined();
        }
      });

      it('has the catalog that chooses the products of the line at the path the products page had, outside the marker (velista 0146)', () => {
        // The page of section 3, with its pickers under it, so each comes back
        // to it with the mode, the line and the ticks intact.
        const paths = pages.map((route) => route.path);
        const page = `${linePath}/products`;

        for (const path of [
          `${page}/categories/:parentSlug`,
          `${page}/categories`,
          `${page}/supermarket`,
          page,
        ]) {
          expect(paths).toContain(path);
          expect(paths.indexOf(path)).toBeLessThan(paths.indexOf(linePath));
          expect(path.split('/')).not.toContain(SHEET_SEGMENT);
          expect(routeAt(path)?.data).toEqual({
            [CATALOG_PICK_DATA]: 'set',
            [NAV_CHROME]: NO_NAV_CHROME,
          });
          expect(routeAt(path)?.canMatch).toHaveLength(2);
          expect(routeAt(path)?.canActivate).toEqual(SIGNED_IN);
          expect(routeAt(path)?.children).toBeUndefined();
        }

        // Leaving with a change asks first, and the back of the browser reaches
        // the question only through a guard on the page. The pickers carry none.
        expect(routeAt(page)?.canDeactivate).toEqual([catalogPickLeaveGuard]);
        expect(routeAt(`${page}/supermarket`)?.canDeactivate).toBeUndefined();
      });
    });

    it('declares one confirm route per member action, with the action in data', () => {
      // One component and four entries, so `data` is something this spec can assert
      // about; an action parsed out of the URL inside the component would not be.
      const confirms = routeAt(membersPath)?.children ?? [];

      expect(confirms.map((route) => route.data?.['action'])).toEqual([
        'remove',
        'ban',
        'transfer',
        'rename',
      ]);
      expect(confirms.map((route) => route.path)).toEqual([
        'sheet/:membershipId/confirm/remove',
        'sheet/:membershipId/confirm/ban',
        'sheet/:membershipId/confirm/transfer',
        'sheet/:membershipId/confirm/rename',
      ]);
    });

    it('guards renaming as a member and the other three as staff', () => {
      // Renaming is the one an ordinary member may reach, on their own row.
      const confirms = routeAt(membersPath)?.children ?? [];
      const guards = confirms.map((route) => route.canActivate?.[0]);

      expect(guards[0]).toBe(guards[1]);
      expect(guards[1]).toBe(guards[2]);
      expect(guards[3]).not.toBe(guards[0]);
    });

    it('keeps every one of them lazy', () => {
      const added = [
        routeAt(groupPath),
        routeAt(membersPath),
        ...(routeAt(groupPath)?.children ?? []),
        ...(routeAt(membersPath)?.children ?? []),
      ];

      expect(added.every((route) => route?.loadComponent !== undefined)).toBe(
        true
      );
    });
  });

  /**
   * Installing the app (plan 0033). The three assertions its section 8 asks for, and
   * the middle one is the deliberate part: this page carries no guard on purpose.
   */
  describe('the install page', () => {
    const install = pages.find((route) => route.path === 'install');

    it('is declared, before the empty front door', () => {
      const paths = pages.map((route) => route.path);

      expect(install).toBeDefined();
      expect(paths.indexOf('install')).toBeLessThan(paths.indexOf(''));
    });

    it('is public, which is the whole point of a link', () => {
      // It can be sent to somebody who has never signed in, and it makes no request.
      // An absent guard reads as an oversight, so it is asserted rather than left to
      // the route table to imply.
      expect(install?.canActivate).toBeUndefined();
      expect(install?.canMatch).toBeUndefined();
    });

    it('is a destination and not a sheet, so it has no children and stays lazy', () => {
      expect(install?.children).toBeUndefined();
      expect(install?.loadComponent).toBeDefined();
    });
  });

  /**
   * The privacy policy and the terms (velista `0172`, target 6). The same three
   * assertions as the install page, and the middle one is again the deliberate part:
   * Google's review opens the policy signed out, and `0173`'s prompt links here.
   */
  describe('the legal pages', () => {
    const legal = (['privacy', 'terms'] as const).map((document) => ({
      document,
      route: pages.find((route) => route.path === document),
    }));

    it('are declared, before the empty front door', () => {
      const paths = pages.map((route) => route.path);

      for (const { document, route } of legal) {
        expect(route).toBeDefined();
        expect(paths.indexOf(document)).toBeLessThan(paths.indexOf(''));
      }
    });

    it('are public, with no guard of any kind', () => {
      for (const { route } of legal) {
        expect(route?.canActivate).toBeUndefined();
        expect(route?.canMatch).toBeUndefined();
      }
    });

    it('are destinations, lazy, without the bar, and told which document by data', () => {
      for (const { document, route } of legal) {
        expect(route?.children).toBeUndefined();
        expect(route?.loadComponent).toBeDefined();
        expect(route?.data?.['document']).toBe(document);
        expect(route?.data?.[NAV_CHROME]).toBe(NO_NAV_CHROME);
        expect(route?.title).toBeDefined();
      }
    });
  });

  /**
   * The pages somebody must be able to read, or a link they must be able to finish,
   * before accepting the terms (velista `0173`, target 8). The prompt stands down on
   * exactly these, and on the two documents as sheets.
   */
  describe('the pages read before the terms', () => {
    const READ_FIRST = [
      'privacy',
      'terms',
      'auth/callback',
      'auth/verify',
      'auth/reset-password',
      'auth/support-ended',
    ];

    function flagged(routes: readonly Route[], prefix = ''): string[] {
      return routes.flatMap((route) => {
        const path =
          prefix === '' ? (route.path ?? '') : `${prefix}/${route.path}`;
        return [
          ...(route.data?.[READ_BEFORE_TERMS] === true ? [path] : []),
          ...flagged(route.children ?? [], path),
        ];
      });
    }

    it('flags these and no other page', () => {
      const pagesFlagged = flagged(pages).filter(
        (path) => !path.split('/').includes(SHEET_SEGMENT)
      );

      expect(pagesFlagged.sort()).toEqual([...READ_FIRST].sort());
    });

    it('flags the two documents as sheets over the three forms', () => {
      const sheetsFlagged = flagged(pages).filter((path) =>
        path.split('/').includes(SHEET_SEGMENT)
      );

      expect(sheetsFlagged.sort()).toEqual(
        ['auth/login', 'auth/register', 'auth/upgrade']
          .flatMap((form) => [
            `${form}/${SHEET_SEGMENT}/privacy`,
            `${form}/${SHEET_SEGMENT}/terms`,
          ])
          .sort()
      );
    });
  });

  /**
   * The account (plan 0015). A route rather than a sheet, by the same test `0009`
   * section 4.1 used: it is deep linkable, it has its own scroll, and it is where
   * somebody goes deliberately.
   */
  describe('the account', () => {
    const account = pages.find((route) => route.path === 'account');

    it('is declared, before the empty front door', () => {
      const paths = pages.map((route) => route.path);

      expect(account).toBeDefined();
      expect(paths.indexOf('account')).toBeLessThan(paths.indexOf(''));
    });

    it('is authenticated, and guarded by nothing else', () => {
      // There is deliberately no guest variant: the guest sees a **different screen**
      // and not a different route, which is a property of `SessionStore.isGuest` that
      // the page reads. Splitting it would give two URLs for one thing somebody
      // reaches by pressing one button (section 4.1).
      expect(account?.canActivate).toEqual(SIGNED_IN);
      expect(account?.canMatch).toBeUndefined();
    });

    it('offers the rename, the confirm email, the language and the delete confirm as sheets', () => {
      // Rule E1: children, so the screen underneath keeps its scroll and Android's
      // back button dismisses them.
      //
      // `sheet/email` and not `sheet/confirm/email`: `confirm/` addresses the two
      // **typed** confirmations, and asking for another confirmation email confirms
      // nothing and destroys nothing.
      expect(account?.children?.map((route) => route.path)).toEqual([
        'sheet/name',
        'sheet/email',
        'sheet/language',
        'sheet/confirm/delete',
      ]);
    });

    it('guards neither sheet beyond the page they sit on', () => {
      // Both are about the caller's own account, which `authenticatedGuard` above has
      // already established they have.
      expect(
        account?.children?.every((route) => route.canActivate === undefined)
      ).toBe(true);
    });

    it('keeps the page and both sheets lazy', () => {
      const added = [account, ...(account?.children ?? [])];

      expect(added.every((route) => route?.loadComponent !== undefined)).toBe(
        true
      );
    });
  });

  describe('the shopping profiles page (plan 0046)', () => {
    const profiles = pages.find((route) => route.path === 'account/profiles');

    it('is a page of its own, not a child of the account screen', () => {
      // `account` renders its sheets into an outlet at the bottom of its own scroll,
      // so a child here would draw a whole page under the account rows rather than
      // instead of them.
      const account = pages.find((route) => route.path === 'account');

      expect(profiles).toBeDefined();
      expect(account?.children?.map((route) => route.path)).not.toContain(
        'profiles'
      );
    });

    it('is declared before `account`, so nothing rests on backtracking', () => {
      const paths = pages.map((route) => route.path);

      expect(paths.indexOf('account/profiles')).toBeLessThan(
        paths.indexOf('account')
      );
      expect(paths.indexOf('account/profiles')).toBeLessThan(paths.indexOf(''));
    });

    it('is authenticated, and guarded by nothing else', () => {
      // A profile is private and resolves from the caller's own token, so there is
      // nothing here to authorize that the gateway does not already.
      expect(profiles?.canActivate).toEqual(SIGNED_IN);
      expect(profiles?.canMatch).toBeUndefined();
    });

    it('offers the delete confirm and the location ask as sheets over it', () => {
      expect(profiles?.children?.map((route) => route.path)).toEqual([
        'sheet/confirm/delete',
        // Plan 0058, section 3: the permission prompt is raised from inside a sheet
        // that has already said what it is for, and `sheet()` stamped the marker.
        'sheet/location',
      ]);
    });

    it('keeps the page and its sheet lazy', () => {
      const added = [profiles, ...(profiles?.children ?? [])];

      expect(added.every((route) => route?.loadComponent !== undefined)).toBe(
        true
      );
    });
  });

  describe('the supermarkets page (plan 0059)', () => {
    const path = 'account/profiles/:profileId/supermarkets';
    const supermarkets = pages.find((route) => route.path === path);

    it('is a page of its own, not a child of the profiles page', () => {
      // The profiles page renders its children into a sheet outlet at the bottom of its
      // own scroll, so a child here would draw a whole page under the profile rows
      // rather than instead of them.
      const profiles = pages.find((route) => route.path === 'account/profiles');

      expect(supermarkets).toBeDefined();
      expect(profiles?.children?.map((route) => route.path)).not.toContain(
        ':profileId/supermarkets'
      );
    });

    it('is declared before `account/profiles`, whose prefix it shares', () => {
      // The router would backtrack to it anyway once the profiles page's sheet children
      // declined the remainder. Stating the order makes the match a decision rather than
      // a piece of luck about how backtracking works.
      const paths = pages.map((route) => route.path);

      expect(paths.indexOf(path)).toBeLessThan(
        paths.indexOf('account/profiles')
      );
      expect(paths.indexOf(path)).toBeLessThan(paths.indexOf(''));
    });

    it('names the profile in the URL', () => {
      // Deep linkable, so the profile cannot come from a store's selection: a link
      // opened cold has nothing selected.
      expect(path).toContain(':profileId');
    });

    it('is authenticated, and guarded by nothing else', () => {
      expect(supermarkets?.canActivate).toEqual(SIGNED_IN);
      expect(supermarkets?.canMatch).toBeUndefined();
    });

    it('draws no sheet of its own, and stays lazy', () => {
      expect(supermarkets?.children).toBeUndefined();
      expect(supermarkets?.loadComponent).toBeDefined();
    });
  });

  /**
   * The shared basket and its join screen (plan 0044).
   *
   * The assertions worth having here are the two that are easy to break and
   * impossible to see: that the basket page carries **no** authentication guard,
   * and that the join screen sits at the top level rather than under the listing.
   */
  describe('the basket', () => {
    const basketPath = 'shopping-lists/:basketId';
    const joinPath = 's/:secret';

    function routeAt(path: string): Route | undefined {
      return pages.find((route) => route.path === path);
    }

    it('declares both, before the empty front door', () => {
      const paths = pages.map((route) => route.path);

      expect(paths).toContain(basketPath);
      expect(paths).toContain(joinPath);
      expect(paths.indexOf(basketPath)).toBeLessThan(paths.indexOf(''));
      expect(paths.indexOf(joinPath)).toBeLessThan(paths.indexOf(''));
    });

    it('lets a guest reach the basket, which is the whole feature', () => {
      // **No `authenticatedGuard`.** What authorizes a guest is their participant
      // session, checked by the server on every request; a guard here would refuse
      // exactly the reader plan 0044 exists for. An absent guard reads as an
      // oversight, so it is asserted rather than left to the table to imply.
      expect(routeAt(basketPath)?.canActivate).toBeUndefined();
    });

    it('declines a non UUID basket segment with canMatch', () => {
      // Rule G1, added before the collision exists: plan 0045 owns
      // `shopping-lists` as a listing, and the first thing anybody adds beside it
      // is a `shopping-lists/new` this route would otherwise swallow.
      expect(routeAt(basketPath)?.canMatch).toHaveLength(1);
    });

    it('keeps the join screen public and full screen', () => {
      // A cold arrival from somebody else's message: no guard, and no parent page
      // to render over, which is why it is not a sheet.
      expect(routeAt(joinPath)?.canActivate).toBeUndefined();
      expect(routeAt(joinPath)?.canMatch).toBeUndefined();
      expect(routeAt(joinPath)?.children).toBeUndefined();
    });

    it('keeps the join screen out from under the listing', () => {
      // `s/:secret` and not `shopping-lists/join/:secret`: a stranger holding this
      // link has no shopping lists, and every segment is another way for a link
      // pasted into a group chat to arrive broken.
      expect(joinPath.startsWith('shopping-lists')).toBe(false);
    });

    it('offers the fourteen sheets over the basket, and no units sheet', () => {
      // Velista `0073`, test 11, `0075`, test 10, and `0078`, test 13. There were
      // six, then four: `lines/:lineId/list` went with the send sheet it drew
      // (`0068`), which folded every list into the units sheet; `lines/:lineId/units`
      // went with the units sheet itself, whose rows are now drawn on the settle
      // sheet under the product. Nothing in the app declares a sheet over a sheet
      // any more, and `sheet/filter/shop` is no exception: it is a **sibling** of
      // `sheet/filter`, which it replaces with `leaveTo` rather than covering.
      //
      // The longer path is declared first, which is this table's rule wherever two
      // paths share a prefix.
      expect(routeAt(basketPath)?.children?.map((route) => route.path)).toEqual(
        [
          'sheet/rows/:rowKey/settle',
          // The detailed view of a row's lists (velista `0200`).
          'sheet/rows/:rowKey/lists',
          // The comments of a row's lines, grouped by list (velista `0212`).
          'sheet/rows/:rowKey/comments',
          // Take another product for one list of a row, or for all of them
          // (velista `0140`, section 2). The swap sheet went with it.
          'sheet/rows/:rowKey/change/:lineId',
          'sheet/rows/:rowKey/change',
          // What changed on the covered lists while somebody was shopping
          // (velista `0093`, section 6). Over both basket routes, because a
          // basket follows its lists whichever way it was opened.
          'sheet/changes',
          'sheet/people',
          'sheet/share',
          // The menu (velista `0130`, section 6.1), and the sheet its Create your
          // shopping list row opens.
          'sheet/more',
          'sheet/get',
          'sheet/finish',
          'sheet/filter/shop',
          'sheet/filter',
          // The first buy of a trip asks where the person is (velista `0141`).
          // The shop picker again, in its asking mode.
          'sheet/shop',
        ]
      );
    });

    /**
     * The basket that is always there (velista `0091`, section 2).
     *
     * Five assertions and each guards a different mistake: a path nothing links to,
     * an order that makes the word readable as an id, a guard that would refuse the
     * only reader this route has, a sheet that exists over one basket and not the
     * other, and a `finish` that would offer to end a trip with no end.
     */
    describe('the basket that is always there', () => {
      const livePath = 'shopping-lists/live';

      it('is the path the app builds its links from', () => {
        // Written out on both sides, here and in `BASKET_PATHS.live`, because
        // naming that constant in this project is a static import of a lazy
        // loaded library: eslint refuses it, and it would pull every basket
        // screen into the shell's initial payload. So the two are kept in step
        // the way the history's path already is, by both being asserted.
        expect(routeAt(livePath)).toBeDefined();
        expect(routeAt(livePath)?.path).toBe('shopping-lists/live');
      });

      it('is declared before the id it would otherwise be read as', () => {
        const paths = pages.map((route) => route.path);

        expect(paths.indexOf(livePath)).toBeLessThan(paths.indexOf(basketPath));
      });

      it('demands an account, unlike the basket reached by a link', () => {
        // The opposite of the route below it, and for the same reason: a guest
        // holding a link has no basket of their own to open, and the basket they
        // were sent is reached by its id.
        expect(routeAt(livePath)?.canActivate).toEqual(SIGNED_IN);
        expect(routeAt(basketPath)?.canActivate).toBeUndefined();
      });

      it('draws the same page, with the same stores', () => {
        expect(routeAt(livePath)?.loadComponent).toBeDefined();
        expect(
          (routeAt(livePath)?.providers ?? []).map(
            (provider) => (provider as { name?: string }).name
          )
        ).toEqual([
          'BasketSocket',
          'BasketStore',
          // What changed on the covered lists, read by a child route of this
          // page, so the store is the route's (velista `0093`, section 2).
          'BasketChangeStore',
          'BasketViewStore',
        ]);
        // How the page knows which basket to open, since the URL holds no id.
        expect(routeAt(livePath)?.data?.['basket']).toBe('live');
      });

      it('carries every sheet the other route has, except finish', () => {
        // One function builds both lists, so a sheet added later cannot exist over
        // one basket and not the other. `finish` is the single difference, and it
        // is a rule rather than an omission: a `LIVE` basket is never finished.
        const live = (routeAt(livePath)?.children ?? []).map(
          (route) => route.path
        );
        const byId = (routeAt(basketPath)?.children ?? []).map(
          (route) => route.path
        );

        expect(live).toEqual(byId.filter((path) => path !== 'sheet/finish'));
        expect(live).not.toContain('sheet/finish');
      });

      it('addresses every one of them under the marker, and guards the fall', () => {
        for (const entry of routeAt(livePath)?.children ?? []) {
          expect((entry.path ?? '').split('/')[0]).toBe(SHEET_SEGMENT);
          expect(entry.canDeactivate).toHaveLength(1);
        }
      });

      it('has the menu and the sheet its create row opens (velista `0130`)', () => {
        // Named rather than left to the set comparison above: the menu is where the
        // people, the history and a new list are reached from on this basket too.
        const live = (routeAt(livePath)?.children ?? []).map(
          (route) => route.path
        );

        expect(live).toContain(`${SHEET_SEGMENT}/more`);
        expect(live).toContain(`${SHEET_SEGMENT}/get`);
      });

      it('has the share and people sheets by name (velista `0094`)', () => {
        // Named rather than left to the set comparison above, because velista
        // `0094` turns on these two in particular: the basket that is always
        // there can be shared and can have named people on it, so both sheets
        // have to be reachable over it and not only over a trip.
        const live = (routeAt(livePath)?.children ?? []).map(
          (route) => route.path
        );

        expect(live).toContain(`${SHEET_SEGMENT}/share`);
        expect(live).toContain(`${SHEET_SEGMENT}/people`);
      });

      it('is not itself addressed under the marker', () => {
        // No page may take a `sheet` segment, or a sheet over it could collide with
        // a sheet over its parent again.
        expect(livePath.split('/')).not.toContain(SHEET_SEGMENT);
      });
    });

    it('asks for the shop under the marker, in the picker’s asking mode (velista 0141)', () => {
      const ask = routeAt(basketPath)?.children?.find(
        (route) => route.path === 'sheet/shop'
      );
      const filterShop = routeAt(basketPath)?.children?.find(
        (route) => route.path === 'sheet/filter/shop'
      );

      expect(ask?.data?.['shopAsk']).toBe(true);
      // The filter's own picker never asks.
      expect(filterShop?.data?.['shopAsk']).toBeUndefined();
    });

    it('resolves the units sheet to nothing at all', () => {
      // Asserted rather than left to the list above, because the failure it guards
      // against is a URL somebody bookmarked resolving to a component that no longer
      // exists: the route has to be **absent**, not present and empty.
      const paths = (routeAt(basketPath)?.children ?? []).map(
        (route) => route.path ?? ''
      );

      expect(paths.some((path) => path.endsWith('/units'))).toBe(false);
    });

    it('guards none of the sheets but one, because what a reader may do is not a route', () => {
      // Which of them a caller may **use** is decided by the page from the
      // caller's own facts, and the server refuses the rest regardless of what is
      // drawn. The share sheet is the owner's alone and is not drawn for anybody
      // else, which is a property of the page rather than of the route.
      const sheets = routeAt(basketPath)?.children ?? [];

      expect(sheets).toHaveLength(14);
      for (const entry of sheets.filter((one) => one.path !== 'sheet/get')) {
        expect(entry.canActivate).toBeUndefined();
      }
    });

    it('demands an account of Create your shopping list, over both baskets', () => {
      // The one sheet here that composes for an account, over a page a guest
      // reaches without one. The menu draws no row to it for a guest, and a typed
      // URL must not construct it either. The guard's redirect keeps what is above
      // the route it sits on, which for a sheet is the basket (`auth-guards.spec`).
      for (const basket of [basketPath, 'shopping-lists/live']) {
        const get = routeAt(basket)?.children?.find(
          (route) => route.path === 'sheet/get'
        );

        expect(get?.canActivate).toEqual([authenticatedGuard]);
        // And it still falls like every other sheet.
        expect(get?.canDeactivate).toEqual([sheetFallGuard]);
      }
    });

    it('adds no guard to the copies whose page already demands an account', () => {
      for (const page of ['shopping-lists', 'shopping-lists/current']) {
        expect(routeAt(page)?.canActivate).toEqual(SIGNED_IN);
        expect(sheetsOf(page)[0]?.canActivate).toBeUndefined();
      }
    });

    it('provides the stores and the socket on the page, not on the app', () => {
      // All four scoped here, which is what makes the connection's lifetime the
      // screen's: two baskets are never open at once, and presence answers "who is
      // here" rather than "who has ever opened this" precisely because leaving the
      // route destroys the socket (plan 0048, section 4).
      //
      // `BasketViewStore` is here rather than on the component because the sheets
      // that set its controls are **child routes** of this page (velista `0074`,
      // section 4.3), and a store the component provided is not one a sibling route
      // can be sure to reach.
      //
      // Asserted by name rather than by counting, because a count says nothing about
      // *which* provider went missing, and the socket is the one whose absence would
      // be invisible: the basket would simply stop updating itself.
      const provided = (routeAt(basketPath)?.providers ?? []).map(
        (provider) => (provider as { name?: string }).name
      );

      expect(provided).toEqual([
        'BasketSocket',
        'BasketStore',
        'BasketChangeStore',
        'BasketViewStore',
      ]);
    });

    it('keeps the page, the join screen and every sheet lazy', () => {
      const added = [
        routeAt(basketPath),
        routeAt(joinPath),
        ...(routeAt(basketPath)?.children ?? []),
      ];

      expect(added.every((route) => route?.loadComponent !== undefined)).toBe(
        true
      );
    });
  });

  describe('the assistant', () => {
    const assistant = pages.find((route) => route.path === 'assistant');

    it('is declared, before the empty front door', () => {
      // Plan 0032, section 2. The `''` ordering assertion at the top covers the table
      // as a whole; this one names the route, so removing it is a failure rather than
      // a shorter list that still happens to be ordered.
      const paths = pages.map((route) => route.path);

      expect(assistant).toBeDefined();
      expect(paths.indexOf('assistant')).toBeLessThan(paths.indexOf(''));
    });

    it('is authenticated, and guarded by nothing else', () => {
      // The bot acts as the caller through the gateway with the caller's own token
      // (backend 0039, rule A1), so there is nothing here to authorize that the API
      // does not already.
      expect(assistant?.canActivate).toEqual(SIGNED_IN);
      expect(assistant?.canMatch).toBeUndefined();
    });

    it('is a destination and not a sheet, so it has no children', () => {
      // A sheet reachable from every page would be a child of every page: rule E1
      // would put one identical entry under each, and they must not drift.
      expect(assistant?.children).toBeUndefined();
      expect(assistant?.canDeactivate).toBeUndefined();
    });

    it('is lazy, and names no provider here', () => {
      // Both providers live on the page component. Naming either in `routes.ts` is an
      // eager import of the `feature-assistant` barrel, which would land the panel in
      // the shell's initial payload; the "keeps every page lazy" assertion above is
      // the one that would catch it, and this states the reason next to the route.
      expect(assistant?.loadComponent).toBeDefined();
      expect(assistant?.providers).toBeUndefined();
    });
  });
});

/**
 * Plan 0011 section 5 gave the panel an exit animation. This is what makes it play on
 * every way out of a sheet rather than only on the three that start inside
 * `SheetShell`, and it is asserted over the whole table rather than route by route
 * because the defect it guards against is a sheet added later that nobody remembers to
 * stamp. Such a sheet looks fine in development, where back is a key and the exit that
 * skipped the animation is the gesture, and is exactly the one somebody reports as
 * "this one does not animate".
 */
describe('the sheets and their exit animation', () => {
  /** Every route in the table, flattened, each with the path it is reached by. */
  function everyRoute(
    routes: readonly Route[],
    prefix = ''
  ): { path: string; route: Route }[] {
    return routes.flatMap((route) => {
      const path = `${prefix}/${route.path ?? ''}`;
      return [{ path, route }, ...everyRoute(route.children ?? [], path)];
    });
  }

  /**
   * A sheet is a route whose component draws itself in a `SheetShell`, which the table
   * cannot be asked directly without loading every lazy chunk.
   *
   * It used to be answered by naming all eighteen paths here, a list that had to be
   * edited in step with the table and whose whole purpose was to be forgotten. The URL
   * convention answers it instead: a sheet is addressed under `SHEET_SEGMENT`, and
   * `sheet()` is the only thing that writes that segment, so carrying it and carrying
   * the fall guard are two consequences of the same call. The two assertions below now
   * check that they never come apart, in either direction, which is strictly more than
   * the list could say and needs no maintenance at all.
   */
  const isSheet = (route: Route): boolean =>
    (route.path ?? '').split('/')[0] === SHEET_SEGMENT;

  const all = everyRoute(AppShellRoutes);
  const sheets = all.filter(({ route }) => isSheet(route));

  it('addresses every sheet in the table, so none has quietly been lost', () => {
    // Twenty seven entries rather than twenty one sheets: the entry pair, Get
    // shopping list and the three confirms are each declared over more than one page,
    // because a sheet has to cover the page it was opened from. A count rather than a
    // list of paths: it fails when a sheet is deleted or stops being addressed as
    // one, and needs no edit here when a page gains a sheet it already had elsewhere.
    //
    // It was twenty nine until velista `0068` deleted the send sheet, and twenty eight
    // until `0073` deleted the units sheet: its rows are drawn on the settle sheet
    // under the product now. `0075` added the basket's filter sheet, which took it
    // back to twenty eight, and `0078` added the shop picker beside it. `0082` added
    // the zone list's filter sheet, and `0083` deleted the edit sheet, whose fields are
    // on the detail sheet now.
    //
    // `0091` added five, and added no sheet at all: the basket is drawn at a second
    // route, and every sheet over it is declared over both. The five are the six
    // minus `finish`, which a basket that is never finished must not offer.
    //
    // `0092` added one sheet and therefore two entries, for that same reason: a
    // line added from the basket names a list now, and `sheet/add/list` is where
    // somebody says which, over both baskets.
    //
    // `0093` added one sheet and therefore two entries again: what changed on the
    // covered lists is read over both baskets, for the same reason.
    //
    // `0100` added the catalog's product sheet, one page and one entry.
    //
    // `0107` declared that sheet over three more pages, the zone list and both
    // baskets, so a suggestion's Details covers the page it was pressed on.
    //
    // Similar products added three: the product sheet over the line page, and the
    // change sheet over both baskets.
    //
    // `0116` took `sheet/add/list` off both baskets: the list is asked for by a
    // popover at the moment of adding, which has no URL.
    //
    // `0121` added one: a section of a shop's map, over the map.
    //
    // `0122` added three: naming a new walk over the walks list, deleting a walk
    // over its settings, and the warning before resuming the shown walk over its
    // history.
    //
    // `0123` added one: an area's sheet over the edit page, and `0126` the same
    // sheet over the recording page.
    //
    // `0129` added four: a mark's sheet over the edit page and over the recording
    // page, and the place sheet over the map, for an area and for a note. The
    // sheet that deletes a walk moved from its settings to the walk's page.
    //
    // `0130` added four: the basket's menu over both baskets, and Get shopping
    // list over both, because the menu offers it.
    //
    // `0134` took away five and added three. The product sheet left the catalog,
    // the zone list, both baskets and the line page, because a product is a page
    // now. The sheet of lists is over the catalog and over a product's page, and
    // the sheet of what a visit added is over the catalog.
    //
    // `0135` added four over the line page: the menu, the name, the supermarket
    // and the comments.
    //
    // `0137` added one more over the line page: what the info button says.
    //
    // `0148` added one over home: a sign in link meeting another account.
    //
    // `0140` took away the swap sheet and added the change sheet twice, for one
    // list and for all of them, over both baskets: two more.
    //
    // `0141` added the shop question at the first buy, over both baskets: two more.
    //
    // `0173` added six: the privacy policy and the terms over sign in, register and
    // upgrade.
    //
    // The language sheet added one, over the account page.
    //
    // `0187` added one over a product's page: why Similar products and a line's
    // cheapest mark can name different products.
    //
    // `0200` added the detailed view of a row's lists, over both baskets: two more.
    //
    // `0212` added a row's comments, over both baskets: two more.
    //
    // `0215` added the invite sheet over the group page: one. Its code to scan and
    // its history are panes of that sheet, not sheets of their own.
    //
    // `0216` took away the join code sheet, over the front door and home: two fewer.
    // `0222` added the sheet of an old buy, over the list page: one more.
    // `0225` added the category of a line, over the line page and the list: two more.
    // `0231` added when a line is remembered, over the line page and the list: two more.
    expect(sheets).toHaveLength(81);
  });

  it('holds the navigation off every sheet until the panel has fallen', () => {
    const missing = sheets
      .filter(({ route }) => (route.canDeactivate ?? []).length === 0)
      .map(({ path }) => path);

    expect(missing).toEqual([]);
  });

  it('puts the guard on nothing else', () => {
    // A page is not a panel, and delaying a navigation off one would be a stall with
    // nothing on screen to explain it. The one page guard allowed is the unsaved
    // warning of the edit page (velista 0123), which asks on screen, and the
    // question of the catalog that chooses the products of a line (velista 0146),
    // which asks on screen as well.
    const overreach = all
      .filter(({ route }) =>
        (route.canDeactivate ?? []).some(
          (guard) =>
            guard !== unsavedWalkGuard && guard !== catalogPickLeaveGuard
        )
      )
      .filter(({ route }) => !isSheet(route))
      .map(({ path }) => path);

    expect(overreach).toEqual([]);
  });

  it('gives no page a path that could be read as a sheet', () => {
    // The other direction of the same rule, and the one that keeps the namespace
    // partition real: if a page ever took a `sheet` segment, a sheet over it could
    // collide with a sheet over its parent again.
    //
    // A pane of a sheet is the one route below the marker with no guard of its own:
    // the invite sheet's code to scan and history (velista 0215) are addresses of
    // that sheet, and its guard is what lets the panel fall when it is left. A pane
    // is exempt only while it draws nothing of its own: no component, nothing lazy
    // loaded, no children and no redirect. A route below a sheet that draws a page is
    // still a pretender, so the guarantee holds for pages under a sheet as well.
    const panes = new Set(
      sheets
        .flatMap(({ route }) => route.children ?? [])
        .filter(
          (pane) =>
            pane.component === undefined &&
            pane.loadComponent === undefined &&
            pane.loadChildren === undefined &&
            pane.redirectTo === undefined &&
            (pane.children ?? []).length === 0
        )
    );
    const pretenders = all
      .filter(({ route }) => (route.canDeactivate ?? []).length === 0)
      .filter(({ route }) => !panes.has(route))
      .filter(({ path }) => path.split('/').includes(SHEET_SEGMENT))
      .map(({ path }) => path);

    expect(pretenders).toEqual([]);
  });
});

/**
 * The basket routes (plans 0044 and 0045).
 *
 * The paths are written out here rather than compared against `BASKET_PATHS`, which the
 * links are built from, and that is forced rather than sloppy: this library **lazy
 * loads** `feature-shopping-lists`, so a static import of it is an eslint error even in
 * a spec, and it would be a real problem rather than a pedantic one, since naming the
 * constant here pulls those pages into the shell's initial payload.
 *
 * So the two are tied by these assertions instead: if somebody renames the constant,
 * the links move and these fail; if somebody renames the route, these fail. Either way
 * a rename cannot land half done, which is what matters, because a route path is the
 * one string that fails at neither compile time nor run time. A `routerLink` to a path
 * that does not exist simply does nothing when tapped, on a phone, in a shop.
 */
describe('the basket routes', () => {
  const paths = pages.map((route) => route.path);

  it('declares the history at the path the links are built from', () => {
    expect(paths).toContain('shopping-lists');
  });

  // Every non empty path comes before the front door, which the table-wide assertion
  // above already covers; this names it, so removing it is a failure rather than a
  // shorter list that still happens to be ordered.
  it('declares it before the front door', () => {
    expect(paths.indexOf('shopping-lists')).toBeLessThan(paths.indexOf(''));
  });

  // A basket is private and the listing resolves from the caller's own token. The
  // **basket** screen is the one that must not carry this guard, since a guest with no
  // account has to reach it by link; that route is `0044`'s.
  it('keeps the history behind the authenticated guard', () => {
    expect(
      pages.find((route) => route.path === 'shopping-lists')?.canActivate
    ).toEqual(SIGNED_IN);
  });

  it('keeps it lazy, like every other page', () => {
    expect(
      pages.find((route) => route.path === 'shopping-lists')?.loadComponent
    ).toBeDefined();
  });
});

/**
 * The bar at the bottom of the app (velista `0097`).
 *
 * Two things about it are properties of this table rather than of a component: which
 * screens ask for no chrome, and that the third tab's word is not read as a basket id.
 */
describe('the bottom bar', () => {
  const paths = pages.map((route) => route.path);

  /**
   * Section 4. Each of these is one task with one way out, and two of the three tabs
   * need an account.
   */
  const chromeless = [
    '',
    'auth/login',
    'auth/register',
    'auth/upgrade',
    'auth/verify',
    'auth/callback',
    'auth/forgot-password',
    'auth/reset-password',
    // Velista 0133: the two pages of a support session are dead ends on purpose.
    'auth/impersonate',
    'auth/support-ended',
    'join/:token',
    's/:secret',
    'lab/walk',
    // Velista 0123: the map needs the height, and Done is the way out.
    'shops/:locationId/walks/:walkId/edit',
    // Velista 0126: the same for recording, where Stop is the way out.
    'shops/:locationId/walks/:walkId/record',
    // Velista 0140: the catalog that chooses, and its two pickers. No bar of tabs
    // is one of the differences from the tab, and Close is the way out.
    'zones/:zoneId/lists/:listId/lines/:lineId/product',
    'zones/:zoneId/lists/:listId/lines/:lineId/product/supermarket',
    'zones/:zoneId/lists/:listId/lines/:lineId/product/categories',
    'zones/:zoneId/lists/:listId/lines/:lineId/product/categories/:parentSlug',
    // Velista 0146: the same page choosing the products of a line, and its pickers.
    'zones/:zoneId/lists/:listId/lines/:lineId/products',
    'zones/:zoneId/lists/:listId/lines/:lineId/products/supermarket',
    'zones/:zoneId/lists/:listId/lines/:lineId/products/categories',
    'zones/:zoneId/lists/:listId/lines/:lineId/products/categories/:parentSlug',
    // Velista 0172: the two documents, read by somebody who may have no account,
    // with the chevron as the way out.
    'privacy',
    'terms',
    // The 404, drawn inside the layout with no bar, like the front door.
    '**',
  ];

  it.each(chromeless)('draws no bar on "%s"', (path) => {
    expect(pages.find((route) => route.path === path)?.data?.[NAV_CHROME]).toBe(
      NO_NAV_CHROME
    );
  });

  /**
   * The other half, and the half that matters as the table grows: the bar is drawn
   * **unless something says otherwise**, which is the opposite of a page opting in. A
   * page added later carries no flag and therefore gets the bar, and a flag added by
   * accident fails here.
   */
  it('draws it on every other page', () => {
    const flagged = pages
      .filter((route) => route.data?.[NAV_CHROME] === NO_NAV_CHROME)
      .map((route) => route.path);

    expect(flagged.sort()).toEqual([...chromeless].sort());
  });

  /**
   * `current` is a word and `:basketId` is an id, so the word has to be offered
   * first. This is the collision `SHEET_SEGMENT` exists to prevent one level down, and
   * the basket's `canMatch` UUID guard is what keeps the pair unambiguous the other way
   * round.
   */
  it('declares the third tab before the basket id it would be read as', () => {
    expect(paths).toContain('shopping-lists/current');
    expect(paths.indexOf('shopping-lists/current')).toBeLessThan(
      paths.indexOf('shopping-lists/:basketId')
    );
  });

  it('demands an account for the third tab, and keeps it lazy', () => {
    const tab = pages.find((route) => route.path === 'shopping-lists/current');

    expect(tab?.canActivate).toEqual(SIGNED_IN);
    expect(tab?.loadComponent).toBeDefined();
  });

  it('gives the catalog tab a route to open', () => {
    const catalog = pages.find((route) => route.path === 'catalog');

    expect(catalog?.loadComponent).toBeDefined();
    expect(catalog?.canActivate).toEqual(SIGNED_IN);
    expect(paths.indexOf('catalog')).toBeLessThan(paths.indexOf(''));
  });

  /**
   * The category picker (velista `0119`): two pages under the tab, with its guards,
   * lazy, and with the bar, which a page carrying no flag gets.
   */
  it.each(['catalog/categories', 'catalog/categories/:parentSlug'])(
    'gives the picker page %s the tab guards and the bar',
    (path) => {
      const page = pages.find((route) => route.path === path);

      expect(page?.loadComponent).toBeDefined();
      expect(page?.canActivate).toEqual(SIGNED_IN);
      expect(page?.data?.[NAV_CHROME]).toBeUndefined();
      expect(page?.children).toBeUndefined();
    }
  );

  /**
   * A product is a page (velista `0134`, section 5). Under `catalog`, so the
   * Catalog tab stays lit, with the tab's guards and the bar.
   */
  it('gives a product a page of its own under the catalog', () => {
    const page = pages.find(
      (route) => route.path === 'catalog/products/:itemId'
    );

    expect(page?.loadComponent).toBeDefined();
    expect(page?.canActivate).toEqual(SIGNED_IN);
    expect(page?.data?.[NAV_CHROME]).toBeUndefined();
    expect(productPagePath('en', '', 'abc')).toBe('/en/catalog/products/abc');
    expect(paths.indexOf('catalog/products/:itemId')).toBeLessThan(
      paths.indexOf('')
    );
  });

  /**
   * The two sheets of velista `0134`, section 4, declared with `sheet()` under
   * `catalog`: which list the plus adds to, and what this visit added.
   */
  it('declares the two adding sheets over the catalog, with the fall guard', () => {
    const catalog = pages.find((route) => route.path === 'catalog');

    expect(catalog?.children?.map((route) => route.path)).toEqual([
      `${SHEET_SEGMENT}/${CATALOG_PATHS.addListSheet}`,
      `${SHEET_SEGMENT}/${CATALOG_PATHS.addedSheet}`,
    ]);
    for (const child of catalog?.children ?? []) {
      expect(child.loadComponent).toBeDefined();
      expect(child.canDeactivate).toHaveLength(1);
    }
  });

  /**
   * The heading of Similar products opens the same sheet of lists, over the
   * product's page, and its info button the sheet that says how they are sorted
   * (velista `0187`). Nothing else covers that page.
   */
  it('declares the sheet of lists and the sheet about the order over a product page', () => {
    const page = pages.find(
      (route) => route.path === 'catalog/products/:itemId'
    );

    expect(CATALOG_PATHS.orderInfoSheet).toBe('about-order');
    expect(page?.children?.map((route) => route.path)).toEqual([
      `${SHEET_SEGMENT}/${CATALOG_PATHS.addListSheet}`,
      `${SHEET_SEGMENT}/${CATALOG_PATHS.orderInfoSheet}`,
    ]);
    for (const child of page?.children ?? []) {
      expect(child.loadComponent).toBeDefined();
      expect(child.canDeactivate).toEqual([sheetFallGuard]);
    }
  });

  /**
   * The product sheet is gone from all four of its registrations, and from the
   * line page (section 8). No page path contains the `sheet` segment, so a
   * product cannot be reached as a sheet by any URL.
   */
  it('declares the product sheet nowhere', () => {
    const pathsUnder = (routes: readonly Route[], prefix = ''): string[] =>
      routes.flatMap((route) => {
        const path = `${prefix}/${route.path ?? ''}`;
        return [path, ...pathsUnder(route.children ?? [], path)];
      });

    expect(
      pathsUnder(AppShellRoutes).filter((path) =>
        path.endsWith(`${SHEET_SEGMENT}/products/:itemId`)
      )
    ).toEqual([]);
  });
});

describe('the setup (velista 0098)', () => {
  const setup = pages.find((route) => route.path === 'setup');
  const screens = setup?.children ?? [];

  it('has its five screens, in order', () => {
    expect(screens.map((route) => route.path)).toEqual([
      '',
      'name',
      'place',
      'shops',
      'done',
    ]);
  });

  it('draws no bar on any of them', () => {
    // The bar reads the deepest activated route, and these children sit below a
    // parent with a component, so each one says it for itself.
    expect(screens).toHaveLength(5);
    for (const screen of screens) {
      expect(screen.data?.[NAV_CHROME]).toBe(NO_NAV_CHROME);
    }
  });

  it('gives each screen its own title', () => {
    for (const screen of screens) {
      expect(screen.title).toBeDefined();
    }
  });

  it('demands an account, and does not send the setup to itself', () => {
    expect(setup?.canActivate).toEqual([authenticatedGuard]);
  });

  it('is lazy, and declared before the front door', () => {
    const paths = pages.map((route) => route.path);

    expect(setup?.loadComponent).toBeDefined();
    expect(paths.indexOf('setup')).toBeLessThan(paths.indexOf(''));
  });

  it('puts the setup guard on every page that demands an account', () => {
    const signedIn = pages.filter((route) =>
      route.canActivate?.includes(authenticatedGuard)
    );

    expect(signedIn.length).toBeGreaterThan(5);
    // First, and in this order. A page may add a guard of its own after them: a
    // shop's walks add `shopMapRecordGuard` (velista 0122).
    for (const page of signedIn) {
      expect(page.canActivate?.slice(0, 2)).toEqual(
        page.path === 'setup' ? [authenticatedGuard] : SIGNED_IN
      );
    }
  });
});

/**
 * The walk lab (recorder plan 0002, section 7). A test tool for one person on one
 * day, so everything true of it is about staying out of everybody else's way.
 */
describe('the walk lab', () => {
  const lab = pages.find((route) => route.path === 'lab/walk');

  it('is public, lazy, and needs no backend', () => {
    expect(lab).toBeDefined();
    expect(lab?.canActivate).toBeUndefined();
    expect(lab?.canMatch).toBeUndefined();
    expect(lab?.loadChildren).toBeDefined();
    expect(lab?.data?.[WORKS_WITHOUT_BACKEND]).toBe(true);
    expect(lab?.data?.[NAV_CHROME]).toBe(NO_NAV_CHROME);
  });

  it('is declared before the front door', () => {
    const paths = pages.map((route) => route.path);
    expect(paths.indexOf('lab/walk')).toBeLessThan(paths.indexOf(''));
  });

  /**
   * Linked from nowhere. Its address is typed or pasted, and no screen a shopper can
   * reach names it, so the only shipped files that may mention it are this route
   * table and the lab itself.
   */
  it('is linked from nowhere', () => {
    const root = resolve(__dirname, '../../../../..');
    const allowed = ['libs/velista/feature-shell/src/lib/routes.ts'];
    const offenders: string[] = [];

    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry !== 'node_modules' && entry !== 'feature-walk-lab') {
            walk(full);
          }
          continue;
        }
        // A spec is not a link, so only what ships is read.
        if (!/\.(ts|html|json)$/.test(entry) || entry.endsWith('.spec.ts')) {
          continue;
        }
        const path = relative(root, full).split(sep).join('/');
        if (allowed.includes(path)) {
          continue;
        }
        if (/lab\/walk/.test(readFileSync(full, 'utf8'))) {
          offenders.push(path);
        }
      }
    };
    walk(join(root, 'libs/velista'));
    walk(join(root, 'apps/velista/src'));

    expect(offenders).toEqual([]);
  });

  /**
   * A shop's page and its map (velista `0121`). Both public, the map before the
   * page it is a prefix of, and the section sheet addressed under the marker.
   */
  describe('the shop pages', () => {
    const shopPath = `${SHOP_PATHS.shop}/:locationId`;
    const mapPath = `${shopPath}/${SHOP_PATHS.map}`;
    const shop = pages.find((route) => route.path === shopPath);
    const map = pages.find((route) => route.path === mapPath);

    it('declares both, the map first, before the empty front door', () => {
      const paths = pages.map((route) => route.path);

      expect(shop).toBeDefined();
      expect(map).toBeDefined();
      expect(paths.indexOf(mapPath)).toBeLessThan(paths.indexOf(shopPath));
      expect(paths.indexOf(shopPath)).toBeLessThan(paths.indexOf(''));
    });

    it('guards neither, because a guest opens the map from a shared basket', () => {
      expect(shop?.canActivate).toBeUndefined();
      expect(map?.canActivate).toBeUndefined();
      expect(map?.canMatch).toBeUndefined();
    });

    it('offers the section sheet over the map, and keeps all three lazy', () => {
      const [section] = sheetsOf(mapPath);

      expect(section?.path).toBe(
        `${SHEET_SEGMENT}/${SHOP_PATHS.sections}/:sectionId`
      );
      expect(section?.canDeactivate).toEqual([sheetFallGuard]);
      expect(section?.loadComponent).toBeDefined();
      expect(map?.loadComponent).toBeDefined();
      expect(shop?.loadComponent).toBeDefined();
      expect(shop?.children).toBeUndefined();
    });

    // Velista 0129: an area with no known section, and a note, open too.
    it('offers the place sheet of an area and of a note over the map', () => {
      expect(sheetsOf(mapPath).map((route) => route.path)).toEqual([
        `${SHEET_SEGMENT}/${SHOP_PATHS.sections}/:sectionId`,
        `${SHEET_SEGMENT}/${SHOP_PATHS.areas}/:areaId`,
        `${SHEET_SEGMENT}/${SHOP_PATHS.notes}/:noteId`,
      ]);
      for (const route of sheetsOf(mapPath)) {
        expect(route.canDeactivate).toEqual([sheetFallGuard]);
      }
    });
  });

  describe('the walks of a shop', () => {
    const walks = `${SHOP_PATHS.shop}/:locationId/${SHOP_PATHS.walks}`;
    const walk = `${walks}/:walkId`;
    const paths = {
      list: walks,
      settings: `${walks}/${SHOP_PATHS.settings}`,
      history: walk,
      rewind: `${walk}/${SHOP_PATHS.rewind}`,
      edit: `${walk}/${SHOP_PATHS.edit}`,
      record: `${walk}/${SHOP_PATHS.record}`,
    };
    /** The settings page a walk had before velista 0129, now a redirect. */
    const walkSettings = `${walk}/${SHOP_PATHS.settings}`;
    const find = (path: string) => pages.find((route) => route.path === path);
    const order = pages.map((route) => route.path);

    it('declares every page, each before anything that would swallow it', () => {
      for (const path of Object.values(paths)) {
        expect(find(path)).toBeDefined();
      }
      expect(order.indexOf(paths.settings)).toBeLessThan(
        order.indexOf(paths.history)
      );
      expect(order.indexOf(paths.rewind)).toBeLessThan(
        order.indexOf(paths.history)
      );
      expect(order.indexOf(walkSettings)).toBeLessThan(
        order.indexOf(paths.history)
      );
      expect(order.indexOf(paths.edit)).toBeLessThan(
        order.indexOf(paths.history)
      );
      expect(order.indexOf(paths.record)).toBeLessThan(
        order.indexOf(paths.history)
      );
      expect(order.indexOf(paths.history)).toBeLessThan(
        order.indexOf(paths.list)
      );
      expect(order.indexOf(paths.list)).toBeLessThan(
        order.indexOf(`${SHOP_PATHS.shop}/:locationId`)
      );
    });

    it('lets nobody without shopMap.record reach any of them', () => {
      for (const path of Object.values(paths)) {
        expect(find(path)?.canActivate).toEqual([
          authenticatedGuard,
          setupGuard,
          shopMapRecordGuard,
        ]);
      }
    });

    it('reads a walk id only where a uuid stands', () => {
      for (const path of [
        paths.history,
        paths.rewind,
        paths.edit,
        paths.record,
      ]) {
        expect(find(path)?.canMatch).toEqual([walkIdGuard]);
      }
    });

    it('puts one sheet over the list, and the resume warning and the delete question over the walk', () => {
      expect(sheetsOf(paths.list).map((route) => route.path)).toEqual([
        `${SHEET_SEGMENT}/${SHOP_PATHS.newWalk}`,
      ]);
      expect(sheetsOf(paths.history).map((route) => route.path)).toEqual([
        `${SHEET_SEGMENT}/${SHOP_PATHS.resume}`,
        `${SHEET_SEGMENT}/${SHOP_PATHS.deleteWalk}`,
      ]);
      expect(sheetsOf(paths.settings)).toEqual([]);
      expect(sheetsOf(paths.rewind)).toEqual([]);
    });

    // Velista 0129: one page per walk. The old settings URL leads to it, and
    // so does the old URL of the delete sheet, which a prefix redirect keeps.
    it('redirects a walk’s old settings page to the walk', () => {
      const old = find(walkSettings);

      expect(old?.redirectTo).toBe(walk);
      expect(old?.pathMatch).toBeUndefined();
      expect(old?.loadComponent).toBeUndefined();
      // Angular refuses `redirectTo` beside `canMatch` or `canActivate`
      // (NG04014), and the refusal takes the whole router with it.
      expect(old?.canMatch).toBeUndefined();
      expect(old?.canActivate).toBeUndefined();
      expect(find(walk)?.canMatch).toEqual([walkIdGuard]);
      expect(find(paths.settings)?.loadComponent).toBeDefined();
    });

    // Velista 0123: editing by hand, with one area's sheet over it, and
    // velista 0129: one mark's sheet beside it.
    it('puts the area and mark sheets over the edit page and asks before leaving it', () => {
      expect(sheetsOf(paths.edit).map((route) => route.path)).toEqual([
        `${SHEET_SEGMENT}/${SHOP_PATHS.areas}/:areaId`,
        `${SHEET_SEGMENT}/${SHOP_PATHS.marks}/:markId`,
      ]);
      expect(sheetsOf(paths.edit)[1].data?.[WORKS_WITHOUT_BACKEND]).toBe(true);
      expect(sheetsOf(paths.edit)[1].data?.[NAV_CHROME]).toBe(NO_NAV_CHROME);
      expect(find(paths.edit)?.canDeactivate).toEqual([unsavedWalkGuard]);
      // A failed save must not bring the connection screen, whose reload would
      // throw the unsent edits away.
      expect(find(paths.edit)?.data?.[WORKS_WITHOUT_BACKEND]).toBe(true);
      expect(sheetsOf(paths.edit)[0].data?.[WORKS_WITHOUT_BACKEND]).toBe(true);
      expect(sheetsOf(paths.edit)[0].data?.[NAV_CHROME]).toBe(NO_NAV_CHROME);
    });

    // Velista 0126: recording, with the same area sheet over it for editing
    // while walking, and the same question before leaving.
    it('puts the area and mark sheets over the recording page and asks before leaving it', () => {
      expect(sheetsOf(paths.record).map((route) => route.path)).toEqual([
        `${SHEET_SEGMENT}/${SHOP_PATHS.areas}/:areaId`,
        `${SHEET_SEGMENT}/${SHOP_PATHS.marks}/:markId`,
      ]);
      expect(sheetsOf(paths.record)[1].data?.[WORKS_WITHOUT_BACKEND]).toBe(
        true
      );
      expect(find(paths.record)?.canDeactivate).toEqual([unsavedWalkGuard]);
      expect(find(paths.record)?.data?.[WORKS_WITHOUT_BACKEND]).toBe(true);
      expect(sheetsOf(paths.record)[0].data?.[WORKS_WITHOUT_BACKEND]).toBe(
        true
      );
    });
  });
});

/**
 * The 404 is drawn inside `AppLayout`. It used to be the catch-all beside the layout,
 * where no `--app-*` token resolves, so the page drew with no theme, no spacing and
 * under the status bar (found on the Android build). The catch-all beside the layout
 * stays, because the guard needs a child that matches a URL with no segment at all.
 */
describe('the 404', () => {
  @Component({
    selector: 'lib-layout-stand-in',
    imports: [RouterOutlet],
    template: '<router-outlet />',
  })
  class LayoutStandIn {}

  @Component({ selector: 'lib-not-found-stand-in', template: '' })
  class NotFoundStandIn {}

  /**
   * The table's own matching, with nothing that needs the app to run it: every guard,
   * resolver and lazy chunk is dropped, and the two components this asks about are
   * swapped for stand ins. What is kept is paths, matchers and nesting, without
   * `canMatch`, so this answers which route a URL reaches by its shape alone.
   */
  function matchingOnly(routes: readonly Route[]): Route[] {
    return routes.map((route) => {
      const component =
        route.component === AppLayout
          ? LayoutStandIn
          : route.path === '**'
            ? NotFoundStandIn
            : route.component || route.loadComponent
              ? Blank
              : undefined;
      const children = route.children
        ? matchingOnly(route.children)
        : route.loadChildren
          ? []
          : undefined;

      return {
        ...(route.path !== undefined ? { path: route.path } : {}),
        ...(route.matcher ? { matcher: route.matcher } : {}),
        ...(route.pathMatch ? { pathMatch: route.pathMatch } : {}),
        ...(route.redirectTo !== undefined
          ? { redirectTo: route.redirectTo }
          : {}),
        ...(component ? { component } : {}),
        ...(children ? { children } : {}),
      };
    });
  }

  /** The components from the root down to the page a URL activates. */
  async function drawnFor(url: string): Promise<unknown[]> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideRouter(matchingOnly(AppShellRoutes))],
    });
    const router = TestBed.inject(Router);

    await router.navigateByUrl(url);

    const drawn: unknown[] = [];
    let node: ActivatedRouteSnapshot | null = router.routerState.snapshot.root;
    while (node) {
      if (node.routeConfig?.component) drawn.push(node.routeConfig.component);
      node = node.firstChild;
    }
    return drawn;
  }

  it('is the last page under the layout, with no bar', async () => {
    const last = pages[pages.length - 1];

    expect(localeRoute?.component).toBe(AppLayout);
    expect(last.path).toBe('**');
    expect(await last.loadComponent?.()).toBe(NotFoundPage);
    expect(last.data?.[NAV_CHROME]).toBe(NO_NAV_CHROME);
  });

  it('keeps the catch-all beside the layout that keeps the guard reachable', () => {
    expect(AppShellRoutes[0].children?.map((route) => route.path)).toEqual([
      ':locale',
      '**',
    ]);
  });

  it('draws an unknown path that carries a locale inside the layout', async () => {
    expect(await drawnFor('/en/does-not-exist')).toEqual([
      LayoutStandIn,
      NotFoundStandIn,
    ]);
    expect(await drawnFor('/es/zones/nope/deeper')).toEqual([
      LayoutStandIn,
      NotFoundStandIn,
    ]);
  });

  it('leaves the front door and the pages to themselves', async () => {
    expect(await drawnFor('/en')).toEqual([LayoutStandIn, Blank]);
    expect(await drawnFor('/en/home')).toEqual([LayoutStandIn, Blank]);
    // A sheet over the front door stays the front door's, not the catch-all's.
    expect(await drawnFor('/en/sheet/zones/new')).toEqual([
      LayoutStandIn,
      Blank,
      Blank,
    ]);
  });

  it('sends a URL with no segment at all to the catch-all beside the layout', async () => {
    expect(await drawnFor('/')).toEqual([NotFoundStandIn]);
  });
});

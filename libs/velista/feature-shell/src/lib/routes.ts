import { inject, provideEnvironmentInitializer } from '@angular/core';
import { type Route } from '@angular/router';
import {
  localeGuard,
  localizedTitle,
  rerunOnLocaleSegmentChange,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BasketChangeStore,
  BasketSocket,
  BasketStore,
  BasketViewStore,
  ListViewStore,
  TripStore,
  type ProductPickKind,
} from '@portfolio/velista/data-access';
import {
  CATALOG_PATHS,
  CATALOG_PICK_DATA,
  NAV_CHROME,
  NO_NAV_CHROME,
  READ_BEFORE_TERMS,
  RENDERS_WHILE_CONNECTING,
  SHEET_SEGMENT,
  sheetFallGuard,
  WORKS_WITHOUT_BACKEND,
} from '@portfolio/velista/platform';
import { APP_DEFAULT_LOCALE, APP_KEY, AppLayout } from '@portfolio/velista/ui';
import {
  anonymousOnlyGuard,
  authenticatedGuard,
  guestOnlyGuard,
} from './auth-guards';
import { catalogPickLeaveGuard } from './catalog-pick-guards';
import { leavePageWhenSessionRefused } from './session-refused';
import { setupGuard } from './setup-guard';
import {
  shopMapRecordGuard,
  unsavedWalkGuard,
  walkIdGuard,
} from './shop-map-guards';
import { APP_USABLE_LOCALES } from './usable-locales';
import {
  basketIdGuard,
  listIdGuard,
  zoneIdGuard,
  zoneMemberGuard,
  zoneStaffGuard,
} from './zone-guards';

/**
 * This app's route table. `appRootRoute` in `apps/velista` lazy loads it below the mount.
 *
 * Every page renders inside `AppLayout`, the parent route that owns the app's own
 * chrome and its theme token scope (plan 0001, the extraction contract, items 1
 * and 4). `localeGuard` owns the locale segment below this app's mount: it settles a
 * supported, canonical locale before anything here renders, inserting one when the URL
 * carries none and replacing one this app does not support (plan 0005 D6).
 *
 * The route table from plan 0001, section 6.2, is filled in as each page plan
 * lands. `settings` is the last one outstanding, and it is deliberately **not** folded
 * into `account`: its access is Any and `account`'s is Authenticated, so theme and
 * language would go behind `authenticatedGuard` and an anonymous visitor reading the
 * front door in the wrong language would have no way to change it (plan 0015,
 * section 4.5). Paths keep the word `zones` even though the interface says group
 * (rule N2): the translation layer renames the word, the code never does.
 *
 * The export is named for its role, not for the product, so a rename stays a data
 * edit (rule N1); the `@portfolio/velista/feature-shell` path already scopes it.
 */
/**
 * The edit page of velista `0123` and the sheet over it: no bar, and no
 * connection screen over a failed save (see that route).
 */
const editMapData = {
  [NAV_CHROME]: NO_NAV_CHROME,
  [WORKS_WITHOUT_BACKEND]: true,
};

/**
 * Mark a route as drawn in a `SheetShell`, which is a fact about the route and not
 * only about the component.
 *
 * Rule E1 makes a sheet a child route, so every way out of one is a navigation and the
 * router destroys the panel on the frame it decides. `SheetShell` can hold that back
 * for the exits that start inside it (Cancel, the scrim, Escape), and for nothing else:
 * the back button, the back gesture and a submit that leaves for another page all
 * changed the route first, so the panel vanished instead of falling. On a phone the
 * back gesture *is* how a bottom sheet is closed, which is what made the two entry
 * sheets read as having no close animation at all.
 *
 * `sheetFallGuard` is what holds the navigation open long enough to draw the fall, and
 * it belongs on the route because that is the only hook that runs before the component
 * is destroyed. Stamped by this helper rather than written out twelve times, so a sheet
 * added later cannot quietly be the one that skips it; `routes.spec.ts` asserts that
 * every route with a panel carries it.
 *
 * ## It also stamps the URL
 *
 * A sheet is addressed `<the covered page's URL>/sheet/<what it is about>`, and this
 * is where the marker is put on, for the reason the guard is put on here: the rule is
 * worth nothing if one route can be written without it. So the table below declares
 * what a sheet is **about**, `lines/:lineId/comments`, and the path that reaches it is
 * `sheet/lines/:lineId/comments`. `SHEET_SEGMENT` carries the argument for the rule, and
 * `sheetSegments` is the other half of it, used by everything that opens one.
 *
 * The prefix is what stops a sheet and a page competing for one URL. Before it, the
 * list page's line sheets sat below `lines/:lineId`, which is the line page's own URL,
 * so the line page was offered all of them first and the delete confirm over the list
 * resolved to the line page instead. See `SHEET_SEGMENT` for that account in full.
 */
function sheet(route: Route): Route {
  const about = route.path ?? '';

  return {
    ...route,
    path: about === '' ? SHEET_SEGMENT : `${SHEET_SEGMENT}/${about}`,
    canDeactivate: [sheetFallGuard],
  };
}

/**
 * The privacy policy and the terms as sheets over a credential form (velista `0173`,
 * target 6, D5), so nothing typed into the form is lost.
 *
 * Through `sheet()` like every other sheet, so each is addressed under the marker and
 * carries the fall guard. The bar stays away, as on the form below. Each is a page to
 * read before accepting, so the prompt of the terms stands down over it.
 */
function legalSheets(): Route[] {
  return (['privacy', 'terms'] as const).map((document) =>
    sheet({
      path: document,
      data: {
        document,
        [NAV_CHROME]: NO_NAV_CHROME,
        [READ_BEFORE_TERMS]: true,
      },
      loadComponent: () =>
        import('@portfolio/velista/feature-legal').then((m) => m.LegalSheet),
    })
  );
}

/**
 * The catalog opened to choose for a line, and its two pickers: one product
 * (velista `0140`, section 3; `0146`, section 2) under `product`, or the whole set
 * of the line (`0146`, section 3) under `products`, the path the products page of
 * the line had.
 *
 * **A page and not a sheet**, so it is addressed under the line and never under
 * the `sheet` marker: a page cannot take one (velista `0140`, review point 1). The
 * path is the one velista `0146` gives the same page.
 *
 * It is the catalog tab's own component, told by its data what it chooses. The
 * supermarket and the category pickers are declared again under it rather than
 * under the tab, so each comes back to the page that opened it with the line and
 * the mode intact (review point 2): a picker finds its opener by its own route.
 * None of the four draws the bar of tabs, which is one of the four differences
 * from the tab.
 *
 * The guards of the line's pages, because the page reads catalog prices, which
 * need an account, and names a line of a list. Which reader may change that line
 * is the caller's to decide, and the server's to refuse.
 *
 * The page that chooses a set asks before it is left with a change in it
 * (`0146`, section 4), which the back of the browser reaches only through a
 * guard. Its pickers carry none: going back from one to the page is not leaving.
 */
function productPickRoutes(kind: ProductPickKind): Route[] {
  const line = 'zones/:zoneId/lists/:listId/lines/:lineId';
  const page = `${line}/${
    kind === 'one' ? CATALOG_PATHS.pickOne : CATALOG_PATHS.pickSet
  }`;
  const data = { [CATALOG_PICK_DATA]: kind, [NAV_CHROME]: NO_NAV_CHROME };
  const guards: Pick<Route, 'canMatch' | 'canActivate'> = {
    canMatch: [zoneIdGuard, listIdGuard],
    canActivate: [authenticatedGuard, setupGuard],
  };
  return [
    {
      path: `${page}/${CATALOG_PATHS.categoryPicker}/:parentSlug`,
      ...guards,
      data,
      loadComponent: () =>
        import('@portfolio/velista/feature-catalog').then(
          (m) => m.CategoryChildrenPage
        ),
    },
    {
      path: `${page}/${CATALOG_PATHS.categoryPicker}`,
      ...guards,
      data,
      loadComponent: () =>
        import('@portfolio/velista/feature-catalog').then(
          (m) => m.CategoriesPage
        ),
    },
    {
      path: `${page}/${CATALOG_PATHS.supermarketPicker}`,
      ...guards,
      data,
      loadComponent: () =>
        import('@portfolio/velista/feature-catalog').then(
          (m) => m.CatalogSupermarketPage
        ),
    },
    {
      path: page,
      ...guards,
      ...(kind === 'set' ? { canDeactivate: [catalogPickLeaveGuard] } : {}),
      data,
      loadComponent: () =>
        import('@portfolio/velista/feature-catalog').then((m) => m.CatalogPage),
    },
  ];
}

/**
 * "Add to which list?" (velista `0134`, section 4.3), as a child of whichever page
 * offered it.
 *
 * It covers **two** pages: the catalog, whose line above the tab bar opens it, and a
 * product's page, whose heading of Similar products does. One function and not two
 * entries, for `entrySheetRoutes`' reason: the copies must not be able to drift.
 * Nothing differs between them, because the sheet reads the page it covers out of
 * its own route rather than being told.
 */
function addListSheetRoutes(): Route[] {
  return [
    sheet({
      path: CATALOG_PATHS.addListSheet,
      loadComponent: () =>
        import('@portfolio/velista/feature-catalog').then(
          (m) => m.AddListSheet
        ),
    }),
  ];
}

/**
 * The entry sheet, as a child of whichever page it covers (plan 0008, rule E1). It was
 * two until velista `0216` removed the sheet that asked for a join code: a group is
 * joined from its link, on the page `join/:token` draws.
 *
 * They are routes rather than a signal toggling a template branch, and the reason
 * that decides it is the Android back button: nothing was pushed onto the history
 * stack by a signal, so back would close the **app** rather than the sheet. As routes
 * the page beneath stays mounted and keeps its scroll, and the strings `LandingPage`
 * and `HomePage` were recording in `pendingRoutes` become one `routerLink` each.
 *
 * Both pages offer both actions, so this is one function called twice rather than four
 * entries written out: the two copies must not be able to drift, and the only thing
 * that differs between them is where Cancel goes back to.
 *
 * `zones` and not the word the interface uses, per rule N2 (plan 0001).
 */
function entrySheetRoutes(returnTo: 'landing' | 'home'): Route[] {
  return [
    sheet({
      path: 'zones/new',
      data: { returnTo },
      loadComponent: () =>
        import('@portfolio/velista/feature-entry').then(
          (m) => m.CreateGroupSheet
        ),
    }),
  ];
}

/**
 * Get shopping list, as a child of whichever page offered it (plan 0045, section 3.4).
 *
 * A sheet by rule E1, for the two entry sheets' reason exactly: it covers the page
 * without losing its scroll, and Android's back button dismisses it rather than
 * closing the app.
 *
 * It exists **twice**, once over the history and once over the third tab's own screen,
 * because both offer the action and a sheet has to cover the page it was opened from.
 * When it lived only under `home`, pressing Get shopping list on the history swapped
 * the page underneath for the dashboard on the way in and dropped somebody back on the
 * history on the way out, which reads as the app losing its place.
 *
 * One function called twice rather than two entries written out, for
 * `entrySheetRoutes`' reason: the two copies must not be able to drift, and the only
 * thing that differs between them is where Cancel goes back to.
 *
 * No guard beyond the page's own. Whether the caller may generate anything is decided
 * by what they hold `WRITE` on (backend `0051` section 2), which is not knowable
 * before the sources are read, so the sheet is where it is answered and not the route.
 *
 * **The dashboard's copy went with velista `0097`**, and the third tab's arrived in the
 * same change: home's bottom row was replaced by the app's own bar, so no control on
 * that page opens this any more, and the screen that offers Make my shopping list is
 * the tab. `returnTo` is still the only thing that differs, and it is still a path
 * rather than a name, so Cancel lands on the page the sheet was opened over.
 *
 * **Over a basket it is `parent`** (velista `0130`, section 6.1). The basket's menu
 * offers Create your shopping list, so the sheet covers both basket routes too, and
 * one of them has a parameter: `shopping-lists/:basketId` is a pattern and not a
 * path, so there is no string to hand over. `parent` says "the page under me", and
 * the sheet reads that page's address from its own parent route, which is the one
 * thing here that knows the id.
 *
 * **And over a basket it carries `authenticatedGuard` itself**, which is the one
 * exception to "no guard beyond the page's own". The history and the third tab
 * demand an account, so their copy inherits one. `shopping-lists/:basketId` demands
 * none, because a guest holding a share link is a participant there, and this sheet
 * composes a list for an account: the menu draws no row to it for a guest, but a
 * typed URL would still have constructed it. On a child route the guard's redirect
 * keeps everything above the sheet, so the guest lands on the basket they were
 * reading and not on the front door.
 */
function getListSheetRoutes(
  returnTo: 'shopping-lists' | 'shopping-lists/current' | 'parent'
): Route[] {
  return [
    sheet({
      path: 'get',
      data: { returnTo },
      ...(returnTo === 'parent' ? { canActivate: [authenticatedGuard] } : {}),
      loadComponent: () =>
        import('@portfolio/velista/feature-home').then((m) => m.GetListSheet),
    }),
  ];
}

/**
 * The sheets over the basket page, for both of the routes that draw it (velista
 * `0091`, section 2.2).
 *
 * One function and not two lists, because the two routes are one screen: a sheet
 * added later must not be able to exist over the basket reached by id and not
 * over the caller's own, which is exactly the drift two copies produce. Only
 * `finish` differs, and it differs by a rule rather than by taste.
 */
function basketSheetRoutes(options: { finish: boolean }): Route[] {
  return [
    // Rule E1: each sheet covers the page without losing it, and Android's
    // back button dismisses it. None is guarded but `get`, because which of
    // them a caller may **use** is decided from the caller's own facts by the
    // page, and the server refuses the rest regardless of what is drawn.
    // Addressed by the **row key** since velista `0090`: a basket stores
    // no lines, so there is nothing here to address one by. The key is an
    // anchor line's id, and the sheet follows it when the anchor moves.
    sheet({
      path: 'rows/:rowKey/settle',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.SettleSheet
        ),
    }),
    // The detailed view of a row's lists (velista `0200`): what each list
    // asks for, and the change of its product. The settle sheet opens it, and
    // its back pops onto the settle sheet.
    sheet({
      path: 'rows/:rowKey/lists',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.RowListsSheet
        ),
    }),
    // The comments of every line of a row the reader can read, grouped by list
    // (velista `0212`). The comments part of the row's bar opens it. Unguarded
    // like its siblings: a guest who types the URL is told comments need an
    // account by the sheet itself, which asks the server nothing for them.
    sheet({
      path: 'rows/:rowKey/comments',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.RowCommentsSheet
        ),
    }),
    // Take another product for one list of a row, or for every list the reader
    // may change (velista `0140`, section 2). The detailed view opens both, and the
    // cheaper mark of a row the second. Which lines it may change is the sheet's
    // to decide, from the reader and the row, so neither carries a guard.
    sheet({
      path: 'rows/:rowKey/change/:lineId',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.ChangeSheet
        ),
    }),
    sheet({
      path: 'rows/:rowKey/change',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.ChangeSheet
        ),
    }),
    // There were three sheets about one line here and now there is one.
    // `lines/:lineId/list` went in velista `0068`, which folded the send
    // sheet into the units sheet, and `lines/:lineId/units` went in `0073`,
    // which folded the units sheet into the settle sheet itself: its rows
    // are drawn under the product, where the shopper already is, rather
    // than behind a second navigation nobody found.
    // What changed on the covered lists while somebody was shopping
    // (velista `0093`, section 6). A sheet over **both** basket routes,
    // because a basket follows its lists whichever way it was opened.
    //
    // Unguarded like its siblings: every participant may read it, a guest
    // included, and what a guest is served is redacted by the server rather
    // than by a guard here. It reads and writes nothing except the
    // acknowledgement, which the page decides and not this route.
    sheet({
      path: 'changes',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.ChangesSheet
        ),
    }),
    sheet({
      path: 'people',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.PeopleSheet
        ),
    }),
    sheet({
      path: 'share',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.ShareSheet
        ),
    }),
    // The basket's menu (velista `0130`, section 6.1): the people, the history,
    // a new shopping list and finish, as rows. A sheet and a child route like
    // the ones its rows lead to, so Android's back button closes it. Which rows
    // it draws is decided from the reader's own facts, like every control here.
    sheet({
      path: 'more',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.MoreSheet
        ),
    }),
    // Create your shopping list, which the menu offers. The same sheet the
    // history and the third tab carry, covering the basket it was opened over:
    // `parent` is how Cancel finds that basket on a route with an id in it.
    // The one guarded sheet here: it composes for an account, and a guest
    // reaches this page without one. See `getListSheetRoutes`.
    ...getListSheetRoutes('parent'),
    // Ending the trip, confirmed (velista `0057`). Unguarded like its
    // siblings: the control that reaches it is the owner's alone, drawn
    // from the page's own facts, and the account authenticated route
    // behind it is what actually refuses anybody else.
    //
    // **The one sheet the two basket routes do not share.** A `LIVE` basket
    // is never finished (backend `0130`, section 3), so the route that
    // would end it must not exist: a page that draws no control to reach a
    // URL still leaves the URL, and this one would ask somebody to end a
    // trip that has no end.
    ...(options.finish
      ? [
          sheet({
            path: 'finish',
            loadComponent: () =>
              import('@portfolio/velista/feature-shopping-lists').then(
                (m) => m.FinishSheet
              ),
          }),
        ]
      : []),
    // Ordering, grouping and narrowing the lines (velista `0075`). A sheet
    // rather than a menu on the page, because it holds four groups of
    // controls and one of them is a list of households.
    //
    // It is the first sheet over this page that is about the **screen**
    // rather than about the basket, which is why it reads `BasketViewStore`
    // and never `BasketStore`: it sets what is drawn and writes nothing.
    // Which shop the prices come from (velista `0078`). A sheet of its
    // own rather than a third radio group on the sheet below, because a
    // profile can hold fifty shops and a flat list of them is a wall.
    //
    // A **sibling** of the filter sheet and not its child, although its
    // path reads like one: the two replace each other with `leaveTo`, so
    // neither is ever drawn over the other, and a nested route would put
    // the filter sheet's panel behind this one on the way in. The path
    // says what the sheet is about, which is the shop the filter sets.
    //
    // Declared **before** `filter`, which is the ordering rule the basket
    // and its history already follow above: a childless route declines a
    // URL it cannot consume whole, so the pair is unambiguous either way,
    // and putting the longer path first makes that a decision rather than
    // a piece of luck about how the router backtracks.
    sheet({
      path: 'filter/shop',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.ShopPickerSheet
        ),
    }),
    sheet({
      path: 'filter',
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.FilterSheet
        ),
    }),
    // The first buy of a trip asks where the person is (velista `0141`). The
    // shop picker of the filter in its asking mode, which `data.shopAsk` turns
    // on: "No shop", "Don't ask again", and a way out to the basket rather than
    // to the filter. The buy that opened it waits in the page's `HeldBuy`; a cold
    // load of this URL has none, and an answer here only chooses the shop.
    sheet({
      path: 'shop',
      data: { shopAsk: true },
      loadComponent: () =>
        import('@portfolio/velista/feature-shopping-lists').then(
          (m) => m.ShopPickerSheet
        ),
    }),
  ];
}

/**
 * The four confirm sheets over a member's row (plan 0010, section 4.2).
 *
 * One component and four entries rather than four components: everything except the
 * copy and the request is identical. And four entries rather than one that reads the
 * action out of the URL, because a route's `data` is something `routes.spec.ts` can
 * assert about, while a segment parsed inside a component is not.
 *
 * All four are children of the members screen, so the sheet covers the row it is about
 * and the back button dismisses it (rule E1, plan 0008).
 */
function memberActionRoutes(): Route[] {
  return (['remove', 'ban', 'transfer', 'rename'] as const).map((action) =>
    sheet({
      path: `:membershipId/confirm/${action}`,
      data: { action },
      // Renaming is the one an ordinary member may reach, on their own row, so it is
      // guarded as a member rather than as staff (section 5.4). The other three are
      // staff only, and core refuses everybody else regardless of what is drawn.
      canActivate: [action === 'rename' ? zoneMemberGuard : zoneStaffGuard],
      loadComponent: () =>
        import('@portfolio/velista/feature-zones').then(
          (m) => m.MemberActionSheet
        ),
    })
  );
}

/**
 * The five sheets over the list page (plan 0012 section 4.2, velista 0043 section 5.1).
 *
 * Every one is a route and not a template flag, which is rule E1 from `0008`
 * unchanged: each covers the page without losing it, and Android's back button has to
 * dismiss it.
 *
 * **Changing a line's quantity is deliberately not among them and never will be.** It
 * is the gesture the screen is built around, it happens under a thumb, and a sheet
 * would put a navigation and a dismissal around a number somebody is stepping. What
 * used to be said in this place about ticking off is the same rule about a different
 * gesture: the primary act on this page is never a route.
 *
 * The detail sheet is new and is what a **tap** opens now. It earns a route twice over:
 * it covers the page like the rest, and it is where a purchase is recorded, which is a
 * deliberate act somebody should be able to back out of with the back button.
 *
 * No guards here. Which of these a caller may **use** is decided by the page from the
 * caller's own facts, and it cannot be decided by a guard at all: there is no
 * `GET /v1/lists/:id/access` and `ListView` carries no role for the caller, so whether
 * somebody may write to a list is not knowable before a write is attempted
 * (section 5.5). Core re-resolves the permission on every request regardless, so a
 * guard passing has never meant a write will be allowed.
 */
function listSheetRoutes(): Route[] {
  return [
    sheet({
      // What a tap on a row opens (velista plan 0043, section 5.1), reached at
      // `…/lists/:listId/sheet/lines/:lineId/detail`.
      //
      // `detail` can be the leaf again because the marker in front of it is what says
      // this is a panel. The word had to be given up for a while: the sheet was at
      // `lines/:lineId/detail` and the line page at the bare `lines/:lineId`, so the
      // one screen that exists to be linked to was the one no word named, and `detail`
      // sat on the panel while reading as the details of the line. With the two in
      // separate namespaces neither has to be renamed to stay out of the other's way,
      // and each takes the word that describes it.
      //
      // No guard, like the others here: whether this caller may record a purchase is
      // decided inside it from the same abilities the page uses, and opening it to read
      // a history is something anybody holding `READ` may do.
      //
      // It is also where a line is edited, and where its comments and its delete are
      // opened from, since velista plan 0083 deleted the row's menu and the edit sheet
      // at `lines/:lineId/edit`.
      path: 'lines/:lineId/detail',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then(
          (m) => m.LineDetailSheet
        ),
    }),
    sheet({
      // What a row of a trip opens (velista 0222): what that trip did to the line,
      // reached at `…/lists/:listId/sheet/trips/:kind/:tripId/lines/:lineId`, with
      // `kind` as the gateway spells it, `basket` or `session`.
      path: 'trips/:kind/:tripId/lines/:lineId',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then((m) => m.TripBuySheet),
    }),
    sheet({
      // Approved member, readers included: `comment.add` requires only
      // `requireApproved` on the zone, not write access on the list.
      path: 'lines/:lineId/comments',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then((m) => m.CommentsSheet),
    }),
    sheet({
      // Which root category a line with no product is in (velista `0225`), opened by
      // the detail sheet. No guard, like the others here: the sheet closes by itself
      // for a line with a product and for a reader who may not write the list.
      path: 'lines/:lineId/category',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then(
          (m) => m.LineCategorySheet
        ),
    }),
    sheet({
      // Every how long the list remembers a line, and with how much (velista `0231`),
      // opened by the detail sheet, which it goes back to. A reader sees it disabled.
      path: 'lines/:lineId/reminder',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then(
          (m) => m.LineReminderSheet
        ),
    }),
    sheet({
      path: 'lines/:lineId/confirm/delete',
      // Opened by the detail sheet, which it pops back to after the delete; that sheet
      // then closes itself (velista plan 0083, section 6). The line page's copy of this
      // route has no such sheet under it, and leaves for the list instead.
      data: { popsAfterDelete: true },
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then(
          (m) => m.DeleteLineSheet
        ),
    }),
    sheet({
      // Rename, share and delete. All three are `requireManage`, which is a different
      // rule from the write access that gates lines: the list's creator, a zone admin,
      // or the owner. The sheet itself decides what to draw from `myRole`.
      path: 'settings',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then(
          (m) => m.ListSettingsSheet
        ),
    }),
    sheet({
      // The order and the category view (velista `0082`, section 4). It sets
      // `ListViewStore`, which the list route provides, and every change applies at
      // once, as the basket's filter sheet does.
      path: 'filter',
      loadComponent: () =>
        import('@portfolio/velista/feature-lists').then(
          (m) => m.ListFilterSheet
        ),
    }),
  ];
}

/**
 * The setup's five screens, below its layout (velista `0098`, section 2).
 *
 * Each step's heading is also its document title (section 9), so each route names the
 * same key its page draws in its `h1`.
 */
function setupRoutes(): Route[] {
  const load = () => import('@portfolio/velista/feature-setup');
  const noChrome = { [NAV_CHROME]: NO_NAV_CHROME };

  return [
    {
      path: '',
      pathMatch: 'full',
      title: localizedTitle('setup.welcome.title'),
      data: noChrome,
      loadComponent: () => load().then((m) => m.WelcomePage),
    },
    {
      path: 'name',
      title: localizedTitle('setup.name.title'),
      data: noChrome,
      loadComponent: () => load().then((m) => m.NameStep),
    },
    {
      path: 'place',
      title: localizedTitle('setup.place.title'),
      data: noChrome,
      loadComponent: () => load().then((m) => m.PlaceStep),
    },
    {
      path: 'shops',
      title: localizedTitle('setup.shops.title'),
      data: noChrome,
      loadComponent: () => load().then((m) => m.ShopsStep),
    },
    {
      path: 'done',
      title: localizedTitle('setup.done.title'),
      data: noChrome,
      loadComponent: () => load().then((m) => m.DonePage),
    },
  ];
}

export const AppShellRoutes: Route[] = [
  {
    /**
     * The app's mount, and the guard that settles its locale (plan 0003).
     *
     * `AppLayout` moves down to the `:locale` child so the chrome renders *after*
     * the language it displays has been decided. This route is componentless and
     * exists to carry the guard, the title and the readiness resolve, which are
     * decided once for the app rather than repeated by every page ever added.
     */
    path: '',
    // The app's translations are **not** installed here any more. They moved up to
    // `app-providers.ts`, because `gatewayInterceptor` injects `RokuTranslatorService`
    // for its `Accept-Language` header and a functional interceptor resolves from the
    // injector that declares `provideHttpClient`. That injector is the app's, one
    // level above this route, and a route's providers are invisible looking up, so
    // every gateway request threw `NG0201`. The full account is on the provider itself.
    //
    // What plan 0006 section 3 was protecting still holds: the providers sit above
    // every page, and the mounted app and the standalone bootstrap get them the same
    // way, since both enter through `app-providers.ts`. Only the injector changed, and
    // it moved in the direction that has more above it rather than less.
    canActivate: [localeGuard],
    // A session the server refuses in the middle of a page leaves that page at once,
    // through the page's own `authenticatedGuard`, instead of on the next tap. Here
    // because this route's injector exists for as long as any page of the app does,
    // and `feature-shell` is the library that owns the guard.
    providers: [provideEnvironmentInitializer(leavePageWhenSessionRefused)],
    // The locale is the `:locale` child's param, so a history move from `/en` to
    // `/es` changes nothing on this route and the default would not re-run the guard
    // (rokutranslator plan 0006). This re-runs it when the locale segment changes and
    // for nothing else, so a list or line id change does not.
    runGuardsAndResolvers: rerunOnLocaleSegmentChange,
    // No page of this app is created until its strings have arrived (plan 0006,
    // section 4). On the parent, so it is decided once for the app rather than
    // repeated by every page ever added, and after the locale guard: Angular runs a
    // route's `canActivate` to completion before its `resolve`, so the locale is
    // already settled and this can only ever wait for the language it will render.
    //
    // The observable is handed to the router as it is, with no `firstValueFrom` and no
    // timeout, and both omissions are the contract rather than an oversight. `loaded$`
    // emits **exactly one** value and then completes, in the failure case as well as
    // the success case (rokutranslator 0004, Problem 3), so the router's own `take(1)`
    // is all the unwrapping it needs and a rejected loader still activates the route,
    // at worst with keys for the namespace that failed. A timeout would trade that
    // determinism for a build that renders text on a fast machine and keys on a slow
    // one, with nothing in the source saying which. Being a `ReplaySubject(1)`, every
    // navigation after the first resolves from the buffer and costs nothing.
    // This app's own title, from this app's own translator (plan 0005 D10). The
    // shell used to set it through a `titleNs` in its route data naming velista's
    // namespace; with a translator per app the shell has none to look it up in.
    title: localizedTitle('app-title'),
    resolve: { translationsReady: () => inject(RokuTranslatorService).loaded$ },
    data: {
      appKey: APP_KEY,
      supportedLocales: APP_USABLE_LOCALES,
      defaultLocale: APP_DEFAULT_LOCALE,
    },
    // **Every route with a non empty path comes before the `''` front door**, and a
    // spec fails the moment that stops being true (plan 0008, section 4.1.1). The one
    // route after it is the `**` catch-all, which has to be last for the opposite
    // reason: it matches everything, the empty remainder included.
    //
    // Giving the front door children turned it from a terminal route into a prefix.
    // Its path is `''`, so it consumes no segments and then offers `zones/new` to
    // whatever is left, which is the same shape `0001` section 6.1 documents in the
    // shell: an empty path route swallows the segments meant for its siblings. The
    // order makes the question moot, and it is cheaper to assert once than to test
    // every route against every other. `zones/:zoneId`, when it lands, would be
    // shadowed by `zones/new` if it were ever appended after this.
    children: [
      {
        /**
         * The locale, which this app now owns rather than inheriting from a
         * `:locale` route the shell kept on everybody's behalf.
         *
         * `AppLayout` hangs here rather than on the parent so the chrome is created
         * below the guard, in the language the guard just settled.
         */
        path: ':locale',
        component: AppLayout,
        children: [
          {
            // The dashboard (plan 0003). Its guard also carries what `selectHomeState`'s
            // anonymous branch used to, and earlier: nothing here is constructed, and no
            // request is fired, on behalf of somebody who is not signed in.
            //
            // Both routes stay lazy, so the shell's initial payload carries the layout and
            // the locale guard but neither page, and a visitor downloads the one screen
            // they are actually shown. That was the split's whole point and it only starts
            // paying once there are two of them, which there now are.
            path: 'home',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-home').then((m) => m.HomePage),
            // The two entry sheets, and **not** Get shopping list any more (velista
            // `0097`, section 6). The button that opened it was in home's bottom row,
            // and that row went when the app's own bar took its place; the sheet is
            // offered by the third tab and by the history, which are the two screens
            // that now have a control for it. A sheet nothing can open is a URL that
            // draws a form over the wrong page.
            children: [
              ...entrySheetRoutes('home'),
              // A sign in link opened while another account is on this phone
              // (velista `0148`). The reset page comes here with the token held in
              // memory, never in this URL, and the sheet asks before anything is sent.
              sheet({
                path: 'recovery-link',
                loadComponent: () =>
                  import('@portfolio/velista/feature-auth').then(
                    (m) => m.RecoveryLinkSheet
                  ),
              }),
            ],
          },
          // The setup a new account walks through (velista `0098`). `setupGuard`, on
          // every signed in page, sends a fresh account here once per document.
          //
          // Pages and not sheets: a sheet covers a page that is still there, and there
          // is nothing behind this. Every one of the five says `chrome: 'none'`, on the
          // child itself, because the bar reads the deepest activated route and these
          // children do not inherit a parent with a component. The bar is a way out of a
          // screen, and these five are one task with one way out.
          //
          // No `setupGuard` here, which would send the setup to itself.
          {
            path: 'setup',
            canActivate: [authenticatedGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-setup').then(
                (m) => m.SetupLayout
              ),
            children: setupRoutes(),
          },
          // The credential flows (plan 0009). Routes and not sheets, because none of them
          // completes one field in place over a page that keeps its context: each has two
          // fields, its own alternative path at the bottom, and in two cases a Google
          // button, so each is a destination (section 4.1).
          //
          // The guards are rule C1, and between them they are the whole of rule C2: a
          // guest is barred from `register`, where a valid form would silently strand
          // every group they have, and steered to `upgrade`, which is the only path that
          // keeps them. Which person may see which screen is a property of the route,
          // where it is tested, rather than a branch in a template.
          {
            path: 'auth/login',
            canActivate: [anonymousOnlyGuard],
            data: { [NAV_CHROME]: NO_NAV_CHROME },

            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.SignInPage
              ),
            // The two documents over the form (velista `0173`).
            children: legalSheets(),
          },
          {
            path: 'auth/register',
            canActivate: [anonymousOnlyGuard],
            data: { [NAV_CHROME]: NO_NAV_CHROME },

            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.RegisterPage
              ),
            // The two documents over the form (velista `0173`).
            children: legalSheets(),
          },
          {
            path: 'auth/upgrade',
            canActivate: [guestOnlyGuard],
            data: { [NAV_CHROME]: NO_NAV_CHROME },

            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.UpgradePage
              ),
            // The two documents over the form (velista `0173`).
            children: legalSheets(),
          },
          {
            // Public, and it has to be: a confirmation link is opened wherever the mail
            // app happens to be, which is often a phone that has never signed in.
            path: 'auth/verify',
            // A link somebody must be able to finish before accepting the terms
            // (velista `0173`): the prompt stands down here.
            data: { [NAV_CHROME]: NO_NAV_CHROME, [READ_BEFORE_TERMS]: true },
            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.VerifyEmailPage
              ),
          },
          {
            // Asking for a reset link (velista `0148`). The guard `auth/login` carries,
            // because this is the way out of that page: somebody signed in changes
            // their password from the account page, which asks with their own address.
            path: 'auth/forgot-password',
            canActivate: [anonymousOnlyGuard],
            data: { [NAV_CHROME]: NO_NAV_CHROME },
            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.ForgotPasswordPage
              ),
          },
          {
            // Public, as `auth/verify` is: the link in a reset mail is opened wherever
            // the mail app is. Both links of the mail open it (backend `0210`), and the
            // page decides who may do what from the server's answer, not a guard
            // (velista `0148`).
            path: 'auth/reset-password',
            data: { [NAV_CHROME]: NO_NAV_CHROME, [READ_BEFORE_TERMS]: true },
            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.ResetPasswordPage
              ),
          },
          {
            // Public, and inert until the gateway redirects here with the pair in the URL
            // fragment instead of answering JSON (section 5.6).
            path: 'auth/callback',
            data: { [NAV_CHROME]: NO_NAV_CHROME, [READ_BEFORE_TERMS]: true },
            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.AuthCallbackPage
              ),
          },
          {
            // The handoff of a support session (velista `0133`, backend `0194`): the
            // back office opens it with a code in the fragment. Public, and it has to
            // be: no session is needed to trade the code, and the operator is usually
            // signed in as themselves, which no guard here may act on.
            path: 'auth/impersonate',
            data: { [NAV_CHROME]: NO_NAV_CHROME },
            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.ImpersonatePage
              ),
          },
          {
            // Where a tab lands when its support session is over (velista `0133`).
            // Public, with no bar and no way in. `WORKS_WITHOUT_BACKEND`, because its
            // one sentence needs no answer from anybody, and a session ended by the
            // server going away must still say that it ended.
            path: 'auth/support-ended',
            data: {
              [NAV_CHROME]: NO_NAV_CHROME,
              [WORKS_WITHOUT_BACKEND]: true,
              [READ_BEFORE_TERMS]: true,
            },
            loadComponent: () =>
              import('@portfolio/velista/feature-auth').then(
                (m) => m.SupportEndedPage
              ),
          },
          // The group and its people (plan 0010). Both carry `zoneIdGuard`, which is
          // **rule G1**: a `canMatch` that declines any segment that is not a UUID, so
          // `/zones/new` falls through to the front door's create sheet instead of being
          // swallowed by `:zoneId`. See `zone-guards.ts` for why reordering cannot do it.
          //
          // `members` is declared before `zones/:zoneId` out of habit rather than
          // necessity: a route whose children are absent and whose segments are left over
          // does not match anyway, but the specific before the general is the ordering
          // that stays correct when somebody later gives the group page more children.
          // The list, and the four sheets over it (plan 0012). A **sibling** of
          // `zones/:zoneId` rather than a child of it, because it is its own
          // destination: a child would render inside the group page's outlet, over the
          // group page, which is what a sheet does and this is not.
          //
          // Declared before `zones/:zoneId` for the reason `members` is, and here it is
          // necessity rather than habit: `zones/:zoneId` is a prefix of this path and
          // would match `/zones/<uuid>/lists/<uuid>` with two segments left over.
          //
          // Two `canMatch` guards, each stating one thing. `zoneIdGuard` checks the
          // zone segment and `listIdGuard` is **rule L1**: it declines any list segment
          // that is not a UUID, so `/zones/<uuid>/lists/new` falls through to the group
          // page's own `lists/new` child instead of being swallowed by `:listId`.
          /**
           * Everything about one line (velista plan 0043, section 5.3).
           *
           * **Declared before `zones/:zoneId/lists/:listId`**, which is tidiness now
           * and used to be load bearing. The list page's path is still a prefix of
           * this one and it still carries children, so this URL is offered to that
           * branch first and reaches here by the branch failing. What changed is that
           * the failure is now guaranteed rather than observed: every child of the
           * list page begins with `sheet`, so none of them can match a bare line id,
           * and none added later can either. The order is kept because the specific
           * before the general is what stays right as pages are added, and it no
           * longer has anything resting on it.
           *
           * A page rather than a deeper sheet because it can be linked to, and it
           * holds the line's own URL, which is what a link to a line ought to be. The
           * panel over the list is a sheet and is addressed as one, so the two no
           * longer have to be told apart by a word.
           */
          /**
           * The pages under a line (velista `0135`, section 11): its buy history
           * here, and the catalog that chooses its products after it (velista
           * `0146`).
           *
           * **Pages of their own and not children of the line page**, for the
           * reason the line page is not a child of the list page: a child is drawn
           * in its parent's outlet, over the parent, which is what a sheet does.
           * Declared before the line page as the specific before the general. The
           * line page's children all begin with `sheet`, so neither word can be
           * taken by one of them.
           */
          {
            path: 'zones/:zoneId/lists/:listId/lines/:lineId/history',
            canMatch: [zoneIdGuard, listIdGuard],
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-lists').then(
                (m) => m.LineHistoryPage
              ),
          },
          ...productPickRoutes('set'),
          ...productPickRoutes('one'),
          {
            path: 'zones/:zoneId/lists/:listId/lines/:lineId',
            canMatch: [zoneIdGuard, listIdGuard],
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-lists').then(
                (m) => m.LinePage
              ),
            children: [
              sheet({
                // The three dots (velista `0135`, section 6): the rare acts on a
                // line. It decides which rows to draw from the reader's own
                // permissions, so it carries no guard.
                path: 'menu',
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.LineMenuSheet
                  ),
              }),
              sheet({
                path: 'name',
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.RenameLineSheet
                  ),
              }),
              sheet({
                // What the info button beside the products says (velista `0137`).
                path: 'about-products',
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.LineProductsInfoSheet
                  ),
              }),
              sheet({
                // Where the line is bought: one supermarket, or any (section 3.2).
                path: 'supermarket',
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.LineSupermarketSheet
                  ),
              }),
              sheet({
                // Which root category a line with no product is in (velista `0225`).
                // The sheet the line sheet of the list opens too: the flag tells it
                // which page it covers. It refuses by itself, so it has no guard.
                path: 'category',
                data: { overLinePage: true },
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.LineCategorySheet
                  ),
              }),
              sheet({
                // Every how long the list remembers the line (velista `0231`). The
                // pane the line sheet opens too: the flag tells it what it covers.
                path: 'reminder',
                data: { overLinePage: true },
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.LineReminderSheet
                  ),
              }),
              sheet({
                // The same sheet the list opens, over this page. It closes onto
                // the page it covers, which the flag tells it.
                path: 'comments',
                data: { overLinePage: true },
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.CommentsSheet
                  ),
              }),
              sheet({
                // The one thing on either screen that discards the history, so it is
                // confirmed here as well as from the list (section 5.3).
                path: 'confirm/delete',
                loadComponent: () =>
                  import('@portfolio/velista/feature-lists').then(
                    (m) => m.DeleteLineSheet
                  ),
              }),
            ],
          },
          {
            path: 'zones/:zoneId/lists/:listId',
            canMatch: [zoneIdGuard, listIdGuard],
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-lists').then(
                (m) => m.ListPage
              ),
            // What the page is showing of the list (velista `0082`). Here and not on
            // the component, for `BasketViewStore`'s reason: the filter sheet that
            // sets it is a child route. `ListPage` resets it from its own teardown,
            // because a route's injector is never destroyed. `TripStore` beside it
            // (velista `0088`), for the same visit and the same teardown.
            providers: [ListViewStore, TripStore],
            children: [...listSheetRoutes()],
          },
          {
            path: 'zones/:zoneId/members',
            canMatch: [zoneIdGuard],
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-zones').then(
                (m) => m.MembersPage
              ),
            children: [...memberActionRoutes()],
          },
          {
            path: 'zones/:zoneId',
            canMatch: [zoneIdGuard],
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-zones').then(
                (m) => m.GroupPage
              ),
            children: [
              sheet({
                // Any approved member may start a list, which is why this is the member
                // guard and not the staff one (section 5.5).
                path: 'lists/new',
                canActivate: [zoneMemberGuard],
                loadComponent: () =>
                  import('@portfolio/velista/feature-zones').then(
                    (m) => m.CreateListSheet
                  ),
              }),
              sheet({
                // Rename and delete. Staff, and delete is owner only,
                // which the sheet itself decides from `myRole` (rule G2).
                path: 'settings',
                canActivate: [zoneStaffGuard],
                loadComponent: () =>
                  import('@portfolio/velista/feature-zones').then(
                    (m) => m.GroupSettingsSheet
                  ),
              }),
              sheet({
                // The invite sheet (velista `0215`): staff only. One sheet with three
                // addresses, the link, the code to scan and the history. The panes
                // are children that carry nothing but their name, so a move between
                // them keeps the sheet up and the fall guard lets it fall only when
                // the sheet is left. The guard above covers all three.
                path: 'invite',
                canActivate: [zoneStaffGuard],
                loadComponent: () =>
                  import('@portfolio/velista/feature-zones').then(
                    (m) => m.InviteSheet
                  ),
                children: [
                  { path: '', data: { invitePane: 'link' }, children: [] },
                  { path: 'qr', data: { invitePane: 'qr' }, children: [] },
                  {
                    path: 'history',
                    data: { invitePane: 'history' },
                    children: [],
                  },
                ],
              }),
            ],
          },
          {
            // The screen that picks the shops (plan 0059). A page of its own for the
            // reasons `account/profiles` below is one, and **not a child of it** for the
            // same reason that page is not a child of `account`: the profiles page
            // renders its children into a sheet outlet at the bottom of its own scroll,
            // so a child route here would draw the whole thing under the profile rows
            // instead of instead of them.
            //
            // Declared **before** `account/profiles`, which is a prefix of it. The
            // router would backtrack to this one anyway once that page's sheet children
            // declined the remainder, and the comment below says why that is not good
            // enough: stating the order makes it a decision rather than a piece of luck
            // about how backtracking works.
            //
            // The profile is in the URL rather than taken from the store's selection,
            // because this page is deep linkable and a selection is not.
            path: 'account/profiles/:profileId/supermarkets',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-account').then(
                (m) => m.SupermarketsPage
              ),
          },
          {
            // Shopping profiles (plan 0046). A page of its own and **not a child of
            // `account`**, which is what the path might suggest: `account` renders its
            // sheets into an outlet at the bottom of its own scroll, so a child route
            // here would draw a whole page under the account rows rather than instead
            // of them.
            //
            // Declared **before** `account` for the same reason every non empty path
            // comes before the front door. A parent with children only matches when one
            // of them matches the remainder, so `account` would decline `profiles` and
            // the router would fall through to this one anyway; stating the order makes
            // that a decision rather than a piece of luck about how backtracking works.
            //
            // `authenticatedGuard` and nothing more. A profile is private and resolves
            // from the caller's own token, so there is nothing here to authorize that
            // the gateway does not already.
            path: 'account/profiles',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-account').then(
                (m) => m.ProfilesPage
              ),
            children: [
              sheet({
                // `confirm/delete`, matching the shape `0010` gave a member action and
                // `0015` gave the account, so every destructive confirm in this app is
                // addressed the same way.
                path: 'confirm/delete',
                loadComponent: () =>
                  import('@portfolio/velista/feature-account').then(
                    (m) => m.DeleteProfileSheet
                  ),
              }),
              sheet({
                // Letting the device say where you shop (plan 0058, section 3).
                //
                // A sheet rather than a page, and the sheet exists so that what the
                // press is about to do has somewhere to be said **before** the
                // browser's own permission dialog appears. A control that raised that
                // dialog straight off a page would be asking for a permission the
                // person has not been told the purpose of.
                //
                // `location` and not `postal-codes/from-device`: a sheet is addressed
                // by what it is about, and what this one is about is the device's
                // location, which is the thing being asked for.
                path: 'location',
                loadComponent: () =>
                  import('@portfolio/velista/feature-account').then(
                    (m) => m.LocationSheet
                  ),
              }),
            ],
          },
          {
            // The account (plan 0015). A **route** and not a sheet, by the same test
            // `0009` section 4.1 used for the credential screens: it is deep linkable,
            // it has its own scroll, and it is where somebody goes deliberately rather
            // than something drawn over a page they were reading.
            //
            // `authenticatedGuard` and nothing more. There is no guest variant, because
            // the guest sees a **different screen** and not a different route: it is a
            // property of `SessionStore.isGuest` that the page already reads, and
            // splitting the route would give two URLs for one thing somebody reaches by
            // pressing one button. That is a deliberate departure from rule C1
            // (`0009`), and the difference is what the branch protects: there, the
            // wrong screen silently strands every group a person has, so it had to be
            // unreachable. Here the wrong branch is a screen with rows that do not
            // apply. Guards are for the ones that cost something.
            path: 'account',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-account').then(
                (m) => m.AccountPage
              ),
            children: [
              sheet({
                // Renaming needs a field, so it is a small form in a `SheetShell`
                // rather than a confirm. A child route under rule E1, so the account
                // screen keeps its scroll underneath and Android's back button
                // dismisses it.
                path: 'name',
                loadComponent: () =>
                  import('@portfolio/velista/feature-account').then(
                    (m) => m.RenameSheet
                  ),
              }),
              sheet({
                // What an unconfirmed address opens, and the only screen in the
                // product that can ask for another confirmation email. `email` and
                // not `confirm/email`: `confirm/` is what the two **typed**
                // confirmations are addressed under, and this one confirms nothing
                // and destroys nothing. It is a sheet about the email row.
                path: 'email',
                loadComponent: () =>
                  import('@portfolio/velista/feature-account').then(
                    (m) => m.ConfirmEmailSheet
                  ),
              }),
              sheet({
                // The language, a radio list where a press switches and closes. A sheet
                // over the account screen rather than a page, because it is one
                // decision about a row on it.
                path: 'language',
                loadComponent: () =>
                  import('@portfolio/velista/feature-account').then(
                    (m) => m.LanguageSheet
                  ),
              }),
              sheet({
                // `confirm/delete`, matching the shape `0010` gave a member action, so
                // the two typed confirmations in this app are addressed the same way.
                path: 'confirm/delete',
                loadComponent: () =>
                  import('@portfolio/velista/feature-account').then(
                    (m) => m.DeleteAccountSheet
                  ),
              }),
            ],
          },
          {
            // The assistant (plan 0032). A **route** and not a sheet, and here the
            // argument is stronger than it was for the account screen: the app bar is
            // drawn on every signed in page, so its button is everywhere. Rule E1
            // (`0008`) makes a sheet a child of the page it covers, so a sheet
            // reachable from everywhere would be a child of everywhere — one identical
            // entry per page, which must not drift, for a panel that covers a page it
            // has nothing to do with.
            //
            // A floating panel toggled by a signal was the other option and is worse:
            // nothing is pushed onto the history stack, so Android's back button closes
            // the **app** rather than the panel. That is the defect rule E1 exists to
            // prevent, and `0031` spent a whole plan repairing the last version of it.
            //
            // `authenticatedGuard` and nothing more. The bot acts as the caller through
            // the gateway with the caller's own token (backend `0039` rule A1), so
            // there is nothing here to authorize that the API does not already.
            //
            // `AssistantStore` and `Dictation` are provided by the **page**, not
            // here. That is the one place this departs from the plan's wording, and it
            // is forced: naming either class in this file is an eager import of the
            // `feature-assistant` barrel, which would pull the panel into the shell's
            // initial payload and break the "keeps every page lazy" assertion that
            // `routes.spec.ts` already makes. Component providers give the identical
            // lifetime — created with the page, destroyed with it — which is what the
            // plan is actually asking for: the conversation survives leaving and
            // coming back within a session and does not survive a reload, and
            // destroying the recorder releases the microphone, so a recording does not
            // survive leaving mid capture.
            path: 'assistant',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-assistant').then(
                (m) => m.AssistantPage
              ),
          },
          {
            /**
             * The walk lab (recorder plan 0002, section 7): a test tool that records
             * how well a phone's sensors map a shop, **linked from nowhere** and never
             * used by a shopper.
             *
             * No guard, because it needs no account and sends nothing to a server. No
             * bar, because it is not a place in the app. `WORKS_WITHOUT_BACKEND`,
             * because it is opened inside a supermarket where the signal is worst: the
             * startup gate and the connection screen both stand aside for it, and the
             * latter's reload would otherwise end a recording. The flags sit on this
             * componentless parent and every screen of the lab inherits them.
             *
             * Its three screens and its services come with its own route table, so the
             * app registers nothing for it beyond this entry.
             */
            path: 'lab/walk',
            data: {
              [NAV_CHROME]: NO_NAV_CHROME,
              [WORKS_WITHOUT_BACKEND]: true,
            },
            loadChildren: () =>
              import('@portfolio/velista/feature-walk-lab').then(
                (m) => m.walkLabRoutes
              ),
          },
          {
            // Installing the app (plan 0033). A route rather than a sheet, by the same
            // test `0009` section 4.1 used and `0015` applied: it is deep linkable, it
            // is somewhere a person goes deliberately, and it is the URL you would put
            // in a message.
            //
            // **Public, and deliberately so.** The whole point of a link is that it can
            // be sent to somebody who has never signed in, and the page makes no
            // request of any kind. `routes.spec.ts` asserts the absent guard, because
            // an absent guard is easy to read as an oversight and this one is a
            // decision.
            path: 'install',
            loadComponent: () =>
              import('@portfolio/velista/feature-install').then(
                (m) => m.InstallPage
              ),
          },
          {
            // The privacy policy (velista `0172`), filled from the operator's settings.
            //
            // **Public, and deliberately so**, like `install`: no `canActivate`, no
            // `canMatch`. Google's review of the sign in consent screen opens this URL
            // signed out, and plan `0173`'s acceptance prompt links here for somebody
            // who has not accepted yet. `routes.spec.ts` asserts the absent guard,
            // because an absent guard is easy to read as an oversight and this one is a
            // decision. It still waits behind the startup gate (D1): every sentence
            // about the controller comes from the backend.
            path: 'privacy',
            title: localizedTitle('legal.privacy.title'),
            // Read before accepting the terms: the prompt of velista `0173` stands
            // down here, and links here.
            data: {
              document: 'privacy',
              [NAV_CHROME]: NO_NAV_CHROME,
              [READ_BEFORE_TERMS]: true,
            },
            loadComponent: () =>
              import('@portfolio/velista/feature-legal').then(
                (m) => m.LegalPage
              ),
          },
          {
            // The terms of service (velista `0172`). Public for the same two reasons,
            // and asserted the same way: the absent guard is a decision.
            path: 'terms',
            title: localizedTitle('legal.terms.title'),
            data: {
              document: 'terms',
              [NAV_CHROME]: NO_NAV_CHROME,
              [READ_BEFORE_TERMS]: true,
            },
            loadComponent: () =>
              import('@portfolio/velista/feature-legal').then(
                (m) => m.LegalPage
              ),
          },
          {
            /**
             * The second tab: every product from every supermarket (velista `0100`),
             * at the URL `0097` gave it.
             *
             * `authenticatedGuard` because every catalog read the app makes is refused
             * without an account, which is also why the bar is absent on the four
             * screens of `0097` section 4.
             */
            path: 'catalog',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-catalog').then(
                (m) => m.CatalogPage
              ),
            children: [
              // The two sheets of velista `0134`, section 4: which list the plus
              // adds to, and what this visit added.
              ...addListSheetRoutes(),
              sheet({
                path: CATALOG_PATHS.addedSheet,
                loadComponent: () =>
                  import('@portfolio/velista/feature-catalog').then(
                    (m) => m.AddedSheet
                  ),
              }),
            ],
          },
          {
            /**
             * One product, on a page of its own (velista `0134`, section 5). It
             * replaced the product sheet that four pages each registered.
             *
             * Under `catalog`, so `activeNavTab` lights the Catalog tab. A sibling
             * of the tab rather than a child, like the picker pages: the tab renders
             * its children into its sheets' outlet. The tab's guards, because every
             * catalog read behind it is refused without an account. The list page,
             * the line page and the basket link here too.
             */
            path: `${CATALOG_PATHS.tab}/${CATALOG_PATHS.products}/:itemId`,
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-catalog').then(
                (m) => m.ProductPage
              ),
            children: [
              ...addListSheetRoutes(),
              sheet({
                // Why Similar products and a list's cheapest mark can differ
                // (velista `0187`, U6).
                path: CATALOG_PATHS.orderInfoSheet,
                loadComponent: () =>
                  import('@portfolio/velista/feature-catalog').then(
                    (m) => m.OrderInfoSheet
                  ),
              }),
            ],
          },
          {
            /**
             * The category picker's page of parents (velista `0119`). A page and not a
             * sheet: two levels deep, each with its own back (section 1).
             *
             * Under `catalog`, so `activeNavTab` lights the Catalog tab and the bar is
             * drawn with nothing added. The tab's guards, because every catalog read is
             * refused without an account (target 8). A sibling of the tab rather than a
             * child: the tab renders its children into its sheets' outlet.
             */
            path: 'catalog/categories',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-catalog').then(
                (m) => m.CategoriesPage
              ),
          },
          {
            /** One root's children (velista `0119`), by the root's slug. */
            path: 'catalog/categories/:parentSlug',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-catalog').then(
                (m) => m.CategoryChildrenPage
              ),
          },
          {
            /**
             * The catalog's supermarket picker (velista `0124`): a page of its own,
             * where a chain is the whole choice and no shop is asked for. A sibling
             * of the tab like the category pages, for their reason: the tab renders
             * its children into its sheets' outlet.
             */
            path: 'catalog/supermarket',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-catalog').then(
                (m) => m.CatalogSupermarketPage
              ),
          },
          /*
           * The walks of a shop and their history (velista `0122`). Every one of
           * them takes an account with `shopMap.record`: anybody else is sent to
           * the shop's map. The settings for every walk come before the walk's
           * pages, and `walkIdGuard` keeps a word from being read as a walk id,
           * by the house rule that the more specific path comes first. Velista
           * `0123` added `walks/:walkId/edit`, and `0126` adds
           * `walks/:walkId/record` beside them.
           */
          {
            path: 'shops/:locationId/walks/settings',
            canActivate: [authenticatedGuard, setupGuard, shopMapRecordGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.MappingSettingsPage
              ),
          },
          {
            path: 'shops/:locationId/walks/:walkId/rewind',
            canMatch: [walkIdGuard],
            canActivate: [authenticatedGuard, setupGuard, shopMapRecordGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.WalkRewindPage
              ),
          },
          {
            /**
             * Editing a walk's map by hand (velista `0123`), with the sheet of one
             * area over it, and the sheet of one mark beside it (velista `0129`).
             * Leaving with an edit the server has not answered asks first.
             *
             * No bar, as the mock draws it: the map needs the height, and Done is
             * the way out. `WORKS_WITHOUT_BACKEND` because the connection screen
             * would otherwise cover the page when a save fails, and its reload
             * would throw away the edits the page keeps trying to send. The sheet
             * says both again, since the bar and the gate read the deepest route.
             */
            path: 'shops/:locationId/walks/:walkId/edit',
            canMatch: [walkIdGuard],
            canActivate: [authenticatedGuard, setupGuard, shopMapRecordGuard],
            canDeactivate: [unsavedWalkGuard],
            data: editMapData,
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.EditMapPage
              ),
            children: [
              sheet({
                path: 'areas/:areaId',
                data: editMapData,
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.AreaSheet
                  ),
              }),
              sheet({
                path: 'marks/:markId',
                data: editMapData,
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.MarkEditSheet
                  ),
              }),
            ],
          },
          {
            /**
             * Recording a walk with the camera (velista `0126`), with the sheet of
             * one area over it for editing while walking, and the sheet of one mark
             * beside it (velista `0129`). Leaving stops the walk,
             * and leaving with a save the server has not answered asks first.
             * No bar and `WORKS_WITHOUT_BACKEND`, for the edit page's reasons: the
             * map needs the height, and a shop is where the signal is worst.
             */
            path: 'shops/:locationId/walks/:walkId/record',
            canMatch: [walkIdGuard],
            canActivate: [authenticatedGuard, setupGuard, shopMapRecordGuard],
            canDeactivate: [unsavedWalkGuard],
            data: editMapData,
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.RecordWalkPage
              ),
            children: [
              sheet({
                path: 'areas/:areaId',
                data: editMapData,
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.AreaSheet
                  ),
              }),
              sheet({
                path: 'marks/:markId',
                data: editMapData,
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.MarkEditSheet
                  ),
              }),
            ],
          },
          {
            /**
             * A walk had a settings page of its own until velista `0129` put its
             * name, the shoppers switch and Delete on the walk's page. The old URL
             * leads there, and so does the old URL of its delete sheet: a redirect
             * that matches a prefix keeps what follows it.
             *
             * No `walkIdGuard` here: Angular refuses a route that carries both
             * `redirectTo` and `canMatch` (NG04014), because a redirect happens
             * before any guard runs. The walk's own route, where this leads,
             * still reads a walk id only where a uuid stands.
             */
            path: 'shops/:locationId/walks/:walkId/settings',
            redirectTo: 'shops/:locationId/walks/:walkId',
          },
          {
            /**
             * One page per walk (velista `0129`): its name, whether shoppers see
             * it, Rewind, Edit map and Resume walking, its history, and Delete.
             * The warning before resuming the shown walk and the question before
             * deleting are sheets over it.
             */
            path: 'shops/:locationId/walks/:walkId',
            canMatch: [walkIdGuard],
            canActivate: [authenticatedGuard, setupGuard, shopMapRecordGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.WalkHistoryPage
              ),
            children: [
              sheet({
                path: 'resume',
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.ResumeWarningSheet
                  ),
              }),
              sheet({
                path: 'delete',
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.DeleteWalkSheet
                  ),
              }),
            ],
          },
          {
            /** A shop's walks, with the sheet that names a new one over it. */
            path: 'shops/:locationId/walks',
            canActivate: [authenticatedGuard, setupGuard, shopMapRecordGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.ShopWalksPage
              ),
            children: [
              sheet({
                path: 'new',
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.NewWalkSheet
                  ),
              }),
            ],
          },
          {
            /**
             * The map every shopper sees (velista `0121`, target 3), with the
             * section sheet over it as a child (rule E1), and the place sheet of an
             * area with no known section and of a note (velista `0129`).
             *
             * **No guard.** The map read takes no account, and a guest on a shared
             * basket opens the map from that basket like its owner does.
             *
             * Declared **before** `shops/:locationId` by the house rule that the
             * more specific path comes first. The path is a literal rather than
             * `SHOP_PATHS`, for `shopping-lists/:basketId`'s reason, and
             * `routes.spec.ts` asserts the two agree. Velista `0122` and `0123` add
             * their pages beside it in `feature-shop-map`.
             */
            path: 'shops/:locationId/map',
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.ShopMapPage
              ),
            children: [
              sheet({
                path: 'sections/:sectionId',
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.SectionSheet
                  ),
              }),
              sheet({
                path: 'areas/:areaId',
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.PlaceSheet
                  ),
              }),
              sheet({
                path: 'notes/:noteId',
                loadComponent: () =>
                  import('@portfolio/velista/feature-shop-map').then(
                    (m) => m.PlaceSheet
                  ),
              }),
            ],
          },
          {
            /**
             * A shop's own page (velista `0121`, target 2), from the round button
             * on every row of the shop picker, wherever the picker is drawn.
             *
             * No guard, for the picker's reason: the picker is drawn for a guest on
             * a shared basket too, and a sign in wall behind a button in it would
             * be a way out of the basket. The shop read takes an account, so a
             * reader without one is told the shop would not load.
             */
            path: 'shops/:locationId',
            loadComponent: () =>
              import('@portfolio/velista/feature-shop-map').then(
                (m) => m.ShopPage
              ),
          },
          {
            /**
             * The third tab (velista `0097`, section 7).
             *
             * **Declared before `shopping-lists/:basketId`**, so the word is not
             * read as an id. That is the collision `SHEET_SEGMENT` exists to prevent one
             * level down, and `routes.spec.ts` asserts the order. The basket's
             * `canMatch` UUID guard keeps the pair unambiguous the other way round, so
             * neither route depends on the other's position alone.
             *
             * The screen it draws redirects to the live basket when there is one, and
             * otherwise offers the two actions that used to sit in home's button row.
             * It carries a copy of the Get shopping list sheet for the reason the
             * dashboard and the history each carry one: a sheet covers the page it was
             * opened from.
             */
            path: 'shopping-lists/current',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shopping-lists').then(
                (m) => m.BasketCurrentPage
              ),
            children: [...getListSheetRoutes('shopping-lists/current')],
          },
          {
            /**
             * The basket that is always there (velista `0091`, section 2).
             *
             * One basket per person, created by the server the first time it is read,
             * holding every line of every list that person can write. It is the same
             * page as the route below and draws it with the differences of section 3;
             * what it is not is a second component.
             *
             * **A word rather than an id, and that is the whole point of the route.**
             * The basket it opens has a different id for every reader, so a dashboard
             * card, a shortcut and a bookmark need one address that is the same for
             * everybody. A `LIVE` basket somebody **else** owns is still reached at
             * `shopping-lists/<uuid>`, from a link or from the shared tab, which is why
             * the page has to work on both routes whatever this route decides.
             *
             * **Declared before `shopping-lists/:basketId`**, by the house rule that
             * the more specific path comes first. The UUID guard already declines
             * `live`, so the order is a decision rather than a rescue.
             *
             * `authenticatedGuard`, unlike the route below, and for the reason that one
             * carries no guard: a guest holding a link has no basket of their own to
             * open. The path is a literal for `shopping-lists/:basketId`'s reason, and
             * `routes.spec.ts` asserts it against `BASKET_PATHS.live`.
             */
            path: 'shopping-lists/live',
            canActivate: [authenticatedGuard, setupGuard],
            // Which basket the page opens, read from the route rather than from the
            // URL: there is no id here to read.
            data: { basket: 'live' },
            loadComponent: () =>
              import('@portfolio/velista/feature-shopping-lists').then(
                (m) => m.BasketPage
              ),
            // The same four, scoped the same way, for the reason written out on the
            // route below.
            providers: [
              BasketSocket,
              BasketStore,
              // On the route and not on the page, because the changes sheet
              // is a child route: it is constructed and destroyed while the
              // page stays, and a store the page provided would be one the
              // sheet reaches a second copy of (velista `0093`, section 2).
              BasketChangeStore,
              BasketViewStore,
            ],
            children: basketSheetRoutes({ finish: false }),
          },
          {
            /**
             * The shared basket (plan 0044). The screen somebody carries around a
             * shop, which is very often not the person who wrote the list.
             *
             * **No `authenticatedGuard`, and that is the feature.** A guest holding
             * a link has no account and never will through this route; what
             * authorizes them is their participant session, which the server checks
             * on every request. A guard here would refuse exactly the reader this
             * plan exists for.
             *
             * Declared before the empty path, and before plan 0045's
             * `shopping-lists` listing when that lands, with `basketIdGuard`
             * so a future `shopping-lists/new` cannot be swallowed as a basket id
             * (rule G1).
             *
             * The path is a literal rather than `BASKET_PATHS.basket`: importing it
             * here is a static import of a lazy loaded library, which eslint refuses
             * and which would pull these pages into the shell's initial payload.
             * `routes.spec.ts` asserts the path, so a rename cannot land half done.
             */
            path: 'shopping-lists/:basketId',
            canMatch: [basketIdGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shopping-lists').then(
                (m) => m.BasketPage
              ),
            // All three scoped to this route, so no other screen can reach a
            // basket's connection, its lines, or what the page is showing of them
            // (plan 0048, section 4). `BasketSocket` is listed first for readability
            // only; the injector resolves them on demand either way.
            //
            // `BasketViewStore` is **here and not on the component** for the reason
            // velista `0074` section 4.3 gives: the sheets that set its controls are
            // child routes of this page rather than children of its component, and a
            // store the component provided is not one a sibling route can be sure to
            // reach.
            //
            // **Scoping them here does not end them.** Angular caches a route's
            // environment injector on the route config and destroys it only under
            // `withExperimentalAutoCleanupInjectors()`, so all three live as long
            // as the page does and are handed back on the next visit. `BasketPage`
            // closes the socket and clears both stores from its own teardown, which
            // is what makes presence answer "who is here" rather than "who has ever
            // opened this", and what stops a basket opened later starting searched.
            providers: [
              BasketSocket,
              BasketStore,
              // On the route and not on the page, because the changes sheet
              // is a child route: it is constructed and destroyed while the
              // page stays, and a store the page provided would be one the
              // sheet reaches a second copy of (velista `0093`, section 2).
              BasketChangeStore,
              BasketViewStore,
            ],
            children: basketSheetRoutes({ finish: true }),
          },
          {
            // The history of generated shopping lists (plan 0045, section 3.3).
            //
            // The path is written out rather than taken from `BASKET_PATHS`, which the
            // three screens that link here build their links from: naming that constant
            // is a static import of `feature-shopping-lists`, which this file lazy
            // loads, so it would pull those pages into the shell's initial payload.
            // `routes.spec.ts` asserts the two still agree.
            //
            // Declared **after** `shopping-lists/:basketId`, which is the one
            // ordering constraint on it, and it moved here the moment this route grew
            // a child. The two are siblings rather than parent and child, because the
            // basket screen is its own destination and not something drawn over this
            // page; but a parent only matches when one of its children matches the
            // remainder, so with `get` below it this route now declines
            // `shopping-lists/<uuid>` and the basket would be reached only by the
            // router backtracking to a later sibling. Putting the more specific path
            // first makes the match a decision rather than a piece of luck about how
            // backtracking works, exactly as `zones/:zoneId/lists/:listId` sits before
            // `zones/:zoneId`. The `canMatch` UUID guard on the basket is what keeps
            // the pair unambiguous the other way, so `shopping-lists/get` cannot be
            // read as a basket id (rule G1).
            //
            // Everything else about its position is unchanged: still before the front
            // door, like every other non empty path. Sitting after `account` costs
            // nothing, since neither path is a prefix of the other.
            //
            // `authenticatedGuard` and nothing more. A basket is private and the
            // listing resolves from the caller's own token, so there is nothing here to
            // authorize that the gateway does not already. The **basket** screen is the
            // one that must not carry this guard, since a guest with no account has to
            // reach it by link.
            path: 'shopping-lists',
            canActivate: [authenticatedGuard, setupGuard],
            loadComponent: () =>
              import('@portfolio/velista/feature-shopping-lists').then(
                (m) => m.ShoppingListsPage
              ),
            children: [...getListSheetRoutes('shopping-lists')],
          },
          {
            /**
             * The guest join screen (plan 0044, section 3).
             *
             * A short top level segment because this is the one path in the app that
             * gets pasted into a group chat and read aloud, and **not** under
             * `shopping-lists/`: a stranger holding this link has no shopping lists
             * and is not browsing a section of the app.
             *
             * Public and full screen, like `join/:token` below it and for the same
             * reason: it is a cold arrival from somebody else's message, so there is
             * no page underneath to render over (plan 0008, section 4.1).
             *
             * The URL the owner copies carries **no locale**, on purpose:
             * `localeGuard` inserts the recipient's, and baking the sender's in
             * would open the app in the wrong language for exactly the person it was
             * sent to.
             */
            path: 's/:secret',
            data: { [NAV_CHROME]: NO_NAV_CHROME },
            loadComponent: () =>
              import('@portfolio/velista/feature-shopping-lists').then(
                (m) => m.JoinPage
              ),
          },
          {
            // A cold arrival on somebody else's invite link, and the one way in that is
            // not a sheet: there is no page underneath to cover (plan 0008, section 4.1).
            // Public, because the whole point is that the recipient has no account. The
            // segment is the link's token (velista `0216`); an old link carries an eight
            // character code there and reads as a dead link.
            path: 'join/:token',
            data: { [NAV_CHROME]: NO_NAV_CHROME },
            loadComponent: () =>
              import('@portfolio/velista/feature-entry').then(
                (m) => m.JoinLinkPage
              ),
          },
          {
            // The front door (plans 0003 and 0007). A designed screen for somebody with
            // no account, not a signed-out fallback, which is why it sits at the mount:
            // that is the URL a home screen shortcut is installed against.
            //
            // Guarded rather than adaptive. `0003` rendered both screens from one
            // component and let a `@switch` decide, which made "a signed in user never
            // sees the front door" a fact about a template instead of a property of the
            // route. As a redirect it is checkable, and the signed in user still reaches
            // their groups in one navigation.
            //
            // Last but for the catch-all, and the only empty path here. See the note on
            // `children` above.
            path: '',
            canActivate: [anonymousOnlyGuard],
            // **The one route that draws before the backend has answered** (plan 0071
            // D4). Every other screen in this app needs the backend to say anything at
            // all, so `AppLayout` holds the outlet closed until it has; this one is a
            // designed page about what the product is, and holding it back would put a
            // waiting screen in front of the app's front door, which is precisely the
            // screen that must appear at once.
            //
            // The actions on it are held rather than the page being withheld, which is
            // `AuthActions.held` and is the other half of D4.
            //
            // Angular's default `emptyOnly` data inheritance is what keeps this from
            // spreading downwards: the two entry sheets below carry their own `data`,
            // so neither inherits it and a deep link into one waits like anything else.
            // That is the behaviour we want, because those screens create a group.
            data: {
              [RENDERS_WHILE_CONNECTING]: true,
              [NAV_CHROME]: NO_NAV_CHROME,
            },
            loadComponent: () =>
              import('@portfolio/velista/feature-landing').then(
                (m) => m.LandingPage
              ),
            children: [...entrySheetRoutes('landing')],
          },
          {
            /**
             * This app's own 404, drawn in a language the visitor can read. It asks
             * for a newer version before it says so (plan 0150), because a link from
             * a newer release can name a route this build does not have.
             *
             * **Here, under `AppLayout`, and after the front door.** Any URL with a
             * first segment matches `:locale`, so an unknown path belongs to this
             * branch, and the guard then settles or redirects its locale. It used to
             * fall out of the branch to the catch-all below, beside the layout rather
             * than in it, and there no `--app-*` token resolves: the page drew with no
             * theme, no fonts, no spacing and under the status bar. Inside the layout
             * it is a page like any other, with no bar, like the front door.
             *
             * It also waits behind the layout's startup gate, like every page but the
             * front door. On `too-old` the gate's update screen draws instead, and that
             * screen is the newer version plan 0150 wanted the 404 to ask for.
             *
             * After `''` because a `**` matches the empty remainder too: declared
             * earlier it would take `/en` from the front door. The front door is a
             * prefix that consumes nothing, so a path its sheets do not claim falls
             * through it to here.
             *
             * Lazy like every other page, so the initial payload does not carry it.
             */
            path: '**',
            data: { [NAV_CHROME]: NO_NAV_CHROME },
            loadComponent: () =>
              import('./not-found-page/not-found-page').then(
                (m) => m.NotFoundPage
              ),
          },
        ],
      },
      {
        /**
         * **Load bearing, and not merely a 404.** The guard above only runs when
         * this parent route matches, and a parent with `children` matches only if
         * one of them matches the remainder. `:locale` needs a segment, so without
         * this a URL with none at all failed to match the whole branch, Angular fell
         * through to the shell's routes, and this app's guard, the one whose job is
         * to *insert* the missing locale, never ran at all.
         *
         * So the app claims every path below its mount and the guard settles the
         * locale for all of them. The guard always redirects a URL that arrives
         * here, so this page is never drawn in practice: every unknown path that
         * carries a locale is matched by the catch-all inside `:locale` above, which
         * draws the same page inside the layout. A component is still required of a
         * route with no children, and this is the honest one.
         */
        path: '**',
        loadComponent: () =>
          import('./not-found-page/not-found-page').then((m) => m.NotFoundPage),
      },
    ],
  },
];

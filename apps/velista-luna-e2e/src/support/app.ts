import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import { DEMO_PASSWORD } from '@portfolio/luna-shopper/test-fixtures';
import { SHOP_ASK_OFF_STATE, VELISTA_BASE_URL } from '../../playwright.config';

/**
 * The screens, as a spec drives them. Every string here is the English copy
 * from `libs/velista/ui/assets/i18n/en.json`, and every selector is one the
 * app draws for a person: a role, a label, a visible name. Nothing is a test id.
 *
 * Standalone velista mounts at the empty path, so a URL is `/{locale}/{rest}`
 * with no mount segment (CLAUDE.md, app owned locale routing).
 */

/** Sign in with email and password, and land on the dashboard. */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/en/auth/login');
  await page.locator('#sign-in-email').fill(email);
  await page.locator('#sign-in-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/home\/?$/);
}

/**
 * From the history, open the get list sheet, draw from exactly the named
 * lists, generate, and return the basket id from the URL it opens on.
 *
 * The history and not the dashboard, since velista `0097`: home's button row was
 * replaced by the app's own bottom bar, so the two screens that offer this now are
 * the history and the third tab. The history is the one a spec can always use, because
 * the tab redirects to whatever basket is already being shopped and a spec that
 * generates a second one would find no button there.
 */
export async function generateBasket(
  page: Page,
  lists: string[],
  name?: string,
  /**
   * The usernames to tick under "Share with" (velista `0085`, section 3), the
   * people who get the basket as named people rather than through a link.
   * Nobody is ticked by default, and the section is drawn only when there is
   * somebody to choose.
   */
  people: readonly string[] = []
): Promise<string> {
  await page.goto('/en/shopping-lists');
  await page.getByRole('button', { name: 'Get shopping list' }).click();
  await expect(page).toHaveURL(/\/shopping-lists\/sheet\/get$/);

  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Get shopping list' })
  ).toBeVisible();
  if (name) await dialog.locator('#get-list-name').fill(name);

  // The lists sit under a disclosure per group, closed until opened. Open every
  // group, so a list is on screen whichever group it belongs to.
  const disclosures = dialog.locator('button.zone-disclosure');
  await expect(disclosures.first()).toBeVisible();
  for (const disclosure of await disclosures.all()) {
    if ((await disclosure.getAttribute('aria-expanded')) === 'false') {
      await disclosure.click();
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    }
  }

  // A list row is a checkbox named by its own list name. Tick the ones asked
  // for and untick the rest, whatever state the sheet opened in. Each row is
  // addressed by name, because a click re-renders the tree and an index into
  // the old render is what the row used to be.
  const rows = dialog.locator('button.list-row[role="checkbox"]');
  await expect(rows.first()).toBeVisible();
  const names = (await rows.locator('.list-name').allInnerTexts()).map((n) =>
    n.trim()
  );
  for (const name of names) {
    const rowByName = rows.filter({
      has: page.locator('.list-name', {
        hasText: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`),
      }),
    });
    const wanted = lists.includes(name);
    const checked = (await rowByName.getAttribute('aria-checked')) === 'true';
    if (wanted !== checked) await rowByName.click();
    await expect(rowByName).toHaveAttribute('aria-checked', String(wanted));
  }

  // A person is a real checkbox whose label is the username, under one heading
  // per group. One person in two groups is two boxes over one choice (the
  // picker keys the selection by account), so the first box is enough.
  const picker = dialog.locator('lib-people-picker');
  for (const username of people) {
    const box = picker
      .getByRole('checkbox', {
        name: new RegExp(`^\\s*${escapeRegExp(username)}\\b`),
      })
      .first();
    await box.check();
    await expect(box).toBeChecked();
  }

  await dialog.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/shopping-lists\/[0-9a-f-]{36}$/);
  return page.url().split('/shopping-lists/')[1];
}

/** The basket rows on screen, and the one for a named line. */
export function rows(page: Page): Locator {
  return page.locator('lib-basket-row');
}

export function row(page: Page, name: string): Locator {
  return rows(page).filter({
    has: page.locator('.content', { hasText: new RegExp(`^\\s*${name}\\s*$`) }),
  });
}

/**
 * The row for a named line whatever it wears beside its name: the mark "New"
 * or "Changed" (velista `0093`) sits inside `.content`, so {@link row}, which
 * matches the whole of `.content`, misses a marked row. This matches the name
 * alone, which a crossed out row ("No longer on the list") draws too.
 */
export function namedRow(page: Page, name: string): Locator {
  return rows(page).filter({
    has: page.locator('.content .name', {
      hasText: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`),
    }),
  });
}

/**
 * The typed amount of a sheet's stepper (velista `0188`), by its label. The
 * stepper names its field "Amount of <name>".
 */
export function amountField(
  scope: Locator | Page,
  label: string | RegExp
): Locator {
  return scope.getByRole('spinbutton', { name: label });
}

/**
 * The amount of a basket row. On the default row (velista `0211`) it is text at
 * the top of the right column, hidden from a screen reader because the row's
 * label says it; on the compact row (velista `0190`) a button that opens the
 * row's settle sheet, named "Amount of <name>: <amount>". Both draw the figure in
 * `.number` and `.symbol`, which is what a spec reads.
 */
export function amountCell(row: Locator): Locator {
  return row
    .locator('.amount-text')
    .or(row.getByRole('button', { name: /^Amount of / }));
}

/**
 * The control that buys the whole row: Bought on the default row's bar (velista
 * `0211`), the status circle on the compact row.
 */
export function gotButton(row: Locator, name: string): Locator {
  return row
    .getByRole('button', { name: `Bought, ${name}`, exact: true })
    .or(row.getByRole('button', { name: `Mark ${name} as got`, exact: true }));
}

/**
 * The same control once the row is bought, which takes the buy back whoever
 * made it: "Bought, <name>. Take the buy back" on the bar, the tick on the
 * compact row.
 */
export function undoGotButton(row: Locator, name: string): Locator {
  return row
    .getByRole('button', {
      name: `Bought, ${name}. Take the buy back`,
      exact: true,
    })
    .or(
      row.getByRole('button', { name: `${name} is got. Undo it`, exact: true })
    );
}

/**
 * Choose the basket's view from its tools row (velista `0202`). The suite runs in
 * Default, the view a new device starts in; a case that runs in Compact says so.
 */
export async function chooseBasketView(
  page: Page,
  view: 'Default' | 'Compact'
): Promise<void> {
  await page
    .locator('lib-list-tools')
    .getByRole('button', { name: 'View', exact: true })
    .click();
  await page
    .getByRole('menuitemradio', { name: new RegExp(`^${view}`) })
    .click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(0);
}

/**
 * Step a sheet's amount by keyboard and wait for the save. The sheet sends a run
 * of arrow steps once, `QUANTITY_STEP_QUIET_MS` after the last one, so this waits
 * for that one answer from the server rather than for a timer.
 */
export async function stepAmount(
  control: Locator,
  delta: number
): Promise<void> {
  const saved = control
    .page()
    .waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/rows\/[^/]+\/demand$/.test(new URL(response.url()).pathname),
      { timeout: 10_000 }
    );
  await control.focus();
  const key = delta > 0 ? 'ArrowUp' : 'ArrowDown';
  for (let i = 0; i < Math.abs(delta); i++) {
    await control.press(key);
  }
  await control.blur();
  await saved;
}

/** The sheet currently open, by its title. */
export function sheet(page: Page, title: string | RegExp): Locator {
  return page.getByRole('dialog').filter({
    has: page.getByRole('heading', { name: title }),
  });
}

/**
 * Press one row of the basket's menu (velista `0130`, section 6.1).
 *
 * The people, the history, a new shopping list and finishing were buttons in the
 * basket's header. They are rows of a menu now, behind the header's More button, so
 * reaching one is two presses: the button, then the row.
 *
 * The row is matched from the start of its name and not exactly, because the People
 * row carries how many people are on the basket after its word.
 */
export async function pressBasketMenuRow(
  page: Page,
  word: 'People' | 'History' | 'Create your shopping list' | 'Finish'
): Promise<void> {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page).toHaveURL(/\/sheet\/more(\?.*)?$/);
  await sheet(page, 'More')
    .getByRole('button', { name: new RegExp(`^${word}`) })
    .click();
}

/**
 * Open a basket row's settle sheet: the pencil "Edit <name>" of the default row
 * (velista `0211`), or a press on the compact row itself.
 */
export async function openSettleSheet(
  page: Page,
  name: string
): Promise<Locator> {
  const held = row(page, name);
  await held
    .getByRole('button', { name: `Edit ${name}`, exact: true })
    .or(held.locator('button.body'))
    .click();
  await expect(page).toHaveURL(/\/sheet\/rows\/[0-9a-f-]{36}\/settle$/);
  const dialog = sheet(page, name);
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * What this basket bought for one list on an open settle sheet (velista
 * `0201`): the typed field of its stepper, by the list's name, "Weekly, bought".
 */
export function boughtAmount(dialog: Locator, list: string): Locator {
  return amountField(
    dialog.locator('lib-row-entries'),
    new RegExp(`^${list}, bought$`)
  );
}

/**
 * What one list asks for, after its name on an open settle sheet (velista
 * `0201`, target state 5): " · 2", " · 800 g".
 */
export function askOf(dialog: Locator, list: string): Locator {
  return dialog
    .locator('lib-row-entries .row-name', { hasText: list })
    .locator('.row-ask');
}

/**
 * "Lists and amounts" from an open settle sheet (velista `0200`): the detailed
 * view of the row's lists, where each list's ask is changed.
 */
export async function openListsAndAmounts(
  page: Page,
  dialog: Locator
): Promise<Locator> {
  await dialog.getByRole('button', { name: 'Lists and amounts' }).click();
  await expect(page).toHaveURL(/\/sheet\/rows\/[0-9a-f-]{36}\/lists$/);
  // The host draws no box of its own, so its way back is what shows it is open.
  const view = page.locator('lib-row-lists-sheet');
  await expect(view.getByRole('button', { name: 'Back' })).toBeVisible();
  return view;
}

/**
 * The amount one list asks for in the detailed view (velista `0200`): the
 * typed field of its stepper, "Weekly, asks for" (velista `0190`, section 5).
 */
export function askAmount(view: Locator, list: string): Locator {
  return amountField(view, new RegExp(`^${list}, asks for$`));
}

/**
 * Close a settle sheet by Escape, and wait for the basket's URL.
 *
 * The key goes to the sheet's own title (it takes focus, `tabindex="-1"`),
 * because a pane that held focus may be gone and Escape pressed on the page
 * body reaches no sheet.
 */
export async function closeSettleSheet(
  page: Page,
  dialog: Locator,
  basketId: string
): Promise<void> {
  await dialog.locator('#settle-title').press('Escape');
  await expectBasketUrl(page, basketId);
}

/**
 * The composer's one field, which both finds and adds (velista `0117`).
 */
export function composerField(page: Page): Locator {
  return page
    .locator('lib-line-composer')
    .getByRole('searchbox', { name: 'Add or find something' });
}

/**
 * Type into the basket's field, which searches it (velista `0117`): the rows
 * that match replace the basket's body under an "On your lists" heading.
 */
export async function searchBasket(page: Page, words: string): Promise<void> {
  await composerField(page).fill(words);
  await expect(page.locator('#basket-results')).toBeVisible();
}

/**
 * Empty the basket's field with Escape, and the basket's body comes back
 * (velista `0117`, rule F2).
 */
export async function clearBasketSearch(page: Page): Promise<void> {
  await composerField(page).press('Escape');
  await expect(composerField(page)).toHaveValue('');
  await expect(page.locator('#basket-results')).toHaveCount(0);
}

/**
 * Add a line from the basket's composer, to the named list (velista `0116`).
 *
 * The plus asks which list the words are for, in a picker held against it,
 * every time, also when there is one list. A pick is the add.
 */
export async function addInTheAisle(
  page: Page,
  basketId: string,
  list: string,
  content: string
): Promise<void> {
  await composerField(page).fill(content);
  await page
    .locator('lib-line-composer')
    .getByRole('button', { name: 'Add', exact: true })
    .click();

  // The picker is a CDK overlay, so it is drawn outside the composer.
  const picker = page.locator('.picker');
  await expect(
    picker.getByRole('heading', { name: 'Which list is this for?' })
  ).toBeVisible();
  await picker
    .locator('button.option')
    .filter({ has: page.locator('.name').getByText(list, { exact: true }) })
    .click();

  await expectBasketUrl(page, basketId);
  await expect(composerField(page)).toHaveValue('');
  await expect(row(page, content)).toBeVisible();
}

/**
 * Wait for a sheet to be gone, by the URL it leaves behind. An open search
 * keeps itself in the query (`?search=1`), so a query is allowed.
 */
export async function expectBasketUrl(
  page: Page,
  basketId: string
): Promise<void> {
  await expect(page).toHaveURL(
    new RegExp(`/en/shopping-lists/${basketId}(\\?.*)?$`)
  );
}

/**
 * Open the live basket the way a person does: the bottom bar's "Shopping list"
 * tab. The tab opens `shopping-lists/current`, which goes on to the newest open
 * generated basket, or to the live one when there is none (velista `0111`), so
 * this asserts where it landed. The reset finishes every open generated basket,
 * which is what makes the live one the answer.
 *
 * The tab's name can end with the badge's sentence ("3 still to get"), so it is
 * matched from its start.
 */
export async function openLiveBasket(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main sections' })
    .getByRole('link', { name: /^Shopping list/ })
    .click();
  await expect(page).toHaveURL(/\/en\/shopping-lists\/live(\?.*)?$/);
}

/**
 * The changes banner of an open basket (velista `0093`, section 5): "N change
 * on your lists", drawn only while the reader has something unseen.
 */
export function banner(page: Page): Locator {
  return page.locator('lib-changes-banner');
}

/**
 * Press the changes banner in the frame that first sees it say `words`, and
 * resolve once it was pressed: the way to "What changed". Start it before the
 * write that causes the change, then await it, then {@link changesSheet}.
 *
 * **The banner stands for 1.5 seconds at most** while a marked row is on
 * screen (`CHANGE_SEEN_DWELL_MS`): the page then acknowledges, and the banner
 * goes. A click sent from the test after a poll saw the banner can arrive
 * after it is gone, so the press happens inside the page, in the same frame
 * as the check.
 */
export function pressBannerWhenItSays(
  page: Page,
  words: string
): Promise<unknown> {
  return page.waitForFunction(
    (said) => {
      const host = document.querySelector('lib-changes-banner');
      if (host?.textContent?.includes(said) !== true) return false;
      const button = host.querySelector('button');
      if (button === null) return false;
      button.click();
      return true;
    },
    words,
    { polling: 'raf', timeout: 20_000 }
  );
}

/**
 * "What changed", once the banner was pressed: the sheet is a child route
 * under the page's `sheet` segment.
 */
export async function changesSheet(page: Page): Promise<Locator> {
  await expect(page).toHaveURL(/\/sheet\/changes(\?.*)?$/);
  const dialog = sheet(page, 'What changed');
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * The mark a row wears beside its name: "New" or "Changed" (velista `0093`,
 * section 3). Absent from a row with nothing unseen.
 */
export function markOf(row: Locator): Locator {
  return row.locator('.content .mark');
}

/**
 * Resolves once the row named `name` has worn `word` ("New", "Changed") on
 * any frame. Start it before the write: the mark is drawn from the first read
 * after it, and the page acknowledges 1.5 seconds later, so a check made after
 * the write can come too late to see it.
 */
export function markDrawn(
  page: Page,
  name: string,
  word: string
): Promise<unknown> {
  return page.waitForFunction(
    ([wanted, mark]) =>
      [...document.querySelectorAll('lib-basket-row')].some(
        (row) =>
          row.querySelector('.content .name')?.textContent?.trim() === wanted &&
          row.querySelector('.content .mark')?.textContent?.trim() === mark
      ),
    [name, word] as const,
    { polling: 'raf', timeout: 20_000 }
  );
}

/**
 * On a zone list page, the session trip that holds `row`, opened: a trip of
 * the purchases no generated basket made (made by hand, or through the live
 * basket). Answers the group.
 *
 * **The trip can be far down the list.** Trips are ordered by when they
 * started, the page draws twenty at a time, and a session starts at its first
 * purchase and grows for as long as purchases come less than six hours apart.
 * Every basket generated from the list since then is a newer trip, and one run
 * of the suite generates some thirty five from Groceries. So "Show older trips"
 * is pressed until the session is drawn.
 *
 * Only a session's head is opened, told by its count ("3 lines", where a
 * basket's says "2 of 3 bought"): an open trip reads its rows, and opening
 * every basket's would be a read per trip.
 */
export async function openSessionHolding(
  page: Page,
  row: Locator
): Promise<Locator> {
  const heads = page.locator('lib-trip-group button.head');
  await expect(heads.first()).toBeVisible();
  const sessionHeads = heads.filter({
    has: page.locator('.count', { hasText: /^\s*\d+ lines?\s*$/ }),
  });
  const older = page.getByRole('button', { name: 'Show older trips' });
  const group = page.locator('lib-trip-group', { has: row }).first();

  for (;;) {
    for (const head of await sessionHeads.all()) {
      if ((await head.getAttribute('aria-expanded')) !== 'true') {
        await head.click();
        await expect(head).toHaveAttribute('aria-expanded', 'true');
      }
    }
    // An opened trip draws a skeleton until its rows are read.
    await expect(
      page.locator('lib-trip-group .fold.open li.skeleton')
    ).toHaveCount(0);
    if ((await group.count()) > 0) return group;

    if ((await older.count()) === 0) break;
    const drawn = await heads.count();
    await older.click();
    await expect.poll(() => heads.count()).toBeGreaterThan(drawn);
  }
  await expect(
    group,
    'no session trip on the page holds the row'
  ).toBeVisible();
  return group;
}

/** `text` as a pattern that matches it literally. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The tools row's filter control, whatever its count. */
export function filterTool(page: Page): Locator {
  return page.getByRole('button', { name: /^Filter and order/ });
}

/** Open the filter sheet from the tools row. */
export async function openFilterSheet(page: Page): Promise<Locator> {
  await filterTool(page).click();
  await expect(page).toHaveURL(/\/sheet\/filter$/);
  const dialog = sheet(page, 'Filter and order');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The chip row's chips, by label. */
export function chip(page: Page, label: string): Locator {
  return page.locator('lib-chip-row button.chip', { hasText: label });
}

/**
 * A second person: their own browser context, signed in to nothing, on the
 * same origin and with the same certificate allowance as the main page.
 * All three options are stated here rather than assumed. The runner's
 * `browser.newContext()` was seen to apply the config's storage state (the
 * walk of velista `0141`), but nothing documents which `use` options it
 * carries, so "Don't ask again" is stated too.
 */
export async function newVisitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    baseURL: VELISTA_BASE_URL,
    ignoreHTTPSErrors: true,
    storageState: SHOP_ASK_OFF_STATE,
  });
  return context.newPage();
}

/**
 * Open the share sheet as the owner, make a link, read it, and close the sheet.
 *
 * A basket has no link until somebody asks for one (velista `0094`): the sheet
 * opens on "This list has no link right now" and a Make a link button.
 */
export async function readShareLinkFromSheet(
  page: Page,
  basketId: string
): Promise<string> {
  await page.getByRole('button', { name: 'Share this list' }).click();
  await expect(page).toHaveURL(/\/sheet\/share$/);
  const dialog = sheet(page, 'Share this list');
  await dialog
    .getByRole('button', { name: 'Make a link', exact: true })
    .click();
  const link = dialog.locator('code.link-url');
  await expect(link).toHaveText(/\/s\/[A-Za-z0-9_-]+/);
  const url = (await link.textContent())?.trim() ?? '';
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expectBasketUrl(page, basketId);
  return url;
}

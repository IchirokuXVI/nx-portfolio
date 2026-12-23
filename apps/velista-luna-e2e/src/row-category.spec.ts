import { expect, test, type Locator, type Page } from '@playwright/test';
import { LIST_GROCERIES_ID } from '@portfolio/luna-shopper/test-fixtures';
import {
  addLine,
  ALICE_EMAIL,
  buyBasketRow,
  login,
  readLiveBasket,
  resetAliceWorld,
  type Session,
} from './support/api';
import {
  filterTool,
  gotButton,
  openFilterSheet,
  row,
  signIn,
} from './support/app';

/**
 * Velista 0226 on backend 0298: two groups each have a list with the same words on
 * it and no product. They are one row while the two lines store the same category or
 * both store none, and two rows otherwise, also when only one of them has a category.
 * Then each row says its category, stands under it, and goes to the other row.
 */

const SOUP = 'Soup row category e2e';
const PANTRY = 'Pantry row category e2e';

interface Category {
  id: string;
  parentId: string | null;
  name: { en: string };
}

test.describe('rows of one name in several categories (velista 0226)', () => {
  // The suite runs on a desktop browser, and this screen is made for a phone.
  test.use({ viewport: { width: 390, height: 844 } });

  let alice: Session;
  /** A second group with a list of its own, made for this file and deleted after it. */
  let zoneId = '';
  let pantryId = '';
  let first: Category;
  let second: Category;
  /** The line on Groceries, and the one on the other group's list. */
  let ours = '';
  let theirs = '';
  /** A second line on the other group's list, for the one test that adds it. */
  let third: string | null = null;

  const categorize = (lineId: string, categoryId: string | null) =>
    alice.patch(`/v1/lines/${lineId}`, { categoryId });

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    const zone = await alice.post<{ data: { id: string } }>('/v1/zones', {
      name: 'Row category e2e',
    });
    zoneId = zone.data.id;
    const list = await alice.post<{ id: string }>(`/v1/zones/${zoneId}/lists`, {
      name: PANTRY,
    });
    pantryId = list.id;

    const tree = await alice.get<{ categories: Category[] }>(
      '/v1/catalog/categories'
    );
    const roots = tree.categories
      .filter((one) => one.parentId === null)
      .sort((a, b) => a.name.en.localeCompare(b.name.en));
    [first, second] = roots;
  });

  test.beforeEach(async () => {
    await resetAliceWorld(alice);
    ours = (await addLine(alice, LIST_GROCERIES_ID, SOUP, 1)).id;
    theirs = (await addLine(alice, pantryId, SOUP, 1)).id;
  });

  test.afterEach(async () => {
    await alice.delete(`/v1/lines/${theirs}`);
    if (third !== null) {
      await alice.delete(`/v1/lines/${third}`);
      third = null;
    }
  });

  test.afterAll(async () => {
    if (alice === undefined) return;
    if (zoneId !== '') await alice.delete(`/v1/zones/${zoneId}`);
    await resetAliceWorld(alice);
    await alice.dispose();
  });

  async function openEverything(page: Page): Promise<string> {
    await signIn(page, ALICE_EMAIL);
    const live = await readLiveBasket(alice);
    await page.goto(`/en/shopping-lists/${live.id}`);
    await expect(row(page, SOUP).first()).toBeVisible();
    return live.id;
  }

  const mark = (scope: Locator) => scope.locator('[data-category-button]');

  /** The heading a row stands under. */
  const headingOf = (page: Page, held: Locator) =>
    page
      .locator('section.group', { has: held })
      .locator('h2.group-title > span')
      .first();

  test('one row with no category, then two rows that name theirs and lead to each other', async ({
    page,
  }) => {
    await openEverything(page);
    const soups = row(page, SOUP);

    await test.step('no category on either line: one row that says none', async () => {
      await expect(soups).toHaveCount(1);
      await expect(mark(soups)).toHaveCount(0);
    });

    await test.step('a category on one line only: two rows, and one says it has none', async () => {
      await categorize(ours, first.id);
      await expect(soups).toHaveCount(2);
      await expect(mark(soups.filter({ hasText: first.name.en }))).toHaveText(
        first.name.en
      );
      await expect(mark(soups.filter({ hasText: 'No category' }))).toHaveText(
        'No category'
      );
    });

    await test.step('two categories: two rows, on the open page', async () => {
      await categorize(theirs, second.id);
      await expect(soups).toHaveCount(2);

      const a = soups.filter({ hasText: first.name.en });
      const b = soups.filter({ hasText: second.name.en });
      await expect(mark(a)).toHaveText(first.name.en);
      await expect(mark(b)).toHaveText(second.name.en);
    });

    await test.step('grouped by category, each stands under its own', async () => {
      const filter = await openFilterSheet(page);
      await filter
        .getByRole('radio', { name: 'Category', exact: true })
        .check();
      await filter.getByRole('button', { name: /^Show \d+ lines?$/ }).click();
      for (const root of [first, second]) {
        await expect(
          headingOf(page, soups.filter({ hasText: root.name.en }))
        ).toHaveText(root.name.en);
      }
    });

    await test.step('the mark lists the other row and goes to it', async () => {
      const a = soups.filter({ hasText: first.name.en });
      const b = soups.filter({ hasText: second.name.en });
      await mark(a).click();
      const others = page.getByRole('dialog', {
        name: 'Also under other categories',
      });
      const target = others.getByRole('button');
      await expect(target).toHaveCount(1);
      await expect(target).toContainText(second.name.en);
      await expect(target).toContainText(PANTRY);

      await target.click();
      await expect(others).toHaveCount(0);
      await expect(b).toBeInViewport();
      await expect(mark(b)).toBeFocused();
    });

    await test.step('the same category on both: one row that says none', async () => {
      await categorize(theirs, first.id);
      await expect(soups).toHaveCount(1);
      await expect(mark(soups)).toHaveCount(0);
      await expect(headingOf(page, soups)).toHaveText(first.name.en);
    });
  });

  test('a jump up the page stops below the pinned field', async ({ page }) => {
    await categorize(ours, first.id);
    await categorize(theirs, second.id);
    // Under the first category and after "Soup" by name, so the two rows stand more
    // than a screen apart when they are grouped by category.
    for (let at = 1; at <= 12; at += 1) {
      const between = await addLine(
        alice,
        LIST_GROCERIES_ID,
        `Zest ${at} row category e2e`,
        1
      );
      await categorize(between.id, first.id);
    }
    await openEverything(page);
    const filter = await openFilterSheet(page);
    await filter.getByRole('radio', { name: 'Category', exact: true }).check();
    await filter.getByRole('button', { name: /^Show \d+ lines?$/ }).click();

    const soups = row(page, SOUP);
    const upper = soups.filter({ hasText: first.name.en });
    const lower = soups.filter({ hasText: second.name.en });
    // The page groups by category once it has the category tree, which it asks for here
    // and which can arrive after the sheet is gone. Every row is then drawn again.
    await expect(headingOf(page, upper)).toHaveText(first.name.en);
    await expect(headingOf(page, lower)).toHaveText(second.name.en);
    // The rows are grouped while the sheet is still falling. Once it is gone it hands
    // the focus back to the filter control, which brings the top of the page into view
    // and takes back a scroll made before that.
    await expect(filterTool(page)).toBeFocused();
    await mark(lower).scrollIntoViewIfNeeded();
    await expect(upper).not.toBeInViewport();

    await mark(lower).click();
    const others = page.getByRole('dialog', {
      name: 'Also under other categories',
    });
    await others.getByRole('button').click();
    // The popover names the other category, so the two rows are told apart by their
    // words only once it is gone.
    await expect(others).toHaveCount(0);
    await expect(mark(upper)).toBeFocused();
    await expect(upper).toBeInViewport();

    const dock = await page.locator('.composer-dock').boundingBox();
    const reached = await upper.boundingBox();
    if (dock === null || reached === null) {
      throw new Error('the field and the row are both drawn');
    }
    expect(reached.y).toBeGreaterThanOrEqual(dock.y + dock.height);
  });

  test('grouped by list, the popover says the amount of each line and goes to that one', async ({
    page,
  }) => {
    // One row of two lines with no category, beside one row in a category. An add
    // that states a category would set it on a line of the name that has none, so
    // the line of this list is in another category while the third one is made.
    await categorize(theirs, second.id);
    const added = await alice.post<{ line: { id: string } }>(
      `/v1/lists/${pantryId}/lines`,
      {
        content: SOUP,
        named: true,
        quantity: 1,
        unit: 'UNIT',
        categoryId: first.id,
      }
    );
    third = added.line.id;
    expect(third).not.toBe(theirs);
    await categorize(theirs, null);
    await alice.patch(`/v1/lines/${ours}`, { quantity: 2, from: 1 });
    await alice.patch(`/v1/lines/${theirs}`, { quantity: 3, from: 1 });

    await openEverything(page);
    const filter = await openFilterSheet(page);
    await filter.getByRole('radio', { name: /^List/ }).check();
    await filter.getByRole('button', { name: /^Show \d+ lines?$/ }).click();

    const soups = row(page, SOUP);
    await expect(soups).toHaveCount(3);
    await mark(soups.filter({ hasText: first.name.en })).click();
    const others = page.getByRole('dialog', {
      name: 'Also under other categories',
    });
    const named = others.getByRole('button');
    await expect(named).toHaveCount(2);
    await expect(
      named.filter({ hasText: PANTRY }).locator('.amount')
    ).toHaveText('3');
    await expect(
      named.filter({ hasNotText: PANTRY }).locator('.amount')
    ).toHaveText('2');

    await named.filter({ hasText: PANTRY }).click();
    await expect(others).toHaveCount(0);
    await expect(
      mark(page.locator(`[data-line-ids="${theirs}"]`))
    ).toBeFocused();
  });

  test('a buy of one leaves the other to buy', async ({ page }) => {
    await categorize(ours, first.id);
    await categorize(theirs, second.id);
    const basketId = await openEverything(page);
    const soups = row(page, SOUP);
    await expect(soups).toHaveCount(2);

    await buyBasketRow(alice, basketId, [ours], { quantity: 1, from: 1 });

    const a = soups.filter({ hasText: first.name.en });
    const b = soups.filter({ hasText: second.name.en });
    await expect(a.locator('.is-done')).toHaveCount(1);
    await expect(gotButton(b, SOUP)).toBeVisible();
    await expect(b.locator('.is-done')).toHaveCount(0);

    // The bought row says what was asked, and so does the popover of the other.
    await mark(b).click();
    const others = page.getByRole('dialog', {
      name: 'Also under other categories',
    });
    await expect(others.getByRole('button').locator('.amount')).toHaveText('1');

    const rows = (await readLiveBasket(alice)).rows.filter(
      (held) => held.content === SOUP
    );
    expect(
      Object.fromEntries(rows.map((held) => [held.rowKey, held.left]))
    ).toEqual({ [ours]: 0, [theirs]: 1 });
  });
});

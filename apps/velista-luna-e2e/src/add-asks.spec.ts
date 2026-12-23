import { expect, test, type Page } from '@playwright/test';
import {
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  addLine,
  ALICE_EMAIL,
  listLines,
  login,
  readLine,
  resetAliceWorld,
  type Session,
} from './support/api';
import { composerField, signIn } from './support/app';

/**
 * Velista 0230 on backend 0300: a typed name that a line with no product already holds
 * asks where it goes. A choice adds one to the line, and a new line of the name goes in
 * a category the name does not have. The rows of the list then say their categories.
 */

const CREAM = 'Cream add asks e2e';

test.describe('a typed name already on the list (velista 0230)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  let alice: Session;
  let held = '';

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
  });

  test.beforeEach(async () => {
    await resetAliceWorld(alice);
    held = (await addLine(alice, LIST_GROCERIES_ID, CREAM, 1)).id;
  });

  test.afterAll(async () => {
    if (alice === undefined) return;
    await resetAliceWorld(alice);
    await alice.dispose();
  });

  const creams = async () =>
    (await listLines(alice, LIST_GROCERIES_ID)).filter(
      (line) => line.content === CREAM
    );

  async function ask(page: Page): Promise<void> {
    await composerField(page).fill(CREAM);
    await page
      .locator('lib-line-composer')
      .getByRole('button', { name: 'Add', exact: true })
      .click();
    await expect(page.locator('lib-add-choice')).toBeVisible();
  }

  async function openList(page: Page): Promise<void> {
    await signIn(page, ALICE_EMAIL);
    await page.goto(`/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`);
    await expect(
      page.locator(`lib-line-list [data-line-id="${held}"]`)
    ).toBeVisible();
  }

  test('asks about one line, and a choice adds one to it', async ({ page }) => {
    await openList(page);
    await ask(page);

    const rows = page.locator('lib-add-choice button.row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toBeFocused();
    await expect(rows.first()).toHaveAccessibleName(
      `Add 1 to ${CREAM}, No category: 1 to 2`
    );
    await expect(rows.last()).toHaveText('A new line');
    expect(await creams()).toHaveLength(1);

    await page.keyboard.press('Enter');

    await expect(page.locator('lib-add-choice')).toHaveCount(0);
    await expect(composerField(page)).toHaveValue('');
    await expect
      .poll(
        async () => (await readLine(alice, LIST_GROCERIES_ID, held)).quantity
      )
      .toBe(2);
    expect(await creams()).toHaveLength(1);
  });

  test('makes a new line in a free category, and never in one the name has', async ({
    page,
  }) => {
    await openList(page);
    await ask(page);
    await page.locator('lib-add-choice button.row.new').click();

    const options = page.locator('lib-add-choice-step .option');
    const none = page.getByRole('radio', {
      name: `No category: ${CREAM} is already on your list in this category`,
    });
    await expect(none).toHaveAttribute('aria-disabled', 'true');
    // Escape goes back to the question, and "A new line" has the focus.
    await page.keyboard.press('Escape');
    await expect(page.locator('lib-add-choice button.row.new')).toBeFocused();
    await page.keyboard.press('Enter');

    // A category the name has takes no press. Forced, because Playwright waits for
    // an `aria-disabled` control to become enabled.
    await options.first().click({ force: true });
    await expect(options.first()).toBeVisible();
    expect(await creams()).toHaveLength(1);

    // The first root of the tree, whatever this catalog calls it.
    const root = (await options.nth(1).locator('.name').innerText()).trim();
    await options.nth(1).click();

    await expect(page.locator('lib-add-choice')).toHaveCount(0);
    await expect(composerField(page)).toHaveValue('');
    await expect.poll(async () => (await creams()).length).toBe(2);
    const made = (await creams()).find((line) => line.id !== held);
    expect(made).toMatchObject({ quantity: 1 });

    // The two rows are told apart by their category.
    const categoryOf = (id: string) =>
      page.locator(`lib-line-list [data-line-id="${id}"] .category`);
    await expect(categoryOf(held)).toHaveText('No category');
    await expect(categoryOf(made?.id ?? '')).toHaveText(root);

    // The question names both, the line with no category first, and both are taken.
    await ask(page);
    const rows = page.locator('lib-add-choice button.row');
    await expect(rows.locator('.product')).toHaveText(['No category', root]);
    await rows.last().click();
    await expect(options.nth(0)).toContainText('On your list');
    await expect(options.nth(1)).toContainText('On your list');
    await expect(options.nth(2)).not.toContainText('On your list');
  });
});

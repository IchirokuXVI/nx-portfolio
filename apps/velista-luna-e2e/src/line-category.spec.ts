import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  ALICE_EMAIL,
  login,
  resetAliceWorld,
  type Session,
} from './support/api';
import { composerField, sheet, signIn } from './support/app';

/**
 * Velista 0225 on backend 0297: a line added by its name alone says its category on
 * its own page, a person sets one of the catalog's roots and clears it again, and
 * both answers survive a reload.
 */

const ADDED = 'Napkins category e2e';

/** The category row of the line page, which is a button for a person who may edit. */
function categoryRow(page: Page): Locator {
  return page.locator('ul.rows').getByRole('button', { name: /^Category/ });
}

test.describe('the category of a line with no product (velista 0225)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  let alice: Session;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
  });

  test.beforeEach(async () => {
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    await resetAliceWorld(alice);
    await alice?.dispose();
  });

  test('is set and cleared from the line page, and both survive a reload', async ({
    page,
  }) => {
    await signIn(page, ALICE_EMAIL);
    await page.goto(`/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`);

    const added = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname ===
          `/v1/lists/${LIST_GROCERIES_ID}/lines`
    );
    await composerField(page).fill(ADDED);
    await page
      .locator('lib-line-composer')
      .getByRole('button', { name: 'Add', exact: true })
      .click();
    const { line } = (await (await added).json()) as { line: { id: string } };
    const linePath = `/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}/lines/${line.id}`;

    await page.goto(linePath);
    await expect(categoryRow(page)).toContainText('No category');

    await categoryRow(page).click();
    await expect(page).toHaveURL(new RegExp(`${linePath}/sheet/category$`));
    const dialog = sheet(page, `What category is ${ADDED} in?`);
    const rows = dialog.getByRole('radio');
    await expect(
      dialog.getByRole('radio', { name: 'No category', exact: true })
    ).toBeChecked();
    await expect.poll(() => rows.count()).toBeGreaterThan(1);

    // The first root of the tree, whatever this catalog calls it.
    const root = (
      await dialog.locator('.choice .name').nth(1).innerText()
    ).trim();
    await rows.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`${linePath}$`));
    await expect(categoryRow(page)).toContainText(root);

    await page.reload();
    await expect(categoryRow(page)).toContainText(root);

    await categoryRow(page).click();
    await dialog
      .getByRole('radio', { name: 'No category', exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${linePath}$`));
    await expect(categoryRow(page)).toContainText('No category');

    await page.reload();
    await expect(categoryRow(page)).toContainText('No category');
  });
});

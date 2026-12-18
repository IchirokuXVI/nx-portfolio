import { expect, test, type Page } from '@playwright/test';
import {
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  ALICE_EMAIL,
  deleteLine,
  login,
  readLine,
  resetAliceWorld,
  type LineView,
  type Session,
} from './support/api';
import { signIn } from './support/app';

/**
 * An old buy opens its own sheet (velista `0222`).
 *
 * A line bought three, so it is at 0 and drawn only under its trip. Its row opens the
 * sheet of that buy, which names the buyer and the amount. Lowered to 2 and added, the
 * line is in To buy at 2. Opened again, the sheet says how many are on the list. "See
 * the line" replaces it with the line sheet, and closing that one lands on the list.
 */

const NAME = 'Old buy sheet e2e';
const LIST_URL = `/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`;

/** The row of the line under the trip it was bought on, opened. */
async function openTripRow(page: Page): Promise<void> {
  const group = page.locator('lib-trip-group', {
    has: page.locator('lib-trip-row', { hasText: NAME }),
  });
  // A folded trip reads its rows when it opens, so look for the head first.
  const heads = page.locator('lib-trip-group button.head');
  await expect(heads.first()).toBeVisible();
  if ((await group.count()) === 0) {
    for (const head of await heads.all()) {
      if ((await head.getAttribute('aria-expanded')) !== 'true') {
        await head.click();
      }
      if ((await group.count()) > 0) break;
    }
  }
  await group
    .locator('lib-trip-row', { hasText: NAME })
    .getByText(NAME)
    .click();
}

test.describe('an old buy opens its own sheet (velista 0222)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  let alice: Session;
  let lineId = '';

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    await resetAliceWorld(alice);
    const answer = await alice.post<{ line: LineView }>(
      `/v1/lists/${LIST_GROCERIES_ID}/lines`,
      { content: NAME, named: true, quantity: 3, unit: 'UNIT' }
    );
    lineId = answer.line.id;
    // Bought outside a basket: a trip of its own, and the line at 0.
    await alice.post(`/v1/lines/${lineId}/settle`, {
      outcome: 'BOUGHT',
      quantity: 3,
      unit: 'UNIT',
    });
    expect((await readLine(alice, LIST_GROCERIES_ID, lineId)).quantity).toBe(0);
  });

  test.afterAll(async () => {
    if (lineId !== '') await deleteLine(alice, lineId);
    await alice?.dispose();
  });

  test('puts an old buy back on the list, and leads to the line', async ({
    page,
  }) => {
    await signIn(page, ALICE_EMAIL);
    await page.goto(LIST_URL);

    await openTripRow(page);
    const sheet = page.getByRole('dialog', { name: NAME });
    await expect(page).toHaveURL(
      /\/sheet\/trips\/(basket|session)\/[^/]+\/lines\/[0-9a-f-]{36}$/
    );
    // The reader is "You", and the amount is the trip's.
    await expect(sheet.locator('ol.story')).toContainText('You bought 3');
    const stepper = sheet.locator('lib-quantity-stepper.variant-sheet');
    await expect(stepper).toHaveAttribute('data-value', '3');

    // Lowered to 2, and added.
    await stepper.locator('button').first().click();
    await expect(stepper).toHaveAttribute('data-value', '2');
    await sheet.getByRole('button', { name: 'Add 2 to the list' }).click();
    await expect(sheet.getByText('Added')).toBeVisible();
    await expect(sheet).toHaveCount(0);

    await expect
      .poll(
        async () => (await readLine(alice, LIST_GROCERIES_ID, lineId)).quantity
      )
      .toBe(2);
    const toBuy = page.locator('lib-line-row', { hasText: NAME });
    await expect(
      toBuy.locator('lib-quantity-stepper.variant-row')
    ).toHaveAttribute('data-value', '2');

    // Opened again, it says how many are on the list now.
    await openTripRow(page);
    await expect(sheet.getByText('Already 2 on the list')).toBeVisible();
    await expect(
      sheet.getByRole('button', { name: 'Add 3 more' })
    ).toBeVisible();

    // The link gives the sheet's place to the line sheet.
    await sheet.getByRole('button', { name: 'See the line' }).click();
    await expect(page).toHaveURL(/\/sheet\/lines\/[0-9a-f-]{36}\/detail$/);
    const lineSheet = page.getByRole('dialog');
    await expect(lineSheet).toHaveCount(1);
    await expect(lineSheet.locator('ol.story')).toHaveCount(0);

    // Closing it lands on the list, not on the sheet of the buy.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${LIST_URL}$`));
    await expect(toBuy).toBeVisible();
  });
});

import { expect, test } from '@playwright/test';
import {
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  ALICE_EMAIL,
  buyBasketRow,
  deleteLine,
  login,
  readLine,
  readLiveBasket,
  resetAliceWorld,
  type LineView,
  type Session,
} from './support/api';
import { signIn } from './support/app';

/**
 * A changed amount is saved when the line sheet closes (velista `0219`).
 *
 * The reproduction of the shopper's report: a bought line, opened from the trip
 * history through the sheet of its buy (velista `0222`), raised to 1 in its
 * sheet, and closed with a tap outside. Before the plan no request left and the
 * line stayed at 0. Now it is in To buy at 1, also after a reload of the page.
 */

const NAME = 'Closed sheet e2e';

test.describe('a changed amount is saved when the line sheet closes (velista 0219)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  let alice: Session;
  let lineId = '';

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    await resetAliceWorld(alice);
    const answer = await alice.post<{ line: LineView }>(
      `/v1/lists/${LIST_GROCERIES_ID}/lines`,
      { content: NAME, named: true, quantity: 1, unit: 'UNIT' }
    );
    lineId = answer.line.id;
    // Bought through the live basket, so the line is at 0 and drawn under a trip.
    const live = await readLiveBasket(alice);
    await buyBasketRow(alice, live.id, [lineId], { quantity: 1, from: 1 });
    expect((await readLine(alice, LIST_GROCERIES_ID, lineId)).quantity).toBe(0);
  });

  test.afterAll(async () => {
    if (lineId !== '') await deleteLine(alice, lineId);
    await alice?.dispose();
  });

  test('a bought line raised to 1 and closed with a tap outside is in To buy at 1 after a reload', async ({
    page,
  }) => {
    await signIn(page, ALICE_EMAIL);
    await page.goto(`/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`);

    // The newest trip, folded until opened: its rows are read when it opens.
    const head = page.locator('lib-trip-group').first().locator('button.head');
    await expect(head).toBeVisible();
    if ((await head.getAttribute('aria-expanded')) !== 'true') {
      await head.click();
    }
    await page
      .locator('lib-trip-row', { hasText: NAME })
      .getByText(NAME)
      .click();
    // A trip row opens the sheet of that buy (velista 0222), which leads to the line.
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'See the line' })
      .click();
    await expect(page).toHaveURL(/\/sheet\/lines\/[0-9a-f-]{36}\/detail$/);
    // The line sheet opened from there ignores presses in its first 400 ms.
    await page.waitForTimeout(500);

    const dialog = page.getByRole('dialog');
    const stepper = dialog
      .locator('lib-quantity-stepper.variant-sheet')
      .first();
    await expect(stepper).toHaveAttribute('data-value', '0');
    await stepper.getByRole('button', { name: /^Add/ }).click();
    await expect(stepper).toHaveAttribute('data-value', '1');

    // A tap outside the sheet, on its scrim, and no Save.
    await page.locator('.scrim').click({ position: { x: 20, y: 20 } });
    await expect(dialog).toHaveCount(0);

    await expect
      .poll(
        async () => (await readLine(alice, LIST_GROCERIES_ID, lineId)).quantity
      )
      .toBe(1);

    await page.reload();
    const toBuy = page.locator('lib-line-row', { hasText: NAME });
    await expect(
      toBuy.locator('lib-quantity-stepper.variant-row')
    ).toHaveAttribute('data-value', '1');
  });
});

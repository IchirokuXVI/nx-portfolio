import { expect, test, type Page } from '@playwright/test';
import {
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  ALICE_EMAIL,
  buyBasketRow,
  deleteLine,
  listLines,
  login,
  readLine,
  readLiveBasket,
  resetAliceWorld,
  type LineView,
  type Session,
} from './support/api';
import { composerField, signIn } from './support/app';

/**
 * The line sheet saves by itself (velista `0221`, backend `0293`).
 *
 * - A line at 0, opened from its trip through "See the line" (velista `0222`), raised
 *   to 3 in its sheet and closed with a tap outside, is in To buy at 3 after a reload.
 * - A line given the name of another keeps that name, and both lines stay. Its sheet
 *   offers the merge under the name field, and the merge leaves one line with the sum.
 */

const AT_ZERO = 'Saves by itself e2e';
const TAKEN = 'Taken name e2e';
const OTHER = 'Another name e2e';

async function openList(page: Page): Promise<void> {
  await page.goto(`/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`);
  await expect(composerField(page)).toBeVisible();
}

/** The row of the line named `name` under the trip it was bought on, opened. */
async function openTripRow(page: Page, name: string): Promise<void> {
  const group = page.locator('lib-trip-group', {
    has: page.locator('lib-trip-row', { hasText: name }),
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
    .locator('lib-trip-row', { hasText: name })
    .getByText(name)
    .click();
}

/** Lines of Groceries whose name is `content`. */
async function linesNamed(
  alice: Session,
  content: string
): Promise<LineView[]> {
  return (await listLines(alice, LIST_GROCERIES_ID)).filter(
    (line) => line.content === content
  );
}

test.describe('the line sheet saves by itself (velista 0221)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  let alice: Session;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
  });

  test.beforeEach(async () => {
    // Deletes every line an earlier run added to Groceries.
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    await resetAliceWorld(alice);
    await alice?.dispose();
  });

  test('a line at 0 raised to 3 and closed with a tap outside is in To buy at 3 after a reload', async ({
    page,
  }) => {
    const made = await alice.post<{ line: LineView }>(
      `/v1/lists/${LIST_GROCERIES_ID}/lines`,
      { content: AT_ZERO, named: true, quantity: 1, unit: 'UNIT' }
    );
    const lineId = made.line.id;
    const live = await readLiveBasket(alice);
    await buyBasketRow(alice, live.id, [lineId], { quantity: 1, from: 1 });
    expect((await readLine(alice, LIST_GROCERIES_ID, lineId)).quantity).toBe(0);

    await signIn(page, ALICE_EMAIL);
    await openList(page);
    // A line at 0 is drawn only under its trip. Its row opens the sheet of the buy,
    // and "See the line" gives that sheet's place to the line sheet (velista 0222).
    await openTripRow(page, AT_ZERO);
    const buySheet = page.getByRole('dialog', { name: AT_ZERO });
    await buySheet.getByRole('button', { name: 'See the line' }).click();
    await expect(page).toHaveURL(/\/sheet\/lines\/[0-9a-f-]{36}\/detail$/);

    const dialog = page.getByRole('dialog');
    const stepper = dialog.locator('.amount lib-quantity-stepper');
    await expect(stepper).toHaveAttribute('data-value', '0');
    // Opened from the sheet of a buy, the line sheet ignores every press that starts
    // in its first 400 ms (velista 0222, target 19), so a double tap on the link
    // does not land on a control. The presses below come after it.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the window is a fixed 400 ms
    await page.waitForTimeout(500);
    // No Save in the sheet any more.
    await expect(
      dialog.getByRole('button', { name: 'Save', exact: true })
    ).toHaveCount(0);
    for (let press = 0; press < 3; press += 1) {
      await stepper.getByRole('button', { name: /^Add/ }).click();
    }
    await expect(stepper).toHaveAttribute('data-value', '3');

    // A tap outside the sheet, on its scrim, inside the beat.
    await page.locator('.scrim').click({ position: { x: 20, y: 20 } });
    await expect(dialog).toHaveCount(0);

    await expect
      .poll(
        async () => (await readLine(alice, LIST_GROCERIES_ID, lineId)).quantity
      )
      .toBe(3);

    await page.reload();
    const row = page.locator(`li.line[data-line-id="${lineId}"]`);
    await expect(
      row.locator('lib-quantity-stepper.variant-row')
    ).toHaveAttribute('data-value', '3');

    await deleteLine(alice, lineId);
  });

  test('a taken name is saved and both lines stay, then the offer under the field merges them into one with the sum', async ({
    page,
  }) => {
    const first = await alice.post<{ line: LineView }>(
      `/v1/lists/${LIST_GROCERIES_ID}/lines`,
      { content: TAKEN, named: true, quantity: 2, unit: 'UNIT' }
    );
    const second = await alice.post<{ line: LineView }>(
      `/v1/lists/${LIST_GROCERIES_ID}/lines`,
      { content: OTHER, named: true, quantity: 3, unit: 'UNIT' }
    );

    await signIn(page, ALICE_EMAIL);
    await openList(page);
    const rowOf = (lineId: string) =>
      page.locator(`li.line[data-line-id="${lineId}"]`);
    await rowOf(second.line.id)
      .locator('[data-line-row]')
      .getByText(OTHER, { exact: true })
      .click();

    const dialog = page.getByRole('dialog');
    const name = dialog.locator('#line-detail-name');
    await name.fill(TAKEN);
    // Closed with a tap outside: the name is written as the sheet closes.
    await page.locator('.scrim').click({ position: { x: 20, y: 20 } });
    await expect(dialog).toHaveCount(0);

    await expect
      .poll(async () => (await linesNamed(alice, TAKEN)).length)
      .toBe(2);

    await page.reload();
    await expect(rowOf(first.line.id)).toContainText(TAKEN);
    await expect(rowOf(second.line.id)).toContainText(TAKEN);

    // The second line's sheet offers the merge under its name field.
    await rowOf(second.line.id)
      .locator('[data-line-row]')
      .getByText(TAKEN, { exact: true })
      .click();
    const offer = dialog.locator('.same-name');
    await expect(offer).toContainText(`Another line is called “${TAKEN}”`);
    await offer.getByRole('button', { name: 'Merge' }).click();
    await expect(dialog.locator('.merge-question')).toContainText('5');

    const merged = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `/v1/lines/${second.line.id}/merge`
    );
    await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
    expect((await merged).status()).toBe(201);

    await expect
      .poll(async () => (await linesNamed(alice, TAKEN)).map((line) => line.id))
      .toEqual([second.line.id]);
    expect(
      (await readLine(alice, LIST_GROCERIES_ID, second.line.id)).quantity
    ).toBe(5);
    // The line above survives, the newer one since backend 0296, which is this
    // one: the sheet stays on it, and the other row leaves the list.
    await expect(page).toHaveURL(
      new RegExp(`/sheet/lines/${second.line.id}/detail`)
    );
    await expect(rowOf(first.line.id)).toHaveCount(0);
    await expect(
      dialog.locator('.amount lib-quantity-stepper')
    ).toHaveAttribute('data-value', '5');
    await expect(dialog.locator('.same-name')).toHaveCount(0);
  });
});

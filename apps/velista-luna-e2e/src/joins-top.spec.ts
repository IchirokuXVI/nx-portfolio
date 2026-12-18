import { expect, test, type Page } from '@playwright/test';
import {
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  ALICE_EMAIL,
  login,
  resetAliceWorld,
  setLineQuantity,
  type LineView,
  type Session,
} from './support/api';
import { composerField, signIn } from './support/app';

/**
 * Velista 0223, section 1, and backend 0296: the line that most recently joined a
 * zone list is drawn first. A new line joins, and so does a line raised from 0. A
 * search keeps its rows where they were while its words stay, so a line raised from
 * 0 in the results goes to the top of To buy only once the field is cleared (the
 * owner, 2026-12-18).
 */

const ADDED = 'Paprika joins e2e';
const AT_ZERO = 'Saffron joins e2e';
const NEWER = 'Cumin joins e2e';

async function visitGroceries(page: Page): Promise<void> {
  await page.goto(`/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`);
  await expect(composerField(page)).toBeVisible();
}

/** The ids of the zone list's rows, top to bottom. */
function drawnIds(page: Page): Promise<string[]> {
  return page
    .locator('lib-line-list li.line')
    .evaluateAll((rows) =>
      rows.map((row) => row.getAttribute('data-line-id') ?? '')
    );
}

async function addLine(
  s: Session,
  content: string,
  quantity: number
): Promise<LineView> {
  const answer = await s.post<{ line: LineView }>(
    `/v1/lists/${LIST_GROCERIES_ID}/lines`,
    { content, quantity }
  );
  return answer.line;
}

test.describe('a line that joins the zone list is drawn at the top (velista 0223)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  let alice: Session;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
  });

  test.afterAll(async () => {
    await resetAliceWorld(alice);
    await alice?.dispose();
  });

  test.beforeEach(async () => {
    await resetAliceWorld(alice);
  });

  test('a new line is the first row after a reload', async ({ page }) => {
    await signIn(page, ALICE_EMAIL);
    await visitGroceries(page);
    const before = await drawnIds(page);
    expect(before.length).toBeGreaterThanOrEqual(2);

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
    const body = (await (await added).json()) as { line: LineView };
    const lineId = body.line.id;

    await expect.poll(async () => (await drawnIds(page))[0]).toBe(lineId);

    await page.reload();
    await expect(composerField(page)).toBeVisible();
    await expect.poll(async () => (await drawnIds(page))[0]).toBe(lineId);
  });

  test('a line raised from 0 in a search keeps its place, and is first once the field is cleared', async ({
    page,
  }) => {
    const zero = await addLine(alice, AT_ZERO, 1);
    await setLineQuantity(alice, zero.id, 0);
    // Joined after the line at 0, so it is drawn above it in the results.
    const newer = await addLine(alice, NEWER, 1);

    await signIn(page, ALICE_EMAIL);
    await visitGroceries(page);
    await composerField(page).fill('joins e2e');
    await expect.poll(() => drawnIds(page)).toEqual([newer.id, zero.id]);

    const row = page.locator(`li.line[data-line-id="${zero.id}"]`);
    const stepper = row.locator('lib-quantity-stepper');
    await expect(stepper).toHaveAttribute('data-value', '0');
    const raised = page.waitForResponse(
      (response) =>
        response.request().method() !== 'GET' &&
        new URL(response.url()).pathname.startsWith(`/v1/lines/${zero.id}`)
    );
    await stepper.locator('.step.plus').click();
    expect((await raised).ok()).toBe(true);
    await expect(stepper).toHaveAttribute('data-value', '1');

    // The result that joined stays where it was while the words stay.
    expect(await drawnIds(page)).toEqual([newer.id, zero.id]);

    await composerField(page).fill('');
    await expect.poll(async () => (await drawnIds(page))[0]).toBe(zero.id);
  });
});

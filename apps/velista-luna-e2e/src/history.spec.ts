import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  LINE_EGGS_ID,
  LINE_MILK_ID,
  LIST_GROCERIES_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  ALICE_EMAIL,
  lineSettlements,
  listBaskets,
  login,
  purchaseSessionRows,
  purchaseSessions,
  readLine,
  resetAliceWorld,
  type Session,
} from './support/api';
import {
  expectBasketUrl,
  gotButton,
  namedRow,
  openFilterSheet,
  openLiveBasket,
  sheet,
  signIn,
  undoGotButton,
} from './support/app';

/**
 * Purchases with no basket made for them (velista plan 0224, section 3.5,
 * which is velista `0096` section 3.5 without its "Bought" tab, decision D4:
 * velista `0095` section 3 was never built).
 *
 * Alice buys one line from the live basket with a shop chosen, and one by hand
 * from the zone list's line sheet with no shop. Neither is a generated basket,
 * so both land in one session: on the zone list a trip whose head is a date
 * and no name, where each row names who bought it, and in the API's history a
 * `SESSION` entry whose rows carry a price for the first and none for the
 * second.
 *
 * **Milk at the shop and Eggs by hand**, where section 3.5 names Eggs and
 * Bread. A buy by hand with no shop is priced too: the gateway reads the
 * cheapest price of the line's product across the buyer's shops (backend
 * `0202`, section 2), so Bread, which names the seeded bread, is never bought
 * with no price. Eggs names no product, so nothing can price it, and Milk is
 * the line the demo store prices at the shop.
 *
 * Every number is read as this spec left it. The session is six hours wide and
 * other specs buy in it too, so the entry and its rows are found by what this
 * spec wrote, and the amounts are asserted as present, not as exact. The live
 * basket buy is taken back by the next spec's reset; the buy by hand stays in
 * the line's history, as the over bought specs leave theirs, and the reset puts
 * the line's amount back.
 */
test.describe('purchases with no basket made for them', () => {
  let alice: Session;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    await alice?.dispose();
  });

  test('a buy from the live basket and one by hand make one dated session', async ({
    page,
  }) => {
    const earlier = new Set([
      ...(await settlementIds(alice, LINE_MILK_ID)),
      ...(await settlementIds(alice, LINE_EGGS_ID)),
    ]);

    await test.step('1. a buy from the live basket at a shop, and one by hand', async () => {
      const open = (await listBaskets(alice)).filter(
        (basket) => basket.kind === 'GENERATED' && basket.status === 'OPEN'
      );
      expect(open).toEqual([]);

      await signIn(page, ALICE_EMAIL);
      await openLiveBasket(page);
      await chooseColon(page);

      const milk = namedRow(page, 'Milk');
      await gotButton(milk, 'Milk').click();
      await expect(undoGotButton(milk, 'Milk')).toBeVisible();
      await expect
        .poll(
          async () =>
            (await readLine(alice, LIST_GROCERIES_ID, LINE_MILK_ID)).quantity
        )
        .toBe(0);

      // By hand: the line's own sheet on the zone list, "I bought this", then
      // the amount it prefills and no shop.
      await page.goto(groceriesUrl());
      await page
        .locator(`li.line[data-line-id="${LINE_EGGS_ID}"] [data-line-row]`)
        .getByText('Eggs', { exact: true })
        .click();
      await expect(page).toHaveURL(/\/sheet\/lines\/[0-9a-f-]{36}\/detail$/);
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('button', { name: 'I bought this', exact: true })
        .click();
      await expect(dialog.getByText('How many did you get?')).toBeVisible();
      await dialog
        .getByRole('button', { name: 'Record it', exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (await readLine(alice, LIST_GROCERIES_ID, LINE_EGGS_ID)).quantity
        )
        .toBe(0);
    });

    await test.step('2. the zone list shows both under the newest dated trip', async () => {
      await page.goto(groceriesUrl());
      const group = await openNewestSession(page);

      // A session's head is its date: no name, so none of the "name · date"
      // a named trip carries.
      await expect(group.locator('button.head .name')).not.toContainText('·');

      // Each row names who bought it, then what was bought and what was asked
      // for. The name drawn for a line is the zone list's (velista `0145`), so
      // a row is found by its line.
      for (const lineId of [LINE_MILK_ID, LINE_EGGS_ID]) {
        await expect(
          group.locator(`lib-trip-row button[data-line-id="${lineId}"]`)
        ).toHaveAccessibleName(
          /, Bought · \S[^,]*, \d+ bought, \d+ asked for$/
        );
      }
    });

    await test.step('3. the history holds one session with a price and none', async () => {
      // One settlement on each line came from step 1: the buy at the shop
      // with what it cost there, and the buy by hand with no price.
      const mine = async (lineId: string) =>
        (await lineSettlements(alice, lineId)).filter(
          (one) => !earlier.has(one.id)
        );
      await expect
        .poll(async () =>
          (await mine(LINE_MILK_ID)).map((one) => one.pricePaidCents ?? null)
        )
        .toEqual([expect.any(Number)]);
      expect(
        (await mine(LINE_EGGS_ID)).map((one) => one.pricePaidCents ?? null)
      ).toEqual([null]);

      // Newest by its last purchase: entries are listed by when they started,
      // and a session six hours wide can have started before a generated
      // basket another spec made since.
      const entries = await purchaseSessions(alice);
      const [newest] = [...entries].sort((a, b) =>
        b.endedAt.localeCompare(a.endedAt)
      );
      expect(newest.kind).toBe('SESSION');

      const rowsRead = await purchaseSessionRows(alice, newest.kind, newest.id);
      // A row is one line at one price (backend `0143`), so a line bought at
      // two prices in one session is two rows: each is asked for by its price.
      const milk = rowsRead.filter((one) => one.lineId === LINE_MILK_ID);
      const eggs = rowsRead.filter((one) => one.lineId === LINE_EGGS_ID);
      expect(
        milk.some((one) => one.outcome === 'BOUGHT' && one.pricePaid !== null)
      ).toBe(true);
      expect(
        eggs.some((one) => one.outcome === 'BOUGHT' && one.pricePaid === null)
      ).toBe(true);
    });
  });
});

/** The Groceries page of the weekly group. */
function groceriesUrl(): string {
  return `/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`;
}

/** The ids of every settlement of a zone line, reverted or not. */
async function settlementIds(s: Session, lineId: string): Promise<string[]> {
  return (await lineSettlements(s, lineId)).map((one) => one.id);
}

/**
 * Choose Mercadona Colón in the basket's filter sheet, the flow of
 * `shop.spec.ts` step 4, so a buy carries the scope of that shop.
 */
async function chooseColon(page: Page): Promise<void> {
  const dialog = await openFilterSheet(page);
  await dialog
    .getByRole('button', {
      name: /^(Choose|Change) the shop you are buying at$/,
    })
    .click();
  await expect(page).toHaveURL(/\/sheet\/filter\/shop$/);
  const picker = sheet(page, 'Buying at');
  await picker
    .locator('lib-franchise-buttons button', { hasText: 'Mercadona' })
    .click();
  await picker.locator('label.row', { hasText: 'Colón' }).first().click();
  await expect(page).toHaveURL(/\/sheet\/filter$/);
  await sheet(page, 'Filter and order')
    .getByRole('button', { name: /^Show \d+ lines?$/ })
    .click();
  await expectBasketUrl(page, 'live');
  await expect(page.locator('lib-filter-sheet')).toHaveCount(0);
}

/**
 * The newest session on a zone list page, opened. Trips are listed newest
 * first, and a session's head carries no name, so it is the first head with
 * no "name · date" in it. A folded trip reads its rows when it opens.
 */
async function openNewestSession(page: Page): Promise<Locator> {
  const heads = page.locator('lib-trip-group button.head');
  await expect(heads.first()).toBeVisible();
  const head = heads.filter({ hasNotText: '·' }).first();
  await expect(head).toBeVisible();
  if ((await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click();
  }
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  const label = (await head.locator('.name').textContent())?.trim() ?? '';
  return page.locator('lib-trip-group', {
    has: page.locator('button.head .name', {
      hasText: new RegExp(`^\\s*${escapeRegExp(label)}\\s*$`),
    }),
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

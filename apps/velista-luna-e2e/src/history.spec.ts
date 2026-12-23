import { expect, test, type Page } from '@playwright/test';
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
  setPieceEstimate,
  type Session,
} from './support/api';
import {
  expectBasketUrl,
  gotButton,
  namedRow,
  openFilterSheet,
  openLiveBasket,
  openSessionHolding,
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
 * the line the demo store prices at the shop, once it says what one piece holds:
 * the seeded milk is sold by the litre and counted in pieces (backend `0299`,
 * section 4).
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
    await setPieceEstimate(alice, LINE_MILK_ID, {
      amount: 1000,
      unit: 'MILLILITER',
    });
  });

  test.afterAll(async () => {
    if (alice === undefined) return;
    await setPieceEstimate(alice, LINE_MILK_ID, null);
    await alice.dispose();
  });

  test('a buy from the live basket and one by hand make one dated session', async ({
    page,
  }) => {
    const earlier = new Set([
      ...(await settlementIds(alice, LINE_MILK_ID)),
      ...(await settlementIds(alice, LINE_EGGS_ID)),
    ]);

    // A second of slack for the two clocks: core writes `settledAt`, and this
    // process reads its own.
    const stepOneStart = Date.now() - 1_000;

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

    await test.step('2. the zone list shows both under one dated trip', async () => {
      await page.goto(groceriesUrl());
      // Found by what it holds: the Eggs row with a buyer's name, which only a
      // session row draws (a basket's trip names no buyer). Not by its head:
      // an unnamed generated basket (`sync.spec.ts` makes one) is a bare date
      // too, and not as the newest trip: the session started at its first
      // purchase, and every basket generated since then is newer.
      const group = await openSessionHolding(
        page,
        page.locator(
          `lib-trip-row button[data-line-id="${LINE_EGGS_ID}"][aria-label*=", Bought · "]`
        )
      );

      // A session's head is its date and the number of its lines: no
      // "name · date", and no "N of M bought", which a basket's head says.
      const head = group.locator('button.head');
      await expect(head.locator('.name')).not.toContainText('·');
      await expect(head.locator('.count')).toHaveText(/^\s*\d+ lines?\s*$/);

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

      // The session that holds step 1's buys: a session whose last purchase
      // is no older than step 1. Not the entry that ended last: a generated
      // basket's entry ends with its last buy, and another spec's can be the
      // newest. Exactly one session can qualify, because two sessions are six
      // hours apart.
      const sessions = (await purchaseSessions(alice)).filter(
        (entry) =>
          entry.kind === 'SESSION' && Date.parse(entry.endedAt) >= stepOneStart
      );
      expect(sessions).toHaveLength(1);
      const [session] = sessions;

      const rowsRead = await purchaseSessionRows(
        alice,
        session.kind,
        session.id
      );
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

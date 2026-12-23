import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  LINE_MILK_ID,
  LIST_GROCERIES_ID,
  LIST_HARDWARE_ID,
  ZONE_WEEKLY_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  addLine,
  ALICE_EMAIL,
  DANA_EMAIL,
  lineSettlements,
  login,
  resetAliceWorld,
  setLineQuantity,
  setPieceEstimate,
  type Session,
} from './support/api';
import {
  closeSettleSheet,
  expectBasketUrl,
  generateBasket,
  gotButton,
  markDrawn,
  namedRow,
  newVisitor,
  openFilterSheet,
  openSettleSheet,
  pressBasketMenuRow,
  rows,
  sheet,
  signIn,
  undoGotButton,
} from './support/app';

/**
 * A generated basket, shared, to a named trip (velista plan 0224, section 3.2,
 * which is velista `0096` section 3.2 without the steps `shop.spec.ts` already
 * holds: search, filter, group, prices and what the next basket remembers).
 *
 * Alice draws a basket from Groceries and Hardware, names it, and shares it with
 * Dana by her username under "Share with", so Dana is on it as a named person
 * and not through a link. The basket follows its lists while it is open, a buy
 * at a chosen shop sends the scope and never an amount, and both people are
 * drawn as faces while both have it open. Finished, it is a named trip on the
 * zone list whose numbers no longer follow the line, and Alice can reopen it.
 *
 * Rows are asserted by name. The line Dana adds carries the run's stamp, as the
 * lines of `live.spec.ts` do. The basket is left open at the end: the next
 * spec's reset finishes it.
 */
test.describe('a generated basket, shared, to a named trip', () => {
  let alice: Session;
  let dana: Session;
  let danaPage: Page | undefined;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    dana = await login(DANA_EMAIL);
    await resetAliceWorld(alice);
    // The seeded milk is sold by the litre and its line counts pieces, so a buy of
    // it has a price only once the line says what one holds (backend `0299`,
    // section 4).
    await setPieceEstimate(alice, LINE_MILK_ID, {
      amount: 1000,
      unit: 'MILLILITER',
    });
  });

  test.afterAll(async () => {
    await danaPage?.context().close();
    await dana?.dispose();
    if (alice === undefined) return;
    await setPieceEstimate(alice, LINE_MILK_ID, null);
    await alice.dispose();
  });

  test('is shared with a person, follows its lists, and ends as a named trip', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const tripName = `Shared trip ${stamp}`;
    const screws = `Screws ${stamp}`;
    let basketId = '';

    await test.step('1. generate with sources and a person', async () => {
      await signIn(page, ALICE_EMAIL);
      // The request that makes the basket, watched from before the press: it
      // names Dana among the people it is shared with, by her account's id.
      const created = page.waitForRequest(
        (request) =>
          request.method() === 'POST' &&
          /\/v1\/baskets$/.test(new URL(request.url()).pathname)
      );
      basketId = await generateBasket(
        page,
        ['Groceries', 'Hardware'],
        tripName,
        // The picker names a person by their username in the group, which is
        // "dana" in the demo world; "Calm Harbour" is her account's name.
        ['dana']
      );
      const sent = (await created).postDataJSON() as {
        memberUserIds?: string[];
      };
      expect(sent.memberUserIds).toEqual([dana.userId]);
      for (const name of ['Milk', 'Bread', 'Eggs', 'Nails']) {
        await expect(namedRow(page, name)).toBeVisible();
      }

      await pressBasketMenuRow(page, 'People');
      const people = sheet(page, 'On this list');
      await expect(
        people.locator('li.person .person-name', {
          hasText: /^\s*(dana|Calm Harbour)\s*$/,
        })
      ).toBeVisible();
      await people.getByRole('button', { name: 'Close', exact: true }).click();
      await expectBasketUrl(page, basketId);
    });

    await test.step('2. it follows its lists', async () => {
      // The socket is up before anything is written over the gateway. With
      // its rows drawn, the page says "Not updating right now" for as long as
      // its socket is not connected (`basket-page.html`, `BasketStore.live`),
      // so this waits for the connection; it is not an absence check.
      await expect(page.getByText('Not updating right now')).toHaveCount(0);
      const marked = markDrawn(page, screws, 'New');

      await addLine(dana, LIST_HARDWARE_ID, screws, 1);

      await marked;
      await expect(namedRow(page, screws)).toBeVisible();
    });

    await test.step('3. a buy carries the shop and no amount', async () => {
      // The flow of `shop.spec.ts` step 4: the shop is chosen in the filter
      // sheet, through its picker.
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
      await expectBasketUrl(page, basketId);
      await expect(page.locator('lib-filter-sheet')).toHaveCount(0);

      const before = new Set(
        (await lineSettlements(alice, LINE_MILK_ID)).map((one) => one.id)
      );
      const milk = namedRow(page, 'Milk');
      const settle = page.waitForRequest(
        (request) =>
          request.method() === 'POST' &&
          new RegExp(`/v1/baskets/${basketId}/rows/[^/]+/settle$`).test(
            new URL(request.url()).pathname
          )
      );
      await gotButton(milk, 'Milk').click();
      const body = (await settle).postDataJSON() as Record<string, unknown>;
      await expect(undoGotButton(milk, 'Milk')).toBeVisible();

      // The scope of the price the row drew, and never a price: the server
      // reads what one cost at that scope (velista `0095`, section 6).
      expect(typeof body['priceScopeId']).toBe('string');
      expect(
        Object.keys(body).filter(
          (key) => key !== 'priceScopeId' && /price|cents/i.test(key)
        )
      ).toEqual([]);

      await expect
        .poll(async () =>
          (await lineSettlements(alice, LINE_MILK_ID))
            .filter((one) => !before.has(one.id) && one.revertedAt === null)
            .map((one) => one.pricePaidCents ?? null)
        )
        .toEqual([expect.any(Number)]);
    });

    await test.step('4. presence', async () => {
      // Dana is on the basket by name, so the basket's own URL is her way in.
      danaPage = await newVisitor(browser);
      await signIn(danaPage, DANA_EMAIL);
      await danaPage.goto(`/en/shopping-lists/${basketId}`);
      await expectBasketUrl(danaPage, basketId);
      await expect(namedRow(danaPage, 'Milk')).toBeVisible();

      const faces = page.getByRole('button', {
        name: 'See who is on this list',
      });
      await expect(faces.locator('.face')).toHaveCount(2);

      // The live basket has no presence room (backend `0130`, section 7), so the
      // faces are never drawn there. Its URL and not the tab: the tab goes on to
      // the newest open generated basket, which is this one.
      const second = await page.context().newPage();
      try {
        await second.goto('/en/shopping-lists/live');
        await expectBasketUrl(second, 'live');
        await expect(namedRow(second, 'Milk')).toBeVisible();
        await expect(
          second.getByRole('button', { name: 'See who is on this list' })
        ).toHaveCount(0);
      } finally {
        await second.close();
      }
    });

    await test.step('5. finish', async () => {
      await pressBasketMenuRow(page, 'Finish');
      await expect(page).toHaveURL(/\/sheet\/finish(\?.*)?$/);
      await sheet(page, 'Finish shopping?')
        .getByRole('button', { name: 'Finish shopping' })
        .click();
      await expectBasketUrl(page, basketId);

      await expect(page.locator('.finished[role="status"]')).toContainText(
        'This trip is finished.'
      );
      // The bar's parts stay, renamed for what the row is and disabled, and
      // no row offers a part that buys or skips.
      const eggs = namedRow(page, 'Eggs');
      await expect(
        eggs.getByRole('button', { name: 'Eggs is still to get', exact: true })
      ).toBeDisabled();
      await expect(
        eggs.getByRole('button', { name: 'Eggs, not skipped', exact: true })
      ).toBeDisabled();
      await expect(rowControls(page)).toHaveCount(0);

      // The pencil still opens the row's sheet, to read: it offers nothing to
      // settle (velista `0057`).
      const dialog = await openSettleSheet(page, 'Eggs');
      await expect(dialog.getByRole('button', { name: /^Got / })).toHaveCount(
        0
      );
      await expect(
        dialog.getByRole('button', { name: 'No stock', exact: true })
      ).toHaveCount(0);
      await closeSettleSheet(page, dialog, basketId);
    });

    await test.step('6. a named trip on the zone list', async () => {
      await page.goto(`/en/zones/${ZONE_WEEKLY_ID}/lists/${LIST_GROCERIES_ID}`);
      const milk = await openTripMilk(page, tripName);
      // Bought by the trip, so the buyer is not named: only a session row
      // names who bought it (velista `0222`). The name is the one the zone list
      // draws for the line, which is the product it shows at the prices it
      // reads (velista `0145`), and not the basket's favourite, so it is not
      // asserted here: the row is found by its line. It also changes when the
      // catalog answers, a moment after the row is drawn.
      await expect(milk).toHaveAccessibleName(
        /, Bought, 2 bought, 2 asked for$/
      );
    });

    await test.step('7. the numbers froze', async () => {
      await setLineQuantity(dana, LINE_MILK_ID, 7);
      await page.reload();
      const milk = await openTripMilk(page, tripName);
      await expect(milk).toHaveAccessibleName(
        /, Bought, 2 bought, 2 asked for$/
      );
    });

    await test.step('8. reopen', async () => {
      await page.goto(`/en/shopping-lists/${basketId}`);
      const finished = page.locator('.finished[role="status"]');
      await expect(finished).toBeVisible();
      await finished
        .getByRole('button', { name: 'Reopen', exact: true })
        .click();

      await expect(finished).toHaveCount(0);
      await expect(gotButton(namedRow(page, 'Eggs'), 'Eggs')).toBeVisible();
      await expect(rowControls(page).first()).toBeVisible();
    });
  });
});

/**
 * Every control a basket row offers to buy or to skip, by the names the default
 * row's bar carries while it can act (velista `0211`), and the compact row's
 * status circle, in case a device chose it.
 */
function rowControls(page: Page): Locator {
  return rows(page).getByRole('button', {
    name: /^(Bought, |Skip, |No stock, |Mark )/,
  });
}

/**
 * On a zone list page, the trip whose head carries `tripName`, opened, and the
 * row of the Milk line in it. A folded trip reads its rows when it opens.
 */
async function openTripMilk(page: Page, tripName: string): Promise<Locator> {
  const head = page
    .locator('lib-trip-group button.head')
    .filter({ hasText: tripName });
  await expect(head).toBeVisible();
  if ((await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click();
  }
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  const group = page.locator('lib-trip-group', {
    has: page.locator('button.head', { hasText: tripName }),
  });
  const milk = group.locator(
    `lib-trip-row button[data-line-id="${LINE_MILK_ID}"]`
  );
  await expect(milk).toBeVisible();
  return milk;
}

import { expect, test, type Page } from '@playwright/test';
import { LIST_HARDWARE_ID } from '@portfolio/luna-shopper/test-fixtures';
import { SHOP_ASK_OFF_KEY } from '../playwright.config';
import {
  addBasketLine,
  ALICE_EMAIL,
  buyBasketRow,
  DANA_EMAIL,
  listLines,
  login,
  readBasketRows,
  readLiveBasket,
  resetAliceWorld,
  type BasketRowView,
  type Session,
} from './support/api';
import {
  addInTheAisle,
  amountCell,
  amountField,
  chooseBasketView,
  expectBasketUrl,
  generateBasket,
  gotButton,
  newVisitor,
  openListsAndAmounts,
  openSettleSheet,
  pressBasketMenuRow,
  readShareLinkFromSheet,
  row,
  rows,
  sheet,
  signIn,
  stepAmount,
  undoGotButton,
} from './support/app';

/**
 * A registered participant (velista plan 0080, section 5.3, which is plan 0068
 * test 8).
 *
 * Dana is the one seeded user who passes a shared basket's all or nothing rule:
 * a registered member of the same group, with the full set on both of the lists
 * the basket draws from. So where a guest sees lines and nothing else, she sees
 * the zone behind them: which list asked for what, on the settle sheet.
 *
 * **How she gets on the basket is the share link**, opened while she is signed
 * in, which is the same act a guest performs in `guest.spec.ts` and the same
 * link. The join page never asks her anything: somebody already signed in is
 * attached as themselves, so the request carries her bearer, the gateway's
 * optional JWT resolves her, and core writes a `REGISTERED` row against her
 * account. That is the whole difference between the two specs, and the people
 * sheet is where it shows: her row carries no guest mark.
 *
 * The second half is the owner's, and it is the lists behind a row doing what
 * velista 0092 built them for: a line added in the aisle to one list, bought,
 * and then asked for again from the settle sheet, which the API confirms
 * reached the household's list.
 *
 * The last step is two baskets over one line (velista `0142`, backend `0203`).
 * The owner buys a line through her **own** basket, the permanent one, and the
 * member's open basket keeps the row crossed out, saying it was bought from
 * another shopping list, with nothing to undo it, and one change in the banner,
 * without a reload.
 */
test.describe('a registered participant', () => {
  let alice: Session;
  let dana: Page;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    await dana?.context().close();
    await alice?.dispose();
  });

  test('sees the zone through a shared basket, and the owner asks for an aisle line again', async ({
    page,
    browser,
  }) => {
    let basketId = '';
    let link = '';
    const aisleLine = `Torch ${Date.now()}`;
    // A line of its own, which the next run's reset deletes, so the purchase made
    // on it leaves nothing behind on the seeded lines the other specs read.
    const elsewhereLine = `Rope ${Date.now()}`;

    await test.step('1. Alice generates a basket from Groceries and Hardware and shares it', async () => {
      await signIn(page, ALICE_EMAIL);
      basketId = await generateBasket(
        page,
        ['Groceries', 'Hardware'],
        `Member trip ${Date.now()}`
      );
      link = await readShareLinkFromSheet(page, basketId);
      expect(link).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
    });

    await test.step('2. Dana, signed in, opens the share link and sees zone details', async () => {
      dana = await newVisitor(browser);
      await signIn(dana, DANA_EMAIL);
      // The path, for `guest.spec.ts` step 2's reason: the link names velista's
      // compiled in standalone origin, and what is under test is what the path
      // does for somebody who is already signed in.
      await dana.goto(new URL(link).pathname);

      // Straight to the basket, with nothing asked of her: the offer screen is
      // for a stranger, and she is a member of the group this list belongs to.
      await expectBasketUrl(dana, basketId);
      await expect(
        dana.getByRole('heading', { name: 'You’ve been invited to shop' })
      ).toHaveCount(0);
      await expect(row(dana, 'Milk')).toBeVisible();

      // Who the server decided she is, in the one place the screen says it: her
      // own row, under her account's name and with no guest mark on it. The name
      // is the username the session already holds, because she typed none on the
      // way in and core keeps no display name for a participant who did not. The
      // guest mark is the part that says which kind of participant she is, and
      // the absence of it is what the join fix bought.
      await pressBasketMenuRow(dana, 'People');
      const people = sheet(dana, 'On this list');
      const her = people.locator('li.person', {
        has: dana.locator('.you-tag'),
      });
      await expect(her.locator('.person-name')).toHaveText('Calm Harbour');
      await expect(her.locator('.guest-tag')).toHaveCount(0);
      await people.getByRole('button', { name: 'Close', exact: true }).click();
      await expectBasketUrl(dana, basketId);

      // Dana shops in the Compact view (velista `0211`) and Alice in the
      // Default one, so this case covers the compact row of a member: the press
      // on the row below, and the crossed out row of step 4.
      await chooseBasketView(dana, 'Compact');

      // What a guest never gets: the lists behind the row on the settle sheet,
      // with the list that asks for the line named (velista `0139`, section 3).
      const dialog = await openSettleSheet(dana, 'Milk');
      const entries = dialog.locator('lib-row-entries');
      await expect(
        entries.getByRole('heading', { name: 'What you bought' })
      ).toBeVisible();
      await expect(
        entries.locator('.row-name', { hasText: 'Groceries' })
      ).toBeVisible();
      await dana.keyboard.press('Escape');
      await expectBasketUrl(dana, basketId);
    });

    await test.step('3. Alice adds a line in the aisle to Hardware, buys it, and asks for it again', async () => {
      // Typed straight after Dana's arrival, with no reload in between, which is
      // the timing the store's read guard exists for: her arrival reached this
      // page as a burst of socket events and the coalesced re-read they schedule
      // is still out when the line below is added (velista `0086`).
      await expect(row(page, 'Milk')).toBeVisible();

      // A line added in the shop lands on one list, chosen beside the field
      // (velista `0092` section 7, `0110`).
      await addInTheAisle(page, basketId, 'Hardware', aisleLine);
      await expect
        .poll(async () =>
          (await listLines(alice, LIST_HARDWARE_ID)).map((l) => l.content)
        )
        .toContain(aisleLine);

      // The first buy of a trip asks where she is (velista `0141`), which is
      // what every device meets until it answers "Don't ask again". The suite's
      // storage state answers that for every other buy, so this one buy clears
      // the flag, meets the question, answers "No shop", and puts the flag back.
      await page.evaluate(
        (key) => localStorage.removeItem(key),
        SHOP_ASK_OFF_KEY
      );
      await gotButton(row(page, aisleLine), aisleLine).click();

      // The plain picker, or the question once a shop near the device is found.
      await expect(page).toHaveURL(/\/sheet\/shop(\?.*)?$/);
      const question = sheet(page, /^(Buying at|Are you buying here\?)$/);
      await expect(
        question.getByRole('button', { name: "Don't ask again" })
      ).toBeVisible();
      await question.getByRole('radio', { name: /^No shop/ }).click();
      await expectBasketUrl(page, basketId);
      await page.evaluate(
        (key) => localStorage.setItem(key, 'true'),
        SHOP_ASK_OFF_KEY
      );

      // The buy waited for the answer, and was written with no shop.
      await expect(
        undoGotButton(row(page, aisleLine), aisleLine)
      ).toBeVisible();
      // Bought, as the backend records it and not only as the row draws it.
      await expect
        .poll(async () => {
          const bought = (await readBasketRows(alice, basketId)).find(
            (r) => r.content === aisleLine
          );
          return bought ? bought.left === 0 && bought.bought >= 1 : false;
        })
        .toBe(true);

      // The lists behind the row: Hardware, which asks for 1 and has it (velista
      // 0201). Its ask is changed in "Lists and amounts" (velista 0200): raising
      // it above what was bought is how the household's list asks for one more
      // after the shop.
      const dialog = await openSettleSheet(page, aisleLine);
      const entries = dialog.locator('lib-row-entries');
      await expect(
        entries.locator('.row-name', { hasText: 'Hardware' })
      ).toBeVisible();
      await expect(
        entries
          .locator('.row-name', { hasText: 'Hardware' })
          .locator('.row-ask')
      ).toHaveText('· 1');
      const view = await openListsAndAmounts(page, dialog);
      const asks = amountField(view, /^Hardware.*, asks for$/);
      await expect(asks).toHaveAttribute('aria-valuenow', '1');
      await stepAmount(asks, 1);
      await expect(asks).toHaveAttribute('aria-valuenow', '2');

      // The zone list asks for one more, read back through the API: the ask of
      // 2 less the 1 this basket already bought for it (backend 0274).
      await expect
        .poll(
          async () =>
            (await listLines(alice, LIST_HARDWARE_ID)).find(
              (l) => l.content === aisleLine
            )?.quantity
        )
        .toBe(1);
    });

    await test.step('4. Alice buys a line from her own basket, and Dana\u2019s open basket crosses it out', async () => {
      // Alice's permanent basket covers Hardware too, so the two baskets hold the
      // same line. Everything she does here goes over the gateway: no page of hers
      // is involved, which is what "another basket" means to Dana's screen.
      const live = await readLiveBasket(alice);
      expect(live.id).not.toBe(basketId);
      const added = await addBasketLine(alice, live.id, {
        targetListId: LIST_HARDWARE_ID,
        content: elsewhereLine,
        quantity: 2,
      });

      // Not `row()`: somebody else added this line, so on Dana's screen its name
      // carries the "New" tag (velista `0093`) and is no longer the words alone.
      const hers = rows(dana).filter({
        has: dana.locator('.content', { hasText: elsewhereLine }),
      });

      // On Dana's open basket as a line still to buy, with nothing reloaded.
      await expect(
        hers.getByRole('button', { name: `Mark ${elsewhereLine} as got` })
      ).toBeVisible();

      // The addition is a change too. Dana's screen acknowledges it once the
      // row has been in front of her for a moment (velista `0093`), so the
      // banner below counts the buy and nothing before it.
      await hers.scrollIntoViewIfNeeded();
      await expect(dana.locator('lib-changes-banner')).toHaveCount(0, {
        timeout: 15_000,
      });

      // Watched from inside the page on every frame, and started before the
      // buy: the banner says "1 change" only until the crossed out row, which
      // carries the mark, has been on screen for the same moment and is
      // acknowledged in its turn.
      const oneChange = dana.waitForFunction(
        () =>
          document
            .querySelector('lib-changes-banner')
            ?.textContent?.includes('1 change on your lists') === true,
        null,
        { polling: 'raf', timeout: 20_000 }
      );

      await buyBasketRow(alice, live.id, [added.lineId], {
        quantity: 2,
        from: 2,
      });

      // What the backend serves on the shared basket: the row stays, bought
      // elsewhere, with nothing bought here and two bought elsewhere, and the
      // note that says it went through another basket (backend `0203`).
      await expect
        .poll(async () => {
          const held = (await readBasketRows(alice, basketId)).find(
            (r) => r.content === elsewhereLine
          ) as (BasketRowView & { note?: string | null }) | undefined;
          return held === undefined
            ? null
            : {
                state: held.state,
                left: held.left,
                bought: held.bought,
                boughtElsewhere: held.boughtElsewhere,
                note: held.note,
              };
        })
        .toEqual({
          state: 'BOUGHT_ELSEWHERE',
          left: 0,
          bought: 0,
          boughtElsewhere: 2,
          note: 'BOUGHT_ON_ANOTHER_BASKET',
        });

      // And what Dana's screen draws, without a reload: one change in the
      // banner, the row crossed out with where it was bought, and no control
      // that buys or takes the purchase back (velista `0142`).
      await oneChange;
      const crossed = hers.locator('.row.is-removed');
      await expect(crossed).toBeVisible();
      await expect(crossed.locator('.removed-note')).toHaveText(
        'Bought from another shopping list'
      );
      await expect(
        crossed.locator('.content'),
        'the name is struck through'
      ).toHaveCSS('text-decoration-line', 'line-through');
      await expect(hers.locator('.status')).toHaveCount(0);
      await expect(amountCell(hers)).toHaveCount(0);
      await expectBasketUrl(dana, basketId);
    });
  });
});

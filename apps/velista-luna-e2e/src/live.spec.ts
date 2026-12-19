import { expect, test, type Page } from '@playwright/test';
import {
  LINE_BREAD_ID,
  LINE_EGGS_ID,
  LINE_MILK_ID,
  LINE_NAILS_ID,
  LIST_GROCERIES_ID,
  LIST_HARDWARE_ID,
  MEMBERSHIP_DANA_ID,
} from '@portfolio/luna-shopper/test-fixtures';
import {
  addLine,
  ALICE_EMAIL,
  DANA_EMAIL,
  deleteLine,
  lineSettlements,
  listBaskets,
  login,
  pendingOf,
  readLine,
  readLiveBasket,
  resetAliceWorld,
  setLineQuantity,
  setListAccess,
  type BasketRowView,
  type Session,
} from './support/api';
import {
  amountCell,
  banner,
  changesSheet,
  closeSettleSheet,
  expectBasketUrl,
  gotButton,
  markDrawn,
  markOf,
  namedRow,
  openLiveBasket,
  openSettleSheet,
  pressBannerWhenItSays,
  rows,
  sheet,
  signIn,
  undoGotButton,
} from './support/app';

/**
 * The basket that is always there (velista plan 0224, section 3.1, which is
 * velista `0096` section 3.1 brought up to the live basket of velista `0091`
 * and the marks of velista `0093`).
 *
 * Alice opens her live basket from the bottom bar, with nothing generated, and
 * Dana changes Groceries and Hardware over the gateway, as a second member of
 * the household would from her own phone. Every change reaches Alice's open
 * page through the socket with no reload, wears a mark, and is counted in the
 * banner until Alice has looked at it.
 *
 * **What the live basket is not, asserted as absent**: nothing on it removes a
 * row, and it cannot be finished.
 *
 * Two rules of the suite bite here harder than anywhere, because the live
 * basket is the one basket every spec shares:
 *
 * - **Rows are asserted by name, never by count.** A row that somebody else
 *   removed stays on the live basket for six hours (backend `0203`), and other
 *   specs add lines through the basket and buy through it. For the same reason
 *   the lines this spec adds carry the run's stamp: the "Oat milk" Dana deleted
 *   in the run before is still on the basket, crossed out, and a second row of
 *   the same name could not be told apart. (A line the reset deletes leaves no
 *   such row: the reset is Alice, and a reader is never shown her own change.)
 * - **On the live basket the pending number is the one asserted.** Its "got
 *   this trip" count is as wide as the six hour session, and other specs buy
 *   through this basket over the API.
 *
 * Marks and the banner are watched from inside the page on every frame, from
 * before the write that causes them: the page acknowledges a change 1.5
 * seconds after a marked row is drawn (`CHANGE_SEEN_DWELL_MS`), and the banner
 * goes with it.
 */
test.describe('the live basket', () => {
  let alice: Session;
  let dana: Session;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    dana = await login(DANA_EMAIL);
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    await dana?.dispose();
    await alice?.dispose();
  });

  test('is always there, follows its lists, and keeps nothing a person did not decide', async ({
    page,
  }) => {
    const stamp = Date.now();
    const oatMilk = `Oat milk ${stamp}`;
    const ryeBread = `Rye bread ${stamp}`;
    let oatMilkId = '';

    await test.step('1. it exists with no creation', async () => {
      await signIn(page, ALICE_EMAIL);
      await openLiveBasket(page);

      for (const name of ['Milk', 'Bread', 'Eggs', 'Nails']) {
        await expect(namedRow(page, name)).toBeVisible();
      }
      // Apples is rejected, and a rejected line is never covered.
      await expect(namedRow(page, 'Apples')).toHaveCount(0);
      // The socket is up before anything is written over the gateway. With
      // its rows drawn, the page says "Not updating right now" for as long as
      // its socket is not connected (`basket-page.html`, `BasketStore.live`),
      // so this waits for the connection; it is not an absence check.
      await expect(page.getByText('Not updating right now')).toHaveCount(0);

      // Nothing was generated to get here: the reset finished every open
      // generated basket, and the tab found the live one on its own.
      const open = (await listBaskets(alice)).filter(
        (basket) => basket.kind === 'GENERATED' && basket.status === 'OPEN'
      );
      expect(open).toEqual([]);
      await expect(banner(page)).toHaveCount(0);
    });

    await test.step('2. a line that a second account adds arrives without a reload', async () => {
      const marked = markDrawn(page, oatMilk, 'New');
      const counted = bannerSays(page, '1 change on your lists');

      oatMilkId = (await addLine(dana, LIST_GROCERIES_ID, oatMilk, 1)).id;

      await marked;
      await counted;
      await expect(namedRow(page, oatMilk)).toBeVisible();

      // Looked at: in view for the dwell, the page acknowledges, and the banner
      // goes. Waited for here so that step 3 starts from no unseen change.
      await namedRow(page, oatMilk).scrollIntoViewIfNeeded();
      await expect(banner(page)).toHaveCount(0, { timeout: 15_000 });
    });

    await test.step('3. the changes sheet', async () => {
      // Pressed in the frame that first draws it: the new row may be on
      // screen, and the banner then stands only for the dwell.
      const pressed = pressBannerWhenItSays(page, '1 change on your lists');
      await addLine(dana, LIST_GROCERIES_ID, ryeBread, 1);
      await pressed;

      const dialog = await changesSheet(page);
      const entry = dialog.locator('li', {
        hasText: `“${ryeBread}” was added, asking for 1`,
      });
      await expect(entry).toBeVisible();
      await expect(entry).toContainText('in Groceries');

      // Everything is acknowledged on the server before the sheet is closed,
      // whether the sheet or the row's dwell did it: this poll cannot tell
      // the two apart, and the sheet is closed only after it.
      await expect
        .poll(async () => (await readLiveBasket(alice)).unseenChangeCount)
        .toBe(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expectBasketUrl(page, 'live');
      await expect(banner(page)).toHaveCount(0);
    });

    await test.step('4. a changed amount and a delete', async () => {
      // The delete has to be somebody else's: a reader is never shown a change
      // of her own, so a line Alice deleted would leave no row on her basket.
      // Dana's add was approved by her own DECIDE, and an approved line on a
      // list that asks for approval is deleted only with MANAGE (backend `0036`,
      // section 4.1). So Dana holds the full set on Groceries for this step,
      // granted by Alice as the group's owner, and the next reset takes it back.
      await setListAccess(alice, LIST_GROCERIES_ID, [
        {
          membershipId: MEMBERSHIP_DANA_ID,
          permissions: ['READ', 'WRITE', 'DECIDE', 'MANAGE'],
        },
      ]);
      const changed = markDrawn(page, 'Eggs', 'Changed');

      await setLineQuantity(dana, LINE_EGGS_ID, 6);
      await deleteLine(dana, oatMilkId);

      await changed;
      // A "Changed" mark alone could be an earlier run's: core keeps a mark
      // drawn for ten minutes after it was acknowledged
      // (`BASKET_CHANGE_MARK_WINDOW`). The new amount is this change's.
      const eggs = namedRow(page, 'Eggs');
      await expect(markOf(eggs)).toHaveText('Changed');
      await expect(amountCell(eggs).locator('.number')).toHaveText('6');

      // The removed row stays where it was, says why, and holds nothing to press.
      const removed = namedRow(page, oatMilk);
      await expect(removed.locator('.row.is-removed')).toBeVisible();
      await expect(removed.locator('.removed-note')).toHaveText(
        'No longer on the list'
      );
      await expect(removed.getByRole('button')).toHaveCount(0);

      // The pending number the screen must say, counted from the rows the API
      // serves with the app's own rule, once the API has both changes.
      let pending = -1;
      await expect
        .poll(async () => {
          const live = await readLiveBasket(alice);
          const gone = rowNamed(live.rows, oatMilk);
          const egg = live.rows.find((one) =>
            one.entries.some((entry) => entry.lineId === LINE_EGGS_ID)
          );
          pending = pendingOf(live.rows);
          return gone?.state === 'REMOVED' && egg?.left === 6;
        })
        .toBe(true);
      await expect(page.locator('.progress')).toHaveText(
        new RegExp(`^\\s*${pending} to buy(,|\\s|$)`)
      );

      // Looked at, so step 5 starts from no unseen change.
      await eggs.scrollIntoViewIfNeeded();
      await expect
        .poll(async () => (await readLiveBasket(alice)).unseenChangeCount, {
          timeout: 15_000,
        })
        .toBe(0);
    });

    await test.step('5. marks wait for a person to see them', async () => {
      // Away from the basket, so nothing on screen can acknowledge (decision
      // D5: on the basket a reload races the dwell, and a mark stays drawn for
      // a while after its acknowledgement, so the screen could not tell).
      await page
        .getByRole('navigation', { name: 'Main sections' })
        .getByRole('link', { name: 'Home', exact: true })
        .click();
      await expect(page).toHaveURL(/\/en\/home\/?$/);

      await setLineQuantity(dana, LINE_NAILS_ID, 50);
      const nailsMarked = () => markAndCount(alice, LINE_NAILS_ID);
      await expect.poll(nailsMarked).toEqual({ mark: 'CHANGED', unseen: 1 });

      await page.reload();
      await expect(page).toHaveURL(/\/en\/home\/?$/);
      expect(await nailsMarked()).toEqual({ mark: 'CHANGED', unseen: 1 });

      const changed = markDrawn(page, 'Nails', 'Changed');
      await openLiveBasket(page);
      await changed;
      // The amount and not the mark alone, as in step 4.
      await expect(
        amountCell(namedRow(page, 'Nails')).locator('.number')
      ).toHaveText('50');
    });

    await test.step('6. skip and take back', async () => {
      const before = await settlementIds(LINE_NAILS_ID);
      const nails = namedRow(page, 'Nails');

      await nails
        .getByRole('button', { name: 'Skip, Nails', exact: true })
        .click();
      await expect(nails.locator('.facts-status')).toContainText(
        'Skipped for now'
      );
      const takeBack = nails.getByRole('button', {
        name: 'Skip, Nails. Put it back on the list',
        exact: true,
      });
      await expect(takeBack).toHaveAttribute('aria-pressed', 'true');

      // A skip is about this trip and not about the household: the zone line
      // still asks for its amount, and nothing was settled.
      await expect
        .poll(async () => {
          const live = await readLiveBasket(alice);
          return entryOf(live.rows, LINE_NAILS_ID)?.skipped;
        })
        .toBe(true);
      expect(
        (await readLine(alice, LIST_HARDWARE_ID, LINE_NAILS_ID)).quantity
      ).toBe(50);
      expect(await settlementIds(LINE_NAILS_ID)).toEqual(before);

      await takeBack.click();
      await expect(
        nails.getByRole('button', { name: 'Skip, Nails', exact: true })
      ).toBeVisible();
      await expect
        .poll(async () => {
          const live = await readLiveBasket(alice);
          return entryOf(live.rows, LINE_NAILS_ID)?.skipped;
        })
        .toBe(false);
    });

    await test.step('7. the shop had none', async () => {
      const dialog = await openSettleSheet(page, 'Bread');
      await dialog
        .getByRole('button', { name: 'No stock', exact: true })
        .click();
      await expectBasketUrl(page, 'live');

      const bread = namedRow(page, 'Bread');
      const takeBack = bread.getByRole('button', {
        name: 'No stock, Bread. Take it back',
        exact: true,
      });
      await expect(takeBack).toBeVisible();
      await expect(page.locator('.progress .progress-unavailable')).toHaveText(
        '· 1 not available'
      );
      // "They had none" settles the row on this trip and asks the same of the
      // household's list as before.
      expect(
        (await readLine(alice, LIST_GROCERIES_ID, LINE_BREAD_ID)).quantity
      ).toBe(1);

      await takeBack.click();
      await expect(
        bread.getByRole('button', { name: 'Skip, Bread', exact: true })
      ).toBeVisible();
      await expect(page.locator('.progress .progress-unavailable')).toHaveCount(
        0
      );
    });

    await test.step('8. buy and take back', async () => {
      const before = await settlementIds(LINE_MILK_ID);
      const milk = namedRow(page, 'Milk');

      await gotButton(milk, 'Milk').click();
      await expect(undoGotButton(milk, 'Milk')).toBeVisible();
      await expect
        .poll(
          async () =>
            (await readLine(alice, LIST_GROCERIES_ID, LINE_MILK_ID)).quantity
        )
        .toBe(0);

      await undoGotButton(milk, 'Milk').click();
      await expect(gotButton(milk, 'Milk')).toBeVisible();
      await expect
        .poll(
          async () =>
            (await readLine(alice, LIST_GROCERIES_ID, LINE_MILK_ID)).quantity
        )
        .toBe(2);

      // Every settlement this step wrote is taken back, and none from before
      // it was touched.
      const written = (await lineSettlements(alice, LINE_MILK_ID)).filter(
        (one) => !before.includes(one.id)
      );
      expect(written.length).toBeGreaterThan(0);
      expect(written.filter((one) => one.revertedAt === null)).toEqual([]);
    });

    await test.step('9. an open sheet follows a change', async () => {
      const dialog = await openSettleSheet(page, 'Milk');
      await expect(
        dialog.getByRole('button', { name: 'Got all 2', exact: true })
      ).toBeVisible();

      await setLineQuantity(dana, LINE_MILK_ID, 5);
      await expect(
        dialog.getByRole('button', { name: 'Got all 5', exact: true })
      ).toBeVisible();

      await closeSettleSheet(page, dialog, 'live');
    });

    await test.step('10. nothing can be removed, and the trip cannot be finished', async () => {
      // The rows alone: the filter's chips ("Remove: …") and the people sheet
      // remove something else, and are not what this is about.
      await expect(namedRow(page, 'Milk')).toBeVisible();
      await expect(
        rows(page).getByRole('button', { name: /remove|delete/i })
      ).toHaveCount(0);

      await page.getByRole('button', { name: 'More', exact: true }).click();
      await expect(page).toHaveURL(/\/sheet\/more(\?.*)?$/);
      const more = sheet(page, 'More');
      await expect(more.getByRole('button', { name: /^People/ })).toBeVisible();
      await expect(more.getByRole('button', { name: /^Finish/ })).toHaveCount(
        0
      );
      await page.keyboard.press('Escape');
      await expectBasketUrl(page, 'live');
    });
  });

  /** The ids of every settlement of a zone line, reverted or not. */
  async function settlementIds(lineId: string): Promise<string[]> {
    return (await lineSettlements(alice, lineId)).map((one) => one.id);
  }
});

/** Resolves once the changes banner has said `words` on any frame. */
function bannerSays(page: Page, words: string) {
  return page.waitForFunction(
    (said) =>
      document
        .querySelector('lib-changes-banner')
        ?.textContent?.includes(said) === true,
    words,
    { polling: 'raf', timeout: 20_000 }
  );
}

/** The row whose anchor carries these words, from the API. */
function rowNamed(
  rowsRead: readonly BasketRowView[],
  content: string
): BasketRowView | undefined {
  return rowsRead.find((one) => one.content === content);
}

/**
 * What Alice's live basket says, through the API, about one line: the mark of
 * the row that holds it, and the unseen count of the whole basket.
 */
async function markAndCount(
  s: Session,
  lineId: string
): Promise<{ mark: BasketRowView['mark']; unseen: number }> {
  const live = await readLiveBasket(s);
  const held = live.rows.find((one) =>
    one.entries.some((entry) => entry.lineId === lineId)
  );
  return { mark: held?.mark ?? null, unseen: live.unseenChangeCount };
}

/** One line's entry, wherever the read put it. */
function entryOf(rowsRead: readonly BasketRowView[], lineId: string) {
  for (const one of rowsRead) {
    const entry = one.entries.find((held) => held.lineId === lineId);
    if (entry) return entry;
  }
  return undefined;
}

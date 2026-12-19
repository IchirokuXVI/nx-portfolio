import { expect, test, type Page, type Response } from '@playwright/test';
import { LIST_GROCERIES_ID } from '@portfolio/luna-shopper/test-fixtures';
import {
  addLine,
  ALICE_EMAIL,
  DANA_EMAIL,
  guestAddLine,
  listLines,
  login,
  resetAliceWorld,
  type Session,
} from './support/api';
import {
  banner,
  chooseBasketView,
  expectBasketUrl,
  generateBasket,
  newVisitor,
  openChangesSheet,
  openSettleSheet,
  pressBasketMenuRow,
  readShareLinkFromSheet,
  row,
  sheet,
  signIn,
} from './support/app';

/**
 * The owner and a guest (velista plan 0080, section 5.2, which is plan 0050
 * section 6 brought up to date: the swap it asked for was retired by 0069 and
 * the split that replaced it by 0092, so the guest skips a line instead, as
 * velista 0096 section 3.3 has it).
 *
 * Two browser contexts on one basket. Alice owns it and shares it; a person
 * signed in to nothing opens the link, skips the name, and shops beside her.
 * What the guest does reaches Alice's screen through the socket, without a
 * reload, and what the guest is not shown (list names, the lists behind a row,
 * line history) is asserted as absent rather than assumed.
 */
test.describe('the owner and a guest', () => {
  let alice: Session;
  let dana: Session;
  let guest: Page;

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    dana = await login(DANA_EMAIL);
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    await guest?.context().close();
    await dana?.dispose();
    await alice?.dispose();
  });

  test('shop one basket together, until the link is revoked', async ({
    page,
    browser,
  }) => {
    let basketId = '';
    let link = '';
    // The credential the guest's requests carry, from the join's answer.
    let secret = '';
    // Stamped, because a line the next reset deletes stays on a basket as a
    // removed row, and two rows of one name could not be told apart.
    const stamp = Date.now();
    const refusedLine = `Guest crisps ${stamp}`;
    const danasLine = `Lemons ${stamp}`;

    await test.step('1. Alice generates a basket and reads the share link', async () => {
      await signIn(page, ALICE_EMAIL);
      basketId = await generateBasket(
        page,
        ['Groceries', 'Hardware'],
        `Shared trip ${Date.now()}`
      );
      link = await readShareLinkFromSheet(page, basketId);
      expect(link).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
    });

    await test.step('2. a guest opens the link, skips the name, and lands in the basket as Guest 1', async () => {
      guest = await newVisitor(browser);
      // The link names velista's standalone origin, compiled into the build, so
      // that a link copied under the shell still lands on velista's own domain.
      // Against the staging image that is this suite's origin; on a dev slot
      // other than 0 it is slot 0's port. The path is the part under test.
      await guest.goto(new URL(link).pathname);

      await expect(
        guest.getByRole('heading', { name: 'You’ve been invited to shop' })
      ).toBeVisible();
      // How long the visit lasts, said before the guest commits to anything.
      await expect(
        guest.getByText('You can shop this list for 12 hours.')
      ).toBeVisible();

      // The join's answer carries the guest's own credential, which step 5
      // uses to ask the server directly for what the screen does not offer.
      const joined = guest.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/v1\/share-links\/[^/]+\/join$/.test(
            new URL(response.url()).pathname
          )
      );
      // No name typed: the primary action is the skip.
      await guest.getByRole('button', { name: 'Continue as guest' }).click();
      const answer = await joined;
      expect(answer.status(), 'POST /v1/share-links/:secret/join').toBe(201);
      const body = (await answer.json()) as { sessionSecret?: unknown };
      expect(typeof body.sessionSecret).toBe('string');
      secret = body.sessionSecret as string;

      await expectBasketUrl(guest, basketId);
      await expect(row(guest, 'Milk')).toBeVisible();

      // Until when, in the guest's own shape of the sentence: no name to ask,
      // because a guest has no account to be kept by (velista `0094`).
      const notice = guest.locator('lib-visit-notice .words');
      await expect(notice).toHaveText(/^You are on this list until .+\.$/);
      await expect(notice).not.toContainText('Ask');

      // Nothing to add lines with: a guest writes to no household (backend
      // `0130` section 11), so the composer is not drawn at all.
      await expect(guest.locator('lib-line-composer')).toHaveCount(0);
      await expect(
        guest.getByRole('searchbox', { name: 'Add or find something' })
      ).toHaveCount(0);
      // And nothing that asks the guest to sign up (rule C2).
      await expect(
        guest.getByText(
          /create an account|make an account|create account|register|sign up/i
        )
      ).toHaveCount(0);

      await pressBasketMenuRow(guest, 'People');
      const people = sheet(guest, 'On this list');
      const me = people.locator('li.person', {
        has: guest.locator('.you-tag'),
      });
      await expect(me.locator('.person-name')).toHaveText('Guest 1');
      await people.getByRole('button', { name: 'Close', exact: true }).click();
      await expectBasketUrl(guest, basketId);
    });

    await test.step('3. the guest buys Milk from the row, and Alice sees it bought without a reload', async () => {
      // The status control buys the whole row. A row has no way to buy part of
      // it since velista 0190 took the reel off (the owner's answer to its
      // question 1).
      //
      // The guest shops in the Compact view (velista `0211`) and Alice in the
      // Default one, so this one case covers the compact row of a guest and the
      // default row of the owner who watches.
      await chooseBasketView(guest, 'Compact');
      await row(guest, 'Milk')
        .getByRole('button', { name: 'Mark Milk as got' })
        .click();
      await expect(
        row(guest, 'Milk').getByRole('button', { name: 'Milk is got. Undo it' })
      ).toBeVisible();

      await expect(row(page, 'Milk').locator('.facts-status')).toContainText(
        'Guest 1'
      );
      // The bar does not name the buyer since anyone takes back any buy from
      // the row (the owner's change of 2026-12-03 to velista `0211`). The
      // status line above is what says who bought it.
      await expect(
        row(page, 'Milk').locator('.part-bought')
      ).toHaveAccessibleName('Bought, Milk. Take the buy back');
    });

    await test.step('4. the guest skips Nails, and Alice sees it skipped', async () => {
      // A skip belongs to the basket, not to the person who pressed it (backend
      // `0130` section 11 point 3), so the owner's screen says it too. It
      // replaced the split by product, which velista `0092` retired.
      const dialog = await openSettleSheet(guest, 'Nails');
      await dialog.getByRole('button', { name: 'Skip', exact: true }).click();
      await expectBasketUrl(guest, basketId);

      await expect(row(page, 'Nails').locator('.facts-status')).toContainText(
        'Skipped for now'
      );
      await expect(row(page, 'Nails').locator('.part-second')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
    });

    await test.step('5. the guest sees no list names, no other lists to add to and no line history', async () => {
      // The caption counts the lists that ask and names none of them: a guest
      // is served no list (velista `0139`, section 1).
      await expect(row(guest, 'Milk').locator('.caption-lists')).toHaveText(
        'Another list'
      );
      await expect(
        guest.locator('lib-basket-row .caption', { hasText: 'Groceries' })
      ).toHaveCount(0);

      // The lists behind the row with their quantities, unnamed, and nothing to
      // add the product to (velista `0139`, section 3).
      const dialog = await openSettleSheet(guest, 'Eggs');
      const entries = dialog.locator('lib-row-entries');
      await expect(
        entries.locator('.row-name', { hasText: 'Another list' })
      ).toBeVisible();
      await expect(entries).not.toContainText('Groceries');
      await expect(
        dialog.getByRole('button', { name: 'Bought for another list' })
      ).toHaveCount(0);
      await expect(
        dialog.getByRole('button', { name: 'Show line history' })
      ).toHaveCount(0);
      await expect(
        dialog.getByRole('button', { name: 'No stock', exact: true })
      ).toBeVisible();
      await guest.keyboard.press('Escape');
      await expectBasketUrl(guest, basketId);

      // The server refuses the add the screen never offers. This is the one
      // assertion of the suite about a request the screen does not make: the
      // guest's own credential, a valid body, and a 403.
      const refused = await guestAddLine(secret, basketId, {
        targetListId: LIST_GROCERIES_ID,
        content: refusedLine,
        quantity: 1,
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(
        (await listLines(alice, LIST_GROCERIES_ID)).map((l) => l.content)
      ).not.toContain(refusedLine);

      // A change somebody else made is told to the guest too, with no list
      // and no person named: the guest is served neither (velista `0139`).
      // Watched from before the write, because the banner stands only for the
      // dwell once the new row is on screen.
      const counted = guest.waitForFunction(
        () =>
          document
            .querySelector('lib-changes-banner')
            ?.textContent?.includes('1 change on your lists') === true,
        null,
        { polling: 'raf', timeout: 20_000 }
      );
      await addLine(dana, LIST_GROCERIES_ID, danasLine, 1);
      await counted;

      const changes = await openChangesSheet(guest);
      const entry = changes.locator('li', {
        hasText: `“${danasLine}” was added, asking for 1`,
      });
      await expect(entry).toBeVisible();
      await expect(entry).not.toContainText('Groceries');
      await expect(entry).not.toContainText(/Calm Harbour|dana/);
      await changes.getByRole('button', { name: 'Close', exact: true }).click();
      await expectBasketUrl(guest, basketId);
      await expect(banner(guest)).toHaveCount(0);
    });

    await test.step('6. Alice opens the people sheet and sees Guest 1', async () => {
      await pressBasketMenuRow(page, 'People');
      const people = sheet(page, 'On this list');
      const guestRow = people.locator('li.person', { hasText: 'Guest 1' });
      await expect(guestRow).toBeVisible();
      await expect(guestRow.locator('.guest-tag')).toHaveText('Guest');

      // The guest's own pane: here on the link until a time, with nothing that
      // would keep them, and the sentence that says why (velista `0094`,
      // section 6). Said to the owner only.
      await guestRow.getByRole('button').click();
      const pane = sheet(page, 'Guest 1');
      await expect(pane.locator('.until')).toHaveText(
        /^with the link, until .+/
      );
      await expect(
        pane.getByRole('button', { name: 'Keep on this list' })
      ).toHaveCount(0);
      await expect(pane.locator('.cannot-stay')).toHaveText(
        'A guest is here until the time above. To stay longer they need to be added from your groups.'
      );
      await pane.getByRole('button', { name: 'Close', exact: true }).click();

      await people.getByRole('button', { name: 'Close', exact: true }).click();
      await expectBasketUrl(page, basketId);
    });

    await test.step('7. Alice revokes the link with the cascade, and the guest is refused on screen', async () => {
      await page.getByRole('button', { name: 'Share this list' }).click();
      const share = sheet(page, 'Share this list');
      // When the link stops letting people in, beside it (velista `0094`).
      await expect(share.locator('.works-until')).toHaveText(/^Works until /);
      await share.getByRole('button', { name: 'Revoke the link' }).click();

      const revoke = sheet(page, 'Revoke the link?');
      await revoke
        .getByRole('checkbox', {
          name: /Also remove the \d+ (?:person|people) who joined with it/,
        })
        .check();
      // The read of the rows that the cascade's event asks for, refused. Watched
      // from before the revoke, because it can land before the tap or after it.
      const rowsReadRefused = guest
        .waitForResponse(refusedRowsRead(basketId), { timeout: 30_000 })
        .then(() => undefined)
        .catch(() => undefined);
      await revoke.getByRole('button', { name: 'Revoke the link' }).click();
      await expectBasketUrl(page, basketId);

      // The guest learns it one of two ways, and both are the app working. Their
      // next tap is refused; or the cascade's own event reaches their socket
      // first, the read it asks for is refused, and the basket goes, the row's
      // button with it. So the tap is tried and may find no button: a tap that
      // failed for any other reason leaves no refusal, and the line below fails.
      const refused = guest.getByText('You are no longer on this list').first();
      const tap = guest.getByRole('button', { name: 'Mark Eggs as got' });
      await expect(tap.or(refused)).toBeVisible();
      await tap.click({ timeout: 2_000 }).catch(() => undefined);
      // Refused, in words, on the screen they are on. Whichever refusal comes
      // second must not turn it into the join screen, so the check waits for
      // the event's read to be refused (a guest whose tap came first may never
      // make it, hence the bound) and then holds over a short window, rather
      // than passing on the first frame after the first refusal.
      await expect(refused).toBeVisible();
      let bound: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        rowsReadRefused,
        new Promise<void>((resolve) => {
          bound = setTimeout(resolve, 5_000);
        }),
      ]);
      clearTimeout(bound);
      const join = guest.getByText('This link is no longer accepting people');
      for (let check = 0; check < 10; check++) {
        await expect(join).toHaveCount(0, { timeout: 100 });
        await expect(refused).toBeVisible({ timeout: 100 });
        await guest.waitForTimeout(150);
      }
      await expectBasketUrl(guest, basketId);

      // A removal, said as one: not the sentence of a visit that ran out.
      await expect(
        guest.getByText('Whoever shared it took it back.')
      ).toBeVisible();
      await expect(
        guest.getByText('Your time on this list has ended')
      ).toHaveCount(0);
    });
  });
});

/** A refused `GET` of the basket's rows, which a cascade's event asks for. */
function refusedRowsRead(basketId: string): (response: Response) => boolean {
  return (response) =>
    response.status() === 401 &&
    response.request().method() === 'GET' &&
    new URL(response.url()).pathname.endsWith(`/baskets/${basketId}/rows`);
}

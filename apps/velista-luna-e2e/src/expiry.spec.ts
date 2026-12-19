import {
  expect,
  request,
  test,
  type Browser,
  type Page,
} from '@playwright/test';
import { GATEWAY_URL, LINK_VISIT_TTL_SECONDS } from '../playwright.config';
import {
  ALICE_EMAIL,
  login,
  readBasketRows,
  resetAliceWorld,
  type BasketRowView,
  type Session,
} from './support/api';
import {
  expectBasketUrl,
  generateBasket,
  newVisitor,
  readShareLinkFromSheet,
  row,
  signIn,
} from './support/app';

/**
 * A visit that ends (velista plan 0224, section 3.6, which is velista `0096`
 * section 3.6 against the visit of backend `0140`).
 *
 * A guest who joined with a link is on the basket for `BASKET_LINK_SESSION_TTL`
 * counted from their own join, and core's access sweep closes their socket at
 * most one `BASKET_ACCESS_SWEEP_INTERVAL` after that. The guest's open page must
 * then say that their time ran out, without a reload, and the link itself must
 * go on letting people in, because its twelve hours are not the visit's.
 *
 * **It runs only against a core started with a short lifetime.** Against the
 * real twelve hours it would wait twelve hours, and a short lifetime breaks
 * every other spec with a visitor in it, so the gate runs this file alone after
 * the suite, on a core it recreated with short values (section 5,
 * `k8s/e2e/velista-luna/gate.sh`). `E2E_LINK_VISIT_TTL_SECONDS` tells this file
 * what core was started with; it does not set it.
 *
 * Nothing here sleeps. The end is one `expect` whose timeout is the lifetime,
 * plus one sweep, plus thirty seconds of slack for the event, the read it asks
 * for and the render.
 */

/**
 * The sweep interval core runs with in the expiry pass, in seconds, from
 * `E2E_ACCESS_SWEEP_SECONDS`, or 5 when it is not set: the value the gate gives
 * `BASKET_ACCESS_SWEEP_INTERVAL` (section 5). It only widens the one wait
 * below, so a number larger than core's is safe and a smaller one is not.
 */
const ACCESS_SWEEP_SECONDS = (() => {
  const seconds = Number(process.env['E2E_ACCESS_SWEEP_SECONDS']);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 5;
})();

/** Slack on top of lifetime and sweep: the event, the refused read, the render. */
const END_SLACK_SECONDS = 30;

/**
 * How long the guest page may take to say the visit ended, counted from the
 * join: the lifetime, one sweep, and the slack. Zero lifetime only when the
 * spec skips itself and never reads this.
 */
const END_WAIT_MS =
  ((LINK_VISIT_TTL_SECONDS ?? 0) + ACCESS_SWEEP_SECONDS + END_SLACK_SECONDS) *
  1000;

const HOW_TO_RUN =
  'E2E_LINK_VISIT_TTL_SECONDS is not set. This spec waits for a link visit ' +
  'to end, so it runs only against a core started with a short lifetime: ' +
  'start core with BASKET_LINK_SESSION_TTL=30s and ' +
  'BASKET_ACCESS_SWEEP_INTERVAL=5s, then run this file alone with ' +
  'E2E_LINK_VISIT_TTL_SECONDS=30 (k8s/e2e/velista-luna/gate.sh does both, ' +
  'velista plan 0224 section 5).';

test.describe('a visit that ends', () => {
  // eslint-disable-next-line playwright/no-skipped-test -- skipped by the deployment, not by hand
  test.skip(LINK_VISIT_TTL_SECONDS === undefined, HOW_TO_RUN);

  let alice: Session;
  const visitors: Page[] = [];

  test.beforeAll(async () => {
    alice = await login(ALICE_EMAIL);
    await resetAliceWorld(alice);
  });

  test.afterAll(async () => {
    for (const visitor of visitors) await visitor.context().close();
    await alice?.dispose();
  });

  test('the guest is told their time ended, and the link still lets people in', async ({
    page,
    browser,
  }) => {
    // The default thirty seconds per test is less than one visit plus one
    // sweep. Two minutes on top cover the sign in, the generate and two joins.
    test.setTimeout(END_WAIT_MS + 120_000);

    let basketId = '';
    let link = '';
    let secret = '';
    let before: RowFacts[] = [];
    let milk: BasketRowView | undefined;
    let guest: Page;

    await test.step('1. Alice generates a basket and makes a link, and a guest joins', async () => {
      await signIn(page, ALICE_EMAIL);
      basketId = await generateBasket(
        page,
        ['Groceries', 'Hardware'],
        `Expiring trip ${Date.now()}`
      );
      link = await readShareLinkFromSheet(page, basketId);

      const joined = await joinAsGuest(browser, link, basketId);
      guest = joined.page;
      secret = joined.secret;
      visitors.push(guest);

      // Inside the last thirty minutes the notice warns rather than greets
      // (`VISIT_WARNING_MINUTES`), and a visit this short is inside them from
      // its first second. So the guest reads "ends at" and never "You are on
      // this list until", and seeing it also proves core runs the short
      // lifetime: against twelve hours this line fails now, not a minute on.
      await expect(
        guest.locator('lib-visit-notice'),
        'core is not running the short lifetime E2E_LINK_VISIT_TTL_SECONDS names'
      ).toContainText('Your time on this list ends at');

      const rowsRead = await readBasketRows(alice, basketId);
      before = factsOf(rowsRead);
      milk = rowsRead.find((one) => one.content === 'Milk');
      expect(milk, 'the basket has a Milk row to write on').toBeDefined();
    });

    await test.step('2. the guest page says the time ended, with no reload', async () => {
      const ended = guest.getByText('Your time on this list has ended').first();
      await expect(ended).toBeVisible({ timeout: END_WAIT_MS });
      // The expiry named itself: not the sentence a removal or a revoke draws.
      await expect(
        guest.getByText('You are no longer on this list')
      ).toHaveCount(0);
      await expectBasketUrl(guest, basketId);
    });

    await test.step('3. the guest\u2019s credential is refused as expired, for a read and a write', async () => {
      const read = await asParticipant(
        secret,
        'GET',
        `/v1/baskets/${basketId}`
      );
      expect(read.status).toBe(401);
      expect(read.code).toBe('participant_expired');

      // A buy of the whole Milk row with the expired secret, the body the app
      // sends from the row (`POST /v1/baskets/:id/rows/:rowKey/settle`).
      const target = milk as BasketRowView;
      const write = await asParticipant(
        secret,
        'POST',
        `/v1/baskets/${basketId}/rows/${target.rowKey}/settle`,
        {
          outcome: 'BOUGHT',
          lineIds: target.entries.map((entry) => entry.lineId),
          quantity: target.left,
          from: target.bought,
          unit: 'UNIT',
        }
      );
      expect(write.status).toBe(401);
      expect(write.code).toBe('participant_expired');

      // And the refused write moved nothing.
      expect(factsOf(await readBasketRows(alice, basketId))).toEqual(before);
    });

    await test.step('4. a second guest opens the same link and joins', async () => {
      // `joinAsGuest` asserts the join's 201 and the landing on the basket.
      const second = await joinAsGuest(browser, link, basketId);
      visitors.push(second.page);
    });
  });
});

/**
 * A guest opens the link, skips the name, and lands on the basket, as
 * `guest.spec.ts` step 2 does. Answers the page and the session secret from the
 * join's answer, which is the credential the guest's requests carry.
 *
 * The landing is asserted at once, because the visit runs from the join: a
 * runner too slow to draw the basket inside the lifetime fails here, with a
 * message that names the number to raise.
 */
async function joinAsGuest(
  browser: Browser,
  link: string,
  basketId: string
): Promise<{ page: Page; secret: string }> {
  const page = await newVisitor(browser);
  await page.goto(new URL(link).pathname);
  await expect(
    page.getByRole('heading', { name: 'You’ve been invited to shop' })
  ).toBeVisible();

  const joinAnswer = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/v1\/share-links\/[^/]+\/join$/.test(new URL(response.url()).pathname)
  );
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  const answer = await joinAnswer;
  expect(answer.status(), 'POST /v1/share-links/:secret/join').toBe(201);
  const body = (await answer.json()) as { sessionSecret?: unknown };
  expect(typeof body.sessionSecret).toBe('string');

  await expectBasketUrl(page, basketId);
  await expect(
    row(page, 'Milk'),
    'the guest did not reach the basket inside the visit; on a slow runner raise E2E_LINK_VISIT_TTL_SECONDS and BASKET_LINK_SESSION_TTL together'
  ).toBeVisible();
  return { page, secret: body.sessionSecret as string };
}

/** What a write would move on a row, by key, in key order. */
interface RowFacts {
  rowKey: string;
  state: string;
  left: number;
  bought: number;
}

function factsOf(rows: readonly BasketRowView[]): RowFacts[] {
  return rows
    .map(({ rowKey, state, left, bought }) => ({ rowKey, state, left, bought }))
    .sort((a, b) => a.rowKey.localeCompare(b.rowKey));
}

/**
 * One request with the guest's own credential, the header
 * `x-participant-secret` and no bearer, as the app sends it. Answers the status
 * and the problem's code and never throws, because its caller expects a
 * refusal.
 */
async function asParticipant(
  secret: string,
  method: 'GET' | 'POST',
  path: string,
  data?: unknown
): Promise<{ status: number; code: unknown }> {
  const ctx = await request.newContext({
    baseURL: GATEWAY_URL,
    ignoreHTTPSErrors: true,
  });
  try {
    const res = await ctx.fetch(path, {
      method,
      headers: { 'x-participant-secret': secret },
      data,
    });
    const body = (await res.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    return { status: res.status(), code: body?.code };
  } finally {
    await ctx.dispose();
  }
}

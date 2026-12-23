import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { RokuTranslatorService } from '@portfolio/localization/rokutranslator-angular';
import {
  APP_API_CONFIG,
  APP_VERSION,
  type SessionTokens,
} from '@portfolio/velista/models';
import {
  AppUpdates,
  provideFakeBrowserFacade,
} from '@portfolio/velista/platform';
import { TokenStore } from '../auth/token-store';
import { VELISTA_DATA_ACCESS_PROVIDERS } from '../data-access-providers';
import { gatewayInterceptor } from '../gateway-interceptor';
import { BasketApi } from './basket-api';
import { BasketMemory } from './basket-memory';
import {
  basketWire,
  describeBasketCategories,
} from './basket-service.shared-spec';
import { BasketSessionStore } from './basket-session-store';

/**
 * **Who a join says it is** (velista `0086`, section 1).
 *
 * The route behind it runs under the gateway's optional JWT guard, so the request
 * decides what the person becomes: with no bearer the server mints a guest, and with
 * a bearer it resolves attaches that account as a registered participant. Nothing
 * about the body or the URL says which, and the join page cannot ask for one or the
 * other. The only thing that carries the answer is a header this app either sends or
 * does not.
 *
 * So the join went out with the `anonymous` context and every signed in person
 * opening their own household's link landed on it as Guest 3, with the lists behind
 * the lines redacted away from them. The call looked right: it sits beside the
 * preview, which genuinely is unauthenticated, and `anonymous` is what login and
 * register use for a reason that reads as though it applies here too.
 *
 * These assert the header itself, against the real interceptor rather than a stub of
 * it, because the defect was invisible everywhere else: both readings of the request
 * succeed, and the wrong one is merely somebody else.
 */

const GATEWAY = 'https://gateway.example';
const SECRET = 'a-link-secret';
const BASKET = 'basket-saturday';

/** A JWT whose exp is far in the future, so nothing refreshes proactively. */
function accountToken(): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${encode({ alg: 'RS256' })}.${encode({ exp, sub: 'u1' })}.sig`;
}

function pair(access: string): SessionTokens {
  return {
    userId: 'u1',
    kind: 'REGISTERED',
    accessToken: access,
    refreshToken: 'refresh-1',
  };
}

/** What the gateway answers a signed in person: a member, and no secret. */
const REGISTERED_ANSWER = {
  basketId: BASKET,
  participant: {
    id: 'p-dana',
    kind: 'REGISTERED',
    displayName: 'Dana',
    userId: 'u1',
  },
  sessionSecret: null,
  socketToken: 'socket-token-for-dana',
  socketTokenExpiresAt: null,
};

/** What it answers a visitor: a guest, and the secret they will present. */
const GUEST_ANSWER = {
  basketId: BASKET,
  participant: { id: 'p-guest-9', kind: 'GUEST', guestNumber: 9 },
  sessionSecret: 'the-secret',
  socketToken: 'socket-token-for-a-guest',
  socketTokenExpiresAt: null,
};

describe('BasketApi.join', () => {
  let api: BasketApi;
  let sessions: BasketSessionStore;
  let tokens: TokenStore;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([gatewayInterceptor])),
        provideHttpClientTesting(),
        provideFakeBrowserFacade(new Map<string, string>()),
        {
          provide: APP_API_CONFIG,
          useValue: {
            gatewayBaseUrl: GATEWAY,
            realtimeBaseUrl: 'https://realtime.example',
          },
        },
        { provide: RokuTranslatorService, useValue: { getLocale: () => 'en' } },
        { provide: APP_VERSION, useValue: '1.4.0' },
        { provide: AppUpdates, useValue: { checkNow: jest.fn() } },
        ...VELISTA_DATA_ACCESS_PROVIDERS,
        BasketApi,
      ],
    });

    api = TestBed.inject(BasketApi);
    sessions = TestBed.inject(BasketSessionStore);
    tokens = TestBed.inject(TokenStore);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('carries the bearer when this browser holds a session', async () => {
    const account = accountToken();
    tokens.set(pair(account));

    const done = api.join(SECRET);
    const req = httpMock.expectOne(`${GATEWAY}/v1/share-links/${SECRET}/join`);

    // The whole of the fix: the guard needs this header to attach the account
    // rather than mint a stranger.
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${account}`);
    // Velista `0213`: the property is left out, never sent false.
    expect(req.request.body).toEqual({});
    req.flush(REGISTERED_ANSWER);

    const session = await done;
    expect(session.participantId).toBe('p-dana');
  });

  it('carries no bearer when there is no session to send, and says so', async () => {
    // A visitor on a link, which is the other half of one route: the interceptor
    // attaches a token only when the store holds one, so the same call sends no
    // token, and the body asks for a stranger's answer (velista `0213`, section
    // 2.6). The server mints the guest it always did.
    const done = api.join(SECRET, 'Sam');
    const req = httpMock.expectOne(`${GATEWAY}/v1/share-links/${SECRET}/join`);

    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.body).toEqual({ displayName: 'Sam', anonymous: true });
    req.flush(GUEST_ANSWER);

    const session = await done;
    expect(session.participantId).toBe('p-guest-9');
  });

  it('leaves the property out for a signed in person who gives a name', async () => {
    tokens.set(pair(accountToken()));

    const done = api.join(SECRET, 'Dana');
    const req = httpMock.expectOne(`${GATEWAY}/v1/share-links/${SECRET}/join`);

    expect(req.request.body).toEqual({ displayName: 'Dana' });
    req.flush(REGISTERED_ANSWER);
    await done;
  });

  it('sends a stranger with no name only the property', async () => {
    const done = api.join(SECRET);
    const req = httpMock.expectOne(`${GATEWAY}/v1/share-links/${SECRET}/join`);

    expect(req.request.body).toEqual({ anonymous: true });
    req.flush(GUEST_ANSWER);
    await done;
  });

  it('stores the session either way, null secret and all', async () => {
    // A registered participant is given no second credential, so the secret comes
    // back null and is written as null. `_participantOptions` reads exactly that to
    // decide whether to present a secret header at all, so a store that refused the
    // row would send a guest's header for somebody who has none.
    tokens.set(pair(accountToken()));

    const done = api.join(SECRET);
    httpMock
      .expectOne(`${GATEWAY}/v1/share-links/${SECRET}/join`)
      .flush(REGISTERED_ANSWER);
    await done;

    expect(sessions.read(BASKET)?.secret).toBeNull();
    expect(sessions.read(BASKET)?.socketToken).toBe('socket-token-for-dana');
  });

  it('stores a guest’s secret, which is the credential they then present', async () => {
    const done = api.join(SECRET);
    httpMock
      .expectOne(`${GATEWAY}/v1/share-links/${SECRET}/join`)
      .flush(GUEST_ANSWER);
    await done;

    expect(sessions.read(BASKET)?.secret).toBe('the-secret');
  });

  it('leaves the preview unauthenticated, which is the one that stays anonymous', async () => {
    // The pair the join used to belong to is now one route. The preview must keep
    // skipping auth: a stale token belongs to whoever left this browser signed in,
    // and it must not turn a stranger opening a link into a 401 before they have
    // even been offered the join.
    tokens.set(pair(accountToken()));

    const done = api.previewLink(SECRET);
    const req = httpMock.expectOne(`${GATEWAY}/v1/share-links/${SECRET}`);

    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({ basketId: BASKET, name: 'Saturday big shop' });
    await done;
  });
});

/**
 * **A rename asks before it merges** (velista `0084`). The first request carries no
 * `confirmMerge` at all, and only the Merge button's request carries `true`.
 */
describe('BasketApi: the category of a row (velista 0226)', () => {
  describeBasketCategories(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([gatewayInterceptor])),
        provideHttpClientTesting(),
        provideFakeBrowserFacade(new Map<string, string>()),
        {
          provide: APP_API_CONFIG,
          useValue: {
            gatewayBaseUrl: GATEWAY,
            realtimeBaseUrl: 'https://realtime.example',
          },
        },
        { provide: RokuTranslatorService, useValue: { getLocale: () => 'en' } },
        { provide: APP_VERSION, useValue: '1.4.0' },
        { provide: AppUpdates, useValue: { checkNow: jest.fn() } },
        ...VELISTA_DATA_ACCESS_PROVIDERS,
        BasketApi,
      ],
    });
    const api = TestBed.inject(BasketApi);
    const http = TestBed.inject(HttpTestingController);
    const memory = new BasketMemory();
    return {
      memory,
      read: async () => {
        const body = basketWire(await memory.getBasket());
        const done = api.getBasket(BASKET);
        http
          .expectOne(`${GATEWAY}/v1/baskets/${BASKET}`)
          .flush(JSON.parse(JSON.stringify(body)));
        return done;
      },
    };
  });
});

describe('BasketApi, the writes on a row', () => {
  let api: BasketApi;
  let httpMock: HttpTestingController;

  /** What every write on a row answers: the lines, and no row (backend `0201`). */
  const ANSWER = {
    entries: [
      {
        lineId: 'zl-1',
        listId: 'list-weekly',
        content: 'Milk',
        left: 2,
        bought: 0,
        state: 'SKIPPED',
        approvalStatus: 'APPROVED',
        demandEditable: true,
        version: 1,
      },
    ],
    progress: { done: 0, unavailable: 0, total: 1, pending: 1 },
  };

  /** A row of two lines, keyed by the first: every write names both. */
  const TARGET = { rowKey: 'zl-1', lineIds: ['zl-1', 'zl-2'] };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([gatewayInterceptor])),
        provideHttpClientTesting(),
        provideFakeBrowserFacade(new Map<string, string>()),
        {
          provide: APP_API_CONFIG,
          useValue: {
            gatewayBaseUrl: GATEWAY,
            realtimeBaseUrl: 'https://realtime.example',
          },
        },
        { provide: RokuTranslatorService, useValue: { getLocale: () => 'en' } },
        { provide: APP_VERSION, useValue: '1.4.0' },
        { provide: AppUpdates, useValue: { checkNow: jest.fn() } },
        ...VELISTA_DATA_ACCESS_PROVIDERS,
        BasketApi,
      ],
    });

    api = TestBed.inject(BasketApi);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  const rowUrl = `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-1`;
  const skipUrl = `${rowUrl}/skip`;

  it('buys for another list on its route, with no line, no price scope and no product when it has none (velista 0201)', async () => {
    const done = api.buyForList(BASKET, 'zl-1', {
      targetListId: 'list-pantry',
      lineId: null,
      quantity: 2,
      unit: 'UNIT',
    });
    const req = httpMock.expectOne(`${rowUrl}/buy-for-list`);

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      targetListId: 'list-pantry',
      quantity: 2,
      unit: 'UNIT',
    });
    req.flush({
      entries: [{ ...ANSWER.entries[0], left: 0, bought: 2, asked: 0 }],
    });

    // Through the basket mappers (rule D4): the ask of the wire, 0.
    expect((await done).entries[0]).toMatchObject({ asked: 0, bought: 2 });
  });

  it('names the line and the shop when it has them', async () => {
    const done = api.buyForList(BASKET, 'zl-1', {
      targetListId: 'list-pantry',
      lineId: 'zl-9',
      quantity: 1,
      unit: 'GRAM',
      supermarketLocationId: 'shop-1',
    });
    const req = httpMock.expectOne(`${rowUrl}/buy-for-list`);

    expect(req.request.body).toEqual({
      targetListId: 'list-pantry',
      lineId: 'zl-9',
      quantity: 1,
      unit: 'GRAM',
      supermarketLocationId: 'shop-1',
    });
    req.flush(ANSWER);
    await done;
  });

  it('patches the row route with its lines, and leaves confirmMerge off the first request', async () => {
    const done = api.renameRow(BASKET, TARGET, { content: 'Leche entera' });
    const req = httpMock.expectOne(rowUrl);

    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({
      lineIds: ['zl-1', 'zl-2'],
      content: 'Leche entera',
    });
    req.flush(ANSWER);

    expect((await done).entries.map((entry) => entry.lineId)).toEqual(['zl-1']);
  });

  it('sends confirmMerge only when it is true', async () => {
    const done = api.renameRow(BASKET, TARGET, {
      content: 'Leche entera',
      confirmMerge: true,
    });
    const req = httpMock.expectOne(rowUrl);

    expect(req.request.body).toEqual({
      lineIds: ['zl-1', 'zl-2'],
      content: 'Leche entera',
      confirmMerge: true,
    });
    req.flush(ANSWER);
    await done;
  });

  it('puts a skip on the row\u2019s skip route, naming its lines and nothing else', async () => {
    const done = api.skip(BASKET, TARGET);
    const req = httpMock.expectOne(skipUrl);

    // `PUT` and not `POST`: skipping an already skipped row is the state that
    // was asked for rather than a second act. No `from`: a skip has no number.
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({ lineIds: ['zl-1', 'zl-2'] });
    req.flush(ANSWER);

    expect((await done).entries[0].state).toBe('SKIPPED');
  });

  it('takes a skip back with DELETE, its lines in the query string', async () => {
    const done = api.unskip(BASKET, TARGET);
    const req = httpMock.expectOne((candidate) => candidate.url === skipUrl);

    expect(req.request.method).toBe('DELETE');
    expect(req.request.body).toBeNull();
    expect(req.request.params.get('lineIds')).toBe('zl-1,zl-2');
    req.flush(ANSWER);
    await done;
  });

  it('sends bought with a skip over a buy, whoever made it (backend 0282)', async () => {
    const done = api.skip(BASKET, TARGET, 3);
    const req = httpMock.expectOne(skipUrl);

    expect(req.request.body).toEqual({ lineIds: ['zl-1', 'zl-2'], bought: 3 });
    req.flush(ANSWER);
    await done;
  });

  it('sends bought on a close and never on a buy (backend 0282)', async () => {
    const close = api.settle(BASKET, TARGET, {
      outcome: 'NOT_AVAILABLE',
      from: 0,
      bought: 2,
      unit: 'UNIT',
    });
    const closeReq = httpMock.expectOne(`${rowUrl}/settle`);
    expect(closeReq.request.body).toMatchObject({ bought: 2 });
    closeReq.flush(ANSWER);
    await close;

    const buy = api.settle(BASKET, TARGET, {
      outcome: 'BOUGHT',
      quantity: 1,
      from: 1,
      bought: 2,
      unit: 'UNIT',
    });
    const buyReq = httpMock.expectOne(`${rowUrl}/settle`);
    expect(buyReq.request.body).not.toHaveProperty('bought');
    buyReq.flush(ANSWER);
    await buy;
  });

  it('puts a chain on the row’s supermarket route, and clears it with DELETE (backend 0283)', async () => {
    const url = `${rowUrl}/supermarket`;
    const set = api.setRowSupermarket(BASKET, TARGET, 'chain-1');
    const setReq = httpMock.expectOne(url);
    expect(setReq.request.method).toBe('PUT');
    expect(setReq.request.body).toEqual({
      lineIds: ['zl-1', 'zl-2'],
      supermarketId: 'chain-1',
    });
    setReq.flush(ANSWER);
    await set;

    const clear = api.setRowSupermarket(BASKET, TARGET, null);
    const clearReq = httpMock.expectOne((candidate) => candidate.url === url);
    expect(clearReq.request.method).toBe('DELETE');
    expect(clearReq.request.params.get('lineIds')).toBe('zl-1,zl-2');
    clearReq.flush(ANSWER);
    await clear;
  });

  it('posts a demand under its own line, with lineId, quantity and from', async () => {
    const done = api.setDemand(BASKET, {
      lineId: 'zl-8',
      quantity: 2,
      from: 0,
    });
    const req = httpMock.expectOne(
      `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-8/demand`
    );

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ lineId: 'zl-8', quantity: 2, from: 0 });
    req.flush({ entries: [{ ...ANSWER.entries[0], lineId: 'zl-8', left: 2 }] });

    expect((await done).entries[0].left).toBe(2);
  });

  /** A demand taken to zero on a line nothing was bought of: the line left. */
  it('reads an answer with no lines as the line leaving the basket', async () => {
    const done = api.setDemand(BASKET, {
      lineId: 'zl-1',
      quantity: 0,
      from: 2,
    });
    httpMock
      .expectOne(`${GATEWAY}/v1/baskets/${BASKET}/rows/zl-1/demand`)
      .flush({ entries: [], progress: ANSWER.progress });

    expect((await done).entries).toEqual([]);
  });

  describe('the extra already bought (velista 0208, target state 17)', () => {
    const EXTRA = { above: 2, countable: 2, buyers: [{ userId: 'u-1' }] };

    it('asks a rising demand for its report, and reads it', async () => {
      const done = api.setDemand(BASKET, {
        lineId: 'zl-1',
        quantity: 5,
        from: 0,
        unit: 'UNIT',
        reportExtra: true,
      });
      const req = httpMock.expectOne(
        `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-1/demand`
      );

      expect(req.request.body).toEqual({
        lineId: 'zl-1',
        quantity: 5,
        from: 0,
        unit: 'UNIT',
        reportExtra: true,
      });
      req.flush({ ...ANSWER, extra: EXTRA });

      expect((await done).extra).toEqual(EXTRA);
    });

    it('sends no flag unless asked, and drops a report it cannot read', async () => {
      const done = api.setDemand(BASKET, {
        lineId: 'zl-1',
        quantity: 2,
        from: 1,
        unit: 'UNIT',
      });
      const req = httpMock.expectOne(
        `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-1/demand`
      );

      expect(req.request.body).not.toHaveProperty('reportExtra');
      req.flush({ ...ANSWER, extra: { above: 1, countable: 2, buyers: [] } });

      expect(await done).not.toHaveProperty('extra');
    });

    it('asks an add for its report', async () => {
      const done = api.addLine(BASKET, {
        targetListId: 'l-1',
        content: 'Leche',
        reportExtra: true,
      });
      const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);

      expect(req.request.body).toMatchObject({ reportExtra: true });
      req.flush({ ...ANSWER, addOutcome: 'RAISED', extra: EXTRA });

      expect(await done).toMatchObject({ addOutcome: 'raised', extra: EXTRA });
    });

    it('posts the count under its line, and reads what it counted', async () => {
      const done = api.countExtra(BASKET, {
        lineId: 'zl-1',
        unit: 'UNIT',
        amount: 2,
        expect: 2,
      });
      const req = httpMock.expectOne(
        `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-1/extra`
      );

      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        lineId: 'zl-1',
        unit: 'UNIT',
        amount: 2,
        expect: 2,
      });
      req.flush({ ...ANSWER, counted: 2 });

      expect((await done).counted).toBe(2);
    });
  });

  it('posts a change of product with lineIds, itemId and keep (velista 0140)', async () => {
    const done = api.changeProduct(BASKET, {
      lineIds: ['zl-1', 'zl-2'],
      itemId: 'item-milk-pascual',
      keep: false,
    });
    const req = httpMock.expectOne(
      `${GATEWAY}/v1/baskets/${BASKET}/lines/product`
    );

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      lineIds: ['zl-1', 'zl-2'],
      itemId: 'item-milk-pascual',
      keep: false,
    });
    req.flush({
      entries: [{ ...ANSWER.entries[0], tripItemId: 'item-milk-pascual' }],
      progress: ANSWER.progress,
    });

    expect((await done).entries[0].tripItemId).toBe('item-milk-pascual');
  });

  it('reads the lists that can take a product from the product route', async () => {
    const done = api.productLists(BASKET, 'item-eggs');
    const req = httpMock.expectOne(
      `${GATEWAY}/v1/baskets/${BASKET}/products/item-eggs/lists`
    );

    expect(req.request.method).toBe('GET');
    req.flush({
      lists: [
        {
          listId: 'list-groceries',
          listName: 'Groceries',
          zoneId: 'z-1',
          zoneName: 'Flat 3B',
          lineId: 'zl-8',
          lineName: 'Huevos',
          quantity: 0,
        },
      ],
    });

    expect((await done).lists.map((list) => list.lineId)).toEqual(['zl-8']);
  });

  it('reads the lists that can take a row with no product from the row route, with its reason (velista 0210)', async () => {
    const done = api.rowLists(BASKET, 'zl-3');
    const req = httpMock.expectOne(
      `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-3/lists`
    );

    expect(req.request.method).toBe('GET');
    req.flush({ lists: [], reason: 'NO_WRITABLE_LIST' });

    expect(await done).toEqual({ lists: [], reason: 'NO_WRITABLE_LIST' });
  });

  it('throws on a body with no lists, so the sheet can offer a retry', async () => {
    const done = api.productLists(BASKET, 'item-eggs');
    httpMock
      .expectOne(`${GATEWAY}/v1/baskets/${BASKET}/products/item-eggs/lists`)
      .flush({});

    await expect(done).rejects.toBeDefined();
  });

  it('posts an add to the basket\u2019s lines, naming its list', async () => {
    const done = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Batteries',
      quantity: 1,
    });
    const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);

    expect(req.request.method).toBe('POST');
    // No `itemIds` key at all for free text, rather than an empty array: an
    // empty array is a product set somebody chose.
    expect(req.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Batteries',
      quantity: 1,
    });
    req.flush({
      entries: [{ ...ANSWER.entries[0], lineId: 'zl-9', content: 'Batteries' }],
    });

    expect((await done).entries[0].content).toBe('Batteries');
  });

  it('sends what an add says about the lines the list holds, with products too, and never newLine beside products (the ruling of 2026-11-16)', async () => {
    const asked = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      askIfAmbiguous: true,
    });
    const ask = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);
    expect(ask.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      askIfAmbiguous: true,
    });
    ask.flush(ANSWER);
    await asked;

    const chose = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      intoLineId: 'zl-1',
      // Never sent beside a choice: the gateway would ask the catalog about it, and
      // refuse the choice while the catalog is down.
      categoryId: 'c-dish',
    });
    const into = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);
    expect(into.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      intoLineId: 'zl-1',
    });
    into.flush(ANSWER);
    await chose;

    const card = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-a'],
      askIfAmbiguous: true,
    });
    const product = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);
    expect(product.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-a'],
      askIfAmbiguous: true,
    });
    product.flush(ANSWER);
    await card;

    const fresh = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-a'],
      newLine: true,
    });
    const refusedNew = httpMock.expectOne(
      `${GATEWAY}/v1/baskets/${BASKET}/lines`
    );
    // The gateway answers 400 to newLine beside products (backend 0260, rule 7).
    expect(refusedNew.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-a'],
    });
    refusedNew.flush(ANSWER);
    await fresh;
  });

  it.each(['cat-1', null])(
    'sends the category %s of a new line beside newLine (velista 0230)',
    async (categoryId) => {
      const made = api.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Milk',
        newLine: true,
        categoryId,
      });
      const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);
      expect(req.request.body).toEqual({
        targetListId: 'list-weekly',
        content: 'Milk',
        newLine: true,
        categoryId,
      });
      req.flush(ANSWER);
      await made;
    }
  );

  it('sends a suggestion\u2019s product set as itemIds', async () => {
    const done = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 2,
      itemIds: ['item-a', 'item-b'],
    });
    const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);

    expect(req.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 2,
      itemIds: ['item-a', 'item-b'],
    });
    req.flush(ANSWER);
    await done;
  });

  it('sends a card as not named, and only with its products (velista 0144)', async () => {
    const done = api.addLine(BASKET, {
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-a'],
      named: false,
    });
    const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);

    expect(req.request.body).toEqual({
      targetListId: 'list-weekly',
      content: 'Milk',
      quantity: 1,
      itemIds: ['item-a'],
      named: false,
    });
    req.flush(ANSWER);
    await done;
  });

  it('names the lines of the row on a settle and on a revert', async () => {
    const settled = api.settle(BASKET, TARGET, {
      outcome: 'BOUGHT',
      quantity: 1,
      from: 2,
    });
    const settle = httpMock.expectOne(`${rowUrl}/settle`);
    expect(settle.request.body).toMatchObject({ lineIds: ['zl-1', 'zl-2'] });
    settle.flush(ANSWER);
    await settled;

    const reverted = api.revert(BASKET, TARGET, { target: 'CLOSE' });
    const revert = httpMock.expectOne(`${rowUrl}/revert`);
    expect(revert.request.body).toEqual({
      lineIds: ['zl-1', 'zl-2'],
      target: 'CLOSE',
    });
    revert.flush(ANSWER);
    await reverted;
  });

  describe('every write states its unit (velista 0182, criterion 7)', () => {
    it('sends the row’s unit on a settle', async () => {
      const settled = api.settle(BASKET, TARGET, {
        outcome: 'BOUGHT',
        quantity: 250,
        from: 750,
        unit: 'GRAM',
      });
      const settle = httpMock.expectOne(`${rowUrl}/settle`);
      expect(settle.request.body).toMatchObject({
        quantity: 250,
        from: 750,
        unit: 'GRAM',
      });
      settle.flush(ANSWER);
      await settled;
    });

    it('sends the line’s unit on a demand', async () => {
      const done = api.setDemand(BASKET, {
        lineId: 'zl-8',
        quantity: 1000,
        from: 750,
        unit: 'GRAM',
      });
      const req = httpMock.expectOne(
        `${GATEWAY}/v1/baskets/${BASKET}/rows/zl-8/demand`
      );
      expect(req.request.body).toEqual({
        lineId: 'zl-8',
        quantity: 1000,
        from: 750,
        unit: 'GRAM',
      });
      req.flush({ entries: [] });
      await done;
    });

    it('sends a weight on an add, and no unit for a count', async () => {
      const weighed = api.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Plátanos',
        quantity: 1000,
        unit: 'GRAM',
        itemIds: ['item-bananas'],
        named: false,
      });
      const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}/lines`);
      expect(req.request.body).toMatchObject({ quantity: 1000, unit: 'GRAM' });
      req.flush(ANSWER);
      await weighed;

      const counted = api.addLine(BASKET, {
        targetListId: 'list-weekly',
        content: 'Milk',
        quantity: 2,
        unit: 'UNIT',
      });
      const second = httpMock.expectOne(
        `${GATEWAY}/v1/baskets/${BASKET}/lines`
      );
      expect('unit' in second.request.body).toBe(false);
      second.flush(ANSWER);
      await counted;
    });
  });

  describe('a settle names a scope and never money (velista 0095, test 9)', () => {
    /** Every key of a body, nested ones included. */
    function keysOf(value: unknown): string[] {
      if (Array.isArray(value)) {
        return value.flatMap(keysOf);
      }
      if (value === null || typeof value !== 'object') {
        return [];
      }
      return Object.entries(value).flatMap(([key, inner]) => [
        key,
        ...keysOf(inner),
      ]);
    }

    async function settleBody(
      body: Parameters<BasketApi['settle']>[2]
    ): Promise<Record<string, unknown>> {
      const done = api.settle(BASKET, TARGET, body);
      const req = httpMock.expectOne(`${rowUrl}/settle`);
      const sent = req.request.body as Record<string, unknown>;
      req.flush(ANSWER);
      await done;
      return sent;
    }

    async function revertBody(
      body: Parameters<BasketApi['revert']>[2]
    ): Promise<Record<string, unknown>> {
      const done = api.revert(BASKET, TARGET, body);
      const req = httpMock.expectOne(`${rowUrl}/revert`);
      const sent = req.request.body as Record<string, unknown>;
      req.flush(ANSWER);
      await done;
      return sent;
    }

    it('sends the scope on a purchase, and none on a close or a revert', async () => {
      const bought = await settleBody({
        outcome: 'BOUGHT',
        quantity: 2,
        from: 2,
        itemId: 'item-1',
        priceScopeId: 'scope-1',
      });
      expect(bought['priceScopeId']).toBe('scope-1');

      const none = await settleBody({
        outcome: 'NOT_AVAILABLE',
        from: 2,
        priceScopeId: 'scope-1',
      });
      expect(none).not.toHaveProperty('priceScopeId');

      const unpriced = await settleBody({
        outcome: 'BOUGHT',
        quantity: 1,
        from: 2,
      });
      expect(unpriced).not.toHaveProperty('priceScopeId');

      const units = await revertBody({ target: 'UNITS', units: 1, from: 1 });
      const close = await revertBody({ target: 'CLOSE' });
      expect(units).not.toHaveProperty('priceScopeId');
      expect(close).not.toHaveProperty('priceScopeId');
    });

    it('carries no key that names money in any settle or revert body', async () => {
      const bodies = [
        await settleBody({
          outcome: 'BOUGHT',
          quantity: 2,
          from: 2,
          itemId: 'item-1',
          priceScopeId: 'scope-1',
          allocations: [{ lineId: 'zl-1', quantity: 2 }],
        }),
        await settleBody({ outcome: 'NOT_AVAILABLE', from: 2 }),
        await revertBody({ target: 'UNITS', units: 1, from: 1 }),
        await revertBody({ target: 'CLOSE' }),
      ];

      const money = bodies
        .flatMap(keysOf)
        .filter(
          (key) => key !== 'priceScopeId' && /price|cents|amount/i.test(key)
        );
      expect(money).toEqual([]);
    });

    /**
     * Velista `0102`: a settle made while a shop is chosen names the shop and the
     * scope of the price bought; "any of your shops" names neither shop nor chain.
     */
    it('carries the shop and its scope at a shop, and neither in any shop mode', async () => {
      const atShop = await settleBody({
        outcome: 'BOUGHT',
        quantity: 1,
        from: 1,
        priceScopeId: 'scope-store',
        supermarketLocationId: 'loc-merca',
      });
      expect(atShop).toEqual(
        expect.objectContaining({
          priceScopeId: 'scope-store',
          supermarketLocationId: 'loc-merca',
        })
      );

      const anywhere = await settleBody({
        outcome: 'BOUGHT',
        quantity: 1,
        from: 1,
      });
      expect(anywhere).not.toHaveProperty('supermarketLocationId');
      expect(anywhere).not.toHaveProperty('priceScopeId');
    });
  });

  /** Velista `0102`: the basket read at one shop, and at none. */
  describe('the read at a shop', () => {
    const BODY = {
      id: BASKET,
      kind: 'LIVE',
      status: 'OPEN',
      rows: [],
      me: { id: 'p-me', kind: 'OWNER' },
      progress: { done: 0, unavailable: 0, total: 0, pending: 0 },
      supermarketLocationId: null,
      shop: null,
    };

    it('asks for the basket at the chosen shop', async () => {
      const done = api.getBasket(BASKET, 'loc-merca');
      const req = httpMock.expectOne(
        (candidate) => candidate.url === `${GATEWAY}/v1/baskets/${BASKET}`
      );
      expect(req.request.params.get('locationId')).toBe('loc-merca');
      req.flush(BODY);
      await done;
    });

    it('sends no shop at all for a read at none', async () => {
      const done = api.getBasket(BASKET);
      const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/${BASKET}`);
      expect(req.request.params.has('locationId')).toBe(false);
      req.flush(BODY);
      await done;
    });

    it('asks for the live basket at the chosen shop', async () => {
      const done = api.getLiveBasket('loc-merca');
      const req = httpMock.expectOne(
        (candidate) => candidate.url === `${GATEWAY}/v1/baskets/live`
      );
      expect(req.request.params.get('locationId')).toBe('loc-merca');
      req.flush(BODY);
      await done;
    });

    /** Velista `0143`, section 5: the rows read of backend `0205`. */
    it('reads the rows alone at the shop of the full read', async () => {
      const done = api.getBasketRows(BASKET, 'loc-merca');
      const req = httpMock.expectOne(
        (candidate) => candidate.url === `${GATEWAY}/v1/baskets/${BASKET}/rows`
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.params.get('locationId')).toBe('loc-merca');
      req.flush(BODY);
      const basket = await done;
      expect(basket.products.size).toBe(0);
      expect(basket.id).toBe(BASKET);
    });
  });

  /** Velista `0143`, section 4. */
  describe('the marks read', () => {
    it('reads the marks of each line and the banner', async () => {
      const done = api.getMarks(BASKET);
      httpMock
        .expectOne(`${GATEWAY}/v1/baskets/${BASKET}/changes/marks`)
        .flush({
          unseenChangeCount: 2,
          newestUnseenChangeId: 'chg-9',
          lines: [
            { lineId: 'zl-1', mark: 'ADDED' },
            { lineId: 'zl-2', mark: 'SOMETHING_NEW' },
          ],
        });
      expect(await done).toEqual({
        unseenChangeCount: 2,
        newestUnseenChangeId: 'chg-9',
        lines: new Map([['zl-1', 'ADDED']]),
      });
    });

    it('refuses a body it cannot read', async () => {
      const done = api.getMarks(BASKET);
      httpMock
        .expectOne(`${GATEWAY}/v1/baskets/${BASKET}/changes/marks`)
        .flush({ lines: 'none' });
      await expect(done).rejects.toBeTruthy();
    });
  });
});

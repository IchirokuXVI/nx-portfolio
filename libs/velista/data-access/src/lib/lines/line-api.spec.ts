import {
  HttpBackend,
  HttpErrorResponse,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
  type HttpEvent,
  type HttpRequest,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { RokuTranslatorService } from '@portfolio/localization/rokutranslator-angular';
import { APP_API_CONFIG, APP_VERSION } from '@portfolio/velista/models';
import {
  AppUpdates,
  provideFakeBrowserFacade,
  provideVelistaTesting,
} from '@portfolio/velista/platform';
import { from, type Observable } from 'rxjs';
import { ApiUrl } from '../api-url';
import { TokenStore } from '../auth/token-store';
import { CatalogMemory } from '../catalog/catalog-memory';
import { CATALOG_SERVICE } from '../catalog/catalog-service';
import { VELISTA_DATA_ACCESS_PROVIDERS } from '../data-access-providers';
import { GatewayError } from '../errors';
import { gatewayInterceptor } from '../gateway-interceptor';
import { ListMemory } from '../lists/list-memory';
import { MembershipMemory } from '../memberships/membership-memory';
import { ZoneMemory } from '../zones/zone-memory';
import { addLineOptionsRequest, LineApi } from './line-api';
import { LineMemory } from './line-memory';
import {
  describeLineCategoryContract,
  describeLineOrderContract,
  describeLineProductChoiceContract,
  describeLineSameNameContract,
  describeLineTypedAddContract,
} from './line-service.shared-spec';

/**
 * The line routes the order contract uses, answered by `LineMemory` and written to the
 * wire as the gateway writes them: dates as ISO strings, a refusal as a problem body.
 * So the API class is held to the contract through its real URLs, bodies and mapper,
 * `toLine` reading `joinedAt` included (velista `0223`, test 11).
 */
class LineGatewayStandIn implements HttpBackend {
  constructor(private readonly _memory: () => LineMemory) {}

  handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    return from(this._answer(request));
  }

  private async _answer(
    request: HttpRequest<unknown>
  ): Promise<HttpEvent<unknown>> {
    const memory = this._memory();
    const path = new URL(request.url).pathname;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (request.body ?? {}) as any;
    const onList = /^\/v1\/lists\/([^/]+)\/lines$/.exec(path);
    const onLine = /^\/v1\/lines\/([^/]+)(?:\/(quantity|settle|merge))?$/.exec(
      path
    );

    try {
      let answer: unknown;
      if (onList !== null && request.method === 'GET') {
        const limit = request.params.get('limit');
        answer = await memory.listLines(onList[1], {
          order: (request.params.get('order') ?? undefined) as never,
          ...(limit === null ? {} : { limit: Number(limit) }),
        });
      } else if (onList !== null && request.method === 'POST') {
        const added = await memory.addLineResult(
          onList[1],
          body.content,
          body.quantity,
          body.itemIds,
          body.named,
          {
            askIfAmbiguous: body.askIfAmbiguous,
            intoLineId: body.intoLineId,
            newLine: body.newLine,
            categoryId: body.categoryId,
          },
          body.unit
        );
        // In the words of the wire, which are not the model's (rule D4).
        const outcome = {
          created: 'CREATED',
          raised: 'RAISED',
          alreadyOnList: 'ALREADY_ON_LIST',
        }[added.outcome];
        answer = { ...added, outcome };
      } else if (onLine !== null && onLine[2] === undefined) {
        const result = await memory.updateLine(onLine[1], body);
        answer = { ...result.line, absorbedLineId: result.absorbedLineId };
      } else if (onLine !== null && onLine[2] === 'quantity') {
        answer = await memory.addQuantity(onLine[1], body.delta, body.unit);
      } else if (onLine !== null && onLine[2] === 'merge') {
        const result = await memory.mergeLines(onLine[1], body.otherLineId);
        answer = { ...result.line, absorbedLineId: result.absorbedLineId };
      } else if (onLine !== null && onLine[2] === 'settle') {
        answer = await memory.settle(onLine[1], body.outcome, body);
      } else {
        throw new HttpErrorResponse({ status: 404, url: request.url });
      }
      return new HttpResponse({
        status: request.method === 'POST' ? 201 : 200,
        // Through JSON, as the wire carries it: every `Date` becomes an ISO string.
        body: JSON.parse(JSON.stringify(answer)),
        url: request.url,
      });
    } catch (error) {
      if (error instanceof GatewayError) {
        throw new HttpErrorResponse({
          status: error.status,
          error: {
            code: error.code,
            correlationId: 'stand-in',
            details: error.details,
          },
          url: request.url,
        });
      }
      throw error;
    }
  }
}

async function apiHarness() {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideHttpClient(),
      {
        provide: HttpBackend,
        useValue: new LineGatewayStandIn(() => TestBed.inject(LineMemory)),
      },
      ApiUrl,
      TokenStore,
      ZoneMemory,
      MembershipMemory,
      CatalogMemory,
      { provide: CATALOG_SERVICE, useExisting: CatalogMemory },
      ListMemory,
      LineMemory,
      LineApi,
    ],
  }).compileComponents();

  return { service: TestBed.inject(LineApi), listId: 'list-weekly' };
}

describeLineOrderContract('LineApi', apiHarness);
describeLineSameNameContract('LineApi', apiHarness);
describeLineCategoryContract('LineApi', apiHarness);
describeLineTypedAddContract('LineApi', apiHarness);
describeLineProductChoiceContract('LineApi', apiHarness);

/**
 * What a typed add says about a name the list holds, as the request carries it
 * (backend `0228`, velista `0170`, target 1). Each field only as itself: a `false`
 * or an empty id is never sent, so an absent field keeps the server's default.
 */
describe('addLineOptionsRequest', () => {
  it('sends the category of a new line, a null as a null, and beside nothing else (velista 0230)', () => {
    expect(
      addLineOptionsRequest({ newLine: true, categoryId: 'cat-1' })
    ).toEqual({ newLine: true, categoryId: 'cat-1' });
    // Absent and null are two answers to the server (backend `0300`, rule 8).
    expect(addLineOptionsRequest({ newLine: true, categoryId: null })).toEqual({
      newLine: true,
      categoryId: null,
    });
    expect('categoryId' in addLineOptionsRequest({ newLine: true })).toBe(
      false
    );
    expect(
      addLineOptionsRequest({ intoLineId: 'line-a', categoryId: 'cat-1' })
    ).toEqual({ intoLineId: 'line-a' });
    expect(
      addLineOptionsRequest({ askIfAmbiguous: true, categoryId: 'cat-1' })
    ).toEqual({ askIfAmbiguous: true });
  });

  it('sends nothing for no options', () => {
    expect(addLineOptionsRequest(undefined)).toEqual({});
    expect(addLineOptionsRequest({})).toEqual({});
  });

  it('asks when the caller can draw a question', () => {
    expect(addLineOptionsRequest({ askIfAmbiguous: true })).toEqual({
      askIfAmbiguous: true,
    });
  });

  it('sends the chosen line alone, or the new line alone', () => {
    expect(
      addLineOptionsRequest({ askIfAmbiguous: true, intoLineId: 'line-a' })
    ).toEqual({ intoLineId: 'line-a' });
    expect(
      addLineOptionsRequest({ askIfAmbiguous: true, newLine: true })
    ).toEqual({ newLine: true });
  });

  it('never sends an empty id', () => {
    expect(addLineOptionsRequest({ intoLineId: '' })).toEqual({});
  });

  it('asks and chooses beside products too, and never sends a new line there (the ruling of 2026-11-16)', () => {
    expect(addLineOptionsRequest({ askIfAmbiguous: true }, true)).toEqual({
      askIfAmbiguous: true,
    });
    expect(addLineOptionsRequest({ intoLineId: 'line-a' }, true)).toEqual({
      intoLineId: 'line-a',
    });
    expect(addLineOptionsRequest({ newLine: true }, true)).toEqual({});
    expect(
      addLineOptionsRequest({ newLine: true, categoryId: 'cat-1' }, true)
    ).toEqual({});
  });
});

/**
 * Every write states what its number counts (velista `0182`, section 2, criterion
 * 7): an add of a product, an absolute update, a delta and a settle.
 */
describe('LineApi, the unit on every write (velista 0182)', () => {
  const GATEWAY = 'https://gateway.example';
  const LINE = {
    id: 'ln-1',
    listId: 'list-1',
    content: 'Plátanos',
    named: false,
    quantity: 750,
    unit: 'GRAM',
    itemIds: ['item-bananas'],
    position: 1,
    approvalStatus: 'APPROVED',
    boughtCount: 0,
    lastSettlementOutcome: null,
    claimed: false,
    claimedByUserId: null,
    createdByUserId: 'u1',
    approvedByUserId: null,
    version: 2,
  };
  let api: LineApi;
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
        LineApi,
      ],
    });
    api = TestBed.inject(LineApi);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  function next(): TestRequest {
    const [req] = httpMock.match(() => true);
    return req;
  }

  it('sends no order unless asked, so a gateway older than backend 0296 still answers (velista 0223)', async () => {
    const plain = api.listLines('list-1', { limit: 100 });
    const first = next();
    expect(first.request.params.has('order')).toBe(false);
    first.flush({ items: [LINE], nextCursor: null });
    await plain;

    const named = api.listLines('list-1', { order: 'position' });
    const second = next();
    expect(second.request.params.get('order')).toBe('position');
    second.flush({ items: [LINE], nextCursor: null });
    await named;
  });

  it('sends the unit of a product added by weight, and none for typed text', async () => {
    const weighed = api.addLineResult(
      'list-1',
      'Plátanos',
      1000,
      ['item-bananas'],
      false,
      undefined,
      'GRAM'
    );
    const req = next();
    expect(req.request.body).toMatchObject({ quantity: 1000, unit: 'GRAM' });
    req.flush({ line: LINE, merged: false });
    await weighed;

    const typed = api.addLineResult('list-1', 'Something for dinner', 1);
    const second = next();
    expect('unit' in second.request.body).toBe(false);
    second.flush({ line: { ...LINE, unit: 'UNIT' }, merged: false });
    await typed;
  });

  it('sends the question flag with a product add (the ruling of 2026-11-16)', async () => {
    const asked = api.addLineResult(
      'list-1',
      'Plátanos',
      25,
      ['item-bananas'],
      false,
      { askIfAmbiguous: true },
      'GRAM'
    );
    const req = next();
    expect(req.request.body).toEqual({
      content: 'Plátanos',
      quantity: 25,
      unit: 'GRAM',
      itemIds: ['item-bananas'],
      named: false,
      askIfAmbiguous: true,
    });
    req.flush({ line: LINE, merged: false });
    await asked;
  });

  it('sends a typed name with neither amount nor unit, also as an answer to the question (velista 0185)', async () => {
    for (const options of [
      undefined,
      { askIfAmbiguous: true as const },
      { intoLineId: 'ln-1' },
      { newLine: true as const },
      { newLine: true as const, categoryId: null },
    ]) {
      const typed = api.addLineResult(
        'list-1',
        'Plátanos',
        undefined,
        undefined,
        undefined,
        options
      );
      const req = next();
      expect('quantity' in req.request.body).toBe(false);
      expect('unit' in req.request.body).toBe(false);
      req.flush({ line: LINE, merged: false });
      await typed;
    }
  });

  it('reads what the add did, and every line it met (backend 0260)', async () => {
    const met = api.addLineResult('list-1', 'Plátanos');
    next().flush({
      line: LINE,
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      alreadyOnList: [LINE, { ...LINE, id: 'ln-2' }, { broken: true }],
    });
    const answer = await met;
    expect(answer.outcome).toBe('alreadyOnList');
    expect(answer.merged).toBe(true);
    expect(answer.alreadyOnList.map((line) => line.id)).toEqual([
      'ln-1',
      'ln-2',
    ]);
    // The line is unchanged: the same amount and the same version.
    expect(answer.line).toEqual(
      expect.objectContaining({ quantity: 750, version: 2 })
    );

    const raised = api.addLineResult('list-1', 'Plátanos');
    next().flush({
      line: LINE,
      merged: true,
      outcome: 'RAISED',
      alreadyOnList: [LINE],
    });
    expect(await raised).toEqual(
      expect.objectContaining({ outcome: 'raised', alreadyOnList: [] })
    );
  });

  it('reads an answer with no outcome from merged, as before backend 0260', async () => {
    const merged = api.addLineResult('list-1', 'Plátanos');
    next().flush({ line: LINE, merged: true });
    expect((await merged).outcome).toBe('raised');

    const created = api.addLineResult('list-1', 'Plátanos');
    next().flush({ line: LINE, merged: false, outcome: 'SOMETHING_NEW' });
    expect(await created).toEqual(
      expect.objectContaining({ outcome: 'created', alreadyOnList: [] })
    );
  });

  it('names the first met line when no entry of the list maps', async () => {
    const met = api.addLineResult('list-1', 'Plátanos');
    next().flush({
      line: LINE,
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      alreadyOnList: 'nope',
    });
    expect((await met).alreadyOnList.map((line) => line.id)).toEqual(['ln-1']);
  });

  it('sends the unit with the quantity of an absolute update, and never alone', async () => {
    const both = api.updateLine('ln-1', { quantity: 500, unit: 'GRAM' });
    const req = next();
    expect(req.request.body).toEqual({ quantity: 500, unit: 'GRAM' });
    req.flush(LINE);
    await both;

    const alone = api.updateLine('ln-1', { content: 'Bananas', unit: 'GRAM' });
    const second = next();
    expect(second.request.body).toEqual({ content: 'Bananas' });
    second.flush(LINE);
    await alone;
  });

  it('sends what one piece weighs, null to clear it, and nothing when it is not named (velista 0227)', async () => {
    const said = api.updateLine('ln-1', {
      pieceEstimate: { amount: 125, unit: 'GRAM' },
    });
    const first = next();
    expect(first.request.body).toEqual({
      pieceEstimate: { amount: 125, unit: 'GRAM' },
    });
    first.flush({ ...LINE, pieceEstimate: { amount: 125, unit: 'GRAM' } });
    expect((await said).line.pieceEstimate).toEqual({
      amount: 125,
      unit: 'GRAM',
    });

    const cleared = api.updateLine('ln-1', { pieceEstimate: null });
    const second = next();
    expect(second.request.body).toEqual({ pieceEstimate: null });
    second.flush(LINE);
    await cleared;

    const other = api.updateLine('ln-1', { quantity: 3, unit: 'UNIT' });
    const third = next();
    expect(third.request.body).toEqual({ quantity: 3, unit: 'UNIT' });
    third.flush(LINE);
    await other;
  });

  it('sends the keys of the reminder that were named, null included (velista 0231)', async () => {
    for (const reminder of [
      { days: 14 },
      { days: null },
      { enabled: false, amount: 3 },
    ]) {
      const saved = api.updateLine('ln-1', { reminder });
      const sent = next();
      expect(sent.request.body).toEqual({ reminder });
      sent.flush({ ...LINE, reminder: { enabled: true, ...reminder } });
      await saved;
    }
  });

  it('sends a null category on a clear, and no key when it is not stated (velista 0225)', async () => {
    const cleared = api.updateLine('ln-1', { categoryId: null });
    const first = next();
    expect(first.request.body).toEqual({ categoryId: null });
    first.flush(LINE);
    await cleared;

    const set = api.updateLine('ln-1', { categoryId: 'cat-1' });
    const second = next();
    expect(second.request.body).toEqual({ categoryId: 'cat-1' });
    second.flush({ ...LINE, categoryId: 'cat-1' });
    expect((await set).line.categoryId).toBe('cat-1');

    const other = api.updateLine('ln-1', { content: 'Leche' });
    const third = next();
    expect('categoryId' in third.request.body).toBe(false);
    third.flush(LINE);
    await other;
  });

  describe('a taken name and a merge by id (velista 0221, backend 0293)', () => {
    it('sends allowSameName only as true, and never beside confirmMerge', async () => {
      const kept = api.updateLine('ln-1', {
        content: 'Leche',
        allowSameName: true,
      });
      const first = next();
      expect(first.request.body).toEqual({
        content: 'Leche',
        allowSameName: true,
      });
      first.flush(LINE);
      await kept;

      const plain = api.updateLine('ln-1', {
        content: 'Leche',
        allowSameName: false,
      });
      const second = next();
      expect(second.request.body).toEqual({ content: 'Leche' });
      second.flush(LINE);
      await plain;

      const merge = api.updateLine('ln-1', {
        content: 'Leche',
        confirmMerge: true,
        allowSameName: true,
      });
      const third = next();
      expect(third.request.body).toEqual({
        content: 'Leche',
        confirmMerge: true,
      });
      third.flush(LINE);
      await merge;
    });

    it('posts the other line to the merge route and reads the survivor and the absorbed id', async () => {
      const merged = api.mergeLines('ln-1', 'ln-2');
      const req = next();
      expect(req.request.method).toBe('POST');
      expect(req.request.url).toBe(`${GATEWAY}/v1/lines/ln-1/merge`);
      expect(req.request.body).toEqual({ otherLineId: 'ln-2' });
      req.flush(
        { ...LINE, absorbedLineId: 'ln-2' },
        { status: 201, statusText: 'Created' }
      );

      const result = await merged;
      expect(result.line.id).toBe('ln-1');
      expect(result.absorbedLineId).toBe('ln-2');
    });
  });

  it('sends the unit on a delta', async () => {
    const done = api.addQuantity('ln-1', -250, 'GRAM');
    const req = next();
    expect(req.request.url).toBe(`${GATEWAY}/v1/lines/ln-1/quantity`);
    expect(req.request.body).toEqual({ delta: -250, unit: 'GRAM' });
    req.flush(LINE);
    expect((await done).unit).toBe('GRAM');
  });

  describe('a raise that reports the extra it took in (velista 0208, spec 2)', () => {
    const EXTRA = {
      above: 3,
      countable: 2,
      buyers: [{ userId: 'u-marta' }, { userId: null }],
    };

    it('sends the flag with the delta and the unit, and the plain raise does not', async () => {
      const raised = api.raiseReportingExtra('ln-1', 2, 'UNIT');
      const req = next();
      expect(req.request.url).toBe(`${GATEWAY}/v1/lines/ln-1/quantity`);
      expect(req.request.body).toEqual({
        delta: 2,
        unit: 'UNIT',
        reportExtra: true,
      });
      req.flush({ ...LINE, quantity: 2, unit: 'UNIT', extra: EXTRA });
      const answer = await raised;
      expect(answer.line.quantity).toBe(2);
      expect(answer.extra).toEqual(EXTRA);

      const plain = api.addQuantity('ln-1', 2, 'UNIT');
      const second = next();
      expect('reportExtra' in second.request.body).toBe(false);
      expect('countExtra' in second.request.body).toBe(false);
      second.flush(LINE);
      await plain;
    });

    it('maps a report of zeros as it is, which asks nothing', async () => {
      const raised = api.raiseReportingExtra('ln-1', 1, 'UNIT');
      next().flush({
        ...LINE,
        unit: 'UNIT',
        extra: { above: 0, countable: 0, buyers: [] },
      });
      expect((await raised).extra).toEqual({
        above: 0,
        countable: 0,
        buyers: [],
      });
    });

    it.each([
      ['no extra', undefined],
      ['an extra that is not an object', 'one'],
      ['a negative amount above', { ...EXTRA, above: -1 }],
      ['a negative countable', { ...EXTRA, countable: -1 }],
      ['a countable that is not whole', { ...EXTRA, countable: 0.5 }],
      ['a countable as a string', { ...EXTRA, countable: '1' }],
      ['the old counted in its place', { above: 1, counted: 1, buyers: [] }],
      ['more countable than was above', { ...EXTRA, above: 1, countable: 2 }],
      ['buyers that are not a list', { ...EXTRA, buyers: 'u-marta' }],
      ['a buyer with no id field', { ...EXTRA, buyers: [{}] }],
      ['a buyer whose id is a number', { ...EXTRA, buyers: [{ userId: 7 }] }],
      ['a buyer that is a string', { ...EXTRA, buyers: ['u-marta'] }],
    ])('maps %s to no question', async (_, extra) => {
      const raised = api.raiseReportingExtra('ln-1', 2, 'UNIT');
      next().flush({ ...LINE, unit: 'UNIT', extra });
      const answer = await raised;
      expect(answer.extra).toBeNull();
      expect(answer.line.id).toBe('ln-1');
    });
  });

  describe('"Count the extra" (velista 0208, target state 1)', () => {
    it('posts the unit, the amount and the amount expected to the extra route', async () => {
      const counted = api.countExtra('ln-1', 3, 4, 'UNIT');
      const req = next();
      expect(req.request.method).toBe('POST');
      expect(req.request.url).toBe(`${GATEWAY}/v1/lines/ln-1/extra`);
      expect(req.request.body).toEqual({ unit: 'UNIT', amount: 3, expect: 4 });
      req.flush({ ...LINE, quantity: 1, unit: 'UNIT', counted: 3 });
      const answer = await counted;
      expect(answer.line.quantity).toBe(1);
      expect(answer.counted).toBe(3);
    });

    it('reads a counted it cannot read as none, and keeps the line', async () => {
      const counted = api.countExtra('ln-1', 1, 2, 'UNIT');
      next().flush({ ...LINE, quantity: 1, unit: 'UNIT', counted: '1' });
      const answer = await counted;
      expect(answer.counted).toBeNull();
      expect(answer.line.quantity).toBe(1);
    });
  });

  it('sends the unit on a settle, with a quantity in it', async () => {
    const done = api.settle('ln-1', 'BOUGHT', { quantity: 250, unit: 'GRAM' });
    const req = next();
    expect(req.request.body).toEqual({
      outcome: 'BOUGHT',
      quantity: 250,
      unit: 'GRAM',
    });
    req.flush({
      line: { ...LINE, quantity: 500 },
      settlement: {
        id: 'st-1',
        lineId: 'ln-1',
        listId: 'list-1',
        itemId: 'item-bananas',
        outcome: 'BOUGHT',
        quantity: 250,
        unit: 'GRAM',
        estimated: true,
        settledByUserId: 'u1',
        settledAt: '2026-11-09T10:00:00.000Z',
        revertedAt: null,
        pricePaidCents: null,
        pricePaidCurrency: null,
      },
    });
    expect((await done).settlement).toMatchObject({
      unit: 'GRAM',
      estimated: true,
    });
  });
});

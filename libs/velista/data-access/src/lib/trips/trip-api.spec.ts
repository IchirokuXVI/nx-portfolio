import {
  HttpBackend,
  HttpErrorResponse,
  HttpResponse,
  provideHttpClient,
  type HttpEvent,
  type HttpRequest,
} from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import {
  APP_API_CONFIG,
  type TripKind,
  type TripLine,
} from '@portfolio/velista/models';
import { from, type Observable } from 'rxjs';
import { ApiUrl } from '../api-url';
import { GatewayError } from '../errors';
import { TripApi } from './trip-api';
import { TripMemory } from './trip-memory';
import { describeTripContract } from './trip-service.shared-spec';

const GATEWAY = 'https://gateway.example';

/**
 * The two trip reads the sheet uses, answered by the memory fake and written to the
 * wire as the gateway writes them: dates as ISO strings, the product as its snapshot,
 * a refusal as a problem body. So the API class is held to the contract through its
 * real URL and its mapper.
 */
class GatewayStandIn implements HttpBackend {
  readonly sent: string[] = [];

  constructor(private readonly _memory: TripMemory) {}

  handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    this.sent.push(request.urlWithParams);
    return from(this._answer(request));
  }

  private async _answer(
    request: HttpRequest<unknown>
  ): Promise<HttpEvent<unknown>> {
    const path = request.url.replace(GATEWAY, '');
    const route =
      /^\/v1\/lists\/([^/]+)\/trips\/(basket|session)\/([^/]+)\/(rows|lines\/([^/]+))$/.exec(
        path
      );
    if (route === null) {
      throw new HttpErrorResponse({ status: 404, url: request.url });
    }
    const [, listId, pathKind, tripId, leaf, lineId] = route;
    const kind: TripKind = pathKind === 'basket' ? 'BASKET' : 'SESSION';

    try {
      const answer =
        leaf === 'rows'
          ? await this._memory.listTripRows(
              listId,
              kind,
              decodeURIComponent(tripId)
            )
          : wire(
              (await this._memory.getTripLine(
                listId,
                kind,
                decodeURIComponent(tripId),
                decodeURIComponent(lineId ?? '')
              )) as TripLine
            );
      return new HttpResponse({ status: 200, body: answer, url: request.url });
    } catch (error) {
      if (error instanceof GatewayError) {
        throw new HttpErrorResponse({
          status: error.status,
          error: { code: error.code, correlationId: 'stand-in' },
          url: request.url,
        });
      }
      throw error;
    }
  }
}

/** A line as `TripLineView` puts it on the wire (backend `0295`). */
function wire(line: TripLine): unknown {
  return {
    tripId: line.tripId,
    kind: line.kind,
    startedAt: line.startedAt.toISOString(),
    live: line.live,
    row: line.row,
    unit: line.unit,
    buys: line.buys.map((buy) => ({
      id: buy.id,
      outcome: buy.outcome,
      quantity: buy.quantity,
      unit: buy.unit,
      settledAt: buy.settledAt.toISOString(),
      buyerUserId: buy.buyerUserId,
      itemId: buy.itemId,
      itemSnapshot:
        buy.item === null
          ? null
          : {
              name: buy.item.name,
              brand: buy.item.brand,
              unitSize: buy.item.size,
              packCount: buy.item.packCount,
              defaultUnit: buy.item.unit,
              approxWeight: buy.item.approxWeight,
            },
      imageUrl: buy.imageUrl,
      pricePaidCents: buy.unitPriceCents,
      paidFor: buy.paidFor,
      pricePaidCurrency: buy.currency,
      priceScopeId: null,
      estimated: buy.estimated,
      shop:
        buy.shop === null
          ? null
          : {
              id: buy.shop.id,
              name: buy.shop.name,
              address: buy.shop.address,
              supermarketName: buy.shop.chainName,
              supermarketLogoUrl: buy.shop.logoUrl,
            },
    })),
    askChanges: line.askChanges.map((change) => ({
      ...change,
      at: change.at.toISOString(),
    })),
    askChangesTruncated: line.askChangesTruncated,
  };
}

function build(): {
  api: TripApi;
  memory: TripMemory;
  gateway: GatewayStandIn;
} {
  TestBed.resetTestingModule();
  const memory = new TripMemory();
  const gateway = new GatewayStandIn(memory);
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      { provide: HttpBackend, useValue: gateway },
      {
        provide: APP_API_CONFIG,
        useValue: {
          gatewayBaseUrl: GATEWAY,
          realtimeBaseUrl: 'https://realtime.example',
        },
      },
      ApiUrl,
      TripApi,
    ],
  });
  return { api: TestBed.inject(TripApi), memory, gateway };
}

describeTripContract('TripApi', () => {
  const { api, memory } = build();
  return { service: api, memory };
});

describe('TripApi on the wire (velista 0222)', () => {
  it('names the trip in lower case and both ids, and sends no query', async () => {
    const { api, memory, gateway } = build();
    memory.seedTrip(
      'list-1',
      {
        id: 'b/1',
        kind: 'BASKET',
        name: null,
        live: true,
        startedAt: new Date('2026-12-10T10:00:00.000Z'),
        lineCount: 1,
        boughtLineCount: 0,
      },
      [
        {
          lineId: 'line 1',
          asked: 2,
          bought: 0,
          left: 2,
          outcome: 'NOT_BOUGHT',
          settledByUserId: null,
        },
      ]
    );

    const line = await api.getTripLine('list-1', 'BASKET', 'b/1', 'line 1');

    expect(gateway.sent).toEqual([
      `${GATEWAY}/v1/lists/list-1/trips/basket/b%2F1/lines/line%201`,
    ]);
    expect(line?.live).toBe(true);
  });

  it('answers null for a body it cannot read, rather than throwing', async () => {
    const { api } = build();
    const backend = TestBed.inject(HttpBackend) as GatewayStandIn;
    jest
      .spyOn(backend, 'handle')
      .mockReturnValue(
        from(
          Promise.resolve(
            new HttpResponse({ status: 200, body: { tripId: 'x' } })
          )
        )
      );

    await expect(
      api.getTripLine('list-1', 'SESSION', 'x', 'line-1')
    ).resolves.toBeNull();
  });
});

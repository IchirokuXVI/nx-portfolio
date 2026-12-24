import {
  HttpBackend,
  HttpErrorResponse,
  HttpResponse,
  provideHttpClient,
  type HttpEvent,
  type HttpRequest,
} from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { APP_API_CONFIG } from '@portfolio/velista/models';
import { from, type Observable } from 'rxjs';
import { ApiUrl } from '../api-url';
import { GatewayError } from '../errors';
import { LineReminderApi } from './line-reminder-api';
import { LineReminderMemory } from './line-reminder-memory';
import { describeLineReminderContract } from './line-reminder-service.shared-spec';

const GATEWAY = 'https://gateway.example';

/** The route, answered by the memory fake through the real URL and the mapper. */
class GatewayStandIn implements HttpBackend {
  body: unknown = undefined;

  constructor(private readonly _memory: LineReminderMemory) {}

  handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    return from(this._answer(request));
  }

  private async _answer(
    request: HttpRequest<unknown>
  ): Promise<HttpEvent<unknown>> {
    const route = /^\/v1\/lists\/([^/]+)\/lines\/([^/]+)\/reminder$/.exec(
      request.url.replace(GATEWAY, '')
    );
    if (route === null || request.method !== 'GET') {
      throw new HttpErrorResponse({ status: 405, url: request.url });
    }
    try {
      const reminder = await this._memory.getReminder(route[1], route[2]);
      return new HttpResponse<unknown>({
        status: 200,
        body: this.body ?? { lineId: route[2], ...reminder },
        url: request.url,
      });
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

function build() {
  TestBed.resetTestingModule();
  const memory = new LineReminderMemory();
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
      LineReminderApi,
    ],
  });
  return { service: TestBed.inject(LineReminderApi), memory, gateway };
}

describeLineReminderContract('LineReminderApi', async () => build());

describe('LineReminderApi', () => {
  it('fails on a body this build cannot read', async () => {
    const { service, memory, gateway } = build();
    memory.seed('list-1', 'line-1', {
      calculatedDays: 10,
      calculatedAmount: 2,
      purchases: 4,
      daysSinceBought: 3,
      stopped: false,
    });
    gateway.body = 'nothing here';

    await expect(service.getReminder('list-1', 'line-1')).rejects.toThrow(
      'lines.reminder'
    );
  });
});

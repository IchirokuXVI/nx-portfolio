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
  type InviteLink,
  type InviteLinkOptions,
} from '@portfolio/velista/models';
import { from, type Observable } from 'rxjs';
import { ApiUrl } from '../api-url';
import { GatewayError } from '../errors';
import { InviteLinkApi } from './invite-link-api';
import { InviteLinkMemory } from './invite-link-memory';
import {
  codeOf,
  describeInviteLinkContract,
} from './invite-link-service.shared-spec';

const GATEWAY = 'https://gateway.example';

/** What a request was, for the assertions on the wire. */
interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/**
 * The five gateway routes, answered by the memory fake and written to the wire as the
 * gateway writes them: dates as ISO strings, a refusal as a problem body. So the API
 * class is held to the contract through its real URLs, methods, bodies and mapper.
 */
class GatewayStandIn implements HttpBackend {
  readonly sent: Sent[] = [];

  constructor(private readonly _memory: InviteLinkMemory) {}

  handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    this.sent.push({
      method: request.method,
      url: request.urlWithParams,
      body: request.body,
    });
    return from(this._answer(request));
  }

  private async _answer(
    request: HttpRequest<unknown>
  ): Promise<HttpEvent<unknown>> {
    const path = request.url.replace(GATEWAY, '');
    const body = (request.body ?? {}) as Partial<InviteLinkOptions>;
    const route =
      /^\/v1\/zones\/([^/]+)\/invite-links(?:\/([^/]+))?(\/revoke)?$/.exec(
        path
      );
    if (route === null) {
      throw new HttpErrorResponse({ status: 404, url: request.url });
    }
    const [, zoneId, linkId, revoke] = route;

    try {
      let answer: unknown;
      if (request.method === 'PUT' && linkId === 'current') {
        answer = wire(await this._memory.current(zoneId));
      } else if (request.method === 'POST' && linkId === undefined) {
        answer = wire(await this._memory.create(zoneId, body));
      } else if (request.method === 'PATCH' && linkId !== undefined) {
        answer = wire(await this._memory.update(zoneId, linkId, body));
      } else if (request.method === 'POST' && revoke !== undefined) {
        answer = wire(await this._memory.revoke(zoneId, linkId ?? ''));
      } else if (request.method === 'GET' && linkId === undefined) {
        const history = await this._memory.history(zoneId);
        answer = {
          working: history.working.map(wire),
          ended: history.ended.map(wire),
        };
      } else {
        throw new HttpErrorResponse({ status: 404, url: request.url });
      }
      return new HttpResponse({
        status: request.method === 'POST' ? 201 : 200,
        body: answer,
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

/** A link as `ZoneInviteLinkView` puts it on the wire. */
function wire(link: InviteLink): unknown {
  return {
    ...link,
    expiresAt: link.expiresAt?.toISOString() ?? null,
    endedAt: link.endedAt?.toISOString() ?? null,
    createdAt: link.createdAt.toISOString(),
    people: link.people.map((person) => ({
      ...person,
      joinedAt: person.joinedAt?.toISOString() ?? null,
    })),
  };
}

function build(): {
  api: InviteLinkApi;
  memory: InviteLinkMemory;
  gateway: GatewayStandIn;
} {
  TestBed.resetTestingModule();
  const memory = new InviteLinkMemory();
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
      InviteLinkApi,
    ],
  });
  return { api: TestBed.inject(InviteLinkApi), memory, gateway };
}

describeInviteLinkContract('InviteLinkApi', () => {
  const { api, memory } = build();
  let now = new Date();
  memory.now = () => now;

  return {
    service: api,
    seedOther: (zoneId) =>
      memory.addLink(zoneId, { createdByUsername: 'Marta' }),
    addPerson: (linkId, person) => memory.addPerson(linkId, person),
    setNow: (next) => {
      now = next;
    },
  };
});

describe('InviteLinkApi on the wire', () => {
  it('names the group and the link by id, and sends only the options that changed', async () => {
    const { api, gateway } = build();

    const link = await api.current('zone-1');
    await api.update('zone-1', link.id, { maxUses: 5 });
    await api.create('zone-1', { ttlSeconds: null });
    await api.revoke('zone-1', link.id);
    await api.history('zone-1');

    expect(gateway.sent).toEqual([
      {
        method: 'PUT',
        url: `${GATEWAY}/v1/zones/zone-1/invite-links/current`,
        body: {},
      },
      {
        method: 'PATCH',
        url: `${GATEWAY}/v1/zones/zone-1/invite-links/${link.id}`,
        body: { maxUses: 5 },
      },
      {
        method: 'POST',
        url: `${GATEWAY}/v1/zones/zone-1/invite-links`,
        body: { ttlSeconds: null },
      },
      {
        method: 'POST',
        url: `${GATEWAY}/v1/zones/zone-1/invite-links/${link.id}/revoke`,
        body: {},
      },
      {
        method: 'GET',
        url: `${GATEWAY}/v1/zones/zone-1/invite-links`,
        body: null,
      },
    ]);
    // The secret is in no address.
    for (const sent of gateway.sent) {
      expect(sent.url).not.toContain(link.token ?? 'no token');
    }
  });

  it('carries the refusal code the gateway sent', async () => {
    const { api } = build();
    const link = await api.current('zone-1');
    await api.revoke('zone-1', link.id);

    await expect(
      api.update('zone-1', link.id, { maxUses: 5 }).catch(codeOf)
    ).resolves.toBe('invite_link_not_working');
  });
});

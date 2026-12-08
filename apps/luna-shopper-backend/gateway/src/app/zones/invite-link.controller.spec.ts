import {
  AUTH_PATTERNS,
  UserKind,
  ZONE_PATTERNS,
} from '@portfolio/luna-shopper/contracts';
import {
  isBodyWithheld,
  loggedUrl,
  THROTTLE_LIMITS,
  WithholdBodyMiddleware,
} from '@portfolio/luna-shopper/platform';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  INVITE_LINK_PREVIEW_MOUNT,
  InviteLinkController,
  WITHHELD_INVITE_LINK_URL,
  withholdInviteTokenFromLogs,
} from './invite-link.controller';
import { ZoneController } from './zone.controller';
import { GatewayZonesModule } from './zones.module';

const BUCKET = 'default';
const LIMIT_KEY = `THROTTLER:LIMIT${BUCKET}`;
const TTL_KEY = `THROTTLER:TTL${BUCKET}`;

const TOKEN = 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc';

function build() {
  const send = jest.fn(async (subject: string) => {
    if (subject === AUTH_PATTERNS.createTemporaryUser) {
      return {
        userId: 'guest',
        kind: UserKind.TEMPORARY,
        username: 'Quiet Lantern',
        accessToken: 'a',
        refreshToken: 'r',
      };
    }
    if (subject === AUTH_PATTERNS.getProfile) {
      return { userId: 'u1', username: 'Swift Sail' };
    }
    return { id: 'm1', status: 'APPROVED', waitReason: null };
  });
  const nats = { send } as never;
  return {
    links: new InviteLinkController(nats),
    zones: new ZoneController(nats),
    send,
  };
}

describe('GET /v1/invite-links/:token (backend plan 0288, section 1)', () => {
  it('asks core with the token alone when nobody is signed in', async () => {
    const { links, send } = build();

    await links.preview(undefined, TOKEN);

    expect(send).toHaveBeenCalledWith(ZONE_PATTERNS.inviteLinkPreview, {
      token: TOKEN,
    });
  });

  it('adds the caller with a session', async () => {
    const { links, send } = build();

    await links.preview({ userId: 'u1' } as never, TOKEN);

    expect(send).toHaveBeenCalledWith(ZONE_PATTERNS.inviteLinkPreview, {
      token: TOKEN,
      userId: 'u1',
    });
  });

  it('carries the inviteLink bucket', () => {
    const handler = InviteLinkController.prototype.preview;
    const bucket = THROTTLE_LIMITS.inviteLink[BUCKET];

    expect(Reflect.getMetadata(LIMIT_KEY, handler)).toBe(bucket.limit);
    expect(Reflect.getMetadata(TTL_KEY, handler)).toBe(bucket.ttl);
  });

  it.each([
    ['a plain path', `/v1/invite-links/${TOKEN}`],
    ['a mixed case path', `/V1/Invite-Links/${TOKEN}`],
    ['a query string', `/v1/invite-links/${TOKEN}?x=${TOKEN}`],
    ['a trailing slash', `/v1/invite-links/${TOKEN}/`],
    ['a percent encoded token', `/v1/invite-links/%6B${TOKEN.slice(1)}`],
  ])('never lets the token reach a log line: %s', (_name, url) => {
    const req = { originalUrl: url, url };
    const next = jest.fn();

    withholdInviteTokenFromLogs(req, undefined, next);

    expect(next).toHaveBeenCalled();
    expect(loggedUrl(req)).toBe(WITHHELD_INVITE_LINK_URL);
    expect(loggedUrl(req)).toBe('/v1/invite-links/[Withheld]');
  });

  it('is reached by a mixed case path through the Express mount', async () => {
    const app = express();
    let seen: string | undefined;
    app.use(INVITE_LINK_PREVIEW_MOUNT, withholdInviteTokenFromLogs);
    app.use((req, res) => {
      seen = loggedUrl(req);
      res.end();
    });
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      await fetch(`http://127.0.0.1:${port}/V1/Invite-Links/${TOKEN}?a=1`);
    } finally {
      server.close();
    }

    expect(seen).toBe(WITHHELD_INVITE_LINK_URL);
  });

  it('marks the body of the join for the logs in the module', () => {
    const applied: { middleware: unknown; routes: unknown[] }[] = [];
    const consumer = {
      apply: (middleware: unknown) => ({
        forRoutes: (...routes: unknown[]) => {
          applied.push({ middleware, routes });
          return consumer;
        },
      }),
    };

    new GatewayZonesModule().configure(consumer as never);

    expect(applied).toEqual([
      {
        middleware: WithholdBodyMiddleware,
        routes: [expect.objectContaining({ path: 'zones/join', version: '1' })],
      },
    ]);
    const req = {};
    new WithholdBodyMiddleware().use(req, undefined, () => undefined);
    expect(isBodyWithheld(req)).toBe(true);
  });
});

describe('POST /v1/zones/join with an invite link (backend plan 0288)', () => {
  it('8. a guest with no session joins with a token: a guest is minted and the token goes to core', async () => {
    const { zones, send } = build();

    const answer = await zones.join(undefined, {
      inviteToken: TOKEN,
      anonymous: true,
    });

    expect(send).toHaveBeenCalledWith(AUTH_PATTERNS.createTemporaryUser, {});
    expect(send).toHaveBeenCalledWith(ZONE_PATTERNS.join, {
      userId: 'guest',
      inviteToken: TOKEN,
      username: 'Quiet Lantern',
    });
    expect(answer.tokens).toMatchObject({ accessToken: 'a' });
    expect(answer.data).toMatchObject({ status: 'APPROVED', waitReason: null });
  });

  it('a signed in caller sends the token as themselves', async () => {
    const { zones, send } = build();

    await zones.join({ userId: 'u1' } as never, { inviteToken: TOKEN });

    expect(send).toHaveBeenLastCalledWith(ZONE_PATTERNS.join, {
      userId: 'u1',
      inviteToken: TOKEN,
      username: 'Swift Sail',
    });
  });
});

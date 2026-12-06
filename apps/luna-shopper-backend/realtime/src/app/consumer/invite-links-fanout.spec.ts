import {
  DOMAIN_EVENT_SUBJECTS,
  RealtimeEvent,
  zoneRoom,
  zoneStaffRoom,
  type DomainEvent,
  type ZoneInviteLinksChangedPayload,
} from '@portfolio/luna-shopper/contracts';
import { JSONCodec } from 'nats';
import {
  EventRelayService,
  type RelayMessage,
} from '../relay/event-relay.service';
import { JetStreamConsumer } from './jetstream.consumer';

/**
 * `zone.inviteLinksChanged` reaches the staff room and nothing else (backend
 * plan 0287, section 1, spec 12). Core addresses it to the zone, and the
 * plain zone room is every approved member, so a consumer that routed it like
 * any other zone event would tell every member that the invites moved.
 */

const ZONE_ID = 'z1';

/** A relay whose Redis double loops a publish back into its own subscription. */
async function loopbackRelay(): Promise<EventRelayService> {
  let deliver: ((channel: string, raw: string) => void) | undefined;
  const redis = {
    duplicate: () => ({
      on: (event: string, handler: (channel: string, raw: string) => void) => {
        if (event === 'message') {
          deliver = handler;
        }
      },
      subscribe: jest.fn().mockResolvedValue(1),
      unsubscribe: jest.fn().mockResolvedValue(1),
    }),
    client: {
      publish: jest.fn(async (channel: string, raw: string) => {
        deliver?.(channel, raw);
        return 1;
      }),
    },
  } as never;

  const relay = new EventRelayService(redis, {
    warn: jest.fn(),
    error: jest.fn(),
  } as never);
  await relay.onModuleInit();
  return relay;
}

async function deliver(envelope: DomainEvent): Promise<RelayMessage[]> {
  const relay = await loopbackRelay();
  const published: RelayMessage[] = [];
  relay.stream$.subscribe((message) => published.push(message));

  const redis = {
    client: { set: jest.fn().mockResolvedValue('OK') },
  } as never;
  const consumer = new JetStreamConsumer(
    {} as never,
    relay,
    redis,
    { invalidateZone: jest.fn(), invalidateList: jest.fn() } as never,
    { warn: jest.fn(), error: jest.fn(), log: jest.fn() } as never
  );

  const codec = JSONCodec();
  await (
    consumer as unknown as { handle: (m: unknown) => Promise<void> }
  ).handle({
    subject: envelope.event,
    data: codec.encode({ pattern: envelope.event, data: envelope }),
    headers: undefined,
  });
  return published;
}

function changedEvent(): DomainEvent<ZoneInviteLinksChangedPayload> {
  return {
    event: RealtimeEvent.ZoneInviteLinksChanged,
    eventId: `e-${Math.random()}`,
    zoneId: ZONE_ID,
    payload: { zoneId: ZONE_ID },
  };
}

describe('zone.inviteLinksChanged fan out (plan 0287)', () => {
  it('is a domain event subject, so JetStream captures it', () => {
    expect(DOMAIN_EVENT_SUBJECTS).toContain(
      RealtimeEvent.ZoneInviteLinksChanged
    );
  });

  it('reaches the staff room with the zone id and no token', async () => {
    const published = await deliver(changedEvent());

    expect(published).toHaveLength(1);
    expect(published[0].rooms).toEqual([zoneStaffRoom(ZONE_ID)]);
    expect(published[0].event).toBe(RealtimeEvent.ZoneInviteLinksChanged);
    expect(published[0].payload).toEqual({ zoneId: ZONE_ID });
  });

  it('never reaches the plain zone room', async () => {
    const published = await deliver(changedEvent());

    expect(published.some((m) => m.rooms.includes(zoneRoom(ZONE_ID)))).toBe(
      false
    );
  });
});

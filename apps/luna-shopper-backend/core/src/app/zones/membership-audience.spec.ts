import {
  MembershipStatus,
  RealtimeEvent,
  ZoneRole,
} from '@portfolio/luna-shopper/contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import { ListAccess, type ZoneMembership } from '../entities';
import type { SharedListGrantService } from '../lists/shared-list-grant.service';
import { MembershipService } from './membership.service';

/**
 * Plan 0139 gave this service a basket announcer. Every write here is asserted
 * through the events it publishes, and the announcement is not one of them: it
 * is a nudge the basket rooms hear, tested in `basket-announcer.spec.ts`.
 */
const announcer = fakeBasketAnnouncer();

/**
 * Every event about a membership is addressed to the member too (plan 0030,
 * section 4.1).
 *
 * Approval is the case that forced this: `checkZone` refuses a PENDING member
 * the zone room, so the person being approved is the one participant who is not
 * in the room where their own approval is announced. Kick and ban gain the same
 * guarantee against a race they win today only by timing, since the realtime
 * service invalidates its access cache before it fans out, which can remove a
 * socket from the room in the same tick as the event explaining why.
 */

const ZONE = 'z1';

function build(target: Partial<ZoneMembership> = {}) {
  const membership = {
    id: 'm1',
    zoneId: ZONE,
    userId: 'u1',
    username: 'Ines',
    role: ZoneRole.MEMBER,
    status: MembershipStatus.PENDING,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...target,
  };
  const memberships = {
    findOne: jest.fn(async () => membership),
    save: jest.fn(async (row: ZoneMembership) => row),
    delete: jest.fn(async () => undefined),
  };
  const authz = {
    requireRole: jest.fn(async () => ({ role: ZoneRole.OWNER })),
  };
  const counts = { emitZoneCounts: jest.fn(async () => undefined) };
  const events = { emit: jest.fn(), emitTo: jest.fn() };
  // The approval grant put `approve` inside a transaction (plan 0042, section
  // 2.3). The manager hands back the same membership double, so the assertions
  // about what was saved are unchanged, and the grant itself is stubbed: what it
  // writes is `shared-list-grant.spec.ts`'s subject, not this file's.
  // A rejection also deletes the membership's list access rows (backend plan
  // 0286), which this file does not assert on.
  const dataSource = {
    transaction: async <T>(run: (m: EntityManager) => Promise<T>) =>
      run({
        getRepository: (entity: unknown) =>
          entity === ListAccess ? { delete: async () => ({}) } : memberships,
      } as unknown as EntityManager),
  } as unknown as DataSource;
  const sharedGrant = {
    grantZoneSharedLists: async () => [],
  } as unknown as SharedListGrantService;
  const svc = new MembershipService(
    dataSource,
    memberships as never,
    authz as never,
    sharedGrant,
    counts as never,
    events as never,
    // Member facing paths only, which record nothing.
    {} as never,
    announcer
  );
  return { svc, events };
}

const action = { userId: 'owner', zoneId: ZONE, membershipId: 'm1' };

describe('who hears a membership event', () => {
  it('approval reaches the zone and the member approved', async () => {
    const { svc, events } = build({ status: MembershipStatus.PENDING });

    await svc.approve(action);

    expect(events.emitTo).toHaveBeenCalledWith(
      RealtimeEvent.MemberApproved,
      { zoneId: ZONE, userIds: ['u1'] },
      expect.objectContaining({ id: 'm1', status: MembershipStatus.APPROVED })
    );
  });

  it.each([
    ['kick', RealtimeEvent.MemberKicked],
    ['ban', RealtimeEvent.MemberBanned],
  ] as const)('%s reaches the member removed', async (method, event) => {
    const { svc, events } = build({ status: MembershipStatus.APPROVED });

    await svc[method](action);

    expect(events.emitTo).toHaveBeenCalledWith(
      event,
      { zoneId: ZONE, userIds: ['u1'] },
      expect.objectContaining({ id: 'm1' })
    );
  });

  it('rejection reaches the member rejected, with the payload unchanged', async () => {
    const { svc, events } = build({ status: MembershipStatus.PENDING });

    await svc.reject(action);

    // The event carries the two ids it always has rather than a view, also
    // now that the row stays as REJECTED (backend plan 0286).
    expect(events.emitTo).toHaveBeenCalledWith(
      RealtimeEvent.MemberRejected,
      { zoneId: ZONE, userIds: ['u1'] },
      { id: 'm1', userId: 'u1' }
    );
  });

  it('sends nothing to a user room when the mutation was refused', async () => {
    const { svc, events } = build({ status: MembershipStatus.APPROVED });

    await expect(svc.approve(action)).rejects.toBeDefined();

    expect(events.emitTo).not.toHaveBeenCalled();
  });
});

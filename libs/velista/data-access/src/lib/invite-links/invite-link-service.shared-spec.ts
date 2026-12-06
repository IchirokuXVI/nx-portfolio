import { HttpErrorResponse } from '@angular/common/http';
import type { InviteLinkPerson } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import type { InviteLinkServiceI } from './invite-link-service';

/**
 * What both invite link implementations must do (velista `0215`, spec 10).
 *
 * The rules are backend `0287`'s, so the memory fake and the API class are held to
 * the same contract: the fake directly, the API through a gateway stand in that
 * answers what the real routes answer. A spec of either calls this first.
 */
export interface InviteLinkContract {
  readonly service: InviteLinkServiceI;
  /** A link of the group made by another admin. Answers its id. */
  readonly seedOther: (zoneId: string) => Promise<string> | string;
  /** Somebody used a link, as backend `0288` records it. */
  readonly addPerson: (linkId: string, person: InviteLinkPerson) => void;
  /** Move the clock every rule reads. */
  readonly setNow: (now: Date) => void;
}

const ZONE = 'zone-1';
const SEVEN_DAYS = 7 * 24 * 60 * 60;
const T0 = new Date('2026-12-06T10:00:00.000Z');

/** The code of a refusal, whichever transport raised it. */
export function codeOf(error: unknown): string | null {
  if (error instanceof GatewayError) {
    return error.code;
  }
  if (error instanceof HttpErrorResponse) {
    const body: unknown = error.error;
    return typeof body === 'object' && body !== null && 'code' in body
      ? String((body as { code: unknown }).code)
      : null;
  }
  return null;
}

async function refusal(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;
  } catch (error) {
    return codeOf(error);
  }
  return 'no refusal';
}

const joined = (username: string): InviteLinkPerson => ({
  username,
  outcome: 'JOINED',
  joinedAt: new Date('2026-12-06T10:05:00.000Z'),
});

export function describeInviteLinkContract(
  name: string,
  make: () => InviteLinkContract
): void {
  describe(`${name}: the invite link contract`, () => {
    let harness: InviteLinkContract;
    let service: InviteLinkServiceI;

    beforeEach(() => {
      harness = make();
      harness.setNow(T0);
      service = harness.service;
    });

    it('makes the usual link for an admin with none, and answers it again', async () => {
      const first = await service.current(ZONE);

      expect(first).toMatchObject({
        zoneId: ZONE,
        ttlSeconds: SEVEN_DAYS,
        maxUses: null,
        requiresApproval: false,
        state: 'WORKING',
        createdByMe: true,
        useCount: 0,
      });
      expect(first.token).not.toBeNull();
      expect(first.expiresAt?.getTime()).toBe(T0.getTime() + SEVEN_DAYS * 1000);

      const again = await service.current(ZONE);
      expect(again.id).toBe(first.id);
      expect(again.token).toBe(first.token);
    });

    it('makes a second link that current then answers, and keeps the first working', async () => {
      const first = await service.current(ZONE);
      const second = await service.create(ZONE, {
        ttlSeconds: 1800,
        maxUses: 5,
        requiresApproval: true,
      });

      expect(second.id).not.toBe(first.id);
      expect(second.token).not.toBe(first.token);
      expect(second).toMatchObject({
        ttlSeconds: 1800,
        maxUses: 5,
        requiresApproval: true,
      });
      expect((await service.current(ZONE)).id).toBe(second.id);

      const history = await service.history(ZONE);
      expect(history.working.map((link) => link.id)).toEqual([
        second.id,
        first.id,
      ]);
    });

    it('copies the options of the newest link, and gives a link with no end seven days', async () => {
      await service.create(ZONE, { ttlSeconds: 43200, maxUses: 10 });
      const copied = await service.create(ZONE, {});
      expect(copied).toMatchObject({ ttlSeconds: 43200, maxUses: 10 });

      await service.create(ZONE, { ttlSeconds: null });
      const fromNever = await service.create(ZONE, {});
      expect(fromNever.ttlSeconds).toBe(SEVEN_DAYS);
    });

    it('keeps the address on a change, and moves the end only when the time changes', async () => {
      const link = await service.current(ZONE);
      harness.setNow(new Date(T0.getTime() + 60_000));

      const approval = await service.update(ZONE, link.id, {
        requiresApproval: true,
      });
      expect(approval.token).toBe(link.token);
      expect(approval.requiresApproval).toBe(true);
      expect(approval.expiresAt?.getTime()).toBe(link.expiresAt?.getTime());

      const shorter = await service.update(ZONE, link.id, {
        ttlSeconds: 1800,
      });
      expect(shorter.token).toBe(link.token);
      expect(shorter.expiresAt?.getTime()).toBe(
        T0.getTime() + 60_000 + 1800 * 1000
      );

      const never = await service.update(ZONE, link.id, { ttlSeconds: null });
      expect(never.expiresAt).toBeNull();
      expect(never.ttlSeconds).toBeNull();
    });

    it('refuses a limit at or below the people who already used the link', async () => {
      const link = await service.current(ZONE);
      harness.addPerson(link.id, joined('Pablo'));

      expect(await refusal(service.update(ZONE, link.id, { maxUses: 1 }))).toBe(
        'invite_link_limit_below_uses'
      );
      expect(
        (await service.update(ZONE, link.id, { maxUses: 5 })).maxUses
      ).toBe(5);
    });

    it('refuses a change to a link another admin made, and lets any staff revoke it', async () => {
      const theirs = await harness.seedOther(ZONE);

      expect(await refusal(service.update(ZONE, theirs, { maxUses: 5 }))).toBe(
        'forbidden'
      );

      const revoked = await service.revoke(ZONE, theirs);
      expect(revoked.state).toBe('REVOKED');
      expect(revoked.token).toBeNull();
    });

    it('refuses a change to a link that no longer works', async () => {
      const link = await service.current(ZONE);
      await service.revoke(ZONE, link.id);

      expect(await refusal(service.update(ZONE, link.id, { maxUses: 5 }))).toBe(
        'invite_link_not_working'
      );
      expect(await refusal(service.revoke(ZONE, link.id))).toBe(
        'invite_link_not_working'
      );
    });

    it('lists working links of every admin, and an ended one only when somebody used it', async () => {
      const mine = await service.current(ZONE);
      const theirs = await harness.seedOther(ZONE);
      const usedThenRevoked = await service.create(ZONE, {});
      harness.addPerson(usedThenRevoked.id, joined('Iker'));
      await service.revoke(ZONE, usedThenRevoked.id);
      const unusedThenRevoked = await service.create(ZONE, {});
      await service.revoke(ZONE, unusedThenRevoked.id);

      const history = await service.history(ZONE);

      expect(history.working.map((link) => link.id).sort()).toEqual(
        [mine.id, theirs].sort()
      );
      expect(history.ended.map((link) => link.id)).toEqual([
        usedThenRevoked.id,
      ]);
      expect(history.ended[0]).toMatchObject({
        state: 'REVOKED',
        token: null,
        joinedCount: 1,
      });
      expect(history.ended[0]?.people).toEqual([joined('Iker')]);
    });

    it('reads a link past its end as expired, and makes a new current one', async () => {
      const link = await service.create(ZONE, { ttlSeconds: 1800 });
      harness.addPerson(link.id, joined('Pablo'));
      harness.setNow(new Date(T0.getTime() + 1801 * 1000));

      const history = await service.history(ZONE);
      expect(history.ended.map((ended) => ended.state)).toEqual(['EXPIRED']);

      const current = await service.current(ZONE);
      expect(current.id).not.toBe(link.id);
      expect(current.state).toBe('WORKING');
    });
  });
}

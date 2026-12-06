import { ZONE_PATTERNS } from '@portfolio/luna-shopper/contracts';
import type { CurrentUser } from '../auth/jwt.strategy';
import { ZoneController } from './zone.controller';

/**
 * The invite link routes send core exactly the options the body named
 * (backend plan 0287, section 7). An absent option must stay absent, because
 * core reads it as "copy" on a new link and "keep" on a change, while a null
 * is a choice: no end, or no limit.
 */
function build() {
  const send = jest.fn(async () => ({ id: 'l1' }));
  return { controller: new ZoneController({ send } as never), send };
}

const user = { userId: 'u1' } as CurrentUser;

describe('ZoneController invite links', () => {
  it('a POST with no body sends no option', async () => {
    const { controller, send } = build();

    await controller.createInviteLink(user, 'z1', {});

    expect(send).toHaveBeenCalledWith(ZONE_PATTERNS.inviteLinkCreate, {
      userId: 'u1',
      zoneId: 'z1',
    });
  });

  it('a null is sent as null, and an absent option is left out', async () => {
    const { controller, send } = build();

    await controller.updateInviteLink(user, 'z1', 'l1', {
      ttlSeconds: null,
      requiresApproval: false,
    });

    expect(send).toHaveBeenCalledWith(ZONE_PATTERNS.inviteLinkUpdate, {
      userId: 'u1',
      zoneId: 'z1',
      linkId: 'l1',
      ttlSeconds: null,
      requiresApproval: false,
    });
  });

  it('current, revoke and the history name the caller and the group', async () => {
    const { controller, send } = build();

    await controller.currentInviteLink(user, 'z1');
    await controller.revokeInviteLink(user, 'z1', 'l1');
    await controller.inviteLinkHistory(user, 'z1');

    expect(send.mock.calls).toEqual([
      [ZONE_PATTERNS.inviteLinkCurrent, { userId: 'u1', zoneId: 'z1' }],
      [
        ZONE_PATTERNS.inviteLinkRevoke,
        { userId: 'u1', zoneId: 'z1', linkId: 'l1' },
      ],
      [ZONE_PATTERNS.inviteLinkHistory, { userId: 'u1', zoneId: 'z1' }],
    ]);
  });
});

import { TestBed } from '@angular/core/testing';
import type { ResourceRow } from '@portfolio/luna-shopper-admin/models';
import { GatewayError } from '../gateway-error';
import { ResourceMemoryGateways } from '../resource/resource-memory';
import { DirectoryMemory } from './directory-memory';
import { ADMIN_USERS_PATH, ADMIN_ZONES_PATH } from './directory-paths';

const REGISTERED = 'user-registered';
const GUEST = 'user-guest';

/**
 * The roles half of the memory twin (admin plan 0038).
 *
 * It writes the same table the users listing reads, so a grant in this mode
 * shows on the list and the page, and it refuses a guest the way auth does, so
 * the screen that explains that refusal can be driven with no server.
 */
describe('DirectoryMemory, for roles', () => {
  function setUp() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const users = TestBed.inject(ResourceMemoryGateways).for<ResourceRow>({
      path: ADMIN_USERS_PATH,
      idField: 'userId',
      seed: [
        { userId: REGISTERED, kind: 'REGISTERED', roles: [] },
        { userId: GUEST, kind: 'TEMPORARY', roles: [] },
      ],
    });
    // Seed the table before the directory asks for it without one.
    void users.list({});

    return { users, directory: TestBed.inject(DirectoryMemory) };
  }

  it('stores the whole set, each once and in the order the server lists them', async () => {
    const { users, directory } = setUp();

    await directory.setUserRoles(REGISTERED, ['premium', 'admin', 'premium']);

    expect((await users.read(REGISTERED))['roles']).toEqual([
      'admin',
      'premium',
    ]);
  });

  it('takes every role away with an empty set', async () => {
    const { users, directory } = setUp();

    await directory.setUserRoles(REGISTERED, ['admin']);
    await directory.setUserRoles(REGISTERED, []);

    expect((await users.read(REGISTERED))['roles']).toEqual([]);
  });

  it('refuses a guest with the code auth answers', async () => {
    const { users, directory } = setUp();

    const refused = directory.setUserRoles(GUEST, ['admin']);

    await expect(refused).rejects.toBeInstanceOf(GatewayError);
    await expect(refused).rejects.toMatchObject({
      code: 'guest_has_no_roles',
      status: 409,
    });
    expect((await users.read(GUEST))['roles']).toEqual([]);
  });
});

/**
 * The reset grant of the memory twin (backend plan 0210): the refusals of
 * auth, and links in the shape of the real ones on a host that is not one.
 */
describe('DirectoryMemory, for a reset grant', () => {
  const PASSWORD = 'user-password';
  const GOOGLE = 'user-google';

  function setUp() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const users = TestBed.inject(ResourceMemoryGateways).for<ResourceRow>({
      path: ADMIN_USERS_PATH,
      idField: 'userId',
      seed: [
        { userId: PASSWORD, email: 'a@b.test', hasPassword: true },
        { userId: GOOGLE, email: 'g@b.test', hasPassword: false },
        { userId: GUEST, email: null, hasPassword: false },
      ],
    });
    void users.list({});
    return TestBed.inject(DirectoryMemory);
  }

  it('hands out two links of one token for an account with a password', async () => {
    const links = await setUp().createRecoveryLinks(PASSWORD);

    expect(links.signInUrl).toBe(`${links.resetUrl}&mode=sign-in`);
    expect(new URL(links.resetUrl).hostname).toBe('velista.invalid');
  });

  it.each([
    [GUEST, 'recovery_needs_email'],
    [GOOGLE, 'recovery_needs_password'],
  ])('refuses %s with %s, both ways', async (userId, code) => {
    const directory = setUp();

    await expect(directory.sendPasswordReset(userId)).rejects.toMatchObject({
      code,
      status: 409,
    });
    await expect(directory.createRecoveryLinks(userId)).rejects.toMatchObject({
      code,
      status: 409,
    });
  });
});

/**
 * The two counts a zone row carries (admin plan 0045, section 2).
 *
 * The gateway counts them on every read. This table keeps what was written, so
 * an action that moves a membership writes the counts with it. Otherwise a
 * zone would go on saying a request waits after it was approved, and the
 * screen driven in this mode would show a state the server never answers.
 */
describe('DirectoryMemory, for the counts of a zone', () => {
  const ZONE = 'zone-1';

  function setUp() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const zones = TestBed.inject(ResourceMemoryGateways).for<ResourceRow>({
      path: ADMIN_ZONES_PATH,
      seed: [
        {
          id: ZONE,
          memberCount: 1,
          pendingCount: 2,
          members: [
            { membershipId: 'm-owner', role: 'OWNER', status: 'APPROVED' },
            { membershipId: 'm-first', role: 'MEMBER', status: 'PENDING' },
            { membershipId: 'm-second', role: 'MEMBER', status: 'PENDING' },
          ],
        },
      ],
    });
    // Seed the table before the directory asks for it without one.
    void zones.list({});

    return { zones, directory: TestBed.inject(DirectoryMemory) };
  }

  it('moves a request to the members when it is approved', async () => {
    const { zones, directory } = setUp();

    await directory.approveMember(ZONE, 'm-first');

    expect(await zones.read(ZONE)).toMatchObject({
      memberCount: 2,
      pendingCount: 1,
    });
  });

  it('takes a request off the count when it is rejected', async () => {
    const { zones, directory } = setUp();

    await directory.rejectMember(ZONE, 'm-first');

    expect(await zones.read(ZONE)).toMatchObject({
      memberCount: 1,
      pendingCount: 1,
    });
  });

  it('counts a banned member as neither', async () => {
    const { zones, directory } = setUp();

    await directory.approveMember(ZONE, 'm-first');
    await directory.banMember(ZONE, 'm-first');

    expect(await zones.read(ZONE)).toMatchObject({
      memberCount: 1,
      pendingCount: 1,
    });
  });
});

/**
 * The invite links half of the memory twin (admin plan 0076).
 *
 * It splits a zone's links the way the gateway does, so the panel of a zone
 * draws in this mode what it draws against a server, and a revoke ends the
 * link and takes its token away.
 */
describe('DirectoryMemory, for invite links', () => {
  const ZONE = 'zone-links';

  function link(
    id: string,
    state: 'WORKING' | 'EXPIRED' | 'REVOKED' | 'USED_UP',
    createdAt: string,
    used: boolean
  ): ResourceRow {
    return {
      id,
      zoneId: ZONE,
      token: state === 'WORKING' ? `token-${id}` : null,
      ttlSeconds: null,
      expiresAt: null,
      maxUses: null,
      requiresApproval: false,
      useCount: used ? 1 : 0,
      joinedCount: used ? 1 : 0,
      waitingCount: 0,
      state,
      endedAt: state === 'WORKING' ? null : '2026-12-01T10:00:00.000Z',
      createdAt,
      createdByUsername: 'rosa',
      createdByMe: false,
      people: used
        ? [
            {
              username: 'marc',
              outcome: 'JOINED',
              joinedAt: '2026-11-30T10:00:00.000Z',
            },
          ]
        : [],
    };
  }

  function setUp() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const zones = TestBed.inject(ResourceMemoryGateways).for<ResourceRow>({
      path: ADMIN_ZONES_PATH,
      seed: [
        {
          id: ZONE,
          name: 'Links',
          inviteLinks: [
            link('old-working', 'WORKING', '2026-11-01T10:00:00.000Z', false),
            link('new-working', 'WORKING', '2026-12-02T10:00:00.000Z', true),
            link('expired-used', 'EXPIRED', '2026-10-01T10:00:00.000Z', true),
            link(
              'revoked-unused',
              'REVOKED',
              '2026-11-20T10:00:00.000Z',
              false
            ),
          ],
        },
      ],
    });
    // Seed the table before the directory asks for it without one.
    void zones.list({});

    return TestBed.inject(DirectoryMemory);
  }

  it('lists the working links newest first, then the ended ones somebody used', async () => {
    const history = await setUp().zoneInviteLinks(ZONE);

    expect(history.working.map((each) => each.id)).toEqual([
      'new-working',
      'old-working',
    ]);
    expect(history.ended.map((each) => each.id)).toEqual(['expired-used']);
  });

  it('ends a revoked link and takes its token away', async () => {
    const directory = setUp();

    await directory.revokeZoneInviteLink(ZONE, 'new-working');
    const history = await directory.zoneInviteLinks(ZONE);

    expect(history.working.map((each) => each.id)).toEqual(['old-working']);
    expect(history.ended.map((each) => each.id)).toEqual([
      'new-working',
      'expired-used',
    ]);
    expect(history.ended[0]).toMatchObject({ state: 'REVOKED', token: null });
    expect(history.ended[0].endedAt).not.toBeNull();
  });

  it('refuses a link that no longer works with the code the gateway answers', async () => {
    const refused = setUp().revokeZoneInviteLink(ZONE, 'expired-used');

    await expect(refused).rejects.toBeInstanceOf(GatewayError);
    await expect(refused).rejects.toMatchObject({
      code: 'invite_link_not_working',
      status: 409,
    });
  });
});

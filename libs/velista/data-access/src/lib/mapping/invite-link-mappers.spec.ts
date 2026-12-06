import {
  toInviteLink,
  toInviteLinkHistory,
  toInviteLinkPerson,
} from './invite-link-mappers';

const VIEW = {
  id: 'link-1',
  zoneId: 'zone-1',
  token: 'k3Yq8ZtWn2RbV7dHxA4mPs',
  ttlSeconds: 604800,
  expiresAt: '2026-12-13T10:00:00.000Z',
  maxUses: null,
  requiresApproval: false,
  useCount: 2,
  joinedCount: 1,
  waitingCount: 1,
  state: 'WORKING',
  endedAt: null,
  createdAt: '2026-12-06T10:00:00.000Z',
  createdByUsername: 'Marta',
  createdByMe: false,
  people: [
    {
      username: 'Pablo',
      outcome: 'JOINED',
      joinedAt: '2026-12-06T10:05:00.000Z',
    },
    { username: 'Guest 4821', outcome: 'WAITING', joinedAt: null },
  ],
};

describe('toInviteLink', () => {
  it('reads a ZoneInviteLinkView into the app’s own link', () => {
    expect(toInviteLink(VIEW)).toEqual({
      ...VIEW,
      expiresAt: new Date('2026-12-13T10:00:00.000Z'),
      createdAt: new Date('2026-12-06T10:00:00.000Z'),
      people: [
        {
          username: 'Pablo',
          outcome: 'JOINED',
          joinedAt: new Date('2026-12-06T10:05:00.000Z'),
        },
        { username: 'Guest 4821', outcome: 'WAITING', joinedAt: null },
      ],
    });
  });

  it('drops a link whose state this build does not know', () => {
    expect(toInviteLink({ ...VIEW, state: 'PAUSED' })).toBeNull();
    expect(toInviteLink({ ...VIEW, id: undefined })).toBeNull();
    expect(toInviteLink('nope')).toBeNull();
  });

  it('drops a person whose outcome this build does not know', () => {
    expect(
      toInviteLink({
        ...VIEW,
        people: [...VIEW.people, { username: 'X', outcome: 'MOVED' }],
      })?.people.map((person) => person.username)
    ).toEqual(['Pablo', 'Guest 4821']);
    expect(toInviteLinkPerson({ username: 'X', outcome: 'NEW' })).toBeNull();
  });

  it('reads an empty token as none, and a broken count as zero', () => {
    const link = toInviteLink({ ...VIEW, token: '', joinedCount: -3 });

    expect(link?.token).toBeNull();
    expect(link?.joinedCount).toBe(0);
  });
});

describe('toInviteLinkHistory', () => {
  it('keeps each list to what its heading says', () => {
    const ended = { ...VIEW, id: 'link-2', state: 'REVOKED', token: null };
    const history = toInviteLinkHistory({
      working: [VIEW, ended],
      ended: [ended, VIEW],
    });

    expect(history?.working.map((link) => link.id)).toEqual(['link-1']);
    expect(history?.ended.map((link) => link.id)).toEqual(['link-2']);
  });
});

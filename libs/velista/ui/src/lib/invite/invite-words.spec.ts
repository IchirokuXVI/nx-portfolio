import type { InviteLink } from '@portfolio/velista/models';
import {
  differsWords,
  endWords,
  inviteBodyKey,
  joinedWords,
  madeWords,
  personWords,
  stayingNames,
  worksUntilWords,
} from './invite-words';

/** Noon on 6 December, local time, so "today" cannot slip across a zone. */
const NOW = new Date(2026, 11, 6, 12, 0);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute);

function link(overrides: Partial<InviteLink> = {}): InviteLink {
  return {
    id: 'link-1',
    zoneId: 'zone-1',
    token: 'k3Yq8ZtWn2RbV7dHxA4mPs',
    ttlSeconds: 604800,
    expiresAt: at(13, 12),
    maxUses: null,
    requiresApproval: false,
    useCount: 0,
    joinedCount: 0,
    waitingCount: 0,
    state: 'WORKING',
    endedAt: null,
    createdAt: at(6, 11, 40),
    createdByUsername: 'Marta',
    createdByMe: true,
    people: [],
    ...overrides,
  };
}

describe('the words of the invite sheet', () => {
  it('says whether the link joins at once or asks first', () => {
    expect(inviteBodyKey(link())).toBe('invite.link.body');
    expect(inviteBodyKey(link({ requiresApproval: true }))).toBe(
      'invite.link.bodyApproval'
    );
  });

  describe('until when it works', () => {
    it('names the day for a link that ends another day', () => {
      expect(worksUntilWords(link(), 'en', NOW)).toEqual({
        key: 'invite.until.day',
        args: { date: 'Sunday, December 13' },
      });
    });

    it('names the hour, and the people, for a link that ends today (spec 7)', () => {
      const words = worksUntilWords(
        link({ expiresAt: at(6, 19, 10), maxUses: 5 }),
        'en',
        NOW
      );

      expect(words.key).toBe('invite.until.todayFor');
      expect(words.args?.['count']).toBe(5);
      expect(String(words.args?.['time'])).toMatch(/7:10/);
    });

    it('says a link with no end works until it is revoked', () => {
      expect(worksUntilWords(link({ expiresAt: null }), 'en', NOW)).toEqual({
        key: 'invite.until.never',
        args: {},
      });
    });
  });

  describe('what differs from the usual link (spec 3)', () => {
    it('names nothing for the usual link', () => {
      expect(differsWords(link())).toEqual([]);
    });

    it('names only what differs', () => {
      expect(differsWords(link({ maxUses: 5 }))).toEqual([
        { key: 'invite.limit.people', args: { count: 5 } },
      ]);
      expect(
        differsWords(
          link({ ttlSeconds: 1800, maxUses: 5, requiresApproval: true })
        )
      ).toEqual([
        { key: 'invite.ttl.minutes', args: { count: 30 } },
        { key: 'invite.limit.people', args: { count: 5 } },
        { key: 'invite.options.approval' },
      ]);
      expect(differsWords(link({ ttlSeconds: null }))).toEqual([
        { key: 'invite.options.noEnd' },
      ]);
    });
  });

  describe('a row of the history', () => {
    it('reads a link made today with its hour, and one made before with its day (spec 7)', () => {
      const today = madeWords(link(), 'en', NOW);
      expect(today.key).toBe('invite.history.madeToday');
      expect(String(today.args?.['time'])).toMatch(/11:40/);

      expect(madeWords(link({ createdAt: at(4, 9) }), 'en', NOW)).toEqual({
        key: 'invite.history.made',
        args: { date: 'December 4' },
      });
    });

    it('reads a link that ends today with its hour, and another with its day, in green', () => {
      const today = endWords(link({ expiresAt: at(6, 19, 10) }), 'en', NOW);
      expect(today.key).toBe('invite.history.untilTime');
      expect(String(today.args?.['time'])).toMatch(/7:10/);
      expect(today.working).toBe(true);

      expect(endWords(link(), 'en', NOW)).toEqual({
        key: 'invite.history.until',
        // A no-break space: a short date never breaks across two lines.
        args: { date: 'Dec 13' },
        working: true,
      });
      expect(endWords(link({ expiresAt: null }), 'en', NOW)).toEqual({
        key: 'invite.history.noEnd',
        working: true,
      });
    });

    it('says why an ended link ended, muted', () => {
      expect(
        endWords(
          link({ state: 'EXPIRED', endedAt: at(1, 9), token: null }),
          'en',
          NOW
        )
      ).toEqual({
        key: 'invite.history.ended',
        args: { date: 'Dec 1' },
        working: false,
      });
      expect(endWords(link({ state: 'REVOKED' }), 'en', NOW).key).toBe(
        'invite.history.revoked'
      );
      expect(endWords(link({ state: 'USED_UP' }), 'en', NOW).key).toBe(
        'invite.history.usedUp'
      );
    });

    it('counts who joined, who waits, and against a limit', () => {
      expect(joinedWords(link())).toEqual([{ key: 'invite.history.nobody' }]);
      expect(joinedWords(link({ joinedCount: 4 }))).toEqual([
        { key: 'invite.history.joined', args: { count: 4 } },
      ]);
      expect(joinedWords(link({ joinedCount: 1, waitingCount: 1 }))).toEqual([
        { key: 'invite.history.joined', args: { count: 1 } },
        { key: 'invite.history.waiting', args: { count: 1 } },
      ]);
      expect(joinedWords(link({ joinedCount: 1, maxUses: 5 }))).toEqual([
        { key: 'invite.history.joinedOf', args: { count: 1, max: 5 } },
      ]);
    });

    it('draws each outcome of a person', () => {
      const words = (outcome: InviteLink['people'][number]['outcome']) =>
        personWords(
          {
            username: 'Pablo',
            outcome,
            joinedAt: outcome === 'JOINED' ? at(4, 18, 52) : null,
          },
          'en'
        );

      expect(words('JOINED')).toMatchObject({ key: null, tone: 'date' });
      expect(words('JOINED').text).toMatch(/Dec 4.*6:52/);
      expect(words('WAITING')).toEqual({
        key: 'invite.history.waitingApproval',
        text: '',
        tone: 'attention',
      });
      expect(words('REJECTED').key).toBe('invite.history.rejected');
      expect(words('KICKED').key).toBe('invite.history.kicked');
      expect(words('BANNED').key).toBe('invite.history.banned');
      expect(words('LEFT').key).toBe('invite.history.left');
    });
  });

  it('names who stays after a revoke: the people who joined, and nobody else', () => {
    expect(
      stayingNames(
        [
          { username: 'Pablo', outcome: 'JOINED', joinedAt: at(4, 18) },
          { username: 'Guest 4821', outcome: 'WAITING', joinedAt: null },
          { username: 'Marta', outcome: 'JOINED', joinedAt: at(5, 10) },
        ],
        'en'
      )
    ).toEqual({ names: 'Pablo and Marta', count: 2 });
    expect(stayingNames([], 'en')).toEqual({ names: '', count: 0 });
  });
});

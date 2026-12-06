import {
  USUAL_INVITE_OPTIONS,
  type InviteLink,
  type InviteLinkOptions,
  type InviteLinkPerson,
} from '@portfolio/velista/models';

/**
 * The words of the invite sheet, as keys and their arguments (velista `0215`).
 *
 * Pure functions of a link, the reader's locale and the clock, so the rules the plan
 * draws (a link made today reads with its hour, a link that ends today reads with its
 * hour, a limit reads "1 of 5") are tested without a fixture. Every date and time goes
 * through `Intl`, never `DatePipe`: the language is runtime state.
 */

/** A sentence to translate: its key and what fills it. */
export interface InviteWords {
  readonly key: string;
  readonly args?: Readonly<Record<string, string | number>>;
}

/** The first sentence of the link pane: joins at once, or asks first. */
export function inviteBodyKey(link: InviteLinkOptions): string {
  return link.requiresApproval
    ? 'invite.link.bodyApproval'
    : 'invite.link.body';
}

/**
 * The line under "Send the link" and under the code to scan: until when the link works
 * and for how many people. "Works until Sunday 13 December.", "Works until 19:10 today,
 * for 5 people.", or for a link with no end, "Works until you revoke it.".
 */
export function worksUntilWords(
  link: Pick<InviteLink, 'expiresAt' | 'maxUses'>,
  locale: string,
  now: Date = new Date()
): InviteWords {
  const people = link.maxUses;
  const suffix = people === null ? '' : 'For';
  const count: Record<string, number> =
    people === null ? {} : { count: people };

  if (link.expiresAt === null) {
    return { key: `invite.until.never${suffix}`, args: count };
  }
  if (sameDay(link.expiresAt, now)) {
    return {
      key: `invite.until.today${suffix}`,
      args: { ...count, time: timeOf(link.expiresAt, locale) },
    };
  }
  return {
    key: `invite.until.day${suffix}`,
    args: {
      ...count,
      date: dateOf(link.expiresAt, locale, now, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      }),
    },
  };
}

/** One choice of "It stops working after": "30 min", "12 hours", "7 days", "Never". */
export function ttlWords(ttlSeconds: number | null): InviteWords {
  if (ttlSeconds === null) {
    return { key: 'invite.ttl.never' };
  }
  if (ttlSeconds % 86_400 === 0) {
    return { key: 'invite.ttl.days', args: { count: ttlSeconds / 86_400 } };
  }
  if (ttlSeconds % 3_600 === 0) {
    return { key: 'invite.ttl.hours', args: { count: ttlSeconds / 3_600 } };
  }
  return {
    key: 'invite.ttl.minutes',
    args: { count: Math.max(1, Math.round(ttlSeconds / 60)) },
  };
}

/** One choice of "How many people can join with it": "No limit", "5 people". */
export function limitWords(maxUses: number | null): InviteWords {
  return maxUses === null
    ? { key: 'invite.limit.none' }
    : { key: 'invite.limit.people', args: { count: maxUses } };
}

/**
 * What differs from the usual link, for the line under the closed "Link options":
 * "30 min, 5 people, manual approval". Empty for the usual link, which draws no line.
 * Only what differs is named.
 */
export function differsWords(options: InviteLinkOptions): InviteWords[] {
  const words: InviteWords[] = [];
  if (options.ttlSeconds !== USUAL_INVITE_OPTIONS.ttlSeconds) {
    words.push(
      options.ttlSeconds === null
        ? { key: 'invite.options.noEnd' }
        : ttlWords(options.ttlSeconds)
    );
  }
  if (options.maxUses !== USUAL_INVITE_OPTIONS.maxUses) {
    words.push(limitWords(options.maxUses));
  }
  if (options.requiresApproval !== USUAL_INVITE_OPTIONS.requiresApproval) {
    words.push({ key: 'invite.options.approval' });
  }
  return words;
}

/** The first line of a history row: "Made 4 December", or "Made today, 18:40". */
export function madeWords(
  link: Pick<InviteLink, 'createdAt'>,
  locale: string,
  now: Date = new Date()
): InviteWords {
  return sameDay(link.createdAt, now)
    ? {
        key: 'invite.history.madeToday',
        args: { time: timeOf(link.createdAt, locale) },
      }
    : {
        key: 'invite.history.made',
        args: {
          date: dateOf(link.createdAt, locale, now, {
            day: 'numeric',
            month: 'long',
          }),
        },
      };
}

/**
 * The second line of a history row: "Nobody has joined yet", "4 joined",
 * "1 joined, 1 waiting", "1 of 5 joined".
 */
export function joinedWords(
  link: Pick<InviteLink, 'joinedCount' | 'waitingCount' | 'maxUses'>
): InviteWords[] {
  if (link.joinedCount === 0 && link.waitingCount === 0) {
    return [{ key: 'invite.history.nobody' }];
  }

  const words: InviteWords[] = [
    link.maxUses === null
      ? { key: 'invite.history.joined', args: { count: link.joinedCount } }
      : {
          key: 'invite.history.joinedOf',
          args: { count: link.joinedCount, max: link.maxUses },
        },
  ];
  if (link.waitingCount > 0) {
    words.push({
      key: 'invite.history.waiting',
      args: { count: link.waitingCount },
    });
  }
  return words;
}

/**
 * The end of a history row. A working link says until when, in green: "Until 13 Dec",
 * "Until 19:10" for one that ends today, "No end date". An ended one says why, muted.
 */
export function endWords(
  link: Pick<InviteLink, 'state' | 'expiresAt' | 'endedAt'>,
  locale: string,
  now: Date = new Date()
): InviteWords & { readonly working: boolean } {
  switch (link.state) {
    case 'WORKING': {
      if (link.expiresAt === null) {
        return { key: 'invite.history.noEnd', working: true };
      }
      if (sameDay(link.expiresAt, now)) {
        return {
          key: 'invite.history.untilTime',
          args: { time: timeOf(link.expiresAt, locale) },
          working: true,
        };
      }
      return {
        key: 'invite.history.until',
        args: { date: shortDateOf(link.expiresAt, locale) },
        working: true,
      };
    }
    case 'EXPIRED': {
      const at = link.endedAt ?? link.expiresAt;
      return at === null
        ? { key: 'invite.history.endedUndated', working: false }
        : {
            key: 'invite.history.ended',
            args: { date: shortDateOf(at, locale) },
            working: false,
          };
    }
    case 'REVOKED':
      return { key: 'invite.history.revoked', working: false };
    case 'USED_UP':
      return { key: 'invite.history.usedUp', working: false };
  }
}

/** How a person of an open row reads, and the colour it takes. */
export interface PersonWords {
  /** A key, or null when `text` is the whole of it. */
  readonly key: string | null;
  /** The day and time somebody joined, already formatted. */
  readonly text: string;
  readonly tone: 'date' | 'attention' | 'muted';
}

/**
 * One person of an open row: the day and time they joined, "Waiting for approval" in
 * the attention colour, or "Rejected", "Kicked", "Banned", "Left" with no date.
 */
export function personWords(
  person: InviteLinkPerson,
  locale: string
): PersonWords {
  switch (person.outcome) {
    case 'JOINED':
      return person.joinedAt === null
        ? { key: 'invite.history.joinedNoDate', text: '', tone: 'date' }
        : {
            key: null,
            text: format(person.joinedAt, locale, {
              day: 'numeric',
              month: 'short',
              hour: 'numeric',
              minute: '2-digit',
            }),
            tone: 'date',
          };
    case 'WAITING':
      return {
        key: 'invite.history.waitingApproval',
        text: '',
        tone: 'attention',
      };
    case 'REJECTED':
      return { key: 'invite.history.rejected', text: '', tone: 'muted' };
    case 'KICKED':
      return { key: 'invite.history.kicked', text: '', tone: 'muted' };
    case 'BANNED':
      return { key: 'invite.history.banned', text: '', tone: 'muted' };
    case 'LEFT':
      return { key: 'invite.history.left', text: '', tone: 'muted' };
  }
}

/**
 * The names of the people who stay in the group after a revoke, as one phrase:
 * "Pablo", "Pablo and Marta". Empty when nobody joined with the link.
 */
export function stayingNames(
  people: readonly InviteLinkPerson[],
  locale: string
): { readonly names: string; readonly count: number } {
  const names = people
    .filter((person) => person.outcome === 'JOINED')
    .map((person) => person.username)
    .filter((name) => name !== '');
  if (names.length === 0) {
    return { names: '', count: 0 };
  }

  const ListFormat = (Intl as unknown as { ListFormat?: ListFormatConstructor })
    .ListFormat;
  try {
    return {
      names:
        ListFormat === undefined
          ? names.join(', ')
          : new ListFormat(locale, {
              style: 'long',
              type: 'conjunction',
            }).format(names),
      count: names.length,
    };
  } catch {
    return { names: names.join(', '), count: names.length };
  }
}

/** `Intl.ListFormat`, which the TypeScript library of this workspace does not declare. */
type ListFormatConstructor = new (
  locale: string,
  options: { readonly style: 'long'; readonly type: 'conjunction' }
) => { format(items: readonly string[]): string };

/** Whether two moments fall on one calendar day, in the device's own zone. */
export function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * An hour, held on one line: "9:26 AM" broke between its two words at 360 wide with
 * the text larger, because the browser's `Intl` puts a plain space there.
 */
function timeOf(at: Date, locale: string): string {
  return unbroken(format(at, locale, { timeStyle: 'short' }));
}

/** "13 Dec", with no year and no hour, as a history row says it, on one line. */
function shortDateOf(at: Date, locale: string): string {
  return unbroken(format(at, locale, { day: 'numeric', month: 'short' }));
}

/** Every space of one short value made a no-break space. */
function unbroken(text: string): string {
  return text.replace(/ /g, ' ');
}

/** A day, with the year only when it is not this year. */
function dateOf(
  at: Date,
  locale: string,
  now: Date,
  options: Intl.DateTimeFormatOptions
): string {
  return format(
    at,
    locale,
    at.getFullYear() === now.getFullYear()
      ? options
      : { ...options, year: 'numeric' }
  );
}

function format(
  at: Date,
  locale: string,
  options: Intl.DateTimeFormatOptions
): string {
  try {
    return new Intl.DateTimeFormat(locale, options).format(at);
  } catch {
    return at.toISOString();
  }
}

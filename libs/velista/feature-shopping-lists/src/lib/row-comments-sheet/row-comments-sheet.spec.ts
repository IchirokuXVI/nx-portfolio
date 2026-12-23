import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BasketStore,
  COMMENT_SERVICE,
  fakeMemberNames,
  fakeOperatorSettingsStore,
  GatewayError,
  LINE_SERVICE,
  LineStore,
  Mutations,
  NetworkError,
  provideFakeMemberNames,
  provideFakeOperatorSettingsStore,
  provideFakeSessionStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  type CommentServiceI,
} from '@portfolio/velista/data-access';
import type {
  BasketCommentListRef,
  BasketListRef,
  BasketParticipant,
  BasketRow,
  BasketRowEntry,
  Comment,
  Page,
  ParticipantKind,
} from '@portfolio/velista/models';
import {
  AUDIO_CAPTURE,
  ConnectionState,
  provideVelistaTesting,
  SheetNavigation,
  type AudioCaptureI,
  type AudioCaptureSession,
} from '@portfolio/velista/platform';
import { of } from 'rxjs';
import { RowCommentsSheet } from './row-comments-sheet';

/**
 * A basket row's comments (velista `0212`, "Progress evidence").
 *
 * The real `LineStore` over a `RealtimeMemory`, so a `comment.added` reaches a
 * group the way it does in the app: through the line store's upsert. The basket
 * is a double, as the row's other sheets use one.
 */

const BASKET_ID = 'b4b1f0e2-1f5a-4c2e-9a4d-6f0e2b7c1d33';
const ROW_KEY = 'ln-weekly';

function entry(over: Partial<BasketRowEntry> = {}): BasketRowEntry {
  return {
    lineId: 'ln-weekly',
    listId: 'l-weekly',
    content: 'Biscuits',
    itemIds: [],
    favoriteItemId: null,
    canWrite: true,
    tripItemId: null,
    skipped: false,
    closed: false,
    act: null,
    unit: 'UNIT',
    left: 1,
    bought: 0,
    asked: 1,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    commentCount: 2,
    commentListId: null,
    preferredSupermarketId: null,
    canChooseSupermarket: true,
    ...over,
  };
}

const WEEKLY = entry();
const OFFICE = entry({ lineId: 'ln-office', listId: 'l-office' });
const HOUSE = entry({ lineId: 'ln-house', listId: 'l-house' });
const CLUB = entry({
  lineId: 'ln-club',
  listId: null,
  commentListId: 'l-club',
  canWrite: false,
});
const BOARD = entry({
  lineId: 'ln-board',
  listId: null,
  commentListId: 'l-board',
  canWrite: false,
});
const HIDDEN = entry({
  lineId: 'ln-hidden',
  listId: null,
  commentListId: null,
  commentCount: null,
  canWrite: false,
});

function row(entries: readonly BasketRowEntry[]): BasketRow {
  return {
    rowKey: ROW_KEY,
    content: 'Olive oil biscuits',
    productId: null,
    unit: 'UNIT',
    left: 1,
    bought: 0,
    asked: 1,
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    touchedBy: null,
    touchedAt: null,
    usual: null,
    categoryId: null,
    entries,
  };
}

const LISTS: readonly BasketListRef[] = [
  { listId: 'l-weekly', name: 'Weekly shop', zoneId: 'z1', zoneName: 'Home' },
  { listId: 'l-office', name: 'Office', zoneId: 'z2', zoneName: 'Work' },
  { listId: 'l-house', name: 'House', zoneId: 'z1', zoneName: 'Home' },
];

const COMMENT_LISTS: readonly BasketCommentListRef[] = [
  {
    listId: 'l-club',
    name: 'Book club',
    zoneId: 'z3',
    zoneName: 'Club',
    canComment: false,
  },
  {
    listId: 'l-board',
    name: 'Board',
    zoneId: 'z4',
    zoneName: 'Board',
    canComment: true,
  },
];

function comment(id: string, lineId: string, minutesAgo: number): Comment {
  return {
    id,
    lineId,
    authorUserId: 'user-ana',
    body: `said ${id}`,
    recording: null,
    transcription: null,
    createdAt: new Date(Date.UTC(2026, 11, 2, 12, 0) - minutesAgo * 60_000),
  };
}

interface World {
  readonly entries?: readonly BasketRowEntry[];
  readonly meKind?: ParticipantKind;
  /** The basket's state when the sheet opens; ready unless the world says so. */
  readonly state?: 'loading' | 'ready';
  /** Lines whose reads fail once for each time they are named, then answer. */
  readonly failFirst?: readonly string[];
  /** What a voice comment's upload does; it fails unless the world says so. */
  readonly voice?: (lineId: string) => Promise<Comment>;
  /** What happens before a typed comment's answer comes back, such as its socket copy. */
  readonly beforeAnswer?: (sent: Comment) => Promise<void>;
  /** A microphone that records; none unless the world says so. */
  readonly capture?: AudioCaptureI;
  /** The pages of each line, by line id: the first, then each by its cursor. */
  readonly pages?: Readonly<
    Record<string, Readonly<Record<string, Page<Comment>>>>
  >;
}

/** Each line answers two comments and no more, unless the world says otherwise. */
function pageFor(world: World, lineId: string, cursor?: string): Page<Comment> {
  const held = world.pages?.[lineId]?.[cursor ?? 'first'];
  if (held !== undefined) {
    return held;
  }
  return {
    items: [
      comment(`${lineId}-2`, lineId, 1),
      comment(`${lineId}-1`, lineId, 5),
    ],
    nextCursor: null,
  };
}

function storeDouble(world: World) {
  const me: BasketParticipant = {
    id: 'me',
    kind: world.meKind ?? 'OWNER',
    displayName: 'Ana',
    username: null,
    guestNumber: null,
    userId: 'u-me',
    joinedAt: null,
    lastSeenAt: null,
    shareLinkId: null,
  };
  const rows = signal<readonly BasketRow[]>([row(world.entries ?? [WEEKLY])]);
  const rowFor = (key: string): BasketRow | null =>
    rows().find((held) => held.rowKey === key) ??
    rows().find((held) => held.entries.some((one) => one.lineId === key)) ??
    null;
  return {
    rows,
    rowFor,
    lists: signal(new Map(LISTS.map((ref) => [ref.listId, ref]))),
    basket: signal({ commentLists: COMMENT_LISTS }),
    products: signal(new Map()),
    me: signal(me),
    state: signal<string>(world.state ?? 'ready'),
    address: signal({ basketId: BASKET_ID }),
  };
}

async function render(world: World = {}) {
  TestBed.resetTestingModule();
  const store = storeDouble(world);
  const realtime = new RealtimeMemory();
  const reads: { lineId: string; cursor?: string }[] = [];
  const sent: { lineId: string; body: string }[] = [];
  const failing = [...(world.failFirst ?? [])];
  const comments: CommentServiceI = {
    listComments: async (lineId, options) => {
      reads.push({ lineId, cursor: options?.cursor });
      const failure = failing.indexOf(lineId);
      if (failure !== -1) {
        failing.splice(failure, 1);
        throw new NetworkError('c1', 'comments.list');
      }
      return pageFor(world, lineId, options?.cursor);
    },
    addComment: async (lineId, body) => {
      sent.push({ lineId, body });
      const answer = {
        ...comment(`new-${sent.length}`, lineId, 0),
        authorUserId: 'u-me',
        body,
      };
      await world.beforeAnswer?.(answer);
      return answer;
    },
    addVoiceComment: async (lineId) => {
      if (world.voice === undefined) {
        throw new Error('not in these specs');
      }
      return world.voice(lineId);
    },
    commentAudioUrl: async (id) => `blob:${id}`,
  };
  const names = fakeMemberNames({ 'user-ana': 'Ana' });
  const sheetMap = convertToParamMap({ rowKey: ROW_KEY });
  const pageMap = convertToParamMap({ basketId: BASKET_ID });

  await TestBed.configureTestingModule({
    imports: [RowCommentsSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      Mutations,
      LineStore,
      { provide: LINE_SERVICE, useValue: {} },
      { provide: REALTIME_CLIENT, useValue: realtime },
      { provide: COMMENT_SERVICE, useValue: comments },
      provideFakeMemberNames(names),
      provideFakeSessionStore('REGISTERED', { userId: 'u-me' }),
      provideFakeOperatorSettingsStore(fakeOperatorSettingsStore()),
      {
        provide: AUDIO_CAPTURE,
        useValue:
          world.capture ??
          ({
            supported: () => false,
            open: () => Promise.reject(new Error('no microphone')),
          } satisfies AudioCaptureI),
      },
      { provide: BasketStore, useValue: store },
      {
        provide: SheetNavigation,
        useValue: {
          dismiss: jest.fn().mockResolvedValue(undefined),
          leaveTo: jest.fn().mockResolvedValue(undefined),
        },
      },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(sheetMap),
          snapshot: {
            paramMap: sheetMap,
            parent: { paramMap: pageMap, parent: null },
          },
          parent: {
            paramMap: of(pageMap),
            snapshot: { paramMap: pageMap, parent: null },
            parent: null,
          },
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(RowCommentsSheet);
  fixture.detectChanges();
  await settle(fixture);
  return {
    fixture,
    store,
    realtime,
    reads,
    sent,
    names,
    lines: TestBed.inject(LineStore),
    sheets: TestBed.inject(SheetNavigation) as unknown as {
      dismiss: jest.Mock;
      leaveTo: jest.Mock;
    },
  };
}

/** Past the reads, the effects and the focus the sheet moves after a tick. */
async function settle(fixture: ComponentFixture<RowCommentsSheet>) {
  for (let pass = 0; pass < 3; pass++) {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
  }
  fixture.detectChanges();
}

const html = (fixture: ComponentFixture<RowCommentsSheet>) =>
  fixture.nativeElement as HTMLElement;

function headings(fixture: ComponentFixture<RowCommentsSheet>): string[] {
  return Array.from(html(fixture).querySelectorAll('.heading')).map(
    (heading) => heading.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  );
}

function group(
  fixture: ComponentFixture<RowCommentsSheet>,
  name: string
): HTMLElement {
  const found = Array.from(
    html(fixture).querySelectorAll<HTMLElement>('section.group')
  ).find((section) =>
    section.querySelector('.list-name')?.textContent?.includes(name)
  );
  if (found === undefined) {
    throw new Error(`no group for ${name}`);
  }
  return found;
}

function bodiesIn(section: HTMLElement): string[] {
  return Array.from(section.querySelectorAll('.comment .body')).map(
    (body) => body.textContent?.trim() ?? ''
  );
}

function chips(fixture: ComponentFixture<RowCommentsSheet>): HTMLElement[] {
  return Array.from(
    html(fixture).querySelectorAll<HTMLElement>('[role="radio"]')
  );
}

function chip(
  fixture: ComponentFixture<RowCommentsSheet>,
  name: string
): HTMLElement {
  const found = chips(fixture).find((one) => one.textContent?.includes(name));
  if (found === undefined) {
    throw new Error(`no chip for ${name}`);
  }
  return found;
}

function sendButton(
  fixture: ComponentFixture<RowCommentsSheet>
): HTMLButtonElement {
  const button = html(fixture).querySelector<HTMLButtonElement>(
    'lib-comment-composer .send'
  );
  if (button === null) {
    throw new Error('no composer button');
  }
  return button;
}

/** The shell's scrolling body, the one element the sheet measures. */
function scroller(fixture: ComponentFixture<RowCommentsSheet>): HTMLElement {
  const body = html(fixture).querySelector<HTMLElement>('.sheet-body');
  if (body === null) {
    throw new Error('no sheet body');
  }
  return body;
}

/**
 * Give an element a scroll position, which jsdom reports as zero on everything.
 * The metrics are read live, so a spec can grow the content while it reads.
 */
function fakeScroll(
  element: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number }
): void {
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => metrics.scrollTop,
    set: (value: number) => {
      metrics.scrollTop = value;
    },
  });
}

/** A microphone that records and hands back a few bytes on stop. */
function workingCapture(): AudioCaptureI {
  const session: AudioCaptureSession = {
    pause: jest.fn(),
    resume: jest.fn(),
    stop: jest
      .fn()
      .mockResolvedValue(new Blob(['audio'], { type: 'audio/webm' })),
    close: jest.fn(),
  };
  return { supported: () => true, open: () => Promise.resolve(session) };
}

function field(
  fixture: ComponentFixture<RowCommentsSheet>
): HTMLTextAreaElement | null {
  return html(fixture).querySelector<HTMLTextAreaElement>(
    'lib-comment-composer textarea'
  );
}

function composerHint(
  fixture: ComponentFixture<RowCommentsSheet>
): string | undefined {
  return html(fixture)
    .querySelector('lib-comment-composer .hint')
    ?.textContent?.trim();
}

/** How many times a sentence is drawn anywhere in the sheet, error lines included. */
function timesSaid(
  fixture: ComponentFixture<RowCommentsSheet>,
  key: string
): number {
  return (html(fixture).textContent ?? '').split(key).length - 1;
}

/** The composer's "Send again", for a recording it kept. */
function sendAgain(
  fixture: ComponentFixture<RowCommentsSheet>
): HTMLButtonElement | null {
  return html(fixture).querySelector<HTMLButtonElement>(
    'lib-comment-composer .retry'
  );
}

function type(fixture: ComponentFixture<RowCommentsSheet>, text: string) {
  const field = html(fixture).querySelector<HTMLTextAreaElement>(
    'lib-comment-composer textarea'
  );
  if (field === null) {
    throw new Error('no field');
  }
  field.value = text;
  field.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

describe('RowCommentsSheet', () => {
  it('draws one group and the list chosen, for a row of one served list', async () => {
    const { fixture, reads } = await render();

    expect(headings(fixture)).toEqual(['Weekly shop · 2']);
    expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
      'said ln-weekly-1',
      'said ln-weekly-2',
    ]);
    expect(reads).toEqual([{ lineId: 'ln-weekly', cursor: undefined }]);
    // Chosen already, and drawn as words rather than a control.
    expect(html(fixture).querySelector('[role="radiogroup"]')).toBeNull();
    expect(
      html(fixture).querySelector('.comment-on .chosen-list')?.textContent
    ).toContain('Weekly shop');
    expect(sendButton(fixture).hasAttribute('aria-disabled')).toBe(false);
  });

  it('draws two groups with nothing chosen, focus on the choice, and Send off with its hint', async () => {
    const { fixture, sent, reads } = await render({
      entries: [WEEKLY, OFFICE],
    });

    expect(headings(fixture)).toEqual(['Weekly shop · 2', 'Office · 2']);
    expect(reads.map((read) => read.lineId).sort()).toEqual([
      'ln-office',
      'ln-weekly',
    ]);
    const radiogroup = html(fixture).querySelector('[role="radiogroup"]');
    expect(radiogroup).not.toBeNull();
    expect(
      chips(fixture).map((one) => one.getAttribute('aria-checked'))
    ).toEqual(['false', 'false']);
    expect(radiogroup?.contains(document.activeElement)).toBe(true);

    const button = sendButton(fixture);
    const hint = html(fixture).querySelector<HTMLElement>(
      'lib-comment-composer .hint'
    );
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(hint?.textContent).toContain('basket.rowComments.chooseFirst');
    expect(button.getAttribute('aria-describedby')).toBe(hint?.id);

    type(fixture, 'Two packs');
    button.click();
    await settle(fixture);
    expect(sent).toEqual([]);

    chip(fixture, 'Office').click();
    fixture.detectChanges();

    expect(chip(fixture, 'Office').getAttribute('aria-checked')).toBe('true');
    expect(sendButton(fixture).hasAttribute('aria-disabled')).toBe(false);
    expect(
      html(fixture).querySelector('lib-comment-composer .hint')
    ).toBeNull();
  });

  it('keeps text typed before a choice and sends it to the chosen line', async () => {
    const { fixture, sent } = await render({ entries: [WEEKLY, OFFICE] });

    type(fixture, 'I can bring them on Friday');
    sendButton(fixture).click();
    await settle(fixture);
    expect(
      html(fixture).querySelector<HTMLTextAreaElement>(
        'lib-comment-composer textarea'
      )?.value
    ).toBe('I can bring them on Friday');

    chip(fixture, 'Office').click();
    fixture.detectChanges();
    sendButton(fixture).click();
    await settle(fixture);

    expect(sent).toEqual([
      { lineId: 'ln-office', body: 'I can bring them on Friday' },
    ]);
    // In its own group, at the bottom, where the newest thing said goes.
    expect(bodiesIn(group(fixture, 'Office')).at(-1)).toBe(
      'I can bring them on Friday'
    );
    expect(bodiesIn(group(fixture, 'Weekly shop'))).not.toContain(
      'I can bring them on Friday'
    );
  });

  it('gives a list the reader only reads a group and no chip, and a chip with canComment', async () => {
    const { fixture } = await render({ entries: [WEEKLY, CLUB, BOARD] });

    expect(headings(fixture)).toEqual([
      'Weekly shop · 2',
      'Book club · 2',
      'Board · 2',
    ]);
    expect(chips(fixture).map((one) => one.textContent?.trim())).toEqual([
      'Weekly shop',
      'Board',
    ]);
  });

  it('shows the read only note for a row of lists the reader only reads', async () => {
    const { fixture } = await render({ entries: [CLUB] });

    expect(headings(fixture)).toEqual(['Book club · 2']);
    expect(html(fixture).querySelector('lib-comment-composer')).toBeNull();
    expect(html(fixture).querySelector('.read-only')?.textContent).toContain(
      'list.comments.readOnly'
    );
  });

  it('gives an entry with neither id no group and no request, and says so quietly', async () => {
    const { fixture, reads } = await render({ entries: [WEEKLY, HIDDEN] });

    expect(headings(fixture)).toEqual(['Weekly shop · 2']);
    expect(reads.map((read) => read.lineId)).toEqual(['ln-weekly']);
    expect(html(fixture).querySelector('.others')?.textContent).toContain(
      'basket.rowComments.others'
    );
  });

  it('reads that line\'s next page only for "Earlier comments", above, and leaves the counts', async () => {
    const { fixture, reads, lines } = await render({
      entries: [{ ...WEEKLY, commentCount: 6 }, OFFICE],
      pages: {
        'ln-weekly': {
          first: {
            items: [
              comment('w-4', 'ln-weekly', 1),
              comment('w-3', 'ln-weekly', 2),
            ],
            nextCursor: 'p2',
          },
          p2: {
            items: [
              comment('w-2', 'ln-weekly', 3),
              comment('w-1', 'ln-weekly', 4),
            ],
            nextCursor: null,
          },
        },
      },
    });
    const weekly = group(fixture, 'Weekly shop');
    expect(weekly.querySelector('.earlier')).not.toBeNull();
    expect(group(fixture, 'Office').querySelector('.earlier')).toBeNull();
    expect(bodiesIn(weekly)).toEqual(['said w-3', 'said w-4']);
    expect(headings(fixture)[0]).toBe('Weekly shop · 6');

    weekly.querySelector<HTMLButtonElement>('.earlier')?.click();
    await settle(fixture);

    expect(reads.slice(2)).toEqual([{ lineId: 'ln-weekly', cursor: 'p2' }]);
    expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
      'said w-1',
      'said w-2',
      'said w-3',
      'said w-4',
    ]);
    expect(group(fixture, 'Weekly shop').querySelector('.earlier')).toBeNull();
    // The group's number is the one it drew before; the line store keeps the first page.
    expect(headings(fixture)[0]).toBe('Weekly shop · 6');
    expect(lines.commentsOf('ln-weekly')?.length).toBe(2);
  });

  it('puts a comment.added for a row line in its group, holds the zones while open, and rereads on a reconnect', async () => {
    const { fixture, realtime, reads } = await render({
      entries: [WEEKLY, OFFICE, CLUB],
    });

    expect([...realtime.rooms].sort()).toEqual([
      'zone:z1',
      'zone:z2',
      'zone:z3',
    ]);

    realtime.emit('comment.added', {
      id: 'live-1',
      lineId: 'ln-office',
      authorUserId: 'user-ana',
      body: 'Any brand is fine.',
      createdAt: new Date(Date.UTC(2026, 11, 2, 12, 5)).toISOString(),
    });
    await settle(fixture);

    expect(bodiesIn(group(fixture, 'Office')).at(-1)).toBe(
      'Any brand is fine.'
    );
    expect(headings(fixture)[1]).toBe('Office · 3');

    const before = reads.length;
    realtime.setReconnects(1);
    await settle(fixture);
    expect(
      reads
        .slice(before)
        .map((read) => read.lineId)
        .sort()
    ).toEqual(['ln-club', 'ln-office', 'ln-weekly']);

    fixture.destroy();
    expect([...realtime.rooms]).toEqual([]);
  });

  it('draws the inline message for a line that left the row, and clears its choice', async () => {
    const { fixture, store } = await render({
      entries: [WEEKLY, OFFICE, HOUSE],
    });

    chip(fixture, 'Office').click();
    fixture.detectChanges();
    expect(sendButton(fixture).hasAttribute('aria-disabled')).toBe(false);

    store.rows.set([row([WEEKLY, HOUSE])]);
    await settle(fixture);

    const office = group(fixture, 'Office');
    expect(office.querySelector('.gone')?.textContent).toContain(
      'basket.rowComments.gone'
    );
    expect(office.querySelector('.comment')).toBeNull();
    expect(chips(fixture).map((one) => one.textContent?.trim())).toEqual([
      'Weekly shop',
      'House',
    ]);
    expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
  });

  describe('a comment goes only to the list the person chose', () => {
    const hint = (fixture: ComponentFixture<RowCommentsSheet>) =>
      html(fixture).querySelector('lib-comment-composer .hint');

    it('chooses nothing in its place when the chosen list goes and one is left', async () => {
      const { fixture, store, sent } = await render({
        entries: [WEEKLY, OFFICE],
      });
      chip(fixture, 'Office').click();
      fixture.detectChanges();
      type(fixture, 'Bring the green ones');

      store.rows.set([row([WEEKLY])]);
      await settle(fixture);

      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([]);
      expect(field(fixture)?.value).toBe('Bring the green ones');

      expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(hint(fixture)?.textContent).toContain(
        'basket.rowComments.chooseFirst'
      );
      // The one list left is a chip to press, never words that say it is chosen.
      expect(html(fixture).querySelector('.chosen-list')).toBeNull();
      expect(
        chips(fixture).map((one) => [
          one.textContent?.trim(),
          one.getAttribute('aria-checked'),
          one.getAttribute('tabindex'),
        ])
      ).toEqual([['Weekly shop', 'false', '0']]);

      chip(fixture, 'Weekly shop').click();
      fixture.detectChanges();
      expect(sendButton(fixture).hasAttribute('aria-disabled')).toBe(false);
      // The chip stays a chip once pressed, so the focus on it stays too.
      expect(chip(fixture, 'Weekly shop').getAttribute('aria-checked')).toBe(
        'true'
      );
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([
        { lineId: 'ln-weekly', body: 'Bring the green ones' },
      ]);
    });

    it('chooses nothing when two lists drop to one before any choice', async () => {
      const { fixture, store, sent } = await render({
        entries: [WEEKLY, OFFICE],
      });
      type(fixture, 'Any brand');

      store.rows.set([row([WEEKLY])]);
      await settle(fixture);

      expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(chip(fixture, 'Weekly shop').getAttribute('aria-checked')).toBe(
        'false'
      );
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([]);
    });

    it('chooses nothing when the one list it chose by itself goes and another comes', async () => {
      const { fixture, store, sent } = await render();
      type(fixture, 'Two packs');

      store.rows.set([row([OFFICE])]);
      await settle(fixture);

      expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(chip(fixture, 'Office').getAttribute('aria-checked')).toBe(
        'false'
      );
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([]);
    });

    it('keeps the choice when another list goes', async () => {
      const { fixture, store, sent } = await render({
        entries: [WEEKLY, OFFICE],
      });
      chip(fixture, 'Office').click();
      fixture.detectChanges();
      type(fixture, 'Any brand');

      store.rows.set([row([OFFICE])]);
      await settle(fixture);

      expect(chip(fixture, 'Office').getAttribute('aria-checked')).toBe('true');
      expect(sendButton(fixture).hasAttribute('aria-disabled')).toBe(false);
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([{ lineId: 'ln-office', body: 'Any brand' }]);
    });

    it('moves focus from a chip that went to the chip that takes the tab', async () => {
      const { fixture, store } = await render({
        entries: [WEEKLY, OFFICE, HOUSE],
      });
      chip(fixture, 'Office').focus();
      chip(fixture, 'Office').click();
      fixture.detectChanges();
      expect(document.activeElement).toBe(chip(fixture, 'Office'));

      store.rows.set([row([WEEKLY, HOUSE])]);
      await settle(fixture);

      expect(document.activeElement).toBe(chip(fixture, 'Weekly shop'));
      expect(
        chips(fixture).filter((one) => one.getAttribute('tabindex') === '0')
      ).toHaveLength(1);

      chip(fixture, 'House').focus();
      chip(fixture, 'House').click();
      fixture.detectChanges();
      store.rows.set([row([WEEKLY])]);
      await settle(fixture);

      expect(document.activeElement).toBe(chip(fixture, 'Weekly shop'));
    });

    it('moves focus to the panel when the last chip goes', async () => {
      const { fixture, store } = await render({
        entries: [WEEKLY, OFFICE, CLUB],
      });
      chip(fixture, 'Office').focus();
      chip(fixture, 'Office').click();
      fixture.detectChanges();

      // The row holds only a list the reader reads: no chip, and the composer
      // stays, blocked, with the read only sentence as its hint.
      store.rows.set([row([CLUB])]);
      await settle(fixture);

      expect(chips(fixture)).toEqual([]);
      expect(document.activeElement).toBe(
        html(fixture).querySelector('[role="dialog"]')
      );
      expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(composerHint(fixture)).toContain('list.comments.readOnly');
    });

    it('leaves focus on nothing when a chip goes that never held it', async () => {
      const { fixture, store } = await render({
        entries: [WEEKLY, OFFICE, HOUSE],
      });
      chip(fixture, 'Office').click();
      fixture.detectChanges();
      // A tap on a comment's words on a phone: focus is on nothing.
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);

      store.rows.set([row([WEEKLY, HOUSE])]);
      await settle(fixture);

      expect(document.activeElement).toBe(document.body);
    });

    it('keeps a chosen list it chose by itself when a second list joins, as a checked chip', async () => {
      const { fixture, store, sent } = await render();

      store.rows.set([row([WEEKLY, OFFICE])]);
      await settle(fixture);

      expect(html(fixture).querySelector('.chosen-list')).toBeNull();
      expect(
        chips(fixture).map((one) => [
          one.textContent?.trim(),
          one.getAttribute('aria-checked'),
          one.getAttribute('tabindex'),
        ])
      ).toEqual([
        ['Weekly shop', 'true', '0'],
        ['Office', 'false', '-1'],
      ]);
      expect(sendButton(fixture).hasAttribute('aria-disabled')).toBe(false);
      type(fixture, 'Two packs');
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([{ lineId: 'ln-weekly', body: 'Two packs' }]);
    });

    it('says "Choose a list first" for a recording with nothing chosen, and sends nothing', async () => {
      const voiced: string[] = [];
      const { fixture } = await render({
        entries: [WEEKLY, OFFICE],
        voice: async (lineId) => {
          voiced.push(lineId);
          return comment('v-new', lineId, 0);
        },
      });

      await fixture.componentInstance.sendVoice({
        blob: new Blob(['audio'], { type: 'audio/webm' }),
        mimeType: 'audio/webm',
        durationSeconds: 3,
      });
      await settle(fixture);

      expect(voiced).toEqual([]);
      // Said once, by the hint, and never again in an error line.
      expect(composerHint(fixture)).toContain('basket.rowComments.chooseFirst');
      expect(timesSaid(fixture, 'basket.rowComments.chooseFirst')).toBe(1);
      expect(html(fixture).querySelector('lib-comment-composer .error')).toBe(
        null
      );
    });

    it('keeps a recording when the chosen list goes during it, and sends it after a chip press', async () => {
      const voiced: string[] = [];
      const { fixture, store } = await render({
        entries: [WEEKLY, OFFICE],
        capture: workingCapture(),
        voice: async (lineId) => {
          voiced.push(lineId);
          return {
            ...comment('v-new', lineId, 0),
            authorUserId: 'u-me',
            body: 'Bring two',
          };
        },
      });
      chip(fixture, 'Office').click();
      fixture.detectChanges();
      sendButton(fixture).click();
      await settle(fixture);
      expect(
        html(fixture).querySelector('lib-comment-composer .stop')
      ).not.toBe(null);

      store.rows.set([row([WEEKLY])]);
      await settle(fixture);

      const stop = html(fixture).querySelector<HTMLButtonElement>(
        'lib-comment-composer .stop'
      );
      expect(stop).not.toBeNull();
      stop?.click();
      await settle(fixture);

      expect(voiced).toEqual([]);
      // The reason is said once, and the kept recording shows with its retry.
      expect(timesSaid(fixture, 'basket.rowComments.chooseFirst')).toBe(1);
      expect(html(fixture).querySelector('lib-comment-composer .error')).toBe(
        null
      );
      expect(sendAgain(fixture)).not.toBeNull();

      chip(fixture, 'Weekly shop').click();
      await settle(fixture);
      // A list is chosen: nothing says to choose one, and the retry is still there.
      expect(timesSaid(fixture, 'basket.rowComments.chooseFirst')).toBe(0);
      expect(sendAgain(fixture)?.textContent).toContain(
        'list.comments.sendAgain'
      );
      sendAgain(fixture)?.click();
      await settle(fixture);

      expect(voiced).toEqual(['ln-weekly']);
      expect(bodiesIn(group(fixture, 'Weekly shop')).at(-1)).toBe('Bring two');
    });

    describe('a refused voice comment is not stranded (plan 0228)', () => {
      const refused = new GatewayError({
        code: 'forbidden',
        status: 403,
        correlationId: 'c-228',
        serverMessage: 'No puedes comentar aquí.',
      });

      /** Two lists, Office chosen and refusing, with a recording made for it. */
      async function recordedFor(answer: () => Promise<void>) {
        const voiced: string[] = [];
        const { fixture } = await render({
          entries: [WEEKLY, OFFICE],
          capture: workingCapture(),
          voice: async (lineId) => {
            voiced.push(lineId);
            if (lineId === 'ln-office') {
              await answer();
              throw refused;
            }
            return comment('v-new', lineId, 0);
          },
        });
        chip(fixture, 'Office').click();
        fixture.detectChanges();
        sendButton(fixture).click();
        await settle(fixture);
        html(fixture)
          .querySelector<HTMLButtonElement>('lib-comment-composer .stop')
          ?.click();
        await settle(fixture);
        return { fixture, voiced };
      }

      it('offers the recording to the next list chosen', async () => {
        const { fixture, voiced } = await recordedFor(async () => undefined);
        expect(voiced).toEqual(['ln-office']);
        expect(
          html(fixture).querySelector('lib-comment-composer .error')
        ).not.toBeNull();
        expect(sendAgain(fixture)).toBeNull();

        chip(fixture, 'Weekly shop').click();
        await settle(fixture);

        expect(
          html(fixture).querySelector('lib-comment-composer .error')
        ).toBeNull();
        sendAgain(fixture)?.click();
        await settle(fixture);
        expect(voiced).toEqual(['ln-office', 'ln-weekly']);
      });

      it('keeps it sendable when the list was changed before the refusal came', async () => {
        let answered: () => void = () => undefined;
        const { fixture, voiced } = await recordedFor(
          () => new Promise((resolve) => (answered = resolve))
        );
        chip(fixture, 'Weekly shop').click();
        await settle(fixture);
        answered();
        await settle(fixture);

        // Why the first list refused is still said, by the sheet.
        expect(html(fixture).querySelector('.error')?.textContent).toBeTruthy();
        sendAgain(fixture)?.click();
        await settle(fixture);
        expect(voiced).toEqual(['ln-office', 'ln-weekly']);
      });
    });
  });

  describe('keeps the composer and its draft while the sheet lives', () => {
    it('keeps the words when the only list to comment on goes and comes back', async () => {
      const { fixture, store, sent } = await render({
        entries: [WEEKLY, CLUB],
      });
      type(fixture, 'Bring the green ones');

      store.rows.set([row([CLUB])]);
      await settle(fixture);

      expect(field(fixture)?.value).toBe('Bring the green ones');
      expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(composerHint(fixture)).toContain('list.comments.readOnly');
      sendButton(fixture).click();
      await settle(fixture);
      await fixture.componentInstance.send('Bring the green ones');
      expect(sent).toEqual([]);

      store.rows.set([row([WEEKLY, CLUB])]);
      await settle(fixture);

      expect(field(fixture)?.value).toBe('Bring the green ones');
      // It went, so it is never chosen by itself again.
      expect(chip(fixture, 'Weekly shop').getAttribute('aria-checked')).toBe(
        'false'
      );
      chip(fixture, 'Weekly shop').click();
      fixture.detectChanges();
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([
        { lineId: 'ln-weekly', body: 'Bring the green ones' },
      ]);
    });

    it('keeps the words when the reader loses the right to comment and regains it', async () => {
      const { fixture, store, sent } = await render({
        entries: [WEEKLY, CLUB],
      });
      type(fixture, 'Any brand');

      store.rows.set([row([{ ...WEEKLY, canWrite: false }, CLUB])]);
      await settle(fixture);

      expect(field(fixture)?.value).toBe('Any brand');
      expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
      expect(html(fixture).querySelector('.read-only')).toBeNull();
      expect(composerHint(fixture)).toContain('list.comments.readOnly');

      store.rows.set([row([WEEKLY, CLUB])]);
      await settle(fixture);

      expect(field(fixture)?.value).toBe('Any brand');
      // The list came back unchosen, so its chip is unchecked and the hint says why.
      expect(chip(fixture, 'Weekly shop').getAttribute('aria-checked')).toBe(
        'false'
      );
      expect(composerHint(fixture)).toContain('basket.rowComments.chooseFirst');
      sendButton(fixture).click();
      await settle(fixture);
      expect(sent).toEqual([]);
    });

    it('keeps the stop control of a recording when the only list to comment on goes', async () => {
      const voiced: string[] = [];
      const { fixture, store } = await render({
        entries: [WEEKLY, CLUB],
        capture: workingCapture(),
        voice: async (lineId) => {
          voiced.push(lineId);
          return comment('v-new', lineId, 0);
        },
      });
      sendButton(fixture).click();
      await settle(fixture);

      store.rows.set([row([CLUB])]);
      await settle(fixture);

      const stop = html(fixture).querySelector<HTMLButtonElement>(
        'lib-comment-composer .stop'
      );
      expect(stop).not.toBeNull();
      stop?.click();
      await settle(fixture);

      expect(voiced).toEqual([]);
      expect(timesSaid(fixture, 'list.comments.readOnly')).toBe(1);
      expect(html(fixture).querySelector('lib-comment-composer .error')).toBe(
        null
      );
      expect(sendAgain(fixture)).not.toBeNull();
    });
  });

  describe('opens at the newest comments, as CommentsSheet does', () => {
    const EARLIER_PAGES = {
      'ln-weekly': {
        first: {
          items: [
            comment('w-4', 'ln-weekly', 1),
            comment('w-3', 'ln-weekly', 2),
          ],
          nextCursor: 'p2',
        },
        p2: {
          items: [
            comment('w-2', 'ln-weekly', 3),
            comment('w-1', 'ln-weekly', 4),
          ],
          nextCursor: null,
        },
      },
    };

    it('puts the scroll at the end when the comments arrive', async () => {
      const { fixture, store } = await render({
        state: 'loading',
        entries: [WEEKLY, OFFICE],
      });
      const body = scroller(fixture);
      fakeScroll(body, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 });

      store.state.set('ready');
      await settle(fixture);

      expect(body.scrollTop).toBe(1000);
      // Each group still reads oldest to newest.
      expect(bodiesIn(group(fixture, 'Office'))).toEqual([
        'said ln-office-1',
        'said ln-office-2',
      ]);
    });

    it('stays at the newest comment when a comment lands there', async () => {
      const { fixture, realtime } = await render({ entries: [WEEKLY, OFFICE] });
      const body = scroller(fixture);
      fakeScroll(body, {
        scrollHeight: 1000,
        clientHeight: 200,
        scrollTop: 800,
      });
      body.dispatchEvent(new Event('scroll'));

      realtime.emit('comment.added', {
        id: 'live-1',
        lineId: 'ln-office',
        authorUserId: 'user-ana',
        body: 'Any brand is fine.',
        createdAt: new Date(Date.UTC(2026, 11, 2, 12, 5)).toISOString(),
      });
      await settle(fixture);

      expect(body.scrollTop).toBe(1000);
    });

    it('leaves a person who scrolled up where they were when a comment lands', async () => {
      const { fixture, realtime } = await render({ entries: [WEEKLY, OFFICE] });
      const body = scroller(fixture);
      fakeScroll(body, {
        scrollHeight: 1000,
        clientHeight: 200,
        scrollTop: 100,
      });
      body.dispatchEvent(new Event('scroll'));

      realtime.emit('comment.added', {
        id: 'live-1',
        lineId: 'ln-office',
        authorUserId: 'user-ana',
        body: 'Any brand is fine.',
        createdAt: new Date(Date.UTC(2026, 11, 2, 12, 5)).toISOString(),
      });
      await settle(fixture);

      expect(body.scrollTop).toBe(100);
    });

    it('leaves a person who scrolled up where they were when only a count changes', async () => {
      const { fixture, store } = await render({ entries: [WEEKLY, OFFICE] });
      const body = scroller(fixture);
      fakeScroll(body, {
        scrollHeight: 1000,
        clientHeight: 200,
        scrollTop: 100,
      });
      body.dispatchEvent(new Event('scroll'));

      store.rows.set([row([{ ...WEEKLY, commentCount: 5 }, OFFICE])]);
      await settle(fixture);

      expect(headings(fixture)[0]).toBe('Weekly shop · 5');
      expect(body.scrollTop).toBe(100);
    });

    describe('after a send', () => {
      /** Where `scrollIntoView` puts the view, by comment id; unnamed ones stay. */
      let intoView: Record<string, number> = {};
      let metrics: {
        scrollHeight: number;
        clientHeight: number;
        scrollTop: number;
      };

      beforeEach(() => {
        intoView = {};
        // jsdom has no `scrollIntoView`. A browser fires its scroll event a frame
        // later, so this one fires none, as the sheet must not wait for it.
        Element.prototype.scrollIntoView = function (this: Element) {
          const id = this.getAttribute('data-comment-id');
          if (id !== null && id in intoView) {
            metrics.scrollTop = intoView[id];
          }
        };
      });

      afterEach(() => {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      });

      async function atNewestOf(world: World) {
        const rendered = await render(world);
        const body = scroller(rendered.fixture);
        metrics = { scrollHeight: 1000, clientHeight: 200, scrollTop: 800 };
        fakeScroll(body, metrics);
        body.dispatchEvent(new Event('scroll'));
        return { ...rendered, body };
      }

      function said(lineId: string, id: string, minute: number) {
        return {
          id,
          lineId,
          authorUserId: 'user-ana',
          body: `said ${id}`,
          createdAt: new Date(Date.UTC(2026, 11, 2, 12, minute)).toISOString(),
        };
      }

      /** A world whose typed sends come back on the socket before their answer. */
      function echoedFirst(world: World) {
        const echo: { emit: (sent: Comment) => Promise<void> } = {
          emit: async () => undefined,
        };
        return {
          world: {
            ...world,
            beforeAnswer: (sent: Comment) => echo.emit(sent),
          },
          echo,
        };
      }

      it('keeps following the newest comments after a send to the last group', async () => {
        const { fixture, realtime, body } = await atNewestOf({
          entries: [WEEKLY, OFFICE],
        });
        // The person went up, then came back to the end, and the browser has not
        // yet fired the scroll event that says so.
        metrics.scrollTop = 100;
        body.dispatchEvent(new Event('scroll'));
        metrics.scrollTop = 800;
        chip(fixture, 'Office').click();
        fixture.detectChanges();
        type(fixture, 'Any brand');
        metrics.scrollHeight = 1060;
        intoView = { 'new-1': 860 };
        sendButton(fixture).click();
        await settle(fixture);
        expect(body.scrollTop).toBe(860);

        metrics.scrollHeight = 1120;
        realtime.emit('comment.added', said('ln-office', 'live-1', 5));
        await settle(fixture);

        expect(body.scrollTop).toBe(1120);
      });

      it('keeps following when the sent comment in an upper group is shown with the end still in view', async () => {
        const { world, echo } = echoedFirst({ entries: [WEEKLY, OFFICE] });
        const { fixture, realtime, body } = await atNewestOf(world);
        // Back at the end before the browser said so, as in the spec above.
        metrics.scrollTop = 100;
        body.dispatchEvent(new Event('scroll'));
        metrics.scrollTop = 800;
        // The socket copy lands before the answer, so the answer changes no group.
        echo.emit = async (sent) => {
          realtime.emit('comment.added', {
            ...said('ln-weekly', sent.id, 0),
            authorUserId: 'u-me',
            body: sent.body,
          });
          await settle(fixture);
        };
        chip(fixture, 'Weekly shop').click();
        fixture.detectChanges();
        type(fixture, 'Any brand');
        // Showing it moves the view by less than the slack: the end is in view.
        intoView = { 'new-1': 780 };
        sendButton(fixture).click();
        await settle(fixture);
        expect(body.scrollTop).toBe(780);

        metrics.scrollHeight = 1100;
        realtime.emit('comment.added', said('ln-office', 'live-1', 5));
        await settle(fixture);

        expect(body.scrollTop).toBe(1100);
      });

      it('shows the sent comment when its socket copy arrives before the answer', async () => {
        const { world, echo } = echoedFirst({ entries: [WEEKLY, OFFICE] });
        const { fixture, realtime, body } = await atNewestOf(world);
        echo.emit = async (sent) => {
          realtime.emit('comment.added', {
            ...said('ln-weekly', sent.id, 0),
            authorUserId: 'u-me',
            body: sent.body,
          });
          await settle(fixture);
        };
        chip(fixture, 'Weekly shop').click();
        fixture.detectChanges();
        type(fixture, 'Any brand');
        intoView = { 'new-1': 300 };
        sendButton(fixture).click();
        await settle(fixture);

        expect(body.scrollTop).toBe(300);
        expect(bodiesIn(group(fixture, 'Weekly shop')).at(-1)).toBe(
          'Any brand'
        );

        realtime.emit('comment.added', said('ln-office', 'live-1', 5));
        await settle(fixture);
        expect(body.scrollTop).toBe(300);
      });

      it('shows the sent comment once a group whose first read failed reads it', async () => {
        const { fixture, body, reads } = await atNewestOf({
          entries: [WEEKLY, OFFICE],
          failFirst: ['ln-weekly'],
          pages: {
            'ln-weekly': {
              first: {
                items: [
                  {
                    ...comment('new-1', 'ln-weekly', 0),
                    authorUserId: 'u-me',
                    body: 'Any brand',
                  },
                  comment('ln-weekly-1', 'ln-weekly', 5),
                ],
                nextCursor: null,
              },
            },
          },
        });
        expect(group(fixture, 'Weekly shop').querySelector('.error')).not.toBe(
          null
        );
        chip(fixture, 'Weekly shop').click();
        fixture.detectChanges();
        type(fixture, 'Any brand');
        intoView = { 'new-1': 300 };
        sendButton(fixture).click();
        await settle(fixture);

        expect(
          reads.filter((read) => read.lineId === 'ln-weekly')
        ).toHaveLength(2);
        expect(bodiesIn(group(fixture, 'Weekly shop')).at(-1)).toBe(
          'Any brand'
        );
        expect(body.scrollTop).toBe(300);
      });

      it('shows the sent comment after Try again when the reread after the send failed too', async () => {
        const { fixture, body, reads } = await atNewestOf({
          entries: [WEEKLY, OFFICE],
          failFirst: ['ln-weekly', 'ln-weekly'],
          pages: {
            'ln-weekly': {
              first: {
                items: [
                  {
                    ...comment('new-1', 'ln-weekly', 0),
                    authorUserId: 'u-me',
                    body: 'Any brand',
                  },
                  comment('ln-weekly-1', 'ln-weekly', 5),
                ],
                nextCursor: null,
              },
            },
          },
        });
        chip(fixture, 'Weekly shop').click();
        fixture.detectChanges();
        type(fixture, 'Any brand');
        intoView = { 'new-1': 300 };
        sendButton(fixture).click();
        await settle(fixture);
        // The reread failed: the comment is not drawn, the view stays at the end.
        expect(body.scrollTop).toBe(1000);

        group(fixture, 'Weekly shop')
          .querySelector<HTMLButtonElement>('.quiet-action')
          ?.click();
        await settle(fixture);

        expect(
          reads.filter((read) => read.lineId === 'ln-weekly')
        ).toHaveLength(3);
        expect(bodiesIn(group(fixture, 'Weekly shop')).at(-1)).toBe(
          'Any brand'
        );
        expect(body.scrollTop).toBe(300);
      });

      it('shows the sent comment in an upper group and stops following when that leaves the end', async () => {
        const { fixture, realtime, body } = await atNewestOf({
          entries: [WEEKLY, OFFICE],
        });
        chip(fixture, 'Weekly shop').click();
        fixture.detectChanges();
        type(fixture, 'Any brand');
        intoView = { 'new-1': 300 };
        sendButton(fixture).click();
        await settle(fixture);
        expect(body.scrollTop).toBe(300);

        // The sender's own comment comes back on the socket, then somebody
        // says something in the last group. The sent comment stays in view.
        realtime.emit('comment.added', {
          ...said('ln-weekly', 'new-1', 0),
          authorUserId: 'u-me',
          body: 'Any brand',
        });
        await settle(fixture);
        realtime.emit('comment.added', said('ln-office', 'live-1', 5));
        await settle(fixture);

        expect(body.scrollTop).toBe(300);
      });
    });

    it('keeps what the person reads in place when earlier comments load above it', async () => {
      const { fixture } = await render({
        entries: [{ ...WEEKLY, commentCount: 4 }],
        pages: EARLIER_PAGES,
      });
      const body = scroller(fixture);
      const metrics = { scrollHeight: 1000, clientHeight: 200, scrollTop: 100 };
      fakeScroll(body, metrics);
      body.dispatchEvent(new Event('scroll'));

      group(fixture, 'Weekly shop')
        .querySelector<HTMLButtonElement>('.earlier')
        ?.click();
      // The page above grows by what the earlier comments take.
      metrics.scrollHeight = 1400;
      await settle(fixture);

      expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
        'said w-1',
        'said w-2',
        'said w-3',
        'said w-4',
      ]);
      expect(body.scrollTop).toBe(500);
    });
  });

  it('follows the row and draws the inline message when the line its key names is deleted', async () => {
    const { fixture, store, sheets } = await render({
      entries: [WEEKLY, OFFICE, HOUSE],
    });
    // Held in flight: the route the navigation brings never comes in a spec.
    sheets.leaveTo.mockReturnValue(new Promise(() => undefined));
    chip(fixture, 'Weekly shop').click();
    fixture.detectChanges();

    // The anchor went: the row stays, under the key of its next line.
    store.rows.set([{ ...row([OFFICE, HOUSE]), rowKey: 'ln-office' }]);
    await settle(fixture);

    expect(sheets.dismiss).not.toHaveBeenCalled();
    expect(sheets.leaveTo).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}/sheet/rows/ln-office/comments`
    );
    expect(
      group(fixture, 'Weekly shop').querySelector('.gone')?.textContent
    ).toContain('basket.rowComments.gone');
    expect(chips(fixture).map((one) => one.textContent?.trim())).toEqual([
      'Office',
      'House',
    ]);
    expect(sendButton(fixture).getAttribute('aria-disabled')).toBe('true');
  });

  it('closes to the basket when the row leaves it', async () => {
    const { fixture, store, sheets } = await render();

    store.rows.set([]);
    await settle(fixture);

    expect(sheets.dismiss).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}`
    );
  });

  it('tells a guest comments need an account, and asks the server nothing', async () => {
    const { fixture, reads, realtime, names } = await render({
      meKind: 'GUEST',
      entries: [WEEKLY, OFFICE],
    });

    expect(html(fixture).querySelector('.body')?.textContent).toContain(
      'basket.defaultRow.commentsGuest'
    );
    expect(html(fixture).querySelector('section.group')).toBeNull();
    expect(html(fixture).querySelector('lib-comment-composer')).toBeNull();
    expect(html(fixture).querySelector('.cancel')?.textContent).toContain(
      'basket.rowComments.close'
    );
    expect(reads).toEqual([]);
    expect([...realtime.rooms]).toEqual([]);
    expect(names.asked).toEqual([]);
  });

  it("draws the sender's own comment once when it also arrives as comment.added", async () => {
    const { fixture, realtime, sent } = await render();

    type(fixture, 'Two packs, please');
    sendButton(fixture).click();
    await settle(fixture);
    expect(sent).toEqual([{ lineId: 'ln-weekly', body: 'Two packs, please' }]);

    realtime.emit('comment.added', {
      id: 'new-1',
      lineId: 'ln-weekly',
      authorUserId: 'u-me',
      body: 'Two packs, please',
      createdAt: new Date(Date.UTC(2026, 11, 2, 12, 0)).toISOString(),
    });
    await settle(fixture);

    expect(
      bodiesIn(group(fixture, 'Weekly shop')).filter(
        (body) => body === 'Two packs, please'
      )
    ).toHaveLength(1);
    expect(headings(fixture)).toEqual(['Weekly shop · 3']);
  });

  it('joins a zone once for two lines in it', async () => {
    const subscribe = jest.spyOn(RealtimeMemory.prototype, 'subscribeZone');
    try {
      const { realtime } = await render({ entries: [WEEKLY, HOUSE] });

      expect(
        subscribe.mock.calls.filter(([zoneId]) => zoneId === 'z1')
      ).toHaveLength(1);
      expect([...realtime.rooms]).toEqual(['zone:z1']);
    } finally {
      subscribe.mockRestore();
    }
  });

  it('moves the choice and the tab stop with the arrow keys, Home and End', async () => {
    const { fixture } = await render({ entries: [WEEKLY, OFFICE, HOUSE] });

    const press = (name: string, key: string) => {
      chip(fixture, name).dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      );
      fixture.detectChanges();
    };
    const state = () =>
      chips(fixture).map((one) => [
        one.textContent?.trim(),
        one.getAttribute('aria-checked'),
        one.getAttribute('tabindex'),
      ]);

    press('Weekly shop', 'ArrowRight');
    expect(state()).toEqual([
      ['Weekly shop', 'false', '-1'],
      ['Office', 'true', '0'],
      ['House', 'false', '-1'],
    ]);
    expect(document.activeElement).toBe(chip(fixture, 'Office'));

    press('Office', 'End');
    expect(chip(fixture, 'House').getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(chip(fixture, 'House'));

    press('House', 'Home');
    expect(chip(fixture, 'Weekly shop').getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(document.activeElement).toBe(chip(fixture, 'Weekly shop'));

    press('Weekly shop', 'ArrowLeft');
    expect(chip(fixture, 'House').getAttribute('aria-checked')).toBe('true');

    press('House', 'ArrowUp');
    expect(chip(fixture, 'Office').getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(chip(fixture, 'Office'));
  });

  it('puts a transcript from comment.updated on a voice comment already drawn', async () => {
    const voiced: Comment = {
      ...comment('v-1', 'ln-weekly', 2),
      body: '',
      recording: {
        contentType: 'audio/webm',
        byteLength: 10,
        durationSeconds: 4,
      },
      transcription: 'PENDING',
    };
    const { fixture, realtime } = await render({
      entries: [{ ...WEEKLY, commentCount: 1 }],
      pages: { 'ln-weekly': { first: { items: [voiced], nextCursor: null } } },
    });
    expect(bodiesIn(group(fixture, 'Weekly shop'))).not.toContain(
      'Two of the big ones'
    );

    realtime.emit('comment.updated', {
      id: 'v-1',
      lineId: 'ln-weekly',
      authorUserId: 'user-ana',
      body: 'Two of the big ones',
      recording: {
        contentType: 'audio/webm',
        byteLength: 10,
        durationSeconds: 4,
      },
      transcription: 'READY',
      createdAt: voiced.createdAt.toISOString(),
    });
    await settle(fixture);

    const weekly = group(fixture, 'Weekly shop');
    expect(bodiesIn(weekly)).toEqual(['Two of the big ones']);
    expect(weekly.querySelector('.source')).not.toBeNull();
    expect(headings(fixture)).toEqual(['Weekly shop · 1']);
  });

  it('keeps the earlier pages already loaded across a reconnect', async () => {
    const { fixture, realtime, reads } = await render({
      entries: [{ ...WEEKLY, commentCount: 4 }],
      pages: {
        'ln-weekly': {
          first: {
            items: [
              comment('w-4', 'ln-weekly', 1),
              comment('w-3', 'ln-weekly', 2),
            ],
            nextCursor: 'p2',
          },
          p2: {
            items: [
              comment('w-2', 'ln-weekly', 3),
              comment('w-1', 'ln-weekly', 4),
            ],
            nextCursor: null,
          },
        },
      },
    });
    group(fixture, 'Weekly shop')
      .querySelector<HTMLButtonElement>('.earlier')
      ?.click();
    await settle(fixture);
    const before = reads.length;

    realtime.setReconnects(1);
    await settle(fixture);

    expect(reads.slice(before)).toEqual([
      { lineId: 'ln-weekly', cursor: undefined },
    ]);
    expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
      'said w-1',
      'said w-2',
      'said w-3',
      'said w-4',
    ]);
    expect(group(fixture, 'Weekly shop').querySelector('.earlier')).toBeNull();
  });

  it('shows a failed first read with Try again, and reads again on it', async () => {
    const { fixture, reads } = await render({ failFirst: ['ln-weekly'] });

    const weekly = group(fixture, 'Weekly shop');
    expect(weekly.querySelector('.error')?.textContent).toContain(
      'list.error.failed'
    );
    const retry = weekly.querySelector<HTMLButtonElement>('.quiet-action');
    expect(retry?.textContent).toContain('basket.retry');
    expect(bodiesIn(weekly)).toEqual([]);

    retry?.click();
    await settle(fixture);

    expect(reads.map((read) => read.lineId)).toEqual([
      'ln-weekly',
      'ln-weekly',
    ]);
    expect(group(fixture, 'Weekly shop').querySelector('.error')).toBeNull();
    expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
      'said ln-weekly-1',
      'said ln-weekly-2',
    ]);
  });

  describe('a recovery (velista 0214)', () => {
    function recover(): void {
      const connection = TestBed.inject(ConnectionState);
      connection.reportNetworkFailure();
      connection.reportReachable();
    }

    it('reads each held group again, quietly', async () => {
      const { fixture, reads } = await render({
        entries: [WEEKLY, OFFICE, CLUB],
      });
      const before = reads.length;

      recover();
      await settle(fixture);

      expect(
        reads
          .slice(before)
          .map((read) => read.lineId)
          .sort()
      ).toEqual(['ln-club', 'ln-office', 'ln-weekly']);
      expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
        'said ln-weekly-1',
        'said ln-weekly-2',
      ]);
    });

    it('tries a group whose first read failed again, as Try again does', async () => {
      const { fixture, reads } = await render({
        entries: [WEEKLY, OFFICE],
        failFirst: ['ln-weekly'],
      });
      expect(
        group(fixture, 'Weekly shop').querySelector('.error')
      ).not.toBeNull();
      const before = reads.length;

      recover();
      await settle(fixture);

      expect(
        reads
          .slice(before)
          .map((read) => read.lineId)
          .sort()
      ).toEqual(['ln-office', 'ln-weekly']);
      expect(group(fixture, 'Weekly shop').querySelector('.error')).toBeNull();
      expect(bodiesIn(group(fixture, 'Weekly shop'))).toEqual([
        'said ln-weekly-1',
        'said ln-weekly-2',
      ]);
    });

    it('reads nothing while no group was asked for', async () => {
      const { fixture, reads } = await render({ state: 'loading' });
      expect(reads).toEqual([]);

      recover();
      await settle(fixture);

      expect(reads).toEqual([]);
    });
  });

  it('goes back to the basket on Cancel', async () => {
    const { fixture, sheets } = await render();

    html(fixture).querySelector<HTMLButtonElement>('.cancel')?.click();
    await settle(fixture);

    expect(sheets.dismiss).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}`
    );
  });

  it('goes back to the basket on Escape', async () => {
    const { fixture, sheets } = await render();

    html(fixture)
      .querySelector('[role="dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    await settle(fixture);

    expect(sheets.dismiss).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}`
    );
  });

  it('draws a pending bubble in the chosen group while a voice comment uploads', async () => {
    let land: (said: Comment) => void = () => undefined;
    const { fixture } = await render({
      voice: () =>
        new Promise<Comment>((resolve) => {
          land = resolve;
        }),
    });

    const sending = fixture.componentInstance.sendVoice({
      blob: new Blob(['audio'], { type: 'audio/webm' }),
      mimeType: 'audio/webm',
      durationSeconds: 3,
    });
    await settle(fixture);
    expect(bodiesIn(group(fixture, 'Weekly shop')).at(-1)).toBe(
      'list.comments.sending'
    );

    land({
      ...comment('v-new', 'ln-weekly', 0),
      authorUserId: 'u-me',
      body: 'Bring two',
      recording: {
        contentType: 'audio/webm',
        byteLength: 5,
        durationSeconds: 3,
      },
      transcription: 'READY',
    });
    await sending;
    await settle(fixture);

    const bodies = bodiesIn(group(fixture, 'Weekly shop'));
    expect(bodies).not.toContain('list.comments.sending');
    expect(bodies.at(-1)).toBe('Bring two');
  });

  it('follows a row whose key moved with leaveTo, to the same sheet on the new key', async () => {
    const { fixture, store, sheets } = await render();
    // Held in flight: the route the navigation brings never comes in a spec.
    sheets.leaveTo.mockReturnValue(new Promise(() => undefined));

    store.rows.set([{ ...row([WEEKLY]), rowKey: 'pr-olive' }]);
    await settle(fixture);

    expect(sheets.leaveTo).toHaveBeenCalledTimes(1);
    expect(sheets.leaveTo).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}/sheet/rows/pr-olive/comments`
    );
    expect(sheets.dismiss).not.toHaveBeenCalled();
  });

  it('leaves focus on another control when the sheet becomes ready', async () => {
    const { fixture, store } = await render({
      state: 'loading',
      entries: [WEEKLY, OFFICE],
    });
    const cancel = html(fixture).querySelector<HTMLButtonElement>('.cancel');
    cancel?.focus();
    expect(document.activeElement).toBe(cancel);

    store.state.set('ready');
    await settle(fixture);

    expect(chips(fixture)).toHaveLength(2);
    expect(document.activeElement).toBe(cancel);
  });

  it('puts focus on the choice when the basket becomes ready under it (a reload on the sheet URL)', async () => {
    const { fixture, store } = await render({
      state: 'loading',
      entries: [WEEKLY, OFFICE],
    });
    expect(chips(fixture)).toHaveLength(0);

    store.state.set('ready');
    await settle(fixture);

    expect(chips(fixture)).toHaveLength(2);
    expect(
      html(fixture)
        .querySelector('[role="radiogroup"]')
        ?.contains(document.activeElement)
    ).toBe(true);
  });

  it('keeps focus in the sheet when the last "Earlier comments" page takes the button away, and Escape still closes it', async () => {
    const { fixture, sheets } = await render({
      entries: [{ ...WEEKLY, commentCount: 4 }],
      pages: {
        'ln-weekly': {
          first: {
            items: [
              comment('w-4', 'ln-weekly', 1),
              comment('w-3', 'ln-weekly', 2),
            ],
            nextCursor: 'p2',
          },
          p2: {
            items: [
              comment('w-2', 'ln-weekly', 3),
              comment('w-1', 'ln-weekly', 4),
            ],
            nextCursor: null,
          },
        },
      },
    });
    const button = group(fixture, 'Weekly shop').querySelector<HTMLElement>(
      '.earlier'
    );
    button?.focus();
    expect(document.activeElement).toBe(button);

    button?.click();
    // While it reads, the button keeps its focus: off by aria, not natively.
    fixture.detectChanges();
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.hasAttribute('disabled')).toBe(false);
    await settle(fixture);

    expect(group(fixture, 'Weekly shop').querySelector('.earlier')).toBeNull();
    // Focus is back on the panel, the one element outside its controls that the
    // shell's trap answers Tab and Shift+Tab from.
    const focused = document.activeElement as HTMLElement;
    expect(focused).toBe(html(fixture).querySelector('[role="dialog"]'));

    focused.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    await settle(fixture);

    expect(sheets.dismiss).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}`
    );
  });

  it('closes on Escape when focus fell out of the panel to the page', async () => {
    const { fixture, sheets } = await render({ entries: [WEEKLY, OFFICE] });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    await settle(fixture);

    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
  });

  it('puts focus on the panel when Try again removes itself', async () => {
    const { fixture } = await render({ failFirst: ['ln-weekly'] });
    const retry = group(fixture, 'Weekly shop').querySelector<HTMLElement>(
      '.quiet-action'
    );
    retry?.focus();

    retry?.click();
    await settle(fixture);

    expect(document.activeElement).toBe(
      html(fixture).querySelector('[role="dialog"]')
    );
  });

  it('keeps Tab and Shift+Tab inside the dialog after "Earlier comments" removes itself', async () => {
    const { fixture } = await render({
      entries: [{ ...WEEKLY, commentCount: 3 }],
      pages: {
        'ln-weekly': {
          first: {
            items: [comment('w-3', 'ln-weekly', 1)],
            nextCursor: 'p2',
          },
          p2: {
            items: [
              comment('w-2', 'ln-weekly', 2),
              comment('w-1', 'ln-weekly', 3),
            ],
            nextCursor: null,
          },
        },
      },
    });
    const dialog = html(fixture).querySelector<HTMLElement>('[role="dialog"]');
    const button = group(fixture, 'Weekly shop').querySelector<HTMLElement>(
      '.earlier'
    );
    button?.focus();
    button?.click();
    await settle(fixture);
    expect(document.activeElement).toBe(dialog);

    // The shell's own keydown handler hears the event bubble from the panel.
    // jsdom moves no focus by itself, so what is proven is the trap's answer:
    // Shift+Tab goes to the last control, Tab to the first, both in the dialog.
    const back = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    dialog?.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(html(fixture).querySelector('.cancel'));

    dialog?.focus();
    const forward = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    dialog?.dispatchEvent(forward);
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(dialog);
    expect(dialog?.contains(document.activeElement)).toBe(true);
  });

  it('stays open on an Escape an overlay already handled', async () => {
    const { fixture, sheets } = await render({ entries: [WEEKLY, OFFICE] });
    (document.activeElement as HTMLElement | null)?.blur();
    const handled = (event: Event) => event.preventDefault();
    document.body.addEventListener('keydown', handled);

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
    );
    await settle(fixture);
    document.body.removeEventListener('keydown', handled);

    expect(sheets.dismiss).not.toHaveBeenCalled();
  });

  it('moves no focus when a second list appears after the sheet opened', async () => {
    const { fixture, store } = await render();
    const before = document.activeElement;

    store.rows.set([row([WEEKLY, OFFICE])]);
    await settle(fixture);

    expect(chips(fixture)).toHaveLength(2);
    expect(document.activeElement).toBe(before);
    expect(
      html(fixture)
        .querySelector('[role="radiogroup"]')
        ?.contains(document.activeElement)
    ).toBe(false);
  });

  it('draws no read only note for a row whose entries have neither id', async () => {
    const { fixture, reads } = await render({ entries: [HIDDEN] });

    expect(html(fixture).querySelector('section.group')).toBeNull();
    expect(reads).toEqual([]);
    expect(html(fixture).querySelector('.others')?.textContent).toContain(
      'basket.rowComments.others'
    );
    expect(html(fixture).querySelector('.read-only')).toBeNull();
    expect(html(fixture).querySelector('lib-comment-composer')).toBeNull();
  });
});

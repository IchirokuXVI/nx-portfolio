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
  LINE_SERVICE,
  LineStore,
  Mutations,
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
  provideVelistaTesting,
  SheetNavigation,
  type AudioCaptureI,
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
    state: signal('ready'),
    address: signal({ basketId: BASKET_ID }),
  };
}

async function render(world: World = {}) {
  TestBed.resetTestingModule();
  const store = storeDouble(world);
  const realtime = new RealtimeMemory();
  const reads: { lineId: string; cursor?: string }[] = [];
  const sent: { lineId: string; body: string }[] = [];
  const comments: CommentServiceI = {
    listComments: async (lineId, options) => {
      reads.push({ lineId, cursor: options?.cursor });
      return pageFor(world, lineId, options?.cursor);
    },
    addComment: async (lineId, body) => {
      sent.push({ lineId, body });
      return {
        ...comment(`new-${sent.length}`, lineId, 0),
        authorUserId: 'u-me',
        body,
      };
    },
    addVoiceComment: async () => {
      throw new Error('not in these specs');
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
        useValue: {
          supported: () => false,
          open: () => Promise.reject(new Error('no microphone')),
        } satisfies AudioCaptureI,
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
    const { fixture, reads, store, lines } = await render({
      entries: [{ ...WEEKLY, commentCount: 4 }, OFFICE],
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
    const rowsBefore = store.rows();

    const weekly = group(fixture, 'Weekly shop');
    expect(weekly.querySelector('.earlier')).not.toBeNull();
    expect(group(fixture, 'Office').querySelector('.earlier')).toBeNull();
    expect(bodiesIn(weekly)).toEqual(['said w-3', 'said w-4']);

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
    // The row's count is the basket's, untouched; the line store keeps the first page.
    expect(store.rows()).toBe(rowsBefore);
    expect(lines.commentsOf('ln-weekly')?.length).toBe(2);
    expect(headings(fixture)[0]).toBe('Weekly shop · 4');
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
      'basket.rowComments.needAccount'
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
});

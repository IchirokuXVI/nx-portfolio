import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  COMMENT_SERVICE,
  fakeLineStore,
  fakeListStore,
  fakeMemberNames,
  fakeOperatorSettingsStore,
  GatewayError,
  MEMORY_OPERATOR_SETTINGS,
  NetworkError,
  provideFakeItemNames,
  provideFakeLineStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeOperatorSettingsStore,
  provideFakeSessionStore,
  RealtimeMemory,
  type CommentServiceI,
  type FakeLineStore,
  type FakeOperatorSettingsStore,
} from '@portfolio/velista/data-access';
import {
  AUTOMATIC_REMINDER,
  type Comment,
  type CommentTranscription,
  type Line,
  type ListPermission,
  type ShoppingListSummary,
} from '@portfolio/velista/models';
import {
  AUDIO_CAPTURE,
  ConnectionState,
  provideVelistaTesting,
  type AudioCaptureI,
  type AudioCaptureSession,
} from '@portfolio/velista/platform';
import { CommentComposer, SheetShell } from '@portfolio/velista/ui';
import { of } from 'rxjs';
import { CommentsSheet } from './comments-sheet';

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
const LINE_ID = 'ln-1';

/** The line the sheet is about. A list loaded in full without it reads as deleted. */
function line(): Line {
  return {
    id: LINE_ID,
    listId: LIST_ID,
    content: 'Milk',
    quantity: 2,
    itemIds: [],
    productGroupId: null,
    groupItemIds: [],
    favoriteItemId: null,
    categoryId: null,
    reminder: AUTOMATIC_REMINDER,
    named: true,
    preferredSupermarketId: null,
    position: 1,
    joinedAt: new Date(Date.UTC(2026, 0, 1) - 1 * 60_000),
    approvalStatus: 'APPROVED',
    boughtCount: 0,
    lastSettlementOutcome: null,
    createdByUserId: 'user-toni',
    approvedByUserId: 'user-toni',
    version: 1,
  };
}

function comment(id: string, body: string, minutesAgo: number): Comment {
  return {
    id,
    lineId: LINE_ID,
    authorUserId: 'user-toni',
    body,
    // A typed comment: no recording, and therefore no transcript to wait for.
    // The voice cases below build their own.
    recording: null,
    transcription: null,
    createdAt: new Date(Date.UTC(2026, 7, 28, 12, 0) - minutesAgo * 60_000),
  };
}

/** A comment that is a recording, in whichever transcription state is under test. */
function voiceComment(
  id: string,
  body: string,
  transcription: CommentTranscription,
  minutesAgo: number
): Comment {
  return {
    ...comment(id, body, minutesAgo),
    recording: {
      contentType: 'audio/webm',
      byteLength: 40_000,
      durationSeconds: 13,
    },
    transcription,
  };
}

/**
 * The endpoint's order, and so the store's: newest first. Every test here hands the
 * sheet that order, because turning it round is the behaviour under test.
 */
const NEWEST_FIRST = [
  comment('c-3', 'and olives', 1),
  comment('c-2', 'the sourdough one', 5),
  comment('c-1', 'which bread?', 30),
];

function list(permissions: readonly ListPermission[]): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Weekly shop',
    createdByUserId: 'user-1',
    autoApproveLines: false,
    lineCount: 1,
    wantedCount: 0,
    myPermissions: permissions,
  };
}

/**
 * A microphone that is never a microphone (plan 0039, section 8).
 *
 * No spec here touches a real device, a real media element's network, or the wire.
 * `open` hands back a session whose `stop` resolves whatever blob the test asked
 * for, which is the whole of what the composer needs from the platform.
 */
function fakeVoiceCapture(
  options: { supported?: boolean; blob?: Blob; failOpen?: boolean } = {}
): AudioCaptureI & { closed: number } {
  const blob =
    options.blob ?? new Blob(['x'.repeat(64)], { type: 'audio/webm' });
  const capture = {
    closed: 0,
    supported: () => options.supported !== false,
    open: async (): Promise<AudioCaptureSession> => {
      if (options.failOpen === true) {
        throw new Error('permission refused');
      }
      return {
        pause: () => undefined,
        resume: () => undefined,
        stop: async () => blob,
        close: () => {
          capture.closed += 1;
        },
      };
    },
  };
  return capture;
}

interface RenderOptions {
  page?: readonly Comment[];
  permissions?: readonly ListPermission[];
  capture?: AudioCaptureI;
  /** What `addVoiceComment` does. Throwing is how a failed send is driven. */
  addVoice?: CommentServiceI['addVoiceComment'];
  audioUrl?: CommentServiceI['commentAudioUrl'];
  /** How many comment reads answer before every later one rejects. */
  readsAnswered?: number;
  /**
   * Answer one read by hand, by its position (0 is the read on open). Undefined falls
   * through to `page`, so a test can hold one read open and leave the rest alone.
   */
  answerRead?: (read: number) => Promise<readonly Comment[]> | undefined;
  /** What the deployment states about itself (velista `0172`). Ready by default. */
  operator?: FakeOperatorSettingsStore;
}

async function render(
  pageOrOptions: readonly Comment[] | RenderOptions = NEWEST_FIRST,
  permissionsArg: readonly ListPermission[] = ['READ', 'WRITE']
): Promise<{
  fixture: ComponentFixture<CommentsSheet>;
  lines: FakeLineStore;
  voiceSends: { blob: Blob; durationSeconds: number }[];
  /** The line ids the comments were read for, in order. */
  commentReads: string[];
}> {
  const options: RenderOptions = Array.isArray(pageOrOptions)
    ? { page: pageOrOptions, permissions: permissionsArg }
    : (pageOrOptions as RenderOptions);

  const page = options.page ?? NEWEST_FIRST;
  const permissions = options.permissions ?? permissionsArg;

  TestBed.resetTestingModule();

  const lines = fakeLineStore({ lines: [line()] });
  const voiceSends: { blob: Blob; durationSeconds: number }[] = [];
  const commentReads: string[] = [];

  const comments: CommentServiceI = {
    listComments: async (lineId) => {
      commentReads.push(lineId);
      if (
        options.readsAnswered !== undefined &&
        commentReads.length > options.readsAnswered
      ) {
        throw new Error('offline again');
      }
      const held = options.answerRead?.(commentReads.length - 1);
      return {
        items: [...(held === undefined ? page : await held)],
        nextCursor: null,
      };
    },
    addComment: async (lineId, body) => ({
      id: 'c-new',
      lineId,
      authorUserId: 'user-1',
      body,
      recording: null,
      transcription: null,
      createdAt: new Date(Date.UTC(2026, 7, 28, 12, 1)),
    }),
    addVoiceComment: async (lineId, blob, durationSeconds) => {
      voiceSends.push({ blob, durationSeconds });
      if (options.addVoice !== undefined) {
        return options.addVoice(lineId, blob, durationSeconds);
      }
      return {
        id: 'c-voice',
        lineId,
        authorUserId: 'user-1',
        // No body yet, which is what the server really answers: the transcript
        // arrives afterwards as `comment.updated`.
        body: '',
        recording: {
          contentType: blob.type,
          byteLength: blob.size,
          durationSeconds,
        },
        transcription: 'PENDING' as CommentTranscription,
        createdAt: new Date(Date.UTC(2026, 7, 28, 12, 2)),
      };
    },
    commentAudioUrl: options.audioUrl ?? (async (id) => `blob:${id}`),
  };

  await TestBed.configureTestingModule({
    imports: [CommentsSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeLineStore(lines),
      provideFakeItemNames(),
      provideFakeListStore(
        fakeListStore({ lists: [list(permissions)], state: 'loaded' })
      ),
      provideFakeMemberNames(fakeMemberNames({ 'user-toni': 'Toni' })),
      provideFakeSessionStore('REGISTERED'),
      provideFakeOperatorSettingsStore(
        options.operator ?? fakeOperatorSettingsStore()
      ),
      { provide: COMMENT_SERVICE, useValue: comments },
      {
        provide: AUDIO_CAPTURE,
        useValue: options.capture ?? fakeVoiceCapture(),
      },
      { provide: Router, useValue: { navigateByUrl: jest.fn() } },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      { provide: ActivatedRoute, useValue: route() },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(CommentsSheet);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();

  return { fixture, lines, voiceSends, commentReads };
}

/** The shape `route-params.ts` reads: a real `paramMap` observable plus a snapshot. */
function route() {
  const map = convertToParamMap({
    zoneId: ZONE_ID,
    listId: LIST_ID,
    lineId: LINE_ID,
  });

  return {
    paramMap: of(map),
    snapshot: { paramMap: map, parent: null, data: {} },
    parent: null,
  };
}

/** Past the awaits inside a read the test answered by hand, which no TestBed tracks. */
function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

function bodies(fixture: ComponentFixture<CommentsSheet>): string[] {
  return fixture.debugElement
    .queryAll(By.css('.comment .body'))
    .map((row) => (row.nativeElement as HTMLElement).textContent?.trim() ?? '');
}

/**
 * The shell's body, which is the one thing in the sheet that scrolls (plan 0040).
 */
function scroller(fixture: ComponentFixture<CommentsSheet>): HTMLElement {
  return fixture.debugElement
    .query(By.directive(SheetShell))
    .componentInstance.body().nativeElement as HTMLElement;
}

/**
 * Give an element a scroll position, which jsdom otherwise reports as zero on
 * everything and therefore as always sitting at the bottom.
 */
function fakeScroll(
  element: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number }
): void {
  let top = metrics.scrollTop;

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
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
}

describe('CommentsSheet', () => {
  it('reads like a chat: oldest at the top, newest at the bottom', async () => {
    const { fixture } = await render();

    expect(bodies(fixture)).toEqual([
      'which bread?',
      'the sourdough one',
      'and olives',
    ]);
  });

  it('puts a comment the reader posts at the bottom', async () => {
    const { fixture } = await render();

    await fixture.componentInstance.send('and the olives');
    fixture.detectChanges();

    expect(bodies(fixture).at(-1)).toBe('and the olives');
  });

  it('puts a comment somebody else posts at the bottom too', async () => {
    const { fixture, lines } = await render();

    // What the socket does: `comment.added` reaches the store, never the sheet.
    lines.addComment(comment('c-4', 'got them', 0));
    fixture.detectChanges();

    expect(bodies(fixture).at(-1)).toBe('got them');
  });

  describe('a reconnect (velista 0169)', () => {
    it('reads the comments once on open, and not again at construction', async () => {
      const { commentReads } = await render();
      TestBed.tick();

      expect(commentReads).toEqual([LINE_ID]);
    });

    it('reads the open line comments again and records them', async () => {
      const { fixture, lines, commentReads } = await render();
      const recorded = jest.spyOn(lines, 'recordComments');

      TestBed.inject(RealtimeMemory).setReconnects(1);
      TestBed.tick();
      await fixture.whenStable();

      expect(commentReads).toEqual([LINE_ID, LINE_ID]);
      expect(recorded).toHaveBeenCalledWith(LINE_ID, expect.any(Array));
      // Still the conversation, not a skeleton or an error.
      expect(bodies(fixture)).toHaveLength(3);
    });

    it('keeps the conversation and shows no error when the read again fails', async () => {
      const { fixture, commentReads } = await render({ readsAnswered: 1 });

      TestBed.inject(RealtimeMemory).setReconnects(1);
      TestBed.tick();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(commentReads).toEqual([LINE_ID, LINE_ID]);
      expect(fixture.componentInstance.failure()).toBeNull();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.error')
      ).toBeNull();
      expect(bodies(fixture)).toHaveLength(3);
    });

    it('keeps a comment sent while the read again was in flight', async () => {
      // The race: the reread reads the database before the send commits, and its
      // answer arrives after the send's. Recorded wholesale, it took the comment away.
      let answer!: (comments: readonly Comment[]) => void;
      const { fixture, lines } = await render({
        answerRead: (read) =>
          read === 1
            ? new Promise((resolve) => {
                answer = resolve;
              })
            : undefined,
      });

      TestBed.inject(RealtimeMemory).setReconnects(1);
      TestBed.tick();

      await fixture.componentInstance.send('and the olives');
      answer(NEWEST_FIRST);
      await settled();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(bodies(fixture)).toEqual([
        'which bread?',
        'the sourdough one',
        'and olives',
        'and the olives',
      ]);
      expect(lines.commentCountOf(LINE_ID)).toBe(4);
    });

    it('still drops a comment the store held before the read and the answer lacks', async () => {
      let answer!: (comments: readonly Comment[]) => void;
      const { fixture, lines } = await render({
        answerRead: (read) =>
          read === 1
            ? new Promise((resolve) => {
                answer = resolve;
              })
            : undefined,
      });

      TestBed.inject(RealtimeMemory).setReconnects(1);
      TestBed.tick();

      answer(NEWEST_FIRST.slice(1));
      await settled();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(bodies(fixture)).toEqual(['which bread?', 'the sourdough one']);
      expect(lines.commentCountOf(LINE_ID)).toBe(2);
    });
  });

  describe('a recovery (velista 0214)', () => {
    function recover(): void {
      const connection = TestBed.inject(ConnectionState);
      connection.reportNetworkFailure();
      connection.reportReachable();
      TestBed.tick();
    }

    it('reads the held comments again, quietly', async () => {
      const { fixture, lines, commentReads } = await render();
      const recorded = jest.spyOn(lines, 'recordComments');

      recover();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(commentReads).toEqual([LINE_ID, LINE_ID]);
      expect(recorded).toHaveBeenCalledWith(LINE_ID, expect.any(Array));
      expect(bodies(fixture)).toHaveLength(3);
    });

    it('tries a failed first read again, and takes its error line away', async () => {
      const { fixture, commentReads } = await render({
        answerRead: (read) =>
          read === 0 ? Promise.reject(new Error('offline')) : undefined,
      });
      await settled();
      fixture.detectChanges();
      expect(fixture.componentInstance.failure()).not.toBeNull();
      expect(bodies(fixture)).toHaveLength(0);

      recover();
      await settled();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(commentReads).toEqual([LINE_ID, LINE_ID]);
      expect(fixture.componentInstance.failure()).toBeNull();
      expect(bodies(fixture)).toHaveLength(3);
    });

    it('keeps the error line when the retry fails too', async () => {
      const { fixture, commentReads } = await render({
        answerRead: (read) => Promise.reject(new Error(`offline ${read}`)),
      });
      await settled();
      const shown = fixture.componentInstance.failure();
      expect(shown).not.toBeNull();

      recover();
      await settled();
      await fixture.whenStable();

      expect(commentReads).toEqual([LINE_ID, LINE_ID]);
      expect(fixture.componentInstance.failure()).toBe(shown);
    });
  });

  /**
   * Plan 0040, section 3. The conversation had a 40vh cap and a scroll of its own,
   * which was the only way to keep the composer in view before `SheetShell` had a
   * footer. Both are gone, so the sheet scrolls in exactly one place and the composer
   * is out of that scroll entirely.
   *
   * The cap itself is not assertable here: jsdom loads no stylesheet, so every computed
   * value comes back empty and a check on `max-block-size` would pass whatever the SCSS
   * said. What is assertable is which element the sheet measures, and that is the one
   * that fails silently when it is wrong.
   */
  describe('one scroll, and it is the shell body (plan 0040)', () => {
    it('measures the shell body rather than the conversation', async () => {
      const { fixture } = await render();
      const conversation = fixture.debugElement.query(By.css('.comments'))
        .nativeElement as HTMLElement;

      expect(scroller(fixture)).not.toBe(conversation);
      expect(scroller(fixture).contains(conversation)).toBe(true);
    });

    it('keeps the composer out of the scroll', async () => {
      const { fixture } = await render(NEWEST_FIRST, ['READ', 'WRITE']);
      const composer = fixture.debugElement.query(By.directive(CommentComposer))
        .nativeElement as HTMLElement;

      expect(scroller(fixture).contains(composer)).toBe(false);
    });

    it('sticks to the newest comment when the reader is already there', async () => {
      const { fixture, lines } = await render();
      const body = scroller(fixture);
      fakeScroll(body, {
        scrollHeight: 1000,
        clientHeight: 200,
        scrollTop: 800,
      });

      body.dispatchEvent(new Event('scroll'));
      lines.addComment(comment('c-4', 'got them', 0));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(body.scrollTop).toBe(1000);
    });

    it('leaves a reader who has scrolled up where they were', async () => {
      // The failure this guards is silent: bound to an element that no longer scrolls,
      // the tracker never fires, the sheet believes it is always at the bottom, and it
      // yanks somebody reading an older comment back down every time anybody speaks.
      const { fixture, lines } = await render();
      const body = scroller(fixture);
      fakeScroll(body, {
        scrollHeight: 1000,
        clientHeight: 200,
        scrollTop: 100,
      });

      body.dispatchEvent(new Event('scroll'));
      lines.addComment(comment('c-4', 'got them', 0));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(body.scrollTop).toBe(100);
    });
  });

  it('leaves an empty conversation alone', async () => {
    const { fixture } = await render([]);

    expect(bodies(fixture)).toEqual([]);
    expect(fixture.debugElement.query(By.css('.comments'))).toBeNull();
  });

  /**
   * Plan 0030, section 3.1, and acceptance item 1.
   *
   * The sheet opens for everybody who holds READ and the composer is what leaves, in
   * its place rather than simply gone: `0027` pinned it under the conversation, which
   * makes it the most prominent thing here and always in view, and that is exactly the
   * control that must not be drawn for somebody who cannot use it.
   */
  describe('who may say something', () => {
    it('draws the composer for a writer', async () => {
      const { fixture } = await render(NEWEST_FIRST, ['READ', 'WRITE']);

      expect(
        fixture.debugElement.query(By.css('lib-comment-composer'))
      ).not.toBeNull();
      expect(fixture.debugElement.query(By.css('.read-only'))).toBeNull();
    });

    it('draws it for somebody who only decides, too', async () => {
      const { fixture } = await render(NEWEST_FIRST, ['READ', 'DECIDE']);

      expect(
        fixture.debugElement.query(By.css('lib-comment-composer'))
      ).not.toBeNull();
    });

    it('still shows a reader the conversation, and not the composer', async () => {
      const { fixture } = await render(NEWEST_FIRST, ['READ']);

      expect(bodies(fixture)).toEqual([
        'which bread?',
        'the sourdough one',
        'and olives',
      ]);
      expect(
        fixture.debugElement.query(By.css('lib-comment-composer'))
      ).toBeNull();
    });

    it('puts the note where the composer was, so the sheet does not end in nothing', async () => {
      const { fixture } = await render(NEWEST_FIRST, ['READ']);

      expect(
        fixture.debugElement.query(By.css('.read-only'))?.nativeElement
          .textContent
      ).toContain('list.comments.readOnly');
    });
  });

  /** Plan 0039. Nothing here touches a real microphone, media element or socket. */
  /** Velista `0174`, targets 1, 2 and 7. */
  describe('where the deployment cannot transcribe', () => {
    const noTranscriber = () =>
      fakeOperatorSettingsStore({
        ...MEMORY_OPERATOR_SETTINGS,
        features: {
          ...MEMORY_OPERATOR_SETTINGS.features,
          transcription: false,
        },
      });

    it('draws a plain text composer, with no microphone', async () => {
      const { fixture } = await render({ operator: noTranscriber() });
      const composer = fixture.debugElement.query(
        By.css('lib-comment-composer')
      );

      expect(fixture.componentInstance.voiceOffered()).toBe(false);
      expect(composer.query(By.css('.field'))).not.toBeNull();
      expect(composer.query(By.css('lib-mic-icon'))).toBeNull();
      expect(composer.query(By.css('.send lib-send-icon'))).not.toBeNull();
    });

    it('does not draw the microphone while the settings have not answered', async () => {
      const operator = fakeOperatorSettingsStore(null);
      const { fixture } = await render({ operator });

      expect(
        fixture.debugElement.query(By.css('lib-comment-composer lib-mic-icon'))
      ).toBeNull();

      operator.land(MEMORY_OPERATOR_SETTINGS);
      fixture.detectChanges();

      expect(
        fixture.debugElement.query(By.css('lib-comment-composer lib-mic-icon'))
      ).not.toBeNull();
    });

    it('does not draw it when the settings could not be read', async () => {
      const operator = fakeOperatorSettingsStore(null);
      operator.fail();
      const { fixture } = await render({ operator });

      expect(fixture.componentInstance.voiceOffered()).toBe(false);
    });

    it('still sends a typed comment', async () => {
      const { fixture, lines } = await render({ operator: noTranscriber() });
      const composer = componentOf(fixture);
      const added = jest.spyOn(lines, 'addComment');

      await fixture.componentInstance.send('The green one');

      expect(composer.button()).toBe('send');
      expect(added).toHaveBeenCalled();
    });

    it('says an allowance refusal on an upload was not saved, keeps the recording, and offers no second send', async () => {
      // Backend `0234` never refuses the upload itself, so this is the future case
      // target 7 asks about: it falls to the generic sentence of a refusal, and the
      // recording stays held. Sending it again today is refused again (plan 0228).
      const { fixture } = await render({
        addVoice: async () => {
          throw new GatewayError({
            code: 'assistant_allowance_reached',
            status: 429,
            correlationId: 'ref-429',
            details: { scope: 'user', period: 'day', limit: 'commentAudio' },
          });
        },
      });
      const composer = componentOf(fixture);

      composer.press();
      await flush();
      void composer.stopAndSend();
      await flush();
      fixture.detectChanges();

      expect(fixture.componentInstance.failure()?.key).toBe(
        'list.error.refused'
      );
      expect(composer.failure()?.key).toBe('list.error.refused');
      expect(composer.hasHeldRecording()).toBe(true);
      expect(
        fixture.debugElement.query(By.css('lib-comment-composer .retry'))
      ).toBeNull();
    });
  });

  describe('a comment can be a recording', () => {
    it('draws one button, which is a microphone on an empty field', async () => {
      const { fixture } = await render();
      const composer = fixture.debugElement.query(
        By.css('lib-comment-composer')
      );

      // The assistant's rule, adopted whole (plan 0041, section 2). Plan 0039 drew
      // the microphone beside the field instead, so that somebody who started
      // typing and changed their mind did not have to clear the box; that cost is
      // real and it is the smaller one against a second control scheme for the
      // same act, two taps from the first.
      expect(composer.query(By.css('.field'))).not.toBeNull();
      expect(composer.query(By.css('.send lib-mic-icon'))).not.toBeNull();
      expect(composer.query(By.css('.mic'))).toBeNull();
    });

    it('still draws the button where the browser cannot record', async () => {
      const { fixture } = await render({
        capture: fakeVoiceCapture({ supported: false }),
      });

      // A change from plan 0039, which drew no microphone at all here and could,
      // because the microphone sat beside a send. With one button doing both jobs
      // there is nothing left to draw on an empty field, so it stays and the
      // failure is said in words. The field never stops working, which is what
      // that rule was protecting.
      const composer = fixture.debugElement.query(
        By.css('lib-comment-composer')
      );
      expect(composer.query(By.css('.field'))).not.toBeNull();

      const instance = componentOf(fixture);
      instance.press();
      await flush();
      fixture.detectChanges();

      expect(instance.failure()?.key).toBe('list.comments.micRefused');
      expect(composer.query(By.css('.field'))).not.toBeNull();
    });

    it('records on press and sends on stop, with no second press', async () => {
      const { fixture, voiceSends } = await render();
      const composer = componentOf(fixture);

      composer.press();
      await flush();
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css('lib-recording-row'))
      ).not.toBeNull();

      await composer.stopAndSend();
      await flush();
      fixture.detectChanges();

      // Stop sends. Plan 0039 held it for a second press on the argument that a
      // message which leaves on its own is a message nobody agreed to send, and
      // that rule is about the cap rather than the button (plan 0041, section 3).
      expect(voiceSends).toHaveLength(1);
    });

    it('says so and keeps the field working when the microphone is refused', async () => {
      const { fixture } = await render({
        capture: fakeVoiceCapture({ failOpen: true }),
      });
      const composer = componentOf(fixture);

      composer.press();
      await flush();
      fixture.detectChanges();

      expect(composer.failure()?.key).toBe('list.comments.micRefused');
      expect(
        fixture.debugElement.query(By.css('lib-comment-composer .field'))
      ).not.toBeNull();
    });

    it('shows a pending bubble while a recording uploads, with no invented words', async () => {
      let release: (() => void) | undefined;
      const { fixture } = await render({
        addVoice: () =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                id: 'c-voice',
                lineId: LINE_ID,
                authorUserId: 'user-1',
                body: '',
                recording: {
                  contentType: 'audio/webm',
                  byteLength: 64,
                  durationSeconds: 4,
                },
                transcription: 'PENDING' as CommentTranscription,
                createdAt: new Date(Date.UTC(2026, 7, 28, 12, 2)),
              });
          }),
      });
      const composer = componentOf(fixture);

      composer.press();
      await flush();
      // `stopAndSend` emits and returns; the sheet does the sending. So it is not
      // awaited here, which is also what a real press is.
      void composer.stopAndSend();
      await flush();
      fixture.detectChanges();

      // In the caller's own position, at the bottom, saying it is being sent and
      // showing no guess at the words: the client has nothing to guess from.
      const drawn = bodies(fixture);
      expect(drawn[drawn.length - 1]).toBe('list.comments.sending');

      release?.();
      await flush();
      fixture.detectChanges();

      expect(bodies(fixture)).not.toContain('list.comments.sending');
    });

    it('keeps the recording when the send fails, which is what matters most here', async () => {
      const { fixture } = await render({
        addVoice: async () => {
          throw new NetworkError('c1', 'comments.voice');
        },
      });
      const composer = componentOf(fixture);

      composer.press();
      await flush();
      void composer.stopAndSend();
      await flush();
      fixture.detectChanges();

      // Somebody just spoke. Losing that to a dropped connection is the worst
      // outcome in the plan, so the blob stays and the error line carries a retry
      // that sends the same bytes (plan 0041, section 7).
      expect(composer.hasHeldRecording()).toBe(true);
      expect(composer.failure()).not.toBeNull();
      expect(bodies(fixture)).not.toContain('list.comments.sending');
      expect(
        fixture.debugElement.query(By.css('lib-comment-composer .retry'))
      ).not.toBeNull();
    });

    it('draws a player only for a comment that has a recording', async () => {
      const { fixture } = await render({
        page: [
          voiceComment('c-v', 'Bring the big one', 'READY', 2),
          comment('c-t', 'Typed, no recording', 5),
        ],
      });

      expect(
        fixture.debugElement.queryAll(By.css('lib-audio-player'))
      ).toHaveLength(1);
    });

    it('reads a voice comment as text, so the existing row covers it unchanged', async () => {
      const { fixture } = await render({
        page: [voiceComment('c-v', 'Bring the big one', 'READY', 2)],
      });

      // The transcript **is** the body: same bubble, same order, same component.
      // That is the cheapest evidence section 3's decision was the right one.
      expect(bodies(fixture)).toEqual(['Bring the big one']);
    });

    it('says which kind of silence an empty body is', async () => {
      const waiting = await render({
        page: [voiceComment('c-v', '', 'PENDING', 2)],
      });
      expect(bodies(waiting.fixture)).toEqual(['list.comments.transcribing']);

      const never = await render({
        page: [voiceComment('c-v', '', 'FAILED', 2)],
      });
      // A recording nobody could transcribe is still a message somebody left, and
      // it still plays.
      expect(bodies(never.fixture)).toEqual(['list.comments.noTranscript']);
      expect(
        never.fixture.debugElement.query(By.css('lib-audio-player'))
      ).not.toBeNull();
    });

    it('downloads nothing until something is played', async () => {
      const fetched: string[] = [];
      const { fixture } = await render({
        page: [
          voiceComment('c-1', 'one', 'READY', 3),
          voiceComment('c-2', 'two', 'READY', 2),
          voiceComment('c-3', 'three', 'READY', 1),
        ],
        audioUrl: async (id) => {
          fetched.push(id);
          return `blob:${id}`;
        },
      });

      // Three players drawn, and nothing asked for. The length on each row comes
      // from the comment rather than from the file, which is what lets the row be
      // correct before anything exists.
      expect(
        fixture.debugElement.queryAll(By.css('lib-audio-player'))
      ).toHaveLength(3);
      expect(fetched).toEqual([]);
    });
  });
  describe('when the line is gone (velista plan 0083)', () => {
    it('says another user deleted it, and closes when told', async () => {
      const { fixture, lines } = await render(NEWEST_FIRST, ['READ', 'WRITE']);
      // No history behind the sheet in a spec, so the close goes to the list.
      const router = TestBed.inject(Router) as unknown as {
        navigateByUrl: jest.Mock;
      };

      lines.deleteByOthers(LINE_ID);
      fixture.detectChanges();

      const text = fixture.nativeElement.textContent ?? '';
      expect(text).toContain('list.gone.byOthers');
      expect(
        fixture.debugElement.query(By.directive(CommentComposer))
      ).toBeNull();
      expect(router.navigateByUrl).not.toHaveBeenCalled();

      ([...fixture.nativeElement.querySelectorAll('button')] as HTMLElement[])
        .find((button) => button.textContent?.includes('list.gone.close'))
        ?.click();
      await fixture.whenStable();

      expect(lines.deletionOf(LINE_ID)).toBe('seen');
      expect(router.navigateByUrl).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * Let every pending promise settle.
 *
 * A press on send emits and returns; the sheet does the sending, and nothing in
 * the component tree is awaiting it. `whenStable` does not cover that, so the
 * queue is drained explicitly rather than by guessing at a number of microtasks.
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The composer instance, for the presses a template cannot make on its own. */
function componentOf(
  fixture: ComponentFixture<CommentsSheet>
): CommentComposer {
  return fixture.debugElement.query(By.directive(CommentComposer))
    .componentInstance as CommentComposer;
}

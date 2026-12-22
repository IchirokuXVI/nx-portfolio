import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BasketStore,
  COMMENT_SERVICE,
  LineStore,
  MemberNames,
  OperatorSettingsStore,
  REALTIME_CLIENT,
  SessionStore,
  type CommentServiceI,
  type RealtimeClientI,
} from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  VOICE_COMMENT_MAX_SECONDS,
  VOICE_COMMENT_WARN_SECONDS,
  type BasketCommentListRef,
  type BasketListRef,
  type BasketRow,
  type Comment,
  type CommentRowVm,
  type FailureCopy,
  type RecordedAudio,
} from '@portfolio/velista/models';
import {
  AudioRecorder,
  ConnectionState,
  onEdge,
  RECORDING_LIMITS,
  rowKeyOf,
  SheetNavigation,
  type RecordingLimits,
} from '@portfolio/velista/platform';
import {
  CommentComposer,
  CommentRow,
  FailureMessage,
  SheetShell,
} from '@portfolio/velista/ui';
import { rowCommentErrorKey } from '../basket-error-copy';
import { basketRowName } from '../basket-labels';
import { basketPath } from '../basket-paths';
import { rowCommentsPath } from './row-comments-path';

/** How many comments one read asks for, as `CommentsSheet` asks. */
const PAGE_SIZE = 50;

/** How far from the bottom still counts as at the newest comment, as in `CommentsSheet`. */
const AT_NEWEST_SLACK_PX = 32;

/**
 * The bubble that stands in for a voice comment while it uploads, as
 * `CommentsSheet` draws it: it never guesses at the words.
 */
const PENDING_ROW: CommentRowVm = {
  id: 'pending-voice-comment',
  author: null,
  body: '',
  recording: null,
  transcription: null,
  pending: true,
  createdAt: new Date(0),
  mine: true,
};

/** One line of the row the reader may read, and what its group is called. */
interface GroupMeta {
  readonly lineId: string;
  readonly listId: string;
  /** The list's name, the group's heading. */
  readonly name: string;
  readonly zoneId: string;
  /** The reader may add a comment to this line. */
  readonly canComment: boolean;
}

/** The list a comment goes to, and whether the sheet may still choose it by itself. */
interface Choice {
  readonly lineId: string | null;
  /** No second list was offered and no chosen list went, so far. */
  readonly auto: boolean;
}

/** What the sheet has read of one line's comments. */
interface GroupPages {
  readonly status: 'loading' | 'ready' | 'failed';
  /** Why the last read failed, or null. */
  readonly failure: FailureCopy | null;
  /**
   * The ids the first read answered, or null before it did. A comment shown that
   * is neither here nor in {@link earlier} was said after the sheet read the line.
   */
  readonly firstIds: ReadonlySet<string> | null;
  /** The entry's count when the first read answered. */
  readonly countAtRead: number | null;
  /** The pages "Earlier comments" read, newest first, as the wire answers. */
  readonly earlier: readonly Comment[];
  /** Where the next earlier page starts, or null when there is none. */
  readonly cursor: string | null;
  /** Whether "Earlier comments" was pressed at least once. */
  readonly readEarlier: boolean;
  readonly loadingEarlier: boolean;
}

/** One group, as it is drawn. */
interface DrawnGroup {
  readonly lineId: string;
  readonly name: string;
  readonly headingId: string;
  /** The comments of the line, or null before a read gives a number. */
  readonly count: number | null;
  /** The line left the row while the sheet was open. */
  readonly gone: boolean;
  readonly status: GroupPages['status'];
  readonly failure: FailureCopy | null;
  /** Oldest first, so each group reads downwards to its newest comment. */
  readonly comments: readonly CommentRowVm[];
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
}

/**
 * The comments of one basket row (velista `0212`): every line of the row the
 * reader can read, one group per line, grouped by list, and a composer that adds
 * a comment to the list the person chooses.
 *
 * ## Why not `CommentsSheet`
 *
 * That sheet is one line, and it reads its zone and list from the route, which a
 * basket's routes do not have. This one reads the row from `BasketStore` and the
 * lists from the basket: a served entry names its list in `lists`, an entry the
 * reader only reads names it in `commentLists` (backend `0281`). Any other entry
 * gets no group, no request, and one quiet line that names nothing.
 *
 * ## Each line keeps its first page in `LineStore`, and its earlier pages here
 *
 * The first page is recorded as `CommentsSheet` records it, so the line store's
 * upsert puts `comment.added` and `comment.updated` into the group while the sheet
 * holds the zone's room. The pages "Earlier comments" reads stay in this sheet:
 * `recordComments` replaces the page and records its length as the line's count,
 * and a merged list would be a count the line store never read.
 *
 * ## A guest is asked nothing
 *
 * Comments need an account. A guest who types the URL sees one line and Close,
 * and the sheet makes no request and joins no room.
 */
@Component({
  selector: 'lib-row-comments-sheet',
  imports: [
    FailureMessage,
    RokuTranslatorPipe,
    CommentComposer,
    CommentRow,
    SheetShell,
  ],
  templateUrl: './row-comments-sheet.html',
  styleUrl: './row-comments-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'onDocumentEscape($event)' },
  // The composer's recorder with the comment cap on it, as `CommentsSheet`
  // provides it: leaving the sheet releases the microphone.
  providers: [
    AudioRecorder,
    {
      provide: RECORDING_LIMITS,
      useValue: {
        warnAtSeconds: VOICE_COMMENT_WARN_SECONDS,
        maxSeconds: VOICE_COMMENT_MAX_SECONDS,
      } satisfies RecordingLimits,
    },
  ],
})
export class RowCommentsSheet {
  private readonly _store = inject(BasketStore);
  private readonly _comments = inject<CommentServiceI>(COMMENT_SERVICE);
  private readonly _lines = inject(LineStore);
  private readonly _names = inject(MemberNames);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _connection = inject(ConnectionState);
  private readonly _session = inject(SessionStore);
  private readonly _operator = inject(OperatorSettingsStore);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);
  private readonly _rowKey = rowKeyOf(inject(ActivatedRoute));
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _injector = inject(Injector);

  private readonly _shell = viewChild.required(SheetShell);
  private readonly _composer = viewChild(CommentComposer);

  /** Whether the composer offers its microphone, as `CommentsSheet` decides it. */
  protected readonly voiceOffered = computed(
    () => this._operator.settings()?.features.transcription === true
  );

  /**
   * The row, read live, by its key and then by any entry's line id. When the
   * key's own line was deleted, no row names it any more, but the row is still
   * there under the key of its next line: it is found by the lines it held a
   * moment ago, so the sheet follows it and draws the gone line's message
   * rather than closing over a row that stayed.
   */
  protected readonly row = linkedSignal<
    { byKey: BasketRow | null; rows: readonly BasketRow[] },
    BasketRow | null
  >({
    // The rows too, so a later change while the key finds nothing is seen.
    source: () => ({
      byKey: this._store.rowFor(this._rowKey()),
      rows: this._store.rows(),
    }),
    computation: ({ byKey }, previous) => {
      if (byKey !== null || previous?.value == null) {
        return byKey;
      }
      for (const entry of previous.value.entries) {
        const moved = this._store.rowFor(entry.lineId);
        if (moved !== null) {
          return moved;
        }
      }
      return null;
    },
  });

  /** The basket is read and the reader is known, so the sheet can decide. */
  protected readonly ready = computed(
    () => this._store.state() === 'ready' && this._store.me() !== null
  );

  /** A guest participant: comments need an account (target state 2). */
  protected readonly guest = computed(() => this._store.me()?.kind === 'GUEST');

  /** The title's name: the row as the basket draws it, kept when the row goes. */
  protected readonly rowName = linkedSignal<BasketRow | null, string>({
    source: this.row,
    computation: (row, previous) =>
      row === null
        ? (previous?.value ?? '')
        : basketRowName(
            row,
            this._store.products(),
            this._translator,
            this._locale()
          ),
  });

  /** Every readable line the sheet has seen, in the order the groups are drawn. */
  private readonly _known = signal<readonly GroupMeta[]>([]);

  /** What the sheet has read of each line, by line id. */
  private readonly _pages = signal<ReadonlyMap<string, GroupPages>>(new Map());

  /** The readable lines the row holds now. */
  private readonly _live = computed<readonly GroupMeta[]>(() => {
    const row = this.row();
    return row === null
      ? []
      : readableOf(
          row,
          this._store.lists(),
          this._store.basket()?.commentLists ?? []
        );
  });

  /** Lines that left the row while the sheet was open (target state 11). */
  private readonly _gone = computed<ReadonlySet<string>>(() => {
    if (this.row() === null) {
      return new Set();
    }
    const live = new Set(this._live().map((meta) => meta.lineId));
    return new Set(
      this._known()
        .map((meta) => meta.lineId)
        .filter((lineId) => !live.has(lineId))
    );
  });

  /** The entries of the row the reader cannot read, counted and never named. */
  protected readonly others = computed(
    () =>
      this.row()?.entries.filter(
        (entry) => entry.listId === null && entry.commentListId === null
      ).length ?? 0
  );

  /** The line a voice comment is on its way to, while it uploads. */
  private readonly _voiceTo = signal<string | null>(null);

  protected readonly groups = computed<readonly DrawnGroup[]>(() => {
    const gone = this._gone();
    const pages = this._pages();
    const me = this._session.userId();
    const voiceTo = this._voiceTo();
    const entries = this.row()?.entries ?? [];

    return this._known().map((meta) => {
      const read = pages.get(meta.lineId);
      const first = this._lines.commentsOf(meta.lineId) ?? [];
      const merged = mergedComments(first, read?.earlier ?? []);
      const rows = merged
        .map((comment) => ({
          id: comment.id,
          author: this._names.nameOf(meta.zoneId, comment.authorUserId),
          body: comment.body,
          recording:
            comment.recording === null
              ? null
              : {
                  src: comment.id,
                  durationSeconds: comment.recording.durationSeconds,
                },
          transcription: comment.transcription,
          pending: false,
          createdAt: comment.createdAt,
          mine: comment.authorUserId === me,
        }))
        .reverse();
      const entryCount =
        entries.find((entry) => entry.lineId === meta.lineId)?.commentCount ??
        null;
      return {
        lineId: meta.lineId,
        name: meta.name,
        headingId: `row-comments-group-${meta.lineId}`,
        count: gone.has(meta.lineId) ? null : countOf(entryCount, read, merged),
        gone: gone.has(meta.lineId),
        status: read?.status ?? 'loading',
        failure: read?.failure ?? null,
        comments: voiceTo === meta.lineId ? [...rows, PENDING_ROW] : rows,
        hasEarlier: (read?.cursor ?? null) !== null,
        loadingEarlier: read?.loadingEarlier ?? false,
      };
    });
  });

  /** The lists the reader may comment on, one chip each (target state 8). */
  protected readonly options = computed<readonly GroupMeta[]>(() => {
    const gone = this._gone();
    return this._known().filter(
      (meta) => meta.canComment && !gone.has(meta.lineId)
    );
  });

  /**
   * The list a comment goes to, and whether the sheet may still choose it by
   * itself. A comment never goes to a list the person did not see named as the
   * target (target state 11):
   *
   * - A row that has offered one list and never more chooses it with no press,
   *   and draws it as words.
   * - A chosen list that goes clears the choice, and nothing is chosen in its
   *   place, even when one list is left: the person presses its chip.
   * - Once a second list was offered, the sheet never chooses by itself again.
   *   Two lists that drop to one before any press leave nothing chosen, since
   *   the one left was never named as the target.
   * - A list that goes and was not the chosen one leaves the choice as it was.
   */
  private readonly _choice = linkedSignal<readonly GroupMeta[], Choice>({
    source: this.options,
    computation: (options, previous) => {
      const held = previous?.value ?? { lineId: null, auto: true };
      const auto = held.auto && options.length <= 1;
      if (held.lineId !== null) {
        return options.some((meta) => meta.lineId === held.lineId)
          ? { lineId: held.lineId, auto }
          : { lineId: null, auto: false };
      }
      return auto && options.length === 1
        ? { lineId: options[0].lineId, auto }
        : { lineId: null, auto };
    },
  });

  /** The chosen line, or null while Send waits for a press. */
  protected readonly chosen = computed(() => this._choice().lineId);

  /**
   * The one list chosen by itself, drawn as words. Otherwise every list is a
   * chip, also a single one, so the person can choose it and the chip they
   * pressed stays where their focus is.
   */
  protected readonly choiceAsWords = computed(
    () => this._choice().auto && this.options().length === 1
  );

  /**
   * The composer, once drawn, stays drawn while the sheet lives, so a list that
   * goes and comes back, or a right to comment that is lost and regained, never
   * throws away the words typed or the recording running. A sheet that never had
   * a list to comment on draws none.
   */
  protected readonly composerKept = linkedSignal<boolean, boolean>({
    source: () => this.options().length > 0,
    computation: (offered, previous) => offered || (previous?.value ?? false),
  });

  /**
   * Why Send is off, or null when a list is chosen: "Choose a list first" while
   * lists are offered, and the read only sentence once none is left.
   */
  protected readonly blockedHint = computed<string | null>(() =>
    this.chosen() === null
      ? this._translator.t(this._blockedKey(), undefined, this._locale())
      : null
  );

  protected readonly sending = signal(false);
  protected readonly failure = signal<FailureCopy | null>(null);

  /** The failure the composer draws for a voice comment, until a list is chosen again. */
  private _voiceFailure: FailureCopy | null = null;

  private _left = false;
  private readonly _following = signal(false);
  private _focusDecided = false;

  /** The line of the chip that held focus just before the chips last changed. */
  private _focusedChip: string | null = null;

  /**
   * Whether the person is at the newest comment. A plain field, as in
   * `CommentsSheet`: a signal would run the scroll effect on every scroll and
   * pull a person reading further up back down.
   */
  private _atNewest = true;

  /**
   * A sent comment to bring into view, by line id, for a line the line store
   * held nothing for: kept until a read of that line answers with it.
   */
  private readonly _reveal = new Map<string, string>();

  /** The zone rooms this sheet holds, by zone id, with their leave. */
  private readonly _rooms = new Map<string, () => void>();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this._left = true;
      for (const leave of this._rooms.values()) {
        leave();
      }
      this._rooms.clear();
    });

    // New readable lines become groups and are read; the guest test comes first,
    // so a guest's sheet makes no request and joins no room.
    effect(() => {
      if (!this.ready() || this.guest()) {
        return;
      }
      const live = this._live();
      untracked(() => this._absorb(live));
    });

    // Which chip holds focus, read when the chips change and before the render
    // removes any: a component's effect runs ahead of its template.
    effect(() => {
      this.options();
      this.choiceAsWords();
      untracked(() => {
        const active = this._host.nativeElement.ownerDocument.activeElement;
        this._focusedChip =
          active instanceof HTMLElement &&
          this._host.nativeElement.contains(active)
            ? active.getAttribute('data-chip-line')
            : null;
      });
    });

    // A chip that went while it held focus takes the focus with it, and the
    // page would get it. Focus goes to the chip that takes the tab, else to the
    // panel, and never to the field: typing is the person's to start. A chip
    // that went without the focus moves nothing, so a person whose focus is on
    // nothing after a tap on a comment's words keeps it there.
    afterRenderEffect(() => {
      const drawn = this.choiceAsWords()
        ? []
        : this.options().map((meta) => meta.lineId);
      const focused = this._focusedChip;
      if (focused === null || drawn.includes(focused)) {
        return;
      }
      this._focusedChip = null;
      const doc = this._host.nativeElement.ownerDocument;
      const active = doc.activeElement;
      if (
        this._left ||
        (active !== null && active !== doc.body && active.isConnected)
      ) {
        return;
      }
      const stop = this._host.nativeElement.querySelector<HTMLElement>(
        '[role="radio"][tabindex="0"]'
      );
      if (stop === null) {
        this._keepFocus();
      } else {
        stop.focus();
      }
    });

    // The sheet opens at the newest comments and stays there while comments
    // arrive, unless the person scrolled up to read older ones, as
    // `CommentsSheet` does. The groups are read so the effect runs again when a
    // read answers or somebody says something.
    afterRenderEffect(() => {
      this.groups();
      if (!this.ready() || !this._atNewest) {
        return;
      }
      const body = this._shell().body().nativeElement;
      body.scrollTop = body.scrollHeight;
    });

    // A row whose key moved is followed in place, as the row's other sheets do.
    effect(() => {
      const row = this.row();
      if (row === null || this._left || this._following()) {
        return;
      }
      if (row.rowKey === this._rowKey()) {
        return;
      }
      untracked(() => void this._follow(row.rowKey));
    });

    // A refusal is about the list it came from, so it goes when the chosen list does,
    // and the recording can be sent to the next one (plan 0228).
    effect(() => {
      this.chosen();
      untracked(() => this._freeRecording());
    });

    // The row left the basket: the sheet closes to its fallback.
    effect(() => {
      if (
        this._left ||
        this._following() ||
        this._store.state() !== 'ready' ||
        this.row() !== null
      ) {
        return;
      }
      untracked(() => void this.dismiss());
    });

    // A comment said while the socket was down never arrived (velista `0169`):
    // each group's first page is read again, and its earlier pages are kept.
    onEdge(this._realtime.reconnects, () => {
      for (const [lineId, read] of this._pages()) {
        if (read.firstIds !== null && !this._gone().has(lineId)) {
          void this._readFirst(lineId, true);
        }
      }
    });

    // A lost connection that came back is the same catch up (velista `0214`), and a
    // group whose first read failed while it was down is read again through its own
    // Try again.
    onEdge(this._connection.recoveries, () => {
      for (const [lineId, read] of this._pages()) {
        if (this._gone().has(lineId)) {
          continue;
        }
        if (read.firstIds !== null) {
          void this._readFirst(lineId, true);
        } else if (read.status === 'failed') {
          this.retry(lineId);
        }
      }
    });

    // Where focus goes is decided once, at the first render after the sheet is
    // ready, whatever the hint is then: a second list that appears later never
    // moves focus. With several lists and none chosen it goes to the choice, after
    // the shell's own focus on the panel, and only while nothing else holds it.
    afterRenderEffect(() => {
      if (this._focusDecided || !this.ready()) {
        return;
      }
      this._focusDecided = true;
      if (
        untracked(this.options).length === 0 ||
        untracked(this.chosen) !== null
      ) {
        return;
      }
      setTimeout(() => {
        const host = this._host.nativeElement;
        const active = host.ownerDocument.activeElement;
        const panel = host.querySelector('[role="dialog"]');
        if (
          this._left ||
          (active !== null &&
            active !== host.ownerDocument.body &&
            active !== panel)
        ) {
          return;
        }
        host
          .querySelector<HTMLElement>('[role="radio"][tabindex="0"]')
          ?.focus();
      });
    });
  }

  /** Fetch one comment's recording, for the player in its row. */
  readonly loadAudio = (commentId: string): Promise<string> =>
    this._comments.commentAudioUrl(commentId);

  /**
   * Follow the scrollbar, so a person who went up to read an older comment is
   * not pulled back down when the next one lands.
   */
  trackPosition(): void {
    const body = this._shell().body().nativeElement;
    const fromBottom = body.scrollHeight - body.scrollTop - body.clientHeight;
    this._atNewest = fromBottom <= AT_NEWEST_SLACK_PX;
  }

  /** A chip pressed, or reached by the arrow keys. */
  protected choose(lineId: string): void {
    this._choice.set({ lineId, auto: false });
  }

  /** The arrow keys, Home and End move along the chips and choose, as a radio group. */
  protected onChipKeydown(event: KeyboardEvent, lineId: string): void {
    const options = this.options();
    const at = options.findIndex((meta) => meta.lineId === lineId);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (at + 1) % options.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (at - 1 + options.length) % options.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = options.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = options[next];
    this.choose(target.lineId);
    this._host.nativeElement
      .querySelector<HTMLElement>(`[data-chip-line="${target.lineId}"]`)
      ?.focus();
  }

  /** The chip that takes the tab: the chosen one, else the first. */
  protected tabStop(lineId: string): boolean {
    const chosen = this.chosen();
    return chosen === null
      ? this.options()[0]?.lineId === lineId
      : chosen === lineId;
  }

  async send(body: string): Promise<void> {
    const lineId = this.chosen();
    if (lineId === null) {
      return;
    }
    this.sending.set(true);
    this.failure.set(null);
    try {
      const comment = await this._comments.addComment(lineId, body);
      this._landed(comment);
    } catch (error) {
      this.failure.set(rowCommentErrorKey(error));
    } finally {
      this.sending.set(false);
    }
  }

  /**
   * Send a recording, as `CommentsSheet` sends one: a pending bubble in the chosen
   * group while it uploads, and a failure that keeps the recording in the composer.
   */
  async sendVoice(recording: RecordedAudio): Promise<void> {
    const lineId = this.chosen();
    if (lineId === null) {
      // Never sent anywhere by itself: the recording stays in the composer, and
      // Send again sends it once a list is chosen. The composer's hint already
      // says why, so no error says it a second time.
      this._composer()?.keepUnsent();
      return;
    }
    this.sending.set(true);
    this._voiceTo.set(lineId);
    this.failure.set(null);
    this._voiceFailure = null;
    try {
      const comment = await this._comments.addVoiceComment(
        lineId,
        recording.blob,
        recording.durationSeconds
      );
      this._landed(comment);
      this._composer()?.clear();
    } catch (error) {
      const copy = rowCommentErrorKey(error);
      if (copy.kind === 'refused' && this.chosen() !== lineId) {
        // Another list was chosen while it uploaded: the refusal is said by the
        // sheet, and the composer keeps the recording for the list chosen now.
        this.failure.set(copy);
        this._composer()?.keepUnsent();
        return;
      }
      this._voiceFailure = copy;
      this._composer()?.reportError(copy);
    } finally {
      this._voiceTo.set(null);
      this.sending.set(false);
    }
  }

  /**
   * Offer a recording whose send failed to the list chosen now. Only over a failure
   * of a send: a recording the composer itself found too big stays refused.
   */
  private _freeRecording(): void {
    const composer = this._composer();
    if (
      this._voiceFailure !== null &&
      composer?.failure() === this._voiceFailure &&
      composer.hasHeldRecording()
    ) {
      composer.keepUnsent();
    }
    this._voiceFailure = null;
  }

  /** "Earlier comments": that line's next page, added above the loaded ones. */
  async earlier(lineId: string): Promise<void> {
    const read = this._pages().get(lineId);
    if (read === undefined || read.cursor === null || read.loadingEarlier) {
      return;
    }
    const active = this._host.nativeElement.ownerDocument.activeElement;
    const pressedWithFocus =
      active instanceof HTMLElement && active.matches('.earlier');
    this._setPages(lineId, { ...read, loadingEarlier: true, failure: null });
    const body = this._shell().body().nativeElement;
    const fromBottom = body.scrollHeight - body.scrollTop;
    try {
      const page = await this._comments.listComments(lineId, {
        cursor: read.cursor,
        limit: PAGE_SIZE,
      });
      const now = this._pages().get(lineId) ?? read;
      this._setPages(lineId, {
        ...now,
        earlier: uniqueById([...now.earlier, ...page.items]),
        cursor: page.nextCursor,
        readEarlier: true,
        loadingEarlier: false,
      });
      // What the person was reading stays where it was: the page grows above it.
      afterNextRender(
        () => {
          body.scrollTop = Math.max(0, body.scrollHeight - fromBottom);
          // The last page took the button away, and its focus with it: focus
          // goes back to the panel, so Escape and Tab still reach the sheet.
          if (pressedWithFocus) {
            this._keepFocus();
          }
        },
        { injector: this._injector }
      );
    } catch (error) {
      const now = this._pages().get(lineId) ?? read;
      this._setPages(lineId, {
        ...now,
        loadingEarlier: false,
        failure: rowCommentErrorKey(error, 'comments.read'),
      });
    }
  }

  /** A group whose first read failed, read again. */
  protected retry(lineId: string): void {
    // Try again removes itself while the group reads, so focus goes back to the
    // panel rather than to the page.
    afterNextRender(() => this._keepFocus(), {
      injector: this._injector,
    });
    void this._readFirst(lineId);
  }

  /**
   * Escape on a page whose focus fell out of the panel. The shell hears Escape
   * on its own element only, so a control that removed itself while it held
   * focus would leave the sheet deaf to it; the sheet puts focus back where it
   * can, and this answers the cases it cannot foresee.
   */
  protected onDocumentEscape(event: Event): void {
    // An overlay that already answered Escape keeps the sheet open.
    if (event.defaultPrevented) {
      return;
    }
    const doc = this._host.nativeElement.ownerDocument;
    const active = doc.activeElement;
    if (active === null || active === doc.body) {
      this._shell().requestDismiss();
    }
  }

  /**
   * Put focus on the panel when the control that held it went. The shell's trap
   * answers Tab and Shift+Tab from the panel, which it does not from an element
   * outside its list of controls. Only while focus is on nothing, so a person who
   * moved on keeps where they went.
   */
  private _keepFocus(): void {
    const doc = this._host.nativeElement.ownerDocument;
    const active = doc.activeElement;
    if (
      this._left ||
      (active !== null && active !== doc.body && active.isConnected)
    ) {
      return;
    }
    // `focusPanel` focuses without `preventScroll`. The scrolling body sits
    // inside the panel, so the panel's focus cannot move it, but the position is
    // put back anyway so what the person was reading stays in place.
    const body = this._shell().body().nativeElement;
    const top = body.scrollTop;
    this._shell().focusPanel();
    body.scrollTop = top;
  }

  /** Cancel, Close, Escape, the scrim and the back button: back to the basket. */
  async dismiss(): Promise<void> {
    if (this._left) {
      return;
    }
    this._left = true;
    await this._sheet.dismiss(
      basketPath(this._locale(), this._basePath, this._store.address())
    );
  }

  /** New readable lines join the groups, are read, and their zones are joined. */
  private _absorb(live: readonly GroupMeta[]): void {
    const known = this._known();
    const byLine = new Map(live.map((meta) => [meta.lineId, meta]));
    const fresh = live.filter(
      (meta) => !known.some((held) => held.lineId === meta.lineId)
    );
    this._known.set([
      ...known.map((held) => byLine.get(held.lineId) ?? held),
      ...fresh,
    ]);
    for (const meta of fresh) {
      this._join(meta.zoneId);
      void this._readFirst(meta.lineId);
    }
  }

  /** Join a zone's room once, and learn its members' names. */
  private _join(zoneId: string): void {
    if (this._rooms.has(zoneId)) {
      return;
    }
    this._rooms.set(zoneId, this._realtime.subscribeZone(zoneId));
    void this._names.ensure(zoneId);
  }

  /**
   * Read a line's first page and record it as `CommentsSheet` records it, keeping
   * whatever landed meanwhile. On a reread, comments the new page no longer holds
   * move to the earlier pages, so nothing read leaves the screen.
   */
  private async _readFirst(lineId: string, quiet = false): Promise<void> {
    const prior = this._pages().get(lineId);
    if (!quiet) {
      this._setPages(lineId, {
        ...(prior ?? emptyPages()),
        status: prior?.status === 'ready' ? 'ready' : 'loading',
        failure: null,
      });
    }
    const held = this._lines.commentsOf(lineId) ?? [];
    const before = new Set(held);
    try {
      const page = await this._comments.listComments(lineId, {
        limit: PAGE_SIZE,
      });
      if (this._left) {
        return;
      }
      const landed = (this._lines.commentsOf(lineId) ?? []).filter(
        (comment) => !before.has(comment)
      );
      const recorded = keepLanded(page.items, landed);
      this._lines.recordComments(lineId, recorded);

      const now = this._pages().get(lineId) ?? prior ?? emptyPages();
      if (now.firstIds === null) {
        const entry = this.row()?.entries.find((one) => one.lineId === lineId);
        this._setPages(lineId, {
          ...now,
          status: 'ready',
          failure: null,
          firstIds: new Set(page.items.map((comment) => comment.id)),
          countAtRead: entry?.commentCount ?? null,
          cursor: now.readEarlier ? now.cursor : page.nextCursor,
        });
      } else {
        const kept = new Set(recorded.map((comment) => comment.id));
        const dropped = held.filter((comment) => !kept.has(comment.id));
        this._setPages(lineId, {
          ...now,
          status: 'ready',
          failure: null,
          earlier: uniqueById([...dropped, ...now.earlier]),
          cursor: now.readEarlier ? now.cursor : page.nextCursor,
        });
      }
      // A read that started before the send can answer without the comment;
      // the reread the send started still brings it.
      const reveal = this._reveal.get(lineId);
      if (
        reveal !== undefined &&
        recorded.some((comment) => comment.id === reveal)
      ) {
        this._reveal.delete(lineId);
        this._bringIntoView(reveal);
      }
    } catch (error) {
      if (quiet || this._left) {
        return;
      }
      const now = this._pages().get(lineId) ?? emptyPages();
      this._setPages(lineId, {
        ...now,
        status: now.firstIds === null ? 'failed' : 'ready',
        failure: rowCommentErrorKey(error, 'comments.read'),
      });
    }
  }

  /** Why Send is off with no list chosen, as a key. */
  private _blockedKey(): string {
    return this.options().length > 0
      ? 'basket.rowComments.chooseFirst'
      : 'list.comments.readOnly';
  }

  /**
   * A comment the reader sent: into its group, and into view.
   *
   * The sent comment is shown, which wins over staying at the end. A person at
   * the newest first goes to the end, then the comment is brought into view, and
   * where that leaves the view decides whether the sheet still follows: a
   * comment in the last group, or one shown with the end still in view, keeps
   * it following; one in an upper group that moves the view away from the end
   * stops it, as a scroll up would. Decided here and not by the scroll event a
   * browser fires a frame later, so a comment that lands before that event,
   * the sender's own one on the socket included, never pulls the view back to
   * the end over the comment just sent.
   */
  private _landed(comment: Comment): void {
    // The same upsert `comment.added` makes, since the comment arrives twice.
    this._lines.addComment(comment);
    if (this._lines.commentsOf(comment.lineId) === undefined) {
      // The line store holds nothing for the line, because its first read
      // failed or has not answered yet: the group is read again, which brings
      // the comment with it, and the comment is brought into view once a read
      // of the line answers, this one or a later Try again.
      this._reveal.set(comment.lineId, comment.id);
      void this._readFirst(comment.lineId);
      return;
    }
    this._bringIntoView(comment.id);
  }

  /**
   * After the next render: to the end for a person at the newest, then the
   * comment into view, then the position read, as {@link _landed} explains.
   */
  private _bringIntoView(commentId: string): void {
    afterNextRender(
      () => {
        if (this._left) {
          return;
        }
        const body = this._shell().body().nativeElement;
        if (this._atNewest) {
          body.scrollTop = body.scrollHeight;
        }
        this._host.nativeElement
          .querySelector<HTMLElement>(`[data-comment-id="${commentId}"]`)
          ?.scrollIntoView?.({ block: 'nearest' });
        this.trackPosition();
      },
      { injector: this._injector }
    );
  }

  private _setPages(lineId: string, pages: GroupPages): void {
    this._pages.update((current) => new Map(current).set(lineId, pages));
  }

  private async _follow(rowKey: string): Promise<void> {
    this._following.set(true);
    await this._sheet.leaveTo(
      rowCommentsPath(
        this._locale(),
        this._basePath,
        this._store.address(),
        rowKey
      )
    );
    this._following.set(false);
  }
}

/**
 * The readable lines of a row, in the order the groups are drawn: the served
 * ones in the row's order, then the ones the reader only reads in the order of
 * `commentLists` (target state 4).
 */
function readableOf(
  row: BasketRow,
  lists: ReadonlyMap<string, BasketListRef>,
  commentLists: readonly BasketCommentListRef[]
): GroupMeta[] {
  const served: GroupMeta[] = [];
  for (const entry of row.entries) {
    const ref = entry.listId === null ? undefined : lists.get(entry.listId);
    if (ref !== undefined) {
      served.push({
        lineId: entry.lineId,
        listId: ref.listId,
        name: ref.name,
        zoneId: ref.zoneId,
        canComment: entry.canWrite,
      });
    }
  }
  const readOnly: GroupMeta[] = [];
  for (const ref of commentLists) {
    for (const entry of row.entries) {
      if (entry.listId === null && entry.commentListId === ref.listId) {
        readOnly.push({
          lineId: entry.lineId,
          listId: ref.listId,
          name: ref.name,
          zoneId: ref.zoneId,
          canComment: ref.canComment,
        });
      }
    }
  }
  return [...served, ...readOnly];
}

function emptyPages(): GroupPages {
  return {
    status: 'loading',
    failure: null,
    firstIds: null,
    countAtRead: null,
    earlier: [],
    cursor: null,
    readEarlier: false,
    loadingEarlier: false,
  };
}

/**
 * A group's number: never under what the basket last said, nor under what is
 * on screen, and one more for each comment said since the sheet read the line.
 * The basket's own count stays the last basket read's (velista `0211`).
 */
function countOf(
  entryCount: number | null,
  read: GroupPages | undefined,
  shown: readonly Comment[]
): number | null {
  if (read === undefined || read.firstIds === null) {
    return entryCount;
  }
  const firstIds = read.firstIds;
  const older = new Set(read.earlier.map((comment) => comment.id));
  const said = shown.filter(
    (comment) => !firstIds.has(comment.id) && !older.has(comment.id)
  ).length;
  return Math.max(
    entryCount ?? 0,
    (read.countAtRead ?? 0) + said,
    shown.length
  );
}

/**
 * The first page and the earlier ones as one list, newest first. The first page
 * wins on a duplicate, since the line store holds the later write of a comment (a
 * transcript), and the order is by time so an updated old comment stays in place.
 */
function mergedComments(
  first: readonly Comment[],
  earlier: readonly Comment[]
): readonly Comment[] {
  return uniqueById([...first, ...earlier]).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
  );
}

function uniqueById(comments: readonly Comment[]): Comment[] {
  const seen = new Set<string>();
  return comments.filter((comment) => {
    if (seen.has(comment.id)) {
      return false;
    }
    seen.add(comment.id);
    return true;
  });
}

/**
 * A read's answer with the comments that landed while it was in flight laid over
 * it, as `CommentsSheet` lays them.
 */
function keepLanded(
  read: readonly Comment[],
  landed: readonly Comment[]
): readonly Comment[] {
  if (landed.length === 0) {
    return read;
  }
  const byId = new Map(landed.map((comment) => [comment.id, comment]));
  const answered = new Set(read.map((comment) => comment.id));
  return [
    ...landed.filter((comment) => !answered.has(comment.id)),
    ...read.map((comment) => byId.get(comment.id) ?? comment),
  ];
}

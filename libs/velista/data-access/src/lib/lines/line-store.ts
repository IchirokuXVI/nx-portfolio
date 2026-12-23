import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  addAmount,
  addMayMeetLine,
  addMayMeetProduct,
  AUTOMATIC_REMINDER,
  compareLineOrder,
  joinedNow,
  joinsList,
  LINE_QUANTITY_MIN,
  LINE_UNIT_FALLBACK,
  LINES_PAGE_SIZE,
  reminderAfter,
  sameEstimate,
  SETTLEMENTS_PAGE_SIZE,
  type AbsorbedExtra,
  type AddLineOptions,
  type AddOutcome,
  type Comment,
  type Line,
  type LineApprovalStatus,
  type LineReminderChange,
  type LineSettlement,
  type LineUnit,
  type Page,
  type PieceEstimate,
  type SettleLineOptions,
  type SettlementOutcome,
} from '@portfolio/velista/models';
import { ConnectionState, onEdge } from '@portfolio/velista/platform';
import { GatewayError } from '../errors';
import type { ListOperation } from '../lists/list-error-copy';
import {
  listWritesPage,
  Mutations,
  overlayKey,
  type DroppedWriteDraft,
  type Overlay,
} from '../mutations';
import {
  REALTIME_CLIENT,
  type RealtimeClientI,
} from '../realtime/realtime-client';
import type { RealtimeEvent } from '../realtime/realtime-events';
import {
  LINE_SERVICE,
  type LineAddResult,
  type LineServiceI,
  type LineUpdateResult,
} from './line-service';

/** An add's answer, as {@link LineStore.addLine} hands it on. */
function added(answer: LineAddResult): LineAddOutcome {
  return {
    state: 'added',
    line: answer.line,
    // From the outcome, so the pages that read `merged` agree with it.
    merged: answer.outcome !== 'created',
    outcome: answer.outcome,
    alreadyOnList: answer.alreadyOnList,
    // Only a raise took anything into the ask (velista `0208`, target state 16).
    extra: answer.outcome === 'raised' ? (answer.extra ?? null) : null,
  };
}

/**
 * What {@link LineStore.updateLine} answers.
 *
 * The line and the absorbed id on success, because a confirmed merge can answer a
 * different line than the one edited and the caller has to follow it (velista plan
 * 0083, section 5). The error on failure, because a merge refusal carries the facts its
 * question is built from, and a bare `'failed'` would have thrown them away.
 */
/**
 * How this client learned that a line is gone (velista plan 0083).
 *
 * `mine` is a delete or a merge this client made, `others` is a `line.deleted` event for
 * a line this client did not remove itself, and `seen` is either of those after the
 * reader has been told. A sheet about the line reads it to decide whether to close
 * quietly or to say what happened first.
 */
export type LineDeletion = 'mine' | 'others' | 'seen';

export type LineUpdateOutcome =
  | ({ readonly state: 'succeeded' | 'overwritten' } & LineUpdateResult)
  | { readonly state: 'failed'; readonly error: unknown };

/** How one list's lines are loading. Per list, since two can be open in a session. */
export type LineLoadState = 'idle' | 'loading' | 'loaded' | 'failed';

/**
 * What `LineStore.addLine` came to (velista `0170`): the line, and whether it was one
 * the list already held, raised rather than made; or the failure, whose error a
 * refusal that asks which line carries.
 */
export type LineAddOutcome =
  | {
      readonly state: 'added';
      readonly line: Line;
      readonly merged: boolean;
      /**
       * What the add did (backend `0260`). With `alreadyOnList` nothing changed:
       * {@link alreadyOnList} names every line the add met, and the page shows them.
       */
      readonly outcome: AddOutcome;
      readonly alreadyOnList: readonly Line[];
      /**
       * What a `raised` add sent with `reportExtra` took into the ask (backend
       * `0276`, velista `0208`), or null: not a raise, no report asked for, or one
       * this build cannot read.
       */
      readonly extra: AbsorbedExtra | null;
    }
  | { readonly state: 'failed'; readonly error: unknown };

/** How a pending write on one line is going. Mirrors `LineWriteState` in `models`. */
export type LineWriteOutcome = 'pending' | 'failed' | 'overwritten';

/**
 * How one write of a line ended, with the error it was refused or lost with (plan
 * 0228). `error` is set only on a failure, and is null there when nothing was sent.
 */
export interface LineWriteResult {
  readonly state: 'succeeded' | 'failed' | 'overwritten';
  readonly error?: unknown;
}

/** {@link LineWriteResult} of a raise that asked for the report of the extra. */
export interface LineRaiseResult extends LineWriteResult {
  readonly extra: AbsorbedExtra | null;
  readonly quantity: number | null;
}

/** What "Count the extra" came to. `error` is set only on a failure (plan 0228). */
export interface LineCountResult {
  readonly state: 'counted' | 'stale' | 'failed';
  readonly error?: unknown;
}

/** A write the store is holding a visible state for, keyed by line. */
export interface LineWriteNote {
  readonly outcome: LineWriteOutcome;
  /** What the write failed with, for the row's words (plan 0228). Null otherwise. */
  readonly error: unknown;
  /**
   * What was being done, which decides the words of a refusal: a refused approval is a
   * role that changed, and not a caller who may only read. Absent is `lines.write`.
   */
  readonly operation?: ListOperation;
  /** Who overwrote it, when the store could resolve them. Null otherwise. */
  readonly byUserId: string | null;
}

/**
 * The lines of each list: the cache, the realtime events, and **the optimistic overlay**.
 *
 * ## Why it is here and not in `feature-lists`
 *
 * `ListStore`'s reason, one level down and with more force. A store owned by a feature
 * library is destroyed on navigation, and the comment sheet is a **route** over this
 * page: opening one would leave the list room, throw every line away and refetch, on a
 * screen whose whole design is about being usable on bad signal.
 *
 * ## The overlay, finally used
 *
 * Plan 0004 section 7.2 designed the overlay and the version reconciliation and no
 * screen had needed either. Every write here is optimistic: the row changes on the
 * frame the thumb lifts and the request goes out behind it. Three endings, and the
 * reconciliation happens **once, here**, rather than in every component that draws a
 * row. That is the entire argument for a store rather than component state.
 *
 * ## Identity on an optimistic add
 *
 * A row created locally has no server id, so the `line.added` event that echoes it back
 * cannot be matched by id and would draw a second row. The add is therefore keyed by a
 * **client key** until the response returns, the response's id is recorded against that
 * key, and an event naming an id the store has already claimed is dropped rather than
 * inserted. An event for an id it has never seen, in a list it has loaded, is somebody
 * else's line and is inserted (section 5.2).
 *
 * That claim cannot be made before the response names the id, and on a deployed
 * environment the echo usually arrives first, so **the two orders are settled in
 * `_settleAdd` rather than by the claim alone**. Read it before touching either half:
 * the version that only claimed left the same id in the list twice whenever the socket
 * beat the response, which is the ordinary order everywhere except localhost.
 */
// Provided by the app layer, never root: rule D5, plan 0004 section 9. It resolves
// `LINE_SERVICE` in the injector where the app binds it, and at the root it would
// silently get the token's own default instead.
/**
 * What a claim change says about one line (backend plan 0052, section 2).
 *
 * The pair rather than one nullable field, because `claimed` with no name is a real
 * state: the basket's owner has left the zone, so the line is still being bought and
 * whose it is has stopped being this reader's to know.
 */
export interface LineClaim {
  readonly claimed: boolean;
  readonly claimedByUserId: string | null;
}

@Injectable()
export class LineStore {
  private readonly _lines = inject<LineServiceI>(LINE_SERVICE);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _mutations = inject(Mutations);

  /** Lines known to be gone, and how this client learned it. */
  private readonly _deletions = signal<ReadonlyMap<string, LineDeletion>>(
    new Map()
  );
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _connection = inject(ConnectionState);

  private readonly _byList = signal<ReadonlyMap<string, readonly Line[]>>(
    new Map()
  );
  private readonly _state = signal<ReadonlyMap<string, LineLoadState>>(
    new Map()
  );
  private readonly _error = signal<ReadonlyMap<string, unknown>>(new Map());
  private readonly _cursor = signal<ReadonlyMap<string, string | null>>(
    new Map()
  );

  /** Visible write state per line id: pending, failed, or overwritten. */
  private readonly _writes = signal<ReadonlyMap<string, LineWriteNote>>(
    new Map()
  );

  /**
   * The writes of each line this store has out, counted (velista `0221`). Not the
   * note above: one answer clears the note while a second write of the row is out.
   */
  private readonly _out = new Map<string, number>();
  /**
   * The estimate writes each line has out, and what the server last said its
   * estimate is (velista `0227`). An overlay holds one value for each key, so the
   * end of one write drops the claim of the next one; this counts them all.
   */
  private readonly _estimates = new Map<string, EstimateWrites>();
  /** Who waits for a line to have no write out, by line id. */
  private readonly _outWaiters = new Map<string, (() => void)[]>();

  /**
   * How many comments each line has, per line, as far as this client knows.
   *
   * From the lines read (backend `0214`), a comment page a sheet loaded, and the
   * `comment.added` events since. A line with no entry has an unknown count.
   */
  private readonly _commentCounts = signal<ReadonlyMap<string, number>>(
    new Map()
  );

  /**
   * The comments themselves, per line, for the lines whose sheet has been opened
   * (plan 0018, gap 2).
   *
   * They were sheet state, which meant the sheet appended only the comment the reader
   * posted and `comment.added` from anybody else went to the count and nowhere else.
   * Two people commenting on one line is the ordinary case for this product, and the
   * second person's comment did not appear.
   *
   * Keyed by line rather than by list, because that is the unit a sheet opens on and
   * the unit the event names.
   */
  private readonly _comments = signal<ReadonlyMap<string, readonly Comment[]>>(
    new Map()
  );

  /**
   * One line's own settlements, newest first, for the lines whose sheet or page has
   * been opened.
   *
   * Keyed by line, like the comments above it and for the same reason: that is the
   * unit a sheet opens on and the unit an event names. Undefined means nobody has
   * asked, which a section draws as a skeleton; an empty array means the line has no
   * history, which it draws as a sentence. Collapsing the two would make every line
   * look freshly loaded forever.
   */
  private readonly _settlements = signal<
    ReadonlyMap<string, readonly LineSettlement[]>
  >(new Map());

  /**
   * The cross list history, unioned over a line's whole product set and keyed by the
   * **line** rather than by the item.
   *
   * By line because the union is the answer the page draws, and re-merging three
   * products' histories on every render would be a sort per keystroke elsewhere on
   * the screen. A line with no products never gets an entry at all, which is what
   * makes that section absent rather than empty (velista plan 0043, section 5.3).
   */
  private readonly _itemSettlements = signal<
    ReadonlyMap<string, readonly LineSettlement[]>
  >(new Map());

  /**
   * Where the next page of one line's own history starts, or null when there is none.
   *
   * Held so the section can offer "show more" rather than assume there is nothing
   * (velista plan 0047, section 4): `hasMore` was modelled from the start and passed a
   * literal `false`, so the whole control was present except the value that would make
   * it appear.
   */
  private readonly _settlementCursor = signal<
    ReadonlyMap<string, string | null>
  >(new Map());

  /**
   * Where the next page of the cross list history starts, **per product**, per line.
   *
   * A cursor each because the read is per product and they run out at different times:
   * one product with ten pages of history beside one with none is the ordinary case for
   * a line carrying a group, and a single cursor could only ever be right about one of
   * them.
   */
  private readonly _itemCursors = signal<
    ReadonlyMap<string, ReadonlyMap<string, string | null>>
  >(new Map());

  /**
   * Which lines are in somebody's live basket right now, and whose.
   *
   * **Derived from the lines rather than held beside them**, which is where velista
   * plan 0043 section 3.3 put it and where backend plan 0052 section 4 moved it. The
   * argument for presence was that a claim is not a fact about the record; the
   * argument against was decisive, and it is that presence only ever reaches a client
   * that happened to be connected. A shopping trip lasts an hour while a phone sleeps
   * in a pocket, and an indicator that is right for whoever was watching and blank for
   * everybody else is worse than one that is absent.
   *
   * So the server answers it on every line it serves, `line.claimChanged` moves it on
   * the lines already held, and this is the projection the page reads. Nothing derived
   * from it is written back and a claimed line is still not a line that has been dealt
   * with: those halves of section 3.3 are untouched.
   *
   * A line claimed by somebody who has left the zone has no entry here, because there
   * is no name to put in one. It still reads `claimed` on the line itself.
   */
  private readonly _claims = computed<ReadonlyMap<string, string>>(() => {
    const claims = new Map<string, string>();
    for (const lines of this._byList().values()) {
      for (const line of lines) {
        if (line.claimedByUserId !== null) {
          claims.set(line.id, line.claimedByUserId);
        }
      }
    }
    return claims;
  });

  /**
   * Server ids this store minted itself, so their own echo is not drawn twice.
   *
   * A plain `Set` rather than a signal: nothing renders from it, and it exists purely
   * to answer "did I already insert this row" during event handling.
   */
  private readonly _mine = new Set<string>();

  /**
   * The lists a screen is showing live, with how many holders each (velista `0169`).
   *
   * A plain `Map` like `_mine`: nothing renders from it, and the reconnect edge is
   * the only reader.
   */
  private readonly _held = new Map<string, number>();

  /**
   * Loaded lists that a reconnect did not read again, so the rows they hold may have
   * missed an event (velista `0169`, decision D4).
   *
   * A signal, because {@link stateOf} answers `idle` for a stale list and a page
   * reads that inside a computed.
   */
  private readonly _stale = signal<ReadonlySet<string>>(new Set());

  constructor() {
    this._realtime.events
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((event) => this._apply(event));

    // Rooms come back on a reconnect and the events sent while the socket was down
    // do not (velista `0169`). This map holds every list visited this session, so
    // reading all of them again would be a request per list ever opened: the lists
    // a screen holds are read now, quietly, and the rest are marked stale and read
    // when they are next asked for (decision D4).
    onEdge(this._realtime.reconnects, () => this._caughtUp());

    // A recovered connection missed the same events (plan 0214), so it takes the same
    // act. A held list whose read failed while the network was down is read again
    // through `load`, the read its Try again makes. A failed list that no page holds
    // stays failed until its page asks again.
    onEdge(this._connection.recoveries, () => {
      this._caughtUp();
      for (const [listId, state] of this._state()) {
        if (state === 'failed' && this._held.has(listId)) {
          void this.load(listId);
        }
      }
    });
  }

  /**
   * Say that a screen shows this list live, until the returned release is called
   * (velista `0169`).
   *
   * A reconnect reads a held list again at once, and only marks the others stale.
   * Counted, so two holders of one list need two releases.
   */
  hold(listId: string): () => void {
    this._held.set(listId, (this._held.get(listId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const count = (this._held.get(listId) ?? 0) - 1;
      if (count > 0) {
        this._held.set(listId, count);
      } else {
        this._held.delete(listId);
      }
    };
  }

  /**
   * One list's lines, as the store holds them. Each one the store places itself goes
   * where the list order puts it (`compareLineOrder`, velista `0223`); the page sorts
   * by the same rule.
   */
  linesIn(listId: string): readonly Line[] {
    return this._byList().get(listId) ?? [];
  }

  /**
   * How that list's read is going.
   *
   * A stale list answers `idle` while its rows stay (velista `0169`): the pages whose
   * rule is to load only what is not held then ask for it again, and a stale read is
   * never taken as proof that a line is gone.
   */
  stateOf(listId: string): LineLoadState {
    if (this._stale().has(listId)) {
      return 'idle';
    }
    return this._state().get(listId) ?? 'idle';
  }

  errorOf(listId: string): unknown {
    return this._error().get(listId) ?? null;
  }

  /**
   * How this client learned that a line is gone, or null when it has not.
   *
   * Kept by the store and not by a sheet, because the sheet that cares is destroyed
   * while the confirmation over it is open and is created again when the reader comes
   * back to it (velista plan 0083, section 6).
   */
  deletionOf(lineId: string): LineDeletion | null {
    return this._deletions().get(lineId) ?? null;
  }

  /** The reader was told the line is gone. The next sheet about it closes quietly. */
  acknowledgeDeletion(lineId: string): void {
    this._markDeleted(lineId, 'seen');
  }

  /**
   * Whether every page has arrived.
   *
   * The list is read newest join first, page by page (velista `0223`), so a list the
   * client has not finished reading may still be missing its oldest lines, at its end
   * (section 4.5).
   */
  isComplete(listId: string): boolean {
    return (this._cursor().get(listId) ?? null) === null;
  }

  writeNoteOf(lineId: string): LineWriteNote | null {
    return this._writes().get(lineId) ?? null;
  }

  /**
   * Whether this store has a write of the line out (velista `0221`): an amount, an
   * edit or a settle, whoever asked for it. The line sheet asks, because a row of the
   * list writes its open run as it opens the sheet, outside the sheet's own queue.
   */
  isWriting(lineId: string): boolean {
    return (this._out.get(lineId) ?? 0) > 0;
  }

  /**
   * Resolves once this store has no write of the line out, at once when it has none.
   * A waiter runs after the last answer is in the store, so it reads the line as that
   * answer left it.
   */
  whenWritten(lineId: string): Promise<void> {
    if (!this.isWriting(lineId)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this._outWaiters.set(lineId, [
        ...(this._outWaiters.get(lineId) ?? []),
        resolve,
      ]);
    });
  }

  commentCountOf(lineId: string): number | undefined {
    return this._commentCounts().get(lineId);
  }

  /**
   * One line's comments, newest first, or undefined when none have been loaded.
   *
   * Undefined rather than an empty array, and the difference carries the whole of the
   * rule below: a line whose comments have never been read is not a line with no
   * comments, and an event must not turn the first into the second.
   */
  commentsOf(lineId: string): readonly Comment[] | undefined {
    return this._comments().get(lineId);
  }

  /**
   * One line's own history, or undefined when it has never been read.
   *
   * The same undefined-versus-empty rule as {@link commentsOf}, and it decides more
   * here: a settled line with an unread history and a settled line with a history of
   * one look identical to anything testing for length.
   */
  settlementsOf(lineId: string): readonly LineSettlement[] | undefined {
    return this._settlements().get(lineId);
  }

  /** The cross list history for a line's products, or undefined when unread. */
  itemSettlementsOf(lineId: string): readonly LineSettlement[] | undefined {
    return this._itemSettlements().get(lineId);
  }

  /** Who is out buying this line right now, as a user id, or null. */
  claimOf(lineId: string): string | null {
    return this._claims().get(lineId) ?? null;
  }

  /** Every current claim, for a container deriving a whole page of rows at once. */
  claims(): ReadonlyMap<string, string> {
    return this._claims();
  }

  /** A signal view of one list, for a container that reads it in a computed. */
  forList(listId: string) {
    return computed(() => ({
      lines: this._byList().get(listId) ?? [],
      state: this._state().get(listId) ?? ('idle' as LineLoadState),
      error: this._error().get(listId) ?? null,
      complete: (this._cursor().get(listId) ?? null) === null,
      writes: this._writes(),
      commentCounts: this._commentCounts(),
      claims: this._claims(),
    }));
  }

  /**
   * Load one list's lines.
   *
   * Issued from the list id alone and **never sequenced behind the request that names
   * the list** (rule L2). They are two independent calls, and making the lines wait on
   * a title means somebody in an aisle waits for a name before they see what to buy.
   *
   * Every page is asked for, up to the gateway's maximum, so the first frame holds every
   * line of every list this product is for.
   */
  async load(listId: string): Promise<void> {
    // A stale list is read like any other; the read is what clears the mark.
    this._unstale(listId);
    this._setState(listId, 'loading');
    this._setError(listId, null);

    try {
      const page = await this._lines.listLines(listId, {
        limit: LINES_PAGE_SIZE,
      });

      // Taken before the first page replaces the array. That replacement drops every
      // local line past the first page, and the later pages are merged against this
      // snapshot, or a line past the hundredth patched mid read would draw its old row.
      const local = this._localLines(listId);
      this._setLines(listId, this._mergeRead(local, page.items));
      this._recordReadCounts(local, page.items);
      this._setCursor(listId, page.nextCursor);
      this._setState(listId, 'loaded');

      // The rest arrives behind the first screenful. A long list keeps every other
      // function and loses only drag until this finishes, which is rule L4's cost and
      // it is paid in the background rather than in front of the reader.
      if (page.nextCursor !== null) {
        void this._loadRest(listId, page.nextCursor, local);
      }
    } catch (error) {
      this._setError(listId, error);
      this._setState(listId, 'failed');
    }
  }

  /**
   * Reread without dropping the page back to a skeleton.
   *
   * `ListStore.refresh`'s reason exactly.
   */
  async refresh(listId: string): Promise<void> {
    this._unstale(listId);
    try {
      const page = await this._lines.listLines(listId, {
        limit: LINES_PAGE_SIZE,
      });

      const local = this._localLines(listId);
      this._setLines(listId, this._mergeRead(local, page.items));
      this._recordReadCounts(local, page.items);
      this._setCursor(listId, page.nextCursor);
      this._setState(listId, 'loaded');

      if (page.nextCursor !== null) {
        void this._loadRest(listId, page.nextCursor, local);
      }
    } catch {
      // Deliberately quiet. What is on screen is not made worse by a reread that did
      // not arrive.
    }
  }

  /**
   * Put something on the list, and show it before the server confirms it.
   *
   * The row appears at once under a **client key**, because there is no server id yet
   * and `trackBy` needs something stable: keying on the index would rebuild every row
   * below it, and keying on nothing would lose the field's focus between two adds,
   * which is the one thing section 4.8 will not allow.
   *
   * **The placeholder is drawn with the approval the server is going to give it.** Core
   * decides that from two facts, in order: the adder holds `DECIDE`, or the list
   * auto-approves (backend plan 0037, section 2). Both are known here before the request
   * is sent, so there is no reason to draw `PENDING` and correct it a frame later, and
   * every reason not to: the frame in between is the approve button appearing on the
   * adder's own line, which is the defect plan 0030 section 5 exists to remove.
   *
   * They arrive as an `approval` argument rather than being resolved here, and that is
   * the same division this method already had for rule L3: whether the caller may decide
   * is a fact about a list, and this store holds lines. `ListStore` holds the list, the
   * page holds the abilities derived from it, and passing them down keeps this store from
   * injecting a second store to ask a question its caller had already answered.
   *
   * Required rather than defaulted, because a default of "not approved" is exactly the
   * old behaviour and would reintroduce the defect silently at every call site that
   * forgot it.
   *
   * ## A raise stays where it is (velista `0170`)
   *
   * The answer says whether the add raised a line the list already held. A raised
   * line is patched **in its own place**, and the optimistic row, if one was drawn,
   * simply goes. Treating the answer as the new row moved the raised line into the
   * optimistic row's slot, so the line somebody had just added to left the place they
   * knew it by. A line the add raised from 0 joins the list again, and the answer's
   * `joinedAt` draws it first (velista `0223`, target 5).
   *
   * ## A new line is drawn first (velista `0223`)
   *
   * The placeholder joins now: `joinedNow` gives it the later of this phone's clock
   * and one millisecond past the newest line held, so a clock that is behind the
   * server's still draws it first. The server's answer replaces the time.
   *
   * No optimistic row is drawn when that is likely ({@link drawsBeforeAnswer}): a row
   * that appears and then vanishes is worse than a row that appears a beat late, and
   * the answer is quick.
   *
   * ## An add that meets a line already asked for adds nothing (velista `0185`)
   *
   * The server answers `alreadyOnList` with every line it met, unchanged (backend
   * `0260`, A1). The placeholder goes, if one was drawn, and each met line is
   * reconciled where it stands, which changes nothing at the same version.
   *
   * `quantity` and `unit` are left out for a typed name, so the server decides both:
   * a line it makes then counts one piece (U1), and that is what the placeholder
   * draws.
   *
   * `options` goes to the server as it is (backend `0228`). A refusal asking which
   * line is an ordinary failure here, whose error the page reads.
   */
  async addLine(
    listId: string,
    content: string,
    quantity: number | undefined,
    createdByUserId: string,
    approval: {
      readonly canDecide: boolean;
      readonly autoApproveLines: boolean;
    },
    itemIds?: readonly string[],
    named?: false,
    options?: AddLineOptions,
    unit?: LineUnit
  ): Promise<LineAddOutcome> {
    if (!this.drawsBeforeAnswer(listId, content, itemIds, options)) {
      return this._addOnAnswer(
        listId,
        content,
        quantity,
        itemIds,
        named,
        options,
        unit
      );
    }

    const clientKey = `pending-${Math.random().toString(36).slice(2, 10)}`;
    const optimistic: Line = {
      id: clientKey,
      listId,
      content,
      // As the server will answer it (backend `0207`, section 1.2).
      named: named !== false || (itemIds ?? []).length === 0,
      quantity: quantity ?? addAmount(unit ?? LINE_UNIT_FALLBACK),
      unit: unit ?? LINE_UNIT_FALLBACK,
      itemIds: [...(itemIds ?? [])],
      // Following no group until the server says otherwise. An optimistic row that
      // claimed a binding would draw provenance headings for the beat before the
      // real row arrives, and drawing them and taking them away is worse than
      // drawing them a beat late (backend plan 0070, section 9).
      productGroupId: null,
      groupItemIds: [],
      favoriteItemId: null,
      preferredSupermarketId: null,
      pieceEstimate: null,
      categoryId: null,
      reminder: AUTOMATIC_REMINDER,
      // Still sent by the server for older bundles; nothing here orders by it.
      position: this._nextPosition(listId),
      joinedAt: joinedNow(this._byList().get(listId) ?? []),
      approvalStatus:
        approval.canDecide || approval.autoApproveLines
          ? 'APPROVED'
          : 'PENDING',
      // The approver is the adder only when they are the one who could have been asked.
      // An auto-approved line has **no** approver, because nobody decided: the list is
      // configured not to ask, and a null here is the honest record of that.
      approvedByUserId: approval.canDecide ? createdByUserId : null,
      // Nothing has ever happened to a line that does not exist yet, so all three
      // indicators start off, and the server's answer cannot disagree.
      boughtCount: 0,
      lastSettlementOutcome: null,
      claimed: false,
      claimedByUserId: null,
      createdByUserId,
      version: 0,
    };

    this._insert(listId, optimistic);
    this._note(clientKey, { outcome: 'pending', error: null, byUserId: null });

    const outcome = await this._mutations.run(null, () =>
      this._lines.addLineResult(
        listId,
        content,
        quantity,
        itemIds,
        named,
        options,
        unit
      )
    );

    this._clearNote(clientKey);

    if (outcome.state === 'failed') {
      // The row leaves rather than staying as a ghost. Unlike an edit there is nothing
      // to snap back to: the line never existed anywhere, so leaving it on screen would
      // be an item somebody believes is on a shared list and which nobody else can see.
      this._removeLine(clientKey);
      return { state: 'failed', error: outcome.error };
    }

    const answer = outcome.value;
    // By the outcome, not `merged`: an answer that met a line and said otherwise
    // would settle as a made line and draw a second row with that line's id.
    if (answer.outcome !== 'created') {
      // A line the list already held. The placeholder goes, and the line is raised
      // where it stands (velista `0170`, target 2), or, met at an amount, kept as
      // it is (velista `0185`).
      this._removeLine(clientKey);
      this._settleMet(listId, answer);
      return added(answer);
    }

    // The server's row replaces the local one in place, so nothing jumps at the
    // moment the response lands: both are the newest line on the list.
    this._mine.add(answer.line.id);
    this._settleAdd(listId, clientKey, answer.line);
    return added(answer);
  }

  /**
   * Whether an add draws its row before the server answers (velista `0170`, target 3).
   *
   * Yes for a product add no loaded line asks for, and for a typed name no loaded
   * line carries. No for a typed name a loaded line already carries, since the answer
   * is then likely that line or a question and a drawn row would vanish; no for a
   * product a loaded line already holds at any amount, met above zero or raised from
   * a kept zero, hidden or not (velista `0185`, decision I; velista `0192`); and
   * no for a line the person chose, nor for a new line they asked for, which the
   * server can refuse (velista `0230`). The page reads it too, to know whether the list
   * follows a new row to the top or waits for the answer to say where the add went.
   */
  drawsBeforeAnswer(
    listId: string,
    content: string,
    itemIds?: readonly string[],
    options?: AddLineOptions
  ): boolean {
    // First: an add that names its line, a product's as much as a typed name's,
    // lands on that line or nowhere, and never draws a new row. A new line that was
    // asked for can be refused while its question is still open.
    if (options?.intoLineId !== undefined || options?.newLine === true) {
      return false;
    }
    if (itemIds !== undefined && itemIds.length > 0) {
      return !addMayMeetProduct(this._byList().get(listId) ?? [], itemIds);
    }
    return !addMayMeetLine(this._byList().get(listId) ?? [], content);
  }

  /** An add that draws nothing until the server says where it went. */
  private async _addOnAnswer(
    listId: string,
    content: string,
    quantity: number | undefined,
    itemIds: readonly string[] | undefined,
    named: false | undefined,
    options: AddLineOptions | undefined,
    unit: LineUnit | undefined
  ): Promise<LineAddOutcome> {
    const outcome = await this._mutations.run(null, () =>
      this._lines.addLineResult(
        listId,
        content,
        quantity,
        itemIds,
        named,
        options,
        unit
      )
    );

    if (outcome.state === 'failed') {
      return { state: 'failed', error: outcome.error };
    }

    const answer = outcome.value;
    if (answer.outcome !== 'created') {
      this._settleMet(listId, answer);
    } else {
      this._mine.add(answer.line.id);
      this._settleNew(listId, answer.line);
    }
    return added(answer);
  }

  /**
   * The line or lines an add met, each settled where it stands: the one it raised,
   * or every one it found already asked for (velista `0185`), which at the same
   * version changes nothing.
   */
  private _settleMet(listId: string, answer: LineAddResult): void {
    const met =
      answer.outcome === 'alreadyOnList' ? answer.alreadyOnList : [answer.line];
    for (const line of met) {
      this._settleRaise(listId, line);
    }
  }

  /**
   * Change what a line says, or how many. Optimistic, per field.
   *
   * ## A merge
   *
   * A rename onto a taken name is refused unless `confirmMerge` is true (backend plan
   * 0112). The refusal snaps the row back like any other failure and hands the error
   * out, because it carries the other line the question names.
   *
   * A confirmed merge answers the **surviving** line, which is not always the one
   * edited. The absorbed line leaves the store at once rather than waiting for its
   * `line.deleted` event, which then finds nothing to remove, and the survivor takes
   * the answer. Patching the answer onto the edited row, as an ordinary edit does,
   * would put a second row with the survivor's id on the list.
   */
  async updateLine(
    lineId: string,
    changes: {
      content?: string;
      named?: false;
      quantity?: number;
      unit?: LineUnit;
      itemIds?: readonly string[];
      adoptItemIds?: readonly string[];
      favoriteItemId?: string | null;
      preferredSupermarketId?: string | null;
      pieceEstimate?: PieceEstimate | null;
      categoryId?: string | null;
      reminder?: LineReminderChange;
      confirmMerge?: boolean;
      /**
       * Ask the answer of a raise of the quantity to report the extra it took into
       * the ask (backend `0276`, velista `0208`): the line sheet's Save. Sent only
       * for a raise in the line's own unit and never with `confirmMerge`, so a
       * merge and a unit change never report.
       */
      reportExtra?: boolean;
      /**
       * Keep both lines on a rename onto a taken name (backend `0293`, velista
       * `0221`). The caller sends it only when it holds such a line, because a
       * gateway one release older refuses the field.
       */
      allowSameName?: boolean;
    }
  ): Promise<LineUpdateOutcome> {
    const before = this._lineById(lineId);
    if (before === null) {
      return { state: 'failed', error: null };
    }
    const { reportExtra: asked, ...edits } = changes;
    const reporting =
      asked === true &&
      edits.confirmMerge !== true &&
      edits.unit === undefined &&
      edits.quantity !== undefined &&
      edits.quantity > before.quantity;
    changes = reporting ? { ...edits, reportExtra: true } : edits;
    // The estimate is sent only when it changes (velista `0227`): any edit an
    // approver did not make asks the group again, and one that says nothing new
    // must not. While a write of it is out the line shows a guess that can still
    // fail, so equal to the guess is not equal to what the server holds.
    if (
      changes.pieceEstimate !== undefined &&
      !this._estimates.has(lineId) &&
      sameEstimate(changes.pieceEstimate, before.pieceEstimate)
    ) {
      const { pieceEstimate: _same, ...rest } = changes;
      if (Object.keys(rest).length === 0) {
        return {
          state: 'succeeded',
          line: before,
          absorbedLineId: null,
          extra: null,
        };
      }
      changes = rest;
    }
    // Every absolute write states what its number counts (velista `0182`): the
    // line's own unit, unless the caller names another.
    const sent =
      changes.quantity === undefined || changes.unit !== undefined
        ? changes
        : { ...changes, unit: before.unit };

    const listId = before.listId;
    const fields = claimedBy(sent);
    // An amount set asks for the line: from 0 or less to above 0 it joins the list
    // and is drawn first at once (velista `0223`, target 5). The time is taken once,
    // so the overlay applies the same one to every echo.
    const joinedAt =
      sent.quantity !== undefined && joinsList(before.quantity, sent.quantity)
        ? joinedNow(this._byList().get(listId) ?? [])
        : null;
    const apply = (line: Line) => {
      const changed = applyLineChanges(line, sent);
      return joinedAt === null ? changed : { ...changed, joinedAt };
    };
    const overlay: Overlay<unknown> = {
      key: overlayKey(lineId, fields.join('+')),
      apply: (current) => apply(current as Line) as unknown,
      fields,
    };

    this._patch(listId, lineId, apply);
    this._note(lineId, { outcome: 'pending', error: null, byUserId: null });
    const estimateAnswered = this._estimateSent(before, sent.pieceEstimate);

    this._sent(lineId);
    const outcome = await this._mutations.run(
      overlay,
      () => this._lines.updateLine(lineId, sent),
      // A survivor that is another line has its own version history, and comparing
      // it with this line's would read every merge as an overwrite.
      (result) =>
        result.line.id === lineId ? result.line.version : before.version + 1,
      before.version
    );
    this._answered(lineId);
    const estimate = estimateAnswered(
      outcome.state === 'failed' ? null : outcome.value.line
    );

    if (outcome.state === 'failed') {
      this._rollBack(before, estimate);
      this._note(lineId, {
        outcome: 'failed',
        error: outcome.error,
        byUserId: null,
      });
      return { state: 'failed', error: outcome.error };
    }

    const { line, absorbedLineId } = outcome.value;

    // A merge this client confirmed removes a line too, and the event that follows must
    // not read as somebody else deleting it.
    if (absorbedLineId !== null) {
      this._markDeleted(absorbedLineId, 'mine');
      this._removeLine(absorbedLineId);
    }
    if (line.id !== lineId) {
      this._markDeleted(lineId, 'mine');
      // The edited line was the one absorbed. `_removeLine` above already took it off
      // when the answer said so, and this covers an answer that did not.
      this._removeLine(lineId);
    }
    this._patch(listId, line.id, () =>
      estimate === undefined || line.id !== lineId
        ? this._underEstimate(line)
        : { ...line, pieceEstimate: estimate }
    );

    if (outcome.state === 'overwritten') {
      this._note(line.id, {
        outcome: 'overwritten',
        error: null,
        byUserId: line.approvedByUserId,
      });
      return { state: 'overwritten', line, absorbedLineId };
    }

    this._clearNote(lineId);
    return {
      state: 'succeeded',
      line,
      absorbedLineId,
      extra: reporting ? (outcome.value.extra ?? null) : null,
    };
  }

  /**
   * Merge two lines of one list by id (backend `0293`, velista `0221`): the line sheet's
   * "Merge", after its question.
   *
   * Not optimistic, as a settle is not: the server decides which line survives (the
   * one above on the list), the summed amount, the products and the approval, and a
   * merge is never undone, so nothing is drawn before the answer. No note is put on
   * the row either: the sheet holds itself open and says the outcome where the
   * question was.
   *
   * On success both lines leave the store but the survivor, which takes the answer,
   * and each line that went is marked as this client's own, so its `line.deleted`
   * event does not read as somebody else's delete. The survivor can be either line,
   * so the caller follows `line.id`, as after a confirmed rename.
   */
  async mergeLines(
    lineId: string,
    otherLineId: string
  ): Promise<LineUpdateOutcome> {
    const before = this._lineById(lineId);
    if (before === null || this._lineById(otherLineId) === null) {
      return { state: 'failed', error: null };
    }

    const outcome = await this._mutations.run(null, () =>
      this._lines.mergeLines(lineId, otherLineId)
    );
    if (outcome.state === 'failed') {
      return { state: 'failed', error: outcome.error };
    }

    const { line } = outcome.value;
    const absorbedLineId =
      outcome.value.absorbedLineId ??
      (line.id === lineId ? otherLineId : lineId);
    for (const gone of [lineId, otherLineId]) {
      if (gone !== line.id) {
        this._markDeleted(gone, 'mine');
        this._removeLine(gone);
      }
    }
    this._patch(before.listId, line.id, () => line);
    return { state: 'succeeded', line, absorbedLineId };
  }

  /**
   * Move a line's quantity by a signed delta (velista plan 0043, section 4.1).
   *
   * The gesture this whole screen is built around, so it is optimistic without
   * qualification: the row shows the snapped number on the frame the thumb lifts. A
   * row with a write already in flight stays live and the next adjustment simply
   * supersedes it, because blocking would make the app feel slow on exactly the
   * connection it was designed for (`0012`, section 3.3).
   *
   * ## Why the overlay applies to `quantity` and the request carries a delta
   *
   * These are two different problems and the split matters. The **overlay** claims
   * `quantity` so a realtime echo of the old number cannot overwrite what the thumb
   * is doing, which is `0004` section 7.2 case 3 unchanged. The **request** is a
   * delta so two people adjusting the same line both land: an absolute write from a
   * moving control races, and the loser silently wins.
   *
   * The snap back on failure therefore restores the number the line held **before**
   * this adjustment, which is what `_write` already does with `before`. It is not the
   * negation of the delta: by the time a failure returns, somebody else's delta may
   * have landed, and subtracting ours from their result would invent a third number
   * nobody asked for.
   *
   * @param options.reportDropped write a delta the network dropped down for the list
   *   page's next document (velista `0159`). Only the list page passes it: the
   *   notice and its "Send it again" are drawn there, and an entry recorded by the
   *   line page or the catalog would surface on a page that never made the write.
   */
  async addQuantity(
    lineId: string,
    delta: number,
    options: { readonly reportDropped?: boolean } = {}
  ): Promise<LineWriteResult> {
    const { state, error } = await this._addQuantity(
      lineId,
      delta,
      options,
      false
    );
    return state === 'failed' ? { state, error } : { state };
  }

  /**
   * {@link addQuantity} for a raise of a zone list row (velista `0208`), which asks
   * the answer to report the extra the raise took into the ask (backend `0276`).
   * The same optimistic write, overlay and dropped write record: the line rises by
   * the whole delta, which is what the row already shows, so the number never jumps.
   * A dropped one is recorded with the flag, so "Send it again" reports and may ask.
   *
   * `extra` is the answer's, or null when there was no answer this build can read,
   * the line was corrected to its unit instead, or the write failed. `quantity` is
   * the answered line's, the amount the report is about, or null with no answer.
   */
  async raiseReportingExtra(
    lineId: string,
    delta: number,
    options: { readonly reportDropped?: boolean } = {}
  ): Promise<LineRaiseResult> {
    return this._addQuantity(lineId, delta, options, delta > 0);
  }

  /**
   * "Count the extra" (velista `0208`, target state 1; backend `0276`): take `amount`
   * off the line, which must still hold `expect`, the quantity the raise answered.
   *
   * Optimistic, as the stepper's write: the row shows `expect - amount` at once,
   * under an overlay on `quantity`, and takes the answered line on success. A line
   * that moved in between is refused with `stale_quantity`, nothing is counted, and
   * the list is read again so the row shows the server's amount. On any other
   * failure the line goes back to what it held. No note is put on the row: the page
   * says the outcome where the question was.
   *
   * **Never a dropped write record** (velista `0159`), and never sent again by
   * itself: a count replayed later would lower a line on numbers the person no
   * longer sees.
   */
  async countExtra(
    lineId: string,
    amount: number,
    expect: number
  ): Promise<LineCountResult> {
    const before = this._lineById(lineId);
    if (
      before === null ||
      !Number.isInteger(amount) ||
      amount < 1 ||
      amount > expect
    ) {
      return { state: 'failed', error: null };
    }
    const listId = before.listId;
    const quantity = expect - amount;
    const send = async () => {
      const answer = await this._lines.countExtra(
        lineId,
        amount,
        expect,
        before.unit
      );
      return answer.line;
    };

    // A line that no longer holds what the question was about (a realtime update
    // landed while it was open) is not patched: the server decides, and its
    // `stale_quantity` is the answer the page says. Patching would draw Z over a
    // number nobody asked about.
    if (before.quantity !== expect) {
      try {
        const line = await send();
        this._patch(listId, lineId, () => this._underEstimate(line));
        return { state: 'counted' };
      } catch (error) {
        if (isStaleQuantity(error) || isUnitMismatch(error)) {
          await this.refresh(listId);
          return { state: 'stale' };
        }
        return { state: 'failed', error };
      }
    }

    const overlay: Overlay<unknown> = {
      key: overlayKey(lineId, 'quantity'),
      apply: (current) => ({ ...(current as Line), quantity }) as unknown,
      fields: ['quantity'],
    };
    this._patch(listId, lineId, (line) => ({ ...line, quantity }));

    const outcome = await this._mutations.run(overlay, send);

    if (outcome.state === 'failed') {
      this._rollBack(before);
      if (isStaleQuantity(outcome.error) || isUnitMismatch(outcome.error)) {
        // The line moved while the question was open: the server's line replaces
        // the one put back, as for a unit that changed.
        await this.refresh(listId);
        return { state: 'stale' };
      }
      return { state: 'failed', error: outcome.error };
    }
    this._patch(listId, lineId, () => this._underEstimate(outcome.value));
    return { state: 'counted' };
  }

  private async _addQuantity(
    lineId: string,
    delta: number,
    options: { readonly reportDropped?: boolean },
    reportExtra: boolean
  ): Promise<LineRaiseResult> {
    const before = this._lineById(lineId);
    if (before === null || delta === 0) {
      return { state: 'failed', error: null, extra: null, quantity: null };
    }

    let extra: AbsorbedExtra | null = null;
    let quantity: number | null = null;
    const send = reportExtra
      ? async () => {
          const answer = await this._lines.raiseReportingExtra(
            lineId,
            delta,
            before.unit
          );
          extra = answer.extra;
          quantity = answer.line.quantity;
          return answer.line;
        }
      : () => this._lines.addQuantity(lineId, delta, before.unit);

    // A step asks for the line: from 0 or less to above 0 it joins the list and is
    // drawn first at once (velista `0223`, target 5). Taken once, so the overlay puts
    // the same time on every echo; the answer's replaces it.
    const joinedAt = joinedNow(this._byList().get(before.listId) ?? []);
    const result = await this._write(
      lineId,
      before,
      ['quantity'],
      (line) => {
        const quantity = Math.max(LINE_QUANTITY_MIN, line.quantity + delta);
        return joinsList(line.quantity, quantity)
          ? { ...line, quantity, joinedAt }
          : { ...line, quantity };
      },
      send,
      // Velista `0159`: a recovered connection no longer reloads the page (plan 0214).
      // The page stays and the stores read again, so this row's note stays too, but the
      // app can still be closed or updated before the person acts, so a delta the
      // network dropped is written down for the next document.
      // The name is the line's own text, which the page swaps for the name it draws.
      options.reportDropped === true
        ? {
            page: listWritesPage(before.listId),
            subject: overlayKey(lineId, 'quantity'),
            lineId,
            key: 'list.dropped.quantity',
            // The unit rides along so the page says "+250 g" in the reader's
            // language (velista `0182`). `delta` stays the bare signed number.
            args: {
              name: before.content,
              delta: delta > 0 ? `+${delta}` : `${delta}`,
              unit: before.unit,
            },
            // The unit too, so a resend is offered only while the line still
            // counts in it: 250 g sent again as 250 pieces would be a new order.
            replay: reportExtra
              ? {
                  kind: 'line-quantity',
                  lineId,
                  delta,
                  unit: before.unit,
                  reportExtra: true,
                }
              : { kind: 'line-quantity', lineId, delta, unit: before.unit },
          }
        : undefined
    );
    return result.state === 'failed'
      ? { ...result, extra: null, quantity: null }
      : { ...result, extra, quantity };
  }

  /**
   * Say what happened to a line on a trip (velista plan 0043, section 5.2).
   *
   * **Not optimistic, and that is the one deliberate difference from every other
   * write on this screen.** Everything else here is a gesture whose result the person
   * already knows: they stepped a number, so the number moves. This one is two taps
   * behind a deliberate open and its result is a *derivation* the server performs,
   * over history the client does not hold: how far the quantity falls depends on what
   * was outstanding, and whether the bought indicator appears depends on a count only
   * the server can take. Guessing all of that to save one round trip on a gesture
   * somebody makes standing still, once per shop, would be optimism spent in the
   * wrong place.
   *
   * The settlement it answers with is recorded, so a history already on screen gains
   * the row without a refetch.
   */
  async settle(
    lineId: string,
    outcome: SettlementOutcome,
    options?: SettleLineOptions
  ): Promise<
    | { readonly state: 'settled'; readonly line: Line }
    | { readonly state: 'failed'; readonly error: unknown }
  > {
    const before = this._lineById(lineId);
    if (before === null) {
      return { state: 'failed', error: null };
    }

    this._note(lineId, { outcome: 'pending', error: null, byUserId: null });

    // In the line's unit, always (velista `0182`): the server requires it.
    this._sent(lineId);
    const result = await this._mutations.run(null, () =>
      this._lines.settle(lineId, outcome, { ...options, unit: before.unit })
    );
    this._answered(lineId);

    if (result.state === 'failed') {
      this._note(lineId, {
        outcome: 'failed',
        error: result.error,
        byUserId: null,
      });
      return { state: 'failed', error: result.error };
    }

    this._clearNote(lineId);
    this.recordSettlement(result.value.settlement);
    this._patch(before.listId, lineId, () =>
      this._underEstimate(result.value.line)
    );
    return { state: 'settled', line: result.value.line };
  }

  /**
   * One line's history, read once and held.
   *
   * A cache rather than a fetch per open, because the sheet and the page both want it
   * and the second is usually opened from the first. Undefined means nobody has
   * asked, which is what lets a section draw a skeleton rather than an empty state:
   * the same distinction `commentCount` makes, and for the same reason.
   */
  async loadSettlements(lineId: string): Promise<void> {
    if (this._settlements().has(lineId)) {
      return;
    }

    try {
      const page = await this._lines.listSettlements(lineId, {
        limit: SETTLEMENTS_PAGE_SIZE,
      });
      this._settlements.update((current) =>
        new Map(current).set(lineId, page.items)
      );
      this._settlementCursor.update((current) =>
        new Map(current).set(lineId, page.nextCursor)
      );
    } catch {
      // Deliberately quiet, exactly as `refresh` is. The sheet's own numbers came off
      // the line and are already drawn; a history that did not arrive costs a section
      // and not the screen.
    }
  }

  /**
   * The next page of one line's history, **appended** (velista plan 0047, section 4).
   *
   * Appended and never replacing, which is the rule that makes a "show more" on a
   * history correct rather than merely present: a section that redrew from page two
   * would drop the recent rows, and those are the ones somebody opened a history to
   * see.
   *
   * Quiet on failure like the first page, and the cursor is left where it was, so the
   * button stays and pressing it again retries.
   */
  async loadMoreSettlements(lineId: string): Promise<void> {
    const cursor = this._settlementCursor().get(lineId) ?? null;
    const held = this._settlements().get(lineId);
    if (cursor === null || held === undefined) {
      return;
    }

    try {
      const page = await this._lines.listSettlements(lineId, {
        cursor,
        limit: SETTLEMENTS_PAGE_SIZE,
      });
      this._settlements.update((current) =>
        new Map(current).set(lineId, [...held, ...page.items])
      );
      this._settlementCursor.update((current) =>
        new Map(current).set(lineId, page.nextCursor)
      );
    } catch {
      // As above: a page, not the screen.
    }
  }

  /**
   * The cross list history for a line's products, unioned over its whole set.
   *
   * Keyed by **line** rather than by item, even though the read is per item, because
   * the union is the answer the screen wants and recomputing it per render would
   * re-merge and re-sort on every keystroke elsewhere on the page. A line with no
   * products is left absent rather than stored empty, which is what makes the section
   * absent rather than empty (section 5.3).
   */
  async loadItemSettlements(line: Line): Promise<void> {
    if (line.itemIds.length === 0 || this._itemSettlements().has(line.id)) {
      return;
    }

    try {
      const pages = await Promise.all(
        line.itemIds.map((itemId) =>
          this._lines.listItemSettlements(itemId, {
            limit: SETTLEMENTS_PAGE_SIZE,
          })
        )
      );
      // Merged and re-sorted, because each product answered in its own order and a
      // list concatenated from three of them is three histories printed one after
      // another rather than one history.
      const merged = pages
        .flatMap((page) => page.items)
        .sort((a, b) => b.settledAt.getTime() - a.settledAt.getTime());

      this._itemSettlements.update((current) =>
        new Map(current).set(line.id, merged)
      );
      this._itemCursors.update((current) =>
        new Map(current).set(line.id, cursorsFrom(line.itemIds, pages))
      );
    } catch {
      // As above: a section, not the screen.
    }
  }

  /**
   * The next page of the cross list history, **appended** (velista plan 0047, section
   * 4).
   *
   * A cursor **per product**, because the read is per product and they exhaust at
   * different times: a line carrying milk bought weekly and olive oil bought twice a
   * year has one product with ten pages and one with none, and a single cursor could
   * only be right about one of them. Only the products that still have one are asked.
   *
   * **The filter is applied per page, not once.** Backend plan 0047's rule is that the
   * cross list item history is filtered by the caller's read access at request time, so
   * page two is filtered against access as it is when page two is asked for. That falls
   * out of asking again rather than paging a snapshot, which is the reason this is a
   * request and not a slice of something already held.
   *
   * Re-sorted over the whole set after appending, for the reason the first page is
   * merged at all: three products' second pages concatenated onto one list is three
   * histories printed one after another.
   */
  async loadMoreItemSettlements(line: Line): Promise<void> {
    const cursors = this._itemCursors().get(line.id);
    const held = this._itemSettlements().get(line.id);
    if (cursors === undefined || held === undefined) {
      return;
    }

    // Only the products that have more, and only ones still on the line: a product
    // taken off between the two pages has no business contributing a second one.
    const asking = line.itemIds.filter(
      (itemId) => (cursors.get(itemId) ?? null) !== null
    );
    if (asking.length === 0) {
      return;
    }

    try {
      const pages = await Promise.all(
        asking.map((itemId) =>
          this._lines.listItemSettlements(itemId, {
            cursor: cursors.get(itemId) ?? undefined,
            limit: SETTLEMENTS_PAGE_SIZE,
          })
        )
      );

      const merged = [...held, ...pages.flatMap((page) => page.items)].sort(
        (a, b) => b.settledAt.getTime() - a.settledAt.getTime()
      );

      this._itemSettlements.update((current) =>
        new Map(current).set(line.id, merged)
      );
      this._itemCursors.update((current) => {
        const next = new Map(cursors);
        asking.forEach((itemId, index) => {
          next.set(itemId, pages[index].nextCursor);
        });
        return new Map(current).set(line.id, next);
      });
    } catch {
      // As above: a page, not the screen.
    }
  }

  /** Whether one line's own history has a further page. */
  hasMoreSettlements(lineId: string): boolean {
    return (this._settlementCursor().get(lineId) ?? null) !== null;
  }

  /**
   * Whether the cross list history has a further page, from **any** of the products.
   *
   * Any rather than all: the section is one merged history, so it has more to show
   * while a single product does, and a control that waited for every product to be
   * exhausted would hide rows that exist.
   */
  hasMoreItemSettlements(lineId: string): boolean {
    const cursors = this._itemCursors().get(lineId);
    if (cursors === undefined) {
      return false;
    }
    for (const cursor of cursors.values()) {
      if (cursor !== null) {
        return true;
      }
    }
    return false;
  }

  /**
   * Put one settlement at the top of a line's history, once.
   *
   * An upsert like `addComment`, and for the same reason: a settle the reader
   * performs arrives twice, as the response and again as `line.settled` on the
   * socket. A line whose history was never loaded is left alone, because starting one
   * from an event would show a line with nine purchases as having one.
   */
  recordSettlement(settlement: LineSettlement): void {
    const current = this._settlements().get(settlement.lineId);
    if (current === undefined) {
      return;
    }
    if (current.some((row) => row.id === settlement.id)) {
      return;
    }

    this._settlements.update((map) =>
      new Map(map).set(settlement.lineId, [settlement, ...current])
    );
  }

  /**
   * Record that a line is, or is no longer, in somebody's live basket.
   *
   * Written onto the line, because that is where the claim lives (backend plan 0052,
   * section 4): the server answers it on every read, so an event that wrote somewhere
   * else would leave the two disagreeing the moment either one arrived second. The
   * name is resolved by the page, because this store holds lines and not people.
   *
   * Fed by `line.claimChanged` on the zone room, which is the one zone event a
   * basket emits. A line this client has not loaded is skipped rather than
   * remembered: there is no row to mark, and the read that eventually brings the line
   * in carries the claim with it.
   */
  setClaim(listId: string, lineId: string, claim: LineClaim): void {
    if (this._lineById(lineId) === null) {
      return;
    }
    this._patch(listId, lineId, (line) => ({
      ...line,
      claimed: claim.claimed,
      claimedByUserId: claim.claimedByUserId,
    }));
  }

  /** Approve a suggested line, turn it down, or put a turned down one back. */
  async setApproval(
    lineId: string,
    approvalStatus: LineApprovalStatus
  ): Promise<LineWriteResult> {
    const before = this._lineById(lineId);
    if (before === null) {
      return { state: 'failed', error: null };
    }

    return this._write(
      lineId,
      before,
      ['approvalStatus'],
      (line) => ({ ...line, approvalStatus }),
      () => this._lines.setApproval(lineId, approvalStatus),
      undefined,
      'lines.decide'
    );
  }

  /**
   * Take a line off the list.
   *
   * Optimistic like the rest, and the snap back on failure puts the row back where it
   * was rather than at the end, which is why the whole list is rewritten rather than
   * the row appended.
   */
  async deleteLine(lineId: string): Promise<{
    readonly state: 'deleted' | 'failed';
    readonly error?: unknown;
  }> {
    const listId = this._listOf(lineId);
    const before = this._byList().get(listId ?? '') ?? [];
    if (listId === null) {
      return { state: 'failed' };
    }

    // Before the removal, so the `line.deleted` event that echoes this delete finds the
    // line already known as this client's own and does not report it as somebody else's.
    this._markDeleted(lineId, 'mine');
    this._removeLine(lineId);

    const outcome = await this._mutations.run(null, () =>
      this._lines.deleteLine(lineId)
    );

    if (outcome.state === 'failed') {
      this._deletions.update((current) => {
        const next = new Map(current);
        next.delete(lineId);
        return next;
      });
      this._setLines(listId, before);
      return { state: 'failed', error: outcome.error };
    }

    return { state: 'deleted' };
  }

  /**
   * Record how many comments a line has, from a source that knows.
   *
   * The lines read counts them (backend `0214`), and so does a comment page the
   * caller loaded. Events and write answers carry null, which means unknown, so they
   * never reach here: the row keeps the count it has rather than drawing a zero.
   */
  recordCommentCount(lineId: string, count: number): void {
    this._commentCounts.update((current) =>
      new Map(current).set(lineId, count)
    );
  }

  /**
   * The page of comments a sheet just read, which also fixes the count.
   *
   * One call for both, because a loaded page is the only honest source of either and
   * setting one without the other is how a row comes to claim a number its own list
   * disagrees with.
   */
  recordComments(lineId: string, comments: readonly Comment[]): void {
    this._comments.update((current) => new Map(current).set(lineId, comments));
    this.recordCommentCount(lineId, comments.length);
  }

  /**
   * Put one comment at the top of a line's list, once.
   *
   * **An upsert, not an append**, and that is the point rather than caution: a comment
   * the reader posts arrives twice, as the response to the POST and again as
   * `comment.added` on the socket, so anything less shows it twice. The reader's own
   * optimistic insert and the event therefore call the same method.
   *
   * A line whose comments were never loaded is left alone, the same rule the count
   * follows: starting a list from an event would show one comment for a line with
   * nine.
   */
  addComment(comment: Comment): void {
    const current = this._comments().get(comment.lineId);
    if (current === undefined) {
      return;
    }

    if (current.some((existing) => existing.id === comment.id)) {
      this._comments.update((map) =>
        new Map(map).set(
          comment.lineId,
          current.map((existing) =>
            existing.id === comment.id ? comment : existing
          )
        )
      );
      return;
    }

    const next = [comment, ...current];
    this._comments.update((map) => new Map(map).set(comment.lineId, next));
    this.recordCommentCount(comment.lineId, next.length);
  }

  /** Clear a failed or overwritten notice, which the caller dismisses. */
  dismissNote(lineId: string): void {
    this._clearNote(lineId);
  }

  /** Drop one list's cache, so the next visit is a cold load rather than stale rows. */
  forget(listId: string): void {
    const lineIds = (this._byList().get(listId) ?? []).map((line) => line.id);
    this._unstale(listId);

    this._byList.update((current) => {
      const next = new Map(current);
      next.delete(listId);
      return next;
    });
    // The histories go with the lines they belong to. They are keyed by line rather
    // than by list, so nothing else would ever evict them and a session that walked
    // through twenty lists would hold every settlement it had ever read.
    this._settlements.update((current) => without(current, lineIds));
    this._itemSettlements.update((current) => without(current, lineIds));
    // And their cursors, which are the same cache by another name: a cursor kept past
    // the rows it points into would offer a second page of a history that has been
    // dropped, and the append would land on nothing.
    this._settlementCursor.update((current) => without(current, lineIds));
    this._itemCursors.update((current) => without(current, lineIds));
    // The claims need no eviction of their own any more: they are derived from the
    // lines, and the lines have just gone.
    this._setState(listId, 'idle');
  }

  /**
   * One write, with its overlay, its snap back and its version check.
   *
   * Everything section 3.3 describes is here and nowhere else. The three endings are
   * `Mutations.run`'s three outcomes, and the mapping is deliberately literal:
   *
   * - **succeeded**: the overlay is dropped and the server's row replaces the local
   *   one. No success feedback anywhere, because the feedback was the change itself.
   * - **failed**: the row snaps back to what it was and a note is left for the row to
   *   render inline. Not a toast: a toast about a row is read after the row has
   *   scrolled away.
   * - **overwritten**: the write landed on top of somebody else's. The server's row
   *   wins, because it is the truth, and the note says whose change is being shown.
   */
  private async _write(
    lineId: string,
    before: Line,
    fields: readonly string[],
    apply: (line: Line) => Line,
    send: () => Promise<Line>,
    dropped?: DroppedWriteDraft,
    operation: ListOperation = 'lines.write'
  ): Promise<LineWriteResult> {
    const listId = before.listId;

    // One overlay per field, so a realtime event for a field this write does not claim
    // still wins while the request is in flight (plan 0004, section 7.2, case 3).
    const overlay: Overlay<unknown> = {
      key: overlayKey(lineId, fields.join('+')),
      apply: (current) => apply(current as Line) as unknown,
      fields,
    };

    this._patch(listId, lineId, apply);
    this._note(lineId, { outcome: 'pending', error: null, byUserId: null });

    this._sent(lineId);
    const outcome = await this._mutations.run(
      overlay,
      send,
      (line) => line.version,
      before.version,
      dropped
    );
    this._answered(lineId);

    if (outcome.state === 'failed') {
      this._rollBack(before);
      if (isUnitMismatch(outcome.error)) {
        // The line counts in another unit now (velista `0182`), which the event
        // that changed it is already bringing. Recovered as `stale_quantity` is:
        // the list is read again, the server's line replaces the preview, and no
        // error is shown, because nothing the person did was wrong.
        this._clearNote(lineId);
        await this.refresh(listId);
        return { state: 'overwritten' };
      }
      this._note(lineId, {
        outcome: 'failed',
        error: outcome.error,
        operation,
        byUserId: null,
      });
      return { state: 'failed', error: outcome.error };
    }

    this._patch(listId, lineId, () => this._underEstimate(outcome.value));

    if (outcome.state === 'overwritten') {
      this._note(lineId, {
        outcome: 'overwritten',
        error: null,
        // The server's row does not say who last touched it, only who approved it, so
        // this is null on an ordinary edit. The copy falls back to a neutral phrase
        // rather than naming the wrong person.
        byUserId: outcome.value.approvedByUserId,
      });
      return { state: 'overwritten' };
    }

    this._clearNote(lineId);
    return { state: 'succeeded' };
  }

  /**
   * Follow the cursor to the end of a list.
   *
   * `local` is the list's lines as they stood before the first page replaced them.
   * Each later page is merged against it by the same rule as the first (plan 0158,
   * item 2), because by now the store no longer holds the lines past the first page.
   */
  private async _loadRest(
    listId: string,
    from: string,
    local: ReadonlyMap<string, Line>
  ): Promise<void> {
    let cursor: string | null = from;
    // Cursors already followed. A server that answered with the cursor it was handed
    // would otherwise put this loop into a request per turn, forever, on a phone. It
    // should never happen and the cost of being sure is a `Set`.
    const seen = new Set<string>();

    try {
      while (cursor !== null && !seen.has(cursor)) {
        seen.add(cursor);

        const page = await this._lines.listLines(listId, {
          cursor,
          limit: LINES_PAGE_SIZE,
        });

        // A line this store already holds past the first page is not appended again:
        // an add that raised a line the store did not hold has put it in place while
        // the rest was loading (velista `0170`). The read is reconciled into it, so the
        // newer of the two wins by version.
        const read = this._mergeRead(local, page.items);
        const readById = new Map(read.map((line) => [line.id, line]));
        const held = this._byList().get(listId) ?? [];
        const heldIds = new Set(held.map((line) => line.id));
        this._setLines(listId, [
          ...held.map((line) => {
            const again = readById.get(line.id);
            return again === undefined ? line : this._reconcile(line, again);
          }),
          ...read.filter((line) => !heldIds.has(line.id)),
        ]);
        this._recordReadCounts(local, page.items);
        cursor = page.nextCursor;
        this._setCursor(listId, cursor);
      }
    } catch {
      // The first page is on screen and usable. A failure here costs the drag control
      // and nothing else, which is not worth an error panel over a working list.
    }
  }

  /**
   * Apply one realtime event.
   *
   * Every case here is section 3.5, and two of them are worth reading twice.
   *
   * `line.added` for a line this client created arrives **after** the response that
   * created it, so the id is already known and the event is dropped. Without that the
   * person who typed the item sees it twice.
   *
   * `line.updated` loses to an overlay for the fields that overlay claims and wins for
   * every other field, which is what stops an echo of the state somebody is editing
   * from overwriting their half finished change.
   */
  private _apply(event: RealtimeEvent): void {
    switch (event.type) {
      case 'line.added': {
        const { line } = event;
        if (!this._byList().has(line.listId) || this._mine.has(line.id)) {
          break;
        }

        if (this._lineById(line.id) === null) {
          this._insert(line.listId, line);
        }
        break;
      }

      case 'line.updated': {
        const { line } = event;
        const existing = this._lineById(line.id);
        if (existing === null) {
          break;
        }

        this._patch(line.listId, line.id, (current) =>
          this._reconcile(current, line)
        );
        break;
      }

      case 'line.settled': {
        // Both halves, and both are needed. The line carries its new quantity and
        // its moved indicators, which is what stops a phone in the shop and a phone
        // at home disagreeing without a refetch (backend plan 0047, section 8); the
        // settlement is a row an open history should grow.
        const { line, settlement } = event;
        if (this._lineById(line.id) !== null) {
          this._patch(line.listId, line.id, (current) =>
            this._reconcile(current, line)
          );
        }
        this.recordSettlement(settlement);
        break;
      }

      case 'line.claimChanged': {
        // One event names every line one run took out of this zone (backend plan
        // 0052, section 3.1), so it is a loop rather than a single write.
        for (const ref of event.lines) {
          this.setClaim(ref.listId, ref.lineId, {
            claimed: event.claimed,
            claimedByUserId: event.claimedByUserId,
          });
        }
        break;
      }

      case 'line.deleted': {
        // Only a line this client has not already accounted for. Its own delete and
        // its own merge are marked before the request goes out.
        if (this.deletionOf(event.lineId) === null) {
          this._markDeleted(event.lineId, 'others');
        }
        this._removeLine(event.lineId);
        break;
      }

      case 'line.reordered': {
        // Only an older bundle reorders, and only `position` moves, which nothing here
        // orders by since velista `0223`. Kept so the stored field stays the server's.
        // Rewritten wholesale and **never animated**, because animating somebody
        // else's reorder while a thumb is over the list moves the target under the
        // thumb (section 3.5). The store simply states the new order and the page
        // draws it; nothing here knows about a transition.
        const lines = this._byList().get(event.listId);
        if (lines === undefined) {
          break;
        }

        const positions = new Map(
          event.orderedLineIds.map((id, index) => [id, index + 1])
        );
        this._setLines(
          event.listId,
          lines.map((line) => {
            const position = positions.get(line.id);
            return position === undefined ? line : { ...line, position };
          })
        );
        break;
      }

      case 'comment.added': {
        const { comment } = event;

        // Where the sheet has been opened, the comment joins the list and the count
        // follows from its length, so the two cannot disagree. This is the half that
        // was missing before plan 0018: the count moved and an open sheet did not,
        // so somebody watching the conversation saw the number go up and no comment.
        if (this._comments().has(comment.lineId)) {
          this.addComment(comment);
          break;
        }

        const known = this._commentCounts().get(comment.lineId);
        // Incremented only where a count is already known. Starting one at 1 from an
        // event would claim a line with nine comments has one, which is worse than
        // claiming nothing.
        if (known !== undefined) {
          this.recordCommentCount(comment.lineId, known + 1);
        }
        break;
      }

      case 'comment.updated': {
        // A transcript landing on a comment that already exists (backend plan
        // 0045). `addComment` upserts by id, so an open sheet redraws the bubble
        // with its words in it.
        //
        // **No count is touched, in either branch.** The comment was counted when
        // it was added, and a line whose comments were never loaded has nothing to
        // update: incrementing here would make a thread of five voice comments
        // report ten the moment they were transcribed.
        this.addComment(event.comment);
        break;
      }

      default:
        // Zone, member, list, merge and presence traffic. `ZoneStore` and `ListStore`
        // own all of it, and `list.deleted` and `list.accessChanged` in particular are
        // the page's business rather than this store's: what they mean is that the
        // page has to leave, which is not a fact about lines.
        break;
    }
  }

  /**
   * One incoming line against the local one, field by field.
   *
   * Plan 0004 section 7.2 case 3, applied literally: a field with a pending overlay
   * keeps the local value until that overlay's own request resolves, and every other
   * field takes the server's. The alternative, taking the whole record, overwrites
   * the change somebody is in the middle of making with an echo of what they are
   * changing away from.
   */
  private _reconcile(local: Line, incoming: Line): Line {
    // An event older than what this device holds is refused whole (plan 0158, item 2).
    // Events carry no origin and arrive in no promised order, so without this the
    // echo of an earlier state that lands last would put that state back.
    if (incoming.version < local.version) {
      return local;
    }

    const claims = (field: string): boolean =>
      this._mutations.claims(overlayKey(local.id, field)) ||
      this._mutations.claims(overlayKey(local.id, 'content+quantity'));

    return {
      ...incoming,
      content: claims('content') ? local.content : incoming.content,
      // Claimed with the words: one edit of the name writes both (velista `0144`).
      named: claims('content') ? local.named : incoming.named,
      quantity: claims('quantity') ? local.quantity : incoming.quantity,
      // Claimed with the quantity: a raise from 0 predicts it (velista `0223`), and an
      // echo of the old amount must not put the row back where it was.
      joinedAt: claims('quantity') ? local.joinedAt : incoming.joinedAt,
      pieceEstimate: this._underEstimate(incoming).pieceEstimate,
      approvalStatus: claims('approvalStatus')
        ? local.approvalStatus
        : incoming.approvalStatus,
      categoryId: claims('categoryId') ? local.categoryId : incoming.categoryId,
      reminder: claims('reminder') ? local.reminder : incoming.reminder,
      // The two indicators are **never** claimed, and there is nothing to claim them
      // with: no overlay on this screen writes a settlement, so the server's answer
      // is always the newer one. Taking the incoming values by way of the spread is
      // therefore correct, and stating it here is what stops somebody "fixing" it
      // into the pattern above the next time a field is added.
    };
  }

  /**
   * A read of one list's lines against what this device already holds, line by line
   * (plan 0158, item 2).
   *
   * The read decides which lines exist and in what order. For each line it names, the
   * local copy is kept when it is newer than the read, or while this device is writing
   * to it. A read started before a write committed and answered after it carries the
   * old row, and replacing the array whole put that old row back: a product chosen in
   * the catalog vanished from its own list until a reload. Version wins, not arrival
   * order.
   */
  private _mergeRead(
    local: ReadonlyMap<string, Line>,
    incoming: readonly Line[]
  ): readonly Line[] {
    return incoming.map((line) => {
      const mine = local.get(line.id);
      const read = this._underEstimate(line);
      return mine !== undefined && this._keepsLocal(mine, line) ? mine : read;
    });
  }

  /**
   * The comment counts a read knows, recorded in one write (velista `0158`, item 6).
   *
   * The same rule as {@link _mergeRead}: a line kept from the local copy keeps its
   * count too, and a line whose read says null or nothing keeps the count this device
   * already holds. Only a number replaces one.
   *
   * A number never lowers a count this device already knows. Posting a comment does
   * not bump the version of its line, so a read whose count query ran before the
   * comment committed can land after the `comment.added` event and answer 2 where the
   * event already made 3. The larger value is safe because a comment is never deleted
   * on its own (only with its line), so a count can only grow.
   */
  private _recordReadCounts(
    local: ReadonlyMap<string, Line>,
    incoming: readonly Line[]
  ): void {
    const known = incoming.filter((line) => {
      const mine = local.get(line.id);
      return (
        typeof line.commentCount === 'number' &&
        (mine === undefined || !this._keepsLocal(mine, line))
      );
    });
    if (known.length === 0) {
      return;
    }

    this._commentCounts.update((current) => {
      const next = new Map(current);
      for (const line of known) {
        next.set(
          line.id,
          Math.max(next.get(line.id) ?? 0, line.commentCount as number)
        );
      }
      return next;
    });
  }

  /** The lines this device holds for one list, by id. */
  private _localLines(listId: string): ReadonlyMap<string, Line> {
    return new Map(
      (this._byList().get(listId) ?? []).map((line) => [line.id, line])
    );
  }

  /** Whether the local copy of a line outranks a read of it. */
  private _keepsLocal(local: Line, incoming: Line): boolean {
    return (
      local.version > incoming.version ||
      this._writes().get(local.id)?.outcome === 'pending'
    );
  }

  private _nextPosition(listId: string): number {
    return (
      (this._byList().get(listId) ?? []).reduce(
        (top, line) => Math.max(top, line.position),
        0
      ) + 1
    );
  }

  private _lineById(lineId: string): Line | null {
    for (const lines of this._byList().values()) {
      const found = lines.find((line) => line.id === lineId);
      if (found !== undefined) {
        return found;
      }
    }

    return null;
  }

  private _listOf(lineId: string): string | null {
    for (const [listId, lines] of this._byList()) {
      if (lines.some((line) => line.id === lineId)) {
        return listId;
      }
    }

    return null;
  }

  /**
   * Put a line where the list order puts it (velista `0223`): a new line, which is the
   * newest, at the top, and a line read late among the others by its `joinedAt`.
   */
  private _insert(listId: string, line: Line): void {
    this._byList.update((current) =>
      new Map(current).set(listId, placed(current.get(listId) ?? [], line))
    );
  }

  /**
   * Put the server's row where the optimistic one was, whichever arrived first.
   *
   * `_mine` is what stops `line.added` drawing a second row for a line this client
   * added, and it can only be written once the response names an id. On a deployed
   * environment the echo usually gets there **before** that response does: it travels
   * core to NATS to the socket, while the response travels core to the gateway to the
   * proxy to the browser. So the ordinary order in production is the one the claim
   * cannot cover, and the event, finding an id it has never seen, inserts a row beside
   * the pending one. The response then rewrote the client keyed row into that same
   * server row and the list held the id twice, which a `track line.id` renders as two
   * identical items until the next load. Locally the response wins the race, which is
   * why this never showed up in development.
   *
   * So the claim is made order independent here rather than being made earlier:
   * whichever of the two arrives second reconciles the row the first one left, and the
   * list never holds one id twice. The optimistic row's slot is the one kept, so the
   * item does not jump when the response lands.
   */
  private _settleAdd(listId: string, clientKey: string, line: Line): void {
    this._byList.update((current) => {
      const lines = current.get(listId) ?? [];
      const pending = lines.some((existing) => existing.id === clientKey);
      const settled = pending
        ? // Drop the echo where there is one, and let the client keyed row become the
          // server row, so the item stays in the slot the person watched it appear in.
          lines
            .filter((existing) => existing.id !== line.id)
            .map((existing) => (existing.id === clientKey ? line : existing))
        : // No pending row left to settle: either the echo is all there is, and it is
          // refreshed in place, or the list was forgotten while the request was out and
          // nothing is written, which is what `_replace` did here before.
          lines.map((existing) => (existing.id === line.id ? line : existing));

      return new Map(current).set(listId, settled);
    });
  }

  /**
   * A line an add raised, put where it stands (velista `0170`, target 2).
   *
   * Patched in place when it is held, so it keeps its slot. An echo that got here
   * first has already done the same, and the answer is then only as new as it, which
   * {@link _reconcile} decides by version. A line this device does not hold is put
   * where the list's order puts it: first when the add raised it from 0 and it joined
   * again, among the others by its `joinedAt` otherwise (velista `0223`).
   */
  private _settleRaise(listId: string, line: Line): void {
    if (!this._byList().has(listId)) {
      // The list was forgotten while the request was out. Nothing is written, as
      // `_settleAdd` writes nothing then.
      return;
    }
    if (this._lineById(line.id) !== null) {
      this._patch(listId, line.id, (current) => this._reconcile(current, line));
      return;
    }
    this._insert(listId, line);
  }

  /**
   * A line an add made, with no placeholder drawn for it. The echo may have drawn it
   * already, and is then refreshed in place; otherwise it goes at the top, where a new
   * line is (velista `0223`).
   */
  private _settleNew(listId: string, line: Line): void {
    if (!this._byList().has(listId)) {
      return;
    }
    if (this._lineById(line.id) !== null) {
      this._patch(listId, line.id, () => line);
      return;
    }
    this._insert(listId, line);
  }

  private _patch(
    listId: string,
    lineId: string,
    change: (line: Line) => Line
  ): void {
    this._byList.update((current) => {
      const lines = current.get(listId) ?? [];
      return new Map(current).set(
        listId,
        lines.map((line) => (line.id === lineId ? change(line) : line))
      );
    });
  }

  private _markDeleted(lineId: string, how: LineDeletion): void {
    this._deletions.update((current) => new Map(current).set(lineId, how));
  }

  private _removeLine(lineId: string): void {
    this._byList.update((current) => {
      const next = new Map(current);
      for (const [listId, lines] of current) {
        if (lines.some((line) => line.id === lineId)) {
          next.set(
            listId,
            lines.filter((line) => line.id !== lineId)
          );
        }
      }
      return next;
    });

    this._clearNote(lineId);
  }

  /** A write of the line left (velista `0221`). */
  private _sent(lineId: string): void {
    this._out.set(lineId, (this._out.get(lineId) ?? 0) + 1);
  }

  /**
   * A write of the line was answered. Called in the task that patches the answer in,
   * before it does: a waiter resolved here runs once that task ends, so after the
   * patch. `Mutations.run` never throws, so nothing is left counted.
   */
  private _answered(lineId: string): void {
    const left = (this._out.get(lineId) ?? 0) - 1;
    if (left > 0) {
      this._out.set(lineId, left);
      return;
    }
    this._out.delete(lineId);
    const waiters = this._outWaiters.get(lineId) ?? [];
    this._outWaiters.delete(lineId);
    for (const resolve of waiters) {
      resolve();
    }
  }

  /**
   * An estimate write of the line left. Call what comes back once with the line
   * the server answered, or null when the write failed: it answers what the line
   * shows now, which is the newest estimate still out, or what the server last
   * said with none. For a write that carries no estimate it answers undefined.
   */
  private _estimateSent(
    before: Line,
    value: PieceEstimate | null | undefined
  ): (answer: Line | null) => PieceEstimate | null | undefined {
    if (value === undefined) {
      return () => undefined;
    }
    const writes = this._estimates.get(before.id) ?? {
      confirmed: before.pieceEstimate ?? null,
      version: before.version,
      out: [],
    };
    this._estimates.set(before.id, writes);
    const sent = { value };
    writes.out.push(sent);

    return (answer) => {
      if (answer !== null && answer.id === before.id) {
        this._underEstimate(answer);
      }
      writes.out.splice(writes.out.indexOf(sent), 1);
      const newest = newestOf(writes);
      if (newest === undefined) {
        this._estimates.delete(before.id);
        return writes.confirmed;
      }
      return newest.value;
    };
  }

  /**
   * A line the server answered, under the estimate still being written to it. The
   * server's own estimate is kept as what a failure goes back to, unless a newer
   * version of the line already said one.
   */
  private _underEstimate(line: Line): Line {
    const writes = this._estimates.get(line.id);
    const newest = writes && newestOf(writes);
    if (writes === undefined || newest === undefined) {
      return line;
    }
    if (line.version >= writes.version) {
      writes.confirmed = line.pieceEstimate ?? null;
      writes.version = line.version;
    }
    return { ...line, pieceEstimate: newest.value };
  }

  /**
   * Put a line back after a failed write. `before` may hold an estimate that was
   * itself a guess, so the estimate comes from the write that failed, or stays as
   * the line has it when that write carried none.
   */
  private _rollBack(before: Line, estimate?: PieceEstimate | null): void {
    this._patch(before.listId, before.id, (current) => ({
      ...before,
      pieceEstimate: estimate === undefined ? current.pieceEstimate : estimate,
    }));
  }

  private _note(lineId: string, note: LineWriteNote): void {
    this._writes.update((current) => new Map(current).set(lineId, note));
  }

  private _clearNote(lineId: string): void {
    this._writes.update((current) => {
      if (!current.has(lineId)) {
        return current;
      }

      const next = new Map(current);
      next.delete(lineId);
      return next;
    });
  }

  private _setLines(listId: string, lines: readonly Line[]): void {
    this._byList.update((current) => new Map(current).set(listId, lines));
  }

  /** The reconnect edge: read the held lists, mark the other loaded ones stale. */
  private _caughtUp(): void {
    const stale = new Set(this._stale());
    for (const [listId, state] of this._state()) {
      if (state !== 'loaded') {
        continue;
      }
      if (this._held.has(listId)) {
        void this.refresh(listId);
      } else {
        stale.add(listId);
      }
    }
    this._stale.set(stale);
  }

  private _unstale(listId: string): void {
    if (!this._stale().has(listId)) {
      return;
    }
    this._stale.update((current) => {
      const next = new Set(current);
      next.delete(listId);
      return next;
    });
  }

  private _setState(listId: string, state: LineLoadState): void {
    this._state.update((current) => new Map(current).set(listId, state));
  }

  private _setError(listId: string, error: unknown): void {
    this._error.update((current) => new Map(current).set(listId, error));
  }

  private _setCursor(listId: string, cursor: string | null): void {
    this._cursor.update((current) => new Map(current).set(listId, cursor));
  }
}

/** The estimate writes one line has out. */
interface EstimateWrites {
  /** The estimate the server last said the line holds, and at which version. */
  confirmed: PieceEstimate | null;
  version: number;
  /** What each write still out sent, oldest first. */
  readonly out: { readonly value: PieceEstimate | null }[];
}

/** The last estimate write sent of those still out, or undefined with none. */
function newestOf(
  writes: EstimateWrites
): { readonly value: PieceEstimate | null } | undefined {
  return writes.out[writes.out.length - 1];
}

/** What one edit may carry, which is not the same as what it changes. */
interface LineChanges {
  readonly content?: string;
  readonly named?: false;
  readonly quantity?: number;
  readonly unit?: LineUnit;
  readonly itemIds?: readonly string[];
  readonly adoptItemIds?: readonly string[];
  readonly favoriteItemId?: string | null;
  readonly preferredSupermarketId?: string | null;
  readonly pieceEstimate?: PieceEstimate | null;
  readonly categoryId?: string | null;
  readonly reminder?: LineReminderChange;
}

/**
 * Which fields of the **line** an edit claims, for its overlay.
 *
 * One overlay per field, so a realtime event about a field this write does not
 * claim still wins while the request is in flight (plan 0004, section 7.2, case 3).
 * That only works if the names are the line's rather than the request's, and
 * `adoptItemIds` is the one place they differ: it is a gesture, and the field it
 * moves is `groupItemIds`. Claiming the request's name would claim nothing, and the
 * echo of the adoption would be free to arrive and be discarded.
 */
function claimedBy(changes: LineChanges): readonly string[] {
  const fields: string[] = [];
  // The name is one field to claim, its words and its flag together (velista
  // `0144`): `content` with no flag names the line, and `named: false` alone takes
  // the name away and leaves the words.
  if (changes.content !== undefined || changes.named !== undefined) {
    fields.push('content');
  }
  if (changes.quantity !== undefined) {
    // The unit travels with the number it counts, so one claim holds both.
    fields.push('quantity', 'unit');
  }
  if (changes.itemIds !== undefined) {
    // Removing a product takes it off the catalog's side as well, so a write that
    // rewrites the set claims both.
    fields.push('itemIds', 'groupItemIds');
  }
  if (changes.adoptItemIds !== undefined) {
    fields.push('groupItemIds');
  }
  // A set that drops the favourite clears it, so a write of the set claims it too.
  if (changes.favoriteItemId !== undefined || changes.itemIds !== undefined) {
    fields.push('favoriteItemId');
  }
  if (changes.preferredSupermarketId !== undefined) {
    fields.push('preferredSupermarketId');
  }
  if (changes.pieceEstimate !== undefined) {
    fields.push('pieceEstimate');
  }
  if (changes.categoryId !== undefined) {
    fields.push('categoryId');
  }
  if (changes.reminder !== undefined) {
    fields.push('reminder');
  }
  return [...new Set(fields)];
}

/**
 * The line as it will look if the write lands, for the optimistic patch.
 *
 * Not a spread of `changes` onto the line, which is what this was while every field
 * of a request was also a field of a line. `adoptItemIds` is not: spreading it would
 * hang a request field off the model and leave `groupItemIds` untouched, so the chip
 * would stay in the catalog's cluster until the server's row landed. The feedback
 * for adoption **is** the chip moving (velista plan 0065, section 4), so it has to
 * move on the frame of the tap.
 */
function applyLineChanges(line: Line, changes: LineChanges): Line {
  const adopting = new Set(changes.adoptItemIds ?? []);
  const stillOn =
    changes.itemIds === undefined ? null : new Set(changes.itemIds);

  return {
    ...line,
    ...(changes.content === undefined ? {} : { content: changes.content }),
    named: namedAfter(line, changes),
    ...(changes.quantity === undefined ? {} : { quantity: changes.quantity }),
    ...(changes.quantity === undefined || changes.unit === undefined
      ? {}
      : { unit: changes.unit }),
    ...(changes.itemIds === undefined ? {} : { itemIds: changes.itemIds }),
    favoriteItemId: favoriteAfter(line, changes),
    ...(changes.preferredSupermarketId === undefined
      ? {}
      : { preferredSupermarketId: changes.preferredSupermarketId }),
    ...(changes.pieceEstimate === undefined
      ? {}
      : { pieceEstimate: changes.pieceEstimate }),
    ...(changes.categoryId === undefined
      ? {}
      : { categoryId: changes.categoryId }),
    reminder: reminderAfter(line, changes),
    // Provenance moves one way and nothing here moves it back (backend plan 0070,
    // section 3). A product that left the set leaves this too: it is not on the line
    // for anybody to own.
    groupItemIds:
      adopting.size === 0 && stillOn === null
        ? line.groupItemIds
        : line.groupItemIds.filter(
            (itemId) =>
              !adopting.has(itemId) && (stillOn === null || stillOn.has(itemId))
          ),
  };
}

/**
 * The favourite as the server will leave it (backend plan 0199, section 2): the
 * one this write names, and never a product the same write takes off the line.
 */
function favoriteAfter(line: Line, changes: LineChanges): string | null {
  const wanted =
    changes.favoriteItemId === undefined
      ? line.favoriteItemId
      : changes.favoriteItemId;
  const itemIds = changes.itemIds ?? line.itemIds;
  return wanted !== null && itemIds.includes(wanted) ? wanted : null;
}

/**
 * The flag as the server will leave it (backend `0207`, section 1.2): a line with no
 * product is named, `named: false` takes the name away, and a write of `content`
 * with no flag names the line.
 */
function namedAfter(line: Line, changes: LineChanges): boolean {
  if ((changes.itemIds ?? line.itemIds).length === 0) {
    return true;
  }
  if (changes.named === false) {
    return false;
  }
  return changes.content !== undefined ? true : line.named;
}

/** Whether a failure is the gateway refusing a write for lack of access. */
export function isForbidden(error: unknown): boolean {
  return error instanceof GatewayError && error.code === 'forbidden';
}

/**
 * A delta, a settle or a demand named another unit than the line's (velista
 * `0182`, backend `0246` section 3.2).
 */
function isUnitMismatch(error: unknown): boolean {
  return error instanceof GatewayError && error.code === 'line_unit_mismatch';
}

/** A count of the extra met a line that no longer held the amount (backend `0276`). */
function isStaleQuantity(error: unknown): boolean {
  return error instanceof GatewayError && error.code === 'stale_quantity';
}

/**
 * The next cursor of each product's page, keyed by product.
 *
 * Positional, because the pages were fetched with `Promise.all` over the same array
 * and the two therefore line up. Written as its own function so that the pairing is
 * stated once rather than assumed at both call sites.
 */
function cursorsFrom(
  itemIds: readonly string[],
  pages: readonly Page<LineSettlement>[]
): ReadonlyMap<string, string | null> {
  const cursors = new Map<string, string | null>();
  itemIds.forEach((itemId, index) => {
    cursors.set(itemId, pages[index]?.nextCursor ?? null);
  });
  return cursors;
}

/** A copy of `map` with `keys` removed, or `map` itself when it holds none of them. */
function without<T>(
  map: ReadonlyMap<string, T>,
  keys: readonly string[]
): ReadonlyMap<string, T> {
  if (!keys.some((key) => map.has(key))) {
    return map;
  }

  const next = new Map(map);
  for (const key of keys) {
    next.delete(key);
  }
  return next;
}

/** `lines` with `line` put before the first line the list order draws after it. */
function placed(lines: readonly Line[], line: Line): readonly Line[] {
  const at = lines.findIndex((held) => compareLineOrder(line, held) < 0);
  return at === -1
    ? [...lines, line]
    : [...lines.slice(0, at), line, ...lines.slice(at)];
}

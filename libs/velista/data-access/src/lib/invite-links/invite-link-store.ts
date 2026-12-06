import {
  DestroyRef,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import {
  INVITE_USUAL_TTL_SECONDS,
  type InviteLink,
  type InviteLinkHistory,
  type InviteLinkOptions,
} from '@portfolio/velista/models';
import { onEdge } from '@portfolio/velista/platform';
import { GatewayError } from '../errors';
import {
  REALTIME_CLIENT,
  type RealtimeClientI,
} from '../realtime/realtime-client';
import {
  INVITE_LINK_SERVICE,
  type InviteLinkServiceI,
} from './invite-link-service';

/** How a read of the sheet is going. */
export type InviteLoadState = 'idle' | 'loading' | 'loaded' | 'failed';

/** How a write of the sheet went. */
export type InviteWriteOutcome =
  | { readonly state: 'succeeded' }
  | { readonly state: 'failed'; readonly error: unknown };

/**
 * The invite sheet's link and history (velista `0215`).
 *
 * **Provided by the sheet and destroyed with it**, like `ShopStore`: everything here
 * is about one open sheet of one group. The sheet's three addresses are one route with
 * three panes, so the store lives as long as the sheet is open, whichever pane shows.
 *
 * The link on screen is the caller's newest working link of the group, which is what
 * `current` answers. It is read when the sheet first needs one, again when a change of
 * the group's links is announced (`zone.inviteLinksChanged`), and again after the link
 * it held was revoked, which is how a revoke followed by back draws a new one.
 */
@Injectable()
export class InviteLinkStore {
  private readonly _service = inject<InviteLinkServiceI>(INVITE_LINK_SERVICE);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);

  private _zoneId: string | null = null;
  /** A refresh announced while a write was out, run when it lands. */
  private _refreshAfterWrite = false;

  private readonly _link = signal<InviteLink | null>(null);
  private readonly _linkState = signal<InviteLoadState>('idle');
  private readonly _history = signal<InviteLinkHistory | null>(null);
  private readonly _historyState = signal<InviteLoadState>('idle');
  private readonly _saving = signal(false);

  /** The link on screen, or null while there is none yet. */
  readonly link: Signal<InviteLink | null> = this._link.asReadonly();
  readonly linkState: Signal<InviteLoadState> = this._linkState.asReadonly();
  readonly history: Signal<InviteLinkHistory | null> =
    this._history.asReadonly();
  readonly historyState: Signal<InviteLoadState> =
    this._historyState.asReadonly();
  /** A change, a new link or a revoke is out. */
  readonly saving: Signal<boolean> = this._saving.asReadonly();

  constructor() {
    const subscription = this._realtime.events.subscribe((event) => {
      if (
        event.type === 'zone.inviteLinksChanged' &&
        event.zoneId === this._zoneId
      ) {
        void this.refresh();
      }
    });
    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());

    // Events sent while the socket was down do not come back (velista `0169`).
    onEdge(this._realtime.reconnects, () => void this.refresh());
  }

  /** Point the store at one group. A different group starts from nothing. */
  open(zoneId: string): void {
    if (zoneId === this._zoneId) {
      return;
    }
    this._zoneId = zoneId;
    this._link.set(null);
    this._linkState.set('idle');
    this._history.set(null);
    this._historyState.set('idle');
  }

  /**
   * Have a working link on screen: the one held, or the caller's current one.
   *
   * Called by the link pane and by the code to scan whenever they show, so a link
   * revoked from the history is replaced the moment the person goes back.
   */
  async ensureLink(): Promise<void> {
    const link = this._link();
    if (this._linkState() === 'loading') {
      return;
    }
    if (link !== null && link.state === 'WORKING') {
      return;
    }
    await this._readCurrent();
  }

  /**
   * Change the options of the link on screen. One request with what changed; the
   * address stays. A refusal leaves the link as it was, and the caller says so.
   */
  async change(
    options: Partial<InviteLinkOptions>
  ): Promise<InviteWriteOutcome> {
    const zoneId = this._zoneId;
    const link = this._link();
    if (zoneId === null || link === null) {
      return { state: 'failed', error: null };
    }

    const outcome = await this._write(async () => {
      const changed = await this._service.update(zoneId, link.id, options);
      this._takeLink(zoneId, changed);
    });

    if (outcome.state === 'failed' && isNotWorking(outcome.error)) {
      // The link ended under the person (its time, its limit, another admin). The
      // current one is read again, which makes a new link with the same options.
      this._link.set(null);
      void this._readCurrent();
    }

    return outcome;
  }

  /**
   * Make another link with the options of the one on screen, and show it. The link
   * that was on screen keeps working. A link with no end gives one of 7 days, as a
   * copied link does (backend plan 0287 point 7): nobody makes a link that never ends
   * without choosing "Never" for it.
   */
  async makeNew(): Promise<InviteWriteOutcome> {
    const zoneId = this._zoneId;
    const link = this._link();
    if (zoneId === null) {
      return { state: 'failed', error: null };
    }

    return this._write(async () => {
      const made = await this._service.create(
        zoneId,
        link === null
          ? {}
          : {
              ttlSeconds: link.ttlSeconds ?? INVITE_USUAL_TTL_SECONDS,
              maxUses: link.maxUses,
              requiresApproval: link.requiresApproval,
            }
      );
      this._takeLink(zoneId, made);
    });
  }

  /** Read the history, keeping what is on screen while the read is out. */
  async loadHistory(): Promise<void> {
    const zoneId = this._zoneId;
    if (zoneId === null) {
      return;
    }
    if (this._history() === null) {
      this._historyState.set('loading');
    }

    try {
      const history = await this._service.history(zoneId);
      if (zoneId === this._zoneId) {
        this._history.set(history);
        this._historyState.set('loaded');
      }
    } catch {
      if (zoneId === this._zoneId && this._history() === null) {
        this._historyState.set('failed');
      }
    }
  }

  /**
   * Revoke one link of the group. When it is the link on screen, that is dropped, and
   * the next time the link pane shows it reads the current link, which is a new one.
   */
  async revoke(linkId: string): Promise<InviteWriteOutcome> {
    const zoneId = this._zoneId;
    if (zoneId === null) {
      return { state: 'failed', error: null };
    }

    const outcome = await this._write(async () => {
      await this._service.revoke(zoneId, linkId);
      if (zoneId === this._zoneId && this._link()?.id === linkId) {
        this._link.set(null);
        this._linkState.set('idle');
      }
    });

    // Read either way: a revoke refused because the link had just ended is still a
    // change the history should show.
    void this.loadHistory();
    return outcome;
  }

  /**
   * Read what is on screen again: the link, if one is held, and the history, if it
   * was read. Held back while a write is out, so an answer from before the write
   * cannot draw over the answer of the write.
   */
  async refresh(): Promise<void> {
    if (this._zoneId === null) {
      return;
    }
    if (this._saving()) {
      this._refreshAfterWrite = true;
      return;
    }

    const reads: Promise<void>[] = [];
    if (this._link() !== null) {
      reads.push(this._readCurrent());
    }
    if (this._history() !== null) {
      reads.push(this.loadHistory());
    }
    await Promise.all(reads);
  }

  private async _readCurrent(): Promise<void> {
    const zoneId = this._zoneId;
    if (zoneId === null) {
      return;
    }
    if (this._link() === null) {
      this._linkState.set('loading');
    }

    try {
      this._takeLink(zoneId, await this._service.current(zoneId));
    } catch {
      if (zoneId === this._zoneId && this._link() === null) {
        this._linkState.set('failed');
      }
    }
  }

  private _takeLink(zoneId: string, link: InviteLink): void {
    if (zoneId !== this._zoneId) {
      return;
    }
    this._link.set(link);
    this._linkState.set('loaded');
  }

  private async _write(send: () => Promise<void>): Promise<InviteWriteOutcome> {
    if (this._saving()) {
      return { state: 'failed', error: null };
    }

    this._saving.set(true);
    let outcome: InviteWriteOutcome;
    try {
      await send();
      outcome = { state: 'succeeded' };
    } catch (error) {
      outcome = { state: 'failed', error };
    }
    this._saving.set(false);

    if (this._refreshAfterWrite) {
      this._refreshAfterWrite = false;
      void this.refresh();
    }
    return outcome;
  }
}

function isNotWorking(error: unknown): boolean {
  return (
    error instanceof GatewayError && error.code === 'invite_link_not_working'
  );
}

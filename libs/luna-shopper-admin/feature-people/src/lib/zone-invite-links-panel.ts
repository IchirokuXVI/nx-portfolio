import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  DIRECTORY_SERVICE,
  type ZoneInviteLink,
  type ZoneInviteLinkPerson,
  type ZoneInviteLinks,
} from '@portfolio/luna-shopper-admin/data-access';
import { RECORD_CONTEXT } from '@portfolio/luna-shopper-admin/feature-resource';
import type {
  NamedAction,
  ResourceRow,
} from '@portfolio/luna-shopper-admin/models';
import { RecordSection } from '@portfolio/luna-shopper-admin/ui';
import { instant } from './people-format';
import type { ZoneRow } from './people-seed';
import { PEOPLE_STYLES } from './people-styles';
import { ActionConfirm, ActionRunner, isDangerAction } from './row-actions';
import { zoneInviteLinkActions } from './zone-invite-link-actions';

/** What the zone descriptor calls this panel among its children. */
export const ZONE_INVITE_LINKS_PANEL = 'invite-links';

/** One link of the zone, as a row of the panel, its words already translated. */
export interface InviteLinkRow {
  readonly link: ZoneInviteLink;
  /** Who made it and when. */
  readonly made: string;
  /** Its end, its limit with how many used it, and whether it asks first. */
  readonly terms: string;
  /** The chip: the state of the link. */
  readonly state: string;
  /** The tone of the chip. */
  readonly tone: 'good' | 'danger' | 'neutral';
  /** The people who used it, each with what came of it. */
  readonly people: readonly InviteLinkPersonRow[];
  /** What can be done to the link right now: "Revoke" on one that works. */
  readonly actions: readonly NamedAction<ResourceRow>[];
}

/** The working links, or the ended ones, under a heading of their own. */
export interface InviteLinkGroup {
  readonly key: 'working' | 'ended';
  /** A translation key. */
  readonly heading: string;
  readonly rows: readonly InviteLinkRow[];
}

/** One person who used a link. */
export interface InviteLinkPersonRow {
  readonly person: ZoneInviteLinkPerson;
  /** What came of it: joined with its time, waiting, rejected, and so on. */
  readonly outcome: string;
}

/**
 * The invite links of a zone, as a panel of the zone's Details (admin plan
 * 0076).
 *
 * The links that work come first, then the ended ones that somebody used:
 * the gateway answers both lists in that order, newest first, and an ended
 * link nobody used is in neither (backend plan 0287, target state 10). Each
 * row says who made the link and when, its end, its limit and how many used
 * it, whether it asks for approval, and its state. A working link shows its
 * token, as the code was shown, so an operator can tell a person which link
 * they hold.
 *
 * **A link opens to its people.** The button under a link shows who came
 * through it and what came of it.
 *
 * **"Revoke" is declared once**, in `zone-invite-link-actions.ts`, with the
 * rule that only a working link has it. This panel draws it and asks first
 * with the confirmation every operator action of this record uses. After it
 * the links are read again.
 *
 * The descriptor contract draws no list inside a section, so this is a part
 * of the zone's own, as its Members tab is. The links are a read of their
 * own, which this panel makes. It makes it again each time the page reads the
 * zone again, so an answer to a request on the Members tab shows here too.
 */
@Component({
  selector: 'lib-zone-invite-links-panel',
  imports: [RokuTranslatorPipe, RecordSection, ActionConfirm],
  template: `
    <lib-record-section
      [count]="count()"
      [heading]="'people.zones.inviteLinks.heading' | rokuT"
    >
      @if (actions.errorKey(); as key) {
        <p class="refusal" role="alert">{{ key | rokuT }}</p>
      }

      @if (failed()) {
        <p class="refusal" role="alert" data-links-failed>
          {{ 'people.zones.inviteLinks.failed' | rokuT }}
          <button (click)="load()" class="button small" type="button">
            {{ 'resource.action.retry' | rokuT }}
          </button>
        </p>
      } @else if (history() === null) {
        <p class="empty" role="status">
          {{ 'resource.list.loading' | rokuT }}
        </p>
      } @else if (groups().length === 0) {
        <p class="empty" data-empty>
          {{ 'people.zones.inviteLinks.empty' | rokuT }}
        </p>
      } @else {
        @for (group of groups(); track group.key) {
          <h3 class="group">{{ group.heading | rokuT }}</h3>
          <ul [attr.data-links]="group.key" class="links">
            @for (entry of group.rows; track entry.link.id) {
              <li [attr.data-link]="entry.link.id" class="link">
                <div class="row">
                  <span class="row-main">
                    <span class="row-title">{{ entry.made }}</span>
                    <span class="row-line">{{ entry.terms }}</span>
                    @if (entry.link.token; as token) {
                      <span class="token">
                        <span class="muted">{{
                          'people.zones.inviteLinks.token' | rokuT
                        }}</span>
                        <span class="mono" data-token>{{ token }}</span>
                      </span>
                    }
                  </span>
                  <span
                    [class.danger]="entry.tone === 'danger'"
                    [class.good]="entry.tone === 'good'"
                    class="chip"
                    data-state
                    >{{ entry.state }}</span
                  >
                </div>
                <div class="row-actions">
                  <button
                    (click)="toggle(entry.link.id)"
                    [attr.aria-controls]="'people-' + entry.link.id"
                    [attr.aria-expanded]="open().has(entry.link.id)"
                    class="button small"
                    type="button"
                    data-open-people
                  >
                    {{
                      'people.zones.inviteLinks.people'
                        | rokuT: { count: entry.people.length }
                    }}
                  </button>
                  @for (action of entry.actions; track action.name) {
                    <button
                      (click)="run(action, entry.link)"
                      [attr.data-action]="action.name"
                      [class.danger]="isDanger(action)"
                      [disabled]="actions.busy()"
                      class="button small"
                      type="button"
                    >
                      {{ action.label | rokuT }}
                    </button>
                  }
                </div>
                @if (open().has(entry.link.id)) {
                  @if (entry.people.length === 0) {
                    <p
                      [id]="'people-' + entry.link.id"
                      class="people-empty muted"
                    >
                      {{ 'people.zones.inviteLinks.nobody' | rokuT }}
                    </p>
                  } @else {
                    <ul
                      [id]="'people-' + entry.link.id"
                      class="people"
                      data-people
                    >
                      @for (row of entry.people; track $index) {
                        <li class="person">
                          <span class="person-name">{{
                            row.person.username
                          }}</span>
                          <span class="muted">{{ row.outcome }}</span>
                        </li>
                      }
                    </ul>
                  }
                }
              </li>
            }
          </ul>
        }
      }
    </lib-record-section>

    <lib-action-confirm [runner]="actions" />
  `,
  styles: [
    PEOPLE_STYLES,
    `
      /* A panel among the sections of the page, and not a page of its own. */
      :host {
        display: block;
        flex: none;
      }

      .links,
      .people {
        list-style: none;
      }

      .group {
        padding: var(--admin-space-3) var(--admin-space-4) var(--admin-space-1);
        border-block-start: 1px solid var(--admin-border);
      }

      .link {
        display: flex;
        flex-direction: column;
        gap: var(--admin-space-2);
        padding: var(--admin-space-3) var(--admin-space-4);
        border-block-start: 1px solid var(--admin-border);
      }

      /* The words and the state of a link: the frame is the link's. */
      .link > .row {
        align-items: flex-start;
        min-block-size: 0;
        padding: 0;
        border: none;
      }

      .link > .row-actions {
        justify-content: flex-start;
      }

      .token {
        display: flex;
        flex-wrap: wrap;
        gap: var(--admin-space-2);
        font-size: 0.8125rem;
      }

      .token .mono {
        overflow-wrap: anywhere;
        user-select: all;
        color: var(--admin-ink);
      }

      .people {
        border: 1px solid var(--admin-border);
        border-radius: var(--admin-radius-control);
      }

      .person {
        display: flex;
        flex-wrap: wrap;
        gap: var(--admin-space-1) var(--admin-space-3);
        justify-content: space-between;
        padding: var(--admin-space-2) var(--admin-space-3);
        border-block-start: 1px solid var(--admin-border);
        font-size: 0.875rem;
      }

      .person:first-child {
        border-block-start: none;
      }

      .person-name {
        overflow-wrap: anywhere;
        font-weight: 600;
      }

      .people-empty {
        font-size: 0.875rem;
      }

      .empty {
        padding: var(--admin-space-3) var(--admin-space-4);
        border-block-start: 1px solid var(--admin-border);
        color: var(--admin-ink-muted);
      }

      /* A refusal inside the frame of the section, edge to edge. */
      .refusal {
        border-inline: none;
        border-block-end: none;
        border-radius: 0;
        padding-inline: var(--admin-space-4);
      }

      @media (max-width: 47.99rem) {
        .button.small {
          min-block-size: 2.75rem;
        }
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZoneInviteLinksPanel {
  private readonly _directory = inject(DIRECTORY_SERVICE);
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _record = inject(RECORD_CONTEXT);

  readonly actions = new ActionRunner();

  /** The link actions, built once in this injection context. */
  private readonly _named =
    zoneInviteLinkActions() as readonly NamedAction<ResourceRow>[];

  /** The links as the gateway answered them, or `null` until it did. */
  readonly history = signal<ZoneInviteLinks | null>(null);
  /** Whether the last read failed. */
  readonly failed = signal(false);
  /** The links whose people are shown, by id. */
  readonly open = signal<ReadonlySet<string>>(new Set());

  /** The working links, then the ended ones. A group with no link is left out. */
  readonly groups = computed<readonly InviteLinkGroup[]>(() => {
    const history = this.history();
    if (history === null) {
      return [];
    }
    return [
      {
        key: 'working' as const,
        heading: 'people.zones.inviteLinks.working',
        rows: this._rows(history.working),
      },
      {
        key: 'ended' as const,
        heading: 'people.zones.inviteLinks.ended',
        rows: this._rows(history.ended),
      },
    ].filter((group) => group.rows.length > 0);
  });

  /** How many links the panel lists. */
  readonly count = computed(() => {
    const history = this.history();
    return history === null
      ? null
      : history.working.length + history.ended.length;
  });

  /** Each read of the zone is the panel's cue to read its links again. */
  private _reads = 0;

  constructor() {
    effect(() => {
      const zone = this._record.row() as ZoneRow | null;
      if (zone !== null) {
        untracked(() => void this.load());
      }
    });
  }

  async load(): Promise<void> {
    const id = this._record.id;
    if (id === '') {
      return;
    }
    const read = ++this._reads;
    this.failed.set(false);
    try {
      const history = await this._directory.zoneInviteLinks(id);
      if (read === this._reads) {
        this.history.set(history);
      }
    } catch {
      if (read === this._reads) {
        this.failed.set(true);
      }
    }
  }

  toggle(linkId: string): void {
    this.open.update((open) => {
      const next = new Set(open);
      if (!next.delete(linkId)) {
        next.add(linkId);
      }
      return next;
    });
  }

  /** Whether the button of an action is red, as its confirmation is. */
  isDanger(action: NamedAction<ResourceRow>): boolean {
    return isDangerAction(action);
  }

  /** Run one of a link's actions, asking first where it says to ask. */
  run(action: NamedAction<ResourceRow>, link: ZoneInviteLink): void {
    const zone = this._record.row() as ZoneRow | null;
    this.actions.start(action, link, {
      args: { name: link.createdByUsername, zone: zone?.name ?? '' },
      after: () => this._changed(),
    });
  }

  /**
   * A link moved, and the links are read again. The action waits for that
   * read, so "Revoke" is not offered a second time on a link that ended.
   * Nothing of the zone's own read changes with a link.
   */
  private async _changed(): Promise<void> {
    await this.load();
  }

  private _rows(links: readonly ZoneInviteLink[]): readonly InviteLinkRow[] {
    const locale = this._translator.locale();
    const t = (key: string, args?: Record<string, string | number>) =>
      this._translator.t(key, undefined, undefined, args);

    return links.map((link): InviteLinkRow => {
      const end =
        link.state === 'WORKING'
          ? link.expiresAt === null
            ? t('people.zones.inviteLinks.noEnd')
            : t('people.zones.inviteLinks.ends', {
                when: instant(link.expiresAt, locale),
              })
          : t('people.zones.inviteLinks.endedAt', {
              when: instant(link.endedAt, locale),
            });
      const limit =
        link.maxUses === null
          ? t('people.zones.inviteLinks.usedNoLimit', { used: link.useCount })
          : t('people.zones.inviteLinks.usedOf', {
              used: link.useCount,
              max: link.maxUses,
            });
      const approval = t(
        link.requiresApproval
          ? 'people.zones.inviteLinks.asks'
          : 'people.zones.inviteLinks.letsIn'
      );

      return {
        link,
        made: t('people.zones.inviteLinks.made', {
          name: link.createdByUsername,
          when: instant(link.createdAt, locale),
        }),
        terms: [end, limit, approval].join(' · '),
        state: t(`people.zones.inviteLinks.state.${link.state}`),
        tone:
          link.state === 'WORKING'
            ? 'good'
            : link.state === 'REVOKED'
              ? 'danger'
              : 'neutral',
        people: link.people.map((person) => ({
          person,
          outcome:
            person.outcome !== 'JOINED'
              ? t(`people.zones.inviteLinks.outcome.${person.outcome}`)
              : person.joinedAt === null
                ? t('people.zones.inviteLinks.outcome.joinedUndated')
                : t('people.zones.inviteLinks.outcome.JOINED', {
                    when: instant(person.joinedAt, locale),
                  }),
        })),
        actions: this._named.filter(
          (action) => action.available?.(link) ?? true
        ),
      };
    });
  }
}

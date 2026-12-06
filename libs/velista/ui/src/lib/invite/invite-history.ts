import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import type {
  InviteLink,
  InviteLinkHistory,
  InviteLinkPerson,
} from '@portfolio/velista/models';
import { ChevronDownIcon } from '../icons/icons';
import {
  endWords,
  joinedWords,
  madeWords,
  personWords,
  type InviteWords,
  type PersonWords,
} from './invite-words';

/** One row as the template draws it. */
interface HistoryRowVm {
  readonly link: InviteLink;
  readonly made: InviteWords;
  readonly joined: readonly InviteWords[];
  readonly end: InviteWords & { readonly working: boolean };
  readonly people: readonly {
    readonly person: InviteLinkPerson;
    readonly words: PersonWords;
  }[];
}

/**
 * Every link of a group (velista `0215`, frames 8 to 11): the ones that work, and the
 * ended ones folded under a heading that opens them.
 *
 * A row is a link, named by the day it was made. A press opens the row in place and
 * shows who made it and each person who used it. A working link's open row ends with
 * "Revoke this link", which is reported through `revoke`: nothing here edits a link.
 *
 * It injects nothing (rule D1). The locale and the clock come in as inputs, so a spec
 * can fix both.
 */
@Component({
  selector: 'lib-invite-history',
  imports: [NgTemplateOutlet, RokuTranslatorPipe, ChevronDownIcon],
  templateUrl: './invite-history.html',
  styleUrl: './invite-history.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InviteHistory {
  readonly history = input.required<InviteLinkHistory>();
  readonly locale = input.required<string>();
  readonly now = input<Date>(new Date());

  readonly revoke = output<InviteLink>();

  /** The ended links start folded, every time the history is drawn. */
  readonly endedOpen = signal(false);
  /** The row open in place, by link id, or null. One at a time. */
  readonly openId = signal<string | null>(null);

  readonly working = computed(() => this._rows(this.history().working));
  readonly ended = computed(() => this._rows(this.history().ended));

  toggleEnded(): void {
    this.endedOpen.update((open) => !open);
  }

  toggleRow(linkId: string): void {
    this.openId.update((open) => (open === linkId ? null : linkId));
  }

  private _rows(links: readonly InviteLink[]): HistoryRowVm[] {
    const locale = this.locale();
    const now = this.now();
    return links.map((link) => ({
      link,
      made: madeWords(link, locale, now),
      joined: joinedWords(link),
      end: endWords(link, locale, now),
      people: link.people.map((person) => ({
        person,
        words: personWords(person, locale),
      })),
    }));
  }
}

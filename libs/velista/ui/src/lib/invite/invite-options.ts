import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import {
  INVITE_MAX_USES_CHOICES,
  INVITE_TTL_CHOICES,
  type FailureCopy,
  type InviteLinkOptions,
} from '@portfolio/velista/models';
import { FailureMessage } from '../failure/failure-message';
import { SelectField, type SelectChoice } from '../field/select-field';
import { limitWords, ttlWords } from './invite-words';

const NEVER = 'never';
const NO_LIMIT = 'none';

/**
 * The options of an invite link, open under "Link options" (velista `0215`, frames 2,
 * 3 and 5): when it stops working, how many people can use it, whether an admin lets
 * each one in, and a second link.
 *
 * **There is no Save.** Each choice is reported at once through `changed`, with only
 * what changed. The parent sends it and hands back the value to draw: the chosen one
 * while it saves, the old one after a refusal. While `busy`, nothing is reported and
 * a choice is put back, so the options cannot race their own request.
 *
 * It injects nothing (rule D1). The parent owns the link and the store.
 */
@Component({
  selector: 'lib-invite-options',
  imports: [FailureMessage, RokuTranslatorPipe, SelectField],
  templateUrl: './invite-options.html',
  styleUrl: './invite-options.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InviteOptions {
  /** The options to draw: the link's, or the one being saved. */
  readonly options = input.required<InviteLinkOptions>();
  readonly busy = input(false);
  /** The words of a change that did not land, said under the options. */
  readonly failure = input<FailureCopy | null>(null);

  readonly changed = output<Partial<InviteLinkOptions>>();
  readonly makeNew = output<void>();

  /**
   * The five ends, plus the link's own when it is none of them: a link made by another
   * client still shows its real value rather than a blank box.
   */
  readonly ttlChoices = computed<SelectChoice[]>(() =>
    withValue(INVITE_TTL_CHOICES, this.options().ttlSeconds).map((ttl) => ({
      value: ttl === null ? NEVER : String(ttl),
      ...ttlWords(ttl),
    }))
  );

  readonly limitChoices = computed<SelectChoice[]>(() =>
    withValue(INVITE_MAX_USES_CHOICES, this.options().maxUses).map((max) => ({
      value: max === null ? NO_LIMIT : String(max),
      ...limitWords(max),
    }))
  );

  readonly ttlValue = computed(() => {
    const ttl = this.options().ttlSeconds;
    return ttl === null ? NEVER : String(ttl);
  });

  readonly limitValue = computed(() => {
    const max = this.options().maxUses;
    return max === null ? NO_LIMIT : String(max);
  });

  chooseTtl(value: string): void {
    const ttlSeconds = value === NEVER ? null : Number(value);
    if (ttlSeconds !== this.options().ttlSeconds) {
      this.changed.emit({ ttlSeconds });
    }
  }

  chooseLimit(value: string): void {
    const maxUses = value === NO_LIMIT ? null : Number(value);
    if (maxUses !== this.options().maxUses) {
      this.changed.emit({ maxUses });
    }
  }

  toggleApproval(event: Event): void {
    const box = event.target as HTMLInputElement;
    if (this.busy()) {
      // A controlled checkbox does not move back by itself: its binding did not change.
      box.checked = this.options().requiresApproval;
      return;
    }
    this.changed.emit({ requiresApproval: box.checked });
  }
}

/** The fixed choices, with the current value added in order when it is not one. */
function withValue(
  choices: readonly (number | null)[],
  value: number | null
): (number | null)[] {
  if (choices.includes(value)) {
    return [...choices];
  }
  const numbers = [...choices.filter((choice) => choice !== null), value].sort(
    (a, b) => (a ?? 0) - (b ?? 0)
  );
  return choices.includes(null) && choices[0] === null
    ? [null, ...numbers]
    : [...numbers, null];
}

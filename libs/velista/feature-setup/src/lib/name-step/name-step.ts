import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import {
  failureCopy,
  GatewayError,
  ProfileStore,
  SessionStore,
} from '@portfolio/velista/data-access';
import {
  normalizedUsername,
  USERNAME_MAX_LENGTH,
  USERNAME_SCOPE_DEFAULT,
  usernameLength,
  usernameProblem,
  type FailureCopy,
  type UsernameProblem,
} from '@portfolio/velista/models';
import { PageNavigation, retryClock } from '@portfolio/velista/platform';
import {
  FailureMessage,
  InfoIcon,
  SetupStepHeader,
  SpinnerIcon,
} from '@portfolio/velista/ui';
import { focusHeading } from '../focus-heading';
import { SetupFlow } from '../setup-flow';

/** The sentence each broken name rule draws under the field (velista `0160`). */
const PROBLEM_KEYS: Record<UsernameProblem, string> = {
  length: 'account.error.nameLength',
  characters: 'account.error.nameCharacters',
  letter: 'account.error.nameLetter',
  reserved: 'account.error.nameReserved',
};

/**
 * Step 1 of 3, the name (velista `0098`, section 5).
 *
 * ## The name already exists
 *
 * Registration generated one and the client never sends a display name (`0009`,
 * section 5.1), so the account is already "Brave Anchor" when this opens. The field is
 * therefore **empty**, with that name named beside it in a card, and the primary button
 * says what it will do: keep the card's name while the field is empty, continue as
 * whatever is typed once something is.
 *
 * ## What is written, and when
 *
 * Only on the primary button, and only a change. A blank field with the generated name
 * on the card writes nothing at all. A typed name is written once through
 * `ProfileStore.rename`. **Pick another one** asks the server for a name and swaps it
 * onto the card and writes nothing; if the person then keeps it, that is a change, and
 * the button writes it.
 *
 * Skip writes nothing, whatever is in the field or on the card.
 *
 * ## A name the server would refuse is never echoed as accepted
 *
 * `usernameProblem` is the server's rule, mirrored (velista `0160`). While a typed name
 * breaks it, the rule is drawn under the field, the field is marked invalid, the button
 * is disabled and says only Continue, and the note that repeats the name is gone. The
 * server stays the authority: its 400 still draws `account.error.badName`.
 */
@Component({
  selector: 'lib-setup-name-step',
  imports: [
    FailureMessage,
    RokuTranslatorPipe,
    InfoIcon,
    SetupStepHeader,
    SpinnerIcon,
  ],
  templateUrl: './name-step.html',
  styleUrl: './name-step.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NameStep {
  private readonly _flow = inject(SetupFlow);
  private readonly _profile = inject(ProfileStore);
  private readonly _session = inject(SessionStore);
  private readonly _pages = inject(PageNavigation);

  protected readonly maxLength = USERNAME_MAX_LENGTH;

  protected readonly typed = signal('');

  /** A name the server suggested, drawn on the card in place of the account's own. */
  private readonly _suggested = signal<string | null>(null);

  protected readonly suggesting = signal(false);
  protected readonly saving = signal(false);
  protected readonly failure = signal<FailureCopy | null>(null);

  /** The name the account has now: the profile's when it has answered, else the pair's. */
  private readonly _current = computed(() => this._session.username() ?? '');

  /** The name on the card, which is what the button keeps when the field is empty. */
  protected readonly cardName = computed(
    () => this._suggested() ?? this._current()
  );

  protected readonly trimmed = computed(() => this.typed().trim());

  /**
   * Code points of the name as the server stores it (spaces collapsed, trimmed, NFC),
   * so an emoji counts once, as the server counts it.
   */
  protected readonly length = computed(() =>
    usernameLength(normalizedUsername(this.typed()))
  );

  /** The key of the rule the typed name breaks, or null. A blank field breaks none. */
  protected readonly problem = computed(() => {
    if (this.trimmed() === '') {
      return null;
    }
    const problem = usernameProblem(this.typed());
    return problem === null ? null : PROBLEM_KEYS[problem];
  });

  /** The field is wrong while it breaks a rule, or after the server refused it. */
  protected readonly invalid = computed(
    () =>
      this.problem() !== null || this.failure()?.key === 'account.error.badName'
  );

  /** What describes the field: the broken rule first, then a server failure. */
  protected readonly describedBy = computed(() => {
    if (this.problem() !== null) {
      return 'setup-name-rule';
    }
    return this.failure() === null ? null : 'setup-name-error';
  });

  /**
   * The primary button's words, which say what pressing it will do. A name that breaks
   * a rule is not named, because the button would not continue as it.
   */
  protected readonly action = computed(() => {
    const typed = this.trimmed();
    if (typed === '') {
      return { key: 'setup.name.keep', name: this.cardName() };
    }
    return this.problem() === null
      ? { key: 'setup.name.continue', name: typed }
      : { key: 'setup.name.continuePlain', name: '' };
  });

  /** A typed name the server would refuse is not sent to be refused. */
  protected readonly canContinue = computed(
    () => !this.saving() && this.problem() === null
  );

  private readonly _heading = viewChild<ElementRef<HTMLElement>>('heading');

  constructor() {
    focusHeading(this._heading);
  }

  protected onInput(event: Event): void {
    this.typed.set((event.target as HTMLInputElement).value);
    this.failure.set(null);
  }

  /** Ask for another name and draw it on the card. Writes nothing. */
  protected async another(): Promise<void> {
    if (this.suggesting()) {
      return;
    }

    this.suggesting.set(true);
    this.failure.set(null);
    try {
      this._suggested.set(await this._profile.suggestUsername());
    } catch (error) {
      this.failure.set(failureCopy(error, null, GENERIC));
    } finally {
      this.suggesting.set(false);
    }
  }

  /** The keyboard's Go key and the primary both arrive here. */
  protected onSubmit(event: Event): void {
    event.preventDefault();
    void this.continue();
  }

  protected async continue(): Promise<void> {
    if (!this.canContinue()) {
      return;
    }

    const name = this.trimmed() === '' ? this.cardName() : this.trimmed();
    if (name === '' || name === this._current()) {
      await this._flow.go('place');
      return;
    }

    this.saving.set(true);
    this.failure.set(null);
    try {
      const outcome = await this._profile.rename(name, USERNAME_SCOPE_DEFAULT);
      if (outcome.state === 'failed') {
        this.failure.set(renameFailure(outcome.error));
        return;
      }
    } finally {
      this.saving.set(false);
    }

    await this._flow.go('place');
  }

  /** Back to the welcome, which is the only screen before this one. */
  protected back(): void {
    void this._pages.back(this._flow.path(''));
  }

  protected skip(): void {
    void this._flow.go('place');
  }
}

/** What a failure with no words of its own says, by whether it can pass later. */
const GENERIC = {
  retry: 'account.error.failed',
  refused: 'account.error.refused',
};

/**
 * The account screen's own copy for a refused rename, so the two say the same thing.
 *
 * Rate limited is five per hour and says when; a name the server will not take states
 * the rule; anything else is the account's generic pair.
 */
function renameFailure(error: unknown): FailureCopy {
  const code = error instanceof GatewayError ? error.code : null;
  const own =
    code === 'rate_limited'
      ? {
          key: 'account.error.tooManyRenames',
          args: { wait: retryAfterOf(error) },
        }
      : code === 'validation_failed'
        ? { key: 'account.error.badName' }
        : null;
  return failureCopy(error, own, GENERIC);
}

/** The server's own wait as `m:ss`, the shape the account screen draws it in. */
function retryAfterOf(error: unknown): string {
  return retryClock(
    error instanceof GatewayError ? (error.retryAfterSeconds ?? 0) : 0
  );
}

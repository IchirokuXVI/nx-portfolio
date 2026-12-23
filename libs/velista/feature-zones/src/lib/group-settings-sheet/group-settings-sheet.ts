import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
} from '@portfolio/localization/rokutranslator-angular';
import { ZoneStore } from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  ZONE_NAME_MAX_LENGTH,
  type FailureCopy,
} from '@portfolio/velista/models';
import {
  appPath,
  SheetNavigation,
  zoneIdOf,
} from '@portfolio/velista/platform';
import {
  ConfirmSheet,
  FailureMessage,
  SheetShell,
  SpinnerIcon,
} from '@portfolio/velista/ui';
import { shouldRefetch, zoneErrorKey } from '../zone-error-copy';

/** Which confirm, if any, is covering the settings sheet. */
type Pending = 'delete' | null;

/**
 * Rename the group, or delete it.
 *
 * Both governance actions in one sheet rather than two entries on the group page,
 * because the header is about the group's identity and a toolbar of destructive
 * controls above the lists would be a permanent invitation to a mistake. The join
 * code and its "Make a new join code" left this sheet with velista `0215`: a group is
 * shared through the invite sheet now.
 *
 * ## Delete gets a confirm with the name typed in
 *
 * Renaming is reversible by doing it again, so it saves directly. Deleting takes every
 * list, line and comment for every member with it, with no undo anywhere in the
 * product, so it asks for the group's name to be typed: an ordinary destructive confirm
 * is a two tap gesture that a phone in a pocket can complete (section 5.7).
 *
 * ## Delete is owner only and this sheet is staff
 *
 * An admin sees rename and no delete, from `myRole` (rule G2). Core
 * refuses them anyway, which is the half that actually protects the group; hiding the
 * button is the half that stops somebody being offered something that cannot work.
 */
@Component({
  selector: 'lib-group-settings-sheet',
  imports: [
    FailureMessage,
    RokuTranslatorPipe,
    ConfirmSheet,
    SheetShell,
    SpinnerIcon,
  ],
  templateUrl: './group-settings-sheet.html',
  styleUrl: './group-settings-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupSettingsSheet {
  private readonly _zones = inject(ZoneStore);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _route = inject(ActivatedRoute);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);

  readonly zoneId = zoneIdOf(this._route);
  readonly maxLength = ZONE_NAME_MAX_LENGTH;

  readonly zone = computed(() => this._zones.zoneById(this.zoneId()));

  /** The group's current name, and the field's starting value. */
  readonly groupName = computed(() => this.zone()?.name ?? '');

  /** Delete is owner only (section 5.4), read from `myRole` and never from a count. */
  readonly isOwner = computed(() => this.zone()?.myRole === 'OWNER');

  /** Null until the field is touched, so the group's own name is what shows. */
  private readonly _typedName = signal<string | null>(null);

  readonly name = computed(() => this._typedName() ?? this.groupName());

  readonly pending = signal<Pending>(null);
  readonly busy = signal(false);
  readonly failure = signal<FailureCopy | null>(null);

  readonly canSave = computed(() => {
    const next = this.name().trim();
    return next !== '' && next !== this.groupName() && !this.busy();
  });

  async save(): Promise<void> {
    if (!this.canSave()) {
      return;
    }

    await this._run(() =>
      this._zones.renameZone(this.zoneId(), this.name().trim())
    );

    if (this.failure() === null) {
      // The store already holds the new name, so the header behind this sheet is
      // correct the instant it closes.
      await this.dismiss();
    }
  }

  /** Delete the group, then leave for the dashboard: there is nothing behind this. */
  async remove(): Promise<void> {
    await this._run(() => this._zones.deleteZone(this.zoneId()));

    if (this.failure() === null) {
      // A replace and not a push: the group this sheet was opened over is gone, so
      // its URL and this one both have to leave the stack (plan 0031).
      await this._sheet.leaveTo(
        appPath(this._locale(), this._basePath, 'home')
      );
    }
  }

  /** Cancel, Escape, the scrim, and the back button all arrive here. */
  async dismiss(): Promise<void> {
    await this._sheet.dismiss(
      appPath(this._locale(), this._basePath, 'zones', this.zoneId())
    );
  }

  /** Closing a confirm without going ahead leaves the settings sheet where it was. */
  cancelPending(): void {
    if (!this.busy()) {
      this.pending.set(null);
      this.failure.set(null);
    }
  }

  onNameInput(event: Event): void {
    this._typedName.set((event.target as HTMLInputElement).value);
  }

  /** The shared shape of both writes: busy, run, translate the failure. */
  private async _run(
    send: () => Promise<{ state: 'succeeded' | 'failed'; error?: unknown }>
  ): Promise<void> {
    this.busy.set(true);
    this.failure.set(null);

    const outcome = await send();
    this.busy.set(false);

    if (outcome.state === 'failed') {
      this.failure.set(zoneErrorKey(outcome.error, 'zone.governance'));

      if (shouldRefetch(outcome.error, 'zone.governance')) {
        // The caller's role changed underneath the control they pressed, so every
        // affordance drawn from `myRole` is now wrong. Re-reading is what puts them
        // back in step, and the sentence above says so while it happens.
        void this._zones.loadZone(this.zoneId());
      }
    }
  }
}

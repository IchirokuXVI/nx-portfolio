import { computed, inject, Injectable, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { RokuLocaleStore } from '@portfolio/localization/rokutranslator-angular';
import {
  ProfileStore,
  ShoppingProfileStore,
} from '@portfolio/velista/data-access';
import { APP_BASE_PATH, type ShoppingProfile } from '@portfolio/velista/models';
import {
  appPath,
  RETURN_URL_PARAM,
  safeReturnUrl,
  TourStore,
} from '@portfolio/velista/platform';

/** Where a step can send the person, relative to the setup's own path. */
export type SetupStep = '' | 'name' | 'place' | 'shops' | 'done';

/** What the last step decided, for the finish's table. */
export interface ChainsAnswer {
  readonly on: number;
  readonly total: number;
}

/**
 * The setup's one store (velista `0098`, section 1), provided by `SetupLayout`.
 *
 * **It holds no answer that is not already written.** Each step writes its own answer
 * when its button is pressed (section 7), through the store that owns the field: the
 * name through `ProfileStore`, the code and the chains through `ShoppingProfileStore`.
 * So closing the app halfway keeps what was answered, and this class is only the
 * routing between steps, the profile they write to, and the way out.
 *
 * The one thing kept here is the chain count the last step settled on, because the
 * finish draws it and the profile holds only the refusals, not how many chains there
 * were to refuse.
 */
@Injectable()
export class SetupFlow {
  private readonly _profile = inject(ProfileStore);
  private readonly _shopping = inject(ShoppingProfileStore);
  private readonly _router = inject(Router);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);
  private readonly _tour = inject(TourStore);

  /**
   * The page the setup guard refused, when it was not home and is one to trust.
   *
   * Read once, as the setup opens: the steps move between each other by plain paths,
   * so the parameter is gone from the address after the first step, and this class
   * lives as long as the setup does. A new account that a link let straight into a
   * group ends the setup on that group and not on home.
   */
  private readonly _returnUrl = safeReturnUrl(
    inject(ActivatedRoute).snapshot.queryParamMap.get(RETURN_URL_PARAM)
  );

  /**
   * The profile the setup writes to: the default one (section 10).
   *
   * Every account has one, because the first read creates it, so null means only
   * "not read yet" or "the read failed".
   */
  readonly shoppingProfile = computed<ShoppingProfile | null>(() => {
    const profiles = this._shopping.profiles();
    return profiles.find((profile) => profile.isDefault) ?? profiles[0] ?? null;
  });

  /** How the profile read got on, for a step that cannot draw without it. */
  readonly shoppingState = this._shopping.state;

  /** The chains the last step left on, out of how many, once it has been pressed. */
  readonly chains = signal<ChainsAnswer | null>(null);

  constructor() {
    this.loadProfiles();
  }

  /**
   * Read the shopping profiles, unless they are already held.
   *
   * Public so a step's retry line can ask again after a failure.
   */
  loadProfiles(): void {
    if (this._shopping.profiles().length === 0) {
      void this._shopping.load();
    }
  }

  /** The URL of one of the setup's screens. */
  path(step: SetupStep): string {
    const segments = step === '' ? ['setup'] : ['setup', step];
    return appPath(this._locale(), this._basePath, ...segments);
  }

  /** Move to another step. */
  async go(step: SetupStep): Promise<void> {
    await this._router.navigateByUrl(this.path(step));
  }

  /**
   * Leave the setup, marked as over, for home (section 7), or for the page the guard
   * refused when it carried one.
   *
   * The mark is written first and not awaited: the person is finished with the flow
   * whatever the network thinks, and `ProfileStore` answers the guard from its own
   * copy on this tick. No thanks comes through here, Show me around through
   * {@link tour}, and `SetupLayout` calls the same mark on its way out for every route
   * that does neither.
   *
   * The navigation replaces the setup's entry, as the tour's does, so back from the
   * page it ends on never opens a finished setup again. A person whose first entry in
   * this document was the setup loses nothing by it: that entry is replaced, not
   * popped, and the back control of the page it ends on walks to its fallback.
   *
   * A carried address that is the setup itself counts as none: going there would
   * leave the person on the screen they pressed to leave, with no other way out.
   */
  async finish(): Promise<void> {
    this._profile.completeSetup();
    const carried =
      this._returnUrl !== null && !this.isSetupUrl(this._returnUrl)
        ? this._returnUrl
        : null;
    await this._router.navigateByUrl(
      carried ?? appPath(this._locale(), this._basePath, 'home'),
      { replaceUrl: true }
    );
  }

  /**
   * Whether an address in the app is one of the setup's own screens, under either
   * mount and any locale (or none, which the locale guard would insert).
   */
  private isSetupUrl(url: string): boolean {
    let segments: string[];
    try {
      const primary = this._router.parseUrl(url).root.children['primary'];
      segments = primary?.segments.map((segment) => segment.path) ?? [];
    } catch {
      // An address the router cannot read is not one to go to either.
      return true;
    }
    if (segments[0] === 'velista') {
      segments = segments.slice(1);
    }
    return segments[0] === 'setup' || segments[1] === 'setup';
  }

  /**
   * Leave the setup, marked as over, into the tour (velista `0099`, section 8).
   *
   * The only place the tour starts by itself, and it starts because the person asked.
   * The tour goes home on its own, replacing this screen, so back after it does not
   * land on the finish again.
   */
  async tour(): Promise<void> {
    this._profile.completeSetup();
    await this._tour.start();
  }
}

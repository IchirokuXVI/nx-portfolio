import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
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
  CategoryStore,
  LineStore,
  listErrorKey,
  ListStore,
} from '@portfolio/velista/data-access';
import { categoryName, type FailureCopy } from '@portfolio/velista/models';
import { SheetNavigation } from '@portfolio/velista/platform';
import { FailureMessage, SheetShell } from '@portfolio/velista/ui';
import { ChoiceKeys } from '../choice-keys';
import { LineWriteQueue } from '../line-detail-sheet/line-write-queue';
import { LineGoneNotice, watchLineGone } from '../line-gone/line-gone';
import { canSetLineCategory } from '../line-page/line-category';
import { watchLineName } from '../line-page/line-name';
import { lineUrls } from '../line-page/line-urls';
import { selectAbilities } from '../select-list-state';

/** One radio row of the sheet. */
export interface CategoryChoiceVm {
  /** A root of the tree, or null for "No category". */
  readonly categoryId: string | null;
  readonly name: string;
  readonly selected: boolean;
}

/**
 * Which root category a line with no product is in, or none (velista `0225`).
 *
 * The supermarket sheet's shape: a press picks, writes the one field and closes, and
 * a press on the row that is already the answer closes with nothing written.
 *
 * It has a footer that one has not, with Cancel and the words of a refused save, as
 * the comments sheet has: the tree is some thirty rows, and nothing under the last of
 * them is on screen.
 *
 * The rows are the roots of the catalog's tree in its own order, read once per
 * session by `CategoryStore`. A line whose category the catalog deleted marks no
 * row, so "No category" can still be pressed to clear it.
 *
 * It covers the line page and, opened from the line sheet, the list page. The write
 * waits its turn in {@link LineWriteQueue}, because that line sheet sends the name and
 * the amount it had pending as it makes room for this one.
 *
 * Its URL can be opened with no row pressed, so it asks {@link canSetLineCategory} for
 * itself and closes onto the page it covers when the answer is no.
 */
@Component({
  selector: 'lib-line-category-sheet',
  imports: [
    FailureMessage,
    RokuTranslatorPipe,
    SheetShell,
    ChoiceKeys,
    LineGoneNotice,
  ],
  templateUrl: './line-category-sheet.html',
  styleUrl: './line-category-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineCategorySheet {
  private readonly _lines = inject(LineStore);
  private readonly _lists = inject(ListStore);
  private readonly _categories = inject(CategoryStore);
  private readonly _queue = inject(LineWriteQueue);
  private readonly _route = inject(ActivatedRoute);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _urls = lineUrls();
  private readonly _shell = viewChild.required(SheetShell);

  /** The sheet is on its way out or gone, so nothing that lands later closes it again. */
  private _leaving = false;

  /** The row being written, `undefined` for none, so every row can wait. */
  readonly saving = signal<string | null | undefined>(undefined);
  readonly failure = signal<FailureCopy | null>(null);

  readonly gone = watchLineGone({
    listId: this._urls.listId,
    lineId: this._urls.lineId,
    close: () => this.dismiss(),
  });

  private readonly _line = computed(() =>
    this._lines
      .linesIn(this._urls.listId())
      .find((line) => line.id === this._urls.lineId())
  );

  private readonly _name = watchLineName(() => this._line());

  readonly lineName = computed(() => this._name()?.text ?? '');

  /**
   * Whether this reader may set the category of this line, or null while the line or
   * the reader's permissions on the list are not read.
   */
  private readonly _allowed = computed((): boolean | null => {
    const line = this._line();
    if (line === undefined) {
      return null;
    }
    const zoneId = this._urls.zoneId();
    const list = this._lists
      .listsIn(zoneId)
      .find((held) => held.id === this._urls.listId());
    if (list === undefined) {
      const state = this._lists.stateOf(zoneId);
      return state === 'loaded' || state === 'failed' ? false : null;
    }
    return canSetLineCategory(line, selectAbilities(list.myPermissions));
  });

  readonly failed = computed(() => this._categories.state() === 'failed');
  readonly loading = computed(
    () =>
      !this.failed() && (!this._categories.loaded() || this._allowed() === null)
  );

  readonly choices = computed<readonly CategoryChoiceVm[]>(() => {
    const line = this._line();
    const locale = this._locale();
    this._translator.loaded();
    if (line === undefined || this.failed() || this._allowed() !== true) {
      return [];
    }

    const chosen = line.categoryId;
    return [
      {
        categoryId: null,
        name: this._translator.t('list.page.categoryNone', undefined, locale),
        selected: chosen === null,
      },
      ...this._categories.roots().map(
        ({ root }): CategoryChoiceVm => ({
          categoryId: root.id,
          name: categoryName(root, locale),
          selected: root.id === chosen,
        })
      ),
    ];
  });

  constructor() {
    // The browser's own back button takes the sheet away without `dismiss`.
    inject(DestroyRef).onDestroy(() => {
      this._leaving = true;
    });

    void this._categories.ensure();

    // Refused: a line with a product, or a reader who may not write the list. A save
    // that is out ends first, and closes the sheet by itself when it lands.
    effect(() => {
      if (this._allowed() === false && this.saving() === undefined) {
        untracked(() => {
          if (!this._onItsWayOut()) {
            void this.dismiss();
          }
        });
      }
    });
  }

  retry(): void {
    // The button that was pressed goes away while the tree is read again.
    this._shell().focusPanel();
    void this._categories.ensure();
  }

  /**
   * A press on the row that is already the answer, which changes no radio and so
   * fires no `change`. It returns nothing on purpose: a listener that answers false
   * cancels the click, and a cancelled click on a radio never checks it.
   */
  pressed(choice: CategoryChoiceVm): void {
    if (choice.selected) {
      void this.pick(choice.categoryId);
    }
  }

  /** A row was picked: write it, and close on success. */
  async pick(categoryId: string | null): Promise<void> {
    const line = this._line();
    if (
      line === undefined ||
      this._allowed() !== true ||
      this.saving() !== undefined ||
      this._onItsWayOut()
    ) {
      return;
    }

    // The row that is already the answer: nothing to write.
    if (line.categoryId === categoryId) {
      await this.dismiss();
      return;
    }

    // Every row is disabled while it saves, and a disabled control loses the focus.
    this._shell().focusPanel();
    this.saving.set(categoryId);
    this.failure.set(null);

    const outcome = await this._queue.run(line.id, async () => {
      await this._lines.whenWritten(line.id);
      return this._lines.updateLine(line.id, { categoryId });
    });

    if (outcome.state === 'failed') {
      // The store already put the old value back, and the rows read the store.
      this.saving.set(undefined);
      this.failure.set(listErrorKey(outcome.error, 'lines.write'));
      return;
    }

    // The person may have left while it saved, and a second pop would take them off
    // the page underneath as well.
    if (!this._onItsWayOut()) {
      await this.dismiss();
    }
  }

  /** The scrim, Escape and Cancel all arrive here, and so does a refusal. */
  async dismiss(): Promise<void> {
    // Not `_onItsWayOut`: the shell emits this with its fall already played.
    if (this._leaving) {
      return;
    }
    this._leaving = true;
    // The page this sheet covers, for a sheet opened from its own URL.
    await this._sheet.dismiss(
      this._route.snapshot.data['overLinePage'] === true
        ? this._urls.line()
        : this._urls.list()
    );
  }

  /**
   * Whether the sheet is closing or gone. The browser's back button plays the shell's
   * fall before the router destroys the sheet, so for that long only the shell knows.
   */
  private _onItsWayOut(): boolean {
    return this._leaving || this._shell().closing();
  }
}

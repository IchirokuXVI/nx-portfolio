import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import { CategoryStore, LineStore } from '@portfolio/velista/data-access';
import { categoryName } from '@portfolio/velista/models';
import { SheetNavigation } from '@portfolio/velista/platform';
import { SheetShell } from '@portfolio/velista/ui';
import { ChoiceKeys } from '../choice-keys';
import { LineGoneNotice, watchLineGone } from '../line-gone/line-gone';
import { watchLineName } from '../line-page/line-name';
import { lineUrls } from '../line-page/line-urls';
import { listErrorKey } from '../list-error-copy';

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
 */
@Component({
  selector: 'lib-line-category-sheet',
  imports: [RokuTranslatorPipe, SheetShell, ChoiceKeys, LineGoneNotice],
  templateUrl: './line-category-sheet.html',
  styleUrl: './line-category-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineCategorySheet {
  private readonly _lines = inject(LineStore);
  private readonly _categories = inject(CategoryStore);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _urls = lineUrls();
  private readonly _shell = viewChild.required(SheetShell);

  /** The row being written, `undefined` for none, so every row can wait. */
  readonly saving = signal<string | null | undefined>(undefined);
  readonly errorKey = signal<string | null>(null);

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

  readonly failed = computed(() => this._categories.state() === 'failed');
  readonly loading = computed(
    () => !this._categories.loaded() && !this.failed()
  );

  readonly choices = computed<readonly CategoryChoiceVm[]>(() => {
    const line = this._line();
    const locale = this._locale();
    this._translator.loaded();
    if (line === undefined || this.failed()) {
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
    void this._categories.ensure();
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
    if (line === undefined || this.saving() !== undefined) {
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
    this.errorKey.set(null);

    const outcome = await this._lines.updateLine(line.id, { categoryId });

    if (outcome.state === 'failed') {
      // The store already put the old value back, and the rows read the store.
      this.saving.set(undefined);
      this.errorKey.set(
        listErrorKey(outcome.error, 'lines.write') ?? 'list.error.failed'
      );
      return;
    }

    await this.dismiss();
  }

  /** The scrim, Escape and the back button all arrive here. */
  async dismiss(): Promise<void> {
    await this._sheet.dismiss(this._urls.line());
  }
}

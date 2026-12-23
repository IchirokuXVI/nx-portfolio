import type { RokuTranslatorService } from '@portfolio/localization/rokutranslator-angular';
import {
  basketRowLists,
  basketRowProduct,
  boughtOver,
  catalogName,
  formatVisitMoment,
  isMeasured,
  QUANTITY_COARSE_FROM,
  rowBoughtOver,
  type BasketListRef,
  type BasketParticipant,
  type BasketProduct,
  type BasketRow,
  type BasketRowEntry,
  type BasketRowState,
  type LineCategoryLabel,
  type LineUnit,
} from '@portfolio/velista/models';
import { formatAmount, formatQuantity } from '@portfolio/velista/platform';
import { productSizeText, type ListPickerRow } from '@portfolio/velista/ui';

/**
 * The three sentences every row on the basket has to be able to say, in one
 * place (plan 0044, sections 4.2 and 4.3).
 *
 * Pure functions taking a translator rather than a pipe in a template, for two
 * reasons. The captions are **conditional on data** ("Marc got 2" against "Guest
 * 2 says they had none" against nothing at all), and a template that branched
 * three ways on each of two fields would be unreadable and untestable. And the
 * same sentences are needed by the settle sheet, which is a different component
 * on the same line.
 */

/**
 * The fields naming somebody actually reads, and nothing more.
 *
 * Structural rather than {@link BasketParticipant}, because the face row names
 * {@link BasketPresenceEntry}s — who is connected right now — and those carry no id
 * under that name, no join time and no device. Both satisfy this, so one pair of
 * functions names a person whichever of the two the caller is holding, and the face
 * and the sheet row can never disagree about what somebody is called.
 */
export type NameableParticipant = Pick<
  BasketParticipant,
  'kind' | 'displayName' | 'guestNumber'
> & {
  /**
   * Optional rather than picked, because a {@link BasketPresenceEntry} does not have
   * one: luna `0054` puts the username on the participant view and not on the presence
   * broadcast, which carries the least it can. A face with no username falls through
   * exactly as it did before, so the two callers keep sharing one pair of functions.
   */
  readonly username?: string | null;
};

/** What a caller can tell these functions that the basket itself does not carry. */
export interface ParticipantNameOptions {
  /**
   * The reader's own account username, for their own row.
   *
   * **Core stores no `displayName` for an `OWNER`** (`basket-sharing.service.ts`
   * creates the row with a null name and a null guest number), so the owner's own
   * participant arrives anonymous and there is nothing on the basket to name them
   * with. The account knows, and only for the reader themself: nobody else's username
   * is on this screen, which is why this is one optional argument rather than a lookup.
   */
  readonly ownName?: string | null;
}

/**
 * What to call somebody.
 *
 * A guest who typed nothing is `Guest N`, from the number the server keeps, which
 * is unique within the basket and stable for the life of the participant. A guest
 * who typed something is shown by it — and the caller must still mark them
 * visibly as a guest, because **the name is for reading and the participant is
 * the identity**: two guests can both be "Dani" and this function will happily
 * return that twice (backend `0051`, section 3.5).
 *
 * ## An unnamed participant is not automatically a guest
 *
 * This used to end at "Guest" for anybody with no name and no number, and the one
 * participant that describes is the **owner**, whose row core deliberately creates
 * unnamed. So the person who made the basket was called Guest, on their own basket,
 * and since every guest is `Guest N` the whole header collapsed to one label with one
 * pair of initials: every face on the screen drew the same two letters.
 *
 * The number is what a guest has and an account holder does not, so it is what the
 * fallback branches on. A `GUEST` with neither is `Guest`; anybody else is named by
 * their account where the reader has it and by what they are otherwise.
 *
 * ## "Owner" and "Member" are the last resort, and they stay
 *
 * `0051` added those two, correctly, as the honest thing to say about somebody the
 * reader had not been given a name for, and they replaced a worse bug where the owner
 * was listed on their own basket as "Guest". But a role is still a place where a
 * person belongs, and the reason one was reached at all is a **backend absence**: core
 * created an owner's row with a null name, and the join screen sent nothing for a
 * signed in joiner. Luna `0054` section 2 carries the account holder's username on the
 * participant, so {@link NameableParticipant.username} now sits between the guest
 * number and the role word.
 *
 * The role fallback is **not deleted** with it, and that is deliberate. A basket
 * generated before that plan shipped carries no username for anybody, and the fallback
 * is what those baskets keep drawing; deleting it would make them draw an empty string.
 *
 * ## A name is still not an identity
 *
 * A username does not make somebody verified to the other people in the shop; it makes
 * them nameable. Two guests may still both type "Dani", the participant id is still
 * the attribution, and the guest ring and the guest tag are exactly where `0051` left
 * them.
 */
export function participantName(
  person: NameableParticipant | null | undefined,
  translator: RokuTranslatorService,
  locale: string,
  options: ParticipantNameOptions = {}
): string {
  if (!person) {
    return '';
  }
  // Typed on purpose, so it wins. A signed in participant may still type a name on the
  // join screen, and if they did they said it deliberately (luna `0054`, section 2.4).
  if (person.displayName !== null && person.displayName !== '') {
    return person.displayName;
  }
  const own = options.ownName?.trim();
  if (own !== undefined && own !== '') {
    return own;
  }
  const username = person.username?.trim();
  if (username !== undefined && username !== '') {
    return username;
  }
  if (person.guestNumber !== null) {
    return translator.t('basket.people.guestNumbered', undefined, locale, {
      count: person.guestNumber,
    });
  }
  if (person.kind !== 'GUEST') {
    // Somebody with an account this basket carries no username for, which after luna
    // `0054` means a basket generated before that plan shipped. What they are is the
    // only true thing left to say about them, and it is a great deal truer than
    // "Guest".
    return translator.t(
      person.kind === 'OWNER' ? 'basket.people.owner' : 'basket.people.member',
      undefined,
      locale
    );
  }
  return translator.t('basket.people.guest', undefined, locale);
}

/**
 * When a visit or a link ends, as one string a sentence interpolates (velista
 * `0094`).
 *
 * "18:40" today, and "tomorrow, 07:15" on any other day, which is section 9's
 * rule: a bare time is ambiguous to somebody who cannot glance at a clock. The
 * two halves come from {@link formatVisitMoment} and the join is a copy key, so
 * a language that writes the day after the time can say so.
 *
 * The share sheet does **not** use this. It has a key per shape, because its
 * sentence is built around the moment rather than interpolating it.
 *
 * @param now Passed in rather than read from the clock, so a spec can place the
 *   moment on either side of midnight.
 */
export function visitTime(
  at: Date,
  translator: RokuTranslatorService,
  locale: string,
  now: Date = new Date()
): string {
  const moment = formatVisitMoment(at, locale, now);
  return moment.day === null
    ? moment.time
    : translator.t('basket.time.dayAndTime', undefined, locale, {
        day: moment.day,
        time: moment.time,
      });
}

/**
 * The letters in somebody's bubble on the face row.
 *
 * Derived from {@link participantName}, so a face and the name beside it in the people
 * sheet can never disagree about who they are about.
 *
 * **Code points, not `slice`.** Slicing cuts a surrogate pair in half, so a name
 * starting with an emoji drew the replacement character; that is `ListViewers`' rule
 * and `accountInitial`'s, and this is the third copy of it because the three draw the
 * same bubble.
 *
 * The guest number is **kept**, and that is the point of the function. Every guest's
 * name begins with the same word, so an initial alone makes `Guest 1` and `Guest 2`
 * one indistinguishable face repeated; the number is the only thing that tells two
 * unnamed guests apart, and it is already what the rest of the screen calls them.
 */
export function participantInitials(
  person: NameableParticipant | null | undefined,
  translator: RokuTranslatorService,
  locale: string,
  options: ParticipantNameOptions = {}
): string {
  if (!person) {
    return '';
  }

  const name = participantName(person, translator, locale, options);
  const initial = (Array.from(name.trim())[0] ?? '').toLocaleUpperCase(locale);

  // A number only where the name did not come from a person: somebody who typed
  // "Dani" is `D`, and appending the number they also happen to have would label
  // them with a fact the screen otherwise never shows them by.
  //
  // A username counts as a person's name for exactly that reason, so it belongs in
  // this test beside the other two. Only a guest carries a number at all, and one who
  // has an account username is not the anonymous row the number exists to tell apart.
  const named =
    (person.displayName !== null && person.displayName !== '') ||
    (options.ownName ?? '').trim() !== '' ||
    (person.username ?? '').trim() !== '';

  return !named && person.guestNumber !== null
    ? `${initial}${person.guestNumber}`
    : initial;
}

export function touchedCaption(
  row: BasketRow,
  people: ReadonlyMap<string, BasketParticipant>,
  translator: RokuTranslatorService,
  locale: string,
  meId: string | null,
  ownName: string | null = null
): string | null {
  if (row.touchedBy === null) {
    return null;
  }

  const name = participantName(people.get(row.touchedBy), translator, locale, {
    ownName: row.touchedBy === meId ? ownName : null,
  });
  if (name === '') {
    return null;
  }

  // **The state and not the numbers.** `NOT_AVAILABLE` closes a row without
  // anything being bought, so `bought` and `left` cannot tell the two apart and a
  // caption derived from them would say "Marc got it" about a shop that had none,
  // which claims a purchase that never happened. The server decides the state
  // (backend `0130`, section 4) and this reads it.
  if (row.state === 'NOT_AVAILABLE') {
    return translator.t('basket.touched.none', undefined, locale, { name });
  }
  if (row.bought === 0) {
    // Touched without anything being bought: a rename, or a purchase somebody has
    // since taken back. There is no honest sentence about a purchase, so there is
    // none.
    return null;
  }

  return row.state === 'DONE'
    ? translator.t('basket.touched.got', undefined, locale, { name })
    : translator.t('basket.touched.gotSome', undefined, locale, {
        name,
        // "Marc got 250 g" for a weight (velista `0182`).
        count: isMeasured(row.unit)
          ? formatAmount(row.bought, row.unit, locale)
          : row.bought,
      });
}

/**
 * Who got the row, for the default row's second line (velista `0211`, target
 * state 4), or how much was got with no name.
 *
 * **Only a `BOUGHT` act names a buyer.** An entry carries its newest act alone,
 * and `touchedBy` is the newest act of the row: after Ana bought 1 of 3 and Dana
 * pressed Not today, both say Dana, who bought nothing. So a name is drawn only
 * when every entry that holds a buy has a `BOUGHT` act, all by one person;
 * otherwise the line says how much was got and names nobody. "They had none"
 * stays {@link touchedCaption}'s: that act is the newest one by its nature.
 *
 * **Under a list heading the entry answers for itself**, as the state and the
 * bar do: its own bought, asked and state, and its own act for the buyer. Pass
 * the entry as `entry`; the row's figures are used everywhere else.
 */
export function buyerCaption(
  row: BasketRow,
  people: ReadonlyMap<string, BasketParticipant>,
  translator: RokuTranslatorService,
  locale: string,
  meId: string | null,
  ownName: string | null = null,
  entry: BasketRowEntry | null = null
): string | null {
  return (
    buyerLine(row, people, translator, locale, meId, ownName, entry)?.text ??
    null
  );
}

/** The default row's second line, and whether it says what was got of what was asked. */
export interface BuyerLine {
  readonly text: string;
  /**
   * The sentence carries both figures, "Ana got 1 of 3", so a reader who hears
   * it needs no bare "1 of 3" beside it.
   */
  readonly saysProgress: boolean;
}

/** {@link buyerCaption}, with whether the sentence says the progress. */
export function buyerLine(
  whole: BasketRow,
  people: ReadonlyMap<string, BasketParticipant>,
  translator: RokuTranslatorService,
  locale: string,
  meId: string | null,
  ownName: string | null = null,
  entry: BasketRowEntry | null = null
): BuyerLine | null {
  // Under a list heading, the entry seen as a row of one: its numbers, its
  // state and its act.
  const row: BasketRow =
    entry === null
      ? whole
      : {
          ...whole,
          state: entry.state,
          bought: entry.bought,
          asked: entry.asked,
          left: entry.left,
          unit: entry.unit,
          touchedBy: entry.act?.participantId ?? null,
          entries: [entry],
        };
  if (row.state === 'NOT_AVAILABLE') {
    const text = touchedCaption(row, people, translator, locale, meId, ownName);
    return text === null ? null : { text, saysProgress: false };
  }
  if (row.bought === 0) {
    return null;
  }

  const holding = (row.entries ?? []).filter((held) => held.bought > 0);
  const buyers = new Set(
    holding.map((held) =>
      held.act?.outcome === 'BOUGHT' ? held.act.participantId : null
    )
  );
  const [only] = buyers;
  const name =
    buyers.size === 1 && only !== null && only !== undefined
      ? participantName(people.get(only), translator, locale, {
          ownName: only === meId ? ownName : null,
        })
      : '';
  const say = (amount: number): string =>
    formatAmount(amount, row.unit, locale);

  if (row.state === 'DONE') {
    return {
      saysProgress: false,
      text:
        name === ''
          ? translator.t('basket.defaultRow.gotCount', undefined, locale, {
              count: drawnCount(row.bought, row.unit),
              amount: say(row.bought),
            })
          : translator.t('basket.touched.got', undefined, locale, { name }),
    };
  }
  // A row that is not done but asks nothing, or holds all it asks or more
  // (skipped after buys, or one list bought above its ask): "Got 2 of 0" and
  // "Got 3 of 3" would mislead, so the line says only what was got. So does a
  // row where one list was bought above its ask while another still asks:
  // "Ana got 4 of 6" would hide the 1 more, which only the bare progress says.
  if (
    row.asked <= 0 ||
    row.bought >= row.asked ||
    rowBoughtOver({ entries: row.entries ?? [] }) > 0
  ) {
    return {
      saysProgress: false,
      text:
        name === ''
          ? translator.t('basket.defaultRow.gotCount', undefined, locale, {
              count: drawnCount(row.bought, row.unit),
              amount: say(row.bought),
            })
          : translator.t('basket.touched.gotSome', undefined, locale, {
              name,
              count: say(row.bought),
            }),
    };
  }
  // Bought in part: what was got of what the row asks, "Ana got 1 of 3": the
  // row's totals over all its lists, or the entry's under its list heading.
  return {
    saysProgress: true,
    text:
      name === ''
        ? translator.t('basket.defaultRow.gotCountOf', undefined, locale, {
            count: drawnCount(row.bought, row.unit),
            bought: say(row.bought),
            asked: say(row.asked),
          })
        : translator.t('basket.defaultRow.gotSomeOf', undefined, locale, {
            name,
            bought: say(row.bought),
            asked: say(row.asked),
          }),
  };
}

/**
 * The number an amount is drawn with, for the plural of its sentence: i18next
 * skips plurals when `count` is a string, and a measured amount arrives
 * formatted. 1000 g is drawn "1 kg" and is singular; 1500 g ("1,5 kg") and
 * 250 g are plural.
 */
function drawnCount(amount: number, unit: LineUnit | undefined): number {
  return isMeasured(unit) && amount >= QUANTITY_COARSE_FROM
    ? amount / 1000
    : amount;
}

export function quantityCaption(
  row: Pick<BasketRow, 'state' | 'bought' | 'asked' | 'left' | 'unit'> & {
    /** A row's entries; absent on an entry, which answers for itself. */
    readonly entries?: BasketRow['entries'];
  },
  translator: RokuTranslatorService,
  locale: string
): string {
  // Bought above the ask (velista `0184`): "1,5 kg of 1 kg · 500 g more". `asked`
  // counts only what met the ask (backend `0274`), so it is the ask as it stands.
  const over =
    row.entries === undefined
      ? boughtOver(row)
      : rowBoughtOver({ entries: row.entries });
  if (over > 0 && row.state !== 'NOT_AVAILABLE') {
    const say = (amount: number): string | number =>
      isMeasured(row.unit) ? formatAmount(amount, row.unit, locale) : amount;
    return translator.t('basket.row.boughtOfOver', undefined, locale, {
      bought: say(row.bought),
      asked: say(row.asked),
      over: say(over),
    });
  }
  if (isMeasured(row.unit)) {
    return measuredCaption(row, translator, locale);
  }
  if (row.state === 'PARTLY') {
    return translator.t('basket.row.boughtOf', undefined, locale, {
      bought: row.bought,
      asked: row.asked,
    });
  }
  if (row.state === 'DONE' || row.state === 'NOT_AVAILABLE') {
    // Both are finished, and both say what was got out of what was asked for. A
    // `NOT_AVAILABLE` row says "0 of 6", which is true and is the sentence the
    // glyph beside it needs: the shop had none of the six. A row this shopping
    // list bought two of and somebody else finished reads "2 of 2", because
    // `asked` counts this shopping list alone (velista `0142`, section 2).
    return translator.t('basket.row.boughtOf', undefined, locale, {
      bought: row.bought,
      asked: row.asked,
    });
  }
  return row.left > 1
    ? translator.t('basket.line.wanted', undefined, locale, {
        count: row.left,
      })
    : '';
}

/**
 * {@link quantityCaption} for a weight or a volume (velista `0182`, section 3).
 *
 * **Its amount is always drawn**, at one gram as at a kilo: "1 kg" is the fact a
 * shopper weighs against, where "×1" on a count was noise. Wanted, it says what is
 * left ("750 g"). Partly settled and done, what was got of what was asked ("250 g
 * of 750 g"), through the same sentence a count uses, with the amounts as words.
 */
function measuredCaption(
  row: Pick<BasketRow, 'state' | 'bought' | 'asked' | 'left' | 'unit'>,
  translator: RokuTranslatorService,
  locale: string
): string {
  if (
    row.state === 'PARTLY' ||
    row.state === 'DONE' ||
    row.state === 'NOT_AVAILABLE'
  ) {
    return translator.t('basket.row.boughtOf', undefined, locale, {
      bought: formatAmount(row.bought, row.unit, locale),
      asked: formatAmount(row.asked, row.unit, locale),
    });
  }
  return row.left > 0 ? formatQuantity(row.left, row.unit, locale) : '';
}

/**
 * The one line under the name of a crossed out row (velista `0093`, `0142`), as
 * a key.
 *
 * "No longer on the list" for a `REMOVED` row. For a `BOUGHT_ELSEWHERE` row, where
 * the buy was made, from the note of the row: through another shopping list, on
 * the list page, or "Already bought" for any other note. **It names nobody**: who
 * bought it is in the changes sheet, and the other shopping list is never named,
 * because the server does not send it.
 */
export function crossedOutNoteKey(
  row: Pick<BasketRow, 'state' | 'note'>
): string {
  if (row.state === 'REMOVED') {
    return 'basket.line.removed';
  }
  switch (row.note) {
    case 'BOUGHT_ON_ANOTHER_BASKET':
      return 'basket.line.boughtFromAnotherList';
    case 'BOUGHT_ON_THE_LIST':
      return 'basket.line.boughtFromTheList';
    default:
      return 'basket.line.alreadyBought';
  }
}

/**
 * The name a row is drawn under (velista `0139`, sections 1 and 2): the product,
 * as the catalog cards print it, name then brand then size, on a row of one; the
 * line's own words on a row whose lines hold no product, and on a row whose
 * product the read could not name.
 *
 * One function, for the row and the sheet's title, so the two cannot disagree.
 */
export function basketRowName(
  row: BasketRow,
  products: ReadonlyMap<string, BasketProduct>,
  translator: RokuTranslatorService,
  locale: string
): string {
  const product = basketRowProduct(row, products);
  if (product === null) {
    return row.content;
  }
  const size = productSizeText(
    product.size,
    product.unit,
    locale,
    (key, args) => translator.t(key, undefined, locale, args),
    product.approxWeight,
    product
  );
  return [
    catalogName(product.name, locale),
    product.brand?.trim() ?? '',
    size ?? '',
  ]
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * The lists that ask for a row, as its caption names them (velista `0139`,
 * section 1): "Compra semanal, Básicos, Cocina".
 *
 * The lists this reader was served are named, once each, joined with commas. A
 * list the reader was not served is counted in words and never named: "Compra
 * semanal and 1 more list", or "Another list" for a guest, who is served none.
 * Null for a row with no entry, which is a `REMOVED` row.
 */
export function listsCaption(
  row: BasketRow,
  lists: ReadonlyMap<string, BasketListRef>,
  translator: RokuTranslatorService,
  locale: string
): string | null {
  const { names, others } = basketRowLists(row, lists);
  if (names.length === 0) {
    return others === 0
      ? null
      : translator.t('basket.row.otherLists', undefined, locale, {
          count: others,
        });
  }
  const named = names.join(', ');
  return others === 0
    ? named
    : translator.t('basket.row.listsAndMore', undefined, locale, {
        names: named,
        count: others,
      });
}

/**
 * The amount a row draws (velista `0190`, decision B): what is still to get, and
 * what was asked on a row that is bought or that the shop had none of. Of a row, or
 * of one of its entries under a list heading.
 */
export function drawnAmount(
  of: Pick<BasketRowEntry, 'state' | 'left' | 'asked'>
): number {
  return of.state === 'DONE' || of.state === 'NOT_AVAILABLE'
    ? of.asked
    : of.left;
}

/**
 * One drawn row of the page: the row, and the line of it that is drawn when the page
 * is grouped by list, which draws a row once for each of its lines. Null otherwise.
 */
export interface DrawnRowRef {
  readonly rowKey: string;
  readonly lineId: string | null;
}

/** One row of the same name in another category, as the popover and the sheet say it. */
export interface RowNamesake extends DrawnRowRef {
  /** The category in words, or null while nobody can say it ({@link rowCategoryText}). */
  readonly category: string | null;
  /** "Mum's list · Mum's flat", or null when no list can be said. */
  readonly where: string | null;
  /** The amount its own row draws ({@link drawnAmount}): "2", or "750 g". */
  readonly amount: string;
}

/** What {@link rowNamesakes} reads of the page. */
export interface RowNamesakeFacts {
  readonly lists: ReadonlyMap<string, BasketListRef>;
  readonly categoryLabelOf: (categoryId: string | null) => LineCategoryLabel;
  /** Whether the page is grouped by list, so each line of a row is drawn alone. */
  readonly byList: boolean;
  readonly translator: RokuTranslatorService;
  readonly locale: string;
}

/**
 * The category of a row in words (velista `0226`): its name, "No category" when it
 * has none, and "Unknown category" when it stores one that left the tree (the owner,
 * 2026-12-22). Null for one that nobody can name while the tree is not read: it has a
 * category, so "No category" would be false, and it may still exist.
 */
export function rowCategoryText(
  categoryId: string | null,
  facts: Pick<RowNamesakeFacts, 'categoryLabelOf' | 'translator' | 'locale'>
): string | null {
  const label = facts.categoryLabelOf(categoryId);
  switch (label.kind) {
    case 'named':
      return label.name;
    case 'unread':
      return null;
    case 'unknown':
      return facts.translator.t(
        'basket.category.unknown',
        undefined,
        facts.locale
      );
    case 'none':
      return facts.translator.t(
        'basket.category.none',
        undefined,
        facts.locale
      );
  }
}

/**
 * The rows of one name in other categories, in words (velista `0226`, targets 15
 * and 20), one for each row the page draws. One list says its group too; several are
 * named as the row names them.
 */
export function rowNamesakes(
  rows: readonly BasketRow[],
  facts: RowNamesakeFacts
): readonly RowNamesake[] {
  const drawn = facts.byList
    ? rows.flatMap((row) => row.entries.map((entry) => ({ row, entry })))
    : rows.map((row) => ({ row, entry: null }));
  return drawn.map(({ row, entry: line }) => {
    const entries = line === null ? row.entries : [line];
    const served = new Set(
      entries.map((entry) =>
        entry.listId === null ? undefined : facts.lists.get(entry.listId)
      )
    );
    const only = served.size === 1 ? [...served][0] : undefined;
    return {
      rowKey: row.rowKey,
      lineId: line?.lineId ?? null,
      category: rowCategoryText(row.categoryId, facts),
      where:
        only === undefined
          ? listsCaption(
              { ...row, entries },
              facts.lists,
              facts.translator,
              facts.locale
            )
          : `${only.name} · ${only.zoneName}`,
      amount: formatAmount(drawnAmount(line ?? row), row.unit, facts.locale),
    };
  });
}

/** `Intl.ListFormat`, which the TypeScript library of this workspace does not declare. */
type ListFormatConstructor = new (
  locale: string,
  options: { readonly style: 'long'; readonly type: 'conjunction' }
) => { format(items: readonly string[]): string };

/**
 * The row's lists as a sentence reads them, "Weekly shop and Office" or "Compra
 * semanal y Oficina", for the supermarket notice (velista `0211`, target state
 * 7, as its boards draw it). Joined by `Intl.ListFormat` in the reader's
 * language. A row with lists this reader was not served says them as
 * {@link listsCaption} does, "Weekly shop and 1 more list".
 */
export function listsSentence(
  row: BasketRow,
  lists: ReadonlyMap<string, BasketListRef>,
  translator: RokuTranslatorService,
  locale: string
): string | null {
  const { names, others } = basketRowLists(row, lists);
  if (others > 0 || names.length < 2) {
    return listsCaption(row, lists, translator, locale);
  }
  const ListFormat = (Intl as unknown as { ListFormat?: ListFormatConstructor })
    .ListFormat;
  try {
    return ListFormat === undefined
      ? names.join(', ')
      : new ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
          names
        );
  } catch {
    return names.join(', ');
  }
}

/**
 * The quiet line about this row having been put off, or null (velista `0092`,
 * section 3).
 *
 * Three cases and they are three: the row is skipped now; it was skipped and the
 * server says when; it was skipped and the server sent no date. The third is a
 * guard rather than a case anybody meets, and it draws the undated sentence
 * rather than a sentence with a hole in it.
 *
 * **The date is the server\u2019s** (`noteAt`, which is its `skippedAt`) and it is
 * only formatted here. Nothing on this side decides that twelve hours have
 * passed: it reads a row that already says so, which is why a `SKIPPED` row and a
 * `SKIPPED_EARLIER` one are two answers from the server rather than one answer
 * and a clock.
 *
 * Here beside the row\u2019s other three sentences rather than in the component, for
 * the reason they are here: the date formatting is worth a test of its own, and
 * the testing translator echoes its key without its values, so the only place the
 * argument can be asserted is a direct call.
 */
export function skipCaption(
  row: Pick<BasketRow, 'state' | 'note' | 'noteAt'>,
  translator: RokuTranslatorService,
  locale: string
): string | null {
  if (row.state === 'SKIPPED') {
    return translator.t('basket.skip.caption', undefined, locale);
  }
  if (row.note !== 'SKIPPED_EARLIER') {
    return null;
  }
  if (row.noteAt === null) {
    return translator.t('basket.skip.earlier', undefined, locale);
  }

  return translator.t('basket.skip.earlierOn', undefined, locale, {
    date: formatDay(row.noteAt, locale),
  });
}

/**
 * One date, in the reader\u2019s language.
 *
 * `Intl` rather than `DatePipe`, which is this library\u2019s convention: the pipe
 * needs `registerLocaleData` per locale and a `LOCALE_ID` this app does not set,
 * because the language is runtime state rather than the shell\u2019s build time
 * locale. An unrecognised tag throws a `RangeError`, and an ISO date is a poorer
 * caption than a localized one but a better one than no row at all.
 */
function formatDay(at: Date, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** The states that leave a line still to buy: what the server counts as pending. */
const STILL_TO_BUY: ReadonlySet<BasketRowState> = new Set([
  'WANTED',
  'PARTLY',
  'SKIPPED',
]);

/**
 * The basket list picker's rows (velista `0116`): every list a line can go to,
 * each household's lists together in the order the server first names that
 * household, and how many of the list's lines are still to buy.
 *
 * That is the order the target sheet it replaces used, so the lists do not move
 * for anybody who learned them there. The count is per entry, since an entry is one
 * line on one list, and it counts what the server would call pending: wanted,
 * partly bought and skipped for now.
 */
export function listPickerRows(
  lists: readonly BasketListRef[],
  rows: readonly BasketRow[]
): readonly ListPickerRow[] {
  const pending = new Map<string, number>();
  for (const row of rows) {
    for (const entry of row.entries) {
      if (entry.listId !== null && STILL_TO_BUY.has(entry.state)) {
        pending.set(entry.listId, (pending.get(entry.listId) ?? 0) + 1);
      }
    }
  }

  const zones: string[] = [];
  for (const list of lists) {
    if (!zones.includes(list.zoneId)) {
      zones.push(list.zoneId);
    }
  }

  return zones.flatMap((zoneId) =>
    lists
      .filter((list) => list.zoneId === zoneId)
      .map((list) => ({
        listId: list.listId,
        name: list.name,
        zoneName: list.zoneName,
        pending: pending.get(list.listId) ?? 0,
      }))
  );
}

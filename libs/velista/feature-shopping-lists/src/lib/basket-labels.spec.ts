import type { RokuTranslatorService } from '@portfolio/localization/rokutranslator-angular';
import type {
  BasketListRef,
  BasketParticipant,
  BasketProduct,
  BasketRow,
  BasketRowEntry,
} from '@portfolio/velista/models';
import {
  basketRowName,
  buyerCaption,
  buyerLine,
  crossedOutNoteKey,
  listPickerRows,
  listsCaption,
  listsSentence,
  participantInitials,
  participantName,
  quantityCaption,
  rowCategoryText,
  rowNamesakes,
  skipCaption,
  touchedCaption,
} from './basket-labels';

/**
 * The row's three sentences (plan 0044, sections 4.2 and 4.3).
 *
 * A translator that echoes its key and its values rather than one that
 * interpolates, so every assertion is about **which sentence was chosen and what
 * it was given**, never about rendered English. The real translator would make
 * these tests pass or fail on a copy edit, which is not what any of them is for.
 */
const translator = {
  t: (key: string, _ns?: string, _locale?: string, values?: unknown) =>
    values === undefined ? key : `${key}:${JSON.stringify(values)}`,
} as unknown as RokuTranslatorService;

function person(over: Partial<BasketParticipant> = {}): BasketParticipant {
  return {
    id: 'p-1',
    kind: 'GUEST',
    displayName: null,
    username: null,
    guestNumber: 2,
    userId: null,
    joinedAt: null,
    lastSeenAt: null,
    shareLinkId: 'link-1',
    ...over,
  };
}

/**
 * The owner's participant row, exactly as core creates it.
 *
 * No display name and no guest number, which is not an oversight in the fixture: it
 * is what `basket-sharing.service.ts` writes, and it is the shape that made
 * the whole face row draw one repeated bubble.
 */
function owner(over: Partial<BasketParticipant> = {}): BasketParticipant {
  return person({
    id: 'p-owner',
    kind: 'OWNER',
    displayName: null,
    guestNumber: null,
    userId: 'u-1',
    shareLinkId: null,
    ...over,
  });
}

function row(over: Partial<BasketRow> = {}): BasketRow {
  return {
    rowKey: 'zl-1',
    content: 'Milk',
    left: 3,
    bought: 0,
    asked: 3,
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    productId: null,
    touchedBy: null,
    touchedAt: null,
    usual: null,
    categoryId: null,
    entries: [entry(null)],
    ...over,
  };
}

function entry(
  listId: string | null,
  over: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  return {
    lineId: `zl-${listId ?? 'none'}`,
    listId,
    content: 'Milk',
    itemIds: [],
    favoriteItemId: null,
    canWrite: listId !== null,
    tripItemId: null,
    skipped: false,
    closed: false,
    act: null,
    left: 3,
    bought: 0,
    asked: 3,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    ...over,
  };
}

function ref(listId: string, name: string): BasketListRef {
  return { listId, name, zoneId: 'z', zoneName: 'Home' };
}

describe('participantName', () => {
  it('shows what a guest typed', () => {
    expect(
      participantName(person({ displayName: 'Dani' }), translator, 'en')
    ).toBe('Dani');
  });

  it('gives a guest who skipped the prompt their number', () => {
    // Stable for the life of the participant and unique within the basket, which
    // is what makes "Guest 2" a name somebody can use out loud in a shop.
    expect(participantName(person(), translator, 'en')).toBe(
      'basket.people.guestNumbered:{"count":2}'
    );
  });

  it('returns the same name for two guests who typed the same thing', () => {
    // The point of backend 0051 section 3.5, asserted rather than assumed: the
    // name is for reading and the **participant** is the identity, so nothing
    // may be keyed by this and the caller must still mark both as guests.
    const one = person({ id: 'p-1', displayName: 'Dani' });
    const two = person({ id: 'p-2', displayName: 'Dani' });

    expect(participantName(one, translator, 'en')).toBe(
      participantName(two, translator, 'en')
    );
    expect(one.id).not.toBe(two.id);
  });

  it('never says "you" about the reader, because the phone may not be theirs', () => {
    // Plan 0052 section 2.1. `ParticipantNameOptions.you` is deleted rather than
    // left unused: four people work one list in a shop and read it on each other's
    // phones, so "you" was the one label here whose meaning depended on whose hand
    // the device was in. The reader is named like everybody else.
    expect(
      participantName(person({ displayName: 'Ana' }), translator, 'en', {
        ownName: 'Daniel',
      })
    ).toBe('Ana');
  });

  it('is empty for somebody who is not on the basket', () => {
    // A participant id that resolves to nobody, which happens when a line was
    // touched by somebody since removed. An empty name is what stops the caller
    // drawing "  got it".
    expect(participantName(undefined, translator, 'en')).toBe('');
  });

  it('does not call the owner a guest', () => {
    // Core creates the owner's participant row with no display name and no guest
    // number, so the fallback that ends at "Guest" described exactly one person:
    // whoever made the basket, on their own basket.
    expect(participantName(owner(), translator, 'en')).toBe(
      'basket.people.owner'
    );
  });

  it('names the reader from their account where the basket cannot', () => {
    // The other half of the same absence. Only the reader's own name is available,
    // because nobody else's username is on this screen at all.
    expect(
      participantName(owner(), translator, 'en', { ownName: 'Daniel' })
    ).toBe('Daniel');
  });

  it('prefers the username the basket carries over the role word', () => {
    // Plan 0052 section 2.2. "Owner" is a role where a person belongs, and the only
    // reason it was reached was that core wrote the row with a null name. Luna 0054
    // carries the account holder's username, and this is what it is for.
    expect(participantName(owner({ username: 'marc' }), translator, 'en')).toBe(
      'marc'
    );
  });

  it('prefers a typed name over the username', () => {
    // A signed in participant may still type a name on the join screen, and if they
    // did they said it on purpose (luna 0054, section 2.4).
    expect(
      participantName(
        owner({ username: 'marc', displayName: 'Marc at the shop' }),
        translator,
        'en'
      )
    ).toBe('Marc at the shop');
  });

  it('prefers the reader’s own account name over the username on their row', () => {
    // Both name the same person and `ownName` is the fresher of the two: the username
    // on a participant is a snapshot taken at join time, so somebody who has since
    // renamed their account would otherwise read their old name on their own row.
    expect(
      participantName(owner({ username: 'marc' }), translator, 'en', {
        ownName: 'Daniel',
      })
    ).toBe('Daniel');
  });

  it('still gives a guest with no username their number', () => {
    // The fallback order is not disturbed by the new field: a guest has no account
    // and `Guest N` is still what tells two unnamed ones apart.
    expect(participantName(person(), translator, 'en')).toBe(
      'basket.people.guestNumbered:{"count":2}'
    );
  });

  it('keeps the role word for a basket generated before the username existed', () => {
    // **The fallback is not deleted with the field's arrival** (section 2.2). A basket
    // made before luna 0054 shipped carries no username for anybody, and this is what
    // those baskets keep drawing; without it they would draw an empty string.
    expect(participantName(owner({ username: null }), translator, 'en')).toBe(
      'basket.people.owner'
    );
  });
});

/**
 * The bubbles on the face row.
 *
 * The bug these exist for: the header sliced two characters off the label, and every
 * label began with the same word, so an owner and three guests drew four identical
 * faces. The fix has to be asserted as **difference**, not as any particular letter.
 */
describe('participantInitials', () => {
  it('tells two unnamed guests apart', () => {
    const one = participantInitials(
      person({ guestNumber: 1 }),
      translator,
      'en'
    );
    const two = participantInitials(
      person({ guestNumber: 2 }),
      translator,
      'en'
    );

    expect(one).not.toBe(two);
  });

  it('tells the owner apart from a guest', () => {
    expect(participantInitials(owner(), translator, 'en')).not.toBe(
      participantInitials(person(), translator, 'en')
    );
  });

  it('uses the initial of a name somebody typed, and not their number', () => {
    // A guest who typed "Dani" is `D`. Appending the number they also happen to
    // have would label them with a fact the screen never shows them by.
    expect(
      participantInitials(
        person({ displayName: 'dani', guestNumber: 2 }),
        translator,
        'en'
      )
    ).toBe('D');
  });

  it('does not cut a surrogate pair in half', () => {
    // `slice(0, 2)` on an emoji name drew the replacement character. Code points,
    // which is `ListViewers`' rule and `accountInitial`'s.
    const initials = participantInitials(
      person({ displayName: '🐟 Dani' }),
      translator,
      'en'
    );

    expect(initials).toBe('🐟');
  });
});

describe('touchedCaption', () => {
  const people = new Map([['p-1', person({ displayName: 'Marc' })]]);

  it('says nothing about a row nobody has touched', () => {
    expect(touchedCaption(row(), people, translator, 'en', null)).toBeNull();
  });

  it('says who finished it', () => {
    expect(
      touchedCaption(
        row({ left: 0, bought: 3, state: 'DONE', touchedBy: 'p-1' }),
        people,
        translator,
        'en',
        null
      )
    ).toBe('basket.touched.got:{"name":"Marc"}');
  });

  it('says how many when it is partly done', () => {
    expect(
      touchedCaption(
        row({ left: 1, bought: 2, state: 'PARTLY', touchedBy: 'p-1' }),
        people,
        translator,
        'en',
        null
      )
    ).toBe('basket.touched.gotSome:{"name":"Marc","count":2}');
  });

  /**
   * The case the whole `state` field exists for. A row somebody bought out and a
   * row the shop had none of are both **finished**, so no pair of numbers can tell
   * them apart, and one of the two sentences claims a purchase that never
   * happened.
   */
  it('distinguishes "they had none" from "they got it"', () => {
    expect(
      touchedCaption(
        row({ state: 'NOT_AVAILABLE', touchedBy: 'p-1' }),
        people,
        translator,
        'en',
        null
      )
    ).toBe('basket.touched.none:{"name":"Marc"}');

    expect(
      touchedCaption(
        row({ left: 0, bought: 3, state: 'DONE', touchedBy: 'p-1' }),
        people,
        translator,
        'en',
        null
      )
    ).toBe('basket.touched.got:{"name":"Marc"}');
  });

  /**
   * Touched without anything being bought: a rename, or a purchase somebody has
   * since taken back. There is no honest sentence about a purchase.
   */
  it('says nothing about a row that was touched but never bought', () => {
    expect(
      touchedCaption(
        row({ touchedBy: 'p-1', bought: 0 }),
        people,
        translator,
        'en',
        null
      )
    ).toBeNull();
  });

  it('says nothing for a participant this basket does not hold', () => {
    expect(
      touchedCaption(
        row({ bought: 1, state: 'PARTLY', touchedBy: 'p-nobody' }),
        new Map(),
        translator,
        'en',
        null
      )
    ).toBeNull();
  });

  /**
   * The reader is named like everybody else, because the screen is four people
   * reading one list on **each other's** phones: "you got it" is unreadable when
   * the phone in your hand is not yours (plan 0052, section 2.1).
   */
  it('names the reader by their own account name', () => {
    expect(
      touchedCaption(
        row({ left: 0, bought: 3, state: 'DONE', touchedBy: 'p-owner' }),
        new Map([['p-owner', owner()]]),
        translator,
        'en',
        'p-owner',
        'Daniel'
      )
    ).toBe('basket.touched.got:{"name":"Daniel"}');
  });
});

describe('quantityCaption', () => {
  it('draws nothing for a single wanted thing', () => {
    // "×1" is noise on a row that already says what it is.
    expect(quantityCaption(row({ left: 1, asked: 1 }), translator, 'en')).toBe(
      ''
    );
  });

  it('draws the count when more than one is wanted', () => {
    expect(quantityCaption(row({ left: 3 }), translator, 'en')).toBe(
      'basket.line.wanted:{"count":3}'
    );
  });

  it('draws both numbers when a row is partly bought', () => {
    // What was got **and** what was asked for, so nobody has to do arithmetic in
    // an aisle.
    expect(
      quantityCaption(
        row({ state: 'PARTLY', bought: 2, left: 1, asked: 3 }),
        translator,
        'en'
      )
    ).toBe('basket.row.boughtOf:{"bought":2,"asked":3}');
  });

  it('draws both numbers once a row is finished', () => {
    expect(
      quantityCaption(
        row({ state: 'DONE', bought: 3, left: 0, asked: 3 }),
        translator,
        'en'
      )
    ).toBe('basket.row.boughtOf:{"bought":3,"asked":3}');
  });

  /**
   * "0 of 6" is true and is the sentence the glyph beside it needs: the shop had
   * none of the six, and nothing was bought.
   */
  it('says nothing was got on a row the shop had none of', () => {
    expect(
      quantityCaption(
        row({ state: 'NOT_AVAILABLE', bought: 0, left: 6, asked: 6 }),
        translator,
        'en'
      )
    ).toBe('basket.row.boughtOf:{"bought":0,"asked":6}');
  });

  /**
   * An entry answers for itself under a list's heading, which is what lets a row
   * two households asked for say each household's own numbers.
   */
  it('draws an entry’s own numbers when it is handed one', () => {
    expect(
      quantityCaption(
        entry('l-1', { state: 'PARTLY', bought: 2, left: 4, asked: 6 }),
        translator,
        'en'
      )
    ).toBe('basket.row.boughtOf:{"bought":2,"asked":6}');
  });

  /**
   * Velista `0184`, criterion 5: a row bought above its ask says what of it was
   * the extra. `asked` counts only what met the ask (backend `0274`), so two
   * 750 g packs on a line that asked a kilo read "1,5 kg of 1 kg · 500 g more".
   */
  describe('a row bought above its ask (velista 0184)', () => {
    it('says the extra beside what was got of what was asked', () => {
      expect(
        quantityCaption(
          row({
            unit: 'GRAM',
            state: 'DONE',
            bought: 1500,
            left: 0,
            asked: 1000,
            entries: [
              entry('l-1', {
                unit: 'GRAM',
                bought: 1500,
                left: 0,
                asked: 1000,
              }),
            ],
          }),
          translator,
          'es'
        )
      ).toBe(
        'basket.row.boughtOfOver:{"bought":"1,5 kg","asked":"1 kg","over":"500 g"}'
      );
    });

    it('says a count bought above its ask the same way', () => {
      expect(
        quantityCaption(
          row({
            state: 'DONE',
            bought: 4,
            left: 0,
            asked: 3,
            entries: [entry('l-1', { bought: 4, left: 0, asked: 3 })],
          }),
          translator,
          'en'
        )
      ).toBe('basket.row.boughtOfOver:{"bought":4,"asked":3,"over":1}');
    });

    it('sums the extra per list, so a list that still asks cancels nothing', () => {
      expect(
        quantityCaption(
          row({
            unit: 'GRAM',
            state: 'PARTLY',
            bought: 1500,
            left: 750,
            asked: 1750,
            entries: [
              entry('l-1', {
                unit: 'GRAM',
                bought: 1500,
                left: 0,
                asked: 1000,
              }),
              entry('l-2', { unit: 'GRAM', bought: 0, left: 750, asked: 750 }),
            ],
          }),
          translator,
          'es'
        )
      ).toContain('"over":"500 g"');
    });

    it('is unchanged with nothing over', () => {
      expect(
        quantityCaption(
          row({
            unit: 'GRAM',
            state: 'DONE',
            bought: 1000,
            left: 0,
            asked: 1000,
            entries: [
              entry('l-1', {
                unit: 'GRAM',
                bought: 1000,
                left: 0,
                asked: 1000,
              }),
            ],
          }),
          translator,
          'es'
        )
      ).toBe('basket.row.boughtOf:{"bought":"1 kg","asked":"1 kg"}');
    });

    it('reads an entry handed alone by its own numbers', () => {
      expect(
        quantityCaption(
          entry('l-1', {
            unit: 'GRAM',
            state: 'DONE',
            bought: 1500,
            left: 0,
            asked: 1000,
          }),
          translator,
          'es'
        )
      ).toContain('basket.row.boughtOfOver');
    });
  });

  /**
   * Velista `0182`, criterion 5: a weight draws its amount always, at one gram as
   * at a kilo, because "1 kg" is the fact and "×1" was the noise.
   */
  describe('a line asked for by weight', () => {
    it('draws its amount at one, where a count draws nothing', () => {
      expect(
        quantityCaption(
          row({ unit: 'GRAM', left: 1, asked: 1 }),
          translator,
          'es'
        )
      ).toBe('1 g');
      expect(
        quantityCaption(
          row({ unit: 'GRAM', left: 1000, asked: 1000 }),
          translator,
          'es'
        )
      ).toBe('1 kg');
      expect(
        quantityCaption(row({ left: 1, asked: 1 }), translator, 'es')
      ).toBe('');
    });

    it('draws what is wanted in grams', () => {
      expect(
        quantityCaption(
          row({ unit: 'GRAM', left: 750, asked: 750 }),
          translator,
          'es'
        )
      ).toBe('750 g');
    });

    it('draws what was got of what was asked when partly settled', () => {
      expect(
        quantityCaption(
          row({
            unit: 'GRAM',
            state: 'PARTLY',
            bought: 250,
            left: 500,
            asked: 750,
          }),
          translator,
          'es'
        )
      ).toBe('basket.row.boughtOf:{"bought":"250 g","asked":"750 g"}');
    });

    it('draws the whole amount once done, in kilos from a thousand', () => {
      expect(
        quantityCaption(
          row({
            unit: 'GRAM',
            state: 'DONE',
            bought: 1500,
            left: 0,
            asked: 1500,
          }),
          translator,
          'es'
        )
      ).toBe('basket.row.boughtOf:{"bought":"1,5 kg","asked":"1,5 kg"}');
    });
  });
});

/**
 * The caption that must never appear for a guest (velista `0090`, section 9.1).
 *
 * **One question, one answer.** Backend `0136` replaced the per key redaction with
 * a list of the refs this reader was served, and the mapper drops an id there is
 * no ref for to null, so "may I name this list" is asked once and answered once.
 * The old pair of nulls, absent against present and empty, is not representable
 * any more.
 */
describe('listsCaption', () => {
  const lists = new Map([
    ['list-a', ref('list-a', 'Weekly shop')],
    ['list-b', ref('list-b', 'Groceries')],
    ['list-c', ref('list-c', 'Kitchen')],
    ['list-d', ref('list-d', 'Pantry')],
  ]);

  it('names one list', () => {
    expect(
      listsCaption(row({ entries: [entry('list-a')] }), lists, translator, 'en')
    ).toBe('Weekly shop');
  });

  it('names two lists with a comma, in the order of the entries', () => {
    expect(
      listsCaption(
        row({ entries: [entry('list-b'), entry('list-a')] }),
        lists,
        translator,
        'en'
      )
    ).toBe('Groceries, Weekly shop');
  });

  it('names four lists, each once', () => {
    expect(
      listsCaption(
        row({
          entries: [
            entry('list-a', { lineId: 'zl-1' }),
            entry('list-b'),
            entry('list-a', { lineId: 'zl-2' }),
            entry('list-c'),
            entry('list-d'),
          ],
        }),
        lists,
        translator,
        'en'
      )
    ).toBe('Weekly shop, Groceries, Kitchen, Pantry');
  });

  it('counts a list the reader was not served in words, and never names it', () => {
    expect(
      listsCaption(
        row({ entries: [entry('list-a'), entry(null)] }),
        lists,
        translator,
        'en'
      )
    ).toBe('basket.row.listsAndMore:{"names":"Weekly shop","count":1}');
  });

  it('says "Another list" to a guest, who is served none', () => {
    expect(
      listsCaption(row({ entries: [entry(null)] }), new Map(), translator, 'en')
    ).toBe('basket.row.otherLists:{"count":1}');
  });

  it('drops a list id it cannot name rather than printing it', () => {
    expect(
      listsCaption(
        row({ entries: [entry('list-gone')] }),
        lists,
        translator,
        'en'
      )
    ).toBe('basket.row.otherLists:{"count":1}');
  });

  it('says nothing for a row with no entry', () => {
    expect(
      listsCaption(row({ entries: [] }), lists, translator, 'en')
    ).toBeNull();
  });
});

describe('basketRowName', () => {
  const milk: BasketProduct = {
    id: 'p-milk',
    packCount: null,
    pieceCount: null,
    quantityStep: null,
    name: { en: '', es: 'Leche semidesnatada' },
    brand: 'Hacendado',
    imageUrl: null,
    productGroupId: null,
    size: 1,
    unit: 'LITER',
    offer: null,
    offers: [],
    atShop: null,
    categories: [],
    sectionIds: null,
    approxWeight: null,
  };
  const products = new Map([[milk.id, milk]]);

  it('names a product row by the product, its brand and its size', () => {
    expect(
      basketRowName(row({ productId: 'p-milk' }), products, translator, 'en')
    ).toBe('Leche semidesnatada Hacendado list.add.size.LITER:{"size":"1"}');
  });

  it('names a row with no product, and one the read could not name, by its line', () => {
    expect(basketRowName(row(), products, translator, 'en')).toBe('Milk');
    expect(
      basketRowName(row({ productId: 'p-gone' }), products, translator, 'en')
    ).toBe('Milk');
  });
});

/**
 * The sentence about a row somebody put off (velista `0092`, section 3).
 *
 * The date is the one thing on this screen that needs asserting where it is
 * composed rather than in the DOM: the testing translator echoes a key without
 * its values, so a row spec can only say which sentence was chosen.
 *
 * **Nothing here counts hours.** A `SKIPPED` row and a `SKIPPED_EARLIER` one are
 * two answers from the server, and the only clock involved is the one that
 * formatted a date the server sent.
 */
describe('skipCaption', () => {
  const at = new Date('2026-09-01T09:00:00.000Z');

  it('says a skipped row is skipped for now', () => {
    expect(
      skipCaption(
        { state: 'SKIPPED', note: null, noteAt: null },
        translator,
        'en'
      )
    ).toBe('basket.skip.caption');
  });

  it('formats the server’s date with Intl, in the reader’s locale', () => {
    const said = skipCaption(
      { state: 'WANTED', note: 'SKIPPED_EARLIER', noteAt: at },
      translator,
      'en'
    );

    expect(said).toContain('basket.skip.earlierOn');
    expect(said).toContain(
      new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(at)
    );
  });

  it('formats it differently in another language', () => {
    // The whole reason it goes through `Intl` rather than a fixed pattern: the
    // language is runtime state in this app, and the date follows it.
    const english = skipCaption(
      { state: 'WANTED', note: 'SKIPPED_EARLIER', noteAt: at },
      translator,
      'en'
    );
    const spanish = skipCaption(
      { state: 'WANTED', note: 'SKIPPED_EARLIER', noteAt: at },
      translator,
      'es'
    );

    expect(spanish).not.toBe(english);
  });

  it('falls back to the plain sentence with no date', () => {
    expect(
      skipCaption(
        { state: 'WANTED', note: 'SKIPPED_EARLIER', noteAt: null },
        translator,
        'en'
      )
    ).toBe('basket.skip.earlier');
  });

  it('says nothing about a row that was never put off', () => {
    expect(
      skipCaption(
        { state: 'WANTED', note: null, noteAt: null },
        translator,
        'en'
      )
    ).toBeNull();
  });

  it('survives a locale tag Intl cannot parse', () => {
    // A malformed tag, which `Intl` throws a `RangeError` on. (A well formed tag
    // for a language it does not know is not this case: it falls back and
    // formats.) An ISO date is a poorer caption than a localized one and a better
    // one than no row at all.
    const said = skipCaption(
      { state: 'WANTED', note: 'SKIPPED_EARLIER', noteAt: at },
      translator,
      'not a locale'
    );

    expect(said).toContain('2026-09-01');
  });
});

/**
 * The basket list picker's rows (velista `0116`): a join of the lists the reader
 * may write with the rows this page already holds.
 */
describe('listPickerRows', () => {
  const ref = (listId: string, zoneId: string): BasketListRef => ({
    listId,
    name: `name ${listId}`,
    zoneId,
    zoneName: `zone ${zoneId}`,
  });

  it('keeps each household together, in the order the server first names it', () => {
    const rows = listPickerRows(
      [ref('a', 'z1'), ref('b', 'z2'), ref('c', 'z1')],
      []
    );

    expect(rows.map((one) => one.listId)).toEqual(['a', 'c', 'b']);
    expect(rows[0]).toEqual({
      listId: 'a',
      name: 'name a',
      zoneName: 'zone z1',
      pending: 0,
    });
  });

  it('counts each list’s lines still to buy, and nothing bought or missing', () => {
    const rows = listPickerRows(
      [ref('a', 'z1'), ref('b', 'z1')],
      [
        row({ entries: [entry('a'), entry('b', { state: 'PARTLY' })] }),
        row({ entries: [entry('a', { state: 'SKIPPED' })] }),
        row({ entries: [entry('a', { state: 'DONE' })] }),
        row({ entries: [entry('b', { state: 'NOT_AVAILABLE' })] }),
        row({ entries: [entry('b', { state: 'REMOVED' })] }),
        row({ entries: [entry(null)] }),
      ]
    );

    expect(rows.map((one) => one.pending)).toEqual([2, 1]);
  });
});

/**
 * Velista `0142`: a row somebody bought outside this shopping list.
 *
 * A row this shopping list bought part of reads its own numbers, and outside
 * buys never enter the count. A crossed out row says why in one line.
 */
describe('a row bought outside this shopping list (velista 0142)', () => {
  it('reads 2 of 2 on a row this shopping list bought two of and somebody else finished', () => {
    expect(
      quantityCaption(
        { state: 'DONE', bought: 2, asked: 2, left: 0 },
        translator,
        'en'
      )
    ).toBe('basket.row.boughtOf:{"bought":2,"asked":2}');
  });

  it('leaves a row with something left saying what is left', () => {
    expect(
      quantityCaption(
        { state: 'WANTED', bought: 0, asked: 2, left: 2 },
        translator,
        'en'
      )
    ).toBe('basket.line.wanted:{"count":2}');
  });

  it('says where a crossed out row was bought, from its note', () => {
    expect(
      crossedOutNoteKey({
        state: 'BOUGHT_ELSEWHERE',
        note: 'BOUGHT_ON_ANOTHER_BASKET',
      })
    ).toBe('basket.line.boughtFromAnotherList');
    expect(
      crossedOutNoteKey({
        state: 'BOUGHT_ELSEWHERE',
        note: 'BOUGHT_ON_THE_LIST',
      })
    ).toBe('basket.line.boughtFromTheList');
    expect(
      crossedOutNoteKey({ state: 'BOUGHT_ELSEWHERE', note: 'SKIPPED_EARLIER' })
    ).toBe('basket.line.alreadyBought');
    expect(crossedOutNoteKey({ state: 'BOUGHT_ELSEWHERE', note: null })).toBe(
      'basket.line.alreadyBought'
    );
  });

  it('keeps "No longer on the list" for a REMOVED row', () => {
    expect(crossedOutNoteKey({ state: 'REMOVED', note: null })).toBe(
      'basket.line.removed'
    );
  });
});

/**
 * The default row's second line names a buyer only from a `BOUGHT` act (velista
 * `0211`, target state 4): an entry carries its newest act alone.
 */
describe('buyerCaption', () => {
  const alice = person({ id: 'p-alice', kind: 'MEMBER', displayName: 'Alice' });
  const dana = person({ id: 'p-dana', kind: 'MEMBER', displayName: 'Dana' });
  const people = new Map([
    [alice.id, alice],
    [dana.id, dana],
  ]);
  const act = (participantId: string, outcome: string) => ({
    participantId,
    outcome,
    at: '2026-12-01T10:00:00Z',
  });

  it('names nobody after somebody else skipped a row another person bought part of', () => {
    const skipped = row({
      state: 'SKIPPED',
      bought: 1,
      left: 2,
      touchedBy: dana.id,
      entries: [
        entry('list-a', {
          state: 'SKIPPED',
          bought: 1,
          left: 2,
          act: act(dana.id, 'SKIPPED'),
        }),
      ],
    });

    const said = buyerCaption(skipped, people, translator, 'en', null);
    expect(said).toBe(
      'basket.defaultRow.gotCountOf:{"count":1,"bought":"1","asked":"3"}'
    );
    expect(said).not.toContain('Dana');
  });

  it('names the buyer when every entry holding a buy has a BOUGHT act by them', () => {
    const partly = row({
      state: 'PARTLY',
      bought: 1,
      left: 2,
      touchedBy: alice.id,
      entries: [
        entry('list-a', {
          state: 'PARTLY',
          bought: 1,
          left: 2,
          act: act(alice.id, 'BOUGHT'),
        }),
      ],
    });

    expect(buyerCaption(partly, people, translator, 'en', null)).toBe(
      'basket.defaultRow.gotSomeOf:{"name":"Alice","bought":"1","asked":"3"}'
    );
  });

  it('names nobody when two people bought, or one entry holding a buy has another act', () => {
    const two = row({
      state: 'PARTLY',
      bought: 2,
      left: 4,
      asked: 6,
      entries: [
        entry('list-a', { bought: 1, act: act(alice.id, 'BOUGHT') }),
        entry('list-b', { bought: 1, act: act(dana.id, 'BOUGHT') }),
      ],
    });
    const mixed = row({
      state: 'PARTLY',
      bought: 2,
      left: 4,
      asked: 6,
      entries: [
        entry('list-a', { bought: 1, act: act(alice.id, 'BOUGHT') }),
        entry('list-b', { bought: 1, act: act(dana.id, 'SKIPPED') }),
      ],
    });

    for (const held of [two, mixed]) {
      expect(buyerCaption(held, people, translator, 'en', null)).toBe(
        'basket.defaultRow.gotCountOf:{"count":2,"bought":"2","asked":"6"}'
      );
    }
  });

  /** A translator over the app's own copy, because the testing one echoes keys. */
  async function realTranslator(lng: string): Promise<RokuTranslatorService> {
    const { readFileSync } = await import('fs');
    const { resolve } = await import('path');
    const i18next = (await import('i18next')).default;
    const file = resolve(__dirname, `../../../ui/assets/i18n/${lng}.json`);
    const instance = i18next.createInstance();
    await instance.init({
      lng,
      resources: {
        [lng]: { translation: JSON.parse(readFileSync(file, 'utf8')) },
      },
    });
    return {
      t: (key: string, _ns?: string, _locale?: string, values?: object) =>
        instance.t(key, { ...values }),
    } as unknown as RokuTranslatorService;
  }

  /**
   * The copy through a real i18next: the plural follows the number drawn, so
   * 1000 g is "1 kg" and singular, and both amounts are drawn formatted.
   */
  it.each([
    ['es', 'GRAM', 250, 1000, 'Se consiguieron 250 g de 1 kg'],
    ['es', 'GRAM', 1000, 2000, 'Se consiguió 1 kg de 2 kg'],
    ['es', 'MILLILITER', 1000, 2000, 'Se consiguió 1 l de 2 l'],
    ['es', 'GRAM', 1500, 2000, 'Se consiguieron 1,5 kg de 2 kg'],
    ['es', undefined, 1, 3, 'Se consiguió 1 de 3'],
    ['es', undefined, 2, 3, 'Se consiguieron 2 de 3'],
    ['en', 'GRAM', 250, 1000, 'Got 250 g of 1 kg'],
    ['en', undefined, 1, 3, 'Got 1 of 3'],
  ] as const)(
    'reads in %s for a %s row bought in part, %i of %i, by nobody named',
    async (lng, unit, bought, asked, said) => {
      const got = row({
        state: 'PARTLY',
        bought,
        left: asked - bought,
        asked,
        ...(unit ? { unit } : {}),
        entries: [
          entry('list-a', { bought: 1, act: act(alice.id, 'BOUGHT') }),
          entry('list-b', { bought: 1, act: act(dana.id, 'BOUGHT') }),
        ],
      });

      // Intl may join the number and its unit with a no break space.
      expect(
        buyerCaption(
          got,
          people,
          await realTranslator(lng),
          lng,
          null
        )?.replace(/\s/g, ' ')
      ).toBe(said);
    }
  );

  it.each([
    ['es', 'GRAM', 1000, 'Se consiguió 1 kg'],
    ['es', 'MILLILITER', 1000, 'Se consiguió 1 l'],
    ['es', 'GRAM', 1500, 'Se consiguieron 1,5 kg'],
    ['es', 'GRAM', 250, 'Se consiguieron 250 g'],
    ['es', undefined, 1, 'Se consiguió 1'],
    ['en', 'GRAM', 250, 'Got 250 g'],
  ] as const)(
    'reads in %s for a %s row bought out, %i, by nobody named',
    async (lng, unit, bought, said) => {
      const got = row({
        state: 'DONE',
        bought,
        left: 0,
        asked: bought,
        ...(unit ? { unit } : {}),
        entries: [
          entry('list-a', { bought: 1, act: act(alice.id, 'BOUGHT') }),
          entry('list-b', { bought: 1, act: act(dana.id, 'BOUGHT') }),
        ],
      });

      expect(
        buyerCaption(
          got,
          people,
          await realTranslator(lng),
          lng,
          null
        )?.replace(/\s/g, ' ')
      ).toBe(said);
    }
  );

  it.each([
    ['es', 'GRAM', 250, 1000, 'Alice consiguió 250 g de 1 kg'],
    ['es', undefined, 1, 3, 'Alice consiguió 1 de 3'],
    ['en', 'GRAM', 1000, 2000, 'Alice got 1 kg of 2 kg'],
    ['en', undefined, 1, 3, 'Alice got 1 of 3'],
  ] as const)(
    'reads in %s for a %s row bought in part, %i of %i, by one named buyer',
    async (lng, unit, bought, asked, said) => {
      const got = row({
        state: 'PARTLY',
        bought,
        left: asked - bought,
        asked,
        ...(unit ? { unit } : {}),
        entries: [
          entry('list-a', {
            bought,
            left: asked - bought,
            asked,
            ...(unit ? { unit } : {}),
            act: act(alice.id, 'BOUGHT'),
          }),
        ],
      });

      expect(
        buyerCaption(
          got,
          people,
          await realTranslator(lng),
          lng,
          null
        )?.replace(/\s/g, ' ')
      ).toBe(said);
    }
  );

  /**
   * A row asking 6 over two lists, 3 each: list A bought out by Alice, list B
   * bought 1 of 3 by Dana. Under a list heading the line answers for that list.
   */
  describe('under a list heading', () => {
    const listA = entry('list-a', {
      state: 'DONE',
      bought: 3,
      left: 0,
      act: act(alice.id, 'BOUGHT'),
    });
    const listB = entry('list-b', {
      state: 'PARTLY',
      bought: 1,
      left: 2,
      act: act(dana.id, 'BOUGHT'),
    });
    const both = row({
      state: 'PARTLY',
      bought: 4,
      left: 2,
      asked: 6,
      touchedBy: dana.id,
      entries: [listA, listB],
    });

    it('says the entry’s own figures and its own buyer', () => {
      expect(
        buyerCaption(both, people, translator, 'en', null, null, listB)
      ).toBe(
        'basket.defaultRow.gotSomeOf:{"name":"Dana","bought":"1","asked":"3"}'
      );
    });

    it('says a list bought out is got, by its own buyer', () => {
      expect(
        buyerCaption(both, people, translator, 'en', null, null, listA)
      ).toBe('basket.touched.got:{"name":"Alice"}');
    });

    it('keeps the row’s totals with no entry', () => {
      expect(buyerCaption(both, people, translator, 'en', null)).toBe(
        'basket.defaultRow.gotCountOf:{"count":4,"bought":"4","asked":"6"}'
      );
    });

    it('says the entry’s figures in the entry’s own unit', () => {
      const weighed = entry('list-b', {
        state: 'PARTLY',
        unit: 'GRAM',
        bought: 1500,
        asked: 3000,
        left: 1500,
        act: act(dana.id, 'BOUGHT'),
      });
      expect(
        buyerCaption(
          row({ ...both, unit: 'UNIT', entries: [listA, weighed] }),
          people,
          translator,
          'en',
          null,
          null,
          weighed
        )
      ).toBe(
        'basket.defaultRow.gotSomeOf:{"name":"Dana","bought":"1.5 kg","asked":"3 kg"}'
      );
    });

    it('names who said a list had none from the entry’s act', () => {
      const none = entry('list-b', {
        state: 'NOT_AVAILABLE',
        act: act(dana.id, 'NOT_AVAILABLE'),
      });
      expect(
        buyerCaption(
          row({ touchedBy: alice.id, entries: [listA, none] }),
          people,
          translator,
          'en',
          null,
          null,
          none
        )
      ).toBe('basket.touched.none:{"name":"Dana"}');
    });
  });

  it('says whether the sentence carries what was got of what was asked', () => {
    const partly = row({
      state: 'PARTLY',
      bought: 1,
      left: 2,
      entries: [
        entry('list-a', {
          state: 'PARTLY',
          bought: 1,
          left: 2,
          act: act(alice.id, 'BOUGHT'),
        }),
      ],
    });
    expect(
      buyerLine(partly, people, translator, 'en', null)?.saysProgress
    ).toBe(true);
    expect(
      buyerLine(
        row({ ...partly, state: 'DONE', bought: 3, left: 0 }),
        people,
        translator,
        'en',
        null
      )?.saysProgress
    ).toBe(false);
  });

  /**
   * "Got 2 of 0" and "Got 3 of 3" on a row that is not done: the line says only
   * what was got.
   */
  describe('with figures an "of" would misstate', () => {
    const held = (
      over: Partial<BasketRow>,
      buyers: readonly string[]
    ): BasketRow =>
      row({
        ...over,
        entries: buyers.map((buyer, at) =>
          entry(`list-${at}`, { bought: 1, act: act(buyer, 'BOUGHT') })
        ),
      });

    it.each([
      ['asks nothing', { state: 'SKIPPED', bought: 2, asked: 0, left: 0 }],
      ['holds all it asks', { state: 'SKIPPED', bought: 3, asked: 3, left: 0 }],
      ['holds more than it asks', { state: 'PARTLY', bought: 4, asked: 3 }],
    ] as const)('names the buyer and no "of" on a row that %s', (_, over) => {
      const line = buyerLine(
        held(over, [alice.id]),
        people,
        translator,
        'en',
        null
      );
      expect(line).toEqual({
        text: `basket.touched.gotSome:{"name":"Alice","count":"${over.bought}"}`,
        saysProgress: false,
      });
    });

    /**
     * List A asked 3 and was bought 4; list B asks 3 and holds none. The row's
     * totals, 4 of 6, read as progress, but "Ana got 4 of 6" would hide the 1
     * more that only the bare progress says.
     */
    describe('with one list bought above its ask while another still asks', () => {
      const overA = entry('list-a', {
        state: 'DONE',
        bought: 4,
        asked: 3,
        left: 0,
        act: act(alice.id, 'BOUGHT'),
      });
      const askingB = entry('list-b', { state: 'WANTED', bought: 0, left: 3 });
      const mixed = row({
        state: 'PARTLY',
        bought: 4,
        asked: 6,
        left: 3,
        entries: [overA, askingB],
      });

      it('names the buyer with no "of" and leaves the progress to the row', () => {
        expect(buyerLine(mixed, people, translator, 'en', null)).toEqual({
          text: 'basket.touched.gotSome:{"name":"Alice","count":"4"}',
          saysProgress: false,
        });
      });

      it('says no "of" for the list bought above its ask under its heading', () => {
        expect(
          buyerLine(
            row({ ...mixed, state: 'PARTLY' }),
            people,
            translator,
            'en',
            null,
            null,
            { ...overA, state: 'PARTLY' }
          )
        ).toEqual({
          text: 'basket.touched.gotSome:{"name":"Alice","count":"4"}',
          saysProgress: false,
        });
      });
    });

    it.each([
      ['asks nothing', { state: 'SKIPPED', bought: 2, asked: 0, left: 0 }],
      ['holds all it asks', { state: 'SKIPPED', bought: 3, asked: 3, left: 0 }],
    ] as const)('names nobody and no "of" on a row that %s', (_, over) => {
      expect(
        buyerCaption(
          held(over, [alice.id, dana.id]),
          people,
          translator,
          'en',
          null
        )
      ).toBe(
        `basket.defaultRow.gotCount:{"count":${over.bought},"amount":"${over.bought}"}`
      );
    });

    it.each([
      ['es', 'GRAM', 1000, 'Se consiguió 1 kg'],
      ['es', undefined, 2, 'Se consiguieron 2'],
      ['en', undefined, 3, 'Got 3'],
    ] as const)(
      'reads in %s for a %s row skipped holding all it asked, %i',
      async (lng, unit, bought, said) => {
        expect(
          buyerCaption(
            held(
              {
                state: 'SKIPPED',
                bought,
                asked: bought,
                left: 0,
                ...(unit ? { unit } : {}),
              },
              [alice.id, dana.id]
            ),
            people,
            await realTranslator(lng),
            lng,
            null
          )?.replace(/\s/g, ' ')
        ).toBe(said);
      }
    );
  });

  it('says nothing when nothing was bought, and keeps who said they had none', () => {
    expect(buyerCaption(row(), people, translator, 'en', null)).toBeNull();
    const none = row({
      state: 'NOT_AVAILABLE',
      touchedBy: dana.id,
      entries: [entry('list-a', { act: act(dana.id, 'NOT_AVAILABLE') })],
    });
    expect(buyerCaption(none, people, translator, 'en', null)).toBe(
      'basket.touched.none:{"name":"Dana"}'
    );
  });
});

/** The supermarket notice joins the lists as a sentence (velista `0211`). */
describe('listsSentence', () => {
  const lists = new Map([
    ['list-a', ref('list-a', 'Weekly shop')],
    ['list-b', ref('list-b', 'Office')],
    ['list-c', ref('list-c', 'Groceries')],
  ]);

  it('joins the list names with the language’s own word, in English and Spanish', () => {
    const two = row({ entries: [entry('list-a'), entry('list-b')] });
    const three = row({
      entries: [entry('list-a'), entry('list-b'), entry('list-c')],
    });

    expect(listsSentence(two, lists, translator, 'en')).toBe(
      'Weekly shop and Office'
    );
    expect(listsSentence(two, lists, translator, 'es')).toBe(
      'Weekly shop y Office'
    );
    expect(listsSentence(three, lists, translator, 'en')).toBe(
      'Weekly shop, Office, and Groceries'
    );
  });

  it('says one list as it is, and a list the reader was not served as the caption does', () => {
    expect(
      listsSentence(
        row({ entries: [entry('list-a')] }),
        lists,
        translator,
        'en'
      )
    ).toBe('Weekly shop');
    const more = row({ entries: [entry('list-a'), entry(null)] });
    expect(listsSentence(more, lists, translator, 'en')).toBe(
      listsCaption(more, lists, translator, 'en')
    );
  });
});

/** Velista `0226`: the amount of a namesake is the one its own row draws. */
describe('rowNamesakes', () => {
  const namesakes = (rows: readonly BasketRow[], byList = false) =>
    rowNamesakes(rows, {
      lists: new Map(),
      categoryLabelOf: () => ({ kind: 'none' }),
      byList,
      translator,
      locale: 'en',
    });
  const amounts = (over: Partial<BasketRow>) =>
    namesakes([row(over)]).map((each) => each.amount);

  it.each([
    [{ kind: 'none' }, 'basket.category.none'],
    [{ kind: 'named', name: 'Dairy' }, 'Dairy'],
    [{ kind: 'unknown' }, 'basket.category.unknown'],
    // It has a category, and nobody can say which one until the tree is read.
    [{ kind: 'unread' }, null],
  ] as const)('says the category of %o as %s', (label, words) => {
    const facts = {
      lists: new Map(),
      categoryLabelOf: () => label,
      byList: false,
      translator,
      locale: 'en',
    };
    expect(rowCategoryText('c-1', facts)).toBe(words);
    expect(rowNamesakes([row({})], facts)[0].category).toBe(words);
  });

  it('says each line of a row alone when the page is grouped by list, with its own amount', () => {
    const shared = row({
      rowKey: 'r-soup',
      asked: 5,
      left: 3,
      bought: 2,
      state: 'PARTLY',
      entries: [
        {
          ...entry('list-a'),
          lineId: 'line-a',
          asked: 2,
          bought: 2,
          left: 0,
          state: 'DONE',
        },
        {
          ...entry('list-b'),
          lineId: 'line-b',
          asked: 3,
          bought: 0,
          left: 3,
          state: 'WANTED',
        },
      ],
    });
    const outline = (byList: boolean) =>
      namesakes([shared], byList).map((each) => [
        each.rowKey,
        each.lineId,
        each.amount,
      ]);
    expect(outline(true)).toEqual([
      ['r-soup', 'line-a', '2'],
      ['r-soup', 'line-b', '3'],
    ]);
    expect(outline(false)).toEqual([['r-soup', null, '3']]);
  });

  it('says what is left to get of an open row', () => {
    expect(amounts({ state: 'PARTLY', left: 1, bought: 1, asked: 2 })).toEqual([
      '1',
    ]);
  });

  it.each(['DONE', 'NOT_AVAILABLE'] as const)(
    'says what was asked of a %s row, and not 0',
    (state) => {
      expect(amounts({ state, left: 0, bought: 2, asked: 2 })).toEqual(['2']);
    }
  );
});

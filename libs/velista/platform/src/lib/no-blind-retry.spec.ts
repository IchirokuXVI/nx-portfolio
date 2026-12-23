import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

/**
 * **Nothing in velista says "try again" without asking whether that can work** (plan
 * 0228). A failed write is drawn from a `FailureCopy`, whose `kind` says whether the
 * same request can pass later, and a refusal says why it was refused.
 *
 * A test rather than a sentence, because the defect is invisible at the call site:
 * `'basket.finish.failed' | rokuT` under a button reads like any other line of a
 * template, and it is right on every failure a developer makes by pulling the plug. It is
 * wrong on the 409, where the person presses again and is refused again.
 *
 * ## What it checks
 *
 * The retry words are read from the shipped Spanish copy, so a new sentence that says
 * "Inténtalo otra vez" is covered the day it is written. A file that names one of those
 * keys has to build its words with `failureCopy` or a mapper that ends in it, or be on
 * the list below with the reason. A key drawn by hand in a template is allowed inside
 * `lib-failure-message`, which decides from `kind` itself, or in a block still open whose
 * `@if` asks for `kind === 'retry'`.
 *
 * The list allows a **number of places** and not a file. The label under a failed read is
 * often the label a failed write wants too, and a file allowed the key at all would hide
 * the second behind the first.
 *
 * Comments are stripped first, and specs are exempt, as in
 * `no-unguarded-history-back.spec.ts`.
 */

/** The velista scope, from this spec's own location: `src/lib` up to `libs/velista`. */
const SCOPE = join(__dirname, '..', '..', '..');

const ROOT = join(SCOPE, '..', '..');

/** The app, which owns the providers and is scanned the same way. */
const APP = join(ROOT, 'apps', 'velista', 'src');

const COPY = join(SCOPE, 'ui', 'assets', 'i18n', 'es.json');

/** What a sentence that offers a retry says in Spanish. */
const RETRY_WORDS =
  /int[ée]ntalo|intentarlo|intentar de nuevo|reintentar|otra vez/i;

/** Keys whose text matches and that offer no retry of anything that failed. */
const NOT_A_RETRY: readonly (string | RegExp)[] = [
  // "Type it again", "show me the tour again", "tap again to finish".
  'auth.field.confirmPasswordPlaceholder',
  'account.tour.again',
  'walkLab.record.finishConfirm',
  // What a removed member can do, and what a guest does after signing in.
  'zone.confirm.remove.body',
  'auth.reset.guest.keepAfter',
  // "Ask whoever sent it to send it again."
  'basket.join.incompleteBody',
  // Sending a mail again, which is the control's own job and has its own wait.
  /^auth\.resend\./,
  // "Trying again will not change it."
  'list.add.voiceUnavailable',
  'assistant.unconfigured',
];

/**
 * "Sign in again" names another act, not the request that failed. Only these words are
 * set aside, so a sentence that has them and offers a retry too is still found.
 */
const SIGN_IN_AGAIN = /entra otra vez/gi;

function saysRetry(sentence: string): boolean {
  return RETRY_WORDS.test(sentence.replace(SIGN_IN_AGAIN, ''));
}

/**
 * The app's own sentences for a refusal that said "try again" until the owner approved
 * new words on 2026-12-23. Their files ask `kind`, so the scan does not see the words
 * come back. The test below does.
 */
const REFUSALS_REWORDED: readonly string[] = [
  'basket.entries.buyChanged',
  'auth.error.badCredentials',
  'entry.error.signedOut',
  'entry.error.createClash',
];

/** Every way a file can ask whether a failure can pass later. */
const ASKS =
  /\b(?:failureCopy|withRetryWords|listErrorKey|basketErrorKey|rowCommentErrorKey|zoneErrorKey|entryErrorKey|authErrorCopy|accountFailure|profileErrorKey|walkFailure)\(/;

const READ = 'a read that failed, with the button that reads again';

interface Allowed {
  /** Each key, and in how many places the file draws it. */
  readonly keys: Readonly<Record<string, number>>;
  readonly reason: string;
}

/**
 * The files that may name a retry key by hand: which keys, in how many places, and why.
 * Counted, so a write that joins a screen on this list is still caught.
 */
const ALLOWED: Readonly<Record<string, Allowed>> = {
  'libs/velista/feature-account/src/lib/account-page/account-page.html': {
    keys: { 'account.email.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-account/src/lib/location-sheet/location-sheet.html': {
    keys: { 'profiles.location.unavailable': 1 },
    reason: 'the device could not say where it is, and no request was made',
  },
  'libs/velista/feature-account/src/lib/profiles-page/profiles-page.html': {
    keys: { 'profiles.error.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-account/src/lib/supermarkets-page/supermarkets-page.html':
    {
      keys: { 'profiles.error.retry': 3 },
      reason: READ,
    },
  'libs/velista/feature-assistant/src/lib/assistant-page/assistant-page.ts': {
    keys: { 'assistant.failed': 2, 'assistant.busy.noNumber': 1 },
    reason:
      'the assistant tells its failures apart by its own entry kinds, and the allowance is one of them',
  },
  'libs/velista/feature-auth/src/lib/impersonate-page/impersonate-page.ts': {
    keys: { 'support.handoff.retry': 1 },
    reason:
      'a support hand over that got no answer; a refused one has its own screen',
  },
  'libs/velista/feature-auth/src/lib/reset-password-page/reset-password-page.html':
    {
      keys: { 'auth.reset.failed.body': 1, 'auth.reset.failed.retry': 1 },
      reason:
        'a sign in link that got no answer; a refused one has its own screen',
    },
  'libs/velista/feature-catalog/src/lib/add-list-sheet/add-list-sheet.ts': {
    keys: { 'catalog.lists.failed': 1, 'catalog.error.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-catalog/src/lib/catalog-page/catalog-page.html': {
    keys: { 'catalog.error.body': 1, 'catalog.error.retry': 3 },
    reason: READ,
  },
  'libs/velista/feature-catalog/src/lib/categories-page/categories-page.html': {
    keys: { 'catalog.categories.failed': 1, 'catalog.error.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-catalog/src/lib/category-children-page/category-children-page.html':
    {
      keys: { 'catalog.categories.failed': 1, 'catalog.error.retry': 1 },
      reason: READ,
    },
  'libs/velista/feature-catalog/src/lib/product-page/product-page.html': {
    keys: { 'catalog.error.body': 1, 'catalog.error.retry': 3 },
    reason: READ,
  },
  'libs/velista/feature-entry/src/lib/join-link-page/join-link-page.html': {
    keys: { 'entry.joinLink.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-home/src/lib/get-list-sheet/get-list-sheet.html': {
    keys: { 'getList.error': 1 },
    reason: READ,
  },
  'libs/velista/feature-landing/src/lib/landing-page/landing-page.html': {
    keys: { 'startup.actions.slow': 1 },
    reason: 'the app has not reached the server yet, and it keeps trying',
  },
  'libs/velista/feature-legal/src/lib/legal-page/legal-page.html': {
    keys: { 'legal.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-legal/src/lib/legal-sheet/legal-sheet.html': {
    keys: { 'legal.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-lists/src/lib/line-category-sheet/line-category-sheet.html':
    {
      keys: { 'list.category.retry': 1 },
      reason: READ,
    },
  'libs/velista/feature-lists/src/lib/line-page/line-page.html': {
    keys: { 'list.page.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-lists/src/lib/list-page/list-page.html': {
    keys: {
      'list.trips.retry': 1,
      'list.row.retry': 1,
      'list.dropped.resend': 1,
    },
    reason:
      'reads that failed, and the resend of a write known never to have left the phone',
  },
  'libs/velista/feature-lists/src/lib/voice-error-copy.ts': {
    keys: {
      'list.add.voiceFailed': 2,
      'list.add.voiceBusy': 1,
      'list.add.voiceBusyNoNumber': 1,
    },
    reason: 'the voice copy tells its cases apart by whether the list changed',
  },
  'libs/velista/feature-setup/src/lib/place-step/place-step.html': {
    keys: { 'profiles.location.unavailable': 1, 'profiles.location.failed': 1 },
    reason: 'a lookup of where the device is, which writes nothing',
  },
  'libs/velista/feature-setup/src/lib/shops-step/shops-step.html': {
    keys: { 'profiles.error.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/edit/edit-map-page.html': {
    keys: { 'shopWalks.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/record/record-walk-page.html': {
    keys: { 'shopWalks.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/shop-map-page/shop-map-page.html': {
    keys: { 'shopMap.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/shop-page/shop-page.html': {
    keys: { 'shopPage.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/walks/shop-walks-page.html': {
    keys: { 'shopWalks.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/walks/walk-history-page.html': {
    keys: { 'shopWalks.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/walks/walk-rewind-page.html': {
    keys: { 'shopWalks.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/basket-page/basket-page.html': {
    keys: { 'basket.retry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/change-sheet/change-sheet.html':
    {
      keys: { 'basket.change.retry': 1 },
      reason: READ,
    },
  'libs/velista/feature-shopping-lists/src/lib/row-entries/row-entries.html': {
    keys: { 'basket.sheet.othersRetry': 1 },
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/changes-sheet/changes-sheet.html':
    {
      keys: { 'basket.changes.retry': 1 },
      reason: READ,
    },
  'libs/velista/feature-shopping-lists/src/lib/join-page/join-page.html': {
    keys: { 'basket.join.retry': 1, 'basket.join.unreachableBody': 1 },
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/row-comments-sheet/row-comments-sheet.html':
    {
      keys: { 'basket.retry': 1 },
      reason: READ,
    },
  'libs/velista/feature-shopping-lists/src/lib/settle-sheet/settle-sheet.html':
    {
      keys: { 'basket.history.retry': 1 },
      reason: READ,
    },
  'libs/velista/feature-zones/src/lib/invite-sheet/invite-sheet.html': {
    keys: { 'invite.retry': 3 },
    reason:
      'the history, and the link the pane opens on, which it asks for as a page asks for its content',
  },
  'libs/velista/ui/src/lib/shops/shop-picker.html': {
    keys: { 'basket.view.shop.retry': 1 },
    reason: READ,
  },
  'libs/velista/ui/src/lib/home/state-panels.ts': {
    keys: { 'home.error.retry': 1 },
    reason: READ,
  },
  'libs/velista/ui/src/lib/layout/app-layout.html': {
    keys: {
      'startup.slow.body': 1,
      'startup.slow.retry': 1,
      'update.failed.reload': 1,
    },
    reason: 'the connection and the update of the app, which are no write',
  },
  'libs/velista/ui/src/lib/list/comment-composer.ts': {
    keys: { 'list.comments.recordingEmpty': 1, 'list.comments.sendAgain': 1 },
    reason:
      'an empty recording, and a held recording whose send can pass later',
  },
  'libs/velista/ui/src/lib/list/trip-buy.ts': {
    keys: { 'list.tripBuy.retry': 1 },
    reason: READ,
  },
};

function sourceFiles(root: string): readonly string[] {
  const found: string[] = [];

  for (const entry of readdirSync(root)) {
    const path = join(root, entry);

    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
      continue;
    }

    if (['.ts', '.html'].includes(extname(entry)) && !/spec\.ts$/.test(entry)) {
      found.push(path);
    }
  }

  return found;
}

/** The code, without the prose about it. */
function code(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

/** Every key of the copy that says "try again", in dots. */
function retryKeys(copy: unknown, prefix = ''): readonly string[] {
  return Object.entries(copy as Record<string, unknown>).flatMap(
    ([name, value]) => {
      const key = `${prefix}${name}`;
      if (typeof value !== 'string') {
        return retryKeys(value, `${key}.`);
      }
      const exempt = NOT_A_RETRY.some((rule) =>
        typeof rule === 'string' ? rule === key : rule.test(key)
      );
      return saysRetry(value) && !exempt ? [key] : [];
    }
  );
}

/** Whether a block that is still open at `index` is drawn only for a retry. */
function underRetry(text: string, index: number): boolean {
  const open: boolean[] = [];

  for (let at = 0; at < index; at += 1) {
    if (text[at] === '{') {
      const header = /@(?:else )?if\b[^{};]*$/.exec(text.slice(0, at))?.[0];
      open.push(
        header !== undefined &&
          /\bkind === 'retry'/.test(header) &&
          !header.includes('||')
      );
    } else if (text[at] === '}') {
      open.pop();
    }
  }

  return open.includes(true);
}

/**
 * The retry keys a file draws without asking whether a retry can work, once for each
 * place that does.
 */
function blindRetries(source: string, keys: readonly string[]): string[] {
  const text = code(source)
    // The shared component reads `kind` itself.
    .replace(/<lib-failure-message[\s\S]*?>/g, '');
  const asks = ASKS.test(text);

  return keys.flatMap((key) => {
    const named = new RegExp(`['"\`]${key.replace(/\./g, '\\.')}['"\`]`, 'g');
    return [...text.matchAll(named)]
      .filter((match) => {
        const drawn = /^\s*\|(?!\|)/.test(
          text.slice(match.index + match[0].length)
        );
        // A key drawn by hand answers for itself, whatever else the file asks.
        return drawn ? !underRetry(text, match.index) : !asks;
      })
      .map(() => key);
  });
}

/** How often each key is there. */
function counted(keys: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const key of keys) {
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** The keys a file draws blind in more places than the list allows it. */
function offencesOf(
  name: string,
  source: string,
  keys: readonly string[]
): string[] {
  return Object.entries(counted(blindRetries(source, keys)))
    .filter(([key, count]) => count > (ALLOWED[name]?.keys[key] ?? 0))
    .map(([key]) => `${name}: ${key}`);
}

function nameOf(path: string): string {
  return relative(ROOT, path).split(sep).join('/');
}

describe('a failure offers a retry only when one can work', () => {
  const keys = retryKeys(JSON.parse(readFileSync(COPY, 'utf8')));

  it('reads the retry words from the shipped copy', () => {
    expect(keys).toContain('list.error.failed');
    expect(keys).toContain('catalog.error.retry');
    expect(keys).not.toContain('list.error.refused');
    // The refused row opens on a tap, and says so.
    expect(keys).not.toContain('list.line.failed');
  });

  it('has every file it allows', () => {
    for (const name of Object.keys(ALLOWED)) {
      expect(() => statSync(join(ROOT, name))).not.toThrow();
    }
  });

  it('allows each file exactly the places it has, and gives a reason', () => {
    for (const [name, allowed] of Object.entries(ALLOWED)) {
      const drawn = blindRetries(readFileSync(join(ROOT, name), 'utf8'), keys);
      expect([name, counted(drawn)]).toEqual([name, allowed.keys]);
      expect(allowed.reason).not.toBe('');
    }
  });

  it('keeps the retry words out of the refusals the owner reworded', () => {
    const copy = JSON.parse(readFileSync(COPY, 'utf8'));
    for (const key of REFUSALS_REWORDED) {
      const said = key
        .split('.')
        .reduce<unknown>(
          (at, part) => (at as Record<string, unknown>)[part],
          copy
        );
      expect([key, said]).toEqual([key, expect.any(String)]);
      expect([key, saysRetry(said as string)]).toEqual([key, false]);
    }
  });

  it('tells signing in again from trying again', () => {
    expect(saysRetry('Entra otra vez para seguir')).toBe(false);
    expect(saysRetry('Entra otra vez e inténtalo de nuevo')).toBe(true);
    expect(saysRetry('Inténtalo otra vez')).toBe(true);
  });

  it('draws a retry key by hand nowhere else in velista', () => {
    const offenders = [...sourceFiles(SCOPE), ...sourceFiles(APP)].flatMap(
      (path) => offencesOf(nameOf(path), readFileSync(path, 'utf8'), keys)
    );

    // Named in the failure, because the fix is per file: build the words with the
    // library's mapper or `failureCopy`, and draw them with `lib-failure-message`.
    expect(offenders).toEqual([]);
  });

  it('is red for a retry key drawn from a fixed string', () => {
    expect(
      blindRetries(
        `<p role="alert">{{ 'basket.finish.failed' | rokuT }}</p>`,
        keys
      )
    ).toEqual(['basket.finish.failed']);
    expect(blindRetries(`this.error.set('list.error.failed');`, keys)).toEqual([
      'list.error.failed',
    ]);
  });

  it('is green for the same key behind the mapper, and in a comment', () => {
    expect(
      blindRetries(
        `withRetryWords(basketErrorKey(error, 'basket.status'), 'basket.finish.failed')`,
        keys
      )
    ).toEqual([]);
    expect(
      blindRetries(`<!-- 'basket.finish.failed' was drawn here -->`, keys)
    ).toEqual([]);
  });

  it('is red for a retry control that does not read the kind', () => {
    const button = `<button>{{ 'catalog.error.retry' | rokuT }}</button>`;

    expect(blindRetries(`@if (failed()) { ${button} }`, keys)).toEqual([
      'catalog.error.retry',
    ]);
    expect(
      blindRetries(`@if (failure()?.kind === 'retry') { ${button} }`, keys)
    ).toEqual([]);
    expect(
      blindRetries(
        `<lib-failure-message [actionLabel]="'catalog.error.retry' | rokuT" />`,
        keys
      )
    ).toEqual([]);
  });

  it('is red after the block that read the kind was closed', () => {
    const button = `<button>{{ 'catalog.error.retry' | rokuT }}</button>`;

    expect(
      blindRetries(`@if (f.kind === 'retry') { a } ${button}`, keys)
    ).toEqual(['catalog.error.retry']);
    expect(
      blindRetries(`@if (f.kind === 'retry') { a } @else { ${button} }`, keys)
    ).toEqual(['catalog.error.retry']);
    expect(
      blindRetries(
        `@if (f.kind === 'retry') { @if (g(); as h) { {{ h | rokuT: { a: 1 } }} } ${button} }`,
        keys
      )
    ).toEqual([]);
  });

  /**
   * The three controls that sent a refused write again before plan 0228, cut down. Each
   * is put back into the file it was in, so what is allowed there cannot hide it.
   */
  describe('is red for the controls it was written for', () => {
    const PICKER =
      'libs/velista/feature-catalog/src/lib/catalog-page/catalog-page.html';
    const LINE =
      'libs/velista/feature-lists/src/lib/line-detail-sheet/line-detail-sheet.html';
    const JOIN =
      'libs/velista/feature-shopping-lists/src/lib/join-page/join-page.html';

    it.each([
      [
        'the picker',
        PICKER,
        'catalog.error.retry',
        `@if (saveFailed()) {
          <p class="adds-failed" role="alert">
            <span>{{ 'catalog.pick.saveFailed' | rokuT }}</span>
            <button (click)="usePick()" type="button">
              {{ 'catalog.error.retry' | rokuT }}
            </button>
          </p>
        }`,
      ],
      [
        'the line sheet',
        LINE,
        'list.detail.retry',
        `@if (writeError(); as failed) {
          <p>
            @if (failed.kind === 'amount') {
              {{ 'list.detail.amountNotSaved' | rokuT: { amount: 1 } }}
            } @else {
              {{ 'list.detail.nameNotSaved' | rokuT }}
            }
          </p>
          <button (click)="retryWrite()" type="button">
            {{ 'list.detail.retry' | rokuT }}
          </button>
        }`,
      ],
      [
        'the join page',
        JOIN,
        'basket.join.retry',
        `@if (signedIn()) {
          <p role="alert">{{ 'basket.join.failed' | rokuT }}</p>
          <button (click)="join()" type="button">
            {{ 'basket.join.retry' | rokuT }}
          </button>
        }`,
      ],
    ])('%s', (_what, name, key, old) => {
      const today = readFileSync(join(ROOT, name), 'utf8');

      expect(blindRetries(old, keys)).toContain(key);
      expect(offencesOf(name, today, keys)).toEqual([]);
      expect(offencesOf(name, today + old, keys)).toContain(`${name}: ${key}`);
    });

    it("the join page's own button, once it stops reading the kind", () => {
      const today = readFileSync(join(ROOT, JOIN), 'utf8');
      const blind = today.replace(
        `@if (failure()?.kind === 'retry')`,
        '@if (true)'
      );

      expect(blind).not.toBe(today);
      expect(offencesOf(JOIN, blind, keys)).toEqual([
        `${JOIN}: basket.join.retry`,
      ]);
    });
  });
});

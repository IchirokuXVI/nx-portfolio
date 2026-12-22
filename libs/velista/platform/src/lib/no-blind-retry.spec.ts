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
 * the list below with the reason. In a template, the label of a retry control is allowed
 * inside `lib-failure-message`, which decides from `kind` itself, or right under an
 * `@if` that reads `kind`.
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
const RETRY_WORDS = /int[ée]ntalo|reintentar|otra vez/i;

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
];

/** Every way a file can ask whether a failure can pass later. */
const ASKS =
  /\b(?:failureCopy|withRetryWords|listErrorKey|basketErrorKey|rowCommentErrorKey|zoneErrorKey|entryErrorKey|authErrorCopy|accountFailure|profileErrorKey|walkFailure)\(/;

/** The labels of a control that sends something again. */
const RETRY_LABELS: readonly string[] = [
  'catalog.error.retry',
  'list.detail.retry',
  'list.row.retry',
  'basket.join.retry',
];

const READ = 'a read that failed, with the button that reads again';

interface Allowed {
  readonly keys: readonly string[];
  readonly reason: string;
}

/**
 * The files that may name a retry key by hand: which keys, and why. By key and not by
 * file alone, so a write that joins a screen on this list is still caught.
 */
const ALLOWED: Readonly<Record<string, Allowed>> = {
  'libs/velista/feature-account/src/lib/account-page/account-page.html': {
    keys: ['account.email.retry'],
    reason: READ,
  },
  'libs/velista/feature-account/src/lib/location-sheet/location-sheet.html': {
    keys: ['profiles.location.unavailable'],
    reason: 'the device could not say where it is, and no request was made',
  },
  'libs/velista/feature-account/src/lib/profiles-page/profiles-page.html': {
    keys: ['profiles.error.retry'],
    reason: READ,
  },
  'libs/velista/feature-account/src/lib/supermarkets-page/supermarkets-page.html':
    {
      keys: ['profiles.error.retry'],
      reason: READ,
    },
  'libs/velista/feature-assistant/src/lib/assistant-page/assistant-page.ts': {
    keys: ['assistant.failed'],
    reason:
      'the assistant tells its failures apart by its own entry kinds, and the allowance is one of them',
  },
  'libs/velista/feature-auth/src/lib/impersonate-page/impersonate-page.ts': {
    keys: ['support.handoff.retry'],
    reason:
      'a support hand over that got no answer; a refused one has its own screen',
  },
  'libs/velista/feature-auth/src/lib/reset-password-page/reset-password-page.html':
    {
      keys: ['auth.reset.failed.body'],
      reason:
        'a sign in link that got no answer; a refused one has its own screen',
    },
  'libs/velista/feature-catalog/src/lib/add-list-sheet/add-list-sheet.ts': {
    keys: ['catalog.lists.failed', 'catalog.error.retry'],
    reason: READ,
  },
  'libs/velista/feature-catalog/src/lib/catalog-page/catalog-page.html': {
    keys: ['catalog.error.body', 'catalog.error.retry'],
    reason: READ,
  },
  'libs/velista/feature-catalog/src/lib/categories-page/categories-page.html': {
    keys: ['catalog.categories.failed', 'catalog.error.retry'],
    reason: READ,
  },
  'libs/velista/feature-catalog/src/lib/category-children-page/category-children-page.html':
    {
      keys: ['catalog.categories.failed', 'catalog.error.retry'],
      reason: READ,
    },
  'libs/velista/feature-catalog/src/lib/product-page/product-page.html': {
    keys: ['catalog.error.body', 'catalog.error.retry'],
    reason: READ,
  },
  'libs/velista/feature-entry/src/lib/join-link-page/join-link-page.html': {
    keys: ['entry.joinLink.retry'],
    reason: READ,
  },
  'libs/velista/feature-home/src/lib/get-list-sheet/get-list-sheet.html': {
    keys: ['getList.error'],
    reason: READ,
  },
  'libs/velista/feature-landing/src/lib/landing-page/landing-page.html': {
    keys: ['startup.actions.slow'],
    reason: 'the app has not reached the server yet, and it keeps trying',
  },
  'libs/velista/feature-legal/src/lib/legal-page/legal-page.html': {
    keys: ['legal.retry'],
    reason: READ,
  },
  'libs/velista/feature-legal/src/lib/legal-sheet/legal-sheet.html': {
    keys: ['legal.retry'],
    reason: READ,
  },
  'libs/velista/feature-lists/src/lib/line-page/line-page.html': {
    keys: ['list.page.retry'],
    reason: READ,
  },
  'libs/velista/feature-lists/src/lib/list-page/list-page.html': {
    keys: ['list.trips.retry', 'list.row.retry', 'list.dropped.resend'],
    reason:
      'reads that failed, and the resend of a write known never to have left the phone',
  },
  'libs/velista/feature-lists/src/lib/voice-error-copy.ts': {
    keys: [
      'list.add.voiceFailed',
      'list.add.voiceBusy',
      'list.add.voiceBusyNoNumber',
    ],
    reason: 'the voice copy tells its cases apart by whether the list changed',
  },
  'libs/velista/feature-setup/src/lib/place-step/place-step.html': {
    keys: ['profiles.location.unavailable', 'profiles.location.failed'],
    reason: 'a lookup of where the device is, which writes nothing',
  },
  'libs/velista/feature-setup/src/lib/shops-step/shops-step.html': {
    keys: ['profiles.error.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/edit/edit-map-page.html': {
    keys: ['shopWalks.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/record/record-walk-page.html': {
    keys: ['shopWalks.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/shop-map-page/shop-map-page.html': {
    keys: ['shopMap.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/shop-page/shop-page.html': {
    keys: ['shopPage.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/walks/shop-walks-page.html': {
    keys: ['shopWalks.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/walks/walk-history-page.html': {
    keys: ['shopWalks.retry'],
    reason: READ,
  },
  'libs/velista/feature-shop-map/src/lib/walks/walk-rewind-page.html': {
    keys: ['shopWalks.retry'],
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/basket-page/basket-page.html': {
    keys: ['basket.retry'],
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/changes-sheet/changes-sheet.html':
    {
      keys: ['basket.changes.retry'],
      reason: READ,
    },
  'libs/velista/feature-shopping-lists/src/lib/join-page/join-page.html': {
    keys: ['basket.join.retry'],
    reason: READ,
  },
  'libs/velista/feature-shopping-lists/src/lib/row-comments-sheet/row-comments-sheet.html':
    {
      keys: ['basket.retry'],
      reason: READ,
    },
  'libs/velista/feature-shopping-lists/src/lib/settle-sheet/settle-sheet.html':
    {
      keys: ['basket.history.retry'],
      reason: READ,
    },
  'libs/velista/ui/src/lib/home/state-panels.ts': {
    keys: ['home.error.retry'],
    reason: READ,
  },
  'libs/velista/ui/src/lib/layout/app-layout.html': {
    keys: ['startup.slow.retry', 'update.failed.reload'],
    reason: 'the connection and the update of the app, which are no write',
  },
  'libs/velista/ui/src/lib/list/comment-composer.ts': {
    keys: ['list.comments.recordingEmpty', 'list.comments.sendAgain'],
    reason:
      'an empty recording, and a held recording whose send can pass later',
  },
  'libs/velista/ui/src/lib/list/trip-buy.ts': {
    keys: ['list.tripBuy.retry'],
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
      return RETRY_WORDS.test(value) && !exempt ? [key] : [];
    }
  );
}

/** Whether the `@if` the text at `index` sits closest under reads `kind`. */
function underKind(text: string, index: number): boolean {
  const before = text.slice(0, index);
  const at = before.lastIndexOf('@if');
  return at >= 0 && /\bkind\b/.test(before.slice(at).split('{')[0]);
}

/** The retry keys a file draws without asking whether a retry can work. */
function blindRetries(source: string, keys: readonly string[]): string[] {
  const text = code(source)
    // The shared component reads `kind` itself.
    .replace(/<lib-failure-message[\s\S]*?>/g, '');
  const asks = ASKS.test(text);

  return keys.filter((key) => {
    const named = new RegExp(`['"\`]${key.replace(/\./g, '\\.')}['"\`]`, 'g');
    return [...text.matchAll(named)].some((match) => {
      const drawn =
        RETRY_LABELS.includes(key) &&
        /^\s*\|/.test(text.slice(match.index + match[0].length));
      // A label drawn by hand answers for itself, whatever else the file asks.
      return drawn ? !underKind(text, match.index) : !asks;
    });
  });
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

  it('allows no key its file no longer draws, and gives a reason for each', () => {
    for (const [name, allowed] of Object.entries(ALLOWED)) {
      const drawn = blindRetries(readFileSync(join(ROOT, name), 'utf8'), keys);
      expect([name, drawn]).toEqual([
        name,
        expect.arrayContaining([...allowed.keys]),
      ]);
      expect(allowed.reason).not.toBe('');
    }
  });

  it('draws a retry key by hand nowhere else in velista', () => {
    const offenders = [...sourceFiles(SCOPE), ...sourceFiles(APP)].flatMap(
      (path) => {
        const name = nameOf(path);
        return blindRetries(readFileSync(path, 'utf8'), keys)
          .filter((key) => !ALLOWED[name]?.keys.includes(key))
          .map((key) => `${name}: ${key}`);
      }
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
});

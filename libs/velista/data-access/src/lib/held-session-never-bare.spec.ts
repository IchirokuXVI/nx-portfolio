import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';

/**
 * **A request that starts with a session held never leaves the device without a
 * credential, and a 401 is read by what its body says** (velista `0213`, section 4.2).
 *
 * On 2026-12-04 a basket owner's waiting requests were sent with no `Authorization`
 * header after a refresh got no answer. The gateway refused her as not a participant
 * of her own basket, and the client drew "you are no longer on this list" over it.
 * Every link in that chain was an omission somewhere far from the interceptor: a
 * caller that read a null token as "nobody is signed in", a reader that concluded
 * "removed" from a 401 that did not say so.
 *
 * A test rather than a sentence, for `optional-auth-refuses-unproven.spec.ts`'s
 * reason. It is coarse on purpose. A new reader of a 401, a new place that asks for a
 * token or sets the header, fails the build until somebody adds it to a list below and
 * says why.
 *
 * It reads the sources of `libs/velista` and `apps/velista`, spec files excluded, with
 * comments stripped, so a file may explain the rule without breaking it.
 */

/** The workspace root, from this spec's own location: `libs/velista/data-access/src/lib`. */
const ROOT = join(__dirname, '..', '..', '..', '..', '..');

const SCOPES = [join(ROOT, 'libs', 'velista'), join(ROOT, 'apps', 'velista')];

/** Folders that hold no source of this app: build output and the native shells. */
const SKIPPED_DIRECTORIES = [
  'node_modules',
  'android',
  'ios',
  'dist',
  'public',
];

const INTERCEPTOR = 'libs/velista/data-access/src/lib/gateway-interceptor.ts';
const TOKEN_STORE = 'libs/velista/data-access/src/lib/auth/token-store.ts';
const ACCOUNT_SOCKET =
  'libs/velista/data-access/src/lib/realtime/realtime-socket.ts';

/** Who may ask `TokenStore` for a token, and why. */
const ASKS_FOR_A_TOKEN: Readonly<Record<string, string>> = {
  [INTERCEPTOR]:
    'the one place a request gets its credential, and the one that refuses to send a request without it',
  [ACCOUNT_SOCKET]:
    'the account socket authenticates its handshake, which no interceptor sees',
  [TOKEN_STORE]: 'defines both, and builds the optional auth gate on one',
};

/** Who may set the `Authorization` header. */
const SETS_AUTHORIZATION: Readonly<Record<string, string>> = {
  [INTERCEPTOR]: 'every outgoing header is decided there and nowhere else',
};

/**
 * Who may write `anonymous: true` into a body: the three API files of section 2.6,
 * each of which reads it from whether a session is held as the call is made.
 */
const SAYS_NOBODY_IS_SIGNED_IN: Readonly<Record<string, string>> = {
  'libs/velista/data-access/src/lib/zones/zone-api.ts':
    'create and join, from the `anonymous` result of the optional auth gate',
  'libs/velista/data-access/src/lib/baskets/basket-api.ts':
    'the join from a share link, from `TokenStore.hasSession()`',
  'libs/velista/data-access/src/lib/auth/auth-api.ts':
    'the Google state and nonce mints, from `TokenStore.hasSession()`',
};

/** Who may compare a status with 401, and why each reading is not a guess. */
const READS_A_401: Readonly<Record<string, string>> = {
  [INTERCEPTOR]:
    'handles every 401: passes on the resource codes, refreshes and retries once for any other',
  'libs/velista/data-access/src/lib/errors.ts':
    'derives `unauthorized` from a 401 whose body could not be read',
  'libs/velista/data-access/src/lib/baskets/basket-store.ts':
    'reads a 401 on a basket by its code: expired, removed, sign in, or a failure that concludes nothing',
  'libs/velista/data-access/src/lib/baskets/basket-socket.ts':
    'latches revoked only on `not_a_participant` or `participant_expired`',
  'libs/velista/data-access/src/lib/zones/zone-api.ts':
    'a refused guest whose session the interceptor has since ended is the lost account',
  'libs/velista/data-access/src/lib/shops/walk-entry-saver.ts':
    'a 401 is a lost session and not a refusal of the entry, so the queued entries are kept and tried again',
};

/**
 * The memory doubles build the refusals the gateway would answer, so a 401 there is
 * the shape a fake gives and not a reading of one. Named by their suffix, which every
 * one of them carries.
 */
const MEMORY_DOUBLE = /-memory\.ts$/;

const ASKS_FOR_A_TOKEN_PATTERN = /\b(freshToken|accessTokenIfFresh)\s*\(/;
const AUTHORIZATION_PATTERN = /['"`]authorization['"`]|\bauthorization\s*:/i;
const ANONYMOUS_TRUE_PATTERN = /\banonymous\s*:\s*true\b/;
const COMPARES_401_PATTERN =
  /(?:[=!]==?\s*401\b)|(?:\b401\s*[=!]==?)|(?:\bcase\s+401\s*:)/;

function sourceFiles(root: string): readonly string[] {
  const found: string[] = [];

  for (const entry of readdirSync(root)) {
    const path = join(root, entry);

    if (statSync(path).isDirectory()) {
      if (!SKIPPED_DIRECTORIES.includes(entry)) {
        found.push(...sourceFiles(path));
      }
      continue;
    }

    if (extname(entry) === '.ts' && !entry.endsWith('.spec.ts')) {
      found.push(path);
    }
  }

  return found;
}

/** The code, without the prose about it. */
function code(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

/** A path the way a developer would open it. */
function named(path: string): string {
  return relative(ROOT, path).split(sep).join('/');
}

const SOURCES: readonly { readonly name: string; readonly code: string }[] =
  SCOPES.flatMap((scope) => sourceFiles(scope)).map((path) => ({
    name: named(path),
    code: code(path),
  }));

/** Every file whose code matches, minus the ones allowed to. */
function offenders(
  pattern: RegExp,
  allowed: Readonly<Record<string, string>>,
  alsoAllowed: (name: string) => boolean = () => false
): readonly string[] {
  return SOURCES.filter(
    (source) =>
      pattern.test(source.code) &&
      !(source.name in allowed) &&
      !alsoAllowed(basename(source.name))
  ).map((source) => source.name);
}

describe('a held session never sends a bare request', () => {
  it('reads the sources it is meant to be guarding', () => {
    // Without this, a wrong root would leave every check below passing over nothing.
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(SOURCES.map((source) => source.name)).toContain(INTERCEPTOR);
  });

  it('names only files that exist', () => {
    // The lists license by name, so a rename would leave a licence for a file that
    // no longer exists and an unlisted new one in its place.
    const listed = [
      ...Object.keys(ASKS_FOR_A_TOKEN),
      ...Object.keys(SETS_AUTHORIZATION),
      ...Object.keys(SAYS_NOBODY_IS_SIGNED_IN),
      ...Object.keys(READS_A_401),
    ];
    const names = new Set(SOURCES.map((source) => source.name));

    expect(listed.filter((name) => !names.has(name))).toEqual([]);
  });

  it('has no `ensureFreshToken`, whose null meant two opposite things', () => {
    expect(offenders(/\bensureFreshToken\b/, {})).toEqual([]);
  });

  it('asks for a token only where a request or a handshake is given one', () => {
    expect(offenders(ASKS_FOR_A_TOKEN_PATTERN, ASKS_FOR_A_TOKEN)).toEqual([]);
  });

  it('sets the Authorization header only in the interceptor', () => {
    expect(offenders(AUTHORIZATION_PATTERN, SETS_AUTHORIZATION)).toEqual([]);
  });

  it('says nobody is signed in only on the five calls that may', () => {
    expect(offenders(ANONYMOUS_TRUE_PATTERN, SAYS_NOBODY_IS_SIGNED_IN)).toEqual(
      []
    );
  });

  it('reads a 401 only where the reading is named and says why', () => {
    // A new reader of a 401 is the omission this plan was written about: the basket
    // store once read any 401 as "removed". Add it to `READS_A_401` with its reason,
    // and read the code in the body, not the status.
    expect(
      offenders(COMPARES_401_PATTERN, READS_A_401, (name) =>
        MEMORY_DOUBLE.test(name)
      )
    ).toEqual([]);
  });

  it('finds what it licenses', () => {
    // Each pattern still matches its own home, so a rewrite that stopped matching
    // would not leave a check passing over nothing.
    const find = (name: string) =>
      SOURCES.find((source) => source.name === name)?.code ?? '';

    expect(ASKS_FOR_A_TOKEN_PATTERN.test(find(INTERCEPTOR))).toBe(true);
    expect(AUTHORIZATION_PATTERN.test(find(INTERCEPTOR))).toBe(true);
    expect(COMPARES_401_PATTERN.test(find(INTERCEPTOR))).toBe(true);
    for (const name of Object.keys(SAYS_NOBODY_IS_SIGNED_IN)) {
      expect(ANONYMOUS_TRUE_PATTERN.test(find(name))).toBe(true);
    }
  });
});

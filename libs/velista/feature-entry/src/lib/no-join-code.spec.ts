import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Velista `0216`, spec 8: a group is joined with a link, and no route, key, component
 * or model of the join code is left. Specs are exempt, because they name what must
 * not be there.
 */

/** `libs/velista`, from this spec's own location. */
const SCOPE = join(__dirname, '..', '..', '..');
const APP = join(SCOPE, '..', '..', 'apps', 'velista', 'src');

const GONE = [
  'JoinCodeSheet',
  'lib-join-code-field',
  'JoinCodeField',
  'normalizeJoinCode',
  'isCompleteJoinCode',
  'JOIN_CODE_ALPHABET',
  'JOIN_CODE_LENGTH',
  'JoinCodeIcon',
  "'zones/join'",
  'join/:code',
  'home.action.joinCode',
  'entry.joinZone.',
  'entry.error.noSuchZone',
];

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== 'node_modules' && entry !== 'plans') {
        sources(full, found);
      }
    } else if (
      /\.(ts|html)$/.test(entry) &&
      !entry.endsWith('.spec.ts') &&
      !entry.endsWith('.shared-spec.ts')
    ) {
      found.push(full);
    }
  }
  return found;
}

describe('no join code is left (velista 0216)', () => {
  it('names none of the removed pieces in any source of the app', () => {
    const offenders = [...sources(SCOPE), ...sources(APP)].flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return GONE.filter((name) => text.includes(name)).map(
        (name) => `${relative(SCOPE, file).split(sep).join('/')}: ${name}`
      );
    });

    expect(offenders).toEqual([]);
  });

  it.each(['en', 'es'])('keeps no key of the code in %s', (locale) => {
    const doc = JSON.parse(
      readFileSync(
        join(SCOPE, 'ui', 'assets', 'i18n', `${locale}.json`),
        'utf8'
      )
    );

    expect(doc.entry.joinZone).toBeUndefined();
    expect(doc.entry.joinLink.codeLabel).toBeUndefined();
    expect(doc.entry.error.noSuchZone).toBeUndefined();
    expect(doc.home.action.joinCode).toBeUndefined();
    expect(doc.home.action.joinZone).toBeUndefined();
    expect(doc.home.empty.body).not.toMatch(/code|código/i);
  });
});

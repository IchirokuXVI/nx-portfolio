import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * The two tags that velista's nginx rewrites under the portfolio prefix (plan 0165
 * D2) are matched by literal `sub_filter` strings. If the built document spells
 * either tag differently, nginx silently passes it through, and the portfolio path
 * loads the shell's files. This holds the literals to the document. The card tags
 * of plan 0217 are filtered the same way, and a missed literal there silently
 * serves the app's card on an invitation link.
 *
 * Angular re-serialises the tags without the self closing slash that prettier
 * writes in the source, so the filters match the built spelling. The source half
 * runs everywhere; the built half needs `nx build velista` and is skipped without
 * it, which is the case in the PR workflow. The velista-luna gate's curls
 * (k8s/e2e/velista-luna/gate.sh) check the rewritten document from outside the image.
 */
describe('velista index markup and the nginx sub filters', () => {
  /** Walk up to the directory holding nx.json, so this works under any cwd. */
  function workspaceRoot(): string {
    let dir = __dirname;
    while (!existsSync(join(dir, 'nx.json'))) {
      const parent = dirname(dir);
      if (parent === dir)
        throw new Error('could not locate the workspace root');
      dir = parent;
    }
    return dir;
  }

  const root = workspaceRoot();
  const read = (relative: string) =>
    readFileSync(resolve(root, relative), 'utf8');

  const BASE = '<base href="/">';
  const MANIFEST = '<link href="manifest.webmanifest" rel="manifest">';

  /** The card a chat app draws (plan 0217): its default text and its tags. */
  const CARD_TITLE = 'Velista';
  const CARD_DESCRIPTION =
    'Shared shopping lists for the people you shop with.';
  const TITLE = `<title>${CARD_TITLE}</title>`;
  const DESCRIPTION = `<meta content="${CARD_DESCRIPTION}" name="description">`;
  const OG_TITLE = `<meta content="${CARD_TITLE}" property="og:title">`;
  const OG_DESCRIPTION = `<meta content="${CARD_DESCRIPTION}" property="og:description">`;
  const OG_IMAGE = '<meta content="icons/icon-512.png" property="og:image">';
  const CARD = [TITLE, DESCRIPTION, OG_TITLE, OG_DESCRIPTION, OG_IMAGE];
  const FILTERED = [BASE, MANIFEST, ...CARD];

  const occurrences = (haystack: string, needle: string) =>
    haystack.toLowerCase().split(needle.toLowerCase()).length - 1;

  /** The source spelling of a built tag: prettier adds ` /` before the `>`. */
  const sourceSpelling = (tag: string) => tag.replace(/>$/, ' />');

  const nginx = read('apps/velista/src/nginx.conf');

  /** The search strings of the `sub_filter` directives, in file order. */
  const subFilterSources = [
    ...nginx.matchAll(/^\s*sub_filter\s+'([^']*)'\s+'[^']*';/gm),
  ].map((match) => match[1]);

  it('filters exactly the base tag, the manifest link and the card', () => {
    expect(subFilterSources).toEqual(FILTERED);
  });

  it('keeps the card defaults of the document in the nginx maps', () => {
    expect(nginx).toContain(`default "${CARD_TITLE}";`);
    expect(nginx).toContain(`default "${CARD_DESCRIPTION}";`);
  });

  /**
   * The service worker prefetches /index.html (with or without `?ngsw-cache-bust=`)
   * and checks its bytes against the ngsw hash in ngsw.json (plan 0178). On that
   * request every filter must be identity. The picture is the one filter whose
   * other branch is never identity, so the document request must get back the
   * built literal, byte for byte, or the worker refuses every new version.
   */
  it('leaves the picture as built on the document request the worker hashes', () => {
    const imageBranch = nginx.match(
      /map \$request_uri \$card_image \{[\s\S]*?~\^\/index\\\.html\(\\\?\|\$\) "([^"]*)";/
    );
    expect(imageBranch?.[1]).toBe('icons/icon-512.png');
    expect(OG_IMAGE).toBe(
      `<meta content="${imageBranch?.[1]}" property="og:image">`
    );
    expect(nginx).toContain(
      `sub_filter '${OG_IMAGE}' '<meta content="$card_image" property="og:image">';`
    );
  });

  it('names no group, inviter or token in the invitation card', () => {
    const invitation = [
      ...nginx.matchAll(/^\s*~\^\(\/velista\)\?\/join\/ "([^"]*)";/gm),
    ].map((match) => match[1]);

    expect(invitation).toEqual([
      'You are invited to a group on Velista',
      'Open the link to join and share its shopping lists.',
    ]);
  });

  it('puts the manifest link back on the own origin in the same spelling', () => {
    expect(nginx).toContain(`"/" '${MANIFEST}';`);
  });

  it('carries each tag exactly once in the source document', () => {
    const source = read('apps/velista/src/index.html');

    expect(occurrences(source, sourceSpelling(BASE))).toBe(1);
    expect(occurrences(source, sourceSpelling(MANIFEST))).toBe(1);
    // Prettier wraps a long tag over several lines; the build writes it on one.
    const flat = source.replace(/\s+/g, ' ');
    expect(occurrences(flat, TITLE)).toBe(1);
    for (const tag of CARD.filter((tag) => tag !== TITLE)) {
      expect(occurrences(flat, sourceSpelling(tag))).toBe(1);
    }
    expect(source).not.toMatch(/<script/i);
  });

  const built = resolve(root, 'dist/apps/velista/index.html');
  const itWhenBuilt = existsSync(built) ? it : it.skip;

  itWhenBuilt('carries each filtered literal exactly once in the build', () => {
    const document = readFileSync(built, 'utf8');

    for (const literal of FILTERED) {
      expect(occurrences(document, literal)).toBe(1);
    }
  });
});

// node --test apps/velista/scripts/play-publish.node-test.mjs
//
// Not `*.spec.mjs`: the Nx Jest preset matches .mjs specs, and velista:test would load this
// node:test file as a Jest suite.
//
// No case reaches Google. Every call goes to a fetch double that records it and answers
// from a script of responses.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  API_ROOT,
  main,
  outputLines,
  PlayError,
  publish,
  versionCodeOf,
} from './play-publish.mjs';

const TOKEN = 'ya29.secret-token-value';
const PACKAGE = 'app.velista';
const APP = `${API_ROOT}/androidpublisher/v3/applications/${PACKAGE}`;
const EDIT = `${APP}/edits/e1`;
const AAB = Buffer.from('PK fake aab bytes');
const CODE = 21000;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A fetch double. `routes` maps `METHOD url` to a body (answered with 200) or to a
 * function that answers a Response. Unknown calls fail the test.
 */
function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${url}`;
    calls.push({ key, url, init });
    if (!(key in routes)) {
      throw new Error(`unexpected call ${key}`);
    }
    const route = routes[key];
    return typeof route === 'function' ? route(init) : json(200, route);
  };
  return { fetch, calls, keys: () => calls.map((call) => call.key) };
}

function playState({ bundles = [], tracks = defaultTracks() } = {}) {
  return {
    [`POST ${APP}/edits`]: { id: 'e1', expiryTimeSeconds: '1765400000' },
    [`GET ${EDIT}/bundles`]: bundles.length
      ? { bundles: bundles.map((versionCode) => ({ versionCode, sha1: 'a' })) }
      : {},
    [`GET ${EDIT}/tracks`]: { tracks },
    [`POST ${API_ROOT}/upload/androidpublisher/v3/applications/${PACKAGE}/edits/e1/bundles?uploadType=media`]:
      { versionCode: CODE, sha1: 'b', sha256: 'c' },
    [`PUT ${EDIT}/tracks/internal`]: (init) => json(200, JSON.parse(init.body)),
    [`PUT ${EDIT}/tracks/alpha`]: (init) => json(200, JSON.parse(init.body)),
    [`POST ${EDIT}:commit`]: { id: 'e1' },
    [`DELETE ${EDIT}`]: () => new Response(null, { status: 204 }),
  };
}

function defaultTracks() {
  return [
    {
      track: 'internal',
      releases: [
        { name: '0.20.0', versionCodes: ['20000'], status: 'completed' },
      ],
    },
    {
      track: 'alpha',
      releases: [
        { name: '0.19.0', versionCodes: ['19000'], status: 'completed' },
      ],
    },
    { track: 'production' },
    { track: 'beta' },
  ];
}

function withCode(track) {
  return {
    track,
    releases: [
      { name: '0.21.0', versionCodes: [String(CODE)], status: 'completed' },
    ],
  };
}

const UPLOAD_KEY = `POST ${API_ROOT}/upload/androidpublisher/v3/applications/${PACKAGE}/edits/e1/bundles?uploadType=media`;

function run(fetch, overrides = {}) {
  return publish({
    fetch,
    token: TOKEN,
    packageName: PACKAGE,
    aab: AAB,
    versionCode: CODE,
    name: '0.21.0',
    tracks: ['internal', 'alpha'],
    ...overrides,
  });
}

describe('versionCodeOf', () => {
  it('derives major * 1000000 + minor * 1000 + patch', () => {
    assert.equal(versionCodeOf('0.19.0'), 19000);
    assert.equal(versionCodeOf('0.21.3'), 21003);
    assert.equal(versionCodeOf('1.0.0'), 1000000);
    assert.equal(versionCodeOf('0.0.1'), 1);
    assert.equal(versionCodeOf('2.999.999'), 2999999);
    assert.equal(versionCodeOf('2100.0.0'), 2100000000);
  });

  for (const [version, why] of [
    ['0.21.0-rc.1', 'a suffix'],
    ['v0.21.0', 'a leading v'],
    ['0.21', 'two parts'],
    ['0.21.0.1', 'four parts'],
    ['a.b.c', 'letters'],
    ['', 'nothing'],
    ['0.1000.0', 'a minor above 999'],
    ['0.0.1000', 'a patch above 999'],
    ['2100.0.1', 'a code above 2100000000'],
    ['0.0.0', 'a code of 0'],
  ]) {
    it(`refuses ${why} (${version || 'empty'}) and states the rule`, () => {
      assert.throws(
        () => versionCodeOf(version),
        (error) =>
          error instanceof PlayError &&
          error.message.includes('X.Y.Z') &&
          error.message.includes('2100000000')
      );
    });
  }

  it('prints only the number on the command line', async () => {
    const lines = [];
    await main(
      ['--version-code', '0.19.0'],
      {},
      { log: (line) => lines.push(line) }
    );
    assert.deepEqual(lines, ['19000']);
  });
});

describe('publish', () => {
  it('a first publish inserts, lists, uploads, sets each track and commits', async () => {
    const double = fakeFetch(playState());
    const result = await run(double.fetch);

    assert.deepEqual(double.keys(), [
      `POST ${APP}/edits`,
      `GET ${EDIT}/bundles`,
      `GET ${EDIT}/tracks`,
      UPLOAD_KEY,
      `PUT ${EDIT}/tracks/internal`,
      `PUT ${EDIT}/tracks/alpha`,
      `POST ${EDIT}:commit`,
    ]);
    for (const call of double.calls) {
      assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.ok(call.init.signal instanceof AbortSignal);
    }

    const [insert, , , upload, internal, alpha, commit] = double.calls;
    assert.equal(insert.init.body, '{}');
    assert.equal(
      upload.init.headers['Content-Type'],
      'application/octet-stream'
    );
    assert.equal(upload.init.body, AAB);
    assert.deepEqual(JSON.parse(internal.init.body), {
      track: 'internal',
      releases: [
        { name: '0.21.0', versionCodes: ['21000'], status: 'completed' },
      ],
    });
    assert.equal(JSON.parse(alpha.init.body).track, 'alpha');
    assert.equal(
      typeof JSON.parse(alpha.init.body).releases[0].versionCodes[0],
      'string'
    );
    assert.equal(commit.init.body, undefined);

    assert.equal(result.outcome, 'published');
    assert.equal(result.uploaded, true);
    assert.deepEqual(result.updated, ['internal', 'alpha']);
  });

  it('a second run that finds the code on every track changes nothing', async () => {
    const double = fakeFetch(
      playState({
        bundles: [CODE],
        tracks: [withCode('internal'), withCode('alpha')],
      })
    );
    const result = await run(double.fetch);

    assert.deepEqual(double.keys(), [
      `POST ${APP}/edits`,
      `GET ${EDIT}/bundles`,
      `GET ${EDIT}/tracks`,
      `DELETE ${EDIT}`,
    ]);
    assert.equal(result.outcome, 'already');
    assert.equal(result.uploaded, false);
    assert.deepEqual(result.updated, []);
  });

  it('a code uploaded but missing on one track sets that track only', async () => {
    const double = fakeFetch(
      playState({
        bundles: [CODE],
        tracks: [withCode('internal'), ...defaultTracks().slice(1)],
      })
    );
    const result = await run(double.fetch);

    assert.deepEqual(double.keys(), [
      `POST ${APP}/edits`,
      `GET ${EDIT}/bundles`,
      `GET ${EDIT}/tracks`,
      `PUT ${EDIT}/tracks/alpha`,
      `POST ${EDIT}:commit`,
    ]);
    assert.equal(result.outcome, 'published');
    assert.equal(result.uploaded, false);
    assert.deepEqual(result.updated, ['alpha']);
  });

  it('a code that a track release holds is not uploaded again', async () => {
    const draft = {
      track: 'alpha',
      releases: [
        { name: '0.21.0', versionCodes: [String(CODE)], status: 'draft' },
      ],
    };
    const double = fakeFetch(
      playState({ bundles: [20000], tracks: [withCode('internal'), draft] })
    );
    const result = await run(double.fetch);

    assert.ok(!double.keys().includes(UPLOAD_KEY));
    assert.deepEqual(result.updated, ['alpha']);
    assert.equal(result.outcome, 'published');
  });

  it('--check reads, deletes the edit and writes nothing', async () => {
    const double = fakeFetch(playState({ bundles: [20000] }));
    const result = await run(double.fetch, { check: true, aab: null });

    assert.deepEqual(double.keys(), [
      `POST ${APP}/edits`,
      `GET ${EDIT}/bundles`,
      `GET ${EDIT}/tracks`,
      `DELETE ${EDIT}`,
    ]);
    assert.equal(result.outcome, 'checked');
    assert.equal(result.known, false);
    assert.deepEqual(result.tracks, [
      { track: 'internal', hasCode: false },
      { track: 'alpha', hasCode: false },
    ]);
    assert.deepEqual(result.playTracks, [
      'internal',
      'alpha',
      'production',
      'beta',
    ]);
    assert.deepEqual(result.missing, []);
  });

  it('a track Play does not list fails before any upload and names Play tracks', async () => {
    const double = fakeFetch(playState());
    await assert.rejects(
      run(double.fetch, { tracks: ['internal', 'closed'] }),
      (error) =>
        error instanceof PlayError &&
        error.message.includes('closed') &&
        error.message.includes('internal, alpha, production, beta')
    );
    assert.deepEqual(double.keys(), [
      `POST ${APP}/edits`,
      `GET ${EDIT}/bundles`,
      `GET ${EDIT}/tracks`,
      `DELETE ${EDIT}`,
    ]);
  });

  it('a track Play does not list is reported, not failed, in --check', async () => {
    const double = fakeFetch(playState());
    const result = await run(double.fetch, {
      tracks: ['qa', 'alpha'],
      check: true,
      aab: null,
    });

    assert.equal(result.outcome, 'checked');
    assert.deepEqual(result.missing, ['qa']);
    assert.deepEqual(outputLines(result), [
      'outcome=checked',
      'missing=qa',
      'play_tracks=internal alpha production beta',
    ]);
    assert.equal(double.keys().at(-1), `DELETE ${EDIT}`);
  });

  it('a failed commit names the call, the status and Google message, never the token', async () => {
    const double = fakeFetch({
      ...playState(),
      [`POST ${EDIT}:commit`]: () =>
        json(403, {
          error: {
            code: 403,
            message: 'The caller does not have permission',
            status: 'PERMISSION_DENIED',
          },
        }),
      [`DELETE ${EDIT}`]: () =>
        json(500, { error: { message: 'delete broke' } }),
    });
    await assert.rejects(run(double.fetch), (error) => {
      assert.ok(error instanceof PlayError);
      assert.match(error.message, /edits\.commit/);
      assert.match(error.message, /403/);
      assert.match(error.message, /The caller does not have permission/);
      assert.ok(!error.message.includes(TOKEN));
      assert.ok(!error.message.includes('delete broke'));
      return true;
    });
    assert.equal(double.keys().at(-1), `DELETE ${EDIT}`);
  });

  it('an error body that is not JSON still gives the call and the status', async () => {
    const double = fakeFetch({
      ...playState(),
      [`GET ${EDIT}/bundles`]: () =>
        new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    });
    await assert.rejects(run(double.fetch), (error) => {
      assert.match(error.message, /edits\.bundles\.list failed: HTTP 502/);
      return true;
    });
    assert.equal(double.keys().at(-1), `DELETE ${EDIT}`);
  });

  it('a call that never answers keeps the token out of the message', async () => {
    const double = fakeFetch({
      ...playState(),
      [`GET ${EDIT}/tracks`]: () => {
        throw new Error(`socket hang up for Bearer ${TOKEN}`);
      },
    });
    await assert.rejects(run(double.fetch), (error) => {
      assert.match(error.message, /edits\.tracks\.list failed/);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    });
  });
});

describe('main', () => {
  it('refuses an empty PLAY_ACCESS_TOKEN by name', async () => {
    await assert.rejects(
      main(
        [
          '--package',
          PACKAGE,
          '--version',
          '0.21.0',
          '--tracks',
          'internal',
          '--check',
        ],
        { PLAY_ACCESS_TOKEN: ' ' },
        {
          fetch: () => assert.fail('no call without a token'),
          log: () => assert.fail('no report without a token'),
        }
      ),
      /PLAY_ACCESS_TOKEN/
    );
  });

  it('reads the AAB, reports and appends the outcome to GITHUB_OUTPUT', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'play-publish-'));
    try {
      const aab = join(dir, 'velista.aab');
      const output = join(dir, 'output');
      writeFileSync(aab, AAB);
      writeFileSync(output, '');
      const double = fakeFetch(playState());
      const lines = [];
      await main(
        [
          '--package',
          PACKAGE,
          '--version',
          '0.21.0',
          '--tracks',
          'internal alpha',
          '--aab',
          aab,
        ],
        { PLAY_ACCESS_TOKEN: TOKEN, GITHUB_OUTPUT: output },
        { fetch: double.fetch, log: (line) => lines.push(line) }
      );

      assert.deepEqual(double.calls[3].init.body, AAB);
      assert.equal(readFileSync(output, 'utf8'), 'outcome=published\n');
      assert.match(lines[0], /published 0\.21\.0 as 21000/);
      assert.ok(
        lines.some((line) => line.includes('internal: set to this release'))
      );
      assert.ok(!lines.join('\n').includes(TOKEN));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

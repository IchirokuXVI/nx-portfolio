#!/usr/bin/env node
// Publishes one Android App Bundle of velista to Google Play (velista plan 0218, target
// 2) through the Google Play Developer Publishing API, v3. Plain Node 22 and the global
// fetch, no dependency, like the other scripts here.
//
//   node apps/velista/scripts/play-publish.mjs --version-code <version>
//   node apps/velista/scripts/play-publish.mjs --package <name> --version <version>
//        --tracks "<track> <track>" --aab <file>
//   node apps/velista/scripts/play-publish.mjs --package <name> --version <version>
//        --tracks "<track> <track>" --check
//
// --version-code  prints the version code of a version (D2) and nothing else.
// --version       the release name on Play, and the source of the version code.
// --tracks        the API names of the tracks, separated by spaces. Each one must be a
//                 track that Play lists for the app. The names are not guessed: Google
//                 names the internal track `qa` in one guide and `internal` in older
//                 tools, so a name Play does not list fails the run before any upload,
//                 and the message names every track Play listed.
// --check         reads and changes nothing: it opens an edit, lists the bundles and
//                 the tracks, deletes the edit and reports. --aab is not needed.
//
// Environment it reads:
//   PLAY_ACCESS_TOKEN  an OAuth access token with the androidpublisher scope. Never
//                      taken from an argument, never printed, never part of a message.
//   GITHUB_OUTPUT      when set, the script appends `outcome=published|already|checked`,
//                      and for --check also `missing=<names>` and `play_tracks=<names>`.
//
// A second run of the same version is safe (D5). The calls, in order:
//   1. edits.insert
//   2. edits.bundles.list, then edits.tracks.list
//   3. edits.bundles.upload, only when the code is not known. The code is known when
//      the bundle list holds it or a release of any track holds it. The bundle list
//      alone is not proof: the API does not say what "current" bundles are.
//   4. edits.tracks.update, only for each requested track that has no completed release
//      holding the code. A track that already serves the code is left alone, so a
//      rerun writes nothing and a reviewed track is not sent for review again.
//   5. edits.commit, or edits.delete when nothing was left to do.
// An edit that is never committed changes nothing on Play, so a run that stops before
// the commit leaves no version code behind. Every failed call deletes the edit as well
// as it can and fails with the name of the call, the HTTP status and Google's message.

import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const API_ROOT = 'https://androidpublisher.googleapis.com';
/** Play's greatest version code. */
export const MAX_VERSION_CODE = 2100000000;
/** Google advises a long timeout for an upload. */
export const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
export const CALL_TIMEOUT_MS = 2 * 60 * 1000;

export class PlayError extends Error {}

// ---------------------------------------------------------------------------------
// The version code (D2)
// ---------------------------------------------------------------------------------

const VERSION_RULE =
  'a version is X.Y.Z of digits with no prefix and no suffix, Y and Z at most 999, ' +
  'and its code X*1000000 + Y*1000 + Z is between 1 and 2100000000';

/** `major * 1000000 + minor * 1000 + patch`. Throws for anything else. */
export function versionCodeOf(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
  if (match === null) {
    throw new PlayError(`${version} is not a release version: ${VERSION_RULE}`);
  }
  const [major, minor, patch] = match.slice(1).map(Number);
  if (minor > 999 || patch > 999) {
    throw new PlayError(`${version} has a part above 999: ${VERSION_RULE}`);
  }
  const code = major * 1000000 + minor * 1000 + patch;
  if (code < 1 || code > MAX_VERSION_CODE) {
    throw new PlayError(
      `${version} gives the code ${code}, outside Play's range: ${VERSION_RULE}`
    );
  }
  return code;
}

// ---------------------------------------------------------------------------------
// What Play answered
// ---------------------------------------------------------------------------------

/** The version codes of the bundle list, as numbers. */
export function bundleCodes(bundlesResponse) {
  return (bundlesResponse?.bundles ?? []).map((bundle) =>
    Number(bundle.versionCode)
  );
}

/** Each track of the track list as `{ track, releases }`, releases never absent. */
export function trackList(tracksResponse) {
  return (tracksResponse?.tracks ?? []).map((entry) => ({
    track: entry.track,
    releases: entry.releases ?? [],
  }));
}

function releaseHolds(release, versionCode) {
  return (release.versionCodes ?? []).some(
    (code) => Number(code) === versionCode
  );
}

/** A track has the code when a completed release of it holds the code. */
export function trackHasCode(track, versionCode) {
  return track.releases.some(
    (release) =>
      release.status === 'completed' && releaseHolds(release, versionCode)
  );
}

/** Play knows the code when the bundle list or a release of any track holds it. */
export function codeIsKnown({ bundles, tracks }, versionCode) {
  return (
    bundles.includes(versionCode) ||
    tracks.some((track) =>
      track.releases.some((release) => releaseHolds(release, versionCode))
    )
  );
}

/** What a run must do, from what Play answered. Pure, so the rules are tested alone. */
export function planPublish({ bundles, tracks }, versionCode, requested) {
  const playTracks = tracks.map((track) => track.track);
  const byName = new Map(tracks.map((track) => [track.track, track]));
  const missing = requested.filter((name) => !byName.has(name));
  const perTrack = requested.map((name) => ({
    track: name,
    hasCode: byName.has(name) && trackHasCode(byName.get(name), versionCode),
  }));
  return {
    known: codeIsKnown({ bundles, tracks }, versionCode),
    perTrack,
    toUpdate: perTrack
      .filter((entry) => !entry.hasCode && byName.has(entry.track))
      .map((entry) => entry.track),
    playTracks,
    missing,
  };
}

// ---------------------------------------------------------------------------------
// The calls
// ---------------------------------------------------------------------------------

function scrub(text, token) {
  return token ? String(text).split(token).join('[token]') : String(text);
}

async function googleMessage(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return 'no body';
  }
  try {
    const message = JSON.parse(text)?.error?.message;
    if (typeof message === 'string' && message !== '') {
      return message;
    }
  } catch {
    // Not JSON: the status alone says what happened.
  }
  return text.trim() === '' ? 'no body' : 'a body that is not a Google error';
}

function client({ fetch, token, packageName }) {
  const app = `/androidpublisher/v3/applications/${encodeURIComponent(packageName)}`;

  return async function call(
    name,
    method,
    path,
    { body, contentType, timeout = CALL_TIMEOUT_MS, upload = false } = {}
  ) {
    const url = `${API_ROOT}${upload ? '/upload' : ''}${app}${path}`;
    const headers = { Authorization: `Bearer ${token}` };
    if (contentType !== undefined) {
      headers['Content-Type'] = contentType;
    }
    let response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      throw new PlayError(
        scrub(`${name} failed: ${error?.message ?? error}`, token)
      );
    }
    if (!response.ok) {
      const message = await googleMessage(response);
      throw new PlayError(
        scrub(`${name} failed: HTTP ${response.status}: ${message}`, token)
      );
    }
    const text = await response.text();
    if (text.trim() === '') {
      return {};
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new PlayError(
        `${name} answered HTTP ${response.status} with a body that is not JSON`
      );
    }
  };
}

async function aabBytes(aab) {
  const bytes = typeof aab === 'function' ? await aab() : aab;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new PlayError('the AAB is empty or missing');
  }
  return bytes;
}

/**
 * Publishes `aab` as `versionCode` on every track of `tracks`, or with `check` reads
 * what Play holds and changes nothing. `aab` is the bytes, or a function that answers
 * them, so a check never reads the file. Answers:
 *   { outcome: 'published' | 'already' | 'checked', versionCode, known, uploaded,
 *     updated, tracks: [{ track, hasCode }], playTracks, missing }
 */
export async function publish({
  fetch,
  token,
  packageName,
  aab,
  versionCode,
  name,
  tracks,
  check = false,
}) {
  if (typeof token !== 'string' || token === '') {
    throw new PlayError('no access token');
  }
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new PlayError('the version code must be a positive integer');
  }
  const requested = [...new Set(tracks)];
  if (requested.length === 0) {
    throw new PlayError('no track to publish to');
  }

  const call = client({ fetch, token, packageName });
  const insert = await call('edits.insert', 'POST', '/edits', {
    body: '{}',
    contentType: 'application/json',
  });
  const editId = insert?.id;
  if (typeof editId !== 'string' || editId === '') {
    throw new PlayError('edits.insert answered no edit id');
  }
  const edit = `/edits/${encodeURIComponent(editId)}`;
  const deleteEdit = () => call('edits.delete', 'DELETE', edit);

  try {
    const bundles = bundleCodes(
      await call('edits.bundles.list', 'GET', `${edit}/bundles`)
    );
    const listed = trackList(
      await call('edits.tracks.list', 'GET', `${edit}/tracks`)
    );
    const plan = planPublish(
      { bundles, tracks: listed },
      versionCode,
      requested
    );

    const result = {
      versionCode,
      known: plan.known,
      uploaded: false,
      updated: [],
      tracks: plan.perTrack,
      playTracks: plan.playTracks,
      missing: plan.missing,
    };

    if (check) {
      await deleteEdit();
      return { outcome: 'checked', ...result };
    }
    if (plan.missing.length > 0) {
      throw new PlayError(
        `Play lists no track named ${plan.missing.join(', ')}. ` +
          `The tracks of ${packageName} are: ${plan.playTracks.join(', ') || 'none'}`
      );
    }
    if (plan.known && plan.toUpdate.length === 0) {
      await deleteEdit();
      return { outcome: 'already', ...result };
    }

    const uploaded = !plan.known;
    if (uploaded) {
      await call(
        'edits.bundles.upload',
        'POST',
        `${edit}/bundles?uploadType=media`,
        {
          body: await aabBytes(aab),
          contentType: 'application/octet-stream',
          timeout: UPLOAD_TIMEOUT_MS,
          upload: true,
        }
      );
    }
    for (const track of plan.toUpdate) {
      await call(
        'edits.tracks.update',
        'PUT',
        `${edit}/tracks/${encodeURIComponent(track)}`,
        {
          body: JSON.stringify({
            track,
            releases: [
              {
                name,
                versionCodes: [String(versionCode)],
                status: 'completed',
              },
            ],
          }),
          contentType: 'application/json',
        }
      );
    }
    await call('edits.commit', 'POST', `${edit}:commit`);
    return {
      outcome: 'published',
      ...result,
      uploaded,
      updated: plan.toUpdate,
    };
  } catch (error) {
    // The edit is dropped as well as it can be. A failed delete never hides the
    // first error: Play drops an edit that nobody commits when it expires.
    try {
      await deleteEdit();
    } catch {
      // The first error is the one to report.
    }
    throw error instanceof PlayError
      ? error
      : new PlayError(scrub(error?.message ?? error, token));
  }
}

// ---------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------

/** The human report, one line each. */
export function reportLines(result, name) {
  const head = {
    published: `published ${name} as ${result.versionCode}`,
    already: `${name} (${result.versionCode}) is already on Play, nothing changed`,
    checked: `checked ${name} (${result.versionCode}), nothing changed`,
  }[result.outcome];
  const lines = [`play-publish: ${head}`];
  if (result.outcome === 'published') {
    lines.push(
      result.uploaded
        ? '  bundle uploaded'
        : '  bundle already on Play, not uploaded'
    );
  } else {
    lines.push(
      `  version code ${result.known ? 'known' : 'not known'} to Play`
    );
  }
  for (const { track, hasCode } of result.tracks) {
    const state = result.missing.includes(track)
      ? 'not a track of this app'
      : result.updated.includes(track)
        ? 'set to this release'
        : hasCode
          ? 'has this release'
          : 'does not have this release';
    lines.push(`  ${track}: ${state}`);
  }
  if (result.outcome === 'checked') {
    lines.push(`  Play's tracks: ${result.playTracks.join(' ') || 'none'}`);
  }
  return lines;
}

/** The lines for GITHUB_OUTPUT. */
export function outputLines(result) {
  const lines = [`outcome=${result.outcome}`];
  if (result.outcome === 'checked') {
    lines.push(`missing=${result.missing.join(' ')}`);
    lines.push(`play_tracks=${result.playTracks.join(' ')}`);
  }
  return lines;
}

// ---------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------

function argValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) {
    return null;
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new PlayError(`${name} needs a value`);
  }
  return value;
}

function required(argv, name) {
  const value = argValue(argv, name);
  if (value === null) {
    throw new PlayError(`${name} is required`);
  }
  return value;
}

export async function main(
  argv = process.argv.slice(2),
  env = process.env,
  { fetch = globalThis.fetch, log = console.log } = {}
) {
  const codeOf = argValue(argv, '--version-code');
  if (codeOf !== null) {
    log(String(versionCodeOf(codeOf)));
    return null;
  }

  const check = argv.includes('--check');
  const packageName = required(argv, '--package');
  const version = required(argv, '--version');
  const tracks = required(argv, '--tracks').split(/\s+/).filter(Boolean);
  const aabPath = check ? argValue(argv, '--aab') : required(argv, '--aab');
  const versionCode = versionCodeOf(version);

  const token = env.PLAY_ACCESS_TOKEN ?? '';
  if (token.trim() === '') {
    throw new PlayError('PLAY_ACCESS_TOKEN is empty or not set');
  }

  const result = await publish({
    fetch,
    token: token.trim(),
    packageName,
    aab: aabPath === null ? null : () => readFileSync(resolve(aabPath)),
    versionCode,
    name: version,
    tracks,
    check,
  });

  for (const line of reportLines(result, version)) {
    log(line);
  }
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `${outputLines(result).join('\n')}\n`);
  }
  return result;
}

// Run only as a script, so the spec can import the rules above.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    const token = process.env.PLAY_ACCESS_TOKEN?.trim();
    const message =
      error instanceof PlayError
        ? error.message
        : String(error?.message ?? error);
    console.error(`play-publish: ${scrub(message, token)}`);
    process.exit(1);
  });
}

import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/constants';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OptionalJwtAuthGuard } from './jwt-auth.guard';

/**
 * Every route that serves a request with no token is named, and says why that
 * is safe (velista plan 0213, section 4.3).
 *
 * `OptionalJwtAuthGuard` lets a request with no `Authorization` header through
 * with no user. A client that holds a session but cannot prove it now must not
 * be served there as a stranger, so each such route either asks the body for
 * `anonymous: true` or follows what another route of this list decided.
 *
 * A new route under the guard fails this spec until it is added to one of the
 * groups below, with its reason. A third group, since backend plan 0288, holds
 * a route that only reads. It reads the metadata Nest itself reads,
 * from every controller file of the gateway, rather than booting the app.
 */
const ASKS_FOR_ANONYMOUS = [
  'POST /v1/zones',
  'POST /v1/zones/join',
  'POST /v1/share-links/:secret/join',
  'POST /v1/auth/google/state',
  'POST /v1/auth/google/nonce',
];

const FOLLOWS_ANOTHER_ROUTE = [
  // Spends the code of the callback; the state mint decided who the caller is.
  'POST /v1/auth/google/exchange',
  // Spends the nonce inside the ID token; the nonce mint decided who it is.
  'POST /v1/auth/google/id-token',
  // Spends a recovery link; the client gates it on its own session (plan 0213,
  // section 3, "Not changed, on purpose").
  'POST /v1/auth/recovery-sign-in',
];

const READS_ONLY = [
  // The preview of an invite link (backend plan 0288, section 1). It writes
  // nothing, and a caller served with no session reads `viewer: null` and
  // still has to press join, which asks for `anonymous: true`.
  'GET /v1/invite-links/:token',
];

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return controllerFiles(path);
    }
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

const guardsOf = (target: object): unknown[] =>
  (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];

/** Every route under the optional guard, as `METHOD /v1/path`. */
function optionalRoutes(): string[] {
  const controllers = controllerFiles(join(__dirname, '..')).flatMap((file) =>
    Object.values(require(file) as Record<string, unknown>).filter(
      (value): value is { prototype: object } =>
        typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value)
    )
  );
  return controllers.flatMap((controller) => {
    const base = Reflect.getMetadata(PATH_METADATA, controller) ?? '';
    const version = Reflect.getMetadata(VERSION_METADATA, controller);
    const onClass = guardsOf(controller).includes(OptionalJwtAuthGuard);
    const proto = controller.prototype as Record<string, object>;
    return Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .filter((name) => Reflect.hasMetadata(PATH_METADATA, proto[name]))
      .filter(
        (name) =>
          onClass || guardsOf(proto[name]).includes(OptionalJwtAuthGuard)
      )
      .map((name) => {
        const handler = proto[name];
        const path = Reflect.getMetadata(PATH_METADATA, handler) ?? '';
        const method: RequestMethod = Reflect.getMetadata(
          METHOD_METADATA,
          handler
        );
        const prefix = version === undefined ? '' : `v${version}`;
        const route = `/${prefix}/${base}/${path}`
          .replace(/\/{2,}/g, '/')
          .replace(/\/+$/, '');
        return `${RequestMethod[method]} ${route}`;
      });
  });
}

describe('the routes that serve a request with no token', () => {
  const found = optionalRoutes();

  it('are exactly the committed nine, each in one group', () => {
    expect([...found].sort()).toEqual(
      [...ASKS_FOR_ANONYMOUS, ...FOLLOWS_ANOTHER_ROUTE, ...READS_ONLY].sort()
    );
  });
});

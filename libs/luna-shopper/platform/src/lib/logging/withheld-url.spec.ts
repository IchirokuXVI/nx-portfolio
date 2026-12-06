import type { ArgumentsHost } from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import { GlobalExceptionFilter } from '../errors/global-exception.filter';
import {
  isUrlWithheld,
  loggedUrl,
  serializeRequestWithheld,
  withholdUrlFromLogs,
} from './withheld-url';

/**
 * A route whose path is a secret prints the shown form of its address on every
 * log line (backend plan 0288: the token of an invite link is never logged).
 */
describe('a URL withheld from the logs', () => {
  const secret = '/v1/invite-links/s3cr3tT0k3n';

  it('is the request own URL when nothing marked it', () => {
    const req = { originalUrl: secret, url: '/x' };

    expect(isUrlWithheld(req)).toBe(false);
    expect(loggedUrl(req)).toBe(secret);
  });

  it('is the shown form once a route marked the request', () => {
    const req = { originalUrl: secret, url: secret };
    withholdUrlFromLogs(req, '/v1/invite-links/[Withheld]');

    expect(isUrlWithheld(req)).toBe(true);
    expect(loggedUrl(req)).toBe('/v1/invite-links/[Withheld]');
  });

  it('reaches the request lines through the pino serializer', () => {
    const raw = { originalUrl: secret, url: secret };
    withholdUrlFromLogs(raw, '/v1/invite-links/[Withheld]');
    // pino's standard serializer keeps the request it was made from as `raw`.
    const serialized = {
      method: 'GET',
      url: secret,
      params: { path: ['v1', 'invite-links', 's3cr3tT0k3n'] },
      raw,
    };

    const line = serializeRequestWithheld(serialized);
    expect(line.url).toBe('/v1/invite-links/[Withheld]');
    expect(JSON.stringify({ ...line, raw: undefined })).not.toContain(
      's3cr3tT0k3n'
    );
    expect(
      serializeRequestWithheld({ method: 'GET', url: '/v1/zones', raw: {} }).url
    ).toBe('/v1/zones');
  });

  it('keeps the token out of the line the error filter writes for a 500', () => {
    const logged: unknown[] = [];
    const logger = {
      setContext: () => undefined,
      error: (...args: unknown[]) => logged.push(...args),
      warn: (...args: unknown[]) => logged.push(...args),
    } as unknown as PinoLogger;
    const res = {
      status: () => ({ type: () => ({ send: () => undefined }) }),
    };
    const req = {
      method: 'GET',
      originalUrl: secret,
      url: secret,
      params: { token: 's3cr3tT0k3n' },
    };
    withholdUrlFromLogs(req, '/v1/invite-links/[Withheld]');
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter(logger).catch(new Error('boom'), host);

    const text = JSON.stringify(logged);
    expect(text).toContain('/v1/invite-links/[Withheld]');
    expect(text).not.toContain('s3cr3tT0k3n');
  });
});

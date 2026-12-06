import { Writable } from 'node:stream';
import pinoHttp from 'pino-http';
import { QueryFailedError } from 'typeorm';
import { createLoggerOptions } from './logger.options';
import { REDACTION_CENSOR } from './redaction';

/**
 * A query that fails carries its bound values on the error, and the exception
 * filter logs the error whole (backend plan 0288: the token of an invite link
 * is never logged).
 */
describe('the redaction of a failed query', () => {
  const token = 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc';
  const sql = 'SELECT l."id" FROM "zone_invite_links" l WHERE l."token" = $1';

  function logOf(err: unknown): string {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const options = createLoggerOptions({
      serviceName: 'luna-shopper-backend-core',
      level: 'info',
      pretty: false,
    }).pinoHttp as object;
    const { logger } = pinoHttp(options, stream);

    logger.error({ err }, 'Unhandled error while processing message');

    return lines.join('');
  }

  it('logs the error without the bound values', () => {
    const driverError = Object.assign(
      new Error('canceling statement due to statement timeout'),
      { code: '57014', severity: 'ERROR' }
    );
    const err = new QueryFailedError(sql, [token, null], driverError);
    expect(err.parameters).toEqual([token, null]);

    const line = logOf(err);

    expect(line).not.toContain(token);
    const logged = JSON.parse(line).err;
    expect(logged.parameters).toBe(REDACTION_CENSOR);
    expect(logged.query).toBe(sql);
    expect(logged.code).toBe('57014');
    expect(logged.message).toBe('canceling statement due to statement timeout');
  });
});

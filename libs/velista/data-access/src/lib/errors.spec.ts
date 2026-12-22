import { TimeoutError } from 'rxjs';
import {
  failureOf,
  GatewayError,
  NetworkError,
  toGatewayError,
} from './errors';

/** Plan 0228, section 1: one test per row of the table. */
describe('failureOf', () => {
  const answered = (
    status: number,
    code: GatewayError['code'] = 'internal'
  ): GatewayError => new GatewayError({ code, status, correlationId: 'c1' });

  it('can be tried again when nothing came back', () => {
    expect(failureOf(new NetworkError('c1', 'lines.write'))).toBe('retry');
    expect(failureOf(new TimeoutError())).toBe('retry');
  });

  it.each([408, 425, 429, 500, 502, 503, 504])(
    'can be tried again on a %d',
    (status) => {
      expect(failureOf(answered(status))).toBe('retry');
    }
  );

  it('is refused for the allowance of the assistant, although it is a 429', () => {
    expect(failureOf(answered(429, 'assistant_allowance_reached'))).toBe(
      'refused'
    );
  });

  it('is refused for a route this deployment has not configured', () => {
    expect(failureOf(answered(501, 'not_configured'))).toBe('refused');
  });

  it.each([400, 401, 403, 404, 409, 410, 422, 499])(
    'is refused on a %d',
    (status) => {
      expect(failureOf(answered(status))).toBe('refused');
    }
  );

  it.each([200, 302, 599])(
    'can be tried again on any other status: %d',
    (status) => {
      expect(failureOf(answered(status))).toBe('retry');
    }
  );

  it.each([new Error('boom'), 'nope', null, undefined, { status: 503 }])(
    'is refused for anything that is no answer and no lost request: %p',
    (error) => {
      expect(failureOf(error)).toBe('refused');
    }
  );

  it('reads the status of an unknown 422 and not the code guessed from it', () => {
    const error = toGatewayError({ code: 'something_new' }, 422, 'c1');

    expect(error.code).toBe('internal');
    expect(failureOf(error)).toBe('refused');
  });
});

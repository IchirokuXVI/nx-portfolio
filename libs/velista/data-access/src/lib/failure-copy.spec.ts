import { failureText, withRetryWords } from '@portfolio/velista/models';
import { GatewayError, NetworkError } from './errors';
import { failureCopy } from './failure-copy';

const GENERIC = { retry: 'list.error.failed', refused: 'list.error.refused' };

function answered(status: number, serverMessage?: string): GatewayError {
  return new GatewayError({
    code: status >= 500 ? 'internal' : 'conflict',
    status,
    correlationId: 'c1',
    serverMessage,
  });
}

/** Plan 0228, section 2. */
describe('failureCopy', () => {
  it('says the own words of the screen first, for either kind', () => {
    const own = { key: 'list.error.tooFast', args: { count: 3 } };

    expect(failureCopy(answered(429, 'Slow down.'), own, GENERIC)).toEqual({
      key: 'list.error.tooFast',
      args: { count: 3 },
      text: null,
      kind: 'retry',
    });
    expect(
      failureCopy(
        answered(409, 'The server said this.'),
        { key: 'list.error.unitDiffers' },
        GENERIC
      )
    ).toEqual({ key: 'list.error.unitDiffers', text: null, kind: 'refused' });
  });

  it('says "try again" for a failure that can pass later, and not the sentence of the server', () => {
    expect(failureCopy(answered(503, 'Unavailable.'), null, GENERIC)).toEqual({
      key: 'list.error.failed',
      text: null,
      kind: 'retry',
    });
  });

  it('says the sentence the server wrote for a refusal', () => {
    expect(
      failureCopy(answered(409, 'Ya está en la lista.'), null, GENERIC)
    ).toEqual({ key: null, text: 'Ya está en la lista.', kind: 'refused' });
  });

  it.each([undefined, '', '   '])(
    'says it was not accepted when the server wrote nothing: %p',
    (message) => {
      expect(failureCopy(answered(409, message), null, GENERIC)).toEqual({
        key: 'list.error.refused',
        text: null,
        kind: 'refused',
      });
    }
  );

  it('never reads a sentence of a server off a request that got no answer', () => {
    const lost = Object.assign(new NetworkError('c1', 'lines.write'), {
      serverMessage: 'Not from a server.',
    });

    expect(failureCopy(lost, null, GENERIC)).toEqual({
      key: 'list.error.failed',
      text: null,
      kind: 'retry',
    });
  });

  it('says a bug was not accepted, with no sentence of its own', () => {
    expect(failureCopy(new Error('boom'), null, GENERIC)).toEqual({
      key: 'list.error.refused',
      text: null,
      kind: 'refused',
    });
  });
});

describe('withRetryWords', () => {
  it('puts the words of the surface on a retry, and leaves a refusal alone', () => {
    const lost = failureCopy(answered(503), null, GENERIC);
    const refused = failureCopy(answered(409, 'No.'), null, GENERIC);

    expect(
      withRetryWords(lost, 'catalog.add.failed', { name: 'Milk' })
    ).toEqual({
      key: 'catalog.add.failed',
      args: { name: 'Milk' },
      text: null,
      kind: 'retry',
    });
    expect(withRetryWords(refused, 'catalog.add.failed')).toBe(refused);
  });
});

describe('failureText', () => {
  it('translates a key with its arguments, and hands on a sentence as it is', () => {
    const translate = (key: string, args?: Record<string, unknown>) =>
      `${key}:${JSON.stringify(args ?? null)}`;

    expect(
      failureText(
        { key: 'a.b', args: { max: 5 }, text: null, kind: 'refused' },
        translate
      )
    ).toBe('a.b:{"max":5}');
    expect(
      failureText({ key: null, text: 'Dicho.', kind: 'refused' }, translate)
    ).toBe('Dicho.');
  });
});

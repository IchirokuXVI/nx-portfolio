import { GatewayError, NetworkError } from '@portfolio/velista/data-access';
import { accountFailure } from './account-error-copy';

// Velista `0133`, target 8: the refusal of a support session, where the page puts its
// other refusals.
describe('accountFailure in a support session', () => {
  it('says the act cannot be done in a support session, and ends nothing', () => {
    const refused = new GatewayError({
      code: 'impersonation_not_allowed',
      status: 403,
      correlationId: 'c1',
    });

    expect(accountFailure(refused, 'account.delete')).toEqual({
      copy: {
        key: 'support.refused',
        args: { wait: '' },
        text: null,
        kind: 'refused',
      },
      endSession: false,
    });
  });
});

// Plan 0228: a failure this table has no words for.
describe('accountFailure with no words of its own', () => {
  const answer = (status: number, serverMessage?: string) =>
    new GatewayError({
      code: status === 503 ? 'internal' : 'conflict',
      status,
      correlationId: 'c9',
      serverMessage,
    });

  it('says to try again when the answer can change, never in the words of the server', () => {
    for (const error of [
      answer(503, 'Something went wrong.'),
      new NetworkError('c9', 'account.rename'),
    ]) {
      expect(accountFailure(error, 'account.rename').copy).toMatchObject({
        key: 'account.error.failed',
        text: null,
        kind: 'retry',
      });
    }
  });

  it('says why a refusal was refused, in the words of the server or the generic ones', () => {
    for (const [error, key, text] of [
      [answer(409, 'The group is full.'), null, 'The group is full.'],
      [answer(409), 'account.error.refused', null],
      [new Error('a bug'), 'account.error.refused', null],
    ] as const) {
      expect(accountFailure(error, 'account.rename').copy).toMatchObject({
        key,
        text,
        kind: 'refused',
      });
    }
  });
});

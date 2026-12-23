import { GatewayError, NetworkError } from '../errors';
import { profileErrorKey } from './profile-error-copy';

/** Plan 0228: what a control of the profile says about a save that did not land. */
describe('profileErrorKey', () => {
  const refused = (serverMessage?: string) =>
    new GatewayError({
      code: 'conflict',
      status: 409,
      correlationId: 'c1',
      serverMessage,
    });

  it('says to try again when the save can pass later', () => {
    const lost = new NetworkError('c1', 'profiles.save');

    expect(profileErrorKey(lost)).toEqual({
      key: 'profiles.error.save',
      text: null,
      kind: 'retry',
    });
    expect(profileErrorKey(lost, 'profiles.error.delete').key).toBe(
      'profiles.error.delete'
    );
  });

  it('says why when it was refused', () => {
    expect(profileErrorKey(refused('Ese código no existe.'))).toEqual({
      key: null,
      text: 'Ese código no existe.',
      kind: 'refused',
    });
    expect(profileErrorKey(refused())).toEqual({
      key: 'account.error.refused',
      text: null,
      kind: 'refused',
    });
  });
});

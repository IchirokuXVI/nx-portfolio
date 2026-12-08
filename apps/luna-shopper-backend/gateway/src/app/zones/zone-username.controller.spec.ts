import {
  AUTH_PATTERNS,
  UserKind,
  ZONE_PATTERNS,
} from '@portfolio/luna-shopper/contracts';
import type { CurrentUser } from '../auth/jwt.strategy';
import { ZoneController } from './zone.controller';

/**
 * Defaulting the per zone username on create and join (plan 0018, section 9).
 * Core always receives a concrete string; the optionality lives only in the DTO,
 * and the gateway is where the default is resolved.
 */
function build() {
  const send = jest.fn(async (subject: string) => {
    if (subject === AUTH_PATTERNS.createTemporaryUser) {
      return {
        userId: 'guest',
        kind: UserKind.TEMPORARY,
        username: 'Quiet Lantern',
        accessToken: 'a',
        refreshToken: 'r',
      };
    }
    if (subject === AUTH_PATTERNS.getProfile) {
      return {
        userId: 'u1',
        kind: UserKind.REGISTERED,
        username: 'Swift Sail',
        email: null,
        emailVerified: false,
        displayName: null,
      };
    }
    return { id: 'z1' };
  });
  return { controller: new ZoneController({ send } as never), send };
}

const authenticated: CurrentUser = { userId: 'u1' } as CurrentUser;

const sentTo = (send: jest.Mock, subject: string) =>
  send.mock.calls.find((c) => c[0] === subject)?.[1];

const calledWith = (send: jest.Mock, subject: string) =>
  send.mock.calls.some((c) => c[0] === subject);

describe('ZoneController username defaulting', () => {
  it('an authenticated caller who omits it joins under their global name', async () => {
    const { controller, send } = build();

    await controller.join(authenticated, {
      inviteToken: 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc',
    });

    expect(sentTo(send, ZONE_PATTERNS.join).username).toBe('Swift Sail');
  });

  it('an authenticated caller who supplies one gets that one, with no profile hop', async () => {
    const { controller, send } = build();

    await controller.create(authenticated, { name: 'Home', username: 'Mamá' });

    expect(sentTo(send, ZONE_PATTERNS.create).username).toBe('Mamá');
    // A per zone choice does not write the global name.
    expect(calledWith(send, AUTH_PATTERNS.setUsername)).toBe(false);
  });

  it('and is still confirmed to exist, though its name goes unused', async () => {
    // The profile hop used to be skipped here, on the reading that it was about
    // the name and there was no longer a name to fetch. It is also the only
    // moment this route checks that the account behind the token exists at all,
    // and without it a token naming a deleted user creates a zone owned by
    // nobody: unreachable, undeletable, and answered 201.
    const { controller, send } = build();

    await controller.join(authenticated, {
      inviteToken: 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc',
      username: 'Mamá',
    });

    expect(calledWith(send, AUTH_PATTERNS.getProfile)).toBe(true);
    expect(sentTo(send, ZONE_PATTERNS.join).username).toBe('Mamá');
  });

  it('an anonymous caller joins under the name minted with their guest identity', async () => {
    const { controller, send } = build();

    const result = await controller.create(undefined, {
      name: 'Home',
      anonymous: true,
    });

    expect(sentTo(send, ZONE_PATTERNS.create).username).toBe('Quiet Lantern');
    expect(result.tokens?.username).toBe('Quiet Lantern');
    // The name came back on the mint; reading it back would be the wrong shape.
    expect(calledWith(send, AUTH_PATTERNS.getProfile)).toBe(false);
  });

  it('an anonymous caller who supplies one still gets a token pair', async () => {
    const { controller, send } = build();

    const result = await controller.join(undefined, {
      inviteToken: 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc',
      anonymous: true,
      username: 'Mamá',
    });

    expect(sentTo(send, ZONE_PATTERNS.join).username).toBe('Mamá');
    expect(result.tokens?.userId).toBe('guest');
  });
});

describe('ZoneController Terms version (plan 0231, section 4.2)', () => {
  const VERSION = '2026-10-28';

  it('an anonymous caller has the version forwarded to the guest it is given', async () => {
    const { controller, send } = build();

    await controller.create(undefined, {
      name: 'Home',
      anonymous: true,
      acceptedTermsVersion: VERSION,
    });

    expect(sentTo(send, AUTH_PATTERNS.createTemporaryUser)).toEqual({
      acceptedTermsVersion: VERSION,
    });
    expect(sentTo(send, ZONE_PATTERNS.create)).not.toHaveProperty(
      'acceptedTermsVersion'
    );
  });

  it('a token holder has the version of the body sent nowhere', async () => {
    const { controller, send } = build();

    await controller.join(authenticated, {
      inviteToken: 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc',
      acceptedTermsVersion: VERSION,
    });

    expect(calledWith(send, AUTH_PATTERNS.createTemporaryUser)).toBe(false);
    for (const [, payload] of (send as jest.Mock).mock.calls) {
      expect(payload).not.toHaveProperty('acceptedTermsVersion');
    }
  });
});

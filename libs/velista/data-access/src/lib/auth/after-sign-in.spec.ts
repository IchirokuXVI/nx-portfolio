import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { UserKind } from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { AccountMemory } from '../account/account-memory';
import { ACCOUNT_SERVICE } from '../account/account-service';
import { ProfileStore } from '../account/profile-store';
import { ApiUrl } from '../api-url';
import { GatewayError } from '../errors';
import { Mutations } from '../mutations';
import { REALTIME_CLIENT } from '../realtime/realtime-client';
import { RealtimeMemory } from '../realtime/realtime-memory';
import { AFTER_SIGN_IN_PROFILE_CAP_MS, AfterSignIn } from './after-sign-in';
import { SessionStore } from './session-store';
import { TokenStore } from './token-store';

/**
 * The step every sign in takes before it leaves its page: the profile is held, or the
 * cap passed, or the read failed, and in every case the promise resolves.
 *
 * The real `ProfileStore` and `SessionStore`, over the memory account service.
 */
function setUp(kind: UserKind | null) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting(),
      provideHttpClient(),
      ApiUrl,
      Mutations,
      TokenStore,
      ProfileStore,
      SessionStore,
      AccountMemory,
      AfterSignIn,
      { provide: ACCOUNT_SERVICE, useExisting: AccountMemory },
      { provide: REALTIME_CLIENT, useExisting: RealtimeMemory },
    ],
  });

  if (kind !== null) {
    TestBed.inject(TokenStore).set({
      userId: 'u-new',
      kind,
      username: 'Brave Anchor',
      accessToken: 'access',
      refreshToken: 'refresh',
    });
  }

  return {
    step: TestBed.inject(AfterSignIn),
    profile: TestBed.inject(ProfileStore),
    account: TestBed.inject(AccountMemory),
  };
}

/** Whether the promise has resolved by now, without waiting for it. */
function track(promise: Promise<void>): () => boolean {
  let done = false;
  void promise.then(() => (done = true));
  return () => done;
}

describe('AfterSignIn', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('resolves once the profile is held, with the setup owed known', async () => {
    const { step, profile } = setUp('REGISTERED');
    expect(profile.setupPending()).toBeNull();

    await step.settle();

    expect(profile.state()).toBe('loaded');
    expect(profile.setupPending()).toBe(true);
  });

  it('resolves at the cap when the profile does not answer, and the read goes on', async () => {
    const { step, profile, account } = setUp('REGISTERED');
    let answer: () => void = () => undefined;
    const real = account.getProfile.bind(account);
    jest.spyOn(account, 'getProfile').mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => void real().then(resolve);
        })
    );

    const done = track(step.settle());

    await jest.advanceTimersByTimeAsync(AFTER_SIGN_IN_PROFILE_CAP_MS - 1);
    expect(done()).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
    expect(profile.setupPending()).toBeNull();

    // Not cancelled: the answer still lands, and the guard's watch decides from it.
    answer();
    await jest.advanceTimersByTimeAsync(0);
    expect(profile.setupPending()).toBe(true);
  });

  it('resolves on a failed read, and leaves the answer unknown', async () => {
    const { step, profile, account } = setUp('REGISTERED');
    jest
      .spyOn(account, 'getProfile')
      .mockRejectedValue(
        new GatewayError({ code: 'internal', status: 500, correlationId: 'c1' })
      );

    await step.settle();

    expect(profile.state()).toBe('failed');
    expect(profile.setupPending()).toBeNull();
  });

  it('does nothing for a guest, whom the setup never asks', async () => {
    const { step, account } = setUp('TEMPORARY');
    const read = jest.spyOn(account, 'getProfile');

    await step.settle();

    expect(read).not.toHaveBeenCalled();
  });

  it('does nothing for somebody who is not signed in', async () => {
    const { step, account } = setUp(null);
    const read = jest.spyOn(account, 'getProfile');

    await step.settle();

    expect(read).not.toHaveBeenCalled();
  });

  it('leaves no timer behind once the profile answered', async () => {
    const { step } = setUp('REGISTERED');
    // The token store keeps its own timers. Only the cap is this step's.
    const before = jest.getTimerCount();

    await step.settle();

    expect(jest.getTimerCount()).toBe(before);
  });
});

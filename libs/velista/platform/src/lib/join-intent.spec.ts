import { TestBed } from '@angular/core/testing';
import { BrowserFacade } from './browser-facade';
import { JOIN_INTENT_LIFETIME_MS, JoinIntent } from './join-intent';
import { StorageKeys } from './storage-keys';

function intent(session = new Map<string, string>()): {
  intent: JoinIntent;
  session: Map<string, string>;
} {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      {
        provide: BrowserFacade,
        useValue: {
          readSessionStorage: (key: string) => session.get(key) ?? null,
          writeSessionStorage: (key: string, value: string) =>
            void session.set(key, value),
          removeSessionStorage: (key: string) => void session.delete(key),
        },
      },
    ],
  });
  return { intent: TestBed.inject(JoinIntent), session };
}

describe('JoinIntent', () => {
  afterEach(() => jest.useRealTimers());

  it('keeps the token and the time in this tab only', () => {
    jest.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
    const { intent: join, session } = intent();

    join.record('tok');

    expect(JSON.parse(session.get(StorageKeys.joinIntent) ?? '')).toEqual({
      token: 'tok',
      at: Date.parse('2026-12-06T10:00:00Z'),
    });
  });

  it('joins for the same token within 30 minutes, once', () => {
    jest.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
    const { intent: join, session } = intent();
    join.record('tok');
    jest.setSystemTime(Date.now() + JOIN_INTENT_LIFETIME_MS - 1000);

    expect(join.consume('tok')).toBe(true);
    expect(session.has(StorageKeys.joinIntent)).toBe(false);
    expect(join.consume('tok')).toBe(false);
  });

  it('does not join for an old record, and still clears it', () => {
    jest.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
    const { intent: join, session } = intent();
    join.record('tok');
    jest.setSystemTime(Date.now() + JOIN_INTENT_LIFETIME_MS);

    expect(join.consume('tok')).toBe(false);
    expect(session.has(StorageKeys.joinIntent)).toBe(false);
  });

  it('does not join for another token, and still clears it', () => {
    const { intent: join, session } = intent();
    join.record('tok');

    expect(join.consume('other')).toBe(false);
    expect(session.has(StorageKeys.joinIntent)).toBe(false);
  });

  it('peeks without spending, and only while fresh', () => {
    jest.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
    const { intent: join } = intent();
    join.record('tok');

    expect(join.peek()).toBe('tok');
    expect(join.peek()).toBe('tok');

    jest.setSystemTime(Date.now() + JOIN_INTENT_LIFETIME_MS);
    expect(join.peek()).toBeNull();
  });

  it.each([
    ['garbage', 'not json'],
    ['no token', JSON.stringify({ at: 1 })],
    ['a time that is not a number', JSON.stringify({ token: 't', at: 'now' })],
    ['a time in the future', JSON.stringify({ token: 't', at: 9e15 })],
  ])('reads %s as no record', (_name, raw) => {
    const { intent: join } = intent(new Map([[StorageKeys.joinIntent, raw]]));

    expect(join.peek()).toBeNull();
    expect(join.consume('t')).toBe(false);
  });
});

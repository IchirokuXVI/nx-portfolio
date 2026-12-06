import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppResumed } from './app-resumed';
import { COVER_AFTER_MS, ConnectionState } from './connection-state';
import { provideFakeBrowserFacade } from './testing/velista-testing';

describe('ConnectionState', () => {
  let state: ConnectionState;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('against the real browser facade', () => {
    beforeEach(() => {
      TestBed.configureTestingModule({});
      state = TestBed.inject(ConnectionState);
      TestBed.tick();
    });

    it('starts online', () => {
      expect(state.impaired()).toBe(false);
      expect(state.offline()).toBe(false);
      expect(state.recoveries()).toBe(0);
    });

    it('is impaired at once when the browser fires the offline event, and covers after the clock', () => {
      window.dispatchEvent(new Event('offline'));
      TestBed.tick();

      expect(state.impaired()).toBe(true);
      expect(state.offline()).toBe(false);

      jest.advanceTimersByTime(COVER_AFTER_MS);
      expect(state.offline()).toBe(true);

      window.dispatchEvent(new Event('online'));
      expect(state.offline()).toBe(false);
      TestBed.tick();
    });

    it('is impaired on a request failure even while the browser claims to be online', () => {
      // The captive portal case: `navigator.onLine` reports the interface, not
      // reachability, and this is the ordinary situation in a supermarket.
      state.reportNetworkFailure();

      expect(state.impaired()).toBe(true);
    });

    it('stays impaired while the browser is offline, even after a reachable report', () => {
      window.dispatchEvent(new Event('offline'));
      state.reportReachable();

      expect(state.impaired()).toBe(true);

      window.dispatchEvent(new Event('online'));
      TestBed.tick();
    });
  });

  describe('the cover clock and the recovery edge', () => {
    let onLine: WritableSignal<boolean>;
    let resumes: WritableSignal<number>;

    beforeEach(() => {
      onLine = signal(true);
      resumes = signal(0);

      TestBed.configureTestingModule({
        providers: [
          provideFakeBrowserFacade(undefined, { onLine }),
          { provide: AppResumed, useValue: { resumes } },
        ],
      });
      state = TestBed.inject(ConnectionState);
      TestBed.tick();
    });

    it('reads one failure as impaired and not offline', () => {
      // Plan 0214, D2: one failed request on a phone that has just woken is a
      // suspicion, and a cover over a page that works again a second later blocks it.
      state.reportNetworkFailure();

      expect(state.impaired()).toBe(true);
      expect(state.offline()).toBe(false);
    });

    it('covers after five seconds without a break, and not a moment before', () => {
      state.reportNetworkFailure();

      jest.advanceTimersByTime(COVER_AFTER_MS - 1);
      expect(state.offline()).toBe(false);

      jest.advanceTimersByTime(1);
      expect(state.offline()).toBe(true);
    });

    it('drops the cover the moment a request reaches the server again', () => {
      state.reportNetworkFailure();
      jest.advanceTimersByTime(COVER_AFTER_MS);

      state.reportReachable();

      expect(state.offline()).toBe(false);
      expect(state.impaired()).toBe(false);
    });

    it('drops the cover the moment the browser says it is online again', () => {
      onLine.set(false);
      TestBed.tick();
      jest.advanceTimersByTime(COVER_AFTER_MS);
      expect(state.offline()).toBe(true);

      onLine.set(true);

      expect(state.offline()).toBe(false);
    });

    it('does not cover when the failure clears inside the five seconds', () => {
      state.reportNetworkFailure();
      jest.advanceTimersByTime(COVER_AFTER_MS - 1_000);
      state.reportReachable();

      jest.advanceTimersByTime(COVER_AFTER_MS);

      expect(state.offline()).toBe(false);
    });

    it('starts the clock again after a break', () => {
      state.reportNetworkFailure();
      jest.advanceTimersByTime(COVER_AFTER_MS - 1_000);
      state.reportReachable();
      state.reportNetworkFailure();

      jest.advanceTimersByTime(COVER_AFTER_MS - 1);
      expect(state.offline()).toBe(false);

      jest.advanceTimersByTime(1);
      expect(state.offline()).toBe(true);
    });

    it('restarts the clock on a resume while impaired', () => {
      // A timer does not run while the page is frozen, so one started before the
      // freeze must not cover the page the moment it wakes.
      state.reportNetworkFailure();
      jest.advanceTimersByTime(COVER_AFTER_MS - 1_000);

      resumes.set(1);
      TestBed.tick();

      jest.advanceTimersByTime(COVER_AFTER_MS - 1);
      expect(state.offline()).toBe(false);

      jest.advanceTimersByTime(1);
      expect(state.offline()).toBe(true);
    });

    it('raises recoveries when the failing flag clears', () => {
      state.reportNetworkFailure();

      state.reportReachable();
      TestBed.tick();

      expect(state.recoveries()).toBe(1);
    });

    it('raises recoveries when the cover drops on the browser coming online', () => {
      onLine.set(false);
      TestBed.tick();
      jest.advanceTimersByTime(COVER_AFTER_MS);

      onLine.set(true);
      TestBed.tick();

      expect(state.recoveries()).toBe(1);
    });

    it('raises recoveries once, not twice, when one answer clears the flag and drops the cover', () => {
      state.reportNetworkFailure();
      jest.advanceTimersByTime(COVER_AFTER_MS);
      expect(state.offline()).toBe(true);

      state.reportReachable();
      TestBed.tick();

      expect(state.recoveries()).toBe(1);
    });

    it('does not raise recoveries for a browser flip during which nothing failed and nothing covered', () => {
      onLine.set(false);
      TestBed.tick();
      jest.advanceTimersByTime(COVER_AFTER_MS - 1_000);

      onLine.set(true);
      TestBed.tick();

      expect(state.recoveries()).toBe(0);
    });

    it('does not raise recoveries for a success while nothing was failing', () => {
      state.reportReachable();
      state.reportReachable();
      TestBed.tick();

      expect(state.recoveries()).toBe(0);
    });
  });

  describe('under a server render', () => {
    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [
          provideFakeBrowserFacade(undefined, { isBrowser: false }),
          { provide: AppResumed, useValue: { resumes: signal(0) } },
        ],
      });
      state = TestBed.inject(ConnectionState);
      TestBed.tick();
    });

    it('never covers, because it starts no timer', () => {
      state.reportNetworkFailure();
      TestBed.tick();

      jest.advanceTimersByTime(COVER_AFTER_MS * 2);
      expect(state.offline()).toBe(false);
    });
  });
});

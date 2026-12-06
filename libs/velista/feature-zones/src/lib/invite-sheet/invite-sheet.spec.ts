import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  provideEnvironmentInitializer,
  signal,
} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  NavigationEnd,
  provideRouter,
  Router,
  RouterOutlet,
  type Event as RouterEvent,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  RokuLocaleStore,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  fakeZoneStore,
  INVITE_LINK_SERVICE,
  InviteLinkMemory,
  provideFakeZoneStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  type FakeZoneStore,
} from '@portfolio/velista/data-access';
import {
  APP_STANDALONE_ORIGIN,
  type MyZone,
  type ZoneRole,
} from '@portfolio/velista/models';
import {
  APP_RUNTIME,
  AppHistory,
  BackStack,
  provideFakeBrowserFacade,
  provideVelistaTesting,
  SHARE_TARGET,
  SheetNavigation,
  type ShareOutcome,
  type ShareTargetData,
} from '@portfolio/velista/platform';
import { drawQr, loadQrEncoder } from '@portfolio/velista/ui';
import qrcode from 'qrcode-generator';
import { of, Subject } from 'rxjs';
import { INVITE_PANE, InviteSheet, type InvitePane } from './invite-sheet';

/**
 * The invite sheet (velista `0215`, section 1). The link and its rules come from the
 * memory fake, which keeps backend `0287`'s rules, so what is asserted here is what
 * the sheet does with real answers.
 */
const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';

function zone(role: ZoneRole = 'OWNER'): MyZone {
  return {
    id: ZONE_ID,
    name: 'Casa',
    joinCode: 'HK7M2QPD',
    status: 'ACTIVE',
    ownerUserId: 'u1',
    myRole: role,
    myStatus: 'APPROVED',
    counts: {
      memberCount: 3,
      listCount: 2,
      pendingRequestCount: 0,
      firstPendingRequesterName: null,
    },
    lists: [],
  };
}

interface Options {
  readonly pane?: InvitePane;
  readonly origin?: string;
  readonly basePath?: string;
  readonly runtime?: 'web' | 'native';
  readonly standaloneOrigin?: string;
  readonly canShare?: boolean;
  readonly shareOutcome?: ShareOutcome;
  readonly memory?: InviteLinkMemory;
}

interface Harness {
  readonly fixture: ComponentFixture<InviteSheet>;
  readonly host: HTMLElement;
  readonly memory: InviteLinkMemory;
  readonly calls: string[];
  readonly shared: ShareTargetData[];
  readonly copied: string[];
  readonly zones: FakeZoneStore;
  readonly realtime: RealtimeMemory;
  readonly router: { navigateByUrl: jest.Mock };
  readonly sheets: { dismiss: jest.Mock; leaveTo: jest.Mock };
  /** Move to another pane, as the router would after `navigateByUrl`. */
  readonly goTo: (pane: InvitePane) => Promise<void>;
  readonly settle: () => Promise<void>;
}

async function render(options: Options = {}): Promise<Harness> {
  TestBed.resetTestingModule();

  const memory = options.memory ?? new InviteLinkMemory();
  const calls: string[] = [];
  const counted = new Proxy(memory, {
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (typeof value === 'function' && typeof name === 'string') {
        return (...args: unknown[]) => {
          calls.push(name);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return value;
    },
  });
  const shared: ShareTargetData[] = [];
  const copied: string[] = [];
  const zones = fakeZoneStore({ zones: [zone()] });
  const realtime = new RealtimeMemory();
  const events = new Subject<RouterEvent>();
  const router = {
    events: events.asObservable(),
    navigateByUrl: jest.fn().mockResolvedValue(true),
    getCurrentNavigation: () => null,
  };
  const sheets = {
    dismiss: jest.fn().mockResolvedValue(undefined),
    leaveTo: jest.fn().mockResolvedValue(undefined),
  };
  const map = convertToParamMap({ zoneId: ZONE_ID });
  const snapshot = {
    paramMap: map,
    parent: null,
    data: {},
    firstChild: { data: { invitePane: options.pane ?? 'link' } },
  };

  await TestBed.configureTestingModule({
    imports: [InviteSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: options.basePath ?? '/velista' }),
      provideFakeBrowserFacade(undefined, {
        location: { origin: options.origin ?? 'https://ichirokuxvi.com' },
        window: {
          navigator: {
            clipboard: {
              writeText: (text: string) => {
                copied.push(text);
                return Promise.resolve();
              },
            },
          },
        },
      } as never),
      provideFakeZoneStore(zones),
      { provide: INVITE_LINK_SERVICE, useValue: counted },
      { provide: REALTIME_CLIENT, useValue: realtime },
      {
        provide: SHARE_TARGET,
        useValue: {
          canShare: () => options.canShare ?? true,
          share: (data: ShareTargetData) => {
            shared.push(data);
            return Promise.resolve(options.shareOutcome ?? 'shared');
          },
        },
      },
      { provide: Router, useValue: router },
      { provide: SheetNavigation, useValue: sheets },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      {
        provide: ActivatedRoute,
        useValue: { paramMap: of(map), snapshot, parent: null },
      },
      {
        provide: APP_STANDALONE_ORIGIN,
        useValue: options.standaloneOrigin ?? '',
      },
      { provide: APP_RUNTIME, useValue: options.runtime ?? 'web' },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(InviteSheet);
  const host = fixture.nativeElement as HTMLElement;

  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
    fixture.detectChanges();
  };

  const goTo = async (pane: InvitePane) => {
    snapshot.firstChild = { data: { invitePane: pane } };
    events.next(new NavigationEnd(1, '/', '/'));
    await settle();
  };

  await settle();

  return {
    fixture,
    host,
    memory,
    calls,
    shared,
    copied,
    zones,
    realtime,
    router,
    sheets,
    goTo,
    settle,
  };
}

const sharedUrl = (harness: Harness) => harness.shared.at(-1)?.url ?? '';
const shownUrl = (host: HTMLElement) =>
  host.querySelector('[data-testid="invite-url"]')?.textContent?.trim() ?? '';

function press(host: HTMLElement, selector: string): void {
  const button = host.querySelector<HTMLButtonElement>(selector);
  if (button === null) {
    throw new Error(`nothing matches ${selector}`);
  }
  button.click();
}

function choose(host: HTMLElement, id: string, value: string): void {
  const select = host.querySelector<HTMLSelectElement>(`#${id}`);
  if (select === null) {
    throw new Error(`no select #${id}`);
  }
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

describe('InviteSheet', () => {
  it('asks for the current link once, and draws it with the options closed (spec 1)', async () => {
    const harness = await render();
    const { host, calls } = harness;

    expect(calls).toEqual(['current']);
    expect(host.querySelector('h2')?.textContent).toContain(
      'invite.link.title'
    );
    expect(shownUrl(host)).toMatch(/^ichirokuxvi\.com\/velista\/join\/memory/);
    expect(
      host.querySelector('.options-toggle')?.getAttribute('aria-expanded')
    ).toBe('false');
    expect(host.querySelector('lib-invite-options')).toBeNull();
    expect(host.querySelector('.differs')).toBeNull();
  });

  describe('the address it shares', () => {
    it('carries the mount and the token, and no locale', async () => {
      const harness = await render();

      press(harness.host, '.primary');
      await harness.settle();

      const link = await harness.memory.current(ZONE_ID);
      expect(sharedUrl(harness)).toBe(
        `https://ichirokuxvi.com/velista/join/${link.token}`
      );
    });

    it('drops the mount in the standalone build', async () => {
      const harness = await render({
        basePath: '',
        origin: 'https://velista.app',
      });

      press(harness.host, '.primary');

      expect(sharedUrl(harness)).toMatch(/^https:\/\/velista\.app\/join\//);
    });

    it('names the app’s own origin, with no mount, inside a native shell', async () => {
      const harness = await render({
        runtime: 'native',
        standaloneOrigin: 'https://velista.app',
        origin: 'https://localhost',
      });

      press(harness.host, '.primary');

      expect(sharedUrl(harness)).toMatch(/^https:\/\/velista\.app\/join\//);
    });

    it('copies the same address where there is no share sheet, or it refuses', async () => {
      const none = await render({ canShare: false });
      press(none.host, '.primary');
      await none.settle();
      expect(none.copied).toHaveLength(1);
      expect(none.copied[0]).toMatch(
        /^https:\/\/ichirokuxvi\.com\/velista\/join\//
      );

      const refused = await render({ shareOutcome: 'unavailable' });
      press(refused.host, '.primary');
      await refused.settle();
      expect(refused.copied).toEqual([sharedUrl(refused)]);

      const closed = await render({ shareOutcome: 'dismissed' });
      press(closed.host, '.primary');
      await closed.settle();
      expect(closed.copied).toEqual([]);
    });
  });

  describe('the options (spec 2)', () => {
    it('sends one change per choice, keeps the address, and follows with the sentence and the line', async () => {
      const harness = await render();
      const { host, calls } = harness;
      const before = shownUrl(host);
      press(host, '.options-toggle');
      await harness.settle();
      calls.length = 0;

      choose(host, 'invite-ttl', '1800');
      await harness.settle();
      choose(host, 'invite-limit', '5');
      await harness.settle();
      const box = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await harness.settle();

      expect(calls).toEqual(['update', 'update', 'update']);
      expect(shownUrl(host)).toBe(before);
      expect(host.querySelector('.body')?.textContent).toContain(
        'invite.link.bodyApproval'
      );
      // 30 minutes and 5 people: "Works until 19:10 today, for 5 people."
      expect(host.querySelector('.until')?.textContent).toMatch(
        /invite\.until\.(today|day)For/
      );
    });

    it('puts the old value back and says so when a choice is refused', async () => {
      const harness = await render();
      const { host, memory } = harness;
      const link = await memory.current(ZONE_ID);
      memory.addPerson(link.id, {
        username: 'Pablo',
        outcome: 'JOINED',
        joinedAt: new Date(),
      });
      press(host, '.options-toggle');
      await harness.settle();

      choose(host, 'invite-limit', '1');
      await harness.settle();

      expect(
        host.querySelector<HTMLSelectElement>('#invite-limit')?.value
      ).toBe('none');
      expect(
        host.querySelector('lib-invite-options .error')?.textContent
      ).toContain('invite.options.limitBelowUses');
    });
  });

  it('names what differs under the closed options, and nothing while open (spec 3)', async () => {
    const memory = new InviteLinkMemory();
    await memory.create(ZONE_ID, { ttlSeconds: 1800, maxUses: 5 });
    const harness = await render({ memory });
    const { host } = harness;

    const differs = Array.from(host.querySelectorAll('.differs > span'))
      .map((part) => part.textContent?.trim())
      .filter((part) => part !== ',');
    expect(differs).toEqual(['invite.ttl.minutes', 'invite.limit.people']);

    press(host, '.options-toggle');
    await harness.settle();
    expect(host.querySelector('.differs')).toBeNull();
  });

  it('shows another address after "Make a new link" (spec 4)', async () => {
    const harness = await render();
    const { host } = harness;
    const before = shownUrl(host);
    press(host, '.options-toggle');
    await harness.settle();

    press(host, '.new-link-action');
    await harness.settle();

    expect(shownUrl(host)).not.toBe(before);
    expect(shownUrl(host)).toMatch(/\/join\//);
  });

  it('draws a code of exactly the address "Send the link" shares (spec 5)', async () => {
    const harness = await render({ pane: 'qr' });
    const { host } = harness;
    await loadQrEncoder();
    await harness.settle();

    // The address the link pane would share, from the same sheet.
    await harness.goTo('link');
    press(host, '.primary');
    const address = sharedUrl(harness);
    await harness.goTo('qr');
    await harness.settle();

    const path = host.querySelector('lib-qr-code path')?.getAttribute('d');
    expect(address).toMatch(/\/velista\/join\//);
    expect(path).toBe(drawQr(qrcode, address).path);
    expect(host.querySelector('h2')?.textContent).toContain('invite.qr.title');
  });

  it('gets a new link after the one on screen is revoked from the history, then back (spec 8)', async () => {
    const harness = await render();
    const { host } = harness;
    const before = shownUrl(host);

    await harness.goTo('history');
    press(host, 'lib-invite-history .row-button');
    await harness.settle();
    press(host, 'lib-invite-history .revoke');
    await harness.settle();

    expect(host.querySelector('#invite-revoke-title')?.textContent).toContain(
      'invite.revoke.title'
    );
    press(host, 'lib-confirm-sheet .primary');
    await harness.settle();
    expect(host.querySelector('lib-invite-history .empty')).not.toBeNull();

    await harness.goTo('link');

    expect(shownUrl(host)).toMatch(/\/join\//);
    expect(shownUrl(host)).not.toBe(before);
  });

  it('draws a new link when back left the history while the revoke of the one on screen was out', async () => {
    const memory = new InviteLinkMemory();
    const revoke = memory.revoke.bind(memory);
    let answer: () => void = () => undefined;
    jest.spyOn(memory, 'revoke').mockImplementation(
      (zoneId, linkId) =>
        new Promise((resolve, reject) => {
          answer = () => void revoke(zoneId, linkId).then(resolve, reject);
        })
    );
    const harness = await render({ memory });
    const { host } = harness;
    const before = shownUrl(host);

    await harness.goTo('history');
    press(host, 'lib-invite-history .row-button');
    await harness.settle();
    press(host, 'lib-invite-history .revoke');
    await harness.settle();
    press(host, 'lib-confirm-sheet .primary');
    await harness.settle();

    // The browser's back button, before the revoke has answered.
    await harness.goTo('link');
    answer();
    await harness.settle();

    expect(host.textContent).not.toContain('invite.link.loading');
    expect(shownUrl(host)).toMatch(/\/join\//);
    expect(shownUrl(host)).not.toBe(before);
  });

  it('comes back from "Keep it" on the row that was pressed, with the ended links as they were (frame 12)', async () => {
    const harness = await render();
    const { host } = harness;
    const expanded = (selector: string) =>
      host.querySelector(selector)?.getAttribute('aria-expanded');

    await harness.goTo('history');
    press(host, 'lib-invite-history .heading.second');
    press(host, 'lib-invite-history .row-button');
    await harness.settle();
    press(host, 'lib-invite-history .revoke');
    await harness.settle();
    expect(host.querySelector('lib-invite-history')).toBeNull();

    // What the confirm's cancel reports once its panel has gone.
    harness.fixture.componentInstance.keepLink();
    await harness.settle();

    expect(expanded('lib-invite-history .row-button')).toBe('true');
    expect(expanded('lib-invite-history .heading.second')).toBe('true');
    expect(host.querySelector('lib-invite-history .revoke')).not.toBeNull();

    // A new visit to the history starts closed again.
    press(host, '.icon-button.back');
    await harness.goTo('link');
    press(host, '.history-action');
    await harness.goTo('history');
    expect(expanded('lib-invite-history .row-button')).toBe('false');
    expect(expanded('lib-invite-history .heading.second')).toBe('false');
  });

  it('pushes each pane it opens, and with no history to pop the chevron puts the link in its place', async () => {
    const harness = await render();

    press(harness.host, '.history-action');
    expect(harness.router.navigateByUrl).toHaveBeenLastCalledWith(
      `/velista/en/zones/${ZONE_ID}/sheet/invite/history`
    );
    press(harness.host, '.icon-button.edge');
    expect(harness.router.navigateByUrl).toHaveBeenLastCalledWith(
      `/velista/en/zones/${ZONE_ID}/sheet/invite/qr`
    );

    // `AppHistory` is not watching here, so nothing is behind: the fallback.
    await harness.goTo('qr');
    press(harness.host, '.icon-button.back');
    expect(harness.sheets.leaveTo).toHaveBeenLastCalledWith(
      `/velista/en/zones/${ZONE_ID}/sheet/invite`
    );

    harness.fixture.componentInstance.close();
    expect(harness.sheets.dismiss).toHaveBeenCalledWith(
      `/velista/en/zones/${ZONE_ID}`
    );
  });

  it('reads its link again when the staff room says the links changed (target 10)', async () => {
    const harness = await render();
    harness.calls.length = 0;

    harness.realtime.emit('zone.inviteLinksChanged', { zoneId: ZONE_ID });
    await harness.settle();

    expect(harness.calls).toEqual(['current']);
  });

  it('leaves for the group page when the reader stops being staff (spec 9)', async () => {
    const harness = await render();

    harness.zones.set([zone('MEMBER')]);
    await harness.settle();

    expect(harness.sheets.leaveTo).toHaveBeenCalledWith(
      `/velista/en/zones/${ZONE_ID}`
    );
  });
});

@Component({
  selector: 'lib-test-group-page',
  imports: [RouterOutlet],
  template: '<p class="group">group</p><router-outlet />',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestGroupPage {}

@Component({
  selector: 'lib-test-home-page',
  template: '<p class="home">home</p>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestHomePage {}

/**
 * The sheet under a real router, a location double and a watching `AppHistory`, so
 * back, the chevron and Close are asserted by where the history ends up.
 */
describe('InviteSheet, its history', () => {
  const HOME = '/velista/en/home';
  const GROUP = `/velista/en/zones/${ZONE_ID}`;
  const LINK = `${GROUP}/sheet/invite`;
  const QR = `${LINK}/qr`;
  const HISTORY = `${LINK}/history`;

  /**
   * Every URL in `path`, navigated to in order. The first is the entry the document
   * loaded on; each next one is a push, as a press in the app makes.
   */
  async function routed(...path: string[]) {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [RokuTranslatorTestingModule.forTesting()],
      providers: [
        provideRouter([
          {
            path: 'velista/en/zones/:zoneId',
            component: TestGroupPage,
            children: [
              { path: '', children: [] },
              {
                path: 'sheet/invite',
                component: InviteSheet,
                children: [
                  { path: '', data: { [INVITE_PANE]: 'link' }, children: [] },
                  { path: 'qr', data: { [INVITE_PANE]: 'qr' }, children: [] },
                  {
                    path: 'history',
                    data: { [INVITE_PANE]: 'history' },
                    children: [],
                  },
                ],
              },
            ],
          },
          { path: 'velista/en/home', component: TestHomePage },
        ]),
        provideLocationMocks(),
        provideVelistaTesting({ basePath: '/velista' }),
        provideFakeBrowserFacade(undefined, {
          location: { origin: 'https://ichirokuxvi.com' },
        } as never),
        provideEnvironmentInitializer(() => inject(AppHistory).watch()),
        provideFakeZoneStore(fakeZoneStore({ zones: [zone()] })),
        { provide: INVITE_LINK_SERVICE, useValue: new InviteLinkMemory() },
        { provide: REALTIME_CLIENT, useValue: new RealtimeMemory() },
        {
          provide: SHARE_TARGET,
          useValue: {
            canShare: () => true,
            share: () => Promise.resolve('shared'),
          },
        },
        { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
        { provide: APP_STANDALONE_ORIGIN, useValue: '' },
        { provide: APP_RUNTIME, useValue: 'web' },
      ],
    }).compileComponents();

    const harness = await RouterTestingHarness.create();
    TestBed.inject(Router).setUpLocationChangeListener();
    for (const url of path) {
      await harness.navigateByUrl(url);
    }
    await settle(harness);

    return {
      harness,
      host: harness.fixture.nativeElement as HTMLElement,
      location: TestBed.inject(Location),
      history: TestBed.inject(AppHistory),
    };
  }

  async function settle(harness: RouterTestingHarness): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
      harness.detectChanges();
    }
  }

  const title = (host: HTMLElement) =>
    host.querySelector('lib-invite-sheet h2')?.textContent ?? '';

  describe.each([
    ['the code', '.icon-button.edge', QR, 'invite.qr.title'],
    ['the history', '.history-action', HISTORY, 'invite.history.title'],
  ])('%s, opened from the link', (_name, opener, paneUrl, paneTitle) => {
    async function onPane() {
      const routedSheet = await routed(HOME, GROUP, LINK);
      press(routedSheet.host, opener);
      await settle(routedSheet.harness);
      expect(routedSheet.location.path()).toBe(paneUrl);
      expect(title(routedSheet.host)).toContain(paneTitle);
      return routedSheet;
    }

    it('is a new entry: the browser’s back button returns to the link, and the next one leaves the sheet', async () => {
      const { harness, host, location } = await onPane();

      location.back();
      await settle(harness);
      expect(location.path()).toBe(LINK);
      expect(title(host)).toContain('invite.link.title');

      location.back();
      await settle(harness);
      expect(location.path()).toBe(GROUP);
      expect(host.querySelector('lib-invite-sheet')).toBeNull();
    });

    it('a native back press returns to the link, not off the sheet', async () => {
      const { harness, host, location, history } = await onPane();

      expect(TestBed.inject(BackStack).handle()).toBe(true);
      await settle(harness);

      expect(location.path()).toBe(LINK);
      expect(history.depth()).toBe(1);
      expect(title(host)).toContain('invite.link.title');
    });

    it('the chevron pops onto the link', async () => {
      const { harness, host, location, history } = await onPane();

      press(host, '.icon-button.back');
      await settle(harness);

      expect(location.path()).toBe(LINK);
      expect(history.depth()).toBe(1);
      // Back from the link is the group page, with no pane left in between.
      location.back();
      await settle(harness);
      expect(location.path()).toBe(GROUP);
    });

    it('Close lands on the group page, and the next back leaves it rather than opening the sheet again', async () => {
      const { harness, host, location, history } = await onPane();

      press(host, '.footer .quiet');
      await settle(harness);

      expect(location.path()).toBe(GROUP);
      expect(history.depth()).toBe(0);
      expect(host.querySelector('lib-invite-sheet')).toBeNull();

      location.back();
      await settle(harness);
      expect(location.path()).toBe(HOME);
    });
  });

  it('Close from a pane of a sheet the document loaded on puts the group page on that entry', async () => {
    const { harness, host, location, history } = await routed(LINK);
    press(host, '.icon-button.edge');
    await settle(harness);
    expect(location.path()).toBe(QR);

    press(host, '.footer .quiet');
    await settle(harness);

    expect(location.path()).toBe(GROUP);
    expect(history.depth()).toBe(-1);
    expect(host.querySelector('lib-invite-sheet')).toBeNull();
  });

  it.each([
    ['the code', QR],
    ['the history', HISTORY],
  ])(
    '%s opened by its own address: the chevron puts the link in its place and never pops off the app',
    async (_name, paneUrl) => {
      const { harness, host, location, history } = await routed(paneUrl);
      const pops = jest.spyOn(location, 'historyGo');
      const backs = jest.spyOn(location, 'back');

      press(host, '.icon-button.back');
      await settle(harness);

      expect(pops).not.toHaveBeenCalled();
      expect(backs).not.toHaveBeenCalled();
      expect(location.path()).toBe(LINK);
      expect(history.depth()).toBe(-1);
      expect(title(host)).toContain('invite.link.title');
    }
  );

  it('a pane opened by its own address over the group page: the chevron replaces it, and back leaves for the group', async () => {
    const { harness, host, location, history } = await routed(GROUP, QR);

    press(host, '.icon-button.back');
    await settle(harness);
    expect(location.path()).toBe(LINK);
    expect(history.depth()).toBe(0);

    location.back();
    await settle(harness);
    expect(location.path()).toBe(GROUP);
    expect(host.querySelector('lib-invite-sheet')).toBeNull();
  });
});

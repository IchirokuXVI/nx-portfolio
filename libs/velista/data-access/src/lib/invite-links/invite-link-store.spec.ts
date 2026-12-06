import { TestBed } from '@angular/core/testing';
import { REALTIME_CLIENT } from '../realtime/realtime-client';
import { RealtimeMemory } from '../realtime/realtime-memory';
import { InviteLinkMemory } from './invite-link-memory';
import { INVITE_LINK_SERVICE } from './invite-link-service';
import { InviteLinkStore } from './invite-link-store';

const ZONE = 'zone-1';

/** Lets the store's awaits and the realtime handler's refresh land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

function build(): {
  store: InviteLinkStore;
  memory: InviteLinkMemory;
  realtime: RealtimeMemory;
  calls: string[];
} {
  TestBed.resetTestingModule();
  const memory = new InviteLinkMemory();
  const realtime = new RealtimeMemory();
  const calls: string[] = [];
  // Every call counted, so a spec can say how many reads went out.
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

  TestBed.configureTestingModule({
    providers: [
      InviteLinkStore,
      { provide: INVITE_LINK_SERVICE, useValue: counted },
      { provide: REALTIME_CLIENT, useValue: realtime },
    ],
  });
  const store = TestBed.inject(InviteLinkStore);
  store.open(ZONE);
  return { store, memory, realtime, calls };
}

describe('InviteLinkStore', () => {
  it('asks for the current link once, however often a pane asks for one', async () => {
    const { store, calls } = build();

    await Promise.all([store.ensureLink(), store.ensureLink()]);
    await store.ensureLink();

    expect(calls.filter((call) => call === 'current')).toHaveLength(1);
    expect(store.link()?.state).toBe('WORKING');
    expect(store.linkState()).toBe('loaded');
  });

  it('changes the link on screen with one request, and keeps its address', async () => {
    const { store, calls } = build();
    await store.ensureLink();
    const before = store.link();

    expect(await store.change({ maxUses: 5 })).toEqual({
      state: 'succeeded',
    });

    expect(calls.filter((call) => call === 'update')).toHaveLength(1);
    expect(store.link()?.maxUses).toBe(5);
    expect(store.link()?.token).toBe(before?.token);
  });

  it('leaves the link as it was when a change is refused', async () => {
    const { store, memory } = build();
    await store.ensureLink();
    const link = store.link();
    memory.addPerson(link?.id ?? '', {
      username: 'Pablo',
      outcome: 'JOINED',
      joinedAt: new Date(),
    });

    const outcome = await store.change({ maxUses: 1 });

    expect(outcome.state).toBe('failed');
    expect(store.link()?.maxUses).toBeNull();
    expect(store.saving()).toBe(false);
  });

  it('shows a new link with the options of the one on screen, which keeps working', async () => {
    const { store, memory } = build();
    await store.ensureLink();
    await store.change({ ttlSeconds: 1800, requiresApproval: true });
    const first = store.link();
    const create = jest.spyOn(memory, 'create');

    await store.makeNew();

    expect(create).toHaveBeenCalledWith(ZONE, {
      ttlSeconds: 1800,
      maxUses: null,
      requiresApproval: true,
    });
    expect(store.link()?.id).not.toBe(first?.id);
    expect(store.link()?.token).not.toBe(first?.token);
    expect(store.link()).toMatchObject({
      ttlSeconds: 1800,
      requiresApproval: true,
    });
    await store.loadHistory();
    expect(store.history()?.working).toHaveLength(2);
  });

  it('gives a new link 7 days when the one on screen never ends', async () => {
    const { store, memory } = build();
    await store.ensureLink();
    await store.change({ ttlSeconds: null, maxUses: 5 });
    expect(store.link()?.ttlSeconds).toBeNull();
    const create = jest.spyOn(memory, 'create');

    await store.makeNew();

    expect(create).toHaveBeenCalledWith(ZONE, {
      ttlSeconds: 604800,
      maxUses: 5,
      requiresApproval: false,
    });
    expect(store.link()).toMatchObject({ ttlSeconds: 604800, maxUses: 5 });
    expect(store.link()?.expiresAt).not.toBeNull();
  });

  it('gets a new link the next time a pane asks, after the one on screen was revoked', async () => {
    const { store } = build();
    await store.ensureLink();
    const revoked = store.link();

    await store.revoke(revoked?.id ?? '');
    expect(store.link()).toBeNull();

    await store.ensureLink();
    expect(store.link()?.id).not.toBe(revoked?.id);
    expect(store.link()?.state).toBe('WORKING');
  });

  it('reads the link and the history again when the staff room says the links changed', async () => {
    const { store, realtime, calls } = build();
    await store.ensureLink();
    await store.loadHistory();
    calls.length = 0;

    realtime.emit('zone.inviteLinksChanged', { zoneId: ZONE });
    await settle();

    expect(calls.sort()).toEqual(['current', 'history']);
  });

  it('ignores the event of another group', async () => {
    const { store, realtime, calls } = build();
    await store.ensureLink();
    calls.length = 0;

    realtime.emit('zone.inviteLinksChanged', { zoneId: 'zone-2' });
    await settle();

    expect(calls).toEqual([]);
  });

  it('holds a refresh back while a change is out, and runs it after', async () => {
    const { store, realtime, calls } = build();
    await store.ensureLink();
    calls.length = 0;

    const changing = store.change({ maxUses: 5 });
    realtime.emit('zone.inviteLinksChanged', { zoneId: ZONE });
    await changing;
    await settle();

    expect(calls).toEqual(['update', 'current']);
    expect(store.link()?.maxUses).toBe(5);
  });
});

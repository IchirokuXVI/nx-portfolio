import { TestBed } from '@angular/core/testing';
import type { LineReminder } from '@portfolio/velista/models';
import { provideVelistaTesting } from '@portfolio/velista/platform';
import { REALTIME_CLIENT } from '../realtime/realtime-client';
import { RealtimeMemory } from '../realtime/realtime-memory';
import { LINE_REMINDER_SERVICE } from './line-reminder-service';
import { LineReminderStore } from './line-reminder-store';

function reminder(calculatedDays: number): LineReminder {
  return {
    calculatedDays,
    calculatedAmount: 2,
    purchases: 4,
    daysSinceBought: 3,
    stopped: false,
  };
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
}

function build() {
  TestBed.resetTestingModule();
  const reads: {
    lineId: string;
    resolve: (value: LineReminder) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const realtime = new RealtimeMemory();
  TestBed.configureTestingModule({
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      LineReminderStore,
      {
        provide: LINE_REMINDER_SERVICE,
        useValue: {
          getReminder: (_listId: string, lineId: string) =>
            new Promise<LineReminder>((resolve, reject) =>
              reads.push({ lineId, resolve, reject })
            ),
        },
      },
      { provide: REALTIME_CLIENT, useValue: realtime },
    ],
  });
  const settle = (lineId: string) =>
    realtime.emit('line.settled', {
      line: { id: lineId, listId: 'list-1', quantity: 0 },
      settlement: {
        id: 's-1',
        lineId,
        settledAt: '2026-12-20T10:00:00.000Z',
      },
    });
  return { store: TestBed.inject(LineReminderStore), reads, realtime, settle };
}

describe('LineReminderStore (velista 0231)', () => {
  it('reads a line when a screen draws it, and again after a buy of it', async () => {
    const { store, reads, settle } = build();
    store.watch('list-1', 'line-1');
    expect(store.of('line-1')).toBeUndefined();
    reads[0].resolve(reminder(10));
    await flush();
    expect(store.of('line-1')?.calculatedDays).toBe(10);

    settle('line-2');
    expect(reads).toHaveLength(1);

    settle('line-1');
    expect(reads).toHaveLength(2);
    // What was held stays while the read runs.
    expect(store.of('line-1')?.calculatedDays).toBe(10);
    reads[1].resolve(reminder(12));
    await flush();
    expect(store.of('line-1')?.calculatedDays).toBe(12);
  });

  it('forgets a line nobody draws once it is bought, and reads nothing', async () => {
    const { store, reads, settle } = build();
    const stop = store.watch('list-1', 'line-1');
    reads[0].resolve(reminder(10));
    await flush();
    stop();

    settle('line-1');

    expect(reads).toHaveLength(1);
    expect(store.of('line-1')).toBeUndefined();
  });

  it('says a first read failed, and keeps what it held when a later one does', async () => {
    const { store, reads, settle } = build();
    store.watch('list-1', 'line-1');
    reads[0].reject(new Error('offline'));
    await flush();
    expect(store.failed('line-1')).toBe(true);

    settle('line-1');
    reads[1].resolve(reminder(10));
    await flush();
    expect(store.failed('line-1')).toBe(false);

    settle('line-1');
    reads[2].reject(new Error('offline'));
    await flush();
    expect(store.of('line-1')?.calculatedDays).toBe(10);
    expect(store.failed('line-1')).toBe(false);
  });

  it('drops an answer that a newer read overtook', async () => {
    const { store, reads, settle } = build();
    store.watch('list-1', 'line-1');
    settle('line-1');
    reads[1].resolve(reminder(12));
    await flush();
    reads[0].resolve(reminder(10));
    await flush();

    expect(store.of('line-1')?.calculatedDays).toBe(12);
  });

  it('reads the line on screen again after a reconnect', () => {
    const { store, reads, realtime } = build();
    TestBed.tick();
    store.watch('list-1', 'line-1');

    realtime.setReconnects(1);
    TestBed.tick();

    expect(reads.map((read) => read.lineId)).toEqual(['line-1', 'line-1']);
  });
});

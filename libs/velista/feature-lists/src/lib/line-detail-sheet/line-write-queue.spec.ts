import { LineWriteQueue } from './line-write-queue';

/** A write the spec answers by hand, and whether it has started. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const answer = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const write = {
    started: false,
    run: () => {
      write.started = true;
      return answer;
    },
    resolve,
    reject,
  };
  return write;
}

/** Let every queued callback run. */
const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('LineWriteQueue (velista 0221, target 9)', () => {
  it('starts each write of a line after the answer of the one before, and hands each answer on', async () => {
    const queue = new LineWriteQueue();
    const first = held<string>();
    const second = held<string>();

    const one = queue.run('a', first.run);
    const two = queue.run('a', second.run);
    await drain();
    expect(first.started).toBe(true);
    expect(second.started).toBe(false);

    first.resolve('one');
    await drain();
    expect(second.started).toBe(true);
    second.resolve('two');

    await expect(one).resolves.toBe('one');
    await expect(two).resolves.toBe('two');
  });

  it('keeps the lines apart: a write of another line starts at once', async () => {
    const queue = new LineWriteQueue();
    const first = held<void>();
    const other = held<void>();

    void queue.run('a', first.run);
    void queue.run('b', other.run);
    await drain();

    expect(other.started).toBe(true);
    first.resolve();
    other.resolve();
  });

  it('is idle only once a write that joined while one was out has its answer too', async () => {
    const queue = new LineWriteQueue();
    const first = held<void>();
    const joined = held<void>();
    let idle = false;

    void queue.run('a', first.run);
    void queue.idle('a').then(() => (idle = true));
    await drain();
    void queue.run('a', joined.run);

    first.resolve();
    await drain();
    expect(idle).toBe(false);
    expect(queue.busy('a')).toBe(true);

    joined.resolve();
    await drain();
    expect(idle).toBe(true);
    expect(queue.busy('a')).toBe(false);
  });

  it('goes on after a write that throws, and hands the error to its caller', async () => {
    const queue = new LineWriteQueue();
    const failing = held<void>();
    const next = held<string>();

    const failed = queue.run('a', failing.run);
    const after = queue.run('a', next.run);
    failing.reject(new Error('offline'));
    await expect(failed).rejects.toThrow('offline');
    await drain();

    expect(next.started).toBe(true);
    next.resolve('saved');
    await expect(after).resolves.toBe('saved');
  });

  it('forgets a line once it has no write queued or out', async () => {
    const queue = new LineWriteQueue();
    const write = held<void>();

    void queue.run('a', write.run);
    expect(queue.busy('a')).toBe(true);
    write.resolve();
    await queue.idle('a');

    expect(queue.busy('a')).toBe(false);
    expect(queue['_tails'].size).toBe(0);
    expect(queue['_counts']().size).toBe(0);
  });
});

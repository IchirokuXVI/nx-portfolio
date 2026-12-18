import { GatewayError, TripMemory } from '@portfolio/velista/data-access';
import type { Trip, TripRow } from '@portfolio/velista/models';
import { readTripLine } from './read-trip-line';

const TRIP: Trip = {
  id: 'set-1',
  kind: 'SESSION',
  name: null,
  live: false,
  startedAt: new Date('2026-12-10T17:00:00.000Z'),
  lineCount: 1,
  boughtLineCount: 1,
};

const ROW: TripRow = {
  lineId: 'line-1',
  asked: 1,
  bought: 1,
  left: 0,
  outcome: 'BOUGHT',
  settledByUserId: null,
};

function notFound(): GatewayError {
  return new GatewayError({
    code: 'not_found',
    status: 404,
    correlationId: 'test',
  });
}

function memory(): TripMemory {
  const service = new TripMemory();
  service.seedTrip('list-1', TRIP, [ROW]);
  return service;
}

describe('readTripLine (velista 0222, target 3 and decision 3)', () => {
  it('answers the line', async () => {
    const answer = await readTripLine(
      memory(),
      'list-1',
      'SESSION',
      'set-1',
      'line-1'
    );

    expect(answer.state).toBe('loaded');
  });

  it('is gone when the trip is gone', async () => {
    expect(
      await readTripLine(memory(), 'list-1', 'SESSION', 'set-gone', 'line-1')
    ).toEqual({ state: 'gone' });
  });

  it('is gone when the trip is read whole and the line is not on it', async () => {
    expect(
      await readTripLine(memory(), 'list-1', 'SESSION', 'set-1', 'line-gone')
    ).toEqual({ state: 'gone' });
  });

  // A server one release older has no route for one line and answers 404 for it.
  it('failed, never gone, when the line read is refused but the rows read shows the line', async () => {
    const service = memory();
    jest.spyOn(service, 'getTripLine').mockRejectedValue(notFound());

    expect(
      await readTripLine(service, 'list-1', 'SESSION', 'set-1', 'line-1')
    ).toEqual({ state: 'failed' });
  });

  it('failed when the rows read cannot say: more pages, or another error', async () => {
    const paged = memory();
    jest.spyOn(paged, 'getTripLine').mockRejectedValue(notFound());
    jest
      .spyOn(paged, 'listTripRows')
      .mockResolvedValue({ items: [], nextCursor: 'more' });
    const broken = memory();
    jest.spyOn(broken, 'getTripLine').mockRejectedValue(notFound());
    jest.spyOn(broken, 'listTripRows').mockRejectedValue(new Error('network'));

    expect(
      await readTripLine(paged, 'list-1', 'SESSION', 'set-1', 'line-x')
    ).toEqual({ state: 'failed' });
    expect(
      await readTripLine(broken, 'list-1', 'SESSION', 'set-1', 'line-x')
    ).toEqual({ state: 'failed' });
  });

  it('failed on any other error, and on a body it could not read', async () => {
    const offline = memory();
    jest.spyOn(offline, 'getTripLine').mockRejectedValue(new Error('network'));
    const unreadable = memory();
    jest.spyOn(unreadable, 'getTripLine').mockResolvedValue(null);

    expect(
      await readTripLine(offline, 'list-1', 'SESSION', 'set-1', 'line-1')
    ).toEqual({ state: 'failed' });
    expect(
      await readTripLine(unreadable, 'list-1', 'SESSION', 'set-1', 'line-1')
    ).toEqual({ state: 'failed' });
  });
});

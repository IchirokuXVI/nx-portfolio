import { TripMemory } from './trip-memory';
import { describeTripContract } from './trip-service.shared-spec';

describeTripContract('TripMemory', () => {
  const memory = new TripMemory();
  return { service: memory, memory };
});

import type { LineReminder } from '@portfolio/velista/models';
import type { LineReminderMemory } from './line-reminder-memory';
import type { LineReminderServiceI } from './line-reminder-service';

/**
 * What both implementations must do with the read of one line's numbers (velista
 * `0231`, backend `0301`). The fake is held to it directly, the API class through a
 * gateway stand in. A spec of either calls this.
 */
export interface LineReminderContract {
  readonly service: LineReminderServiceI;
  /** The fake the answers come from, seeded by the contract. */
  readonly memory: LineReminderMemory;
}

const CALCULATED: LineReminder = {
  calculatedDays: 10,
  calculatedAmount: 2,
  purchases: 4,
  daysSinceBought: 3,
  stopped: false,
};

/** Never bought: every number is one the server could not calculate. */
const NEVER: LineReminder = {
  calculatedDays: null,
  calculatedAmount: null,
  purchases: 0,
  daysSinceBought: null,
  stopped: false,
};

export function describeLineReminderContract(
  name: string,
  build: () => Promise<LineReminderContract>
): void {
  describe(`${name} keeps the line reminder contract`, () => {
    it('answers what was calculated for the line', async () => {
      const { service, memory } = await build();
      memory.seed('list-1', 'line-1', CALCULATED);
      memory.seed('list-1', 'line-2', NEVER);

      await expect(service.getReminder('list-1', 'line-1')).resolves.toEqual(
        CALCULATED
      );
      await expect(service.getReminder('list-1', 'line-2')).resolves.toEqual(
        NEVER
      );
    });

    it('refuses a line that is not on the list', async () => {
      const { service, memory } = await build();
      memory.seed('list-1', 'line-1', CALCULATED);

      await expect(
        service.getReminder('list-2', 'line-1')
      ).rejects.toMatchObject({ status: 404 });
    });
  });
}

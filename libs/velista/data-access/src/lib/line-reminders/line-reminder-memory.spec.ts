import { LineReminderMemory } from './line-reminder-memory';
import { describeLineReminderContract } from './line-reminder-service.shared-spec';

describeLineReminderContract('LineReminderMemory', async () => {
  const memory = new LineReminderMemory();
  return { service: memory, memory };
});

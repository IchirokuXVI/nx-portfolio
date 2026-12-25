import { inject } from '@angular/core';
import { serviceToken } from '@portfolio/shared/data-access';
import type { LineReminder } from '@portfolio/velista/models';
import { LineReminderApi } from './line-reminder-api';

/**
 * What the server calculated for one line (velista `0231`, backend `0301`).
 *
 * One read and no write: what a person chooses is a field of the line, written through
 * `LineStore.updateLine`.
 */
export interface LineReminderServiceI {
  /**
   * `GET /v1/lists/:id/lines/:lineId/reminder`. Rejects with `not_found` for a line
   * that is gone or on another list.
   */
  getReminder(listId: string, lineId: string): Promise<LineReminder>;
}

/** Inject this, typed as the interface. The default is the real gateway. */
export const LINE_REMINDER_SERVICE = serviceToken<LineReminderServiceI>(
  'LINE_REMINDER_SERVICE',
  () => inject(LineReminderApi)
);

import { Injectable } from '@angular/core';
import type { LineReminder } from '@portfolio/velista/models';
import { GatewayError } from '../errors';
import type { LineReminderServiceI } from './line-reminder-service';

/**
 * What the server calculated, in memory. Asked for by name, never a default (rule D5):
 * specs seed it, and `line-reminder-service.shared-spec.ts` holds it and the API class
 * to one contract.
 */
@Injectable()
export class LineReminderMemory implements LineReminderServiceI {
  private readonly _held = new Map<string, LineReminder>();

  /** Put an answer on a line of a list. */
  seed(listId: string, lineId: string, reminder: LineReminder): void {
    this._held.set(`${listId}/${lineId}`, reminder);
  }

  async getReminder(listId: string, lineId: string): Promise<LineReminder> {
    const held = this._held.get(`${listId}/${lineId}`);
    if (held === undefined) {
      throw new GatewayError({
        code: 'not_found',
        status: 404,
        correlationId: 'memory-reminder',
        detail: 'produced by LineReminderMemory, no request was sent',
      });
    }
    return held;
  }
}

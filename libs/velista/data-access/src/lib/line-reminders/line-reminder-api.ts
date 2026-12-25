import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { LineReminder } from '@portfolio/velista/models';
import { firstValueFrom } from 'rxjs';
import { ApiUrl } from '../api-url';
import { operation } from '../auth/http-context';
import { required } from '../mapping/required';
import { toLineReminder } from './line-reminder-mappers';
import type { LineReminderServiceI } from './line-reminder-service';

/**
 * What the server calculated for a line, over HTTP. The default behind
 * `LINE_REMINDER_SERVICE`, provided by the app layer and never at root (rule D5).
 */
@Injectable()
export class LineReminderApi implements LineReminderServiceI {
  private readonly _http = inject(HttpClient);
  private readonly _urls = inject(ApiUrl);

  async getReminder(listId: string, lineId: string): Promise<LineReminder> {
    const body = await firstValueFrom(
      this._http.get<unknown>(
        this._urls.gateway(`/v1/lists/${listId}/lines/${lineId}/reminder`),
        { context: operation('lines.reminder') }
      )
    );
    return required(toLineReminder(body), 'lines.reminder');
  }
}

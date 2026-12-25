import { effect, inject, untracked, type Signal } from '@angular/core';
import { LineReminderStore } from '@portfolio/velista/data-access';
import type { LineReminder } from '@portfolio/velista/models';

/**
 * What the server calculated for the line on screen, read as the screen opens and again
 * after each buy of it (velista `0231`, section 1). Undefined while nothing answered.
 *
 * Call from a constructor or a field initializer.
 */
export function watchReminder(
  listId: Signal<string>,
  lineId: Signal<string>
): () => LineReminder | undefined {
  const store = inject(LineReminderStore);

  effect((onCleanup) => {
    const list = listId();
    const line = lineId();
    onCleanup(untracked(() => store.watch(list, line)));
  });

  return () => store.of(lineId());
}

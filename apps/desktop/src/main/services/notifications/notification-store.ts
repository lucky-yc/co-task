import { insertNotification } from '../../db/repos/notifications';
import type { AppDatabase } from '../../db/database';
import type { NotificationStore } from './notification-service';

export function createDbNotificationStore(appDb: AppDatabase): NotificationStore {
  return {
    insert: (input, now) => insertNotification(appDb, input, now)
  };
}

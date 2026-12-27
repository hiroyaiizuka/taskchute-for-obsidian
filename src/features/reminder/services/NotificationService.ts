/**
 * NotificationService - Handles reminder notifications
 *
 * Displays system notifications on desktop (via Web Notifications API) and
 * falls back to builtin modal on mobile or when notifications are unavailable.
 */

import { Platform } from 'obsidian'
;
import { t } from '@/i18n';

export interface ReminderNotificationOptions {
  taskName: string;
  scheduledTime: string;
  taskPath: string;
  onOpenFile?: () => void;
  /** Called after notification is displayed (for queue processing) */
  onNotificationDisplayed?: () => void;
}

export interface NotificationServiceOptions {
  showBuiltinReminder: (options: ReminderNotificationOptions) => void;
}

export class NotificationService {
  private showBuiltinReminder: (options: ReminderNotificationOptions) => void;
  private notificationsSupported: boolean;

  constructor(options: NotificationServiceOptions) {
    this.showBuiltinReminder = options.showBuiltinReminder;
    // Web Notifications API is available on desktop only
    // Platform.isMobile may be undefined in test environments
    const isMobile = Platform?.isMobile ?? false;
    this.notificationsSupported = !isMobile && typeof Notification !== 'undefined';
  }

  /**
   * Check if running on mobile.
   */
  isMobile(): boolean {
    return Platform?.isMobile ?? false;
  }

  /**
   * Display a reminder notification.
   * Uses Web Notifications API on desktop, builtin modal on mobile.
   */
  notify(options: ReminderNotificationOptions): void {
    const useBuiltinOnly = this.isMobile() || !this.notificationsSupported;

    if (useBuiltinOnly) {
      // Mobile or notifications not available - use builtin only
      // Note: onNotificationDisplayed is called in modal's onClose
      this.showBuiltinReminder(options);
      return;
    }

    // Desktop - show both Web Notification and builtin modal to guarantee visibility.
    // We intentionally do NOT rely on onNotificationDisplayed to advance the queue;
    // the builtin modal's onClose will process the next notification.
    const rest: ReminderNotificationOptions = {
      taskName: options.taskName,
      scheduledTime: options.scheduledTime,
      taskPath: options.taskPath,
      onOpenFile: options.onOpenFile,
    };
    this.showWebNotification(rest);
    this.showBuiltinReminder(rest);
  }

  private showWebNotification(options: ReminderNotificationOptions): void {
    // Check permission
    if (Notification.permission === 'denied') {
      this.showBuiltinReminder(options);
      return;
    }

    if (Notification.permission === 'granted') {
      this.createNotification(options);
      return;
    }

    // Request permission
    Notification.requestPermission()
      .then((permission) => {
        if (permission === 'granted') {
          this.createNotification(options);
        } else {
          this.showBuiltinReminder(options);
        }
      })
      .catch(() => {
        this.showBuiltinReminder(options);
      });
  }

  private createNotification(options: ReminderNotificationOptions): void {
    try {
      const notification = new Notification('TaskChute Plus', {
        body: this.formatNotificationBody(options.taskName, options.scheduledTime),
        tag: options.taskPath,
      });

      notification.onclick = () => {
        notification.close();
        this.showBuiltinReminder(options);
      };

      // Desktop notification shown - signal to process next in queue
      options.onNotificationDisplayed?.();
    } catch {
      // Fallback to builtin if notification fails
      // Note: onNotificationDisplayed is called in modal's onClose
      this.showBuiltinReminder(options);
    }
  }

  /**
   * Format the notification body text.
   */
  formatNotificationBody(taskName: string, scheduledTime: string): string {
    if (!scheduledTime) return t('reminder.notification.bodyNoTime', '{name} - starting soon', { name: taskName });
    return t('reminder.notification.body', '{name} - starting soon ({time})', {
      name: taskName,
      time: scheduledTime,
    });
  }
}

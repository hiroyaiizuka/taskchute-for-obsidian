/**
 * ReminderSystemManager - Manages the reminder system lifecycle
 *
 * Coordinates EditDetector, ReminderService, and NotificationService.
 * Integrates with Obsidian's plugin lifecycle via registerInterval/registerEvent.
 */

import type { App, EventRef } from 'obsidian';
import type { TaskChuteSettings, TaskInstance } from '@/types';
import { EditDetector } from './EditDetector';
import { ReminderService } from './ReminderService';
import { NotificationService, type ReminderNotificationOptions } from './NotificationService';
import { ReminderNotificationModal } from '../modals/ReminderNotificationModal';
import {
  getReminderScheduleKey,
  type ReminderSchedule,
} from './ReminderScheduleManager';
import { normalizeReminderTime } from './ReminderFrontmatterService';
import {
  stableTimerSource,
  type StableIntervalId,
  type StableTimerSource,
} from '@/utils/stableTimer';

// Default values for settings (internal, not exposed to users)
const DEFAULT_CHECK_INTERVAL_SEC = 5;
const DEFAULT_EDIT_DETECTION_SEC = 10;

export interface ReminderSystemManagerOptions {
  app: App;
  settings: TaskChuteSettings;
  registerInterval?: (callback: () => void, intervalMs: number) => number;
  registerEvent: (eventRef: EventRef) => EventRef;
  timerSource?: StableTimerSource;
}

export interface TaskInstanceForReminder {
  filePath: string;
  instanceId?: string;
  inheritsBaseReminder?: boolean;
  /** The row itself, not a copy: it is started and finished after the list is loaded. */
  row?: { state: string };
  task: {
    name?: string;
    scheduledTime?: string;
    reminder_time?: string;
    isRoutine?: boolean;
  };
}

/**
 * Parse time string (HH:mm) to Date object for today.
 */
function parseTimeToDate(timeStr: string): Date | null {
  const match = timeStr.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return null;
  }

  const hours = parseInt(match[1], 10);
  const mins = parseInt(match[2], 10);

  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, mins, 0, 0);
  return date;
}

export class ReminderSystemManager {
  private readonly app: App;
  private readonly settings: TaskChuteSettings;
  private readonly registerEvent: (eventRef: EventRef) => EventRef;
  private readonly timerSource: StableTimerSource;

  private editDetector: EditDetector;
  private reminderService: ReminderService;
  private notificationService: NotificationService;

  private pendingNotifications: ReminderSchedule[] = [];
  private isShowingNotification: boolean = false;
  private intervalId: StableIntervalId | null = null;
  private todayTasksByScheduleKey: Map<string, TaskInstanceForReminder> = new Map();

  constructor(options: ReminderSystemManagerOptions) {
    this.app = options.app;
    this.settings = options.settings;
    this.registerEvent = options.registerEvent;
    this.timerSource = options.timerSource ?? (
      options.registerInterval
        ? {
            setInterval: options.registerInterval,
            clearInterval: (intervalId) => stableTimerSource.clearInterval(intervalId),
          }
        : stableTimerSource
    );

    // Initialize EditDetector with fixed internal value
    this.editDetector = new EditDetector({
      editDetectionSec: DEFAULT_EDIT_DETECTION_SEC,
    });

    // Initialize NotificationService
    this.notificationService = new NotificationService({
      showBuiltinReminder: (opts: ReminderNotificationOptions) => {
        this.showBuiltinReminderModal(opts);
      },
    });

    // Initialize ReminderService
    this.reminderService = new ReminderService({
      editDetector: this.editDetector,
      onNotify: (schedule: ReminderSchedule) => {
        this.handleNotification(schedule);
      },
    });

    // Set initial date
    this.reminderService.setCurrentDate(this.getTodayString());
  }

  /**
   * Get the EditDetector instance.
   */
  getEditDetector(): EditDetector {
    return this.editDetector;
  }

  /**
   * Get the ReminderService instance.
   */
  getReminderService(): ReminderService {
    return this.reminderService;
  }

  /**
   * Get the NotificationService instance.
   */
  getNotificationService(): NotificationService {
    return this.notificationService;
  }

  /**
   * Start the periodic reminder check task.
   */
  startPeriodicTask(): void {
    if (this.intervalId !== null) {
      return;
    }

    const intervalMs = DEFAULT_CHECK_INTERVAL_SEC * 1000;

    // Run once immediately to avoid missing near-future reminders right after startup.
    this.tick();

    this.intervalId = this.timerSource.setInterval(() => {
      this.tick();
    }, intervalMs);
  }

  /**
   * Main tick function - called periodically.
   */
  private tick(): void {
    // Check for date change
    const today = this.getTodayString();
    if (this.reminderService.hasDateChanged(today)) {
      // Clear schedules on date change
      this.reminderService.clearAllSchedules();
      this.reminderService.setCurrentDate(today);
      return;
    }

    // Execute reminder service tick
    this.reminderService.tick();
  }

  /**
   * Register editor change events to track editing state.
   */
  registerEditorEvents(): void {
    // Create event ref for editor changes
    const eventRef = this.app.workspace.on('editor-change', () => {
      this.editDetector.recordKeyPress();
    });

    this.registerEvent(eventRef);
  }

  /**
   * Clean up resources.
   */
  dispose(): void {
    // Clear the periodic interval
    if (this.intervalId !== null) {
      const intervalId = this.intervalId;
      this.intervalId = null;
      this.timerSource.clearInterval(intervalId);
    }

    this.reminderService.clearAllSchedules();
    this.pendingNotifications = [];
  }

  /**
   * Handle task completion - remove from schedule.
   */
  onTaskComplete(taskPath: string, instanceId?: string): void {
    this.reminderService.onTaskComplete(taskPath, instanceId);
  }

  /** Adds this row alone. Made after its time, it gets no reminder: the person has just seen the original's. */
  onTaskDuplicated(row: TaskInstance, inheritsBaseReminder: boolean): void {
    const { instanceId, task, task: { path: taskPath, name: taskName, scheduledTime = '' } } = row;
    const key = getReminderScheduleKey({ taskPath, instanceId });
    this.todayTasksByScheduleKey.set(key, { filePath: taskPath, instanceId, inheritsBaseReminder, row, task });
    const reminderTime = parseTimeToDate(normalizeReminderTime(task.reminder_time) ?? '');
    if (!reminderTime || reminderTime.getTime() <= Date.now()) return;
    this.reminderService.addScheduleDirectly({
      taskPath, instanceId, inheritsBaseReminder, taskName, scheduledTime, reminderTime, fired: false, beingDisplayed: false,
    });
  }

  /**
   * Handle task reminder time change - update or create schedule.
   * @param taskPath The file path of the task
   * @param newReminderTime The new reminder time in HH:mm format, or null to clear
   * @param taskName Optional task name for creating new schedules
   * @param scheduledTime Optional scheduled time for creating new schedules
   */
  onTaskReminderTimeChanged(
    taskPath: string,
    newReminderTime: string | null,
    taskName?: string,
    scheduledTime?: string,
    instanceId?: string
  ): void {
    if (instanceId) {
      this.markInstanceReminderAsOverride(
        taskPath,
        instanceId,
        newReminderTime,
        taskName,
        scheduledTime,
      );
    }

    if (!newReminderTime) {
      this.reminderService.removeSchedule(taskPath, instanceId);
      if (!instanceId) {
        this.removeInheritedBaseReminderSchedules(taskPath);
      }
      return;
    }

    const reminderDate = parseTimeToDate(newReminderTime);
    if (!reminderDate) {
      return;
    }

    const existingSchedule = this.reminderService.getScheduleByPath(taskPath, instanceId);
    if (existingSchedule) {
      // Update existing schedule
      this.reminderService.removeSchedule(taskPath, instanceId);
      this.reminderService.addScheduleDirectly({
        ...existingSchedule,
        reminderTime: reminderDate,
        fired: false,
        heldByEditing: false,
        ...(instanceId ? { inheritsBaseReminder: false } : {}),
      });
    } else {
      // Create new schedule
      this.reminderService.addScheduleDirectly({
        taskPath,
        instanceId,
        ...(instanceId ? { inheritsBaseReminder: false } : {}),
        taskName: taskName ?? 'Task',
        scheduledTime: scheduledTime ?? '',
        reminderTime: reminderDate,
        fired: false,
        beingDisplayed: false,
      });
    }

    if (!instanceId) {
      this.updateInheritedBaseReminderSchedules(taskPath, reminderDate);
    }
  }

  private markInstanceReminderAsOverride(
    taskPath: string,
    instanceId: string,
    reminderTime: string | null,
    taskName?: string,
    scheduledTime?: string,
  ): void {
    const key = getReminderScheduleKey({ taskPath, instanceId });
    const existing = this.todayTasksByScheduleKey.get(key);
    if (!existing) {
      return;
    }

    this.todayTasksByScheduleKey.set(key, {
      ...existing,
      inheritsBaseReminder: false,
      task: {
        ...existing.task,
        ...(taskName !== undefined ? { name: taskName } : {}),
        ...(scheduledTime !== undefined ? { scheduledTime } : {}),
        reminder_time: reminderTime ?? undefined,
      },
    });
  }

  private updateInheritedBaseReminderSchedules(taskPath: string, reminderDate: Date): void {
    const updatedKeys = new Set<string>();

    for (const task of this.todayTasksByScheduleKey.values()) {
      if (
        task.filePath !== taskPath ||
        !task.instanceId ||
        task.inheritsBaseReminder !== true
      ) {
        continue;
      }

      const key = getReminderScheduleKey({
        taskPath,
        instanceId: task.instanceId,
      });
      updatedKeys.add(key);

      const existingSchedule = this.reminderService.getScheduleByPath(
        taskPath,
        task.instanceId,
      );
      if (existingSchedule) {
        this.reminderService.removeSchedule(taskPath, task.instanceId);
      }

      this.reminderService.addScheduleDirectly({
        taskPath,
        instanceId: task.instanceId,
        inheritsBaseReminder: true,
        taskName: existingSchedule?.taskName ?? task.task.name ?? 'Task',
        scheduledTime: existingSchedule?.scheduledTime ?? task.task.scheduledTime ?? '',
        reminderTime: new Date(reminderDate.getTime()),
        fired: false,
        beingDisplayed: existingSchedule?.beingDisplayed ?? false,
      });
    }

    const inheritedSchedules = this.reminderService
      .getSchedules()
      .filter((schedule) =>
        schedule.taskPath === taskPath &&
        schedule.instanceId &&
        schedule.inheritsBaseReminder === true &&
        !updatedKeys.has(getReminderScheduleKey(schedule))
      );

    for (const schedule of inheritedSchedules) {
      this.reminderService.removeSchedule(schedule.taskPath, schedule.instanceId);
      this.reminderService.addScheduleDirectly({
        ...schedule,
        reminderTime: new Date(reminderDate.getTime()),
        fired: false,
        heldByEditing: false,
      });
    }
  }

  private removeInheritedBaseReminderSchedules(taskPath: string): void {
    const inheritedSchedules = this.reminderService
      .getSchedules()
      .filter((schedule) =>
        schedule.taskPath === taskPath &&
        schedule.instanceId &&
        schedule.inheritsBaseReminder === true
      );

    for (const schedule of inheritedSchedules) {
      this.reminderService.removeSchedule(schedule.taskPath, schedule.instanceId);
    }
  }

  /**
   * Build today's reminder schedules from task instances.
   * Removes stale schedules (tasks no longer in the list or without reminder_time).
   */
  buildTodaySchedules(tasks: unknown[]): void {
    // Collect schedule keys for tasks with valid reminder_time
    const validKeys = new Set<string>();
    this.todayTasksByScheduleKey.clear();

    for (const taskData of tasks) {
      const task = taskData as TaskInstanceForReminder;
      if (!task || typeof task.filePath !== 'string' || !task.task) {
        continue;
      }

      const scheduleKey = getReminderScheduleKey({
        taskPath: task.filePath,
        instanceId: task.instanceId,
      });
      this.todayTasksByScheduleKey.set(scheduleKey, task);

      // Normalize and skip tasks without valid reminder_time
      const normalizedTime = normalizeReminderTime(task.task.reminder_time);
      if (!normalizedTime) {
        continue;
      }

      const reminderDate = parseTimeToDate(normalizedTime);
      if (!reminderDate) {
        continue;
      }

      validKeys.add(scheduleKey);

      const schedule: ReminderSchedule = {
        taskPath: task.filePath,
        instanceId: task.instanceId,
        inheritsBaseReminder: task.inheritsBaseReminder,
        taskName: task.task.name ?? 'Untitled task',
        scheduledTime: task.task.scheduledTime ?? '',
        reminderTime: reminderDate,
        fired: false,
        beingDisplayed: false,
      };

      this.reminderService.addScheduleDirectly(schedule);
    }

    // Remove stale schedules (paths not in current task list)
    const existingSchedules = this.reminderService.getSchedules();
    for (const schedule of existingSchedules) {
      if (!validKeys.has(getReminderScheduleKey(schedule))) {
        this.reminderService.removeSchedule(schedule.taskPath, schedule.instanceId);
      }
    }
  }

  /**
   * Handle notification from ReminderService.
   */
  private handleNotification(schedule: ReminderSchedule): void {
    // Add to pending queue
    this.pendingNotifications.push(schedule);

    // Process queue if not already showing
    if (!this.isShowingNotification) {
      this.processNotificationQueue();
    }
  }

  /**
   * Process the notification queue sequentially.
   */
  private processNotificationQueue(): void {
    if (this.pendingNotifications.length === 0) {
      this.isShowingNotification = false;
      return;
    }

    this.isShowingNotification = true;
    const schedule = this.pendingNotifications.shift()!;
    const state = this.todayTasksByScheduleKey.get(getReminderScheduleKey(schedule))?.row?.state ?? 'idle';
    if (state === 'done' || (schedule.heldByEditing && state !== 'idle')) {
      this.processNotificationQueue();
      return;
    }

   this.notificationService.notify({
      taskName: schedule.taskName,
      scheduledTime: schedule.scheduledTime,
      taskPath: schedule.taskPath,
      onOpenFile: () => {
        void this.app.workspace.openLinkText(schedule.taskPath, '', false);
      },
      onNotificationDisplayed: () => {
        // Desktop notification shown - process next immediately
        this.processNotificationQueue();
      },
    });
  }

  /**
   * Show builtin reminder modal.
   */
  private showBuiltinReminderModal(options: ReminderNotificationOptions): void {
    this.playReminderSound();

    const modal = new ReminderNotificationModal(this.app, {
      taskName: options.taskName,
      scheduledTime: options.scheduledTime,
      taskPath: options.taskPath,
      onClose: () => {
        // Process next notification when this one closes
        this.processNotificationQueue();
      },
    });

    modal.open();
  }

  /**
   * Play a short beep when showing the in-app reminder modal.
   * Uses Web Audio API; fails silently if unavailable.
   */
  private playReminderSound(): void {
    try {
      const AudioCtx = (window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.value = 880; // A5 tone
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + 0.35);

      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
        if (typeof ctx.close === 'function') {
          void ctx.close();
        }
      };
    } catch {
      // Ignore audio failures to keep reminder flow uninterrupted.
    }
  }

  /**
   * Get today's date as YYYY-MM-DD string.
   */
  private getTodayString(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
}

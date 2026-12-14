import cron, { type ScheduledTask } from 'node-cron';
import type { CheckStatusResult } from '../browser/checker.js';
import type { UserBrowserTarget } from '../browser/client.js';
import type { AppConfig } from '../config.js';
import type { DayRecord, UserStore } from '../state/userStore.js';
import { getZonedParts, isWeekday } from '../utils/time.js';

export type ScheduleDecision =
  | 'SKIP_WEEKEND'
  | 'ALREADY_HANDLED'
  | 'OUTSIDE_WINDOW'
  | 'COOLDOWN'
  | 'CHECK_AND_REMIND'
  | 'CHECK_AND_NUDGE';

export interface ScheduleConfig {
  TIMEZONE: string;
  REMINDER_HOUR: number;
  REMINDER_MINUTE: number;
  FRIDAY_REMINDER_HOUR?: number;
  FRIDAY_REMINDER_MINUTE?: number;
  NUDGE_INTERVAL_MINUTES: number;
  NUDGE_STOP_HOUR: number;
}

export function evaluateScheduleAction(
  now: Date,
  config: ScheduleConfig,
  dayRecord: DayRecord,
): ScheduleDecision {
  const parts = getZonedParts(now, config.TIMEZONE);

  if (!isWeekday(parts)) {
    return 'SKIP_WEEKEND';
  }

  if (dayRecord.status === 'DONE' || dayRecord.status === 'SKIPPED') {
    return 'ALREADY_HANDLED';
  }

  const isFriday = parts.weekday === 5;
  const startHour =
    isFriday && config.FRIDAY_REMINDER_HOUR !== undefined
      ? config.FRIDAY_REMINDER_HOUR
      : config.REMINDER_HOUR;
  const startMinute =
    isFriday && config.FRIDAY_REMINDER_HOUR !== undefined
      ? (config.FRIDAY_REMINDER_MINUTE ?? 0)
      : config.REMINDER_MINUTE;

  const currentTotalMinutes = parts.hour * 60 + parts.minute;
  const startTotalMinutes = startHour * 60 + startMinute;
  const stopTotalMinutes = config.NUDGE_STOP_HOUR * 60;

  if (currentTotalMinutes < startTotalMinutes || currentTotalMinutes >= stopTotalMinutes) {
    return 'OUTSIDE_WINDOW';
  }

  if (!dayRecord.lastNudgedAt) {
    return 'CHECK_AND_REMIND';
  }

  const lastNudgedMs = Date.parse(dayRecord.lastNudgedAt);
  if (Number.isNaN(lastNudgedMs)) {
    return 'CHECK_AND_REMIND';
  }

  const elapsedMinutes = (now.getTime() - lastNudgedMs) / 60_000;
  if (elapsedMinutes >= config.NUDGE_INTERVAL_MINUTES) {
    return 'CHECK_AND_NUDGE';
  }

  return 'COOLDOWN';
}

export interface SchedulerDeps {
  config: AppConfig;
  store: UserStore;
  checkPortal: (target: UserBrowserTarget, now: Date) => Promise<CheckStatusResult>;
  onReminderNeeded: (params: {
    chatId: number;
    dateKey: string;
    isNudge: boolean;
    checkResult: CheckStatusResult;
  }) => Promise<void>;
  onCheckError: (chatId: number, error: Error & { screenshotPath?: string }) => Promise<void>;
}

export class ReminderScheduler {
  private task: ScheduledTask | null = null;
  private isTickRunning = false;

  constructor(private readonly deps: SchedulerDeps) {}

  start(): void {
    // Tick every minute so Windows sleep/hibernation recovery and per-user reminder times stay accurate
    this.task = cron.schedule(
      '* * * * *',
      () => {
        void this.tick(new Date());
      },
      { timezone: this.deps.config.TIMEZONE },
    );

    // Immediate startup catch-up across all registered users
    void this.tick(new Date());
  }

  stop(): void {
    this.task?.stop();
    this.task = null;
  }

  async tick(now: Date): Promise<Map<number, ScheduleDecision>> {
    const decisions = new Map<number, ScheduleDecision>();
    if (this.isTickRunning) {
      return decisions;
    }

    this.isTickRunning = true;
    try {
      const { config, store } = this.deps;
      const parts = getZonedParts(now, config.TIMEZONE);
      const users = store.listActiveScheduledUsers();

      // Run Playwright checks sequentially across users to keep Windows RAM/CPU usage low
      for (const user of users) {
        const userScheduleConfig: ScheduleConfig = {
          TIMEZONE: config.TIMEZONE,
          REMINDER_HOUR: user.reminderHour,
          REMINDER_MINUTE: user.reminderMinute,
          FRIDAY_REMINDER_HOUR: config.FRIDAY_REMINDER_HOUR,
          FRIDAY_REMINDER_MINUTE: config.FRIDAY_REMINDER_MINUTE,
          NUDGE_INTERVAL_MINUTES: config.NUDGE_INTERVAL_MINUTES,
          NUDGE_STOP_HOUR: config.NUDGE_STOP_HOUR,
        };

        const dayRecord = store.getDay(user.chatId, parts.dateKey);
        const decision = evaluateScheduleAction(now, userScheduleConfig, dayRecord);
        decisions.set(user.chatId, decision);

        if (decision !== 'CHECK_AND_REMIND' && decision !== 'CHECK_AND_NUDGE') {
          continue;
        }

        const creds = store.getDecryptedCredentials(user.chatId);
        if (!creds) continue;

        const paths = store.getUserPaths(user.chatId);
        const target: UserBrowserTarget = {
          chatId: user.chatId,
          email: creds.email,
          password: creds.password,
          storageStatePath: paths.storageStatePath,
          screenshotsDir: paths.screenshotsDir,
        };

        try {
          store.recordCheck(user.chatId, parts.dateKey, now);
          const result = await this.deps.checkPortal(target, now);

          if (result.filled) {
            store.markDone(user.chatId, parts.dateKey, false, now);
            continue;
          }

          store.recordNudge(user.chatId, parts.dateKey, now);
          await this.deps.onReminderNeeded({
            chatId: user.chatId,
            dateKey: parts.dateKey,
            isNudge: decision === 'CHECK_AND_NUDGE',
            checkResult: result,
          });
        } catch (error) {
          store.recordNudge(user.chatId, parts.dateKey, now);
          const err =
            error instanceof Error
              ? (error as Error & { screenshotPath?: string })
              : new Error(String(error));
          await this.deps.onCheckError(user.chatId, err);
        }
      }
    } finally {
      this.isTickRunning = false;
    }

    return decisions;
  }
}

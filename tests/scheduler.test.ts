import { describe, expect, it } from 'vitest';
import { evaluateScheduleAction, type ScheduleConfig } from '../src/scheduler/cron.js';

const baseConfig: ScheduleConfig = {
  TIMEZONE: 'Asia/Jakarta',
  REMINDER_HOUR: 17,
  REMINDER_MINUTE: 0,
  NUDGE_INTERVAL_MINUTES: 30,
  NUDGE_STOP_HOUR: 21,
};

describe('evaluateScheduleAction', () => {
  it('skips weekends (Saturday & Sunday WIB)', () => {
    // 2026-11-28 is Saturday in WIB
    const saturday5pm = new Date('2026-11-28T17:00:00+07:00');
    expect(evaluateScheduleAction(saturday5pm, baseConfig, { status: 'PENDING' })).toBe(
      'SKIP_WEEKEND',
    );
  });

  it('skips before 17:00 WIB and at/after 21:00 WIB on weekdays', () => {
    // 2026-11-27 is Friday
    const beforeFive = new Date('2026-11-27T16:59:00+07:00');
    const atNinePm = new Date('2026-11-27T21:00:00+07:00');

    expect(evaluateScheduleAction(beforeFive, baseConfig, { status: 'PENDING' })).toBe(
      'OUTSIDE_WINDOW',
    );
    expect(evaluateScheduleAction(atNinePm, baseConfig, { status: 'PENDING' })).toBe(
      'OUTSIDE_WINDOW',
    );
  });

  it('continues nudging until 23:59 WIB when NUDGE_STOP_HOUR is 24', () => {
    const untilMidnightConfig: ScheduleConfig = { ...baseConfig, NUDGE_STOP_HOUR: 24 };
    const at2359 = new Date('2026-11-27T23:59:00+07:00');
    expect(evaluateScheduleAction(at2359, untilMidnightConfig, { status: 'PENDING' })).toBe(
      'CHECK_AND_REMIND',
    );
  });

  it('starts reminders at 12:00 WIB on Fridays while keeping Mon-Thu at 17:00 WIB', () => {
    const fridayEarlyConfig: ScheduleConfig = {
      ...baseConfig,
      FRIDAY_REMINDER_HOUR: 12,
      FRIDAY_REMINDER_MINUTE: 0,
      NUDGE_STOP_HOUR: 24,
    };

    // 2026-11-27 is Friday; 2026-11-26 is Thursday
    const friday1159 = new Date('2026-11-27T11:59:00+07:00');
    const friday1200 = new Date('2026-11-27T12:00:00+07:00');
    const thursday1200 = new Date('2026-11-26T12:00:00+07:00');

    expect(evaluateScheduleAction(friday1159, fridayEarlyConfig, { status: 'PENDING' })).toBe(
      'OUTSIDE_WINDOW',
    );
    expect(evaluateScheduleAction(friday1200, fridayEarlyConfig, { status: 'PENDING' })).toBe(
      'CHECK_AND_REMIND',
    );
    expect(evaluateScheduleAction(thursday1200, fridayEarlyConfig, { status: 'PENDING' })).toBe(
      'OUTSIDE_WINDOW',
    );
  });

  it('triggers initial reminder at 17:00 WIB and supports catch-up if PC turned on at 18:15 WIB', () => {
    const fivePm = new Date('2026-11-27T17:00:00+07:00');
    const sixFifteenPm = new Date('2026-11-27T18:15:00+07:00');

    expect(evaluateScheduleAction(fivePm, baseConfig, { status: 'PENDING' })).toBe(
      'CHECK_AND_REMIND',
    );
    expect(evaluateScheduleAction(sixFifteenPm, baseConfig, { status: 'PENDING' })).toBe(
      'CHECK_AND_REMIND',
    );
  });

  it('enforces 30-minute cooldown between nudges and nudges again after 30 minutes', () => {
    const firstReminder = new Date('2026-11-27T17:00:00+07:00').toISOString();
    const after15Min = new Date('2026-11-27T17:15:00+07:00');
    const after30Min = new Date('2026-11-27T17:30:00+07:00');

    expect(
      evaluateScheduleAction(after15Min, baseConfig, {
        status: 'PENDING',
        lastNudgedAt: firstReminder,
      }),
    ).toBe('COOLDOWN');

    expect(
      evaluateScheduleAction(after30Min, baseConfig, {
        status: 'PENDING',
        lastNudgedAt: firstReminder,
      }),
    ).toBe('CHECK_AND_NUDGE');
  });

  it('stops reminding once day is DONE or SKIPPED', () => {
    const fiveThirtyPm = new Date('2026-11-27T17:30:00+07:00');

    expect(evaluateScheduleAction(fiveThirtyPm, baseConfig, { status: 'DONE' })).toBe(
      'ALREADY_HANDLED',
    );
    expect(evaluateScheduleAction(fiveThirtyPm, baseConfig, { status: 'SKIPPED' })).toBe(
      'ALREADY_HANDLED',
    );
  });
});

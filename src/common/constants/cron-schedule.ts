/**
 * Cron expression constants for scheduled tasks.
 * Use these so schedules can be referenced and reused across the app.
 *
 * Format: minute hour day-of-month month day-of-week (5 fields; node-cron with no seconds).
 * Every N minutes = step value in the minute field (see EVERY_5_MINUTES etc).
 */
export const CronSchedule = {
  /** Every minute */
  EVERY_MINUTE: '* * * * *',
  /** Every 5 minutes */
  EVERY_5_MINUTES: '*/5 * * * *',
  /** Every 10 minutes */
  EVERY_10_MINUTES: '*/10 * * * *',
  /** Every 15 minutes */
  EVERY_15_MINUTES: '*/15 * * * *',
  /** Every 20 minutes */
  EVERY_20_MINUTES: '*/20 * * * *',
  /** Every 30 minutes */
  EVERY_30_MINUTES: '*/30 * * * *',
  /** Every hour (at minute 0) */
  EVERY_HOUR: '0 * * * *',
  /** Every day at midnight (00:00) */
  EVERY_DAY: '0 0 * * *',
} as const;

export type CronScheduleValue = (typeof CronSchedule)[keyof typeof CronSchedule];

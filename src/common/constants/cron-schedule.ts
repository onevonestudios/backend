/**
 * Cron expression constants for scheduled tasks.
 * Use these so schedules can be referenced and reused across the app.
 *
 * Format: second minute hour day-of-month month day-of-week (6 fields, NestJS default).
 */
export const CronSchedule = {
  /** Every minute */
  EVERY_MINUTE: '* * * * *',
  /** Every 15 minutes */
  EVERY_15_MINUTES: '0 */15 * * *',
  /** Every 20 minutes */
  EVERY_20_MINUTES: '*/20 * * * *',
  /** Every 30 minutes */
  EVERY_30_MINUTES: '0 */30 * * *',
  /** Every hour (at minute 0) */
  EVERY_HOUR: '0 0-23/1 * * *',
} as const;

export type CronScheduleValue = (typeof CronSchedule)[keyof typeof CronSchedule];

export function resolveTimezone(timezone?: string | null): string {
  if (!timezone) {
    return 'UTC';
  }

  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return timezone;
  } catch {
    return 'UTC';
  }
}

export function formatDateTimeForTimezone(date: Date, timezone?: string | null): string {
  const resolvedTimezone = resolveTimezone(timezone);

  return `${date.toLocaleString('en-GB', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: resolvedTimezone,
  })} ${resolvedTimezone}`;
}

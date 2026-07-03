import { CronExpressionParser } from "cron-parser";
import { CoreError } from "./errors.js";

/**
 * Next occurrence of a cron expression strictly after `from` (default: now),
 * evaluated in the given IANA timezone. Computing from "now" means missed
 * occurrences are skipped rather than backfilled.
 *
 * @throws CoreError VALIDATION_ERROR on an invalid expression or timezone.
 */
export function nextCronRun(expression: string, timezone: string, from?: Date): Date {
  try {
    const interval = CronExpressionParser.parse(expression, {
      tz: timezone,
      currentDate: from ?? new Date(),
    });
    return interval.next().toDate();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new CoreError(
      "VALIDATION_ERROR",
      `Invalid cron expression "${expression}" (tz=${timezone}): ${detail}`,
    );
  }
}

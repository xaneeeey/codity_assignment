/** Tiny cron → English helper for common 5-field patterns; falls back to raw. */

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const isNumeric = (s: string): boolean => /^\d+$/.test(s);

const pad = (n: number): string => String(n).padStart(2, "0");

const clock = (hour: string, minute: string): string | null => {
  if (!isNumeric(hour) || !isNumeric(minute)) return null;
  const h = Number(hour);
  const m = Number(minute);
  if (h > 23 || m > 59) return null;
  return `${pad(h)}:${pad(m)}`;
};

const dayName = (field: string): string | null => {
  if (!isNumeric(field)) return null;
  const idx = Number(field) % 7;
  return DAY_NAMES[idx] ?? null;
};

const plural = (n: number, unit: string): string => (n === 1 ? unit : `${unit}s`);

/**
 * Best-effort English description for common cron patterns.
 * Returns null when the expression is outside the vocabulary — show raw then.
 */
export const cronToEnglish = (expression: string): string | null => {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];

  const everyN = (field: string): number | null => {
    const match = /^\*\/(\d+)$/.exec(field);
    return match?.[1] ? Number(match[1]) : null;
  };

  if (minute === "*" && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return "Every minute";
  }

  const minuteStep = everyN(minute);
  if (minuteStep && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return `Every ${minuteStep} ${plural(minuteStep, "minute")}`;
  }

  const hourStep = everyN(hour);
  if (isNumeric(minute) && hourStep && dom === "*" && month === "*" && dow === "*") {
    const at = Number(minute) === 0 ? "on the hour" : `at :${pad(Number(minute))}`;
    return `Every ${hourStep} ${plural(hourStep, "hour")} ${at}`;
  }

  if (isNumeric(minute) && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return Number(minute) === 0
      ? "Every hour, on the hour"
      : `Every hour at :${pad(Number(minute))}`;
  }

  const time = clock(hour, minute);
  if (!time) return null;

  if (dom === "*" && month === "*" && dow === "*") return `Every day at ${time}`;

  if (dom === "*" && month === "*" && dow !== "*") {
    if (dow === "1-5") return `Weekdays at ${time}`;
    if (dow === "0,6" || dow === "6,0") return `Weekends at ${time}`;
    const names = dow
      .split(",")
      .map(dayName)
      .filter((n): n is string => n !== null);
    if (names.length === dow.split(",").length && names.length > 0) {
      return `Every ${names.join(", ")} at ${time}`;
    }
    return null;
  }

  if (isNumeric(dom) && month === "*" && dow === "*") {
    const d = Number(dom);
    const suffix = d === 1 || d === 21 || d === 31 ? "st" : d === 2 || d === 22 ? "nd" : d === 3 || d === 23 ? "rd" : "th";
    return `Monthly on the ${d}${suffix} at ${time}`;
  }

  if (isNumeric(dom) && isNumeric(month) && dow === "*") {
    const monthName = MONTH_NAMES[Number(month) - 1];
    if (!monthName) return null;
    return `Yearly on ${monthName} ${Number(dom)} at ${time}`;
  }

  return null;
};

/** Loose structural validation (field count + character set) for form feedback. */
export const looksLikeCron = (expression: string): boolean => {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((p) => /^[\d*,/-]+$/.test(p));
};

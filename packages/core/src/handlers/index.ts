import type { JobLogRow } from "../types.js";

export interface HandlerLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface HandlerContext {
  payload: Record<string, unknown>;
  jobId: string;
  attempt: number;
  logger: HandlerLogger;
  signal: AbortSignal;
}

export type JobHandler = (ctx: HandlerContext) => Promise<unknown>;

/** Collects handler log lines to be flushed with the job's closing tx. */
export function createBufferedLogger(): { logger: HandlerLogger; drain(): JobLogRow[] } {
  const rows: JobLogRow[] = [];
  const push = (level: JobLogRow["level"]) =>
    (message: string, context?: Record<string, unknown>) => {
      rows.push(context === undefined ? { level, message } : { level, message, context });
    };
  return {
    logger: {
      debug: push("debug"),
      info: push("info"),
      warn: push("warn"),
      error: push("error"),
    },
    drain: () => [...rows],
  };
}

function numberField(payload: Record<string, unknown>, key: string): number {
  const value = payload[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`payload.${key} must be a finite number`);
  }
  return value;
}

const sleepHandler: JobHandler = async ({ payload, signal, logger }) => {
  const ms = numberField(payload, "ms");
  logger.debug(`sleeping ${ms}ms`);
  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      },
      { once: true },
    );
  });
  return { sleptMs: ms };
};

const echoHandler: JobHandler = async ({ payload }) => payload;

const failNTimesHandler: JobHandler = async ({ payload, attempt, logger }) => {
  const failures = numberField(payload, "failuresBeforeSuccess");
  if (attempt <= failures) {
    logger.warn(`intentional failure ${attempt}/${failures}`);
    throw new Error(`fail-n-times: attempt ${attempt} of ${failures} planned failures`);
  }
  return { succeededOnAttempt: attempt };
};

const WEBHOOK_BODY_SNIPPET_LENGTH = 2048;

const webhookHandler: JobHandler = async ({ payload, signal, logger }) => {
  const url = payload["url"];
  if (typeof url !== "string" || url.length === 0) {
    throw new Error("payload.url must be a non-empty string");
  }
  const method = typeof payload["method"] === "string" ? payload["method"] : "POST";
  const headers =
    typeof payload["headers"] === "object" && payload["headers"] !== null
      ? (payload["headers"] as Record<string, string>)
      : {};
  const body = payload["body"];

  logger.info(`webhook ${method} ${url}`);
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal,
  });
  const text = await response.text();
  const snippet = text.slice(0, WEBHOOK_BODY_SNIPPET_LENGTH);
  if (!response.ok) {
    throw new Error(`Webhook responded ${response.status}: ${snippet.slice(0, 200)}`);
  }
  return { status: response.status, body: snippet };
};

/** Built-in handler registry keyed by job `type`. */
export const handlers: ReadonlyMap<string, JobHandler> = new Map<string, JobHandler>([
  ["sleep", sleepHandler],
  ["echo", echoHandler],
  ["fail-n-times", failNTimesHandler],
  ["http.webhook", webhookHandler],
]);

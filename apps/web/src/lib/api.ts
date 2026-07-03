import type { ErrorCode, ErrorEnvelope } from "@scheduler/contracts";

const BASE = "/api/v1";
const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const isErrorEnvelope = (body: unknown): body is ErrorEnvelope =>
  typeof body === "object" &&
  body !== null &&
  "error" in body &&
  typeof (body as ErrorEnvelope).error === "object";

/** Deduplicated single-flight token refresh. */
let refreshPromise: Promise<boolean> | null = null;

const tryRefresh = (): Promise<boolean> => {
  if (!refreshPromise) {
    refreshPromise = fetch(`${BASE}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "x-csrf": "1" },
    })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
};

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

const doFetch = (path: string, opts: RequestOptions): Promise<Response> => {
  const method = opts.method ?? "GET";
  const headers: Record<string, string> = {};
  if (MUTATING.has(method)) headers["x-csrf"] = "1";
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${BASE}${path}`, {
    method,
    credentials: "include",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
};

const parseBody = async (res: Response): Promise<unknown> => {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

/**
 * Typed fetch against the API. Sends cookies + x-csrf, parses the error
 * envelope into ApiError, and on 401 attempts one token refresh then retries.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await doFetch(path, opts);
  if (res.status === 401 && !path.startsWith("/auth/")) {
    const refreshed = await tryRefresh();
    if (refreshed) res = await doFetch(path, opts);
  }
  const body = await parseBody(res);
  if (!res.ok) {
    if (isErrorEnvelope(body)) {
      throw new ApiError(res.status, body.error.code, body.error.message, body.error.details);
    }
    throw new ApiError(res.status, "INTERNAL", `Request failed (${res.status})`);
  }
  return body as T;
}

/** Build a query string, skipping undefined/null/empty values. */
export const qs = (params: Record<string, string | number | boolean | undefined | null>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const out = search.toString();
  return out ? `?${out}` : "";
};

export const isUnauthorized = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 401;

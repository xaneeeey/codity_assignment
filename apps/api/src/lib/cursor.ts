import { AppError } from "./errors.js";

/** Opaque keyset cursor over (timestamp, id) — base64url of {createdAt, id}. */
export interface TimeCursor {
  createdAt: string;
  id: string;
}

export function encodeTimeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id })).toString(
    "base64url",
  );
}

export function decodeTimeCursor(cursor: string): TimeCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as TimeCursor).createdAt !== "string" ||
      typeof (parsed as TimeCursor).id !== "string" ||
      Number.isNaN(Date.parse((parsed as TimeCursor).createdAt))
    ) {
      throw new Error("bad cursor shape");
    }
    return parsed as TimeCursor;
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid cursor");
  }
}

/** Numeric cursor for bigserial-keyed lists (job logs). */
export function decodeIdCursor(cursor: string): number {
  const id = Number(cursor);
  if (!Number.isInteger(id) || id < 0) {
    throw new AppError("VALIDATION_ERROR", "Invalid cursor");
  }
  return id;
}

export type CoreErrorCode =
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR";

/**
 * Typed domain error thrown by the engine. The API layer maps `code`
 * straight onto its HTTP error envelope.
 */
export class CoreError extends Error {
  readonly code: CoreErrorCode;

  constructor(code: CoreErrorCode, message: string) {
    super(message);
    this.name = "CoreError";
    this.code = code;
  }
}

export function isCoreError(err: unknown): err is CoreError {
  return err instanceof CoreError;
}

/** Normalizes an unknown thrown value into a JSON-storable error shape. */
export function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { name: err.name, message: err.message };
  }
  return { name: "UnknownError", message: String(err) };
}

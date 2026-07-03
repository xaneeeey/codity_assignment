import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

export type Db = ReturnType<typeof createDb>["db"];

export function createDb(databaseUrl: string, options?: { max?: number }) {
  const client = postgres(databaseUrl, { max: options?.max ?? 10 });
  const db = drizzle(client, { schema });
  return { db, client };
}

export * as schema from "./schema/index.js";

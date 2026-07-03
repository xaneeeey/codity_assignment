import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createDb } from "./index.js";

try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url));
} catch {
  // rely on real environment variables
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const { db, client } = createDb(url, { max: 1 });
const migrationsFolder = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../migrations",
);

await migrate(db, { migrationsFolder });
console.log("migrations applied");
await client.end();

import { readPool } from "./db.js";
import { setupDatabase } from "./setup-database.js";

// Command behind `npm run db:setup`.
try {
  await setupDatabase(readPool);
  console.log("Database ready: tables, demo users and one auction.");
} catch (error) {
  console.error(
    "Database setup failed:",
    error instanceof Error ? error.message : error
  );
  process.exitCode = 1;
} finally {
  await readPool.end();
}

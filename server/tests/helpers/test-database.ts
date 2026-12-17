import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Client, Pool } from "pg";
import { findFreePort } from "./free-port.js";

const USER = "postgres";
const PASSWORD = "test";

export interface TestDatabase {
  // Connection settings for a pool or a server under test.
  config: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  };
  pool: Pool;
  restart: (downForMs: number) => Promise<void>;
  stop: () => Promise<void>;
}

// pool.end() can return before its connections have closed. Stopping PostgreSQL
// at that moment crashes the test process, so wait until they are all gone.
async function waitForConnectionsToClose(config: TestDatabase["config"]) {
  const client = new Client(config);
  await client.connect();

  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await client.query(
        `SELECT count(*)::int AS open FROM pg_stat_activity
         WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()`
      );

      if (rows[0].open === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    throw new Error("A test left a database connection open.");
  } finally {
    await client.end();
  }
}

// Start a private PostgreSQL in a temporary folder. It never reads server/.env,
// so tests cannot touch a real database.
export async function startTestDatabase(): Promise<TestDatabase> {
  const folder = await mkdtemp(join(tmpdir(), "bidhub-test-"));
  const port = await findFreePort();

  const server = new EmbeddedPostgres({
    databaseDir: join(folder, "data"),
    user: USER,
    password: PASSWORD,
    port,
    persistent: true, // so it can be restarted; stop() removes the folder
    onLog: () => {},
    onError: () => {},
  });

  try {
    await server.initialise();
    await server.start();
  } catch (error) {
    await server.stop().catch(() => {});
    await rm(folder, { recursive: true, force: true });
    throw error;
  }

  const config = {
    host: "127.0.0.1",
    port,
    database: "postgres",
    user: USER,
    password: PASSWORD,
  };
  const pool = new Pool(config);

  pool.on("error", () => {}); // a restart closes idle connections

  return {
    config,
    pool,
    // Stop PostgreSQL for a while, like a real outage. The data stays.
    async restart(downForMs) {
      await server.stop();
      await new Promise((resolve) => setTimeout(resolve, downForMs));
      await server.start();
    },
    async stop() {
      try {
        await pool.end();
        await waitForConnectionsToClose(config);
      } finally {
        await server.stop();
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

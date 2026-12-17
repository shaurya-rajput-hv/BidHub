import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";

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
  stop: () => Promise<void>;
}

// Ask the operating system for an unused port, so test files can run in parallel.
function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();

    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();

      probe.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("Could not find a free port."));
      });
    });
  });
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
    persistent: false,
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

  return {
    config,
    pool,
    async stop() {
      await pool.end();
      await server.stop();
      await rm(folder, { recursive: true, force: true });
    },
  };
}

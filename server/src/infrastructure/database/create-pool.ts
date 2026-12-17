import { Pool, type PoolConfig } from "pg";

// Stop a query after this long, so a stuck one cannot hold a connection forever.
const STATEMENT_TIMEOUT_MS = 10_000;

// Create a pool that keeps its connections open and survives losing them.
export function createPool(name: string, config: PoolConfig & { max: number }) {
  const pool = new Pool({
    statement_timeout: STATEMENT_TIMEOUT_MS,
    idleTimeoutMillis: 0, // never close an idle connection
    ...config,
  });

  // Without these two handlers, one dropped connection stops the whole server.
  // The pool discards the broken connection and opens a new one when needed.
  pool.on("error", (error) => {
    console.error(`Lost an idle connection in the ${name} pool:`, error.message);
  });
  pool.on("connect", (client) => {
    // Covers a connection that is in use. Its query fails and reports the error.
    client.on("error", () => {});
  });

  return pool;
}

// Open every connection now, so the first requests do not wait for them.
export async function openAllConnections(pool: Pool) {
  const attempts = await Promise.allSettled(
    Array.from({ length: pool.options.max }, () => pool.connect())
  );

  for (const attempt of attempts) {
    if (attempt.status === "fulfilled") attempt.value.release();
  }

  const failed = attempts.find((attempt) => attempt.status === "rejected");
  if (failed) throw failed.reason;
}

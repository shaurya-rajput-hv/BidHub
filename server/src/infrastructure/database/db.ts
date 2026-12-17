import { env } from "../../config/env.js";
import { createPool } from "./create-pool.js";

export const connection = {
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
};

// Bids have their own connections, so slow page loads cannot hold them up.
// The two limits notice a database that has stopped answering altogether.
export const bidPool = createPool("bid", {
  ...connection,
  max: 10,
  connectionTimeoutMillis: 5_000,
  query_timeout: 12_000, // a little longer than PostgreSQL's own limit
});

// Everything else: login, the auction page and the bid history.
export const readPool = createPool("read", { ...connection, max: 3 });
